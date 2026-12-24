import type { NormalizedJob } from '../types';
import type { JobSearchContext, JobSourceAdapter, JobSourceOutcome } from '../source';
import { asRecord, asString, fetchJsonOrThrow } from '../http';
import { toIsoDate } from '../date';
import { placeName } from '../location';
import { keywordTerms } from '../source';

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
  terms: keywordTerms(3),
  // The lookup takes countries and cities; it ignores or misreads region names.
  locate: (location) =>
    location.kind === 'region' ? 'keyword' : { filter: placeName(location) },
  missingConfig: () => null,
  async run(ctx: JobSearchContext): Promise<JobSourceOutcome> {
    // Each page holds at most 20 jobs; discover applies canonical query/date
    // filtering and the per-source limit after mapping, so page until the API
    // has no next token or the bounded page cap is reached without cutting rows.
    const maxPages = Math.min(
      5,
      Math.max(1, Math.ceil(ctx.request.limitPerSource / WORKABLE_MAX_RESULTS) + 2),
    );
    const mapped: NormalizedJob[] = [];
    let nextPageToken: string | undefined;

    for (let page = 0; page < maxPages; page += 1) {
      const url = new URL(WORKABLE_SEARCH_URL);
      url.searchParams.set('query', ctx.queries[0]);
      url.searchParams.set('limit', String(Math.min(ctx.request.limitPerSource, WORKABLE_MAX_RESULTS)));
      if (ctx.request.remote) {
        url.searchParams.set('workplace', 'remote');
      }
      if (ctx.locationFilters[0]) {
        url.searchParams.set('location', ctx.locationFilters[0]);
      }
      if (nextPageToken) {
        url.searchParams.set('pageToken', nextPageToken);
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

      for (const raw of rawJobs) {
        const item = asRecord(raw);
        if (!item) continue;
        const job = mapWorkableJob(item, ctx);
        if (job) mapped.push(job);
      }
      nextPageToken = asString(record?.nextPageToken) ?? undefined;
      if (!nextPageToken) break;
    }
    return { jobs: mapped };
  },
};
