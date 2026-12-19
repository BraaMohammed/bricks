/**
 * AI Writer Agent route tests: generic provider chat completions route input
 * bounds and schema validation, response_format shapes, abort propagation,
 * models route abort and provider id hygiene, writer-agent route body
 * limits/validation, and the bounded JSON body reader guard.
 *
 * All provider HTTP is mocked; this script never makes a real network call.
 * Run with: npx tsx tests/ai-writer-agent-routes.test.ts
 */

import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { GET as listModelsRoute } from '../app/api/ai/providers/[provider]/models/route';
import { POST as writerRunRoute } from '../app/api/ai/writer-agent/run/route';
import { getProvider, listModels } from '../lib/ai-providers';
import { buildOpenAiCompatibleBody } from '../lib/ai-providers/request';
import {
  BoundedJsonBodyError,
  readJsonBody,
} from '../lib/http/readJsonBody';
import {
  callChatRoute,
  captureAiProviderError,
  withEnvAndFetch,
} from './helpers/ai-writer-test-helpers';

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

      const readError = async (response: Response) =>
        ((await response.json()) as {
          error: { message: string; type: string };
        }).error;

      const tooLongModel = await callChatRoute(
        base([{ role: 'user', content: 'hi' }], {
          model: 'm'.repeat(201),
        }),
      );
      assert.equal(tooLongModel.status, 400);
      let error = await readError(tooLongModel);
      assert.equal(error.type, 'invalid_request_error');
      assert.match(error.message, /200/);

      const blankModel = await callChatRoute(
        base([{ role: 'user', content: 'hi' }], { model: '   ' }),
      );
      assert.equal(blankModel.status, 400);
      error = await readError(blankModel);
      assert.equal(error.type, 'invalid_request_error');

      for (const invalidMaxTokens of [0, -1, 100_001, 1.5]) {
        const response = await callChatRoute(
          base([{ role: 'user', content: 'hi' }], {
            max_tokens: invalidMaxTokens,
          }),
        );
        assert.equal(
          response.status,
          400,
          `max_tokens=${invalidMaxTokens} should be rejected`,
        );
        error = await readError(response);
        assert.equal(error.type, 'invalid_request_error');
        assert.match(error.message, /100000/);
      }

      for (const invalidTemperature of [-0.1, 2.1, 'hot']) {
        const response = await callChatRoute(
          base([{ role: 'user', content: 'hi' }], {
            temperature: invalidTemperature,
          }),
        );
        assert.equal(
          response.status,
          400,
          `temperature=${String(invalidTemperature)} should be rejected`,
        );
        error = await readError(response);
        assert.equal(error.type, 'invalid_request_error');
        assert.match(error.message, /temperature/);
      }

      const oversizedSchema = await callChatRoute(
        base([{ role: 'user', content: 'hi' }], {
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: 'out',
              schema: {
                type: 'object',
                properties: {
                  blob: { type: 'string', description: 'd'.repeat(33_000) },
                },
              },
            },
          },
        }),
      );
      assert.equal(oversizedSchema.status, 400);
      error = await readError(oversizedSchema);
      assert.equal(error.type, 'invalid_request_error');
      assert.match(error.message, /32000/);

      let deepSchema: Record<string, unknown> = { type: 'string' };
      for (let depth = 0; depth < 17; depth++) {
        deepSchema = {
          type: 'object',
          properties: { child: deepSchema },
        };
      }
      const tooDeepSchema = await callChatRoute(
        base([{ role: 'user', content: 'hi' }], {
          response_format: {
            type: 'json_schema',
            json_schema: { name: 'out', schema: deepSchema },
          },
        }),
      );
      assert.equal(tooDeepSchema.status, 400);
      error = await readError(tooDeepSchema);
      assert.equal(error.type, 'invalid_request_error');
      assert.match(error.message, /depth/i);

      const oversizedBody = await callChatRoute(
        base([
          { role: 'user', content: 'b'.repeat(1_048_577) },
        ]),
      );
      assert.equal(oversizedBody.status, 400);
      error = await readError(oversizedBody);
      assert.equal(error.type, 'invalid_request_error');
      assert.match(error.message, /bytes/);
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
      assert.deepEqual(capturedBody.response_format, {
        type: 'json_schema',
        json_schema: { name: 'response', schema },
      });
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

async function testResponseFormatShapes(): Promise<void> {
  const schema = {
    type: 'object',
    properties: { ok: { type: 'boolean' } },
    required: ['ok'],
  };

  const fallbackBody = buildOpenAiCompatibleBody(
    {
      model: 'llama-3.3-70b-versatile',
      messages: [{ role: 'user', content: 'say ok' }],
      responseSchema: schema,
    },
    'llama-3.3-70b-versatile',
    2_048,
  );
  assert.deepEqual(fallbackBody.response_format, { type: 'json_object' });
  const fallbackMessages = fallbackBody.messages as Array<{
    role: string;
    content: string;
  }>;
  assert.equal(fallbackMessages.length, 2);
  assert.equal(fallbackMessages[0].role, 'system');
  assert.match(fallbackMessages[0].content, /JSON/);
  assert.deepEqual(fallbackMessages[1], { role: 'user', content: 'say ok' });

  const alreadyJsonMessages = [
    { role: 'system' as const, content: 'Return JSON only.' },
    { role: 'user' as const, content: 'say ok' },
  ];
  const alreadyJsonBody = buildOpenAiCompatibleBody(
    {
      model: 'llama-3.3-70b-versatile',
      messages: alreadyJsonMessages,
      jsonMode: true,
    },
    'llama-3.3-70b-versatile',
    2_048,
  );
  assert.deepEqual(alreadyJsonBody.messages, alreadyJsonMessages);

  const schemaBody = buildOpenAiCompatibleBody(
    {
      model: 'gpt-5',
      messages: [{ role: 'user', content: 'say ok' }],
      responseSchema: schema,
    },
    'gpt-5',
    undefined,
    { supportsJsonSchema: true },
  );
  assert.deepEqual(schemaBody.response_format, {
    type: 'json_schema',
    json_schema: { name: 'response', schema },
  });
  assert.deepEqual(schemaBody.messages, [
    { role: 'user', content: 'say ok' },
  ]);

  let capturedBody: Record<string, unknown> = {};
  const mockFetch = (async (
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
    { GROQ_API_KEY: 'gsk_test_route_shape_key_0001' },
    mockFetch,
    async () => {
      const response = await callChatRoute(
        {
          model: 'llama-3.3-70b-versatile',
          messages: [{ role: 'user', content: 'hi' }],
          response_format: {
            type: 'json_schema',
            json_schema: { name: 'out', schema },
          },
        },
        'groq',
      );
      assert.equal(response.status, 200);
    },
  );
  assert.deepEqual(capturedBody.response_format, {
    type: 'json_schema',
    json_schema: { name: 'response', schema },
  });

  let jsonObjectBody: Record<string, unknown> = {};
  const jsonObjectFetch = (async (
    _url: string | URL | Request,
    init?: RequestInit,
  ) => {
    jsonObjectBody = JSON.parse(String(init?.body ?? '{}')) as Record<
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
    { OPENAI_API_KEY: 'sk-test-route-json-object-key' },
    jsonObjectFetch,
    async () => {
      const response = await callChatRoute({
        model: 'gpt-5',
        messages: [{ role: 'user', content: 'hi' }],
        response_format: { type: 'json_object' },
      });
      assert.equal(response.status, 200);
    },
  );
  assert.deepEqual(jsonObjectBody.response_format, { type: 'json_object' });
  const jsonObjectMessages = jsonObjectBody.messages as Array<{
    role: string;
    content: string;
  }>;
  assert.equal(jsonObjectMessages[0].role, 'system');
  assert.match(jsonObjectMessages[0].content, /JSON/);
  assert.deepEqual(jsonObjectMessages[1], { role: 'user', content: 'hi' });
}

function hasControlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

async function testProviderIdHygiene(): Promise<void> {
  const maliciousId = `bad\u0000\u001bprovider-${'x'.repeat(300)}`;
  const error = await captureAiProviderError(() => getProvider(maliciousId));
  assert.equal(error.status, 400);
  assert.equal(error.type, 'invalid_request_error');
  assert.match(error.message, /Unknown AI provider/);
  const echoed = /Unknown AI provider "([^"]*)"/.exec(error.message)?.[1];
  assert.ok(echoed !== undefined, 'error should echo a sanitized provider id');
  assert.ok(
    echoed.length <= 64,
    `echoed provider id must be at most 64 chars, got ${echoed.length}`,
  );
  assert.ok(
    !hasControlChar(echoed),
    'echoed provider id must strip control characters',
  );
  assert.ok(!echoed.includes('x'.repeat(100)));

  const response = await callChatRoute(
    { model: 'gpt-5', messages: [{ role: 'user', content: 'hi' }] },
    maliciousId,
  );
  assert.equal(response.status, 400);
  const json = (await response.json()) as {
    error: { message: string; type: string };
  };
  assert.equal(json.error.type, 'invalid_request_error');
  assert.ok(!hasControlChar(json.error.message));
  assert.ok(!json.error.message.includes('x'.repeat(100)));
}

async function testModelsListingAbort(): Promise<void> {
  const preAborted = new AbortController();
  preAborted.abort();
  let fetchCalls = 0;
  const failFetch = (async () => {
    fetchCalls += 1;
    throw new Error('fetch must not run for an aborted model listing');
  }) as typeof fetch;

  await withEnvAndFetch(
    { OPENAI_API_KEY: 'sk-test-models-abort-key-abcdef' },
    failFetch,
    async () => {
      const error = await captureAiProviderError(() =>
        listModels('openai', preAborted.signal),
      );
      assert.equal(error.status, 502);
      assert.equal(error.type, 'upstream_error');
      assert.match(error.message, /abort/i);
    },
  );
  assert.equal(fetchCalls, 0);

  const controller = new AbortController();
  let markStarted: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  let observedSignal: AbortSignal | undefined;
  const hangingFetch = (async (
    _url: string | URL | Request,
    init?: RequestInit,
  ) => {
    observedSignal = init?.signal ?? undefined;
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
    { OPENAI_API_KEY: 'sk-test-models-abort-key-abcdef' },
    hangingFetch,
    async () => {
      const pending = listModelsRoute(
        new NextRequest('http://localhost/api/ai/providers/openai/models', {
          signal: controller.signal,
        }),
        { params: Promise.resolve({ provider: 'openai' }) },
      );
      await started;
      assert.ok(observedSignal, 'models fetch should receive a signal');
      assert.equal(observedSignal!.aborted, false);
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
  assert.equal(observedSignal?.aborted, true);
}

async function testWriterRouteBoundedBody(): Promise<void> {
  const failFetch = (async () => {
    throw new Error('fetch must not run for a rejected writer request');
  }) as typeof fetch;

  await withEnvAndFetch(
    { OPENAI_API_KEY: 'sk-test-writer-route-key' },
    failFetch,
    async () => {
      const oversizedBody = JSON.stringify({
        config: {
          creatorProvider: 'openai',
          messageCreatorModel: 'gpt-5',
          roleplayEnabled: false,
        },
        row: { Payload: 'b'.repeat(1_048_577) },
      });
      const response = await writerRunRoute(
        new NextRequest('http://localhost/api/ai/writer-agent/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: oversizedBody,
        }),
      );
      assert.equal(response.status, 400);
      const json = (await response.json()) as {
        error: { message: string; type: string };
      };
      assert.equal(json.error.type, 'invalid_request_error');
      assert.match(json.error.message, /bytes/);
      assert.ok(!json.error.message.includes('Payload'));

      const invalidResponse = await writerRunRoute(
        new NextRequest('http://localhost/api/ai/writer-agent/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{"config":',
        }),
      );
      assert.equal(invalidResponse.status, 400);
      const invalidJson = (await invalidResponse.json()) as {
        error: { message: string; type: string };
      };
      assert.equal(invalidJson.error.type, 'invalid_request_error');
      assert.match(invalidJson.error.message, /Invalid JSON body/);
    },
  );
}

async function testBoundedJsonBodyContentLengthGuard(): Promise<void> {
  let readCalled = false;
  const fakeRequest = {
    headers: new Headers({ 'content-length': '1048577' }),
    body: {
      getReader() {
        readCalled = true;
        throw new Error('body must not be read when content-length exceeds cap');
      },
    },
  } as unknown as Request;

  try {
    await readJsonBody(fakeRequest);
    assert.fail('expected oversize content-length to be rejected');
  } catch (error) {
    assert.ok(error instanceof BoundedJsonBodyError);
    assert.equal(error.status, 400);
    assert.equal(error.type, 'invalid_request_error');
    assert.match(error.message, /1048576 bytes/);
  }
  assert.equal(readCalled, false);
}

async function main(): Promise<void> {
  await testGenericChatRouteCaps();
  await testGenericChatRouteAbortPropagation();
  await testResponseFormatShapes();
  await testProviderIdHygiene();
  await testModelsListingAbort();
  await testWriterRouteBoundedBody();
  await testBoundedJsonBodyContentLengthGuard();
  console.log('ai-writer-agent route tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
