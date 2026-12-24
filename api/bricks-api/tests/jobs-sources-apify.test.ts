import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { parseLocation } from '../lib/jobs/location';
import type { PostedWithin } from '../lib/jobs/types';
import { linkedinSource } from '../lib/jobs/sources/linkedin';
import { inferWellfoundRoles, wellfoundSource } from '../lib/jobs/sources/wellfound';
import { parseQuery } from '../lib/jobs/query';
import { indeedSource } from '../lib/jobs/sources/indeed';
import { ycSource } from '../lib/jobs/sources/yc';
import { json } from './provider-test-helpers';
import { NOW, expectNoSnippet, makeContext, routedFetch } from './jobs-source-test-helpers';

const rolesFor = (query: string): string[] => wellfoundSource.terms!(parseQuery(query));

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
      { query: 'react node', postedWithin: '3d', remote: true, limitPerSource: 12 },
      fetchFn,
      { APIFY_API_TOKEN: 'apify-token' },
      { locationFilters: ['EG'] },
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

    assert.equal(outcome.jobs.length, 4);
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
    assert.equal(outcome.jobs[1].salary_currency, 'USD');
    assert.equal(outcome.jobs[1].description_html, 'React Node role');
    assert.equal(outcome.jobs[3].title, 'Java Developer');
  });

  it('maps the actor top-level currency field for salary_currency', async () => {
    const { fetchFn } = routedFetch(() =>
      json([
        {
          id: '5',
          title: 'React Engineer',
          company: 'EuroCo',
          url: 'https://www.linkedin.com/jobs/view/5/',
          currency: 'EUR',
          salary: { min: 10, max: 20 },
        },
      ]),
    );
    const outcome = await linkedinSource.run(
      makeContext({}, fetchFn, { APIFY_API_TOKEN: 'apify-token' }),
    );
    assert.equal(outcome.jobs.length, 1);
    assert.equal(outcome.jobs[0].salary_currency, 'EUR');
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

  it('maps wellfound items and sends an inferred role from positive query terms', async () => {
    const { fetchFn, requests } = routedFetch(() => json(items));
    const ctx = makeContext(
      { query: 'react "full stack" AND NOT java', remote: true, limitPerSource: 7 },
      fetchFn,
      { APIFY_API_TOKEN: 'apify-token' },
      { queries: rolesFor('react "full stack" AND NOT java') },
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

    assert.equal(outcome.jobs.length, 3);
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
    assert.equal(outcome.jobs[2].source_id, '3');
  });

  it('infers a Wellfound role from positive terms only so negated terms are ignored', async () => {
    assert.deepEqual(inferWellfoundRoles(['python']), ['python']);
    const cases: Array<[string, string[]]> = [
      ['full stack remote', ['full-stack-engineer']],
      ['front end developer AND next.js', ['frontend-engineer']],
      ['machine learning engineer', ['machine-learning-engineer']],
      ['health care customer support', ['customer-support']],
      ['quantum wizard', ['quantum-wizard']],
      ['python -react', ['python']],
      ['python NOT react', ['python']],
    ];
    for (const [query, expectedRoles] of cases) {
      const { fetchFn, requests } = routedFetch(() => json([]));
      const ctx = makeContext(
        { query },
        fetchFn,
        { APIFY_API_KEY: 'apify-token' },
        { queries: rolesFor(query) },
      );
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
      { query: 'full stack', postedWithin: '7d', remote: true, limitPerSource: 5 },
      fetchFn,
      { APIFY_API_TOKEN: 'apify-token' },
      { locationFilters: ['eg'] },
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

    assert.equal(outcome.jobs.length, 3);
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
    assert.equal(outcome.jobs[2].company, 'OldCo');
  });

  it('maps postedWithin datePosted values and takes only countries it supports', async () => {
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

    assert.deepEqual(indeedSource.locate(parseLocation('United Kingdom')), { filter: 'uk' });
    assert.deepEqual(indeedSource.locate(parseLocation('usa')), { filter: 'us' });
    for (const unsupported of ['ZZ', 'EMEA', 'Berlin']) {
      assert.equal(indeedSource.locate(parseLocation(unsupported)), null, unsupported);
    }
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

    assert.equal(outcome.jobs.length, 4);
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
    assert.equal(outcome.jobs[1].workplace_type, 'hybrid');
    assert.equal(outcome.jobs[2].company, 'OldCo');
    assert.equal(outcome.jobs[2].workplace_type, 'remote');
    assert.equal(outcome.jobs[3].title, 'Marketing Lead');
    assert.equal(outcome.jobs[3].workplace_type, 'onsite');
  });

  it('maps YC workplace_type from record fields, never the request remote flag', async () => {
    const items = [
      {
        record_type: 'job',
        id: 'yc-onsite',
        title: 'Onsite Engineer',
        company: 'Acme',
        url: 'https://www.workatastartup.com/jobs/1',
        work_arrangement: 'onsite',
        posted_at_approx: '2026-12-20',
      },
      {
        record_type: 'job',
        id: 'yc-bool-remote',
        title: 'Remote Engineer',
        company: 'Beta',
        url: 'https://www.workatastartup.com/jobs/2',
        remote: true,
        posted_at_approx: '2026-12-20',
      },
      {
        record_type: 'job',
        id: 'yc-bool-onsite',
        title: 'Office Engineer',
        company: 'Gamma',
        url: 'https://www.workatastartup.com/jobs/3',
        remote: false,
        posted_at_approx: '2026-12-20',
      },
      {
        record_type: 'job',
        id: 'yc-unknown',
        title: 'Unknown Arrangement Engineer',
        company: 'Delta',
        url: 'https://www.workatastartup.com/jobs/4',
        posted_at_approx: '2026-12-20',
      },
    ];
    const { fetchFn, requests } = routedFetch(() => json(items));
    const ctx = makeContext(
      { query: 'engineer', remote: true, limitPerSource: 10 },
      fetchFn,
      { APIFY_API_TOKEN: 'apify-token' },
    );

    const outcome = await ycSource.run(ctx);
    assert.deepEqual(requests[0].body, {
      queries: ['engineer'],
      locationTypes: ['remote'],
      postedWithin: '7d',
      maxItems: 10,
    });
    assert.deepEqual(
      outcome.jobs.map((job) => job.workplace_type),
      ['onsite', 'remote', 'onsite', null],
    );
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
