import type { JobSearchContext } from '../source';
import { asString, extractApifyItems, fetchJsonOrThrow } from '../http';

type Env = Record<string, string | undefined>;

const APIFY_RUN_SYNC_BASE = 'https://api.apify.com/v2/acts';

/** Resolves the Apify token from APIFY_API_TOKEN with APIFY_API_KEY fallback. */
export function resolveApifyToken(env: Env): string | null {
  return asString(env.APIFY_API_TOKEN) ?? asString(env.APIFY_API_KEY);
}

export const APIFY_MISSING_CONFIG_MESSAGE =
  'APIFY_API_TOKEN (or APIFY_API_KEY) is not configured';

export function apifyRunSyncUrl(actorSlug: string): string {
  return `${APIFY_RUN_SYNC_BASE}/${actorSlug}/run-sync-get-dataset-items?clean=true`;
}

/** Runs an Apify actor synchronously and returns its dataset items. */
export async function runApifyActor(
  ctx: JobSearchContext,
  actorSlug: string,
  input: Record<string, unknown>,
  label: string,
): Promise<unknown[]> {
  const token = resolveApifyToken(ctx.env);
  if (!token) throw new Error(APIFY_MISSING_CONFIG_MESSAGE);
  const payload = await fetchJsonOrThrow(
    ctx.fetchFn,
    apifyRunSyncUrl(actorSlug),
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(input),
      signal: ctx.signal,
    },
    label,
  );
  return extractApifyItems(payload, label);
}
