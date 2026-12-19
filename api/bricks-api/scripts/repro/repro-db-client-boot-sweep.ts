import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const originalCwd = process.cwd();
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bricks-db-boot-'));
const drizzleSource = path.join(originalCwd, 'drizzle');

function cleanup(): void {
  process.chdir(originalCwd);
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Best-effort temp cleanup.
  }
}

let timedOut = false;
const guard = setTimeout(() => {
  timedOut = true;
  console.error(
    'FAIL: getDbClient() never resolved on first boot (boot sweep deadlocked against the client ready promise)',
  );
  cleanup();
  process.exit(1);
}, 6_000);

async function main(): Promise<void> {
  fs.cpSync(drizzleSource, path.join(tempDir, 'drizzle'), { recursive: true });
  process.chdir(tempDir);

  const { getDbClient, closeDbClient } = await import('../../lib/db/client');
  const { createRun, getRun, updateRun } = await import(
    '../../lib/deep-research/repository'
  );

  let staleId = '';
  let completedId = '';
  const sweepLogs: string[] = [];
  const originalInfo = console.info;
  console.info = (...args: unknown[]) => {
    const line = args.map(String).join(' ');
    if (line.includes('boot stale-run sweep')) sweepLogs.push(line);
    originalInfo(...args);
  };
  try {
    const client = await getDbClient();
    await client.pglite.query('SELECT 1');
    assert.ok(
      sweepLogs.some((line) => line.includes('marked 0 researching run(s) failed')),
      `zero-swept boot must log a descriptive milestone, got ${JSON.stringify(sweepLogs)}`,
    );

    const staleRun = await createRun('stale before restart');
    await updateRun(staleRun.id, { status: 'researching' });
    const completedRun = await createRun('completed before restart');
    await updateRun(completedRun.id, { status: 'completed' });
    staleId = staleRun.id;
    completedId = completedRun.id;

    await closeDbClient();
    sweepLogs.length = 0;

    // Simulate a server restart: a new client boots, migrates, and sweeps runs
    // left in 'researching' by the dead process.
    const reopened = await getDbClient();
    await reopened.pglite.query('SELECT 1');
    assert.ok(
      sweepLogs.some((line) => line.includes('marked 1 researching run(s) failed')),
      `restart boot must log swept count, got ${JSON.stringify(sweepLogs)}`,
    );
  } finally {
    console.info = originalInfo;
  }

  const staleAfter = await getRun(staleId);
  const completedAfter = await getRun(completedId);
  assert.equal(staleAfter?.status, 'failed');
  assert.equal(completedAfter?.status, 'completed');

  await closeDbClient();
  clearTimeout(guard);
  if (timedOut) return;
  console.log(
    'PASS: real PGlite client boots without deadlock and sweeps stale researching runs',
  );
  cleanup();
  process.exit(0);
}

main().catch((error) => {
  clearTimeout(guard);
  console.error(error);
  cleanup();
  process.exit(1);
});
