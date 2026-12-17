import assert from 'node:assert/strict';

process.env.OLLAMA_BASE_URL = 'http://waterfall-mock.test';

let cancelInvoked = false;

let tricklerInterval: NodeJS.Timeout | undefined;

const tricklingBody = new ReadableStream<Uint8Array>({
  start(controller) {
    tricklerInterval = setInterval(() => {
      controller.enqueue(new TextEncoder().encode('x'));
    }, 50);
  },
  cancel() {
    cancelInvoked = true;
    if (tricklerInterval) clearInterval(tricklerInterval);
  },
});

const realFetch = globalThis.fetch;
globalThis.fetch = (async () => {
  return new Response(tricklingBody, {
    status: 503,
    headers: { 'Content-Type': 'text/plain' },
  });
}) as typeof fetch;

async function main(): Promise<void> {
  const { runWaterfallStream, isStreamWaterfallError } = await import(
    '../../app/api/ai/waterfall-stream'
  );

  const startedAt = Date.now();
  const outcome = await runWaterfallStream({
    model: 'deepseek-v4-flash',
    messages: [{ role: 'user', content: 'hi' }],
  });
  const elapsed = Date.now() - startedAt;

  assert.ok(
    isStreamWaterfallError(outcome),
    'expected an all-providers-failed error outcome',
  );
  assert.ok(elapsed < 15_000, `failover took ${elapsed}ms, expected a bounded read`);
  assert.ok(
    cancelInvoked,
    'the trickling error body stream was never cancelled (still holding the connection)',
  );

  globalThis.fetch = realFetch;
  console.log(`repro-waterfall-error-body-cancel: PASS (elapsed ${elapsed}ms)`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
  process.exit(1);
});
