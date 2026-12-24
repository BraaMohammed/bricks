import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import type { DiscoverJobsRequest } from '../lib/jobs/types';
import type { JobSearchContext, JobSourceOutcome } from '../lib/jobs/source';
import {
  SOCIAL_EXA_MAX_WAIT_MS,
  SOCIAL_LIVENESS_CONCURRENCY,
  SOCIAL_MAX_RECORDS,
  SOCIAL_OUTPUT_SCHEMA,
  socialSource,
} from '../lib/jobs/sources/social';
import { recorded, type RecordedRequest } from './provider-test-helpers';
import {
  NOW,
  exaAgentSseResponse,
  installExaKey,
  installGlobalFetch,
  makeContext,
  routedFetch,
} from './jobs-source-test-helpers';

function socialContext(
  overrides: Partial<DiscoverJobsRequest>,
  fetchFn: typeof fetch,
  env: Record<string, string | undefined> = { EXA_API_KEY: 'exa-secret-key' },
): JobSearchContext {
  return makeContext(
    { query: 'react', postedWithin: '7d', sources: ['social'], limitPerSource: 20, remote: false, ...overrides },
    fetchFn,
    env,
  );
}

/** Mocks the Exa Agent HTTP boundary (exaSearchProvider uses global fetch). */
function exaAgentFetch(records: Record<string, unknown>[]) {
  const requests: RecordedRequest[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = recorded(input, init);
    requests.push(request);
    if (request.url === 'https://api.exa.ai/agent/runs') {
      return exaAgentSseResponse(records);
    }
    throw new Error(`unexpected global fetch ${request.url}`);
  }) as unknown as typeof fetch;
  return { fetchFn, requests };
}

function socialRecords(count: number): Record<string, unknown>[] {
  return Array.from({ length: count }, (_, index) => ({
    source_url: `https://www.linkedin.com/posts/user-${index}_activity-${index}`,
    company: `Company ${index}`,
    role_title: 'React Engineer',
    location: 'Remote',
    posted_date: '2026-12-20',
    evidence_snippet: 'We are hiring a React engineer',
  }));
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

  it('calls the real Exa Agent path with the records schema, prefilters queries/dates, and maps live LinkedIn /posts/ hits', async () => {
    const exa = exaAgentFetch(records);
    const restoreFetch = installGlobalFetch(exa.fetchFn);
    const restoreKey = installExaKey('exa-secret-key');
    const { fetchFn, requests } = routedFetch((request) => {
      if (request.url.includes('dead-post')) return new Response('gone', { status: 404 });
      if (request.url.includes('auth-walled')) return new Response('auth', { status: 403 });
      return new Response('<html><body>post</body></html>', { status: 200 });
    });

    let outcome: JobSourceOutcome;
    try {
      outcome = await socialSource.run(
        socialContext({ query: 'react', remote: true, locations: ['EG'] }, fetchFn),
      );
    } finally {
      restoreKey();
      restoreFetch();
    }

    assert.equal(SOCIAL_EXA_MAX_WAIT_MS, 60_000);
    assert.equal(exa.requests.length, 1);
    const exaRequest = exa.requests[0];
    assert.equal(exaRequest.method, 'POST');
    assert.equal(exaRequest.headers['x-api-key'], 'exa-secret-key');
    const body = exaRequest.body as Record<string, unknown>;
    assert.equal(body.effort, 'minimal');
    const schema = body.outputSchema as {
      properties?: {
        records?: {
          maxItems?: number;
          items?: { required?: string[]; properties?: Record<string, unknown> };
        };
      };
    };
    assert.equal(schema.properties?.records?.maxItems, SOCIAL_MAX_RECORDS);
    assert.ok(schema.properties?.records?.items?.properties);
    for (const field of ['source_url', 'company', 'role_title', 'location', 'posted_date', 'evidence_snippet']) {
      assert.ok(field in (schema.properties?.records?.items?.properties ?? {}), `schema field ${field}`);
    }
    const prompt = String(body.query);
    assert.match(prompt, /linkedin\.com\/posts/i);
    assert.match(prompt, /X\/Twitter/i);
    assert.match(prompt, /last 7 days/i);
    assert.match(prompt, /2026-12-15T12:00:00\.000Z/);
    assert.match(prompt, /Remote only/i);
    assert.match(prompt, /Location: EG/);

    // Only matching, dated, unique LinkedIn post URLs reach liveness; others are prefiltered.
    assert.deepEqual(
      requests.map((request) => new URL(request.url).pathname).sort(),
      [
        '/posts/auth-walled_activity-403',
        '/posts/dead-post_activity-404',
        '/posts/duplicate_activity-3',
        '/posts/jane-doe_hiring-react-engineer-activity-123',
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

  it('prefilters undated posts when postedWithin is active, keeps them for any, and drops failed liveness', async () => {
    const undated = [
      {
        source_url: 'https://www.linkedin.com/posts/undated_activity-1',
        company: 'UndatedCo',
        role_title: 'React Engineer',
        evidence_snippet: 'No date',
      },
    ];
    const exa = exaAgentFetch(undated);
    const restoreFetch = installGlobalFetch(exa.fetchFn);
    const restoreKey = installExaKey('key');
    try {
      let livenessCalls = 0;
      const live = routedFetch(() => {
        livenessCalls += 1;
        return new Response('ok', { status: 200 });
      });
      const weekly = await socialSource.run(
        socialContext({ postedWithin: '7d' }, live.fetchFn, { EXA_API_KEY: 'key' }),
      );
      assert.equal(weekly.jobs.length, 0);
      assert.equal(livenessCalls, 0);

      const any = await socialSource.run(
        socialContext({ postedWithin: 'any', remote: false }, live.fetchFn, { EXA_API_KEY: 'key' }),
      );
      assert.equal(any.jobs.length, 1);
      assert.equal(any.jobs[0].published_at, null);
      assert.equal(livenessCalls, 1);

      const networkFailure = routedFetch(() => {
        throw new Error('socket hang up');
      });
      const dropped = await socialSource.run(
        socialContext({ postedWithin: 'any' }, networkFailure.fetchFn, { EXA_API_KEY: 'key' }),
      );
      assert.equal(dropped.jobs.length, 0);
      assert.equal(networkFailure.requests.length, 1);
    } finally {
      restoreKey();
      restoreFetch();
    }
  });

  it('caps liveness checks by limitPerSource and record cap, and bounds concurrency', async () => {
    const exa = exaAgentFetch(socialRecords(120));
    const restoreFetch = installGlobalFetch(exa.fetchFn);
    const restoreKey = installExaKey('key');
    try {
      let active = 0;
      let maxActive = 0;
      let calls = 0;
      const fetchFn = (async () => {
        calls += 1;
        active += 1;
        maxActive = Math.max(maxActive, active);
        await Promise.resolve();
        active -= 1;
        return new Response('ok', { status: 200 });
      }) as unknown as typeof fetch;

      const outcome = await socialSource.run(
        socialContext({ postedWithin: '7d', limitPerSource: 50 }, fetchFn, { EXA_API_KEY: 'key' }),
      );
      assert.equal(calls, SOCIAL_MAX_RECORDS);
      assert.equal(outcome.jobs.length, SOCIAL_MAX_RECORDS);
      assert.equal(maxActive, SOCIAL_LIVENESS_CONCURRENCY);

      const small = routedFetch(() => new Response('ok', { status: 200 }));
      const limited = await socialSource.run(
        socialContext({ postedWithin: '7d', limitPerSource: 3 }, small.fetchFn, { EXA_API_KEY: 'key' }),
      );
      assert.equal(small.requests.length, 3);
      assert.equal(limited.jobs.length, 3);
    } finally {
      restoreKey();
      restoreFetch();
    }
  });

  it('reports missing EXA_API_KEY configuration', () => {
    assert.match(socialSource.missingConfig({}) ?? '', /EXA_API_KEY/);
    assert.match(socialSource.missingConfig({ EXA_API_KEY: '   ' }) ?? '', /EXA_API_KEY/);
    assert.equal(socialSource.missingConfig({ EXA_API_KEY: 'key' }), null);
  });

  it('propagates Exa errors through the real provider path', async () => {
    const restoreFetch = installGlobalFetch((async () =>
      new Response(JSON.stringify({ error: 'invalid api key real-path-test-key' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })) as unknown as typeof fetch);
    const restoreKey = installExaKey('real-path-test-key');
    try {
      await assert.rejects(
        () =>
          socialSource.run(
            socialContext({}, fetch, { EXA_API_KEY: 'real-path-test-key' }),
          ),
        /Exa Agent/,
      );
    } finally {
      restoreKey();
      restoreFetch();
    }
  });
});
