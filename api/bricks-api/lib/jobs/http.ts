import { redactErrorDetail, stripControlChars } from '../redact';

export type FetchLike = typeof fetch;
type Env = Record<string, string | undefined>;

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function asString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function asNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  return String(error);
}

/** Fetches JSON and throws concise errors that never embed auth headers. */
export async function fetchJsonOrThrow(
  fetchFn: FetchLike,
  url: string,
  init: RequestInit,
  label: string,
): Promise<unknown> {
  const response = await fetchFn(url, init);
  const text = await response.text().catch(() => '');
  if (!response.ok) {
    const snippet = text.replace(/\s+/g, ' ').trim().slice(0, 200);
    throw new Error(`${label} failed: HTTP ${response.status}${snippet ? `: ${snippet}` : ''}`);
  }
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label} returned invalid JSON`);
  }
}

/** Extracts dataset items from Apify run-sync-get-dataset-items responses. */
export function extractApifyItems(payload: unknown, label: string): unknown[] {
  if (Array.isArray(payload)) return payload;
  const record = asRecord(payload);
  if (record && Array.isArray(record.items)) return record.items;
  const data = asRecord(record?.data);
  if (data && Array.isArray(data.items)) return data.items;
  throw new Error(`${label} returned an unexpected payload`);
}

function envSecretValues(env: Env): string[] {
  const values = new Set<string>();
  const consider = (value: unknown): void => {
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    if (trimmed) values.add(trimmed);
  };
  for (const name of ['EXA_API_KEY', 'APIFY_API_TOKEN', 'APIFY_API_KEY']) {
    consider(env[name]);
    if (typeof process !== 'undefined' && process.env) consider(process.env[name]);
  }
  return [...values];
}

/** Resolves an injected fixed date or clock, defaulting to the wall clock. */
export function resolveNow(now: Date | (() => Date) | undefined): Date {
  if (now instanceof Date) return new Date(now.getTime());
  if (typeof now === 'function') {
    const value = now();
    return value instanceof Date ? new Date(value.getTime()) : new Date(value);
  }
  return new Date();
}

export interface JsonFetchResult {
  ok: true;
  data: unknown;
}

export interface JsonFetchFailure {
  ok: false;
  status: number | null;
  notFound: boolean;
  error: string;
}

export interface JsonFetchOptions {
  timeoutMs?: number;
  /** Abort signal owned by the caller (e.g. request cancellation). */
  signal?: AbortSignal;
  /** Max characters accepted from the response body. */
  maxChars?: number;
}

/**
 * Fetches JSON with a bounded timeout and returns structured failures instead of
 * throwing. Messages never include request headers and are length-capped.
 */
export async function fetchJsonSafe(
  fetchFn: FetchLike,
  url: string,
  init: RequestInit,
  label: string,
  opts: JsonFetchOptions = {},
): Promise<JsonFetchResult | JsonFetchFailure> {
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`${label} timed out`));
  }, timeoutMs);
  const external = opts.signal;
  const onAbort = (): void => controller.abort(external?.reason);
  if (external) {
    if (external.aborted) onAbort();
    else external.addEventListener('abort', onAbort, { once: true });
  }

  try {
    const response = await fetchFn(url, { ...init, signal: controller.signal });
    const text = await response.text().catch(() => '');
    if (!response.ok) {
      const snippet = text.replace(/\s+/g, ' ').trim().slice(0, 200);
      return {
        ok: false,
        status: response.status,
        notFound: response.status === 404 || response.status === 410,
        error: `${label} failed: HTTP ${response.status}${snippet ? `: ${snippet}` : ''}`.slice(0, 300),
      };
    }
    if (opts.maxChars !== undefined && text.length > opts.maxChars) {
      return {
        ok: false,
        status: response.status,
        notFound: false,
        error: `${label} returned an oversized response`,
      };
    }
    if (!text.trim()) {
      return {
        ok: false,
        status: response.status,
        notFound: false,
        error: `${label} returned an empty response`,
      };
    }
    try {
      return { ok: true, data: JSON.parse(text) };
    } catch {
      return {
        ok: false,
        status: response.status,
        notFound: false,
        error: `${label} returned invalid JSON`,
      };
    }
  } catch (error) {
    const message = timedOut
      ? `${label} timed out after ${timeoutMs}ms`
      : `${label} request failed: ${errorMessage(error)}`;
    return {
      ok: false,
      status: null,
      notFound: false,
      error: message.replace(/\s+/g, ' ').trim().slice(0, 300),
    };
  } finally {
    clearTimeout(timer);
    if (external) external.removeEventListener('abort', onAbort);
  }
}

/** Redacts configured job-source secrets and common auth patterns from error text. */
export function redactJobErrorText(text: string, env: Env): string {
  const cleaned = stripControlChars(text).replace(/\s+/g, ' ').trim();
  const redacted = redactErrorDetail(cleaned, envSecretValues(env));
  return redacted.length > 300 ? `${redacted.slice(0, 297)}...` : redacted;
}
