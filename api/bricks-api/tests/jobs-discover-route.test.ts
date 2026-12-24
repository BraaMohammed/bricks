import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { JOB_SOURCE_IDS } from '../lib/jobs/types';
import { createDiscoverJobsHandler } from '../lib/jobs/discover-handler';
import { DEFAULT_SOURCE_TIMEOUT_MS, resolveSourceTimeoutMs } from '../lib/jobs/discover';
import { json, postJson, postRaw, recorded, type RecordedRequest } from './provider-test-helpers';
import {
  NOW,
  exaAgentSseResponse,
  installExaKey,
  installGlobalFetch,
  routedFetch,
} from './jobs-source-test-helpers';
import * as discoverRoute from '../app/api/jobs/discover/route';

const freshUnix = Date.parse('2026-12-20T12:00:00.000Z') / 1000;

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

function himalayasJob(overrides: Record<string, unknown>): Record<string, unknown> {
  const guid = overrides.guid as string;
  return {
    guid,
    applicationLink: guid,
    companyName: 'Acme',
    title: 'React Engineer',
    pubDate: freshUnix,
    description: 'React role',
    locationRestrictions: ['Worldwide'],
    ...overrides,
  };
}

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
    // Remote does not mean worldwide: no location is added on the client's behalf.
    assert.equal(himalayasUrl.searchParams.has('worldwide'), false);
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

  it('applies local query, postedWithin, and per-source limit filtering once in discover', async () => {
    const oldUnix = Date.parse('2026-12-01T12:00:00.000Z') / 1000;
    const himalayasItems = [
      himalayasJob({ guid: 'https://h.example/jobs/1', title: 'React Engineer', description: 'React and Node' }),
      himalayasJob({ guid: 'https://h.example/jobs/2', title: 'React Java Engineer', description: 'React and Java' }),
      himalayasJob({ guid: 'https://h.example/jobs/3', pubDate: oldUnix, title: 'React Engineer' }),
      himalayasJob({ guid: 'https://h.example/jobs/4', pubDate: undefined, title: 'React Engineer' }),
      himalayasJob({ guid: 'https://h.example/jobs/5', title: 'Marketing Manager', description: 'Brand campaigns' }),
      himalayasJob({ guid: 'https://h.example/jobs/6', title: 'React Engineer', description: 'React TypeScript' }),
      himalayasJob({ guid: 'https://h.example/jobs/7', title: 'React Engineer', description: 'React again' }),
    ];
    const { fetchFn } = routedFetch((request) => {
      if (request.url.startsWith('https://himalayas.app/')) {
        return json({ jobs: himalayasItems });
      }
      if (request.url.startsWith('https://jobs.workable.com/')) {
        return json({ jobs: workableJobs });
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = createDiscoverJobsHandler({ env: {}, now: NOW, fetchFn });
    const { response, json: payload } = await postJson<{
      jobs: Array<Record<string, unknown>>;
      count: number;
      sources: Array<{ source: string; count: number; status: string }>;
    }>(handler, {
      query: 'react NOT java',
      postedWithin: '7d',
      sources: ['himalayas', 'workable'],
      limitPerSource: 2,
    });

    assert.equal(response.status, 200);
    assert.deepEqual(
      payload.jobs.map((job) => job.source_id),
      ['https://h.example/jobs/1', 'https://h.example/jobs/6', 'w-1', 'w-2'],
    );
    assert.equal(payload.count, 4);
    assert.deepEqual(
      payload.sources.map(({ source, count, status }) => ({ source, count, status })),
      [
        { source: 'himalayas', count: 2, status: 'ok' },
        { source: 'workable', count: 2, status: 'ok' },
      ],
    );
  });

  it('paginates Workable and applies the local limit after mapping all fetched rows', async () => {
    const pageOneJobs = Array.from({ length: 20 }, (_, index) => ({
      id: `p1-${index}`,
      title: `Full Stack Engineer ${index}`,
      url: `https://jobs.workable.com/view/p1-${index}`,
      company: { title: 'Acme' },
      location: { countryName: 'Poland' },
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
    const handler = createDiscoverJobsHandler({ env: {}, now: NOW, fetchFn });
    const { response, json: payload } = await postJson<{
      jobs: unknown[];
      count: number;
      sources: Array<{ source: string; count: number; status: string; duration_ms?: number }>;
    }>(handler, {
      query: 'full stack AND typescript AND remote',
      postedWithin: '7d',
      sources: ['workable'],
      limitPerSource: 25,
    });

    assert.equal(response.status, 200);
    assert.equal(requests.length, 2);
    assert.equal(payload.count, 25);
    assert.equal(payload.jobs.length, 25);
    assert.equal(payload.sources.length, 1);
    assert.equal(payload.sources[0].source, 'workable');
    assert.equal(payload.sources[0].count, 25);
    assert.equal(payload.sources[0].status, 'ok');
    assert.equal(typeof payload.sources[0].duration_ms, 'number');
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

  it('runs each configured source once in canonical order, including the real social Exa path', async () => {
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url === 'https://api.exa.ai/search') return json({ results: [] });
      if (request.url.startsWith('https://himalayas.app/') || request.url.startsWith('https://jobs.workable.com/')) {
        return json({ jobs: [] });
      }
      if (request.url.includes('api.apify.com')) return json([]);
      throw new Error(`unexpected url ${request.url}`);
    });
    const exaRequests: RecordedRequest[] = [];
    const restoreFetch = installGlobalFetch((async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = recorded(input, init);
      exaRequests.push(request);
      if (request.url === 'https://api.exa.ai/agent/runs') {
        return exaAgentSseResponse([]);
      }
      throw new Error(`unexpected global fetch ${request.url}`);
    }) as unknown as typeof fetch);
    const restoreKey = installExaKey('exa-key');
    try {
      const handler = createDiscoverJobsHandler({
        env: { EXA_API_KEY: 'exa-key', APIFY_API_TOKEN: 'apify-token' },
        now: NOW,
        fetchFn,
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
      assert.equal(exaRequests.length, 1);
      assert.equal(exaRequests[0].headers['x-api-key'], 'exa-key');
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
    } finally {
      restoreKey();
      restoreFetch();
    }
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

  it('redacts secrets in source errors and keeps partial results from other sources', async () => {
    const exaKey = 'exa+secret/key=2';
    const { fetchFn } = routedFetch((request) => {
      if (request.url.startsWith('https://himalayas.app/')) {
        return json(
          { error: `upstream rejected key ${exaKey} (${encodeURIComponent(exaKey)})` },
          500,
        );
      }
      if (request.url.startsWith('https://jobs.workable.com/')) {
        return json({ jobs: workableJobs });
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = createDiscoverJobsHandler({
      env: { EXA_API_KEY: exaKey },
      now: NOW,
      fetchFn,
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
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url.includes('api.apify.com')) return json([]);
      if (
        request.url.startsWith('https://himalayas.app/') ||
        request.url.startsWith('https://jobs.workable.com/')
      ) {
        return json({ jobs: [] });
      }
      throw new Error(`unexpected url ${request.url}`);
    });
    const handler = createDiscoverJobsHandler({
      env: { APIFY_API_TOKEN: 'apify-token' },
      now: NOW,
      fetchFn,
    });

    const cases: Array<[Record<string, unknown>, number]> = [
      [{ query: 'react', sources: ['linkedin'] }, 20],
      [{ query: 'react', sources: ['linkedin'], limitPerSource: 999 }, 50],
      [{ query: 'react', sources: ['linkedin'], limitPerSource: -5 }, 1],
      [{ query: 'react', sources: ['linkedin'], limitPerSource: 0 }, 1],
      [{ query: 'react', sources: ['linkedin'], limitPerSource: 7.9 }, 7],
    ];
    for (const [body, expected] of cases) {
      const before = requests.length;
      const { response, json: payload } = await postJson<{ error?: string }>(handler, body);
      assert.equal(response.status, 200, JSON.stringify(payload));
      assert.equal(requests.length, before + 1, JSON.stringify(body));
      const latest = requests[requests.length - 1];
      assert.equal((latest.body as Record<string, unknown>).maxItems, expected, JSON.stringify(body));
    }

    const normalStart = requests.length;
    const { response } = await postJson(handler, {
      query: '  react   node  ',
      remote: true,
      country: ' EG ',
      postedWithin: 'any',
      sources: ['workable', 'himalayas', 'linkedin'],
    });
    assert.equal(response.status, 200);
    const normalized = requests.slice(normalStart);
    assert.equal(normalized.length, 3);
    const himalayasRequest = normalized.find((request) => request.url.startsWith('https://himalayas.app/'))!;
    const himalayasUrl = new URL(himalayasRequest.url);
    assert.equal(himalayasUrl.searchParams.get('q'), 'react node');
    assert.equal(himalayasUrl.searchParams.get('country'), 'EG');
    assert.equal(himalayasUrl.searchParams.has('worldwide'), false);
    const workableRequest = normalized.find((request) => request.url.startsWith('https://jobs.workable.com/'))!;
    const workableUrl = new URL(workableRequest.url);
    assert.equal(workableUrl.searchParams.get('query'), 'react node');
    assert.equal(workableUrl.searchParams.get('workplace'), 'remote');
    assert.equal(workableUrl.searchParams.get('limit'), '20');
    const linkedinRequest = normalized.find((request) => request.url.includes('linkedin-jobs-scraper'))!;
    assert.deepEqual(linkedinRequest.body, {
      keywords: 'react node',
      location: 'Egypt',
      maxItems: 20,
      includeDescription: true,
      datePosted: 'anyTime',
      workplaceType: ['remote'],
    });
  });

  it('marks a timed-out source as error and still returns other sources', async () => {
    let workableRequests = 0;
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('https://himalayas.app/')) {
        return new Promise<Response>((_, reject) => {
          const signal = init?.signal;
          if (signal?.aborted) {
            reject(new Error('aborted by signal'));
            return;
          }
          signal?.addEventListener('abort', () => reject(new Error('aborted by signal')), {
            once: true,
          });
        });
      }
      if (url.startsWith('https://jobs.workable.com/')) {
        workableRequests += 1;
        return json({ jobs: workableJobs });
      }
      throw new Error(`unexpected url ${url}`);
    }) as unknown as typeof fetch;
    const handler = createDiscoverJobsHandler({
      env: { JOBS_SOURCE_TIMEOUT_MS: '10' },
      now: NOW,
      fetchFn,
    });
    const { response, json: payload } = await postJson<{
      jobs: unknown[];
      count: number;
      sources: Array<{ source: string; count: number; status: string; error?: string }>;
    }>(handler, { query: 'react' });

    assert.equal(response.status, 200);
    assert.equal(workableRequests, 1);
    assert.equal(payload.sources[0].source, 'himalayas');
    assert.equal(payload.sources[0].status, 'error');
    assert.match(payload.sources[0].error ?? '', /timed out after 10ms/i);
    assert.equal(payload.sources[1].source, 'workable');
    assert.equal(payload.sources[1].status, 'ok');
    assert.equal(payload.count, 2);
  });

  it('resolves JOBS_SOURCE_TIMEOUT_MS with a positive fallback', () => {
    assert.equal(DEFAULT_SOURCE_TIMEOUT_MS, 90_000);
    assert.equal(resolveSourceTimeoutMs({}), DEFAULT_SOURCE_TIMEOUT_MS);
    assert.equal(resolveSourceTimeoutMs({ JOBS_SOURCE_TIMEOUT_MS: '2500' }), 2500);
    for (const invalid of ['0', '-5', 'abc', '', 'Infinity']) {
      assert.equal(
        resolveSourceTimeoutMs({ JOBS_SOURCE_TIMEOUT_MS: invalid }),
        DEFAULT_SOURCE_TIMEOUT_MS,
        invalid,
      );
    }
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
