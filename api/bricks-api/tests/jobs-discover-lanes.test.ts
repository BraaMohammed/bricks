import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createDiscoverJobsHandler } from '../lib/jobs/discover-handler';
import type { DiscoverJobsResponse } from '../lib/jobs/types';
import { json, postJson, type RecordedRequest } from './provider-test-helpers';
import { NOW, routedFetch, type FetchHandler } from './jobs-source-test-helpers';

const freshUnix = Date.parse('2026-12-20T12:00:00.000Z') / 1000;

/** Himalayas rows whose title is the query that found them, so every row matches it. */
function himalayasRows(query: string, count: number): Response {
  const jobs = Array.from({ length: count }, (_, index) => ({
    guid: `https://jobs.example/${encodeURIComponent(query)}/${index}`,
    companyName: `Co ${index}`,
    title: query,
    pubDate: freshUnix,
    description: 'typescript agents llm emea',
  }));
  return json({ jobs });
}

const sentQuery = (request: RecordedRequest): string => new URL(request.url).searchParams.get('q') ?? '';

async function discover(
  body: Record<string, unknown>,
  handlerFn: FetchHandler,
  env: Record<string, string> = {},
) {
  const { fetchFn, requests } = routedFetch(handlerFn);
  const handler = createDiscoverJobsHandler({ env, now: NOW, fetchFn });
  const { response, json: result } = await postJson<DiscoverJobsResponse>(handler, body);
  assert.equal(response.status, 200);
  return { result, requests };
}

describe('discover sends every role in the query to the sources', () => {
  it('searches each top-level OR alternative and returns the jobs of all of them', async () => {
    const { result, requests } = await discover(
      { query: '"gtm engineer" OR "ai agents" OR "forward deployed"', sources: ['himalayas'] },
      (request) => himalayasRows(sentQuery(request), 1),
    );

    const expected = ['gtm engineer', 'ai agents', 'forward deployed'];
    assert.deepEqual(requests.map(sentQuery), expected);
    assert.deepEqual(result.jobs.map((job) => job.title), expected);
    assert.deepEqual(result.sources[0].queries, expected);
  });

  it('searches OR alternatives wherever they appear in the query', async () => {
    const cases: Array<[string, string[]]> = [
      ['typescript AND ("ai engineer" OR "gtm engineer")', ['typescript ai engineer', 'typescript gtm engineer']],
      [
        '"ai engineer" AND (agents OR llm) AND (emea OR mena)',
        ['ai engineer agents emea', 'ai engineer llm emea', 'ai engineer agents mena', 'ai engineer llm mena'],
      ],
      [
        '("full stack" OR fullstack) AND (typescript OR node) AND (remote OR emea)',
        [
          'full stack typescript remote',
          'fullstack typescript remote',
          'full stack typescript emea',
          'full stack node remote',
        ],
      ],
    ];
    for (const [query, expected] of cases) {
      const { requests } = await discover({ query, sources: ['himalayas'] }, (request) =>
        himalayasRows(sentQuery(request), 1),
      );
      assert.deepEqual(requests.map(sentQuery), expected, query);
    }
  });
});

describe('discover keeps lane searches bounded and fair', () => {
  const linkedinRows = (keywords: string, count: number): Response =>
    json(
      Array.from({ length: count }, (_, index) => ({
        id: `${keywords}-${index}`,
        url: `https://linkedin.example/${encodeURIComponent(keywords)}/${index}`,
        company: `Co ${index}`,
        title: keywords,
        publishedAt: '2026-12-20T12:00:00.000Z',
        description: 'role',
      })),
    );
  const keywordsOf = (request: RecordedRequest): string =>
    (request.body as { keywords: string }).keywords;

  it('shares limitPerSource between lanes instead of filling it from the first', async () => {
    const { result } = await discover(
      { query: 'alpha OR beta', sources: ['himalayas'], limitPerSource: 4 },
      (request) => himalayasRows(sentQuery(request), 10),
    );
    assert.deepEqual(
      result.jobs.map((job) => job.title),
      ['alpha', 'beta', 'alpha', 'beta'],
    );
  });

  it('splits every OR group, varying the first group before the later ones', async () => {
    const { requests } = await discover(
      { query: '(gtm OR ai) AND (typescript OR python)', sources: ['himalayas'] },
      (request) => himalayasRows(sentQuery(request), 1),
    );
    assert.deepEqual(requests.map(sentQuery), [
      'gtm typescript',
      'ai typescript',
      'gtm python',
      'ai python',
    ]);
  });

  it('runs as many searches as the client allows', async () => {
    const { requests } = await discover(
      { query: 'one OR two OR three OR four OR five OR six', sources: ['himalayas'], maxQueries: 6 },
      (request) => himalayasRows(sentQuery(request), 1),
    );
    assert.equal(requests.length, 6);
  });

  it('sends at most four searches by default and names the ones it skipped', async () => {
    const { result, requests } = await discover(
      { query: 'one OR two OR three OR four OR five OR six', sources: ['himalayas'] },
      (request) => himalayasRows(sentQuery(request), 1),
    );
    assert.deepEqual(requests.map(sentQuery), ['one', 'two', 'three', 'four']);
    assert.equal(result.sources[0].status, 'ok');
    assert.deepEqual(result.sources[0].skippedQueries, ['five', 'six']);
    assert.match(result.sources[0].error ?? '', /maxQueries 4/);
  });

  it('splits a per-job-billed limit across lanes and keeps the lanes that worked', async () => {
    const { result, requests } = await discover(
      { query: 'alpha OR beta OR gamma', sources: ['linkedin'], limitPerSource: 10 },
      (request) =>
        keywordsOf(request) === 'beta'
          ? json({ error: 'actor-memory-limit-exceeded' }, 402)
          : linkedinRows(keywordsOf(request), 1),
      { APIFY_API_KEY: 'apify-token' },
    );
    assert.deepEqual(
      requests.map((request) => (request.body as { maxItems: number }).maxItems),
      [4, 3, 3],
    );
    assert.deepEqual(
      result.jobs.map((job) => job.title),
      ['alpha', 'gamma'],
    );
    assert.equal(result.sources[0].status, 'ok');
    assert.match(result.sources[0].error ?? '', /Query "beta" failed/);
  });

  it('reports the source as failed when every lane fails', async () => {
    const { result } = await discover(
      { query: 'alpha OR beta', sources: ['himalayas'] },
      () => json({}, 500),
    );
    assert.equal(result.sources[0].status, 'error');
    assert.equal(result.count, 0);
  });

  it('asks Wellfound for one role per lane in a single run', async () => {
    const { result, requests } = await discover(
      { query: '"full stack" OR "ai agent" OR revops', sources: ['wellfound'] },
      () => json([]),
      { APIFY_API_KEY: 'apify-token' },
    );
    assert.equal(requests.length, 1);
    assert.deepEqual((requests[0].body as { roles: string[] }).roles, [
      'full-stack-engineer',
      'machine-learning-engineer',
      'operations-manager',
    ]);
    assert.deepEqual(result.sources[0].queries, [
      'full-stack-engineer',
      'machine-learning-engineer',
      'operations-manager',
    ]);
  });
});

describe('discover respects the Exa rate limit', () => {
  it('starts each ATS round at least a second after the last, however fast Exa answers', async () => {
    const started: number[] = [];
    await discover(
      { query: 'alpha OR beta', sources: ['ats'] },
      () => {
        started.push(Date.now());
        return json({ results: [] });
      },
      { EXA_API_KEY: 'exa-key' },
    );
    assert.equal(started.length, 20);
    const gap = started[10] - started[0];
    assert.ok(gap >= 1_000, `second round started ${gap}ms after the first`);
  });

  it('runs ATS lanes one after another so no more than ten searches are in flight', async () => {
    let inFlight = 0;
    let peak = 0;
    const { requests } = await discover(
      { query: 'alpha OR beta OR gamma', sources: ['ats'] },
      async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setImmediate(resolve));
        inFlight -= 1;
        return json({ results: [] });
      },
      { EXA_API_KEY: 'exa-key' },
    );
    assert.equal(requests.length, 30);
    assert.equal(peak, 10);
  });
});

describe('discover never loses part of a query without saying so', () => {
  const six = 'one OR two OR three OR four OR five OR six';

  it('still lists what was sent and skipped when every search fails', async () => {
    const { result } = await discover({ query: six, sources: ['himalayas'] }, () => json({}, 500));
    const [status] = result.sources;
    assert.equal(status.status, 'error');
    assert.deepEqual(status.queries, ['one', 'two', 'three', 'four']);
    assert.deepEqual(status.skippedQueries, ['five', 'six']);
    assert.match(status.error ?? '', /^maxQueries 4/);
  });

  it('says when a query has more OR combinations than it can expand', async () => {
    const query = Array.from({ length: 101 }, (_, index) => `role${index}`).join(' OR ');
    const { result } = await discover({ query, sources: ['himalayas'] }, () => json({ jobs: [] }));
    assert.match(result.sources[0].error ?? '', /more than 100 OR combinations/);
  });

  it('never asks a per-job-billed source for more jobs than limitPerSource', async () => {
    const { result, requests } = await discover(
      { query: 'alpha OR beta OR gamma', sources: ['linkedin'], limitPerSource: 1 },
      () => json([]),
      { APIFY_API_KEY: 'apify-token' },
    );
    assert.deepEqual(requests.map((request) => (request.body as { maxItems: number }).maxItems), [1]);
    assert.deepEqual(result.sources[0].skippedQueries, ['beta', 'gamma']);
    assert.match(result.sources[0].error ?? '', /limitPerSource 1/);
  });

  it('holds Wellfound roles to maxQueries', async () => {
    const { result, requests } = await discover(
      { query: '"full stack" OR "ai agent" OR revops', sources: ['wellfound'], maxQueries: 1 },
      () => json([]),
      { APIFY_API_KEY: 'apify-token' },
    );
    assert.deepEqual((requests[0].body as { roles: string[] }).roles, ['full-stack-engineer']);
    assert.deepEqual(result.sources[0].skippedQueries, ['machine-learning-engineer', 'operations-manager']);
  });

  it('reports the words ATS was really sent', async () => {
    const { result } = await discover(
      { query: 'react', sources: ['ats'], remote: true },
      () => json({ results: [] }),
      { EXA_API_KEY: 'exa-key' },
    );
    assert.deepEqual(result.sources[0].queries, ['react remote']);
  });
});

describe('discover bounds what one request can cost the server', () => {
  it('rejects a query longer than the limit', async () => {
    const handler = createDiscoverJobsHandler({ env: {}, now: NOW });
    const { response } = await postJson(handler, { query: 'x'.repeat(2_001) });
    assert.equal(response.status, 400);
  });

  it('lists the first skipped searches and counts them all', async () => {
    const query = Array.from({ length: 30 }, (_, index) => `role${index}`).join(' OR ');
    const { result } = await discover({ query, sources: ['himalayas'] }, () => json({ jobs: [] }));
    assert.equal(result.sources[0].skippedQueries?.length, 20);
    assert.match(result.sources[0].error ?? '', /skipped searches: 26/);
  });

  it('starts no queued search once the caller has gone', async () => {
    const caller = new AbortController();
    const signals: AbortSignal[] = [];
    const fetchFn = (async (_url: unknown, init?: RequestInit) => {
      signals.push(init?.signal as AbortSignal);
      caller.abort();
      return json({ results: [] });
    }) as typeof fetch;
    const handler = createDiscoverJobsHandler({ env: { EXA_API_KEY: 'exa-key' }, now: NOW, fetchFn });
    await handler(
      new Request('http://localhost/api/jobs/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: 'alpha OR beta OR gamma', sources: ['ats'] }),
        signal: caller.signal,
      }),
    );
    assert.equal(signals.length, 10);
    assert.ok(signals.every((signal) => signal.aborted), 'in-flight searches were not aborted');
  });
});
