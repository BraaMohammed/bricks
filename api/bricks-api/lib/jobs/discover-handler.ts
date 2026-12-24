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
  MIN_LIMIT_PER_SOURCE,
  POSTED_WITHIN_VALUES,
} from './types';
import { asRecord, errorMessage, redactJobErrorText } from './http';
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

  const locations: string[] = [];
  if (record.locations !== undefined) {
    const rawLocations = record.locations;
    if (!Array.isArray(rawLocations) || rawLocations.length > MAX_LOCATIONS) {
      return { ok: false, error: `locations must be an array of at most ${MAX_LOCATIONS} names` };
    }
    for (const entry of rawLocations) {
      if (typeof entry !== 'string' || !entry.trim() || entry.length > MAX_LOCATION_LENGTH) {
        return { ok: false, error: 'locations must contain only non-empty names' };
      }
      locations.push(entry.trim());
    }
  }
  // `country` is the older single-value form of `locations`.
  if (record.country !== undefined) {
    if (typeof record.country !== 'string') {
      return { ok: false, error: 'country must be a string' };
    }
    const trimmed = record.country.trim();
    if (trimmed && !locations.some((name) => name.toLowerCase() === trimmed.toLowerCase())) {
      locations.push(trimmed);
    }
  }

  return {
    ok: true,
    value: {
      query,
      postedWithin,
      sources,
      limitPerSource,
      remote,
      locations,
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
      const result = await discoverJobs(validated.value, deps);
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
