import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createValidateEmailHandler } from '../lib/provider-tools/handlers/validate-email';
import type { ValidateEmailResponse } from '../lib/provider-tools/types';
import type { IcypeasClient } from '../lib/provider-tools/icypeas-client';

import * as validateEmailRoute from '../app/api/validate-email/route';
import {
  expectCors,
  json,
  mxRecords,
  postJson,
  recorded,
  type RecordedRequest,
} from './provider-test-helpers';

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

  it('cascades from an Icypeas failure to Tomba verification last when Tomba is configured', async () => {
    const requests: RecordedRequest[] = [];
    const fakeFetch = async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const req = recorded(url, init);
      requests.push(req);
      if (req.url.endsWith('/email-verification')) {
        return json({ success: false, message: 'upstream failure' }, 500);
      }
      if (req.url.startsWith('https://api.tomba.io/v1/email-verifier')) {
        return json({ data: { email: { status: 'valid' } } });
      }
      throw new Error(`unexpected url ${req.url}`);
    };
    const handler = createValidateEmailHandler({
      env: {
        VERIFY_EMAIL_ENABLED: 'true',
        ICYPEAS_API_KEY: 'icypeas-key',
        TOMBA_API_KEY: 'tomba-key',
        TOMBA_SECRET_KEY: 'tomba-secret',
      },
      resolveMx: async () => mxRecords,
      fetch: fakeFetch as unknown as typeof fetch,
      sleep: async () => undefined,
      random: () => 0.5,
    });

    const { response, json: body } = await postJson<ValidateEmailResponse>(handler, {
      email: 'ADA@acme.com',
    });

    assert.equal(response.status, 200);
    assert.deepEqual(body, {
      email: 'ada@acme.com',
      status: 'valid',
      service: 'tomba',
      reason: 'valid',
      error: null,
    });
    assert.equal(requests.length, 2);
    assert.match(requests[0].url, /\/email-verification$/);
    assert.equal(requests[0].headers.authorization, 'icypeas-key');
    const tombaUrl = new URL(requests[1].url);
    assert.equal(tombaUrl.origin + tombaUrl.pathname, 'https://api.tomba.io/v1/email-verifier');
    assert.equal(tombaUrl.searchParams.get('email'), 'ada@acme.com');
    assert.equal(requests[1].headers['x-tomba-key'], 'tomba-key');
    assert.equal(requests[1].headers['x-tomba-secret'], 'tomba-secret');
    assert.equal(JSON.stringify(body).includes('icypeas-key'), false);
    assert.equal(JSON.stringify(body).includes('tomba-key'), false);
    assert.equal(JSON.stringify(body).includes('tomba-secret'), false);
    expectCors(response);
  });

  it('uses Tomba when it is the only configured verification provider', async () => {
    const requests: RecordedRequest[] = [];
    const fakeFetch = async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const req = recorded(url, init);
      requests.push(req);
      if (req.url.startsWith('https://api.tomba.io/v1/email-verifier')) {
        return json({ data: { email: { status: 'accept_all' } } });
      }
      throw new Error(`unexpected url ${req.url}`);
    };
    const handler = createValidateEmailHandler({
      env: { TOMBA_API_KEY: 'tomba-key', TOMBA_SECRET_KEY: 'tomba-secret' },
      resolveMx: async () => mxRecords,
      fetch: fakeFetch as unknown as typeof fetch,
      sleep: async () => undefined,
    });

    const { response, json: body } = await postJson<ValidateEmailResponse>(handler, {
      email: 'ada@acme.com',
    });

    assert.equal(response.status, 200);
    assert.deepEqual(body, {
      email: 'ada@acme.com',
      status: 'catch_all',
      service: 'tomba',
      reason: 'catch_all_domain',
      error: null,
    });
    assert.equal(requests.length, 1);
    const url = new URL(requests[0].url);
    assert.equal(url.origin + url.pathname, 'https://api.tomba.io/v1/email-verifier');
    assert.equal(url.searchParams.get('email'), 'ada@acme.com');
    assert.equal(requests[0].headers['x-tomba-key'], 'tomba-key');
    assert.equal(requests[0].headers['x-tomba-secret'], 'tomba-secret');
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
