import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { DiscoverJobsRequest, NormalizedJob, PostedWithin } from '../lib/jobs/types';
import type { JobSearchContext } from '../lib/jobs/source';
import { parseQuery, positiveQueryTerms, simplifiedQuery } from '../lib/jobs/query';
import { himalayasSource } from '../lib/jobs/sources/himalayas';
import { workableSource } from '../lib/jobs/sources/workable';
import { atsSource } from '../lib/jobs/sources/ats';
import { linkedinSource } from '../lib/jobs/sources/linkedin';
import { wellfoundSource } from '../lib/jobs/sources/wellfound';
import { indeedSource } from '../lib/jobs/sources/indeed';
import { ycSource } from '../lib/jobs/sources/yc';
import { json, recorded, type RecordedRequest } from './provider-test-helpers';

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

function makeContext(
  requestOverrides: Partial<DiscoverJobsRequest>,
  fetchFn: typeof fetch,
  env: Record<string, string | undefined> = {},
  extra: Partial<JobSearchContext> = {},
): JobSearchContext {
  const request: DiscoverJobsRequest = {
    query: 'react',
    postedWithin: '7d',
    sources: ['himalayas'],
    limitPerSource: 20,
    remote: false,
    ...requestOverrides,
  };
  const ast = parseQuery(request.query);
  return {
    request,
    ast,
    simplifiedQuery: simplifiedQuery(ast),
    positiveTerms: positiveQueryTerms(ast),
    now: NOW,
    fetchFn,
    env,
    signal: new AbortController().signal,
    ...extra,
  };
}

function expectNoSnippet(job: NormalizedJob): void {
  assert.equal('snippet' in job, false);
}

describe('himalayas source adapter', () => {
  const freshUnix = Date.parse('2026-12-20T12:00:00.000Z') / 1000;
  const oldUnix = Date.parse('2026-12-01T12:00:00.000Z') / 1000;

  const payload = {
    jobs: [
      {
        guid: 'https://himalayas.app/companies/acme/jobs/senior-react-engineer',
        applicationLink: 'https://himalayas.app/companies/acme/jobs/senior-react-engineer?utm_source=api',
        companyName: 'Acme',
        title: 'Senior React Engineer',
        pubDate: freshUnix,
        description: '<p>We build with React and Node.js. Full description remains intact.</p>',
        locationRestrictions: ['Worldwide', 'Europe'],
        employmentType: 'Full Time',
        minSalary: 90000,
        maxSalary: 120000,
        currency: 'USD',
        salaryPeriod: 'annual',
      },
      {
        guid: 'https://himalayas.app/companies/oldco/jobs/react-engineer',
        applicationLink: 'https://himalayas.app/companies/oldco/jobs/react-engineer',
        companyName: 'OldCo',
        title: 'React Engineer',
        pubDate: oldUnix,
        description: 'React role that is too old',
        locationRestrictions: [],
      },
      {
        guid: 'https://himalayas.app/companies/javaco/jobs/react-java-engineer',
        applicationLink: 'https://himalayas.app/companies/javaco/jobs/react-java-engineer',
        companyName: 'JavaCo',
        title: 'React Java Engineer',
        pubDate: freshUnix,
        description: 'React and Java',
        locationRestrictions: ['Europe'],
      },
      {
        guid: 'https://himalayas.app/companies/undated/jobs/react-engineer',
        applicationLink: 'https://himalayas.app/companies/undated/jobs/react-engineer',
        companyName: 'Undated',
        title: 'React Engineer',
        description: 'React role without a date',
        locationRestrictions: ['Worldwide'],
      },
      {
        guid: 'https://himalayas.app/companies/marketing/jobs/marketing-manager',
        applicationLink: 'https://himalayas.app/companies/marketing/jobs/marketing-manager',
        companyName: 'MarketingCo',
        title: 'Marketing Manager',
        pubDate: freshUnix,
        description: 'Brand campaigns',
        locationRestrictions: [],
      },
    ],
  };

  it('requests Himalayas, maps fields, filters locally, and sets full description', async () => {
    const { fetchFn, requests } = routedFetch(() => json(payload));
    const ctx = makeContext(
      { query: 'react NOT java', remote: true, limitPerSource: 20 },
      fetchFn,
    );
    const outcome = await himalayasSource.run(ctx);
    assert.equal(requests.length, 1);
    const url = new URL(requests[0].url);
    assert.equal(url.origin + url.pathname, 'https://himalayas.app/jobs/api/search');
    assert.equal(url.searchParams.get('q'), 'react');
    assert.equal(url.searchParams.get('ai_training'), 'hide');
    assert.equal(url.searchParams.get('worldwide'), 'true');
    assert.equal(url.searchParams.has('country'), false);

    assert.equal(outcome.jobs.length, 1);
    assert.deepEqual(outcome.jobs[0], {
      source: 'himalayas',
      source_id: 'https://himalayas.app/companies/acme/jobs/senior-react-engineer',
      company: 'Acme',
      title: 'Senior React Engineer',
      url: 'https://himalayas.app/companies/acme/jobs/senior-react-engineer',
      apply_url: 'https://himalayas.app/companies/acme/jobs/senior-react-engineer?utm_source=api',
      location_raw: 'Worldwide, Europe',
      workplace_type: null,
      employment_type: 'Full Time',
      salary_min: 90000,
      salary_max: 120000,
      salary_currency: 'USD',
      salary_period: 'annual',
      published_at: '2026-12-20T12:00:00.000Z',
      description_html: '<p>We build with React and Node.js. Full description remains intact.</p>',
      fetched_at: NOW.toISOString(),
    });
    expectNoSnippet(outcome.jobs[0]);
  });

  it('uses country instead of worldwide when country is provided and keeps undated jobs only for any', async () => {
    const { fetchFn, requests } = routedFetch(() => json(payload));
    const countryCtx = makeContext({ query: 'react', remote: true, country: 'EG' }, fetchFn);
    const countryOutcome = await himalayasSource.run(countryCtx);
    const url = new URL(requests[0].url);
    assert.equal(url.searchParams.get('country'), 'EG');
    assert.equal(url.searchParams.has('worldwide'), false);
    assert.equal(countryOutcome.jobs.length, 2);

    const anyCtx = makeContext({ query: 'react', postedWithin: 'any' }, fetchFn);
    const anyOutcome = await himalayasSource.run(anyCtx);
    assert.ok(anyOutcome.jobs.some((item) => item.source_id.includes('/undated/')));

    const limitedCtx = makeContext({ query: 'react', limitPerSource: 1 }, fetchFn);
    const limitedOutcome = await himalayasSource.run(limitedCtx);
    assert.equal(limitedOutcome.jobs.length, 1);
  });

  it('throws a concise error for non-OK responses', async () => {
    const { fetchFn } = routedFetch(() => json({ error: 'upstream down' }, 503));
    await assert.rejects(
      () => himalayasSource.run(makeContext({}, fetchFn)),
      /Himalayas search failed: HTTP 503/,
    );
  });
});

describe('workable source adapter', () => {
  const payload = {
    jobs: [
      {
        id: 'w-1',
        title: 'React Engineer',
        url: 'https://jobs.workable.com/view/tok/react-engineer',
        company: { title: 'Acme' },
        location: { city: 'Boulder', subregion: 'Colorado', countryName: 'United States' },
        workplace: 'on_site',
        employmentType: 'Full-time',
        created: '2026-12-20T10:00:00.000Z',
        description: '<p>React and Node</p>',
        state: 'published',
      },
      {
        id: 'w-2',
        title: 'React Engineer',
        url: 'https://jobs.workable.com/view/tok/old-react-engineer',
        company: { title: 'OldCo' },
        location: { city: 'London', subregion: '', countryName: 'United Kingdom' },
        workplace: 'remote',
        employmentType: 'Contract',
        created: '2026-11-01T10:00:00.000Z',
        description: 'Old React role',
      },
      {
        id: 'w-3',
        title: 'Marketing Manager',
        url: 'https://jobs.workable.com/view/tok/marketing-manager',
        company: { title: 'MarketingCo' },
        location: null,
        workplace: 'hybrid',
        employmentType: 'Full-time',
        created: '2026-12-20T10:00:00.000Z',
        description: 'Brand campaigns',
      },
    ],
  };

  it('maps workable jobs, applies limit and remote params, and filters locally', async () => {
    const { fetchFn, requests } = routedFetch(() => json(payload));
    const ctx = makeContext(
      { query: 'react', remote: true, limitPerSource: 50 },
      fetchFn,
    );
    const outcome = await workableSource.run(ctx);
    assert.equal(requests.length, 1);
    const url = new URL(requests[0].url);
    assert.equal(url.origin + url.pathname, 'https://jobs.workable.com/api/v1/jobs');
    assert.equal(url.searchParams.get('query'), 'react');
    assert.equal(url.searchParams.get('limit'), '20');
    assert.equal(url.searchParams.get('workplace'), 'remote');

    assert.equal(outcome.jobs.length, 1);
    assert.deepEqual(outcome.jobs[0], {
      source: 'workable',
      source_id: 'w-1',
      company: 'Acme',
      title: 'React Engineer',
      url: 'https://jobs.workable.com/view/tok/react-engineer',
      apply_url: 'https://jobs.workable.com/view/tok/react-engineer',
      location_raw: 'Boulder, Colorado, United States',
      workplace_type: 'on_site',
      employment_type: 'Full-time',
      salary_min: null,
      salary_max: null,
      salary_currency: null,
      salary_period: null,
      published_at: '2026-12-20T10:00:00.000Z',
      description_html: '<p>React and Node</p>',
      fetched_at: NOW.toISOString(),
    });
    expectNoSnippet(outcome.jobs[0]);
  });

  it('omits workplace when not remote and uses limitPerSource up to 20', async () => {
    const { fetchFn, requests } = routedFetch(() => json({ jobs: [] }));
    await workableSource.run(makeContext({ query: 'react', limitPerSource: 5 }, fetchFn));
    const url = new URL(requests[0].url);
    assert.equal(url.searchParams.get('limit'), '5');
    assert.equal(url.searchParams.has('workplace'), false);
  });

  it('paginates Workable with nextPageToken and matches remote via workplace_type', async () => {
    const pageOneJobs = Array.from({ length: 20 }, (_, index) => ({
      id: `p1-${index}`,
      title: `Full Stack Engineer ${index}`,
      url: `https://jobs.workable.com/view/p1-${index}`,
      company: { title: 'Acme' },
      location: { city: 'Remote', countryName: 'Poland' },
      workplace: 'remote',
      employmentType: 'Full-time',
      created: '2026-12-20T10:00:00.000Z',
      description: '<p>TypeScript role</p>',
    }));
    const pageTwoJobs = Array.from({ length: 10 }, (_, index) => ({
      id: `p2-${index}`,
      title: `Full Stack Engineer B ${index}`,
      url: `https://jobs.workable.com/view/p2-${index}`,
      company: { title: 'Beta' },
      location: { countryName: 'Spain' },
      workplace: 'remote',
      employmentType: 'Full-time',
      created: '2026-12-20T10:00:00.000Z',
      description: '<p>TypeScript role</p>',
    }));
    const { fetchFn, requests } = routedFetch((request) => {
      const url = new URL(request.url);
      if (url.searchParams.get('pageToken') === 'page-2') {
        return json({ jobs: pageTwoJobs });
      }
      return json({ jobs: pageOneJobs, nextPageToken: 'page-2' });
    });
    const outcome = await workableSource.run(
      makeContext(
        { query: '("full stack" OR fullstack) AND (typescript OR javascript OR "next.js") AND remote', remote: true, limitPerSource: 25 },
        fetchFn,
      ),
    );

    assert.equal(requests.length, 2);
    const firstUrl = new URL(requests[0].url);
    const secondUrl = new URL(requests[1].url);
    assert.equal(firstUrl.searchParams.get('query'), 'full stack typescript');
    assert.equal(firstUrl.searchParams.get('workplace'), 'remote');
    assert.equal(secondUrl.searchParams.get('pageToken'), 'page-2');
    assert.equal(outcome.jobs.length, 25);
    assert.equal(outcome.jobs[0].workplace_type, 'remote');
    assert.equal(outcome.jobs[24].source_id, 'p2-4');
  });
});

describe('ats source adapter (Exa Search)', () => {
  it('queries each ATS domain group in parallel and maps results with snippets', async () => {
    const { fetchFn, requests } = routedFetch((request) => {
      const domains = (request.body as { includeDomains?: string[] }).includeDomains ?? [];
      if (domains.includes('boards.greenhouse.io')) {
        return json({
          results: [
            {
              id: 'exa-1',
              title: 'Senior React Engineer @ Acme',
              url: 'https://boards.greenhouse.io/acme/jobs/1/application?gh_src=xyz&utm_source=exa',
              publishedDate: '2026-12-20T00:00:00.000Z',
              highlights: ['React engineer', 'Remote friendly'],
            },
            {
              title: 'React Developer',
              url: 'https://jobs.lever.co/globex/uuid-1?utm_source=exa',
              publishedDate: '2026-12-19T08:00:00.000Z',
            },
            {
              id: 'exa-3',
              title: 'Marketing Manager',
              url: 'https://boards.greenhouse.io/acme/jobs/3',
              publishedDate: '2026-12-20T00:00:00.000Z',
              highlights: ['Brand campaigns'],
            },
            {
              id: 'exa-4',
              title: 'React Engineer @ OldCo',
              url: 'https://boards.greenhouse.io/oldco/jobs/4',
              publishedDate: '2026-11-01T00:00:00.000Z',
              highlights: ['React'],
            },
          ],
        });
      }
      return json({ results: [] });
    });

    const ctx = makeContext(
      { query: 'react', remote: true, country: 'EG', limitPerSource: 20 },
      fetchFn,
      { EXA_API_KEY: 'exa-secret-key' },
    );
    const outcome = await atsSource.run(ctx);

    assert.equal(requests.length, 10);
    for (const request of requests) {
      assert.equal(request.url, 'https://api.exa.ai/search');
      assert.equal(request.method, 'POST');
      assert.equal(request.headers['x-api-key'], 'exa-secret-key');
      const body = request.body as Record<string, unknown>;
      assert.equal(body.query, 'react remote EG');
      assert.equal(body.numResults, 5);
      assert.equal(body.startPublishedDate, '2026-12-15T12:00:00.000Z');
      assert.deepEqual(body.contents, { highlights: true });
      assert.deepEqual((body.contents as Record<string, unknown>).text, undefined);
    }
    const allDomains = requests.flatMap(
      (request) => (request.body as { includeDomains: string[] }).includeDomains,
    );
    for (const domain of [
      'boards.greenhouse.io',
      'job-boards.greenhouse.io',
      'jobs.lever.co',
      'jobs.ashbyhq.com',
      'jobs.workable.com',
      'apply.workable.com',
      'jobs.smartrecruiters.com',
      '*.recruitee.com',
      '*.teamtailor.com',
      '*.jobs.personio.de',
      '*.jobs.personio.com',
      '*.myworkdayjobs.com',
      '*.bamboohr.com',
    ]) {
      assert.ok(allDomains.includes(domain), `missing domain ${domain}`);
    }

    assert.equal(outcome.jobs.length, 2);
    assert.deepEqual(outcome.jobs[0], {
      source: 'ats',
      source_id: 'exa-1',
      company: 'Acme',
      title: 'Senior React Engineer',
      url: 'https://boards.greenhouse.io/acme/jobs/1/application?gh_src=xyz&utm_source=exa',
      apply_url: 'https://boards.greenhouse.io/acme/jobs/1',
      location_raw: null,
      workplace_type: null,
      employment_type: null,
      salary_min: null,
      salary_max: null,
      salary_currency: null,
      salary_period: null,
      published_at: '2026-12-20T00:00:00.000Z',
      description_html: null,
      snippet: 'React engineer Remote friendly',
      fetched_at: NOW.toISOString(),
    });
    assert.deepEqual(outcome.jobs[1], {
      source: 'ats',
      source_id: 'https://jobs.lever.co/globex/uuid-1?utm_source=exa',
      company: 'Globex',
      title: 'React Developer',
      url: 'https://jobs.lever.co/globex/uuid-1?utm_source=exa',
      apply_url: 'https://jobs.lever.co/globex/uuid-1',
      location_raw: null,
      workplace_type: null,
      employment_type: null,
      salary_min: null,
      salary_max: null,
      salary_currency: null,
      salary_period: null,
      published_at: '2026-12-19T08:00:00.000Z',
      description_html: null,
      snippet: null,
      fetched_at: NOW.toISOString(),
    });
  });

  it('honors JOBS_ATS_DOMAINS, clamps results per group, and omits the date filter for any', async () => {
    const env = {
      EXA_API_KEY: 'exa-key',
      JOBS_ATS_DOMAINS: JSON.stringify([{ name: 'Custom', domains: ['jobs.example.com'] }]),
      JOBS_ATS_RESULTS_PER_GROUP: '99',
    };
    const { fetchFn, requests } = routedFetch(() => json({ results: [] }));
    const ctx = makeContext({ query: 'react', postedWithin: 'any' }, fetchFn, env);
    const outcome = await atsSource.run(ctx);
    assert.equal(outcome.jobs.length, 0);
    assert.equal(requests.length, 1);
    const body = requests[0].body as Record<string, unknown>;
    assert.equal(body.numResults, 10);
    assert.deepEqual(body.includeDomains, ['jobs.example.com']);
    assert.equal('startPublishedDate' in body, false);

    const low = routedFetch(() => json({ results: [] }));
    await atsSource.run(
      makeContext({}, low.fetchFn, { ...env, JOBS_ATS_RESULTS_PER_GROUP: '0' }),
    );
    assert.equal((low.requests[0].body as Record<string, unknown>).numResults, 1);

    const fallback = routedFetch(() => json({ results: [] }));
    await atsSource.run(
      makeContext({}, fallback.fetchFn, { ...env, JOBS_ATS_RESULTS_PER_GROUP: 'abc' }),
    );
    assert.equal((fallback.requests[0].body as Record<string, unknown>).numResults, 5);
  });

  it('reports invalid JOBS_ATS_DOMAINS configuration', async () => {
    const { fetchFn, requests } = routedFetch(() => json({ results: [] }));
    await assert.rejects(
      () =>
        atsSource.run(
          makeContext({}, fetchFn, { EXA_API_KEY: 'exa-key', JOBS_ATS_DOMAINS: 'not-json' }),
        ),
      /JOBS_ATS_DOMAINS/,
    );
    assert.equal(requests.length, 0);
  });

  it('aggregates group failures: partial success returns jobs with a warning, total failure rejects', async () => {
    const env = {
      EXA_API_KEY: 'exa-secret-key',
      JOBS_ATS_DOMAINS: JSON.stringify([
        { name: 'Good', domains: ['good.example.com'] },
        { name: 'Bad', domains: ['bad.example.com'] },
      ]),
    };

    const partial = routedFetch((request) => {
      const domains = (request.body as { includeDomains: string[] }).includeDomains;
      if (domains.includes('good.example.com')) {
        return json({
          results: [
            {
              id: 'good-1',
              title: 'React Engineer @ GoodCo',
              url: 'https://good.example.com/jobs/1',
              publishedDate: '2026-12-20T00:00:00.000Z',
              highlights: ['React'],
            },
          ],
        });
      }
      return json({ error: 'upstream exploded' }, 500);
    });
    const partialOutcome = await atsSource.run(makeContext({}, partial.fetchFn, env));
    assert.equal(partialOutcome.jobs.length, 1);
    assert.match(partialOutcome.warning ?? '', /Bad/);

    const allFail = routedFetch(() => json({ error: 'down' }, 500));
    await assert.rejects(
      () => atsSource.run(makeContext({}, allFail.fetchFn, env)),
      /Exa ATS search/,
    );
  });
});

describe('linkedin source adapter (Apify)', () => {
  const items = [
    {
      id: '4496672100',
      title: 'Senior React Engineer',
      company: 'Affirm',
      url: 'https://www.linkedin.com/jobs/view/4496672100/',
      applyUrl: null,
      location: 'Boise, ID',
      workplaceType: null,
      employmentType: 'Full-time',
      salary: null,
      publishedAt: '2026-12-20T00:00:00.000Z',
      postedAt: '2 days ago',
      description: 'plain text React and Node',
      descriptionHtml: '<section><p>We use React and Node.</p></section>',
    },
    {
      id: '2',
      title: 'Full Stack Engineer',
      company: 'Globex',
      url: 'https://www.linkedin.com/jobs/view/2/',
      applyUrl: 'https://globex.example/apply/2',
      location: 'Remote',
      workplaceType: 'remote',
      employmentType: 'Contract',
      salary: { min: 100000, max: 150000, currency: 'USD' },
      publishedAt: '2026-12-21T00:00:00.000Z',
      description: 'React Node role',
      descriptionHtml: null,
    },
    {
      id: '3',
      title: 'React Engineer',
      company: 'OldCo',
      url: 'https://www.linkedin.com/jobs/view/3/',
      publishedAt: '2026-11-01T00:00:00.000Z',
      description: 'React',
    },
    {
      id: '4',
      title: 'Java Developer',
      company: 'JavaCo',
      url: 'https://www.linkedin.com/jobs/view/4/',
      publishedAt: '2026-12-21T00:00:00.000Z',
      description: 'Java Spring',
    },
  ];

  it('posts the documented input and maps LinkedIn items', async () => {
    const { fetchFn, requests } = routedFetch(() => json(items));
    const ctx = makeContext(
      { query: 'react node', postedWithin: '3d', remote: true, country: 'EG', limitPerSource: 12 },
      fetchFn,
      { APIFY_API_TOKEN: 'apify-token' },
    );
    const outcome = await linkedinSource.run(ctx);
    assert.equal(requests.length, 1);
    assert.equal(
      requests[0].url,
      'https://api.apify.com/v2/acts/crabwalker~linkedin-jobs-scraper/run-sync-get-dataset-items?clean=true',
    );
    assert.equal(requests[0].method, 'POST');
    assert.equal(requests[0].headers.authorization, 'Bearer apify-token');
    assert.deepEqual(requests[0].body, {
      keywords: 'react node',
      location: 'EG',
      maxItems: 12,
      includeDescription: true,
      datePosted: 'pastWeek',
      workplaceType: ['remote'],
    });

    assert.equal(outcome.jobs.length, 2);
    assert.deepEqual(outcome.jobs[0], {
      source: 'linkedin',
      source_id: '4496672100',
      company: 'Affirm',
      title: 'Senior React Engineer',
      url: 'https://www.linkedin.com/jobs/view/4496672100/',
      apply_url: 'https://www.linkedin.com/jobs/view/4496672100/',
      location_raw: 'Boise, ID',
      workplace_type: null,
      employment_type: 'Full-time',
      salary_min: null,
      salary_max: null,
      salary_currency: null,
      salary_period: null,
      published_at: '2026-12-20T00:00:00.000Z',
      description_html: '<section><p>We use React and Node.</p></section>',
      fetched_at: NOW.toISOString(),
    });
    expectNoSnippet(outcome.jobs[0]);
    assert.equal(outcome.jobs[1].apply_url, 'https://globex.example/apply/2');
    assert.equal(outcome.jobs[1].workplace_type, 'remote');
    assert.equal(outcome.jobs[1].employment_type, 'Contract');
    assert.equal(outcome.jobs[1].salary_min, 100000);
    assert.equal(outcome.jobs[1].salary_max, 150000);
    assert.equal(outcome.jobs[1].salary_currency, null);
    assert.equal(outcome.jobs[1].description_html, 'React Node role');
  });

  it('maps postedWithin to actor datePosted and omits workplaceType when not remote', async () => {
    const cases: Array<[PostedWithin, string]> = [
      ['24h', 'past24Hours'],
      ['3d', 'pastWeek'],
      ['7d', 'pastWeek'],
      ['2w', 'pastMonth'],
      ['1m', 'pastMonth'],
      ['any', 'anyTime'],
    ];
    for (const [postedWithin, datePosted] of cases) {
      const { fetchFn, requests } = routedFetch(() => json([]));
      await linkedinSource.run(
        makeContext({ postedWithin, remote: false }, fetchFn, { APIFY_API_TOKEN: 'token' }),
      );
      const body = requests[0].body as Record<string, unknown>;
      assert.equal(body.datePosted, datePosted, postedWithin);
      assert.equal('workplaceType' in body, false);
    }
  });

  it('falls back to APIFY_API_KEY for the bearer token', async () => {
    const { fetchFn, requests } = routedFetch(() => json([]));
    assert.equal(linkedinSource.missingConfig({ APIFY_API_KEY: 'fallback-key' }), null);
    await linkedinSource.run(makeContext({}, fetchFn, { APIFY_API_KEY: 'fallback-key' }));
    assert.equal(requests[0].headers.authorization, 'Bearer fallback-key');
    assert.match(linkedinSource.missingConfig({}) ?? '', /APIFY_API_TOKEN/);
  });
});

describe('wellfound source adapter (Apify)', () => {
  const items = [
    {
      jobId: '5356884',
      title: 'Software Engineer',
      companyName: 'D-Recall',
      url: 'https://wellfound.com/jobs/5356884-software-engineer',
      applyUrl: 'https://wellfound.com/jobs/5356884-software-engineer?autoOpenApplication=true',
      location: 'New York City',
      isRemote: true,
      remotePolicy: 'onsite_or_remote',
      employmentType: 'Full-time',
      salaryMin: 130000,
      salaryMax: 165000,
      salaryCurrency: 'USD',
      salaryPeriod: 'year',
      postedAt: '2026-12-20T16:02:27Z',
      description: 'React full stack role',
      descriptionHtml: '<p>React full stack role</p>',
      descriptionMarkdown: null,
    },
    {
      jobId: '5356885',
      title: 'Full Stack Developer',
      companyName: 'StartupCo',
      url: 'https://wellfound.com/jobs/5356885-full-stack-developer',
      applyUrl: null,
      location: 'London',
      isRemote: false,
      remotePolicy: 'hybrid',
      employmentType: 'Full-time',
      salaryMin: null,
      salaryMax: null,
      salaryCurrency: null,
      salaryPeriod: null,
      postedAt: '2026-12-21T00:00:00.000Z',
      description: 'React full stack role',
      descriptionHtml: null,
      descriptionMarkdown: '# Full stack React role',
    },
    {
      jobId: '3',
      title: 'React Engineer',
      companyName: 'OldCo',
      url: 'https://wellfound.com/jobs/3-react-engineer',
      postedAt: '2026-11-01T00:00:00.000Z',
      description: 'React',
    },
  ];

  it('maps wellfound items and sends an inferred role from the query', async () => {
    const { fetchFn, requests } = routedFetch(() => json(items));
    const ctx = makeContext(
      { query: 'react "full stack" AND NOT java', remote: true, limitPerSource: 7 },
      fetchFn,
      { APIFY_API_TOKEN: 'apify-token' },
    );
    const outcome = await wellfoundSource.run(ctx);
    assert.equal(requests.length, 1);
    assert.equal(
      requests[0].url,
      'https://api.apify.com/v2/acts/tortuga~wellfound-jobs-scraper/run-sync-get-dataset-items?clean=true',
    );
    assert.deepEqual(requests[0].body, {
      roles: ['frontend-engineer'],
      remoteOnly: true,
      maxItems: 7,
      includeDetails: true,
      maxPagesPerSearch: 1,
    });

    assert.equal(outcome.jobs.length, 2);
    assert.deepEqual(outcome.jobs[0], {
      source: 'wellfound',
      source_id: '5356884',
      company: 'D-Recall',
      title: 'Software Engineer',
      url: 'https://wellfound.com/jobs/5356884-software-engineer',
      apply_url: 'https://wellfound.com/jobs/5356884-software-engineer?autoOpenApplication=true',
      location_raw: 'New York City',
      workplace_type: 'remote',
      employment_type: 'Full-time',
      salary_min: 130000,
      salary_max: 165000,
      salary_currency: 'USD',
      salary_period: 'year',
      published_at: '2026-12-20T16:02:27.000Z',
      description_html: '<p>React full stack role</p>',
      fetched_at: NOW.toISOString(),
    });
    expectNoSnippet(outcome.jobs[0]);
    assert.equal(outcome.jobs[1].workplace_type, 'hybrid');
    assert.equal(outcome.jobs[1].apply_url, 'https://wellfound.com/jobs/5356885-full-stack-developer');
    assert.equal(outcome.jobs[1].description_html, '# Full stack React role');
  });

  it('infers a Wellfound role from the query so the actor always gets roles or start URLs', async () => {
    const cases: Array<[string, string[]]> = [
      ['full stack remote', ['full-stack-engineer']],
      ['front end developer AND next.js', ['frontend-engineer']],
      ['machine learning engineer', ['machine-learning-engineer']],
      ['health care customer support', ['customer-support']],
      ['quantum wizard', ['quantum-wizard']],
    ];
    for (const [query, expectedRoles] of cases) {
      const { fetchFn, requests } = routedFetch(() => json([]));
      const ctx = makeContext({ query }, fetchFn, { APIFY_API_KEY: 'apify-token' });
      await wellfoundSource.run(ctx);
      assert.equal(requests.length, 1);
      const body = requests[0].body as Record<string, unknown>;
      assert.deepEqual(body.roles, expectedRoles, query);
    }
  });
});

describe('indeed source adapter (Apify)', () => {
  const items = [
    {
      key: '7f2886ff24f40efa',
      url: 'https://www.indeed.com/viewjob?jk=7f2886ff24f40efa',
      title: 'Java Angular Full Stack Engineer',
      jobUrl: 'https://stellaritgroup.oorwin.ai/careers/job/1?source=indeed',
      datePublished: '2026-12-20T16:27:00.000Z',
      dateOnIndeed: '2026-12-20T23:22:37.130Z',
      location: { countryName: 'United States', countryCode: 'US', admin1Code: 'MO', city: 'St. Louis' },
      employer: { name: 'Stellar IT Solutions LLC' },
      attributes: { DSQF7: 'Remote' },
      baseSalary: { min: 52, max: 58, unitOfWork: 'HOUR', currencyCode: 'USD' },
      description: { text: 'Full stack React contract', html: '<div><p>Full stack React contract</p></div>' },
    },
    {
      key: 'b452db47ec7bbc00',
      url: 'https://www.indeed.com/viewjob?jk=b452db47ec7bbc00',
      title: 'Full Stack Developer (Remote)',
      datePublished: null,
      dateOnIndeed: '2026-12-21T13:43:50.294Z',
      location: { countryName: 'United States', admin1Code: '', city: 'Remote' },
      employer: null,
      attributes: {},
      baseSalary: { min: null, max: null, unitOfWork: null, currencyCode: null },
      description: { text: 'React and Node remote role' },
    },
    {
      key: 'old',
      url: 'https://www.indeed.com/viewjob?jk=old',
      title: 'Full Stack React Engineer',
      datePublished: '2026-11-01T00:00:00.000Z',
      location: { countryName: 'United States', city: 'Austin' },
      employer: { name: 'OldCo' },
      attributes: {},
      description: { text: 'React' },
    },
  ];

  it('maps indeed items including salary, workplace, and description', async () => {
    const { fetchFn, requests } = routedFetch(() => json(items));
    const ctx = makeContext(
      { query: 'full stack', postedWithin: '7d', remote: true, country: 'EG', limitPerSource: 5 },
      fetchFn,
      { APIFY_API_TOKEN: 'apify-token' },
    );
    const outcome = await indeedSource.run(ctx);
    assert.equal(requests.length, 1);
    assert.equal(
      requests[0].url,
      'https://api.apify.com/v2/acts/valig~indeed-jobs-scraper/run-sync-get-dataset-items?clean=true',
    );
    assert.deepEqual(requests[0].body, {
      country: 'eg',
      title: 'full stack',
      location: 'remote',
      limit: 5,
      datePosted: '7',
    });

    assert.equal(outcome.jobs.length, 2);
    assert.deepEqual(outcome.jobs[0], {
      source: 'indeed',
      source_id: '7f2886ff24f40efa',
      company: 'Stellar IT Solutions LLC',
      title: 'Java Angular Full Stack Engineer',
      url: 'https://www.indeed.com/viewjob?jk=7f2886ff24f40efa',
      apply_url: 'https://stellaritgroup.oorwin.ai/careers/job/1?source=indeed',
      location_raw: 'St. Louis, MO, United States',
      workplace_type: 'remote',
      employment_type: null,
      salary_min: 52,
      salary_max: 58,
      salary_currency: 'USD',
      salary_period: 'hour',
      published_at: '2026-12-20T16:27:00.000Z',
      description_html: '<div><p>Full stack React contract</p></div>',
      fetched_at: NOW.toISOString(),
    });
    expectNoSnippet(outcome.jobs[0]);
    assert.equal(outcome.jobs[1].company, '');
    assert.equal(outcome.jobs[1].apply_url, 'https://www.indeed.com/viewjob?jk=b452db47ec7bbc00');
    assert.equal(outcome.jobs[1].location_raw, 'Remote, United States');
    assert.equal(outcome.jobs[1].workplace_type, 'remote');
    assert.equal(outcome.jobs[1].salary_min, null);
    assert.equal(outcome.jobs[1].published_at, '2026-12-21T13:43:50.294Z');
    assert.equal(outcome.jobs[1].description_html, 'React and Node remote role');
  });

  it('maps postedWithin datePosted values and country fallbacks', async () => {
    const dateCases: Array<[PostedWithin, string | undefined]> = [
      ['24h', '1'],
      ['3d', '3'],
      ['7d', '7'],
      ['2w', '14'],
      ['1m', undefined],
      ['any', undefined],
    ];
    for (const [postedWithin, datePosted] of dateCases) {
      const { fetchFn, requests } = routedFetch(() => json([]));
      await indeedSource.run(
        makeContext({ postedWithin, remote: false }, fetchFn, { APIFY_API_TOKEN: 'token' }),
      );
      const body = requests[0].body as Record<string, unknown>;
      assert.equal(body.location, '');
      assert.equal(body.country, 'us');
      assert.equal(body.datePosted, datePosted, postedWithin);
      if (datePosted === undefined) assert.equal('datePosted' in body, false);
    }

    const unsupported = routedFetch(() => json([]));
    await indeedSource.run(
      makeContext({ country: 'ZZ', remote: false }, unsupported.fetchFn, { APIFY_API_TOKEN: 'token' }),
    );
    assert.equal((unsupported.requests[0].body as Record<string, unknown>).country, 'us');
  });
});

describe('yc source adapter (Apify)', () => {
  const items = [
    {
      record_type: 'job',
      id: '123045',
      title: 'Full-Stack Engineer (Remote)',
      company: 'Maintouch',
      url: 'https://www.workatastartup.com/jobs/123045',
      apply_url: 'https://account.ycombinator.com/authenticate?continue=abc',
      location: 'Remote',
      work_arrangement: 'remote',
      employment_type: 'Full-time',
      salary_min: 45000,
      salary_max: 205000,
      salary_currency: 'USD',
      salary_period: 'year',
      posted_at_approx: '2026-12-20',
      posted_ago: '2 days',
      description: 'Full stack React role',
      description_html: '<p>Full stack React role</p>',
    },
    {
      record_type: 'job',
      id: '123046',
      title: 'Full Stack Engineer',
      company: 'BioRender',
      url: 'https://www.workatastartup.com/jobs/123046',
      apply_url: null,
      location: 'Remote (US)',
      work_arrangement: 'hybrid',
      employment_type: 'Full-time',
      salary_min: null,
      salary_max: null,
      salary_currency: null,
      salary_period: null,
      posted_at_approx: '2026-12-21',
      posted_ago: '1 day',
      description: 'React full stack role',
      description_html: null,
    },
    { record_type: 'target', id: null, title: null, company: null },
    {
      record_type: 'job',
      id: '4',
      title: 'Full Stack Engineer',
      company: 'OldCo',
      url: 'https://www.workatastartup.com/jobs/4',
      work_arrangement: 'remote',
      posted_at_approx: '2026-11-15',
      description: 'React full stack',
    },
    {
      record_type: 'job',
      id: '5',
      title: 'Marketing Lead',
      company: 'AdCo',
      url: 'https://www.workatastartup.com/jobs/5',
      work_arrangement: 'onsite',
      posted_at_approx: '2026-12-21',
      description: 'Brand marketing',
    },
  ];

  it('filters to job records and maps YC fields', async () => {
    const { fetchFn, requests } = routedFetch(() => json(items));
    const ctx = makeContext(
      { query: 'full stack', remote: true, limitPerSource: 6 },
      fetchFn,
      { APIFY_API_TOKEN: 'apify-token' },
    );
    const outcome = await ycSource.run(ctx);
    assert.equal(requests.length, 1);
    assert.equal(
      requests[0].url,
      'https://api.apify.com/v2/acts/hyperbach~workatastartup-jobs-scraper/run-sync-get-dataset-items?clean=true',
    );
    assert.deepEqual(requests[0].body, {
      queries: ['full stack'],
      locationTypes: ['remote'],
      postedWithin: '7d',
      maxItems: 6,
    });

    assert.equal(outcome.jobs.length, 2);
    assert.deepEqual(outcome.jobs[0], {
      source: 'yc',
      source_id: '123045',
      company: 'Maintouch',
      title: 'Full-Stack Engineer (Remote)',
      url: 'https://www.workatastartup.com/jobs/123045',
      apply_url: 'https://account.ycombinator.com/authenticate?continue=abc',
      location_raw: 'Remote',
      workplace_type: 'remote',
      employment_type: 'Full-time',
      salary_min: 45000,
      salary_max: 205000,
      salary_currency: 'USD',
      salary_period: 'year',
      published_at: '2026-12-20T00:00:00.000Z',
      description_html: '<p>Full stack React role</p>',
      fetched_at: NOW.toISOString(),
    });
    expectNoSnippet(outcome.jobs[0]);
    assert.equal(outcome.jobs[1].apply_url, 'https://www.workatastartup.com/jobs/123046');
    assert.equal(outcome.jobs[1].description_html, 'React full stack role');
  });

  it('maps postedWithin and keeps item work arrangement when not remote', async () => {
    const cases: Array<[PostedWithin, string]> = [
      ['24h', '24h'],
      ['3d', '7d'],
      ['7d', '7d'],
      ['2w', '2w'],
      ['1m', '1m'],
      ['any', 'any'],
    ];
    for (const [postedWithin, mapped] of cases) {
      const { fetchFn, requests } = routedFetch(() => json([]));
      await ycSource.run(
        makeContext({ postedWithin, remote: false }, fetchFn, { APIFY_API_TOKEN: 'token' }),
      );
      const body = requests[0].body as Record<string, unknown>;
      assert.equal(body.postedWithin, mapped, postedWithin);
      assert.deepEqual(body.locationTypes, []);
    }

    const { fetchFn } = routedFetch(() => json(items));
    const outcome = await ycSource.run(
      makeContext({ query: 'full stack', remote: false }, fetchFn, { APIFY_API_TOKEN: 'token' }),
    );
    assert.equal(outcome.jobs[0].workplace_type, 'remote');
    assert.equal(outcome.jobs[1].workplace_type, 'hybrid');
  });
});
