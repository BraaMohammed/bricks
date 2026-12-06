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
    return new Response(JSON.stringify({ run_id: 'r1' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (href.endsWith('/r1/events')) {
    return new Response(sseBody, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
  }
  if (href.endsWith('/r1/result')) {
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new Error('The operation was aborted'));
      });
    });
  }
  throw new Error(`unexpected fetch: ${init?.method ?? 'GET'} ${href}`);
}) as typeof fetch;

const maxWaitMs = 500;
const watchdog = setTimeout(() => {
  console.log('FAIL: runSearch still pending after maxWaitMs (hanging result GET blocks the run)');
  process.exit(1);
}, maxWaitMs + 400);

try {
  const result = await parallelSearchProvider.runSearch({
    prompt: 'goal',
    level: 'base',
    maxWaitMs,
    signal: new AbortController().signal,
    onEvent: () => {},
  });
  clearTimeout(watchdog);
  assert.equal(result.stopReason, 'completed');
  console.log('PASS: runSearch resolved within maxWaitMs despite hanging result GET');
} finally {
  globalThis.fetch = originalFetch;
}
