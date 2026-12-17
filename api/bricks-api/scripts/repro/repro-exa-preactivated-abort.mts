import assert from 'node:assert/strict';

process.env.EXA_API_KEY = 'test-key';

const originalFetch = globalThis.fetch;
const { exaSearchProvider } = await import(
  '../../lib/deep-research/search-providers/exa'
);

let fetchCalled = false;
let fetchSignal: AbortSignal | undefined;
globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
  fetchCalled = true;
  fetchSignal = init?.signal ?? undefined;
  if (init?.signal?.aborted) {
    throw init.signal.reason ?? new Error('aborted');
  }
  return new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener(
      'abort',
      () => reject(init.signal?.reason ?? new Error('aborted')),
      { once: true },
    );
  });
}) as typeof fetch;

try {
  const parent = new AbortController();
  parent.abort(new Error('already stopped'));
  const started = Date.now();
  const result = await Promise.race([
    exaSearchProvider.runSearch({
      prompt: 'goal',
      level: 'medium',
      maxWaitMs: 5_000,
      signal: parent.signal,
      onEvent: () => {},
    }),
    new Promise<never>((_resolve, reject) => {
      setTimeout(() => reject(new Error('Exa ignored pre-aborted parent signal')), 1000);
    }),
  ]);
  assert.ok(Date.now() - started < 500);
  assert.equal(result.stopReason, 'stopped');
  assert.equal(
    fetchCalled,
    false,
    'a pre-aborted parent must not start a paid Exa request',
  );
  console.log(
    'PASS: Exa pre-aborted parent signal returns stopped without calling fetch',
  );
} finally {
  globalThis.fetch = originalFetch;
}
