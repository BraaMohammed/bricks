import { setTimeout as delay } from 'node:timers/promises';
import type {
  DiscoverJobsRequest,
  DiscoverJobsResponse,
  JobSourceId,
  NormalizedJob,
  SourceStatus,
} from './types';
import { JOB_SOURCE_IDS } from './types';
import type { JobSearchContext, JobSourceAdapter, JobSourceOutcome } from './source';
import { parseQuery, simplifiedQuery } from './query';
import { parseLocation } from './location';
import { planSearches, searchLabel, type Search } from './plan';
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
  /** Aborts the sources when the caller goes away. */
  signal?: AbortSignal;
}

function interleave<T>(lists: readonly T[][]): T[] {
  const merged: T[] = [];
  for (let index = 0; lists.some((list) => index < list.length); index += 1) {
    for (const list of lists) if (index < list.length) merged.push(list[index]);
  }
  return merged;
}

/** Runs the searches one at a time, starts spaced apart, none once the source is aborted. */
async function settleSpaced(
  searches: readonly Search[],
  run: (search: Search) => Promise<JobSourceOutcome>,
  signal: AbortSignal,
  spacingMs: number,
): Promise<PromiseSettledResult<JobSourceOutcome>[]> {
  const settled: PromiseSettledResult<JobSourceOutcome>[] = [];
  let nextStart = 0;
  for (const search of searches) {
    // An abort ends the wait early; the check below then records it.
    await delay(Math.max(0, nextStart - Date.now()), undefined, { signal }).catch(() => {});
    if (signal.aborted) {
      settled.push({ status: 'rejected', reason: signal.reason });
      continue;
    }
    nextStart = Date.now() + spacingMs;
    settled.push(...(await Promise.allSettled([run(search)])));
  }
  return settled;
}

/**
 * Runs one source once per search. Returns each successful run's jobs separately
 * and throws only when every run failed.
 */
async function runSearches(
  adapter: JobSourceAdapter,
  ctx: Omit<JobSearchContext, 'queries' | 'locationFilters'>,
  searches: readonly Search[],
): Promise<{ batches: JobSourceOutcome['jobs'][]; warnings: string[] }> {
  const run = ({ queries, locationFilters, limit }: Search) => {
    const request = { ...ctx.request, limitPerSource: limit };
    return adapter.run({ ...ctx, request, queries, locationFilters });
  };
  const settled = adapter.runSpacingMs
    ? await settleSpaced(searches, run, ctx.signal, adapter.runSpacingMs)
    : await Promise.allSettled(searches.map(run));

  const batches: JobSourceOutcome['jobs'][] = [];
  const warnings: string[] = [];
  const failures: unknown[] = [];
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      batches.push(result.value.jobs);
      if (result.value.warning) warnings.push(result.value.warning);
    } else {
      failures.push(result.reason);
      warnings.push(`Query "${searchLabel(searches[index])}" failed: ${errorMessage(result.reason)}`);
    }
  });
  if (batches.length === 0) throw failures[0];
  return { batches, warnings };
}

/**
 * Runs requested sources concurrently (per-source timeout, partial results),
 * applies the local boolean/date/limit contract, and dedupes across sources.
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
  const locations = request.locations.map(parseLocation);
  const timeoutMs = resolveSourceTimeoutMs(env);
  const selected = JOB_SOURCE_IDS.filter((id) => request.sources.includes(id));

  const runSource = async (
    id: JobSourceId,
  ): Promise<{ status: SourceStatus; jobs: NormalizedJob[]; runs: number }> => {
    const startedAt = Date.now();
    const adapter = JOB_SOURCE_ADAPTERS[id];
    const missing = adapter.missingConfig(env);
    if (missing) {
      return {
        status: { source: id, count: 0, status: 'not_configured', error: missing },
        jobs: [],
        runs: 0,
      };
    }

    const { searches, report, notes } = planSearches(adapter, request, ast, locations);
    const message = (lines: readonly string[]) => redactJobErrorText(lines.join('; '), env);
    if (searches.length === 0) {
      return {
        status: { source: id, count: 0, status: 'skipped', error: message(notes), ...report },
        jobs: [],
        runs: 0,
      };
    }
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error('Job source timed out'));
    }, timeoutMs);
    const ctx = {
      request,
      ast,
      simplifiedQuery: simplified,
      now,
      fetchFn,
      env,
      signal: deps.signal ? AbortSignal.any([deps.signal, controller.signal]) : controller.signal,
    };

    try {
      const { batches, warnings } = await runSearches(adapter, ctx, searches);
      // Filter each search on its own, then take turns, so no single search uses up the limit.
      const filter = {
        ast,
        postedWithin: request.postedWithin,
        now,
        limitPerSource: request.limitPerSource,
      };
      const matches = batches.map((batch) => selectJobsForRequest(batch, filter));
      const jobs = dedupeJobs(interleave(matches)).slice(0, request.limitPerSource);
      const status: SourceStatus = {
        source: id,
        count: jobs.length,
        status: 'ok',
        duration_ms: Date.now() - startedAt,
        ...report,
      };
      // Notes first: the message is length-bounded.
      const lines = [...notes, ...warnings];
      if (lines.length > 0) status.error = message(lines);
      return { status, jobs, runs: searches.length };
    } catch (error) {
      const failure = timedOut ? `Source timed out after ${timeoutMs}ms` : errorMessage(error);
      return {
        status: {
          source: id,
          count: 0,
          status: 'error',
          error: message([...notes, failure]),
          duration_ms: Date.now() - startedAt,
          ...report,
        },
        jobs: [],
        runs: searches.length,
      };
    } finally {
      clearTimeout(timer);
    }
  };

  const results = await Promise.all(selected.map(runSource));
  const deduped = dedupeJobs(results.flatMap((result) => result.jobs));
  const sources = results.map((result) => result.status);
  for (const { status, runs } of results) {
    const skipped = status.skippedQueries?.length ?? 0;
    const line = `[jobs/discover] source=${status.source} status=${status.status} count=${status.count} runs=${runs} skipped=${skipped} duration_ms=${status.duration_ms ?? 0}${status.error ? ` error=${status.error}` : ''}`;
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
