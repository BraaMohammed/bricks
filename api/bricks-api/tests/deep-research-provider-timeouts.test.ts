import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDbClient } from '../lib/db/client';
import { getDeepResearchCaps } from '../lib/deep-research/env';
import {
  registerRunListener,
  unregisterRunListener,
} from '../lib/deep-research/event-bus';
import { runProviderLoop } from '../lib/deep-research/provider-loop';
import { executeProviderRoundCalls } from '../lib/deep-research/provider-loop/calls';
import { buildProviderCoverageReason } from '../lib/deep-research/provider-loop/coverage';
import type {
  ParsedToolCall,
  ProviderRunContext,
} from '../lib/deep-research/provider-loop/types';
import { createRun, getRun } from '../lib/deep-research/repository';
import type { SearchProviderAdapter } from '../lib/deep-research/search-providers/contract';
import { stopLocalPgliteSocket } from '../lib/deep-research/storage';
import type {
  DeepResearchEvent,
  OutputSchema,
} from '../lib/deep-research/types';
import { freePort } from './helpers/free-port';
import { installParallelFetch } from './helpers/provider-loop-harness';

const tempDataDir = fs.mkdtempSync(
  path.join(os.tmpdir(), 'bricks-deep-research-provider-timeouts-'),
);
const savedEnv = {
  PARALLEL_API_KEY: process.env.PARALLEL_API_KEY,
  EXA_API_KEY: process.env.EXA_API_KEY,
  FIRECRAWL_KEY: process.env.FIRECRAWL_KEY,
  FIRECRAWL_POLL_INTERVAL_MS: process.env.FIRECRAWL_POLL_INTERVAL_MS,
  DEEP_RESEARCH_MODEL: process.env.DEEP_RESEARCH_MODEL,
  DEEP_RESEARCH_HOSTED_MAX_MS: process.env.DEEP_RESEARCH_HOSTED_MAX_MS,
  DEEP_RESEARCH_MAX_WALL_CLOCK_MS: process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS,
  PGLITE_DATA_DIR: process.env.PGLITE_DATA_DIR,
  PGLITE_SOCKET_PORT: process.env.PGLITE_SOCKET_PORT,
};
process.env.PARALLEL_API_KEY = 'test-key';
process.env.EXA_API_KEY = 'test-key';
process.env.FIRECRAWL_KEY = 'test-key';
process.env.FIRECRAWL_POLL_INTERVAL_MS = '5';
process.env.DEEP_RESEARCH_MODEL = 'deepseek-v4-pro';
process.env.DEEP_RESEARCH_HOSTED_MAX_MS = '200';
process.env.PGLITE_DATA_DIR = tempDataDir;

const schema: OutputSchema = {
  fields: [
    { name: 'company', description: 'Company name' },
    { name: 'website', description: 'Company website' },
  ],
  identityColumns: ['company'],
  sampleRows: [
    { company: 'Example 1', website: 'https://example-1.test' },
    { company: 'Example 2', website: 'https://example-2.test' },
    { company: 'Example 3', website: 'https://example-3.test' },
  ],
};

function sseResponse(frames: unknown[]): Response {
  return new Response(
    frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') +
      'data: [DONE]\n\n',
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
}

function orchestratorToolCallResponse(): Response {
  const args = {
    prompt: 'Find independent coffee roasters',
    schema: {
      type: 'object',
      properties: {
        records: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              company: { type: 'string' },
              website: { type: 'string' },
            },
          },
        },
      },
    },
  };
  return sseResponse([
    {
      id: 'chatcmpl-orch',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'deepseek-v4-pro',
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                index: 0,
                id: 'call_timeout_1',
                type: 'function',
                function: {
                  name: 'agentic_search',
                  arguments: JSON.stringify(args),
                },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    },
    {
      id: 'chatcmpl-orch',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'deepseek-v4-pro',
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
    },
  ]);
}

function rejectOnAbort(init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const signal = init?.signal;
    const fail = () =>
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    if (signal?.aborted) {
      fail();
      return;
    }
    signal?.addEventListener('abort', fail, { once: true });
  });
}

function installTimeoutFetch(provider: 'firecrawl' | 'exa' | 'parallel'): void {
  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/api/ai/v1/chat/completions/stream')) {
      return orchestratorToolCallResponse();
    }
    if (provider === 'firecrawl' && url === 'https://api.firecrawl.dev/v2/agent') {
      return rejectOnAbort(init);
    }
    if (provider === 'exa' && url === 'https://api.exa.ai/agent/runs') {
      return rejectOnAbort(init);
    }
    if (provider === 'parallel') {
      if (url === 'https://api.parallel.ai/v1/tasks/runs') {
        return new Response(
          JSON.stringify({ run_id: 'run_timeout', interaction_id: 'int_timeout' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (
        /^https:\/\/api\.parallel\.ai\/v1\/tasks\/runs\/run_timeout\/events$/.test(
          url,
        )
      ) {
        return rejectOnAbort(init);
      }
    }
    throw new Error(`Unexpected timeout test URL (${provider}): ${url}`);
  }) as typeof fetch;
}

async function testAdapterOwnedTimeoutStopReason(options: {
  provider: 'firecrawl' | 'exa' | 'parallel';
  expectedStopReason: string;
}): Promise<void> {
  const originalFetch = globalThis.fetch;
  installTimeoutFetch(options.provider);
  const run = await createRun('Find coffee roasters');
  const events: DeepResearchEvent[] = [];
  registerRunListener(run.id, (event) => events.push(event));
  try {
    const result = await Promise.race([
      runProviderLoop({
        runId: run.id,
        goal: 'Find coffee roasters',
        outputSchema: schema,
        providerId: options.provider,
        providerLevel:
          options.provider === 'firecrawl'
            ? 'medium'
            : options.provider === 'exa'
              ? 'medium'
              : 'base',
        maxSearches: 1,
        targetCount: 5,
        mode: 'new_run',
        model: 'deepseek-v4-pro',
      }),
      new Promise<never>((_resolve, reject) => {
        setTimeout(
          () =>
            reject(
              new Error(
                `Timeout test for ${options.provider} did not finish promptly`,
              ),
            ),
          5_000,
        );
      }),
    ]);
    assert.equal(result.totalRecords, 0);
    const finished = events.find(
      (event) => event.event === 'search_sub_agent_finished',
    );
    assert.ok(finished, `${options.provider} emits search_sub_agent_finished`);
    assert.match(
      finished.summary,
      new RegExp(`Ended early \\(${options.expectedStopReason}\\)`),
      `${options.provider} preserves adapter-owned timeout stopReason ${options.expectedStopReason}`,
    );
    const coverage = events.find(
      (event) => event.event === 'coverage_review_completed',
    );
    assert.ok(coverage, `${options.provider} emits coverage summary`);
    assert.equal(coverage.decision, 'sufficient');
    assert.match(
      String(coverage.reason),
      new RegExp(
        `Provider call ended early \\(${options.expectedStopReason}\\)`,
      ),
      `${options.provider} coverage reason names ${options.expectedStopReason}`,
    );
    assert.equal(
      events.some((event) => event.event === 'search_sub_agent_failed'),
      false,
      `${options.provider} timeout is a partial stop, not a failed call`,
    );
  } finally {
    unregisterRunListener(run.id);
    globalThis.fetch = originalFetch;
  }
}

async function testCallPoolDispatchFailureDrainsQueue(): Promise<void> {
  let labelReads = 0;
  let runSearchCalls = 0;
  const adapter: SearchProviderAdapter = {
    id: 'exa',
    get label() {
      labelReads += 1;
      if (labelReads === 2) throw new Error('label read failed');
      return 'Exa';
    },
    levels: () => [],
    isConfigured: () => true,
    statusPayload: () => ({
      id: 'exa',
      label: 'Exa',
      configured: true,
      levels: [],
    }),
    runSearch: async () => {
      runSearchCalls += 1;
      if (runSearchCalls === 1) throw new Error('provider transport error');
      return {
        records: [{ company: 'Acme', website: 'https://acme.test' }],
        stopReason: 'completed',
      };
    },
  };
  let sequence = 0;
  const context: ProviderRunContext = {
    input: {
      runId: '00000000-0000-4000-8000-000000000010',
      goal: 'Find coffee roasters',
      outputSchema: schema,
      providerId: 'exa',
      providerLevel: 'medium',
      maxSearches: 1,
      targetCount: 5,
      mode: 'new_run',
      model: 'deepseek-v4-pro',
    },
    adapter,
    caps: getDeepResearchCaps(),
    deadline: Date.now() + 5_000,
    levelLabel: 'Medium',
    signal: new AbortController().signal,
    mode: 'new_run',
    nextSequence: () => {
      sequence += 1;
      return sequence;
    },
    execution: { mode: 'new_run', targetCount: 5 },
  };
  const parsed: ParsedToolCall = {
    prompt: 'Find coffee roasters',
    schema: { type: 'object' },
  };
  const outcomes = await executeProviderRoundCalls({
    context,
    calls: [
      {
        id: 'call_1',
        name: 'agentic_search',
        arguments: JSON.stringify(parsed),
      },
      {
        id: 'call_2',
        name: 'agentic_search',
        arguments: JSON.stringify(parsed),
      },
    ],
    parsedCalls: [parsed, parsed],
    acceptedRecords: [],
    searchCalls: 0,
  });
  assert.equal(outcomes[0].successful, false);
  assert.equal(outcomes[0].local, true);
  assert.match(
    String(outcomes[0].payload.note),
    /Provider search dispatch failed: label read failed/,
  );
  assert.equal(
    outcomes[1].successful,
    true,
    'dispatch failure catch releases the slot and drains the queued call',
  );
  assert.deepEqual(outcomes[1].candidates, [
    { company: 'Acme', website: 'https://acme.test' },
  ]);
}

async function testProviderLoopProgressPreservesStateMetadata(): Promise<void> {
  const scenario = installParallelFetch({
    records: [{ company: 'Initech', website: 'https://initech.test' }],
    status: 'completed',
    isActive: false,
  });
  const run = await createRun('Find coffee roasters');
  try {
    const result = await runProviderLoop({
      runId: run.id,
      goal: 'Find coffee roasters',
      outputSchema: schema,
      providerId: 'parallel',
      providerLevel: 'base',
      providerContinuationId: 'int_prev',
      maxSearches: 2,
      targetCount: 3,
      mode: 'more_records',
      existingRecords: [
        { company: 'Acme', website: 'https://acme.test' },
        { company: 'Globex', website: 'https://globex.test' },
      ],
      model: 'deepseek-v4-pro',
    });
    assert.equal(result.totalRecords, 3);
    const stored = await getRun(run.id);
    assert.equal(stored?.providerState?.provider, 'parallel');
    assert.equal(
      stored?.providerState?.level,
      'base',
      'provider-loop progress save preserves provider level metadata',
    );
    assert.equal(
      stored?.providerState?.continuationId,
      'int_1',
      'provider-loop progress save persists the latest continuation id',
    );
    assert.deepEqual(stored?.providerState?.execution, {
      mode: 'more_records',
      targetCount: 3,
    });
  } finally {
    scenario.restore();
  }
}

function testProviderCoverageDefaultReasons(): void {
  assert.equal(
    buildProviderCoverageReason({
      parentAborted: false,
      wallClockReached: false,
      searchCalls: 1,
      maxSearches: 3,
      recordCount: 0,
    }),
    'The Orchestrator finished the provider research with no Records.',
  );
  assert.equal(
    buildProviderCoverageReason({
      parentAborted: false,
      wallClockReached: false,
      searchCalls: 1,
      maxSearches: 3,
      recordCount: 2,
    }),
    'The Orchestrator finished the provider research.',
  );
  assert.equal(
    buildProviderCoverageReason({
      parentAborted: false,
      wallClockReached: false,
      partialStopReason: 'max_wait_timeout',
      searchCalls: 1,
      maxSearches: 3,
      recordCount: 0,
    }),
    'Provider call ended early (max_wait_timeout); partial results are kept.',
  );
}

async function testPartialStopOutcomeBuilderConsistency(): Promise<void> {
  const runId = '00000000-0000-4000-8000-000000000011';
  const events: DeepResearchEvent[] = [];
  registerRunListener(runId, (event) => events.push(event));
  const parsed: ParsedToolCall = {
    prompt: 'Find coffee roasters',
    schema: { type: 'object' },
  };
  const makeContext = (
    adapter: SearchProviderAdapter,
    signal: AbortSignal,
  ): ProviderRunContext => {
    let sequence = 0;
    return {
      input: {
        runId,
        goal: 'Find coffee roasters',
        outputSchema: schema,
        providerId: 'exa',
        providerLevel: 'medium',
        maxSearches: 1,
        targetCount: 5,
        mode: 'new_run',
        model: 'deepseek-v4-pro',
      },
      adapter,
      caps: getDeepResearchCaps(),
      deadline: Date.now() + 5_000,
      levelLabel: 'Medium',
      signal,
      mode: 'new_run',
      nextSequence: () => {
        sequence += 1;
        return sequence;
      },
      execution: { mode: 'new_run', targetCount: 5 },
    };
  };
  const baseAdapter: SearchProviderAdapter = {
    id: 'exa',
    label: 'Exa',
    levels: () => [],
    isConfigured: () => true,
    statusPayload: () => ({
      id: 'exa',
      label: 'Exa',
      configured: true,
      levels: [],
    }),
    runSearch: async () => ({ stopReason: 'aborted' }),
  };
  try {
    const normal = await executeProviderRoundCalls({
      context: makeContext(baseAdapter, new AbortController().signal),
      calls: [
        {
          id: 'call_partial',
          name: 'agentic_search',
          arguments: JSON.stringify(parsed),
        },
      ],
      parsedCalls: [parsed],
      acceptedRecords: [],
      searchCalls: 0,
    });
    assert.equal(normal[0].successful, true);
    assert.equal(normal[0].partialStopReason, 'aborted');
    assert.equal(
      (normal[0].payload as { stopReason?: unknown }).stopReason,
      'aborted',
    );
    assert.equal(
      'note' in normal[0].payload,
      false,
      'zero-record partial stops do not claim partial results were kept',
    );
    const normalFinished = events.find(
      (event) => event.event === 'search_sub_agent_finished',
    );
    assert.ok(normalFinished);
    assert.equal(
      normalFinished.summary,
      'Ended early (aborted) with no records.',
    );

    events.length = 0;
    const controller = new AbortController();
    const throwingAdapter: SearchProviderAdapter = {
      ...baseAdapter,
      runSearch: async () => {
        controller.abort(new Error('client stop during provider call'));
        throw new Error('transport aborted');
      },
    };
    const aborted = await executeProviderRoundCalls({
      context: makeContext(throwingAdapter, controller.signal),
      calls: [
        {
          id: 'call_outer_abort',
          name: 'agentic_search',
          arguments: JSON.stringify(parsed),
        },
      ],
      parsedCalls: [parsed],
      acceptedRecords: [],
      searchCalls: 0,
    });
    assert.equal(aborted[0].successful, true);
    assert.equal(aborted[0].partialStopReason, 'aborted');
    assert.equal(
      (aborted[0].payload as { stopReason?: unknown }).stopReason,
      'aborted',
    );
    assert.equal(
      'note' in aborted[0].payload,
      false,
      'outer-abort partial stops match zero-record partial-stop note behavior',
    );
    const abortedFinished = events.find(
      (event) => event.event === 'search_sub_agent_finished',
    );
    assert.ok(abortedFinished);
    assert.equal(
      abortedFinished.summary,
      'Ended early (aborted) with no records.',
    );
    assert.equal(
      events.some((event) => event.event === 'search_sub_agent_failed'),
      false,
    );
  } finally {
    unregisterRunListener(runId);
  }
}

async function main(): Promise<void> {
  process.env.PGLITE_SOCKET_PORT = String(await freePort());
  try {
    await testAdapterOwnedTimeoutStopReason({
      provider: 'firecrawl',
      expectedStopReason: 'timeout',
    });
    await testAdapterOwnedTimeoutStopReason({
      provider: 'exa',
      expectedStopReason: 'time_limit_reached',
    });
    await testAdapterOwnedTimeoutStopReason({
      provider: 'parallel',
      expectedStopReason: 'max_wait_timeout',
    });
    await testCallPoolDispatchFailureDrainsQueue();
    await testPartialStopOutcomeBuilderConsistency();
    await testProviderLoopProgressPreservesStateMetadata();
    testProviderCoverageDefaultReasons();
    console.log('deep-research provider timeout tests passed');
  } finally {
    await stopLocalPgliteSocket();
    await closeDbClient();
    fs.rmSync(tempDataDir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
