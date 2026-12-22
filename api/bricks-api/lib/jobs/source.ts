import type { SearchProviderResult, SearchProviderRunParams } from '../deep-research/search-providers/contract';
import type { DiscoverJobsRequest, JobSourceId, NormalizedJob } from './types';
import type { QueryNode } from './query';
import type { FetchLike } from './http';

type Env = Record<string, string | undefined>;

export interface JobSearchContext {
  request: DiscoverJobsRequest;
  ast: QueryNode;
  simplifiedQuery: string;
  positiveTerms: string[];
  now: Date;
  fetchFn: FetchLike;
  env: Env;
  signal: AbortSignal;
  /** Optional Exa Agent runner override used by the social adapter (tests). */
  exaSearch?: (params: SearchProviderRunParams) => Promise<SearchProviderResult>;
}

export interface JobSourceOutcome {
  jobs: NormalizedJob[];
  /** Non-fatal note when a source partially failed (e.g. one ATS domain group). */
  warning?: string;
}

export interface JobSourceAdapter {
  readonly id: JobSourceId;
  /** Returns a concise configuration error when required keys are missing, else null. */
  missingConfig(env: Env): string | null;
  run(ctx: JobSearchContext): Promise<JobSourceOutcome>;
}
