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

const emitted: Record<string, unknown>[] = [];
injectMock('../../lib/deep-research/event-bus.ts', {
  emitRunEvent: (_runId: string, event: unknown) => {
    emitted.push(event as Record<string, unknown>);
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
    records: [{ name: 'Alpha' }, { name: 'Beta' }, { name: 'Gamma' }],
    summary: 'Found three records.',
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
  const { snapshotRecordsForEvent } = await import(
    '../../../../src/lib/deepResearch/recordSnapshots'
  );
  const { deepResearchWorkflow } = await import(
    '../../lib/deep-research/workflow'
  );

  const run = await deepResearchWorkflow.createRun();
  const result = await run.start({
    inputData: {
      runId: 'repro-bricks-final-table',
      goal: 'stub goal',
      outputSchema: {
        fields: [{ name: 'name', description: 'Company name' }],
        identityColumns: ['name'],
        sampleRows: [{ name: 'Example name 1' }],
      },
      targetCount: 2,
    },
  });
  assert.equal(result.status, 'success');

  const persisted = saveCalls[saveCalls.length - 1] as { name: string }[];
  assert.deepEqual(persisted, [{ name: 'Alpha' }, { name: 'Beta' }]);

  const outputSchema = {
    fields: [{ name: 'name', description: 'Company name' }],
    identityColumns: ['name'],
    sampleRows: [],
  };
  let clientRecords: Record<string, string>[] = [];
  for (const event of emitted) {
    const replacement = snapshotRecordsForEvent(
      event as { event: string; records?: unknown },
      outputSchema,
    );
    if (replacement) clientRecords = replacement;
  }

  assert.deepEqual(
    clientRecords,
    persisted,
    `the client table built from the SSE stream must match the final persisted table; stream left ${JSON.stringify(
      clientRecords,
    )} vs persisted ${JSON.stringify(persisted)}`,
  );
  const finalProgress = [...emitted]
    .reverse()
    .find(
      (event) =>
        (event as { event?: string }).event === 'table_records_progress',
    ) as { records?: unknown } | undefined;
  assert.ok(finalProgress, 'table builder must emit a final progress snapshot');
  assert.deepEqual(
    finalProgress.records,
    persisted,
    'final progress snapshot must carry the persisted table',
  );

  console.log(
    'PASS: bricks SSE records reconcile to the final persisted table',
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
