import assert from 'node:assert/strict';

delete process.env.SERPER_API_KEY;
delete process.env.TINYFISH_API_KEY;
delete process.env.TAVILY_API_KEY;
process.env.EXA_API_KEY = 'exa-hardening-test-key';

const originalFetch = globalThis.fetch;
let requestUrl = '';
let requestBody = '';
let fetchPayload: unknown = {};

globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
  requestUrl = String(url);
  requestBody = typeof init?.body === 'string' ? init.body : '';
  return new Response(JSON.stringify(fetchPayload), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}) as typeof fetch;

interface SearchPayload {
  provider?: string;
  results?: Array<{ title?: unknown; url?: unknown; snippet?: unknown }>;
  error?: unknown;
}

async function requestSearch(POST: (request: unknown) => Promise<Response>) {
  const { NextRequest } = await import('next/server');
  const response = await POST(
    new NextRequest('http://localhost/api/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'coffee roasters' }),
    }),
  );
  assert.equal(response.status, 200);
  return (await response.json()) as SearchPayload;
}

async function main() {
  const { POST } = await import('../../app/api/search/route');

  // Exa
  delete process.env.SERPER_API_KEY;
  delete process.env.TAVILY_API_KEY;
  delete process.env.TINYFISH_API_KEY;
  process.env.EXA_API_KEY = 'exa-hardening-test-key';
  fetchPayload = {
    results: [
      { title: 12345, url: null, text: { nested: 'not-a-string' } },
      { title: 'Valid Co', url: 'https://valid.example.com', text: 'A valid result snippet' },
    ],
  };
  const exa = await requestSearch(POST as (request: unknown) => Promise<Response>);
  assert.equal(exa.provider, 'exa');
  assert.equal(exa.error, null);
  assert.equal(requestUrl, 'https://api.exa.ai/search');
  assert.ok(requestBody.includes('coffee roasters'));
  assert.equal(exa.results?.length, 2);
  assert.deepEqual(exa.results[0], { title: '', url: '', snippet: '' });
  assert.deepEqual(exa.results[1], {
    title: 'Valid Co',
    url: 'https://valid.example.com',
    snippet: 'A valid result snippet',
  });

  // Serper
  delete process.env.EXA_API_KEY;
  process.env.SERPER_API_KEY = 'serper-hardening-test-key';
  fetchPayload = {
    organic: [
      { title: 42, link: null, snippet: { nested: true } },
      { title: 'Serper Co', link: 'https://serper.example.com', snippet: 'Serper snippet' },
    ],
  };
  const serper = await requestSearch(POST as (request: unknown) => Promise<Response>);
  assert.equal(serper.provider, 'serper');
  assert.equal(requestUrl, 'https://google.serper.dev/search');
  assert.deepEqual(serper.results?.[0], { title: '', url: '', snippet: '' });
  assert.deepEqual(serper.results?.[1], {
    title: 'Serper Co',
    url: 'https://serper.example.com',
    snippet: 'Serper snippet',
  });

  // TinyFish
  delete process.env.SERPER_API_KEY;
  process.env.TINYFISH_API_KEY = 'tinyfish-hardening-test-key';
  fetchPayload = {
    results: [
      { title: 9, url: null, snippet: { nested: 'not-a-string' } },
      {
        title: 'TinyFish Co',
        url: 'https://tinyfish.example.com',
        snippet: `TinyFish ${'y'.repeat(400)}`,
      },
    ],
  };
  const tinyfish = await requestSearch(POST as (request: unknown) => Promise<Response>);
  assert.equal(tinyfish.provider, 'tinyfish');
  assert.equal(requestUrl, 'https://api.search.tinyfish.ai?query=coffee%20roasters');
  assert.deepEqual(tinyfish.results?.[0], { title: '', url: '', snippet: '' });
  assert.equal(tinyfish.results?.[1]?.title, 'TinyFish Co');
  assert.equal(tinyfish.results?.[1]?.url, 'https://tinyfish.example.com');
  assert.equal(tinyfish.results?.[1]?.snippet, `TinyFish ${'y'.repeat(291)}`);

  // Tavily
  delete process.env.TINYFISH_API_KEY;
  process.env.TAVILY_API_KEY = 'tavily-hardening-test-key';
  fetchPayload = {
    results: [
      { title: 7, url: null, content: { nested: true } },
      {
        title: 'Tavily Co',
        url: 'https://tavily.example.com',
        content: `Tavily ${'x'.repeat(400)}`,
      },
    ],
  };
  const tavily = await requestSearch(POST as (request: unknown) => Promise<Response>);
  assert.equal(tavily.provider, 'tavily');
  assert.equal(requestUrl, 'https://api.tavily.com/search');
  assert.deepEqual(tavily.results?.[0], { title: '', url: '', snippet: '' });
  assert.equal(tavily.results?.[1]?.title, 'Tavily Co');
  assert.equal(tavily.results?.[1]?.url, 'https://tavily.example.com');
  assert.equal(tavily.results?.[1]?.snippet, `Tavily ${'x'.repeat(293)}`);

  // Provider failure bodies must be read through the shared bounded/canceling
  // reader and redacted before logging (no secret or unbounded echo).
  delete process.env.TINYFISH_API_KEY;
  delete process.env.TAVILY_API_KEY;
  delete process.env.EXA_API_KEY;
  const providerSecret = 'serper-secret-value-123';
  process.env.SERPER_API_KEY = providerSecret;
  let errorBodyCancelled = false;
  let errorBodyController: ReadableStreamDefaultController<Uint8Array> | undefined;
  let errorBodyInterval: ReturnType<typeof setInterval> | undefined;
  const encoder = new TextEncoder();
  const errorBody = new ReadableStream<Uint8Array>({
    start(controller) {
      errorBodyController = controller;
      errorBodyInterval = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(` ${providerSecret} xxxxx`));
        } catch {
          if (errorBodyInterval) clearInterval(errorBodyInterval);
        }
      }, 20);
    },
    cancel() {
      errorBodyCancelled = true;
      if (errorBodyInterval) clearInterval(errorBodyInterval);
    },
  });
  globalThis.fetch = (async (url: unknown) => {
    const href = String(url);
    if (href.includes('google.serper.dev')) {
      return new Response(errorBody, {
        status: 500,
        headers: { 'Content-Type': 'text/plain' },
      });
    }
    if (href.includes('html.duckduckgo.com')) {
      return new Response('<html><body></body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    }
    throw new Error(`unexpected fetch ${href}`);
  }) as typeof fetch;

  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(' '));
  };
  const startedAt = Date.now();
  let errorOutcome: { timedOut: boolean; status?: number } = { timedOut: false };
  try {
    const pending = requestSearch(POST as (request: unknown) => Promise<Response>);
    const timeout = new Promise<'timeout'>((resolve) =>
      setTimeout(() => resolve('timeout'), 2_500),
    );
    const winner = await Promise.race([
      pending.then((value) => ({ value })),
      timeout.then(() => 'timeout' as const),
    ]);
    if (winner === 'timeout') {
      errorBodyCancelled = false;
      errorOutcome = { timedOut: true };
      try {
        errorBodyController?.close();
      } catch {}
    } else {
      errorOutcome = { timedOut: false, status: 200 };
      void winner.value;
    }
  } finally {
    console.warn = originalWarn;
    if (errorBodyInterval) clearInterval(errorBodyInterval);
  }
  const elapsed = Date.now() - startedAt;
  assert.equal(
    errorOutcome.timedOut,
    false,
    `search route hung on trickling provider error body (${elapsed}ms)`,
  );
  assert.equal(errorBodyCancelled, true, 'search route must cancel provider error body reader');
  assert.ok(elapsed < 2_000, `search route error body read took ${elapsed}ms, expected bounded`);
  const serperWarning = warnings.find((line) => line.includes('serper failed')) ?? '';
  assert.ok(
    serperWarning.includes('[redacted]') && !serperWarning.includes(providerSecret),
    `provider error log must redact secrets and stay bounded, got ${JSON.stringify(serperWarning).slice(0, 400)}`,
  );
  assert.ok(
    serperWarning.length < 500,
    `provider error log must be bounded, got ${serperWarning.length} chars`,
  );

  console.log('PASS: search route defends against non-string Exa/Serper/TinyFish/Tavily result fields');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    globalThis.fetch = originalFetch;
  });
