/** Turns a parsed query and the client's locations into the runs one source needs. */

import { MAX_LISTED_SKIPPED, type DiscoverJobsRequest, type SourceLocation, type SourceStatus } from './types';
import type { JobSourceAdapter, LocationUse } from './source';
import {
  diagonalProduct,
  exceedsExpansionLimit,
  MAX_EXPANDED_LANES,
  simplifiedQuery,
  type QueryNode,
} from './query';
import type { JobLocation } from './location';

/** One provider run: its search words, its location field and the locations it covers. */
export interface Search {
  queries: string[];
  locationFilters: string[];
  covers: string[];
  /** Jobs to ask for in this run. */
  limit: number;
}

type PlannedSearch = Omit<Search, 'limit'>;

export interface SearchPlan {
  /** Empty when the source can use none of the requested locations. */
  searches: Search[];
  /** Status fields known before any run, so a failed source still reports them. */
  report: Pick<SourceStatus, 'queries' | 'skippedQueries' | 'locations'>;
  /** What the source leaves out, in words. */
  notes: string[];
}

interface PlacedLocation {
  location: JobLocation;
  use: LocationUse;
}

export function searchLabel({ queries, locationFilters }: PlannedSearch): string {
  const words = queries.join(', ');
  return locationFilters.length > 0 ? `${words} [${locationFilters.join(', ')}]` : words;
}

function reportLocations(
  adapter: JobSourceAdapter,
  placed: readonly PlacedLocation[],
  searches: readonly PlannedSearch[],
): SourceLocation[] | undefined {
  if (placed.length === 0) {
    return adapter.defaultLocation
      ? [{ how: 'default', sent: adapter.defaultLocation }]
      : undefined;
  }
  const covered = new Set(searches.flatMap((search) => search.covers));
  return placed.map(({ location: { requested }, use }) => {
    if (use === null) return { requested, how: 'ignored' };
    if (!covered.has(requested)) return { requested, how: 'skipped' };
    return use === 'keyword'
      ? { requested, how: 'keyword' }
      : { requested, how: 'filter', sent: use.filter };
  });
}

/** Keeps the first spelling of each value, ignoring case. */
function distinct(values: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const value of values) {
    const key = value.toLowerCase();
    if (!seen.has(key)) seen.set(key, value);
  }
  return [...seen.values()];
}

/** Every search the source would need, ordered to cover each role and location early. */
function allSearches(
  adapter: JobSourceAdapter,
  request: DiscoverJobsRequest,
  batches: readonly string[][],
  usable: readonly PlacedLocation[],
): PlannedSearch[] {
  // Each run gets every location at once, exactly one, or none.
  const groups =
    adapter.batchesLocations || usable.length === 0 ? [usable] : usable.map((entry) => [entry]);
  const remote = adapter.remoteAsWord && request.remote ? ['remote'] : [];

  const searches = new Map<string, PlannedSearch>();
  for (const [batch, group] of diagonalProduct(batches, groups)) {
    const keywords = group.flatMap(({ location, use }) =>
      use === 'keyword' ? [location.requested] : [],
    );
    const queries = batch.map((term) => {
      const said = ` ${term.toLowerCase()} `;
      const added = [...keywords, ...remote].filter(
        (word) => !said.includes(` ${word.toLowerCase()} `),
      );
      return [term, ...added].join(' ');
    });
    const locationFilters = distinct(
      group.flatMap(({ use }) => (use && use !== 'keyword' ? [use.filter] : [])),
    );
    const key = JSON.stringify([queries, locationFilters]);
    const search = searches.get(key) ?? { queries, locationFilters, covers: [] };
    search.covers.push(...group.map(({ location }) => location.requested));
    searches.set(key, search);
  }
  return [...searches.values()];
}

export function planSearches(
  adapter: JobSourceAdapter,
  request: DiscoverJobsRequest,
  ast: QueryNode,
  locations: readonly JobLocation[],
): SearchPlan {
  const placed = locations.map((location) => ({ location, use: adapter.locate(location) }));
  const usable = placed.filter(({ use }) => use !== null);
  if (placed.length > 0 && usable.length === 0) {
    return {
      searches: [],
      report: { locations: reportLocations(adapter, placed, []) },
      notes: [`This source cannot search: ${request.locations.join(', ')}`],
    };
  }

  // A run on a per-job-billed source needs at least one job of the limit.
  const cap = adapter.billsPerJob
    ? Math.min(request.maxQueries, request.limitPerSource)
    : request.maxQueries;
  const terms = adapter.terms?.(ast) ?? [simplifiedQuery(ast) || 'jobs'];
  const batches = adapter.batchesTerms ? [terms.slice(0, cap)] : terms.map((term) => [term]);
  const planned = allSearches(adapter, request, batches, usable);
  const run = planned.slice(0, cap);
  // Per-job-billed runs share the limit exactly, so together they never exceed it.
  const searches = run.map((search, index) => ({
    ...search,
    limit: adapter.billsPerJob
      ? Math.floor(request.limitPerSource / run.length) +
        (index < request.limitPerSource % run.length ? 1 : 0)
      : request.limitPerSource,
  }));
  const skippedQueries = [
    ...(adapter.batchesTerms ? terms.slice(cap) : []),
    ...planned.slice(cap).map(searchLabel),
  ];

  const notes: string[] = [];
  if (skippedQueries.length > 0) {
    const reason =
      cap < request.maxQueries
        ? `limitPerSource ${request.limitPerSource}`
        : `maxQueries ${request.maxQueries}`;
    notes.push(`${reason} reached; skipped searches: ${skippedQueries.length} (see skippedQueries)`);
  }
  if (adapter.terms && exceedsExpansionLimit(ast)) {
    notes.push(
      `query has more than ${MAX_EXPANDED_LANES} OR combinations; the rest were not searched`,
    );
  }

  const queries = [...new Set(searches.flatMap((search) => search.queries))];
  const used = reportLocations(adapter, placed, searches);
  return {
    searches,
    report: {
      ...(adapter.terms ? { queries } : {}),
      ...(skippedQueries.length > 0
        ? { skippedQueries: skippedQueries.slice(0, MAX_LISTED_SKIPPED) }
        : {}),
      ...(used ? { locations: used } : {}),
    },
    notes,
  };
}
