import type { NormalizedJob } from '../types';
import type { JobSearchContext, JobSourceAdapter, JobSourceOutcome } from '../source';
import { asRecord, asString, fetchJsonOrThrow } from '../http';
import { toIsoDate } from '../date';
import { isWorldwide } from '../location';
import { keywordTerms } from '../source';

const HIMALAYAS_SEARCH_URL = 'https://himalayas.app/jobs/api/search';
/** Himalayas search API returns at most 20 jobs per request. */
export const HIMALAYAS_MAX_RESULTS = 20;

function mapHimalayasJob(raw: Record<string, unknown>, ctx: JobSearchContext): NormalizedJob | null {
  const guid = asString(raw.guid);
  const applicationLink = asString(raw.applicationLink);
  const url = guid ?? applicationLink;
  if (!url) return null;

  const restrictions = Array.isArray(raw.locationRestrictions)
    ? raw.locationRestrictions
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean)
    : [];

  return {
    source: 'himalayas',
    source_id: guid ?? applicationLink ?? url,
    company: asString(raw.companyName) ?? '',
    title: asString(raw.title) ?? '',
    url,
    apply_url: applicationLink ?? url,
    location_raw: restrictions.length > 0 ? restrictions.join(', ') : null,
    workplace_type: asString(raw.workplaceType) ?? null,
    employment_type: asString(raw.employmentType),
    salary_min: typeof raw.minSalary === 'number' && Number.isFinite(raw.minSalary) ? raw.minSalary : null,
    salary_max: typeof raw.maxSalary === 'number' && Number.isFinite(raw.maxSalary) ? raw.maxSalary : null,
    salary_currency: asString(raw.currency),
    salary_period: asString(raw.salaryPeriod),
    published_at: toIsoDate(raw.pubDate),
    description_html: asString(raw.description),
    fetched_at: ctx.now.toISOString(),
  };
}

export const himalayasSource: JobSourceAdapter = {
  id: 'himalayas',
  terms: keywordTerms(3),
  locate: (location) => {
    if (location.countryCode) return { filter: location.countryCode };
    // The search API answers 400 to anything else in `country`.
    return isWorldwide(location) ? { filter: 'worldwide' } : 'keyword';
  },
  missingConfig: () => null,
  async run(ctx: JobSearchContext): Promise<JobSourceOutcome> {
    const url = new URL(HIMALAYAS_SEARCH_URL);
    url.searchParams.set('q', ctx.queries[0]);
    url.searchParams.set('ai_training', 'hide');
    const [location] = ctx.locationFilters;
    if (location === 'worldwide') {
      url.searchParams.set('worldwide', 'true');
    } else if (location) {
      url.searchParams.set('country', location);
    }

    const payload = await fetchJsonOrThrow(
      ctx.fetchFn,
      url.toString(),
      { method: 'GET', headers: { Accept: 'application/json' }, signal: ctx.signal },
      'Himalayas search',
    );
    const record = asRecord(payload);
    const rawJobs = Array.isArray(record?.jobs) ? record.jobs : null;
    if (!rawJobs) {
      throw new Error('Himalayas search returned an unexpected payload');
    }

    const mapped: NormalizedJob[] = [];
    for (const raw of rawJobs.slice(0, HIMALAYAS_MAX_RESULTS)) {
      const item = asRecord(raw);
      if (!item) continue;
      const job = mapHimalayasJob(item, ctx);
      if (job) mapped.push(job);
    }
    return { jobs: mapped };
  },
};
