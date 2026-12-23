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

/** Strips HTML tags, decodes entities, lowercases, and collapses whitespace. */
export function normalizeSearchText(value: string): string {
  return decodeHtmlEntitiesOnce(value.replace(/<[^>]*>/g, ' '))
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const termPatternCache = new Map<string, RegExp>();

function termPattern(term: string): RegExp {
  const cached = termPatternCache.get(term);
  if (cached) return cached;
  const startsWord = /^[a-z0-9]/.test(term);
  const endsWord = /[a-z0-9]$/.test(term);
  const prefix = startsWord ? '(?<![a-z0-9])' : '';
  const suffix = endsWord ? '(?![a-z0-9])' : '';
  const pattern = new RegExp(`${prefix}${escapeRegExp(term)}${suffix}`);
  termPatternCache.set(term, pattern);
  return pattern;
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

function collectNativeWords(node: QueryNode, words: string[], maxWords: number): void {
  if (words.length >= maxWords) return;
  switch (node.type) {
    case 'term':
    case 'phrase':
      for (const word of node.value.split(/\s+/)) {
        if (words.length >= maxWords) return;
        if (word && !words.includes(word)) words.push(word);
      }
      return;
    case 'not':
      return;
    case 'and':
      collectNativeWords(node.left, words, maxWords);
      collectNativeWords(node.right, words, maxWords);
      return;
    case 'or': {
      const before = words.length;
      collectNativeWords(node.left, words, maxWords);
      if (words.length === before) collectNativeWords(node.right, words, maxWords);
      return;
    }
  }
}

/** Adds remaining positive words (including every OR alternative) within the word budget. */
function collectRemainingPositiveWords(node: QueryNode, words: string[], maxWords: number): void {
  if (words.length >= maxWords) return;
  switch (node.type) {
    case 'term':
    case 'phrase':
      for (const word of node.value.split(/\s+/)) {
        if (words.length >= maxWords) return;
        if (word && !words.includes(word)) words.push(word);
      }
      return;
    case 'not':
      return;
    case 'and':
    case 'or':
      collectRemainingPositiveWords(node.left, words, maxWords);
      collectRemainingPositiveWords(node.right, words, maxWords);
      return;
  }
}

/**
 * Compact plain-keyword query for source-native search APIs whose relevance or
 * query limits degrade with long boolean strings. Multi-word phrases are
 * flattened to plain words (quotes are not universally supported); the exact
 * boolean filter still runs locally after recall.
 *
 * Primary AND branches are filled first so compound queries stay compact; any
 * remaining word budget is spent on OR alternatives (e.g. `react OR vue`).
 */
export function nativeRecallQuery(query: string | QueryNode, maxWords = 3): string {
  const ast = ensureAst(query);
  const limit = Math.max(1, Math.floor(maxWords));
  const words: string[] = [];
  collectNativeWords(ast, words, limit);
  if (words.length < limit) collectRemainingPositiveWords(ast, words, limit);
  return words.join(' ');
}
