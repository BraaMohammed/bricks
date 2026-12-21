import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createProviderToolsHandler } from '../lib/provider-tools/handlers/provider-tools';

import * as providerToolsRoute from '../app/api/provider-tools/route';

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

  it('reports Tomba-only capabilities with findPeople unavailable', async () => {
    const handler = createProviderToolsHandler({
      env: { TOMBA_API_KEY: 'tomba-key', TOMBA_SECRET_KEY: 'tomba-secret' },
    });
    const response = await handler(new Request('http://localhost/api/provider-tools'));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body, {
      findPeople: false,
      findEmail: true,
      findPhone: true,
      verifyEmail: true,
    });
    assert.equal(JSON.stringify(body).includes('tomba-key'), false);
    assert.equal(JSON.stringify(body).includes('tomba-secret'), false);
  });

  it('keeps all capabilities false when Tomba credentials are partial or whitespace', async () => {
    for (const env of [
      { TOMBA_API_KEY: 'tomba-key' },
      { TOMBA_SECRET_KEY: 'tomba-secret' },
      { TOMBA_API_KEY: '   ', TOMBA_SECRET_KEY: 'tomba-secret' },
      { TOMBA_API_KEY: 'tomba-key', TOMBA_SECRET_KEY: '  ' },
    ]) {
      const handler = createProviderToolsHandler({ env });
      const response = await handler(new Request('http://localhost/api/provider-tools'));
      assert.deepEqual(await response.json(), {
        findPeople: false,
        findEmail: false,
        findPhone: false,
        verifyEmail: false,
      });
    }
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
      'TOMBA_API_KEY',
      'TOMBA_SECRET_KEY',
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
