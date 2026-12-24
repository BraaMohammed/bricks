/**
 * Boolean job query parser, evaluator, and native-recall simplifier.
 *
 * Grammar (case-insensitive, precedence NOT > AND > OR):
 *   or      := and ( OR and )*
 *   and     := not ( ( AND | implicit ) not )*
 *   not     := ( NOT | - ) not | primary
 *   primary := term | "phrase" | ( or )
 *
 * Plain terms use word-boundary matching; quoted phrases use substring
 * matching. Matching strips HTML tags and decodes basic entities first.
 */

import { decodeHtmlEntitiesOnce } from './html-entities';

export class QuerySyntaxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuerySyntaxError';
  }
}

export type QueryNode =
  | { type: 'term'; value: string }
  | { type: 'phrase'; value: string }
  | { type: 'not'; child: QueryNode }
  | { type: 'and'; left: QueryNode; right: QueryNode }
  | { type: 'or'; left: QueryNode; right: QueryNode };

type Token =
  | { type: 'term'; value: string }
  | { type: 'phrase'; value: string }
  | { type: 'and' }
  | { type: 'or' }
  | { type: 'not' }
  | { type: 'lparen' }
  | { type: 'rparen' }
  | { type: 'eof' };

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;

  while (index < input.length) {
    const ch = input[index];
    if (/\s/.test(ch)) {
      index += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      index += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      index += 1;
      continue;
    }
    if (ch === '"') {
      index += 1;
      let phrase = '';
      let closed = false;
      while (index < input.length) {
        const c = input[index];
        if (c === '\\' && index + 1 < input.length) {
          phrase += input[index + 1];
          index += 2;
          continue;
        }
        if (c === '"') {
          closed = true;
          index += 1;
          break;
        }
        phrase += c;
        index += 1;
      }
      if (!closed) {
        throw new QuerySyntaxError('Unterminated quoted phrase');
      }
      const normalized = phrase.toLowerCase().replace(/\s+/g, ' ').trim();
      if (!normalized) {
        throw new QuerySyntaxError('Quoted phrase cannot be empty');
      }
      tokens.push({ type: 'phrase', value: normalized });
      continue;
    }
    if (ch === '-') {
      const next = input[index + 1];
      if (next === undefined || /\s/.test(next)) {
        throw new QuerySyntaxError('"-" must be followed by a term, phrase, or group');
      }
      tokens.push({ type: 'not' });
      index += 1;
      continue;
    }

    let word = '';
    while (index < input.length) {
      const c = input[index];
      if (/\s/.test(c) || c === '(' || c === ')' || c === '"') break;
      word += c;
      index += 1;
    }
    const upper = word.toUpperCase();
    if (upper === 'AND') tokens.push({ type: 'and' });
    else if (upper === 'OR') tokens.push({ type: 'or' });
    else if (upper === 'NOT') tokens.push({ type: 'not' });
    else tokens.push({ type: 'term', value: word.toLowerCase() });
  }

  tokens.push({ type: 'eof' });
  return tokens;
}

export function parseQuery(input: string): QueryNode {
  if (typeof input !== 'string' || !input.trim()) {
    throw new QuerySyntaxError('Query cannot be empty');
  }
  const tokens = tokenize(input);
  let position = 0;

  const peek = (): Token => tokens[position];
  const consume = (): Token => tokens[position++];

  const isPrimaryStart = (token: Token): boolean =>
    token.type === 'term' ||
    token.type === 'phrase' ||
    token.type === 'lparen' ||
    token.type === 'not';

  const parsePrimary = (): QueryNode => {
    const token = consume();
    if (token.type === 'term') return { type: 'term', value: token.value };
    if (token.type === 'phrase') return { type: 'phrase', value: token.value };
    if (token.type === 'lparen') {
      const next = peek();
      if (next.type === 'rparen') {
        throw new QuerySyntaxError('Empty parentheses');
      }
      const expression = parseOr();
      const closing = consume();
      if (closing.type !== 'rparen') {
        throw new QuerySyntaxError('Missing closing parenthesis');
      }
      return expression;
    }
    if (token.type === 'rparen') {
      throw new QuerySyntaxError('Unexpected ")"');
    }
    if (token.type === 'and' || token.type === 'or') {
      throw new QuerySyntaxError(`Unexpected operator "${token.type.toUpperCase()}"`);
    }
    if (token.type === 'not') {
      throw new QuerySyntaxError('Expected a term after NOT');
    }
    throw new QuerySyntaxError('Unexpected end of query');
  };

  const parseNot = (): QueryNode => {
    const token = peek();
    if (token.type === 'not') {
      consume();
      const next = peek();
      if (!isPrimaryStart(next)) {
        throw new QuerySyntaxError('Expected a term, phrase, or group after NOT');
      }
      return { type: 'not', child: parseNot() };
    }
    return parsePrimary();
  };

  const parseAnd = (): QueryNode => {
    let left = parseNot();
    for (;;) {
      const token = peek();
      if (token.type === 'and') {
        consume();
        if (!isPrimaryStart(peek())) {
          throw new QuerySyntaxError('Expected a term, phrase, or group after AND');
        }
        left = { type: 'and', left, right: parseNot() };
        continue;
      }
      if (isPrimaryStart(token)) {
        left = { type: 'and', left, right: parseNot() };
        continue;
      }
      break;
    }
    return left;
  };

  const parseOr = (): QueryNode => {
    let left = parseAnd();
    while (peek().type === 'or') {
      consume();
      if (!isPrimaryStart(peek())) {
        throw new QuerySyntaxError('Expected a term, phrase, or group after OR');
      }
      left = { type: 'or', left, right: parseAnd() };
    }
    return left;
  };

  const ast = parseOr();
  const trailing = peek();
  if (trailing.type !== 'eof') {
    if (trailing.type === 'rparen') throw new QuerySyntaxError('Unexpected ")"');
    if (trailing.type === 'and' || trailing.type === 'or') {
      throw new QuerySyntaxError(`Unexpected operator "${trailing.type.toUpperCase()}"`);
    }
    throw new QuerySyntaxError('Unexpected end of query');
  }
  return ast;
}

function stripHtmlTags(value: string): string {
  const parts: string[] = [];
  let position = 0;
  for (;;) {
    const open = value.indexOf('<', position);
    if (open === -1) {
      parts.push(value.slice(position));
      break;
    }
    const close = value.indexOf('>', open + 1);
    if (close === -1) {
      parts.push(value.slice(position));
      break;
    }
    parts.push(value.slice(position, open), ' ');
    position = close + 1;
  }
  return parts.join('');
}

/** Strips HTML tags, decodes entities, lowercases, and collapses whitespace. */
export function normalizeSearchText(value: string): string {
  return decodeHtmlEntitiesOnce(stripHtmlTags(value))
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export interface TermPatternCache {
  get(term: string): RegExp;
  readonly size: number;
}

/**
 * Bounded LRU cache for compiled term regexes so user-supplied queries cannot
 * grow a process-wide cache without limit. Overlong terms are compiled uncached.
 */
export function createTermPatternCache(
  maxEntries = 256,
  maxTermLength = 256,
): TermPatternCache {
  const cache = new Map<string, RegExp>();
  const build = (term: string): RegExp => {
    const startsWord = /^[a-z0-9]/.test(term);
    const endsWord = /[a-z0-9]$/.test(term);
    const prefix = startsWord ? '(?<![a-z0-9])' : '';
    const suffix = endsWord ? '(?![a-z0-9])' : '';
    return new RegExp(`${prefix}${escapeRegExp(term)}${suffix}`);
  };
  return {
    get(term: string): RegExp {
      if (term.length > maxTermLength) return build(term);
      const cached = cache.get(term);
      if (cached) {
        cache.delete(term);
        cache.set(term, cached);
        return cached;
      }
      const pattern = build(term);
      if (cache.size >= maxEntries) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(term, pattern);
      return pattern;
    },
    get size(): number {
      return cache.size;
    },
  };
}

const termPatternCache = createTermPatternCache();

function termPattern(term: string): RegExp {
  return termPatternCache.get(term);
}

function evaluate(node: QueryNode, normalizedText: string): boolean {
  switch (node.type) {
    case 'term':
      return termPattern(node.value).test(normalizedText);
    case 'phrase':
      return normalizedText.includes(node.value);
    case 'not':
      return !evaluate(node.child, normalizedText);
    case 'and':
      return evaluate(node.left, normalizedText) && evaluate(node.right, normalizedText);
    case 'or':
      return evaluate(node.left, normalizedText) || evaluate(node.right, normalizedText);
  }
}

/** Evaluates a parsed query against raw text (HTML tags/entities are stripped first). */
export function matchesQuery(node: QueryNode, text: string): boolean {
  return evaluate(node, normalizeSearchText(text));
}

function collectPositiveValues(node: QueryNode, values: string[]): void {
  switch (node.type) {
    case 'term':
    case 'phrase':
      values.push(node.value);
      return;
    case 'not':
      return;
    case 'and':
    case 'or':
      collectPositiveValues(node.left, values);
      collectPositiveValues(node.right, values);
      return;
  }
}

function ensureAst(query: string | QueryNode): QueryNode {
  return typeof query === 'string' ? parseQuery(query) : query;
}

/** Positive terms/phrases from the query in order, deduped case-insensitively. */
export function positiveQueryTerms(query: string | QueryNode): string[] {
  const raw: string[] = [];
  collectPositiveValues(ensureAst(query), raw);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of raw) {
    if (seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

/**
 * Simplified positive query string for source-native search recall.
 * Operators and NOT branches are stripped; multi-word phrases stay quoted.
 */
export function simplifiedQuery(query: string | QueryNode): string {
  return positiveQueryTerms(query)
    .map((value) => (/\s/.test(value) ? `"${value}"` : value))
    .join(' ');
}

/** Bound what a long query can expand into: OR combinations, and words kept in each. */
const MAX_EXPANDED_LANES = 100;
const MAX_LANE_TERMS = 32;

/** Pairs ordered by combined position, so every item of both lists appears early. */
export function diagonalProduct<A, B>(
  left: readonly A[],
  right: readonly B[],
  limit = Infinity,
): Array<[A, B]> {
  const pairs: Array<[A, B]> = [];
  for (let sum = 0; sum < left.length + right.length - 1 && pairs.length < limit; sum += 1) {
    const last = Math.min(sum, right.length - 1);
    for (let j = Math.max(0, sum - left.length + 1); j <= last && pairs.length < limit; j += 1) {
      pairs.push([left[sum - j], right[j]]);
    }
  }
  return pairs;
}

function expandLanes(node: QueryNode): string[][] {
  switch (node.type) {
    case 'term':
    case 'phrase':
      return [[node.value]];
    case 'not':
      return [];
    case 'or':
      return [...expandLanes(node.left), ...expandLanes(node.right)].slice(0, MAX_EXPANDED_LANES);
    case 'and': {
      const left = expandLanes(node.left);
      const right = expandLanes(node.right);
      if (left.length === 0) return right;
      if (right.length === 0) return left;
      return diagonalProduct(left, right, MAX_EXPANDED_LANES).map(([a, b]) =>
        [...a, ...b].slice(0, MAX_LANE_TERMS),
      );
    }
  }
}

/** Every positive term of each search lane: one lane per combination of OR alternatives. */
export function recallLanes(query: string | QueryNode): string[][] {
  return expandLanes(ensureAst(query));
}

/** Fills the word budget in the client's own order, never cutting a phrase. */
function renderLane(lane: readonly string[], maxWords: number): string {
  const kept: string[] = [];
  let budget = maxWords;
  for (const term of lane) {
    const size = term.split(' ').length;
    if (size > budget && kept.length > 0) continue;
    kept.push(term);
    budget -= size;
  }
  return kept.join(' ');
}

/**
 * Compact plain-keyword queries for source-native search APIs, whose relevance
 * degrades with long boolean strings: one per lane (see recallLanes). Quotes are
 * not universally supported, so phrases are sent as plain words; the exact
 * boolean filter still runs locally after recall.
 */
export function nativeRecallQueries(query: string | QueryNode, maxWords = 3): string[] {
  const rendered = recallLanes(query).map((lane) => renderLane(lane, maxWords));
  return [...new Set(rendered)];
}
