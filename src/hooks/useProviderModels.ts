import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getBackendUrl } from '@/lib/deepResearch/backendUrl';
import {
  AIProvider,
  ModelDefinition,
  getProviderModels,
} from '@/lib/constants/aiModels';

export type LiveProvider = 'openai' | 'gemini' | 'groq' | 'anthropic';

const LIVE_PROVIDERS: readonly LiveProvider[] = ['openai', 'gemini', 'groq', 'anthropic'];
const MODELS_TIMEOUT_MS = 8000;

export function isLiveProvider(provider: AIProvider): provider is LiveProvider {
  return (LIVE_PROVIDERS as readonly string[]).includes(provider);
}

interface ProviderModelsCacheEntry {
  models: ModelDefinition[];
  loaded: boolean;
  error: string | null;
}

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

function inferThinkingSupport(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  if (
    lower.includes('claude') ||
    lower.includes('gpt-6') ||
    lower.includes('thinking') ||
    lower.includes('reasoning')
  ) {
    return true;
  }
  return /(?:^|[/-])o[1-9](?:$|[-.])/.test(lower);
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
    models.push(
      known
        ? { ...known }
        : {
            id,
            name: toDisplayName(id),
            supportsThinking: inferThinkingSupport(id),
            cost: 'Live',
          }
    );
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
      return {
        models: staticModels,
        loaded: true,
        error: `Failed to load ${provider} models (HTTP ${response.status})`,
      };
    }

    const payload = await response.json();
    const models = buildLiveModels(provider, extractModelIds(payload));
    if (models.length === 0) {
      return {
        models: staticModels,
        loaded: true,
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

    return { models: staticModels, loaded: true, error: message };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function loadProviderModels(provider: LiveProvider): Promise<ProviderModelsCacheEntry> {
  const pending = pendingRequests.get(provider);
  if (pending) return pending;

  const request = fetchProviderModels(provider)
    .then((entry) => {
      cache.set(provider, entry);
      return entry;
    })
    .catch(() => {
      const fallback: ProviderModelsCacheEntry = {
        models: getProviderModels(provider),
        loaded: true,
        error: `Failed to load ${provider} models`,
      };
      cache.set(provider, fallback);
      return fallback;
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

export function useProviderModels(provider: AIProvider): {
  models: ModelDefinition[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
} {
  const live = isLiveProvider(provider);
  const staticModels = useMemo(() => getProviderModels(provider), [provider]);
  const requestIdRef = useRef(0);

  const [state, setState] = useState<ProviderModelsHookState>(() => {
    if (!live) {
      return { provider, models: staticModels, loading: false, error: null };
    }
    const entry = getCacheEntry(provider);
    return { provider, models: entry.models, loading: !entry.loaded, error: entry.error };
  });

  useEffect(() => {
    const requestId = ++requestIdRef.current;

    if (!isLiveProvider(provider)) {
      setState({ provider, models: getProviderModels(provider), loading: false, error: null });
      return;
    }

    const entry = getCacheEntry(provider);
    if (entry.loaded) {
      setState({ provider, models: entry.models, loading: false, error: entry.error });
      return;
    }

    setState({ provider, models: entry.models, loading: true, error: null });
    void loadProviderModels(provider).then((next) => {
      if (requestIdRef.current !== requestId) return;
      setState({ provider, models: next.models, loading: false, error: next.error });
    });
  }, [provider]);

  const refresh = useCallback(async () => {
    if (!isLiveProvider(provider)) return;

    const requestId = ++requestIdRef.current;
    const current = getCacheEntry(provider);
    setState({ provider, models: current.models, loading: true, error: null });

    const next = await loadProviderModels(provider);
    if (requestIdRef.current !== requestId) return;
    setState({ provider, models: next.models, loading: false, error: next.error });
  }, [provider]);

  const cached = live ? getCacheEntry(provider) : null;
  const isCurrent = state.provider === provider;
  const models = isCurrent ? state.models : cached ? cached.models : staticModels;
  const loading = isCurrent ? state.loading : cached ? !cached.loaded : false;
  const error = isCurrent ? state.error : cached ? cached.error : null;

  return { models, loading, error, refresh };
}
