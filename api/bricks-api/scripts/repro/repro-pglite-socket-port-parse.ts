import assert from 'node:assert/strict';
import { parsePgliteSocketPort } from '../../lib/deep-research/storage';

assert.equal(parsePgliteSocketPort(undefined), 5432);
assert.equal(parsePgliteSocketPort(''), 5432);
assert.equal(parsePgliteSocketPort('5432'), 5432);
assert.equal(parsePgliteSocketPort('5432 '), 5432);
assert.equal(parsePgliteSocketPort('1'), 1);
assert.equal(parsePgliteSocketPort('65535'), 65535);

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
for (const invalid of ['65536', '0x10', '1e3', '+5', '05432x']) {
  assert.throws(
    () => parsePgliteSocketPort(invalid),
    (err: Error) => /PGLITE_SOCKET_PORT/.test(err.message),
    `"${invalid}" must be rejected as not a decimal port in 1-65535`,
  );
}

console.log('repro-pglite-socket-port-parse: PASS');
