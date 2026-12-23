import type { NormalizedJob } from '../types';
import type { JobSearchContext, JobSourceAdapter, JobSourceOutcome } from '../source';
import { asRecord, asString, errorMessage, fetchJsonOrThrow } from '../http';
import { selectSourceJobs } from '../filter';
import { nativeRecallQuery } from '../query';
import { postedWithinStartIso, toIsoDate } from '../date';
import { cleanAtsApplyUrl } from '../url';
import { resolveAtsDomainGroups, resolveAtsResultsPerGroup } from '../ats-domains';

const EXA_SEARCH_URL = 'https://api.exa.ai/search';

function humanizeSlug(slug: string): string {
  let decoded = slug;
  try {
    decoded = decodeURIComponent(slug);
  } catch {
    // keep raw slug when it is not valid percent-encoding
  }
  const cleaned = decoded.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned
    .split(' ')
    .map((word) => (word ? word[0].toUpperCase() + word.slice(1) : word))
    .join(' ');
}

/**
 * Fallback company name from an ATS URL: subdomain-as-company hosts
 * (Recruitee/Teamtailor/Personio/Workday/BambooHR) or first path segment for
 * path-as-company hosts (Greenhouse/Lever/Ashby/SmartRecruiters/Workable).
 */
export function deriveCompanyFromAtsUrl(rawUrl: string): string {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return '';
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const labels = host.split('.');

  if (
    host.endsWith('.recruitee.com') ||
    host.endsWith('.teamtailor.com') ||
    host.endsWith('.bamboohr.com') ||
    host.endsWith('.myworkdayjobs.com') ||
    host.endsWith('.jobs.personio.de') ||
    host.endsWith('.jobs.personio.com')
  ) {
    return humanizeSlug(labels[0] ?? '') || host;
  }

  if (
    host.endsWith('.greenhouse.io') ||
    host.endsWith('.lever.co') ||
    host.endsWith('.ashbyhq.com') ||
    host.endsWith('.smartrecruiters.com') ||
    host.endsWith('.workable.com')
  ) {
    const firstSegment = url.pathname.split('/').filter(Boolean)[0] ?? '';
    const skip = new Set(['view', 'jobs', 'job', 'apply', 'embed']);
    if (firstSegment && !skip.has(firstSegment.toLowerCase())) {
      return humanizeSlug(firstSegment) || host;
    }
  }

  return host;
}

function parseAtsTitleAndCompany(
  rawTitle: string | null,
  rawUrl: string,
): { title: string; company: string } {
  const titleText = rawTitle ?? '';
  const atMatch = /^(.+?)\s*@\s*(.+)$/.exec(titleText);
  if (atMatch) {
    const title = atMatch[1].trim();
    const company = atMatch[2].trim();
    if (title && company) return { title, company };
  }
  return { title: titleText, company: deriveCompanyFromAtsUrl(rawUrl) };
}

function joinHighlights(raw: Record<string, unknown>): string | null {
  const highlights = raw.highlights;
  if (Array.isArray(highlights)) {
    const parts = highlights
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter(Boolean);
    if (parts.length > 0) return parts.join(' ');
  } else if (typeof highlights === 'string' && highlights.trim()) {
    return highlights.trim();
  }
  return asString(raw.snippet);
}

function mapAtsResult(raw: Record<string, unknown>, now: Date): NormalizedJob | null {
  const url = asString(raw.url);
  if (!url) return null;
  const { title, company } = parseAtsTitleAndCompany(asString(raw.title), url);
  return {
    source: 'ats',
    source_id: asString(raw.id) ?? url,
    company,
    title,
    url,
    apply_url: cleanAtsApplyUrl(url),
    location_raw: null,
    workplace_type: null,
    employment_type: null,
    salary_min: null,
    salary_max: null,
    salary_currency: null,
    salary_period: null,
    published_at: toIsoDate(raw.publishedDate),
    description_html: null,
    snippet: joinHighlights(raw),
    fetched_at: now.toISOString(),
  };
}

export const atsSource: JobSourceAdapter = {
  id: 'ats',
  missingConfig: (env) => (asString(env.EXA_API_KEY) ? null : 'EXA_API_KEY is not configured'),
  async run(ctx: JobSearchContext): Promise<JobSourceOutcome> {
    const apiKey = asString(ctx.env.EXA_API_KEY);
    if (!apiKey) throw new Error('EXA_API_KEY is not configured');
    const groups = resolveAtsDomainGroups(ctx.env);
    const numResults = resolveAtsResultsPerGroup(ctx.env);
    const startPublishedDate = postedWithinStartIso(ctx.request.postedWithin, ctx.now);
    const query = [
      nativeRecallQuery(ctx.ast, 4) || 'jobs',
      ctx.request.remote ? 'remote' : null,
      ctx.request.country ?? null,
    ]
      .filter(Boolean)
      .join(' ');

    const settled = await Promise.allSettled(
      groups.map(async (group) => {
        const body: Record<string, unknown> = {
          query,
          numResults,
          includeDomains: group.domains,
          contents: { highlights: true },
        };
        if (startPublishedDate) body.startPublishedDate = startPublishedDate;
        const payload = await fetchJsonOrThrow(
          ctx.fetchFn,
          EXA_SEARCH_URL,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
            body: JSON.stringify(body),
            signal: ctx.signal,
          },
          `Exa ATS search (${group.name})`,
        );
        const record = asRecord(payload);
        const results = Array.isArray(record?.results) ? record.results : null;
        if (!results) {
          throw new Error(`Exa ATS search (${group.name}) returned an unexpected payload`);
        }
        return results
          .map((item) => {
            const mapped = asRecord(item);
            return mapped ? mapAtsResult(mapped, ctx.now) : null;
          })
          .filter((job): job is NormalizedJob => job !== null);
      }),
    );

    const mapped: NormalizedJob[] = [];
    const failures: string[] = [];
    let succeeded = 0;
    settled.forEach((result, index) => {
      if (result.status === 'fulfilled') {
        succeeded += 1;
        mapped.push(...result.value);
      } else {
        failures.push(`${groups[index].name}: ${errorMessage(result.reason)}`);
      }
    });

    if (succeeded === 0) {
      throw new Error(failures.join('; ') || 'Exa ATS search failed');
    }

    const jobs = selectSourceJobs(mapped, ctx);
    return failures.length > 0
      ? { jobs, warning: `Some ATS groups failed: ${failures.join('; ')}` }
      : { jobs };
  },
};
