import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createFindEmailHandler } from '../lib/provider-tools/handlers/find-email';
import { createFindPhoneHandler } from '../lib/provider-tools/handlers/find-phone';
import { createFindPeopleHandler } from '../lib/provider-tools/handlers/find-people';
import { createProviderToolsHandler } from '../lib/provider-tools/handlers/provider-tools';
import { createValidateEmailHandler } from '../lib/provider-tools/handlers/validate-email';
import type {
  Env,
  FindEmailInput,
  FindEmailOutcome,
  FindPeopleInput,
  FindPeopleOutcome,
  FindPhoneInput,
  FindPhoneOutcome,
  NormalizedLead,
  RouteProvider,
  ValidateEmailResponse,
} from '../lib/provider-tools/types';
import type { IcypeasClient } from '../lib/provider-tools/icypeas-client';

import * as findEmailRoute from '../app/api/find-email/route';
import * as findPhoneRoute from '../app/api/find-phone/route';
import * as findPeopleRoute from '../app/api/find-people/route';
import * as providerToolsRoute from '../app/api/provider-tools/route';
import * as validateEmailRoute from '../app/api/validate-email/route';

async function postJson<T = Record<string, unknown>>(
  handler: (request: Request) => Promise<Response>,
  body: unknown,
): Promise<{ response: Response; json: T }> {
  const response = await handler(
    new Request('http://localhost/api/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
  return { response, json: (await response.json()) as T };
}

async function postRaw<T = Record<string, unknown>>(
  handler: (request: Request) => Promise<Response>,
  raw: string,
): Promise<{ response: Response; json: T }> {
  const response = await handler(
    new Request('http://localhost/api/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: raw,
    }),
  );
  return { response, json: (await response.json()) as T };
}

function fakeProvider<TInput, TResult>(
  name: string,
  resultOrError: TResult | Error | ((input: TInput, env: Env) => Promise<TResult>),
  configured = true,
): RouteProvider<TInput, TResult> & { inputs: TInput[]; calls: number } {
  const provider = {
    name,
    calls: 0,
    inputs: [] as TInput[],
    isConfigured: (_env: Env) => configured,
    run: async (input: TInput, env: Env) => {
      provider.calls += 1;
      provider.inputs.push(input);
      if (typeof resultOrError === 'function') {
        return (resultOrError as (i: TInput, e: Env) => Promise<TResult>)(input, env);
      }
      if (resultOrError instanceof Error) throw resultOrError;
      return resultOrError;
    },
  };
  return provider;
}

function normalizedLead(overrides: Partial<NormalizedLead> = {}): NormalizedLead {
  return {
    fullName: '',
    firstName: '',
    lastName: '',
    headline: '',
    profileUrl: '',
    jobTitle: '',
    companyName: '',
    companyWebsite: '',
    companyLinkedin: '',
    location: '',
    ...overrides,
  };
}

function expectCors(response: Response, methods = 'GET, POST, OPTIONS') {
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(response.headers.get('Access-Control-Allow-Methods'), methods);
  const allowedHeaders = response.headers.get('Access-Control-Allow-Headers') ?? '';
  assert.match(allowedHeaders, /Content-Type/);
  assert.match(allowedHeaders, /Authorization/);
  assert.match(response.headers.get('Content-Type') ?? '', /application\/json/);
}

describe('find-email route handler', () => {
  it('returns 400 with { error } for invalid bodies', async () => {
    const handler = createFindEmailHandler({ env: {}, providers: [] });
    const cases: unknown[] = [
      {},
      { domainOrCompany: 'acme.com' },
      { domainOrCompany: '   ', firstname: 'Ada' },
      { firstname: 'Ada' },
      { domainOrCompany: 123, firstname: 'Ada' },
      { domainOrCompany: 'acme.com', firstname: 12 },
      { domainOrCompany: 'acme.com', lastname: null },
      [],
      'not-an-object',
      null,
    ];
    for (const body of cases) {
      const { response, json } = await postJson<{ error?: string }>(handler, body);
      assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(body)}`);
      assert.equal(typeof json.error, 'string');
      assert.ok((json.error ?? '').length > 0);
      expectCors(response);
    }
    const { response, json } = await postRaw<{ error?: string }>(handler, '{not json');
    assert.equal(response.status, 400);
    assert.equal(typeof json.error, 'string');
  });

  it('returns 503 route_disabled when FIND_EMAIL_ENABLED is false, even with configured providers', async () => {
    const provider = fakeProvider<FindEmailInput, FindEmailOutcome>('icypeas', {
      emails: [],
      status: 'not_found',
      reason: 'not_found',
    });
    const handler = createFindEmailHandler({
      env: { FIND_EMAIL_ENABLED: 'False', ICYPEAS_API_KEY: 'secret-key' },
      providers: [provider],
    });

    const { response, json } = await postJson(handler, {
      firstname: 'Ada',
      domainOrCompany: 'acme.com',
    });

    assert.equal(response.status, 503);
    assert.deepEqual(json, {
      emails: [],
      status: 'service_error',
      service: 'none',
      reason: 'route_disabled',
      error: (json as { error: string }).error,
    });
    assert.equal(typeof (json as { error: string }).error, 'string');
    assert.equal(JSON.stringify(json).includes('secret-key'), false);
    assert.equal(provider.calls, 0);
    expectCors(response);
  });

  it('returns 503 no_providers_configured when no provider has a non-empty trimmed key', async () => {
    for (const env of [
      { FIND_EMAIL_ENABLED: 'true' },
      { FIND_EMAIL_ENABLED: 'true', ICYPEAS_API_KEY: '   ' },
      { ICYPEAS_API_KEY: '' },
    ]) {
      const handler = createFindEmailHandler({ env });
      const { response, json } = await postJson(handler, {
        domainOrCompany: 'acme.com',
        lastname: 'Lovelace',
      });
      assert.equal(response.status, 503);
      assert.equal((json as { status: string }).status, 'service_error');
      assert.equal((json as { service: string }).service, 'none');
      assert.equal((json as { reason: string }).reason, 'no_providers_configured');
      assert.equal(typeof (json as { error: string }).error, 'string');
      expectCors(response);
    }
  });

  it('normalizes a successful provider result and trims inputs passed to the provider', async () => {
    const outcome: FindEmailOutcome = {
      emails: [
        {
          email: 'ada@acme.com',
          status: 'verified',
          certainty: 'ultra_sure',
          mxProvider: 'google',
        },
      ],
      status: 'found',
      reason: 'found',
    };
    const provider = fakeProvider<FindEmailInput, FindEmailOutcome>('icypeas', outcome);
    const handler = createFindEmailHandler({
      env: { FIND_EMAIL_ENABLED: 'true', ICYPEAS_API_KEY: 'key' },
      providers: [provider],
    });

    const { response, json } = await postJson(handler, {
      firstname: '  Ada  ',
      lastname: '  ',
      domainOrCompany: '  acme.com  ',
    });

    assert.equal(response.status, 200);
    assert.deepEqual(json, {
      emails: outcome.emails,
      status: 'found',
      service: 'icypeas',
      reason: 'found',
      error: null,
    });
    assert.deepEqual(provider.inputs, [
      { firstname: 'Ada', lastname: '', domainOrCompany: 'acme.com' },
    ]);
    expectCors(response);
  });

  it('passes not_found through as a definitive 200 result', async () => {
    const provider = fakeProvider<FindEmailInput, FindEmailOutcome>('icypeas', {
      emails: [],
      status: 'not_found',
      reason: 'not_found',
    });
    const handler = createFindEmailHandler({
      env: { ICYPEAS_API_KEY: 'key' },
      providers: [provider],
    });
    const { response, json } = await postJson(handler, {
      lastname: 'Lovelace',
      domainOrCompany: 'acme.com',
    });
    assert.equal(response.status, 200);
    assert.deepEqual(json, {
      emails: [],
      status: 'not_found',
      service: 'icypeas',
      reason: 'not_found',
      error: null,
    });
  });

  it('returns 200 service_error/all_failed with the last error and redacts configured secrets', async () => {
    const first = fakeProvider<FindEmailInput, FindEmailOutcome>(
      'first',
      new Error('first failed'),
    );
    const second = fakeProvider<FindEmailInput, FindEmailOutcome>(
      'second',
      new Error('last failed with key super-secret-email-key'),
    );
    const handler = createFindEmailHandler({
      env: { ICYPEAS_API_KEY: 'super-secret-email-key' },
      providers: [first, second],
    });

    const { response, json } = await postJson(handler, {
      firstname: 'Ada',
      domainOrCompany: 'acme.com',
    });

    assert.equal(response.status, 200);
    assert.deepEqual(json, {
      emails: [],
      status: 'service_error',
      service: 'all_failed',
      reason: 'all_services_failed',
      error: (json as { error: string }).error,
    });
    assert.match((json as { error: string }).error, /last failed/);
    assert.equal((json as { error: string }).error.includes('super-secret-email-key'), false);
  });

  it('is wired into a thin Next route module with CORS and config', async () => {
    assert.equal(findEmailRoute.runtime, 'nodejs');
    assert.equal(findEmailRoute.maxDuration, 60);
    assert.equal(typeof findEmailRoute.POST, 'function');
    assert.equal(typeof findEmailRoute.OPTIONS, 'function');
    const options = await findEmailRoute.OPTIONS();
    assert.equal(options.status, 200);
    assert.equal(options.headers.get('Access-Control-Allow-Origin'), '*');
    assert.equal(options.headers.get('Access-Control-Allow-Methods'), 'GET, POST, OPTIONS');
  });
});

describe('find-phone route handler', () => {
  it('returns 400 for invalid body combinations', async () => {
    const handler = createFindPhoneHandler({ env: {}, providers: [] });
    const cases: unknown[] = [
      {},
      { email: '' },
      { profileUrl: '' },
      { email: '   ', profileUrl: '   ' },
      { email: 'not-an-email' },
      { email: 'a@b' },
      { email: 'a@b.com', profileUrl: 'https://linkedin.com/in/ada' },
      { email: 123 },
      { profileUrl: 123 },
      { email: null },
      [],
      null,
    ];
    for (const body of cases) {
      const { response, json } = await postJson<{ error?: string }>(handler, body);
      assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(body)}`);
      assert.equal(typeof json.error, 'string');
      assert.ok((json.error ?? '').length > 0);
      expectCors(response);
    }
    const { response } = await postRaw(handler, 'nope');
    assert.equal(response.status, 400);
  });

  it('accepts exactly one non-empty field even if the other is empty/whitespace', async () => {
    const provider = fakeProvider<FindPhoneInput, FindPhoneOutcome>('icypeas', {
      phones: [],
      status: 'not_found',
      reason: 'not_found',
    });
    const handler = createFindPhoneHandler({
      env: { ICYPEAS_API_KEY: 'key' },
      providers: [provider],
    });
    const first = await postJson(handler, { email: 'ada@acme.com', profileUrl: '  ' });
    assert.equal(first.response.status, 200);
    const second = await postJson(handler, { email: '', profileUrl: ' https://linkedin.com/in/ada ' });
    assert.equal(second.response.status, 200);
    assert.deepEqual(provider.inputs, [
      { email: 'ada@acme.com' },
      { profileUrl: 'https://linkedin.com/in/ada' },
    ]);
  });

  it('returns 503 route_disabled and no_providers_configured shapes', async () => {
    const disabled = createFindPhoneHandler({
      env: { FIND_PHONE_ENABLED: 'off', ICYPEAS_API_KEY: 'key' },
      providers: [fakeProvider<FindPhoneInput, FindPhoneOutcome>('icypeas', new Error('never'))],
    });
    const disabledResult = await postJson(disabled, { email: 'ada@acme.com' });
    assert.equal(disabledResult.response.status, 503);
    assert.equal((disabledResult.json as { status: string }).status, 'service_error');
    assert.equal((disabledResult.json as { service: string }).service, 'none');
    assert.equal((disabledResult.json as { reason: string }).reason, 'route_disabled');
    assert.deepEqual((disabledResult.json as { phones: unknown[] }).phones, []);

    const noKeys = createFindPhoneHandler({ env: {} });
    const noKeysResult = await postJson(noKeys, { email: 'ada@acme.com' });
    assert.equal(noKeysResult.response.status, 503);
    assert.equal((noKeysResult.json as { service: string }).service, 'none');
    assert.equal(
      (noKeysResult.json as { reason: string }).reason,
      'no_providers_configured',
    );
    assert.equal((noKeysResult.json as { status: string }).status, 'service_error');
    assert.deepEqual((noKeysResult.json as { phones: unknown[] }).phones, []);
  });

  it('normalizes found and all_failed results', async () => {
    const successProvider = fakeProvider<FindPhoneInput, FindPhoneOutcome>('icypeas', {
      phones: ['+15551234567'],
      status: 'found',
      reason: 'found',
    });
    const okHandler = createFindPhoneHandler({
      env: { ICYPEAS_API_KEY: 'key' },
      providers: [successProvider],
    });
    const ok = await postJson(okHandler, { email: 'ada@acme.com' });
    assert.equal(ok.response.status, 200);
    assert.deepEqual(ok.json, {
      phones: ['+15551234567'],
      status: 'found',
      service: 'icypeas',
      reason: 'found',
      error: null,
    });

    const failedHandler = createFindPhoneHandler({
      env: { ICYPEAS_API_KEY: 'key' },
      providers: [
        fakeProvider<FindPhoneInput, FindPhoneOutcome>('first', new Error('first')),
        fakeProvider<FindPhoneInput, FindPhoneOutcome>('second', new Error('last phone error')),
      ],
    });
    const failed = await postJson(failedHandler, { email: 'ada@acme.com' });
    assert.equal(failed.response.status, 200);
    assert.deepEqual(failed.json, {
      phones: [],
      status: 'service_error',
      service: 'all_failed',
      reason: 'all_services_failed',
      error: 'last phone error',
    });
  });

  it('is wired into a thin Next route module', async () => {
    assert.equal(findPhoneRoute.runtime, 'nodejs');
    assert.equal(findPhoneRoute.maxDuration, 60);
    assert.equal(typeof findPhoneRoute.POST, 'function');
    assert.equal(typeof findPhoneRoute.OPTIONS, 'function');
    const options = await findPhoneRoute.OPTIONS();
    assert.equal(options.headers.get('Access-Control-Allow-Methods'), 'GET, POST, OPTIONS');
  });
});

describe('find-people route handler', () => {
  const validQuery = { include: [{ key: 'company', value: 'Acme' }] };

  it('returns 400 for invalid query, pagination, size, token, or JSON', async () => {
    const handler = createFindPeopleHandler({ env: {}, providers: [] });
    const cases: unknown[] = [
      {},
      { query: null },
      { query: [] },
      { query: 'Acme' },
      { query: {} },
      { query: validQuery, pagination: 'nope' },
      { query: validQuery, pagination: [] },
      { query: validQuery, pagination: { size: 1.5 } },
      { query: validQuery, pagination: { size: 0 } },
      { query: validQuery, pagination: { size: -5 } },
      { query: validQuery, pagination: { size: '10' } },
      { query: validQuery, pagination: { size: 10, token: 123 } },
      { query: validQuery, pagination: { size: null } },
      null,
    ];
    for (const body of cases) {
      const { response, json } = await postJson<{ error?: string }>(handler, body);
      assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(body)}`);
      assert.equal(typeof json.error, 'string');
      assert.ok((json.error ?? '').length > 0);
      expectCors(response);
    }
    const { response } = await postRaw(handler, '{oops');
    assert.equal(response.status, 400);
  });

  it('defaults size to 10 without token and passes the explicit pagination to the provider', async () => {
    const outcome: FindPeopleOutcome = {
      leads: [normalizedLead({ fullName: 'Ada Lovelace' })],
      total: 42,
      pagination: { size: 10, token: 'next' },
    };
    const provider = fakeProvider<FindPeopleInput, FindPeopleOutcome>('icypeas', outcome);
    const handler = createFindPeopleHandler({
      env: { ICYPEAS_API_KEY: 'key' },
      providers: [provider],
    });

    const { response, json } = await postJson(handler, { query: validQuery });

    assert.equal(response.status, 200);
    assert.deepEqual(json, {
      leads: outcome.leads,
      total: 42,
      pagination: { size: 10, token: 'next' },
      service: 'icypeas',
      error: null,
    });
    assert.deepEqual(provider.inputs[0], {
      query: validQuery,
      pagination: { size: 10 },
    });
    assert.equal('token' in provider.inputs[0].pagination, false);
  });

  it('clamps page size to 25, forwards token, and defaults pagination to null in the response', async () => {
    const provider = fakeProvider<FindPeopleInput, FindPeopleOutcome>('icypeas', {
      leads: [],
      total: 0,
      pagination: null,
    });
    const handler = createFindPeopleHandler({
      env: { ICYPEAS_API_KEY: 'key' },
      providers: [provider],
    });

    const big = await postJson(handler, {
      query: validQuery,
      pagination: { size: 100, token: 'abc' },
    });
    assert.equal(big.response.status, 200);
    assert.deepEqual(provider.inputs[0], {
      query: validQuery,
      pagination: { size: 25, token: 'abc' },
    });
    assert.deepEqual(big.json, {
      leads: [],
      total: 0,
      pagination: null,
      service: 'icypeas',
      error: null,
    });

    const boundary = await postJson(handler, {
      query: validQuery,
      pagination: { size: 25 },
    });
    assert.equal(boundary.response.status, 200);
    assert.deepEqual(provider.inputs[1].pagination, { size: 25 });

    const one = await postJson(handler, {
      query: validQuery,
      pagination: { size: 1 },
    });
    assert.equal(one.response.status, 200);
    assert.deepEqual(provider.inputs[2].pagination, { size: 1 });
  });

  it('slices leads to at most 25 while preserving total and pagination', async () => {
    const leads = Array.from({ length: 30 }, (_, index) => normalizedLead({ fullName: `Lead ${index}` }));
    const provider = fakeProvider<FindPeopleInput, FindPeopleOutcome>('icypeas', {
      leads,
      total: 100,
      pagination: { token: 'more' },
    });
    const handler = createFindPeopleHandler({
      env: { ICYPEAS_API_KEY: 'key' },
      providers: [provider],
    });

    const { response, json } = await postJson(handler, { query: validQuery });
    assert.equal(response.status, 200);
    const body = json as unknown as FindPeopleOutcome & { service: string; error: null };
    assert.equal(body.leads.length, 25);
    assert.deepEqual(body.leads, leads.slice(0, 25));
    assert.equal(body.total, 100);
    assert.deepEqual(body.pagination, { token: 'more' });
    assert.equal(body.service, 'icypeas');
    assert.equal(body.error, null);
  });

  it('returns 503 disabled/no-provider shapes and 200 all_failed shape', async () => {
    const disabled = createFindPeopleHandler({
      env: { FIND_PEOPLE_ENABLED: 'no', ICYPEAS_API_KEY: 'key' },
      providers: [fakeProvider<FindPeopleInput, FindPeopleOutcome>('icypeas', new Error('never'))],
    });
    const disabledResult = await postJson(disabled, { query: validQuery });
    assert.equal(disabledResult.response.status, 503);
    assert.deepEqual(disabledResult.json, {
      leads: [],
      total: 0,
      pagination: null,
      service: 'none',
      error: (disabledResult.json as { error: string }).error,
    });
    assert.equal(typeof (disabledResult.json as { error: string }).error, 'string');

    const noKeys = createFindPeopleHandler({ env: {} });
    const noKeysResult = await postJson(noKeys, { query: validQuery });
    assert.equal(noKeysResult.response.status, 503);
    assert.equal((noKeysResult.json as { service: string }).service, 'none');
    assert.deepEqual((noKeysResult.json as { leads: unknown[] }).leads, []);

    const failed = createFindPeopleHandler({
      env: { ICYPEAS_API_KEY: 'key' },
      providers: [
        fakeProvider<FindPeopleInput, FindPeopleOutcome>('first', new Error('first')),
        fakeProvider<FindPeopleInput, FindPeopleOutcome>('second', new Error('last people error')),
      ],
    });
    const failedResult = await postJson(failed, { query: validQuery });
    assert.equal(failedResult.response.status, 200);
    assert.deepEqual(failedResult.json, {
      leads: [],
      total: 0,
      pagination: null,
      service: 'all_failed',
      error: 'last people error',
    });
  });

  it('is wired into a thin Next route module', async () => {
    assert.equal(findPeopleRoute.runtime, 'nodejs');
    assert.equal(typeof findPeopleRoute.POST, 'function');
    assert.equal(typeof findPeopleRoute.OPTIONS, 'function');
    const options = await findPeopleRoute.OPTIONS();
    assert.equal(options.headers.get('Access-Control-Allow-Methods'), 'GET, POST, OPTIONS');
  });
});

describe('GET /api/provider-tools capability handler', () => {
  it('returns four false booleans when no keys are configured, regardless of flags', async () => {
    const handler = createProviderToolsHandler({ env: {} });
    const response = await handler(new Request('http://localhost/api/provider-tools'));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      findPeople: false,
      findEmail: false,
      findPhone: false,
      verifyEmail: false,
    });
  });

  it('reports all true when flags are enabled/default and Icypeas is configured', async () => {
    const handler = createProviderToolsHandler({ env: { ICYPEAS_API_KEY: 'secret-key' } });
    const response = await handler(new Request('http://localhost/api/provider-tools'));
    const body = await response.json();
    assert.deepEqual(body, {
      findPeople: true,
      findEmail: true,
      findPhone: true,
      verifyEmail: true,
    });
    assert.deepEqual(Object.keys(body).sort(), ['findEmail', 'findPeople', 'findPhone', 'verifyEmail']);
    assert.equal(JSON.stringify(body).includes('secret-key'), false);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  });

  it('disables individual routes for false/0/off/no flags case-insensitively', async () => {
    const handler = createProviderToolsHandler({
      env: {
        ICYPEAS_API_KEY: 'key',
        FIND_PEOPLE_ENABLED: 'OFF',
        FIND_EMAIL_ENABLED: '0',
        FIND_PHONE_ENABLED: ' no ',
        VERIFY_EMAIL_ENABLED: 'TRUE',
      },
    });
    const response = await handler(new Request('http://localhost/api/provider-tools'));
    assert.deepEqual(await response.json(), {
      findPeople: false,
      findEmail: false,
      findPhone: false,
      verifyEmail: true,
    });
  });

  it('requires VERIFY_EMAIL_ENABLED and any existing verifier key or Icypeas for verifyEmail', async () => {
    const keys = [
      'QUICK_EMAIL_VERIFICATION_KEY',
      'BILLION_VERIFIER_KEY',
      'MILLION_VERIFIER_KEY',
      'ZEROBOUNCE_KEY',
      'EMAILABLE_KEY',
      'HUNTER_KEY',
      'REOON_API_KEY',
      'ICYPEAS_API_KEY',
    ];
    for (const key of keys) {
      const handler = createProviderToolsHandler({ env: { [key]: 'some-key' } });
      const response = await handler(new Request('http://localhost/api/provider-tools'));
      const body = (await response.json()) as Record<string, boolean>;
      assert.equal(body.verifyEmail, true, `${key} should enable verifyEmail`);
      assert.equal(body.findEmail, key === 'ICYPEAS_API_KEY');
    }

    const partialVerifalia = createProviderToolsHandler({
      env: { VERIFALIA_USERNAME: 'user', VERIFALIA_PASSWORD: '   ' },
    });
    assert.equal(
      ((await (await partialVerifalia(new Request('http://x'))).json()) as Record<string, boolean>).verifyEmail,
      false,
    );
    const verifalia = createProviderToolsHandler({
      env: { VERIFALIA_USERNAME: 'user', VERIFALIA_PASSWORD: 'pass' },
    });
    assert.equal(
      ((await (await verifalia(new Request('http://x'))).json()) as Record<string, boolean>).verifyEmail,
      true,
    );

    const disabledVerify = createProviderToolsHandler({
      env: { ICYPEAS_API_KEY: 'key', VERIFY_EMAIL_ENABLED: 'false' },
    });
    const body = (await (await disabledVerify(new Request('http://x'))).json()) as Record<string, boolean>;
    assert.deepEqual(body, {
      findPeople: true,
      findEmail: true,
      findPhone: true,
      verifyEmail: false,
    });
  });

  it('ignores whitespace-only keys', async () => {
    const handler = createProviderToolsHandler({ env: { ICYPEAS_API_KEY: '   ' } });
    const response = await handler(new Request('http://x'));
    assert.deepEqual(await response.json(), {
      findPeople: false,
      findEmail: false,
      findPhone: false,
      verifyEmail: false,
    });
  });

  it('is wired into GET/OPTIONS Next route with boolean-only response and CORS', async () => {
    const keysToPatch = [
      'FIND_PEOPLE_ENABLED',
      'FIND_EMAIL_ENABLED',
      'FIND_PHONE_ENABLED',
      'VERIFY_EMAIL_ENABLED',
      'ICYPEAS_API_KEY',
      'QUICK_EMAIL_VERIFICATION_KEY',
      'BILLION_VERIFIER_KEY',
      'MILLION_VERIFIER_KEY',
      'VERIFALIA_USERNAME',
      'VERIFALIA_PASSWORD',
      'ZEROBOUNCE_KEY',
      'EMAILABLE_KEY',
      'HUNTER_KEY',
      'REOON_API_KEY',
    ];
    const saved = new Map<string, string | undefined>();
    for (const key of keysToPatch) {
      saved.set(key, process.env[key]);
      delete process.env[key];
    }
    try {
      process.env.ICYPEAS_API_KEY = 'route-secret-key';
      process.env.FIND_EMAIL_ENABLED = 'false';
      const response = await providerToolsRoute.GET();
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.deepEqual(body, {
        findPeople: true,
        findEmail: false,
        findPhone: true,
        verifyEmail: true,
      });
      assert.equal(JSON.stringify(body).includes('route-secret-key'), false);
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
      assert.equal(response.headers.get('Access-Control-Allow-Methods'), 'GET, OPTIONS');
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }

    assert.equal(providerToolsRoute.runtime, 'nodejs');
    const options = await providerToolsRoute.OPTIONS();
    assert.equal(options.status, 200);
    assert.equal(options.headers.get('Access-Control-Allow-Origin'), '*');
    assert.equal(options.headers.get('Access-Control-Allow-Methods'), 'GET, OPTIONS');
  });
});

interface RecordedRequest {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

function recorded(url: RequestInfo | URL, init?: RequestInit): RecordedRequest {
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
  return { url: String(url), headers, body };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const mxRecords = [{ exchange: 'mx.acme.com', priority: 1 }];

describe('validate-email route handler (Icypeas last integration)', () => {
  it('calls Reoon first and cascades to Icypeas verification last when Reoon fails', async () => {
    const requests: RecordedRequest[] = [];
    const sleeps: number[] = [];
    const fakeFetch = async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const req = recorded(url, init);
      requests.push(req);
      if (req.url.includes('emailverifier.reoon.com')) {
        return json({}, 500);
      }
      if (req.url.endsWith('/email-verification')) {
        return json({ success: true, item: { _id: 'verify-1', status: 'NONE' } });
      }
      if (req.url.endsWith('/bulk-single-searchs/read')) {
        return json({
          success: true,
          items: [
            {
              status: 'DEBITED',
              results: {
                emails: [{ email: 'ada@acme.com', certainty: 'ultra_sure', mxProvider: 'google' }],
              },
            },
          ],
        });
      }
      throw new Error(`unexpected url ${req.url}`);
    };

    const handler = createValidateEmailHandler({
      env: {
        VERIFY_EMAIL_ENABLED: 'true',
        REOON_API_KEY: 'reoon-key',
        ICYPEAS_API_KEY: 'icypeas-key',
      },
      resolveMx: async () => mxRecords,
      fetch: fakeFetch as unknown as typeof fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0.5,
    });

    const { response, json: body } = await postJson<ValidateEmailResponse>(handler, {
      email: 'ADA@acme.com',
    });

    assert.equal(response.status, 200);
    assert.deepEqual(body, {
      email: 'ada@acme.com',
      status: 'valid',
      service: 'icypeas',
      reason: 'ultra_sure',
      error: null,
    });
    assert.equal(requests.length, 3);
    assert.match(requests[0].url, /emailverifier\.reoon\.com/);
    assert.match(requests[1].url, /\/email-verification$/);
    assert.deepEqual(requests[1].body, { email: 'ada@acme.com' });
    assert.equal(requests[1].headers.authorization, 'icypeas-key');
    assert.match(requests[2].url, /\/bulk-single-searchs\/read$/);
    assert.deepEqual(requests[2].body, { id: 'verify-1' });
    assert.deepEqual(sleeps, [2500]);
    assert.equal(JSON.stringify(body).includes('icypeas-key'), false);
    expectCors(response);
  });

  it('stops at Reoon when it returns a definitive result and never calls Icypeas', async () => {
    const urls: string[] = [];
    const fakeFetch = async (url: RequestInfo | URL): Promise<Response> => {
      urls.push(String(url));
      return json({ status: 'valid', email: 'ada@acme.com' });
    };
    const handler = createValidateEmailHandler({
      env: { REOON_API_KEY: 'reoon-key', ICYPEAS_API_KEY: 'icypeas-key' },
      resolveMx: async () => mxRecords,
      fetch: fakeFetch as unknown as typeof fetch,
      sleep: async () => undefined,
      random: () => 0,
    });

    const { response, json: body } = await postJson<ValidateEmailResponse>(handler, {
      email: 'ada@acme.com',
    });

    assert.equal(response.status, 200);
    assert.equal(body.status, 'valid');
    assert.equal(body.service, 'reoon');
    assert.equal(body.reason, 'accepted_email');
    assert.equal(urls.length, 1);
    assert.equal(urls.some((url) => url.includes('icypeas.com')), false);
  });

  it('uses Icypeas when it is the only configured verification provider', async () => {
    const verifyCalls: string[] = [];
    const icypeasClient: IcypeasClient = {
      verifyEmail: async (email) => {
        verifyCalls.push(email);
        return { status: 'catch_all', reason: 'catch_all_domain' };
      },
      findEmail: async () => {
        throw new Error('unused');
      },
      findPhone: async () => {
        throw new Error('unused');
      },
      findPeople: async () => {
        throw new Error('unused');
      },
    };
    const handler = createValidateEmailHandler({
      env: { ICYPEAS_API_KEY: 'icypeas-key' },
      resolveMx: async () => mxRecords,
      sleep: async () => undefined,
      icypeasClient,
    });

    const { response, json: body } = await postJson<ValidateEmailResponse>(handler, {
      email: 'ada@acme.com',
    });

    assert.equal(response.status, 200);
    assert.deepEqual(body, {
      email: 'ada@acme.com',
      status: 'catch_all',
      service: 'icypeas',
      reason: 'catch_all_domain',
      error: null,
    });
    assert.deepEqual(verifyCalls, ['ada@acme.com']);
  });

  it('returns 503 route_disabled when VERIFY_EMAIL_ENABLED is false and skips DNS/providers', async () => {
    let mxCalls = 0;
    const handler = createValidateEmailHandler({
      env: { VERIFY_EMAIL_ENABLED: '0', ICYPEAS_API_KEY: 'icypeas-key' },
      resolveMx: async () => {
        mxCalls += 1;
        return mxRecords;
      },
      fetch: (async () => {
        throw new Error('fetch should not be called');
      }) as unknown as typeof fetch,
      sleep: async () => undefined,
    });

    const { response, json: body } = await postJson<ValidateEmailResponse>(handler, {
      email: 'ada@acme.com',
    });

    assert.equal(response.status, 503);
    assert.deepEqual(body, {
      email: 'ada@acme.com',
      status: 'service_error',
      service: 'none',
      reason: 'route_disabled',
      error: (body as ValidateEmailResponse).error,
    });
    assert.equal(typeof body.error, 'string');
    assert.equal(mxCalls, 0);
    expectCors(response);
  });

  it('keeps the existing HTTP 200 no_services_configured behavior when no verifier keys exist', async () => {
    const handler = createValidateEmailHandler({
      env: {},
      resolveMx: async () => mxRecords,
      fetch: (async () => {
        throw new Error('fetch should not be called');
      }) as unknown as typeof fetch,
    } as Parameters<typeof createValidateEmailHandler>[0]);

    const { response, json: body } = await postJson<ValidateEmailResponse>(handler, {
      email: 'ada@acme.com',
    });

    assert.equal(response.status, 200);
    assert.equal(body.email, 'ada@acme.com');
    assert.equal(body.status, 'service_error');
    assert.equal(body.service, 'none');
    assert.equal(body.reason, 'no_services_configured');
    assert.equal(typeof body.error, 'string');
  });

  it('preserves existing input validation and DNS MX pre-filter responses', async () => {
    let fetchCalls = 0;
    const baseDeps = {
      env: { ICYPEAS_API_KEY: 'key' },
      resolveMx: async () => mxRecords,
      fetch: (async () => {
        fetchCalls += 1;
        return json({});
      }) as unknown as typeof fetch,
    };

    const missing = createValidateEmailHandler(baseDeps);
    const missingResult = await postJson<ValidateEmailResponse>(missing, {});
    assert.equal(missingResult.response.status, 400);
    assert.equal(missingResult.json.status, 'invalid');
    assert.equal(missingResult.json.service, 'syntax');
    assert.equal(missingResult.json.reason, 'missing_email');

    const malformed = createValidateEmailHandler(baseDeps);
    const malformedResult = await postJson<ValidateEmailResponse>(malformed, { email: 'nope' });
    assert.equal(malformedResult.response.status, 200);
    assert.equal(malformedResult.json.status, 'invalid');
    assert.equal(malformedResult.json.reason, 'invalid_format');

    const noMx = createValidateEmailHandler({
      ...baseDeps,
      resolveMx: async () => {
        throw new Error('NXDOMAIN');
      },
    });
    const noMxResult = await postJson<ValidateEmailResponse>(noMx, { email: 'ada@acme.com' });
    assert.equal(noMxResult.response.status, 200);
    assert.deepEqual(noMxResult.json, {
      email: 'ada@acme.com',
      status: 'invalid',
      service: 'dns',
      reason: 'no_mx_records',
      error: null,
    });
    assert.equal(fetchCalls, 0);
  });

  it('returns 200 all_failed service_error and redacts the key when every provider fails', async () => {
    const icypeasClient: IcypeasClient = {
      verifyEmail: async () => {
        throw new Error('provider crashed with key super-secret-verify-key');
      },
      findEmail: async () => {
        throw new Error('unused');
      },
      findPhone: async () => {
        throw new Error('unused');
      },
      findPeople: async () => {
        throw new Error('unused');
      },
    };
    const handler = createValidateEmailHandler({
      env: { ICYPEAS_API_KEY: 'super-secret-verify-key' },
      resolveMx: async () => mxRecords,
      sleep: async () => undefined,
      icypeasClient,
    });

    const { response, json: body } = await postJson<ValidateEmailResponse>(handler, {
      email: 'ada@acme.com',
    });

    assert.equal(response.status, 200);
    assert.equal(body.status, 'service_error');
    assert.equal(body.service, 'all_failed');
    assert.equal(body.reason, 'all_services_failed');
    assert.equal(body.email, 'ada@acme.com');
    assert.match(body.error ?? '', /provider crashed/);
    assert.equal((body.error ?? '').includes('super-secret-verify-key'), false);
  });

  it('is wired into a thin Next route module with CORS and config', async () => {
    assert.equal(validateEmailRoute.runtime, 'nodejs');
    assert.equal(validateEmailRoute.maxDuration, 60);
    assert.equal(typeof validateEmailRoute.POST, 'function');
    assert.equal(typeof validateEmailRoute.OPTIONS, 'function');
    const options = await validateEmailRoute.OPTIONS();
    assert.equal(options.status, 200);
    assert.equal(options.headers.get('Access-Control-Allow-Origin'), '*');
    assert.equal(options.headers.get('Access-Control-Allow-Methods'), 'GET, POST, OPTIONS');
  });
});
