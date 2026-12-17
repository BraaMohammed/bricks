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

let activeSaves = 0;
let maxActiveSaves = 0;
const savedSnapshots: { name: string }[][] = [];
let releaseFirstSave: () => void = () => {};
const firstSaveGate = new Promise<void>((resolve) => {
  releaseFirstSave = resolve;
});
let firstSaveStarted: () => void = () => {};
const firstSaveEntered = new Promise<void>((resolve) => {
  firstSaveStarted = resolve;
});
let saveCalls = 0;

injectMock('../../lib/deep-research/repository.ts', {
  replaceRunRecords: async (_runId: string, records: { name: string }[]) => {
    activeSaves += 1;
    maxActiveSaves = Math.max(maxActiveSaves, activeSaves);
    saveCalls += 1;
    if (saveCalls === 1) {
      firstSaveStarted();
      await firstSaveGate;
    }
    savedSnapshots.push(JSON.parse(JSON.stringify(records)));
    activeSaves -= 1;
  },
});

injectMock('../../lib/deep-research/event-bus.ts', {
  emitRunEvent: () => {},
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
  getDeepResearchSignal: () => undefined,
});

injectMock('../../lib/deep-research/orchestrator.ts', {
  planResearchSources: async () => [
    {
      agentId: 'agent-a',
      sourceName: 'Source A',
      name: 'source-a',
      label: 'Source A',
      description: 'A',
      instructions: 'Find A.',
      queryHint: 'a',
    },
    {
      agentId: 'agent-b',
      sourceName: 'Source B',
      name: 'source-b',
      label: 'Source B',
      description: 'B',
      instructions: 'Find B.',
      queryHint: 'b',
    },
  ],
  streamOpeningBrief: async () => {},
});

injectMock('../../lib/deep-research/search-sub-agent.ts', {
  runSearchSubAgent: async (context: {
    assignment: { sourceName: string };
  }) => ({
    agentId: context.assignment.sourceName,
    sourceName: context.assignment.sourceName,
    records: [
      {
        name: context.assignment.sourceName === 'Source A' ? 'Alpha' : 'Beta',
      },
    ],
    summary: 'ok',
  }),
});

injectMock('../../lib/deep-research/coverage-reviewer.ts', {
  reviewCoverage: async () => ({
    decision: 'sufficient',
    reason: 'Enough.',
    reSpinNumber: 0,
  }),
});

async function main() {
  const { deepResearchWorkflow } = await import(
    '../../lib/deep-research/workflow'
  );
  const run = await deepResearchWorkflow.createRun();
  const runPromise = run.start({
    inputData: {
      runId: 'repro-workflow-concurrent',
      goal: 'stub goal',
      outputSchema: {
        fields: [{ name: 'name', description: 'Company name' }],
        identityColumns: ['name'],
        sampleRows: [{ name: 'Example name 1' }],
      },
      targetCount: 10,
    },
  });
  await firstSaveEntered;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(
    maxActiveSaves,
    1,
    `parallel source checkpoints must not overlap while the first save is held; max was ${maxActiveSaves}`,
  );
  releaseFirstSave();
  const result = await runPromise;
  assert.equal(result.status, 'success', `workflow should succeed: ${JSON.stringify(result)}`);
  assert.equal(
    maxActiveSaves,
    1,
    `parallel source checkpoints must not overlap replaceRunRecords; max was ${maxActiveSaves}`,
  );
  assert.deepEqual(
    savedSnapshots[savedSnapshots.length - 1].map((row) => row.name).sort(),
    ['Alpha', 'Beta'],
    'final checkpoint/persist snapshot must include Records from both sources',
  );
  console.log(
    'PASS: parallel workflow sources serialize record checkpoints without interleaving',
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
