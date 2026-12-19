import assert from 'node:assert/strict';
import { parseOutputSchema } from '../../lib/deep-research/output-schema';
import type { OutputSchema } from '../../lib/deep-research/types';

export function schemaOf(
  fields: { name: string; description: string }[],
  identityColumns: string[],
): OutputSchema {
  const schema = parseOutputSchema({
    fields,
    identityColumns,
    sampleRows: [],
  });
  assert.ok(schema, 'test schema should parse');
  return schema;
}

export const companies = schemaOf(
  [
    { name: 'company', description: 'Company name' },
    { name: 'website', description: 'Official website' },
    { name: 'city', description: 'Headquarters city' },
  ],
  ['company'],
);

export const companiesEnriched = schemaOf(
  [
    { name: 'company', description: 'Company name' },
    { name: 'website', description: 'Official website' },
    { name: 'city', description: 'Headquarters city' },
    { name: 'founded', description: 'Founding year' },
  ],
  ['company'],
);
