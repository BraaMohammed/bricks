import { exaSearchProvider } from '../../deep-research/search-providers/exa';
import type { SearchProviderResult } from '../../deep-research/search-providers/contract';
import type { NormalizedJob, PostedWithin } from '../types';
import type { JobSearchContext, JobSourceAdapter, JobSourceOutcome } from '../source';
import { asRecord, asString, errorMessage, type FetchLike } from '../http';
import { isWithinPostedWindow, postedWithinStartIso, toIsoDate } from '../date';
import { jobMatchesQuery } from '../filter';
import { parseHttpUrl, urlHostname } from '../url';

export const SOCIAL_EXA_MAX_WAIT_MS = 60_000;
export const SOCIAL_LIVENESS_TIMEOUT_MS = 8_000;
/** Upper bound on agent records accepted and candidate liveness checks per run. */
export const SOCIAL_MAX_RECORDS = 50;
export const SOCIAL_LIVENESS_CONCURRENCY = 4;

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
      maxItems: SOCIAL_MAX_RECORDS,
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
  const url = parseHttpUrl(trimmed);
  if (!url) return null;
  const host = urlHostname(trimmed);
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
  if (ctx.request.locations.length > 0) {
    lines.push(`Location: ${ctx.request.locations.join(' or ')}`);
  }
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

function mapSocialRecord(
  record: Record<string, unknown>,
  url: string,
  now: Date,
): NormalizedJob | null {
  const title = asString(record.role_title);
  if (!title) return null;
  return {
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
    fetched_at: now.toISOString(),
  };
}

interface SocialCandidate {
  url: string;
  job: NormalizedJob;
}

/**
 * Dedupes and prefilters agent records before any liveness HTTP request:
 * schema/record cap and limitPerSource bound the fan-out, while date/query
 * prefilters avoid checking posts that local selection would drop.
 */
function collectSocialCandidates(
  records: readonly unknown[],
  ctx: JobSearchContext,
): SocialCandidate[] {
  const candidates: SocialCandidate[] = [];
  const seen = new Set<string>();
  const maxRecords = Math.min(records.length, SOCIAL_MAX_RECORDS);
  const maxCandidates = Math.min(
    Math.max(1, Math.floor(ctx.request.limitPerSource)),
    SOCIAL_MAX_RECORDS,
  );

  for (let index = 0; index < maxRecords && candidates.length < maxCandidates; index += 1) {
    const record = asRecord(records[index]);
    if (!record) continue;
    const url = normalizeLinkedInPostUrl(asString(record.source_url));
    if (!url || seen.has(url)) continue;
    const job = mapSocialRecord(record, url, ctx.now);
    if (!job) continue;
    if (!isWithinPostedWindow(job.published_at, ctx.request.postedWithin, ctx.now)) continue;
    if (!jobMatchesQuery(job, ctx.ast)) continue;
    seen.add(url);
    candidates.push({ url, job });
  }
  return candidates;
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, Math.floor(concurrency)), items.length);
  const workers = Array.from({ length: workerCount }, async () => {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= items.length) return;
      results[index] = await mapper(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

export const socialSource: JobSourceAdapter = {
  id: 'social',
  batchesLocations: true,
  locate: () => 'keyword',
  missingConfig: (env) => (asString(env.EXA_API_KEY) ? null : 'EXA_API_KEY is not configured'),
  async run(ctx: JobSearchContext): Promise<JobSourceOutcome> {
    if (!asString(ctx.env.EXA_API_KEY)) throw new Error('EXA_API_KEY is not configured');

    let result: SearchProviderResult;
    try {
      result = await exaSearchProvider.runSearch({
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

    const candidates = collectSocialCandidates(result.records ?? [], ctx);
    const checked = await mapWithConcurrency(
      candidates,
      SOCIAL_LIVENESS_CONCURRENCY,
      async (candidate) => ({
        ...candidate,
        live: await checkLinkedInPostLive(ctx.fetchFn, candidate.url, ctx.signal),
      }),
    );
    const mapped: NormalizedJob[] = [];
    for (const candidate of checked) {
      if (candidate.live) mapped.push(candidate.job);
    }
    return { jobs: mapped };
  },
};
