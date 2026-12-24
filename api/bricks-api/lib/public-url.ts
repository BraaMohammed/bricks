import net from 'node:net';
import dns from 'node:dns/promises';
import { Agent } from 'undici';
import { buildFetchHeaders, pickRandomUA } from './fetch-headers';
import { errorMessage, type FetchLike } from './jobs/http';

export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string; family?: number }>>;

export interface PinnedAddress {
  address: string;
  family: number;
}

export type PinnedLookupFn = (
  hostname: string,
  options: { all?: boolean; family?: number | 'IPv4' | 'IPv6' } | undefined,
  callback: (
    error: NodeJS.ErrnoException | null,
    address: string | PinnedAddress[],
    family?: number,
  ) => void,
) => void;

/** Character cap returned by /api/fetch-page unless a caller opts into more. */
export const FETCH_PAGE_DEFAULT_MAX_CONTENT_LENGTH = 8000;
/** Hard ceiling for /api/fetch-page caller-requested content length. */
export const FETCH_PAGE_MAX_CONTENT_LENGTH = 2_000_000;

export function defaultDnsLookup(hostname: string): Promise<Array<{ address: string; family?: number }>> {
  return dns.lookup(hostname, { all: true });
}

function parseIPv4(address: string): number[] | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value < 0 || value > 255) return null;
    bytes.push(value);
  }
  return bytes;
}

function isPublicIPv4Bytes(bytes: readonly number[]): boolean {
  const [a, b, c] = bytes;
  if (a === 0) return false; // 0.0.0.0/8
  if (a === 10) return false; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT 100.64.0.0/10
  if (a === 127) return false; // loopback
  if (a === 169 && b === 254) return false; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false; // RFC1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // special / TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return false; // deprecated 6to4 relay
  if (a === 192 && b === 168) return false; // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
  if (a >= 224) return false; // multicast / reserved / broadcast
  return true;
}

function parseIPv6(address: string): number[] | null {
  let text = address.toLowerCase();
  const zoneIndex = text.indexOf('%');
  if (zoneIndex !== -1) text = text.slice(0, zoneIndex);
  if (!text.includes(':')) return null;

  const lastColon = text.lastIndexOf(':');
  if (text.slice(lastColon + 1).includes('.')) {
    const v4 = parseIPv4(text.slice(lastColon + 1));
    if (!v4) return null;
    const high = ((v4[0] << 8) | v4[1]).toString(16);
    const low = ((v4[2] << 8) | v4[3]).toString(16);
    text = `${text.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const halves = text.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (missing < 0) return null;
  if (halves.length === 1 && missing !== 0) return null;
  const groups =
    halves.length === 2
      ? [...left, ...Array<string>(missing).fill('0'), ...right]
      : left;
  if (groups.length !== 8) return null;
  const bytes: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    const value = parseInt(group, 16);
    bytes.push((value >> 8) & 0xff, value & 0xff);
  }
  return bytes;
}

function isPublicIPv6Bytes(bytes: readonly number[]): boolean {
  const zeroPrefix = (count: number): boolean =>
    bytes.slice(0, count).every((byte) => byte === 0);
  if (zeroPrefix(16)) return false; // ::
  if (zeroPrefix(15) && bytes[15] === 1) return false; // ::1
  if ((bytes[0] & 0xfe) === 0xfc) return false; // ULA fc00::/7
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return false; // link-local fe80::/10
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0xc0) return false; // site-local fec0::/10
  if (bytes[0] === 0xff) return false; // multicast ff00::/8
  if (zeroPrefix(10) && bytes[10] === 0xff && bytes[11] === 0xff) {
    // IPv4-mapped ::ffff:0:0/96
    return isPublicIPv4Bytes([bytes[12], bytes[13], bytes[14], bytes[15]]);
  }
  if (
    zeroPrefix(8) &&
    bytes[8] === 0xff &&
    bytes[9] === 0xff &&
    bytes[10] === 0 &&
    bytes[11] === 0
  ) {
    return false; // IPv4-translatable ::ffff:0:0:0/96
  }
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b) {
    const wellKnownNat64 = bytes.slice(4, 12).every((byte) => byte === 0);
    const localUseNat64 = bytes[4] === 0x00 && bytes[5] === 0x01;
    if (wellKnownNat64 || localUseNat64) return false; // NAT64 64:ff9b::/96 and 64:ff9b:1::/48
  }
  if (zeroPrefix(12)) return false; // deprecated IPv4-compatible ::/96
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) {
    return false; // documentation 2001:db8::/32
  }
  if (bytes[0] === 0x20 && bytes[1] === 0x02) {
    // 6to4 2002::/16 embeds an IPv4 address
    return isPublicIPv4Bytes([bytes[2], bytes[3], bytes[4], bytes[5]]);
  }
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0 && bytes[3] === 0) {
    return false; // Teredo 2001::/32
  }
  return true;
}

/** Returns true only for globally routable IPv4/IPv6 addresses. */
export function isPublicIpAddress(address: string): boolean {
  const trimmed = address.trim();
  if (!trimmed) return false;
  if (trimmed.includes(':')) {
    const bytes = parseIPv6(trimmed);
    return bytes ? isPublicIPv6Bytes(bytes) : false;
  }
  const bytes = parseIPv4(trimmed);
  return bytes ? isPublicIPv4Bytes(bytes) : false;
}

export type PublicUrlResult =
  | { ok: true; url: URL; addresses: PinnedAddress[] }
  | { ok: false; error: string };

function normalizeHostname(hostname: string): string {
  let host = hostname.toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  return host.replace(/\.+$/, '');
}

function toPinnedAddress(address: string): PinnedAddress | null {
  const family = net.isIP(address);
  return family === 4 || family === 6 ? { address, family } : null;
}

/**
 * Builds a node lookup function that only ever returns the addresses already
 * validated as public, binding the socket connection to that DNS answer.
 */
export function createPinnedLookup(addresses: readonly PinnedAddress[]): PinnedLookupFn {
  const pinned: PinnedAddress[] = [];
  for (const { address } of addresses) {
    const family = net.isIP(address);
    if (family === 4 || family === 6) pinned.push({ address, family });
  }
  return (hostname, options, callback) => {
    const familyOption = options?.family;
    const requestedFamily =
      familyOption === 4 || familyOption === 'IPv4'
        ? 4
        : familyOption === 6 || familyOption === 'IPv6'
          ? 6
          : null;
    const candidates = requestedFamily
      ? pinned.filter((entry) => entry.family === requestedFamily)
      : pinned;
    if (candidates.length === 0) {
      const error = new Error(`getaddrinfo ENOTFOUND ${hostname}`) as NodeJS.ErrnoException;
      error.code = 'ENOTFOUND';
      if (options?.all) callback(error, []);
      else callback(error, '');
      return;
    }
    if (options?.all) {
      callback(null, candidates.map((entry) => ({ ...entry })));
      return;
    }
    const [first] = candidates;
    callback(null, first.address, first.family);
  };
}

function createPinnedDispatcher(addresses: readonly PinnedAddress[]): Agent {
  return new Agent({ connect: { lookup: createPinnedLookup(addresses) } });
}

/**
 * Validates that a URL is an absolute http(s) URL without credentials, does not
 * target local/metadata hostnames or private IP literals, and that every DNS
 * answer is publicly routable.
 */
export async function validatePublicUrl(
  rawUrl: string,
  dnsLookup: DnsLookupFn,
): Promise<PublicUrlResult> {
  const trimmed = rawUrl.trim();
  // eslint-disable-next-line no-control-regex -- rejecting control characters is the point
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return { ok: false, error: 'url must be a valid absolute http(s) URL' };
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, error: 'url must be a valid absolute http(s) URL' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: 'url must use http or https' };
  }
  if (url.username || url.password) {
    return { ok: false, error: 'url must not include credentials' };
  }
  const host = normalizeHostname(url.hostname);
  if (!host) return { ok: false, error: 'url must include a hostname' };
  if (host.includes('%')) return { ok: false, error: 'url host must be publicly routable' };
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return { ok: false, error: 'url host is not a public hostname' };
  }

  const ipVersion = net.isIP(host);
  if (ipVersion > 0) {
    if (!isPublicIpAddress(host)) {
      return { ok: false, error: 'url host must be publicly routable' };
    }
    return {
      ok: true,
      url,
      addresses: [{ address: host, family: ipVersion === 6 ? 6 : 4 }],
    };
  }

  let addresses: Array<{ address: string; family?: number }>;
  try {
    addresses = await dnsLookup(host);
  } catch {
    return { ok: false, error: 'url host could not be resolved' };
  }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    return { ok: false, error: 'url host could not be resolved' };
  }
  const pinned: PinnedAddress[] = [];
  for (const entry of addresses) {
    const address = typeof entry === 'string' ? entry : entry?.address;
    if (typeof address !== 'string' || !isPublicIpAddress(address)) {
      return { ok: false, error: 'url host resolves to a non-public address' };
    }
    const pinnedAddress = toPinnedAddress(address);
    if (!pinnedAddress) {
      return { ok: false, error: 'url host resolves to a non-public address' };
    }
    pinned.push(pinnedAddress);
  }
  return { ok: true, url, addresses: pinned };
}

/**
 * Whether a browser page restricted to public content may load this request.
 * Only the host is validated, so long resource URLs are not refused for length.
 */
export async function isPublicPageRequest(
  rawUrl: string,
  dnsLookup: DnsLookupFn,
): Promise<boolean> {
  if (/^(data|blob|about):/i.test(rawUrl)) return true;
  if (!/^https?:\/\//i.test(rawUrl)) return false;
  const { protocol, host } = new URL(rawUrl);
  return (await validatePublicUrl(`${protocol}//${host}/`, dnsLookup)).ok;
}

export type PlainFetchOutcome =
  | { kind: 'ok'; html: string; finalUrl: string }
  | { kind: 'notFound'; status: number }
  | { kind: 'blocked'; error: string }
  | { kind: 'failed'; error: string };

export interface PlainFetchOptions {
  fetchFn: FetchLike;
  dnsLookup: DnsLookupFn;
  timeoutMs?: number;
  maxRedirects?: number;
  maxBytes?: number;
}

const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const PAGE_TIMEOUT_MS = 12_000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

async function readTextCapped(
  response: Response,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const body = response.body as ReadableStream<Uint8Array> | null | undefined;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return { ok: false, error: 'Page response exceeded size limit' };
        }
        chunks.push(value);
      }
    } catch (error) {
      return { ok: false, error: `Failed to read page response: ${errorMessage(error)}` };
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { ok: true, text: new TextDecoder().decode(bytes) };
  }
  try {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      return { ok: false, error: 'Page response exceeded size limit' };
    }
    return { ok: true, text };
  } catch (error) {
    return { ok: false, error: `Failed to read page response: ${errorMessage(error)}` };
  }
}

async function discardResponseBody(response: Response): Promise<void> {
  const body = response.body as ReadableStream<Uint8Array> | null | undefined;
  if (!body || typeof body.cancel !== 'function') return;
  try {
    await body.cancel();
  } catch {
    // The response is being discarded; a locked or already-aborted body is fine.
  }
}

/**
 * Fetches a public HTML page with manual redirects re-validated for SSRF,
 * browser-like headers, a timeout, content-type restriction, and a size cap.
 * Every request resolves DNS once and pins the socket to those validated public
 * addresses so a second, rebinding DNS answer cannot redirect the connection.
 */
export async function plainFetchHtml(
  startUrl: URL,
  options: PlainFetchOptions,
): Promise<PlainFetchOutcome> {
  const timeoutMs = options.timeoutMs ?? PAGE_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;
  const maxBytes = options.maxBytes ?? MAX_PAGE_BYTES;
  const initial = await validatePublicUrl(startUrl.toString(), options.dnsLookup);
  if (!initial.ok) {
    return { kind: 'blocked', error: `URL blocked: ${initial.error}` };
  }
  let validated = initial;

  for (let redirectCount = 0; ; redirectCount += 1) {
    const currentUrl = validated.url.toString();
    const pinDns = net.isIP(normalizeHostname(validated.url.hostname)) === 0;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error('Page fetch timed out'));
    }, timeoutMs);
    let dispatcher: Agent | null = null;
    try {
      let response: Response;
      try {
        if (pinDns) dispatcher = createPinnedDispatcher(validated.addresses);
        const init: RequestInit & { dispatcher?: Agent } = {
          method: 'GET',
          headers: buildFetchHeaders(pickRandomUA(), currentUrl),
          redirect: 'manual',
          signal: controller.signal,
          ...(dispatcher ? { dispatcher } : {}),
        };
        response = await options.fetchFn(currentUrl, init);
      } catch (error) {
        return {
          kind: 'failed',
          error: timedOut
            ? `Page fetch timed out after ${timeoutMs}ms`
            : `Page fetch failed: ${errorMessage(error)}`,
        };
      }

      if (REDIRECT_STATUSES.has(response.status)) {
        await discardResponseBody(response);
        if (redirectCount >= maxRedirects) {
          return { kind: 'blocked', error: `Too many redirects (max ${maxRedirects})` };
        }
        const location = response.headers?.get?.('location') ?? '';
        if (!location) {
          return { kind: 'failed', error: 'Redirect response missing Location header' };
        }
        let next: URL;
        try {
          next = new URL(location, currentUrl);
        } catch {
          return { kind: 'blocked', error: 'Redirect target is not a valid URL' };
        }
        const nextValidated = await validatePublicUrl(next.toString(), options.dnsLookup);
        if (!nextValidated.ok) {
          return { kind: 'blocked', error: `Redirect target blocked: ${nextValidated.error}` };
        }
        validated = nextValidated;
        continue;
      }

      if (response.status === 404 || response.status === 410) {
        await discardResponseBody(response);
        return { kind: 'notFound', status: response.status };
      }
      if (!response.ok) {
        await discardResponseBody(response);
        return { kind: 'failed', error: `Page fetch failed: HTTP ${response.status}` };
      }

      const contentType = (response.headers?.get?.('content-type') ?? '').toLowerCase();
      if (
        contentType &&
        !contentType.includes('text/html') &&
        !contentType.includes('application/xhtml+xml')
      ) {
        await discardResponseBody(response);
        return {
          kind: 'failed',
          error: `Unsupported page content type: ${contentType.split(';')[0].slice(0, 80)}`,
        };
      }
      const contentLength = response.headers?.get?.('content-length');
      if (contentLength) {
        const declared = Number(contentLength);
        if (Number.isFinite(declared) && declared > maxBytes) {
          await discardResponseBody(response);
          return { kind: 'failed', error: 'Page response exceeded size limit' };
        }
      }
      const read = await readTextCapped(response, maxBytes);
      if (!read.ok) {
        return {
          kind: 'failed',
          error: timedOut ? `Page fetch timed out after ${timeoutMs}ms` : read.error,
        };
      }
      return { kind: 'ok', html: read.text, finalUrl: currentUrl };
    } finally {
      clearTimeout(timer);
      if (dispatcher) await dispatcher.destroy().catch(() => undefined);
    }
  }
}

/** Plain fetch of a public page, retried once with another user agent when blocked. */
export async function fetchPublicPage(startUrl: URL): Promise<PlainFetchOutcome> {
  const options = {
    fetchFn: (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init),
    dnsLookup: defaultDnsLookup,
  };
  const first = await plainFetchHtml(startUrl, options);
  if (first.kind === 'failed' && /HTTP (403|429)\b/.test(first.error)) {
    console.warn(`  ⚠️ fetch got a block — retrying with different UA...`);
    return plainFetchHtml(startUrl, options);
  }
  return first;
}
