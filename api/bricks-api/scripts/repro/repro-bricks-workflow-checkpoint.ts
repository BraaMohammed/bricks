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

const saveCalls: unknown[][] = [];
injectMock('../../lib/deep-research/repository.ts', {
  replaceRunRecords: async (_runId: string, records: unknown[]) => {
    saveCalls.push(records);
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
  getDeepResearchSignal: () => undefined,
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

injectMock('../../lib/deep-research/search-sub-agent.ts', {
  runSearchSubAgent: async () => ({
    agentId: 'agent-1',
    sourceName: 'Stub Source',
    records: [{ name: 'Alpha' }, { name: 'Beta' }],
    summary: 'Found two records.',
  }),
});

injectMock('../../lib/deep-research/coverage-reviewer.ts', {
  reviewCoverage: async () => ({
    decision: 'sufficient',
    reason: 'Enough records.',
    reSpinNumber: 0,
  }),
});

async function main() {
  const { deepResearchWorkflow } = await import(
    '../../lib/deep-research/workflow'
  );

  const run = await deepResearchWorkflow.createRun();
  const result = await run.start({
    inputData: {
      runId: 'repro-bricks-run',
      goal: 'stub goal',
      outputSchema: {
        fields: [{ name: 'name', description: 'Company name' }],
        identityColumns: ['name'],
        sampleRows: [{ name: 'Example name 1' }],
      },
      targetCount: 50,
    },
  });

  assert.equal(result.status, 'success');

  const progressIndex = emitted.findIndex(
    (event) => (event as { event?: string }).event === 'table_records_progress',
  );
  assert.ok(
    progressIndex >= 0,
    'a table_records_progress event must be emitted when the sub-agent resolves',
  );
  const progress = emitted[progressIndex] as {
    count: number;
    records: { name: string }[];
  };
  assert.equal(progress.count, 2);
  assert.deepEqual(progress.records, [{ name: 'Alpha' }, { name: 'Beta' }]);

  const readyIndex = emitted.findIndex(
    (event) => (event as { event?: string }).event === 'table_records_ready',
  );
  assert.ok(readyIndex >= 0, 'the final table_records_ready must still be emitted');
  assert.ok(
    progressIndex < readyIndex,
    'the per-batch checkpoint must happen before the final Table Builder persist',
  );
  assert.deepEqual(saveCalls[0], [{ name: 'Alpha' }, { name: 'Beta' }]);
  assert.ok(saveCalls.length >= 2, 'the final Table Builder persist stays as-is');

  console.log(
    'PASS: bricks workflow checkpoints each sub-agent batch via replaceRunRecords + table_records_progress',
  );
}

main().catch((err) => {
  console.error(String(err));
  process.exitCode = 1;
});
