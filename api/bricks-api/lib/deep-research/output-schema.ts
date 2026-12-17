/**
 * output-schema.ts
 *
 * Normalisation and validation for the per-run Output Schema, plus Record
 * coercion and identity-based deduplication.
 *
 * The Output Schema drives the whole run; nothing here hardcodes fields or
 * dedup keys (docs/adr/0004-output-schema-drives-the-run.md).
 */

import type {
  DeepResearchRunMode,
  OutputSchema,
  OutputSchemaField,
  ResearchRecord,
} from './types';

function asString(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function fakeSampleValue(field: OutputSchemaField, index: number): string {
  return `Example ${field.name.replace(/[_-]+/g, ' ')} ${index + 1}`;
}

function normalizeFields(value: unknown): OutputSchemaField[] {
  if (!Array.isArray(value)) return [];

  const seen = new Set<string>();
  const fields: OutputSchemaField[] = [];

  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const name = asString(record.name);
    if (!name) continue;

    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    fields.push({
      name,
      description: asString(record.description) || name,
    });
  }

  return fields;
}

/**
 * Parses and normalises an untrusted Output Schema. Returns `null` when no
 * usable fields remain. Guarantees three sample rows covering every field and
 * Identity Columns that are a subset of the field names.
 */
export function parseOutputSchema(value: unknown): OutputSchema | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;

  const fields = normalizeFields(record.fields);
  if (fields.length === 0) return null;

  const fieldNamesLower = new Set(fields.map((f) => f.name.toLowerCase()));

  const identityColumns: string[] = [];
  const seenIdentity = new Set<string>();
  if (Array.isArray(record.identityColumns)) {
    for (const raw of record.identityColumns) {
      const name = asString(raw);
      if (!name) continue;
      const match =
        fields.find((f) => f.name === name) ??
        fields.find((f) => f.name.toLowerCase() === name.toLowerCase());
      if (!match) continue;
      if (!fieldNamesLower.has(match.name.toLowerCase())) continue;
      if (seenIdentity.has(match.name)) continue;
      seenIdentity.add(match.name);
      identityColumns.push(match.name);
    }
  }

  const sampleRows: Record<string, string>[] = [];
  if (Array.isArray(record.sampleRows)) {
    for (const raw of record.sampleRows.slice(0, 3)) {
      if (!raw || typeof raw !== 'object') continue;
      const source = raw as Record<string, unknown>;
      const row: Record<string, string> = {};
      for (const field of fields) {
        const value =
          source[field.name] ??
          Object.entries(source).find(
            ([key]) => key.toLowerCase() === field.name.toLowerCase(),
          )?.[1];
        row[field.name] =
          asString(value) || fakeSampleValue(field, sampleRows.length);
      }
      sampleRows.push(row);
    }
  }

  while (sampleRows.length < 3) {
    const index = sampleRows.length;
    const row: Record<string, string> = {};
    for (const field of fields) {
      row[field.name] = fakeSampleValue(field, index);
    }
    sampleRows.push(row);
  }

  return { fields, identityColumns, sampleRows };
}

/** Coerces one Record to exactly the approved fields, all values strings. */
export function coerceRecord(
  value: unknown,
  outputSchema: OutputSchema,
): ResearchRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;

  const row: ResearchRecord = {};
  let hasValue = false;

  for (const field of outputSchema.fields) {
    const raw =
      source[field.name] ??
      Object.entries(source).find(
        ([key]) => key.toLowerCase() === field.name.toLowerCase(),
      )?.[1];

    const text = asString(raw);
    row[field.name] = text;
    if (text) hasValue = true;
  }

  return hasValue ? row : null;
}

/**
 * Deduplicates Records using the same identity/whole-record keys as the
 * authoritative table merge. Records with blank identities or zero-identity
 * legacy schemas fall back to whole-record matching, so distinct rows are
 * preserved and only exact duplicates collapse.
 */
export function dedupeRecords(
  values: unknown[],
  outputSchema: OutputSchema,
): ResearchRecord[] {
  return appendUniqueRecords([], values, outputSchema).records;
}

/**
 * Projects Records to the Identity Columns for prompts/provider exclusions.
 * Legacy zero-identity schemas project the full Record so exclusions are never
 * empty placeholder objects.
 */
export function identityProjectionForRecords(
  records: ResearchRecord[],
  outputSchema: OutputSchema,
): Record<string, string>[] {
  const columns = outputSchema.identityColumns.filter((name) =>
    outputSchema.fields.some((field) => field.name === name),
  );
  if (columns.length === 0) {
    return records.map((record) => ({ ...record }));
  }
  return records.map((record) =>
    Object.fromEntries(columns.map((name) => [name, record[name] ?? ''])),
  );
}

/** Projects existing Records onto exactly the Output Schema fields. */
export function projectRecordsToSchema(
  records: ResearchRecord[],
  outputSchema: OutputSchema,
): ResearchRecord[] {
  return records.map((record) =>
    Object.fromEntries(
      outputSchema.fields.map((field) => [
        field.name,
        record[field.name] ?? '',
      ]),
    ),
  );
}

/** Conservative Identity Column normalization. No fuzzy or suffix stripping. */
export function normalizeIdentityPart(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';

  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return trimmed.toLowerCase();
    }
    const pathname = url.pathname.replace(/\/+$/, '');
    return `${url.protocol.toLowerCase()}//${url.host.toLowerCase()}${pathname}${url.search}${url.hash}`;
  } catch {
    return trimmed.toLowerCase();
  }
}

/** Returns a safely serialized composite key, or null for blank identities. */
export function identityKeyForRecord(
  record: ResearchRecord,
  outputSchema: OutputSchema,
): string | null {
  const columns = outputSchema.identityColumns.filter((name) =>
    outputSchema.fields.some((field) => field.name === name),
  );
  if (columns.length === 0) return null;

  const parts = columns.map((column) =>
    normalizeIdentityPart(record[column] ?? ''),
  );
  if (parts.some((part) => !part)) return null;
  return JSON.stringify(parts);
}

/** Whole-record fallback used for zero-identity runs and blank identities. */
function wholeRecordKey(
  record: ResearchRecord,
  outputSchema: OutputSchema,
): string {
  return JSON.stringify(
    outputSchema.fields.map((field) => record[field.name] ?? ''),
  );
}

function dedupeKeyForRecord(
  record: ResearchRecord,
  outputSchema: OutputSchema,
): string {
  const identity = identityKeyForRecord(record, outputSchema);
  if (identity) return `identity:${identity}`;
  return `record:${wholeRecordKey(record, outputSchema)}`;
}

export interface AppendUniqueResult {
  records: ResearchRecord[];
  accepted: ResearchRecord[];
}

/**
 * Appends only additional unique Records. Existing stored rows are preserved
 * verbatim and are never destructively re-deduplicated or re-coerced.
 * Blank identities and zero-identity legacy schemas fall back to whole-record
 * matching instead of dropping valid rows.
 */
export function appendUniqueRecords(
  existing: ResearchRecord[],
  candidates: unknown[],
  outputSchema: OutputSchema,
  targetCount = Number.POSITIVE_INFINITY,
): AppendUniqueResult {
  const records = [...existing];
  const accepted: ResearchRecord[] = [];
  const seen = new Set(
    existing.map((record) => dedupeKeyForRecord(record, outputSchema)),
  );
  const limit = Math.max(existing.length, Math.floor(targetCount));

  for (const candidate of candidates) {
    if (records.length >= limit) break;
    const record = coerceRecord(candidate, outputSchema);
    if (!record) continue;
    const key = dedupeKeyForRecord(record, outputSchema);
    if (seen.has(key)) continue;
    seen.add(key);
    records.push(record);
    accepted.push(record);
  }

  return { records, accepted };
}

/**
 * Deterministically left-joins enrichment patches by Identity Columns. Unknown
 * identities are ignored, row count/order stay stable, and nonblank values win.
 */
export function leftJoinEnrichmentRecords(
  existing: ResearchRecord[],
  patches: unknown[],
  outputSchema: OutputSchema,
): ResearchRecord[] {
  const records = existing.map((record) => ({ ...record }));
  const indexByIdentity = new Map<string, number>();
  const ambiguousIdentities = new Set<string>();
  records.forEach((record, index) => {
    const key = identityKeyForRecord(record, outputSchema);
    if (!key) return;
    if (indexByIdentity.has(key)) {
      ambiguousIdentities.add(key);
      return;
    }
    indexByIdentity.set(key, index);
  });

  for (const value of patches) {
    const patch = coerceRecord(value, outputSchema);
    if (!patch) continue;
    const key = identityKeyForRecord(patch, outputSchema);
    if (!key || ambiguousIdentities.has(key)) continue;
    const index = indexByIdentity.get(key);
    if (index === undefined) continue;

    const current = records[index];
    for (const field of outputSchema.fields) {
      if (outputSchema.identityColumns.includes(field.name)) continue;
      const currentValue = current[field.name] ?? '';
      const patchValue = patch[field.name] ?? '';
      if (!currentValue.trim() && patchValue.trim()) {
        current[field.name] = patchValue;
      }
    }
  }

  return records;
}

/** Enrichment may add fields, but identities and existing fields are stable. */
export function validateEnrichmentSchema(
  base: OutputSchema,
  proposed: OutputSchema,
): string | null {
  const proposedByName = new Map(
    proposed.fields.map((field) => [field.name.toLowerCase(), field]),
  );

  for (const field of base.fields) {
    const match = proposedByName.get(field.name.toLowerCase());
    if (!match || match.name !== field.name) {
      return `Enrichment cannot remove or rename the existing field "${field.name}".`;
    }
    if (match.description !== field.description) {
      return `Enrichment cannot repurpose the existing field "${field.name}".`;
    }
  }

  if (
    base.identityColumns.length !== proposed.identityColumns.length ||
    base.identityColumns.some(
      (name, index) => proposed.identityColumns[index] !== name,
    )
  ) {
    return 'Enrichment must keep the existing Identity Columns unchanged.';
  }

  return null;
}

/** Fields in outputSchema that are not part of the base Output Schema. */
export function addedSchemaFields(
  outputSchema: OutputSchema,
  baseOutputSchema?: OutputSchema,
): OutputSchemaField[] {
  const baseNames = new Set(
    (baseOutputSchema?.fields ?? []).map((field) => field.name),
  );
  return outputSchema.fields.filter((field) => !baseNames.has(field.name));
}

/**
 * Rows that still need an enrichment field. Used by the Bricks continuation so
 * complete rows are never sent back to a Search Sub-Agent unnecessarily.
 */
export function selectRecordsForEnrichment(
  records: ResearchRecord[],
  outputSchema: OutputSchema,
  baseOutputSchema: OutputSchema,
): ResearchRecord[] {
  const addedNames = addedSchemaFields(outputSchema, baseOutputSchema).map(
    (field) => field.name,
  );
  const targetNames = addedNames.length
    ? addedNames
    : outputSchema.fields
        .filter(
          (field) => !outputSchema.identityColumns.includes(field.name),
        )
        .map((field) => field.name);

  if (targetNames.length === 0) return [];
  return records.filter((record) =>
    targetNames.some((name) => !(record[name] ?? '').trim()),
  );
}

/**
 * Single authoritative table-merge step shared by the provider loop, the
 * Bricks continuation and the Table Builder. Deterministic code owns identity
 * dedupe (append) and enrichment joins (left join).
 */
export function mergeTableRecords(
  mode: DeepResearchRunMode,
  existing: ResearchRecord[],
  candidates: unknown[],
  outputSchema: OutputSchema,
  targetCount = Number.POSITIVE_INFINITY,
): ResearchRecord[] {
  return mode === 'enrich_records'
    ? leftJoinEnrichmentRecords(existing, candidates, outputSchema)
    : appendUniqueRecords(existing, candidates, outputSchema, targetCount)
        .records;
}

export function outputSchemaForPrompt(outputSchema: OutputSchema): string {
  const fields = outputSchema.fields
    .map((field) => `- "${field.name}": ${field.description}`)
    .join('\n');
  const identity = outputSchema.identityColumns.length
    ? outputSchema.identityColumns.join(', ')
    : '(none designated; Identity Columns are required for a run)';
  return `${fields}\nIdentity Columns: ${identity}`;
}
