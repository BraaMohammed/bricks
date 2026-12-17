import assert from 'node:assert/strict';

process.env.OLLAMA_BASE_URL = 'http://waterfall-mock.test';

const realFetch = globalThis.fetch;
const encoder = new TextEncoder();

function sseBody(events: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) controller.enqueue(encoder.encode(event));
      controller.close();
    },
  });
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

async function main(): Promise<void> {
  const { runWaterfallStream, isStreamWaterfallError } = await import(
    '../../app/api/ai/waterfall-stream'
  );

  const providerToken =
    'data: {"choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":null}]}\n\n';

  // Two spaces after data: is NOT [DONE]; the wrapper must still append its
  // own terminating data: [DONE].
  globalThis.fetch = (async () =>
    new Response(sseBody([providerToken, 'data:  [DONE]\n\n']), {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    })) as typeof fetch;
  const twoSpace = await runWaterfallStream({
    model: 'deepseek-v4-flash',
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.ok(!isStreamWaterfallError(twoSpace), 'expected stream result');
  if (isStreamWaterfallError(twoSpace)) return;
  const twoSpaceText = await readAll(twoSpace.stream);
  assert.ok(
    twoSpaceText.includes('data: [DONE]\n\n'),
    'data:  [DONE] must not be treated as terminal; wrapper appends [DONE]',
  );

  // A spec-compliant data: [DONE] should be recognized and not duplicated.
  globalThis.fetch = (async () =>
    new Response(sseBody([providerToken, 'data: [DONE]\n\n']), {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    })) as typeof fetch;
  const normal = await runWaterfallStream({
    model: 'deepseek-v4-flash',
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.ok(!isStreamWaterfallError(normal));
  if (isStreamWaterfallError(normal)) return;
  const normalText = await readAll(normal.stream);
  assert.equal(
    normalText.split('data: [DONE]').length - 1,
    1,
    'a real data: [DONE] must not be duplicated',
  );

  globalThis.fetch = realFetch;
  console.log('PASS: waterfall scanForDone matches [DONE] per SSE spec without over-trim');
}

main().catch((error) => {
  globalThis.fetch = realFetch;
  console.error(error);
  process.exitCode = 1;
});
