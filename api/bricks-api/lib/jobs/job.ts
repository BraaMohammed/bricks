import type { JobPostingAtsRef, JobPostingResponse, NormalizedJob } from './types';
import {
  asRecord,
  asString,
  errorMessage,
  fetchJsonSafe,
  redactJobErrorText,
  resolveNow,
  type FetchLike,
} from './http';
import { jsonResponse, parseJsonBody } from '../provider-tools/http';
import {
  fetchAtsBoard,
  greenhouseJobApiUrl,
  leverJobApiUrl,
  parseAtsUrl,
  type ParsedAtsUrl,
} from './ats-api';
import { extractAtsBoardName, mapAtsJob } from './ats-map';
import { deriveCompanyFromAtsUrl } from './sources/ats';
import { findJsonLdJobPosting, mapJsonLdJobPosting } from './json-ld';
import {
  FETCH_PAGE_MAX_CONTENT_LENGTH,
  defaultDnsLookup,
  plainFetchHtml,
  validatePublicUrl,
  type DnsLookupFn,
} from './public-url';
import { getSelfBaseUrl } from '../selfUrl';
import { urlHostname } from './url';

type Env = Record<string, string | undefined>;

const DEFAULT_ATS_TIMEOUT_MS = 15_000;
const DEFAULT_SCRAPER_TIMEOUT_MS = 50_000;
const SCRAPER_WARNING =
  'Page fetched via public scraper; structured job metadata could not be verified';

export interface JobPostingDeps {
  /** Injected fetch boundary (defaults to globalThis.fetch at call time). */
  fetchFn?: FetchLike;
  /** Injected environment (defaults to process.env). */
  env?: Env;
  /** Fixed date or clock injection for deterministic tests. */
  now?: Date | (() => Date);
  /** Injected DNS resolver (defaults to node:dns/promises lookup). */
  dnsLookup?: DnsLookupFn;
  /** Base URL used to call the existing /api/fetch-page route. */
  selfBaseUrl?: string;
  /** Timeout for ATS API calls. */
  atsTimeoutMs?: number;
  /** Timeout for the plain public page fetch. */
  pageTimeoutMs?: number;
  /** Timeout for the /api/fetch-page scraper call. */
  scraperTimeoutMs?: number;
  /** Maximum redirect hops followed by the plain fetch. */
  maxRedirects?: number;
  /** Maximum page response size in bytes. */
  maxPageBytes?: number;
}

interface RuntimeContext {
  fetchFn: FetchLike;
  env: Env;
  now: Date;
  dnsLookup: DnsLookupFn;
  selfBaseUrl: string;
  atsTimeoutMs: number;
  pageTimeoutMs?: number;
  scraperTimeoutMs: number;
  maxRedirects?: number;
  maxPageBytes?: number;
}

function buildRuntimeContext(deps: JobPostingDeps): RuntimeContext {
  return {
    fetchFn: deps.fetchFn ?? ((input, init) => globalThis.fetch(input, init)),
    env: deps.env ?? process.env,
    now: resolveNow(deps.now),
    dnsLookup: deps.dnsLookup ?? defaultDnsLookup,
    selfBaseUrl: deps.selfBaseUrl ?? getSelfBaseUrl(),
    atsTimeoutMs: deps.atsTimeoutMs ?? DEFAULT_ATS_TIMEOUT_MS,
    ...(deps.pageTimeoutMs !== undefined ? { pageTimeoutMs: deps.pageTimeoutMs } : {}),
    scraperTimeoutMs: deps.scraperTimeoutMs ?? DEFAULT_SCRAPER_TIMEOUT_MS,
    ...(deps.maxRedirects !== undefined ? { maxRedirects: deps.maxRedirects } : {}),
    ...(deps.maxPageBytes !== undefined ? { maxPageBytes: deps.maxPageBytes } : {}),
  };
}

function idString(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function companyForAtsUrl(inputUrl: string, slug: string): string {
  return deriveCompanyFromAtsUrl(inputUrl) || slug;
}

function notFoundMessage(status: number | null): string {
  return `Posting not found (HTTP ${status ?? 404})`;
}

type AtsAttempt =
  | { kind: 'open'; job: NormalizedJob; ats: JobPostingAtsRef }
  | { kind: 'closed'; ats: JobPostingAtsRef; error: string }
  | { kind: 'fallthrough' };

function pickGreenhouseRaw(data: unknown): Record<string, unknown> | null {
  const record = asRecord(data);
  if (!record) return null;
  return asRecord(record.job) ?? record;
}

function pickLeverRaw(data: unknown, jobId: string): Record<string, unknown> | null {
  if (Array.isArray(data)) {
    for (const item of data) {
      const record = asRecord(item);
      if (record && idString(record.id) === jobId) return record;
    }
    return null;
  }
  const record = asRecord(data);
  if (!record) return null;
  const candidate = asRecord(record.posting) ?? asRecord(record.job) ?? record;
  const id = idString(candidate.id);
  if (id && id !== jobId) return null;
  return candidate;
}

async function attemptGreenhouse(
  slug: string,
  jobId: string,
  inputUrl: string,
  ctx: RuntimeContext,
): Promise<AtsAttempt> {
  const ats: JobPostingAtsRef = { type: 'greenhouse', slug, job_id: jobId };
  const result = await fetchJsonSafe(
    ctx.fetchFn,
    greenhouseJobApiUrl(slug, jobId),
    { method: 'GET', headers: { Accept: 'application/json' } },
    'Greenhouse job',
    { timeoutMs: ctx.atsTimeoutMs },
  );
  if (!result.ok) {
    if (result.notFound) return { kind: 'closed', ats, error: notFoundMessage(result.status) };
    return { kind: 'fallthrough' };
  }
  const raw = pickGreenhouseRaw(result.data);
  if (!raw) return { kind: 'fallthrough' };
  const job = mapAtsJob('greenhouse', raw, {
    company: companyForAtsUrl(inputUrl, slug),
    now: ctx.now,
  });
  if (!job) return { kind: 'fallthrough' };
  job.url = inputUrl;
  return { kind: 'open', job, ats };
}

async function attemptLever(
  parsed: ParsedAtsUrl & { slug: string },
  jobId: string,
  inputUrl: string,
  ctx: RuntimeContext,
): Promise<AtsAttempt> {
  const ats: JobPostingAtsRef = { type: 'lever', slug: parsed.slug, job_id: jobId };
  const primaryHost = parsed.eu ? 'api.eu.lever.co' : 'api.lever.co';
  const init: RequestInit = { method: 'GET', headers: { Accept: 'application/json' } };
  const detail = await fetchJsonSafe(
    ctx.fetchFn,
    leverJobApiUrl(primaryHost, parsed.slug, jobId),
    init,
    'Lever job',
    { timeoutMs: ctx.atsTimeoutMs },
  );
  if (detail.ok) {
    const raw = pickLeverRaw(detail.data, jobId);
    if (!raw) return { kind: 'fallthrough' };
    const job = mapAtsJob('lever', raw, {
      company: companyForAtsUrl(inputUrl, parsed.slug),
      now: ctx.now,
    });
    if (!job) return { kind: 'fallthrough' };
    job.url = inputUrl;
    return { kind: 'open', job, ats };
  }
  if (!detail.notFound) return { kind: 'fallthrough' };
  if (detail.status === 410) return { kind: 'closed', ats, error: notFoundMessage(410) };

  const board = await fetchAtsBoard('lever', parsed.slug, {
    fetchFn: ctx.fetchFn,
    timeoutMs: ctx.atsTimeoutMs,
    eu: parsed.eu === true,
  });
  if (!board.ok) {
    if (board.notFound) {
      return {
        kind: 'closed',
        ats,
        error: notFoundMessage(board.status ?? detail.status),
      };
    }
    return { kind: 'fallthrough' };
  }
  const raw = pickLeverRaw(board.payload, jobId);
  if (!raw) return { kind: 'closed', ats, error: 'Posting not found on Lever board' };
  const job = mapAtsJob('lever', raw, {
    company: companyForAtsUrl(inputUrl, parsed.slug),
    now: ctx.now,
  });
  if (!job) return { kind: 'fallthrough' };
  job.url = inputUrl;
  return { kind: 'open', job, ats };
}

async function attemptAshby(
  slug: string,
  jobId: string,
  inputUrl: string,
  ctx: RuntimeContext,
): Promise<AtsAttempt> {
  const ats: JobPostingAtsRef = { type: 'ashby', slug, job_id: jobId };
  const board = await fetchAtsBoard('ashby', slug, {
    fetchFn: ctx.fetchFn,
    timeoutMs: ctx.atsTimeoutMs,
  });
  if (!board.ok) {
    if (board.notFound) return { kind: 'closed', ats, error: notFoundMessage(board.status) };
    return { kind: 'fallthrough' };
  }
  const record = asRecord(board.payload);
  const jobs = record && Array.isArray(record.jobs) ? record.jobs : [];
  let raw: Record<string, unknown> | null = null;
  for (const item of jobs) {
    const candidate = asRecord(item);
    if (candidate && idString(candidate.id) === jobId) {
      raw = candidate;
      break;
    }
  }
  if (!raw) return { kind: 'closed', ats, error: 'Posting not found on Ashby board' };
  const job = mapAtsJob('ashby', raw, {
    company: companyForAtsUrl(inputUrl, slug),
    now: ctx.now,
  });
  if (!job) return { kind: 'fallthrough' };
  job.url = inputUrl;
  return { kind: 'open', job, ats };
}

async function attemptWorkable(
  slug: string,
  jobId: string,
  inputUrl: string,
  ctx: RuntimeContext,
): Promise<AtsAttempt> {
  const ats: JobPostingAtsRef = { type: 'workable', slug, job_id: jobId };
  const board = await fetchAtsBoard('workable', slug, {
    fetchFn: ctx.fetchFn,
    timeoutMs: ctx.atsTimeoutMs,
  });
  if (!board.ok) {
    if (board.notFound) return { kind: 'closed', ats, error: notFoundMessage(board.status) };
    return { kind: 'fallthrough' };
  }
  const record = asRecord(board.payload);
  const jobs = record && Array.isArray(record.jobs) ? record.jobs : [];
  let raw: Record<string, unknown> | null = null;
  for (const item of jobs) {
    const candidate = asRecord(item);
    if (
      candidate &&
      (idString(candidate.shortcode) === jobId || idString(candidate.id) === jobId)
    ) {
      raw = candidate;
      break;
    }
  }
  if (!raw) return { kind: 'closed', ats, error: 'Posting not found on Workable board' };
  const company =
    extractAtsBoardName('workable', board.payload) ?? companyForAtsUrl(inputUrl, slug);
  const job = mapAtsJob('workable', raw, { company, now: ctx.now });
  if (!job) return { kind: 'fallthrough' };
  job.url = inputUrl;
  return { kind: 'open', job, ats };
}

async function attemptAtsPosting(
  parsed: ParsedAtsUrl & { slug: string; jobId: string },
  inputUrl: string,
  ctx: RuntimeContext,
): Promise<AtsAttempt> {
  switch (parsed.type) {
    case 'greenhouse':
      return attemptGreenhouse(parsed.slug, parsed.jobId, inputUrl, ctx);
    case 'lever':
      return attemptLever(parsed, parsed.jobId, inputUrl, ctx);
    case 'ashby':
      return attemptAshby(parsed.slug, parsed.jobId, inputUrl, ctx);
    case 'workable':
      return attemptWorkable(parsed.slug, parsed.jobId, inputUrl, ctx);
  }
}

interface ScraperOutcome {
  ok: boolean;
  content?: string;
  title?: string;
  error?: string;
}

async function fetchViaScraper(
  fetchFn: FetchLike,
  selfBaseUrl: string,
  url: string,
  timeoutMs: number,
): Promise<ScraperOutcome> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('Scraper timed out'));
  }, timeoutMs);
  try {
    const response = await fetchFn(`${selfBaseUrl.replace(/\/+$/, '')}/api/fetch-page`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      // Request the full allowed content so scraped descriptions are not cut at
      // fetch-page's generic 8k default.
      body: JSON.stringify({ url, maxContentLength: FETCH_PAGE_MAX_CONTENT_LENGTH }),
      signal: controller.signal,
    });
    const text = await response.text().catch(() => '');
    let parsed: unknown = null;
    try {
      parsed = text.trim() ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    const record = asRecord(parsed);
    const errorText = asString(record?.error);
    if (!response.ok) {
      return { ok: false, error: errorText ?? `Scraper HTTP ${response.status}` };
    }
    if (!record) {
      return { ok: false, error: errorText ?? 'Scraper returned an invalid JSON response' };
    }
    const content = typeof record.content === 'string' ? record.content : '';
    if (!content.trim()) {
      return { ok: false, error: errorText ?? 'Scraper returned no content' };
    }
    const title = asString(record.title);
    return {
      ok: true,
      content,
      ...(title ? { title } : {}),
    };
  } catch (error) {
    return {
      ok: false,
      error: timedOut
        ? `Scraper timed out after ${timeoutMs}ms`
        : `Scraper request failed: ${errorMessage(error)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

function scraperJob(
  inputUrl: string,
  content: string,
  title: string | null,
  now: Date,
): NormalizedJob {
  const fallbackTitle = urlHostname(inputUrl);
  return {
    source: 'scraper',
    source_id: inputUrl,
    company: fallbackTitle,
    title: title ?? fallbackTitle,
    url: inputUrl,
    apply_url: inputUrl,
    location_raw: null,
    workplace_type: null,
    employment_type: null,
    salary_min: null,
    salary_max: null,
    salary_currency: null,
    salary_period: null,
    published_at: null,
    description_html: content,
    fetched_at: now.toISOString(),
  };
}

/** Resolves a single job posting through ATS APIs, JSON-LD, then the scraper fallback. */
export async function resolveJobPosting(
  inputUrl: string,
  parsedUrl: URL,
  deps: JobPostingDeps = {},
): Promise<JobPostingResponse> {
  const ctx = buildRuntimeContext(deps);

  const parsedAts = parseAtsUrl(inputUrl);
  if (parsedAts && parsedAts.slug && parsedAts.jobId) {
    const attempt = await attemptAtsPosting(
      parsedAts as ParsedAtsUrl & { slug: string; jobId: string },
      inputUrl,
      ctx,
    );
    if (attempt.kind === 'open') {
      return {
        status: 'open',
        method: 'ats-api',
        ats: attempt.ats,
        job: attempt.job,
        error: null,
      };
    }
    if (attempt.kind === 'closed') {
      return {
        status: 'closed',
        method: 'ats-api',
        ats: attempt.ats,
        job: null,
        error: attempt.error,
      };
    }
    // Non-404 ATS API failures (or unsupported ATS URL shapes) fall through to
    // the generic public page pipeline below.
  }

  const plain = await plainFetchHtml(parsedUrl, {
    fetchFn: ctx.fetchFn,
    dnsLookup: ctx.dnsLookup,
    ...(ctx.pageTimeoutMs !== undefined ? { timeoutMs: ctx.pageTimeoutMs } : {}),
    ...(ctx.maxRedirects !== undefined ? { maxRedirects: ctx.maxRedirects } : {}),
    ...(ctx.maxPageBytes !== undefined ? { maxBytes: ctx.maxPageBytes } : {}),
  });

  if (plain.kind === 'notFound') {
    return {
      status: 'closed',
      method: 'none',
      job: null,
      error: notFoundMessage(plain.status),
    };
  }
  if (plain.kind === 'blocked') {
    return {
      status: 'unknown',
      method: 'none',
      job: null,
      error: redactJobErrorText(plain.error, ctx.env),
    };
  }

  let plainFailure: string | null = null;
  if (plain.kind === 'ok') {
    const rawPosting = findJsonLdJobPosting(plain.html);
    if (rawPosting) {
      const mapped = mapJsonLdJobPosting(rawPosting, { url: inputUrl, now: ctx.now });
      if (mapped) {
        return {
          status: mapped.expired ? 'closed' : 'open',
          method: 'json-ld',
          job: mapped.job,
          error: null,
        };
      }
    }
  } else {
    plainFailure = plain.error;
  }

  const stillPublic = await validatePublicUrl(inputUrl, ctx.dnsLookup);
  if (!stillPublic.ok) {
    return {
      status: 'unknown',
      method: 'none',
      job: null,
      error: redactJobErrorText(`Page could not be fetched safely: ${stillPublic.error}`, ctx.env),
    };
  }

  const scraped = await fetchViaScraper(
    ctx.fetchFn,
    ctx.selfBaseUrl,
    inputUrl,
    ctx.scraperTimeoutMs,
  );
  if (scraped.ok && typeof scraped.content === 'string') {
    return {
      status: 'unknown',
      method: 'scraper',
      job: scraperJob(inputUrl, scraped.content, scraped.title ?? null, ctx.now),
      error: SCRAPER_WARNING,
    };
  }

  const scraperError = scraped.error ?? 'Scraper returned no content';
  const reason = plainFailure
    ? `Plain fetch failed (${plainFailure}); scraper failed: ${scraperError}`
    : `Scraper failed: ${scraperError}`;
  return {
    status: 'unknown',
    method: 'none',
    job: null,
    error: redactJobErrorText(reason, ctx.env),
  };
}

/** Creates a POST handler with injectable dependencies for tests. */
export function createJobPostingHandler(
  deps: JobPostingDeps = {},
): (request: Request) => Promise<Response> {
  return async function handleJobPosting(request: Request): Promise<Response> {
    const parsed = await parseJsonBody(request);
    if (!parsed.ok) {
      return jsonResponse({ error: 'Invalid or empty JSON request body' }, 400);
    }
    const record = asRecord(parsed.body);
    if (!record) {
      return jsonResponse({ error: 'Request body must be a JSON object' }, 400);
    }
    const rawUrl = record.url;
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
      return jsonResponse({ error: 'url is required and must be a non-empty string' }, 400);
    }
    const env = deps.env ?? process.env;
    const dnsLookup = deps.dnsLookup ?? defaultDnsLookup;
    const validated = await validatePublicUrl(rawUrl.trim(), dnsLookup);
    if (!validated.ok) {
      return jsonResponse({ error: validated.error }, 400);
    }
    try {
      const result = await resolveJobPosting(validated.url.toString(), validated.url, {
        ...deps,
        dnsLookup,
      });
      const detail = result.error ? ` error=${redactJobErrorText(result.error, env)}` : '';
      console.log(`[jobs/job] status=${result.status} method=${result.method}${detail}`);
      return jsonResponse(result, 200);
    } catch (error) {
      const message = redactJobErrorText(errorMessage(error), env);
      console.error(`[jobs/job] status=500 error=${message}`);
      return jsonResponse({ error: `Job lookup failed: ${message}` }, 500);
    }
  };
}

export const handleJobPosting = createJobPostingHandler();
