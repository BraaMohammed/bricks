import assert from 'node:assert/strict';

process.env.PARALLEL_API_KEY = 'test-key';

const originalFetch = globalThis.fetch;
const { parallelSearchProvider } = await import(
  '../../lib/deep-research/search-providers/parallel'
);

let fetchCalls = 0;
globalThis.fetch = (async () => {
  fetchCalls += 1;
  return new Response(JSON.stringify({ run_id: 'should-not-run' }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}) as typeof fetch;

try {
  await assert.rejects(
    () =>
      parallelSearchProvider.runSearch({
        prompt: 'x'.repeat(26_000),
        schema: {
          type: 'object',
          properties: { name: { type: 'string', description: 'Company name' } },
          required: ['name'],
        },
        level: 'base',
        maxWaitMs: 5_000,
        signal: new AbortController().signal,
        onEvent: () => {},
      }),
    /exceeds the 25,000-character API limit/i,
  );
  assert.equal(fetchCalls, 0, 'oversize task_spec must not be submitted to Parallel');
  console.log('PASS: Parallel oversize schema is rejected without submitting the task');
} finally {
  globalThis.fetch = originalFetch;
}
