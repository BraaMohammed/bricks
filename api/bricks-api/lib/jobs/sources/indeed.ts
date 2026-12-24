import type { NormalizedJob, PostedWithin } from '../types';
import type { JobSearchContext, JobSourceAdapter, JobSourceOutcome } from '../source';
import { asNumber, asRecord, asString } from '../http';
import { toIsoDate } from '../date';
import { keywordTerms } from '../source';
import { APIFY_MISSING_CONFIG_MESSAGE, resolveApifyToken, runApifyActor } from './apify';

const INDEED_ACTOR = 'valig~indeed-jobs-scraper';

/** Actor `country` enum supported by valig/indeed-jobs-scraper. */
const INDEED_COUNTRIES = new Set([
  'ar', 'au', 'at', 'bh', 'be', 'br', 'ca', 'cl', 'cn', 'co', 'cr', 'cz', 'dk', 'ec', 'eg',
  'fi', 'fr', 'de', 'gr', 'hk', 'hu', 'in', 'id', 'ie', 'il', 'it', 'jp', 'kw', 'lu', 'my',
  'mx', 'ma', 'nl', 'nz', 'ng', 'no', 'om', 'pk', 'pa', 'pe', 'ph', 'pl', 'pt', 'qa', 'ro',
  'sa', 'sg', 'za', 'kr', 'es', 'se', 'ch', 'tw', 'th', 'tr', 'ua', 'ae', 'uk', 'us', 'uy',
  've', 'vn',
]);

/** Actor datePosted enum: "", "1", "3", "7", "14" (days). 1m has no native value. */
export const INDEED_DATE_POSTED: Partial<Record<PostedWithin, string>> = {
  '24h': '1',
  '3d': '3',
  '7d': '7',
  '2w': '14',
};

/** The actor requires a country. */
const INDEED_DEFAULT_COUNTRY = 'us';

function composeIndeedLocation(raw: Record<string, unknown>): string | null {
  const location = raw.location;
  if (typeof location === 'string') return asString(location);
  const record = asRecord(location);
  if (!record) return null;
  const parts = [asString(record.city), asString(record.admin1Code), asString(record.countryName)].filter(
    (part): part is string => Boolean(part),
  );
  return parts.length > 0 ? parts.join(', ') : null;
}

function mapIndeedItem(raw: Record<string, unknown>, ctx: JobSearchContext): NormalizedJob | null {
  const url = asString(raw.url);
  const key = asString(raw.key) ?? url;
  if (!url || !key) return null;

  const locationText = composeIndeedLocation(raw);
  const attributes = asRecord(raw.attributes);
  const remoteFlag = asString(attributes?.DSQF7) ?? '';
  const isRemote = /remote/i.test(remoteFlag) || /remote/i.test(locationText ?? '');

  const employer = asRecord(raw.employer);
  const baseSalary = asRecord(raw.baseSalary);
  const description = raw.description;
  const descriptionRecord = asRecord(description);
  const descriptionHtml =
    asString(descriptionRecord?.html) ??
    asString(descriptionRecord?.text) ??
    asString(description);

  return {
    source: 'indeed',
    source_id: key,
    company: asString(employer?.name) ?? '',
    title: asString(raw.title) ?? '',
    url,
    apply_url: asString(raw.jobUrl) ?? url,
    location_raw: locationText,
    workplace_type: isRemote ? 'remote' : null,
    employment_type: null,
    salary_min: asNumber(baseSalary?.min),
    salary_max: asNumber(baseSalary?.max),
    salary_currency: asString(baseSalary?.currencyCode),
    salary_period: asString(baseSalary?.unitOfWork)?.toLowerCase() ?? null,
    published_at: toIsoDate(raw.datePublished) ?? toIsoDate(raw.dateOnIndeed),
    description_html: descriptionHtml,
    fetched_at: ctx.now.toISOString(),
  };
}

export const indeedSource: JobSourceAdapter = {
  id: 'indeed',
  terms: keywordTerms(3),
  billsPerJob: true,
  defaultLocation: INDEED_DEFAULT_COUNTRY,
  locate: ({ countryCode }) => {
    const code = countryCode === 'GB' ? 'uk' : countryCode?.toLowerCase();
    return code && INDEED_COUNTRIES.has(code) ? { filter: code } : null;
  },
  missingConfig: (env) => (resolveApifyToken(env) ? null : APIFY_MISSING_CONFIG_MESSAGE),
  async run(ctx: JobSearchContext): Promise<JobSourceOutcome> {
    const input: Record<string, unknown> = {
      country: ctx.locationFilters[0] ?? INDEED_DEFAULT_COUNTRY,
      title: ctx.queries[0],
      location: ctx.request.remote ? 'remote' : '',
      limit: ctx.request.limitPerSource,
    };
    const datePosted = INDEED_DATE_POSTED[ctx.request.postedWithin];
    if (datePosted) input.datePosted = datePosted;

    const items = await runApifyActor(ctx, INDEED_ACTOR, input, 'Indeed jobs actor');
    const mapped: NormalizedJob[] = [];
    for (const raw of items) {
      const record = asRecord(raw);
      if (!record) continue;
      const job = mapIndeedItem(record, ctx);
      if (job) mapped.push(job);
    }
    return { jobs: mapped };
  },
};
