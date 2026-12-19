import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createFindPhoneHandler } from '../lib/provider-tools/handlers/find-phone';
import type {
  FindPhoneInput,
  FindPhoneOutcome,
} from '../lib/provider-tools/types';

import * as findPhoneRoute from '../app/api/find-phone/route';
import {
  expectCors,
  fakeProvider,
  postJson,
  postRaw,
} from './provider-test-helpers';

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
