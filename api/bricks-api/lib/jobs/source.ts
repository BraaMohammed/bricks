import type { DiscoverJobsRequest, JobSourceId, NormalizedJob } from './types';
import { nativeRecallQueries, type QueryNode } from './query';
import { placeName, type JobLocation } from './location';
import type { FetchLike } from './http';

type Env = Record<string, string | undefined>;

export interface JobSearchContext {
  request: DiscoverJobsRequest;
  ast: QueryNode;
  simplifiedQuery: string;
  /** Search words for this run: one entry, or several when the source batches terms. */
  queries: string[];
  /** Values for the source's own location field in this run. */
  locationFilters: string[];
  now: Date;
  fetchFn: FetchLike;
  env: Env;
  signal: AbortSignal;
}

export interface JobSourceOutcome {
  jobs: NormalizedJob[];
  /** Non-fatal note when a source partially failed (e.g. one ATS domain group). */
  warning?: string;
}

/** A location field value, `keyword` to add it to the search words, or null if neither works. */
export type LocationUse = { filter: string } | 'keyword' | null;

export interface JobSourceAdapter {
  readonly id: JobSourceId;
  /** The keyword searches a query needs; omitted when the source takes the whole query. */
  terms?(ast: QueryNode): string[];
  /** Set when one run takes several terms at once. */
  readonly batchesTerms?: boolean;
  /** Set when `remote` is a search word for this source rather than a field of its own. */
  readonly remoteAsWord?: boolean;
  /** Set when the provider charges per returned job, so lanes share limitPerSource. */
  readonly billsPerJob?: boolean;
  /**
   * Set when one run uses the provider's whole per-second allowance: runs then go
   * one at a time, their starts this far apart.
   */
  readonly runSpacingMs?: number;
  /** Set when one run takes every requested location at once. */
  readonly batchesLocations?: boolean;
  /** Country the source searches when the client names none. */
  readonly defaultLocation?: string;
  locate(location: JobLocation): LocationUse;
  /** Returns a concise configuration error when required keys are missing, else null. */
  missingConfig(env: Env): string | null;
  run(ctx: JobSearchContext): Promise<JobSourceOutcome>;
}

export const keywordTerms =
  (maxWords: number) =>
  (ast: QueryNode): string[] =>
    nativeRecallQueries(ast, maxWords);

export const filterByName = (location: JobLocation): LocationUse => ({
  filter: placeName(location),
});
