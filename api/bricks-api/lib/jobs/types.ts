/**
 * Shared job-sourcing contract types for /api/jobs/* routes.
 *
 * Routes are stateless: no cache, persistence, or disk state.
 */

export const JOB_SOURCE_IDS = [
  'himalayas',
  'workable',
  'ats',
  'linkedin',
  'wellfound',
  'indeed',
  'yc',
  'social',
] as const;

export type JobSourceId = (typeof JOB_SOURCE_IDS)[number];

/** ATS boards supported by the company and single-job routes. */
export const ATS_TYPES = ['greenhouse', 'lever', 'ashby', 'workable'] as const;

export type AtsType = (typeof ATS_TYPES)[number];

/** Sources a single job record can carry, including ATS/JSON-LD/scraper. */
export const JOB_RECORD_SOURCES = [
  ...ATS_TYPES,
  'json-ld',
  'scraper',
] as const;

export type JobRecordSource = (typeof JOB_RECORD_SOURCES)[number];

export type NormalizedJobSource = JobSourceId | JobRecordSource;

/** Omitted `sources` selects free sources only. */
export const DEFAULT_JOB_SOURCES: readonly JobSourceId[] = ['himalayas', 'workable'];

export const POSTED_WITHIN_VALUES = ['24h', '3d', '7d', '2w', '1m', 'any'] as const;

export type PostedWithin = (typeof POSTED_WITHIN_VALUES)[number];

export const DEFAULT_POSTED_WITHIN: PostedWithin = '7d';

export const DEFAULT_LIMIT_PER_SOURCE = 20;
export const MIN_LIMIT_PER_SOURCE = 1;
export const MAX_LIMIT_PER_SOURCE = 50;

/** Slim normalized job shape shared by every jobs route. */
export interface NormalizedJob {
  source: NormalizedJobSource;
  source_id: string;
  company: string;
  title: string;
  url: string;
  apply_url: string;
  location_raw: string | null;
  workplace_type: string | null;
  employment_type: string | null;
  salary_min: number | null;
  salary_max: number | null;
  salary_currency: string | null;
  salary_period: string | null;
  published_at: string | null;
  description_html: string | null;
  /** Indexed summary/highlights; only Exa ATS/social hits set this. */
  snippet?: string | null;
  fetched_at: string;
}

export interface SourceStatus {
  source: JobSourceId;
  count: number;
  status: 'ok' | 'error' | 'not_configured';
  error?: string;
  duration_ms?: number;
}

/** Validated request after route-level input normalization. */
export interface DiscoverJobsRequest {
  query: string;
  postedWithin: PostedWithin;
  sources: JobSourceId[];
  limitPerSource: number;
  remote: boolean;
  country?: string;
}

export interface DiscoverJobsResponse {
  jobs: NormalizedJob[];
  count: number;
  sources: SourceStatus[];
}

export interface CompanyJobsResponse {
  company: {
    name: string;
    domain: string | null;
    company_slug: string;
  };
  ats: {
    type: AtsType;
    slug: string;
    board_url: string;
  };
  jobs: NormalizedJob[];
  count: number;
  fetched_at: string;
}

export interface JobPostingAtsRef {
  type: AtsType;
  slug: string;
  job_id?: string;
}

export type JobPostingStatus = 'open' | 'closed' | 'unknown';
export type JobPostingMethod = 'ats-api' | 'json-ld' | 'scraper' | 'none';

export interface JobPostingResponse {
  status: JobPostingStatus;
  method: JobPostingMethod;
  ats?: JobPostingAtsRef;
  job: NormalizedJob | null;
  error: string | null;
}
