import type { PostedWithin } from './types';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Window lengths for postedWithin; `any` disables date filtering. */
export const POSTED_WITHIN_MS: Record<PostedWithin, number | null> = {
  '24h': 24 * HOUR_MS,
  '3d': 3 * DAY_MS,
  '7d': 7 * DAY_MS,
  '2w': 14 * DAY_MS,
  '1m': 30 * DAY_MS,
  any: null,
};

export function postedWithinWindowMs(postedWithin: PostedWithin): number | null {
  return POSTED_WITHIN_MS[postedWithin];
}

/** Start cutoff for the postedWithin window, or null when filtering is disabled. */
export function postedWithinStart(postedWithin: PostedWithin, now: Date = new Date()): Date | null {
  const windowMs = postedWithinWindowMs(postedWithin);
  if (windowMs === null) return null;
  return new Date(now.getTime() - windowMs);
}

export function postedWithinStartIso(
  postedWithin: PostedWithin,
  now: Date = new Date(),
): string | null {
  return postedWithinStart(postedWithin, now)?.toISOString() ?? null;
}

/**
 * Parses an upstream job date into a Date.
 * Accepts ISO timestamps, date-only values (UTC midnight), numeric unix seconds or
 * milliseconds, and ISO timestamps without a timezone (treated as UTC).
 * Relative strings such as "2 weeks ago" return null.
 */
export function parseJobDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : new Date(value.getTime());
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    const ms = Math.abs(value) < 100_000_000_000 ? value * 1000 : value;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  if (/^\d+$/.test(trimmed)) {
    return parseJobDate(Number(trimmed));
  }

  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const ms = Date.UTC(year, month - 1, day);
    const date = new Date(ms);
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      return null;
    }
    return date;
  }

  const withoutTimezone = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(trimmed);
  const ms = Date.parse(withoutTimezone ? `${trimmed.replace(' ', 'T')}Z` : trimmed);
  if (Number.isNaN(ms)) return null;
  return new Date(ms);
}

/** Normalizes an upstream date to ISO, or null when missing/unparseable. */
export function toIsoDate(value: unknown): string | null {
  return parseJobDate(value)?.toISOString() ?? null;
}

/**
 * Applies the postedWithin filter. When active, jobs with missing or unparseable
 * dates are dropped.
 */
export function isWithinPostedWindow(
  publishedAt: unknown,
  postedWithin: PostedWithin,
  now: Date = new Date(),
): boolean {
  const start = postedWithinStart(postedWithin, now);
  if (!start) return true;
  const published = parseJobDate(publishedAt);
  if (!published) return false;
  return published.getTime() >= start.getTime();
}
