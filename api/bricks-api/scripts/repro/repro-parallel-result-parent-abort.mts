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

let resultFetchSignal: AbortSignal | undefined;

globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
  const href = String(url);
  if (href.endsWith('/v1/tasks/runs') && init?.method === 'POST') {
    return new Response(JSON.stringify({ run_id: 'r-abort' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (href.endsWith('/r-abort/events')) {
    return new Response(sseBody, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
  }
  if (href.endsWith('/r-abort/result')) {
    resultFetchSignal = init?.signal ?? undefined;
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) return;
      if (signal.aborted) {
        reject(signal.reason ?? new Error('aborted'));
        return;
      }
      signal.addEventListener(
        'abort',
        () => reject(signal.reason ?? new Error('aborted')),
        { once: true },
      );
    });
  }
  throw new Error(`unexpected fetch: ${init?.method ?? 'GET'} ${href}`);
}) as typeof fetch;

const parent = new AbortController();
setTimeout(() => parent.abort(new Error('client stopped')), 80);
const started = Date.now();
const result = await parallelSearchProvider.runSearch({
  prompt: 'goal',
  level: 'base',
  maxWaitMs: 5_000,
  signal: parent.signal,
  onEvent: () => {},
});
const elapsed = Date.now() - started;

assert.ok(
  resultFetchSignal,
  'result fetch must receive a signal',
);
assert.ok(
  elapsed < 1_000,
  `result fetch must inherit the parent abort signal, not wait maxWaitMs (took ${elapsed}ms)`,
);
assert.ok(
  resultFetchSignal?.aborted,
  'result fetch signal must be aborted after parent abort',
);
assert.equal(
  result.stopReason,
  'aborted',
  `parent abort during result fetch must report aborted, got ${result.stopReason}`,
);
assert.equal(result.usage, undefined, 'aborted result fetch must not report completed usage');

globalThis.fetch = originalFetch;
console.log(
  `PASS: Parallel result fetch inherits parent abort (settled in ${elapsed}ms as aborted)`,
);
