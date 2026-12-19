/**
 * Fetch helpers for provider adapters.
 *
 * Requests are no-store and bounded by a timeout that also covers reading the
 * response body. Error messages never include API keys or request bodies:
 * configured keys (raw and URL-encoded) and auth patterns are redacted.
 */

import { redactSecrets } from '../redact';
import { AiProviderError, type AIProviderId } from './types';

const MAX_DETAIL_CHARS = 300;

const AUTH_HEADER_NAMES = new Set([
  'authorization',
  'x-api-key',
  'x-goog-api-key',
  'api-key',
]);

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

function collectProviderSecrets(
  headers: Record<string, string>,
  envVar?: string | null,
): string[] {
  const secrets: string[] = [];
  const addSecret = (value: unknown): void => {
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    if (!trimmed) return;
    secrets.push(trimmed);
    const bearer = /^Bearer\s+(.+)$/i.exec(trimmed);
    if (bearer) {
      const token = bearer[1].trim();
      if (token) secrets.push(token);
    }
  };

  if (envVar) addSecret(process.env[envVar]);
  for (const [name, value] of Object.entries(headers)) {
    if (AUTH_HEADER_NAMES.has(name.toLowerCase())) addSecret(value);
  }
  return secrets;
}

/** Redacts configured secrets and common auth patterns from error text. */
export function redactErrorDetail(
  text: string,
  secrets: readonly string[] = [],
): string {
  return redactSecrets(text, [...secrets])
    .replace(
      /\b(authorization|x-api-key|x-goog-api-key|api[_-]?key)["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|(?:[A-Za-z][A-Za-z0-9_-]*\s+)?[^\s"',;}]+)/gi,
      '$1: [redacted]',
    )
    .replace(
      /\b((?:api[_-]?key|apikey|key|access[_-]?token|token))\s*=\s*[^&\s"'<>]+/gi,
      '$1=[redacted]',
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=%-]+/gi, 'Bearer [redacted]')
    .replace(/\b(?:sk|gsk|pk|rk)[-_][A-Za-z0-9_-]{8,}\b/g, '[redacted]')
    .replace(/\bAIza[0-9A-Za-z_-]{8,}\b/g, '[redacted]');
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
  const secrets = collectProviderSecrets(headers, envVar);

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
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await res.text();
  } catch (error) {
    const timedOut =
      error instanceof Error &&
      (error.name === 'TimeoutError' || error.name === 'AbortError');
    const reason = timedOut
      ? `timed out after ${Math.round(timeoutMs / 1000)}s`
      : error instanceof Error
        ? redactErrorDetail(error.message, secrets)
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
