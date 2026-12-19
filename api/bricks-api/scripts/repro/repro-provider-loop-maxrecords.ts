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

let savedRecords: unknown[] = [];
injectMock('../../lib/deep-research/repository.ts', {
  replaceRunRecords: async (_runId: string, records: unknown[]) => {
    savedRecords = records;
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
  getSelfBaseUrl: () => 'http://127.0.0.1:3000',
});

const records = Array.from({ length: 300 }, (_unused, index) => ({
  name: `Roaster ${index}`,
}));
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
    runSearch: async () => ({ records }),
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
    goal: 'collect many records',
    outputSchema,
    providerId: 'exa',
    providerLevel: 'standard',
    maxSearches: 5,
    targetCount: 5000,
  });

  assert.ok(
    result.searchCalls >= 1,
    'the loop must have run at least one search so the case is not vacuous',
  );
  assert.ok(
    result.totalRecords <= 150,
    `final count must respect caps.maxRecords (150); got ${result.totalRecords}`,
  );
  assert.equal(savedRecords.length, result.totalRecords);

  console.log(
    `PASS: provider loop clamped to ${result.totalRecords} <= caps.maxRecords (150)`,
  );
}

main().catch((err) => {
  console.error(String(err));
  process.exitCode = 1;
});
