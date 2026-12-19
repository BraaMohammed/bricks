import * as fs from 'node:fs';
import * as path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const MIGRATIONS_TABLE = '_bricks_migrations';

export interface ApplyMigrationsOptions {
  migrationsDir?: string;
  throughFilename?: string;
}

/**
 * Applies every not-yet-applied `drizzle/*.sql` file in filename order.
 * Idempotent: applied filenames are recorded in `_bricks_migrations`.
 */
export async function applyMigrations(
  pglite: PGlite,
  options: ApplyMigrationsOptions = {},
): Promise<string[]> {
  const migrationsDir =
    options.migrationsDir ?? path.join(process.cwd(), 'drizzle');
  await pglite.exec(
    `CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (
       name text PRIMARY KEY,
       applied_at timestamptz NOT NULL DEFAULT now()
     );`,
  );

  if (!fs.existsSync(migrationsDir)) return [];

  const files = fs
    .readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort()
    .filter(
      (file) =>
        !options.throughFilename || file <= options.throughFilename,
    );
  const applied = await pglite.query<{ name: string }>(
    `SELECT name FROM ${MIGRATIONS_TABLE}`,
  );
  const appliedSet = new Set(applied.rows.map((row) => row.name));
  const newlyApplied: string[] = [];

  for (const file of files) {
    if (appliedSet.has(file)) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf-8');
    const statements = sql
      .split('--> statement-breakpoint')
      .map((statement) => statement.trim())
      .filter(Boolean);
    await pglite.transaction(async (tx) => {
      for (const statement of statements) {
        await tx.exec(statement);
      }
      await tx.query(`INSERT INTO ${MIGRATIONS_TABLE} (name) VALUES ($1)`, [
        file,
      ]);
    });
    newlyApplied.push(file);
    console.info(`[db] applied migration ${file}`);
  }
  if (newlyApplied.length === 0) {
    console.info('[db] migrations already up to date');
  }
  return newlyApplied;
}
