/**
 * Provider capability flags fetched from the backend.
 *
 * The backend exposes only booleans at GET /api/provider-tools; provider API
 * keys stay server-side. Kept alias-free for node:test / tsx.
 */

export interface ProviderCapabilities {
  findPeople: boolean;
  findEmail: boolean;
  findPhone: boolean;
  verifyEmail: boolean;
}

export const DEFAULT_CAPABILITIES: ProviderCapabilities = {
  findPeople: false,
  findEmail: false,
  findPhone: false,
  verifyEmail: false,
};

export interface FetchProviderCapabilitiesOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface ProviderCapabilitiesFetchResult {
  capabilities: ProviderCapabilities;
  error: string | null;
}

const DEFAULT_BACKEND_URL = 'http://localhost:3000';
const DEFAULT_TIMEOUT_MS = 1500;

export function resolveProviderBaseUrl(baseUrl?: string): string {
  if (baseUrl && baseUrl.trim()) return baseUrl.trim().replace(/\/+$/, '');
  try {
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      const stored = localStorage.getItem('backend_api_url');
      if (stored && stored.trim()) return stored.trim().replace(/\/+$/, '');
    }
  } catch {
    // Fall through to default when storage is unavailable.
  }
  return DEFAULT_BACKEND_URL;
}

function defaultCapabilitiesCopy(): ProviderCapabilities {
  return { ...DEFAULT_CAPABILITIES };
}

/**
 * Accept only strict boolean true values; anything else is treated as false.
 */
export function normalizeProviderCapabilities(raw: unknown): ProviderCapabilities {
  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    findPeople: record.findPeople === true,
    findEmail: record.findEmail === true,
    findPhone: record.findPhone === true,
    verifyEmail: record.verifyEmail === true,
  };
}

/**
 * Fetch capability flags and also report a concise failure reason for the UI.
 * Never throws.
 */
export async function fetchProviderCapabilitiesDetailed(
  baseUrl?: string,
  options: FetchProviderCapabilitiesOptions = {},
): Promise<ProviderCapabilitiesFetchResult> {
  const fetchImpl = options.fetchImpl ?? (typeof fetch !== 'undefined' ? fetch : undefined);
  if (!fetchImpl) {
    return { capabilities: defaultCapabilitiesCopy(), error: 'Fetch unavailable' };
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  if (controller && timeoutMs > 0) {
    timer = setTimeout(() => controller.abort(), timeoutMs);
  }

  try {
    const res = await fetchImpl(`${resolveProviderBaseUrl(baseUrl)}/api/provider-tools`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!res || !res.ok) {
      return {
        capabilities: defaultCapabilitiesCopy(),
        error: res ? `Capabilities request failed (${res.status})` : 'Capabilities request failed',
      };
    }

    let data: unknown;
    try {
      data = await res.json();
    } catch {
      return { capabilities: defaultCapabilitiesCopy(), error: 'Invalid capabilities response' };
    }
    return { capabilities: normalizeProviderCapabilities(data), error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      capabilities: defaultCapabilitiesCopy(),
      error: message ? `Capabilities request failed: ${message}` : 'Capabilities request failed',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Fetch normalized provider capabilities. Falls back to all false on any
 * failure and never throws.
 */
export async function fetchProviderCapabilities(
  baseUrl?: string,
  options: FetchProviderCapabilitiesOptions = {},
): Promise<ProviderCapabilities> {
  const { capabilities } = await fetchProviderCapabilitiesDetailed(baseUrl, options);
  return capabilities;
}
