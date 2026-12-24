import type { NormalizedJob } from '../types';
import type { JobSearchContext, JobSourceAdapter, JobSourceOutcome } from '../source';
import { asNumber, asRecord, asString } from '../http';
import { toIsoDate } from '../date';
import { recallLanes } from '../query';
import { filterByName } from '../source';
import { APIFY_MISSING_CONFIG_MESSAGE, resolveApifyToken, runApifyActor } from './apify';

const WELLFOUND_ACTOR = 'tortuga~wellfound-jobs-scraper';

const WELLFOUND_ROLE_RULES: ReadonlyArray<{ role: string; pattern: RegExp }> = [
  { role: 'engineering-manager', pattern: /\bengineering[\s-]+manager\b/i },
  { role: 'product-manager', pattern: /\bproduct[\s-]+manager\b/i },
  { role: 'product-designer', pattern: /\bproduct[\s-]+designer\b|\bdesigner\b/i },
  { role: 'data-scientist', pattern: /\bdata[\s-]+scien(?:tist|ce)\b/i },
  {
    role: 'machine-learning-engineer',
    pattern: /\bmachine[\s-]+learning\b|\bml[\s-]+engineer\b|\bai[\s-]+(?:engineer|developer|agent)\b|\bllm\b|\bagentic\b/i,
  },
  {
    role: 'devops-engineer',
    pattern: /\bdevops\b|\bsre\b|\bsite[\s-]+reliability\b|\bplatform[\s-]+engineer\b|\binfrastructure\b/i,
  },
  {
    role: 'frontend-engineer',
    pattern: /\bfront[\s-]?end\b|\breact(?:\.js)?\b|\bnext\.?js\b|\bui[\s-]+engineer\b/i,
  },
  {
    role: 'backend-engineer',
    pattern: /\bback[\s-]?end\b|\bnode(?:\.js)?\b|\bapi[\s-]+engineer\b/i,
  },
  { role: 'full-stack-engineer', pattern: /\bfull[\s-]?stack\b/i },
  {
    role: 'software-engineer',
    pattern:
      /\bsoftware[\s-]+engineer\b|\bdeveloper\b|\bfounding[\s-]+engineer\b|\bweb[\s-]+engineer\b|\bswe\b/i,
  },
  {
    role: 'account-executive',
    pattern: /\baccount[\s-]+executive\b|\bsales\b|\bbusiness[\s-]+development\b|\bsdr\b|\bbdr\b/i,
  },
  { role: 'marketing-manager', pattern: /\bmarketing\b/i },
  { role: 'operations-manager', pattern: /\boperations\b|\brevops\b/i },
  { role: 'customer-support', pattern: /\bcustomer[\s-]+(?:support|service)\b|\bsupport\b/i },
];

/**
 * The Wellfound actor searches role pages (or URLs), not free-text queries.
 * Infer a reasonable Wellfound role slug from positive query terms only so
 * negated terms (for example `python -react`) do not select the wrong role;
 * unknown queries fall back to a slugified positive phrase.
 */
export function inferWellfoundRoles(positiveTerms: readonly string[]): string[] {
  const text = positiveTerms.join(' ');
  for (const rule of WELLFOUND_ROLE_RULES) {
    if (rule.pattern.test(text)) return [rule.role];
  }
  const fallback = positiveTerms
    .join('-')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return [fallback || 'software-engineer'];
}

function mapWellfoundItem(raw: Record<string, unknown>, ctx: JobSearchContext): NormalizedJob | null {
  const url = asString(raw.url);
  const jobId = asString(raw.jobId) ?? url;
  if (!url || !jobId) return null;
  const isRemote = raw.isRemote === true;
  return {
    source: 'wellfound',
    source_id: jobId,
    company: asString(raw.companyName) ?? '',
    title: asString(raw.title) ?? '',
    url,
    apply_url: asString(raw.applyUrl) ?? url,
    location_raw: asString(raw.location),
    workplace_type: isRemote ? 'remote' : asString(raw.remotePolicy),
    employment_type: asString(raw.employmentType),
    salary_min: asNumber(raw.salaryMin),
    salary_max: asNumber(raw.salaryMax),
    salary_currency: asString(raw.salaryCurrency),
    salary_period: asString(raw.salaryPeriod),
    published_at: toIsoDate(raw.postedAt),
    description_html:
      asString(raw.descriptionHtml) ??
      asString(raw.descriptionMarkdown) ??
      asString(raw.description),
    fetched_at: ctx.now.toISOString(),
  };
}

export const wellfoundSource: JobSourceAdapter = {
  id: 'wellfound',
  batchesTerms: true,
  batchesLocations: true,
  locate: filterByName,
  // The actor requires at least one role (or location/start URL) and its
  // title-keyword filter narrows recall too aggressively for boolean queries;
  // infer a role from each query lane and let local filtering be exact.
  terms: (ast) => {
    const lanes = recallLanes(ast).filter((lane) => lane.length > 0);
    const roles = (lanes.length > 0 ? lanes : [[]]).flatMap((lane) => inferWellfoundRoles(lane));
    return [...new Set(roles)];
  },
  missingConfig: (env) => (resolveApifyToken(env) ? null : APIFY_MISSING_CONFIG_MESSAGE),
  async run(ctx: JobSearchContext): Promise<JobSourceOutcome> {
    const input: Record<string, unknown> = {
      roles: ctx.queries,
      remoteOnly: ctx.request.remote,
      maxItems: ctx.request.limitPerSource,
      includeDetails: true,
      maxPagesPerSearch: 1,
      ...(ctx.locationFilters.length > 0 ? { locations: ctx.locationFilters } : {}),
    };
    const items = await runApifyActor(ctx, WELLFOUND_ACTOR, input, 'Wellfound jobs actor');
    const mapped: NormalizedJob[] = [];
    for (const raw of items) {
      const record = asRecord(raw);
      if (!record) continue;
      const job = mapWellfoundItem(record, ctx);
      if (job) mapped.push(job);
    }
    return { jobs: mapped };
  },
};
