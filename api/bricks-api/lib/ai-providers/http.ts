/**
 * Fetch helpers for provider adapters.
 *
 * Requests are no-store and bounded by a timeout that also covers reading the
 * response body. Error messages never include API keys or request bodies:
 * configured keys (raw and URL-encoded) and auth patterns are redacted.
 */

import { collectProviderSecrets, redactErrorDetail } from '../redact';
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

/** Pulls a short, redacted human message out of an upstream error body. */
export function extractErrorMessage(
  text: string,
  secrets: readonly string[] = [],
): string {
  if (!text.trim()) return '';
  const finish = (value: string): string =>
    redactErrorDetail(value, secrets).slice(0, MAX_DETAIL_CHARS);
  try {
    const parsed = JSON.parse(text) as unknown;
    const message = readErrorField(parsed);
    if (message) return finish(message);
  } catch {
    // Fall through to a plain-text excerpt.
  }
  return finish(text.trim());
}

interface ProviderFetchOptions {
  provider: AIProviderId;
  envVar?: string | null;
  /** Additional secret variants (e.g. decomposed URL userinfo/query values). */
  secrets?: readonly string[];
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: unknown;
  timeoutMs: number;
  signal?: AbortSignal;
}

function callerAbortError(provider: AIProviderId): AiProviderError {
  return new AiProviderError(
    `Failed to reach ${provider}: request aborted by caller`,
    502,
    'upstream_error',
    provider,
  );
}

function combineAbortSignals(
  callerSignal: AbortSignal | undefined,
  timeoutSignal: AbortSignal,
): AbortSignal {
  if (!callerSignal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([callerSignal, timeoutSignal]);
  }
  const controller = new AbortController();
  for (const signal of [callerSignal, timeoutSignal]) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      break;
    }
    signal.addEventListener('abort', () => controller.abort(signal.reason), {
      once: true,
    });
  }
  return controller.signal;
}

export async function fetchProviderJson(
  options: ProviderFetchOptions,
): Promise<unknown> {
  const {
    provider,
    envVar,
    url,
    method,
    headers,
    body,
    timeoutMs,
    signal: callerSignal,
  } = options;
  const secrets = [
    ...new Set([
      ...collectProviderSecrets(headers, envVar),
      ...(options.secrets ?? []),
    ]),
  ];
  if (callerSignal?.aborted) throw callerAbortError(provider);

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = combineAbortSignals(callerSignal, timeoutSignal);

  let res: Response;
  let text: string;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Accept: 'application/json',
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      cache: 'no-store',
      signal,
    });
    text = await res.text();
  } catch (error) {
    if (callerSignal?.aborted) throw callerAbortError(provider);
    const timedOut =
      timeoutSignal.aborted ||
      (error instanceof Error &&
        (error.name === 'TimeoutError' || error.name === 'AbortError'));
    const reason = timedOut
      ? `timed out after ${Math.round(timeoutMs / 1000)}s`
      : error instanceof Error
        ? redactErrorDetail(error.message, secrets).slice(0, MAX_DETAIL_CHARS)
        : 'network error';
    throw new AiProviderError(
      `Failed to reach ${provider}: ${reason}`,
      502,
      'upstream_error',
      provider,
    );
  }

  if (!res.ok) {
    const detail =
      extractErrorMessage(text, secrets) ||
      `${res.status} ${res.statusText}`.trim();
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
