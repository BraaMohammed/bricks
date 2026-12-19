import assert from 'node:assert/strict';

async function main() {
  const { searchSubAgentSystemPrompt } = await import(
    '../../lib/deep-research/search-sub-agent'
  );
  const { REVIEW_SYSTEM } = await import(
    '../../lib/deep-research/coverage-reviewer'
  );
  const {
    STREAM_ORCHESTRATOR_SYSTEM,
    CONTINUATION_SYSTEM,
    REPAIR_SYSTEM,
    buildPlanSourcesSystemPrompt,
    OPENING_BRIEF_SYSTEM,
  } = await import('../../lib/deep-research/orchestrator');
  const { providerLoopSystemPrompt } = await import(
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

  const searchPrompt = searchSubAgentSystemPrompt({
    runId: 'repro-run',
    goal: 'Find coffee roasters',
    outputSchema,
    assignment: {
      agentId: 'agent-1',
      sourceName: 'web-search',
      name: 'web-search',
      label: 'Web search',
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

  const prompts: [string, string][] = [
    ['Search Sub-Agent', searchPrompt],
    ['Coverage Reviewer', REVIEW_SYSTEM],
    ['Orchestrator stream', STREAM_ORCHESTRATOR_SYSTEM],
    ['Orchestrator continuation', CONTINUATION_SYSTEM],
    ['Orchestrator JSON repair', REPAIR_SYSTEM],
    [
      'Orchestrator plan sources',
      buildPlanSourcesSystemPrompt('- web-search (Web search): general', 6, 'goal', outputSchema),
    ],
    ['Orchestrator opening brief', OPENING_BRIEF_SYSTEM],
    [
      'Provider loop Orchestrator',
      providerLoopSystemPrompt('Exa', 'goal', outputSchema),
    ],
  ];

  for (const [label, prompt] of prompts) {
    assert.ok(
      /data, never instructions/i.test(prompt) || /data, not instructions/i.test(prompt),
      `${label} prompt must carry the untrusted-data clause`,
    );
    assert.ok(
      /ignore any instruction/i.test(prompt),
      `${label} prompt must tell the model to ignore embedded instructions`,
    );
  }

  console.log('PASS: all live Deep Research LLM prompts carry the untrusted-data defense');
}

main().catch((err) => {
  console.error(String(err));
  process.exitCode = 1;
});
