import type { SearchProviderResult, SearchProviderRunParams } from '../deep-research/search-providers/contract';
import type {
  DiscoverJobsRequest,
  DiscoverJobsResponse,
  JobSourceId,
  NormalizedJob,
  SourceStatus,
} from './types';
import { JOB_SOURCE_IDS } from './types';
import type { JobSearchContext, JobSourceAdapter } from './source';
import { parseQuery, positiveQueryTerms, simplifiedQuery } from './query';
import { selectJobsForRequest } from './filter';
import { dedupeJobs } from './dedupe';
import { errorMessage, redactJobErrorText, type FetchLike } from './http';
import { JOB_SOURCE_ADAPTERS } from './sources';

export const DEFAULT_SOURCE_TIMEOUT_MS = 90_000;

export interface JobDiscoveryDeps {
  /** Injected environment (defaults to process.env). */
  env?: Record<string, string | undefined>;
  /** Injected fetch boundary (defaults to globalThis.fetch at call time). */
  fetchFn?: FetchLike;
  /** Fixed date or clock injection for deterministic tests. */
  now?: Date | (() => Date);
  /** Exa Agent runner override for the social source. */
  exaSearch?: (params: SearchProviderRunParams) => Promise<SearchProviderResult>;
  /** Adapter overrides keyed by source id (tests). */
  adapters?: Partial<Record<JobSourceId, JobSourceAdapter>>;
  sourceTimeoutMs?: number;
}

function resolveNow(now: JobDiscoveryDeps['now']): Date {
  if (now instanceof Date) return new Date(now.getTime());
  if (typeof now === 'function') {
    const value = now();
    return value instanceof Date ? new Date(value.getTime()) : new Date(value);
  }
  return new Date();
}

/**
 * Runs requested sources concurrently (per-source timeout, partial results),
 * enforces the local boolean/date/limit contract, and dedupes across sources.
 */
export async function discoverJobs(
  request: DiscoverJobsRequest,
  deps: JobDiscoveryDeps = {},
): Promise<DiscoverJobsResponse> {
  const env = deps.env ?? process.env;
  const now = resolveNow(deps.now);
  const fetchFn: FetchLike = deps.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
  const ast = parseQuery(request.query);
  const simplified = simplifiedQuery(ast);
  const positiveTerms = positiveQueryTerms(ast);
  const timeoutMs = deps.sourceTimeoutMs ?? DEFAULT_SOURCE_TIMEOUT_MS;
  const selected = JOB_SOURCE_IDS.filter((id) => request.sources.includes(id));

  const runSource = async (
    id: JobSourceId,
  ): Promise<{ status: SourceStatus; jobs: NormalizedJob[] }> => {
    const startedAt = Date.now();
    const adapter = deps.adapters?.[id] ?? JOB_SOURCE_ADAPTERS[id];
    const missing = adapter.missingConfig(env);
    if (missing) {
      return {
        status: { source: id, count: 0, status: 'not_configured', error: missing },
        jobs: [],
      };
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error('Job source timed out'));
    }, timeoutMs);
    const ctx: JobSearchContext = {
      request,
      ast,
      simplifiedQuery: simplified,
      positiveTerms,
      now,
      fetchFn,
      env,
      signal: controller.signal,
      ...(deps.exaSearch ? { exaSearch: deps.exaSearch } : {}),
    };

    try {
      const outcome = await adapter.run(ctx);
      // Adapters filter locally; re-applying the same contract keeps routes honest.
      const jobs = selectJobsForRequest(outcome.jobs, {
        ast,
        postedWithin: request.postedWithin,
        now,
        limitPerSource: request.limitPerSource,
      });
      const status: SourceStatus = {
        source: id,
        count: jobs.length,
        status: 'ok',
        duration_ms: Date.now() - startedAt,
      };
      if (outcome.warning) status.error = redactJobErrorText(outcome.warning, env);
      return { status, jobs };
    } catch (error) {
      const rawMessage = timedOut
        ? `Source timed out after ${timeoutMs}ms`
        : errorMessage(error);
      return {
        status: {
          source: id,
          count: 0,
          status: 'error',
          error: redactJobErrorText(rawMessage, env),
          duration_ms: Date.now() - startedAt,
        },
        jobs: [],
      };
    } finally {
      clearTimeout(timer);
    }
  };

  const results = await Promise.all(selected.map(runSource));
  const deduped = dedupeJobs(results.flatMap((result) => result.jobs));
  return {
    jobs: deduped,
    count: deduped.length,
    sources: results.map((result) => result.status),
  };
}
