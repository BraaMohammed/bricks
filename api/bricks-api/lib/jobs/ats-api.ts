import type { AtsType } from './types';
import type { FetchLike } from './http';
import { asRecord, fetchJsonSafe } from './http';
import { parseHttpUrl } from './url';

export interface ParsedAtsUrl {
  type: AtsType;
  /** Null for Workable global shortcode URLs and unresolvable board links. */
  slug: string | null;
  jobId?: string;
  /** True only for Lever's EU host. */
  eu?: boolean;
}

const RESERVED_FIRST_SEGMENTS = new Set(['jobs', 'job', 'apply', 'embed', 'api', 'j']);

function safeDecodeSegment(raw: string): string | null {
  let value = raw;
  try {
    value = decodeURIComponent(raw);
  } catch {
    return null;
  }
  return value.trim() ? value : null;
}

function sanitizeSlug(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value === '.' || value === '..') return null;
  // eslint-disable-next-line no-control-regex -- rejecting control characters is the point
  if (value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) return null;
  return value;
}

function sanitizeJobId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value === '.' || value === '..') return null;
  // eslint-disable-next-line no-control-regex -- rejecting control characters is the point
  if (value.length > 200 || /[\u0000-\u001f\u007f\s]/.test(value)) return null;
  return value;
}

export function normalizeHostname(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, '').replace(/\.+$/, '');
}

/**
 * Parses Greenhouse, Lever, Ashby, and Workable posting/board URLs into an ATS
 * type, board slug, and optional job id. Extra path segments and query strings
 * other than known identifiers are ignored.
 */
export function parseAtsUrl(raw: string): ParsedAtsUrl | null {
  const url = parseHttpUrl(raw);
  if (!url) return null;
  const host = normalizeHostname(url.hostname);
  const segments = url.pathname.split('/').filter(Boolean).map(safeDecodeSegment);
  if (segments.some((segment) => segment === null)) return null;
  const segs = segments as string[];
  const query = (name: string): string | null => sanitizeJobId(url.searchParams.get(name));

  if (
    host === 'boards.greenhouse.io' ||
    host === 'job-boards.greenhouse.io' ||
    host === 'boards-api.greenhouse.io'
  ) {
    let index = 0;
    if (host === 'boards-api.greenhouse.io') {
      if (segs[0] === 'v1' && segs[1] === 'boards') index = 2;
      else return { type: 'greenhouse', slug: null };
    }
    if (segs[index] === 'embed' && (segs[index + 1] === 'job_app' || segs[index + 1] === 'job_board')) {
      const slug = sanitizeSlug(url.searchParams.get('for'));
      const jobId =
        sanitizeJobId(url.searchParams.get('token')) ??
        sanitizeJobId(url.searchParams.get('gh_jid')) ??
        undefined;
      return {
        type: 'greenhouse',
        slug,
        ...(jobId ? { jobId } : {}),
      };
    }
    const first = sanitizeSlug(segs[index]);
    if (!first || RESERVED_FIRST_SEGMENTS.has(first.toLowerCase())) {
      const jobId =
        (segs[index] === 'jobs' ? sanitizeJobId(segs[index + 1]) : null) ??
        query('gh_jid') ??
        undefined;
      return {
        type: 'greenhouse',
        slug: null,
        ...(jobId ? { jobId } : {}),
      };
    }
    let jobId: string | undefined;
    if (segs[index + 1] === 'jobs') {
      jobId = sanitizeJobId(segs[index + 2]) ?? undefined;
    }
    if (!jobId) {
      jobId = query('gh_jid') ?? query('token') ?? undefined;
    }
    return {
      type: 'greenhouse',
      slug: first,
      ...(jobId ? { jobId } : {}),
    };
  }

  if (host === 'jobs.lever.co' || host === 'jobs.eu.lever.co') {
    const slug = sanitizeSlug(segs[0]);
    if (!slug) return { type: 'lever', slug: null, ...(host === 'jobs.eu.lever.co' ? { eu: true } : {}) };
    const second = segs[1]?.toLowerCase();
    const jobId = second && second !== 'apply' ? sanitizeJobId(segs[1]) : null;
    return {
      type: 'lever',
      slug,
      ...(jobId ? { jobId } : {}),
      ...(host === 'jobs.eu.lever.co' ? { eu: true } : {}),
    };
  }

  if (host === 'jobs.ashbyhq.com') {
    const slug = sanitizeSlug(segs[0]);
    if (!slug) return { type: 'ashby', slug: null };
    const second = segs[1]?.toLowerCase();
    const jobId = second && second !== 'application' && second !== 'apply' ? sanitizeJobId(segs[1]) : null;
    return {
      type: 'ashby',
      slug,
      ...(jobId ? { jobId } : {}),
    };
  }

  if (host === 'apply.workable.com') {
    if (segs[0] === 'api') {
      if (segs[1] === 'v1' && segs[2] === 'widget' && segs[3] === 'accounts') {
        const slug = sanitizeSlug(segs[4]);
        return { type: 'workable', slug };
      }
      if (segs[1] === 'v1' && segs[2] === 'accounts') {
        const slug = sanitizeSlug(segs[3]);
        return { type: 'workable', slug };
      }
      return { type: 'workable', slug: null };
    }
    if (segs[0] === 'j') {
      const jobId = sanitizeJobId(segs[1]) ?? undefined;
      return { type: 'workable', slug: null, ...(jobId ? { jobId } : {}) };
    }
    if (segs[0] === 'jobs') {
      const jobId = sanitizeJobId(segs[1]) ?? undefined;
      return { type: 'workable', slug: null, ...(jobId ? { jobId } : {}) };
    }
    const slug = sanitizeSlug(segs[0]);
    if (!slug) return { type: 'workable', slug: null };
    let jobId: string | undefined;
    if (segs[1] === 'j') jobId = sanitizeJobId(segs[2]) ?? undefined;
    else if (segs[1] === 'jobs') jobId = sanitizeJobId(segs[2]) ?? undefined;
    return {
      type: 'workable',
      slug,
      ...(jobId ? { jobId } : {}),
    };
  }

  if (host === 'jobs.workable.com') {
    if (segs[0] === 'company') {
      const slug = sanitizeSlug(segs[1]);
      let jobId: string | undefined;
      if (segs[2] === 'jobs' || segs[2] === 'j') jobId = sanitizeJobId(segs[3]) ?? undefined;
      return {
        type: 'workable',
        slug,
        ...(jobId ? { jobId } : {}),
      };
    }
    if (segs[0] === 'jobs' || segs[0] === 'j') {
      const jobId = sanitizeJobId(segs[1]) ?? undefined;
      return { type: 'workable', slug: null, ...(jobId ? { jobId } : {}) };
    }
    if (segs[0] === 'view') {
      return { type: 'workable', slug: null };
    }
    const slug = sanitizeSlug(segs[0]);
    return { type: 'workable', slug: slug && !RESERVED_FIRST_SEGMENTS.has(slug.toLowerCase()) ? slug : null };
  }

  return null;
}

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

export function boardUrlFor(type: AtsType, slug: string, eu = false): string {
  const encoded = encodeURIComponent(slug);
  switch (type) {
    case 'greenhouse':
      return `https://job-boards.greenhouse.io/${encoded}`;
    case 'lever':
      return `https://${eu ? 'jobs.eu.lever.co' : 'jobs.lever.co'}/${encoded}`;
    case 'ashby':
      return `https://jobs.ashbyhq.com/${encoded}`;
    case 'workable':
      return `https://apply.workable.com/${encoded}/`;
  }
}

export function greenhouseBoardApiUrl(slug: string): string {
  return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`;
}

export function greenhouseJobApiUrl(slug: string, jobId: string): string {
  return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs/${encodeURIComponent(jobId)}`;
}

export function leverBoardApiUrl(host: 'api.lever.co' | 'api.eu.lever.co', slug: string): string {
  return `https://${host}/v0/postings/${encodeURIComponent(slug)}?mode=json`;
}

export function leverJobApiUrl(
  host: 'api.lever.co' | 'api.eu.lever.co',
  slug: string,
  jobId: string,
): string {
  return `https://${host}/v0/postings/${encodeURIComponent(slug)}/${encodeURIComponent(jobId)}`;
}

export function ashbyBoardApiUrl(slug: string): string {
  return `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}?includeCompensation=true`;
}

export function workableWidgetApiUrl(slug: string): string {
  return `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(slug)}?details=true`;
}

export interface AtsFetchContext {
  fetchFn: FetchLike;
  timeoutMs?: number;
  signal?: AbortSignal;
  eu?: boolean;
}

export type AtsBoardFetchResult =
  | { ok: true; payload: unknown; eu: boolean }
  | { ok: false; notFound: boolean; status: number | null; error: string };

function boardFailure(
  result: { status: number | null; notFound: boolean; error: string },
): AtsBoardFetchResult {
  return {
    ok: false,
    notFound: result.notFound,
    status: result.status,
    error: result.error,
  };
}

function payloadIsValidBoard(type: AtsType, payload: unknown): boolean {
  if (type === 'lever') return Array.isArray(payload);
  const record = asRecord(payload);
  return Boolean(record && Array.isArray(record.jobs));
}

const BOARD_LABELS: Record<AtsType, string> = {
  greenhouse: 'Greenhouse board',
  lever: 'Lever board',
  ashby: 'Ashby board',
  workable: 'Workable board',
};

/**
 * Fetches a public ATS board payload. Lever tries the EU host when requested and
 * falls back to the other host on 404 only.
 */
export async function fetchAtsBoard(
  type: AtsType,
  slug: string,
  ctx: AtsFetchContext,
): Promise<AtsBoardFetchResult> {
  const timeoutMs = ctx.timeoutMs ?? 15_000;
  const label = BOARD_LABELS[type];
  const init: RequestInit = { method: 'GET', headers: { Accept: 'application/json' } };
  const fetchOpts = { timeoutMs, ...(ctx.signal ? { signal: ctx.signal } : {}) };

  if (type === 'lever') {
    const hosts: Array<'api.lever.co' | 'api.eu.lever.co'> = ctx.eu
      ? ['api.eu.lever.co', 'api.lever.co']
      : ['api.lever.co', 'api.eu.lever.co'];
    let lastFailure: AtsBoardFetchResult | null = null;
    for (const host of hosts) {
      const result = await fetchJsonSafe(
        ctx.fetchFn,
        leverBoardApiUrl(host, slug),
        init,
        label,
        fetchOpts,
      );
      if (!result.ok) {
        const failure = boardFailure(result);
        lastFailure = failure;
        if (result.notFound) continue;
        return failure;
      }
      if (!payloadIsValidBoard(type, result.data)) {
        return {
          ok: false,
          notFound: false,
          status: null,
          error: `${label} returned an unexpected payload`,
        };
      }
      return { ok: true, payload: result.data, eu: host === 'api.eu.lever.co' };
    }
    return (
      lastFailure ?? {
        ok: false,
        notFound: false,
        status: null,
        error: `${label} request failed`,
      }
    );
  }

  const apiUrl =
    type === 'greenhouse'
      ? greenhouseBoardApiUrl(slug)
      : type === 'ashby'
        ? ashbyBoardApiUrl(slug)
        : workableWidgetApiUrl(slug);

  const result = await fetchJsonSafe(ctx.fetchFn, apiUrl, init, label, fetchOpts);
  if (!result.ok) return boardFailure(result);
  if (!payloadIsValidBoard(type, result.data)) {
    return {
      ok: false,
      notFound: false,
      status: null,
      error: `${label} returned an unexpected payload`,
    };
  }
  return { ok: true, payload: result.data, eu: false };
}
