import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  createTombaClient,
  TOMBA_API_BASE_URL,
  TOMBA_MAX_RESPONSE_BYTES,
  type TombaClient,
  type TombaClientDeps,
} from '../lib/provider-tools/tomba-client';
import {
  createTombaFindEmailProvider,
  createTombaFindPhoneProvider,
  createTombaVerifyEmailProvider,
  isTombaConfigured,
  TOMBA_PROVIDER_NAME,
  type TombaProviderDeps,
} from '../lib/provider-tools/tomba-providers';
import {
  createIcypeasFindEmailProvider,
  createIcypeasFindPhoneProvider,
} from '../lib/provider-tools/icypeas-providers';
import type { IcypeasClient } from '../lib/provider-tools/icypeas-client';
import {
  getDefaultRouteProviders,
  getProviderToolAvailability,
} from '../lib/provider-tools/registry';
import { createVerificationProviders } from '../lib/provider-tools/verification-providers';
import { runProviderWaterfall } from '../lib/provider-tools/waterfall';
import type { NormalizedEmailStatus } from '../lib/provider-tools/types';

const TEST_KEY = 'tomba-test-key-12345';
const TEST_SECRET = 'tomba-test-secret-67890';

interface RecordedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

type Responder = (request: RecordedRequest) => Response | Promise<Response>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function record(url: unknown, init?: RequestInit): RecordedRequest {
  const headers: Record<string, string> = {};
  if (init?.headers && typeof init.headers === 'object' && !Array.isArray(init.headers)) {
    for (const [key, value] of Object.entries(init.headers as Record<string, string>)) {
      headers[key.toLowerCase()] = String(value);
    }
  }
  return {
    url: String(url),
    method: init?.method ?? 'GET',
    headers,
    body: undefined,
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

function tombaDeps(
  fetchFn: typeof fetch,
  overrides: Partial<TombaClientDeps> = {},
): TombaClientDeps {
  return {
    apiKey: TEST_KEY,
    secretKey: TEST_SECRET,
    fetch: fetchFn,
    ...overrides,
  };
}

function authHeaders(request: RecordedRequest) {
  assert.equal(request.method, 'GET');
  assert.equal(request.headers['x-tomba-key'], TEST_KEY);
  assert.equal(request.headers['x-tomba-secret'], TEST_SECRET);
}

function queryOf(request: RecordedRequest): URLSearchParams {
  return new URL(request.url).searchParams;
}

function assertNoSecrets(message: string) {
  assert.equal(message.includes(TEST_KEY), false);
  assert.equal(message.includes(TEST_SECRET), false);
}

describe('Tomba client findEmail', () => {
  it('calls GET /email-finder with auth headers, domain, and first/last names', async () => {
    const { fetchFn, requests } = scriptedFetch([
      () => json({ data: { email: 'ada@acme.com', verification: { status: 'valid' } } }),
    ]);
    const client = createTombaClient(tombaDeps(fetchFn));

    const result = await client.findEmail({
      firstname: 'Ada',
      lastname: 'Lovelace',
      domainOrCompany: 'acme.com',
    });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].url.startsWith(`${TOMBA_API_BASE_URL}/email-finder?`), true);
    authHeaders(requests[0]);
    const query = queryOf(requests[0]);
    assert.equal(query.get('domain'), 'acme.com');
    assert.equal(query.get('company'), null);
    assert.equal(query.get('first_name'), 'Ada');
    assert.equal(query.get('last_name'), 'Lovelace');
    assert.equal(query.get('full_name'), null);
    assert.deepEqual(result, {
      emails: [{ email: 'ada@acme.com', status: 'verified', certainty: 'valid' }],
      status: 'found',
      reason: 'found',
    });
  });

  it('normalizes domain-like inputs to a hostname and sends company otherwise', async () => {
    const domainCases: Array<[string, string]> = [
      ['acme.com', 'acme.com'],
      ['https://www.Acme.com/path?x=1', 'acme.com'],
      ['www.acme.com', 'acme.com'],
      ['ACME.COM', 'acme.com'],
      ['acme.com:8080/about', 'acme.com'],
    ];
    for (const [input, expectedDomain] of domainCases) {
      const { fetchFn, requests } = scriptedFetch([
        () => json({ data: { email: 'ada@acme.com', verification: { status: 'valid' } } }),
      ]);
      const client = createTombaClient(tombaDeps(fetchFn));
      await client.findEmail({ firstname: 'Ada', domainOrCompany: input });
      const query = queryOf(requests[0]);
      assert.equal(query.get('domain'), expectedDomain, `domain for ${input}`);
      assert.equal(query.get('company'), null, `company for ${input}`);
    }

    const companyCases = ['Acme Corp', 'Acme'];
    for (const input of companyCases) {
      const { fetchFn, requests } = scriptedFetch([
        () => json({ data: { email: 'ada@acme.com', verification: { status: 'valid' } } }),
      ]);
      const client = createTombaClient(tombaDeps(fetchFn));
      await client.findEmail({ firstname: 'Ada', domainOrCompany: input });
      const query = queryOf(requests[0]);
      assert.equal(query.get('company'), input, `company for ${input}`);
      assert.equal(query.get('domain'), null, `domain for ${input}`);
    }
  });

  it('sends full_name when only one name is present and first/last only when both are present', async () => {
    const cases: Array<{
      input: { firstname?: string; lastname?: string };
      expected: { full_name?: string; first_name?: string; last_name?: string };
    }> = [
      { input: { firstname: ' Ada ' }, expected: { full_name: 'Ada' } },
      { input: { lastname: ' Lovelace ' }, expected: { full_name: 'Lovelace' } },
      { input: { firstname: 'Ada', lastname: '   ' }, expected: { full_name: 'Ada' } },
      {
        input: { firstname: ' Ada ', lastname: ' Lovelace ' },
        expected: { first_name: 'Ada', last_name: 'Lovelace' },
      },
    ];
    for (const { input, expected } of cases) {
      const { fetchFn, requests } = scriptedFetch([
        () => json({ data: { email: 'ada@acme.com', verification: { status: 'valid' } } }),
      ]);
      const client = createTombaClient(tombaDeps(fetchFn));
      await client.findEmail({ ...input, domainOrCompany: 'acme.com' });
      const query = queryOf(requests[0]);
      assert.equal(query.get('full_name'), expected.full_name ?? null);
      assert.equal(query.get('first_name'), expected.first_name ?? null);
      assert.equal(query.get('last_name'), expected.last_name ?? null);
    }
  });

  it('maps verification statuses to normalized email statuses and preserves certainty', async () => {
    const cases: Array<{
      label: string;
      verification?: Record<string, unknown>;
      status: NormalizedEmailStatus;
      certainty: string;
    }> = [
      { label: 'valid', verification: { status: 'valid' }, status: 'verified', certainty: 'valid' },
      {
        label: 'accept_all',
        verification: { status: 'accept_all' },
        status: 'catch_all',
        certainty: 'accept_all',
      },
      {
        label: 'invalid',
        verification: { status: 'invalid' },
        status: 'invalid',
        certainty: 'invalid',
      },
      {
        label: 'unknown',
        verification: { status: 'unknown' },
        status: 'risky',
        certainty: 'unknown',
      },
      { label: 'missing verification', verification: undefined, status: 'unknown', certainty: '' },
      {
        label: 'unrecognized status',
        verification: { status: 'mystery' },
        status: 'unknown',
        certainty: 'mystery',
      },
      {
        label: 'trimmed status',
        verification: { status: '  valid  ' },
        status: 'verified',
        certainty: 'valid',
      },
    ];
    for (const testCase of cases) {
      const body = testCase.verification
        ? { data: { email: 'ada@acme.com', verification: testCase.verification } }
        : { data: { email: 'ada@acme.com' } };
      const { fetchFn } = scriptedFetch([() => json(body)]);
      const client = createTombaClient(tombaDeps(fetchFn));
      assert.deepEqual(
        await client.findEmail({ firstname: 'Ada', domainOrCompany: 'acme.com' }),
        {
          emails: [
            { email: 'ada@acme.com', status: testCase.status, certainty: testCase.certainty },
          ],
          status: 'found',
          reason: 'found',
        },
        testCase.label,
      );
    }
  });

  it('returns not_found when data.email is null, missing, or empty', async () => {
    for (const body of [
      { data: { email: null } },
      { data: {} },
      { data: { email: '   ' } },
    ]) {
      const { fetchFn } = scriptedFetch([() => json(body)]);
      const client = createTombaClient(tombaDeps(fetchFn));
      assert.deepEqual(await client.findEmail({ firstname: 'Ada', domainOrCompany: 'acme.com' }), {
        emails: [],
        status: 'not_found',
        reason: 'not_found',
      });
    }
  });

  it('truncates the candidate email to 320 chars and certainty to 64 chars', async () => {
    const longEmail = `${'a'.repeat(400)}@acme.com`;
    const longStatus = 'm'.repeat(120);
    const { fetchFn } = scriptedFetch([
      () => json({ data: { email: longEmail, verification: { status: longStatus } } }),
    ]);
    const client = createTombaClient(tombaDeps(fetchFn));
    const result = await client.findEmail({ firstname: 'Ada', domainOrCompany: 'acme.com' });
    assert.equal(result.status, 'found');
    assert.equal(result.emails.length, 1);
    assert.equal(result.emails[0].email.length, 320);
    assert.equal(result.emails[0].certainty.length, 64);
    assert.equal(result.emails[0].status, 'unknown');
  });

  it('rejects malformed or non-object JSON responses', async () => {
    for (const response of [
      () => new Response('not-json', { status: 200 }),
      () => json([]),
      () => json('not-an-object'),
    ]) {
      const { fetchFn } = scriptedFetch([response]);
      const client = createTombaClient(tombaDeps(fetchFn));
      await assert.rejects(
        () => client.findEmail({ firstname: 'Ada', domainOrCompany: 'acme.com' }),
        /Tomba malformed response/,
      );
    }
  });
});

describe('Tomba client verifyEmail', () => {
  it('calls GET /email-verifier with the email query and auth headers', async () => {
    const { fetchFn, requests } = scriptedFetch([
      () => json({ data: { email: { status: 'valid' } } }),
    ]);
    const client = createTombaClient(tombaDeps(fetchFn));

    const result = await client.verifyEmail('ada@acme.com');

    assert.equal(requests.length, 1);
    assert.equal(requests[0].url.startsWith(`${TOMBA_API_BASE_URL}/email-verifier?`), true);
    authHeaders(requests[0]);
    assert.equal(queryOf(requests[0]).get('email'), 'ada@acme.com');
    assert.deepEqual(result, { status: 'valid', reason: 'valid' });
  });

  it('maps valid, accept_all, invalid, and disposable results', async () => {
    const cases: Array<{
      label: string;
      emailData: Record<string, unknown>;
      expected: { status: string; reason: string };
    }> = [
      {
        label: 'status valid',
        emailData: { status: 'valid', result: 'deliverable', disposable: false, accept_all: false },
        expected: { status: 'valid', reason: 'valid' },
      },
      {
        label: 'status accept_all',
        emailData: { status: 'accept_all' },
        expected: { status: 'catch_all', reason: 'catch_all_domain' },
      },
      {
        label: 'accept_all flag',
        emailData: { status: 'valid', accept_all: true },
        expected: { status: 'catch_all', reason: 'catch_all_domain' },
      },
      {
        label: 'status invalid',
        emailData: { status: 'invalid' },
        expected: { status: 'invalid', reason: 'invalid' },
      },
      {
        label: 'status disposable',
        emailData: { status: 'disposable' },
        expected: { status: 'invalid', reason: 'disposable_email' },
      },
      {
        label: 'disposable flag',
        emailData: { status: 'valid', disposable: true },
        expected: { status: 'invalid', reason: 'disposable_email' },
      },
    ];
    for (const testCase of cases) {
      const { fetchFn } = scriptedFetch([
        () => json({ data: { email: testCase.emailData } }),
      ]);
      const client = createTombaClient(tombaDeps(fetchFn));
      assert.deepEqual(await client.verifyEmail('ada@acme.com'), testCase.expected, testCase.label);
    }
  });

  it('throws an uncertain error for unknown or unrecognized statuses', async () => {
    for (const status of ['unknown', 'mystery']) {
      const { fetchFn } = scriptedFetch([() => json({ data: { email: { status } } })]);
      const client = createTombaClient(tombaDeps(fetchFn));
      await assert.rejects(
        () => client.verifyEmail('ada@acme.com'),
        new RegExp(`Tomba: uncertain result — status=${status}`),
      );
    }
  });

  it('throws a malformed error when data.email or status is missing', async () => {
    for (const body of [
      {},
      { data: {} },
      { data: { email: null } },
      { data: { email: {} } },
      { data: { email: { status: '   ' } } },
    ]) {
      const { fetchFn } = scriptedFetch([() => json(body)]);
      const client = createTombaClient(tombaDeps(fetchFn));
      await assert.rejects(
        () => client.verifyEmail('ada@acme.com'),
        /malformed|uncertain/i,
      );
    }
  });
});

describe('Tomba client findPhone', () => {
  it('calls GET /phone-finder with email and full=true', async () => {
    const { fetchFn, requests } = scriptedFetch([
      () =>
        json({
          data: [
            {
              valid: true,
              e164_format: '+15551234567',
              intl_format: '+1 555 123 4567',
              local_format: '5551234567',
            },
          ],
        }),
    ]);
    const client = createTombaClient(tombaDeps(fetchFn));

    const result = await client.findPhone({ email: 'ada@acme.com' });

    assert.equal(requests.length, 1);
    assert.equal(requests[0].url.startsWith(`${TOMBA_API_BASE_URL}/phone-finder?`), true);
    authHeaders(requests[0]);
    const query = queryOf(requests[0]);
    assert.equal(query.get('email'), 'ada@acme.com');
    assert.equal(query.get('linkedin'), null);
    assert.equal(query.get('full'), 'true');
    assert.deepEqual(result, {
      phones: ['+15551234567'],
      status: 'found',
      reason: 'found',
    });
  });

  it('accepts LinkedIn profile URLs with optional scheme and www', async () => {
    const urls = [
      'https://linkedin.com/in/ada',
      'http://www.linkedin.com/in/ada',
      'linkedin.com/in/ada',
      'www.linkedin.com/in/ada',
    ];
    for (const profileUrl of urls) {
      const { fetchFn, requests } = scriptedFetch([() => json({ data: [] })]);
      const client = createTombaClient(tombaDeps(fetchFn));
      await client.findPhone({ profileUrl });
      const query = queryOf(requests[0]);
      assert.equal(query.get('linkedin'), profileUrl, `linkedin for ${profileUrl}`);
      assert.equal(query.get('email'), null);
      assert.equal(query.get('full'), 'true');
    }
  });

  it('throws for non-LinkedIn profile URLs and missing identifiers', async () => {
    for (const input of [
      { profileUrl: 'https://example.com/in/ada' },
      { profileUrl: 'https://linkedin.com.evil.example/in/ada' },
      {},
    ]) {
      const { fetchFn } = scriptedFetch([() => json({ data: [] })]);
      const client = createTombaClient(tombaDeps(fetchFn));
      await assert.rejects(
        () => client.findPhone(input),
        /supports email or LinkedIn profile URLs/i,
      );
    }
  });

  it('prefers e164_format, then intl_format, then local_format and filters invalid or empty entries', async () => {
    const { fetchFn } = scriptedFetch([
      () =>
        json({
          data: [
            {
              valid: true,
              e164_format: '',
              intl_format: '+15550001111',
              local_format: '5550001111',
            },
            { valid: true, e164_format: '   ', intl_format: '  ', local_format: '5550002222' },
            { valid: false, e164_format: '+15559999999' },
            { valid: true, e164_format: '   ' },
            null,
          ],
        }),
    ]);
    const client = createTombaClient(tombaDeps(fetchFn));
    assert.deepEqual(await client.findPhone({ email: 'ada@acme.com' }), {
      phones: ['+15550001111', '5550002222'],
      status: 'found',
      reason: 'found',
    });
  });

  it('handles a single phone object defensively and returns not_found for empty results', async () => {
    const single = scriptedFetch([
      () => json({ data: { valid: true, e164_format: '+15551234567' } }),
    ]);
    const singleClient = createTombaClient(tombaDeps(single.fetchFn));
    assert.deepEqual(await singleClient.findPhone({ email: 'ada@acme.com' }), {
      phones: ['+15551234567'],
      status: 'found',
      reason: 'found',
    });

    for (const data of [[], [{ valid: false, e164_format: '+15551234567' }], [{}]]) {
      const { fetchFn } = scriptedFetch([() => json({ data })]);
      const client = createTombaClient(tombaDeps(fetchFn));
      assert.deepEqual(await client.findPhone({ email: 'ada@acme.com' }), {
        phones: [],
        status: 'not_found',
        reason: 'not_found',
      });
    }
  });

  it('caps returned phones at 25 and truncates to 1000 chars', async () => {
    const longPhone = '9'.repeat(1200);
    const data = Array.from({ length: 30 }, (_, index) => ({
      valid: true,
      e164_format: index === 0 ? longPhone : `+1555000${String(index).padStart(4, '0')}`,
    }));
    const { fetchFn } = scriptedFetch([() => json({ data })]);
    const client = createTombaClient(tombaDeps(fetchFn));
    const result = await client.findPhone({ email: 'ada@acme.com' });
    assert.equal(result.status, 'found');
    assert.equal(result.phones.length, 25);
    assert.equal(result.phones[0].length, 1000);
    assert.equal(result.phones[1], '+15550000001');
    assert.equal(result.phones[24], '+15550000024');
  });

  it('rejects malformed data payloads', async () => {
    for (const body of [{}, { data: null }, { data: 'nope' }]) {
      const { fetchFn } = scriptedFetch([() => json(body)]);
      const client = createTombaClient(tombaDeps(fetchFn));
      await assert.rejects(
        () => client.findPhone({ email: 'ada@acme.com' }),
        /Tomba malformed response/,
      );
    }
  });
});

describe('Tomba client error handling and sanitization', () => {
  async function expectHttpError(
    status: number,
    body: unknown,
    pattern: RegExp,
  ): Promise<Error> {
    const { fetchFn } = scriptedFetch([() => json(body, status)]);
    const client = createTombaClient(tombaDeps(fetchFn));
    let captured: Error | undefined;
    await assert.rejects(
      () => client.verifyEmail('ada@acme.com'),
      (error: Error) => {
        captured = error;
        assert.match(error.message, pattern);
        assertNoSecrets(error.message);
        return true;
      },
    );
    assert.ok(captured);
    return captured;
  }

  it('maps 401 and 400 auth errors to messages naming both Tomba env keys', async () => {
    await expectHttpError(
      401,
      { errors: { type: 'AuthenticationException', message: 'Invalid credentials', code: 401 } },
      /401.*TOMBA_API_KEY.*TOMBA_SECRET_KEY|TOMBA_API_KEY.*TOMBA_SECRET_KEY/,
    );
    await expectHttpError(
      400,
      { errors: { type: 'AuthenticationException', message: 'Unauthenticated', code: 400 } },
      /TOMBA_API_KEY/,
    );
  });

  it('maps 402 quota, 408 timeout, and 429 rate limit errors', async () => {
    await expectHttpError(
      402,
      { errors: { type: 'QuotaExceededException', message: 'Insufficient credits', code: 402 } },
      /quota exceeded/i,
    );
    await expectHttpError(
      408,
      { errors: { type: 'TimeoutException', message: 'Verification timed out', code: 408 } },
      /timed out/i,
    );
    await expectHttpError(
      429,
      { errors: { type: 'RateLimitException', message: 'Too many requests', code: 429 } },
      /rate limit exceeded/i,
    );
  });

  it('includes bounded type and message for other error responses', async () => {
    const validation = await expectHttpError(
      422,
      {
        errors: {
          type: 'ValidationException',
          message: 'The email field is required',
          code: 422,
        },
      },
      /ValidationException.*The email field is required/,
    );
    assert.ok(validation.message.length <= 500);

    const longError = await expectHttpError(
      500,
      {
        errors: {
          type: 'ServerException',
          message: `upstream failed ${'x'.repeat(2000)}`,
          code: 500,
        },
      },
      /ServerException/,
    );
    assert.ok(longError.message.length <= 500);

    await expectHttpError(
      403,
      { errors: { type: 'insufficient_scope', message: 'Missing scope', code: 403 } },
      /Tomba error: insufficient_scope: Missing scope/,
    );
  });

  it('redacts both secrets from caught fetch errors and error bodies', async () => {
    const leakyFetch = (async () => {
      throw new Error(`connection failed for key ${TEST_KEY} and secret ${TEST_SECRET}`);
    }) as unknown as typeof fetch;
    const networkClient = createTombaClient(tombaDeps(leakyFetch));
    await assert.rejects(
      () => networkClient.verifyEmail('ada@acme.com'),
      (error: Error) => {
        assert.match(error.message, /network/i);
        assertNoSecrets(error.message);
        return true;
      },
    );

    const { fetchFn } = scriptedFetch([
      () =>
        json(
          {
            errors: {
              type: 'ValidationException',
              message: `bad request ${TEST_KEY} ${TEST_SECRET}`,
              code: 422,
            },
          },
          422,
        ),
    ]);
    const bodyClient = createTombaClient(tombaDeps(fetchFn));
    await assert.rejects(
      () => bodyClient.verifyEmail('ada@acme.com'),
      (error: Error) => {
        assertNoSecrets(error.message);
        return true;
      },
    );
  });

  it('maps network errors and timeouts to clean messages', async () => {
    const networkClient = createTombaClient(
      tombaDeps((async () => {
        throw new Error('socket hang up');
      }) as unknown as typeof fetch),
    );
    await assert.rejects(
      () => networkClient.verifyEmail('ada@acme.com'),
      /network/i,
    );

    const timeoutClient = createTombaClient(
      tombaDeps((async () => {
        const error = new Error('The operation was aborted due to timeout');
        error.name = 'TimeoutError';
        throw error;
      }) as unknown as typeof fetch),
    );
    await assert.rejects(
      () => timeoutClient.verifyEmail('ada@acme.com'),
      /timed out/i,
    );
  });

  it('aborts requests after the injected requestTimeoutMs', async () => {
    const fetchFn = (async (_url: RequestInfo | URL, init?: RequestInit) =>
      await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const error = new Error('The operation was aborted due to timeout');
          error.name = 'TimeoutError';
          reject(error);
        });
      })) as unknown as typeof fetch;
    const client = createTombaClient(
      tombaDeps(fetchFn, { requestTimeoutMs: 5 }),
    );
    await assert.rejects(
      () => client.verifyEmail('ada@acme.com'),
      /timed out/i,
    );
  });

  it('rejects oversized responses by content-length or text before parsing', async () => {
    let textRead = false;
    const oversizedHeaderResponse = {
      status: 200,
      ok: true,
      headers: new Headers({ 'content-length': String(TOMBA_MAX_RESPONSE_BYTES + 1) }),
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
      () => createTombaClient(tombaDeps(headerFetch.fetchFn)).verifyEmail('ada@acme.com'),
      /size|large/i,
    );
    assert.equal(textRead, false);

    let jsonParsed = false;
    const oversizedTextResponse = {
      status: 200,
      ok: true,
      headers: new Headers(),
      text: async () => 'x'.repeat(TOMBA_MAX_RESPONSE_BYTES + 1),
      json: async () => {
        jsonParsed = true;
        return { data: { email: { status: 'valid' } } };
      },
    } as unknown as Response;
    const textFetch = scriptedFetch([() => oversizedTextResponse]);
    await assert.rejects(
      () => createTombaClient(tombaDeps(textFetch.fetchFn)).verifyEmail('ada@acme.com'),
      /size|large/i,
    );
    assert.equal(jsonParsed, false);
  });

  it('requires both non-empty trimmed credentials to construct a client', () => {
    assert.throws(
      () => createTombaClient({ apiKey: '   ', secretKey: 'secret' }),
      /TOMBA_API_KEY/,
    );
    assert.throws(
      () => createTombaClient({ apiKey: 'key', secretKey: '   ' }),
      /TOMBA_SECRET_KEY/,
    );
  });
});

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

  it('runs verify and find-email wrappers through the client', async () => {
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

  it('supports injected clients', async () => {
    const tombaClient: TombaClient = {
      verifyEmail: async () => ({ status: 'valid', reason: 'valid' }),
      findEmail: async () => ({ emails: [], status: 'not_found', reason: 'not_found' }),
      findPhone: async () => ({ phones: ['+15551234567'], status: 'found', reason: 'found' }),
    };
    const phone = createTombaFindPhoneProvider({ client: tombaClient });
    assert.deepEqual(
      await phone.run(
        { email: 'ada@acme.com' },
        { TOMBA_API_KEY: TEST_KEY, TOMBA_SECRET_KEY: TEST_SECRET },
      ),
      { phones: ['+15551234567'], status: 'found', reason: 'found' },
    );
  });

  it('sanitizes wrapper errors redacting both secrets and bounding length', async () => {
    const tombaClient: TombaClient = {
      verifyEmail: async () => {
        throw new Error(`boom ${TEST_KEY} ${TEST_SECRET} ${'x'.repeat(2000)}`);
      },
      findEmail: async () => {
        throw new Error('unused');
      },
      findPhone: async () => {
        throw new Error('unused');
      },
    };
    const verify = createTombaVerifyEmailProvider({ client: tombaClient });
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

  it('runs Tomba when Icypeas is unconfigured for all three routes', async () => {
    const calls: string[] = [];
    const tombaClient: TombaClient = {
      verifyEmail: async () => {
        calls.push('verify');
        return { status: 'valid', reason: 'valid' };
      },
      findEmail: async () => {
        calls.push('email');
        return {
          emails: [{ email: 'ada@acme.com', status: 'verified', certainty: 'valid' }],
          status: 'found',
          reason: 'found',
        };
      },
      findPhone: async () => {
        calls.push('phone');
        return { phones: ['+15551234567'], status: 'found', reason: 'found' };
      },
    };
    const env = { TOMBA_API_KEY: TEST_KEY, TOMBA_SECRET_KEY: TEST_SECRET };

    const emailOutcome = await runProviderWaterfall(
      getDefaultRouteProviders('find-email', { tomba: { client: tombaClient } }),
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
      getDefaultRouteProviders('find-phone', { tomba: { client: tombaClient } }),
      { email: 'ada@acme.com' },
      env,
    );
    assert.deepEqual(phoneOutcome, {
      kind: 'result',
      service: 'tomba',
      result: { phones: ['+15551234567'], status: 'found', reason: 'found' },
    });

    const verifyOutcome = await runProviderWaterfall(
      getDefaultRouteProviders('verify-email', { verification: { tombaClient } }),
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
    assert.deepEqual(calls, ['email', 'phone', 'verify']);
  });

  it('cascades from an Icypeas failure to Tomba and stops on Icypeas not_found', async () => {
    let tombaEmailCalls = 0;
    let tombaPhoneCalls = 0;
    const tombaClient: TombaClient = {
      verifyEmail: async () => {
        throw new Error('unused');
      },
      findEmail: async () => {
        tombaEmailCalls += 1;
        return {
          emails: [{ email: 'ada@tomba.com', status: 'verified', certainty: 'valid' }],
          status: 'found',
          reason: 'found',
        };
      },
      findPhone: async () => {
        tombaPhoneCalls += 1;
        return { phones: ['+15557654321'], status: 'found', reason: 'found' };
      },
    };
    const failingIcypeas: IcypeasClient = {
      verifyEmail: async () => {
        throw new Error('unused');
      },
      findEmail: async () => {
        throw new Error('icypeas email search failed');
      },
      findPhone: async () => {
        throw new Error('icypeas phone search failed');
      },
      findPeople: async () => {
        throw new Error('unused');
      },
    };
    const env = {
      ICYPEAS_API_KEY: 'icypeas-key',
      TOMBA_API_KEY: TEST_KEY,
      TOMBA_SECRET_KEY: TEST_SECRET,
    };

    const emailOutcome = await runProviderWaterfall(
      [
        createIcypeasFindEmailProvider({ client: failingIcypeas }),
        createTombaFindEmailProvider({ client: tombaClient }),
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
    assert.equal(tombaEmailCalls, 1);

    const phoneOutcome = await runProviderWaterfall(
      [
        createIcypeasFindPhoneProvider({ client: failingIcypeas }),
        createTombaFindPhoneProvider({ client: tombaClient }),
      ],
      { email: 'ada@acme.com' },
      env,
    );
    assert.deepEqual(phoneOutcome, {
      kind: 'result',
      service: 'tomba',
      result: { phones: ['+15557654321'], status: 'found', reason: 'found' },
    });
    assert.equal(tombaPhoneCalls, 1);

    let tombaAfterNotFound = 0;
    const notFoundIcypeas: IcypeasClient = {
      verifyEmail: async () => {
        throw new Error('unused');
      },
      findEmail: async () => ({ emails: [], status: 'not_found', reason: 'not_found' }),
      findPhone: async () => ({ phones: [], status: 'not_found', reason: 'not_found' }),
      findPeople: async () => {
        throw new Error('unused');
      },
    };
    const tombaNotCalled: TombaClient = {
      verifyEmail: async () => {
        throw new Error('unused');
      },
      findEmail: async () => {
        tombaAfterNotFound += 1;
        throw new Error('should not run');
      },
      findPhone: async () => {
        tombaAfterNotFound += 1;
        throw new Error('should not run');
      },
    };
    const emailStopOutcome = await runProviderWaterfall(
      [
        createIcypeasFindEmailProvider({ client: notFoundIcypeas }),
        createTombaFindEmailProvider({ client: tombaNotCalled }),
      ],
      { firstname: 'Ada', lastname: 'Lovelace', domainOrCompany: 'acme.com' },
      env,
    );
    assert.deepEqual(emailStopOutcome, {
      kind: 'result',
      service: 'icypeas',
      result: { emails: [], status: 'not_found', reason: 'not_found' },
    });
    const phoneStopOutcome = await runProviderWaterfall(
      [
        createIcypeasFindPhoneProvider({ client: notFoundIcypeas }),
        createTombaFindPhoneProvider({ client: tombaNotCalled }),
      ],
      { email: 'ada@acme.com' },
      env,
    );
    assert.deepEqual(phoneStopOutcome, {
      kind: 'result',
      service: 'icypeas',
      result: { phones: [], status: 'not_found', reason: 'not_found' },
    });
    assert.equal(tombaAfterNotFound, 0);
  });
});
