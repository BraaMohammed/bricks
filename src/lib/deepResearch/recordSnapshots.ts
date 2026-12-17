/**
 * Shared record snapshot normalization for the Deep Research UI and server
 * snapshot reconciliation tests.
 */

export interface SnapshotSchemaLike {
  fields: { name: string }[];
}

export type RecordRow = Record<string, string>;

export function normalizeRecordRows(
  incoming: unknown[] | undefined,
  schema: SnapshotSchemaLike | null,
): RecordRow[] {
  if (!Array.isArray(incoming)) return [];
  const fieldNames = schema?.fields.map((field) => field.name.trim()) ?? [];
  const records: RecordRow[] = [];

  for (const record of incoming) {
    if (!record || typeof record !== 'object') continue;
    const source = record as Record<string, unknown>;
    const keys = fieldNames.length > 0 ? fieldNames : Object.keys(source);
    const normalized: RecordRow = {};
    for (const key of keys) {
      const value = source[key];
      normalized[key] = value === null || value === undefined ? '' : String(value);
    }
    records.push(normalized);
  }
  return records;
}

interface SnapshotEventLike {
  event: string;
  records?: unknown;
}

/**
 * Returns the authoritative replacement Records for both snapshot events,
 * or null when the event is not a record snapshot. Never merges with prior
 * state: each snapshot fully replaces the client's table.
 */
export function snapshotRecordsForEvent(
  event: SnapshotEventLike,
  schema: SnapshotSchemaLike | null,
): RecordRow[] | null {
  if (event.event !== 'table_records_ready' && event.event !== 'table_records_progress') {
    return null;
  }
  return normalizeRecordRows(
    Array.isArray(event.records) ? event.records : [],
    schema,
  );
}
