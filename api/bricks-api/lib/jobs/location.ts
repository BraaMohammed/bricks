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
  'africa', 'amer', 'americas', 'anz', 'apac', 'asia', 'benelux', 'dach', 'emea', 'eu', 'europe',
  'european union', 'gcc', 'latam', 'latin america', 'mena', 'middle east', 'nordics',
  'north america', 'oceania', 'remote', 'south america',
]);

/** Intl region codes that are not countries. */
const NOT_COUNTRIES = new Set(['EU', 'EZ', 'QO', 'UN', 'XA', 'XB', 'ZZ']);

const NAME_ALIASES: Record<string, string> = {
  'czech republic': 'CZ',
  turkey: 'TR',
  uae: 'AE',
  'united states of america': 'US',
  usa: 'US',
};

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
          codesByName.set(country.name.toLowerCase(), country.code);
        }
      }
    }
  }
  return NAME_ALIASES[name] ?? codesByName.get(name);
}

export function parseLocation(raw: string): JobLocation {
  const requested = raw.trim();
  const key = requested.toLowerCase().replace(/\s+/g, ' ');
  if (REGIONS.has(key)) return { requested, kind: 'region' };

  const isCode = /^[a-z]{2}$/.test(key);
  const code = isCode ? key.toUpperCase() : codeForName(key);
  const country = code ? countryForCode(code) : null;
  if (!country) return { requested, kind: 'place' };
  return {
    requested,
    kind: 'country',
    countryCode: country.code,
    countryName: isCode ? country.name : requested,
  };
}

export function isWorldwide(location: JobLocation): boolean {
  return WORLDWIDE.has(location.requested.toLowerCase());
}

/** The value for a source whose location filter takes free text. */
export function placeName(location: JobLocation): string {
  return location.countryName ?? location.requested;
}
