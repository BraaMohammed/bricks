import assert from 'node:assert/strict';

process.env.OPENCODE_GO_UPSTREAM_TIMEOUT_MS = '50';
process.env.OPENCODE_GO_API_KEY = 'test-key';

const neverResolvingFetch = ((_url: unknown, init?: RequestInit) => {
  return new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    if (signal) {
      if (signal.aborted) {
        reject(new Error('The operation was aborted'));
        return;
      }
      signal.addEventListener('abort', () => {
        reject(new Error('The operation was aborted'));
      });
    }
  });
}) as typeof fetch;

async function mustReturnWithin1s(
  label: string,
  call: () => Promise<Response>,
): Promise<Response> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      call(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label}: handler hung >1s`)), 1000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function main(): Promise<void> {
  const { GET, POST } = await import('../../app/api/ai/opencode-go/[...path]/route');
  const { NextRequest } = await import('next/server');

  globalThis.fetch = neverResolvingFetch;

  const getRequest = new NextRequest('http://localhost/api/ai/opencode-go/models');
  const getRes = await mustReturnWithin1s('GET models', () =>
    GET(getRequest, { params: Promise.resolve({ path: ['models'] }) }),
  );
  assert.equal(getRes.status, 502, `GET models should 502, got ${getRes.status}`);
  const getBody = (await getRes.json()) as { error?: { type?: string } };
  assert.equal(getBody.error?.type, 'upstream_error');

  const postRequest = new NextRequest('http://localhost/api/ai/opencode-go/chat/completions', {
    method: 'POST',
    body: JSON.stringify({
      model: 'deepseek-v4.1-flash',
      messages: [{ role: 'user', content: 'hi' }],
    }),
    headers: { 'Content-Type': 'application/json' },
  });
  const postRes = await mustReturnWithin1s('POST chat/completions', () =>
    POST(postRequest, { params: Promise.resolve({ path: ['chat', 'completions'] }) }),
  );
  assert.equal(postRes.status, 502, `POST chat/completions should 502, got ${postRes.status}`);
  const postBody = (await postRes.json()) as { error?: { type?: string } };
  assert.equal(postBody.error?.type, 'upstream_error');

  console.log('repro-opencode-go-timeout: PASS');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    process.exit(process.exitCode ?? 0);
  });
