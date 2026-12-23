import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { decodeHtmlEntitiesOnce } from '../lib/jobs/html-entities';
import { normalizeSalaryPeriod } from '../lib/jobs/salary';

describe('job mapping lookup hardening', () => {
  it('normalizes salary periods without resolving prototype properties', () => {
    assert.equal(normalizeSalaryPeriod(' Annually '), 'year');
    assert.equal(normalizeSalaryPeriod('HOURLY'), 'hour');
    assert.equal(normalizeSalaryPeriod(' BIWEEKLY '), 'biweekly');
    assert.equal(normalizeSalaryPeriod('constructor'), 'constructor');
    assert.equal(normalizeSalaryPeriod('toString'), 'tostring');
    assert.equal(normalizeSalaryPeriod('__proto__'), '__proto__');
    assert.equal(normalizeSalaryPeriod('hasOwnProperty'), 'hasownproperty');
    assert.equal(normalizeSalaryPeriod(null), null);
    assert.equal(normalizeSalaryPeriod(undefined), null);
    assert.equal(normalizeSalaryPeriod('   '), null);
  });

  it('decodes known HTML entities and leaves prototype-keyed or unknown names unchanged', () => {
    assert.equal(decodeHtmlEntitiesOnce('&amp;&lt;&gt;&quot;&apos;&nbsp;'), '&<>"\'\u00a0');
    assert.equal(decodeHtmlEntitiesOnce('&AMP;&MDASH;'), '&\u2014');
    assert.equal(
      decodeHtmlEntitiesOnce('&constructor; &toString; &__proto__; &unknown;'),
      '&constructor; &toString; &__proto__; &unknown;',
    );
    assert.equal(decodeHtmlEntitiesOnce('&#39;&#x41;'), "'A");
  });
});
