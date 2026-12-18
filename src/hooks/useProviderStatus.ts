import { useCallback, useEffect, useState } from 'react';
import { getBackendUrl } from '@/lib/deepResearch/backendUrl';

export interface ProviderStatusState {
  providers: Record<string, { configured: boolean; envVar?: string }>;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

interface ProviderStatusCache {
  providers: ProviderStatusState['providers'];
  loaded: boolean;
  error: string | null;
}

const STATUS_TIMEOUT_MS = 5000;

let cache: ProviderStatusCache = { providers: {}, loaded: false, error: null };
let pendingRequest: Promise<ProviderStatusCache> | null = null;

function normalizeProviders(payload: unknown): ProviderStatusState['providers'] {
  if (!payload || typeof payload !== 'object') return {};

  const rawProviders = (payload as { providers?: unknown }).providers;
  if (!rawProviders || typeof rawProviders !== 'object' || Array.isArray(rawProviders)) return {};

  const providers: ProviderStatusState['providers'] = {};
  for (const [id, value] of Object.entries(rawProviders as Record<string, unknown>)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const entry = value as { configured?: unknown; envVar?: unknown };
    providers[id] = {
      configured: Boolean(entry.configured),
      ...(typeof entry.envVar === 'string' && entry.envVar ? { envVar: entry.envVar } : {}),
    };
  }
  return providers;
}

async function fetchProviderStatus(): Promise<ProviderStatusCache> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), STATUS_TIMEOUT_MS);

  try {
    const response = await fetch(`${getBackendUrl()}/api/ai/providers/status`, {
      method: 'GET',
      signal: controller.signal,
    });

    if (!response.ok) {
      return {
        providers: {},
        loaded: true,
        error: `Failed to load provider status (HTTP ${response.status})`,
      };
    }

    const payload = await response.json();
    const providers = normalizeProviders(payload);
    if (Object.keys(providers).length === 0) {
      return { providers: {}, loaded: true, error: 'Provider status response was empty' };
    }

    return { providers, loaded: true, error: null };
  } catch (error) {
    const message = error instanceof Error
      ? error.name === 'AbortError'
        ? 'Provider status request timed out'
        : error.message
      : 'Failed to load provider status';

    return { providers: {}, loaded: true, error: message };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function loadProviderStatus(): Promise<ProviderStatusCache> {
  if (pendingRequest) return pendingRequest;

  pendingRequest = fetchProviderStatus()
    .then((next) => {
      cache = next;
      return next;
    })
    .catch(() => {
      cache = { providers: {}, loaded: true, error: 'Failed to load provider status' };
      return cache;
    })
    .finally(() => {
      pendingRequest = null;
    });

  return pendingRequest;
}

export function useProviderStatus(): ProviderStatusState {
  const [state, setState] = useState(() => ({
    providers: cache.providers,
    loading: !cache.loaded,
    error: cache.error,
  }));

  const refresh = useCallback(async () => {
    setState(previous => ({ ...previous, loading: true, error: null }));

    const next = await loadProviderStatus();
    setState({
      providers: next.providers,
      loading: false,
      error: next.error,
    });
  }, []);

  useEffect(() => {
    if (cache.loaded) {
      setState({
        providers: cache.providers,
        loading: false,
        error: cache.error,
      });
      return;
    }

    void refresh();
  }, [refresh]);

  return { ...state, refresh };
}
