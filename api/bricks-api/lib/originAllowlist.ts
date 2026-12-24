import { getSelfBaseUrl } from './selfUrl';

const LOCAL_UI_ORIGINS = ['http://localhost:8080', 'http://127.0.0.1:8080'];

function parseOrigin(entry: string): string | null {
  try {
    const url = new URL(entry.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
  } catch {
    // Not a URL (for example `*` or `null`), so it can never be allowed.
    return null;
  }
}

/**
 * Origins that may call the API: the local UI, the API itself (server-side
 * self-calls) and whatever the operator listed in BRICKS_ALLOWED_ORIGINS.
 */
export function isAllowedOrigin(origin: string): boolean {
  const configured = (process.env.BRICKS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map(parseOrigin);
  // Parsed like a configured entry: a scheme-less SELF_BASE_URL would
  // otherwise yield "null", which any sandboxed page can send.
  const self = parseOrigin(getSelfBaseUrl());
  return [...LOCAL_UI_ORIGINS, self, ...configured].includes(origin);
}
