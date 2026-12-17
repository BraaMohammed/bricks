import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';

const drizzleDir = path.join(__dirname, '..', '..', 'drizzle');
const journalPath = path.join(drizzleDir, 'meta', '_journal.json');
const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as {
  entries: { idx: number; tag: string }[];
};
const sqlFiles = fs
  .readdirSync(drizzleDir)
  .filter((file) => file.endsWith('.sql'))
  .sort();
assert.deepEqual(
  journal.entries.map((entry) => `${entry.tag}.sql`),
  sqlFiles,
  'Drizzle journal tags must match the SQL migration filenames in order',
);
assert.deepEqual(
  journal.entries.map((entry) => entry.idx),
  journal.entries.map((_entry, index) => index),
  'journal idx values must be contiguous',
);

const snapshots: { id: string; prevId: string; tables: Record<string, any> }[] = [];
for (let index = 0; index < sqlFiles.length; index += 1) {
  const prefix = String(index).padStart(4, '0');
  const snapshotPath = path.join(drizzleDir, 'meta', `${prefix}_snapshot.json`);
  assert.ok(fs.existsSync(snapshotPath), `missing Drizzle snapshot ${prefix}_snapshot.json`);
  snapshots.push(JSON.parse(fs.readFileSync(snapshotPath, 'utf8')));
}
for (let index = 1; index < snapshots.length; index += 1) {
  assert.equal(
    snapshots[index].prevId,
    snapshots[index - 1].id,
    `snapshot ${index} prevId must chain to snapshot ${index - 1}`,
  );
}
assert.ok(
  snapshots[3].tables['public.deep_research_records'].indexes.deep_research_records_run_id_idx &&
    snapshots[3].tables['public.deep_research_run_messages'].indexes
      .deep_research_run_messages_run_id_idx,
  '0003 snapshot must include both run_id indexes',
);
assert.equal(
  snapshots[3].tables['public.deep_research_run_messages'].columns.message_order,
  undefined,
  '0003 snapshot must predate message_order',
);
assert.ok(
  snapshots[4].tables['public.deep_research_run_messages'].columns.message_order &&
    !snapshots[4].tables['public.deep_research_records'].columns.record_order,
  '0004 snapshot must include message_order but not record_order',
);
assert.ok(
  snapshots[5].tables['public.deep_research_records'].columns.record_order,
  '0005 snapshot must include record_order',
);
assert.ok(
  snapshots[6].tables['public.deep_research_runs'].columns.provider_state,
  '0006 snapshot must include provider_state',
);
assert.equal(
  snapshots[6].tables['public.deep_research_records'].columns.position,
  undefined,
  '0006 snapshot must not add duplicate position columns',
);
assert.equal(
  snapshots[6].tables['public.deep_research_records'].columns.record_order.type,
  'bigint',
  '0006 snapshot keeps the merged record_order type',
);
console.log('PASS: Drizzle journal and 0000-0006 snapshots are consistent with migration files');
