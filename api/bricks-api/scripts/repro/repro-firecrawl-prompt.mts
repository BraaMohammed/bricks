import assert from 'node:assert/strict';

process.env.FIRECRAWL_KEY = 'test-key';

const originalFetch = globalThis.fetch;
const { firecrawlSearchProvider } = await import(
  '../../lib/deep-research/search-providers/firecrawl'
);

let captured: string | undefined;
globalThis.fetch = (async (_url, init) => {
  if (init?.method === 'POST') {
    captured = init.body as string;
    return new Response('prompt too long', { status: 400 });
  }
  throw new Error('unexpected fetch');
}) as typeof fetch;

try {
  await firecrawlSearchProvider.runSearch({
    prompt: 'x'.repeat(12_000),
    level: 'medium',
    maxWaitMs: 5_000,
    signal: new AbortController().signal,
    onEvent: () => {},
  });
} catch {
  // create fails on purpose after body capture
} finally {
  globalThis.fetch = originalFetch;
}

assert.ok(captured, 'no request body captured');
const body = JSON.parse(captured!) as { prompt?: string };
assert.ok(typeof body.prompt === 'string', 'prompt missing from request body');
assert.ok(
  body.prompt.length <= 10_000,
  `prompt should be truncated to 10000 chars, got ${body.prompt.length}`,
);
assert.ok(
  (captured!.length === undefined ? true : true) && body.prompt === 'x'.repeat(10_000),
  'prompt should be truncated (not altered)',
);
console.log('PASS: prompt truncated to 10,000 chars before sending');
