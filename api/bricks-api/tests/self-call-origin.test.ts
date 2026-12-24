import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  listOpenCodeGoModels,
  openCodeGoChatCompletion,
} from '../lib/ai-providers/adapters/opencodeGo';
import { streamChat } from '../lib/deep-research/llm';
import { POST as readerPost } from '../app/api/reader/route';
import { postRequest } from './jobs-job-route-helpers';

const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };
const calls: Array<{ url: string; origin: string | null }> = [];

before(() => {
  delete process.env.SELF_BASE_URL;
  process.env.OPENCODE_GO_API_KEY = 'test-key';
  process.env.READER_USE_FETCH_PAGE = 'true';
  delete process.env.VERCEL_URL;
  delete process.env.NEXT_PUBLIC_API_URL;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), origin: new Headers(init?.headers).get('origin') });
    return new Response(
      JSON.stringify({ data: [], choices: [{ message: { content: 'ok' } }] }),
      { headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;
});

after(() => {
  globalThis.fetch = originalFetch;
  process.env = originalEnv;
});

describe('server self-calls identify themselves', () => {
  it('sends the API origin on every self-call', async () => {
    const signal = new AbortController().signal;
    await listOpenCodeGoModels(signal);
    await openCodeGoChatCompletion({
      model: 'test-model',
      messages: [{ role: 'user', content: 'hi' }],
    });
    await streamChat({ messages: [{ role: 'user', content: 'hi' }] }).catch(() => {});
    await streamChat({
      model: 'opencode-go/test-model',
      messages: [{ role: 'user', content: 'hi' }],
    }).catch(() => {});
    await readerPost(postRequest('http://127.0.0.1:3000/api/reader', { url: 'https://example.com' }));

    assert.equal(calls.length, 5);
    for (const call of calls) {
      assert.ok(call.url.startsWith('http://127.0.0.1:3000/api/'), call.url);
      assert.equal(call.origin, 'http://127.0.0.1:3000', call.url);
    }
  });
});
