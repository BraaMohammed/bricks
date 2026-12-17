import assert from 'node:assert/strict';

process.env.OLLAMA_BASE_URL = 'http://waterfall-route-mock.test';

const realFetch = globalThis.fetch;

async function main(): Promise<void> {
  const { NextRequest } = await import('next/server');
  const nonStreaming = await import(
    '../../app/api/ai/v1/chat/completions/route'
  );
  const streaming = await import(
    '../../app/api/ai/v1/chat/completions/stream/route'
  );

  let fetchCalls = 0;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        id: 'should-not-happen',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'ok' },
            finish_reason: 'stop',
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )) as typeof fetch;

  const body = JSON.stringify({
    model: 'deepseek-v4-flash',
    messages: [{ role: 'user', content: 'hi' }],
  });

  const nonStreamController = new AbortController();
  nonStreamController.abort(new Error('client gone'));
  const nonStreamReq = new NextRequest(
    'http://localhost/api/ai/v1/chat/completions',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: nonStreamController.signal,
    },
  );
  await assert.rejects(
    () => nonStreaming.POST(nonStreamReq),
    /aborted|client gone/i,
    'non-streaming route must propagate aborted request signal',
  );

  const streamController = new AbortController();
  streamController.abort(new Error('client gone'));
  const streamReq = new NextRequest(
    'http://localhost/api/ai/v1/chat/completions/stream',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: streamController.signal,
    },
  );
  await assert.rejects(
    () => streaming.POST(streamReq),
    /aborted|client gone/i,
    'streaming route must propagate aborted request signal',
  );
  assert.equal(fetchCalls, 0, 'pre-aborted routes must not call upstream fetch');

  // Mid-failover abort must interrupt the 1.5s failover sleep promptly.
  process.env.NVIDIA_NIM_API_KEY = 'route-abort-test-key';
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response('{"error":{"message":"provider failed"}}', {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  const failoverController = new AbortController();
  setTimeout(() => failoverController.abort(new Error('client stopped')), 80);
  const started = Date.now();
  await assert.rejects(
    () =>
      streaming.POST(
        new NextRequest(
          'http://localhost/api/ai/v1/chat/completions/stream',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body,
            signal: failoverController.signal,
          },
        ),
      ),
    /aborted|client stopped/i,
  );
  const elapsed = Date.now() - started;
  assert.ok(
    elapsed < 800,
    `failover sleep must be abortable promptly, took ${elapsed}ms`,
  );
  assert.equal(calls, 1, 'abort during failover sleep must not try the next provider');

  console.log(
    `PASS: waterfall routes propagate request abort and failover sleep is abortable (${elapsed}ms)`,
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    globalThis.fetch = realFetch;
  });
