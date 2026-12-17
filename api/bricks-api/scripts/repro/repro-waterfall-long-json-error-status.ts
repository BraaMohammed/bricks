import assert from 'node:assert/strict';

process.env.NVIDIA_NIM_API_KEY = 'nvidia-long-json-test-key';
process.env.OPENROUTER_API_KEY = 'openrouter-long-json-test-key';
delete process.env.OLLAMA_BASE_URL;
delete process.env.CLOUDFLARE_TOKEN;
delete process.env.CLOUDFLARE_ACCOUNT_ID;
delete process.env.GOOGLE_AI_STUDIO_API_KEY;
delete process.env.GROQ_API_KEY;

const longErrorBody = JSON.stringify({
  error: {
    message: 'provider rejected request',
    detail: 'x'.repeat(1_000),
  },
});

const successBody = JSON.stringify({
  id: 'chatcmpl-long-json-test',
  object: 'chat.completion',
  created: 1,
  model: 'deepseek/deepseek-v4.1-flash',
  choices: [
    {
      index: 0,
      message: { role: 'assistant', content: 'ok' },
      finish_reason: 'stop',
    },
  ],
});

const realFetch = globalThis.fetch;
let firstProviderStatus = 429;
let nvidiaCalls = 0;
let openrouterCalls = 0;

globalThis.fetch = (async (input: unknown) => {
  const url = String(input);
  if (url.includes('integrate.api.nvidia.com')) {
    nvidiaCalls++;
    return new Response(longErrorBody, {
      status: firstProviderStatus,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (url.includes('openrouter.ai')) {
    openrouterCalls++;
    return new Response(successBody, {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  throw new Error(`unexpected fetch ${url}`);
}) as typeof fetch;

async function main(): Promise<void> {
  const { runWaterfall, isWaterfallError } = await import('../../app/api/ai/waterfall');
  const { health } = await import('../../app/api/ai/provider-health');

  // Long JSON 429 must keep status 429 -> rate_limit cooldown, then fall through.
  const first = await runWaterfall({
    model: 'deepseek-v4.1-flash',
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.equal(isWaterfallError(first), false, 'waterfall should fall through to OpenRouter');
  if (!isWaterfallError(first)) {
    assert.equal(first.providerUsed, 'openrouter');
  }
  assert.equal(nvidiaCalls, 1);
  assert.equal(openrouterCalls, 1);
  const rateLimitEntry = health.getAll()['nvidia-nim'];
  assert.equal(
    rateLimitEntry?.reason,
    'rate_limit',
    `long-JSON 429 must classify as rate limit, got ${JSON.stringify(rateLimitEntry)}`,
  );

  // Long JSON 401 must keep status 4xx -> short auth error cooldown (10s), not the
  // generic catch/network error cooldown (20s).
  health.reset('nvidia-nim');
  firstProviderStatus = 401;
  const second = await runWaterfall({
    model: 'deepseek-v4.1-flash',
    messages: [{ role: 'user', content: 'hi' }],
  });
  assert.equal(isWaterfallError(second), false);
  if (!isWaterfallError(second)) {
    assert.equal(second.providerUsed, 'openrouter');
  }
  assert.equal(nvidiaCalls, 2);
  assert.equal(openrouterCalls, 2);
  const authEntry = health.getAll()['nvidia-nim'];
  assert.equal(authEntry?.reason, 'error');
  const remainingMs = authEntry.coolingUntil - Date.now();
  assert.ok(
    remainingMs > 0 && remainingMs < 15_000,
    `long-JSON 401 must use the 10s auth-error cooldown, got ${remainingMs}ms`,
  );

  console.log('PASS: long-JSON waterfall 429/4xx bodies preserve status classification and cooldowns');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    globalThis.fetch = realFetch;
  });
