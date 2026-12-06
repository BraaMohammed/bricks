import assert from 'node:assert/strict';

async function main() {
  const { searchSubAgentSystemPrompt } = await import(
    '../../lib/deep-research/search-sub-agent'
  );
  const { REVIEW_SYSTEM } = await import(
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

  const system = searchSubAgentSystemPrompt({
    runId: 'repro-run',
    goal: 'Find coffee roasters',
    outputSchema,
    assignment: {
      agentId: 'agent-1',
      sourceName: 'Stub Source',
      name: 'stub',
      label: 'Stub',
      description: 'A stub Research Source.',
      instructions: 'Find records.',
      queryHint: 'stub query',
    },
    recordTarget: 5,
    maxToolCalls: 8,
    round: 0,
    reSpinNumber: 0,
    deadline: Date.now() + 60_000,
  });

  assert.ok(
    /data, never instructions/i.test(system) ||
      /data, not instructions/i.test(system),
    'the live Search Sub-Agent prompt must carry the untrusted-data clause',
  );
  assert.ok(
    /ignore any instruction/i.test(system),
    'the live Search Sub-Agent prompt must tell the model to ignore embedded instructions',
  );

  assert.ok(
    /data, never instructions/i.test(REVIEW_SYSTEM) ||
      /data, not instructions/i.test(REVIEW_SYSTEM),
    'the live Coverage Reviewer prompt must carry the untrusted-data clause',
  );
  assert.ok(
    /ignore any instruction/i.test(REVIEW_SYSTEM),
    'the live Coverage Reviewer prompt must tell the model to ignore embedded instructions',
  );

  console.log(
    'PASS: both live prompts carry the untrusted-data defense clause',
  );
}

main().catch((err) => {
  console.error(String(err));
  process.exitCode = 1;
});
