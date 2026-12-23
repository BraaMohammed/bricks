import type {
  DiscoverJobsRequest,
  DiscoverJobsResponse,
  JobSourceId,
  NormalizedJob,
  SourceStatus,
} from './types';
import { JOB_SOURCE_IDS } from './types';
import type { JobSearchContext } from './source';
import { parseQuery, positiveQueryTerms, simplifiedQuery } from './query';
import { selectJobsForRequest } from './filter';
import { dedupeJobs } from './dedupe';
import {
  errorMessage,
  redactJobErrorText,
  resolveNow,
  type FetchLike,
} from './http';
import { JOB_SOURCE_ADAPTERS } from './sources';

export const DEFAULT_SOURCE_TIMEOUT_MS = 90_000;

/** Parses per-source timeout from env; invalid or non-positive values fall back. */
export function resolveSourceTimeoutMs(env: Record<string, string | undefined>): number {
  const raw = env.JOBS_SOURCE_TIMEOUT_MS;
  if (raw === undefined) return DEFAULT_SOURCE_TIMEOUT_MS;
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_SOURCE_TIMEOUT_MS;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_SOURCE_TIMEOUT_MS;
  const floored = Math.floor(parsed);
  return floored > 0 ? floored : DEFAULT_SOURCE_TIMEOUT_MS;
}

export interface JobDiscoveryDeps {
  /** Injected environment (defaults to process.env). */
  env?: Record<string, string | undefined>;
  /** Injected fetch boundary (defaults to globalThis.fetch at call time). */
  fetchFn?: FetchLike;
  /** Fixed date or clock injection for deterministic tests. */
  now?: Date | (() => Date);
}

/**
 * Runs requested sources concurrently (per-source timeout, partial results),
 * applies the local boolean/date/limit contract once, and dedupes across sources.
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
  const timeoutMs = resolveSourceTimeoutMs(env);
  const selected = JOB_SOURCE_IDS.filter((id) => request.sources.includes(id));

  const runSource = async (
    id: JobSourceId,
  ): Promise<{ status: SourceStatus; jobs: NormalizedJob[] }> => {
    const startedAt = Date.now();
    const adapter = JOB_SOURCE_ADAPTERS[id];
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
    };

    try {
      const outcome = await adapter.run(ctx);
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
  const sources = results.map((result) => result.status);
  for (const status of sources) {
    const line = `[jobs/discover] source=${status.source} status=${status.status} count=${status.count} duration_ms=${status.duration_ms ?? 0}${status.error ? ` error=${status.error}` : ''}`;
    if (status.status === 'ok') console.log(line);
    else console.warn(line);
  }
  console.log(`[jobs/discover] status=ok count=${deduped.length} sources=${sources.length}`);
  return {
    jobs: deduped,
    count: deduped.length,
    sources,
  };
}
