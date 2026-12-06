import assert from 'node:assert/strict';

function injectMock(
  specifier: string,
  mockExports: Record<string, unknown>,
): void {
  const filename = require.resolve(specifier) as string;
  const MockModule = require('node:module') as {
    new (id: string): { exports: unknown; loaded: boolean; filename: string };
  };
  const mockModule = new MockModule(filename);
  mockModule.exports = mockExports;
  mockModule.loaded = true;
  mockModule.filename = filename;
  (require.cache as Record<string, unknown>)[filename] = mockModule;
}

let llmTurn = 0;
injectMock('../../lib/deep-research/llm.ts', {
  streamChat: async (input: {
    abortSignal?: AbortSignal;
    onTextDelta?: (delta: string) => void;
  }) => {
    llmTurn += 1;
    if (llmTurn === 1) {
      return {
        text: '',
        toolCalls: [
          {
            id: 'call_1',
            name: 'save_records',
            arguments: JSON.stringify({
              records: [{ name: 'Alpha' }, { name: 'Beta' }],
            }),
          },
          {
            id: 'call_2',
            name: 'web_search',
            arguments: JSON.stringify({ query: 'hang until abort' }),
          },
        ],
      };
    }
    return new Promise((_resolve, reject) => {
      const signal = input.abortSignal;
      if (signal?.aborted) {
        reject(signal.reason ?? new Error('aborted'));
        return;
      }
      signal?.addEventListener(
        'abort',
        () => reject(signal.reason ?? new Error('aborted')),
        { once: true },
      );
    });
  },
  extractJsonValue: () => null,
});

let webSearchCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (
  input: string | URL | Request,
  init?: RequestInit,
) => {
  if (String(input).includes('/api/search')) {
    webSearchCalls += 1;
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) {
        reject(signal.reason ?? new Error('aborted'));
        return;
      }
      signal?.addEventListener(
        'abort',
        () => reject(signal.reason ?? new Error('aborted')),
        { once: true },
      );
    });
  }
  return realFetch(input, init);
}) as typeof fetch;

const savedBatches: unknown[][] = [];
injectMock('../../lib/deep-research/repository.ts', {
  replaceRunRecords: async (_runId: string, records: unknown[]) => {
    savedBatches.push(records);
  },
});

const emitted: unknown[] = [];
injectMock('../../lib/deep-research/event-bus.ts', {
  emitRunEvent: (_runId: string, event: unknown) => {
    emitted.push(event);
  },
});

injectMock('../../lib/deep-research/env.ts', {
  getDeepResearchCaps: () => ({
    maxSources: 6,
    maxToolCallsPerSubAgent: 8,
    maxRecords: 150,
    maxRespins: 2,
    maxWallClockMs: 60_000,
    hostedMaxCallMs: 300_000,
  }),
  getSelfBaseUrl: () => 'http://127.0.0.1:3000',
});

injectMock('../../lib/deep-research/orchestrator.ts', {
  planResearchSources: async () => [
    {
      agentId: 'agent-1',
      sourceName: 'Stub Source',
      name: 'stub',
      label: 'Stub',
      description: 'A stub Research Source.',
      instructions: 'Find records.',
      queryHint: 'stub query',
    },
  ],
  streamOpeningBrief: async () => {},
});

let coverageReviews = 0;
injectMock('../../lib/deep-research/coverage-reviewer.ts', {
  reviewCoverage: async () => {
    coverageReviews += 1;
    return { decision: 'sufficient', reason: 'Enough.', reSpinNumber: 0 };
  },
});

async function main() {
  const { deepResearchWorkflow } = await import(
    '../../lib/deep-research/workflow'
  );

  const abortController = new AbortController();
  const startedAt = Date.now();

  const started = deepResearchWorkflow
    .createRun()
    .then((run) =>
      run.start({
        inputData: {
          runId: 'repro-abort-run',
          goal: 'stub goal',
          outputSchema: {
            fields: [{ name: 'name', description: 'Company name' }],
            identityColumns: ['name'],
            sampleRows: [{ name: 'Example name 1' }],
          },
          targetCount: 50,
          abortSignal: abortController.signal,
        },
      }),
    );

  setTimeout(() => abortController.abort(), 200);

  const result = await started;
  const elapsed = Date.now() - startedAt;

  assert.ok(
    elapsed < 10_000,
    `the run must settle promptly after the client aborts, not after the wall-clock cap (took ${elapsed}ms)`,
  );
  assert.ok(webSearchCalls >= 1, 'the case must not be vacuous: the sub-agent must have entered a hung call');
  assert.ok(
    result.status !== 'success',
    `an aborted run must not complete; got status "${result.status}"`,
  );
  assert.equal(
    coverageReviews,
    0,
    'the Coverage Reviewer must not run after a client abort',
  );
  assert.ok(
    savedBatches.some(
      (batch) =>
        JSON.stringify(batch) ===
        JSON.stringify([{ name: 'Alpha' }, { name: 'Beta' }]),
    ),
    `checkpointed records must remain in the DB after the abort; got ${JSON.stringify(savedBatches)}`,
  );

  console.log(
    `PASS: client abort settles the bricks workflow in ${elapsed}ms as failed while keeping checkpointed records`,
  );
}

main().catch((err) => {
  console.error(String(err));
  process.exitCode = 1;
});
