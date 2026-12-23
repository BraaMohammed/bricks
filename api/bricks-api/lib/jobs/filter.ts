import type { PostedWithin } from './types';
import type { QueryNode } from './query';
import { matchesQuery } from './query';
import { isWithinPostedWindow } from './date';

/** Fields searched by the local boolean query filter. */
export type SearchableJob = {
  title: string;
  company: string;
  description_html: string | null;
  snippet?: string | null;
  location_raw: string | null;
  workplace_type?: string | null;
  employment_type?: string | null;
};

/** Source of truth: every returned job must match the exact boolean query locally. */
export function jobMatchesQuery(job: SearchableJob, ast: QueryNode): boolean {
  const text = [
    job.title,
    job.company,
    job.description_html ?? job.snippet ?? '',
    job.location_raw ?? '',
    job.workplace_type ?? '',
    job.employment_type ?? '',
  ].join('\n');
  return matchesQuery(ast, text);
}

export function selectSourceJobs<T extends SearchableJob & { published_at: string | null }>(
  jobs: readonly T[],
  ctx: {
    ast: QueryNode;
    now: Date;
    request: { postedWithin: PostedWithin; limitPerSource: number };
  },
): T[] {
  return selectJobsForRequest(jobs, {
    ast: ctx.ast,
    postedWithin: ctx.request.postedWithin,
    now: ctx.now,
    limitPerSource: ctx.request.limitPerSource,
  });
}

export interface JobFilterParams {
  ast: QueryNode;
  postedWithin: PostedWithin;
  now: Date;
  limitPerSource: number;
}

/** Applies the local boolean query, the postedWithin window, and the source limit. */
export function selectJobsForRequest<T extends SearchableJob & { published_at: string | null }>(
  jobs: readonly T[],
  params: JobFilterParams,
): T[] {
  const selected: T[] = [];
  for (const job of jobs) {
    if (selected.length >= params.limitPerSource) break;
    if (!jobMatchesQuery(job, params.ast)) continue;
    if (!isWithinPostedWindow(job.published_at, params.postedWithin, params.now)) continue;
    selected.push(job);
  }
  return selected;
}
