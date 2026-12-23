import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { CompanyJobsResponse, NormalizedJob } from '../lib/jobs/types';
import { createCompanyJobsHandler } from '../lib/jobs/company';
import { boardUrlFor, parseAtsUrl } from '../lib/jobs/ats-api';
import { decodeHtmlEntitiesOnce } from '../lib/jobs/html-entities';
import { json, postJson, postRaw, recorded, type RecordedRequest } from './provider-test-helpers';
import * as companyRoute from '../app/api/jobs/company/route';

const NOW = new Date('2026-12-22T12:00:00.000Z');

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

function expectJsonCors(response: Response): void {
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(response.headers.get('Access-Control-Allow-Methods'), 'GET, POST, OPTIONS');
  assert.match(response.headers.get('Content-Type') ?? '', /application\/json/);
}

function greenhouseBoardHandler(payload: unknown): FetchHandler {
  return (request) => {
    if (request.url === 'https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true') {
      return json(payload);
    }
    throw new Error(`unexpected url ${request.url}`);
  };
}

const longDescriptionBody = `<p>${'A'.repeat(3000)}${'B'.repeat(3000)}</p>`;

describe('POST /api/jobs/company validation', () => {
  it('parses supported ATS board and posting URL shapes', () => {
    assert.deepEqual(parseAtsUrl('https://boards.greenhouse.io/acme'), {
      type: 'greenhouse',
      slug: 'acme',
    });
    assert.deepEqual(
      parseAtsUrl('https://job-boards.greenhouse.io/acme/jobs/123?gh_jid=456'),
      { type: 'greenhouse', slug: 'acme', jobId: '123' },
    );
    assert.deepEqual(parseAtsUrl('https://boards.greenhouse.io/embed/job_board?for=acme'), {
      type: 'greenhouse',
      slug: 'acme',
    });
    assert.deepEqual(
      parseAtsUrl('https://boards.greenhouse.io/embed/job_app?for=acme&token=789'),
      { type: 'greenhouse', slug: 'acme', jobId: '789' },
    );
    assert.deepEqual(parseAtsUrl('https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true'), {
      type: 'greenhouse',
      slug: 'acme',
    });
    assert.deepEqual(parseAtsUrl('https://jobs.lever.co/acme'), { type: 'lever', slug: 'acme' });
    assert.deepEqual(parseAtsUrl('https://jobs.lever.co/acme/uuid-1/apply'), {
      type: 'lever',
      slug: 'acme',
      jobId: 'uuid-1',
    });
    assert.deepEqual(parseAtsUrl('https://jobs.eu.lever.co/acme/uuid-2'), {
      type: 'lever',
      slug: 'acme',
      jobId: 'uuid-2',
      eu: true,
    });
    assert.deepEqual(parseAtsUrl('https://jobs.ashbyhq.com/acme'), { type: 'ashby', slug: 'acme' });
    assert.deepEqual(parseAtsUrl('https://jobs.ashbyhq.com/acme/job-1/application'), {
      type: 'ashby',
      slug: 'acme',
      jobId: 'job-1',
    });
    assert.deepEqual(parseAtsUrl('https://apply.workable.com/acme/'), {
      type: 'workable',
      slug: 'acme',
    });
    assert.deepEqual(parseAtsUrl('https://apply.workable.com/acme/j/SHORT1'), {
      type: 'workable',
      slug: 'acme',
      jobId: 'SHORT1',
    });
    assert.deepEqual(parseAtsUrl('https://apply.workable.com/api/v1/widget/accounts/acme'), {
      type: 'workable',
      slug: 'acme',
    });
    assert.deepEqual(parseAtsUrl('https://apply.workable.com/j/SHORT2'), {
      type: 'workable',
      slug: null,
      jobId: 'SHORT2',
    });
    assert.deepEqual(parseAtsUrl('https://jobs.workable.com/company/acme/jobs/SHORT3'), {
      type: 'workable',
      slug: 'acme',
      jobId: 'SHORT3',
    });
    assert.equal(parseAtsUrl('https://example.com/acme'), null);

    assert.equal(boardUrlFor('greenhouse', 'acme'), 'https://job-boards.greenhouse.io/acme');
    assert.equal(boardUrlFor('lever', 'acme'), 'https://jobs.lever.co/acme');
    assert.equal(boardUrlFor('lever', 'acme', true), 'https://jobs.eu.lever.co/acme');
    assert.equal(boardUrlFor('ashby', 'acme'), 'https://jobs.ashbyhq.com/acme');
    assert.equal(boardUrlFor('workable', 'acme'), 'https://apply.workable.com/acme/');
  });

  it('decodes HTML entities once only', () => {
    assert.equal(decodeHtmlEntitiesOnce('&lt;p&gt;A &amp;amp; B&lt;/p&gt;'), '<p>A &amp; B</p>');
    assert.equal(decodeHtmlEntitiesOnce('&#39;x&#x41;&unknown;'), "'xA&unknown;");
  });

  it('returns 400 with { error } for malformed or incomplete input without fetching', async () => {
    let fetchCalls = 0;
    const handler = createCompanyJobsHandler({
      env: {},
      now: NOW,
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
      { company: 123 },
      { domain: 42 },
      { domain: 'not a domain!!' },
      { atsUrl: 123 },
      { atsUrl: '   ' },
      { atsUrl: 'not-a-url' },
      { atsUrl: 'ftp://boards.greenhouse.io/acme' },
      { atsUrl: 'https://user:pass@boards.greenhouse.io/acme' },
      { source: 'workday', slug: 'acme' },
      { source: 123, slug: 'acme' },
      { source: 'greenhouse' },
      { source: 'greenhouse', slug: 'bad slug' },
      { source: 'greenhouse', slug: '' },
      { slug: 'acme' },
      { company: '   ' },
      { domain: '   ' },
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
    expectJsonCors(raw.response);
    assert.equal(fetchCalls, 0);
  });

  it('returns 422 for unsupported or unresolvable atsUrl hosts', async () => {
    let fetchCalls = 0;
    const handler = createCompanyJobsHandler({
      env: {},
      now: NOW,
      fetchFn: (async () => {
        fetchCalls += 1;
        return json({});
      }) as unknown as typeof fetch,
    });

    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ atsUrl: 'https://evil.example/jobs/acme' }, /Unsupported atsUrl/i],
      [{ atsUrl: 'https://boards.greenhouse.io/jobs/123?gh_jid=123' }, /board slug/i],
      [{ atsUrl: 'https://apply.workable.com/j/abc123' }, /board slug/i],
    ];
    for (const [body, pattern] of cases) {
      const { response, json: payload } = await postJson<{ error?: string }>(handler, body);
      assert.equal(response.status, 422, JSON.stringify(body));
      assert.match(payload.error ?? '', pattern);
      expectJsonCors(response);
    }
    assert.equal(fetchCalls, 0);
  });
});

describe('POST /api/jobs/company board mapping', () => {
  it('maps Greenhouse boards from atsUrl with entity decoding, dates, and full response shape', async () => {
    const payload = {
      jobs: [
        {
          id: 101,
          title: 'Senior Engineer',
          absolute_url: 'https://job-boards.greenhouse.io/acme/jobs/101',
          location: { name: 'Remote - US' },
          first_published: '2026-12-20T10:00:00-05:00',
          updated_at: '2026-12-21T00:00:00Z',
          content: '&lt;p&gt;Build &amp;amp; ship &lt;strong&gt;APIs&lt;/strong&gt;&lt;/p&gt;',
        },
        {
          id: '102',
          title: 'Product Designer',
          absolute_url: 'https://job-boards.greenhouse.io/acme/jobs/102',
          location: { name: 'New York, NY' },
          updated_at: '2026-12-19T00:00:00Z',
          content: '&lt;p&gt;Design&lt;/p&gt;',
        },
      ],
    };
    const { fetchFn, requests } = routedFetch(greenhouseBoardHandler(payload));
    const handler = createCompanyJobsHandler({ fetchFn, env: {}, now: NOW });
    const { response, json: body } = await postJson<CompanyJobsResponse>(handler, {
      company: 'Acme',
      domain: 'https://www.Acme.com/about',
      atsUrl: 'https://job-boards.greenhouse.io/acme',
    });

    assert.equal(response.status, 200);
    expectJsonCors(response);
    assert.equal(requests.length, 1);
    assert.equal(
      requests[0].url,
      'https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true',
    );
    assert.equal(requests[0].method, 'GET');
    assert.deepEqual(body.company, { name: 'Acme', domain: 'acme.com', company_slug: 'acme' });
    assert.deepEqual(body.ats, {
      type: 'greenhouse',
      slug: 'acme',
      board_url: 'https://job-boards.greenhouse.io/acme',
    });
    assert.equal(body.count, 2);
    assert.equal(body.jobs.length, 2);
    assert.equal(body.fetched_at, NOW.toISOString());

    const first = body.jobs[0];
    assert.equal(first.source, 'greenhouse');
    assert.equal(first.source_id, '101');
    assert.equal(first.company, 'Acme');
    assert.equal(first.title, 'Senior Engineer');
    assert.equal(first.url, 'https://job-boards.greenhouse.io/acme/jobs/101');
    assert.equal(first.apply_url, 'https://job-boards.greenhouse.io/acme/jobs/101');
    assert.equal(first.location_raw, 'Remote - US');
    assert.equal(first.workplace_type, null);
    assert.equal(first.employment_type, null);
    assert.equal(first.salary_min, null);
    assert.equal(first.salary_max, null);
    assert.equal(first.salary_currency, null);
    assert.equal(first.salary_period, null);
    assert.equal(first.published_at, '2026-12-20T15:00:00.000Z');
    assert.equal(first.description_html, '<p>Build &amp; ship <strong>APIs</strong></p>');
    assert.equal(first.fetched_at, NOW.toISOString());
    assert.equal('snippet' in first, false);

    const second = body.jobs[1];
    assert.equal(second.source_id, '102');
    assert.equal(second.published_at, '2026-12-19T00:00:00.000Z');
    assert.equal(second.description_html, '<p>Design</p>');
  });

  it('dedupes Greenhouse jobs preferring the record with a full description', async () => {
    const payload = {
      jobs: [
        {
          id: '1',
          title: 'Engineer',
          absolute_url: 'https://job-boards.greenhouse.io/acme/jobs/1',
          content: '',
        },
        {
          id: '2',
          title: 'Engineer',
          absolute_url: 'https://job-boards.greenhouse.io/acme/jobs/1',
          content: '&lt;p&gt;Full description&lt;/p&gt;',
        },
      ],
    };
    const { fetchFn } = routedFetch(greenhouseBoardHandler(payload));
    const handler = createCompanyJobsHandler({ fetchFn, env: {}, now: NOW });
    const { response, json: body } = await postJson<CompanyJobsResponse>(handler, {
      atsUrl: 'https://job-boards.greenhouse.io/acme',
    });
    assert.equal(response.status, 200);
    assert.equal(body.count, 1);
    assert.equal(body.jobs.length, 1);
    assert.equal(body.jobs[0].source_id, '2');
    assert.equal(body.jobs[0].description_html, '<p>Full description</p>');
  });

  it('maps Lever boards including lists/additional sections and falls back to EU API on 404', async () => {
    const fixture = {
      id: 'lev-1',
      text: 'Backend Engineer',
      hostedUrl: 'https://jobs.lever.co/acme/lev-1',
      applyUrl: 'https://jobs.lever.co/acme/lev-1/apply',
      createdAt: Date.parse('2026-12-18T12:00:00.000Z'),
      categories: {
        location: 'Berlin',
        allLocations: ['Berlin', 'Remote'],
        commitment: 'Full-time',
      },
      workplaceType: 'Remote',
      description: longDescriptionBody,
      lists: [{ text: 'Requirements', content: '<ul><li>TypeScript</li></ul>' }],
      additional: '<p>Benefits</p>',
    };
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === 'https://api.lever.co/v0/postings/acme?mode=json') {
        return json({}, 404);
      }
      if (request.url === 'https://api.eu.lever.co/v0/postings/acme?mode=json') {
        return json([fixture]);
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = createCompanyJobsHandler({ fetchFn, env: {}, now: NOW });
    const { response, json: body } = await postJson<CompanyJobsResponse>(handler, {
      company: 'Acme',
      atsUrl: 'https://jobs.lever.co/acme',
    });

    assert.equal(response.status, 200);
    assert.deepEqual(
      requests.map((request) => request.url),
      [
        'https://api.lever.co/v0/postings/acme?mode=json',
        'https://api.eu.lever.co/v0/postings/acme?mode=json',
      ],
    );
    assert.deepEqual(body.ats, {
      type: 'lever',
      slug: 'acme',
      board_url: 'https://jobs.eu.lever.co/acme',
    });
    assert.equal(body.count, 1);
    const job = body.jobs[0];
    assert.equal(job.source, 'lever');
    assert.equal(job.source_id, 'lev-1');
    assert.equal(job.url, 'https://jobs.lever.co/acme/lev-1');
    assert.equal(job.apply_url, 'https://jobs.lever.co/acme/lev-1/apply');
    assert.equal(job.location_raw, 'Berlin');
    assert.equal(job.workplace_type, 'remote');
    assert.equal(job.employment_type, 'Full-time');
    assert.equal(job.published_at, '2026-12-18T12:00:00.000Z');
    assert.equal(
      job.description_html,
      `${longDescriptionBody}\n<h3>Requirements</h3>\n<ul><li>TypeScript</li></ul>\n<p>Benefits</p>`,
    );
    assert.equal(job.description_html?.includes('B'.repeat(3000)), true);
  });

  it('maps Ashby boards with combined locations and structured compensation only', async () => {
    const fixture = {
      jobs: [
        {
          id: 'ash-1',
          title: 'Platform Engineer',
          location: 'San Francisco',
          secondaryLocations: [
            { location: 'New York' },
            { location: 'San Francisco' },
            { location: 'London' },
          ],
          isRemote: true,
          workplaceType: 'Hybrid',
          employmentType: 'FullTime',
          publishedAt: '2026-12-17T09:30:00.000Z',
          jobUrl: 'https://jobs.ashbyhq.com/acme/ash-1',
          applyUrl: 'https://jobs.ashbyhq.com/acme/ash-1/application',
          descriptionHtml: '<p>Platform <b>role</b></p>',
          compensation: {
            summaryComponents: [
              {
                compensationType: 'Salary',
                currencyCode: 'USD',
                minValue: 140000,
                maxValue: 180000,
                interval: 'YEAR',
              },
              { compensationType: 'Equity' },
            ],
          },
        },
        {
          id: 'ash-2',
          title: 'No Salary',
          location: 'Remote',
          isRemote: true,
          employmentType: ['FullTime', 'Contract'],
          publishedAt: null,
          jobUrl: 'https://jobs.ashbyhq.com/acme/ash-2',
          descriptionPlain: 'Plain role',
          compensation: { summaryComponents: [{ compensationType: 'Bonus', amount: 5000 }] },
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
    const handler = createCompanyJobsHandler({ fetchFn, env: {}, now: NOW });
    const { response, json: body } = await postJson<CompanyJobsResponse>(handler, {
      company: 'Acme',
      atsUrl: 'https://jobs.ashbyhq.com/acme',
    });

    assert.equal(response.status, 200);
    assert.equal(requests.length, 1);
    assert.deepEqual(body.ats, {
      type: 'ashby',
      slug: 'acme',
      board_url: 'https://jobs.ashbyhq.com/acme',
    });
    const [first, second] = body.jobs as [NormalizedJob, NormalizedJob];
    assert.equal(first.source, 'ashby');
    assert.equal(first.source_id, 'ash-1');
    assert.equal(first.location_raw, 'San Francisco, New York, London');
    assert.equal(first.workplace_type, 'hybrid');
    assert.equal(first.employment_type, 'FullTime');
    assert.equal(first.salary_min, 140000);
    assert.equal(first.salary_max, 180000);
    assert.equal(first.salary_currency, 'USD');
    assert.equal(first.salary_period, 'year');
    assert.equal(first.published_at, '2026-12-17T09:30:00.000Z');
    assert.equal(first.description_html, '<p>Platform <b>role</b></p>');
    assert.equal(first.url, 'https://jobs.ashbyhq.com/acme/ash-1');
    assert.equal(first.apply_url, 'https://jobs.ashbyhq.com/acme/ash-1/application');

    assert.equal(second.location_raw, 'Remote');
    assert.equal(second.workplace_type, 'remote');
    assert.equal(second.employment_type, 'FullTime, Contract');
    assert.equal(second.salary_min, null);
    assert.equal(second.salary_max, null);
    assert.equal(second.salary_currency, null);
    assert.equal(second.salary_period, null);
    assert.equal(second.published_at, null);
    assert.equal(second.description_html, 'Plain role');
    assert.equal(second.apply_url, 'https://jobs.ashbyhq.com/acme/ash-2');
  });

  it('maps Workable widget boards and prefers the board account name', async () => {
    const fixture = {
      name: 'Acme Corp',
      jobs: [
        {
          title: 'Support Engineer',
          shortcode: 'SHORT1',
          url: 'https://apply.workable.com/acme/j/SHORT1',
          shortlink: 'https://apply.workable.com/j/SHORT1',
          application_url: 'https://apply.workable.com/acme/j/SHORT1/apply',
          employment_type: 'Full-time',
          telecommuting: true,
          city: 'Austin',
          state: 'Texas',
          country: 'United States',
          published_on: '2026-12-15',
          created_at: '2026-12-14T08:00:00.000Z',
          description: longDescriptionBody,
        },
      ],
    };
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === 'https://apply.workable.com/api/v1/widget/accounts/acme?details=true') {
        return json(fixture);
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = createCompanyJobsHandler({ fetchFn, env: {}, now: NOW });
    const { response, json: body } = await postJson<CompanyJobsResponse>(handler, {
      atsUrl: 'https://apply.workable.com/api/v1/widget/accounts/acme',
    });

    assert.equal(response.status, 200);
    assert.equal(requests.length, 1);
    assert.deepEqual(body.company, { name: 'Acme Corp', domain: null, company_slug: 'acme' });
    assert.deepEqual(body.ats, {
      type: 'workable',
      slug: 'acme',
      board_url: 'https://apply.workable.com/acme/',
    });
    const job = body.jobs[0];
    assert.equal(job.source, 'workable');
    assert.equal(job.company, 'Acme Corp');
    assert.equal(job.source_id, 'SHORT1');
    assert.equal(job.url, 'https://apply.workable.com/acme/j/SHORT1');
    assert.equal(job.apply_url, 'https://apply.workable.com/acme/j/SHORT1/apply');
    assert.equal(job.location_raw, 'Austin, Texas, United States');
    assert.equal(job.workplace_type, 'remote');
    assert.equal(job.employment_type, 'Full-time');
    assert.equal(job.published_at, '2026-12-15T00:00:00.000Z');
    assert.equal(job.description_html, longDescriptionBody);
    assert.equal(job.salary_min, null);
    assert.equal(job.salary_currency, null);
  });
});

describe('POST /api/jobs/company resolution', () => {
  it('uses source+slug directly without probing other boards', async () => {
    const payload = {
      jobs: [
        {
          id: '1',
          title: 'Engineer',
          absolute_url: 'https://job-boards.greenhouse.io/acme/jobs/1',
          content: '&lt;p&gt;Role&lt;/p&gt;',
        },
      ],
    };
    const { fetchFn, requests } = routedFetch(greenhouseBoardHandler(payload));
    const handler = createCompanyJobsHandler({ fetchFn, env: {}, now: NOW });
    const { response, json: body } = await postJson<CompanyJobsResponse>(handler, {
      source: 'greenhouse',
      slug: 'acme',
    });
    assert.equal(response.status, 200);
    assert.equal(requests.length, 1);
    assert.equal(
      requests[0].url,
      'https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true',
    );
    assert.equal(body.company.name, 'Acme');
    assert.equal(body.company.domain, null);
    assert.equal(body.company.company_slug, 'acme');
    assert.equal(body.count, 1);
    assert.equal(body.jobs[0].source, 'greenhouse');
  });

  it('resolves company/domain via deterministic probes', async () => {
    const ashbyJob = {
      id: 'ash-9',
      title: 'Probe Role',
      location: 'Remote',
      jobUrl: 'https://jobs.ashbyhq.com/databento/ash-9',
      descriptionHtml: '<p>Probe</p>',
    };
    const { fetchFn, requests } = routedFetch((request) => {
      if (
        request.url ===
        'https://api.ashbyhq.com/posting-api/job-board/databento?includeCompensation=true'
      ) {
        return json({ jobs: [ashbyJob] });
      }
      if (request.url.startsWith('https://boards-api.greenhouse.io/')) return json({}, 404);
      if (request.url.startsWith('https://api.lever.co/')) return json({}, 404);
      if (request.url.startsWith('https://api.eu.lever.co/')) return json({}, 404);
      if (request.url.startsWith('https://apply.workable.com/')) return json({}, 404);
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = createCompanyJobsHandler({ fetchFn, env: {}, now: NOW });
    const { response, json: body } = await postJson<CompanyJobsResponse>(handler, {
      company: 'Databento',
      domain: 'www.databento.com',
    });

    assert.equal(response.status, 200);
    assert.deepEqual(
      requests.map((request) => request.url).sort(),
      [
        'https://api.ashbyhq.com/posting-api/job-board/databento?includeCompensation=true',
        'https://api.eu.lever.co/v0/postings/databento?mode=json',
        'https://api.lever.co/v0/postings/databento?mode=json',
        'https://apply.workable.com/api/v1/widget/accounts/databento?details=true',
        'https://boards-api.greenhouse.io/v1/boards/databento/jobs?content=true',
      ],
    );
    assert.deepEqual(body.company, {
      name: 'Databento',
      domain: 'databento.com',
      company_slug: 'databento',
    });
    assert.equal(body.ats.type, 'ashby');
    assert.equal(body.ats.board_url, 'https://jobs.ashbyhq.com/databento');
    assert.equal(body.count, 1);
    assert.equal(body.jobs[0].source_id, 'ash-9');
  });

  it('prefers a non-empty board over an earlier valid but empty board during probes', async () => {
    const workableJob = {
      shortcode: 'wf1',
      title: 'Workable Role',
      url: 'https://apply.workable.com/remofirst/j/WF1/',
      application_url: 'https://apply.workable.com/remofirst/j/WF1/apply',
      description: '<p>Body</p>',
      created_at: '2026-12-20T08:00:00.000Z',
    };
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === 'https://api.lever.co/v0/postings/remofirst?mode=json') {
        return json([]);
      }
      if (
        request.url ===
        'https://apply.workable.com/api/v1/widget/accounts/remofirst?details=true'
      ) {
        return json({ name: 'RemoFirst', jobs: [workableJob] });
      }
      return json({}, 404);
    });
    const handler = createCompanyJobsHandler({ fetchFn, env: {}, now: NOW });
    const { response, json: body } = await postJson<CompanyJobsResponse>(handler, {
      company: 'RemoFirst',
    });

    assert.equal(response.status, 200);
    assert.equal(body.ats.type, 'workable');
    assert.equal(body.ats.slug, 'remofirst');
    assert.equal(body.count, 1);
    assert.equal(body.jobs[0].source_id, 'wf1');
    assert.ok(
      requests.findIndex((request) => request.url.includes('api.lever.co')) <
        requests.findIndex((request) => request.url.includes('apply.workable.com')),
    );
  });

  it('probes normalized company slug candidates and falls through failed candidates', async () => {
    const job = {
      id: '7',
      title: 'Resolved Role',
      absolute_url: 'https://job-boards.greenhouse.io/acme-robotics/jobs/7',
      content: '&lt;p&gt;Body&lt;/p&gt;',
    };
    const { fetchFn, requests } = routedFetch((request) => {
      if (
        request.url ===
        'https://boards-api.greenhouse.io/v1/boards/acme-robotics/jobs?content=true'
      ) {
        return json({ jobs: [job] });
      }
      return json({}, 404);
    });
    const handler = createCompanyJobsHandler({ fetchFn, env: {}, now: NOW });
    const { response, json: body } = await postJson<CompanyJobsResponse>(handler, {
      company: 'Acme Robotics',
    });

    assert.equal(response.status, 200);
    assert.equal(body.company.name, 'Acme Robotics');
    assert.equal(body.company.company_slug, 'acme-robotics');
    assert.equal(body.ats.slug, 'acme-robotics');
    assert.equal(body.jobs[0].company, 'Acme Robotics');
    assert.equal(
      requests.some((request) => request.url.includes('/boards/acmerobotics/')),
      true,
    );
    assert.equal(
      requests.some(
        (request) =>
          request.url ===
          'https://boards-api.greenhouse.io/v1/boards/acme-robotics/jobs?content=true',
      ),
      true,
    );
  });

  it('bounds probe concurrency across candidate slugs and ATS types', async () => {
    const delay = (ms: number): Promise<void> =>
      new Promise((resolve) => setTimeout(resolve, ms));
    let active = 0;
    let maxActive = 0;
    const { fetchFn, requests } = routedFetch(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await delay(15);
      active -= 1;
      return json({}, 404);
    });
    const handler = createCompanyJobsHandler({
      fetchFn,
      env: {},
      now: NOW,
      probeTimeoutMs: 500,
      probeDeadlineMs: 2_000,
    });
    const { response } = await postJson<{ error?: string }>(handler, {
      company: 'Acme Robotics',
      domain: 'acme-labs.co.uk',
      slug: 'acme-inc',
    });

    assert.equal(response.status, 422);
    assert.ok(maxActive > 1, `expected concurrent probes, maxActive=${maxActive}`);
    assert.ok(maxActive <= 6, `expected bounded probes, maxActive=${maxActive}`);
    assert.equal(requests.length, 25);
  });

  it('stops probing at the overall deadline and returns 502 for timed-out probes', async () => {
    let active = 0;
    let maxActive = 0;
    const fetchFn = ((_input: RequestInfo | URL, init?: RequestInit) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        let settled = false;
        const onAbort = (): void => {
          if (settled) return;
          settled = true;
          active -= 1;
          reject(new DOMException('Aborted', 'AbortError'));
        };
        if (signal?.aborted) onAbort();
        else signal?.addEventListener('abort', onAbort, { once: true });
      });
    }) as unknown as typeof fetch;
    const handler = createCompanyJobsHandler({
      fetchFn,
      env: {},
      now: NOW,
      probeTimeoutMs: 30,
      probeDeadlineMs: 120,
    });
    const startedAt = Date.now();
    const { response, json: body } = await postJson<{ error?: string }>(handler, {
      company: 'Acme Robotics',
      domain: 'acme-labs.co.uk',
      slug: 'acme-inc',
    });
    const elapsed = Date.now() - startedAt;

    assert.equal(response.status, 502);
    assert.match(body.error ?? '', /probe|timed out/i);
    assert.ok(elapsed < 500, `expected bounded probe time, elapsed=${elapsed}ms`);
    assert.ok(maxActive <= 6, `maxActive=${maxActive}`);
  });

  it('selects the lowest candidate/type non-empty board regardless of response timing', async () => {
    const pending = new Map<string, (response: Response) => void>();
    const fetchFn = ((input: RequestInfo | URL) => {
      const url = String(input);
      return new Promise<Response>((resolve) => {
        pending.set(url, resolve);
      });
    }) as unknown as typeof fetch;
    const waitUntil = async (condition: () => boolean): Promise<void> => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        if (condition()) return;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      throw new Error('timed out waiting for probe requests');
    };
    const waitTick = (): Promise<void> =>
      new Promise((resolve) => setTimeout(resolve, 5));
    const gh0 = 'https://boards-api.greenhouse.io/v1/boards/acmerobotics/jobs?content=true';
    const lever0 = 'https://api.lever.co/v0/postings/acmerobotics?mode=json';
    const ashby0 =
      'https://api.ashbyhq.com/posting-api/job-board/acmerobotics?includeCompensation=true';
    const workable0 =
      'https://apply.workable.com/api/v1/widget/accounts/acmerobotics?details=true';
    const gh1 = 'https://boards-api.greenhouse.io/v1/boards/acme-robotics/jobs?content=true';
    const lever1 = 'https://api.lever.co/v0/postings/acme-robotics?mode=json';
    const handler = createCompanyJobsHandler({ fetchFn, env: {}, now: NOW });
    const resultPromise = postJson<CompanyJobsResponse>(handler, {
      company: 'Acme Robotics',
    });

    await waitUntil(
      () =>
        pending.has(gh0) &&
        pending.has(lever0) &&
        pending.has(ashby0) &&
        pending.has(workable0) &&
        pending.has(gh1),
    );

    pending.get(gh1)?.(json({
      jobs: [
        {
          id: 'gh-1',
          title: 'Second Candidate Role',
          absolute_url: 'https://job-boards.greenhouse.io/acme-robotics/jobs/1',
        },
      ],
    }));
    await waitTick();
    pending.get(workable0)?.(json({
      name: 'Acme',
      jobs: [
        {
          shortcode: 'wb0',
          title: 'Workable Role',
          url: 'https://apply.workable.com/acmerobotics/j/WB0/',
        },
      ],
    }));
    await waitTick();
    pending.get(lever0)?.(json({}, 404));
    pending.get(ashby0)?.(json({}, 404));
    pending.get(lever1)?.(json({}, 404));
    await waitTick();
    pending.get(gh0)?.(json({
      jobs: [
        {
          id: 'gh-0',
          title: 'First Candidate Role',
          absolute_url: 'https://job-boards.greenhouse.io/acmerobotics/jobs/1',
        },
      ],
    }));

    const { response, json: body } = await resultPromise;
    assert.equal(response.status, 200);
    assert.equal(body.ats.type, 'greenhouse');
    assert.equal(body.ats.slug, 'acmerobotics');
    assert.equal(body.jobs[0].source_id, 'gh-0');
  });

  it('returns actionable 422 when probes cannot resolve any board', async () => {
    const { fetchFn, requests } = routedFetch(() => json({}, 404));
    const handler = createCompanyJobsHandler({ fetchFn, env: {}, now: NOW });
    const { response, json: body } = await postJson<{ error?: string }>(handler, {
      company: 'Acme Robotics',
    });
    assert.equal(response.status, 422);
    expectJsonCors(response);
    assert.match(body.error ?? '', /pass atsUrl, source\+slug/i);
    assert.equal(requests.length, 10);
  });

  it('returns 502 when probes fail upstream instead of reporting the company unresolved', async () => {
    const secret = 'probe-secret-key';
    const { fetchFn } = routedFetch(() => json({ error: `upstream exploded ${secret}` }, 500));
    const handler = createCompanyJobsHandler({
      fetchFn,
      env: { EXA_API_KEY: secret },
      now: NOW,
    });
    const { response, json: body } = await postJson<{ error?: string }>(handler, {
      company: 'Acme Robotics',
    });
    assert.equal(response.status, 502);
    expectJsonCors(response);
    assert.match(body.error ?? '', /probe|failed/i);
    assert.equal((body.error ?? '').includes(secret), false);
    assert.match(body.error ?? '', /\[redacted\]/);
  });

  it('returns 422 when a directly resolved board is not found', async () => {
    const { fetchFn } = routedFetch(() => json({ message: 'not found' }, 404));
    const handler = createCompanyJobsHandler({ fetchFn, env: {}, now: NOW });
    const { response, json: body } = await postJson<{ error?: string }>(handler, {
      atsUrl: 'https://job-boards.greenhouse.io/missing',
    });
    assert.equal(response.status, 422);
    assert.match(body.error ?? '', /not found/i);
  });

  it('returns 502 with redacted upstream errors and bounded detail', async () => {
    const secret = 'exa+secret/key=2';
    const encoded = encodeURIComponent(secret);
    const { fetchFn } = routedFetch(() =>
      json(
        {
          error: `auth failed: ${secret} (${encoded}) Authorization: Bearer header-secret-token`,
        },
        500,
      ),
    );
    const handler = createCompanyJobsHandler({
      fetchFn,
      env: { EXA_API_KEY: secret },
      now: NOW,
    });
    const { response, json: body } = await postJson<{ error?: string }>(handler, {
      source: 'greenhouse',
      slug: 'acme',
    });
    assert.equal(response.status, 502);
    expectJsonCors(response);
    const error = body.error ?? '';
    assert.match(error, /\[redacted\]/);
    assert.equal(error.includes(secret), false);
    assert.equal(error.includes(encoded), false);
    assert.equal(error.includes('header-secret-token'), false);
    assert.ok(error.length <= 400, `error too long: ${error.length}`);
  });

  it('returns 502 for an unexpected board payload shape', async () => {
    const { fetchFn } = routedFetch(() => json({ unexpected: true }));
    const handler = createCompanyJobsHandler({ fetchFn, env: {}, now: NOW });
    const { response, json: body } = await postJson<{ error?: string }>(handler, {
      source: 'greenhouse',
      slug: 'acme',
    });
    assert.equal(response.status, 502);
    assert.match(body.error ?? '', /unexpected payload/i);
  });

  it('is wired into a thin Next route module with CORS', async () => {
    assert.equal(companyRoute.runtime, 'nodejs');
    assert.equal(typeof companyRoute.POST, 'function');
    assert.equal(typeof companyRoute.OPTIONS, 'function');
    const options = await companyRoute.OPTIONS();
    assert.equal(options.status, 200);
    assert.equal(options.headers.get('Access-Control-Allow-Origin'), '*');
    assert.equal(options.headers.get('Access-Control-Allow-Methods'), 'GET, POST, OPTIONS');
    const allowedHeaders = options.headers.get('Access-Control-Allow-Headers') ?? '';
    assert.match(allowedHeaders, /Content-Type/);
    assert.match(allowedHeaders, /Authorization/);
  });
});
