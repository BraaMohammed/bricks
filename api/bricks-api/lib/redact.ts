/**
 * Shared secret redaction for log/error text.
 *
 * Configured secret values are replaced raw and URL-encoded; common auth
 * header, query-string and token-prefix patterns are replaced without needing
 * to know the secret value.
 */

const AUTH_HEADER_NAMES = new Set([
  'authorization',
  'x-api-key',
  'x-goog-api-key',
  'api-key',
]);

/** Strips ASCII/Unicode C0/C1 control characters without a control regex. */
export function stripControlChars(value: string): string {
  let out = '';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) continue;
    out += value[index];
  }
  return out;
}

function pushSecretVariants(secrets: string[], value: unknown): void {
  if (typeof value !== 'string') return;
  const trimmed = value.trim();
  if (!trimmed) return;
  secrets.push(trimmed);
  const bearer = /^Bearer\s+(.+)$/i.exec(trimmed);
  if (bearer) {
    const token = bearer[1].trim();
    if (token) secrets.push(token);
  }
}

/**
 * Replaces configured secret values (raw and URL-encoded) in log/error text.
 * Shared by tool error redaction, provider error redaction, and the OpenCode
 * Go proxy error snippets.
 */
export function redactSecrets(
  text: string,
  secrets: readonly string[],
): string {
  let result = text;
  for (const secret of secrets) {
    const trimmed = secret?.trim();
    if (!trimmed) continue;
    result = result.split(trimmed).join('[redacted]');
    const encoded = encodeURIComponent(trimmed);
    if (encoded !== trimmed) {
      result = result.split(encoded).join('[redacted]');
    }
  }
  return result;
}

/** Collects configured secret values for the named env vars. */
export function collectEnvSecrets(
  envVars: readonly (string | null | undefined)[],
): string[] {
  const secrets: string[] = [];
  for (const envVar of envVars) {
    if (envVar) pushSecretVariants(secrets, process.env[envVar]);
  }
  return secrets;
}

/** Collects secrets from auth headers and an optional provider env var. */
export function collectProviderSecrets(
  headers: Record<string, string>,
  envVar?: string | null,
): string[] {
  const secrets = collectEnvSecrets([envVar]);
  for (const [name, value] of Object.entries(headers)) {
    if (AUTH_HEADER_NAMES.has(name.toLowerCase())) {
      pushSecretVariants(secrets, value);
    }
  }
  return secrets;
}

/**
 * Redacts configured secrets and common auth/token patterns from error text.
 * Safe to call on untrusted upstream messages, headers and URLs.
 */
export function redactErrorDetail(
  text: string,
  secrets: readonly string[] = [],
): string {
  return redactSecrets(text, secrets)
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
