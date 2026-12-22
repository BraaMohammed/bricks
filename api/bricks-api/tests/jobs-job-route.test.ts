import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { JobPostingResponse } from '../lib/jobs/types';
import { createJobPostingHandler, type JobPostingDeps } from '../lib/jobs/job';
import type { DnsLookupFn } from '../lib/jobs/public-url';
import { json, postJson, postRaw, recorded, type RecordedRequest } from './provider-test-helpers';
import * as jobRoute from '../app/api/jobs/job/route';

const NOW = new Date('2026-12-22T12:00:00.000Z');

const publicDns: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }];

type FetchHandler = (request: RecordedRequest) => Response | Promise<Response>;

function routedFetch(handler: FetchHandler) {
  const requests: RecordedRequest[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = recorded(input, init);
    requests.push(request);
    return handler(request);
  }) as unknown as typeof fetch;
  return { fetchFn, requests };
}

function htmlResponse(
  html: string,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers },
  });
}

function expectJsonCors(response: Response): void {
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(response.headers.get('Access-Control-Allow-Methods'), 'GET, POST, OPTIONS');
  assert.match(response.headers.get('Content-Type') ?? '', /application\/json/);
}

function makeHandler(fetchFn: typeof fetch, overrides: Partial<JobPostingDeps> = {}) {
  return createJobPostingHandler({
    fetchFn,
    env: {},
    now: NOW,
    dnsLookup: publicDns,
    selfBaseUrl: 'http://127.0.0.1:3000',
    ...overrides,
  });
}

describe('POST /api/jobs/job validation', () => {
  it('returns 400 for malformed or unsafe URLs without fetching', async () => {
    let fetchCalls = 0;
    const handler = createJobPostingHandler({
      env: {},
      now: NOW,
      dnsLookup: publicDns,
      fetchFn: (async () => {
        fetchCalls += 1;
        return json({});
      }) as unknown as typeof fetch,
    });

    const cases: unknown[] = [
      [],
      'not-an-object',
      null,
      {},
      { url: 123 },
      { url: '   ' },
      { url: 'not-a-url' },
      { url: 'ftp://example.com/job' },
      { url: 'file:///etc/passwd' },
      { url: 'javascript:alert(1)' },
      { url: 'https://user:pass@example.com/job' },
      { url: 'http://localhost:3000/job' },
      { url: 'http://127.0.0.1/job' },
      { url: 'http://10.0.0.5/job' },
      { url: 'http://172.16.0.1/job' },
      { url: 'http://192.168.1.10/job' },
      { url: 'http://169.254.169.254/latest/meta-data' },
      { url: 'http://100.64.0.1/job' },
      { url: 'http://0.0.0.0/job' },
      { url: 'http://[::1]/job' },
      { url: 'http://[fe80::1]/job' },
      { url: 'http://[fd12:3456::1]/job' },
      { url: 'http://printer.local/job' },
      { url: 'http://service.internal/job' },
    ];

    for (const body of cases) {
      const { response, json: payload } = await postJson<{ error?: string }>(handler, body);
      assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(body)}`);
      assert.equal(typeof payload.error, 'string');
      assert.ok((payload.error ?? '').length > 0);
      expectJsonCors(response);
    }

    const raw = await postRaw<{ error?: string }>(handler, '{not json');
    assert.equal(raw.response.status, 400);
    assert.equal(typeof raw.json.error, 'string');
    assert.equal(fetchCalls, 0);
  });

  it('returns 400 when DNS resolves to a private address or resolution fails', async () => {
    let fetchCalls = 0;
    const fetchFn = (async () => {
      fetchCalls += 1;
      return json({});
    }) as unknown as typeof fetch;

    const privateHandler = createJobPostingHandler({
      env: {},
      now: NOW,
      fetchFn,
      dnsLookup: async () => [{ address: '10.0.0.5', family: 4 }],
    });
    const privateResult = await postJson<{ error?: string }>(privateHandler, {
      url: 'https://careers.example.com/job/1',
    });
    assert.equal(privateResult.response.status, 400);
    assert.match(privateResult.json.error ?? '', /non-public/i);

    const mixedHandler = createJobPostingHandler({
      env: {},
      now: NOW,
      fetchFn,
      dnsLookup: async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '192.168.0.5', family: 4 },
      ],
    });
    const mixedResult = await postJson<{ error?: string }>(mixedHandler, {
      url: 'https://careers.example.com/job/1',
    });
    assert.equal(mixedResult.response.status, 400);
    assert.match(mixedResult.json.error ?? '', /non-public/i);

    const failedDnsHandler = createJobPostingHandler({
      env: {},
      now: NOW,
      fetchFn,
      dnsLookup: async () => {
        throw new Error('ENOTFOUND');
      },
    });
    const failedResult = await postJson<{ error?: string }>(failedDnsHandler, {
      url: 'https://careers.example.com/job/1',
    });
    assert.equal(failedResult.response.status, 400);
    assert.match(failedResult.json.error ?? '', /could not be resolved/i);
    assert.equal(fetchCalls, 0);
  });
});

describe('POST /api/jobs/job ATS resolution', () => {
  it('maps an open Greenhouse job from the official job endpoint', async () => {
    const longHtml = `&lt;p&gt;${'X'.repeat(9000)}&lt;/p&gt;`;
    const fixture = {
      id: 123,
      title: 'Staff Engineer',
      absolute_url: 'https://job-boards.greenhouse.io/acme/jobs/123',
      location: { name: 'Remote' },
      first_published: '2026-12-20T12:00:00Z',
      updated_at: '2026-12-21T12:00:00Z',
      content: longHtml,
    };
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === 'https://boards-api.greenhouse.io/v1/boards/acme/jobs/123') {
        return json(fixture);
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const inputUrl = 'https://job-boards.greenhouse.io/acme/jobs/123';
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });

    assert.equal(response.status, 200);
    expectJsonCors(response);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'https://boards-api.greenhouse.io/v1/boards/acme/jobs/123');
    assert.equal(body.status, 'open');
    assert.equal(body.method, 'ats-api');
    assert.equal(body.error, null);
    assert.deepEqual(body.ats, { type: 'greenhouse', slug: 'acme', job_id: '123' });
    const job = body.job!;
    assert.equal(job.source, 'greenhouse');
    assert.equal(job.source_id, '123');
    assert.equal(job.company, 'Acme');
    assert.equal(job.title, 'Staff Engineer');
    assert.equal(job.url, inputUrl);
    assert.equal(job.apply_url, 'https://job-boards.greenhouse.io/acme/jobs/123');
    assert.equal(job.location_raw, 'Remote');
    assert.equal(job.workplace_type, null);
    assert.equal(job.employment_type, null);
    assert.equal(job.salary_min, null);
    assert.equal(job.salary_max, null);
    assert.equal(job.salary_currency, null);
    assert.equal(job.salary_period, null);
    assert.equal(job.published_at, '2026-12-20T12:00:00.000Z');
    assert.equal(job.description_html, `<p>${'X'.repeat(9000)}</p>`);
    assert.equal(job.fetched_at, NOW.toISOString());
  });

  it('accepts a wrapped Greenhouse job payload', async () => {
    const { fetchFn } = routedFetch((request) => {
      if (request.url === 'https://boards-api.greenhouse.io/v1/boards/acme/jobs/55') {
        return json({
          job: {
            id: '55',
            title: 'Wrapped Role',
            absolute_url: 'https://job-boards.greenhouse.io/acme/jobs/55',
            content: '&lt;p&gt;Wrapped&lt;/p&gt;',
          },
        });
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: 'https://job-boards.greenhouse.io/acme/jobs/55',
    });
    assert.equal(response.status, 200);
    assert.equal(body.status, 'open');
    assert.equal(body.job?.title, 'Wrapped Role');
    assert.equal(body.job?.description_html, '<p>Wrapped</p>');
  });

  it('returns closed for Greenhouse 404 and 410 with HTTP 200', async () => {
    for (const status of [404, 410]) {
      const { fetchFn, requests } = routedFetch(() => json({ error: 'missing' }, status));
      const handler = makeHandler(fetchFn);
      const { response, json: body } = await postJson<JobPostingResponse>(handler, {
        url: `https://job-boards.greenhouse.io/acme/jobs/${status}`,
      });
      assert.equal(response.status, 200);
      expectJsonCors(response);
      assert.equal(requests.length, 1);
      assert.deepEqual(body, {
        status: 'closed',
        method: 'ats-api',
        ats: { type: 'greenhouse', slug: 'acme', job_id: String(status) },
        job: null,
        error: `Posting not found (HTTP ${status})`,
      });
    }
  });

  it('maps an open Lever job with full description sections', async () => {
    const fixture = {
      id: 'uuid-1',
      text: 'Lever Role',
      hostedUrl: 'https://jobs.lever.co/acme/uuid-1',
      applyUrl: 'https://jobs.lever.co/acme/uuid-1/apply',
      createdAt: Date.parse('2026-12-18T12:00:00.000Z'),
      categories: { location: 'Paris', commitment: 'Full-time' },
      workplaceType: 'Onsite',
      description: '<p>Lever description</p>',
      lists: [{ text: 'Nice to have', content: '<ul><li>Go</li></ul>' }],
      additional: '<p>Extra info</p>',
    };
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === 'https://api.lever.co/v0/postings/acme/uuid-1') {
        return json(fixture);
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const inputUrl = 'https://jobs.lever.co/acme/uuid-1';
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    assert.equal(requests.length, 1);
    assert.equal(body.status, 'open');
    assert.equal(body.method, 'ats-api');
    assert.equal(body.error, null);
    assert.deepEqual(body.ats, { type: 'lever', slug: 'acme', job_id: 'uuid-1' });
    const job = body.job!;
    assert.equal(job.source, 'lever');
    assert.equal(job.source_id, 'uuid-1');
    assert.equal(job.company, 'Acme');
    assert.equal(job.title, 'Lever Role');
    assert.equal(job.url, inputUrl);
    assert.equal(job.apply_url, fixture.applyUrl);
    assert.equal(job.location_raw, 'Paris');
    assert.equal(job.workplace_type, 'onsite');
    assert.equal(job.employment_type, 'Full-time');
    assert.equal(job.published_at, '2026-12-18T12:00:00.000Z');
    assert.equal(
      job.description_html,
      '<p>Lever description</p>\n<h3>Nice to have</h3>\n<ul><li>Go</li></ul>\n<p>Extra info</p>',
    );
  });

  it('handles Lever EU host and 404 detail fallback to the board list', async () => {
    const fixture = {
      id: 'uuid-eu',
      text: 'EU Role',
      hostedUrl: 'https://jobs.eu.lever.co/acme/uuid-eu',
      applyUrl: 'https://jobs.eu.lever.co/acme/uuid-eu/apply',
      createdAt: Date.parse('2026-12-18T12:00:00.000Z'),
      categories: { location: 'Amsterdam', commitment: 'Full-time' },
      description: '<p>EU role</p>',
    };
    const eu = routedFetch((request) => {
      if (request.url === 'https://api.eu.lever.co/v0/postings/acme/uuid-eu') {
        return json(fixture);
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const euHandler = makeHandler(eu.fetchFn);
    const euResult = await postJson<JobPostingResponse>(euHandler, {
      url: 'https://jobs.eu.lever.co/acme/uuid-eu',
    });
    assert.equal(euResult.response.status, 200);
    assert.equal(euResult.json.status, 'open');
    assert.equal(euResult.json.job?.source_id, 'uuid-eu');
    assert.equal(eu.requests[0].url, 'https://api.eu.lever.co/v0/postings/acme/uuid-eu');

    const listFixture = {
      ...fixture,
      id: 'uuid-list',
      hostedUrl: 'https://jobs.lever.co/acme/uuid-list',
      applyUrl: 'https://jobs.lever.co/acme/uuid-list/apply',
    };
    const fallback = routedFetch((request) => {
      if (request.url === 'https://api.lever.co/v0/postings/acme/uuid-list') {
        return json({ error: 'missing' }, 404);
      }
      if (request.url === 'https://api.lever.co/v0/postings/acme?mode=json') {
        return json([listFixture]);
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const fallbackHandler = makeHandler(fallback.fetchFn);
    const fallbackResult = await postJson<JobPostingResponse>(fallbackHandler, {
      url: 'https://jobs.lever.co/acme/uuid-list',
    });
    assert.equal(fallbackResult.response.status, 200);
    assert.equal(fallbackResult.json.status, 'open');
    assert.equal(fallbackResult.json.method, 'ats-api');
    assert.equal(fallbackResult.json.job?.source_id, 'uuid-list');
    assert.equal(fallbackResult.json.job?.description_html, '<p>EU role</p>');
    assert.deepEqual(
      fallback.requests.map((request) => request.url),
      [
        'https://api.lever.co/v0/postings/acme/uuid-list',
        'https://api.lever.co/v0/postings/acme?mode=json',
      ],
    );
  });

  it('returns closed for Lever 404/410 and missing board postings', async () => {
    const gone = routedFetch(() => json({ error: 'gone' }, 410));
    const goneHandler = makeHandler(gone.fetchFn);
    const goneResult = await postJson<JobPostingResponse>(goneHandler, {
      url: 'https://jobs.lever.co/acme/uuid-gone',
    });
    assert.equal(goneResult.response.status, 200);
    assert.deepEqual(goneResult.json, {
      status: 'closed',
      method: 'ats-api',
      ats: { type: 'lever', slug: 'acme', job_id: 'uuid-gone' },
      job: null,
      error: 'Posting not found (HTTP 410)',
    });
    assert.equal(gone.requests.length, 1);

    const missing = routedFetch((request) => {
      if (request.url === 'https://api.lever.co/v0/postings/acme/uuid-missing') {
        return json({}, 404);
      }
      if (request.url.startsWith('https://api.lever.co/v0/postings/acme?')) return json({}, 404);
      if (request.url.startsWith('https://api.eu.lever.co/v0/postings/acme?')) return json({}, 404);
      throw new Error(`unexpected url ${request.url}`);
    });
    const missingHandler = makeHandler(missing.fetchFn);
    const missingResult = await postJson<JobPostingResponse>(missingHandler, {
      url: 'https://jobs.lever.co/acme/uuid-missing',
    });
    assert.equal(missingResult.response.status, 200);
    assert.equal(missingResult.json.status, 'closed');
    assert.equal(missingResult.json.method, 'ats-api');
    assert.equal(missingResult.json.job, null);
    assert.match(missingResult.json.error ?? '', /Posting not found \(HTTP 404\)/);

    const absent = routedFetch((request) => {
      if (request.url === 'https://api.lever.co/v0/postings/acme/uuid-absent') {
        return json({}, 404);
      }
      if (request.url === 'https://api.lever.co/v0/postings/acme?mode=json') {
        return json([{ id: 'other-job', text: 'Other' }]);
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const absentHandler = makeHandler(absent.fetchFn);
    const absentResult = await postJson<JobPostingResponse>(absentHandler, {
      url: 'https://jobs.lever.co/acme/uuid-absent',
    });
    assert.equal(absentResult.json.status, 'closed');
    assert.equal(absentResult.json.method, 'ats-api');
    assert.match(absentResult.json.error ?? '', /Lever board/);
  });

  it('maps an open Ashby job from the board listing', async () => {
    const fixture = {
      jobs: [
        { id: 'other', title: 'Other', jobUrl: 'https://jobs.ashbyhq.com/acme/other' },
        {
          id: 'job-1',
          title: 'Ashby Role',
          location: 'Remote',
          secondaryLocations: [{ location: 'EU' }],
          isRemote: true,
          workplaceType: 'Remote',
          employmentType: 'FullTime',
          publishedAt: '2026-12-17T09:30:00.000Z',
          jobUrl: 'https://jobs.ashbyhq.com/acme/job-1',
          applyUrl: 'https://jobs.ashbyhq.com/acme/job-1/apply',
          descriptionHtml: '<p>Ashby full description</p>',
          compensation: {
            summaryComponents: [
              {
                compensationType: 'Salary',
                currencyCode: 'EUR',
                minValue: 90000,
                maxValue: 110000,
                interval: 'YEAR',
              },
            ],
          },
        },
      ],
    };
    const { fetchFn, requests } = routedFetch((request) => {
      if (
        request.url ===
        'https://api.ashbyhq.com/posting-api/job-board/acme?includeCompensation=true'
      ) {
        return json(fixture);
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const inputUrl = 'https://jobs.ashbyhq.com/acme/job-1/application';
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    assert.equal(requests.length, 1);
    assert.equal(body.status, 'open');
    assert.equal(body.method, 'ats-api');
    assert.equal(body.error, null);
    assert.deepEqual(body.ats, { type: 'ashby', slug: 'acme', job_id: 'job-1' });
    const job = body.job!;
    assert.equal(job.source, 'ashby');
    assert.equal(job.source_id, 'job-1');
    assert.equal(job.company, 'Acme');
    assert.equal(job.title, 'Ashby Role');
    assert.equal(job.url, inputUrl);
    assert.equal(job.apply_url, 'https://jobs.ashbyhq.com/acme/job-1/apply');
    assert.equal(job.location_raw, 'Remote, EU');
    assert.equal(job.workplace_type, 'remote');
    assert.equal(job.employment_type, 'FullTime');
    assert.equal(job.salary_min, 90000);
    assert.equal(job.salary_max, 110000);
    assert.equal(job.salary_currency, 'EUR');
    assert.equal(job.salary_period, 'year');
    assert.equal(job.published_at, '2026-12-17T09:30:00.000Z');
    assert.equal(job.description_html, '<p>Ashby full description</p>');
  });

  it('returns closed for Ashby board 404 and missing job id', async () => {
    const missingBoard = routedFetch(() => json({}, 404));
    const missingBoardHandler = makeHandler(missingBoard.fetchFn);
    const missingBoardResult = await postJson<JobPostingResponse>(missingBoardHandler, {
      url: 'https://jobs.ashbyhq.com/acme/job-404',
    });
    assert.equal(missingBoardResult.response.status, 200);
    assert.deepEqual(missingBoardResult.json, {
      status: 'closed',
      method: 'ats-api',
      ats: { type: 'ashby', slug: 'acme', job_id: 'job-404' },
      job: null,
      error: 'Posting not found (HTTP 404)',
    });

    const missingJob = routedFetch(() => json({ jobs: [{ id: 'other', title: 'Other' }] }));
    const missingJobHandler = makeHandler(missingJob.fetchFn);
    const missingJobResult = await postJson<JobPostingResponse>(missingJobHandler, {
      url: 'https://jobs.ashbyhq.com/acme/job-gone',
    });
    assert.equal(missingJobResult.response.status, 200);
    assert.equal(missingJobResult.json.status, 'closed');
    assert.equal(missingJobResult.json.method, 'ats-api');
    assert.equal(missingJobResult.json.job, null);
    assert.match(missingJobResult.json.error ?? '', /Ashby board/);
  });

  it('maps an open Workable job from the widget account', async () => {
    const fixture = {
      name: 'Acme',
      jobs: [
        {
          shortcode: 'abc123',
          title: 'Workable Role',
          url: 'https://apply.workable.com/acme/j/abc123',
          application_url: 'https://apply.workable.com/acme/j/abc123/apply',
          employment_type: 'Full-time',
          telecommuting: true,
          city: 'Austin',
          state: 'Texas',
          country: 'United States',
          published_on: '2026-12-15',
          description: '<p>Workable full description</p>',
        },
      ],
    };
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === 'https://apply.workable.com/api/v1/widget/accounts/acme?details=true') {
        return json(fixture);
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const inputUrl = 'https://apply.workable.com/acme/j/abc123';
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    assert.equal(requests.length, 1);
    assert.equal(body.status, 'open');
    assert.equal(body.method, 'ats-api');
    assert.equal(body.error, null);
    assert.deepEqual(body.ats, { type: 'workable', slug: 'acme', job_id: 'abc123' });
    const job = body.job!;
    assert.equal(job.source, 'workable');
    assert.equal(job.source_id, 'abc123');
    assert.equal(job.company, 'Acme');
    assert.equal(job.title, 'Workable Role');
    assert.equal(job.url, inputUrl);
    assert.equal(job.apply_url, 'https://apply.workable.com/acme/j/abc123/apply');
    assert.equal(job.location_raw, 'Austin, Texas, United States');
    assert.equal(job.workplace_type, 'remote');
    assert.equal(job.employment_type, 'Full-time');
    assert.equal(job.published_at, '2026-12-15T00:00:00.000Z');
    assert.equal(job.description_html, '<p>Workable full description</p>');
    assert.equal(job.salary_min, null);
  });

  it('returns closed for Workable account 404 and missing shortcode', async () => {
    const missingBoard = routedFetch(() => json({}, 404));
    const missingBoardHandler = makeHandler(missingBoard.fetchFn);
    const missingBoardResult = await postJson<JobPostingResponse>(missingBoardHandler, {
      url: 'https://apply.workable.com/acme/j/abc404',
    });
    assert.equal(missingBoardResult.response.status, 200);
    assert.deepEqual(missingBoardResult.json, {
      status: 'closed',
      method: 'ats-api',
      ats: { type: 'workable', slug: 'acme', job_id: 'abc404' },
      job: null,
      error: 'Posting not found (HTTP 404)',
    });

    const missingJob = routedFetch(() =>
      json({ name: 'Acme', jobs: [{ shortcode: 'other', title: 'Other' }] }),
    );
    const missingJobHandler = makeHandler(missingJob.fetchFn);
    const missingJobResult = await postJson<JobPostingResponse>(missingJobHandler, {
      url: 'https://apply.workable.com/acme/j/abc-gone',
    });
    assert.equal(missingJobResult.response.status, 200);
    assert.equal(missingJobResult.json.status, 'closed');
    assert.equal(missingJobResult.json.method, 'ats-api');
    assert.equal(missingJobResult.json.job, null);
    assert.match(missingJobResult.json.error ?? '', /Workable board/);
  });

  it('falls through to the public page pipeline for Workable global shortcode URLs', async () => {
    const inputUrl = 'https://apply.workable.com/j/abc123';
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === inputUrl) return htmlResponse('not found', 404);
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(
      requests.map((request) => request.url),
      [inputUrl],
    );
    assert.deepEqual(body, {
      status: 'closed',
      method: 'none',
      job: null,
      error: 'Posting not found (HTTP 404)',
    });
  });
});

describe('POST /api/jobs/job public page JSON-LD', () => {
  it('maps a JSON-LD JobPosting with full description and structured fields', async () => {
    const description = `<div>${'D'.repeat(9000)}</div>`;
    const html = `<!doctype html><html><head><script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'JobPosting',
      identifier: { value: 'job-77' },
      title: 'JSON-LD Engineer',
      hiringOrganization: { '@type': 'Organization', name: 'Acme Corp' },
      jobLocation: {
        '@type': 'Place',
        address: {
          '@type': 'PostalAddress',
          addressLocality: 'Boston',
          addressRegion: 'MA',
          addressCountry: 'US',
        },
      },
      jobLocationType: 'TELECOMMUTE',
      employmentType: ['FULL_TIME', 'CONTRACTOR'],
      baseSalary: {
        '@type': 'MonetaryAmount',
        currency: 'USD',
        value: {
          '@type': 'QuantitativeValue',
          minValue: 120000,
          maxValue: 160000,
          unitText: 'YEAR',
        },
      },
      datePosted: '2026-12-19T08:00:00Z',
      description,
    })}</script></head><body></body></html>`;
    const inputUrl = 'https://careers.example.com/jobs/77';
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === inputUrl) return htmlResponse(html);
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });

    assert.equal(response.status, 200);
    expectJsonCors(response);
    assert.equal(requests.length, 1);
    assert.equal(body.status, 'open');
    assert.equal(body.method, 'json-ld');
    assert.equal(body.error, null);
    assert.equal(body.ats, undefined);
    const job = body.job!;
    assert.equal(job.source, 'json-ld');
    assert.equal(job.source_id, 'job-77');
    assert.equal(job.company, 'Acme Corp');
    assert.equal(job.title, 'JSON-LD Engineer');
    assert.equal(job.url, inputUrl);
    assert.equal(job.apply_url, inputUrl);
    assert.equal(job.location_raw, 'Boston, MA, US');
    assert.equal(job.workplace_type, 'remote');
    assert.equal(job.employment_type, 'FULL_TIME, CONTRACTOR');
    assert.equal(job.salary_min, 120000);
    assert.equal(job.salary_max, 160000);
    assert.equal(job.salary_currency, 'USD');
    assert.equal(job.salary_period, 'year');
    assert.equal(job.published_at, '2026-12-19T08:00:00.000Z');
    assert.equal(job.description_html, description);
    assert.equal(job.description_html?.length, description.length);
    assert.equal(job.fetched_at, NOW.toISOString());
  });

  it('tolerates bad JSON and @graph/array scripts and avoids free-text salary parsing', async () => {
    const html = `<script type="application/ld+json">{bad json</script>
<script type="application/ld+json">
[{"@type":"WebSite"},
 {"@graph":[
   {"@type":"Organization","name":"Acme"},
   {"@type":["JobPosting","Thing"],"title":"Graph Role",
    "hiringOrganization":"Fallback Co",
    "jobLocation":{"@type":"Place","address":{"addressLocality":"Denver","addressCountry":{"name":"USA"}}},
    "baseSalary":{"currency":"USD","value":"$120,000 - $140,000 per year"},
    "employmentType":"FULL_TIME",
    "description":"Plain description with <b>bold</b>",
    "datePosted":"2026-12-20"}
 ]}]
</script>`;
    const inputUrl = 'https://careers.example.com/jobs/graph';
    const { fetchFn } = routedFetch((request) => {
      if (request.url === inputUrl) return htmlResponse(html);
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    assert.equal(body.status, 'open');
    assert.equal(body.method, 'json-ld');
    const job = body.job!;
    assert.equal(job.title, 'Graph Role');
    assert.equal(job.company, 'Fallback Co');
    assert.equal(job.source_id, inputUrl);
    assert.equal(job.location_raw, 'Denver, USA');
    assert.equal(job.workplace_type, null);
    assert.equal(job.employment_type, 'FULL_TIME');
    assert.equal(job.description_html, 'Plain description with <b>bold</b>');
    assert.equal(job.published_at, '2026-12-20T00:00:00.000Z');
    assert.equal(job.salary_min, null);
    assert.equal(job.salary_max, null);
    assert.equal(job.salary_currency, null);
    assert.equal(job.salary_period, null);
  });

  it('marks a JSON-LD posting with a past validThrough as closed', async () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Expired Role',
      validThrough: '2026-12-01T00:00:00Z',
      datePosted: '2026-11-01',
      description: '<p>Expired</p>',
    })}</script>`;
    const inputUrl = 'https://careers.example.com/jobs/expired';
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === inputUrl) return htmlResponse(html);
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    assert.equal(requests.length, 1);
    assert.equal(body.status, 'closed');
    assert.equal(body.method, 'json-ld');
    assert.equal(body.error, null);
    assert.equal(body.job?.title, 'Expired Role');
    assert.equal(body.job?.source, 'json-ld');
  });

  it('returns closed for custom page 404 and 410 without scraping', async () => {
    const urls = [
      ['https://careers.example.com/missing-404', 404],
      ['https://careers.example.com/missing-410', 410],
    ] as const;
    const { fetchFn, requests } = routedFetch((request) => {
      const entry = urls.find(([url]) => url === request.url);
      if (entry) return htmlResponse('missing', entry[1]);
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    for (const [url, status] of urls) {
      const { response, json: body } = await postJson<JobPostingResponse>(handler, {
        url,
      });
      assert.equal(response.status, 200);
      assert.deepEqual(body, {
        status: 'closed',
        method: 'none',
        job: null,
        error: `Posting not found (HTTP ${status})`,
      });
    }
    assert.equal(requests.length, 2);
  });
});

describe('POST /api/jobs/job scraper fallback and redirects', () => {
  it('falls back to the public scraper when the page has no JSON-LD', async () => {
    const inputUrl = 'https://careers.example.com/jobs/88';
    const longMarkdown = `# Scraped Role\n\n${'M'.repeat(9000)}\nend`;
    let scraperBody: unknown = null;
    let scraperMethod = '';
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === inputUrl) {
        return htmlResponse('<html><body><div id="app"></div></body></html>');
      }
      if (request.url === 'http://self.test/api/fetch-page') {
        scraperMethod = request.method;
        scraperBody = request.body;
        return json({
          url: inputUrl,
          content: longMarkdown,
          title: 'Scraped Role',
          provider: 'firecrawl',
          error: null,
        });
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn, { selfBaseUrl: 'http://self.test/' });
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });

    assert.equal(response.status, 200);
    expectJsonCors(response);
    assert.deepEqual(
      requests.map((request) => request.url),
      [inputUrl, 'http://self.test/api/fetch-page'],
    );
    assert.equal(scraperMethod, 'POST');
    assert.deepEqual(scraperBody, { url: inputUrl });
    assert.equal(body.status, 'unknown');
    assert.equal(body.method, 'scraper');
    assert.equal(
      body.error,
      'Page fetched via public scraper; structured job metadata could not be verified',
    );
    const job = body.job!;
    assert.equal(job.source, 'scraper');
    assert.equal(job.source_id, inputUrl);
    assert.equal(job.company, 'careers.example.com');
    assert.equal(job.title, 'Scraped Role');
    assert.equal(job.url, inputUrl);
    assert.equal(job.apply_url, inputUrl);
    assert.equal(job.location_raw, null);
    assert.equal(job.workplace_type, null);
    assert.equal(job.employment_type, null);
    assert.equal(job.salary_min, null);
    assert.equal(job.salary_max, null);
    assert.equal(job.salary_currency, null);
    assert.equal(job.salary_period, null);
    assert.equal(job.published_at, null);
    assert.equal(job.description_html, longMarkdown);
    assert.equal(job.fetched_at, NOW.toISOString());
  });

  it('falls back to the scraper after a plain fetch network failure', async () => {
    const inputUrl = 'https://careers.example.com/jobs/network';
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === inputUrl) throw new Error('fetch ECONNREFUSED');
      if (request.url === 'http://127.0.0.1:3000/api/fetch-page') {
        return json({
          url: inputUrl,
          content: 'Scraped after network failure',
          title: '',
          provider: 'fetch',
          error: null,
        });
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    assert.equal(requests.length, 2);
    assert.equal(body.status, 'unknown');
    assert.equal(body.method, 'scraper');
    assert.equal(body.job?.title, 'careers.example.com');
    assert.equal(body.job?.description_html, 'Scraped after network failure');
  });

  it('falls back to the scraper for non-HTML or oversized pages', async () => {
    const inputUrl = 'https://careers.example.com/jobs/data';
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === inputUrl) {
        return new Response('{"hello":"world"}', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (request.url === 'http://127.0.0.1:3000/api/fetch-page') {
        return json({ url: inputUrl, content: 'Scraped data page', title: 'Data Role', error: null });
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    assert.equal(requests.length, 2);
    assert.equal(body.method, 'scraper');
    assert.equal(body.job?.title, 'Data Role');

    const { fetchFn: oversizedFetch, requests: oversizedRequests } = routedFetch(
      (request) => {
        if (request.url === inputUrl) return htmlResponse(`<html>${'a'.repeat(200)}</html>`);
        if (request.url === 'http://127.0.0.1:3000/api/fetch-page') {
          return json({ url: inputUrl, content: 'Scraped small', title: 'Small', error: null });
        }
        throw new Error(`unexpected url ${request.url}`);
      },
    );
    const oversizedHandler = makeHandler(oversizedFetch, { maxPageBytes: 50 });
    const oversizedResult = await postJson<JobPostingResponse>(oversizedHandler, {
      url: inputUrl,
    });
    assert.equal(oversizedResult.response.status, 200);
    assert.equal(oversizedRequests.length, 2);
    assert.equal(oversizedResult.json.method, 'scraper');
  });

  it('returns unknown/none with redacted error when the scraper fails', async () => {
    const inputUrl = 'https://careers.example.com/jobs/secret';
    const secret = 'super-secret-value-abc';
    const encoded = encodeURIComponent(secret);
    const { fetchFn } = routedFetch((request) => {
      if (request.url === inputUrl) {
        throw new Error(
          `fetch rejected key ${secret} (${encoded}) Authorization: Bearer bearer-secret`,
        );
      }
      if (request.url === 'http://127.0.0.1:3000/api/fetch-page') {
        return json({
          url: inputUrl,
          content: '',
          title: '',
          provider: 'none',
          error: `upstream failed token ${secret} Authorization: Bearer bearer-secret`,
        });
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn, { env: { EXA_API_KEY: secret } });
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    expectJsonCors(response);
    assert.equal(body.status, 'unknown');
    assert.equal(body.method, 'none');
    assert.equal(body.job, null);
    const error = body.error ?? '';
    assert.match(error, /\[redacted\]/);
    assert.equal(error.includes(secret), false);
    assert.equal(error.includes(encoded), false);
    assert.equal(error.includes('bearer-secret'), false);
    assert.ok(error.length <= 300, `error too long: ${error.length}`);
  });

  it('returns unknown/none with a bounded error when the scraper request throws', async () => {
    const inputUrl = 'https://careers.example.com/jobs/scraper-throw';
    const { fetchFn } = routedFetch((request) => {
      if (request.url === inputUrl) return htmlResponse('<html><body>No JSON-LD</body></html>');
      if (request.url === 'http://127.0.0.1:3000/api/fetch-page') {
        throw new Error('scraper connection refused');
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    assert.equal(body.status, 'unknown');
    assert.equal(body.method, 'none');
    assert.equal(body.job, null);
    assert.match(body.error ?? '', /Scraper request failed/);
  });

  it('blocks redirects to private targets without following or scraping', async () => {
    const inputUrl = 'https://careers.example.com/go';
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === inputUrl) {
        return new Response(null, {
          status: 302,
          headers: { Location: 'http://127.0.0.1/admin' },
        });
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    assert.equal(requests.length, 1);
    assert.equal(body.status, 'unknown');
    assert.equal(body.method, 'none');
    assert.equal(body.job, null);
    assert.match(body.error ?? '', /Redirect target blocked/i);
  });

  it('follows public redirects and keeps the input URL as canonical job URL', async () => {
    const inputUrl = 'https://careers.example.com/old';
    const newUrl = 'https://careers.example.com/new';
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Redirected Role',
      description: '<p>Redirected description</p>',
    })}</script>`;
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === inputUrl) {
        return new Response(null, { status: 301, headers: { Location: '/new' } });
      }
      if (request.url === newUrl) return htmlResponse(html);
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn);
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(
      requests.map((request) => request.url),
      [inputUrl, newUrl],
    );
    assert.equal(body.status, 'open');
    assert.equal(body.method, 'json-ld');
    assert.equal(body.job?.title, 'Redirected Role');
    assert.equal(body.job?.url, inputUrl);
    assert.equal(body.job?.apply_url, inputUrl);
  });

  it('blocks redirect loops after the configured limit', async () => {
    const inputUrl = 'https://careers.example.com/loop-0';
    const { fetchFn, requests } = routedFetch((request) => {
      const match = /\/loop-(\d+)$/.exec(request.url);
      if (match) {
        const next = Number(match[1]) + 1;
        return new Response(null, {
          status: 302,
          headers: { Location: `https://careers.example.com/loop-${next}` },
        });
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = makeHandler(fetchFn, { maxRedirects: 3 });
    const { response, json: body } = await postJson<JobPostingResponse>(handler, {
      url: inputUrl,
    });
    assert.equal(response.status, 200);
    assert.equal(requests.length, 4);
    assert.equal(body.status, 'unknown');
    assert.equal(body.method, 'none');
    assert.match(body.error ?? '', /Too many redirects/i);
  });

  it('is wired into a thin Next route module with CORS', async () => {
    assert.equal(jobRoute.runtime, 'nodejs');
    assert.equal(typeof jobRoute.POST, 'function');
    assert.equal(typeof jobRoute.OPTIONS, 'function');
    const options = await jobRoute.OPTIONS();
    assert.equal(options.status, 200);
    assert.equal(options.headers.get('Access-Control-Allow-Origin'), '*');
    assert.equal(options.headers.get('Access-Control-Allow-Methods'), 'GET, POST, OPTIONS');
    const allowedHeaders = options.headers.get('Access-Control-Allow-Headers') ?? '';
    assert.match(allowedHeaders, /Content-Type/);
    assert.match(allowedHeaders, /Authorization/);
  });
});
