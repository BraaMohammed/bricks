import type { NormalizedJob } from '../types';
import type { JobSearchContext, JobSourceAdapter, JobSourceOutcome } from '../source';
import { asRecord, asString, fetchJsonOrThrow } from '../http';
import { selectSourceJobs } from '../filter';
import { toIsoDate } from '../date';

const WORKABLE_SEARCH_URL = 'https://jobs.workable.com/api/v1/jobs';
/** Workable search API caps limit at 20 per request. */
export const WORKABLE_MAX_RESULTS = 20;

function composeWorkableLocation(raw: Record<string, unknown>): string | null {
  const location = asRecord(raw.location);
  if (!location) return null;
  const parts = [asString(location.city), asString(location.subregion), asString(location.countryName)].filter(
    (part): part is string => Boolean(part),
  );
  return parts.length > 0 ? parts.join(', ') : null;
}

function mapWorkableJob(raw: Record<string, unknown>, ctx: JobSearchContext): NormalizedJob | null {
  const url = asString(raw.url);
  const id = asString(raw.id);
  if (!url || !id) return null;
  const company = asRecord(raw.company);

  return {
    source: 'workable',
    source_id: id,
    company: asString(company?.title) ?? '',
    title: asString(raw.title) ?? '',
    url,
    apply_url: url,
    location_raw: composeWorkableLocation(raw),
    workplace_type: asString(raw.workplace),
    employment_type: asString(raw.employmentType),
    salary_min: null,
    salary_max: null,
    salary_currency: null,
    salary_period: null,
    published_at: toIsoDate(raw.created),
    description_html: asString(raw.description),
    fetched_at: ctx.now.toISOString(),
  };
}

export const workableSource: JobSourceAdapter = {
  id: 'workable',
  missingConfig: () => null,
  async run(ctx: JobSearchContext): Promise<JobSourceOutcome> {
    const url = new URL(WORKABLE_SEARCH_URL);
    url.searchParams.set('query', ctx.simplifiedQuery || 'jobs');
    url.searchParams.set('limit', String(Math.min(ctx.request.limitPerSource, WORKABLE_MAX_RESULTS)));
    if (ctx.request.remote) {
      url.searchParams.set('workplace', 'remote');
    }

    const payload = await fetchJsonOrThrow(
      ctx.fetchFn,
      url.toString(),
      { method: 'GET', headers: { Accept: 'application/json' }, signal: ctx.signal },
      'Workable search',
    );
    const record = asRecord(payload);
    const rawJobs = Array.isArray(record?.jobs) ? record.jobs : null;
    if (!rawJobs) {
      throw new Error('Workable search returned an unexpected payload');
    }

    const mapped: NormalizedJob[] = [];
    for (const raw of rawJobs) {
      const item = asRecord(raw);
      if (!item) continue;
      const job = mapWorkableJob(item, ctx);
      if (job) mapped.push(job);
    }
    return { jobs: selectSourceJobs(mapped, ctx) };
  },
};
