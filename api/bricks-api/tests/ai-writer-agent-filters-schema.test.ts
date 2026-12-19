/**
 * AI Writer Agent provider-layer tests: chat-capable model filters (OpenAI,
 * Gemini, Groq, Anthropic, Ollama), Gemini responseSchema conversion, and
 * the withAdditionalPropertiesFalse schema helper.
 *
 * All provider HTTP is mocked; this script never makes a real network call.
 * Run with: npx tsx tests/ai-writer-agent-filters-schema.test.ts
 */

import assert from 'node:assert/strict';
import {
  AiProviderError,
  filterAnthropicModelIds,
  filterGeminiModelIds,
  filterGroqModelIds,
  filterOllamaModelIds,
  filterOpenAiModelIds,
} from '../lib/ai-providers';
import { listOllamaModels } from '../lib/ai-providers/adapters/ollama';
import {
  toGeminiResponseSchema,
  withAdditionalPropertiesFalse,
} from '../lib/ai-providers/schema';
import {
  callChatRoute,
  withEnvAndFetch,
} from './helpers/ai-writer-test-helpers';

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

function collectForbiddenSchemaKeys(
  value: unknown,
  forbidden: readonly string[],
  path: string,
  found: string[],
): void {
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      collectForbiddenSchemaKeys(entry, forbidden, `${path}[${index}]`, found),
    );
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(
    value as Record<string, unknown>,
  )) {
    if (forbidden.includes(key)) found.push(`${path}.${key}`);
    collectForbiddenSchemaKeys(child, forbidden, `${path}.${key}`, found);
  }
}

function testGeminiSchemaConversion(): void {
  const raw = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'urn:example:schema',
    $defs: {
      item: {
        type: 'object',
        properties: { label: { type: 'string' } },
        required: ['label'],
        additionalProperties: false,
      },
    },
    definitions: { legacy: { type: 'string' } },
    type: 'object',
    default: { kind: 'x' },
    examples: [{ kind: 'y' }],
    additionalProperties: false,
    properties: {
      nested: { $ref: '#/$defs/item' },
      legacy: { $ref: '#/definitions/legacy' },
      constField: { type: 'string', const: 'fixed' },
      maybe: {
        type: ['string', 'null'],
        format: 'date-time',
        description: 'when',
        exclusiveMinimum: 0,
        exclusiveMaximum: 10,
      },
      count: { type: 'integer', minimum: 0, maximum: 10, default: 1 },
      mode: { type: 'string', enum: ['a', 'b'] },
      tags: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          properties: { id: { type: 'number' } },
          required: ['id'],
          additionalProperties: false,
        },
      },
      either: { oneOf: [{ type: 'string' }, { type: 'number' }] },
      combined: {
        allOf: [
          { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
          { type: 'object', properties: { b: { type: 'number' } }, required: ['b'] },
        ],
      },
    },
    required: ['maybe', 'mode'],
  };

  const converted = toGeminiResponseSchema(raw);
  const forbidden = [
    'additionalProperties',
    '$schema',
    '$id',
    '$defs',
    'definitions',
    'default',
    'examples',
    'const',
    'exclusiveMinimum',
    'exclusiveMaximum',
    'oneOf',
    'allOf',
    '$ref',
  ];
  const found: string[] = [];
  collectForbiddenSchemaKeys(converted, forbidden, '$', found);
  assert.deepEqual(found, [], `unsupported Gemini keys remain: ${found.join(', ')}`);

  assert.equal(converted.type, 'object');
  assert.deepEqual(converted.required, ['maybe', 'mode']);
  const properties = converted.properties as Record<
    string,
    Record<string, unknown>
  >;
  assert.deepEqual(properties.nested, {
    type: 'object',
    properties: { label: { type: 'string' } },
    required: ['label'],
  });
  assert.deepEqual(properties.legacy, { type: 'string' });
  assert.deepEqual(properties.constField, { type: 'string', enum: ['fixed'] });
  assert.deepEqual(properties.maybe, {
    type: 'string',
    nullable: true,
    format: 'date-time',
    description: 'when',
  });
  assert.deepEqual(properties.count, {
    type: 'integer',
    minimum: 0,
    maximum: 10,
  });
  assert.deepEqual(properties.mode, { type: 'string', enum: ['a', 'b'] });
  assert.deepEqual(properties.tags, {
    type: 'array',
    minItems: 1,
    items: {
      type: 'object',
      properties: { id: { type: 'number' } },
      required: ['id'],
    },
  });
  assert.deepEqual(properties.either, {
    anyOf: [{ type: 'string' }, { type: 'number' }],
  });
  assert.deepEqual(properties.combined, {
    type: 'object',
    properties: { a: { type: 'string' }, b: { type: 'number' } },
    required: ['a', 'b'],
  });
  // Conversion does not mutate the caller's schema.
  assert.equal(raw.additionalProperties, false);
  assert.equal('$schema' in raw, true);
}

async function testGeminiSchemaExpansionBudget(): Promise<void> {
  const defs: Record<string, unknown> = {
    d0: { type: 'string' },
  };
  for (let index = 1; index <= 25; index += 1) {
    defs[`d${index}`] = {
      allOf: [
        { $ref: `#/$defs/d${index - 1}` },
        { $ref: `#/$defs/d${index - 1}` },
      ],
    };
  }
  const schema = {
    type: 'object',
    $defs: defs,
    properties: { value: { $ref: '#/$defs/d25' } },
    required: ['value'],
  };

  const started = Date.now();
  assert.throws(
    () => toGeminiResponseSchema(schema),
    (error: unknown) =>
      error instanceof AiProviderError &&
      error.status === 400 &&
      error.type === 'invalid_request_error' &&
      /schema is too complex/i.test(error.message),
  );

  let fetchCalls = 0;
  const failFetch = (async () => {
    fetchCalls += 1;
    throw new Error('fetch must not run for overly complex Gemini schemas');
  }) as typeof fetch;

  await withEnvAndFetch(
    { GOOGLE_AI_STUDIO_API_KEY: 'AIzaTestComplexSchemaKey0001' },
    failFetch,
    async () => {
      const response = await callChatRoute(
        {
          model: 'gemini-2.5-pro',
          messages: [{ role: 'user', content: 'hi' }],
          response_format: {
            type: 'json_schema',
            json_schema: { name: 'out', schema },
          },
        },
        'gemini',
      );
      assert.equal(response.status, 400);
      const json = (await response.json()) as {
        error: { message: string; type: string };
      };
      assert.equal(json.error.type, 'invalid_request_error');
      assert.match(json.error.message, /schema is too complex/i);
    },
  );
  assert.equal(fetchCalls, 0);
  const elapsedMs = Date.now() - started;
  assert.ok(
    elapsedMs < 5000,
    `complex Gemini schema rejection must be fast, took ${elapsedMs}ms`,
  );

  const shared = toGeminiResponseSchema({
    type: 'object',
    $defs: {
      item: {
        type: 'object',
        properties: { label: { type: 'string' } },
        required: ['label'],
      },
    },
    properties: {
      first: { $ref: '#/$defs/item' },
      second: { $ref: '#/$defs/item' },
    },
  });
  const expectedItem = {
    type: 'object',
    properties: { label: { type: 'string' } },
    required: ['label'],
  };
  assert.deepEqual(shared.properties, {
    first: expectedItem,
    second: expectedItem,
  });
}

function testWithAdditionalPropertiesFalsePreservesMapsAndLiterals(): void {
  const schema = {
    type: 'object',
    properties: {
      properties: {
        type: 'object',
        properties: { inner: { type: 'string' } },
      },
      additionalProperties: {
        type: 'object',
        properties: { value: { type: 'number' } },
      },
      list: {
        type: 'array',
        items: { type: 'object', properties: { a: { type: 'string' } } },
      },
      choice: {
        anyOf: [
          { type: 'object', properties: { a: { type: 'string' } } },
          {
            oneOf: [
              { type: 'object', properties: { b: { type: 'number' } } },
            ],
          },
        ],
      },
    },
    default: {
      properties: { literal: { type: 'string' } },
      additionalProperties: true,
    },
    examples: [
      { properties: { example: { type: 'string' } }, additionalProperties: 1 },
    ],
    const: { properties: {}, additionalProperties: true },
    required: ['properties', 'additionalProperties'],
  };

  const result = withAdditionalPropertiesFalse(schema);
  assert.equal(result.additionalProperties, false);

  const properties = result.properties as Record<string, unknown>;
  assert.deepEqual(Object.keys(properties).sort(), [
    'additionalProperties',
    'choice',
    'list',
    'properties',
  ]);
  assert.equal(typeof properties.properties, 'object');
  assert.equal(typeof properties.additionalProperties, 'object');
  assert.equal(
    (properties.properties as Record<string, unknown>).additionalProperties,
    false,
  );
  const additionalPropertiesProperty = properties.additionalProperties as Record<
    string,
    unknown
  >;
  assert.equal(additionalPropertiesProperty.additionalProperties, false);
  assert.equal(
    (additionalPropertiesProperty.properties as Record<string, unknown>)
      .value !== undefined,
    true,
  );

  const list = properties.list as Record<string, unknown>;
  assert.equal(
    (list.items as Record<string, unknown>).additionalProperties,
    false,
  );
  const choice = properties.choice as { anyOf: Array<Record<string, unknown>> };
  assert.equal(choice.anyOf[0].additionalProperties, false);
  const nestedOneOf = choice.anyOf[1].oneOf as Array<Record<string, unknown>>;
  assert.equal(nestedOneOf[0].additionalProperties, false);

  assert.deepEqual(result.default, {
    properties: { literal: { type: 'string' } },
    additionalProperties: true,
  });
  assert.deepEqual(result.examples, [
    { properties: { example: { type: 'string' } }, additionalProperties: 1 },
  ]);
  assert.deepEqual(result.const, {
    properties: {},
    additionalProperties: true,
  });
  // The input schema is not mutated.
  assert.equal('additionalProperties' in schema, false);
  assert.equal(
    (schema.properties.list.items as Record<string, unknown>)
      .additionalProperties,
    undefined,
  );
}

async function main(): Promise<void> {
  testModelFilters();
  await testOllamaModelListingFilter();
  testGeminiSchemaConversion();
  await testGeminiSchemaExpansionBudget();
  testWithAdditionalPropertiesFalsePreservesMapsAndLiterals();
  console.log('ai-writer-agent filter/schema tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
