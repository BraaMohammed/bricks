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
  streamChat: async () => {
    llmTurn += 1;
    if (llmTurn === 1) {
      return {
        text: '',
        toolCalls: [
          {
            id: 'call_1',
            name: 'agentic_search',
            arguments: JSON.stringify({
              prompt: 'find records',
              schema: {},
            }),
          },
        ],
      };
    }
    return { text: 'wrap up', toolCalls: [] };
  },
});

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
  getSelfBaseUrl: () => 'http://127.0.0.1:3000',
});

injectMock('../../lib/deep-research/search-providers/registry.ts', {
  getSearchProvider: () => ({
    id: 'exa',
    label: 'Exa Agent',
    levels: () => [{ id: 'standard', label: 'Standard' }],
    isConfigured: () => true,
    statusPayload: () => ({
      id: 'exa',
      label: 'Exa Agent',
      configured: true,
      levels: [],
    }),
    runSearch: async () => ({
      records: [{ name: 'Alpha' }, { name: 'Beta' }, { name: 'Gamma' }],
    }),
  }),
  listSearchProviderStatuses: () => [],
});

async function main() {
  const { runProviderLoop } = await import(
    '../../lib/deep-research/provider-loop'
  );
  const { parseOutputSchema } = await import(
    '../../lib/deep-research/output-schema'
  );
  const { snapshotRecordsForEvent } = await import(
    '../../../../src/lib/deepResearch/recordSnapshots'
  );

  const outputSchema = parseOutputSchema({
    fields: [{ name: 'name', description: 'Company name' }],
    identityColumns: ['name'],
  });
  assert.ok(outputSchema, 'schema should parse');

  await runProviderLoop({
    runId: 'repro-provider-final-table',
    goal: 'collect a couple records',
    outputSchema,
    providerId: 'exa',
    providerLevel: 'standard',
    maxSearches: 1,
    targetCount: 2,
  });

  const persisted = saveCalls[saveCalls.length - 1] as { name: string }[];
  assert.deepEqual(persisted, [{ name: 'Alpha' }, { name: 'Beta' }]);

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
  const readyIndexes = emitted
    .map((event, index) => (event.event === 'table_records_ready' ? index : -1))
    .filter((index) => index >= 0);
  assert.equal(
    readyIndexes.length,
    1,
    'provider loop must emit exactly one final table_records_ready event',
  );
  const ready = emitted[readyIndexes[0]];
  assert.deepEqual(
    ready.records,
    persisted,
    'table_records_ready must carry the persisted final table',
  );
  let finalProgressIndex = -1;
  for (const [index, event] of emitted.entries()) {
    if (event.event === 'table_records_progress') finalProgressIndex = index;
  }
  assert.ok(finalProgressIndex >= 0, 'provider loop must emit a final progress snapshot');
  assert.ok(
    readyIndexes[0] < finalProgressIndex,
    'provider table_records_ready must be emitted before the final table_records_progress',
  );
  const finalProgress = emitted[finalProgressIndex];
  assert.deepEqual(
    finalProgress.records,
    persisted,
    'final progress snapshot must carry the persisted table',
  );

  console.log(
    'PASS: provider-loop SSE records reconcile to the final persisted table',
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
