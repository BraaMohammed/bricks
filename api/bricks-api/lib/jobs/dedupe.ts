import type { NormalizedJob } from './types';
import { canonicalJobUrl } from './url';

/** Lowercases, strips accents/punctuation, and collapses whitespace for stable keys. */
export function normalizeKeyPart(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Dedupe identity: normalized company + normalized title + canonical apply URL. */
export function jobDedupeKey(
  job: Pick<NormalizedJob, 'company' | 'title' | 'apply_url' | 'url'>,
): string {
  const company = normalizeKeyPart(job.company);
  const title = normalizeKeyPart(job.title);
  const applyUrl = canonicalJobUrl(job.apply_url || job.url);
  return `${company}|${title}|${applyUrl}`;
}

function hasDescription(job: NormalizedJob): boolean {
  return typeof job.description_html === 'string' && job.description_html.trim().length > 0;
}

/**
 * Dedupes jobs by jobDedupeKey, preserving first-seen order. Duplicate groups keep
 * the record with a full description_html when one exists.
 */
export function dedupeJobs(jobs: readonly NormalizedJob[]): NormalizedJob[] {
  const result: NormalizedJob[] = [];
  const indexByKey = new Map<string, number>();
  for (const job of jobs) {
    const key = jobDedupeKey(job);
    const existingIndex = indexByKey.get(key);
    if (existingIndex === undefined) {
      indexByKey.set(key, result.length);
      result.push(job);
      continue;
    }
    const existing = result[existingIndex];
    if (!hasDescription(existing) && hasDescription(job)) {
      result[existingIndex] = job;
    }
  }
  return result;
}
