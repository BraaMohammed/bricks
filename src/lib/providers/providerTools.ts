/**
 * Provider Tools for Vercel AI SDK
 *
 * Wraps the bricks-api provider routes and exposes only the tools whose
 * capabilities are enabled (read from GET /api/provider-tools). Provider API
 * keys stay server-side.
 */

import { tool } from 'ai';
import { z } from 'zod';
import {
  DEFAULT_CAPABILITIES,
  normalizeProviderCapabilities,
  resolveProviderBaseUrl,
  type ProviderCapabilities,
} from './providerCapabilities';

// ── Return types ──────────────────────────────────────────────────────────────

export interface ValidateEmailResult {
  email: string;
  status: 'valid' | 'invalid' | 'catch_all' | 'service_error';
  service: string;
  reason: string;
  error: string | null;
}

export interface FindEmailCandidate {
  email: string;
  status: string;
  certainty: string;
  mxProvider?: string;
}

export interface FindEmailResult {
  emails: FindEmailCandidate[];
  status: 'found' | 'not_found' | 'service_error';
  service: string;
  reason: string;
  error: string | null;
}

export interface FindPhoneResult {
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

export interface FindPeopleResult {
  leads: NormalizedLead[];
  total: number;
  pagination: { size?: number; token?: string } | null;
  service: string;
  error: string | null;
}

interface RouteCallResult {
  data: unknown;
  error: string | null;
  status: number | null;
  reached: boolean;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

async function postProviderRoute(path: string, body: Record<string, unknown>): Promise<RouteCallResult> {
  try {
    const res = await fetch(`${resolveProviderBaseUrl()}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }

    if (!res.ok) {
      const record = asRecord(data);
      const detail =
        (typeof record.error === 'string' && record.error.trim()) ||
        (typeof record.reason === 'string' && record.reason.trim()) ||
        `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`;
      return { data, error: detail, status: res.status, reached: true };
    }

    return { data, error: null, status: res.status, reached: true };
  } catch (err) {
    return {
      data: null,
      error: err instanceof Error ? err.message : String(err),
      status: null,
      reached: false,
    };
  }
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.length > 0 ? value : fallback;
}

function normalizeLead(value: unknown): NormalizedLead {
  const lead = asRecord(value);
  const str = (key: string): string => (typeof lead[key] === 'string' ? (lead[key] as string) : '');
  return {
    fullName: str('fullName'),
    firstName: str('firstName'),
    lastName: str('lastName'),
    headline: str('headline'),
    profileUrl: str('profileUrl'),
    jobTitle: str('jobTitle'),
    companyName: str('companyName'),
    companyWebsite: str('companyWebsite'),
    companyLinkedin: str('companyLinkedin'),
    location: str('location'),
  };
}

// ── Tool definitions ──────────────────────────────────────────────────────────

const validateEmailTool = tool({
  description: `Verify whether an email address is deliverable. Use this before returning or relying on an email address.

Status meanings — act on them exactly as described:
- "valid"         → Confirmed deliverable. Use this email.
- "invalid"       → Confirmed does NOT exist. Stop trying this email; try a different pattern or candidate.
- "catch_all"     → Domain accepts all emails, so this specific address cannot be confirmed. Usually safe for cold outreach if the pattern follows normal naming conventions (first.last@company.com, f.last@company.com, etc.). Use your judgment.
- "service_error" → Validation is temporarily unavailable or disabled. Do not keep retrying the same address; decide based on context or report the issue.`,
  inputSchema: z.object({
    email: z.string().email().describe('The email address to validate.'),
  }),
  execute: async ({ email }): Promise<ValidateEmailResult> => {
    const result = await postProviderRoute('/api/validate-email', { email });
    if (result.error) {
      return {
        email,
        status: 'service_error',
        service: result.reached ? 'route_error' : 'network_error',
        reason: result.error,
        error: result.error,
      };
    }
    const data = asRecord(result.data);
    const status = data?.status;
    return {
      email: asString(data?.email, email),
      status:
        status === 'valid' || status === 'invalid' || status === 'catch_all' || status === 'service_error'
          ? status
          : 'service_error',
      service: asString(data?.service, 'unknown'),
      reason: asString(data?.reason),
      error: typeof data?.error === 'string' ? data.error : null,
    };
  },
});

const findEmailTool = tool({
  description: `Find a person's professional email address using configured data providers. Use this when you have a person's name and/or company domain and want real email candidates instead of guessing patterns. Provide domainOrCompany (a domain like acme.com or a company name); include firstname and/or lastname when known.

Status meanings:
- "found"         → emails contains candidate addresses ordered best first, each with an email, normalized status (verified, catch_all, risky, invalid, or unknown), and certainty.
- "not_found"     → Providers returned no email for these inputs. Try different inputs or web search.
- "service_error" → Providers are unavailable or disabled; error holds the reason.`,
  inputSchema: z
    .object({
      firstname: z.string().optional().describe('First name of the person, if known.'),
      lastname: z.string().optional().describe('Last name of the person, if known.'),
      domainOrCompany: z.string().describe('Company domain (e.g. acme.com) or company name.'),
    })
    .superRefine((value, ctx) => {
      if (!value.domainOrCompany.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['domainOrCompany'],
          message: 'domainOrCompany must be a non-empty string',
        });
      }
      const hasName = [value.firstname, value.lastname].some(
        (name) => typeof name === 'string' && name.trim().length > 0,
      );
      if (!hasName) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['firstname'],
          message: 'At least one of firstname or lastname is required',
        });
      }
    }),
  execute: async ({ firstname, lastname, domainOrCompany }): Promise<FindEmailResult> => {
    const result = await postProviderRoute('/api/find-email', {
      ...(firstname !== undefined ? { firstname } : {}),
      ...(lastname !== undefined ? { lastname } : {}),
      domainOrCompany,
    });
    if (result.error) {
      return {
        emails: [],
        status: 'service_error',
        service: result.reached ? 'route_error' : 'network_error',
        reason: result.error,
        error: result.error,
      };
    }
    const data = asRecord(result.data);
    const emails: FindEmailCandidate[] = Array.isArray(data.emails)
      ? data.emails
          .filter((item: unknown): item is Record<string, unknown> => (
            !!item
            && typeof item === 'object'
            && !Array.isArray(item)
            && typeof (item as Record<string, unknown>).email === 'string'
          ))
          .map((item) => ({
            email: String(item.email),
            status: typeof item.status === 'string' ? item.status : 'unknown',
            certainty: asString(item.certainty),
            ...(typeof item.mxProvider === 'string' ? { mxProvider: item.mxProvider } : {}),
          }))
      : [];
    const status = data?.status;
    return {
      emails,
      status: status === 'found' || status === 'not_found' || status === 'service_error' ? status : 'service_error',
      service: asString(data?.service, 'unknown'),
      reason: asString(data?.reason),
      error: typeof data?.error === 'string' ? data.error : null,
    };
  },
});

const findPhoneTool = tool({
  description: `Find phone numbers for a person from a work email or a public profile URL using configured data providers. Provide exactly one of email or profileUrl — never both.

Status meanings:
- "found"         → phones contains the phone numbers found.
- "not_found"     → No phone numbers were found for this input.
- "service_error" → Providers are unavailable or disabled; error holds the reason.`,
  inputSchema: z
    .object({
      email: z.string().email().optional().describe('Work email address. Provide exactly one of email or profileUrl.'),
      profileUrl: z.string().optional().describe('Public profile URL (e.g. LinkedIn). Provide exactly one of email or profileUrl.'),
    })
    .superRefine((value, ctx) => {
      const hasEmail = typeof value.email === 'string' && value.email.trim().length > 0;
      const hasProfileUrl = typeof value.profileUrl === 'string' && value.profileUrl.trim().length > 0;
      if (hasEmail && hasProfileUrl) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['profileUrl'],
          message: 'Provide exactly one of email or profileUrl',
        });
      } else if (!hasEmail && !hasProfileUrl) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['email'],
          message: 'Provide one of email or profileUrl',
        });
      }
    }),
  execute: async ({ email, profileUrl }): Promise<FindPhoneResult> => {
    const result = await postProviderRoute('/api/find-phone', {
      ...(email !== undefined ? { email } : {}),
      ...(profileUrl !== undefined ? { profileUrl } : {}),
    });
    if (result.error) {
      return {
        phones: [],
        status: 'service_error',
        service: result.reached ? 'route_error' : 'network_error',
        reason: result.error,
        error: result.error,
      };
    }
    const data = asRecord(result.data);
    const phones = Array.isArray(data?.phones) ? data.phones.map((phone: unknown) => String(phone)) : [];
    const status = data?.status;
    return {
      phones,
      status: status === 'found' || status === 'not_found' || status === 'service_error' ? status : 'service_error',
      service: asString(data?.service, 'unknown'),
      reason: asString(data?.reason),
      error: typeof data?.error === 'string' ? data.error : null,
    };
  },
});

const findPeopleTool = tool({
  description: `Search configured B2B people data providers with structured filters. Use this when you need to discover people matching criteria such as job title, company, location, or keyword. The query object uses provider filter syntax, for example {"currentCompanyName":{"include":["Acme"]},"currentJobTitle":{"include":["CEO"]}}; pass the full filter schema you need. Page size defaults to 10 (max 25); pass pagination.token from a previous response to fetch the next page.

Returns normalized leads (fullName, firstName, lastName, headline, profileUrl, jobTitle, companyName, companyWebsite, companyLinkedin, location), total count, pagination ({ token, size } or null), service, and error. If providers are unavailable or disabled, error holds the reason and leads is empty.`,
  inputSchema: z
    .object({
      query: z.record(z.unknown()).describe('Non-empty provider filter object, e.g. {"currentCompanyName":{"include":["Acme"]}}.'),
      pagination: z
        .object({
          token: z.string().optional().describe('Pagination token from a previous find_people response.'),
          size: z.number().int().min(1).max(25).optional().describe('Results per page (1-25, default 10).'),
        })
        .optional()
        .describe('Optional pagination settings.'),
    })
    .superRefine((value, ctx) => {
      if (Object.keys(value.query).length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['query'],
          message: 'query must be a non-empty object',
        });
      }
    }),
  execute: async ({ query, pagination }): Promise<FindPeopleResult> => {
    const result = await postProviderRoute('/api/find-people', {
      query,
      ...(pagination ? { pagination } : {}),
    });
    if (result.error) {
      return {
        leads: [],
        total: 0,
        pagination: null,
        service: result.reached ? 'route_error' : 'network_error',
        error: result.error,
      };
    }
    const data = asRecord(result.data);
    const leads = Array.isArray(data.leads)
      ? data.leads
          .filter((item: unknown): item is Record<string, unknown> => (
            !!item && typeof item === 'object' && !Array.isArray(item)
          ))
          .map((item) => normalizeLead(item))
      : [];
    return {
      leads,
      total: typeof data?.total === 'number' ? data.total : leads.length,
      pagination:
        data?.pagination && typeof data.pagination === 'object'
          ? (data.pagination as { size?: number; token?: string })
          : null,
      service: asString(data?.service, 'unknown'),
      error: typeof data?.error === 'string' ? data.error : null,
    };
  },
});

export type ProviderToolName = 'validate_email' | 'find_email' | 'find_phone' | 'find_people';

const PROVIDER_TOOL_ORDER: ReadonlyArray<{
  name: ProviderToolName;
  capability: keyof ProviderCapabilities;
}> = [
  { name: 'validate_email', capability: 'verifyEmail' },
  { name: 'find_email', capability: 'findEmail' },
  { name: 'find_phone', capability: 'findPhone' },
  { name: 'find_people', capability: 'findPeople' },
];

/**
 * One-line guidance used in agent system prompts for each provider tool.
 */
export const PROVIDER_TOOL_GUIDANCE: Record<ProviderToolName, string> = {
  validate_email: 'validate_email — verify whether an email address is deliverable.',
  find_email: "find_email — find a person's professional email from their name and company/domain.",
  find_phone: 'find_phone — find phone numbers from a work email or public profile URL.',
  find_people: 'find_people — search people by structured filters (job title, company, location, keyword).',
};

/**
 * Names of the provider tools enabled by the given capability flags.
 */
export function getAvailableProviderToolNames(
  capabilities: ProviderCapabilities = DEFAULT_CAPABILITIES,
): ProviderToolName[] {
  const caps = normalizeProviderCapabilities(capabilities);
  return PROVIDER_TOOL_ORDER.filter(({ capability }) => caps[capability]).map(({ name }) => name);
}

/**
 * Build only the provider tools whose capabilities are enabled.
 */
export function buildProviderTools(capabilities: ProviderCapabilities = DEFAULT_CAPABILITIES) {
  const caps = normalizeProviderCapabilities(capabilities);
  return {
    ...(caps.verifyEmail ? { validate_email: validateEmailTool } : {}),
    ...(caps.findEmail ? { find_email: findEmailTool } : {}),
    ...(caps.findPhone ? { find_phone: findPhoneTool } : {}),
    ...(caps.findPeople ? { find_people: findPeopleTool } : {}),
  };
}

export type ProviderTools = ReturnType<typeof buildProviderTools>;
