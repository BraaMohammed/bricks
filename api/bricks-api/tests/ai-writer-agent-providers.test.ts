/**
 * AI provider layer tests: model filters, token-field/reasoning helpers,
 * mocked-fetch adapter behavior, error redaction, and the writer agent loop.
 *
 * All provider HTTP is mocked; this script never makes a real network call.
 * Run with: npx tsx tests/ai-writer-agent-providers.test.ts
 */

import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import {
  AiProviderError,
  chatCompletion,
  filterAnthropicModelIds,
  filterGeminiModelIds,
  filterGroqModelIds,
  filterOllamaModelIds,
  filterOpenAiModelIds,
  getProvider,
  isReasoningModelId,
  usesMaxCompletionTokensField,
} from '../lib/ai-providers';
import { listOllamaModels } from '../lib/ai-providers/adapters/ollama';
import { extractErrorMessage } from '../lib/ai-providers/http';
import { runWriterAgent } from '../lib/writer-agent';
import { POST as chatCompletionsRoute } from '../app/api/ai/providers/[provider]/v1/chat/completions/route';

async function captureAiProviderError(
  fn: () => unknown | Promise<unknown>,
): Promise<AiProviderError> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof AiProviderError) return error;
    throw error;
  }
  throw new Error('Expected AiProviderError, but call succeeded');
}

async function withEnvAndFetch(
  env: Record<string, string | undefined>,
  fetchMock: typeof fetch,
  fn: () => Promise<void>,
): Promise<void> {
  const savedFetch = globalThis.fetch;
  const savedEnv = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(env)) {
    savedEnv.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  globalThis.fetch = fetchMock;
  try {
    await fn();
  } finally {
    globalThis.fetch = savedFetch;
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function testModelFilters(): void {
  assert.deepEqual(
    filterOpenAiModelIds([
      'gpt-5',
      'gpt-5-mini',
      'gpt-4o',
      'gpt-4.1-mini',
      'o1-preview',
      'o3',
      'o4-mini',
      '  gpt-5  ',
      'gpt-5',
      'text-embedding-3-small',
      'gpt-4o-audio-preview',
      'gpt-4o-mini-tts',
      'gpt-4o-transcribe',
      'whisper-1',
      'gpt-image-1',
      'dall-e-3',
      'sora-2',
      'omni-moderation-latest',
      'gpt-4o-realtime-preview',
      'gpt-4o-search-preview',
      'computer-use-preview',
      'gpt-5-codex',
      'gpt-3.5-turbo-instruct',
      'chatgpt-4o-latest',
      null,
      42,
    ]),
    [
      'gpt-5',
      'gpt-5-mini',
      'gpt-4o',
      'gpt-4.1-mini',
      'o1-preview',
      'o3',
      'o4-mini',
    ],
  );

  assert.deepEqual(
    filterGeminiModelIds([
      {
        name: 'models/gemini-2.5-pro',
        supportedGenerationMethods: ['generateContent', 'countTokens'],
      },
      {
        name: 'models/gemini-2.5-flash',
        supportedGenerationMethods: ['generateContent'],
      },
      {
        name: 'models/gemini-2.5-flash',
        supportedGenerationMethods: ['generateContent'],
      },
      {
        name: 'models/imagen-3.0-generate-002',
        supportedGenerationMethods: ['generateContent'],
      },
      {
        name: 'models/veo-2.0-generate-001',
        supportedGenerationMethods: ['generateContent'],
      },
      {
        name: 'models/text-embedding-004',
        supportedGenerationMethods: ['embedContent', 'generateContent'],
      },
      {
        name: 'models/gemini-2.5-flash-preview-tts',
        supportedGenerationMethods: ['generateContent'],
      },
      {
        name: 'models/gemini-2.0-flash-preview-native-audio-dialog',
        supportedGenerationMethods: ['generateContent'],
      },
      {
        name: 'models/gemini-2.0-flash-live-001',
        supportedGenerationMethods: ['generateContent'],
      },
      {
        name: 'models/aqa',
        supportedGenerationMethods: ['generateContent'],
      },
      {
        name: 'models/learnlm-1.5-pro-experimental',
        supportedGenerationMethods: ['generateContent'],
      },
      {
        name: 'models/gemini-embedding-001',
        supportedGenerationMethods: ['generateContent'],
      },
      {
        name: 'models/gemini-2.5-pro',
        supportedGenerationMethods: ['embedContent'],
      },
      {
        name: 42,
        supportedGenerationMethods: ['generateContent'],
      },
      null,
    ]),
    ['gemini-2.5-pro', 'gemini-2.5-flash'],
  );

  assert.deepEqual(
    filterGroqModelIds([
      'llama-3.3-70b-versatile',
      'openai/gpt-oss-120b',
      'deepseek-r1-distill-llama-70b',
      'qwen/qwen3-32b',
      '  moonshotai/kimi-k2-instruct  ',
      'llama-3.3-70b-versatile',
      'whisper-large-v3',
      'distil-whisper-large-v3-en',
      'playai-tts',
      'meta-llama/llama-guard-4-12b',
      'openai/gpt-oss-safeguard-20b',
      'llama-3.1-8b-instant-prompt',
      'nomic-embed-text-v1_5',
      'embedding-model',
      null,
      '',
      5,
    ]),
    [
      'llama-3.3-70b-versatile',
      'openai/gpt-oss-120b',
      'deepseek-r1-distill-llama-70b',
      'qwen/qwen3-32b',
      'moonshotai/kimi-k2-instruct',
    ],
  );

  assert.deepEqual(
    filterAnthropicModelIds([
      {
        id: 'claude-sonnet-4-5-20250929',
        type: 'model',
        lifecycle: 'active',
      },
      { id: 'claude-opus-4-1-20250805', type: 'model' },
      {
        id: 'claude-sonnet-4-5-20250929',
        type: 'model',
        lifecycle: 'active',
      },
      { id: 'claude-2.1', type: 'model', lifecycle: 'deprecated' },
      { id: 'claude-instant-1.2', type: 'model', lifecycle: 'retired' },
      { id: 'claude-legacy-no-type' },
      { id: 'claude-wrong-type', type: 'other' },
      { id: '  claude-haiku-4-5  ', type: 'model' },
      { id: 42, type: 'model' },
      null,
    ]),
    [
      'claude-sonnet-4-5-20250929',
      'claude-opus-4-1-20250805',
      'claude-haiku-4-5',
    ],
  );

  // Gemini image-generation models (which also expose generateContent) are
  // excluded, while multimodal chat models remain available.
  assert.deepEqual(
    filterGeminiModelIds([
      {
        name: 'models/gemini-2.5-flash-image',
        supportedGenerationMethods: ['generateContent'],
      },
      {
        name: 'models/gemini-3-pro-image-preview',
        supportedGenerationMethods: ['generateContent'],
      },
      {
        name: 'models/gemini-4-pro',
        supportedGenerationMethods: ['generateContent'],
      },
      {
        name: 'models/gemini-4-flash',
        supportedGenerationMethods: ['generateContent'],
      },
    ]),
    ['gemini-4-pro', 'gemini-4-flash'],
  );

  assert.deepEqual(
    filterOllamaModelIds([
      'llama3.2:latest',
      'llama3.3:70b',
      'gemma3:27b',
      'llava:13b',
      'qwen2.5vl:7b',
      'deepseek-r1:14b',
      '  mistral:7b  ',
      'llama3.2:latest',
      'nomic-embed-text:latest',
      'mxbai-embed-large',
      'bge-m3',
      'all-minilm',
      'snowflake-arctic-embed:33m',
      'qwen3-embedding:8b',
      'whisper:latest',
      'tts-model',
      'stable-diffusion-xl',
      'flux.1-dev',
      'imagegen',
      'llama3.2:3b-audio',
      'rerank-model',
      null,
      '',
      42,
    ]),
    [
      'llama3.2:latest',
      'llama3.3:70b',
      'gemma3:27b',
      'llava:13b',
      'qwen2.5vl:7b',
      'deepseek-r1:14b',
      'mistral:7b',
    ],
  );
}

async function testOllamaModelListingFilter(): Promise<void> {
  const mockFetch = (async () =>
    new Response(
      JSON.stringify({
        data: [
          { id: 'llama3.2:latest' },
          { id: 'nomic-embed-text:latest' },
          { id: 'mxbai-embed-large' },
          { id: 'bge-m3' },
          { id: 'all-minilm' },
          { id: 'snowflake-arctic-embed:33m' },
          { id: 'whisper:latest' },
          { id: 'tts-model' },
          { id: 'stable-diffusion-xl' },
          { id: 'llava:13b' },
          { id: 'llama3.2:latest' },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )) as typeof fetch;

  await withEnvAndFetch(
    { OLLAMA_BASE_URL: 'http://ollama.test:11434' },
    mockFetch,
    async () => {
      assert.deepEqual(await listOllamaModels(), [
        'llama3.2:latest',
        'llava:13b',
      ]);
    },
  );
}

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

async function testGeminiRequestConstruction(): Promise<void> {
  let capturedUrl = '';
  let capturedBody: Record<string, unknown> = {};
  let capturedSignal: AbortSignal | undefined;
  const schema = {
    type: 'object',
    properties: { message: { type: 'string' } },
    required: ['message'],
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
  assert.deepEqual(generationConfig.responseSchema, schema);
  assert.equal(generationConfig.maxOutputTokens, 500);
  assert.equal(generationConfig.temperature, 0.4);
  assert.ok(capturedSignal instanceof AbortSignal);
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

function buildChatRouteRequest(
  body: unknown,
  signal?: AbortSignal,
): NextRequest {
  return new NextRequest(
    'http://localhost/api/ai/providers/openai/v1/chat/completions',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    },
  );
}

async function callChatRoute(
  body: unknown,
  provider = 'openai',
  signal?: AbortSignal,
): Promise<Response> {
  return chatCompletionsRoute(buildChatRouteRequest(body, signal), {
    params: Promise.resolve({ provider }),
  });
}

async function testGenericChatRouteCaps(): Promise<void> {
  const failFetch = (async () => {
    throw new Error('fetch must not run for rejected requests');
  }) as typeof fetch;

  await withEnvAndFetch(
    { OPENAI_API_KEY: 'sk-test-route-key-abcdef' },
    failFetch,
    async () => {
      const base = (messages: unknown[], extra?: Record<string, unknown>) => ({
        model: 'gpt-5',
        messages,
        ...extra,
      });

      const tooMany = await callChatRoute(
        base(
          Array.from({ length: 101 }, () => ({
            role: 'user',
            content: 'hi',
          })),
        ),
      );
      assert.equal(tooMany.status, 400);
      let json = (await tooMany.json()) as {
        error: { message: string; type: string };
      };
      assert.equal(json.error.type, 'invalid_request_error');
      assert.match(json.error.message, /100/);

      const tooLongMessage = await callChatRoute(
        base([{ role: 'user', content: 'x'.repeat(32_001) }]),
      );
      assert.equal(tooLongMessage.status, 400);
      json = (await tooLongMessage.json()) as {
        error: { message: string; type: string };
      };
      assert.equal(json.error.type, 'invalid_request_error');
      assert.match(json.error.message, /32000/);

      const tooLongTotal = await callChatRoute(
        base(
          Array.from({ length: 5 }, () => ({
            role: 'user',
            content: 'y'.repeat(26_000),
          })),
        ),
      );
      assert.equal(tooLongTotal.status, 400);
      json = (await tooLongTotal.json()) as {
        error: { message: string; type: string };
      };
      assert.equal(json.error.type, 'invalid_request_error');
      assert.match(json.error.message, /128000/);

      const nonObjectSchema = await callChatRoute(
        base([{ role: 'user', content: 'hi' }], {
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: 'out',
              schema: { type: 'string' },
            },
          },
        }),
      );
      assert.equal(nonObjectSchema.status, 400);
      json = (await nonObjectSchema.json()) as {
        error: { message: string; type: string };
      };
      assert.equal(json.error.type, 'invalid_request_error');
      assert.match(json.error.message, /object/);

      const missingTypeSchema = await callChatRoute(
        base([{ role: 'user', content: 'hi' }], {
          response_format: {
            type: 'json_schema',
            json_schema: { name: 'out', schema: { properties: {} } },
          },
        }),
      );
      assert.equal(missingTypeSchema.status, 400);
    },
  );

  let capturedBody: Record<string, unknown> = {};
  const okFetch = (async (
    _url: string | URL | Request,
    init?: RequestInit,
  ) => {
    capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<
      string,
      unknown
    >;
    return new Response(
      JSON.stringify({
        choices: [
          { finish_reason: 'stop', message: { content: '{"ok":true}' } },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  await withEnvAndFetch(
    { OPENAI_API_KEY: 'sk-test-route-key-abcdef' },
    okFetch,
    async () => {
      const schema = {
        type: 'object',
        properties: { ok: { type: 'boolean' } },
        required: ['ok'],
      };
      const response = await callChatRoute({
        model: 'gpt-5',
        messages: [
          { role: 'system', content: 'sys' },
          { role: 'user', content: 'hi' },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'out', schema },
        },
      });
      assert.equal(response.status, 200);
      const json = (await response.json()) as {
        choices: Array<{ message: { content: string } }>;
      };
      assert.equal(json.choices[0].message.content, '{"ok":true}');
      assert.equal(
        (capturedBody.response_format as Record<string, unknown>)?.type,
        'json_object',
      );
    },
  );
}

async function testGenericChatRouteAbortPropagation(): Promise<void> {
  const controller = new AbortController();
  let markStarted: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const mockFetch = (async (
    _url: string | URL | Request,
    init?: RequestInit,
  ) => {
    markStarted?.();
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
    { OPENAI_API_KEY: 'sk-test-route-abort-key' },
    mockFetch,
    async () => {
      const pending = callChatRoute(
        {
          model: 'gpt-5',
          messages: [{ role: 'user', content: 'hi' }],
        },
        'openai',
        controller.signal,
      );
      await started;
      controller.abort();
      const response = await pending;
      assert.equal(response.status, 502);
      const json = (await response.json()) as {
        error: { message: string; type: string };
      };
      assert.equal(json.error.type, 'upstream_error');
      assert.match(json.error.message, /abort/i);
      assert.doesNotMatch(json.error.message, /timed out/);
    },
  );
}

async function testRunWriterAgentLoopWithMockedFetch(): Promise<void> {
  const writerPrompts: string[] = [];
  const responses = [
    JSON.stringify({ message: 'First draft' }),
    JSON.stringify({
      approved: false,
      score: 7,
      feedback: 'Add a concrete proof point.',
    }),
    JSON.stringify({ message: 'Second draft' }),
    JSON.stringify({ approved: true, score: 9, feedback: 'Looks good.' }),
  ];
  let index = 0;
  const mockFetch = (async (
    _url: string | URL | Request,
    init?: RequestInit,
  ) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      messages?: Array<{ content?: string }>;
    };
    const prompt = body.messages?.[0]?.content ?? '';
    if (index % 2 === 0) writerPrompts.push(prompt);
    const content = responses[index];
    index += 1;
    return new Response(
      JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;

  const originalLog = console.log;
  console.log = () => {};
  try {
    await withEnvAndFetch(
      { OPENAI_API_KEY: 'sk-test-loop-key-abcdef' },
      mockFetch,
      async () => {
        const result = await runWriterAgent({
          config: {
            creatorProvider: 'openai',
            roleplayProvider: 'openai',
            messageCreatorModel: 'gpt-5',
            leadRoleplayModel: 'gpt-5',
            messageCreatorInstructions: 'Write to {Name}.',
            leadRoleplayInstructions: 'You are {Name}.',
            maxIterations: 3,
            roleplayEnabled: true,
            roleplayPromptEnabled: true,
          },
          row: { Name: 'Pat' },
        });
        assert.deepEqual(result, {
          message: 'Second draft',
          approved: true,
          iterations: 2,
        });
      },
    );
  } finally {
    console.log = originalLog;
  }

  assert.equal(index, 4);
  assert.equal(writerPrompts.length, 2);
  assert.match(writerPrompts[0], /Write to Pat\./);
  assert.doesNotMatch(writerPrompts[0], /Round 1:/);
  assert.match(writerPrompts[1], /Round 1:/);
  assert.match(writerPrompts[1], /Previous message: First draft/);
  assert.match(writerPrompts[1], /Score: 7\/10/);
  assert.match(writerPrompts[1], /Feedback: Add a concrete proof point\./);
}

async function main(): Promise<void> {
  testModelFilters();
  testTokenFieldLogic();
  await testOllamaModelListingFilter();
  await testMissingEnvKeyErrors();
  await testEmptyChatContentErrors();
  await testUpstreamErrorDetailRedaction();
  testErrorDetailCapAndStandaloneRedaction();
  await testBodyReadErrorWrapping();
  await testGeminiRequestConstruction();
  await testHttp200ErrorPayloadRedaction();
  await testNetworkErrorReasonCappedAndRedacted();
  await testAbortSignalPropagation();
  await testGenericChatRouteCaps();
  await testGenericChatRouteAbortPropagation();
  await testRunWriterAgentLoopWithMockedFetch();
  console.log('ai-writer-agent provider tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
