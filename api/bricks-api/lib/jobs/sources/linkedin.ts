import type { NormalizedJob, PostedWithin } from '../types';
import type { JobSearchContext, JobSourceAdapter, JobSourceOutcome } from '../source';
import { asNumber, asRecord, asString } from '../http';
import { toIsoDate } from '../date';
import { placeName } from '../location';
import { APIFY_MISSING_CONFIG_MESSAGE, resolveApifyToken, runApifyActor } from './apify';

const LINKEDIN_ACTOR = 'crabwalker~linkedin-jobs-scraper';

/** Actor accepts anyTime | past24Hours | pastWeek | pastMonth. */
export const LINKEDIN_DATE_POSTED: Record<PostedWithin, string> = {
  '24h': 'past24Hours',
  '3d': 'pastWeek',
  '7d': 'pastWeek',
  '2w': 'pastMonth',
  '1m': 'pastMonth',
  any: 'anyTime',
};

function extractLinkedInSalary(value: unknown): {
  min: number | null;
  max: number | null;
  currency: string | null;
} {
  const record = asRecord(value);
  if (!record) return { min: null, max: null, currency: null };
  return {
    min: asNumber(record.min ?? record.minimum ?? record.from),
    max: asNumber(record.max ?? record.maximum ?? record.to),
    currency: asString(record.currency),
  };
}

function mapLinkedInItem(raw: Record<string, unknown>, ctx: JobSearchContext): NormalizedJob | null {
  const url = asString(raw.url);
  const id = asString(raw.id) ?? url;
  if (!url || !id) return null;
  const salary = extractLinkedInSalary(raw.salary);
  return {
    source: 'linkedin',
    source_id: id,
    company: asString(raw.company) ?? '',
    title: asString(raw.title) ?? '',
    url,
    apply_url: asString(raw.applyUrl) ?? url,
    location_raw: asString(raw.location),
    workplace_type: asString(raw.workplaceType),
    employment_type: asString(raw.employmentType),
    salary_min: salary.min,
    salary_max: salary.max,
    salary_currency: asString(raw.currency) ?? salary.currency,
    salary_period: null,
    published_at:
      toIsoDate(raw.publishedAt) ?? toIsoDate(raw.datePosted) ?? toIsoDate(raw.postedAt),
    description_html: asString(raw.descriptionHtml) ?? asString(raw.description),
    fetched_at: ctx.now.toISOString(),
  };
}

export const linkedinSource: JobSourceAdapter = {
  id: 'linkedin',
  recallWords: 3,
  locate: (location) => ({ filter: placeName(location) }),
  billsPerJob: true,
  missingConfig: (env) => (resolveApifyToken(env) ? null : APIFY_MISSING_CONFIG_MESSAGE),
  async run(ctx: JobSearchContext): Promise<JobSourceOutcome> {
    const input: Record<string, unknown> = {
      keywords: ctx.recallQuery,
      location: ctx.locations[0] ?? '',
      maxItems: ctx.request.limitPerSource,
      includeDescription: true,
      datePosted: LINKEDIN_DATE_POSTED[ctx.request.postedWithin],
    };
    if (ctx.request.remote) {
      input.workplaceType = ['remote'];
    }

    const items = await runApifyActor(ctx, LINKEDIN_ACTOR, input, 'LinkedIn jobs actor');
    const mapped: NormalizedJob[] = [];
    for (const raw of items) {
      const record = asRecord(raw);
      if (!record) continue;
      const job = mapLinkedInItem(record, ctx);
      if (job) mapped.push(job);
    }
    return { jobs: mapped };
  },
};
