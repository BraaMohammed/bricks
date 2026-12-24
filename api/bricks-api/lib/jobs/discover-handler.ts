import type {
  DiscoverJobsRequest,
  JobSourceId,
  PostedWithin,
} from './types';
import {
  DEFAULT_JOB_SOURCES,
  DEFAULT_LIMIT_PER_SOURCE,
  DEFAULT_MAX_QUERIES,
  DEFAULT_POSTED_WITHIN,
  JOB_SOURCE_IDS,
  MAX_LIMIT_PER_SOURCE,
  MAX_LOCATION_LENGTH,
  MAX_LOCATIONS,
  MAX_MAX_QUERIES,
  MAX_QUERY_LENGTH,
  MIN_LIMIT_PER_SOURCE,
  POSTED_WITHIN_VALUES,
} from './types';
import { asRecord, errorMessage, redactJobErrorText } from './http';
import { stripControlChars } from '../redact';
import { QuerySyntaxError, parseQuery } from './query';
import { discoverJobs, type JobDiscoveryDeps } from './discover';
import { jsonResponse, parseJsonBody } from '../provider-tools/http';

export type DiscoverValidationResult =
  | { ok: true; value: DiscoverJobsRequest }
  | { ok: false; error: string };

/** Validates and normalizes a POST /api/jobs/discover JSON body. */
export function validateDiscoverRequest(body: unknown): DiscoverValidationResult {
  const record = asRecord(body);
  if (!record) {
    return { ok: false, error: 'Request body must be a JSON object' };
  }

  const queryRaw = record.query;
  if (typeof queryRaw !== 'string' || !queryRaw.trim()) {
    return { ok: false, error: 'query is required and must be a non-empty string' };
  }
  const query = queryRaw.trim();
  if (query.length > MAX_QUERY_LENGTH) {
    return { ok: false, error: `query must be at most ${MAX_QUERY_LENGTH} characters` };
  }
  try {
    parseQuery(query);
  } catch (error) {
    if (error instanceof QuerySyntaxError) {
      return { ok: false, error: `Invalid query: ${error.message}` };
    }
    throw error;
  }

  let postedWithin: PostedWithin = DEFAULT_POSTED_WITHIN;
  if (record.postedWithin !== undefined) {
    if (
      typeof record.postedWithin !== 'string' ||
      !(POSTED_WITHIN_VALUES as readonly string[]).includes(record.postedWithin)
    ) {
      return {
        ok: false,
        error: `postedWithin must be one of: ${POSTED_WITHIN_VALUES.join(', ')}`,
      };
    }
    postedWithin = record.postedWithin as PostedWithin;
  }

  let sources: JobSourceId[] = [...DEFAULT_JOB_SOURCES];
  if (record.sources !== undefined) {
    const rawSources = record.sources;
    if (!Array.isArray(rawSources) || rawSources.length === 0) {
      return { ok: false, error: 'sources must be a non-empty array of source names' };
    }
    let includeAll = false;
    const requested = new Set<JobSourceId>();
    for (const entry of rawSources) {
      if (typeof entry !== 'string') {
        return { ok: false, error: 'sources must contain only strings' };
      }
      if (entry === 'all') {
        includeAll = true;
        continue;
      }
      if (!(JOB_SOURCE_IDS as readonly string[]).includes(entry)) {
        return {
          ok: false,
          error: `Unknown source "${entry}". Valid sources: ${JOB_SOURCE_IDS.join(', ')}, all`,
        };
      }
      requested.add(entry as JobSourceId);
    }
    sources = includeAll
      ? [...JOB_SOURCE_IDS]
      : JOB_SOURCE_IDS.filter((id) => requested.has(id));
  }

  let limitPerSource = DEFAULT_LIMIT_PER_SOURCE;
  if (record.limitPerSource !== undefined) {
    const rawLimit = record.limitPerSource;
    if (typeof rawLimit !== 'number' || !Number.isFinite(rawLimit)) {
      return { ok: false, error: 'limitPerSource must be a number' };
    }
    limitPerSource = Math.min(
      MAX_LIMIT_PER_SOURCE,
      Math.max(MIN_LIMIT_PER_SOURCE, Math.floor(rawLimit)),
    );
  }

  let remote = false;
  if (record.remote !== undefined) {
    if (typeof record.remote !== 'boolean') {
      return { ok: false, error: 'remote must be a boolean' };
    }
    remote = record.remote;
  }

  let maxQueries = DEFAULT_MAX_QUERIES;
  if (record.maxQueries !== undefined) {
    const rawMax = record.maxQueries;
    if (typeof rawMax !== 'number' || !Number.isFinite(rawMax)) {
      return { ok: false, error: 'maxQueries must be a number' };
    }
    maxQueries = Math.min(MAX_MAX_QUERIES, Math.max(1, Math.floor(rawMax)));
  }

  const rawLocations = record.locations ?? [];
  if (!Array.isArray(rawLocations)) {
    return { ok: false, error: 'locations must be an array of names' };
  }
  if (record.country !== undefined && typeof record.country !== 'string') {
    return { ok: false, error: 'country must be a string' };
  }
  // `country` is the older single-value form of `locations`, with the same limits.
  const country = record.country?.trim();
  const names: unknown[] = country ? [...rawLocations, country] : rawLocations;
  if (names.length > MAX_LOCATIONS) {
    return { ok: false, error: `locations and country take at most ${MAX_LOCATIONS} names` };
  }
  const locations = new Map<string, string>();
  for (const entry of names) {
    // Line breaks become spaces before the other control characters are dropped.
    const name =
      typeof entry === 'string'
        ? stripControlChars(entry.replace(/\s+/g, ' ')).replace(/ +/g, ' ').trim()
        : '';
    if (!name || name.length > MAX_LOCATION_LENGTH) {
      return {
        ok: false,
        error: `locations must be non-empty names of at most ${MAX_LOCATION_LENGTH} characters`,
      };
    }
    const key = name.toLowerCase();
    if (!locations.has(key)) locations.set(key, name);
  }

  return {
    ok: true,
    value: {
      query,
      postedWithin,
      sources,
      limitPerSource,
      remote,
      locations: [...locations.values()],
      maxQueries,
    },
  };
}

/** Creates a POST handler with injectable dependencies for tests. */
export function createDiscoverJobsHandler(
  deps: JobDiscoveryDeps = {},
): (request: Request) => Promise<Response> {
  return async function handleDiscoverJobs(request: Request): Promise<Response> {
    const parsed = await parseJsonBody(request);
    if (!parsed.ok) {
      return jsonResponse({ error: 'Invalid or empty JSON request body' }, 400);
    }
    const validated = validateDiscoverRequest(parsed.body);
    if (!validated.ok) {
      return jsonResponse({ error: validated.error }, 400);
    }
    try {
      const result = await discoverJobs(validated.value, { ...deps, signal: request.signal });
      return jsonResponse(result, 200);
    } catch (error) {
      const env = deps.env ?? process.env;
      const message = redactJobErrorText(errorMessage(error), env);
      console.error(`[jobs/discover] status=500 error=${message}`);
      return jsonResponse({ error: `Job discovery failed: ${message}` }, 500);
    }
  };
}

export const handleDiscoverJobs = createDiscoverJobsHandler();
