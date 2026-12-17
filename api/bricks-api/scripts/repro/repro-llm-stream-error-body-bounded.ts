import assert from 'node:assert/strict';

process.env.SELF_BASE_URL = 'http://127.0.0.1:3999';

const realFetch = globalThis.fetch;
let cancelled = false;
let interval: NodeJS.Timeout | undefined;
const body = new ReadableStream<Uint8Array>({
  start(controller) {
    interval = setInterval(() => {
      try {
        controller.enqueue(new TextEncoder().encode('x'));
      } catch {
        if (interval) clearInterval(interval);
      }
    }, 50);
  },
  cancel() {
    cancelled = true;
    if (interval) clearInterval(interval);
  },
});

globalThis.fetch = (async () =>
  new Response(body, {
    status: 503,
    headers: { 'Content-Type': 'text/plain' },
  })) as typeof fetch;

async function main(): Promise<void> {
  const { streamChat } = await import('../../lib/deep-research/llm');
  const started = Date.now();
  await assert.rejects(
    () =>
      streamChat({
        messages: [{ role: 'user', content: 'hi' }],
      }),
    /stream route returned HTTP 503/,
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 5_000, `error body read took ${elapsed}ms, expected bounded ~3s`);
  assert.equal(cancelled, true, 'error body reader must be cancelled after the bounded snippet');
  console.log(`PASS: streamChat bounds error body read and cancels reader (${elapsed}ms)`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    globalThis.fetch = realFetch;
  });
