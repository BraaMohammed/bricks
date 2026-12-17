import assert from 'node:assert/strict';
import { resolveRecordLimit } from '../../lib/deep-research/limits';

assert.equal(
  resolveRecordLimit(150, 20),
  20,
  'targetCount below maxRecords must cap the table',
);
assert.equal(
  resolveRecordLimit(150, 5000),
  150,
  'maxRecords must cap a larger targetCount',
);
assert.equal(
  resolveRecordLimit(150, 20.9),
  20,
  'fractional targetCount must floor',
);
assert.equal(
  resolveRecordLimit(150, 0),
  1,
  'targetCount must clamp to at least one Record',
);
assert.equal(
  resolveRecordLimit(0, 20),
  1,
  'maxRecords must clamp to at least one Record',
);

console.log('PASS: resolveRecordLimit unifies min(maxRecords, targetCount) at every edge');
