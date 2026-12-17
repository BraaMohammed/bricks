import assert from 'node:assert/strict';

process.env.SELF_BASE_URL = 'http://127.0.0.1:3998';

const originalFetch = globalThis.fetch;
const requests: string[] = [];
let llmCalls = 0;
let mode: 'loop' | 'cap' | 'abort' = 'loop';
let searchCalls = 0;

function sse(payloads: unknown[]): Response {
  const body = payloads
    .map((payload) => `data: ${JSON.stringify(payload)}\n\n`)
    .join('') + 'data: [DONE]\n\n';
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function toolCallChunk(
  name: string,
  argumentsValue: Record<string, unknown>,
  id = 'call_1',
): unknown[] {
  return [
    {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                id,
                type: 'function',
                function: { name, arguments: JSON.stringify(argumentsValue) },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    },
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
  ];
}

globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const url = String(input);
  requests.push(url);
  const signal = init?.signal;
  if (url.includes('/api/ai/v1/chat/completions/stream')) {
    if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    llmCalls += 1;
    if (mode === 'cap') {
      return sse(toolCallChunk('web_search', { query: 'coffee' }, 'cap_1'));
    }
    if (llmCalls === 1) {
      return sse(toolCallChunk('web_search', { query: 'Berlin coffee roasters' }));
    }
    return sse(
      toolCallChunk(
        'save_records',
        { records: [{ name: 'Alpha Roasters' }] },
        'call_save',
      ),
    );
  }
  if (url.endsWith('/api/search')) {
    if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    searchCalls += 1;
    return new Response(
      JSON.stringify({
        results: [
          {
            title: 'Alpha Roasters',
            url: 'https://alpha.example.com',
            snippet: 'Berlin indie coffee roaster',
          },
        ],
        provider: 'mock-search',
        error: null,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }
  throw new Error(`unexpected fetch: ${url}`);
}) as typeof fetch;

const schema = {
  fields: [{ name: 'name', description: 'Company name' }],
  identityColumns: ['name'],
  sampleRows: [],
};
const assignment = {
  agentId: 'agent-web',
  sourceName: 'web-search',
  name: 'web-search',
  label: 'Web search',
  description: 'Web search source',
  instructions: 'Find coffee roasters.',
  queryHint: 'coffee roasters Berlin',
};

function context(overrides: Record<string, unknown> = {}) {
  return {
    runId: 'repro-subagent-loop',
    goal: 'Find indie coffee roasters in Berlin',
    outputSchema: schema,
    assignment,
    recordTarget: 5,
    maxToolCalls: 3,
    round: 0,
    reSpinNumber: 0,
    deadline: Date.now() + 15_000,
    ...overrides,
  };
}

async function main() {
  const { runSearchSubAgent } = await import(
    '../../lib/deep-research/search-sub-agent'
  );

  // Loop executes web_search tool call, then save_records and returns records.
  const loop = await runSearchSubAgent(context());
  assert.equal(llmCalls, 2, 'loop should run Orchestrator turn + save_records turn');
  assert.equal(searchCalls, 1, 'loop should execute web_search once');
  assert.equal(loop.records.length, 1);
  assert.equal(loop.records[0].name, 'Alpha Roasters');
  assert.equal(loop.error, undefined);
  assert.ok(
    requests.some((url) => url.endsWith('/api/search')),
    'loop test must exercise production self-call boundary',
  );

  // Tool-call cap stops additional external calls (maxToolCalls: 0).
  requests.length = 0;
  llmCalls = 0;
  searchCalls = 0;
  mode = 'cap';
  const capped = await runSearchSubAgent(context({ maxToolCalls: 0 }));
  assert.equal(llmCalls, 1, 'cap should stop after the first round');
  assert.equal(searchCalls, 0, 'maxToolCalls: 0 must not perform web_search');
  assert.equal(capped.records.length, 0);

  // Pre-aborted signal terminates without network and returns explicit error.
  requests.length = 0;
  llmCalls = 0;
  mode = 'abort';
  const abortedController = new AbortController();
  abortedController.abort(new Error('client stopped'));
  const aborted = await runSearchSubAgent(
    context({
      abortSignal: abortedController.signal,
    }),
  );
  assert.ok(aborted.error, 'aborted sub-agent should return an error');
  assert.match(String(aborted.error), /stopped|aborted/i);
  assert.equal(llmCalls, 0, 'pre-aborted sub-agent must not call LLM');
  assert.equal(searchCalls, 0, 'pre-aborted sub-agent must not call search');
  assert.equal(requests.length, 0, 'pre-aborted sub-agent must not make HTTP calls');

  console.log('PASS: runSearchSubAgent loop, tool-call cap, and abort paths verified');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    globalThis.fetch = originalFetch;
  });
