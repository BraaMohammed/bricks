/**
 * Fetch helper for the OpenCode Go backend proxy. Kept outside the Next route
 * file because Next route modules may only export HTTP handlers and route
 * config (runtime/maxDuration/etc.).
 */

import { readResponseErrorSnippet } from '../http/abortable';

export function upstreamTimeoutMs(): number {
  const raw = process.env.OPENCODE_GO_UPSTREAM_TIMEOUT_MS;
  const parsed = raw !== undefined && raw.trim() !== '' ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 300_000;
}

/** Bounded error-body snippet cap shared by proxy routes. */
export const MAX_UPSTREAM_ERROR_SNIPPET_CHARS = 500;

/**
 * Reads at most `maxChars` from an error response body with a hard 3-second
 * deadline and caller signal, always cancelling the reader.
 */
export async function readBoundedResponseSnippet(
  response: Response,
  maxChars: number = MAX_UPSTREAM_ERROR_SNIPPET_CHARS,
  signal?: AbortSignal,
): Promise<string> {
  return readResponseErrorSnippet(response, {
    maxChars,
    timeoutMs: 3_000,
    signal,
  });
}

export { redactSecrets } from '../redact';

export async function fetchUpstream(
  url: string,
  init: RequestInit,
  timeoutMs: number = upstreamTimeoutMs(),
): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = init.signal
    ? AbortSignal.any([timeoutSignal, init.signal])
    : timeoutSignal;
  return fetch(url, { ...init, signal });
}
