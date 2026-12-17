import { useCallback, useEffect, useState } from 'react';
import type { ModelDefinition } from '@/lib/constants/aiModels';
import {
  getOpenCodeGoModelsCache,
  loadOpenCodeGoModels,
} from '@/lib/providers/openCodeGoModelsCache';

export interface OpenCodeGoModelsState {
  models: ModelDefinition[];
  configured: boolean | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

interface OpenCodeGoModelsHookState {
  models: ModelDefinition[];
  configured: boolean | null;
  loading: boolean;
  error: string | null;
  /** True once a live load attempt has settled (success or error). */
  settled: boolean;
}

export function useOpenCodeGoModels(enabled: boolean = true): OpenCodeGoModelsState {
  const [state, setState] = useState<OpenCodeGoModelsHookState>(() => {
    const cache = getOpenCodeGoModelsCache();
    return {
      models: cache.models,
      configured: cache.configured,
      loading: enabled && !cache.loaded,
      error: cache.error,
      settled: cache.loaded,
    };
  });

  const refresh = useCallback(async () => {
    setState((previous) => ({ ...previous, loading: true, error: null }));

    try {
      const next = await loadOpenCodeGoModels({ force: true });
      setState({
        models: next.models,
        configured: next.configured,
        loading: false,
        error: null,
        settled: true,
      });
    } catch (error) {
      console.warn('[deep-research] OpenCode Go models fetch failed:', error);
      setState((previous) => ({
        ...previous,
        loading: false,
        settled: true,
        error:
          error instanceof Error
            ? error.message
            : 'Failed to load OpenCode Go models',
      }));
    }
  }, []);

  useEffect(() => {
    const cache = getOpenCodeGoModelsCache();
    if (!enabled) {
      setState((previous) => {
        if (!previous.loading && previous.settled === cache.loaded) {
          return previous;
        }
        return { ...previous, loading: false, settled: cache.loaded };
      });
      return;
    }

    if (cache.loaded) {
      setState({
        models: cache.models,
        configured: cache.configured,
        loading: false,
        error: cache.error,
        settled: true,
      });
      return;
    }

    void refresh();
  }, [refresh, enabled]);

  return {
    ...state,
    // Enabling the provider must report loading=true during the transition
    // render, before the refresh effect runs, until live models settle.
    loading: enabled ? state.loading || !state.settled : false,
    refresh,
  };
}
