import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDbClient } from '../../lib/db/client';
import { registerRunListener, unregisterRunListener } from '../../lib/deep-research/event-bus';
import { stopLocalPgliteSocket } from '../../lib/deep-research/storage';
import type {
  DeepResearchEvent,
  OutputSchema,
  ResearchRecord,
} from '../../lib/deep-research/types';
import { freePort } from './free-port';

export const schema: OutputSchema = {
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
function sse(frames: unknown[]): Response {
  return new Response(
    frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') +
      'data: [DONE]\n\n',
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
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

function orchestratorStream(
  body: Record<string, unknown>,
  alwaysToolCall: boolean,
  toolCallCount = 1,
  toolArgs?: Record<string, unknown>,
): Response {
  const messages = Array.isArray(body.messages)
    ? (body.messages as Array<{ role?: string }>)
    : [];
  const last = messages[messages.length - 1];
  if (
    toolCallCount <= 0 ||
    (last?.role === 'tool' && !alwaysToolCall)
  ) {
    return sse([
      {
        id: 'chatcmpl-orch',
        object: 'chat.completion.chunk',
        created: 0,
        model: 'deepseek-v4-pro',
        choices: [
          {
            index: 0,
            delta: { role: 'assistant', content: 'Done researching.' },
            finish_reason: null,
          },
        ],
      },
      {
        id: 'chatcmpl-orch',
        object: 'chat.completion.chunk',
        created: 0,
        model: 'deepseek-v4-pro',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      },
    ]);
  }
  const args = toolArgs ?? {
    prompt: 'Find additional unique coffee roasters',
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
  const toolCalls = Array.from({ length: toolCallCount }, (_, index) => ({
    index,
    id: `call_orch_${index + 1}`,
    type: 'function',
    function: {
      name: 'agentic_search',
      arguments: JSON.stringify(args),
    },
  }));
  return sse([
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
            tool_calls: toolCalls,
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

interface ParallelScenario {
  records: ResearchRecord[];
  status: 'completed' | 'cancelled' | 'processing';
  isActive: boolean;
  createStatus?: number;
  alwaysToolCall?: boolean;
  toolCallCount?: number;
  createSequence?: number[];
  hangOrchestrator?: boolean;
  hangProvider?: boolean;
  onEventsRequest?: () => void;
  roundToolCallCounts?: number[];
  roundToolArgs?: Array<Record<string, unknown> | undefined>;
  orchestratorStatus?: number;
}

export function installParallelFetch(scenario: ParallelScenario) {
  const originalFetch = globalThis.fetch;
  let createCalls = 0;
  const createBodies: Array<Record<string, unknown> | undefined> = [];
  let orchestratorCalls = 0;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (url.includes('/api/ai/v1/chat/completions/stream')) {
      orchestratorCalls += 1;
      if (scenario.orchestratorStatus && scenario.orchestratorStatus >= 400) {
        return new Response(
          JSON.stringify({ error: { message: 'orchestrator unavailable' } }),
          {
            status: scenario.orchestratorStatus,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }
      if (scenario.hangOrchestrator) return rejectOnAbort(init);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<
        string,
        unknown
      >;
      return orchestratorStream(
        body,
        Boolean(scenario.alwaysToolCall),
        scenario.roundToolCallCounts?.[orchestratorCalls - 1] ??
          scenario.toolCallCount ??
          1,
        scenario.roundToolArgs?.[orchestratorCalls - 1],
      );
    }
    if (url === 'https://api.parallel.ai/v1/tasks/runs') {
      createCalls += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<
        string,
        unknown
      >;
      createBodies.push(body);
      const status =
        scenario.createSequence?.[createCalls - 1] ?? scenario.createStatus;
      if (status && status >= 400) {
        return new Response(
          JSON.stringify({ error: { message: 'provider unavailable' } }),
          {
            status,
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }
      return new Response(
        JSON.stringify({
          run_id: `run_parallel_${createCalls}`,
          interaction_id: `int_${createCalls}`,
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      );
    }
    const eventsMatch = url.match(
      /^https:\/\/api\.parallel\.ai\/v1\/tasks\/runs\/(run_parallel_\d+)\/events$/,
    );
    if (eventsMatch) {
      scenario.onEventsRequest?.();
      if (scenario.hangProvider) return rejectOnAbort(init);
      const event = {
        type: 'task_run.state',
        run: {
          status: scenario.status,
          is_active: scenario.isActive,
        },
        output: { content: { records: scenario.records } },
      };
      const body = `event: task_run.state\ndata: ${JSON.stringify(event)}\n\n`;
      return new Response(body, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }
    throw new Error(`Unexpected fetch URL in provider-loop test: ${url}`);
  }) as typeof fetch;

  return {
    calls: () => ({
      createCalls,
      orchestratorCalls,
      createBody: createBodies[createBodies.length - 1],
      createBodies,
    }),
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

export async function withEvents(
  runId: string,
): Promise<{ events: DeepResearchEvent[]; stop: () => void }> {
  const events: DeepResearchEvent[] = [];
  registerRunListener(runId, (event) => events.push(event));
  return {
    events,
    stop: () => unregisterRunListener(runId),
  };
}

export type EnvSnapshot = Record<string, string | undefined>;

export function captureEnv(keys: readonly string[]): EnvSnapshot {
  const snapshot: EnvSnapshot = {};
  for (const key of keys) snapshot[key] = process.env[key];
  return snapshot;
}

export function restoreEnv(snapshot: EnvSnapshot): void {
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

export async function withEnv<T>(
  values: Record<string, string | undefined>,
  fn: () => Promise<T>,
): Promise<T> {
  const snapshot = captureEnv(Object.keys(values));
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    restoreEnv(snapshot);
  }
}

const PROVIDER_LOOP_TEST_ENV_KEYS = [
  'PARALLEL_API_KEY',
  'FIRECRAWL_KEY',
  'FIRECRAWL_POLL_INTERVAL_MS',
  'SELF_BASE_URL',
  'DEEP_RESEARCH_MODEL',
  'DEEP_RESEARCH_HOSTED_MAX_MS',
  'DEEP_RESEARCH_MAX_WALL_CLOCK_MS',
  'PGLITE_DATA_DIR',
  'PGLITE_SOCKET_PORT',
] as const;

export function createProviderLoopTestRuntime(options: {
  tempPrefix: string;
  env?: Record<string, string>;
}) {
  const env = options.env ?? {};
  const saved = captureEnv([
    ...PROVIDER_LOOP_TEST_ENV_KEYS,
    ...Object.keys(env),
  ]);
  const tempDataDir = fs.mkdtempSync(
    path.join(os.tmpdir(), options.tempPrefix),
  );
  process.env.PGLITE_DATA_DIR = tempDataDir;
  for (const [key, value] of Object.entries(env)) process.env[key] = value;
  return {
    async setup(): Promise<void> {
      process.env.PGLITE_SOCKET_PORT = String(await freePort());
    },
    async teardown(): Promise<void> {
      await stopLocalPgliteSocket();
      await closeDbClient();
      fs.rmSync(tempDataDir, { recursive: true, force: true });
      restoreEnv(saved);
    },
  };
}

function orchestratorToolCallsResponse(toolCallCount: number): Response {
  const args = {
    prompt: 'Find coffee roasters',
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
  const toolCalls = Array.from({ length: toolCallCount }, (_unused, index) => ({
    index,
    id: `call_firecrawl_abort_${index + 1}`,
    type: 'function',
    function: { name: 'agentic_search', arguments: JSON.stringify(args) },
  }));
  return sse([
    {
      id: 'chatcmpl-orch-abort',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'deepseek-v4-pro',
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            content: null,
            tool_calls: toolCalls,
          },
          finish_reason: null,
        },
      ],
    },
    {
      id: 'chatcmpl-orch-abort',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'deepseek-v4-pro',
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
    },
  ]);
}

export function installHangingFirecrawlFetch(options: {
  toolCallCount: number;
  mode?: 'reject-on-abort' | 'error-body';
}) {
  const { toolCallCount, mode = 'reject-on-abort' } = options;
  const originalFetch = globalThis.fetch;
  let createCalls = 0;
  let aborted = 0;
  let markAllStarted: (() => void) | undefined;
  const allStarted = new Promise<void>((resolve) => {
    markAllStarted = resolve;
  });
  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const url = String(input);
    if (url.includes('/api/ai/v1/chat/completions/stream')) {
      return orchestratorToolCallsResponse(toolCallCount);
    }
    if (url === 'https://api.firecrawl.dev/v2/agent') {
      createCalls += 1;
      if (createCalls === toolCallCount) markAllStarted?.();
      if (mode === 'error-body') {
        return new Response(
          new ReadableStream<Uint8Array>({
            start() {
              // Stay open until readResponseErrorSnippet cancels on outer abort.
            },
          }),
          { status: 503, headers: { 'Content-Type': 'text/plain' } },
        );
      }
      return await new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        const fail = () => {
          aborted += 1;
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        };
        if (signal?.aborted) {
          fail();
          return;
        }
        signal?.addEventListener('abort', fail, { once: true });
      });
    }
    throw new Error(`Unexpected URL in Firecrawl abort test: ${url}`);
  }) as typeof fetch;
  return {
    calls: () => ({ createCalls, aborted }),
    allStarted,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}

export function assertAuthoritativeFinalSnapshots(
  events: DeepResearchEvent[],
  expectedCount: number,
): void {
  const readyEvents = events.filter(
    (event) => event.event === 'table_records_ready',
  );
  assert.equal(
    readyEvents.length,
    1,
    'provider loop must emit exactly one final table_records_ready',
  );
  const ready = readyEvents[0];
  assert.equal(ready.records.length, expectedCount);
  const progressEvents = events.filter(
    (event) => event.event === 'table_records_progress',
  );
  assert.ok(
    progressEvents.length >= 1,
    'provider loop must emit a final table_records_progress snapshot',
  );
  const finalProgress = progressEvents[progressEvents.length - 1];
  assert.ok(
    events.indexOf(ready) < events.lastIndexOf(finalProgress),
    'table_records_ready must precede the final table_records_progress',
  );
  assert.equal(finalProgress.count, expectedCount);
  assert.equal(finalProgress.records.length, expectedCount);
}
