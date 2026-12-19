import type { ModelDefinition } from '@/lib/constants/aiModels';

export interface StaleModelResolution {
  model: string;
  fellBack: boolean;
}

export interface ModelListLoadingFlags {
  backendChecking?: boolean;
  ollamaChecking?: boolean;
  goLoading?: boolean;
  goError?: boolean;
}

/**
 * Single source of truth for whether a selector's model list is still loading
 * (or failed to load) and therefore must not trigger stale-model fallback yet.
 */
export function isModelListLoading(
  provider: string,
  flags: ModelListLoadingFlags,
): boolean {
  if (provider === 'opencode-go') {
    return Boolean(flags.goLoading || flags.goError);
  }
  if (provider === 'waterfall') return Boolean(flags.backendChecking);
  if (provider === 'ollama') return Boolean(flags.ollamaChecking);
  return false;
}

/**
 * Provider-wide stale-model rule for every model selector. Returns a fallback
 * model when the selected id is not in the authoritative provider model list
 * (after loading finished). Custom free-text providers and empty lists never
 * fallback; a valid or empty selection returns null.
 */
export function resolveStaleModelSelection(params: {
  provider: string;
  selectedModel: string;
  models: ModelDefinition[];
  loading?: boolean;
  preferredDefault?: string;
}): StaleModelResolution | null {
  const { provider, selectedModel, models, loading = false, preferredDefault } = params;
  if (loading) return null;
  if (!provider || provider.startsWith('custom:')) return null;
  if (models.length === 0) return null;
  if (selectedModel && models.some((model) => model.id === selectedModel)) {
    return null;
  }
  const fallback =
    preferredDefault && models.some((model) => model.id === preferredDefault)
      ? preferredDefault
      : models[0].id;
  if (!selectedModel) {
    return { model: fallback, fellBack: false };
  }
  if (fallback === selectedModel) return null;
  return { model: fallback, fellBack: true };
}
