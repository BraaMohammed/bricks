import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createFindEmailHandler } from '../lib/provider-tools/handlers/find-email';
import { createIcypeasFindEmailProvider } from '../lib/provider-tools/icypeas-providers';
import { getDefaultRouteProviders } from '../lib/provider-tools/registry';
import { createTombaFindEmailProvider } from '../lib/provider-tools/tomba-providers';
import type {
  FindEmailInput,
  FindEmailOutcome,
} from '../lib/provider-tools/types';

import * as findEmailRoute from '../app/api/find-email/route';
import {
  expectCors,
  fakeProvider,
  json,
  postJson,
  postRaw,
  scriptedFetch,
} from './provider-test-helpers';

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

  it('uses Tomba standalone and cascades from Icypeas through the route handler', async () => {
    const standaloneFetch = scriptedFetch([
      () => json({ data: { email: 'ada@acme.com', verification: { status: 'valid' } } }),
    ]);
    const standalone = createFindEmailHandler({
      env: { TOMBA_API_KEY: 'tomba-key', TOMBA_SECRET_KEY: 'tomba-secret' },
      providers: getDefaultRouteProviders('find-email', {
        tomba: { clientDeps: { fetch: standaloneFetch.fetchFn } },
      }),
    });
    const standaloneResult = await postJson(standalone, {
      firstname: 'Ada',
      domainOrCompany: 'acme.com',
    });
    assert.equal(standaloneResult.response.status, 200);
    assert.deepEqual(standaloneResult.json, {
      emails: [{ email: 'ada@acme.com', status: 'verified', certainty: 'valid' }],
      status: 'found',
      service: 'tomba',
      reason: 'found',
      error: null,
    });
    assert.equal(standaloneFetch.requests.length, 1);
    assert.equal(standaloneFetch.requests[0].headers['x-tomba-key'], 'tomba-key');
    assert.equal(standaloneFetch.requests[0].headers['x-tomba-secret'], 'tomba-secret');
    assert.equal(JSON.stringify(standaloneResult.json).includes('tomba-secret'), false);

    const cascadeFetch = scriptedFetch([
      (request) => {
        if (request.url.includes('icypeas.com')) return json({}, 500);
        if (request.url.includes('/email-finder')) {
          return json({ data: { email: 'ada@tomba.com', verification: { status: 'accept_all' } } });
        }
        throw new Error(`unexpected url ${request.url}`);
      },
    ]);
    const cascade = createFindEmailHandler({
      env: {
        ICYPEAS_API_KEY: 'icypeas-key',
        TOMBA_API_KEY: 'tomba-key',
        TOMBA_SECRET_KEY: 'tomba-secret',
      },
      providers: [
        createIcypeasFindEmailProvider({
          clientDeps: { fetch: cascadeFetch.fetchFn, sleep: async () => undefined },
        }),
        createTombaFindEmailProvider({
          clientDeps: { fetch: cascadeFetch.fetchFn },
        }),
      ],
    });
    const cascadeResult = await postJson(cascade, {
      firstname: 'Ada',
      domainOrCompany: 'acme.com',
    });
    assert.equal(cascadeResult.response.status, 200);
    assert.deepEqual(cascadeResult.json, {
      emails: [{ email: 'ada@tomba.com', status: 'catch_all', certainty: 'accept_all' }],
      status: 'found',
      service: 'tomba',
      reason: 'found',
      error: null,
    });
    assert.equal(cascadeFetch.requests.length, 2);
    assert.equal(JSON.stringify(cascadeResult.json).includes('icypeas-key'), false);
    assert.equal(JSON.stringify(cascadeResult.json).includes('tomba-key'), false);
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
