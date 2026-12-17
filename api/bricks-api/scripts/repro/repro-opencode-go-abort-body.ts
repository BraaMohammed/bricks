import assert from 'node:assert/strict';

process.env.OPENCODE_GO_API_KEY = 'test-opencode-secret';
process.env.OPENCODE_GO_UPSTREAM_TIMEOUT_MS = '5000';

const realFetch = globalThis.fetch;
let fetchStarted: () => void = () => {};
let started = new Promise<void>((resolve) => {
  fetchStarted = resolve;
});

async function main(): Promise<void> {
  const { GET, POST } = await import(
    '../../app/api/ai/opencode-go/[...path]/route'
  );
  const { NextRequest } = await import('next/server');

  // 1. Caller abort signal reaches the upstream fetch.
  let capturedSignal: AbortSignal | undefined;
  globalThis.fetch = ((_url: unknown, init?: RequestInit) => {
    capturedSignal = init?.signal ?? undefined;
    fetchStarted();
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) {
        reject(signal.reason ?? new Error('aborted'));
        return;
      }
      signal?.addEventListener(
        'abort',
        () => reject(signal.reason ?? new Error('aborted')),
        { once: true },
      );
    });
  }) as typeof fetch;

  const controller = new AbortController();
  const abortedRequest = new NextRequest(
    'http://localhost/api/ai/opencode-go/models',
    { signal: controller.signal },
  );
  const pendingGet = GET(abortedRequest, {
    params: Promise.resolve({ path: ['models'] }),
  });
  await started;
  controller.abort(new Error('caller disconnected'));
  const abortedResponse = await Promise.race([
    pendingGet,
    new Promise<never>((_resolve, reject) => {
      setTimeout(() => reject(new Error('route did not abort with caller')), 1000);
    }),
  ]);
  assert.equal(abortedResponse.status, 502);
  assert.ok(capturedSignal?.aborted, 'upstream fetch signal must follow caller abort');

  // 2. Error bodies are capped, redacted, and not echoed in full.
  const hugeError = `secret test-opencode-secret ${'x'.repeat(5000)}`;
  globalThis.fetch = (async () =>
    new Response(hugeError, {
      status: 500,
      headers: { 'Content-Type': 'text/plain' },
    })) as typeof fetch;

  const modelsResponse = await GET(
    new NextRequest('http://localhost/api/ai/opencode-go/models'),
    { params: Promise.resolve({ path: ['models'] }) },
  );
  assert.equal(modelsResponse.status, 500);
  const modelsText = await modelsResponse.text();
  assert.ok(modelsText.length < 1500, `models error body not capped: ${modelsText.length}`);
  assert.ok(
    !modelsText.includes('test-opencode-secret'),
    'models error body must not echo the configured API key',
  );
  assert.ok(!modelsText.includes('x'.repeat(1000)), 'models error body echoed raw upstream body');

  started = new Promise<void>((resolve) => {
    fetchStarted = resolve;
  });
  globalThis.fetch = (async () =>
    new Response(hugeError, {
      status: 500,
      headers: { 'Content-Type': 'text/plain' },
    })) as typeof fetch;

  const chatResponse = await POST(
    new NextRequest('http://localhost/api/ai/opencode-go/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'deepseek-v4.1-flash',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    }),
    { params: Promise.resolve({ path: ['chat', 'completions'] }) },
  );
  assert.equal(chatResponse.status, 500);
  const chatText = await chatResponse.text();
  assert.ok(chatText.length < 1500, `chat error body not capped: ${chatText.length}`);
  assert.ok(
    !chatText.includes('test-opencode-secret'),
    'chat error body must not echo the configured API key',
  );
  assert.ok(!chatText.includes('x'.repeat(1000)), 'chat error body echoed raw upstream body');

  globalThis.fetch = realFetch;
  console.log('PASS: OpenCode Go proxy forwards caller abort and bounds/redacts error bodies');
}

main()
  .catch((error) => {
    globalThis.fetch = realFetch;
    console.error(error);
    process.exitCode = 1;
  });
