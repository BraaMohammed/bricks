import assert from 'node:assert/strict';

import type { DiscoverJobsRequest, NormalizedJob } from '../lib/jobs/types';
import type { JobSearchContext } from '../lib/jobs/source';
import {
  nativeRecallQueries,
  parseQuery,
  positiveQueryTerms,
  simplifiedQuery,
} from '../lib/jobs/query';
import { recorded, type RecordedRequest } from './provider-test-helpers';

export const NOW = new Date('2026-12-22T12:00:00.000Z');

export type FetchHandler = (request: RecordedRequest) => Response | Promise<Response>;

export function routedFetch(handler: FetchHandler) {
  const requests: RecordedRequest[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = recorded(input, init);
    requests.push(request);
    return handler(request);
  }) as unknown as typeof fetch;
  return { fetchFn, requests };
}

export function makeContext(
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
    locations: [],
    maxQueries: 4,
    ...requestOverrides,
  };
  const ast = parseQuery(request.query);
  return {
    request,
    ast,
    simplifiedQuery: simplifiedQuery(ast),
    recallQuery: nativeRecallQueries(ast)[0] ?? 'jobs',
    locations: [],
    positiveTerms: positiveQueryTerms(ast),
    now: NOW,
    fetchFn,
    env,
    signal: new AbortController().signal,
    ...extra,
  };
}

export function expectNoSnippet(job: NormalizedJob): void {
  assert.equal('snippet' in job, false);
}

/** Builds an Exa Agent SSE response carrying structured social records. */
export function exaAgentSseResponse(records: Record<string, unknown>[]): Response {
  const payload = {
    id: 'run_social_1',
    output: {
      structured: { records },
      text: 'done',
    },
    costDollars: { total: 0.02 },
  };
  const sse = [
    'event: agent_run.created',
    'data: {"id":"run_social_1"}',
    '',
    'event: agent_run.completed',
    `data: ${JSON.stringify(payload)}`,
    '',
  ].join('\n');
  return new Response(sse, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

/** Installs a temporary global fetch mock and returns a restore callback. */
export function installGlobalFetch(fetchFn: typeof fetch): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = fetchFn;
  return () => {
    globalThis.fetch = original;
  };
}

/** Temporarily sets EXA_API_KEY for the real Exa provider boundary. */
export function installExaKey(key: string): () => void {
  const previous = process.env.EXA_API_KEY;
  process.env.EXA_API_KEY = key;
  return () => {
    if (previous === undefined) delete process.env.EXA_API_KEY;
    else process.env.EXA_API_KEY = previous;
  };
}
