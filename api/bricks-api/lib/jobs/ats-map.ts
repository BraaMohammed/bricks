import type { AtsType, NormalizedJob } from './types';
import { asNumber, asRecord, asString } from './http';
import { toIsoDate } from './date';
import { decodeHtmlEntitiesOnce } from './html-entities';
import { normalizeSalaryPeriod } from './salary';

export interface AtsMappingContext {
  company: string;
  now: Date;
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

function idString(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function httpUrl(value: unknown): string | null {
  const raw = asString(value);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? raw : null;
  } catch {
    return null;
  }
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

function normalizeWorkplace(value: unknown): string | null {
  const raw = asString(value);
  return raw ? raw.toLowerCase() : null;
}

/** Maps a Greenhouse Job Board API job. Escaped HTML content is decoded once. */
export function mapGreenhouseJob(
  raw: Record<string, unknown>,
  ctx: AtsMappingContext,
): NormalizedJob | null {
  const id = idString(raw.id);
  const title = asString(raw.title);
  const url = httpUrl(raw.absolute_url) ?? httpUrl(raw.url);
  if (!id || !title || !url) return null;
  const location = asRecord(raw.location);
  const content = asString(raw.content);
  const published = asString(raw.first_published) ?? raw.updated_at;
  return {
    source: 'greenhouse',
    source_id: id,
    company: ctx.company,
    title,
    url,
    apply_url: url,
    location_raw: asString(location?.name),
    workplace_type: normalizeWorkplace(raw.workplace_type ?? raw.workplaceType),
    employment_type: stringOrArray(raw.employment_type ?? raw.employmentType),
    ...EMPTY_SALARY,
    published_at: toIsoDate(published),
    description_html: content ? decodeHtmlEntitiesOnce(content) : null,
    fetched_at: ctx.now.toISOString(),
  };
}

function leverLocation(categories: Record<string, unknown> | null): string | null {
  if (!categories) return null;
  const primary = asString(categories.location);
  if (primary) return primary;
  return stringOrArray(categories.allLocations);
}

/** Maps a Lever Postings API posting, keeping description, lists, and additional HTML. */
export function mapLeverJob(
  raw: Record<string, unknown>,
  ctx: AtsMappingContext,
): NormalizedJob | null {
  const id = idString(raw.id);
  const title = asString(raw.text) ?? asString(raw.title);
  const url = httpUrl(raw.hostedUrl) ?? httpUrl(raw.applyUrl);
  if (!id || !title || !url) return null;
  const applyUrl = httpUrl(raw.applyUrl) ?? url;
  const categories = asRecord(raw.categories);

  const sections: string[] = [];
  const description = asString(raw.description) ?? asString(raw.descriptionPlain);
  if (description) sections.push(description);
  if (Array.isArray(raw.lists)) {
    for (const entry of raw.lists) {
      const item = asRecord(entry);
      if (!item) continue;
      const heading = asString(item.text);
      const content = asString(item.content);
      if (heading) sections.push(`<h3>${heading}</h3>`);
      if (content) sections.push(content);
    }
  }
  const additional = asString(raw.additional) ?? asString(raw.additionalPlain);
  if (additional) sections.push(additional);

  return {
    source: 'lever',
    source_id: id,
    company: ctx.company,
    title,
    url,
    apply_url: applyUrl,
    location_raw: leverLocation(categories),
    workplace_type: normalizeWorkplace(raw.workplaceType),
    employment_type: stringOrArray(categories?.commitment),
    ...EMPTY_SALARY,
    published_at: toIsoDate(raw.createdAt),
    description_html: sections.length > 0 ? sections.join('\n') : null,
    fetched_at: ctx.now.toISOString(),
  };
}

function ashbyLocation(raw: Record<string, unknown>): string | null {
  const parts: string[] = [];
  const push = (value: string | null): void => {
    if (value && !parts.includes(value)) parts.push(value);
  };
  push(asString(raw.location));
  if (Array.isArray(raw.secondaryLocations)) {
    for (const entry of raw.secondaryLocations) {
      const location =
        typeof entry === 'string' ? asString(entry) : asString(asRecord(entry)?.location);
      push(location);
    }
  }
  return parts.length > 0 ? parts.join(', ') : null;
}

function extractAshbySalary(compensation: unknown): SalaryFields {
  const comp = asRecord(compensation);
  if (!comp) return { ...EMPTY_SALARY };

  let min: number | null = null;
  let max: number | null = null;
  let currency: string | null = null;
  let periodRaw: string | null = null;

  if (Array.isArray(comp.summaryComponents)) {
    const records = comp.summaryComponents
      .map((entry) => asRecord(entry))
      .filter((entry): entry is Record<string, unknown> => entry !== null);
    const salaryComponent =
      records.find((entry) => {
        const type = asString(entry.compensationType);
        return Boolean(type && /salary|base/i.test(type));
      }) ??
      records.find((entry) => asNumber(entry.minValue) !== null || asNumber(entry.maxValue) !== null);
    if (salaryComponent) {
      min = asNumber(salaryComponent.minValue);
      max = asNumber(salaryComponent.maxValue);
      currency = asString(salaryComponent.currencyCode) ?? asString(salaryComponent.currency);
      periodRaw = asString(salaryComponent.interval) ?? asString(salaryComponent.period);
    }
  }

  if (min === null && max === null) {
    min = asNumber(comp.minValue) ?? asNumber(comp.minSalary);
    max = asNumber(comp.maxValue) ?? asNumber(comp.maxSalary);
    currency = asString(comp.currencyCode) ?? asString(comp.currency);
    periodRaw = asString(comp.interval) ?? asString(comp.period);
  }

  if (min === null && max === null) return { ...EMPTY_SALARY };
  return {
    salary_min: min,
    salary_max: max,
    salary_currency: currency,
    salary_period: normalizeSalaryPeriod(periodRaw),
  };
}

/** Maps an Ashby job-board posting, combining primary and secondary locations. */
export function mapAshbyJob(
  raw: Record<string, unknown>,
  ctx: AtsMappingContext,
): NormalizedJob | null {
  const id = idString(raw.id);
  const title = asString(raw.title);
  const url = httpUrl(raw.jobUrl) ?? httpUrl(raw.applyUrl);
  if (!id || !title || !url) return null;
  const applyUrl = httpUrl(raw.applyUrl) ?? url;
  const isRemote = raw.isRemote === true;
  return {
    source: 'ashby',
    source_id: id,
    company: ctx.company,
    title,
    url,
    apply_url: applyUrl,
    location_raw: ashbyLocation(raw),
    workplace_type: normalizeWorkplace(raw.workplaceType) ?? (isRemote ? 'remote' : null),
    employment_type: stringOrArray(raw.employmentType),
    ...extractAshbySalary(raw.compensation),
    published_at: toIsoDate(raw.publishedAt),
    description_html: asString(raw.descriptionHtml) ?? asString(raw.descriptionPlain),
    fetched_at: ctx.now.toISOString(),
  };
}

function locationPart(value: unknown): string | null {
  const direct = asString(value);
  if (direct) return direct;
  const record = asRecord(value);
  if (!record) return null;
  return asString(record.name) ?? asString(record.title);
}

function composeWorkableLocation(raw: Record<string, unknown>): string | null {
  const parts: string[] = [];
  const push = (value: string | null): void => {
    if (value && !parts.includes(value)) parts.push(value);
  };
  push(locationPart(raw.city));
  push(locationPart(raw.state ?? raw.region));
  push(locationPart(raw.country));
  if (parts.length > 0) return parts.join(', ');

  if (Array.isArray(raw.locations)) {
    for (const entry of raw.locations) {
      if (typeof entry === 'string') {
        push(asString(entry));
        continue;
      }
      const record = asRecord(entry);
      if (!record) continue;
      const sub = [
        locationPart(record.city),
        locationPart(record.state ?? record.region),
        locationPart(record.country),
      ]
        .filter((part): part is string => Boolean(part))
        .join(', ');
      if (sub) push(sub);
    }
  }
  if (parts.length === 0) {
    const location = asRecord(raw.location);
    if (location) {
      const sub = [
        locationPart(location.city),
        locationPart(location.state ?? location.region),
        locationPart(location.country),
      ]
        .filter((part): part is string => Boolean(part))
        .join(', ');
      push(sub || null);
    } else {
      push(locationPart(raw.location));
    }
  }
  return parts.length > 0 ? parts.join(', ') : null;
}

/** Maps a Workable widget API job. */
export function mapWorkableWidgetJob(
  raw: Record<string, unknown>,
  ctx: AtsMappingContext,
): NormalizedJob | null {
  const id = idString(raw.shortcode) ?? idString(raw.id);
  const title = asString(raw.title);
  const url = httpUrl(raw.url) ?? httpUrl(raw.shortlink);
  if (!id || !title || !url) return null;
  const applyUrl = httpUrl(raw.application_url) ?? url;
  return {
    source: 'workable',
    source_id: id,
    company: ctx.company,
    title,
    url,
    apply_url: applyUrl,
    location_raw: composeWorkableLocation(raw),
    workplace_type: raw.telecommuting === true ? 'remote' : null,
    employment_type: stringOrArray(raw.employment_type),
    ...EMPTY_SALARY,
    published_at: toIsoDate(asString(raw.published_on) ?? raw.created_at),
    description_html: asString(raw.description),
    fetched_at: ctx.now.toISOString(),
  };
}

export function mapAtsJob(
  type: AtsType,
  raw: Record<string, unknown>,
  ctx: AtsMappingContext,
): NormalizedJob | null {
  switch (type) {
    case 'greenhouse':
      return mapGreenhouseJob(raw, ctx);
    case 'lever':
      return mapLeverJob(raw, ctx);
    case 'ashby':
      return mapAshbyJob(raw, ctx);
    case 'workable':
      return mapWorkableWidgetJob(raw, ctx);
  }
}

/** Extracts a display company name embedded in a board payload (Workable only). */
export function extractAtsBoardName(type: AtsType, payload: unknown): string | null {
  if (type !== 'workable') return null;
  const record = asRecord(payload);
  return asString(record?.name);
}

export function mapAtsBoardJobs(
  type: AtsType,
  payload: unknown,
  ctx: AtsMappingContext,
): NormalizedJob[] {
  let rawJobs: unknown[];
  if (type === 'lever') {
    rawJobs = Array.isArray(payload) ? payload : [];
  } else {
    const record = asRecord(payload);
    rawJobs = record && Array.isArray(record.jobs) ? record.jobs : [];
  }
  const jobs: NormalizedJob[] = [];
  for (const item of rawJobs) {
    const raw = asRecord(item);
    if (!raw) continue;
    const job = mapAtsJob(type, raw, ctx);
    if (job) jobs.push(job);
  }
  return jobs;
}
