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

let activeController: AbortController | undefined;
let abortDuringStart = true;
let startCalls = 0;
let updateCalls: { patch: Record<string, unknown> }[] = [];
const emitted: Record<string, unknown>[] = [];

injectMock('../../lib/deep-research/mastra.ts', {
  getDeepResearchMastra: async () => ({
    getWorkflow: () => ({
      createRun: async () => ({
        start: async () => {
          startCalls += 1;
          if (abortDuringStart) {
            // Simulate a client Stop/abort landing during or right after table
            // building, yet the workflow still returning success.
            activeController?.abort(new Error('Deep Research Run stopped by the client'));
          }
          return { status: 'success', result: { totalRecords: 2 } };
        },
      }),
    }),
  }),
});

injectMock('../../lib/deep-research/env.ts', {
  runWithDeepResearchModel: <T>(_model: string | undefined, fn: () => T): T => fn(),
  runWithDeepResearchSignal: <T>(_signal: AbortSignal | undefined, fn: () => T): T => fn(),
  getDeepResearchCaps: () => ({
    maxSources: 6,
    maxToolCallsPerSubAgent: 8,
    maxRecords: 150,
    maxRespins: 2,
    maxWallClockMs: 60_000,
    hostedMaxCallMs: 300_000,
  }),
});

injectMock('../../lib/deep-research/repository.ts', {
  updateRun: async (_id: string, patch: Record<string, unknown>) => {
    updateCalls.push({ patch });
  },
});

injectMock('../../lib/deep-research/event-bus.ts', {
  emitRunEvent: (_runId: string, event: unknown) => {
    emitted.push(event as Record<string, unknown>);
  },
});

async function main() {
  const { executeDeepResearchRun } = await import(
    '../../lib/deep-research/pipeline'
  );
  activeController = new AbortController();
  const originalLog = console.error;
  console.error = () => {};
  try {
    await executeDeepResearchRun({
      runId: 'run-bricks-abort-race',
      goal: 'goal',
      outputSchema: {
        fields: [{ name: 'name', description: 'Company name' }],
        identityColumns: ['name'],
        sampleRows: [],
      },
      targetCount: 10,
      signal: activeController.signal,
    });
  } finally {
    console.error = originalLog;
  }

  assert.equal(
    updateCalls[updateCalls.length - 1]?.patch.status,
    'failed',
    'client abort landing around workflow success must mark the run failed, never completed',
  );
  const failed = emitted.find((event) => event.event === 'deep_research_failed');
  assert.ok(failed, 'client abort race must emit deep_research_failed');
  assert.match(String(failed.error), /stopped by the client/i);
  assert.equal(
    emitted.some((event) => event.event === 'deep_research_completed'),
    false,
    'client abort race must never emit deep_research_completed',
  );

  // Bricks has no retry-once policy and never emits orchestratorFailed.
  abortDuringStart = false;
  activeController = new AbortController();
  updateCalls = [];
  emitted.length = 0;
  const startsBefore = startCalls;
  await executeDeepResearchRun({
    runId: 'run-bricks-normal',
    goal: 'goal',
    outputSchema: {
      fields: [{ name: 'name', description: 'Company name' }],
      identityColumns: ['name'],
      sampleRows: [],
    },
    targetCount: 10,
    signal: activeController.signal,
  });
  assert.equal(updateCalls[updateCalls.length - 1]?.patch.status, 'completed');
  const completed = emitted.find((event) => event.event === 'deep_research_completed');
  assert.ok(completed, 'normal bricks workflow must emit deep_research_completed');
  assert.equal(
    'orchestratorFailed' in completed && completed.orchestratorFailed !== undefined,
    false,
    'bricks workflow must never emit orchestratorFailed',
  );
  assert.equal(startCalls - startsBefore, 1, 'bricks workflow start must not be retried');

  console.log(
    'PASS: bricks pipeline aborts before completing, never retries, and never emits orchestratorFailed',
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
