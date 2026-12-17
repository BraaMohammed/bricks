import assert from 'node:assert/strict';

process.env.PARALLEL_API_KEY = 'test-key';

const originalFetch = globalThis.fetch;
const { parallelSearchProvider } = await import(
  '../../lib/deep-research/search-providers/parallel'
);

const sseBody = [
  'event: task_run.state',
  'data: {"type":"task_run.state","run":{"status":"completed","is_active":false}}',
].join('\n') + '\n\n';

globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
  const href = String(url);
  if (href.endsWith('/v1/tasks/runs') && init?.method === 'POST') {
    return new Response(JSON.stringify({ run_id: 'r-fail' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (href.endsWith('/r-fail/events')) {
    return new Response(sseBody, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
  }
  if (href.endsWith('/r-fail/result')) {
    return new Response(JSON.stringify({ error: { message: 'result unavailable' } }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  throw new Error(`unexpected fetch: ${init?.method ?? 'GET'} ${href}`);
}) as typeof fetch;

try {
  await assert.rejects(
    () =>
      parallelSearchProvider.runSearch({
        prompt: 'goal',
        level: 'base',
        maxWaitMs: 5_000,
        signal: new AbortController().signal,
        onEvent: () => {},
      }),
    /Parallel result fetch failed \(HTTP 503\).*result unavailable/,
    'non-OK result fetch must fail the run rather than reporting completed with empty output',
  );
  console.log('PASS: Parallel result fetch failure propagates instead of completing empty');
} finally {
  globalThis.fetch = originalFetch;
}
