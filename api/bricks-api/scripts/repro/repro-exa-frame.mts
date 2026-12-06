import assert from 'node:assert/strict';

process.env.EXA_API_KEY = 'test-key';

const sseBody = [
  'event: agent_run.created',
  'data: {invalid-json',
  '',
  'event: agent_run.completed',
  'data: {"id":"run_1","output":{"text":"hello"},"costDollars":{"total":0.01}}',
  '',
].join('\n');

const originalFetch = globalThis.fetch;
globalThis.fetch = (async () => {
  return new Response(sseBody, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}) as typeof fetch;

const { exaSearchProvider } = await import('../../lib/deep-research/search-providers/exa');

const events: unknown[] = [];
try {
  const result = await exaSearchProvider.runSearch({
    prompt: 'goal',
    level: 'medium',
    maxWaitMs: 5_000,
    signal: new AbortController().signal,
    onEvent: (event) => events.push(event),
  });
  assert.equal(result.text, 'hello');
  assert.equal(result.stopReason, undefined);
  console.log('PASS: malformed agent_run.created frame did not break runSearch');
} finally {
  globalThis.fetch = originalFetch;
}
