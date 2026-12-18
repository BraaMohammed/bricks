/**
 * Fetch helpers for provider adapters.
 *
 * Requests are no-store and bounded by a timeout. Error messages never include
 * API keys or request bodies.
 */

import { AiProviderError, type AIProviderId } from './types';

const MAX_DETAIL_CHARS = 300;

function readErrorField(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const obj = value as Record<string, unknown>;
  const error = obj.error;
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (error && typeof error === 'object') {
    const nested = readErrorField(error);
    if (nested) return nested;
  }
  if (typeof obj.message === 'string' && obj.message.trim()) {
    return obj.message.trim();
  }
  if (typeof obj.detail === 'string' && obj.detail.trim()) {
    return obj.detail.trim();
  }
  return null;
}

/** Pulls a short human message out of an upstream error body. */
export function extractErrorMessage(text: string): string {
  if (!text.trim()) return '';
  try {
    const parsed = JSON.parse(text) as unknown;
    const message = readErrorField(parsed);
    if (message) return message.slice(0, MAX_DETAIL_CHARS);
  } catch {
    // Fall through to a plain-text excerpt.
  }
  return text.trim().slice(0, MAX_DETAIL_CHARS);
}

export interface ProviderFetchOptions {
  provider: AIProviderId;
  envVar?: string | null;
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: unknown;
  timeoutMs: number;
}

export async function fetchProviderJson(
  options: ProviderFetchOptions,
): Promise<unknown> {
  const { provider, envVar, url, method, headers, body, timeoutMs } = options;

  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Accept: 'application/json',
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const timedOut =
      error instanceof Error &&
      (error.name === 'TimeoutError' || error.name === 'AbortError');
    const reason = timedOut
      ? `timed out after ${Math.round(timeoutMs / 1000)}s`
      : error instanceof Error
        ? error.message
        : 'network error';
    throw new AiProviderError(
      `Failed to reach ${provider}: ${reason}`,
      502,
      'upstream_error',
      provider,
    );
  }

  const text = await res.text();
  if (!res.ok) {
    const detail =
      extractErrorMessage(text) || `${res.status} ${res.statusText}`.trim();
    let message = `${provider} request failed (HTTP ${res.status}): ${detail}`;
    if ((res.status === 401 || res.status === 403) && envVar) {
      message += ` Check ${envVar} in api/bricks-api/.env.local.`;
    }
    throw new AiProviderError(message, 502, 'upstream_error', provider);
  }

  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new AiProviderError(
      `${provider} returned a non-JSON response.`,
      502,
      'upstream_error',
      provider,
    );
  }
}
