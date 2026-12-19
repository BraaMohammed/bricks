/**
 * AI Writer Agent provider adapter tests: token-field/reasoning helpers,
 * missing-key and empty-response errors, request construction (Gemini,
 * Anthropic, Groq), and abort propagation.
 *
 * All provider HTTP is mocked; this script never makes a real network call.
 * Run with: npx tsx tests/ai-writer-agent-adapters.test.ts
 */

import assert from 'node:assert/strict';
import {
  chatCompletion,
  getProvider,
  isReasoningModelId,
  usesMaxCompletionTokensField,
} from '../lib/ai-providers';
import {
  captureAiProviderError,
  withEnvAndFetch,
} from './helpers/ai-writer-test-helpers';

function testTokenFieldLogic(): void {
  for (const model of [
    'gpt-6',
    'gpt-6-mini',
    'gpt-5',
    'gpt-5.1',
    'GPT-5',
    'openai/gpt-5',
    'o1',
    'o3',
    'o4-mini',
    'openai/o3-mini',
  ]) {
    assert.equal(
      usesMaxCompletionTokensField(model),
      true,
      `uses max_completion_tokens for ${model}`,
    );
  }
  for (const model of [
    'deepseek-v4.1-flash',
    'opencode-go/deepseek-v4.1-flash',
    'deepseek-r1',
    'gpt-4o',
    'gpt-4.1',
    'claude-sonnet-4-5',
    'gemini-2.5-pro',
    'llama-3.3-70b-versatile',
    'o0',
  ]) {
    assert.equal(
      usesMaxCompletionTokensField(model),
      false,
      `uses max_tokens for ${model}`,
    );
  }

  for (const model of [
    'deepseek-v4.1-flash',
    'opencode-go/deepseek-v4.1-flash',
    'deepseek-chat',
    'deepseek',
    'gpt-oss-120b',
    'openai/gpt-5',
    'o3',
    'gpt-6',
    'qwen-qwq-32b',
    'my-model-reasoning',
    'gemini-2.5-pro-thinking',
  ]) {
    assert.equal(
      isReasoningModelId(model),
      true,
      `reasoning model: ${model}`,
    );
  }
  for (const model of [
    'gpt-4o',
    'gpt-4.1',
    'claude-sonnet-4-5',
    'gemini-2.5-pro',
    'llama-3.3-70b-versatile',
    'qwen3-32b',
  ]) {
    assert.equal(
      isReasoningModelId(model),
      false,
      `non-reasoning model: ${model}`,
    );
  }
}

async function testMissingEnvKeyErrors(): Promise<void> {
  const cases = [
    {
      provider: 'openai',
      envVar: 'OPENAI_API_KEY',
      model: 'gpt-5',
    },
    {
      provider: 'gemini',
      envVar: 'GOOGLE_AI_STUDIO_API_KEY',
      model: 'gemini-2.5-pro',
    },
    {
      provider: 'groq',
      envVar: 'GROQ_API_KEY',
      model: 'llama-3.3-70b-versatile',
    },
    {
      provider: 'anthropic',
      envVar: 'ANTHROPIC_API_KEY',
      model: 'claude-sonnet-4-5',
    },
    {
      provider: 'opencode-go',
      envVar: 'OPENCODE_GO_API_KEY',
      model: 'deepseek-v4.1-flash',
    },
  ];
  const failFetch = (async () => {
    throw new Error('fetch must not run without a configured key');
  }) as typeof fetch;

  for (const testCase of cases) {
    await withEnvAndFetch(
      { [testCase.envVar]: undefined },
      failFetch,
      async () => {
        const chatError = await captureAiProviderError(() =>
          chatCompletion({
            provider: testCase.provider,
            model: testCase.model,
            messages: [{ role: 'user', content: 'hello' }],
          }),
        );
        assert.equal(chatError.status, 400);
        assert.equal(chatError.type, 'configuration_error');
        assert.equal(chatError.provider, testCase.provider);
        assert.ok(
          chatError.message.includes(testCase.envVar),
          `chat error names ${testCase.envVar}`,
        );
        assert.ok(
          chatError.message.includes('api/bricks-api/.env.local'),
          'chat error names .env.local path',
        );

        const listError = await captureAiProviderError(() =>
          getProvider(testCase.provider).listModels(),
        );
        assert.equal(listError.status, 400);
        assert.equal(listError.type, 'configuration_error');
        assert.equal(listError.provider, testCase.provider);
        assert.ok(
          listError.message.includes(testCase.envVar),
          `models error names ${testCase.envVar}`,
        );
        assert.ok(
          listError.message.includes('api/bricks-api/.env.local'),
          'models error names .env.local path',
        );
      },
    );
  }
}

async function testEmptyChatContentErrors(): Promise<void> {
  const openAiCompatibleCases = [
    {
      provider: 'openai',
      envVar: 'OPENAI_API_KEY',
      key: 'sk-test-fake-openai-key-0001',
      model: 'gpt-5',
    },
    {
      provider: 'groq',
      envVar: 'GROQ_API_KEY',
      key: 'gsk_test_fake_groq_key_0001',
      model: 'llama-3.3-70b-versatile',
    },
    {
      provider: 'opencode-go',
      envVar: 'OPENCODE_GO_API_KEY',
      key: 'ocg_test_fake_key_0001',
      model: 'deepseek-v4.1-flash',
    },
  ];

  for (const testCase of openAiCompatibleCases) {
    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'length',
              message: { role: 'assistant', content: '   ' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch;

    await withEnvAndFetch(
      { [testCase.envVar]: testCase.key },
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
        assert.match(error.message, /returned an empty chat response/);
        assert.match(error.message, /finish_reason: length/);
      },
    );
  }

  const anthropicFetch = (async () =>
    new Response(
      JSON.stringify({
        content: [
          { type: 'thinking', thinking: 'hidden reasoning' },
          { type: 'text', text: '   ' },
        ],
        stop_reason: 'max_tokens',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )) as typeof fetch;
  await withEnvAndFetch(
    { ANTHROPIC_API_KEY: 'sk-ant-test-fake-key-0001' },
    anthropicFetch,
    async () => {
      const error = await captureAiProviderError(() =>
        chatCompletion({
          provider: 'anthropic',
          model: 'claude-sonnet-4-5',
          messages: [{ role: 'user', content: 'hello' }],
        }),
      );
      assert.equal(error.status, 502);
      assert.equal(error.type, 'upstream_error');
      assert.match(error.message, /anthropic returned no text content/);
      assert.match(error.message, /stop_reason: max_tokens/);
      assert.match(error.message, /reasoning present but no final content/);
    },
  );

  const geminiFetch = (async () =>
    new Response(
      JSON.stringify({
        candidates: [
          {
            content: { parts: [{ text: '   ' }] },
            finishReason: 'MAX_TOKENS',
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )) as typeof fetch;
  await withEnvAndFetch(
    { GOOGLE_AI_STUDIO_API_KEY: 'AIzaTestFakeGeminiKey0001' },
    geminiFetch,
    async () => {
      const error = await captureAiProviderError(() =>
        chatCompletion({
          provider: 'gemini',
          model: 'gemini-2.5-pro',
          messages: [{ role: 'user', content: 'hello' }],
        }),
      );
      assert.equal(error.status, 502);
      assert.equal(error.type, 'upstream_error');
      assert.match(error.message, /gemini returned an empty chat response/);
      assert.match(error.message, /finish_reason: MAX_TOKENS/);
    },
  );
}

async function testGeminiRequestConstruction(): Promise<void> {
  let capturedUrl = '';
  let capturedBody: Record<string, unknown> = {};
  let capturedSignal: AbortSignal | undefined;
  const schema = {
    type: 'object',
    properties: { message: { type: 'string' } },
    required: ['message'],
    additionalProperties: false,
  };
  const mockFetch = (async (
    url: string | URL | Request,
    init?: RequestInit,
  ) => {
    capturedUrl = String(url);
    capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<
      string,
      unknown
    >;
    capturedSignal = init?.signal ?? undefined;
    return new Response(
      JSON.stringify({
        candidates: [
          { content: { parts: [{ text: '{"message":"ok"}' }] } },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  const controller = new AbortController();
  await withEnvAndFetch(
    { GOOGLE_AI_STUDIO_API_KEY: 'AIzaTestGeminiRequestKey0001' },
    mockFetch,
    async () => {
      const text = await chatCompletion({
        provider: 'gemini',
        model: 'gemini-2.5-pro',
        messages: [
          { role: 'system', content: 'You are concise.' },
          { role: 'user', content: 'Draft it.' },
          { role: 'assistant', content: 'Draft.' },
          { role: 'user', content: 'Improve it.' },
        ],
        maxTokens: 500,
        temperature: 0.4,
        responseSchema: schema,
        signal: controller.signal,
      });
      assert.equal(text, '{"message":"ok"}');
    },
  );

  assert.match(capturedUrl, /models\/gemini-2\.5-pro:generateContent$/);
  assert.deepEqual(capturedBody.systemInstruction, {
    parts: [{ text: 'You are concise.' }],
  });
  assert.deepEqual(capturedBody.contents, [
    { role: 'user', parts: [{ text: 'Draft it.' }] },
    { role: 'model', parts: [{ text: 'Draft.' }] },
    { role: 'user', parts: [{ text: 'Improve it.' }] },
  ]);
  const generationConfig = capturedBody.generationConfig as Record<
    string,
    unknown
  >;
  assert.equal(generationConfig.responseMimeType, 'application/json');
  assert.deepEqual(generationConfig.responseSchema, {
    type: 'object',
    properties: { message: { type: 'string' } },
    required: ['message'],
  });
  assert.equal(
    'additionalProperties' in
      (generationConfig.responseSchema as Record<string, unknown>),
    false,
  );
  assert.equal(generationConfig.maxOutputTokens, 500);
  assert.equal(generationConfig.temperature, 0.4);
  assert.ok(capturedSignal instanceof AbortSignal);
}

async function testAnthropicRequestConstruction(): Promise<void> {
  let capturedUrl = '';
  let capturedHeaders: Headers | undefined;
  let capturedBody: Record<string, unknown> = {};
  const key = 'sk-ant-test-shape-key-0001';
  const mockFetch = (async (
    url: string | URL | Request,
    init?: RequestInit,
  ) => {
    capturedUrl = String(url);
    capturedHeaders = new Headers(init?.headers);
    capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<
      string,
      unknown
    >;
    return new Response(
      JSON.stringify({
        content: [
          { type: 'thinking', thinking: 'hidden reasoning' },
          { type: 'text', text: '{"message":"ok"}' },
        ],
        stop_reason: 'end_turn',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  await withEnvAndFetch({ ANTHROPIC_API_KEY: key }, mockFetch, async () => {
    const text = await chatCompletion({
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
      messages: [
        { role: 'system', content: 'You are concise.' },
        { role: 'user', content: 'Draft it.' },
        { role: 'assistant', content: 'Draft.' },
        { role: 'user', content: 'Improve it.' },
      ],
      maxTokens: 512,
      temperature: 0.4,
      responseSchema: {
        type: 'object',
        properties: { message: { type: 'string' } },
        required: ['message'],
      },
    });
    assert.equal(text, '{"message":"ok"}');
  });

  assert.equal(capturedUrl, 'https://api.anthropic.com/v1/messages');
  assert.equal(capturedHeaders?.get('anthropic-version'), '2026-10-21');
  assert.equal(capturedHeaders?.get('x-api-key'), key);
  assert.match(capturedHeaders?.get('content-type') ?? '', /application\/json/);
  assert.equal(capturedBody.model, 'claude-sonnet-4-5');
  assert.equal(capturedBody.max_tokens, 512);
  assert.equal(capturedBody.system, 'You are concise.');
  assert.deepEqual(capturedBody.messages, [
    { role: 'user', content: 'Draft it.' },
    { role: 'assistant', content: 'Draft.' },
    { role: 'user', content: 'Improve it.' },
  ]);
  assert.equal('temperature' in capturedBody, false);
  assert.equal('top_p' in capturedBody, false);
  assert.equal('top_k' in capturedBody, false);
  assert.deepEqual(capturedBody.output_config, {
    format: {
      type: 'json_schema',
      schema: {
        type: 'object',
        properties: { message: { type: 'string' } },
        required: ['message'],
        additionalProperties: false,
      },
    },
  });
}

async function testGroqRequestConstruction(): Promise<void> {
  let capturedUrl = '';
  let capturedHeaders: Headers | undefined;
  let capturedBody: Record<string, unknown> = {};
  const key = 'gsk_test_groq_shape_key_0001';
  const mockFetch = (async (
    url: string | URL | Request,
    init?: RequestInit,
  ) => {
    capturedUrl = String(url);
    capturedHeaders = new Headers(init?.headers);
    capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<
      string,
      unknown
    >;
    return new Response(
      JSON.stringify({
        choices: [
          {
            finish_reason: 'stop',
            message: { role: 'assistant', content: '{"message":"ok"}' },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  await withEnvAndFetch({ GROQ_API_KEY: key }, mockFetch, async () => {
    const text = await chatCompletion({
      provider: 'groq',
      model: 'llama-3.3-70b-versatile',
      messages: [
        { role: 'system', content: 'You are concise.' },
        { role: 'user', content: 'Draft it.' },
      ],
      maxTokens: 300,
      temperature: 0.2,
      responseSchema: {
        type: 'object',
        properties: { message: { type: 'string' } },
        required: ['message'],
      },
    });
    assert.equal(text, '{"message":"ok"}');
  });

  assert.equal(capturedUrl, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(capturedHeaders?.get('authorization'), `Bearer ${key}`);
  assert.match(capturedHeaders?.get('content-type') ?? '', /application\/json/);
  assert.equal(capturedBody.model, 'llama-3.3-70b-versatile');
  assert.deepEqual(capturedBody.messages, [
    { role: 'system', content: 'You are concise.' },
    { role: 'user', content: 'Draft it.' },
  ]);
  assert.equal(capturedBody.max_tokens, 300);
  assert.equal('max_completion_tokens' in capturedBody, false);
  assert.equal(capturedBody.temperature, 0.2);
  assert.deepEqual(capturedBody.response_format, {
    type: 'json_schema',
    json_schema: {
      name: 'response',
      schema: {
        type: 'object',
        properties: { message: { type: 'string' } },
        required: ['message'],
      },
    },
  });
}

async function testAbortSignalPropagation(): Promise<void> {
  const preAborted = new AbortController();
  preAborted.abort();
  let fetchCalls = 0;
  const failFetch = (async () => {
    fetchCalls += 1;
    throw new Error('fetch must not run for a pre-aborted request');
  }) as typeof fetch;

  await withEnvAndFetch(
    { OPENAI_API_KEY: 'sk-test-abort-key-abcdef' },
    failFetch,
    async () => {
      const error = await captureAiProviderError(() =>
        chatCompletion({
          provider: 'openai',
          model: 'gpt-5',
          messages: [{ role: 'user', content: 'hello' }],
          signal: preAborted.signal,
        }),
      );
      assert.equal(error.status, 502);
      assert.equal(error.type, 'upstream_error');
      assert.match(error.message, /abort/i);
      assert.doesNotMatch(error.message, /timed out/);
    },
  );
  assert.equal(fetchCalls, 0);

  const controller = new AbortController();
  let observedSignal: AbortSignal | undefined;
  const hangingFetch = (async (
    _url: string | URL | Request,
    init?: RequestInit,
  ) => {
    observedSignal = init?.signal ?? undefined;
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener(
        'abort',
        () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        },
        { once: true },
      );
    });
  }) as typeof fetch;

  await withEnvAndFetch(
    { OPENAI_API_KEY: 'sk-test-abort-key-abcdef' },
    hangingFetch,
    async () => {
      const pending = captureAiProviderError(() =>
        chatCompletion({
          provider: 'openai',
          model: 'gpt-5',
          messages: [{ role: 'user', content: 'hello' }],
          signal: controller.signal,
        }),
      );
      assert.ok(observedSignal, 'fetch should receive the combined signal');
      assert.equal(observedSignal!.aborted, false);
      controller.abort();
      const error = await pending;
      assert.equal(error.status, 502);
      assert.equal(error.type, 'upstream_error');
      assert.match(error.message, /abort/i);
      assert.doesNotMatch(error.message, /timed out/);
    },
  );
  assert.equal(observedSignal?.aborted, true);
}

async function testGeminiThoughtOnlyResponseRejected(): Promise<void> {
  const geminiThoughtFetch = (async () =>
    new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [{ text: 'hidden chain of thought', thought: true }],
            },
            finishReason: 'STOP',
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )) as typeof fetch;

  await withEnvAndFetch(
    { GOOGLE_AI_STUDIO_API_KEY: 'AIzaTestFakeGeminiKey0001' },
    geminiThoughtFetch,
    async () => {
      const error = await captureAiProviderError(() =>
        chatCompletion({
          provider: 'gemini',
          model: 'gemini-2.5-pro',
          messages: [{ role: 'user', content: 'hello' }],
        }),
      );
      assert.equal(error.status, 502);
      assert.equal(error.type, 'upstream_error');
      assert.match(error.message, /gemini returned an empty chat response/);
      assert.match(error.message, /reasoning present but no final content/);
      assert.ok(!error.message.includes('hidden chain of thought'));
    },
  );
}

async function main(): Promise<void> {
  testTokenFieldLogic();
  await testMissingEnvKeyErrors();
  await testEmptyChatContentErrors();
  await testGeminiRequestConstruction();
  await testAnthropicRequestConstruction();
  await testGroqRequestConstruction();
  await testAbortSignalPropagation();
  await testGeminiThoughtOnlyResponseRejected();
  console.log('ai-writer-agent adapter tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
