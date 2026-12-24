import type { NormalizedJob, PostedWithin } from '../types';
import type { JobSearchContext, JobSourceAdapter, JobSourceOutcome } from '../source';
import { asNumber, asRecord, asString } from '../http';
import { toIsoDate } from '../date';
import { placeName } from '../location';
import { APIFY_MISSING_CONFIG_MESSAGE, resolveApifyToken, runApifyActor } from './apify';

const YC_ACTOR = 'hyperbach~workatastartup-jobs-scraper';

/** Actor accepts 24h | 7d | 2w | 1m | any; 3d maps to the closest native window. */
export const YC_POSTED_WITHIN: Record<PostedWithin, string> = {
  '24h': '24h',
  '3d': '7d',
  '7d': '7d',
  '2w': '2w',
  '1m': '1m',
  any: 'any',
};

function mapYcWorkplaceType(raw: Record<string, unknown>): string | null {
  const arrangement = asString(raw.work_arrangement);
  if (arrangement) return arrangement;
  if (typeof raw.remote === 'boolean') return raw.remote ? 'remote' : 'onsite';
  return null;
}

function mapYcItem(raw: Record<string, unknown>, ctx: JobSearchContext): NormalizedJob | null {
  const url = asString(raw.url);
  const id = asString(raw.id) ?? url;
  if (!url || !id) return null;
  return {
    source: 'yc',
    source_id: id,
    company: asString(raw.company) ?? '',
    title: asString(raw.title) ?? '',
    url,
    apply_url: asString(raw.apply_url) ?? url,
    location_raw: asString(raw.location),
    workplace_type: mapYcWorkplaceType(raw),
    employment_type: asString(raw.employment_type),
    salary_min: asNumber(raw.salary_min),
    salary_max: asNumber(raw.salary_max),
    salary_currency: asString(raw.salary_currency),
    salary_period: asString(raw.salary_period),
    published_at: toIsoDate(raw.posted_at_approx) ?? toIsoDate(raw.posted_at),
    description_html: asString(raw.description_html) ?? asString(raw.description),
    fetched_at: ctx.now.toISOString(),
  };
}

export const ycSource: JobSourceAdapter = {
  id: 'yc',
  recallWords: 3,
  batchesLocations: true,
  locate: (location) => ({ filter: placeName(location) }),
  billsPerJob: true,
  missingConfig: (env) => (resolveApifyToken(env) ? null : APIFY_MISSING_CONFIG_MESSAGE),
  async run(ctx: JobSearchContext): Promise<JobSourceOutcome> {
    const input: Record<string, unknown> = {
      queries: [ctx.recallQuery],
      locationTypes: ctx.request.remote ? ['remote'] : [],
      postedWithin: YC_POSTED_WITHIN[ctx.request.postedWithin],
      maxItems: ctx.request.limitPerSource,
      ...(ctx.locations.length > 0 ? { locations: ctx.locations } : {}),
    };
    const items = await runApifyActor(ctx, YC_ACTOR, input, 'YC jobs actor');
    const mapped: NormalizedJob[] = [];
    for (const raw of items) {
      const record = asRecord(raw);
      if (!record || record.record_type !== 'job') continue;
      const job = mapYcItem(record, ctx);
      if (job) mapped.push(job);
    }
    return { jobs: mapped };
  },
};
