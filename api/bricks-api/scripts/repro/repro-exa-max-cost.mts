import assert from 'node:assert/strict';

process.env.EXA_API_KEY = 'test-key';

const originalFetch = globalThis.fetch;
const { exaSearchProvider } = await import('../../lib/deep-research/search-providers/exa');

async function captureMaxCost(envValue: string): Promise<number> {
  process.env.EXA_MAX_COST_DOLLARS = envValue;
  let captured: string | undefined;
  globalThis.fetch = (async (_url, init) => {
    captured = init?.body as string;
    return new Response('bad request', { status: 400 });
  }) as typeof fetch;
  try {
    await exaSearchProvider.runSearch({
      prompt: 'goal',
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
  const body = JSON.parse(captured!) as { budget?: { maxCostDollars?: number } };
  const value = body.budget?.maxCostDollars;
  assert.ok(typeof value === 'number', 'maxCostDollars missing from request body');
  return value;
}

const low = await captureMaxCost('0.5');
assert.equal(low, 1, `EXA_MAX_COST_DOLLARS=0.5 should clamp to 1, got ${low}`);
console.log('PASS: 0.5 clamped to 1');

const positiveLow = await captureMaxCost('1');
assert.equal(positiveLow, 1, `EXA_MAX_COST_DOLLARS=1 stays 1, got ${positiveLow}`);
console.log('PASS: 1 stays 1');

const high = await captureMaxCost('500');
assert.equal(high, 100, `EXA_MAX_COST_DOLLARS=500 should clamp to 100, got ${high}`);
console.log('PASS: 500 clamped to 100');

process.env.EXA_MAX_COST_DOLLARS = '';
const fallback = await captureMaxCost('not-a-number');
assert.equal(fallback, 2, `non-numeric should keep default 2, got ${fallback}`);
console.log('PASS: non-numeric keeps default 2');

for (const value of ['0', '-1', '-0.5']) {
  const zeroOrNegative = await captureMaxCost(value);
  assert.equal(
    zeroOrNegative,
    2,
    `EXA_MAX_COST_DOLLARS=${value} should fall back to default 2, got ${zeroOrNegative}`,
  );
  console.log(`PASS: ${value} falls back to default 2`);
}
