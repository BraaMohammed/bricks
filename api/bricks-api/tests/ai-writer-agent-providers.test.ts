/**
 * AI provider layer tests: model filters, token-field/reasoning helpers,
 * mocked-fetch adapter behavior, error redaction, and the writer agent loop.
 *
 * All provider HTTP is mocked; this script never makes a real network call.
 * Run with: npx tsx tests/ai-writer-agent-providers.test.ts
 */

import assert from 'node:assert/strict';
import {
  AiProviderError,
  chatCompletion,
  filterAnthropicModelIds,
  filterGeminiModelIds,
  filterGroqModelIds,
  filterOpenAiModelIds,
  getProvider,
  isReasoningModelId,
  usesMaxCompletionTokensField,
} from '../lib/ai-providers';
import { extractErrorMessage } from '../lib/ai-providers/http';
import { runWriterAgent } from '../lib/writer-agent';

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
  await testMissingEnvKeyErrors();
  await testEmptyChatContentErrors();
  await testUpstreamErrorDetailRedaction();
  testErrorDetailCapAndStandaloneRedaction();
  await testBodyReadErrorWrapping();
  await testRunWriterAgentLoopWithMockedFetch();
  console.log('ai-writer-agent provider tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
