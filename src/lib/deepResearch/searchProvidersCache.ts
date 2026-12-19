import { getBackendUrl } from '@/lib/deepResearch/backendUrl';
import { createCachedLoader } from '@/lib/deepResearch/cacheLoader';
import { fetchWithTimeout } from '@/lib/deepResearch/fetchWithTimeout';
import type { SearchProviderStatus } from '@/lib/deepResearch/types';

export interface SearchProvidersCache {
  providers: SearchProviderStatus[];
  loaded: boolean;
  error: string | null;
}

const FETCH_TIMEOUT_MS = 8000;

const isProviderStatus = (value: unknown): value is SearchProviderStatus => {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<SearchProviderStatus>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.label === 'string' &&
    typeof candidate.configured === 'boolean' &&
    Array.isArray(candidate.levels)
  );
};

const parseProviders = (payload: unknown): SearchProviderStatus[] => {
  if (!Array.isArray(payload)) throw new Error('Unexpected search providers response.');
  return payload.filter(isProviderStatus);
};

async function fetchProviders(): Promise<SearchProviderStatus[]> {
  const response = await fetchWithTimeout(
    `${getBackendUrl()}/api/deep-research/providers`,
    { method: 'GET' },
    FETCH_TIMEOUT_MS,
  );
  if (!response.ok) {
    throw new Error(`The search providers request failed (${response.status}).`);
  }
  return parseProviders(await response.json());
}

const providerCache = createCachedLoader<SearchProviderStatus[]>(
  [],
  fetchProviders,
  'Failed to load search providers',
);

/**
 * Loads providers; normal loads reuse a successful cache and `force` bypasses
 * it for explicit refresh. Failures propagate and retry can try again.
 */
export async function loadSearchProviders(
  options: { force?: boolean } = {},
): Promise<SearchProvidersCache> {
  const state = await providerCache.load(options);
  return { providers: state.value, loaded: state.loaded, error: state.error };
}

export function getSearchProvidersCache(): SearchProvidersCache {
  const state = providerCache.get();
  return { providers: state.value, loaded: state.loaded, error: state.error };
}
