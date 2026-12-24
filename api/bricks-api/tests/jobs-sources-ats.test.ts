import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { atsSource } from '../lib/jobs/sources/ats';
import { json } from './provider-test-helpers';
import { NOW, makeContext, routedFetch } from './jobs-source-test-helpers';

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
      { query: 'react', remote: true, limitPerSource: 20 },
      fetchFn,
      { EXA_API_KEY: 'exa-secret-key' },
      { queries: ['react remote'] },
    );
    const outcome = await atsSource.run(ctx);

    assert.equal(requests.length, 10);
    for (const request of requests) {
      assert.equal(request.url, 'https://api.exa.ai/search');
      assert.equal(request.method, 'POST');
      assert.equal(request.headers['x-api-key'], 'exa-secret-key');
      const body = request.body as Record<string, unknown>;
      assert.equal(body.query, 'react remote');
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

    assert.equal(outcome.jobs.length, 4);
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
    assert.equal(outcome.jobs[2].title, 'Marketing Manager');
    assert.equal(outcome.jobs[3].published_at, '2026-11-01T00:00:00.000Z');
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
