/**
 * Classifies a client-supplied location so each source can apply it in its own
 * terms. Nothing here assumes where the client is or wants to work.
 */

export interface JobLocation {
  /** The client's own wording, trimmed. */
  requested: string;
  /** `place` is anything that is neither a country nor a region: a city, a state. */
  kind: 'country' | 'region' | 'place';
  /** ISO 3166-1 alpha-2 code, for countries. */
  countryCode?: string;
  /** The client's wording, or the English name when they sent a code. */
  countryName?: string;
}

const WORLDWIDE = new Set(['anywhere', 'global', 'worldwide']);

/** Multi-country areas that country and city lookups ignore or misread. */
const REGIONS = new Set([
  ...WORLDWIDE,
  'africa', 'amer', 'americas', 'anz', 'apac', 'asia', 'balkans', 'baltics', 'benelux',
  'caribbean', 'cee', 'central america', 'central asia', 'central europe', 'dach', 'east africa',
  'east asia', 'eastern europe', 'eea', 'emea', 'eu', 'europe', 'european union', 'gcc', 'iberia',
  'latam', 'latin america', 'mea', 'mena', 'middle east', 'nordics', 'north africa',
  'north america', 'northern europe', 'oceania', 'remote', 'scandinavia', 'south america',
  'south asia', 'south east asia', 'southeast asia', 'southern europe', 'west africa',
  'western europe',
]);

/** Intl region codes that are not countries. */
const NOT_COUNTRIES = new Set(['EU', 'EZ', 'QO', 'UN', 'XA', 'XB', 'ZZ']);

/** Spellings `Intl` does not use, keyed like `nameKey` output. */
const NAME_ALIASES = new Map([
  ['britain', 'GB'],
  ['burma', 'MM'],
  ['czech republic', 'CZ'],
  ['great britain', 'GB'],
  ['holland', 'NL'],
  ['ivory coast', 'CI'],
  ['palestine', 'PS'],
  ['turkey', 'TR'],
  ['uae', 'AE'],
  ['uk', 'GB'],
  ['united states of america', 'US'],
  ['us', 'US'],
  ['usa', 'US'],
]);

/** One spelling for names that differ only in punctuation or filler words. */
function nameKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/[-\s]+/g, ' ')
    .trim()
    .replace(/^the /, '')
    .replace(/\bsaint /g, 'st ')
    .replace(/ and /g, ' & ');
}

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });

function countryForCode(code: string): { code: string; name: string } | null {
  // Canonicalization maps aliases and retired codes (UK, DD) onto current ones.
  const canonical = Intl.getCanonicalLocales(`und-${code}`)[0].split('-')[1];
  if (!canonical || NOT_COUNTRIES.has(canonical)) return null;
  const name = regionNames.of(canonical);
  return name && name !== canonical ? { code: canonical, name } : null;
}

let codesByName: Map<string, string> | undefined;

function codeForName(name: string): string | undefined {
  if (!codesByName) {
    codesByName = new Map();
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    for (const first of letters) {
      for (const second of letters) {
        const country = countryForCode(first + second);
        if (country?.code === first + second) {
          // Also without the qualifier `Intl` adds: "Myanmar (Burma)", "Hong Kong SAR China".
          const short = country.name.replace(/ \([^)]*\)| SAR China$/g, '');
          for (const spelling of [country.name, short]) {
            codesByName.set(nameKey(spelling), country.code);
          }
        }
      }
    }
  }
  return NAME_ALIASES.get(name) ?? codesByName.get(name);
}

/** "United States (US)" and "Egypt (remote)" still name just the country. */
function withoutRedundantQualifier(name: string): string {
  const [, base, qualifier] = /^([^(]+?) *\(([^)]*)\)$/.exec(name) ?? [];
  const code = base ? codeForName(nameKey(base)) : undefined;
  if (!code) return name;
  const inner = nameKey(qualifier);
  const redundant = inner === 'remote' || inner === code.toLowerCase() || codeForName(inner) === code;
  return redundant ? base : name;
}

export function parseLocation(raw: string): JobLocation {
  const requested = raw.trim();
  const name = withoutRedundantQualifier(requested);
  const key = nameKey(name);
  if (REGIONS.has(key)) return { requested, kind: 'region' };

  // Only a bare two-letter entry is a code: "L.A." is not Laos.
  const isCode = /^[a-z]{2}$/i.test(name);
  const code = isCode ? name.toUpperCase() : codeForName(key);
  const country = code ? countryForCode(code) : null;
  if (!country) return { requested, kind: 'place' };
  return {
    requested,
    kind: 'country',
    countryCode: country.code,
    countryName: isCode ? country.name : name,
  };
}

export function isWorldwide(location: JobLocation): boolean {
  return WORLDWIDE.has(nameKey(location.requested));
}

/** The value for a source whose location filter takes free text. */
export function placeName(location: JobLocation): string {
  return location.countryName ?? location.requested;
}
