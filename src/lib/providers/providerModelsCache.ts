import { getBackendUrl } from '@/lib/deepResearch/backendUrl';
import { getProviderModels, type ModelDefinition } from '@/lib/constants/aiModels';
import { detectThinkingSupport } from '@/lib/providers/modelCapabilities';
import type { LiveModelProvider } from '@/lib/providers/modelFallback';

const MODELS_TIMEOUT_MS = 8000;

export interface ProviderModelsCacheEntry {
  models: ModelDefinition[];
  loaded: boolean;
  error: string | null;
}

/**
 * Only successful live loads are cached as loaded. Failures return the static
 * fallback models + error to the current hook but stay retryable on the next
 * mount or explicit refresh.
 */
const cache = new Map<LiveModelProvider, ProviderModelsCacheEntry>();
const pendingRequests = new Map<LiveModelProvider, Promise<ProviderModelsCacheEntry>>();

export function getCachedProviderModels(
  provider: LiveModelProvider,
): ProviderModelsCacheEntry {
  const cached = cache.get(provider);
  if (cached) return cached;
  return { models: getProviderModels(provider), loaded: false, error: null };
}

export function extractModelIds(payload: unknown): string[] {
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

export function buildLiveModels(
  provider: LiveModelProvider,
  ids: string[],
): ModelDefinition[] {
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

async function fetchProviderModels(
  provider: LiveModelProvider,
): Promise<ProviderModelsCacheEntry> {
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

export async function loadProviderModels(
  provider: LiveModelProvider,
): Promise<ProviderModelsCacheEntry> {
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
