/**
 * Shared provider route response contract, parsers, and POST client.
 *
 * Owns the canonical response shapes returned by bricks-api provider routes
 * plus normalization/bounding helpers so agent tools, Provider Mode, and
 * future callers all agree on what is trusted data. Kept alias-free so pure
 * logic can be tested with tsx / node:test.
 */

import { resolveProviderBaseUrl } from './providerCapabilities';

export const MAX_FIELD_LENGTH = 1000;
export const MAX_ERROR_MESSAGE_LENGTH = 500;
export const MAX_PAGINATION_TOKEN_LENGTH = 32768;

// ── Canonical route response types ───────────────────────────────────────────

export type NormalizedEmailStatus = 'verified' | 'catch_all' | 'risky' | 'invalid' | 'unknown';

export interface EmailCandidate {
  email: string;
  status: NormalizedEmailStatus;
  certainty: string;
  mxProvider?: string;
}

export interface FindEmailResponse {
  emails: EmailCandidate[];
  status: 'found' | 'not_found' | 'service_error';
  service: string;
  reason: string;
  error: string | null;
}

export interface FindPhoneResponse {
  phones: string[];
  status: 'found' | 'not_found' | 'service_error';
  service: string;
  reason: string;
  error: string | null;
}

export interface NormalizedLead {
  fullName: string;
  firstName: string;
  lastName: string;
  headline: string;
  profileUrl: string;
  jobTitle: string;
  companyName: string;
  companyWebsite: string;
  companyLinkedin: string;
  location: string;
}

export interface FindPeoplePagination {
  size?: number;
  token?: string;
}

export interface FindPeopleResponse {
  leads: NormalizedLead[];
  total: number;
  pagination: FindPeoplePagination | null;
  service: string;
  error: string | null;
}

export interface ValidateEmailResponse {
  email: string;
  status: 'valid' | 'invalid' | 'catch_all' | 'service_error';
  service: string;
  reason: string;
  error: string | null;
}

// ── Sanitization helpers ─────────────────────────────────────────────────────

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  return isPlainRecord(value) ? value : {};
}

/** Bound an arbitrary tool/route field to a fixed printable length. */
export function boundedField(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, MAX_FIELD_LENGTH) : '';
}

/**
 * Collapse whitespace, trim, and bound a provider error message so raw
 * upstream bodies cannot leak unbounded text into prompts or UI cells.
 */
export function sanitizeErrorMessage(
  value: unknown,
  maxLength: number = MAX_ERROR_MESSAGE_LENGTH,
): string {
  const limit = Number.isFinite(maxLength) && maxLength > 0
    ? Math.floor(maxLength)
    : MAX_ERROR_MESSAGE_LENGTH;
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= limit) return text;
  if (limit <= 3) return text.slice(0, limit);
  return `${text.slice(0, limit - 3)}...`;
}

function parseOptionalError(value: unknown): string | null {
  return typeof value === 'string' ? sanitizeErrorMessage(value) : null;
}

function normalizeStatus<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

const EMAIL_STATUSES: readonly NormalizedEmailStatus[] = [
  'verified',
  'catch_all',
  'risky',
  'invalid',
  'unknown',
];

const ROUTE_FIND_STATUSES = ['found', 'not_found', 'service_error'] as const;
const VALIDATE_STATUSES = ['valid', 'invalid', 'catch_all', 'service_error'] as const;

// ── Parsers ──────────────────────────────────────────────────────────────────

export function parseNormalizedLead(value: unknown): NormalizedLead {
  const lead = asRecord(value);
  return {
    fullName: boundedField(lead.fullName),
    firstName: boundedField(lead.firstName),
    lastName: boundedField(lead.lastName),
    headline: boundedField(lead.headline),
    profileUrl: boundedField(lead.profileUrl),
    jobTitle: boundedField(lead.jobTitle),
    companyName: boundedField(lead.companyName),
    companyWebsite: boundedField(lead.companyWebsite),
    companyLinkedin: boundedField(lead.companyLinkedin),
    location: boundedField(lead.location),
  };
}

export function parseEmailCandidates(value: unknown): EmailCandidate[] {
  if (!Array.isArray(value)) return [];
  const candidates: EmailCandidate[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      candidates.push({
        email: boundedField(item),
        status: 'unknown',
        certainty: '',
      });
      continue;
    }
    if (!isPlainRecord(item) || typeof item.email !== 'string') continue;
    const candidate: EmailCandidate = {
      email: boundedField(item.email),
      status: normalizeStatus(item.status, EMAIL_STATUSES, 'unknown'),
      certainty: boundedField(item.certainty),
    };
    if (typeof item.mxProvider === 'string') {
      candidate.mxProvider = boundedField(item.mxProvider);
    }
    candidates.push(candidate);
  }
  return candidates;
}

export function parseFindEmailResponse(data: unknown): FindEmailResponse {
  const record = asRecord(data);
  return {
    emails: parseEmailCandidates(record.emails),
    status: normalizeStatus(record.status, ROUTE_FIND_STATUSES, 'service_error'),
    service: boundedField(record.service) || 'unknown',
    reason: boundedField(record.reason),
    error: parseOptionalError(record.error),
  };
}

export function parseFindPhoneResponse(data: unknown): FindPhoneResponse {
  const record = asRecord(data);
  const phones = Array.isArray(record.phones)
    ? record.phones.map((item: unknown) => boundedField(
        typeof item === 'string' ? item : item == null ? '' : String(item),
      ))
    : [];
  return {
    phones,
    status: normalizeStatus(record.status, ROUTE_FIND_STATUSES, 'service_error'),
    service: boundedField(record.service) || 'unknown',
    reason: boundedField(record.reason),
    error: parseOptionalError(record.error),
  };
}

/**
 * Strict pagination parser. Accepts only `{ size?: integer 1..25; token?: string }`;
 * arrays and non-objects are rejected, invalid fields and extra fields are
 * dropped, and tokens are bounded. Returns null when no valid pagination field
 * remains.
 */
export function parseFindPeoplePagination(value: unknown): FindPeoplePagination | null {
  if (!isPlainRecord(value)) return null;

  const pagination: FindPeoplePagination = {};
  if ('size' in value) {
    const size = value.size;
    if (typeof size === 'number' && Number.isInteger(size) && size >= 1 && size <= 25) {
      pagination.size = size;
    }
  }
  if ('token' in value) {
    const token = value.token;
    if (typeof token === 'string' && token.trim().length > 0) {
      pagination.token = token.slice(0, MAX_PAGINATION_TOKEN_LENGTH);
    }
  }
  return pagination.size === undefined && pagination.token === undefined ? null : pagination;
}

export function parseFindPeopleResponse(data: unknown): FindPeopleResponse {
  const record = asRecord(data);
  const leads = Array.isArray(record.leads)
    ? record.leads.filter(isPlainRecord).map(parseNormalizedLead)
    : [];
  const total = typeof record.total === 'number' && Number.isFinite(record.total)
    ? record.total
    : leads.length;
  return {
    leads,
    total,
    pagination: parseFindPeoplePagination(record.pagination),
    service: boundedField(record.service) || 'unknown',
    error: parseOptionalError(record.error),
  };
}

export function parseValidateEmailResponse(data: unknown): ValidateEmailResponse {
  const record = asRecord(data);
  return {
    email: boundedField(record.email),
    status: normalizeStatus(record.status, VALIDATE_STATUSES, 'service_error'),
    service: boundedField(record.service) || 'unknown',
    reason: boundedField(record.reason),
    error: parseOptionalError(record.error),
  };
}

// ── Shared POST client ───────────────────────────────────────────────────────

export interface ProviderRouteCallOptions {
  fetchImpl?: typeof fetch;
  baseUrl?: string;
}

export interface ProviderRouteCallResult {
  ok: boolean;
  data: unknown;
  error: string | null;
  status: number | null;
  reached: boolean;
}

/**
 * POST a JSON body to a provider route. Never throws: network failures,
 * non-2xx statuses, and malformed JSON responses are returned as bounded error
 * strings so callers can either throw cleanly or surface a tool result.
 */
export async function postProviderRouteJson(
  path: string,
  body: Record<string, unknown>,
  options: ProviderRouteCallOptions = {},
): Promise<ProviderRouteCallResult> {
  const fetchImpl = options.fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : undefined);
  if (!fetchImpl) {
    return {
      ok: false,
      data: null,
      error: 'Fetch is not available in this environment',
      status: null,
      reached: false,
    };
  }

  const baseUrl = resolveProviderBaseUrl(options.baseUrl);
  let res: Response;
  try {
    res = await fetchImpl(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      data: null,
      error: sanitizeErrorMessage(`Provider request failed: ${reason}`),
      status: null,
      reached: false,
    };
  }

  let data: unknown = null;
  let jsonValid = true;
  try {
    data = await res.json();
  } catch {
    data = null;
    jsonValid = false;
  }

  if (!res.ok) {
    const record = asRecord(data);
    const detail =
      (typeof record.error === 'string' && record.error.trim().length > 0 ? record.error : '') ||
      (typeof record.reason === 'string' && record.reason.trim().length > 0 ? record.reason : '');
    const statusLine = `Provider request failed (${res.status}${res.statusText ? ` ${res.statusText}` : ''})`;
    return {
      ok: false,
      data,
      error: sanitizeErrorMessage(detail ? `${statusLine}: ${detail}` : statusLine),
      status: res.status,
      reached: true,
    };
  }

  if (!jsonValid) {
    return {
      ok: false,
      data: null,
      error: 'Invalid response from provider service',
      status: res.status,
      reached: true,
    };
  }

  return { ok: true, data, error: null, status: res.status, reached: true };
}
