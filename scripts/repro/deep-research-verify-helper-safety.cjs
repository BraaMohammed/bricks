const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const repoRoot = path.resolve(__dirname, '..', '..');
const apiDir = path.join(repoRoot, 'api', 'bricks-api');
const expectedDataDir = path.join(apiDir, '.pglite-data');
const helperPath = path.join(
  repoRoot,
  '.agents',
  'skills',
  'verify-deep-research',
  'helpers',
  'verify-deep-research.mjs',
);

async function main() {
  const runtime = await import(
    pathToFileURL(
      path.join(
        repoRoot,
        '.agents',
        'skills',
        'verify-deep-research',
        'helpers',
        'runtime.mjs',
      ),
    ).href
  );

  // Run directory guards.
  for (const unsafe of ['.', repoRoot, apiDir, sqlitePath()]) {
    assert.throws(
      () => runtime.resolveScratchRunDir(unsafe),
      /Refusing|requires a non-empty|may not be "\."/,
      `unsafe run-dir must be rejected: ${unsafe}`,
    );
  }
  function sqlitePath() {
    return path.join(repoRoot, 'api', 'bricks-api', '.pglite-data');
  }
  assert.throws(
    () => runtime.resolveScratchRunDir(path.join(os.tmpdir(), '..', 'outside')),
    /outside the approved temp scratch root|inside the repository/,
  );

  const scratchHost = fs.mkdtempSync(path.join(os.tmpdir(), 'bricks-helper-safety-'));
  const runDir = path.join(scratchHost, 'run');
  fs.mkdirSync(runDir, { recursive: true });
  const canonicalRunDir = runtime.resolveScratchRunDir(runDir);
  assert.equal(
    canonicalRunDir,
    fs.realpathSync.native ? fs.realpathSync.native(runDir) : fs.realpathSync(runDir),
  );

  const validInstance = {
    runId: 'safety-test-run',
    repoRoot,
    apiDir,
    dataDir: expectedDataDir,
    createdByRun: true,
    runDir: canonicalRunDir,
    apiPort: 3107,
    uiPort: 8117,
    dataPort: 55432,
    apiPid: null,
    uiPid: null,
    mockPid: null,
    mockProvider: false,
    mockPort: 3199,
    mockUrl: null,
  };
  const validated = runtime.validateInstance(canonicalRunDir, validInstance);
  assert.equal(validated.runDir, canonicalRunDir);
  assert.doesNotThrow(
    () =>
      runtime.validateInstance(canonicalRunDir, {
        ...validInstance,
        mockProvider: false,
        mockPort: null,
        mockPid: null,
      }),
    'mockPort may be null when no mock provider was launched',
  );

  // Reject arbitrary dataDir / runDir / repoRoot metadata before cleanup.
  for (const bad of [
    { ...validInstance, dataDir: repoRoot },
    { ...validInstance, dataDir: apiDir },
    { ...validInstance, dataDir: path.join(scratchHost, 'evil-data') },
    { ...validInstance, runDir: path.join(scratchHost, 'other-run') },
    { ...validInstance, repoRoot: scratchHost },
  ]) {
    assert.throws(
      () => runtime.validateInstance(canonicalRunDir, bad),
      /Refusing|mismatch/i,
    );
  }

  // Reject malformed ports and non-boolean createdByRun metadata.
  for (const bad of [
    { ...validInstance, apiPort: 0 },
    { ...validInstance, apiPort: 65536 },
    { ...validInstance, apiPort: '3107' },
    { ...validInstance, apiPort: undefined },
    { ...validInstance, apiPort: 3107.5 },
    { ...validInstance, uiPort: null },
    { ...validInstance, uiPort: false },
    { ...validInstance, mockProvider: true, mockPort: 0 },
    { ...validInstance, mockPort: '3199' },
    { ...validInstance, dataPort: 0 },
    { ...validInstance, dataPort: 65536 },
    { ...validInstance, dataPort: '55432' },
    { ...validInstance, dataPort: 55432.5 },
    { ...validInstance, createdByRun: 'true' },
    { ...validInstance, createdByRun: 1 },
    { ...validInstance, createdByRun: undefined },
  ]) {
    assert.throws(
      () => runtime.validateInstance(canonicalRunDir, bad),
      /Invalid (apiPort|uiPort|mockPort|dataPort|mockProvider|createdByRun)/,
      `malformed instance metadata must be rejected: ${JSON.stringify({
        apiPort: bad.apiPort,
        uiPort: bad.uiPort,
        mockPort: bad.mockPort,
        dataPort: bad.dataPort,
        mockProvider: bad.mockProvider,
        createdByRun: bad.createdByRun,
      })}`,
    );
  }
  assert.doesNotThrow(
    () =>
      runtime.validateInstance(canonicalRunDir, {
        ...validInstance,
        dataPort: null,
      }),
    'optional null dataPort is accepted',
  );

  // PID ownership must fail closed when the instance port is missing/invalid.
  const portChild = spawn(
    process.execPath,
    ['-e', 'setInterval(() => {}, 1000)'],
    { stdio: 'ignore', windowsHide: true },
  );
  try {
    await new Promise((resolve) => setTimeout(resolve, 150));
    for (const bad of [
      { ...validInstance, apiPort: undefined },
      { ...validInstance, apiPort: '' },
      { ...validInstance, uiPort: 0 },
      { ...validInstance, mockPort: null },
    ]) {
      assert.equal(
        runtime.isPidOwnedByInstance(portChild.pid, 'api', { ...bad, uiPort: bad.uiPort ?? 8117, mockPort: bad.mockPort ?? 3199 }),
        false,
        'invalid apiPort must never weaken process ownership validation',
      );
    }
    assert.equal(
      runtime.isPidOwnedByInstance(portChild.pid, 'mock', { ...validInstance, mockPort: null }),
      false,
      'null mockPort must never match a process command line',
    );
  } finally {
    try {
      portChild.kill();
    } catch {}
  }

  // Cleanup with malicious dataDir must reject before deleting anything.
  const marker = path.join(runDir, 'marker.txt');
  fs.writeFileSync(marker, 'keep');
  await assert.rejects(
    () =>
      runtime.cleanupInstance(canonicalRunDir, {
        ...validInstance,
        dataDir: repoRoot,
      }),
    /Refusing unexpected PGlite dataDir/,
  );
  assert.ok(fs.existsSync(marker), 'malicious cleanup must not delete the run dir');
  assert.ok(fs.existsSync(repoRoot), 'malicious cleanup must not delete the repo');

  // A non-owned PID is never killed, and validation fails closed first.
  const child = spawn(
    process.execPath,
    ['-e', 'setInterval(() => {}, 1000)'],
    { stdio: 'ignore', windowsHide: true },
  );
  try {
    await new Promise((resolve) => setTimeout(resolve, 150));
    const withForeignPid = {
      ...validInstance,
      createdByRun: false,
      mockPid: child.pid,
    };
    assert.equal(
      runtime.isPidOwnedByInstance(child.pid, 'mock', withForeignPid),
      false,
      'unrelated child process must not pass mock ownership validation',
    );
    assert.throws(
      () => runtime.validatePidOwnership(withForeignPid),
      /not owned by verification run/,
    );
    await assert.rejects(
      () => runtime.cleanupInstance(canonicalRunDir, withForeignPid),
      /not owned by verification run/,
    );
    assert.ok(fs.existsSync(marker), 'refused cleanup must leave scratch intact');
    assert.equal(child.kill(0), true, 'foreign process must still be alive');
  } finally {
    try {
      child.kill();
    } catch {}
  }

  // Valid cleanup removes only the approved scratch run dir (not repo state).
  await runtime.cleanupInstance(canonicalRunDir, {
    ...validInstance,
    createdByRun: false,
  });
  assert.equal(fs.existsSync(runDir), false, 'valid cleanup removes scratch run dir');
  assert.ok(fs.existsSync(repoRoot), 'valid cleanup never removes the repo root');
  fs.rmSync(scratchHost, { recursive: true, force: true });

  // CLI entry guards destructive --run-dir values before touching state.
  const launchGuard = spawnSync(
    process.execPath,
    [helperPath, 'launch', '--run-dir', '.'],
    { cwd: repoRoot, encoding: 'utf8' },
  );
  assert.notEqual(launchGuard.status, 0, 'launch --run-dir . must be rejected');
  const stopGuard = spawnSync(
    process.execPath,
    [helperPath, 'stop', '--run-dir', '.'],
    { cwd: repoRoot, encoding: 'utf8' },
  );
  assert.notEqual(stopGuard.status, 0, 'stop --run-dir . must be rejected');

  console.log('PASS: verification helper rejects unsafe scratch/data paths and foreign PIDs');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
