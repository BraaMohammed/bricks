import type {
  DiscoverJobsRequest,
  DiscoverJobsResponse,
  JobSourceId,
  NormalizedJob,
  SourceLocation,
  SourceStatus,
} from './types';
import { JOB_SOURCE_IDS } from './types';
import type {
  JobSearchContext,
  JobSourceAdapter,
  JobSourceOutcome,
  LocationUse,
} from './source';
import {
  diagonalProduct,
  nativeRecallQueries,
  parseQuery,
  positiveQueryTerms,
  simplifiedQuery,
  type QueryNode,
} from './query';
import { parseLocation, type JobLocation } from './location';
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

const MAX_LABELS_IN_WARNING = 5;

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

function interleave<T>(lists: readonly T[][]): T[] {
  const merged: T[] = [];
  for (let index = 0; lists.some((list) => index < list.length); index += 1) {
    for (const list of lists) if (index < list.length) merged.push(list[index]);
  }
  return merged;
}

interface PlacedLocation {
  location: JobLocation;
  use: LocationUse;
}

/** One provider run: its search words, its location field and the locations it covers. */
interface Search {
  recallQuery: string;
  locations: string[];
  requested: string[];
}

const searchLabel = ({ recallQuery, locations }: Search): string =>
  locations.length > 0 ? `${recallQuery} [${locations.join(', ')}]` : recallQuery;

/** Every search this source would need, ordered to cover each role and location early. */
function planSearches(
  adapter: JobSourceAdapter,
  ast: QueryNode,
  simplified: string,
  locations: readonly JobLocation[],
): { placed: PlacedLocation[]; searches: Search[] } {
  const texts = adapter.recallWords ? nativeRecallQueries(ast, adapter.recallWords) : [simplified];
  if (texts.length === 0) texts.push('jobs');
  const placed = locations.map((location) => ({ location, use: adapter.locate(location) }));
  const usable = placed.filter(({ use }) => use !== null);
  // Each run gets every location at once, exactly one, or none.
  const groups =
    adapter.batchesLocations || usable.length === 0 ? [usable] : usable.map((entry) => [entry]);

  const searches = new Map<string, Search>();
  for (const [text, group] of diagonalProduct(texts, groups)) {
    const words = group.flatMap(({ location, use }) =>
      use === 'keyword' ? [location.requested] : [],
    );
    const filters = group.flatMap(({ use }) => (use && use !== 'keyword' ? [use.filter] : []));
    const recallQuery = [text, ...words].join(' ');
    const key = JSON.stringify([recallQuery, filters]);
    const search = searches.get(key) ?? { recallQuery, locations: filters, requested: [] };
    search.requested.push(...group.map(({ location }) => location.requested));
    searches.set(key, search);
  }
  return { placed, searches: [...searches.values()] };
}

function reportLocations(
  adapter: JobSourceAdapter,
  placed: readonly PlacedLocation[],
  ran: readonly Search[],
): SourceLocation[] | undefined {
  if (placed.length === 0) {
    return adapter.defaultLocation
      ? [{ how: 'default', sent: adapter.defaultLocation }]
      : undefined;
  }
  const covered = new Set(ran.flatMap((search) => search.requested));
  return placed.map(({ location: { requested }, use }) => {
    if (use === null) return { requested, how: 'ignored' };
    if (!covered.has(requested)) return { requested, how: 'skipped' };
    return use === 'keyword'
      ? { requested, how: 'keyword' }
      : { requested, how: 'filter', sent: use.filter };
  });
}

/**
 * Runs one source once per search. Returns each successful run's jobs separately
 * and throws only when every run failed.
 */
async function runSearches(
  adapter: JobSourceAdapter,
  ctx: Omit<JobSearchContext, 'recallQuery' | 'locations'>,
  searches: readonly Search[],
): Promise<{ batches: JobSourceOutcome['jobs'][]; warnings: string[] }> {
  const perSearchLimit = adapter.billsPerJob
    ? Math.ceil(ctx.request.limitPerSource / searches.length)
    : ctx.request.limitPerSource;
  const request = { ...ctx.request, limitPerSource: perSearchLimit };
  const run = ({ recallQuery, locations }: Search) =>
    adapter.run({ ...ctx, request, recallQuery, locations });
  let previous: Promise<unknown> = Promise.resolve();
  const settled = await Promise.allSettled(
    searches.map((search) => {
      if (!adapter.sequentialQueries) return run(search);
      const next = previous.then(
        () => run(search),
        () => run(search),
      );
      previous = next;
      return next;
    }),
  );

  const batches: JobSourceOutcome['jobs'][] = [];
  const warnings: string[] = [];
  const failures: unknown[] = [];
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      batches.push(result.value.jobs);
      if (result.value.warning) warnings.push(result.value.warning);
    } else {
      failures.push(result.reason);
      if (searches.length > 1) {
        warnings.push(
          `Query "${searchLabel(searches[index])}" failed: ${errorMessage(result.reason)}`,
        );
      }
    }
  });
  if (batches.length === 0) throw failures[0];
  return { batches, warnings };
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
  const locations = request.locations.map(parseLocation);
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

    const { placed, searches: planned } = planSearches(adapter, ast, simplified, locations);
    if (placed.length > 0 && placed.every(({ use }) => use === null)) {
      return {
        status: {
          source: id,
          count: 0,
          status: 'skipped',
          error: `This source cannot search: ${request.locations.join(', ')}`,
          locations: reportLocations(adapter, placed, []),
        },
        jobs: [],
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
      positiveTerms,
      now,
      fetchFn,
      env,
      signal: controller.signal,
    };

    const searches = planned.slice(0, request.maxQueries);
    const skipped = planned.slice(request.maxQueries);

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
      if (skipped.length > 0) {
        const named = skipped.slice(0, MAX_LABELS_IN_WARNING).map(searchLabel).join(', ');
        const rest = skipped.length - MAX_LABELS_IN_WARNING;
        warnings.push(
          `maxQueries ${request.maxQueries} reached; skipped: ${named}${rest > 0 ? ` and ${rest} more` : ''}`,
        );
      }
      const queries = adapter.recallWords
        ? [...new Set(searches.map((search) => search.recallQuery))]
        : undefined;
      const used = reportLocations(adapter, placed, searches);
      const status: SourceStatus = {
        source: id,
        count: jobs.length,
        status: 'ok',
        duration_ms: Date.now() - startedAt,
        ...(queries ? { queries } : {}),
        ...(used ? { locations: used } : {}),
      };
      if (warnings.length > 0) status.error = redactJobErrorText(warnings.join('; '), env);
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
