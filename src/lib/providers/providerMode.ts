/**
 * Provider Mode Formula Encoding / Decoding & Execution Helpers
 *
 * Provider Mode stores its selected option and row templates as a formula:
 *   @provider: <option>
 *   <pretty JSON config without the option field>
 *
 * Kept free of path aliases so pure logic can be tested with tsx / node:test.
 */

export type ProviderOption = 'find-people' | 'find-email' | 'find-phone' | 'verify-email';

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

export type ProviderRoute = '/api/find-email' | '/api/find-phone' | '/api/find-people' | '/api/validate-email';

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

const PROVIDER_OPTIONS: readonly ProviderOption[] = [
  'find-people',
  'find-email',
  'find-phone',
  'verify-email',
];

function isProviderOption(value: string): value is ProviderOption {
  return (PROVIDER_OPTIONS as readonly string[]).includes(value);
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function createDefaultProviderConfig(option: ProviderOption = 'find-people'): ProviderConfig {
  switch (option) {
    case 'find-email':
      return { option, firstname: '', lastname: '', domainOrCompany: '' };
    case 'find-phone':
      return { option, lookup: '' };
    case 'verify-email':
      return { option, email: '' };
    case 'find-people':
    default:
      return {
        option: 'find-people',
        jobTitle: '',
        company: '',
        companyDomain: '',
        companyLinkedinId: '',
        location: '',
        keyword: '',
        advancedQuery: '',
      };
  }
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

  switch (option) {
    case 'find-people':
      return {
        option,
        jobTitle: asString(parsed.jobTitle),
        company: asString(parsed.company),
        companyDomain: asString(parsed.companyDomain),
        companyLinkedinId: asString(parsed.companyLinkedinId),
        location: asString(parsed.location),
        keyword: asString(parsed.keyword),
        advancedQuery: asString(parsed.advancedQuery),
      };
    case 'find-email':
      return {
        option,
        firstname: asString(parsed.firstname),
        lastname: asString(parsed.lastname),
        domainOrCompany: asString(parsed.domainOrCompany),
      };
    case 'find-phone':
      return { option, lookup: asString(parsed.lookup) };
    case 'verify-email':
      return { option, email: asString(parsed.email) };
  }
}

// ── Template interpolation ────────────────────────────────────────────────────

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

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

function parseAdvancedQuery(advancedQuery: string): Record<string, unknown> {
  const trimmed = (advancedQuery ?? '').trim();
  if (!trimmed) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error('Advanced query must be valid JSON');
  }
  if (!isPlainObject(parsed)) {
    throw new Error('Advanced query must be a JSON object');
  }
  return parsed;
}

function buildSimplePeopleQuery(config: FindPeopleConfig, row: Record<string, unknown>): Record<string, unknown> {
  const fields: Array<[string, string]> = [
    ['currentJobTitle', config.jobTitle],
    ['currentCompanyName', config.company],
    ['currentCompanyWebsite', config.companyDomain],
    ['currentCompanyId', config.companyLinkedinId],
    ['location', config.location],
    ['keyword', config.keyword],
  ];

  const query: Record<string, unknown> = {};
  for (const [filterKey, template] of fields) {
    const value = interpolateTemplate(template, row);
    if (value) query[filterKey] = { include: [value] };
  }
  return query;
}

function isIncludeFilter(value: unknown): value is { include: unknown[] } {
  return isPlainObject(value) && Array.isArray(value.include);
}

function mergeIncludeFilters(advanced: { include: unknown[] }, simple: { include: unknown[] }): { include: unknown[] } {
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
 * validated by the backend route.
 */
export function validateProviderConfig(config: ProviderConfig): string | null {
  switch (config.option) {
    case 'find-people': {
      let advanced: Record<string, unknown>;
      try {
        advanced = parseAdvancedQuery(config.advancedQuery);
      } catch (err) {
        return err instanceof Error ? err.message : 'Advanced query must be valid JSON';
      }
      const hasSimple = [
        config.jobTitle,
        config.company,
        config.companyDomain,
        config.companyLinkedinId,
        config.location,
        config.keyword,
      ].some((value) => (value ?? '').trim().length > 0);
      const hasAdvanced = Object.keys(advanced).length > 0;
      if (!hasSimple && !hasAdvanced) return 'Find people requires at least one filter';
      return null;
    }
    case 'find-email': {
      if (!config.domainOrCompany.trim()) return 'Find Email requires a domain or company';
      if (!config.firstname.trim() && !config.lastname.trim()) {
        return 'Find Email requires a first name or last name';
      }
      return null;
    }
    case 'find-phone': {
      if (!config.lookup.trim()) return 'Find Phone Number requires an email or profile URL';
      return null;
    }
    case 'verify-email': {
      if (!config.email.trim()) return 'Verify Email requires an email address';
      return null;
    }
  }
}

export function buildProviderRequest(
  config: ProviderConfig,
  row: Record<string, unknown>,
): ProviderRequest {
  const rowData = isPlainObject(row) ? row : {};

  switch (config.option) {
    case 'find-email': {
      return {
        route: '/api/find-email',
        body: {
          firstname: interpolateTemplate(config.firstname, rowData),
          lastname: interpolateTemplate(config.lastname, rowData),
          domainOrCompany: interpolateTemplate(config.domainOrCompany, rowData),
        },
      };
    }

    case 'find-phone': {
      const lookup = interpolateTemplate(config.lookup, rowData);
      if (!lookup) throw new Error('Find Phone Number requires an email or profile URL');
      return {
        route: '/api/find-phone',
        body: lookup.includes('@') ? { email: lookup } : { profileUrl: lookup },
      };
    }

    case 'verify-email': {
      const email = interpolateTemplate(config.email, rowData);
      if (!email) throw new Error('Verify Email requires an email address');
      return { route: '/api/validate-email', body: { email } };
    }

    case 'find-people': {
      // Parse advanced JSON before interpolation so {Column} tokens inside
      // JSON strings cannot corrupt the JSON syntax.
      const advanced = interpolateDeep(parseAdvancedQuery(config.advancedQuery), rowData) as Record<string, unknown>;
      const simple = buildSimplePeopleQuery(config, rowData);
      const query: Record<string, unknown> = { ...advanced };

      for (const [key, simpleFilter] of Object.entries(simple)) {
        const existing = query[key];
        if (existing === undefined) {
          query[key] = simpleFilter;
        } else if (isIncludeFilter(existing) && isIncludeFilter(simpleFilter)) {
          query[key] = mergeIncludeFilters(existing, simpleFilter);
        }
        // Otherwise keep the advanced filter as-is.
      }

      if (Object.keys(query).length === 0) {
        throw new Error('Find people requires at least one filter');
      }

      return {
        route: '/api/find-people',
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
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= MAX_MESSAGE_LENGTH) return text;
  return `${text.slice(0, MAX_MESSAGE_LENGTH - 3)}...`;
}

function responseRecord(data: unknown): Record<string, unknown> {
  return isPlainObject(data) ? data : {};
}

function serviceErrorMessage(data: unknown, fallback: string): string {
  const record = responseRecord(data);
  const rawError = cleanMessage(record.error);
  const rawReason = cleanMessage(record.reason);
  return rawError || rawReason || fallback;
}

function formatLeadText(value: unknown): string {
  const lead = isPlainObject(value) ? value : {};
  const str = (key: string): string => {
    const entry = lead[key];
    return typeof entry === 'string' ? entry.trim() : '';
  };
  const firstName = str('firstName') || str('firstname');
  const lastName = str('lastName') || str('lastname');
  const fullName = str('fullName') || [firstName, lastName].filter(Boolean).join(' ');
  const headline = str('headline');
  const jobTitle = str('jobTitle') || str('lastJobTitle');
  const companyName = str('companyName') || str('lastCompanyName');
  const companyWebsite = str('companyWebsite') || str('lastCompanyWebsite');
  const location = str('location') || str('address');
  const profileUrl = str('profileUrl');

  const lines: string[] = [];
  const titleLine = [fullName, headline || jobTitle].filter(Boolean).join(' — ');
  if (titleLine) lines.push(titleLine);
  if (companyName || companyWebsite) {
    const namePart = companyName || companyWebsite;
    const websitePart = companyName && companyWebsite ? ` (${companyWebsite})` : '';
    lines.push(`Company: ${namePart}${websitePart}`);
  }
  if (location) lines.push(`Location: ${location}`);
  if (profileUrl) lines.push(`LinkedIn: ${profileUrl}`);
  return lines.join('\n');
}

/**
 * Convert a backend provider response into the final cell string.
 */
export function formatProviderResponse(option: ProviderOption, data: unknown): string {
  const record = responseRecord(data);
  switch (option) {
    case 'verify-email': {
      const status = record.status;
      return typeof status === 'string' && status ? status : 'service_error';
    }

    case 'find-email': {
      if (record.status === 'found') {
        const emails = Array.isArray(record.emails) ? record.emails : [];
        return emails
          .map((item: unknown) => {
            if (typeof item === 'string') return `${item} + unknown`;
            if (isPlainObject(item) && typeof item.email === 'string') {
              const status = typeof item.status === 'string' && item.status ? item.status : 'unknown';
              return `${item.email} + ${status}`;
            }
            return '';
          })
          .filter((value: string) => value.length > 0)
          .join(', ');
      }
      if (record.status === 'not_found') return 'not found';
      if (record.status === 'service_error') {
        throw new Error(serviceErrorMessage(record, 'Email provider service error'));
      }
      throw new Error(serviceErrorMessage(record, `Email provider error: ${cleanMessage(record.status) || 'unknown'}`));
    }

    case 'find-phone': {
      if (record.status === 'found') {
        const phones = Array.isArray(record.phones) ? record.phones : [];
        return phones.map((phone: unknown) => String(phone ?? '')).filter(Boolean).join(', ');
      }
      if (record.status === 'not_found') return 'not found';
      if (record.status === 'service_error') {
        throw new Error(serviceErrorMessage(record, 'Phone provider service error'));
      }
      throw new Error(serviceErrorMessage(record, `Phone provider error: ${cleanMessage(record.status) || 'unknown'}`));
    }

    case 'find-people': {
      if (Array.isArray(record.leads) && record.leads.length > 0) {
        return formatLeadText(record.leads[0]) || 'not found';
      }
      if (record.error) {
        throw new Error(cleanMessage(record.error));
      }
      return 'not found';
    }
  }
}

// ── Execution ─────────────────────────────────────────────────────────────────

function resolveBaseUrl(baseUrl?: string): string {
  if (baseUrl && baseUrl.trim()) return baseUrl.trim().replace(/\/+$/, '');
  try {
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      const stored = localStorage.getItem('backend_api_url');
      if (stored && stored.trim()) return stored.trim().replace(/\/+$/, '');
    }
  } catch {
    // Fall through to default when storage is unavailable.
  }
  return 'http://localhost:3000';
}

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
  const fetchImpl = deps.fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : undefined);
  if (!fetchImpl) throw new Error('Fetch is not available in this environment');

  const baseUrl = resolveBaseUrl(deps.baseUrl);
  let res: Response;
  try {
    res = await fetchImpl(`${baseUrl}${request.route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request.body),
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(cleanMessage(`Provider request failed: ${reason}`));
  }

  if (!res.ok) {
    let detail = '';
    try {
      const errorData = await res.json();
      if (isPlainObject(errorData)) {
        detail = cleanMessage(errorData.error || errorData.reason);
      }
    } catch {
      // Non-JSON error bodies fall back to the status line only.
    }
    const statusLine = `Provider request failed (${res.status}${res.statusText ? ` ${res.statusText}` : ''})`;
    throw new Error(cleanMessage(detail ? `${statusLine}: ${detail}` : statusLine));
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new Error('Invalid response from provider service');
  }

  return formatProviderResponse(config.option, data);
}
