import { useCallback, useEffect, useState } from 'react';
import {
  getSearchProvidersCache,
  loadSearchProviders,
} from '@/lib/deepResearch/searchProvidersCache';
import type { SearchProviderStatus } from '@/lib/deepResearch/types';

export interface SearchProvidersState {
  providers: SearchProviderStatus[];
  loaded: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

interface ProvidersHookState {
  providers: SearchProviderStatus[];
  loaded: boolean;
  error: string | null;
}

export function useSearchProviders(): SearchProvidersState {
  const [state, setState] = useState<ProvidersHookState>(() => {
    const cache = getSearchProvidersCache();
    return {
      providers: cache.providers,
      loaded: cache.loaded,
      error: cache.error,
    };
  });

  const refresh = useCallback(async () => {
    setState((previous) => ({ ...previous, error: null }));

    try {
      const next = await loadSearchProviders({ force: true });
      setState({
        providers: next.providers,
        loaded: next.loaded,
        error: next.error,
      });
    } catch (error) {
      console.warn('[deep-research] search providers fetch failed:', error);
      setState((previous) => ({
        ...previous,
        loaded: false,
        error: error instanceof Error ? error.message : 'Failed to load search providers',
      }));
    }
  }, []);

  useEffect(() => {
    const cache = getSearchProvidersCache();
    if (cache.loaded) {
      setState({
        providers: cache.providers,
        loaded: true,
        error: cache.error,
      });
      return;
    }

    void refresh();
  }, [refresh]);

  return { ...state, refresh };
}
