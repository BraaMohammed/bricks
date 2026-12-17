/**
 * Focused Output Schema, identity, append and enrichment merge tests.
 *
 * Run with: npx tsx tests/deep-research-output-schema.test.ts
 */

import assert from 'node:assert/strict';
import {
  appendUniqueRecords,
  identityKeyForRecord,
  identityProjectionForRecords,
  leftJoinEnrichmentRecords,
  mergeTableRecords,
  normalizeIdentityPart,
  parseOutputSchema,
  projectRecordsToSchema,
  selectRecordsForEnrichment,
  validateEnrichmentSchema,
} from '../lib/deep-research/output-schema';
import {
  companies,
  companiesEnriched,
  schemaOf,
} from './helpers/deep-research-fixtures';
function testMalformedOutputSchemas(): void {
  for (const value of [
    null,
    undefined,
    '',
    'not-an-object',
    42,
    [],
    {},
    { fields: [] },
    { fields: 'not-an-array' },
    { fields: [null, {}, { name: '   ' }] },
  ]) {
    assert.equal(
      parseOutputSchema(value),
      null,
      `malformed Output Schema ${JSON.stringify(value)} is rejected`,
    );
  }

  const cleaned = parseOutputSchema({
    fields: [{ name: ' company ', description: '' }, null],
    identityColumns: ['missing', 'COMPANY', 'company'],
    sampleRows: [{ company: '' }, null],
  });
  assert.ok(cleaned);
  assert.deepEqual(cleaned.fields, [
    { name: 'company', description: 'company' },
  ]);
  assert.deepEqual(cleaned.identityColumns, ['company']);
  assert.equal(cleaned.sampleRows.length, 3);
}

function testIdentityNormalization(): void {
  assert.equal(normalizeIdentityPart('  Acme Corp '), 'acme corp');
  assert.equal(normalizeIdentityPart(''), '');
  assert.equal(normalizeIdentityPart('   '), '');

  assert.equal(
    normalizeIdentityPart('HTTPS://Example.COM/Path/'),
    'https://example.com/Path',
  );
  assert.equal(
    normalizeIdentityPart('https://example.com/Path'),
    'https://example.com/Path',
  );
  // Path case is significant; www is significant (no suffix stripping).
  assert.notEqual(
    normalizeIdentityPart('https://example.com/Path'),
    normalizeIdentityPart('https://example.com/path'),
  );
  assert.notEqual(
    normalizeIdentityPart('https://example.com/Company'),
    normalizeIdentityPart('https://www.example.com/Company'),
  );
  assert.equal(
    normalizeIdentityPart('https://example.com/A?B=1#C'),
    'https://example.com/A?B=1#C',
  );

  assert.equal(
    identityKeyForRecord({ company: '  ACME ', website: '', city: '' }, companies),
    JSON.stringify(['acme']),
  );
  assert.equal(
    identityKeyForRecord({ company: '  ', website: '', city: '' }, companies),
    null,
  );

  const composite = schemaOf(
    [
      { name: 'company', description: 'Company name' },
      { name: 'city', description: 'City' },
    ],
    ['company', 'city'],
  );
  assert.notEqual(
    identityKeyForRecord({ company: 'Acme', city: 'Austin' }, composite),
    identityKeyForRecord({ company: 'Acme', city: 'Boston' }, composite),
  );
  assert.equal(
    identityKeyForRecord({ company: 'Acme', city: '' }, composite),
    null,
  );
  assert.deepEqual(
    projectRecordsToSchema(
      [{ company: 'Acme', website: 'https://acme.test', city: 'Austin' }],
      companies,
    ),
    [{ company: 'Acme', website: 'https://acme.test', city: 'Austin' }],
  );
  assert.deepEqual(
    projectRecordsToSchema([{ company: 'Acme' }], companies),
    [{ company: 'Acme', website: '', city: '' }],
    'schema projection fills missing Output Schema fields with empty strings',
  );
}

function testAppendUniqueness(): void {
  const existing = [
    { company: 'Acme', website: 'https://acme.test', city: 'Austin' },
    { company: 'Globex', website: 'https://globex.test', city: 'Boston' },
  ];
  const candidates = [
    { company: ' acme ', website: 'https://other.test', city: 'Dallas' },
    { company: 'Initech', website: 'https://initech.test', city: '' },
    { company: 'Globex', website: 'https://globex.test', city: 'Boston' },
    { company: '', website: 'https://blank.test', city: '' },
    { company: '', website: 'https://blank.test', city: '' },
    { company: 'Initech', website: 'https://initech.test', city: 'Austin' },
  ];

  const result = appendUniqueRecords(existing, candidates, companies);
  assert.equal(result.records.length, 4);
  assert.deepEqual(result.records[0], existing[0]);
  assert.deepEqual(result.records[1], existing[1]);
  assert.equal(result.records[2].company, 'Initech');
  assert.equal(
    result.records[3].website,
    'https://blank.test',
    'blank-identity Records are kept and deduplicated by whole record',
  );
  assert.equal(result.accepted.length, 2);

  const capped = appendUniqueRecords(existing, candidates, companies, 3);
  assert.equal(capped.records.length, 3);
  assert.equal(capped.accepted.length, 1);

  const additional = appendUniqueRecords(existing, candidates, companies, 2);
  assert.equal(additional.records.length, 2, 'target below existing never trims');

  const merged = mergeTableRecords('more_records', existing, candidates, companies, 4);
  assert.deepEqual(merged, result.records);
}

function testIdentityProjectionForLegacyAndIdentitySchemas(): void {
  const records = [
    { company: 'Acme', website: 'https://acme.test', city: 'Austin' },
    { company: 'Globex', website: 'https://globex.test', city: 'Boston' },
  ];
  assert.deepEqual(identityProjectionForRecords(records, companies), [
    { company: 'Acme' },
    { company: 'Globex' },
  ]);
  const legacyZeroIdentity = schemaOf(
    [
      { name: 'company', description: 'Company name' },
      { name: 'website', description: 'Official website' },
      { name: 'city', description: 'Headquarters city' },
    ],
    [],
  );
  assert.deepEqual(
    identityProjectionForRecords(records, legacyZeroIdentity),
    records,
    'zero-identity legacy schemas exclude full Records instead of empty objects',
  );
}

function testLegacyZeroIdentityWholeRecordFallback(): void {
  const legacySchema = schemaOf(
    [
      { name: 'company', description: 'Company name' },
      { name: 'website', description: 'Official website' },
    ],
    [],
  );
  const existing = [{ company: 'Acme', website: 'https://acme.test' }];
  const candidates = [
    { company: 'Acme', website: 'https://acme.test' },
    { company: 'Acme', website: 'https://other.test' },
    { company: '', website: '' },
  ];

  const result = appendUniqueRecords(existing, candidates, legacySchema);
  assert.equal(result.records.length, 2);
  assert.deepEqual(result.records[1], {
    company: 'Acme',
    website: 'https://other.test',
  });
  assert.deepEqual(result.accepted, [result.records[1]]);
}

function testEnrichmentJoin(): void {
  const existing = [
    { company: 'Acme', website: 'https://acme.test', city: '' },
    { company: 'Globex', website: 'https://globex.test', city: 'Boston' },
    { company: 'Hooli', website: 'https://hooli.test', city: '' },
    { company: 'Hooli', website: 'https://hooli.test', city: '' },
  ];
  const patches = [
    { company: 'acme', website: '', city: 'Austin', founded: '1999' },
    { company: 'Globex', website: '', city: 'Overwrite' },
    { company: 'Hooli', website: '', city: 'Palo Alto' },
    { company: 'Unknown', website: '', city: 'Nowhere' },
    { company: 'Acme', website: 'https://ignored.test', city: '' },
  ];

  const joined = leftJoinEnrichmentRecords(existing, patches, companies);
  assert.equal(joined.length, existing.length);
  assert.deepEqual(
    joined.map((row) => row.company),
    ['Acme', 'Globex', 'Hooli', 'Hooli'],
  );
  assert.equal(joined[0].city, 'Austin');
  assert.equal(joined[1].city, 'Boston', 'nonblank values are never overwritten');
  assert.equal(joined[2].city, '', 'ambiguous identities are ignored');
  assert.equal(joined[3].city, '', 'ambiguous identities are ignored');
  assert.equal((joined[0] as Record<string, string>).founded, undefined);

  // Patches are never appended as new rows, even for unknown identities.
  assert.equal(joined.some((row) => row.company === 'Unknown'), false);

  assert.deepEqual(
    mergeTableRecords('enrich_records', existing, patches, companies),
    joined,
  );
}

function testEnrichmentSchemaValidation(): void {
  assert.equal(validateEnrichmentSchema(companies, companiesEnriched), null);
  assert.match(
    validateEnrichmentSchema(companies, schemaOf([companies.fields[0]], ['company'])) ??
      '',
    /remove or rename/,
  );

  const repurposed = schemaOf(
    [
      { name: 'company', description: 'Something else' },
      ...companies.fields.slice(1),
    ],
    ['company'],
  );
  assert.match(
    validateEnrichmentSchema(companies, repurposed) ?? '',
    /repurpose/,
  );

  const renamed = schemaOf(
    [
      { name: 'company_name', description: 'Company name' },
      ...companies.fields.slice(1),
    ],
    ['company_name'],
  );
  assert.match(
    validateEnrichmentSchema(companies, renamed) ?? '',
    /remove or rename|Identity Columns/,
  );

  const changedIdentity = schemaOf(companiesEnriched.fields, ['company', 'city']);
  assert.match(
    validateEnrichmentSchema(companies, changedIdentity) ?? '',
    /Identity Columns unchanged/,
  );

  const reordered = schemaOf(
    [companies.fields[1], companies.fields[0], companies.fields[2]],
    ['company'],
  );
  assert.equal(
    validateEnrichmentSchema(companies, reordered),
    null,
    'enrichment may reorder the same existing fields',
  );

  const insertedBefore = schemaOf(
    [
      { name: 'founded', description: 'Founding year' },
      ...companies.fields,
    ],
    ['company'],
  );
  assert.equal(
    validateEnrichmentSchema(companies, insertedBefore),
    null,
    'new fields may appear before existing fields',
  );

  const missingField = schemaOf(
    companies.fields.slice(0, 1),
    ['company'],
  );
  assert.match(
    validateEnrichmentSchema(companies, missingField) ?? '',
    /remove or rename/,
  );
}


function testBricksEnrichmentSelection(): void {
  const records = [
    { company: 'Acme', website: 'https://acme.test', city: '' },
    { company: 'Globex', website: 'https://globex.test', city: 'Boston' },
  ];
  assert.deepEqual(
    selectRecordsForEnrichment(records, companies, companies),
    [records[0]],
    'fill-only enrichment selects only rows with blanks',
  );

  const withNewField = [
    { company: 'Acme', website: 'https://acme.test', city: 'Austin' },
    { company: 'Globex', website: 'https://globex.test', city: 'Boston' },
  ];
  assert.equal(
    selectRecordsForEnrichment(withNewField, companiesEnriched, companies).length,
    2,
    'an added field makes every row a target',
  );
}


async function main(): Promise<void> {
  testMalformedOutputSchemas();
  testIdentityNormalization();
  testIdentityProjectionForLegacyAndIdentitySchemas();
  testAppendUniqueness();
  testLegacyZeroIdentityWholeRecordFallback();
  testEnrichmentJoin();
  testEnrichmentSchemaValidation();
  testBricksEnrichmentSelection();
  console.log('deep-research output schema tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
