import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  createVerificationProviders,
} from '../lib/provider-tools/verification-providers';
import type {
  Env,
  RouteProvider,
  ValidateEmailResponse,
} from '../lib/provider-tools/types';
import { runProviderWaterfall } from '../lib/provider-tools/waterfall';

const EMAIL = 'ada@acme.com';

const PROVIDER_ENV: Record<string, Env> = {
  quickemailverification: { QUICK_EMAIL_VERIFICATION_KEY: 'quick-key' },
  billionverify: { BILLION_VERIFIER_KEY: 'billion-key' },
  millionverifier: { MILLION_VERIFIER_KEY: 'million-key' },
  verifalia: { VERIFALIA_USERNAME: 'verifalia-user', VERIFALIA_PASSWORD: 'verifalia-pass' },
  zerobounce: { ZEROBOUNCE_KEY: 'zero-key' },
  emailable: { EMAILABLE_KEY: 'emailable-key' },
  hunter: { HUNTER_KEY: 'hunter-key' },
};

interface RecordedFetch {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function scriptedFetch(responder: (request: RecordedFetch) => Response): {
  fetchFn: typeof fetch;
  requests: RecordedFetch[];
} {
  const requests: RecordedFetch[] = [];
  const fetchFn = async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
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
    const request: RecordedFetch = {
      url: String(url),
      method: init?.method ?? 'GET',
      headers,
      body,
    };
    requests.push(request);
    return responder(request);
  };
  return { fetchFn: fetchFn as unknown as typeof fetch, requests };
}

function providerByName(
  name: string,
  fetchFn: typeof fetch,
): RouteProvider<string, ValidateEmailResponse> {
  const provider = createVerificationProviders({ fetch: fetchFn })
    .find((candidate) => candidate.name === name);
  assert.ok(provider, `expected verification provider ${name}`);
  return provider;
}

async function runWithResponse(
  name: string,
  body: unknown,
  status = 200,
): Promise<ValidateEmailResponse> {
  const { fetchFn } = scriptedFetch(() => json(body, status));
  return providerByName(name, fetchFn).run(EMAIL, PROVIDER_ENV[name]);
}

async function rejectWithResponse(
  name: string,
  body: unknown,
  pattern: RegExp,
  status = 200,
): Promise<void> {
  const { fetchFn } = scriptedFetch(() => json(body, status));
  await assert.rejects(
    () => providerByName(name, fetchFn).run(EMAIL, PROVIDER_ENV[name]),
    pattern,
  );
}

function validResponse(
  service: string,
  reason: string,
): ValidateEmailResponse {
  return { email: EMAIL, status: 'valid', service, reason, error: null };
}

function invalidResponse(
  service: string,
  reason: string,
): ValidateEmailResponse {
  return { email: EMAIL, status: 'invalid', service, reason, error: null };
}

function catchAllResponse(service: string): ValidateEmailResponse {
  return {
    email: EMAIL,
    status: 'catch_all',
    service,
    reason: 'catch_all_domain',
    error: null,
  };
}

describe('legacy verification providers characterization', () => {
  it('exposes the moved legacy providers with their configuration checks', () => {
    const { fetchFn } = scriptedFetch(() => json({}));
    const providers = createVerificationProviders({ fetch: fetchFn });
    const names = providers.map((provider) => provider.name);
    for (const name of Object.keys(PROVIDER_ENV)) {
      const provider = providers.find((candidate) => candidate.name === name);
      assert.ok(provider, `missing ${name}`);
      assert.equal(provider.isConfigured({}), false);
      assert.equal(provider.isConfigured(PROVIDER_ENV[name]), true);
    }
    assert.equal(
      providers.find((provider) => provider.name === 'verifalia')?.isConfigured({
        VERIFALIA_USERNAME: 'user',
        VERIFALIA_PASSWORD: '   ',
      }),
      false,
    );
    assert.ok(names.includes('reoon'));
    assert.ok(names.includes('icypeas'));
  });

  describe('QuickEmailVerification', () => {
    const name = 'quickemailverification';
    const service = 'quickemailverification';

    it('maps valid, accept-all, and invalid responses', async () => {
      const { fetchFn, requests } = scriptedFetch(() =>
        json({ success: true, result: 'valid', reason: 'mailbox_exists' }),
      );
      const result = await providerByName(name, fetchFn).run(EMAIL, PROVIDER_ENV[name]);
      assert.deepEqual(result, validResponse(service, 'mailbox_exists'));
      assert.match(requests[0].url, /api\.quickemailverification\.com\/v1\/verify/);
      assert.match(requests[0].url, /email=ada%40acme\.com/);

      assert.deepEqual(
        await runWithResponse(name, { success: true, result: 'valid' }),
        validResponse(service, 'accepted_email'),
      );
      assert.deepEqual(
        await runWithResponse(name, { success: true, result: 'valid', accept_all: true }),
        catchAllResponse(service),
      );
      assert.deepEqual(
        await runWithResponse(name, { success: true, result: 'invalid', reason: 'mailbox_not_found' }),
        invalidResponse(service, 'mailbox_not_found'),
      );
      assert.deepEqual(
        await runWithResponse(name, { success: true, result: 'invalid' }),
        invalidResponse(service, 'rejected_email'),
      );
    });

    it('cascades on unknown results and API or HTTP errors', async () => {
      await rejectWithResponse(
        name,
        { success: true, result: 'unknown', reason: 'timeout' },
        /QuickEmailVerification: unknown result \(timeout\)/,
      );
      await rejectWithResponse(
        name,
        { success: true, result: 'unknown' },
        /unknown result \(no reason\)/,
      );
      await rejectWithResponse(
        name,
        { success: false, message: 'quota exceeded' },
        /QuickEmailVerification API error: quota exceeded/,
      );
      await rejectWithResponse(name, {}, /QuickEmailVerification HTTP 500/, 500);
    });
  });

  describe('BillionVerify', () => {
    const name = 'billionverify';
    const service = 'billionverify';

    it('maps valid, catchall, role, disposable, and invalid responses', async () => {
      const { fetchFn, requests } = scriptedFetch(() =>
        json({ success: true, data: { status: 'valid', reason: 'mailbox_exists' } }),
      );
      const result = await providerByName(name, fetchFn).run(EMAIL, PROVIDER_ENV[name]);
      assert.deepEqual(result, validResponse(service, 'mailbox_exists'));
      assert.equal(requests[0].url, 'https://api.billionverify.com/v1/verify/single');
      assert.equal(requests[0].method, 'POST');
      assert.equal(requests[0].headers['bv-api-key'], 'billion-key');
      assert.deepEqual(requests[0].body, { email: EMAIL });

      assert.deepEqual(
        await runWithResponse(name, { success: true, data: { status: 'valid' } }),
        validResponse(service, 'accepted_email'),
      );
      assert.deepEqual(
        await runWithResponse(name, { success: true, data: { status: 'catchall' } }),
        catchAllResponse(service),
      );
      assert.deepEqual(
        await runWithResponse(name, { success: true, data: { status: 'unknown', is_catchall: true } }),
        catchAllResponse(service),
      );
      assert.deepEqual(
        await runWithResponse(name, { success: true, data: { status: 'role' } }),
        validResponse(service, 'role_address'),
      );
      assert.deepEqual(
        await runWithResponse(name, { success: true, data: { status: 'unknown', is_role: true } }),
        validResponse(service, 'role_address'),
      );
      assert.deepEqual(
        await runWithResponse(name, { success: true, data: { status: 'disposable' } }),
        invalidResponse(service, 'disposable_email'),
      );
      assert.deepEqual(
        await runWithResponse(name, { success: true, data: { status: 'unknown', is_disposable: true } }),
        invalidResponse(service, 'disposable_email'),
      );
      assert.deepEqual(
        await runWithResponse(name, { success: true, data: { status: 'invalid', reason: 'mailbox_not_found' } }),
        invalidResponse(service, 'mailbox_not_found'),
      );
      assert.deepEqual(
        await runWithResponse(name, { success: true, data: { status: 'invalid' } }),
        invalidResponse(service, 'rejected_email'),
      );
    });

    it('cascades on unknown results and API, rate-limit, or HTTP errors', async () => {
      await rejectWithResponse(
        name,
        { success: true, data: { status: 'unknown' } },
        /BillionVerify: uncertain result — status=unknown/,
      );
      await rejectWithResponse(
        name,
        { success: false, error: { message: 'boom' } },
        /BillionVerify API error: boom/,
      );
      await rejectWithResponse(name, {}, /rate limit exceeded \(429\)/, 429);
      await rejectWithResponse(name, {}, /BillionVerify HTTP 500/, 500);
    });
  });

  describe('MillionVerifier', () => {
    const name = 'millionverifier';
    const service = 'millionverifier';

    it('maps ok, catch_all, and invalid responses', async () => {
      const { fetchFn, requests } = scriptedFetch(() =>
        json({ result: 'ok', subresult: 'deliverable' }),
      );
      const result = await providerByName(name, fetchFn).run(EMAIL, PROVIDER_ENV[name]);
      assert.deepEqual(result, validResponse(service, 'deliverable'));
      assert.match(requests[0].url, /api\.millionverifier\.com\/api\/v3\//);

      assert.deepEqual(
        await runWithResponse(name, { result: 'ok' }),
        validResponse(service, 'accepted_email'),
      );
      assert.deepEqual(
        await runWithResponse(name, { result: 'catch_all' }),
        catchAllResponse(service),
      );
      assert.deepEqual(
        await runWithResponse(name, { result: 'invalid', subresult: 'no_such_user' }),
        invalidResponse(service, 'no_such_user'),
      );
      assert.deepEqual(
        await runWithResponse(name, { result: 'invalid' }),
        invalidResponse(service, 'rejected_email'),
      );
    });

    it('cascades on unknown, disposable, API error, and HTTP error responses', async () => {
      await rejectWithResponse(
        name,
        { result: 'unknown', quality: '7' },
        /MillionVerifier: uncertain result — result=unknown, quality=7/,
      );
      await rejectWithResponse(
        name,
        { result: 'disposable' },
        /MillionVerifier: uncertain result — result=disposable/,
      );
      await rejectWithResponse(
        name,
        { error: 'insufficient_credits', result: 'ok' },
        /MillionVerifier API error: insufficient_credits/,
      );
      await rejectWithResponse(name, {}, /MillionVerifier HTTP 500/, 500);
    });
  });

  describe('Verifalia', () => {
    const name = 'verifalia';
    const service = 'verifalia';

    function verifaliaBody(
      classification: string,
      status: string,
    ): Record<string, unknown> {
      return {
        overview: { status: 'Completed' },
        entries: { data: [{ classification, status }] },
      };
    }

    it('maps immediate Completed deliverable, undeliverable, and catch-all responses', async () => {
      const { fetchFn, requests } = scriptedFetch(() =>
        json(verifaliaBody('Deliverable', 'Deliverable')),
      );
      const result = await providerByName(name, fetchFn).run(EMAIL, PROVIDER_ENV[name]);
      assert.deepEqual(result, validResponse(service, 'Deliverable'));
      assert.equal(
        requests[0].url,
        'https://api.verifalia.com/v2.7/email-validations?waitTime=30000',
      );
      assert.equal(requests[0].method, 'POST');
      assert.match(requests[0].headers.authorization, /^Basic /);
      assert.equal(
        requests[0].headers.authorization.includes('verifalia-pass'),
        false,
      );
      assert.deepEqual(requests[0].body, { entries: [{ inputData: EMAIL }] });

      assert.deepEqual(
        await runWithResponse(name, verifaliaBody('Deliverable', '')),
        validResponse(service, 'deliverable'),
      );
      assert.deepEqual(
        await runWithResponse(name, verifaliaBody('Undeliverable', 'MailboxDoesNotExist')),
        invalidResponse(service, 'MailboxDoesNotExist'),
      );
      assert.deepEqual(
        await runWithResponse(name, verifaliaBody('Undeliverable', '')),
        invalidResponse(service, 'undeliverable'),
      );
      assert.deepEqual(
        await runWithResponse(name, verifaliaBody('Risky', 'ServerIsCatchAll')),
        catchAllResponse(service),
      );
    });

    it('cascades on risky/unknown results and submit or malformed-response errors', async () => {
      await rejectWithResponse(
        name,
        verifaliaBody('Risky', 'Risky'),
        /Verifalia: uncertain result — classification=Risky, status=Risky/,
      );
      await rejectWithResponse(
        name,
        verifaliaBody('Unknown', 'Unknown'),
        /Verifalia: uncertain result — classification=Unknown/,
      );
      await rejectWithResponse(name, {}, /Verifalia: forbidden/, 403);
      await rejectWithResponse(name, {}, /Verifalia submit HTTP 500/, 500);
      await rejectWithResponse(name, { entries: { data: [] } }, /Verifalia: no entry/);
    });
  });

  describe('ZeroBounce', () => {
    const name = 'zerobounce';
    const service = 'zerobounce';

    it('maps valid, catch-all, and invalid responses', async () => {
      const { fetchFn, requests } = scriptedFetch(() =>
        json({ status: 'valid', sub_status: 'mailbox_exists' }),
      );
      const result = await providerByName(name, fetchFn).run(EMAIL, PROVIDER_ENV[name]);
      assert.deepEqual(result, validResponse(service, 'mailbox_exists'));
      assert.match(requests[0].url, /api\.zerobounce\.net\/v2\/validate/);

      assert.deepEqual(
        await runWithResponse(name, { status: 'valid' }),
        validResponse(service, 'valid'),
      );
      assert.deepEqual(
        await runWithResponse(name, { status: 'catch-all' }),
        catchAllResponse(service),
      );
      assert.deepEqual(
        await runWithResponse(name, { status: 'invalid', sub_status: 'mailbox_not_found' }),
        invalidResponse(service, 'mailbox_not_found'),
      );
      assert.deepEqual(
        await runWithResponse(name, { status: 'invalid' }),
        invalidResponse(service, 'invalid'),
      );
    });

    it('cascades on unknown/spamtrap/abuse results and API or HTTP errors', async () => {
      for (const status of ['unknown', 'spamtrap', 'abuse', 'do_not_mail']) {
        await rejectWithResponse(
          name,
          { status },
          new RegExp(`ZeroBounce: uncertain result — status=${status}`),
        );
      }
      await rejectWithResponse(
        name,
        { error: 'invalid api key' },
        /ZeroBounce API error: invalid api key/,
      );
      await rejectWithResponse(name, {}, /ZeroBounce HTTP 500/, 500);
    });
  });

  describe('Emailable', () => {
    const name = 'emailable';
    const service = 'emailable';

    it('maps deliverable, risky, catch-all, and undeliverable responses', async () => {
      const { fetchFn, requests } = scriptedFetch(() =>
        json({ state: 'deliverable', reason: 'accepted' }),
      );
      const result = await providerByName(name, fetchFn).run(EMAIL, PROVIDER_ENV[name]);
      assert.deepEqual(result, validResponse(service, 'accepted'));
      assert.match(requests[0].url, /api\.emailable\.com\/v1\/verify/);

      assert.deepEqual(
        await runWithResponse(name, { state: 'deliverable' }),
        validResponse(service, 'accepted_email'),
      );
      assert.deepEqual(
        await runWithResponse(name, { state: 'risky', accept_all: true }),
        catchAllResponse(service),
      );
      assert.deepEqual(
        await runWithResponse(name, { state: 'risky', accept_all: false }),
        validResponse(service, 'risky_deliverable'),
      );
      assert.deepEqual(
        await runWithResponse(name, { state: 'risky' }),
        validResponse(service, 'risky_deliverable'),
      );
      assert.deepEqual(
        await runWithResponse(name, { state: 'undeliverable', reason: 'rejected' }),
        invalidResponse(service, 'rejected'),
      );
      assert.deepEqual(
        await runWithResponse(name, { state: 'undeliverable' }),
        invalidResponse(service, 'undeliverable'),
      );
    });

    it('cascades on unknown results and HTTP errors', async () => {
      await rejectWithResponse(
        name,
        { state: 'unknown' },
        /Emailable: uncertain result — state=unknown/,
      );
      await rejectWithResponse(name, {}, /Emailable HTTP 500/, 500);
    });
  });

  describe('Hunter', () => {
    const name = 'hunter';
    const service = 'hunter';

    it('maps valid, accept_all, and invalid responses', async () => {
      const { fetchFn, requests } = scriptedFetch(() =>
        json({ data: { status: 'valid' } }),
      );
      const result = await providerByName(name, fetchFn).run(EMAIL, PROVIDER_ENV[name]);
      assert.deepEqual(result, validResponse(service, 'smtp_verified'));
      assert.match(requests[0].url, /api\.hunter\.io\/v2\/email-verifier/);

      assert.deepEqual(
        await runWithResponse(name, { data: { status: 'accept_all' } }),
        catchAllResponse(service),
      );
      assert.deepEqual(
        await runWithResponse(name, { data: { status: 'invalid' } }),
        invalidResponse(service, 'rejected_email'),
      );
    });

    it('cascades on webmail/disposable/unknown and async, malformed, or HTTP errors', async () => {
      for (const status of ['webmail', 'disposable', 'unknown']) {
        await rejectWithResponse(
          name,
          { data: { status } },
          new RegExp(`Hunter: uncertain result — status=${status}`),
        );
      }
      await rejectWithResponse(name, {}, /Hunter: no status field/);
      await rejectWithResponse(name, {}, /async 202|still processing/i, 202);
      await rejectWithResponse(name, {}, /Hunter HTTP 500/, 500);
    });
  });

  it('cascades from an uncertain legacy provider to the next configured provider', async () => {
    const { fetchFn, requests } = scriptedFetch((request) => {
      if (request.url.includes('quickemailverification')) {
        return json({ success: true, result: 'unknown', reason: 'gmr' });
      }
      if (request.url.includes('millionverifier')) {
        return json({ result: 'ok', subresult: 'deliverable' });
      }
      throw new Error(`unexpected fetch ${request.url}`);
    });
    const providers = createVerificationProviders({ fetch: fetchFn });
    const outcome = await runProviderWaterfall(providers, EMAIL, {
      QUICK_EMAIL_VERIFICATION_KEY: 'quick-key',
      MILLION_VERIFIER_KEY: 'million-key',
    });

    assert.deepEqual(outcome, {
      kind: 'result',
      service: 'millionverifier',
      result: validResponse('millionverifier', 'deliverable'),
    });
    assert.equal(requests.length, 2);
    assert.match(requests[0].url, /quickemailverification/);
    assert.match(requests[1].url, /millionverifier/);
  });

  it('cascades past a legacy provider API failure to the next configured provider', async () => {
    const { fetchFn, requests } = scriptedFetch((request) => {
      if (request.url.includes('zerobounce')) {
        return json({ error: 'temporary failure' });
      }
      if (request.url.includes('hunter')) {
        return json({ data: { status: 'valid' } });
      }
      throw new Error(`unexpected fetch ${request.url}`);
    });
    const providers = createVerificationProviders({ fetch: fetchFn });
    const outcome = await runProviderWaterfall(providers, EMAIL, {
      ZEROBOUNCE_KEY: 'zero-key',
      HUNTER_KEY: 'hunter-key',
    });

    assert.deepEqual(outcome, {
      kind: 'result',
      service: 'hunter',
      result: validResponse('hunter', 'smtp_verified'),
    });
    assert.equal(requests.length, 2);
    assert.match(requests[0].url, /zerobounce/);
    assert.match(requests[1].url, /hunter/);
  });
});
