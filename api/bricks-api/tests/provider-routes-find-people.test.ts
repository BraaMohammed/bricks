import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createFindPeopleHandler } from '../lib/provider-tools/handlers/find-people';
import type {
  FindPeopleInput,
  FindPeopleOutcome,
} from '../lib/provider-tools/types';

import * as findPeopleRoute from '../app/api/find-people/route';
import {
  expectCors,
  fakeProvider,
  normalizedLead,
  postJson,
  postRaw,
} from './provider-test-helpers';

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
