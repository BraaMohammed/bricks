import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  QuerySyntaxError,
  createTermPatternCache,
  matchesQuery,
  normalizeSearchText,
  parseQuery,
  positiveQueryTerms,
  simplifiedQuery,
  nativeRecallQueries,
  recallLanes,
} from '../lib/jobs/query';

function matches(query: string, text: string): boolean {
  return matchesQuery(parseQuery(query), text);
}

describe('jobs boolean query parser', () => {
  it('supports implicit AND between adjacent terms and phrases', () => {
    assert.equal(matches('react node', 'React and Node engineer'), true);
    assert.equal(matches('react node', 'React engineer'), false);
    assert.equal(matches('react "full stack"', 'React full stack engineer'), true);
    assert.equal(matches('react "full stack"', 'React backend engineer'), false);
  });

  it('applies precedence NOT > AND > OR', () => {
    // react OR (vue AND node)
    assert.equal(matches('react OR vue AND node', 'react developer'), true);
    assert.equal(matches('react OR vue AND node', 'vue developer'), false);
    assert.equal(matches('react OR vue AND node', 'vue node developer'), true);

    // (react OR vue) AND node
    assert.equal(matches('(react OR vue) AND node', 'react developer'), false);
    assert.equal(matches('(react OR vue) AND node', 'react node developer'), true);

    // react AND (NOT java)
    assert.equal(matches('react AND NOT java', 'react developer'), true);
    assert.equal(matches('react AND NOT java', 'react java developer'), false);
    assert.equal(matches('react NOT java', 'react java developer'), false);
    assert.equal(matches('react -java', 'react developer'), true);
    assert.equal(matches('react -java', 'react java developer'), false);

    // NOT wraps the following primary only: (NOT vue) AND node
    assert.equal(matches('NOT vue node', 'react node developer'), true);
    assert.equal(matches('NOT vue node', 'react developer'), false);
    assert.equal(matches('NOT (vue OR angular)', 'react developer'), true);
    assert.equal(matches('NOT (vue OR angular)', 'react angular developer'), false);
  });

  it('is case-insensitive for terms, phrases, and operators', () => {
    assert.equal(matches('ReAcT aNd noDe', 'REACT NODE'), true);
    assert.equal(matches('react or vue', 'Vue developer'), true);
    assert.equal(matches('"Full Stack"', 'full stack engineer'), true);
  });

  it('uses word-boundary matching for plain terms and substring matching for phrases', () => {
    assert.equal(matches('react', 'reactive developer'), false);
    assert.equal(matches('react', 'senior react developer'), true);
    assert.equal(matches('react', 'react-native developer'), true);
    assert.equal(matches('next.js', 'Senior Next.js Engineer'), true);
    assert.equal(matches('node.js', 'Node.jsx developer'), false);
    assert.equal(matches('c++', 'C++ developer'), true);
    assert.equal(matches('"full stack"', 'we need a full stack engineer'), true);
    assert.equal(matches('"full-stack"', 'full stack engineer'), false);
    assert.equal(matches('"node.js"', 'node.js developer'), true);
  });

  it('strips HTML tags and decodes basic entities before matching', () => {
    assert.equal(matches('react', '<p>We use <strong>React</strong> &amp; Node</p>'), true);
    assert.equal(matches('"react node"', '<p>React</p><p>Node</p>'), true);
    assert.equal(matches('react node', '<p>React</p><p>Node</p>'), true);
    assert.equal(matches('java', '<p>We use React, not Java&nbsp;here</p>'), true);
    assert.equal(matches('"café"', 'Caf&eacute; engineer'), false);
    assert.equal(matches('"node.js"', '<span>Node.js</span>&#39;s ecosystem'), true);
  });

  it('treats hyphenated words as plain terms rather than negation', () => {
    assert.equal(matches('full-stack', 'senior full-stack engineer'), true);
    assert.equal(matches('full-stack', 'full stack engineer'), false);
  });

  it('reports syntax errors clearly', () => {
    const invalid = [
      '',
      '   ',
      'react AND',
      'AND react',
      'OR react',
      'react OR',
      'react OR AND vue',
      'react AND OR vue',
      '(react',
      'react)',
      '()',
      '(react OR )',
      'NOT',
      'react -',
      'react NOT',
      '"unterminated',
      '""',
      '-',
      'react (node',
    ];
    for (const query of invalid) {
      assert.throws(
        () => parseQuery(query),
        (error: unknown) =>
          error instanceof QuerySyntaxError &&
          error.message.length > 0 &&
          !error.message.includes('undefined'),
        `expected QuerySyntaxError for ${JSON.stringify(query)}`,
      );
    }
  });

  it('evaluates an AST against a job-like field set without re-parsing', () => {
    const ast = parseQuery('react AND (node OR "next.js") NOT java');
    assert.equal(matchesQuery(ast, 'React Next.js developer'), true);
    assert.equal(matchesQuery(ast, 'React Node developer'), true);
    assert.equal(matchesQuery(ast, 'React Java developer'), false);
  });

  it('derives a simplified positive query and positive terms for native recall', () => {
    const ast = parseQuery('React AND (Node OR "full stack") NOT java -php React');
    assert.deepEqual(positiveQueryTerms(ast), ['react', 'node', 'full stack']);
    assert.equal(simplifiedQuery(ast), 'react node "full stack"');

    assert.equal(simplifiedQuery('react AND NOT (java OR php)'), 'react');
    assert.equal(simplifiedQuery('(react OR vue) AND node'), 'react vue node');
    assert.equal(simplifiedQuery('-(java OR php)'), '');
    assert.equal(simplifiedQuery('"next.js"'), 'next.js');
    assert.deepEqual(positiveQueryTerms('react or vue and node'), ['react', 'vue', 'node']);
    assert.deepEqual(positiveQueryTerms('-(java OR php)'), []);
  });

  it('builds one compact recall query per combination of OR alternatives', () => {
    const cases: Array<[string, string[]]> = [
      ['react OR vue OR angular', ['react', 'vue', 'angular']],
      ['react AND (node OR vue) -java', ['react node', 'react vue']],
      ['(react OR vue) AND node', ['react node', 'vue node']],
      ['(gtm OR ai) AND (ts OR py)', ['gtm ts', 'ai ts', 'gtm py', 'ai py']],
      ['-java AND ("gtm engineer" OR sales)', ['gtm engineer', 'sales']],
      ['full stack remote', ['full stack remote']],
      ['-(java OR php)', ['jobs']],
    ];
    for (const [query, expected] of cases) {
      assert.deepEqual(nativeRecallQueries(query), expected, query);
    }
  });

  it('fills the word budget in the client order and never cuts a phrase', () => {
    assert.deepEqual(nativeRecallQueries('"gtm engineer" AND typescript AND python'), ['gtm engineer typescript']);
    assert.deepEqual(nativeRecallQueries('"senior full stack developer"'), ['senior full stack developer']);
    assert.deepEqual(nativeRecallQueries('"gtm engineer" AND "ai agents" AND b2b'), ['gtm engineer b2b']);
    assert.deepEqual(nativeRecallQueries('"full stack"', 5), ['full stack']);
  });

  it('bounds the words kept per search so a long query stays cheap to expand', () => {
    const roles = Array.from({ length: 100 }, (_, index) => `role${index}`).join(' OR ');
    const lanes = recallLanes(`(${roles}) ${'remote '.repeat(2_000)}`);
    assert.equal(lanes.length, 100);
    assert.ok(lanes.every((lane) => lane.length <= 32), `longest lane: ${lanes[0].length}`);
  });

  it('keeps every OR alternative even when the other terms fill the word budget', () => {
    assert.deepEqual(nativeRecallQueries('"senior software engineer" AND (python OR rust)'), [
      'senior software engineer python',
      'senior software engineer rust',
    ]);
    assert.deepEqual(nativeRecallQueries('nurse AND icu AND night AND (london OR manchester)'), [
      'nurse icu london',
      'nurse icu manchester',
    ]);
  });

  it('never drops an OR alternative, however long the other terms are', () => {
    const role = '"senior full stack developer"';
    assert.deepEqual(
      nativeRecallQueries(`${role} AND ("amazon web services" OR "google cloud platform")`),
      [
        'senior full stack developer amazon web services',
        'senior full stack developer google cloud platform',
      ],
    );
  });

  it('searches the other side of an OR whose alternative is only a negation', () => {
    assert.deepEqual(nativeRecallQueries('developer AND (python OR NOT java)'), ['developer python', 'developer']);
    assert.deepEqual(nativeRecallQueries('-java'), ['jobs']);
  });

  it('counts a repeated word once', () => {
    assert.deepEqual(nativeRecallQueries('"sales manager" AND (manager OR director)'), [
      'sales manager',
      'sales manager director',
    ]);
    assert.deepEqual(nativeRecallQueries('react AND (react OR vue) AND typescript'), [
      'react typescript',
      'react vue typescript',
    ]);
  });

  it('throws a QuerySyntaxError from simplifiedQuery on invalid input', () => {
    assert.throws(() => simplifiedQuery('react AND'), QuerySyntaxError);
  });

  it('strips malformed HTML tags in linear time and preserves unclosed tags', () => {
    const hostile = `${'<'.repeat(50_000)} react`;
    const started = Date.now();
    const normalized = normalizeSearchText(hostile);
    const elapsed = Date.now() - started;
    assert.ok(normalized.endsWith('react'));
    assert.ok(elapsed < 500, `expected linear tag stripping, took ${elapsed}ms`);
    assert.equal(normalizeSearchText('a < b'), 'a < b');
  });

  it('bounds its compiled term-pattern cache and leaves overlong terms uncached', () => {
    const cache = createTermPatternCache(3, 12);
    const firstReact = cache.get('react');
    assert.equal(cache.get('react'), firstReact);

    cache.get('vue');
    cache.get('node');
    cache.get('next');
    assert.equal(cache.size, 3);

    const recompiledReact = cache.get('react');
    assert.notEqual(recompiledReact, firstReact);
    assert.equal(cache.size, 3);
    assert.equal(recompiledReact.test('senior react developer'), true);

    const longTerm = 'x'.repeat(13);
    assert.notEqual(cache.get(longTerm), cache.get(longTerm));
    assert.equal(cache.size, 3);
  });
});
