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

let capturedPrompt = '';
injectMock('../../lib/deep-research/llm.ts', {
  waterfallJson: async (input: { prompt: string }) => {
    capturedPrompt = input.prompt;
    return {
      decision: 'sufficient',
      reason: 'Enough records.',
    };
  },
});

injectMock('../../lib/deep-research/env.ts', {
  getDeepResearchModelCandidates: () => ['stub-model'],
});

async function main() {
  const { reviewCoverage } = await import(
    '../../lib/deep-research/coverage-reviewer'
  );
  const { parseOutputSchema } = await import(
    '../../lib/deep-research/output-schema'
  );

  const outputSchema = parseOutputSchema({
    fields: [{ name: 'name', description: 'Company name' }],
    identityColumns: ['name'],
  });
  assert.ok(outputSchema, 'schema should parse');

  const records = Array.from({ length: 150 }, (_unused, index) => ({
    name: `record-${index}`,
  }));

  const result = await reviewCoverage({
    goal: 'collect 150 records',
    outputSchema,
    targetCount: 150,
    records,
    sourceDigests: [
      { sourceName: 'Stub Source', recordsFound: 150, summary: 'All found.' },
    ],
    reSpinNumber: 0,
    maxRespins: 2,
  });

  assert.equal(result.decision, 'sufficient');

  for (const record of records) {
    assert.ok(
      capturedPrompt.includes(JSON.stringify(record)),
      `the reviewer input must include record ${record.name}`,
    );
  }
  assert.ok(
    !/up to 40/i.test(capturedPrompt),
    'the prompt must not disclose a 40-record sample any more',
  );

  console.log(
    `PASS: the Coverage Reviewer received all ${records.length} collected records`,
  );
}

main().catch((err) => {
  console.error(String(err));
  process.exitCode = 1;
});
