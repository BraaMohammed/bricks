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
  assert.equal(
    result.stopReason,
    'max_wait_timeout',
    `hanging result fetch must report max_wait_timeout, got ${result.stopReason}`,
  );
  assert.equal(result.usage, undefined, 'timed-out result fetch must not report completed usage');
  console.log('PASS: hanging result GET resolves within maxWaitMs as max_wait_timeout');
} finally {
  globalThis.fetch = originalFetch;
}
