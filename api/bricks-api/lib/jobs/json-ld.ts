import type { NormalizedJob } from './types';
import { asNumber, asRecord, asString } from './http';
import { parseJobDate, toIsoDate } from './date';
import { normalizeSalaryPeriod } from './salary';
import { urlHostname } from './url';

function getAttribute(attributes: string, name: string): string | null {
  const pattern = new RegExp(
    `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`,
    'i',
  );
  const match = pattern.exec(attributes);
  if (!match) return null;
  return (match[1] ?? match[2] ?? match[3] ?? '').trim();
}

function isJobPosting(value: Record<string, unknown>): boolean {
  const type = value['@type'];
  if (typeof type === 'string') return type.toLowerCase() === 'jobposting';
  if (Array.isArray(type)) {
    return type.some((entry) => typeof entry === 'string' && entry.toLowerCase() === 'jobposting');
  }
  return false;
}

function collectJobPostings(
  value: unknown,
  out: Record<string, unknown>[],
  seen: Set<object>,
): void {
  if (!value || typeof value !== 'object') return;
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const entry of value) collectJobPostings(entry, out, seen);
    return;
  }
  const record = value as Record<string, unknown>;
  if (isJobPosting(record)) out.push(record);
  const graph = record['@graph'];
  if (graph !== undefined) collectJobPostings(graph, out, seen);
}

// Bounds untrusted HTML parsing work while still allowing normal pages.
const MAX_JSON_LD_SCRIPT_BLOCKS = 64;
const MAX_JSON_LD_TOTAL_CHARS = 1_000_000;

function matchesAsciiIgnoreCase(text: string, start: number, lowerNeedle: string): boolean {
  for (let offset = 0; offset < lowerNeedle.length; offset += 1) {
    const code = text.charCodeAt(start + offset);
    const expected = lowerNeedle.charCodeAt(offset);
    if (code === expected) continue;
    if (code >= 65 && code <= 90 && code + 32 === expected) continue;
    return false;
  }
  return true;
}

function isScriptNameBoundary(ch: string | undefined): boolean {
  return ch === undefined || !/[A-Za-z0-9_]/.test(ch);
}

function findNextScriptOpen(html: string, from: number): number {
  let search = from;
  for (;;) {
    const start = html.indexOf('<', search);
    if (start === -1) return -1;
    if (!matchesAsciiIgnoreCase(html, start, '<script')) {
      search = start + 1;
      continue;
    }
    const after = start + 7;
    if (!isScriptNameBoundary(html[after])) {
      search = after;
      continue;
    }
    return after;
  }
}

function findClosingScriptTag(
  html: string,
  from: number,
): { contentEnd: number; nextIndex: number } | null {
  let search = from;
  for (;;) {
    let closeStart = -1;
    let candidate = html.indexOf('<', search);
    while (candidate !== -1) {
      if (matchesAsciiIgnoreCase(html, candidate, '</script')) {
        closeStart = candidate;
        break;
      }
      candidate = html.indexOf('<', candidate + 1);
    }
    if (closeStart === -1) return null;
    let cursor = closeStart + 8;
    while (cursor < html.length && /\s/.test(html[cursor])) cursor += 1;
    if (html[cursor] === '>') {
      return { contentEnd: closeStart, nextIndex: cursor + 1 };
    }
    search = closeStart + 8;
  }
}

/** Extracts JSON-LD blocks and returns the first JobPosting with a title. */
export function findJsonLdJobPosting(html: string): Record<string, unknown> | null {
  const postings: Record<string, unknown>[] = [];
  let searchFrom = 0;
  let parsedBlocks = 0;
  let totalChars = 0;
  while (parsedBlocks < MAX_JSON_LD_SCRIPT_BLOCKS && totalChars < MAX_JSON_LD_TOTAL_CHARS) {
    const attrsStart = findNextScriptOpen(html, searchFrom);
    if (attrsStart === -1) break;
    const tagEnd = html.indexOf('>', attrsStart);
    if (tagEnd === -1) break;
    const contentStart = tagEnd + 1;
    const close = findClosingScriptTag(html, contentStart);
    if (!close) break;
    searchFrom = close.nextIndex;

    const attrs = html.slice(attrsStart, tagEnd);
    const type = getAttribute(attrs, 'type');
    if (!type || type.toLowerCase().split(';')[0].trim() !== 'application/ld+json') continue;

    parsedBlocks += 1;
    const contentLength = close.contentEnd - contentStart;
    if (totalChars + contentLength > MAX_JSON_LD_TOTAL_CHARS) break;
    totalChars += contentLength;

    let content = html.slice(contentStart, close.contentEnd).trim();
    content = content.replace(/^<!--\s*/, '').replace(/\s*-->$/, '').trim();
    if (!content) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      continue;
    }
    collectJobPostings(parsed, postings, new Set<object>());
  }
  for (const posting of postings) {
    if (typeof posting.title === 'string' && posting.title.trim()) return posting;
  }
  return postings[0] ?? null;
}

function stringOrArray(value: unknown, separator = ', '): string | null {
  if (typeof value === 'string') return asString(value);
  if (Array.isArray(value)) {
    const parts = value
      .map((entry) => asString(entry))
      .filter((entry): entry is string => Boolean(entry));
    return parts.length > 0 ? parts.join(separator) : null;
  }
  return asString(value);
}

function organizationName(value: unknown): string | null {
  const direct = asString(value);
  if (direct) return direct;
  const record = asRecord(value);
  if (!record) return null;
  return asString(record.name) ?? asString(record.legalName);
}

function formatPlace(value: unknown): string | null {
  if (typeof value === 'string') return asString(value);
  const place = asRecord(value);
  if (!place) return null;
  if (typeof place.address === 'string') {
    const addressText = asString(place.address);
    if (addressText) return addressText;
  }
  const address = asRecord(place.address);
  if (address) {
    const locality = asString(address.addressLocality);
    const region = asString(address.addressRegion);
    const countryValue = address.addressCountry;
    const country =
      typeof countryValue === 'string'
        ? asString(countryValue)
        : asString(asRecord(countryValue)?.name);
    const parts = [locality, region, country].filter((part): part is string => Boolean(part));
    if (parts.length > 0) return parts.join(', ');
  }
  return asString(place.name);
}

function jsonLdLocation(raw: Record<string, unknown>): string | null {
  const jobLocation = raw.jobLocation;
  const places =
    jobLocation === undefined
      ? []
      : Array.isArray(jobLocation)
        ? jobLocation
        : [jobLocation];
  const formatted: string[] = [];
  for (const place of places) {
    const text = formatPlace(place);
    if (text && !formatted.includes(text)) formatted.push(text);
  }
  if (formatted.length > 0) return formatted.join('; ');
  return asString(raw.jobLocationType);
}

interface SalaryFields {
  salary_min: number | null;
  salary_max: number | null;
  salary_currency: string | null;
  salary_period: string | null;
}

const EMPTY_SALARY: SalaryFields = {
  salary_min: null,
  salary_max: null,
  salary_currency: null,
  salary_period: null,
};

function salaryFromBaseSalary(baseSalary: unknown): SalaryFields {
  const base = asRecord(baseSalary);
  if (!base) return { ...EMPTY_SALARY };

  const currency = asString(base.currency);
  let min: number | null = null;
  let max: number | null = null;
  let periodRaw: string | null = null;

  const directValue = asNumber(base.value);
  if (directValue !== null) {
    min = directValue;
    max = directValue;
  } else {
    const valueRecord = asRecord(base.value);
    if (valueRecord) {
      const single = asNumber(valueRecord.value);
      if (single !== null) {
        min = single;
        max = single;
      } else {
        min = asNumber(valueRecord.minValue);
        max = asNumber(valueRecord.maxValue);
      }
      periodRaw = asString(valueRecord.unitText) ?? asString(valueRecord.unitCode);
    }
  }

  if (min === null && max === null) return { ...EMPTY_SALARY };
  return {
    salary_min: min,
    salary_max: max,
    salary_currency: currency,
    salary_period: normalizeSalaryPeriod(periodRaw),
  };
}

function identifierValue(value: unknown): string | null {
  if (typeof value === 'string') return asString(value);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  const record = asRecord(value);
  return asString(record?.value) ?? asString(record?.name);
}

export interface JsonLdMappingResult {
  job: NormalizedJob;
  expired: boolean;
}

/** Maps a JSON-LD JobPosting object to NormalizedJob using only structured fields. */
export function mapJsonLdJobPosting(
  raw: Record<string, unknown>,
  ctx: { url: string; now: Date },
): JsonLdMappingResult | null {
  const title = asString(raw.title);
  if (!title) return null;

  const locationRaw = jsonLdLocation(raw);
  const jobLocationType = asString(raw.jobLocationType);
  const remote =
    Boolean(jobLocationType && /telecommute|remote/i.test(jobLocationType)) ||
    Boolean(locationRaw && /\bremote\b/i.test(locationRaw));

  const validThrough = parseJobDate(raw.validThrough);
  const expired = Boolean(validThrough && validThrough.getTime() < ctx.now.getTime());

  const job: NormalizedJob = {
    source: 'json-ld',
    source_id: identifierValue(raw.identifier) ?? ctx.url,
    company: organizationName(raw.hiringOrganization) ?? urlHostname(ctx.url),
    title,
    url: ctx.url,
    apply_url: ctx.url,
    location_raw: locationRaw,
    workplace_type: remote ? 'remote' : null,
    employment_type: stringOrArray(raw.employmentType),
    ...salaryFromBaseSalary(raw.baseSalary),
    published_at: toIsoDate(raw.datePosted),
    description_html: asString(raw.description),
    fetched_at: ctx.now.toISOString(),
  };
  return { job, expired };
}
