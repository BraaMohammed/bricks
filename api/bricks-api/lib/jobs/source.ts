import type { DiscoverJobsRequest, JobSourceId, NormalizedJob } from './types';
import type { QueryNode } from './query';
import type { JobLocation } from './location';
import type { FetchLike } from './http';

type Env = Record<string, string | undefined>;

export interface JobSearchContext {
  request: DiscoverJobsRequest;
  ast: QueryNode;
  simplifiedQuery: string;
  /** Keywords for this search; a source with `recallWords` runs once per query lane. */
  recallQuery: string;
  /** Values for the source's own location field in this run. */
  locations: string[];
  positiveTerms: string[];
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
  /** Word budget of the native keyword search; omitted when the source takes the whole query. */
  readonly recallWords?: number;
  /** Set when the provider charges per returned job, so lanes share limitPerSource. */
  readonly billsPerJob?: boolean;
  /** Set when one run already uses the provider's rate limit, so lanes must not overlap. */
  readonly sequentialQueries?: boolean;
  /** Set when one run takes every requested location at once. */
  readonly batchesLocations?: boolean;
  /** Country the source searches when the client names none. */
  readonly defaultLocation?: string;
  locate(location: JobLocation): LocationUse;
  /** Returns a concise configuration error when required keys are missing, else null. */
  missingConfig(env: Env): string | null;
  run(ctx: JobSearchContext): Promise<JobSourceOutcome>;
}
