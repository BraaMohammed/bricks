import { openCodeGoModels, type ModelDefinition } from '@/lib/constants/aiModels';
import { createCachedLoader } from '@/lib/deepResearch/cacheLoader';
import {
  fetchOpenCodeGoModels,
  getOpenCodeGoStatus,
} from '@/lib/providers/opencodeGo';

export interface OpenCodeGoModelsCache {
  models: ModelDefinition[];
  configured: boolean | null;
  loaded: boolean;
  error: string | null;
}

interface OpenCodeGoModelsValue {
  models: ModelDefinition[];
  configured: boolean | null;
}

const modelsCache = createCachedLoader<OpenCodeGoModelsValue>(
  { models: openCodeGoModels, configured: null },
  async () => {
    const [models, status] = await Promise.all([
      fetchOpenCodeGoModels({ throwOnError: true }),
      getOpenCodeGoStatus({ throwOnError: true }),
    ]);
    return {
      models: models.length > 0 ? models : openCodeGoModels,
      configured: status.configured,
    };
  },
  'Failed to load OpenCode Go models',
);

/**
 * Loads live OpenCode Go models/status. Normal loads reuse the cached value;
 * `force` bypasses it for explicit refresh. Failures propagate and are never
 * cached as loaded, so the UI can surface the error and retry.
 */
export async function loadOpenCodeGoModels(
  options: { force?: boolean } = {},
): Promise<OpenCodeGoModelsCache> {
  const state = await modelsCache.load(options);
  return {
    models: state.value.models,
    configured: state.value.configured,
    loaded: state.loaded,
    error: state.error,
  };
}

export function getOpenCodeGoModelsCache(): OpenCodeGoModelsCache {
  const state = modelsCache.get();
  return {
    models: state.value.models,
    configured: state.value.configured,
    loaded: state.loaded,
    error: state.error,
  };
}
