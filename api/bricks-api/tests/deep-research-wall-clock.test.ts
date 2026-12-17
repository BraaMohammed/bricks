import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDbClient } from '../lib/db/client';
import { runBricksContinuation } from '../lib/deep-research/bricks-continuation';
import { reviewCoverage } from '../lib/deep-research/coverage-reviewer';
import { WallClockTimeoutError } from '../lib/deep-research/signals';
import {
  registerRunListener,
  unregisterRunListener,
} from '../lib/deep-research/event-bus';
import { executeDeepResearchRun } from '../lib/deep-research/pipeline';
import { runSearchSubAgent } from '../lib/deep-research/search-sub-agent';
import { stopLocalPgliteSocket } from '../lib/deep-research/storage';
import {
  createRun,
  getRun,
  getRunRecords,
  replaceRunMessages,
  replaceRunRecords,
  updateRun,
} from '../lib/deep-research/repository';
import type {
  DeepResearchEvent,
  OutputSchema,
  ResearchRecord,
} from '../lib/deep-research/types';
import { freePort } from './helpers/free-port';

const tempDataDir = fs.mkdtempSync(
  path.join(os.tmpdir(), 'bricks-deep-research-wall-clock-'),
);
const savedCap = process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
const savedSelfBaseUrl = process.env.SELF_BASE_URL;
const savedModel = process.env.DEEP_RESEARCH_MODEL;
const savedOllamaUrl = process.env.OLLAMA_BASE_URL;
const savedPgliteDataDir = process.env.PGLITE_DATA_DIR;
const savedPgliteSocketPort = process.env.PGLITE_SOCKET_PORT;
process.env.SELF_BASE_URL = 'http://127.0.0.1:3000';
process.env.DEEP_RESEARCH_MODEL = 'deepseek-v4-pro';
process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:3000';
process.env.PGLITE_DATA_DIR = tempDataDir;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      setTimeout(() => reject(new Error(`Timed out: ${label}`)), ms);
    }),
  ]);
}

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

const existingRecords: ResearchRecord[] = [
  { company: 'Acme', website: 'https://acme.test' },
  { company: 'Globex', website: 'https://globex.test' },
];

function sseText(text: string): Response {
  return new Response(
    `data: ${JSON.stringify({
      id: 'chatcmpl-test',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'deepseek-v4-pro',
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content: text },
          finish_reason: null,
        },
      ],
    })}\n\ndata: ${JSON.stringify({
      id: 'chatcmpl-test',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'deepseek-v4-pro',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    })}\n\ndata: [DONE]\n\n`,
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
}

function systemText(body: Record<string, unknown>): string {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  return messages
    .filter((message) => (message as { role?: string }).role === 'system')
    .map((message) => String((message as { content?: unknown }).content ?? ''))
    .join('\n');
}

function rejectOnAbort(
  init: RequestInit | undefined,
  onAbort: () => void,
): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const signal = init?.signal;
    const fail = () => {
      onAbort();
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    };
    if (signal?.aborted) {
      fail();
      return;
    }
    signal?.addEventListener('abort', fail, { once: true });
  });
}

async function testWallClockAbortsPlanAndBrief(): Promise<void> {
  process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = '350';
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  let aborts = 0;
  globalThis.fetch = (async (
    _input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    fetchCalls += 1;
    return rejectOnAbort(init, () => {
      aborts += 1;
    });
  }) as typeof fetch;

  const run = await createRun('Find coffee roasters');
  const events: DeepResearchEvent[] = [];
  registerRunListener(run.id, (event) => events.push(event));
  try {
    const result = await withTimeout(
      runBricksContinuation({
        runId: run.id,
        goal: 'Find coffee roasters',
        outputSchema: schema,
        baseOutputSchema: schema,
        existingRecords,
        targetCount: 4,
        mode: 'more_records',
        model: 'deepseek-v4-pro',
      }),
      5_000,
      'plan/brief wall-clock abort',
    );
    assert.equal(result.totalRecords, 2);
    assert.equal(
      result.capReached,
      true,
      'Bricks continuation wall-clock cap reports capReached',
    );
    assert.ok(fetchCalls > 0);
    assert.ok(aborts > 0, 'fetch was aborted by the deadline signal');
    const coverage = events.find(
      (event) => event.event === 'coverage_review_completed',
    );
    assert.ok(coverage, 'early wall-clock break emits coverage_review_completed');
    assert.match(String(coverage.reason), /wall-clock cap/);
    assert.ok(
      events.some(
        (event) =>
          event.event === 'table_records_ready' &&
          event.records.length === existingRecords.length,
      ),
      'Bricks continuation wall-clock exit emits authoritative table_records_ready',
    );
    assert.deepEqual(await getRunRecords(run.id), existingRecords);
  } finally {
    unregisterRunListener(run.id);
    globalThis.fetch = originalFetch;
  }
}

async function testBricksContinuationWallClockCapThreadsThroughPipeline(): Promise<void> {
  const previousCap = process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
  process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = '350';
  const originalFetch = globalThis.fetch;
  let aborts = 0;
  globalThis.fetch = (async (
    _input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    return rejectOnAbort(init, () => {
      aborts += 1;
    });
  }) as typeof fetch;
  const run = await createRun('Find coffee roasters');
  await updateRun(run.id, { status: 'failed', outputSchema: schema });
  await replaceRunMessages(run.id, [
    { role: 'user', content: 'Find coffee roasters' },
    { role: 'assistant', content: 'Here is the proposed schema.' },
  ]);
  await replaceRunRecords(run.id, existingRecords);
  const events: DeepResearchEvent[] = [];
  registerRunListener(run.id, (event) => events.push(event));
  try {
    await withTimeout(
      executeDeepResearchRun({
        runId: run.id,
        goal: 'Find coffee roasters',
        outputSchema: schema,
        baseOutputSchema: schema,
        existingRecords,
        targetCount: 4,
        mode: 'more_records',
        model: 'deepseek-v4-pro',
      }),
      8_000,
      'Bricks continuation wall-clock cap pipeline',
    );
    assert.ok(aborts > 0, 'continuation fetch observed the wall-clock abort');
    const stored = await getRun(run.id);
    assert.equal(stored?.status, 'completed');
    const completed = events.find(
      (event) => event.event === 'deep_research_completed',
    );
    assert.ok(completed);
    assert.equal(
      completed.capReached,
      true,
      'continuation wall-clock cap threads capReached into deep_research_completed',
    );
    assert.equal(completed.totalRecords, existingRecords.length);
    const ready = events.find((event) => event.event === 'table_records_ready');
    assert.ok(ready, 'continuation wall-clock cap emits authoritative ready snapshot');
    assert.equal(ready.records.length, existingRecords.length);
    assert.deepEqual(await getRunRecords(run.id), existingRecords);
  } finally {
    unregisterRunListener(run.id);
    globalThis.fetch = originalFetch;
    if (previousCap === undefined) delete process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
    else process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = previousCap;
  }
}

async function testBricksContinuationEarlyLoopInterruptionEmitsSnapshot(): Promise<void> {
  const previousCap = process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
  process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = '60000';
  const originalFetch = globalThis.fetch;
  const controller = new AbortController();
  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/api/ai/v1/chat/completions/stream')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<
        string,
        unknown
      >;
      const system = systemText(body);
      if (system.includes('planning one Deep Research Run')) {
        return sseText(
          JSON.stringify({
            sourceNames: ['web-search'],
            reason: 'General web search.',
          }),
        );
      }
      controller.abort(new Error('client stop after opening brief'));
      return sseText('I will search the web for the requested table.');
    }
    throw new Error(`Unexpected continuation early-loop URL: ${url}`);
  }) as typeof fetch;
  const run = await createRun('Find coffee roasters');
  const events: DeepResearchEvent[] = [];
  registerRunListener(run.id, (event) => events.push(event));
  try {
    const result = await withTimeout(
      runBricksContinuation({
        runId: run.id,
        goal: 'Find coffee roasters',
        outputSchema: schema,
        baseOutputSchema: schema,
        existingRecords,
        targetCount: 4,
        mode: 'more_records',
        model: 'deepseek-v4-pro',
        signal: controller.signal,
      }),
      5_000,
      'Bricks continuation early loop interruption snapshot',
    );
    assert.equal(result.totalRecords, existingRecords.length);
    const coverage = events.find(
      (event) => event.event === 'coverage_review_completed',
    );
    assert.ok(coverage);
    assert.match(String(coverage.reason), /stopped/i);
    assert.ok(
      events.some(
        (event) =>
          event.event === 'table_records_ready' &&
          event.records.length === existingRecords.length,
      ),
      'early loop interruption persists/emits authoritative table_records_ready',
    );
    assert.deepEqual(await getRunRecords(run.id), existingRecords);
  } finally {
    unregisterRunListener(run.id);
    globalThis.fetch = originalFetch;
    if (previousCap === undefined) delete process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
    else process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = previousCap;
  }
}

async function testWallClockAbortsCoverageReview(): Promise<void> {
  // Generous real-time guard: the mocked plan/brief/sub-agent fetches resolve
  // immediately, so the run reliably reaches the hanging Coverage Reviewer
  // well before the deadline while avoiding a tight timing race.
  process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = '2000';
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  let coverageAborts = 0;
  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push(url);
    if (url.includes('/api/ai/v1/chat/completions/stream')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<
        string,
        unknown
      >;
      const system = systemText(body);
      if (system.includes('planning one Deep Research Run')) {
        return sseText(JSON.stringify({ sourceNames: ['web-search'], reason: 'web' }));
      }
      if (system.includes('You are a Search Sub-Agent for Bricks')) {
        return sseText('No additional records found.');
      }
      return sseText('I will continue researching.');
    }
    if (url.endsWith('/chat/completions')) {
      return rejectOnAbort(init, () => {
        coverageAborts += 1;
      });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  }) as typeof fetch;

  const run = await createRun('Find coffee roasters');
  await updateRun(run.id, { status: 'failed', outputSchema: schema });
  await replaceRunMessages(run.id, [
    { role: 'user', content: 'Find coffee roasters' },
    { role: 'assistant', content: 'Here is the proposed schema.' },
  ]);
  await replaceRunRecords(run.id, existingRecords);
  const events: DeepResearchEvent[] = [];
  registerRunListener(run.id, (event) => events.push(event));
  try {
    const result = await withTimeout(
      runBricksContinuation({
        runId: run.id,
        goal: 'Find coffee roasters',
        outputSchema: schema,
        baseOutputSchema: schema,
        existingRecords,
        targetCount: 4,
        mode: 'more_records',
        model: 'deepseek-v4-pro',
      }),
      8_000,
      'Coverage Reviewer wall-clock abort',
    );
    assert.equal(result.totalRecords, 2);
    assert.ok(
      calls.some((url) => url.endsWith('/chat/completions')),
      'coverage review reached the non-streaming LLM boundary',
    );
    assert.ok(coverageAborts > 0, 'coverage review fetch was aborted');
    const coverage = events.find(
      (event) => event.event === 'coverage_review_completed',
    );
    assert.ok(coverage);
    assert.match(
      String(coverage.reason),
      /wall-clock cap was reached before a coverage review/,
    );
    assert.ok(
      events.some((event) => event.event === 'table_records_ready'),
    );
  } finally {
    unregisterRunListener(run.id);
    globalThis.fetch = originalFetch;
  }
}

async function testWallClockAbortsInitialWorkflow(): Promise<void> {
  process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = '400';
  const originalFetch = globalThis.fetch;
  let aborts = 0;
  globalThis.fetch = (async (
    _input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    return rejectOnAbort(init, () => {
      aborts += 1;
    });
  }) as typeof fetch;

  const run = await createRun('Find coffee roasters');
  await updateRun(run.id, { status: 'schema_proposed', outputSchema: schema });
  await replaceRunMessages(run.id, [
    { role: 'user', content: 'Find coffee roasters' },
    { role: 'assistant', content: 'Here is the proposed schema.' },
  ]);
  const events: DeepResearchEvent[] = [];
  registerRunListener(run.id, (event) => events.push(event));
  try {
    await withTimeout(
      executeDeepResearchRun({
        runId: run.id,
        goal: 'Find coffee roasters',
        outputSchema: schema,
        baseOutputSchema: schema,
        targetCount: 2,
        mode: 'new_run',
        model: 'deepseek-v4-pro',
      }),
      8_000,
      'initial Bricks workflow wall-clock abort',
    );
    assert.ok(aborts > 0, 'workflow planning/brief fetch was aborted');
    const stored = await getRun(run.id);
    assert.equal(stored?.status, 'completed');
    const completed = events.find(
      (event) => event.event === 'deep_research_completed',
    );
    assert.ok(completed, 'wall-clock cap completes with partial/empty results');
    const coverage = events.find(
      (event) => event.event === 'coverage_review_completed',
    );
    assert.ok(coverage);
    assert.match(String(coverage.reason), /wall-clock cap/);
  } finally {
    unregisterRunListener(run.id);
    globalThis.fetch = originalFetch;
  }
}

async function testClientStopIsNotLabeledWallClock(): Promise<void> {
  process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = '60000';
  const originalFetch = globalThis.fetch;
  const controller = new AbortController();
  let aborts = 0;
  globalThis.fetch = (async (
    _input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    controller.abort();
    return rejectOnAbort(init, () => {
      aborts += 1;
    });
  }) as typeof fetch;

  const run = await createRun('Find coffee roasters');
  const events: DeepResearchEvent[] = [];
  registerRunListener(run.id, (event) => events.push(event));
  try {
    const result = await withTimeout(
      runBricksContinuation({
        runId: run.id,
        goal: 'Find coffee roasters',
        outputSchema: schema,
        baseOutputSchema: schema,
        existingRecords,
        targetCount: 4,
        mode: 'more_records',
        model: 'deepseek-v4-pro',
        signal: controller.signal,
      }),
      5_000,
      'client stop during Bricks continuation',
    );
    assert.equal(result.totalRecords, 2);
    assert.ok(aborts > 0, 'fetch observed the client stop signal');
    const coverage = events.find(
      (event) => event.event === 'coverage_review_completed',
    );
    assert.ok(coverage);
    assert.match(
      String(coverage.reason),
      /stopped/i,
      'client stop is reported as stopped, not wall-clock expiry',
    );
    assert.doesNotMatch(String(coverage.reason), /wall-clock/i);
  } finally {
    unregisterRunListener(run.id);
    globalThis.fetch = originalFetch;
  }
}

async function testCoverageReviewerClientStopReason(): Promise<void> {
  const controller = new AbortController();
  controller.abort();
  const result = await reviewCoverage({
    goal: 'Find coffee roasters',
    outputSchema: schema,
    targetCount: 4,
    records: existingRecords,
    sourceDigests: [],
    reSpinNumber: 0,
    maxRespins: 2,
    abortSignal: controller.signal,
  });
  assert.match(
    result.reason,
    /stopped/i,
    'a client stop reaching the Coverage Reviewer is not labeled wall-clock expiry',
  );
  assert.doesNotMatch(result.reason, /wall-clock/i);
}

async function testWorkflowClientStopIsNotLabeledWallClock(): Promise<void> {
  process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = '60000';
  const originalFetch = globalThis.fetch;
  const controller = new AbortController();
  let aborts = 0;
  globalThis.fetch = (async (
    _input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    controller.abort();
    return rejectOnAbort(init, () => {
      aborts += 1;
    });
  }) as typeof fetch;

  const run = await createRun('Find coffee roasters');
  await updateRun(run.id, { status: 'schema_proposed', outputSchema: schema });
  await replaceRunMessages(run.id, [
    { role: 'user', content: 'Find coffee roasters' },
    { role: 'assistant', content: 'Here is the proposed schema.' },
  ]);
  const events: DeepResearchEvent[] = [];
  registerRunListener(run.id, (event) => events.push(event));
  try {
    await withTimeout(
      executeDeepResearchRun({
        runId: run.id,
        goal: 'Find coffee roasters',
        outputSchema: schema,
        baseOutputSchema: schema,
        targetCount: 2,
        mode: 'new_run',
        model: 'deepseek-v4-pro',
        signal: controller.signal,
      }),
      8_000,
      'client stop during initial workflow',
    );
    assert.ok(aborts > 0, 'workflow fetch observed the client stop signal');
    const coverage = events.find(
      (event) => event.event === 'coverage_review_completed',
    );
    assert.ok(coverage);
    assert.match(
      String(coverage.reason),
      /stopped/i,
      'workflow client stop is reported as stopped, not wall-clock expiry',
    );
    assert.doesNotMatch(String(coverage.reason), /wall-clock/i);
  } finally {
    unregisterRunListener(run.id);
    globalThis.fetch = originalFetch;
  }
}

async function testDirectSearchSubAgentWallClockAbort(): Promise<void> {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  let aborts = 0;
  globalThis.fetch = (async (
    _input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    fetchCalls += 1;
    return rejectOnAbort(init, () => {
      aborts += 1;
    });
  }) as typeof fetch;

  const run = await createRun('Find coffee roasters');
  const events: DeepResearchEvent[] = [];
  registerRunListener(run.id, (event) => events.push(event));
  try {
    const result = await withTimeout(
      runSearchSubAgent({
        runId: run.id,
        goal: 'Find coffee roasters',
        outputSchema: schema,
        assignment: {
          agentId: 'web-search-1',
          sourceName: 'web-search',
          name: 'Web search',
          label: 'Web search',
          description: 'Web search',
          instructions: 'Search the web.',
          queryHint: 'coffee roasters',
        },
        recordTarget: 2,
        maxToolCalls: 2,
        round: 0,
        reSpinNumber: 0,
        deadline: Date.now() + 1_500,
        model: 'deepseek-v4-pro',
      }),
      5_000,
      'direct Search Sub-Agent wall-clock abort',
    );
    assert.equal(fetchCalls, 1);
    assert.ok(aborts > 0, 'direct Search Sub-Agent fetch was aborted by the deadline');
    assert.match(String(result.error ?? ''), /wall-clock/i);
    const failed = events.find(
      (event) => event.event === 'search_sub_agent_failed',
    );
    assert.ok(failed);
    assert.match(String(failed.error), /wall-clock/i);
  } finally {
    unregisterRunListener(run.id);
    globalThis.fetch = originalFetch;
  }
}

async function testDirectSearchSubAgentClientStop(): Promise<void> {
  const originalFetch = globalThis.fetch;
  const controller = new AbortController();
  let fetchCalls = 0;
  let aborts = 0;
  globalThis.fetch = (async (
    _input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    fetchCalls += 1;
    controller.abort();
    return rejectOnAbort(init, () => {
      aborts += 1;
    });
  }) as typeof fetch;

  const run = await createRun('Find coffee roasters');
  const events: DeepResearchEvent[] = [];
  registerRunListener(run.id, (event) => events.push(event));
  try {
    const result = await withTimeout(
      runSearchSubAgent({
        runId: run.id,
        goal: 'Find coffee roasters',
        outputSchema: schema,
        assignment: {
          agentId: 'web-search-1',
          sourceName: 'web-search',
          name: 'Web search',
          label: 'Web search',
          description: 'Web search',
          instructions: 'Search the web.',
          queryHint: 'coffee roasters',
        },
        recordTarget: 2,
        maxToolCalls: 2,
        round: 0,
        reSpinNumber: 0,
        deadline: Date.now() + 60_000,
        abortSignal: controller.signal,
        model: 'deepseek-v4-pro',
      }),
      5_000,
      'direct Search Sub-Agent client stop',
    );
    assert.equal(fetchCalls, 1);
    assert.ok(aborts > 0, 'direct Search Sub-Agent fetch observed the client stop');
    assert.match(String(result.error ?? ''), /stopped/i);
    assert.doesNotMatch(String(result.error ?? ''), /wall-clock/i);
    const failed = events.find(
      (event) => event.event === 'search_sub_agent_failed',
    );
    assert.ok(failed);
    assert.match(String(failed.error), /stopped/i);
    assert.doesNotMatch(String(failed.error), /wall-clock/i);
  } finally {
    unregisterRunListener(run.id);
    globalThis.fetch = originalFetch;
  }
}

function installWorkflowCoverageMock(decision: 'research_more' | 'sufficient'): void {
  const originalFetch = globalThis.fetch;
  const restore = () => {
    globalThis.fetch = originalFetch;
  };
  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/api/ai/v1/chat/completions/stream')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<
        string,
        unknown
      >;
      const system = systemText(body);
      if (system.includes('planning one Deep Research Run')) {
        return sseText(
          JSON.stringify({
            sourceNames: ['web-search'],
            reason: 'General web search.',
          }),
        );
      }
      if (
        system.includes('Speak briefly and concretely') ||
        system.includes('Write 2-4 sentences')
      ) {
        return sseText('I will search the web for the requested table.');
      }
      if (system.includes('You are a Search Sub-Agent for Bricks')) {
        return sseText('No matching records found.');
      }
      return sseText('Working.');
    }
    if (url.endsWith('/chat/completions')) {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl-coverage',
          object: 'chat.completion',
          created: 0,
          model: 'deepseek-v4-pro',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  decision,
                  reason: 'Need more coverage.',
                }),
              },
              finish_reason: 'stop',
              logprobs: null,
            },
          ],
          usage: {
            prompt_tokens: 0,
            completion_tokens: 0,
            total_tokens: 0,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected workflow mock URL: ${url}`);
  }) as typeof fetch;
  // Attach restore through a wrapper on the global so tests can clean up.
  (globalThis as unknown as { __restoreWorkflowMock?: () => void }).__restoreWorkflowMock =
    restore;
}

function restoreWorkflowMock(): void {
  const holder = globalThis as unknown as { __restoreWorkflowMock?: () => void };
  holder.__restoreWorkflowMock?.();
  delete holder.__restoreWorkflowMock;
}

async function testLateRoundWorkflowAbortEmitsFallback(): Promise<void> {
  for (const [label, reason, expected] of [
    ['client stop', undefined, /stopped/i],
    ['wall-clock', new WallClockTimeoutError(), /wall-clock cap/],
  ] as Array<[string, unknown, RegExp]>) {
    process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = '60000';
    installWorkflowCoverageMock('research_more');
    const run = await createRun('Find coffee roasters');
    await updateRun(run.id, {
      status: 'schema_proposed',
      outputSchema: schema,
    });
    const events: DeepResearchEvent[] = [];
    const controller = new AbortController();
    let aborted = false;
    registerRunListener(run.id, (event) => {
      events.push(event);
      if (
        !aborted &&
        event.event === 'coverage_review_completed' &&
        event.decision === 'research_more' &&
        event.reSpinNumber === 0
      ) {
        aborted = true;
        if (reason === undefined) controller.abort();
        else controller.abort(reason);
      }
    });
    try {
      await withTimeout(
        executeDeepResearchRun({
          runId: run.id,
          goal: 'Find coffee roasters',
          outputSchema: schema,
          targetCount: 2,
          mode: 'new_run',
          model: 'deepseek-v4-pro',
          signal: controller.signal,
        }),
        8_000,
        `late-round workflow ${label} fallback`,
      );
      const coverageEvents = events.filter(
        (event) => event.event === 'coverage_review_completed',
      );
      assert.equal(
        coverageEvents.length,
        2,
        `late-round ${label} emits a fallback coverage event after research_more`,
      );
      assert.equal(coverageEvents[0].decision, 'research_more');
      assert.equal(coverageEvents[1].decision, 'sufficient');
      assert.equal(coverageEvents[1].reSpinNumber, 1);
      assert.match(
        String(coverageEvents[1].reason),
        expected,
        `late-round ${label} fallback reason is accurate`,
      );
    } finally {
      unregisterRunListener(run.id);
      restoreWorkflowMock();
    }
  }
}

async function testLateRoundFinalRoundAbortNearDeadlineEmitsStoppedFallback(): Promise<void> {
  const savedRespins = process.env.DEEP_RESEARCH_MAX_RESPINS;
  process.env.DEEP_RESEARCH_MAX_RESPINS = '0';
  process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = '4500';
  installWorkflowCoverageMock('research_more');
  const run = await createRun('Find coffee roasters');
  await updateRun(run.id, {
    status: 'schema_proposed',
    outputSchema: schema,
  });
  const events: DeepResearchEvent[] = [];
  const controller = new AbortController();
  let aborted = false;
  registerRunListener(run.id, (event) => {
    events.push(event);
    if (
      !aborted &&
      event.event === 'coverage_review_completed' &&
      event.decision === 'research_more' &&
      event.reSpinNumber === 0
    ) {
      aborted = true;
      controller.abort();
    }
  });
  try {
    await withTimeout(
      executeDeepResearchRun({
        runId: run.id,
        goal: 'Find coffee roasters',
        outputSchema: schema,
        targetCount: 2,
        mode: 'new_run',
        model: 'deepseek-v4-pro',
        signal: controller.signal,
      }),
      8_000,
      'late-round final-round abort + near-deadline fallback',
    );
    const coverageEvents = events.filter(
      (event) => event.event === 'coverage_review_completed',
    );
    assert.equal(
      coverageEvents.length,
      2,
      'final-round abort near deadline emits fallback after research_more',
    );
    assert.equal(coverageEvents[0].decision, 'research_more');
    assert.equal(coverageEvents[1].decision, 'sufficient');
    assert.equal(coverageEvents[1].reSpinNumber, 1);
    assert.match(
      String(coverageEvents[1].reason),
      /stopped/i,
      'client stop wins over the near-deadline wall-clock label and final-round break',
    );
    assert.doesNotMatch(String(coverageEvents[1].reason), /wall-clock/i);
  } finally {
    unregisterRunListener(run.id);
    restoreWorkflowMock();
    if (savedCap === undefined) delete process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
    else process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = savedCap;
    if (savedRespins === undefined) delete process.env.DEEP_RESEARCH_MAX_RESPINS;
    else process.env.DEEP_RESEARCH_MAX_RESPINS = savedRespins;
  }
}

async function testLateRoundWorkflowNearDeadlineEmitsFallback(): Promise<void> {
  process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = '4500';
  installWorkflowCoverageMock('research_more');
  const run = await createRun('Find coffee roasters');
  await updateRun(run.id, {
    status: 'schema_proposed',
    outputSchema: schema,
  });
  const events: DeepResearchEvent[] = [];
  registerRunListener(run.id, (event) => events.push(event));
  try {
    await withTimeout(
      executeDeepResearchRun({
        runId: run.id,
        goal: 'Find coffee roasters',
        outputSchema: schema,
        targetCount: 2,
        mode: 'new_run',
        model: 'deepseek-v4-pro',
      }),
      8_000,
      'late-round workflow <5s fallback',
    );
    const coverageEvents = events.filter(
      (event) => event.event === 'coverage_review_completed',
    );
    assert.equal(
      coverageEvents.length,
      2,
      'breaking before another round due to <5000ms remaining emits a fallback coverage event',
    );
    assert.equal(coverageEvents[0].decision, 'research_more');
    assert.equal(coverageEvents[1].decision, 'sufficient');
    assert.equal(coverageEvents[1].reSpinNumber, 1);
    assert.match(
      String(coverageEvents[1].reason),
      /wall-clock cap/,
      'near-deadline fallback reports the wall-clock cap',
    );
  } finally {
    unregisterRunListener(run.id);
    restoreWorkflowMock();
    if (savedCap === undefined) delete process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
    else process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = savedCap;
  }
}

async function main(): Promise<void> {
  process.env.PGLITE_SOCKET_PORT = String(await freePort());
  try {
    await testWallClockAbortsPlanAndBrief();
    await testBricksContinuationWallClockCapThreadsThroughPipeline();
    await testBricksContinuationEarlyLoopInterruptionEmitsSnapshot();
    await testClientStopIsNotLabeledWallClock();
    await testCoverageReviewerClientStopReason();
    await testWorkflowClientStopIsNotLabeledWallClock();
    await testDirectSearchSubAgentWallClockAbort();
    await testDirectSearchSubAgentClientStop();
    await testWallClockAbortsCoverageReview();
    await testWallClockAbortsInitialWorkflow();
    await testLateRoundWorkflowAbortEmitsFallback();
    await testLateRoundFinalRoundAbortNearDeadlineEmitsStoppedFallback();
    await testLateRoundWorkflowNearDeadlineEmitsFallback();
    console.log('deep-research wall-clock tests passed');
  } finally {
    await stopLocalPgliteSocket();
    await closeDbClient();
    fs.rmSync(tempDataDir, { recursive: true, force: true });
    if (savedPgliteSocketPort === undefined) {
      delete process.env.PGLITE_SOCKET_PORT;
    } else {
      process.env.PGLITE_SOCKET_PORT = savedPgliteSocketPort;
    }
    if (savedCap === undefined) delete process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
    else process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = savedCap;
    if (savedSelfBaseUrl === undefined) delete process.env.SELF_BASE_URL;
    else process.env.SELF_BASE_URL = savedSelfBaseUrl;
    if (savedModel === undefined) delete process.env.DEEP_RESEARCH_MODEL;
    else process.env.DEEP_RESEARCH_MODEL = savedModel;
    if (savedOllamaUrl === undefined) delete process.env.OLLAMA_BASE_URL;
    else process.env.OLLAMA_BASE_URL = savedOllamaUrl;
    if (savedPgliteDataDir === undefined) delete process.env.PGLITE_DATA_DIR;
    else process.env.PGLITE_DATA_DIR = savedPgliteDataDir;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
