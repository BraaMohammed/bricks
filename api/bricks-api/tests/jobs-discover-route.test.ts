import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { DiscoverJobsRequest, JobSourceId } from '../lib/jobs/types';
import { JOB_SOURCE_IDS } from '../lib/jobs/types';
import type { JobSourceAdapter, JobSearchContext } from '../lib/jobs/source';
import { createDiscoverJobsHandler } from '../lib/jobs/handler';
import { json, postJson, postRaw, recorded, type RecordedRequest } from './provider-test-helpers';
import * as discoverRoute from '../app/api/jobs/discover/route';

const NOW = new Date('2026-12-22T12:00:00.000Z');
const freshUnix = Date.parse('2026-12-20T12:00:00.000Z') / 1000;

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

const himalayasJobA = {
  guid: 'https://acme.example/jobs/1?utm_source=himalayas',
  applicationLink: 'https://acme.example/jobs/1?utm_source=himalayas',
  companyName: 'Acme',
  title: 'React Engineer',
  pubDate: freshUnix,
  description: '',
  locationRestrictions: ['Worldwide'],
  employmentType: 'Full Time',
};

const workableJobs = [
  {
    id: 'w-1',
    title: 'React  Engineer',
    url: 'https://acme.example/jobs/1?utm_source=workable',
    company: { title: 'Acme' },
    location: { city: 'Boulder', subregion: 'Colorado', countryName: 'United States' },
    workplace: 'remote',
    employmentType: 'Full-time',
    created: '2026-12-20T10:00:00.000Z',
    description: '<p>Full description</p>',
  },
  {
    id: 'w-2',
    title: 'React Developer',
    url: 'https://other.example/jobs/2',
    company: { title: 'OtherCo' },
    location: null,
    workplace: 'remote',
    employmentType: 'Full-time',
    created: '2026-12-20T10:00:00.000Z',
    description: '<p>React role</p>',
  },
];

describe('POST /api/jobs/discover validation', () => {
  it('returns 400 with { error } for invalid request bodies without calling sources', async () => {
    let fetchCalls = 0;
    const handler = createDiscoverJobsHandler({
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
      { query: '' },
      { query: '   ' },
      { query: 123 },
      { query: 'react', postedWithin: '1y' },
      { query: 'react', postedWithin: null },
      { query: 'react', sources: 'himalayas' },
      { query: 'react', sources: [] },
      { query: 'react', sources: ['unknown'] },
      { query: 'react', sources: ['himalayas', 42] },
      { query: 'react', limitPerSource: '10' },
      { query: 'react', limitPerSource: null },
      { query: 'react', limitPerSource: true },
      { query: 'react', remote: 'yes' },
      { query: 'react', remote: null },
      { query: 'react', country: 123 },
      { query: 'react AND' },
      { query: 'react OR' },
      { query: '(react' },
      { query: '"unterminated' },
      { query: '()' },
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
});

describe('POST /api/jobs/discover orchestration', () => {
  it('defaults to free sources only and dedupes preferring the record with full description_html', async () => {
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url.startsWith('https://himalayas.app/jobs/api/search')) {
        return json({ jobs: [himalayasJobA] });
      }
      if (request.url.startsWith('https://jobs.workable.com/api/v1/jobs')) {
        return json({ jobs: workableJobs });
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = createDiscoverJobsHandler({ env: {}, now: NOW, fetchFn });
    const { response, json: payload } = await postJson<{
      jobs: Array<Record<string, unknown>>;
      count: number;
      sources: Array<{ source: string; count: number; status: string; error?: string; duration_ms?: number }>;
    }>(handler, { query: 'react', remote: true });

    assert.equal(response.status, 200);
    expectJsonCors(response);
    assert.equal(requests.length, 2);
    assert.deepEqual(
      requests.map((request) => new URL(request.url).host).sort(),
      ['himalayas.app', 'jobs.workable.com'],
    );
    const himalayasUrl = new URL(requests.find((r) => r.url.includes('himalayas.app'))!.url);
    assert.equal(himalayasUrl.searchParams.get('worldwide'), 'true');
    const workableUrl = new URL(requests.find((r) => r.url.includes('workable.com'))!.url);
    assert.equal(workableUrl.searchParams.get('workplace'), 'remote');

    assert.equal(payload.count, 2);
    assert.equal(payload.jobs.length, 2);
    assert.equal(payload.jobs[0].source, 'workable');
    assert.equal(payload.jobs[0].description_html, '<p>Full description</p>');
    assert.equal(payload.jobs[1].source_id, 'w-2');
    assert.equal(payload.jobs[1].source, 'workable');
    assert.deepEqual(
      payload.sources.map(({ source, count, status }) => ({ source, count, status })),
      [
        { source: 'himalayas', count: 1, status: 'ok' },
        { source: 'workable', count: 2, status: 'ok' },
      ],
    );
    for (const source of payload.sources) {
      assert.equal(typeof source.duration_ms, 'number');
    }
    assert.equal(JSON.stringify(payload).includes('"time"'), false);
  });

  it('expands sources: ["all"] to all eight sources and marks missing keys as not_configured', async () => {
    let fetchCalls = 0;
    const handler = createDiscoverJobsHandler({
      env: {},
      now: NOW,
      fetchFn: (async (input: RequestInfo | URL) => {
        fetchCalls += 1;
        assert.match(String(input), /himalayas\.app|workable\.com/);
        return json({ jobs: [] });
      }) as unknown as typeof fetch,
    });
    const { response, json: payload } = await postJson<{
      jobs: unknown[];
      count: number;
      sources: Array<{ source: string; count: number; status: string; error?: string }>;
    }>(handler, { query: 'react', sources: ['all'] });

    assert.equal(response.status, 200);
    expectJsonCors(response);
    assert.equal(fetchCalls, 2);
    assert.equal(payload.count, 0);
    assert.deepEqual(payload.jobs, []);
    assert.deepEqual(
      payload.sources.map((source) => source.source),
      [...JOB_SOURCE_IDS],
    );
    for (const source of payload.sources) {
      assert.equal(source.count, 0);
      if (source.source === 'himalayas' || source.source === 'workable') {
        assert.equal(source.status, 'ok');
      } else {
        assert.equal(source.status, 'not_configured');
        if (source.source === 'ats' || source.source === 'social') {
          assert.match(source.error ?? '', /EXA_API_KEY/);
        } else {
          assert.match(source.error ?? '', /APIFY_API_TOKEN/);
        }
      }
    }
  });

  it('unions explicit source names with all and runs each source once in canonical order', async () => {
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === 'https://api.exa.ai/search') return json({ results: [] });
      if (request.url.startsWith('https://himalayas.app/') || request.url.startsWith('https://jobs.workable.com/')) {
        return json({ jobs: [] });
      }
      return json([]);
    });
    const handler = createDiscoverJobsHandler({
      env: { EXA_API_KEY: 'exa-key', APIFY_API_TOKEN: 'apify-token' },
      now: NOW,
      fetchFn,
      exaSearch: async () => ({ records: [] }),
    });
    const { response, json: payload } = await postJson<{
      sources: Array<{ source: string; status: string }>;
      jobs: unknown[];
      count: number;
    }>(handler, { query: 'react', sources: ['workable', 'linkedin', 'all', 'linkedin'] });

    assert.equal(response.status, 200);
    assert.deepEqual(
      payload.sources.map((source) => source.source),
      [...JOB_SOURCE_IDS],
    );
    assert.equal(payload.sources.every((source) => source.status === 'ok'), true);
    // himalayas + workable + 10 ATS groups + 4 Apify actors
    assert.equal(requests.length, 16);
    const apifyActors = requests
      .filter((request) => request.url.includes('api.apify.com'))
      .map((request) => request.url);
    assert.equal(apifyActors.length, 4);
    for (const actor of [
      'crabwalker~linkedin-jobs-scraper',
      'tortuga~wellfound-jobs-scraper',
      'valig~indeed-jobs-scraper',
      'hyperbach~workatastartup-jobs-scraper',
    ]) {
      assert.equal(apifyActors.filter((url) => url.includes(actor)).length, 1, actor);
    }
    assert.deepEqual(payload.jobs, []);
  });

  it('returns 200 with per-source errors while redacting raw and URL-encoded secrets', async () => {
    const apifyToken = 'tok+en/secret=1';
    const encodedToken = encodeURIComponent(apifyToken);
    const { fetchFn } = routedFetch((request) => {
      if (request.url.includes('himalayas.app')) {
        return json({ jobs: [himalayasJobA] });
      }
      if (request.url.includes('linkedin-jobs-scraper')) {
        return json(
          {
            error: `auth failed for ${apifyToken} and ${encodedToken}; Authorization: Bearer header-secret-token`,
          },
          500,
        );
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = createDiscoverJobsHandler({
      env: { APIFY_API_TOKEN: apifyToken, EXA_API_KEY: 'exa+secret/key=2' },
      now: NOW,
      fetchFn,
    });
    const { response, json: payload } = await postJson<{
      jobs: Array<Record<string, unknown>>;
      count: number;
      sources: Array<{ source: string; count: number; status: string; error?: string; duration_ms?: number }>;
    }>(handler, {
      query: 'react',
      sources: ['linkedin', 'himalayas'],
      postedWithin: '7d',
    });

    assert.equal(response.status, 200);
    expectJsonCors(response);
    assert.equal(payload.count, 1);
    assert.equal(payload.jobs[0].source, 'himalayas');
    const linkedin = payload.sources.find((source) => source.source === 'linkedin')!;
    assert.equal(linkedin.status, 'error');
    assert.equal(linkedin.count, 0);
    assert.equal(typeof linkedin.duration_ms, 'number');
    assert.match(linkedin.error ?? '', /\[redacted\]/);
    const serialized = JSON.stringify(payload);
    assert.equal(serialized.includes(apifyToken), false);
    assert.equal(serialized.includes(encodedToken), false);
    assert.equal(serialized.includes('header-secret-token'), false);
    assert.equal(serialized.includes('exa+secret/key=2'), false);

    const himalayas = payload.sources.find((source) => source.source === 'himalayas')!;
    assert.equal(himalayas.status, 'ok');
    assert.equal(himalayas.count, 1);
  });

  it('redacts secrets in thrown adapter errors and keeps partial results from other sources', async () => {
    const exaKey = 'exa+secret/key=2';
    const failingHimalayas: JobSourceAdapter = {
      id: 'himalayas',
      missingConfig: () => null,
      run: async () => {
        throw new Error(`upstream rejected key ${exaKey} (${encodeURIComponent(exaKey)})`);
      },
    };
    const { fetchFn } = routedFetch(() => json({ jobs: workableJobs }));
    const handler = createDiscoverJobsHandler({
      env: { EXA_API_KEY: exaKey },
      now: NOW,
      fetchFn,
      adapters: { himalayas: failingHimalayas },
    });
    const { response, json: payload } = await postJson<{
      jobs: Array<Record<string, unknown>>;
      count: number;
      sources: Array<{ source: string; count: number; status: string; error?: string }>;
    }>(handler, { query: 'react' });

    assert.equal(response.status, 200);
    assert.equal(payload.count, 2);
    assert.equal(payload.jobs.length, 2);
    assert.equal(payload.sources[0].source, 'himalayas');
    assert.equal(payload.sources[0].status, 'error');
    assert.match(payload.sources[0].error ?? '', /\[redacted\]/);
    assert.equal((payload.sources[0].error ?? '').includes(exaKey), false);
    assert.equal((payload.sources[0].error ?? '').includes(encodeURIComponent(exaKey)), false);
    assert.equal(payload.sources[1].source, 'workable');
    assert.equal(payload.sources[1].status, 'ok');
  });

  it('clamps limitPerSource to 1..50, defaults to 20, and passes normalized request context', async () => {
    const seen: Array<{ id: JobSourceId; request: DiscoverJobsRequest }> = [];
    const makeSpy = (id: JobSourceId): JobSourceAdapter => ({
      id,
      missingConfig: () => null,
      run: async (ctx: JobSearchContext) => {
        seen.push({ id, request: ctx.request });
        return { jobs: [] };
      },
    });
    const handler = createDiscoverJobsHandler({
      env: {},
      now: NOW,
      adapters: { himalayas: makeSpy('himalayas'), workable: makeSpy('workable') },
    });

    const cases: Array<[Record<string, unknown>, number]> = [
      [{ query: 'react' }, 20],
      [{ query: 'react', limitPerSource: 999 }, 50],
      [{ query: 'react', limitPerSource: -5 }, 1],
      [{ query: 'react', limitPerSource: 0 }, 1],
      [{ query: 'react', limitPerSource: 7.9 }, 7],
    ];
    for (const [body, expected] of cases) {
      const { response, json: payload } = await postJson<{ error?: string }>(handler, body);
      assert.equal(response.status, 200, JSON.stringify(payload));
      assert.equal(seen[seen.length - 1].request.limitPerSource, expected, JSON.stringify(body));
    }

    const { response } = await postJson(handler, {
      query: '  react   node  ',
      remote: true,
      country: ' EG ',
      postedWithin: 'any',
      sources: ['workable', 'himalayas'],
    });
    assert.equal(response.status, 200);
    const lastRequests = seen.slice(-2);
    assert.deepEqual(
      lastRequests.map((entry) => entry.id),
      ['himalayas', 'workable'],
    );
    for (const entry of lastRequests) {
      assert.equal(entry.request.query, 'react   node');
      assert.equal(entry.request.remote, true);
      assert.equal(entry.request.country, 'EG');
      assert.equal(entry.request.postedWithin, 'any');
      assert.deepEqual(entry.request.sources, ['himalayas', 'workable']);
    }
  });

  it('marks a timed-out source as error and still returns other sources', async () => {
    const hanging: JobSourceAdapter = {
      id: 'himalayas',
      missingConfig: () => null,
      run: (ctx) =>
        new Promise((_, reject) => {
          ctx.signal.addEventListener('abort', () => reject(new Error('aborted by signal')));
        }),
    };
    const { fetchFn } = routedFetch(() => json({ jobs: workableJobs }));
    const handler = createDiscoverJobsHandler({
      env: {},
      now: NOW,
      fetchFn,
      sourceTimeoutMs: 10,
      adapters: { himalayas: hanging },
    });
    const { response, json: payload } = await postJson<{
      jobs: unknown[];
      count: number;
      sources: Array<{ source: string; count: number; status: string; error?: string }>;
    }>(handler, { query: 'react' });

    assert.equal(response.status, 200);
    assert.equal(payload.sources[0].source, 'himalayas');
    assert.equal(payload.sources[0].status, 'error');
    assert.match(payload.sources[0].error ?? '', /timed out after 10ms/i);
    assert.equal(payload.sources[1].source, 'workable');
    assert.equal(payload.sources[1].status, 'ok');
    assert.equal(payload.count, 2);
  });

  it('is wired into a thin Next route module with CORS', async () => {
    assert.equal(discoverRoute.runtime, 'nodejs');
    assert.equal(typeof discoverRoute.POST, 'function');
    assert.equal(typeof discoverRoute.OPTIONS, 'function');
    const options = await discoverRoute.OPTIONS();
    assert.equal(options.status, 200);
    assert.equal(options.headers.get('Access-Control-Allow-Origin'), '*');
    assert.equal(options.headers.get('Access-Control-Allow-Methods'), 'GET, POST, OPTIONS');
    const allowedHeaders = options.headers.get('Access-Control-Allow-Headers') ?? '';
    assert.match(allowedHeaders, /Content-Type/);
    assert.match(allowedHeaders, /Authorization/);
  });
});
