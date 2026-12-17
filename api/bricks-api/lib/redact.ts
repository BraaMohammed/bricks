/**
 * Replaces configured secret values (raw and URL-encoded) in log/error text.
 * Shared by tool error redaction and OpenCode Go proxy error snippets.
 */
export function redactSecrets(text: string, secrets: string[]): string {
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
