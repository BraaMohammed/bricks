import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getBackendUrl } from '@/lib/deepResearch/backendUrl';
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
import { detectThinkingSupport } from '@/lib/providers/modelCapabilities';
import {
  isModelListLoading,
  LIVE_MODEL_PROVIDERS,
  type LiveModelProvider,
} from '@/lib/providers/modelFallback';
import { useOpenCodeGoModels } from '@/hooks/useOpenCodeGoModels';

export type LiveProvider = LiveModelProvider;

const MODELS_TIMEOUT_MS = 8000;
const NOOP_REFRESH = async (): Promise<void> => {};

export function isLiveProvider(provider: AIProvider): provider is LiveProvider {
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

interface ProviderModelsCacheEntry {
  models: ModelDefinition[];
  loaded: boolean;
  error: string | null;
}

/**
 * Only successful live loads are cached as loaded. Failures return the static
 * fallback models + error to the current hook but stay retryable on the next
 * mount or explicit refresh.
 */
const cache = new Map<LiveProvider, ProviderModelsCacheEntry>();
const pendingRequests = new Map<LiveProvider, Promise<ProviderModelsCacheEntry>>();

function getCacheEntry(provider: LiveProvider): ProviderModelsCacheEntry {
  const cached = cache.get(provider);
  if (cached) return cached;
  return { models: getProviderModels(provider), loaded: false, error: null };
}

function extractModelIds(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object') return [];

  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];

  return data
    .map((entry) => {
      if (typeof entry === 'string') return entry;
      if (entry && typeof entry === 'object') {
        const id = (entry as { id?: unknown }).id;
        return typeof id === 'string' ? id : null;
      }
      return null;
    })
    .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
}

function toDisplayName(id: string): string {
  return id
    .replace(/[-_.]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function buildLiveModels(provider: LiveProvider, ids: string[]): ModelDefinition[] {
  const staticModels = getProviderModels(provider);
  const staticById = new Map(staticModels.map(model => [model.id, model]));
  const seen = new Set<string>();
  const models: ModelDefinition[] = [];

  for (const rawId of ids) {
    const id = rawId.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const known = staticById.get(id);
    if (known) {
      models.push({ ...known });
    } else if (provider === 'ollama') {
      models.push({
        id,
        name: id,
        supportsThinking: detectThinkingSupport(id),
        cost: 'Free (Local)',
      });
    } else {
      models.push({
        id,
        name: toDisplayName(id),
        supportsThinking: detectThinkingSupport(id),
        cost: 'Live',
      });
    }
  }

  return models;
}

async function fetchProviderModels(provider: LiveProvider): Promise<ProviderModelsCacheEntry> {
  const staticModels = getProviderModels(provider);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), MODELS_TIMEOUT_MS);

  try {
    const response = await fetch(`${getBackendUrl()}/api/ai/providers/${provider}/models`, {
      method: 'GET',
      signal: controller.signal,
    });

    if (!response.ok) {
      let message = `Failed to load ${provider} models (HTTP ${response.status})`;
      try {
        const errorPayload = (await response.json()) as {
          error?: unknown;
          message?: unknown;
        };
        const nestedError = errorPayload?.error;
        const serverMessage =
          typeof nestedError === 'string'
            ? nestedError
            : nestedError && typeof nestedError === 'object' &&
                typeof (nestedError as { message?: unknown }).message === 'string'
              ? (nestedError as { message: string }).message
              : typeof errorPayload?.message === 'string'
                ? errorPayload.message
                : null;
        if (serverMessage?.trim()) message = serverMessage.trim();
      } catch {
        // Fall back to the HTTP status message when the body is not JSON.
      }
      return {
        models: staticModels,
        loaded: false,
        error: message,
      };
    }

    const payload = await response.json();
    const models = buildLiveModels(provider, extractModelIds(payload));
    if (models.length === 0) {
      return {
        models: staticModels,
        loaded: false,
        error: `No live models returned for ${provider}`,
      };
    }

    return { models, loaded: true, error: null };
  } catch (error) {
    const message = error instanceof Error
      ? error.name === 'AbortError'
        ? `${provider} model request timed out`
        : error.message
      : `Failed to load ${provider} models`;

    return { models: staticModels, loaded: false, error: message };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function loadProviderModels(provider: LiveProvider): Promise<ProviderModelsCacheEntry> {
  const pending = pendingRequests.get(provider);
  if (pending) return pending;

  const request = fetchProviderModels(provider)
    .then((entry) => {
      if (entry.loaded && !entry.error) {
        cache.set(provider, entry);
      } else {
        // Do not keep a failed load cached as loaded; retry on next mount/refresh.
        cache.delete(provider);
      }
      return entry;
    })
    .catch(() => {
      cache.delete(provider);
      return {
        models: getProviderModels(provider),
        loaded: false,
        error: `Failed to load ${provider} models`,
      };
    })
    .finally(() => {
      pendingRequests.delete(provider);
    });

  pendingRequests.set(provider, request);
  return request;
}

interface ProviderModelsHookState {
  provider: AIProvider;
  models: ModelDefinition[];
  loading: boolean;
  error: string | null;
}

export interface UseProviderModelsOptions {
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
    const entry = getCacheEntry(provider);
    return { provider, models: entry.models, loading: !entry.loaded, error: entry.error };
  });

  useEffect(() => {
    const requestId = ++requestIdRef.current;

    if (!enabled || !isLiveProvider(provider)) {
      setState({ provider, models: getProviderModels(provider), loading: false, error: null });
      return;
    }

    const entry = getCacheEntry(provider);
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
    const current = getCacheEntry(provider);
    if (mountedRef.current) {
      setState({ provider, models: current.models, loading: true, error: null });
    }

    const next = await loadProviderModels(provider);
    if (!mountedRef.current || requestIdRef.current !== requestId) return;
    setState({ provider, models: next.models, loading: false, error: next.error });
  }, [provider, enabled]);

  const cached = live ? getCacheEntry(provider) : null;
  const isCurrent = state.provider === provider;
  const models = isCurrent ? state.models : cached ? cached.models : staticModels;
  const loading = isCurrent ? state.loading : cached ? !cached.loaded : false;
  const error = isCurrent ? state.error : cached ? cached.error : null;

  return { models, loading, error, refresh };
}

export interface ProviderModelOptionsParams {
  ollamaModels?: string[];
  backendModels?: ModelDefinition[];
  backendChecking?: boolean;
  ollamaChecking?: boolean;
  /** Pre-resolved static models (for selectors that receive an available list). */
  staticModels?: ModelDefinition[];
  /**
   * AI Writer Agent only: resolve openai/gemini/groq/anthropic from the backend
   * live provider lists and surface backend errors/retries. Legacy browser-key
   * modes keep using the static catalog silently.
   */
  liveModelsFromBackend?: boolean;
  /**
   * AI Writer Agent only: resolve Ollama from the backend live list using the
   * backend's OLLAMA_BASE_URL. Legacy/global modes keep using the client
   * Ollama list (localStorage base URL).
   */
  ollamaFromBackend?: boolean;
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

/**
 * Single resolved model source for a provider.
 *
 * Legacy browser-key editors use the static catalog, live backend waterfall
 * list, client Ollama list, and live OpenCode Go models. Only the AI Writer
 * Agent opts into backend provider model lists (`liveModelsFromBackend` and
 * `ollamaFromBackend`) because its execution resolves providers server-side.
 */
export function useProviderModelOptions(
  provider: AIProvider,
  params: ProviderModelOptionsParams = {},
): ProviderModelOptionsResult {
  const {
    ollamaModels = [],
    backendModels = [],
    backendChecking = false,
    ollamaChecking = false,
    staticModels,
    liveModelsFromBackend = false,
    ollamaFromBackend = false,
  } = params;
  const isOllama = provider === 'ollama';
  const useBackendLive =
    isLiveProvider(provider) &&
    (isOllama ? ollamaFromBackend : liveModelsFromBackend);
  const live = useProviderModels(provider, { enabled: useBackendLive });
  const openCodeGo = useOpenCodeGoModels(provider === 'opencode-go');

  if (useBackendLive) {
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
