import { useCallback, useEffect, useRef, useState } from 'react';
import { getBackendUrl } from '@/lib/deepResearch/backendUrl';

export interface ProviderStatusEntry {
  configured: boolean;
  envVar: string | null;
}

export interface ProviderStatusState {
  providers: Record<string, ProviderStatusEntry>;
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
      envVar:
        typeof entry.envVar === 'string' && entry.envVar.trim()
          ? entry.envVar.trim()
          : null,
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
        loaded: false,
        error: `Failed to load provider status (HTTP ${response.status})`,
      };
    }

    const payload = await response.json();
    const providers = normalizeProviders(payload);
    if (Object.keys(providers).length === 0) {
      return { providers: {}, loaded: false, error: 'Provider status response was empty' };
    }

    return { providers, loaded: true, error: null };
  } catch (error) {
    const message = error instanceof Error
      ? error.name === 'AbortError'
        ? 'Provider status request timed out'
        : error.message
      : 'Failed to load provider status';

    return { providers: {}, loaded: false, error: message };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function loadProviderStatus(): Promise<ProviderStatusCache> {
  if (pendingRequest) return pendingRequest;

  pendingRequest = fetchProviderStatus()
    .then((next) => {
      // Only cache successful loads so a transient failure can retry on the
      // next mount or explicit refresh.
      if (next.loaded && !next.error) {
        cache = next;
      }
      return next;
    })
    .catch(() => {
      return { providers: {}, loaded: false, error: 'Failed to load provider status' };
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
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    const requestId = ++requestIdRef.current;
    if (mountedRef.current) {
      setState(previous => ({ ...previous, loading: true, error: null }));
    }

    const next = await loadProviderStatus();
    if (!mountedRef.current || requestIdRef.current !== requestId) return;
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
