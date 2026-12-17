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

let streamChatCalls = 0;
injectMock('../../lib/deep-research/llm.ts', {
  streamChat: async () => {
    streamChatCalls += 1;
    if (streamChatCalls === 1) {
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
    throw new Error(`orchestrator stream blew up (call ${streamChatCalls})`);
  },
});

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
});

injectMock('../../lib/deep-research/search-providers/registry.ts', {
  getSearchProvider: () => ({
    id: 'exa',
    label: 'Exa Agent',
    levels: () => [{ id: 'standard', label: 'Standard' }],
    isConfigured: () => true,
    statusPayload: () => ({ id: 'exa', label: 'Exa Agent', configured: true, levels: [] }),
    runSearch: async () => ({
      records: [{ name: 'Alpha' }, { name: 'Beta' }],
      text: 'two records',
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

  const outputSchema = parseOutputSchema({
    fields: [{ name: 'name', description: 'Company name' }],
    identityColumns: ['name'],
  });
  assert.ok(outputSchema, 'schema should parse');

  const result = await runProviderLoop({
    runId: 'repro-run',
    goal: 'collect records before the orchestrator dies',
    outputSchema,
    providerId: 'exa',
    providerLevel: 'standard',
    maxSearches: 5,
    targetCount: 50,
  });

  assert.equal(
    streamChatCalls,
    3,
    `streamChat must be called exactly 3 times for the failing turn (initial + 1 retry) after the successful turn 1; got ${streamChatCalls}`,
  );
  assert.ok(
    saveCalls.length >= 2,
    `replaceRunRecords must run during the run (turn-1 checkpoint) and again in final assembly; got ${saveCalls.length} call(s)`,
  );
  assert.deepEqual(
    saveCalls[0],
    [{ name: 'Alpha' }, { name: 'Beta' }],
    'first persist must be the turn-1 checkpoint',
  );
  assert.equal(
    result.orchestratorFailed,
    true,
    'the loop result must carry orchestratorFailed when the retried turn also failed',
  );

  const readyIndexes = emitted
    .map((event, index) =>
      (event as { event?: string }).event === 'table_records_ready' ? index : -1,
    )
    .filter((index) => index >= 0);
  assert.equal(readyIndexes.length, 1, 'provider loop must emit exactly one table_records_ready');
  const ready = emitted[readyIndexes[0]] as { records?: unknown };
  assert.deepEqual(ready.records, [{ name: 'Alpha' }, { name: 'Beta' }]);
  const progressIndexes = emitted
    .map((event, index) =>
      (event as { event?: string }).event === 'table_records_progress' ? index : -1,
    )
    .filter((index) => index >= 0);
  assert.ok(progressIndexes.length >= 1, 'a table_records_progress event must be emitted');
  assert.ok(
    readyIndexes[0] < progressIndexes[progressIndexes.length - 1],
    'provider table_records_ready must precede final table_records_progress',
  );
  const progress = emitted[progressIndexes[progressIndexes.length - 1]] as {
    count?: number;
  };
  assert.equal(progress.count, 2);

  console.log(
    `PASS: provider-loop-only turn retried once then stopped; checkpoint persisted (${saveCalls.length} persists); table_records_ready precedes final progress; orchestratorFailed carried`,
  );
}

main().catch((err) => {
  console.error(String(err));
  process.exitCode = 1;
});
