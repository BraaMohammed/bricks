import { registerRunListener, unregisterRunListener } from '../../lib/deep-research/event-bus';
import type {
  DeepResearchEvent,
  OutputSchema,
  ResearchRecord,
} from '../../lib/deep-research/types';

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
