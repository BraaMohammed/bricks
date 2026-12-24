import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { himalayasSource } from '../lib/jobs/sources/himalayas';
import { workableSource } from '../lib/jobs/sources/workable';
import { json } from './provider-test-helpers';
import { NOW, expectNoSnippet, makeContext, routedFetch } from './jobs-source-test-helpers';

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

  it('requests Himalayas and maps every returned job with full description', async () => {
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
    // Remote does not mean worldwide: the adapter adds no location of its own.
    assert.equal(url.searchParams.has('worldwide'), false);
    assert.equal(url.searchParams.has('country'), false);

    assert.equal(outcome.jobs.length, 5);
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
    assert.equal(
      outcome.jobs.some((item) => item.source_id.includes('/undated/')),
      true,
    );
  });

  it('applies the location it is given and keeps undated jobs mapped', async () => {
    const { fetchFn, requests } = routedFetch(() => json(payload));
    const countryCtx = makeContext({ query: 'react', remote: true }, fetchFn, {}, { locationFilters: ['EG'] });
    const countryOutcome = await himalayasSource.run(countryCtx);
    const url = new URL(requests[0].url);
    assert.equal(url.searchParams.get('country'), 'EG');
    assert.equal(url.searchParams.has('worldwide'), false);
    assert.equal(countryOutcome.jobs.length, 5);

    const anyCtx = makeContext({ query: 'react', postedWithin: 'any' }, fetchFn);
    const anyOutcome = await himalayasSource.run(anyCtx);
    assert.ok(anyOutcome.jobs.some((item) => item.source_id.includes('/undated/')));

    const limitedCtx = makeContext({ query: 'react', limitPerSource: 1 }, fetchFn);
    const limitedOutcome = await himalayasSource.run(limitedCtx);
    // Limit selection is owned by discover, not the source adapter.
    assert.equal(limitedOutcome.jobs.length, 5);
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

  it('maps workable jobs and sends limit, remote, and native query params', async () => {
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

    assert.equal(outcome.jobs.length, 3);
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
    assert.equal(outcome.jobs[2].title, 'Marketing Manager');
  });

  it('omits workplace when not remote and uses limitPerSource up to 20', async () => {
    const { fetchFn, requests } = routedFetch(() => json({ jobs: [] }));
    await workableSource.run(makeContext({ query: 'react', limitPerSource: 5 }, fetchFn));
    const url = new URL(requests[0].url);
    assert.equal(url.searchParams.get('limit'), '5');
    assert.equal(url.searchParams.has('workplace'), false);
  });

  it('paginates Workable with pageToken until nextPageToken is exhausted and returns all mapped rows', async () => {
    const makeJobs = (page: string, count: number, company: string) =>
      Array.from({ length: count }, (_, index) => ({
        id: `${page}-${index}`,
        title: `Full Stack Engineer ${page} ${index}`,
        url: `https://jobs.workable.com/view/${page}-${index}`,
        company: { title: company },
        location: { city: 'Remote', countryName: 'Poland' },
        workplace: 'remote',
        employmentType: 'Full-time',
        created: '2026-12-20T10:00:00.000Z',
        description: '<p>TypeScript role</p>',
      }));
    const pageOneJobs = makeJobs('p1', 20, 'Acme');
    const pageTwoJobs = makeJobs('p2', 10, 'Beta');
    const pageThreeJobs = makeJobs('p3', 5, 'Gamma');
    const { fetchFn, requests } = routedFetch((request) => {
      const url = new URL(request.url);
      const token = url.searchParams.get('pageToken');
      if (token === 'page-2') {
        return json({ jobs: pageTwoJobs, nextPageToken: 'page-3' });
      }
      if (token === 'page-3') {
        return json({ jobs: pageThreeJobs });
      }
      return json({ jobs: pageOneJobs, nextPageToken: 'page-2' });
    });
    const outcome = await workableSource.run(
      makeContext(
        {
          query:
            '("full stack" OR fullstack) AND (typescript OR javascript OR "next.js") AND remote',
          remote: true,
          limitPerSource: 20,
        },
        fetchFn,
      ),
    );

    // limitPerSource=20 allows maxPages=min(5, ceil(20/20)+2)=3; page one already
    // maps 20 rows but later pages must still be fetched for local filtering.
    assert.equal(requests.length, 3);
    const firstUrl = new URL(requests[0].url);
    const secondUrl = new URL(requests[1].url);
    const thirdUrl = new URL(requests[2].url);
    assert.equal(firstUrl.searchParams.get('query'), 'full stack typescript remote');
    assert.equal(firstUrl.searchParams.get('workplace'), 'remote');
    assert.equal(firstUrl.searchParams.has('pageToken'), false);
    assert.equal(secondUrl.searchParams.get('pageToken'), 'page-2');
    assert.equal(thirdUrl.searchParams.get('pageToken'), 'page-3');
    // Adapter maps all fetched rows; discover owns local query/date/limit selection.
    assert.equal(outcome.jobs.length, 35);
    assert.equal(outcome.jobs[0].workplace_type, 'remote');
    assert.equal(outcome.jobs[34].source_id, 'p3-4');
  });

  it('bounds Workable pagination at maxPages when nextPageToken keeps coming', async () => {
    const { fetchFn, requests } = routedFetch((request) => {
      const url = new URL(request.url);
      const token = url.searchParams.get('pageToken');
      const page = token === null ? 0 : Number(token);
      return json({
        jobs: [
          {
            id: `page-${page}`,
            title: 'React Engineer',
            url: `https://jobs.workable.com/view/page-${page}`,
            company: { title: 'Acme' },
            created: '2026-12-20T10:00:00.000Z',
          },
        ],
        nextPageToken: String(page + 1),
      });
    });
    const outcome = await workableSource.run(
      makeContext({ query: 'react', limitPerSource: 20 }, fetchFn),
    );

    assert.equal(requests.length, 3);
    assert.equal(new URL(requests[0].url).searchParams.has('pageToken'), false);
    assert.equal(new URL(requests[1].url).searchParams.get('pageToken'), '1');
    assert.equal(new URL(requests[2].url).searchParams.get('pageToken'), '2');
    assert.equal(outcome.jobs.length, 3);
  });
});
