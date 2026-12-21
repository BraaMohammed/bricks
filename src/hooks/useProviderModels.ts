import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AIProvider,
  ModelDefinition,
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GROQ_MODEL,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OPENCODE_GO_MODEL,
  getProviderModels,
} from '@/lib/constants/aiModels';
import {
  isModelListLoading,
  LIVE_MODEL_PROVIDERS,
  type LiveModelProvider,
} from '@/lib/providers/modelFallback';
import {
  getCachedProviderModels,
  loadProviderModels,
} from '@/lib/providers/providerModelsCache';
import { useOpenCodeGoModels } from '@/hooks/useOpenCodeGoModels';

const NOOP_REFRESH = async (): Promise<void> => {};

export function isLiveProvider(provider: AIProvider): provider is LiveModelProvider {
  return (LIVE_MODEL_PROVIDERS as readonly string[]).includes(provider);
}

/**
 * Preferred default model for providers whose catalog ordering is not the
 * default selection (Anthropic's catalog starts with Opus, for example).
 */
export function getPreferredDefaultModel(provider: AIProvider): string | undefined {
  if (provider === 'opencode-go') return DEFAULT_OPENCODE_GO_MODEL;
  if (provider === 'openai') return DEFAULT_OPENAI_MODEL;
  if (provider === 'gemini') return DEFAULT_GEMINI_MODEL;
  if (provider === 'groq') return DEFAULT_GROQ_MODEL;
  if (provider === 'anthropic') return DEFAULT_ANTHROPIC_MODEL;
  return undefined;
}

/** Resolve the default model for a provider from a candidate model list. */
export function resolveDefaultModel(
  provider: AIProvider,
  models: ModelDefinition[]
): string {
  if (models.length === 0) return '';
  const preferred = getPreferredDefaultModel(provider);
  if (preferred && models.some(model => model.id === preferred)) return preferred;
  return models[0].id;
}

interface ProviderModelsHookState {
  provider: AIProvider;
  models: ModelDefinition[];
  loading: boolean;
  error: string | null;
}

interface UseProviderModelsOptions {
  /**
   * Disables the backend live request (used by legacy browser-key modes that
   * resolve models from the static catalog/client Ollama list instead).
   */
  enabled?: boolean;
}

export function useProviderModels(
  provider: AIProvider,
  options: UseProviderModelsOptions = {},
): {
  models: ModelDefinition[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
} {
  const enabled = options.enabled ?? true;
  const live = enabled && isLiveProvider(provider);
  const staticModels = useMemo(() => getProviderModels(provider), [provider]);
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [state, setState] = useState<ProviderModelsHookState>(() => {
    if (!live) {
      return { provider, models: staticModels, loading: false, error: null };
    }
    const entry = getCachedProviderModels(provider);
    return { provider, models: entry.models, loading: !entry.loaded, error: entry.error };
  });

  useEffect(() => {
    const requestId = ++requestIdRef.current;

    if (!enabled || !isLiveProvider(provider)) {
      setState({ provider, models: getProviderModels(provider), loading: false, error: null });
      return;
    }

    const entry = getCachedProviderModels(provider);
    if (entry.loaded) {
      setState({ provider, models: entry.models, loading: false, error: entry.error });
      return;
    }

    setState({ provider, models: entry.models, loading: true, error: null });
    let cancelled = false;
    void loadProviderModels(provider).then((next) => {
      if (cancelled || requestIdRef.current !== requestId) return;
      setState({ provider, models: next.models, loading: false, error: next.error });
    });
    return () => {
      cancelled = true;
    };
  }, [provider, enabled]);

  const refresh = useCallback(async () => {
    if (!enabled || !isLiveProvider(provider)) return;

    const requestId = ++requestIdRef.current;
    const current = getCachedProviderModels(provider);
    if (mountedRef.current) {
      setState({ provider, models: current.models, loading: true, error: null });
    }

    const next = await loadProviderModels(provider);
    if (!mountedRef.current || requestIdRef.current !== requestId) return;
    setState({ provider, models: next.models, loading: false, error: next.error });
  }, [provider, enabled]);

  const cached = live ? getCachedProviderModels(provider) : null;
  const isCurrent = state.provider === provider;
  const models = isCurrent ? state.models : cached ? cached.models : staticModels;
  const loading = isCurrent ? state.loading : cached ? !cached.loaded : false;
  const error = isCurrent ? state.error : cached ? cached.error : null;

  return { models, loading, error, refresh };
}

/**
 * Where a provider's model catalog is resolved from:
 * - `browser`: legacy client-key modes (static catalog, client Ollama list,
 *   live backend waterfall list, live OpenCode Go).
 * - `backend`: AI Writer Agent (server-side providers, so live backend provider
 *   lists are authoritative, including Ollama and waterfall).
 */
export type ProviderModelSource = 'browser' | 'backend';

export interface ProviderModelOptionsParams {
  modelSource?: ProviderModelSource;
  ollamaModels?: string[];
  backendModels?: ModelDefinition[];
  backendChecking?: boolean;
  ollamaChecking?: boolean;
  /** Pre-resolved static models (for selectors that receive an available list). */
  staticModels?: ModelDefinition[];
}

export interface ProviderModelOptionsResult {
  models: ModelDefinition[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  /**
   * Whether a model selector must hold off stale-model fallback: while a list
   * is loading or failed to load (or while backend/ollama checks run).
   */
  staleFallbackBlocked: boolean;
}

interface HookModelsState {
  models: ModelDefinition[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

export interface ProviderModelOptionsSources extends ProviderModelOptionsParams {
  provider: AIProvider;
  modelSource: ProviderModelSource;
  live: HookModelsState;
  openCodeGo: HookModelsState;
}

/**
 * Pure source policy: only Writer Agent (backend) live providers resolve
 * models from the backend provider endpoints. Legacy browser-key modes keep
 * the static catalog/client Ollama list.
 */
export function usesBackendLiveModels(
  provider: AIProvider,
  modelSource: ProviderModelSource,
): boolean {
  return modelSource === 'backend' && isLiveProvider(provider);
}

/**
 * Resolve the selector-facing model source result from already-loaded hook
 * states. Kept pure so source policy (browser vs backend, live providers,
 * OpenCode Go, static catalog, loading flags) is testable without rendering.
 */
export function resolveProviderModelOptions({
  provider,
  modelSource,
  ollamaModels = [],
  backendModels = [],
  backendChecking = false,
  ollamaChecking = false,
  staticModels,
  live,
  openCodeGo,
}: ProviderModelOptionsSources): ProviderModelOptionsResult {
  if (usesBackendLiveModels(provider, modelSource)) {
    return {
      models: live.models,
      loading: live.loading,
      error: live.error,
      refresh: live.refresh,
      staleFallbackBlocked: isModelListLoading(provider, {
        liveLoading: live.loading,
        liveError: Boolean(live.error),
      }),
    };
  }

  if (provider === 'opencode-go') {
    return {
      models: openCodeGo.models,
      loading: openCodeGo.loading,
      error: openCodeGo.error,
      refresh: openCodeGo.refresh,
      staleFallbackBlocked: openCodeGo.loading || Boolean(openCodeGo.error),
    };
  }

  const models =
    staticModels ?? getProviderModels(provider, ollamaModels, backendModels);
  const loading = isModelListLoading(provider, {
    backendChecking,
    ollamaChecking,
  });

  return {
    models,
    loading,
    error: null,
    refresh: NOOP_REFRESH,
    staleFallbackBlocked: loading,
  };
}

/**
 * Single resolved model source for a provider selector.
 */
export function useProviderModelOptions(
  provider: AIProvider,
  params: ProviderModelOptionsParams = {},
): ProviderModelOptionsResult {
  const {
    modelSource = 'browser',
    ollamaModels,
    backendModels,
    backendChecking,
    ollamaChecking,
    staticModels,
  } = params;
  const live = useProviderModels(provider, {
    enabled: usesBackendLiveModels(provider, modelSource),
  });
  const openCodeGo = useOpenCodeGoModels(provider === 'opencode-go');

  return resolveProviderModelOptions({
    provider,
    modelSource,
    ollamaModels,
    backendModels,
    backendChecking,
    ollamaChecking,
    staticModels,
    live,
    openCodeGo,
  });
}
