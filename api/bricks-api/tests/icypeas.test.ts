import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  createIcypeasClient,
  createRateGate,
  getDefaultIcypeasReadGate,
  ICYPEAS_API_BASE_URL,
  type IcypeasClientDeps,
} from '../lib/provider-tools/icypeas-client';
import {
  createIcypeasFindEmailProvider,
  createIcypeasFindPeopleProvider,
  createIcypeasFindPhoneProvider,
  createIcypeasVerifyEmailProvider,
} from '../lib/provider-tools/icypeas-providers';
import type { NormalizedEmailStatus } from '../lib/provider-tools/types';

const TEST_KEY = 'icypeas-test-secret-key-12345';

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

function fakeClock(start = 0) {
  let current = start;
  const sleeps: number[] = [];
  return {
    now: () => current,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      current += ms;
    },
    sleeps,
    advance: (ms: number) => {
      current += ms;
    },
  };
}

function fastDeps(
  fetchFn: typeof fetch,
  overrides: Partial<IcypeasClientDeps> = {},
): IcypeasClientDeps {
  const clock = fakeClock();
  return {
    apiKey: TEST_KEY,
    fetch: fetchFn,
    now: clock.now,
    sleep: clock.sleep,
    ...overrides,
  };
}

describe('Icypeas verification certainty mapping', () => {
  const cases: Array<[string, { status: string; reason: string }]> = [
    ['ultra_sure', { status: 'valid', reason: 'ultra_sure' }],
    ['very_sure', { status: 'valid', reason: 'very_sure' }],
    ['probable', { status: 'valid', reason: 'probable' }],
    ['undeliverable', { status: 'invalid', reason: 'undeliverable' }],
    ['not_found', { status: 'catch_all', reason: 'catch_all_domain' }],
  ];

  for (const [certainty, expected] of cases) {
    it(`maps DEBITED certainty ${certainty} to ${expected.status}/${expected.reason}`, async () => {
      const { fetchFn, requests } = scriptedFetch([
        () => json({ success: true, item: { _id: 'verify-1', status: 'NONE' } }),
        () =>
          json({
            success: true,
            items: [
              {
                status: 'DEBITED',
                results: {
                  emails: [{ email: 'ada@acme.com', certainty, mxProvider: 'google' }],
                },
              },
            ],
          }),
      ]);

      const client = createIcypeasClient(fastDeps(fetchFn));
      const result = await client.verifyEmail('ada@acme.com');

      assert.deepEqual(result, expected);
      assert.equal(requests.length, 2);
      assert.equal(requests[0].url, `${ICYPEAS_API_BASE_URL}/email-verification`);
      assert.equal(requests[0].method, 'POST');
      assert.equal(requests[0].headers['content-type'], 'application/json');
      assert.equal(requests[0].headers.authorization, TEST_KEY);
      assert.equal(requests[0].headers.authorization.startsWith('Bearer '), false);
      assert.deepEqual(requests[0].body, { email: 'ada@acme.com' });
      assert.equal(requests[1].url, `${ICYPEAS_API_BASE_URL}/bulk-single-searchs/read`);
      assert.deepEqual(requests[1].body, { id: 'verify-1' });
    });
  }

  it('maps a FOUND result with certainty to valid', async () => {
    const { fetchFn } = scriptedFetch([
      () => json({ success: true, item: { _id: 'verify-found', status: 'NONE' } }),
      () =>
        json({
          success: true,
          items: [
            {
              status: 'FOUND',
              results: {
                emails: [{ email: 'ada@acme.com', certainty: 'very_sure', mxProvider: 'google' }],
              },
            },
          ],
        }),
    ]);

    const client = createIcypeasClient(fastDeps(fetchFn));
    assert.deepEqual(await client.verifyEmail('ada@acme.com'), {
      status: 'valid',
      reason: 'very_sure',
    });
  });

  it('throws an uncertain error for FOUND/DEBITED without an email result', async () => {
    for (const status of ['FOUND', 'DEBITED']) {
      const { fetchFn } = scriptedFetch([
        () => json({ success: true, item: { _id: 'verify-empty', status: 'NONE' } }),
        () => json({ success: true, items: [{ status, results: { emails: [] } }] }),
      ]);
      const client = createIcypeasClient(fastDeps(fetchFn));
      await assert.rejects(
        () => client.verifyEmail('ada@acme.com'),
        /uncertain|no email/i,
      );
    }
  });

  it('maps NOT_FOUND and DEBITED_NOT_FOUND without an email entry to catch_all', async () => {
    for (const status of ['NOT_FOUND', 'DEBITED_NOT_FOUND']) {
      const { fetchFn } = scriptedFetch([
        () => json({ success: true, item: { _id: 'verify-nf', status: 'NONE' } }),
        () => json({ success: true, items: [{ status, results: {} }] }),
      ]);
      const client = createIcypeasClient(fastDeps(fetchFn));
      assert.deepEqual(await client.verifyEmail('ada@acme.com'), {
        status: 'catch_all',
        reason: 'catch_all_domain',
      });
    }
  });

  it('throws sanitized errors for terminal error statuses', async () => {
    for (const status of ['BAD_INPUT', 'INSUFFICIENT_FUNDS', 'ABORTED']) {
      const { fetchFn } = scriptedFetch([
        () => json({ success: true, item: { _id: 'verify-err', status: 'NONE' } }),
        () => json({ success: true, items: [{ status }] }),
      ]);
      const client = createIcypeasClient(fastDeps(fetchFn));
      await assert.rejects(
        () => client.verifyEmail('ada@acme.com'),
        (err: Error) => {
          assert.match(err.message, new RegExp(status));
          assert.equal(err.message.includes(TEST_KEY), false);
          return true;
        },
      );
    }
  });

  it('rejects unknown certainty values as uncertain', async () => {
    const { fetchFn } = scriptedFetch([
      () => json({ success: true, item: { _id: 'verify-weird', status: 'NONE' } }),
      () =>
        json({
          success: true,
          items: [
            {
              status: 'DEBITED',
              results: { emails: [{ email: 'a@b.com', certainty: 'mystery' }] },
            },
          ],
        }),
    ]);
    const client = createIcypeasClient(fastDeps(fetchFn));
    await assert.rejects(() => client.verifyEmail('a@b.com'), /uncertain/i);
  });
});

describe('Icypeas polling', () => {
  it('polls email verification through pending statuses until terminal', async () => {
    const clock = fakeClock();
    const { fetchFn, requests } = scriptedFetch([
      () => json({ success: true, item: { _id: 'poll-1', status: 'NONE' } }),
      () => json({ success: true, items: [{ status: 'NONE' }] }),
      () => json({ success: true, items: [{ status: 'SCHEDULED' }] }),
      () => json({ success: true, items: [{ status: 'IN_PROGRESS' }] }),
      () =>
        json({
          success: true,
          items: [
            {
              status: 'DEBITED',
              results: { emails: [{ email: 'a@b.com', certainty: 'ultra_sure' }] },
            },
          ],
        }),
    ]);
    const client = createIcypeasClient({
      apiKey: TEST_KEY,
      fetch: fetchFn,
      now: clock.now,
      sleep: clock.sleep,
    });

    const result = await client.verifyEmail('a@b.com');

    assert.deepEqual(result, { status: 'valid', reason: 'ultra_sure' });
    assert.equal(requests.length, 5);
    // Three pending reads then a success: each poll sleeps the 3s poll interval.
    assert.deepEqual(clock.sleeps, [3000, 3000, 3000]);
  });

  it('polls email search pending -> FOUND with injected fast sleep', async () => {
    const clock = fakeClock();
    const { fetchFn, requests } = scriptedFetch([
      () => json({ success: true, item: { _id: 'search-1', status: 'NONE' } }),
      () => json({ success: true, items: [{ status: 'IN_PROGRESS' }] }),
      () =>
        json({
          success: true,
          items: [
            {
              status: 'FOUND',
              results: {
                emails: [
                  { email: 'ada@acme.com', certainty: 'ultra_sure', mxProvider: 'google' },
                  { email: 'ada@acme.co', certainty: 'probable' },
                ],
              },
            },
          ],
        }),
    ]);
    const client = createIcypeasClient({
      apiKey: TEST_KEY,
      fetch: fetchFn,
      now: clock.now,
      sleep: clock.sleep,
    });

    const result = await client.findEmail({
      firstname: 'Ada',
      domainOrCompany: 'acme.com',
    });

    assert.deepEqual(result, {
      status: 'found',
      reason: 'found',
      emails: [
        { email: 'ada@acme.com', status: 'verified', certainty: 'ultra_sure', mxProvider: 'google' },
        { email: 'ada@acme.co', status: 'risky', certainty: 'probable' },
      ],
    });
    assert.equal(requests.length, 3);
    assert.equal(requests[0].url, `${ICYPEAS_API_BASE_URL}/email-search`);
    assert.deepEqual(requests[0].body, {
      firstname: 'Ada',
      lastname: '',
      domainOrCompany: 'acme.com',
    });
    assert.equal(requests[1].url, `${ICYPEAS_API_BASE_URL}/bulk-single-searchs/read`);
    assert.deepEqual(requests[1].body, { id: 'search-1' });
    assert.deepEqual(clock.sleeps, [3000]);
  });

  it('times out after the configured overall poll timeout', async () => {
    const clock = fakeClock();
    const { fetchFn, requests } = scriptedFetch([
      () => json({ success: true, item: { _id: 'never-done', status: 'NONE' } }),
      () => json({ success: true, items: [{ status: 'IN_PROGRESS' }] }),
    ]);
    const client = createIcypeasClient({
      apiKey: TEST_KEY,
      fetch: fetchFn,
      now: clock.now,
      sleep: clock.sleep,
      pollIntervalMs: 3000,
      timeoutMs: 9000,
    });

    await assert.rejects(() => client.verifyEmail('a@b.com'), /timed out/i);
    // 1 start request + 3 reads spaced 3s apart before the 9s deadline is hit.
    assert.equal(requests.length, 4);
    assert.deepEqual(clock.sleeps, [3000, 3000, 3000]);
    assert.equal(clock.now(), 9000);
  });

  it('spaces /bulk-single-searchs/read calls >= 2100ms apart across concurrent clients using one read gate', async () => {
    const clock = fakeClock(10_000);
    const readTimes: number[] = [];
    const sleeps: number[] = [];
    const gate = createRateGate({
      minSpacingMs: 2100,
      now: clock.now,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock.advance(ms);
      },
    });

    const fetchFn = async (url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const req = record(url, init);
      if (req.url.endsWith('/email-verification')) {
        return json({ success: true, item: { _id: 'shared-id', status: 'NONE' } });
      }
      if (req.url.endsWith('/bulk-single-searchs/read')) {
        readTimes.push(clock.now());
        return json({
          success: true,
          items: [
            {
              status: 'DEBITED',
              results: { emails: [{ email: 'a@b.com', certainty: 'ultra_sure' }] },
            },
          ],
        });
      }
      throw new Error(`unexpected url ${req.url}`);
    };
    const deps: IcypeasClientDeps = {
      apiKey: TEST_KEY,
      fetch: fetchFn as unknown as typeof fetch,
      now: clock.now,
      sleep: clock.sleep,
      readGate: gate,
    };
    const clientA = createIcypeasClient(deps);
    const clientB = createIcypeasClient(deps);

    await Promise.all([clientA.verifyEmail('a@b.com'), clientB.verifyEmail('a@b.com')]);

    assert.equal(readTimes.length, 2);
    assert.ok(readTimes[1] - readTimes[0] >= 2100, `read spacing ${readTimes[1] - readTimes[0]}`);
    assert.ok(sleeps.includes(2100));
    assert.deepEqual(clock.sleeps, []);
  });

  it('uses a 30/min-safe default gate spacing constant even for concurrent acquires', async () => {
    let nowMs = 0;
    const waits: number[] = [];
    const gate = createRateGate({
      minSpacingMs: 2100,
      now: () => nowMs,
      sleep: async (ms) => {
        waits.push(ms);
        nowMs += ms;
      },
    });

    await Promise.all([gate.acquire(), gate.acquire(), gate.acquire()]);
    assert.equal(waits.length, 2);
    assert.deepEqual(waits, [2100, 2100]);
  });

  it('returns a stable default read gate singleton across calls', () => {
    assert.equal(getDefaultIcypeasReadGate(), getDefaultIcypeasReadGate());
  });
});

describe('Icypeas email search', () => {
  it('maps NOT_FOUND and DEBITED_NOT_FOUND to not_found', async () => {
    for (const status of ['NOT_FOUND', 'DEBITED_NOT_FOUND']) {
      const { fetchFn } = scriptedFetch([
        () => json({ success: true, item: { _id: 'nf', status: 'NONE' } }),
        () => json({ success: true, items: [{ status }] }),
      ]);
      const client = createIcypeasClient(fastDeps(fetchFn));
      assert.deepEqual(await client.findEmail({ domainOrCompany: 'acme.com' }), {
        emails: [],
        status: 'not_found',
        reason: 'not_found',
      });
    }
  });

  it('maps FOUND without email entries to not_found', async () => {
    const { fetchFn } = scriptedFetch([
      () => json({ success: true, item: { _id: 'empty', status: 'NONE' } }),
      () => json({ success: true, items: [{ status: 'FOUND', results: { emails: [] } }] }),
    ]);
    const client = createIcypeasClient(fastDeps(fetchFn));
    assert.deepEqual(await client.findEmail({ domainOrCompany: 'acme.com' }), {
      emails: [],
      status: 'not_found',
      reason: 'not_found',
    });
  });

  it('throws on terminal error statuses', async () => {
    for (const status of ['BAD_INPUT', 'INSUFFICIENT_FUNDS', 'ABORTED']) {
      const { fetchFn } = scriptedFetch([
        () => json({ success: true, item: { _id: 'err', status: 'NONE' } }),
        () => json({ success: true, items: [{ status }] }),
      ]);
      const client = createIcypeasClient(fastDeps(fetchFn));
      await assert.rejects(() => client.findEmail({ domainOrCompany: 'acme.com' }), new RegExp(status));
    }
  });

  it('caps returned email candidates at 25', async () => {
    const entries = Array.from({ length: 30 }, (_, index) => ({
      email: `ada${index}@acme.com`,
      certainty: 'ultra_sure',
    }));
    const { fetchFn } = scriptedFetch([
      () => json({ success: true, item: { _id: 'many', status: 'NONE' } }),
      () => json({ success: true, items: [{ status: 'FOUND', results: { emails: entries } }] }),
    ]);
    const client = createIcypeasClient(fastDeps(fetchFn));

    const result = await client.findEmail({ domainOrCompany: 'acme.com' });

    assert.equal(result.status, 'found');
    assert.equal(result.reason, 'found');
    assert.equal(result.emails.length, 25);
    assert.deepEqual(
      result.emails.map((candidate) => candidate.email),
      entries.slice(0, 25).map((entry) => entry.email),
    );
  });
});

describe('Icypeas find-email normalized status', () => {
  async function findEmailWithCandidate(entry: Record<string, unknown>) {
    const { fetchFn } = scriptedFetch([
      () => json({ success: true, item: { _id: 'status-1', status: 'NONE' } }),
      () =>
        json({
          success: true,
          items: [{ status: 'FOUND', results: { emails: [entry] } }],
        }),
    ]);
    const client = createIcypeasClient(fastDeps(fetchFn));
    return client.findEmail({ domainOrCompany: 'acme.com' });
  }

  const cases: Array<[string, string, string, NormalizedEmailStatus]> = [
    ['ultra_sure', 'ultra_sure', 'ultra_sure', 'verified'],
    ['very_sure', 'very_sure', 'very_sure', 'verified'],
    ['probable', 'probable', 'probable', 'risky'],
    ['undeliverable', 'undeliverable', 'undeliverable', 'invalid'],
    ['not_found', 'not_found', 'not_found', 'unknown'],
    ['unrecognized value', 'mystery', 'mystery', 'unknown'],
    ['empty string', '', '', 'unknown'],
    ['whitespace-only string', '   ', '', 'unknown'],
  ];

  for (const [label, rawCertainty, expectedCertainty, expectedStatus] of cases) {
    it(`normalizes ${label} certainty to ${expectedStatus} and preserves raw certainty`, async () => {
      const result = await findEmailWithCandidate({
        email: 'ada@acme.com',
        certainty: rawCertainty,
      });

      assert.deepEqual(result, {
        status: 'found',
        reason: 'found',
        emails: [
          {
            email: 'ada@acme.com',
            status: expectedStatus,
            certainty: expectedCertainty,
          },
        ],
      });
    });
  }

  it('maps missing certainty to status unknown and preserves mxProvider when present', async () => {
    const result = await findEmailWithCandidate({
      email: 'ada@acme.com',
      mxProvider: 'google',
    });

    assert.deepEqual(result, {
      status: 'found',
      reason: 'found',
      emails: [
        {
          email: 'ada@acme.com',
          status: 'unknown',
          certainty: '',
          mxProvider: 'google',
        },
      ],
    });
  });

  it('maps non-string certainty to status unknown', async () => {
    const result = await findEmailWithCandidate({
      email: 'ada@acme.com',
      certainty: 42,
    });

    assert.deepEqual(result, {
      status: 'found',
      reason: 'found',
      emails: [{ email: 'ada@acme.com', status: 'unknown', certainty: '' }],
    });
  });
});

describe('Icypeas phone search', () => {
  it('returns phones for a successful email lookup', async () => {
    const { fetchFn, requests } = scriptedFetch([
      () =>
        json({
          success: true,
          status: 'FOUND',
          phones: ['+15551234567', '+15557654321'],
          searchId: 'phone-1',
        }),
    ]);
    const client = createIcypeasClient(fastDeps(fetchFn));

    const result = await client.findPhone({ email: 'ada@acme.com' });

    assert.deepEqual(result, {
      phones: ['+15551234567', '+15557654321'],
      status: 'found',
      reason: 'found',
    });
    assert.equal(requests[0].url, `${ICYPEAS_API_BASE_URL}/sync/phone-search`);
    assert.deepEqual(requests[0].body, { email: 'ada@acme.com' });
  });

  it('sends profileUrl when looking up by profile', async () => {
    const { fetchFn, requests } = scriptedFetch([
      () => json({ success: true, status: 'NOT_FOUND', phones: [], searchId: 'phone-2' }),
    ]);
    const client = createIcypeasClient(fastDeps(fetchFn));

    const result = await client.findPhone({ profileUrl: 'https://linkedin.com/in/ada' });

    assert.deepEqual(result, { phones: [], status: 'not_found', reason: 'not_found' });
    assert.deepEqual(requests[0].body, { profileUrl: 'https://linkedin.com/in/ada' });
  });

  it('returns not_found when FOUND has no usable phones after filtering', async () => {
    const { fetchFn } = scriptedFetch([
      () =>
        json({
          success: true,
          status: 'FOUND',
          phones: ['', '   ', 123, null],
          searchId: 'phone-empty-found',
        }),
    ]);
    const client = createIcypeasClient(fastDeps(fetchFn));

    assert.deepEqual(await client.findPhone({ email: 'ada@acme.com' }), {
      phones: [],
      status: 'not_found',
      reason: 'not_found',
    });
  });

  it('caps returned phones at 25', async () => {
    const phones = Array.from({ length: 30 }, (_, index) => `+1555000${String(index).padStart(4, '0')}`);
    const { fetchFn } = scriptedFetch([
      () => json({ success: true, status: 'FOUND', phones, searchId: 'phone-many' }),
    ]);
    const client = createIcypeasClient(fastDeps(fetchFn));

    assert.deepEqual(await client.findPhone({ email: 'ada@acme.com' }), {
      phones: phones.slice(0, 25),
      status: 'found',
      reason: 'found',
    });
  });

  it('throws a formatted validation error for success:false with validationErrors', async () => {
    const { fetchFn } = scriptedFetch([
      () =>
        json({
          success: false,
          validationErrors: [
            { field: 'email', humanReadableMessage: 'Invalid email address' },
          ],
        }),
    ]);
    const client = createIcypeasClient(fastDeps(fetchFn));

    await assert.rejects(
      () => client.findPhone({ email: 'nope' }),
      (err: Error) => {
        assert.match(err.message, /email/);
        assert.match(err.message, /Invalid email address/);
        assert.equal(err.message.includes(TEST_KEY), false);
        return true;
      },
    );
  });

  it('throws a service unavailable error for success:false without validationErrors', async () => {
    const { fetchFn } = scriptedFetch([() => json({ success: false })]);
    const client = createIcypeasClient(fastDeps(fetchFn));

    await assert.rejects(() => client.findPhone({ email: 'a@b.com' }), /service unavailable/i);
  });

  it('throws a clean validation error for HTTP 422 PhoneFinderValidationError', async () => {
    const { fetchFn } = scriptedFetch([
      () =>
        json(
          {
            error: 'PhoneFinderValidationError',
            validationErrors: [{ field: 'profileUrl', message: 'Not a valid profile URL' }],
          },
          422,
        ),
    ]);
    const client = createIcypeasClient(fastDeps(fetchFn));

    await assert.rejects(
      () => client.findPhone({ profileUrl: 'bad' }),
      (err: Error) => {
        assert.match(err.message, /profileUrl/);
        assert.match(err.message, /Not a valid profile URL/);
        assert.equal(err.message.includes(TEST_KEY), false);
        return true;
      },
    );
  });
});

describe('Icypeas find people', () => {
  it('forwards explicit pagination and returns normalized leads', async () => {
    const rawLeads = [
      {
        firstname: ' Ada ',
        lastname: ' Lovelace ',
        headline: ' Countess of Computing ',
        profileUrl: ' https://linkedin.com/in/ada ',
        lastJobTitle: ' Engineer ',
        lastCompanyName: ' Acme ',
        lastCompanyWebsite: ' https://acme.com ',
        lastCompanyUrl: ' https://linkedin.com/company/acme ',
        address: ' London ',
        description: 'Unused raw field',
      },
    ];
    const { fetchFn, requests } = scriptedFetch([
      () =>
        json({
          success: true,
          total: 42,
          leads: rawLeads,
          pagination: { size: 10, token: 'next-page' },
        }),
    ]);
    const client = createIcypeasClient(fastDeps(fetchFn));

    const result = await client.findPeople({
      query: { include: [{ key: 'company', value: 'Acme' }] },
      pagination: { size: 10, token: 'page-token' },
    });

    assert.deepEqual(result, {
      leads: [
        {
          fullName: 'Ada Lovelace',
          firstName: 'Ada',
          lastName: 'Lovelace',
          headline: 'Countess of Computing',
          profileUrl: 'https://linkedin.com/in/ada',
          jobTitle: 'Engineer',
          companyName: 'Acme',
          companyWebsite: 'https://acme.com',
          companyLinkedin: 'https://linkedin.com/company/acme',
          location: 'London',
        },
      ],
      total: 42,
      pagination: { size: 10, token: 'next-page' },
    });
    assert.equal(requests[0].url, `${ICYPEAS_API_BASE_URL}/find-people`);
    assert.deepEqual(requests[0].body, {
      query: { include: [{ key: 'company', value: 'Acme' }] },
      pagination: { size: 10, token: 'page-token' },
    });
  });

  it('normalizes missing lead fields to empty strings and supports already-normalized aliases', async () => {
    const { fetchFn } = scriptedFetch([
      () =>
        json({
          success: true,
          total: 2,
          leads: [
            { firstname: 'Grace', lastname: 'Hopper' },
            {
              fullName: 'Alan Turing',
              firstName: 'Alan',
              lastName: 'Turing',
              headline: 'Cryptanalyst',
              profileUrl: 'https://linkedin.com/in/alan',
              jobTitle: 'Mathematician',
              companyName: 'Bletchley',
              companyWebsite: 'https://bletchley.example',
              companyLinkedin: 'https://linkedin.com/company/bletchley',
              location: 'London',
            },
          ],
        }),
    ]);
    const client = createIcypeasClient(fastDeps(fetchFn));

    const result = await client.findPeople({
      query: { currentCompanyName: { include: ['Acme'] } },
      pagination: { size: 2 },
    });

    assert.deepEqual(result.leads, [
      {
        fullName: 'Grace Hopper',
        firstName: 'Grace',
        lastName: 'Hopper',
        headline: '',
        profileUrl: '',
        jobTitle: '',
        companyName: '',
        companyWebsite: '',
        companyLinkedin: '',
        location: '',
      },
      {
        fullName: 'Alan Turing',
        firstName: 'Alan',
        lastName: 'Turing',
        headline: 'Cryptanalyst',
        profileUrl: 'https://linkedin.com/in/alan',
        jobTitle: 'Mathematician',
        companyName: 'Bletchley',
        companyWebsite: 'https://bletchley.example',
        companyLinkedin: 'https://linkedin.com/company/bletchley',
        location: 'London',
      },
    ]);
  });

  it('omits token from pagination when absent and returns null pagination if absent', async () => {
    const { fetchFn, requests } = scriptedFetch([
      () => json({ success: true, total: 0, leads: [] }),
    ]);
    const client = createIcypeasClient(fastDeps(fetchFn));

    const result = await client.findPeople({
      query: { include: [] },
      pagination: { size: 25 },
    });

    assert.deepEqual(result, { leads: [], total: 0, pagination: null });
    assert.deepEqual(requests[0].body, {
      query: { include: [] },
      pagination: { size: 25 },
    });
    assert.equal('token' in ((requests[0].body as { pagination: object }).pagination), false);
  });

  it('throws readable validation errors for HTTP 200 success:false validationErrors', async () => {
    const { fetchFn } = scriptedFetch([
      () =>
        json({
          success: false,
          validationErrors: [
            {
              field: 'pagination.size',
              humanReadableMessage: 'Size must be between 1 and 25',
            },
          ],
        }),
    ]);
    const client = createIcypeasClient(fastDeps(fetchFn));

    await assert.rejects(
      () => client.findPeople({ query: { include: [] }, pagination: { size: 10 } }),
      (err: Error) => {
        assert.match(err.message, /pagination\.size/);
        assert.match(err.message, /Size must be between 1 and 25/);
        return true;
      },
    );
  });

  it('throws a clean error when success is not strictly true', async () => {
    const { fetchFn } = scriptedFetch([() => json({ total: 0, leads: [] })]);
    const client = createIcypeasClient(fastDeps(fetchFn));
    await assert.rejects(
      () => client.findPeople({ query: { include: [] }, pagination: { size: 10 } }),
      /malformed|unexpected|success/i,
    );
  });
});

describe('Icypeas error handling and sanitization', () => {
  it('maps HTTP 401 to a message that tells the operator to check ICYPEAS_API_KEY without leaking the key', async () => {
    const { fetchFn } = scriptedFetch([() => json({ success: false }, 401)]);
    const client = createIcypeasClient(fastDeps(fetchFn));

    await assert.rejects(
      () => client.findPhone({ email: 'a@b.com' }),
      (err: Error) => {
        assert.match(err.message, /401/);
        assert.match(err.message, /ICYPEAS_API_KEY/);
        assert.equal(err.message.includes(TEST_KEY), false);
        return true;
      },
    );
  });

  it('maps HTTP 429, other non-ok statuses, network errors, and request timeouts to clean messages', async () => {
    const rateLimited = createIcypeasClient(
      fastDeps(scriptedFetch([() => json({}, 429)]).fetchFn),
    );
    await assert.rejects(() => rateLimited.findPhone({ email: 'a@b.com' }), /rate limit exceeded \(429\)/);

    const serverError = createIcypeasClient(
      fastDeps(scriptedFetch([() => json({}, 500)]).fetchFn),
    );
    await assert.rejects(() => serverError.findPhone({ email: 'a@b.com' }), /Icypeas HTTP 500/);

    const networkError = createIcypeasClient(
      fastDeps((async () => {
        throw new Error('socket hang up');
      }) as unknown as typeof fetch),
    );
    await assert.rejects(
      () => networkError.findPhone({ email: 'a@b.com' }),
      /network/i,
    );

    const timeoutError = createIcypeasClient(
      fastDeps((async () => {
        const err = new Error('The operation was aborted due to timeout');
        err.name = 'TimeoutError';
        throw err;
      }) as unknown as typeof fetch),
    );
    await assert.rejects(
      () => timeoutError.findPhone({ email: 'a@b.com' }),
      /timed out/i,
    );
  });

  it('redacts the API key from caught fetch errors', async () => {
    const leakyFetch = (async () => {
      throw new Error(`connection failed for key ${TEST_KEY}`);
    }) as unknown as typeof fetch;
    const client = createIcypeasClient(fastDeps(leakyFetch));

    await assert.rejects(
      () => client.findPhone({ email: 'a@b.com' }),
      (err: Error) => {
        assert.equal(err.message.includes(TEST_KEY), false);
        assert.match(err.message, /network/i);
        return true;
      },
    );
  });

  it('rejects malformed JSON responses cleanly', async () => {
    const { fetchFn } = scriptedFetch([
      () => new Response('not-json', { status: 200 }),
    ]);
    const client = createIcypeasClient(fastDeps(fetchFn));
    await assert.rejects(
      () => client.findPhone({ email: 'a@b.com' }),
      /malformed/i,
    );
  });
});

describe('Icypeas provider wrappers', () => {
  it('checks ICYPEAS_API_KEY (trimmed) for configuration and reads it at run time', async () => {
    const clock = fakeClock();
    const { fetchFn, requests } = scriptedFetch([
      () => json({ success: true, status: 'NOT_FOUND', phones: [], searchId: 'p' }),
    ]);
    const phone = createIcypeasFindPhoneProvider({
      clientDeps: { fetch: fetchFn, now: clock.now, sleep: clock.sleep },
    });
    assert.equal(phone.name, 'icypeas');
    assert.equal(phone.isConfigured({}), false);
    assert.equal(phone.isConfigured({ ICYPEAS_API_KEY: '   ' }), false);
    assert.equal(phone.isConfigured({ ICYPEAS_API_KEY: '  key  ' }), true);

    const result = await phone.run(
      { email: 'a@b.com' },
      { ICYPEAS_API_KEY: '  trimmed-key  ' },
    );
    assert.deepEqual(result, { phones: [], status: 'not_found', reason: 'not_found' });
    assert.equal(requests[0].headers.authorization, 'trimmed-key');
  });

  it('exposes the expected provider names for all four Icypeas routes', () => {
    assert.equal(createIcypeasVerifyEmailProvider().name, 'icypeas');
    assert.equal(createIcypeasFindEmailProvider().name, 'icypeas');
    assert.equal(createIcypeasFindPhoneProvider().name, 'icypeas');
    assert.equal(createIcypeasFindPeopleProvider().name, 'icypeas');
  });

  it('runs email and people provider wrappers through their clients', async () => {
    const clock = fakeClock();
    const { fetchFn } = scriptedFetch([
      () => json({ success: true, item: { _id: 'e', status: 'NONE' } }),
      () =>
        json({
          success: true,
          items: [
            {
              status: 'FOUND',
              results: { emails: [{ email: 'a@b.com', certainty: 'ultra_sure' }] },
            },
          ],
        }),
      () => json({ success: false, validationErrors: [{ field: 'query', message: 'bad' }] }),
    ]);
    const deps = { clientDeps: { fetch: fetchFn, now: clock.now, sleep: clock.sleep } };
    const email = createIcypeasFindEmailProvider(deps);
    const people = createIcypeasFindPeopleProvider(deps);
    const env = { ICYPEAS_API_KEY: TEST_KEY };

    assert.deepEqual(await email.run({ domainOrCompany: 'acme.com' }, env), {
      status: 'found',
      reason: 'found',
      emails: [{ email: 'a@b.com', status: 'verified', certainty: 'ultra_sure' }],
    });
    await assert.rejects(
      () => people.run({ query: { include: [] }, pagination: { size: 10 } }, env),
      /query.*bad|bad/i,
    );
  });
});
