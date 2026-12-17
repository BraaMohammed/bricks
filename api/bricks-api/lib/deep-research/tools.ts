/**
 * tools.ts
 *
 * Optional Apollo/Apify tool implementations for the AI Deep Researcher's
 * Search Sub-Agents. Apollo and Apify are exposed by toolDefinitions only when
 * their Research Source is selected AND its credentials are configured; this
 * module exports the Zod input schemas and network helpers invoked through
 * search-sub-agent's tool dispatcher.
 *
 * Every call validates input with its Zod schema, honors caller abort/deadline
 * signals combined with a per-request timeout, caps result payloads, and
 * returns plain JSON-serializable data. Failures come back as `{ error }`;
 * secrets are never logged or returned.
 */

import { z } from 'zod';
import { redactSecrets } from '../redact';

const MAX_APIFY_ITEMS = 25;
const MAX_APOLLO_PEOPLE = 25;
const MAX_ITEM_CHARS = 4_000;
const APIFY_TIMEOUT_MS = 120_000;
const APOLLO_TIMEOUT_MS = 30_000;

export const apifyActorRunInputSchema = z.object({
  actorId: z
    .string()
    .describe('One of the configured APIFY_ACTORS actor ids.'),
  input: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Actor input JSON passed through unchanged.'),
});

export const apolloPeopleSearchInputSchema = z.object({
  q_organization_domains: z
    .string()
    .optional()
    .describe('Organisation domains to search, comma or newline separated.'),
  person_titles: z
    .array(z.string())
    .optional()
    .describe('Job titles to match.'),
  person_locations: z
    .array(z.string())
    .optional()
    .describe('Locations to match.'),
  page: z.number().int().positive().optional().describe('Result page.'),
});

export type ApifyActorRunInput = z.infer<typeof apifyActorRunInputSchema>;
export type ApolloPeopleSearchInput = z.infer<
  typeof apolloPeopleSearchInputSchema
>;

function zodToolParameters(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _schemaVersion, ...parameters } = z.toJSONSchema(
    schema,
  ) as Record<string, unknown>;
  return parameters;
}

export const apifyActorRunParameters = zodToolParameters(
  apifyActorRunInputSchema,
);
export const apolloPeopleSearchParameters = zodToolParameters(
  apolloPeopleSearchInputSchema,
);

export interface ToolCallOptions {
  signal?: AbortSignal;
}

interface PostJsonOptions extends ToolCallOptions {
  headers?: Record<string, string>;
  timeoutMs: number;
  /** Values that must never appear in a returned error message. */
  secrets?: string[];
}

interface PostJsonResult {
  data?: unknown;
  error?: string;
}

function messageOf(error: unknown, secrets: string[] = []): string {
  const message = error instanceof Error ? error.message : String(error);
  return redactSecrets(message || 'Unknown error', secrets);
}

/** Keeps arbitrary actor/profile payloads bounded but JSON-serializable. */
function truncateJsonValue(value: unknown, maxChars: number): unknown {
  let serialized: string;
  try {
    serialized = JSON.stringify(value) ?? 'null';
  } catch {
    return String(value).slice(0, maxChars);
  }
  if (serialized.length <= maxChars) return value;
  return serialized.slice(0, maxChars);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * POSTs JSON without ever throwing. `label` is used in error messages instead
 * of the URL, because Apify carries its token in the query string. The hard
 * per-call timeout is combined with the caller's abort signal.
 */
async function postJson(
  label: string,
  url: string,
  body: unknown,
  options: PostJsonOptions,
): Promise<PostJsonResult> {
  try {
    const timeoutSignal = AbortSignal.timeout(options.timeoutMs);
    const signal = options.signal
      ? AbortSignal.any([timeoutSignal, options.signal])
      : timeoutSignal;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...options.headers,
      },
      body: JSON.stringify(body),
      signal,
    });

    if (!response.ok) {
      return { error: `${label} returned HTTP ${response.status}.` };
    }

    return { data: await response.json() };
  } catch (error) {
    return {
      error: `${label} failed: ${messageOf(error, options.secrets)}`,
    };
  }
}

function configuredApifyActorIds(): string[] {
  return (process.env.APIFY_ACTORS ?? '')
    .split(',')
    .map((actor) => actor.trim())
    .filter(Boolean);
}

export async function runApifyActorRun(
  input: ApifyActorRunInput,
  options: ToolCallOptions = {},
): Promise<{ items: unknown[] } | { error: string }> {
  try {
    const allowed = configuredApifyActorIds();
    const requested = input.actorId.trim();
    if (!allowed.includes(requested)) {
      return {
        error: `Actor "${requested}" is not allowed. Configured actors: ${
          allowed.join(', ') || '(none)'
        }.`,
      };
    }

    const token = process.env.APIFY_API_TOKEN?.trim();
    if (!token) return { error: 'APIFY_API_TOKEN is not configured.' };

    const encodedActorId = requested
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    const secrets = [token, encodeURIComponent(token)];
    const endpoint = `https://api.apify.com/v2/acts/${encodedActorId}/run-sync-get-dataset-items?token=${encodeURIComponent(
      token,
    )}`;
    console.info(
      `[deep-research] apify actor run request: ${redactSecrets(endpoint, secrets)}`,
    );

    const response = await postJson(
      'Apify actor run',
      endpoint,
      input.input ?? {},
      {
        timeoutMs: APIFY_TIMEOUT_MS,
        secrets,
        signal: options.signal,
      },
    );
    if (response.error) return { error: response.error };

    const raw = Array.isArray(response.data) ? response.data : [];
    const items = raw
      .slice(0, MAX_APIFY_ITEMS)
      .map((item) => truncateJsonValue(item, MAX_ITEM_CHARS));

    return { items };
  } catch (error) {
    const token = process.env.APIFY_API_TOKEN?.trim();
    const secrets = token ? [token, encodeURIComponent(token)] : [];
    return { error: messageOf(error, secrets) };
  }
}

export async function runApolloPeopleSearch(
  input: ApolloPeopleSearchInput,
  options: ToolCallOptions = {},
): Promise<{ people: unknown[] } | { error: string }> {
  try {
    const apiKey = process.env.APOLLO_API_KEY?.trim();
    if (!apiKey) return { error: 'APOLLO_API_KEY is not configured.' };

    const body: Record<string, unknown> = {};
    const domains = input.q_organization_domains?.trim();
    if (domains) body.q_organization_domains = domains;

    const titles = input.person_titles
      ?.map((title) => title.trim())
      .filter(Boolean);
    if (titles?.length) body.person_titles = titles;

    const locations = input.person_locations
      ?.map((location) => location.trim())
      .filter(Boolean);
    if (locations?.length) body.person_locations = locations;

    if (input.page) body.page = input.page;

    const response = await postJson(
      'Apollo people search',
      'https://api.apollo.io/api/v1/mixed_people/api_search',
      body,
      {
        headers: { 'x-api-key': apiKey, accept: 'application/json' },
        timeoutMs: APOLLO_TIMEOUT_MS,
        secrets: [apiKey],
        signal: options.signal,
      },
    );
    if (response.error) return { error: response.error };

    const payload = asRecord(response.data);
    const people = Array.isArray(payload.people)
      ? payload.people
          .slice(0, MAX_APOLLO_PEOPLE)
          .map((person) => truncateJsonValue(person, MAX_ITEM_CHARS))
      : [];

    return { people };
  } catch (error) {
    const apiKey = process.env.APOLLO_API_KEY?.trim();
    return { error: messageOf(error, apiKey ? [apiKey] : []) };
  }
}
