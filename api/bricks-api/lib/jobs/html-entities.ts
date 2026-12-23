const NAMED_ENTITIES = new Map<string, string>([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', '\u00a0'],
  ['ndash', '\u2013'],
  ['mdash', '\u2014'],
  ['rsquo', '\u2019'],
  ['lsquo', '\u2018'],
  ['ldquo', '\u201c'],
  ['rdquo', '\u201d'],
  ['hellip', '\u2026'],
]);

function decodeNumericEntity(codeText: string, radix: number): string | null {
  const code = parseInt(codeText, radix);
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return null;
  if (code >= 0xd800 && code <= 0xdfff) return null;
  return String.fromCodePoint(code);
}

/**
 * Decodes HTML character references exactly once. Single-pass replacement means
 * `&amp;lt;` becomes `&lt;`, never `<`, so escaped upstream HTML is not double-decoded.
 */
export function decodeHtmlEntitiesOnce(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (match, body: string) => {
    if (body[0] === '#') {
      const isHex = body[1] === 'x' || body[1] === 'X';
      const decoded = isHex
        ? decodeNumericEntity(body.slice(2), 16)
        : decodeNumericEntity(body.slice(1), 10);
      return decoded ?? match;
    }
    const named = NAMED_ENTITIES.get(body.toLowerCase());
    return named ?? match;
  });
}
