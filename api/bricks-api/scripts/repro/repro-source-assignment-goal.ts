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

injectMock('../../lib/deep-research/llm.ts', {
  streamCompletion: async () => '{"sourceNames":["web-search"]}',
  extractJsonValue: (text: string) => JSON.parse(text) as unknown,
  waterfallJson: async () => ({ sourceNames: ['web-search'] }),
  streamChat: async () => {
    throw new Error('not used in this repro');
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

async function main() {
  const { planResearchSources } = await import(
    '../../lib/deep-research/orchestrator'
  );
  const { parseOutputSchema } = await import(
    '../../lib/deep-research/output-schema'
  );

  const goal = 'Find ten indie coffee roasters in Berlin';
  const outputSchema = parseOutputSchema({
    fields: [
      { name: 'name', description: 'Roastery name' },
      { name: 'website', description: 'Official website' },
    ],
    identityColumns: ['website'],
  });
  assert.ok(outputSchema, 'schema should parse');

  const assignments = await planResearchSources({ goal, outputSchema });
  assert.ok(assignments.length >= 1, 'assignments should resolve');
  const instructions = assignments[0].instructions;

  assert.ok(
    instructions.includes(goal),
    `assignment instructions must contain the actual goal; got:\n${instructions}`,
  );
  assert.ok(
    instructions.includes('"name": Roastery name'),
    `assignment instructions must contain the Output Schema fields; got:\n${instructions}`,
  );

  console.log('PASS: source assignment instructions contain the goal and schema');
}

main().catch((err) => {
  console.error(String(err));
  process.exitCode = 1;
});
