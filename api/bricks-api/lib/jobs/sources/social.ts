import { exaSearchProvider } from '../../deep-research/search-providers/exa';
import type {
  SearchProviderResult,
  SearchProviderRunParams,
} from '../../deep-research/search-providers/contract';
import type { NormalizedJob, PostedWithin } from '../types';
import type { JobSearchContext, JobSourceAdapter, JobSourceOutcome } from '../source';
import { asRecord, asString, errorMessage, type FetchLike } from '../http';
import { selectSourceJobs } from '../filter';
import { postedWithinStartIso, toIsoDate } from '../date';

export const SOCIAL_EXA_MAX_WAIT_MS = 60_000;
export const SOCIAL_LIVENESS_TIMEOUT_MS = 8_000;

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const POSTED_WITHIN_PROMPT: Record<PostedWithin, string> = {
  '24h': 'last 24 hours',
  '3d': 'last 3 days',
  '7d': 'last 7 days',
  '2w': 'last 2 weeks',
  '1m': 'last month',
  any: 'any time',
};

export const SOCIAL_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    records: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          source_url: { type: 'string' },
          company: { type: 'string' },
          role_title: { type: 'string' },
          location: { type: 'string' },
          posted_date: { type: 'string' },
          evidence_snippet: { type: 'string' },
        },
        required: ['source_url', 'company', 'role_title', 'evidence_snippet'],
      },
    },
  },
  required: ['records'],
};

/**
 * OWNS validation for social posts: accepts only LinkedIn /posts/ URLs and
 * normalizes them (https + www.linkedin.com, tracking query/hash removed).
 */
export function normalizeLinkedInPostUrl(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host !== 'linkedin.com' && !host.endsWith('.linkedin.com')) return null;
  if (!/^\/posts\/[^/]+/.test(url.pathname)) return null;
  url.protocol = 'https:';
  url.hostname = 'www.linkedin.com';
  url.search = '';
  url.hash = '';
  url.pathname = url.pathname.replace(/\/+$/, '');
  return url.toString();
}

/**
 * Liveness status policy: 2xx/3xx are live, 401/403 are kept (post exists behind
 * an auth wall), 404/410 and other failures are treated as dead.
 */
export function isLivePostStatus(status: number): boolean {
  return (status >= 200 && status < 400) || status === 401 || status === 403;
}

export async function checkLinkedInPostLive(
  fetchFn: FetchLike,
  url: string,
  parentSignal: AbortSignal,
  timeoutMs: number = SOCIAL_LIVENESS_TIMEOUT_MS,
): Promise<boolean> {
  if (parentSignal.aborted) return false;
  const controller = new AbortController();
  const onParentAbort = (): void => controller.abort(parentSignal.reason);
  parentSignal.addEventListener('abort', onParentAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(url, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: controller.signal,
    });
    const body = response.body;
    if (body && typeof body.cancel === 'function') {
      await body.cancel().catch(() => {});
    }
    return isLivePostStatus(response.status);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    parentSignal.removeEventListener('abort', onParentAbort);
  }
}

export function buildSocialPrompt(ctx: JobSearchContext): string {
  const startIso = postedWithinStartIso(ctx.request.postedWithin, ctx.now);
  const windowLabel = POSTED_WITHIN_PROMPT[ctx.request.postedWithin];
  const windowLine = startIso ? `${windowLabel} (since ${startIso})` : windowLabel;
  const focus = ctx.simplifiedQuery || ctx.positiveTerms.join(' ');
  const lines = [
    'Find individual job postings that were shared as public LinkedIn posts (linkedin.com/posts/ URLs) for this search:',
    '',
    `Search query: "${ctx.request.query}" (focus terms: ${focus || 'none'})`,
    `Posted within: ${windowLine}`,
    `Remote only: ${ctx.request.remote ? 'yes' : 'no'}`,
  ];
  if (ctx.request.country) lines.push(`Country: ${ctx.request.country}`);
  lines.push(
    '',
    'Rules:',
    '- source_url must be a LinkedIn post URL on linkedin.com/posts/ (for example https://www.linkedin.com/posts/...). Only include LinkedIn /posts/ URLs.',
    '- Reject X/Twitter posts, mirrors or clones, job-board/aggregator links (LinkedIn /jobs/, Indeed, Wellfound, Greenhouse, etc.), and company career pages.',
    '- Include only posts that clearly refer to a specific open role at a named company.',
    '- posted_date must be an ISO date (YYYY-MM-DD) or ISO timestamp when known; omit or leave empty when unknown.',
    '- evidence_snippet is a short quote from the post showing the role, company, and date.',
  );
  return lines.join('\n');
}

export const socialSource: JobSourceAdapter = {
  id: 'social',
  missingConfig: (env) => (asString(env.EXA_API_KEY) ? null : 'EXA_API_KEY is not configured'),
  async run(ctx: JobSearchContext): Promise<JobSourceOutcome> {
    if (!asString(ctx.env.EXA_API_KEY)) throw new Error('EXA_API_KEY is not configured');
    const runExaSearch =
      ctx.exaSearch ??
      ((params: SearchProviderRunParams) => exaSearchProvider.runSearch(params));

    let result: SearchProviderResult;
    try {
      result = await runExaSearch({
        prompt: buildSocialPrompt(ctx),
        schema: SOCIAL_OUTPUT_SCHEMA,
        level: 'minimal',
        maxWaitMs: SOCIAL_EXA_MAX_WAIT_MS,
        signal: ctx.signal,
        onEvent: () => {},
      });
    } catch (error) {
      throw new Error(`Exa Agent social search failed: ${errorMessage(error)}`);
    }

    const records = result.records ?? [];
    const candidates: Array<{ url: string; record: Record<string, unknown> }> = [];
    const seen = new Set<string>();
    for (const rawRecord of records) {
      const record = asRecord(rawRecord);
      if (!record) continue;
      const url = normalizeLinkedInPostUrl(asString(record.source_url));
      if (!url || seen.has(url)) continue;
      seen.add(url);
      candidates.push({ url, record });
    }

    const checked = await Promise.all(
      candidates.map(async (candidate) => ({
        ...candidate,
        live: await checkLinkedInPostLive(ctx.fetchFn, candidate.url, ctx.signal),
      })),
    );

    const mapped: NormalizedJob[] = [];
    for (const { url, record, live } of checked) {
      if (!live) continue;
      const title = asString(record.role_title);
      if (!title) continue;
      mapped.push({
        source: 'social',
        source_id: url,
        company: asString(record.company) ?? '',
        title,
        url,
        apply_url: url,
        location_raw: asString(record.location),
        workplace_type: null,
        employment_type: null,
        salary_min: null,
        salary_max: null,
        salary_currency: null,
        salary_period: null,
        published_at: toIsoDate(record.posted_date),
        description_html: null,
        snippet: asString(record.evidence_snippet),
        fetched_at: ctx.now.toISOString(),
      });
    }
    return { jobs: selectSourceJobs(mapped, ctx) };
  },
};
