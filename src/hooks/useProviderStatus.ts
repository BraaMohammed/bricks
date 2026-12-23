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

export interface ProviderStatusCache {
  providers: ProviderStatusState['providers'];
  loaded: boolean;
  error: string | null;
}

export interface ProviderStatusLoader {
  load: () => Promise<ProviderStatusCache>;
  getCache: () => ProviderStatusCache;
}

const STATUS_TIMEOUT_MS = 5000;

export function normalizeProviderStatusPayload(payload: unknown): ProviderStatusState['providers'] {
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

export async function fetchProviderStatus(): Promise<ProviderStatusCache> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), STATUS_TIMEOUT_MS);

  try {
    const response = await fetch(`${getBackendUrl()}/api/ai/providers/status`, {
      method: 'GET',
      signal: controller.signal,
    });

    if (!response.ok) {
      // A 403 explains how to allow this site, so show the server's message.
      const refusal = response.status === 403
        ? (await response.json()).error
        : undefined;
      return {
        providers: {},
        loaded: false,
        error: refusal ?? `Failed to load provider status (HTTP ${response.status})`,
      };
    }

    const payload = await response.json();
    const providers = normalizeProviderStatusPayload(payload);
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

export function createProviderStatusLoader(
  fetchStatus: () => Promise<ProviderStatusCache> = fetchProviderStatus,
): ProviderStatusLoader {
  let cache: ProviderStatusCache = { providers: {}, loaded: false, error: null };
  let pendingRequest: Promise<ProviderStatusCache> | null = null;

  const load = async (): Promise<ProviderStatusCache> => {
    if (pendingRequest) return pendingRequest;

    pendingRequest = fetchStatus()
      .then((next) => {
        // Only cache successful loads so a transient failure can retry on the
        // next mount or explicit refresh.
        if (next.loaded && !next.error) {
          cache = next;
        }
        return next;
      })
      .catch(() => ({
        providers: {},
        loaded: false,
        error: 'Failed to load provider status',
      }))
      .finally(() => {
        pendingRequest = null;
      });

    return pendingRequest;
  };

  return { load, getCache: () => cache };
}

const providerStatusLoader = createProviderStatusLoader();

export function useProviderStatus(): ProviderStatusState {
  const [state, setState] = useState(() => {
    const cache = providerStatusLoader.getCache();
    return {
      providers: cache.providers,
      loading: !cache.loaded,
      error: cache.error,
    };
  });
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

    const next = await providerStatusLoader.load();
    if (!mountedRef.current || requestIdRef.current !== requestId) return;
    setState({
      providers: next.providers,
      loading: false,
      error: next.error,
    });
  }, []);

  useEffect(() => {
    const cache = providerStatusLoader.getCache();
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
