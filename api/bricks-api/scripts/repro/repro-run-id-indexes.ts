import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const MIGRATIONS_DIR = path.join(__dirname, '..', '..', 'drizzle');
const MIGRATIONS_TABLE = '_bricks_migrations';

async function main(): Promise<void> {
  const pglite = new PGlite();

  await pglite.exec(
    `CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (
       name text PRIMARY KEY,
       applied_at timestamptz NOT NULL DEFAULT now()
     );`,
  );

  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const applied = await pglite.query<{ name: string }>(
    `SELECT name FROM ${MIGRATIONS_TABLE}`,
  );
  const appliedSet = new Set(applied.rows.map((r) => r.name));

  for (const file of files) {
    if (appliedSet.has(file)) continue;

    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf-8');
    const statements = sql
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean);

    await pglite.transaction(async (tx) => {
      for (const statement of statements) {
        await tx.exec(statement);
      }
      await tx.query(`INSERT INTO ${MIGRATIONS_TABLE} (name) VALUES ($1)`, [
        file,
      ]);
    });
  }

  const indexes = await pglite.query<{ indexname: string; tablename: string }>(
    `SELECT indexname, tablename FROM pg_indexes
     WHERE schemaname = 'public'
       AND tablename IN ('deep_research_run_messages', 'deep_research_records')`,
  );
  const indexNames = new Set(indexes.rows.map((row) => row.indexname));

  assert.ok(
    indexNames.has('deep_research_run_messages_run_id_idx'),
    `missing index on deep_research_run_messages.run_id (found: ${[...indexNames].join(', ')})`,
  );
  assert.ok(
    indexNames.has('deep_research_records_run_id_idx'),
    `missing index on deep_research_records.run_id (found: ${[...indexNames].join(', ')})`,
  );

  await pglite.close();
  console.log('repro-run-id-indexes: PASS');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
