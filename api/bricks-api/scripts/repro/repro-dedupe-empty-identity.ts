import assert from 'node:assert/strict';
import { parseOutputSchema, dedupeRecords } from '../../lib/deep-research/output-schema';

const schema = parseOutputSchema({
  fields: [
    { name: 'name', description: 'Company name' },
    { name: 'website', description: 'Official website' },
  ],
  identityColumns: ['website'],
});

assert.ok(schema, 'schema should parse');

const records = [
  { name: 'A', website: '' },
  { name: 'B', website: '' },
];

const deduped = dedupeRecords(records, schema);
assert.equal(
  deduped.length,
  2,
  `records with empty identity values must not be collapsed (got ${deduped.length})`,
);

const normal = dedupeRecords(
  [
    { name: 'A', website: 'https://a.example.com' },
    { name: 'A', website: 'https://a.example.com' },
  ],
  schema,
);
assert.equal(normal.length, 1, 'normal dedup on a non-empty identity must still collapse');

console.log('PASS: dedupeRecords keeps distinct records with empty identity values');
