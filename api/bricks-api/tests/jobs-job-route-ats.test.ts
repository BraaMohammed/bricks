import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { JobPostingResponse } from '../lib/jobs/types';
import { parseAtsUrl } from '../lib/jobs/ats-api';
import { json, postJson } from './provider-test-helpers';
import { NOW, expectJsonCors, htmlResponse, makeHandler, routedFetch } from './jobs-job-route-helpers';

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

describe('Workable view URLs', () => {
  it('parses Workable view URLs without treating "view" as a board slug', () => {
    assert.deepEqual(parseAtsUrl('https://jobs.workable.com/view/tok/react-engineer'), {
      type: 'workable',
      slug: null,
    });
    assert.deepEqual(parseAtsUrl('https://jobs.workable.com/view/tok'), {
      type: 'workable',
      slug: null,
    });
  });

  it('keeps existing Workable board URL parsing intact', () => {
    assert.deepEqual(parseAtsUrl('https://jobs.workable.com/company/acme/jobs/SHORT3'), {
      type: 'workable',
      slug: 'acme',
      jobId: 'SHORT3',
    });
    assert.deepEqual(parseAtsUrl('https://apply.workable.com/acme/j/SHORT1'), {
      type: 'workable',
      slug: 'acme',
      jobId: 'SHORT1',
    });
  });

  it('does not attempt the bogus Workable ATS API and falls through to the public page', async () => {
    const inputUrl = 'https://jobs.workable.com/view/tok/react-engineer';
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'JobPosting',
      title: 'Workable View Role',
      description: '<p>Full view description</p>',
    })}</script>`;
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
    assert.equal(requests[0].url, inputUrl);
    assert.equal(body.method, 'json-ld');
    assert.equal(body.job?.title, 'Workable View Role');
  });
});
