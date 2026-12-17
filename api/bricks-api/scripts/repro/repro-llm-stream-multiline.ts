import assert from 'node:assert/strict';

process.env.SELF_BASE_URL = 'http://127.0.0.1:3999';

const realFetch = globalThis.fetch;
const sse = [
  'data: {"choices":[{"delta":',
  'data: {"content":"Hello"}}]}',
  '',
  'data:  [DONE]',
  '',
  'data: {"choices":[{"delta":{"content":" world"},"finish_reason":null}]}',
  '',
  'data: [DONE]',
  '',
  '',
].join('\n');

globalThis.fetch = (async () =>
  new Response(sse, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  })) as typeof fetch;

async function main(): Promise<void> {
  const { streamChat } = await import('../../lib/deep-research/llm');
  const deltas: string[] = [];
  const result = await streamChat({
    messages: [{ role: 'user', content: 'hi' }],
    onTextDelta: (delta) => deltas.push(delta),
  });
  assert.equal(
    result.text,
    'Hello world',
    `multi-line SSE data must be joined per spec, got ${JSON.stringify(result.text)}`,
  );
  assert.deepEqual(deltas, ['Hello', ' world']);
  globalThis.fetch = realFetch;
  console.log('PASS: streamChat joins multi-line SSE data and does not over-trim [DONE]');
}

main().catch((error) => {
  globalThis.fetch = realFetch;
  console.error(error);
  process.exitCode = 1;
});
