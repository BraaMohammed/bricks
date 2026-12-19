/**
 * Provider Mode Formula Encoding / Decoding & Execution Helpers
 *
 * Provider Mode stores its selected option and row templates as a formula:
 *   @provider: <option>
 *   <pretty JSON config without the option field>
 *
 * Option metadata, fields, validation rules, and request shapes come from
 * providerModeFields.ts; route responses and HTTP calls come from
 * providerRouteClient.ts. Kept free of path aliases so pure logic can be
 * tested with tsx / node:test.
 */

import {
  getProviderOptionDescriptor,
  isProviderOption,
  type ProviderFieldKey,
  type ProviderOption,
  type ProviderRoute,
} from './providerModeFields';
import {
  parseFindEmailResponse,
  parseFindPhoneResponse,
  parseFindPeopleResponse,
  parseValidateEmailResponse,
  postProviderRouteJson,
  sanitizeErrorMessage,
  type NormalizedLead,
} from './providerRouteClient';

export type { ProviderOption, ProviderRoute } from './providerModeFields';

export interface FindPeopleConfig {
  option: 'find-people';
  jobTitle: string;
  company: string;
  companyDomain: string;
  companyLinkedinId: string;
  location: string;
  keyword: string;
  advancedQuery: string;
}

export interface FindEmailConfig {
  option: 'find-email';
  firstname: string;
  lastname: string;
  domainOrCompany: string;
}

export interface FindPhoneConfig {
  option: 'find-phone';
  lookup: string;
}

export interface VerifyEmailConfig {
  option: 'verify-email';
  email: string;
}

export type ProviderConfig = FindPeopleConfig | FindEmailConfig | FindPhoneConfig | VerifyEmailConfig;

export interface ProviderRequest {
  route: ProviderRoute;
  body: Record<string, unknown>;
}

export interface ProviderExecutionDeps {
  fetchImpl?: typeof fetch;
  baseUrl?: string;
}

export const HEADER_PREFIX = '@provider: ';

const MAX_MESSAGE_LENGTH = 240;

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function configField(config: ProviderConfig, key: ProviderFieldKey): string {
  const value = (config as unknown as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : '';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ── Encode / decode ───────────────────────────────────────────────────────────

/**
 * Serialise a provider config into a deterministic, human-readable formula.
 */
export function encodeProviderFormula(config: ProviderConfig): string {
  const { option, ...rest } = config;
  return `${HEADER_PREFIX}${option}\n${JSON.stringify(rest, null, 2)}`;
}

/**
 * Detect whether a formula string is a Provider Mode formula.
 */
export function isProviderFormula(formula: string): boolean {
  return typeof formula === 'string' && formula.trimStart().startsWith(HEADER_PREFIX);
}

/**
 * Parse a formula encoded with encodeProviderFormula. Returns null when the
 * formula is not a valid provider formula.
 */
export function decodeProviderFormula(formula: string): ProviderConfig | null {
  if (!isProviderFormula(formula)) return null;

  const source = formula.trimStart();
  const newlineIdx = source.indexOf('\n');
  const headerLine = newlineIdx === -1 ? source : source.slice(0, newlineIdx);
  const option = headerLine.slice(HEADER_PREFIX.length).trim();
  if (!isProviderOption(option)) return null;

  const body = newlineIdx === -1 ? '' : source.slice(newlineIdx + 1).trim();
  if (!body) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;

  const descriptor = getProviderOptionDescriptor(option);
  const config: Record<string, unknown> = { option };
  for (const field of descriptor.fields) {
    config[field.key] = asString(parsed[field.key]);
  }
  return config as unknown as ProviderConfig;
}

// ── Template interpolation ────────────────────────────────────────────────────

/**
 * Replace {ColumnName} placeholders with trimmed row values. Missing columns
 * become an empty string.
 */
export function interpolateTemplate(template: string, row: Record<string, unknown>): string {
  const source = typeof template === 'string' ? template : '';
  const data = isPlainObject(row) ? row : {};
  return source
    .replace(/\{([^}]+)\}/g, (_, column: string) => {
      const value = data[column];
      if (value === null || value === undefined) return '';
      return String(value).trim();
    })
    .trim();
}

function interpolateDeep(value: unknown, row: Record<string, unknown>): unknown {
  if (typeof value === 'string') return interpolateTemplate(value, row);
  if (Array.isArray(value)) return value.map((item) => interpolateDeep(item, row));
  if (isPlainObject(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      result[key] = interpolateDeep(entry, row);
    }
    return result;
  }
  return value;
}

// ── Validation / request building ─────────────────────────────────────────────

function parseAdvancedQuery(
  raw: string,
  messages: { invalidJsonMessage: string; notObjectMessage: string },
): Record<string, unknown> {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error(messages.invalidJsonMessage);
  }
  if (!isPlainObject(parsed)) {
    throw new Error(messages.notObjectMessage);
  }
  return parsed;
}

function isIncludeFilter(value: unknown): value is { include: unknown[] } {
  return isPlainObject(value) && Array.isArray(value.include);
}

function mergeIncludeFilters(
  advanced: { include: unknown[] },
  simple: { include: unknown[] },
): { include: unknown[] } {
  const seen = new Set<string>();
  const combined: unknown[] = [];
  for (const item of [...advanced.include, ...simple.include]) {
    const identity = JSON.stringify(item);
    if (seen.has(identity)) continue;
    seen.add(identity);
    combined.push(item);
  }
  return { ...advanced, include: combined };
}

/**
 * Validate template-level config before saving. Runtime row values are still
 * validated by the backend route. Rules and messages come from descriptors.
 */
export function validateProviderConfig(config: ProviderConfig): string | null {
  const descriptor = getProviderOptionDescriptor(config.option);
  const advancedDescriptor = descriptor.validation.advancedQuery;
  let parsedAdvanced: Record<string, unknown> | null = null;

  if (advancedDescriptor) {
    try {
      parsedAdvanced = parseAdvancedQuery(configField(config, advancedDescriptor.key), advancedDescriptor);
    } catch (err) {
      return err instanceof Error ? err.message : advancedDescriptor.invalidJsonMessage;
    }
  }

  for (const rule of descriptor.validation.rules) {
    if (rule.kind === 'required') {
      if (!configField(config, rule.key).trim()) return rule.message;
      continue;
    }
    const hasValue = rule.keys.some((key) => {
      if (advancedDescriptor && key === advancedDescriptor.key) {
        return parsedAdvanced !== null && Object.keys(parsedAdvanced).length > 0;
      }
      return configField(config, key).trim().length > 0;
    });
    if (!hasValue) return rule.message;
  }
  return null;
}

export function buildProviderRequest(
  config: ProviderConfig,
  row: Record<string, unknown>,
): ProviderRequest {
  const rowData = isPlainObject(row) ? row : {};
  const descriptor = getProviderOptionDescriptor(config.option);
  const request = descriptor.request;

  switch (request.kind) {
    case 'fields': {
      const body: Record<string, unknown> = {};
      for (const field of descriptor.fields) {
        body[field.key] = interpolateTemplate(configField(config, field.key), rowData);
      }
      return { route: descriptor.route, body };
    }

    case 'lookup': {
      const lookup = interpolateTemplate(configField(config, request.key), rowData);
      if (!lookup) throw new Error(request.emptyMessage);
      return {
        route: descriptor.route,
        body: {
          [lookup.includes('@') ? request.emailBodyKey : request.profileBodyKey]: lookup,
        },
      };
    }

    case 'required-field': {
      const value = interpolateTemplate(configField(config, request.key), rowData);
      if (!value) throw new Error(request.emptyMessage);
      return { route: descriptor.route, body: { [request.bodyKey]: value } };
    }

    case 'people-query': {
      const advancedDescriptor = descriptor.validation.advancedQuery;
      const advancedSource = advancedDescriptor ? configField(config, advancedDescriptor.key) : '';
      // Parse advanced JSON before interpolation so {Column} tokens inside
      // JSON strings cannot corrupt the JSON syntax.
      const parsedAdvanced = advancedDescriptor
        ? parseAdvancedQuery(advancedSource, advancedDescriptor)
        : {};
      const advanced = interpolateDeep(parsedAdvanced, rowData) as Record<string, unknown>;
      const query: Record<string, unknown> = { ...advanced };

      for (const field of descriptor.fields) {
        if (!field.simpleFilterKey) continue;
        const value = interpolateTemplate(configField(config, field.key), rowData);
        if (!value) continue;
        const simpleFilter = { include: [value] };
        const existing = query[field.simpleFilterKey];
        if (existing === undefined) {
          query[field.simpleFilterKey] = simpleFilter;
        } else if (isIncludeFilter(existing)) {
          query[field.simpleFilterKey] = mergeIncludeFilters(existing, simpleFilter);
        }
        // Otherwise keep the advanced filter as-is.
      }

      if (Object.keys(query).length === 0) {
        const emptyRule = descriptor.validation.rules.find(
          (rule): rule is Extract<typeof rule, { kind: 'at-least-one' }> => rule.kind === 'at-least-one',
        );
        throw new Error(emptyRule?.message ?? 'Find people requires at least one filter');
      }

      return {
        route: descriptor.route,
        body: {
          query,
          pagination: { size: 1 },
        },
      };
    }
  }
}

// ── Response formatting ───────────────────────────────────────────────────────

function cleanMessage(value: unknown): string {
  return sanitizeErrorMessage(value, MAX_MESSAGE_LENGTH);
}

function responseRecord(data: unknown): Record<string, unknown> {
  return isPlainObject(data) ? data : {};
}

function serviceErrorMessage(
  response: { error: string | null; reason: string },
  fallback: string,
): string {
  const rawError = cleanMessage(response.error);
  const rawReason = cleanMessage(response.reason);
  return rawError || rawReason || fallback;
}

function formatLeadText(lead: NormalizedLead): string {
  const fullName = lead.fullName || [lead.firstName, lead.lastName].filter(Boolean).join(' ');
  const titleLine = [fullName, lead.headline || lead.jobTitle].filter(Boolean).join(' — ');

  const lines: string[] = [];
  if (titleLine) lines.push(titleLine);
  if (lead.companyName || lead.companyWebsite) {
    const namePart = lead.companyName || lead.companyWebsite;
    const websitePart = lead.companyName && lead.companyWebsite ? ` (${lead.companyWebsite})` : '';
    lines.push(`Company: ${namePart}${websitePart}`);
  }
  if (lead.location) lines.push(`Location: ${lead.location}`);
  if (lead.profileUrl) lines.push(`LinkedIn: ${lead.profileUrl}`);
  return lines.join('\n');
}

/**
 * Convert a backend provider response into the final cell string.
 */
export function formatProviderResponse(option: ProviderOption, data: unknown): string {
  const record = responseRecord(data);

  switch (option) {
    case 'verify-email':
      return parseValidateEmailResponse(data).status;

    case 'find-email': {
      const parsed = parseFindEmailResponse(data);
      if (parsed.status === 'found') {
        const formatted = parsed.emails
          .map((candidate) => {
            const email = candidate.email.trim();
            if (!email) return '';
            return `${email} + ${candidate.status || 'unknown'}`;
          })
          .filter((value: string) => value.length > 0)
          .join(', ');
        return formatted || 'not found';
      }
      if (parsed.status === 'not_found') return 'not found';
      if (record.status === 'service_error') {
        throw new Error(serviceErrorMessage(parsed, 'Email provider service error'));
      }
      throw new Error(
        serviceErrorMessage(parsed, `Email provider error: ${cleanMessage(record.status) || 'unknown'}`),
      );
    }

    case 'find-phone': {
      const parsed = parseFindPhoneResponse(data);
      if (parsed.status === 'found') {
        const formatted = parsed.phones
          .map((phone) => phone.trim())
          .filter(Boolean)
          .join(', ');
        return formatted || 'not found';
      }
      if (parsed.status === 'not_found') return 'not found';
      if (record.status === 'service_error') {
        throw new Error(serviceErrorMessage(parsed, 'Phone provider service error'));
      }
      throw new Error(
        serviceErrorMessage(parsed, `Phone provider error: ${cleanMessage(record.status) || 'unknown'}`),
      );
    }

    case 'find-people': {
      const parsed = parseFindPeopleResponse(data);
      if (parsed.leads.length > 0) {
        return formatLeadText(parsed.leads[0]) || 'not found';
      }
      if (record.error) {
        throw new Error(cleanMessage(parsed.error ?? record.error));
      }
      return 'not found';
    }
  }
}

// ── Execution ─────────────────────────────────────────────────────────────────

/**
 * Build and execute a Provider Mode request for one row, returning the cell
 * string or throwing a clean Error.
 */
export async function executeProviderOption(
  config: ProviderConfig,
  row: Record<string, unknown>,
  deps: ProviderExecutionDeps = {},
): Promise<string> {
  const request = buildProviderRequest(config, row);
  const result = await postProviderRouteJson(request.route, request.body, {
    fetchImpl: deps.fetchImpl,
    baseUrl: deps.baseUrl,
  });
  if (result.error) throw new Error(cleanMessage(result.error));
  return formatProviderResponse(config.option, result.data);
}
