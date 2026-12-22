import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  createIcypeasFindEmailProvider,
  createIcypeasFindPhoneProvider,
} from '../lib/provider-tools/icypeas-providers';
import {
  getDefaultRouteProviders,
  getProviderToolAvailability,
} from '../lib/provider-tools/registry';
import {
  createTombaFindEmailProvider,
  createTombaFindPhoneProvider,
  createTombaVerifyEmailProvider,
  isTombaConfigured,
  TOMBA_PROVIDER_NAME,
  type TombaProviderDeps,
} from '../lib/provider-tools/tomba-providers';
import { createVerificationProviders } from '../lib/provider-tools/verification-providers';
import { runProviderWaterfall } from '../lib/provider-tools/waterfall';
import { json, scriptedFetch } from './provider-test-helpers';

const TEST_KEY = 'tomba-test-key-12345';
const TEST_SECRET = 'tomba-test-secret-67890';

function assertNoSecrets(message: string) {
  assert.equal(message.includes(TEST_KEY), false);
  assert.equal(message.includes(TEST_SECRET), false);
}

describe('Tomba provider wrappers', () => {
  it('requires both trimmed TOMBA_API_KEY and TOMBA_SECRET_KEY', () => {
    assert.equal(isTombaConfigured({}), false);
    assert.equal(isTombaConfigured({ TOMBA_API_KEY: ' key ' }), false);
    assert.equal(isTombaConfigured({ TOMBA_SECRET_KEY: ' secret ' }), false);
    assert.equal(isTombaConfigured({ TOMBA_API_KEY: '   ', TOMBA_SECRET_KEY: 'secret' }), false);
    assert.equal(isTombaConfigured({ TOMBA_API_KEY: 'key', TOMBA_SECRET_KEY: '   ' }), false);
    assert.equal(
      isTombaConfigured({ TOMBA_API_KEY: '  key  ', TOMBA_SECRET_KEY: '  secret  ' }),
      true,
    );
  });

  it('exposes the tomba provider name for all wrappers', () => {
    assert.equal(TOMBA_PROVIDER_NAME, 'tomba');
    assert.equal(createTombaVerifyEmailProvider().name, 'tomba');
    assert.equal(createTombaFindEmailProvider().name, 'tomba');
    assert.equal(createTombaFindPhoneProvider().name, 'tomba');
  });

  it('uses trimmed credentials at run time and returns not_found for empty phone data', async () => {
    const { fetchFn, requests } = scriptedFetch([() => json({ data: [] })]);
    const phone = createTombaFindPhoneProvider({ clientDeps: { fetch: fetchFn } });
    const result = await phone.run(
      { email: 'ada@acme.com' },
      { TOMBA_API_KEY: '  trimmed-key  ', TOMBA_SECRET_KEY: '  trimmed-secret  ' },
    );
    assert.deepEqual(result, { phones: [], status: 'not_found', reason: 'not_found' });
    assert.equal(requests[0].headers['x-tomba-key'], 'trimmed-key');
    assert.equal(requests[0].headers['x-tomba-secret'], 'trimmed-secret');
  });

  it('runs verify and find-email wrappers through the HTTP boundary', async () => {
    const { fetchFn, requests } = scriptedFetch([
      () => json({ data: { email: { status: 'valid' } } }),
      () => json({ data: { email: 'ada@acme.com', verification: { status: 'accept_all' } } }),
    ]);
    const deps: TombaProviderDeps = { clientDeps: { fetch: fetchFn } };
    const env = { TOMBA_API_KEY: TEST_KEY, TOMBA_SECRET_KEY: TEST_SECRET };
    const verify = createTombaVerifyEmailProvider(deps);
    const email = createTombaFindEmailProvider(deps);

    assert.deepEqual(await verify.run('ada@acme.com', env), {
      email: 'ada@acme.com',
      status: 'valid',
      service: 'tomba',
      reason: 'valid',
      error: null,
    });
    assert.deepEqual(
      await email.run({ firstname: 'Ada', domainOrCompany: 'acme.com' }, env),
      {
        emails: [{ email: 'ada@acme.com', status: 'catch_all', certainty: 'accept_all' }],
        status: 'found',
        reason: 'found',
      },
    );
    assert.equal(requests.length, 2);
  });

  it('sanitizes wrapper errors redacting both secrets and bounding length', async () => {
    const leakyFetch = (async () => {
      throw new Error(`boom ${TEST_KEY} ${TEST_SECRET} ${'x'.repeat(2000)}`);
    }) as unknown as typeof fetch;
    const verify = createTombaVerifyEmailProvider({ clientDeps: { fetch: leakyFetch } });
    await assert.rejects(
      () =>
        verify.run('ada@acme.com', {
          TOMBA_API_KEY: TEST_KEY,
          TOMBA_SECRET_KEY: TEST_SECRET,
        }),
      (error: Error) => {
        assert.match(error.message, /boom/);
        assertNoSecrets(error.message);
        assert.ok(error.message.length <= 500);
        return true;
      },
    );
  });

  it('throws a clear error when run with partial credentials', async () => {
    const verify = createTombaVerifyEmailProvider();
    await assert.rejects(
      () => verify.run('ada@acme.com', { TOMBA_API_KEY: TEST_KEY }),
      /TOMBA_API_KEY and TOMBA_SECRET_KEY/,
    );
  });
});

describe('Tomba registry wiring and fallback', () => {
  it('appends Tomba after Icypeas for find-email, find-phone, and verify-email and leaves find-people unchanged', () => {
    assert.deepEqual(
      getDefaultRouteProviders('find-email').map((provider) => provider.name),
      ['icypeas', 'tomba'],
    );
    assert.deepEqual(
      getDefaultRouteProviders('find-phone').map((provider) => provider.name),
      ['icypeas', 'tomba'],
    );
    assert.deepEqual(
      getDefaultRouteProviders('find-people').map((provider) => provider.name),
      ['icypeas'],
    );
    const verificationNames = getDefaultRouteProviders('verify-email').map(
      (provider) => provider.name,
    );
    assert.deepEqual(verificationNames.slice(-2), ['icypeas', 'tomba']);
    assert.deepEqual(
      createVerificationProviders().map((provider) => provider.name).slice(-2),
      ['icypeas', 'tomba'],
    );
  });

  it('reports Tomba-only capabilities with findPeople unavailable', () => {
    assert.deepEqual(
      getProviderToolAvailability({ TOMBA_API_KEY: 'key', TOMBA_SECRET_KEY: 'secret' }),
      {
        findPeople: false,
        findEmail: true,
        findPhone: true,
        verifyEmail: true,
      },
    );
    for (const env of [
      { TOMBA_API_KEY: 'key' },
      { TOMBA_SECRET_KEY: 'secret' },
      { TOMBA_API_KEY: 'key', TOMBA_SECRET_KEY: '   ' },
    ]) {
      assert.deepEqual(getProviderToolAvailability(env), {
        findPeople: false,
        findEmail: false,
        findPhone: false,
        verifyEmail: false,
      });
    }
  });

  it('runs Tomba through HTTP when Icypeas is unconfigured for all three routes', async () => {
    const { fetchFn, requests } = scriptedFetch([
      (request) => {
        const path = new URL(request.url).pathname;
        if (path.endsWith('/email-finder')) {
          return json({ data: { email: 'ada@acme.com', verification: { status: 'valid' } } });
        }
        if (path.endsWith('/phone-finder')) {
          return json({ data: [{ valid: true, e164_format: '+15551234567' }] });
        }
        if (path.endsWith('/email-verifier')) {
          return json({ data: { email: { status: 'valid' } } });
        }
        throw new Error(`unexpected url ${request.url}`);
      },
    ]);
    const env = { TOMBA_API_KEY: TEST_KEY, TOMBA_SECRET_KEY: TEST_SECRET };

    const emailOutcome = await runProviderWaterfall(
      getDefaultRouteProviders('find-email', { tomba: { clientDeps: { fetch: fetchFn } } }),
      { firstname: 'Ada', lastname: 'Lovelace', domainOrCompany: 'acme.com' },
      env,
    );
    assert.deepEqual(emailOutcome, {
      kind: 'result',
      service: 'tomba',
      result: {
        emails: [{ email: 'ada@acme.com', status: 'verified', certainty: 'valid' }],
        status: 'found',
        reason: 'found',
      },
    });

    const phoneOutcome = await runProviderWaterfall(
      getDefaultRouteProviders('find-phone', { tomba: { clientDeps: { fetch: fetchFn } } }),
      { email: 'ada@acme.com' },
      env,
    );
    assert.deepEqual(phoneOutcome, {
      kind: 'result',
      service: 'tomba',
      result: { phones: ['+15551234567'], status: 'found', reason: 'found' },
    });

    const verifyOutcome = await runProviderWaterfall(
      getDefaultRouteProviders('verify-email', { verification: { fetch: fetchFn } }),
      'ada@acme.com',
      env,
    );
    assert.deepEqual(verifyOutcome, {
      kind: 'result',
      service: 'tomba',
      result: {
        email: 'ada@acme.com',
        status: 'valid',
        service: 'tomba',
        reason: 'valid',
        error: null,
      },
    });
    assert.deepEqual(
      requests.map((request) => new URL(request.url).pathname),
      ['/v1/email-finder', '/v1/phone-finder', '/v1/email-verifier'],
    );
  });

  it('cascades from Icypeas failures to Tomba through HTTP', async () => {
    const env = {
      ICYPEAS_API_KEY: 'icypeas-key',
      TOMBA_API_KEY: TEST_KEY,
      TOMBA_SECRET_KEY: TEST_SECRET,
    };

    const emailFetch = scriptedFetch([
      (request) => {
        if (request.url.includes('icypeas.com')) return json({}, 500);
        if (request.url.includes('/email-finder')) {
          return json({ data: { email: 'ada@tomba.com', verification: { status: 'valid' } } });
        }
        throw new Error(`unexpected url ${request.url}`);
      },
    ]);
    const emailOutcome = await runProviderWaterfall(
      [
        createIcypeasFindEmailProvider({
          clientDeps: { fetch: emailFetch.fetchFn, sleep: async () => undefined },
        }),
        createTombaFindEmailProvider({ clientDeps: { fetch: emailFetch.fetchFn } }),
      ],
      { firstname: 'Ada', lastname: 'Lovelace', domainOrCompany: 'acme.com' },
      env,
    );
    assert.deepEqual(emailOutcome, {
      kind: 'result',
      service: 'tomba',
      result: {
        emails: [{ email: 'ada@tomba.com', status: 'verified', certainty: 'valid' }],
        status: 'found',
        reason: 'found',
      },
    });
    assert.equal(emailFetch.requests.length, 2);

    const phoneFetch = scriptedFetch([
      (request) => {
        if (request.url.includes('icypeas.com')) return json({}, 500);
        if (request.url.includes('/phone-finder')) {
          return json({ data: [{ valid: true, e164_format: '+15557654321' }] });
        }
        throw new Error(`unexpected url ${request.url}`);
      },
    ]);
    const phoneOutcome = await runProviderWaterfall(
      [
        createIcypeasFindPhoneProvider({
          clientDeps: { fetch: phoneFetch.fetchFn, sleep: async () => undefined },
        }),
        createTombaFindPhoneProvider({ clientDeps: { fetch: phoneFetch.fetchFn } }),
      ],
      { email: 'ada@acme.com' },
      env,
    );
    assert.deepEqual(phoneOutcome, {
      kind: 'result',
      service: 'tomba',
      result: { phones: ['+15557654321'], status: 'found', reason: 'found' },
    });
    assert.equal(phoneFetch.requests.length, 2);
  });

  it('stops on Icypeas not_found without calling Tomba', async () => {
    const env = {
      ICYPEAS_API_KEY: 'icypeas-key',
      TOMBA_API_KEY: TEST_KEY,
      TOMBA_SECRET_KEY: TEST_SECRET,
    };

    const emailFetch = scriptedFetch([
      (request) => {
        if (request.url.endsWith('/email-search')) {
          return json({ success: true, item: { _id: 'search-1', status: 'NONE' } });
        }
        if (request.url.endsWith('/bulk-single-searchs/read')) {
          return json({ success: true, items: [{ status: 'NOT_FOUND' }] });
        }
        throw new Error(`Tomba should not be called: ${request.url}`);
      },
    ]);
    const emailOutcome = await runProviderWaterfall(
      [
        createIcypeasFindEmailProvider({
          clientDeps: { fetch: emailFetch.fetchFn, sleep: async () => undefined },
        }),
        createTombaFindEmailProvider({ clientDeps: { fetch: emailFetch.fetchFn } }),
      ],
      { firstname: 'Ada', lastname: 'Lovelace', domainOrCompany: 'acme.com' },
      env,
    );
    assert.deepEqual(emailOutcome, {
      kind: 'result',
      service: 'icypeas',
      result: { emails: [], status: 'not_found', reason: 'not_found' },
    });
    assert.equal(emailFetch.requests.length, 2);
    assert.equal(emailFetch.requests.some((request) => request.url.includes('tomba.io')), false);

    const phoneFetch = scriptedFetch([
      (request) => {
        if (request.url.endsWith('/sync/phone-search')) {
          return json({ success: true, status: 'NOT_FOUND', phones: [] });
        }
        throw new Error(`unexpected url ${request.url}`);
      },
    ]);
    const phoneOutcome = await runProviderWaterfall(
      [
        createIcypeasFindPhoneProvider({
          clientDeps: { fetch: phoneFetch.fetchFn, sleep: async () => undefined },
        }),
        createTombaFindPhoneProvider({ clientDeps: { fetch: phoneFetch.fetchFn } }),
      ],
      { email: 'ada@acme.com' },
      env,
    );
    assert.deepEqual(phoneOutcome, {
      kind: 'result',
      service: 'icypeas',
      result: { phones: [], status: 'not_found', reason: 'not_found' },
    });
    assert.equal(phoneFetch.requests.length, 1);
  });
});
