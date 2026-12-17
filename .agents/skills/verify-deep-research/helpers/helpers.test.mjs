import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DATA_DIR,
  MOCK_PROVIDER_SCRIPT,
  REPO_ROOT,
  approvedScratchRoot,
  canonicalizePath,
  captureServiceLogTails,
  resolveScratchRunDir,
  validateInstance,
} from './runtime.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bricks-verify-helper-test-'));
try {
  // Scratch dir guards: only temp paths outside the repo/data dirs.
  assert.equal(
    path.resolve(approvedScratchRoot()),
    path.resolve(canonicalizePath(os.tmpdir())),
  );
  assert.throws(() => resolveScratchRunDir('.'), /may not be "\."/);
  assert.throws(() => resolveScratchRunDir(REPO_ROOT), /Refusing --run-dir/);
  assert.throws(() => resolveScratchRunDir(DATA_DIR), /Refusing --run-dir/);
  assert.throws(
    () => resolveScratchRunDir(path.join(path.parse(REPO_ROOT).root, 'outside-temp')),
    /outside the approved temp scratch root/,
  );
  const validScratch = path.join(root, 'scratch');
  fs.mkdirSync(validScratch);
  assert.equal(resolveScratchRunDir(validScratch), canonicalizePath(validScratch));
  assert.ok(fs.existsSync(MOCK_PROVIDER_SCRIPT), 'mock Ollama provider helper exists');

  // Service log tails are captured before scratch cleanup, bounded to the end.
  const logDir = path.join(root, 'logs');
  fs.mkdirSync(logDir);
  const apiLines = Array.from({ length: 30 }, (_unused, index) => `api line ${index}`);
  fs.writeFileSync(path.join(logDir, 'api.log'), `${apiLines.join('\n')}\n`);
  fs.writeFileSync(path.join(logDir, 'ui.log'), 'ui failed\n');
  fs.writeFileSync(path.join(logDir, 'mock.log'), 'mock failed\n');
  const tails = captureServiceLogTails(logDir);
  assert.match(tails, /api: [\s\S]*|api\.log tail[\s\S]*api line 29/, 'API log tail captured');
  assert.match(tails, /ui failed/);
  assert.match(tails, /mock failed/);
  assert.doesNotMatch(tails, /api line 0/, 'tails keep only the end of each log');
  fs.rmSync(logDir, { recursive: true, force: true });
  assert.equal(fs.existsSync(logDir), false, 'cleanup can remove scratch after log capture');

  // Instance metadata guards reject unsafe records before process cleanup.
  const baseInstance = {
    repoRoot: REPO_ROOT,
    apiDir: path.join(REPO_ROOT, 'api', 'bricks-api'),
    dataDir: DATA_DIR,
    createdByRun: true,
    mockProvider: true,
    mockPort: 3199,
    apiPort: 3107,
    uiPort: 8117,
    dataPort: 55432,
    runDir: validScratch,
    apiPid: 1,
    uiPid: 2,
    mockPid: 3,
  };
  const validated = validateInstance(validScratch, baseInstance);
  assert.equal(validated.runDir, canonicalizePath(validScratch));
  assert.throws(
    () => validateInstance(validScratch, { ...baseInstance, createdByRun: 'yes' }),
    /createdByRun/,
  );
  assert.throws(
    () => validateInstance(validScratch, { ...baseInstance, apiPort: 70000 }),
    /Invalid apiPort/,
  );

  console.log('verify-deep-research helper tests passed');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
