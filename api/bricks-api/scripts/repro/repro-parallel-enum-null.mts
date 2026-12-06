import assert from 'node:assert/strict';

const { sanitizeParallelOutputSchema } = await import(
  '../../lib/deep-research/search-providers/parallel'
);

const input = {
  type: 'object',
  properties: { c: { type: 'string', enum: ['a', 'b'] } },
  required: ['c'],
};

const output = sanitizeParallelOutputSchema(input) as {
  properties: { c: { type: unknown; enum: unknown } };
  required: string[];
};

const leaf = output.properties.c;
assert.deepEqual(leaf.type, ['string', 'null'], `leaf type should be ["string","null"], got ${JSON.stringify(leaf.type)}`);
assert.deepEqual(
  leaf.enum,
  ['a', 'b', 'null'],
  `enum should include "null" when the leaf is nullable, got ${JSON.stringify(leaf.enum)}`,
);
console.log('PASS: nullable enum leaf includes "null" in enum values');
