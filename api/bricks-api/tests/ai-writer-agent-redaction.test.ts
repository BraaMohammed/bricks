/**
 * AI Writer Agent provider-layer redaction tests: upstream error detail
 * redaction and caps, body/network error redaction, empty-response
 * diagnostics, waterfall log/error redaction, and Ollama base URL
 * sanitization.
 *
 * All provider HTTP is mocked; this script never makes a real network call.
 * Run with: npx tsx tests/ai-writer-agent-redaction.test.ts
 */

import assert from 'node:assert/strict';
import { health } from '../app/api/ai/provider-health';
import { isWaterfallError, runWaterfall } from '../app/api/ai/waterfall';
import { chatCompletion } from '../lib/ai-providers';
import { extractErrorMessage } from '../lib/ai-providers/http';
import { redactErrorDetail } from '../lib/redact';
import {
  captureAiProviderError,
  withEnvAndFetch,
} from './helpers/ai-writer-test-helpers';

async function testUpstreamErrorDetailRedaction(): Promise<void> {
  const secret = 'sk-test-secret+with/slash=chars';
  const encoded = encodeURIComponent(secret);
  const bodyText = [
    `Incorrect API key provided: ${secret}`,
    `encoded=${encoded}`,
    `Authorization: Bearer ${secret}`,
    `key=${secret}`,
    'Bearer standalone-token-abcdefgh',
    'sk-other-token-abcdefghij',
    'AIzaOtherFakeGeminiKey12345',
    'x-api-key: letmein-value',
    'key=query-secret-value',
    'Authorization: Bearer quotedtoken123',
  ].join(' | ');
  const mockFetch = (async () =>
    new Response(JSON.stringify({ error: { message: bodyText } }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;

  await withEnvAndFetch({ OPENAI_API_KEY: secret }, mockFetch, async () => {
    const error = await captureAiProviderError(() =>
      chatCompletion({
        provider: 'openai',
        model: 'gpt-5',
        messages: [{ role: 'user', content: 'hello' }],
      }),
    );
    assert.equal(error.status, 502);
    assert.equal(error.type, 'upstream_error');
    assert.equal(error.provider, 'openai');
    assert.ok(
      !error.message.includes(secret),
      'raw configured key must be redacted',
    );
    assert.ok(
      !error.message.includes(encoded),
      'URL-encoded configured key must be redacted',
    );
    for (const leaked of [
      'standalone-token-abcdefgh',
      'sk-other-token-abcdefghij',
      'AIzaOtherFakeGeminiKey12345',
      'letmein-value',
      'query-secret-value',
      'quotedtoken123',
    ]) {
      assert.ok(
        !error.message.includes(leaked),
        'auth pattern value must be redacted',
      );
    }
    assert.match(error.message, /\[redacted\]/);
    assert.match(error.message, /HTTP 401/);
    assert.ok(
      error.message.includes(
        'Check OPENAI_API_KEY in api/bricks-api/.env.local.',
      ),
    );
  });
}

function testErrorDetailCapAndStandaloneRedaction(): void {
  assert.equal(extractErrorMessage(''), '');
  assert.equal(extractErrorMessage('   '), '');
  assert.equal(extractErrorMessage('x'.repeat(1000)).length, 300);
  assert.equal(
    extractErrorMessage(JSON.stringify({ error: { message: 'y'.repeat(800) } }))
      .length,
    300,
  );
  const redacted = extractErrorMessage(
    JSON.stringify({
      error: {
        message:
          'upstream said Authorization: Bearer abcdef123456 and key=supersecretvalue',
      },
    }),
  );
  assert.ok(!redacted.includes('abcdef123456'));
  assert.ok(!redacted.includes('supersecretvalue'));
  assert.match(redacted, /\[redacted\]/);
}

async function testBodyReadErrorWrapping(): Promise<void> {
  const secret = 'sk-test-body-secret-abcdef';
  const timeoutResponse = {
    ok: true,
    status: 200,
    statusText: 'OK',
    text: () =>
      Promise.reject(
        Object.assign(new Error('The operation was aborted'), {
          name: 'TimeoutError',
        }),
      ),
  } as unknown as Response;
  const timeoutFetch = (async () => timeoutResponse) as typeof fetch;

  await withEnvAndFetch({ OPENAI_API_KEY: secret }, timeoutFetch, async () => {
    const error = await captureAiProviderError(() =>
      chatCompletion({
        provider: 'openai',
        model: 'gpt-5',
        messages: [{ role: 'user', content: 'hello' }],
      }),
    );
    assert.equal(error.status, 502);
    assert.equal(error.type, 'upstream_error');
    assert.match(error.message, /Failed to reach openai: timed out after 120s/);
  });

  const streamErrorResponse = {
    ok: true,
    status: 200,
    statusText: 'OK',
    text: () =>
      Promise.reject(new Error(`stream closed after sending ${secret}`)),
  } as unknown as Response;
  const streamFetch = (async () => streamErrorResponse) as typeof fetch;

  await withEnvAndFetch({ OPENAI_API_KEY: secret }, streamFetch, async () => {
    const error = await captureAiProviderError(() =>
      chatCompletion({
        provider: 'openai',
        model: 'gpt-5',
        messages: [{ role: 'user', content: 'hello' }],
      }),
    );
    assert.equal(error.status, 502);
    assert.equal(error.type, 'upstream_error');
    assert.match(
      error.message,
      /Failed to reach openai: stream closed after sending \[redacted\]/,
    );
    assert.ok(!error.message.includes(secret));
  });
}

async function testHttp200ErrorPayloadRedaction(): Promise<void> {
  const cases = [
    {
      provider: 'openai',
      envVar: 'OPENAI_API_KEY',
      model: 'gpt-5',
      secret: 'sk-test-http200-secret+slash=1',
    },
    {
      provider: 'gemini',
      envVar: 'GOOGLE_AI_STUDIO_API_KEY',
      model: 'gemini-2.5-pro',
      secret: 'AIzaHttp200FakeGeminiKey0001',
    },
    {
      provider: 'anthropic',
      envVar: 'ANTHROPIC_API_KEY',
      model: 'claude-sonnet-4-5',
      secret: 'sk-ant-http200-secret+fake',
    },
  ];

  for (const testCase of cases) {
    const encoded = encodeURIComponent(testCase.secret);
    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          error: {
            message: `Bearer ${testCase.secret} raw=${testCase.secret} encoded=${encoded} extra sk-other-token-abcdefghij`,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    await withEnvAndFetch(
      { [testCase.envVar]: testCase.secret },
      mockFetch,
      async () => {
        const error = await captureAiProviderError(() =>
          chatCompletion({
            provider: testCase.provider,
            model: testCase.model,
            messages: [{ role: 'user', content: 'hello' }],
          }),
        );
        assert.equal(error.status, 502);
        assert.equal(error.type, 'upstream_error');
        assert.equal(error.provider, testCase.provider);
        assert.ok(
          !error.message.includes(testCase.secret),
          `${testCase.provider} configured secret must be redacted`,
        );
        assert.ok(
          !error.message.includes(encoded),
          `${testCase.provider} encoded secret must be redacted`,
        );
        assert.ok(
          !error.message.includes('sk-other-token-abcdefghij'),
          `${testCase.provider} token pattern must be redacted`,
        );
        assert.match(error.message, /returned an error:/);
        assert.match(error.message, /\[redacted\]/);
      },
    );
  }
}

async function testNetworkErrorReasonCappedAndRedacted(): Promise<void> {
  const secret = 'sk-test-network-secret-abcdef';
  const longReason = `connect failed using ${secret} Authorization: Bearer othertoken12345 ${'z'.repeat(800)}`;
  const mockFetch = (async () => {
    throw new Error(longReason);
  }) as typeof fetch;

  await withEnvAndFetch({ OPENAI_API_KEY: secret }, mockFetch, async () => {
    const error = await captureAiProviderError(() =>
      chatCompletion({
        provider: 'openai',
        model: 'gpt-5',
        messages: [{ role: 'user', content: 'hello' }],
      }),
    );
    assert.equal(error.status, 502);
    assert.equal(error.type, 'upstream_error');
    assert.match(
      error.message,
      /Failed to reach openai: connect failed using \[redacted\]/,
    );
    assert.ok(!error.message.includes(secret));
    assert.ok(!error.message.includes('othertoken12345'));
    assert.ok(
      error.message.length <= 'Failed to reach openai: '.length + 300,
      `network error reason must be capped at 300 chars, got ${error.message.length}`,
    );
  });
}

async function testWaterfallRedactionAndCap(): Promise<void> {
  const secret = 'sk-waterfall-secret+with/slash=1';
  const encoded = encodeURIComponent(secret);
  const baseEnv = {
    OLLAMA_BASE_URL: undefined,
    NVIDIA_NIM_API_KEY: undefined,
    CLOUDFLARE_TOKEN: undefined,
    CLOUDFLARE_ACCOUNT_ID: undefined,
    CLOUDFLARE_ACOUNT_ID: undefined,
    OPENROUTER_API_KEY: secret,
    GOOGLE_AI_STUDIO_API_KEY: undefined,
    GROQ_API_KEY: undefined,
  };
  const logs: string[] = [];
  const originalLog = console.log;
  const originalWarn = console.warn;
  const originalError = console.error;
  const capture = (...args: unknown[]) => {
    logs.push(args.map((entry) => String(entry)).join(' '));
  };
  console.log = capture;
  console.warn = capture;
  console.error = capture;
  health.reset('openrouter');
  try {
    let call = 0;
    const mockFetch = (async () => {
      call += 1;
      if (call === 1) {
        return new Response(
          JSON.stringify({
            error: {
              message: `bad key ${secret} encoded=${encoded} ${'x'.repeat(1000)}`,
            },
          }),
          { status: 500, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (call === 2) {
        return new Response(
          `non-json body containing ${secret} ${encoded} ${'p'.repeat(1000)}`,
          { status: 200, headers: { 'Content-Type': 'text/plain' } },
        );
      }
      const filler = call === 3 ? 'y' : 'q';
      throw new Error(
        `network failure ${secret} encoded=${encoded} Authorization: Bearer othertoken12345 ${filler.repeat(1000)}`,
      );
    }) as typeof fetch;

    await withEnvAndFetch(baseEnv, mockFetch, async () => {
      health.reset('openrouter');
      const first = await runWaterfall({
        model: 'kimi-k2.6',
        messages: [{ role: 'user', content: 'hi' }],
      });
      assert.equal(isWaterfallError(first), true);

      health.reset('openrouter');
      const second = await runWaterfall(
        {
          model: 'kimi-k2.6',
          messages: [{ role: 'user', content: 'hi' }],
        },
        {
          redact: (text) => redactErrorDetail(text, [secret]),
          maxDetailChars: 120,
        },
      );
      assert.equal(isWaterfallError(second), true);

      health.reset('openrouter');
      const third = await runWaterfall({
        model: 'kimi-k2.6',
        messages: [{ role: 'user', content: 'hi' }],
      });
      assert.equal(isWaterfallError(third), true);

      health.reset('openrouter');
      const modelWithSecret = `${secret}${'m'.repeat(1000)}`;
      const adapterError = await captureAiProviderError(() =>
        chatCompletion({
          provider: 'waterfall',
          model: modelWithSecret,
          messages: [{ role: 'user', content: 'hi' }],
        }),
      );
      assert.equal(adapterError.status, 502);
      assert.equal(adapterError.type, 'upstream_error');
      assert.equal(adapterError.provider, 'waterfall');
      assert.ok(
        adapterError.message.length <= 300,
        `waterfall adapter error must be capped at 300 chars, got ${adapterError.message.length}`,
      );
      assert.ok(!adapterError.message.includes(secret));
      assert.ok(!adapterError.message.includes(encoded));
    });

    const joined = logs.join('\n');
    assert.ok(joined.length > 0, 'waterfall should log provider failures');
    assert.ok(!joined.includes(secret), 'logs must redact raw configured key');
    assert.ok(!joined.includes(encoded), 'logs must redact URL-encoded key');
    assert.ok(!joined.includes('othertoken12345'), 'logs must redact bearer tokens');
    assert.ok(
      !joined.includes('p'.repeat(150)),
      'custom maxDetailChars must cap upstream detail',
    );
    assert.ok(
      !joined.includes('y'.repeat(320)),
      'default detail cap must bound thrown error messages',
    );
    assert.ok(
      !joined.includes('q'.repeat(320)),
      'adapter detail cap must bound thrown error messages',
    );
    assert.ok(
      logs.every((line) => line.length <= 600),
      `waterfall log lines should stay bounded, longest=${Math.max(...logs.map((line) => line.length))}`,
    );
    assert.ok(joined.length < 4000, `waterfall logs should stay bounded, got ${joined.length}`);
    assert.ok(call >= 4, 'all waterfall scenarios should have reached fetch');
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
    console.error = originalError;
    health.reset('openrouter');
  }
}

async function testEmptyResponseDiagnosticRedaction(): Promise<void> {
  const longMarker = 'z'.repeat(300);
  const cases = [
    {
      provider: 'openai',
      envVar: 'OPENAI_API_KEY',
      key: 'sk-test-empty-diag-openai-secret',
      model: 'gpt-5',
      expectedDetail: /finish_reason:/,
      fetchMock: (key: string) =>
        (async () =>
          new Response(
            JSON.stringify({
              choices: [
                {
                  finish_reason: `${key} Authorization: Bearer standalone-token-123456 ${longMarker}`,
                  message: { role: 'assistant', content: '' },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )) as typeof fetch,
    },
    {
      provider: 'gemini',
      envVar: 'GOOGLE_AI_STUDIO_API_KEY',
      key: 'AIzaTestEmptyDiagGeminiKey0001',
      model: 'gemini-2.5-pro',
      expectedDetail: /finish_reason:/,
      fetchMock: (key: string) =>
        (async () =>
          new Response(
            JSON.stringify({
              candidates: [
                {
                  content: { parts: [] },
                  finishReason: `${key} ${longMarker}`,
                },
              ],
              promptFeedback: { blockReason: `${key} ${longMarker}` },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )) as typeof fetch,
    },
    {
      provider: 'anthropic',
      envVar: 'ANTHROPIC_API_KEY',
      key: 'sk-ant-empty-diag-secret-0001',
      model: 'claude-sonnet-4-5',
      expectedDetail: /stop_reason:/,
      fetchMock: (key: string) =>
        (async () =>
          new Response(
            JSON.stringify({
              content: [],
              stop_reason: `${key} ${longMarker}`,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )) as typeof fetch,
    },
  ];

  for (const testCase of cases) {
    await withEnvAndFetch(
      { [testCase.envVar]: testCase.key },
      testCase.fetchMock(testCase.key),
      async () => {
        const error = await captureAiProviderError(() =>
          chatCompletion({
            provider: testCase.provider,
            model: testCase.model,
            messages: [{ role: 'user', content: 'hello' }],
          }),
        );
        assert.equal(error.status, 502);
        assert.equal(error.type, 'upstream_error');
        assert.match(error.message, testCase.expectedDetail);
        assert.ok(
          !error.message.includes(testCase.key),
          `${testCase.provider} configured key must be redacted in diagnostics`,
        );
        assert.ok(
          !error.message.includes('standalone-token-123456'),
          `${testCase.provider} bearer token must be redacted in diagnostics`,
        );
        assert.ok(
          !error.message.includes('z'.repeat(201)),
          `${testCase.provider} diagnostics must be capped at 200 chars`,
        );
        assert.match(error.message, /\[redacted\]/);
      },
    );
  }
}

async function testOllamaErrorBaseUrlRedaction(): Promise<void> {
  const failFetch = (async () => {
    throw new Error('connect ECONNREFUSED');
  }) as typeof fetch;

  for (const baseUrl of [
    'http://user:super-secret-pass@ollama.test:11434/?token=query-secret-token',
    'http://user:super-secret-pass@ollama.test:11434',
  ]) {
    await withEnvAndFetch({ OLLAMA_BASE_URL: baseUrl }, failFetch, async () => {
      const error = await captureAiProviderError(() =>
        chatCompletion({
          provider: 'ollama',
          model: 'llama3.2:latest',
          messages: [{ role: 'user', content: 'hello' }],
        }),
      );
      assert.equal(error.status, 502);
      assert.equal(error.type, 'upstream_error');
      assert.equal(error.provider, 'ollama');
      assert.ok(!error.message.includes('super-secret-pass'));
      assert.ok(!error.message.includes('user:'));
      assert.ok(!error.message.includes('query-secret-token'));
      assert.ok(error.message.includes('http://ollama.test:11434'));
      assert.ok(error.message.includes('OLLAMA_BASE_URL'));
    });
  }

  const invalidBase =
    'ollama-secret-user@localhost:11434?token=query-secret-token';
  await withEnvAndFetch({ OLLAMA_BASE_URL: invalidBase }, failFetch, async () => {
    const error = await captureAiProviderError(() =>
      chatCompletion({
        provider: 'ollama',
        model: 'llama3.2:latest',
        messages: [{ role: 'user', content: 'hello' }],
      }),
    );
    assert.equal(error.status, 502);
    assert.ok(!error.message.includes('ollama-secret-user'));
    assert.ok(!error.message.includes('query-secret-token'));
    assert.ok(error.message.includes('localhost:11434'));
  });

  await withEnvAndFetch(
    { OLLAMA_BASE_URL: 'http://localhost:11434' },
    failFetch,
    async () => {
      const error = await captureAiProviderError(() =>
        chatCompletion({
          provider: 'ollama',
          model: 'llama3.2:latest',
          messages: [{ role: 'user', content: 'hello' }],
        }),
      );
      assert.equal(error.status, 502);
      assert.ok(error.message.includes('http://localhost:11434'));
    },
  );

  await withEnvAndFetch(
    { OLLAMA_BASE_URL: 'user:pass@host:11434' },
    failFetch,
    async () => {
      const error = await captureAiProviderError(() =>
        chatCompletion({
          provider: 'ollama',
          model: 'llama3.2:latest',
          messages: [{ role: 'user', content: 'hello' }],
        }),
      );
      assert.equal(error.status, 502);
      assert.ok(!error.message.includes('pass@host'));
      assert.ok(error.message.includes('host:11434'));
    },
  );
}

async function testOllamaWrappedFetchErrorRedaction(): Promise<void> {
  const malformedBase =
    'http://user:pass@host:badport?token=super-secret-token';
  const malformedError = `Failed to parse URL from ${malformedBase} Authorization: Bearer bearer-secret-123 ${'l'.repeat(800)}`;
  const throwMalformed = (async () => {
    throw new Error(malformedError);
  }) as typeof fetch;

  await withEnvAndFetch(
    { OLLAMA_BASE_URL: malformedBase },
    throwMalformed,
    async () => {
      const error = await captureAiProviderError(() =>
        chatCompletion({
          provider: 'ollama',
          model: 'llama3.2:latest',
          messages: [{ role: 'user', content: 'hello' }],
        }),
      );
      assert.equal(error.status, 502);
      assert.equal(error.type, 'upstream_error');
      assert.equal(error.provider, 'ollama');
      assert.ok(!error.message.includes('user:pass'));
      assert.ok(!error.message.includes('user:'));
      assert.ok(!error.message.includes('super-secret-token'));
      assert.ok(!error.message.includes('bearer-secret-123'));
      assert.ok(
        !error.message.includes('l'.repeat(320)),
        'wrapped error message detail must be capped',
      );
      assert.ok(error.message.includes('http://host:badport'));
      assert.ok(error.message.includes('OLLAMA_BASE_URL'));
    },
  );

  const thrownUrl =
    'http://someone:top-secret@bad.test:99999/path?token=query-leak-value';
  const throwEmbeddedUrl = (async () => {
    throw new Error(`Failed to parse URL from ${thrownUrl}`);
  }) as typeof fetch;

  await withEnvAndFetch(
    { OLLAMA_BASE_URL: 'http://localhost:11434' },
    throwEmbeddedUrl,
    async () => {
      const error = await captureAiProviderError(() =>
        chatCompletion({
          provider: 'ollama',
          model: 'llama3.2:latest',
          messages: [{ role: 'user', content: 'hello' }],
        }),
      );
      assert.equal(error.status, 502);
      assert.equal(error.type, 'upstream_error');
      assert.ok(!error.message.includes('someone:top-secret'));
      assert.ok(!error.message.includes('top-secret'));
      assert.ok(!error.message.includes('query-leak-value'));
      assert.ok(error.message.includes('http://bad.test:99999/path'));
      assert.ok(error.message.includes('http://localhost:11434'));
    },
  );
}

async function main(): Promise<void> {
  await testUpstreamErrorDetailRedaction();
  testErrorDetailCapAndStandaloneRedaction();
  await testBodyReadErrorWrapping();
  await testHttp200ErrorPayloadRedaction();
  await testNetworkErrorReasonCappedAndRedacted();
  await testWaterfallRedactionAndCap();
  await testEmptyResponseDiagnosticRedaction();
  await testOllamaErrorBaseUrlRedaction();
  await testOllamaWrappedFetchErrorRedaction();
  console.log('ai-writer-agent redaction tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
