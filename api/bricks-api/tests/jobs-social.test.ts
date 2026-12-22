import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { DiscoverJobsRequest } from '../lib/jobs/types';
import type { JobSearchContext } from '../lib/jobs/source';
import type { SearchProviderRunParams, SearchProviderResult } from '../lib/deep-research/search-providers/contract';
import { parseQuery, positiveQueryTerms, simplifiedQuery } from '../lib/jobs/query';
import { socialSource } from '../lib/jobs/sources/social';
import { recorded, type RecordedRequest } from './provider-test-helpers';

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
    sources: ['social'],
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

describe('social source adapter (Exa Agent)', () => {
  const records = [
    {
      source_url: 'https://www.linkedin.com/posts/jane-doe_hiring-react-engineer-activity-123?utm_source=share',
      company: 'Acme',
      role_title: 'React Engineer',
      location: 'Remote',
      posted_date: '2026-12-20',
      evidence_snippet: 'We are hiring a React engineer',
    },
    {
      source_url: 'https://www.linkedin.com/posts/dead-post_activity-404',
      company: 'DeadCo',
      role_title: 'React Engineer',
      posted_date: '2026-12-20',
      evidence_snippet: 'Dead post',
    },
    {
      source_url: 'https://www.linkedin.com/posts/auth-walled_activity-403',
      company: 'AuthCo',
      role_title: 'React Engineer',
      posted_date: '2026-12-20T08:30:00.000Z',
      evidence_snippet: 'Auth walled post',
    },
    {
      source_url: 'https://www.linkedin.com/jobs/view/123/',
      company: 'JobsCo',
      role_title: 'React Engineer',
      posted_date: '2026-12-20',
      evidence_snippet: 'Job board link',
    },
    {
      source_url: 'https://x.com/user/status/123',
      company: 'XCo',
      role_title: 'React Engineer',
      posted_date: '2026-12-20',
      evidence_snippet: 'X post',
    },
    {
      source_url: 'https://linkedin-posts.example.com/posts/foo',
      company: 'MirrorCo',
      role_title: 'React Engineer',
      posted_date: '2026-12-20',
      evidence_snippet: 'Mirror post',
    },
    {
      source_url: 'https://www.linkedin.com/posts/undated_activity-1',
      company: 'UndatedCo',
      role_title: 'React Engineer',
      posted_date: '',
      evidence_snippet: 'No date',
    },
    {
      source_url: 'https://www.linkedin.com/posts/wrong-role_activity-2',
      company: 'MarketCo',
      role_title: 'Marketing Manager',
      location: 'Remote',
      posted_date: '2026-12-20',
      evidence_snippet: 'Brand campaigns',
    },
    {
      source_url: 'https://www.linkedin.com/posts/duplicate_activity-3',
      company: 'DupCo',
      role_title: 'React Engineer',
      posted_date: '2026-12-20',
      evidence_snippet: 'first snippet',
    },
    {
      source_url: 'https://www.linkedin.com/posts/duplicate_activity-3?trk=public',
      company: 'DupCo',
      role_title: 'React Engineer',
      posted_date: '2026-12-20',
      evidence_snippet: 'second snippet',
    },
  ];

  it('calls Exa with the records schema, keeps only live LinkedIn /posts/ hits, and maps fields', async () => {
    const exaCalls: SearchProviderRunParams[] = [];
    const exaSearch = async (params: SearchProviderRunParams): Promise<SearchProviderResult> => {
      exaCalls.push(params);
      return { records };
    };
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url.includes('dead-post')) return new Response('gone', { status: 404 });
      if (request.url.includes('auth-walled')) return new Response('auth', { status: 403 });
      return new Response('<html><body>post</body></html>', { status: 200 });
    });

    const ctx = makeContext(
      { query: 'react', remote: true, country: 'EG' },
      fetchFn,
      { EXA_API_KEY: 'exa-secret-key' },
      { exaSearch },
    );
    const outcome = await socialSource.run(ctx);

    assert.equal(exaCalls.length, 1);
    const params = exaCalls[0];
    assert.equal(params.level, 'minimal');
    assert.equal(params.maxWaitMs, 60_000);
    assert.equal(typeof params.onEvent, 'function');
    const schema = params.schema as {
      properties?: { records?: { items?: { required?: string[]; properties?: Record<string, unknown> } } };
    };
    assert.ok(schema.properties?.records?.items?.properties);
    for (const field of ['source_url', 'company', 'role_title', 'location', 'posted_date', 'evidence_snippet']) {
      assert.ok(field in (schema.properties?.records?.items?.properties ?? {}), `schema field ${field}`);
    }
    assert.match(params.prompt, /linkedin\.com\/posts/i);
    assert.match(params.prompt, /X\/Twitter/i);
    assert.match(params.prompt, /last 7 days/i);
    assert.match(params.prompt, /2026-12-15T12:00:00\.000Z/);
    assert.match(params.prompt, /Remote only/i);
    assert.match(params.prompt, /country: EG/i);

    // Only valid unique LinkedIn post URLs get a liveness request, including ones later filtered locally.
    assert.deepEqual(
      requests.map((request) => new URL(request.url).pathname).sort(),
      [
        '/posts/auth-walled_activity-403',
        '/posts/dead-post_activity-404',
        '/posts/duplicate_activity-3',
        '/posts/jane-doe_hiring-react-engineer-activity-123',
        '/posts/undated_activity-1',
        '/posts/wrong-role_activity-2',
      ].sort(),
    );
    for (const request of requests) {
      assert.equal(request.method, 'GET');
      assert.match(request.headers['user-agent'] ?? '', /Mozilla/);
    }

    assert.equal(outcome.jobs.length, 3);
    assert.deepEqual(outcome.jobs[0], {
      source: 'social',
      source_id: 'https://www.linkedin.com/posts/jane-doe_hiring-react-engineer-activity-123',
      company: 'Acme',
      title: 'React Engineer',
      url: 'https://www.linkedin.com/posts/jane-doe_hiring-react-engineer-activity-123',
      apply_url: 'https://www.linkedin.com/posts/jane-doe_hiring-react-engineer-activity-123',
      location_raw: 'Remote',
      workplace_type: null,
      employment_type: null,
      salary_min: null,
      salary_max: null,
      salary_currency: null,
      salary_period: null,
      published_at: '2026-12-20T00:00:00.000Z',
      description_html: null,
      snippet: 'We are hiring a React engineer',
      fetched_at: NOW.toISOString(),
    });
    assert.equal(outcome.jobs[1].source_id, 'https://www.linkedin.com/posts/auth-walled_activity-403');
    assert.equal(outcome.jobs[1].published_at, '2026-12-20T08:30:00.000Z');
    assert.equal(outcome.jobs[2].source_id, 'https://www.linkedin.com/posts/duplicate_activity-3');
    assert.equal(outcome.jobs[2].snippet, 'first snippet');
  });

  it('keeps undated posts only when postedWithin is any and drops posts when liveness times out', async () => {
    const exaSearch = async (): Promise<SearchProviderResult> => ({
      records: [
        {
          source_url: 'https://www.linkedin.com/posts/undated_activity-1',
          company: 'UndatedCo',
          role_title: 'React Engineer',
          evidence_snippet: 'No date',
        },
      ],
    });
    const { fetchFn } = routedFetch(() => new Response('ok', { status: 200 }));

    const weekly = await socialSource.run(
      makeContext({ postedWithin: '7d' }, fetchFn, { EXA_API_KEY: 'key' }, { exaSearch }),
    );
    assert.equal(weekly.jobs.length, 0);

    const any = await socialSource.run(
      makeContext({ postedWithin: 'any', remote: false }, fetchFn, { EXA_API_KEY: 'key' }, { exaSearch }),
    );
    assert.equal(any.jobs.length, 1);
    assert.equal(any.jobs[0].published_at, null);

    const networkFailure = routedFetch(() => {
      throw new Error('socket hang up');
    });
    const dropped = await socialSource.run(
      makeContext({ postedWithin: 'any' }, networkFailure.fetchFn, { EXA_API_KEY: 'key' }, { exaSearch }),
    );
    assert.equal(dropped.jobs.length, 0);
  });

  it('reports missing EXA_API_KEY configuration', () => {
    assert.match(socialSource.missingConfig({}) ?? '', /EXA_API_KEY/);
    assert.match(socialSource.missingConfig({ EXA_API_KEY: '   ' }) ?? '', /EXA_API_KEY/);
    assert.equal(socialSource.missingConfig({ EXA_API_KEY: 'key' }), null);
  });

  it('runs through the real exaSearchProvider SSE path when no exaSearch is injected', async () => {
    const previousKey = process.env.EXA_API_KEY;
    const originalFetch = globalThis.fetch;
    process.env.EXA_API_KEY = 'real-path-test-key';
    const sse = [
      'event: agent_run.created',
      'data: {"id":"run_social_1"}',
      '',
      'event: agent_run.completed',
      `data: ${JSON.stringify({
        id: 'run_social_1',
        output: {
          structured: {
            records: [
              {
                source_url: 'https://www.linkedin.com/posts/real-path_activity-1',
                company: 'RealCo',
                role_title: 'React Engineer',
                posted_date: '2026-12-20',
                evidence_snippet: 'Hiring a React engineer',
              },
            ],
          },
          text: 'done',
        },
        costDollars: { total: 0.02 },
      })}`,
      '',
    ].join('\n');
    let exaRequest: RecordedRequest | undefined;
    const liveRequests: RecordedRequest[] = [];
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = recorded(input, init);
      if (request.url === 'https://api.exa.ai/agent/runs') {
        exaRequest = request;
        return new Response(sse, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      liveRequests.push(request);
      return new Response('<html></html>', { status: 200 });
    }) as unknown as typeof fetch;
    globalThis.fetch = fetchFn;

    try {
      const outcome = await socialSource.run(
        makeContext({}, fetchFn, { EXA_API_KEY: 'real-path-test-key' }),
      );
      assert.ok(exaRequest);
      assert.equal(exaRequest.method, 'POST');
      assert.equal(exaRequest.headers['x-api-key'], 'real-path-test-key');
      const body = exaRequest.body as Record<string, unknown>;
      assert.equal(body.effort, 'minimal');
      assert.ok(body.outputSchema);
      assert.equal(liveRequests.length, 1);
      assert.equal(outcome.jobs.length, 1);
      assert.equal(outcome.jobs[0].company, 'RealCo');
      assert.equal(outcome.jobs[0].source, 'social');
    } finally {
      globalThis.fetch = originalFetch;
      if (previousKey === undefined) delete process.env.EXA_API_KEY;
      else process.env.EXA_API_KEY = previousKey;
    }
  });

  it('propagates Exa errors through the real provider path', async () => {
    const previousKey = process.env.EXA_API_KEY;
    const originalFetch = globalThis.fetch;
    process.env.EXA_API_KEY = 'real-path-test-key';
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: 'invalid api key real-path-test-key' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })) as unknown as typeof fetch;
    try {
      await assert.rejects(
        () => socialSource.run(makeContext({}, originalFetch, { EXA_API_KEY: 'real-path-test-key' })),
        /Exa Agent/,
      );
    } finally {
      globalThis.fetch = originalFetch;
      if (previousKey === undefined) delete process.env.EXA_API_KEY;
      else process.env.EXA_API_KEY = previousKey;
    }
  });
});
