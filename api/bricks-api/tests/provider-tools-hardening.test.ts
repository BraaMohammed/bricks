import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  createIcypeasClient,
  ICYPEAS_MAX_RESPONSE_BYTES,
  MAX_CERTAINTY_LENGTH,
  MAX_EMAIL_LENGTH,
  MAX_MX_PROVIDER_LENGTH,
  MAX_PROVIDER_TEXT_LENGTH,
  type IcypeasClientDeps,
} from '../lib/provider-tools/icypeas-client';
import { createFindEmailHandler } from '../lib/provider-tools/handlers/find-email';
import { createFindPeopleHandler } from '../lib/provider-tools/handlers/find-people';
import { createFindPhoneHandler } from '../lib/provider-tools/handlers/find-phone';
import { runProviderWaterfall, type RouteProvider } from '../lib/provider-tools/waterfall';
import type {
  FindEmailInput,
  FindEmailOutcome,
  FindPeopleInput,
  FindPeopleOutcome,
  FindPhoneInput,
  FindPhoneOutcome,
} from '../lib/provider-tools/types';
import {
  fakeProvider,
  postJson,
  postRaw,
} from './provider-test-helpers';

const TEST_KEY = 'icypeas-test-secret-key-12345';

interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

type Responder = (request: RecordedRequest) => Response | Promise<Response>;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function record(url: unknown, init?: RequestInit): RecordedRequest {
  const headers: Record<string, string> = {};
  if (init?.headers && typeof init.headers === 'object' && !Array.isArray(init.headers)) {
    for (const [key, value] of Object.entries(init.headers as Record<string, string>)) {
      headers[key.toLowerCase()] = String(value);
    }
  }
  let body: unknown;
  if (typeof init?.body === 'string') {
    try {
      body = JSON.parse(init.body);
    } catch {
      body = init.body;
    }
  }
  return {
    url: String(url),
    method: init?.method ?? 'GET',
    headers,
    body,
  };
}

function scriptedFetch(responders: Responder[]) {
  const requests: RecordedRequest[] = [];
  const fetchFn = async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = record(url, init);
    requests.push(request);
    const responder = responders[requests.length - 1] ?? responders[responders.length - 1];
    if (!responder) throw new Error(`Unexpected fetch call: ${request.url}`);
    return responder(request);
  };
  return { fetchFn: fetchFn as unknown as typeof fetch, requests };
}

function fastDeps(fetchFn: typeof fetch, overrides: Partial<IcypeasClientDeps> = {}): IcypeasClientDeps {
  let now = 0;
  return {
    apiKey: TEST_KEY,
    fetch: fetchFn,
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
    ...overrides,
  };
}

describe('Icypeas findPeople response validation and bounds', () => {
  it('rejects malformed pagination shapes and accepts canonical pagination', async () => {
    const malformed: unknown[] = [
      [],
      '10',
      42,
      { size: 0 },
      { size: 26 },
      { size: 1.5 },
      { size: '10' },
      { size: null },
      { token: '' },
      { token: '   ' },
      { token: 123 },
      { token: 'x'.repeat(32769) },
    ];

    for (const pagination of malformed) {
      const { fetchFn } = scriptedFetch([
        () => json({ success: true, total: 0, leads: [], pagination }),
      ]);
      const client = createIcypeasClient(fastDeps(fetchFn));
      await assert.rejects(
        () => client.findPeople({ query: { include: [] }, pagination: { size: 10 } }),
        /Icypeas malformed response/,
        `expected malformed response for ${JSON.stringify(pagination)}`,
      );
    }

    const cases: Array<[unknown, unknown]> = [
      [undefined, null],
      [null, null],
      [{}, null],
      [{ size: 25 }, { size: 25 }],
      [{ token: 'next' }, { token: 'next' }],
      [{ size: 1, token: 'x' }, { size: 1, token: 'x' }],
      [{ size: 10, extra: true }, { size: 10 }],
      [{ extra: true }, null],
    ];
    for (const [pagination, expected] of cases) {
      const body: Record<string, unknown> = { success: true, total: 0, leads: [] };
      if (pagination !== undefined) body.pagination = pagination;
      const { fetchFn } = scriptedFetch([() => json(body)]);
      const result = await createIcypeasClient(fastDeps(fetchFn)).findPeople({
        query: { include: [] },
        pagination: { size: 10 },
      });
      assert.deepEqual(result, { leads: [], total: 0, pagination: expected });
    }
  });

  it('slices leads to 25 before normalizing oversized lead arrays', async () => {
    const leads = Array.from({ length: 30 }, (_, index) => ({
      firstname: `First${index}`,
      lastname: `Last${index}`,
    }));
    const { fetchFn } = scriptedFetch([
      () => json({ success: true, total: 30, leads }),
    ]);

    const result = await createIcypeasClient(fastDeps(fetchFn)).findPeople({
      query: { include: [] },
      pagination: { size: 25 },
    });

    assert.equal(result.leads.length, 25);
    assert.equal(result.leads[24].firstName, 'First24');
    assert.equal(result.total, 30);
  });

  it('truncates oversized provider strings at the client boundary', async () => {
    const longEmail = `${'a'.repeat(400)}@acme.com`;
    const longCertainty = 'c'.repeat(100);
    const longMx = 'm'.repeat(200);
    const longField = 't'.repeat(1500);
    const { fetchFn } = scriptedFetch([
      () => json({ success: true, item: { _id: 'e1', status: 'NONE' } }),
      () => json({
        success: true,
        items: [{
          status: 'FOUND',
          results: {
            emails: [{ email: longEmail, certainty: longCertainty, mxProvider: longMx }],
          },
        }],
      }),
      () => json({ success: true, status: 'FOUND', phones: [longField], searchId: 'p1' }),
      () => json({
        success: true,
        total: 1,
        leads: [{
          firstname: longField,
          lastname: longField,
          fullName: longField,
          headline: longField,
          profileUrl: longField,
          lastJobTitle: longField,
          lastCompanyName: longField,
          lastCompanyWebsite: longField,
          lastCompanyUrl: longField,
          address: longField,
        }],
      }),
    ]);
    const client = createIcypeasClient(fastDeps(fetchFn));

    const email = await client.findEmail({ domainOrCompany: 'acme.com' });
    assert.equal(email.emails[0].email.length, MAX_EMAIL_LENGTH);
    assert.equal(email.emails[0].certainty.length, MAX_CERTAINTY_LENGTH);
    assert.equal(email.emails[0].mxProvider?.length, MAX_MX_PROVIDER_LENGTH);

    const phone = await client.findPhone({ email: 'ada@acme.com' });
    assert.equal(phone.phones[0].length, MAX_PROVIDER_TEXT_LENGTH);

    const people = await client.findPeople({
      query: { include: [] },
      pagination: { size: 10 },
    });
    for (const value of Object.values(people.leads[0])) {
      assert.ok(value.length <= MAX_PROVIDER_TEXT_LENGTH, `expected bounded lead value, got ${value.length}`);
    }
  });

  it('bounds nested validation error expansion', async () => {
    const shallowOverflow = Array.from({ length: 10 }, (_, index) => ({
      errors: Array.from({ length: 10 }, (_, inner) => ({
        field: `f${index}.${inner}`,
        message: `message-${index}-${inner}`,
      })),
    }));
    const { fetchFn } = scriptedFetch([
      () => json({ success: false, validationErrors: shallowOverflow }),
    ]);
    const client = createIcypeasClient(fastDeps(fetchFn));
    await assert.rejects(
      () => client.findPhone({ email: 'a@b.com' }),
      (err: Error) => {
        assert.match(err.message, /validation error/i);
        assert.ok(err.message.length <= 550, `message too long: ${err.message.length}`);
        assert.equal(err.message.includes('message-0-5'), false);
        return true;
      },
    );

    const deep = {
      errors: [{
        errors: [{
          errors: [{ message: 'too-deep-marker' }],
        }],
      }],
    };
    const deepFetch = scriptedFetch([
      () => json({ success: false, validationErrors: [deep] }),
    ]);
    const deepClient = createIcypeasClient(fastDeps(deepFetch.fetchFn));
    await assert.rejects(
      () => deepClient.findPhone({ email: 'a@b.com' }),
      (err: Error) => {
        assert.equal(err.message.includes('too-deep-marker'), false);
        assert.ok(err.message.length <= 550);
        return true;
      },
    );
  });

  it('rejects oversized responses by content-length or text before parsing', async () => {
    let textRead = false;
    const oversizedHeaderResponse = {
      status: 200,
      ok: true,
      headers: new Headers({ 'content-length': String(ICYPEAS_MAX_RESPONSE_BYTES + 1) }),
      text: async () => {
        textRead = true;
        return '{}';
      },
      json: async () => {
        throw new Error('json should not be called');
      },
    } as unknown as Response;
    const headerFetch = scriptedFetch([() => oversizedHeaderResponse]);
    await assert.rejects(
      () => createIcypeasClient(fastDeps(headerFetch.fetchFn)).findPhone({ email: 'a@b.com' }),
      /size|large/i,
    );
    assert.equal(textRead, false);

    let jsonParsed = false;
    const oversizedTextResponse = {
      status: 200,
      ok: true,
      headers: new Headers(),
      text: async () => 'x'.repeat(ICYPEAS_MAX_RESPONSE_BYTES + 1),
      json: async () => {
        jsonParsed = true;
        return { success: true, status: 'FOUND', phones: ['+1555'], searchId: 'x' };
      },
    } as unknown as Response;
    const textFetch = scriptedFetch([() => oversizedTextResponse]);
    await assert.rejects(
      () => createIcypeasClient(fastDeps(textFetch.fetchFn)).findPhone({ email: 'a@b.com' }),
      /size|large/i,
    );
    assert.equal(jsonParsed, false);
  });

  it('falls back to response.json for response mocks without text', async () => {
    const jsonOnly = {
      status: 200,
      ok: true,
      json: async () => ({
        success: true,
        status: 'FOUND',
        phones: ['+15551234567'],
        searchId: 'json-only',
      }),
    } as unknown as Response;
    const { fetchFn } = scriptedFetch([() => jsonOnly]);
    const result = await createIcypeasClient(fastDeps(fetchFn)).findPhone({ email: 'a@b.com' });
    assert.deepEqual(result, {
      phones: ['+15551234567'],
      status: 'found',
      reason: 'found',
    });
  });
});

describe('provider error truncation and request body bounds', () => {
  it('truncates long provider errors in the waterfall', async () => {
    const failing: RouteProvider<string, string> = {
      name: 'failing',
      isConfigured: () => true,
      run: async () => {
        throw new Error('x'.repeat(1200));
      },
    };
    const outcome = await runProviderWaterfall([failing], 'input', {});
    assert.equal(outcome.kind, 'all_failed');
    if (outcome.kind === 'all_failed') {
      assert.ok(outcome.lastError.length <= 500, `error length ${outcome.lastError.length}`);
      assert.ok(outcome.lastError.length > 0);
    }
  });

  it('truncates and redacts provider errors in handler all_failed responses', async () => {
    const handler = createFindEmailHandler({
      env: { ICYPEAS_API_KEY: 'super-secret-key' },
      providers: [
        fakeProvider<FindEmailInput, FindEmailOutcome>(
          'icypeas',
          new Error(`super-secret-key ${'e'.repeat(2000)}`),
        ),
      ],
    });
    const { response, json: body } = await postJson<{ error: string }>(handler, {
      firstname: 'Ada',
      domainOrCompany: 'acme.com',
    });
    assert.equal(response.status, 200);
    assert.ok(body.error.length <= 500, `error length ${body.error.length}`);
    assert.equal(body.error.includes('super-secret-key'), false);
  });

  it('truncates and redacts errors in the handler 500 path', async () => {
    const exploding: RouteProvider<FindEmailInput, FindEmailOutcome> = {
      name: 'exploding',
      isConfigured: () => {
        throw new Error(`boom super-secret-key ${'z'.repeat(2000)}`);
      },
      run: async () => {
        throw new Error('unused');
      },
    };
    const handler = createFindEmailHandler({
      env: { ICYPEAS_API_KEY: 'super-secret-key' },
      providers: [exploding],
    });
    const { response, json: body } = await postJson<{ service: string; error: string }>(handler, {
      firstname: 'Ada',
      domainOrCompany: 'acme.com',
    });
    assert.equal(response.status, 500);
    assert.equal(body.service, 'error');
    assert.ok(body.error.length <= 500, `error length ${body.error.length}`);
    assert.equal(body.error.includes('super-secret-key'), false);
  });

  it('rejects request bodies larger than 64 KiB with 400', async () => {
    const handler = createFindEmailHandler({
      env: { ICYPEAS_API_KEY: 'key' },
      providers: [],
    });
    const huge = JSON.stringify({
      firstname: 'Ada',
      domainOrCompany: 'acme.com',
      padding: 'p'.repeat(70 * 1024),
    });
    const { response, json: body } = await postRaw<{ error?: string }>(handler, huge);
    assert.equal(response.status, 400);
    assert.equal(typeof body.error, 'string');
    assert.ok((body.error ?? '').length <= 500);
  });
});

describe('route input bounds', () => {
  it('rejects overlong find-email names and domains', async () => {
    const handler = createFindEmailHandler({
      env: { ICYPEAS_API_KEY: 'key' },
      providers: [],
    });
    const invalid = [
      { firstname: 'a'.repeat(201), domainOrCompany: 'acme.com' },
      { lastname: 'a'.repeat(201), domainOrCompany: 'acme.com' },
      { firstname: 'Ada', domainOrCompany: 'a'.repeat(256) },
    ];
    for (const body of invalid) {
      const { response, json: responseBody } = await postJson<{ error?: string }>(handler, body);
      assert.equal(response.status, 400);
      assert.equal(typeof responseBody.error, 'string');
      assert.ok((responseBody.error ?? '').length <= 500);
    }

    const provider = fakeProvider<FindEmailInput, FindEmailOutcome>('icypeas', {
      emails: [],
      status: 'not_found',
      reason: 'not_found',
    });
    const validHandler = createFindEmailHandler({
      env: { ICYPEAS_API_KEY: 'key' },
      providers: [provider],
    });
    const boundary = await postJson(validHandler, {
      firstname: 'a'.repeat(200),
      lastname: 'b'.repeat(200),
      domainOrCompany: 'd'.repeat(255),
    });
    assert.equal(boundary.response.status, 200);
  });

  it('validates find-phone email bounds and profile URL shape', async () => {
    const handler = createFindPhoneHandler({
      env: { ICYPEAS_API_KEY: 'key' },
      providers: [],
    });
    const invalid = [
      { email: `${'a'.repeat(321)}@acme.com` },
      { profileUrl: `https://linkedin.com/in/${'x'.repeat(2040)}` },
      { profileUrl: 'not a url' },
      { profileUrl: 'just-garbage' },
      { profileUrl: 'ftp://linkedin.com/in/ada' },
      { profileUrl: 'https://' },
      { profileUrl: 'https://linkedin.com/in/a b' },
      { profileUrl: 'javascript:alert(1)' },
    ];
    for (const body of invalid) {
      const { response, json: responseBody } = await postJson<{ error?: string }>(handler, body);
      assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(body)}`);
      assert.equal(typeof responseBody.error, 'string');
      assert.ok((responseBody.error ?? '').length <= 500);
    }

    for (const profileUrl of [
      'www.linkedin.com/in/x',
      'linkedin.com/in/ada',
      'https://linkedin.com/in/ada?x=1',
      'http://example.com/profile/ada',
    ]) {
      const provider = fakeProvider<FindPhoneInput, FindPhoneOutcome>('icypeas', {
        phones: [],
        status: 'not_found',
        reason: 'not_found',
      });
      const validHandler = createFindPhoneHandler({
        env: { ICYPEAS_API_KEY: 'key' },
        providers: [provider],
      });
      const { response } = await postJson(validHandler, { profileUrl });
      assert.equal(response.status, 200, `expected 200 for ${profileUrl}`);
      assert.deepEqual(provider.inputs[0], { profileUrl });
    }
  });

  it('rejects over-limit find-people query and token inputs', async () => {
    const handler = createFindPeopleHandler({
      env: { ICYPEAS_API_KEY: 'key' },
      providers: [],
    });
    const tooManyKeys: Record<string, unknown> = {};
    for (let index = 0; index < 51; index++) tooManyKeys[`k${index}`] = index;
    let deep: unknown = 'leaf';
    for (let index = 0; index < 8; index++) deep = { nested: deep };
    const tooLongArray = { include: Array.from({ length: 201 }, (_, index) => index) };
    const tooLongString = { name: 's'.repeat(1001) };
    const tooLargeSerialized = {
      include: Array.from({ length: 200 }, () => 'x'.repeat(90)),
    };
    const invalid = [
      { query: tooManyKeys },
      { query: { deep } },
      { query: tooLongArray },
      { query: tooLongString },
      { query: tooLargeSerialized },
      {
        query: { include: [] },
        pagination: { size: 10, token: 't'.repeat(32769) },
      },
    ];
    for (const body of invalid) {
      const { response, json: responseBody } = await postJson<{ error?: string }>(handler, body);
      assert.equal(response.status, 400);
      assert.equal(typeof responseBody.error, 'string');
      assert.ok((responseBody.error ?? '').length <= 500);
    }

    const boundaryProvider = fakeProvider<FindPeopleInput, FindPeopleOutcome>('icypeas', {
      leads: [],
      total: 0,
      pagination: null,
    });
    const validHandler = createFindPeopleHandler({
      env: { ICYPEAS_API_KEY: 'key' },
      providers: [boundaryProvider],
    });
    const valid = await postJson(validHandler, {
      query: { include: Array.from({ length: 200 }, (_, index) => `i${index}`) },
      pagination: { size: 10, token: 't'.repeat(32768) },
    });
    assert.equal(valid.response.status, 200);
  });
});
