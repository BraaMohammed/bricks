import assert from 'node:assert/strict';

process.env.OLLAMA_BASE_URL = 'http://waterfall-mock.test';

const realFetch = globalThis.fetch;
let cancelled = false;

async function main(): Promise<void> {
  const { runWaterfallStream, isStreamWaterfallError } = await import(
    '../../app/api/ai/waterfall-stream'
  );
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode(
          'data: {"error":{"message":"provider boom"}}\n\n',
        ),
      );
      // Keep the provider stream open like a stalled upstream connection.
    },
    cancel() {
      cancelled = true;
    },
  });
  globalThis.fetch = (async () =>
    new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    })) as typeof fetch;

  const started = Date.now();
  const outcome = await Promise.race([
    runWaterfallStream({
      model: 'deepseek-v4-flash',
      messages: [{ role: 'user', content: 'hi' }],
    }),
    new Promise<never>((_resolve, reject) => {
      setTimeout(() => reject(new Error('waterfall stream error path hung')), 1500);
    }),
  ]);
  assert.ok(isStreamWaterfallError(outcome), 'expected stream error outcome');
  assert.ok(Date.now() - started < 1000, 'stream error must abort promptly');
  assert.equal(
    cancelled,
    true,
    'provider reader must be cancelled when an SSE error arrives before first token',
  );
  console.log('PASS: waterfall stream error fail-path cancels the provider reader');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    globalThis.fetch = realFetch;
  });
