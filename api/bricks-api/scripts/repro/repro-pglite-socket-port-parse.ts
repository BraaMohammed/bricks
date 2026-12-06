import assert from 'node:assert/strict';
import { parsePgliteSocketPort } from '../../lib/deep-research/storage';

assert.equal(parsePgliteSocketPort(undefined), 5432);
assert.equal(parsePgliteSocketPort(''), 5432);
assert.equal(parsePgliteSocketPort('5432'), 5432);
assert.equal(parsePgliteSocketPort('5432 '), 5432);

assert.throws(
  () => parsePgliteSocketPort('abc'),
  (err: Error) => /PGLITE_SOCKET_PORT/.test(err.message),
);
assert.throws(
  () => parsePgliteSocketPort('0'),
  (err: Error) => /PGLITE_SOCKET_PORT/.test(err.message),
);
assert.throws(
  () => parsePgliteSocketPort('-1'),
  (err: Error) => /PGLITE_SOCKET_PORT/.test(err.message),
);
assert.throws(
  () => parsePgliteSocketPort('5432.5'),
  (err: Error) => /PGLITE_SOCKET_PORT/.test(err.message),
);

console.log('repro-pglite-socket-port-parse: PASS');
