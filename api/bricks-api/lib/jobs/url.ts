/**
 * URL helpers for job dedupe keys and clean ATS apply links.
 */

const TRACKING_EXACT = new Set([
  'gh_src',
  'gclid',
  'fbclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'ref',
  'refid',
  'referrer',
  'source',
  'src',
  'trk',
  'tracking',
  'trackingid',
  'igshid',
  'si',
]);

const TRACKING_PREFIXES = ['utm_', 'lever-', 'ashby_', 'hsa_', '_hs'];

export function isTrackingParam(name: string): boolean {
  const lower = name.toLowerCase();
  if (TRACKING_EXACT.has(lower)) return true;
  return TRACKING_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

export function parseHttpUrl(raw: string): URL | null {
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url;
  } catch {
    return null;
  }
}

/** Lowercase hostname without a leading `www.`, or the raw value when unparseable. */
export function urlHostname(raw: string): string {
  try {
    return new URL(raw).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return raw;
  }
}

function removeTrackingParams(url: URL): void {
  const keys = [...url.searchParams.keys()];
  for (const key of keys) {
    if (isTrackingParam(key)) url.searchParams.delete(key);
  }
}

function stripApplySuffix(pathname: string): string {
  return pathname.replace(/\/(application|apply)\/?$/i, '');
}

/** Cleans a tracking-free apply URL, stripping trailing /application or /apply. */
export function cleanAtsApplyUrl(raw: string): string {
  const url = parseHttpUrl(raw);
  if (!url) return raw.trim();
  removeTrackingParams(url);
  url.hash = '';
  url.pathname = stripApplySuffix(url.pathname).replace(/\/+$/, '') || '/';
  return url.toString();
}

/** Canonical URL used only for dedupe keys. */
export function canonicalJobUrl(raw: string): string {
  const trimmed = raw.trim();
  const url = parseHttpUrl(trimmed);
  if (!url) return trimmed.toLowerCase();

  removeTrackingParams(url);
  url.hash = '';
  url.hostname = url.hostname.toLowerCase().replace(/^www\./, '');
  url.pathname = stripApplySuffix(url.pathname).replace(/\/+$/, '') || '/';
  url.searchParams.sort();
  const serialized = url.toString();
  return serialized.endsWith('/') && url.search === '' ? serialized.slice(0, -1) : serialized;
}
