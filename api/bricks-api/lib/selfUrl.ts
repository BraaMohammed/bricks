/**
 * Base URL the backend uses to call its own HTTP routes.
 *
 * Shared by the provider adapters and Deep Researcher steps so feature
 * modules are not imported from the provider layer.
 */
export function getSelfBaseUrl(): string {
  const raw = process.env.SELF_BASE_URL?.trim() || 'http://127.0.0.1:3000';
  return raw.replace(/\/+$/, '');
}

export function getSelfOrigin(): string {
  return new URL(getSelfBaseUrl()).origin;
}

/** Server-side self-calls must identify themselves to the origin allowlist. */
export function selfRequestHeaders(): Record<string, string> {
  return { Origin: getSelfOrigin() };
}
