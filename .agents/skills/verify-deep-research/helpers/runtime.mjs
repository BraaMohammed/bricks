import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const REPO_ROOT = path.resolve(HERE, '../../../..');
export const API_DIR = path.join(REPO_ROOT, 'api', 'bricks-api');
export const MOCK_PROVIDER_SCRIPT = path.join(HERE, 'mock-ollama-server.mjs');
export const DATA_DIR = path.join(API_DIR, '.pglite-data');
export const IS_WINDOWS = process.platform === 'win32';
const EXPECTED_DATA_DIR = path.join(API_DIR, '.pglite-data');

function samePath(a, b) {
  const left = path.resolve(a);
  const right = path.resolve(b);
  return IS_WINDOWS
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

function isInsidePath(child, parent) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return (
    relative.length > 0 &&
    !relative.startsWith('..') &&
    !path.isAbsolute(relative)
  );
}

function realpathLong(target) {
  return typeof fs.realpathSync.native === 'function'
    ? fs.realpathSync.native(target)
    : fs.realpathSync(target);
}

/** Canonicalizes a path while resolving symlinks on the nearest existing ancestor. */
export function canonicalizePath(target) {
  let current = path.resolve(target);
  const tail = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    tail.unshift(path.basename(current));
    current = parent;
  }
  const resolved = realpathLong(current);
  return tail.length > 0 ? path.join(resolved, ...tail) : resolved;
}

export function approvedScratchRoot() {
  return realpathLong(os.tmpdir());
}

/** Validates and canonicalizes a scratch run dir under the approved temp root. */
export function resolveScratchRunDir(input) {
  if (typeof input !== 'string' || !input.trim()) {
    throw new Error('--run-dir must be a non-empty path inside the temp scratch root');
  }
  if (input.trim() === '.') {
    throw new Error('--run-dir may not be "."; choose a scratch directory under the temp root');
  }
  const resolved = path.resolve(input);
  const canonical = canonicalizePath(resolved);
  const scratchRoot = approvedScratchRoot();
  const repoRoot = canonicalizePath(REPO_ROOT);
  const apiDir = canonicalizePath(API_DIR);
  const dataDir = canonicalizePath(DATA_DIR);
  if (!isInsidePath(canonical, scratchRoot)) {
    throw new Error(
      `Refusing --run-dir outside the approved temp scratch root (${scratchRoot}): ${canonical}`,
    );
  }
  if (
    samePath(canonical, scratchRoot) ||
    samePath(canonical, repoRoot) ||
    isInsidePath(canonical, repoRoot)
  ) {
    throw new Error(`Refusing --run-dir inside the repository/worktree: ${canonical}`);
  }
  if (
    samePath(canonical, apiDir) ||
    samePath(canonical, dataDir) ||
    isInsidePath(canonical, dataDir)
  ) {
    throw new Error(`Refusing --run-dir pointing at PGlite data or API directory: ${canonical}`);
  }
  return canonical;
}

/** Validates instance paths before any process kill or recursive deletion. */
function isValidPort(value) {
  return Number.isInteger(value) && value >= 1 && value <= 65535;
}

function assertPort(value, label) {
  if (!isValidPort(value)) {
    throw new Error(`Invalid ${label} in instance metadata: ${String(value)}`);
  }
}

export function validateInstance(runDir, instance) {
  const canonicalRunDir = resolveScratchRunDir(runDir);
  if (!instance || typeof instance !== 'object') {
    throw new Error('Invalid verification instance metadata');
  }
  if (typeof instance.createdByRun !== 'boolean') {
    throw new Error(
      `Invalid createdByRun in instance metadata: ${String(instance.createdByRun)}`,
    );
  }
  if (typeof instance.mockProvider !== 'boolean') {
    throw new Error(
      `Invalid mockProvider in instance metadata: ${String(instance.mockProvider)}`,
    );
  }
  assertPort(instance.apiPort, 'apiPort');
  assertPort(instance.uiPort, 'uiPort');
  const needsMockPort =
    instance.mockProvider === true || instance.mockPid != null;
  if (needsMockPort) {
    assertPort(instance.mockPort, 'mockPort');
  } else if (instance.mockPort != null) {
    assertPort(instance.mockPort, 'mockPort');
  }
  if (instance.dataPort != null) {
    assertPort(instance.dataPort, 'dataPort');
  }
  const instanceRunDir =
    typeof instance.runDir === 'string' ? canonicalizePath(instance.runDir) : '';
  if (!samePath(instanceRunDir, canonicalRunDir)) {
    throw new Error(
      `Instance runDir mismatch: expected ${canonicalRunDir}, got ${String(instance.runDir)}`,
    );
  }
  const expectedDataDir = canonicalizePath(EXPECTED_DATA_DIR);
  const expectedRepoRoot = canonicalizePath(REPO_ROOT);
  const instanceDataDir =
    typeof instance.dataDir === 'string' ? canonicalizePath(instance.dataDir) : '';
  if (!samePath(instanceDataDir, expectedDataDir)) {
    throw new Error(
      `Refusing unexpected PGlite dataDir: expected ${expectedDataDir}, got ${String(instance.dataDir)}`,
    );
  }
  const instanceRepoRoot =
    typeof instance.repoRoot === 'string' ? canonicalizePath(instance.repoRoot) : '';
  if (!samePath(instanceRepoRoot, expectedRepoRoot)) {
    throw new Error(
      `Instance repoRoot mismatch: expected ${expectedRepoRoot}, got ${String(instance.repoRoot)}`,
    );
  }
  for (const key of ['apiPid', 'uiPid', 'mockPid']) {
    const value = instance[key];
    if (value === null || value === undefined) continue;
    if (!Number.isInteger(value) || value <= 0) {
      throw new Error(`Invalid ${key} in instance metadata: ${String(value)}`);
    }
  }
  return { runDir: canonicalRunDir, dataDir: expectedDataDir };
}

function getProcessCommandLine(pid) {
  try {
    if (IS_WINDOWS) {
      const output = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `(Get-CimInstance Win32_Process -Filter "ProcessId = ${Number(pid)}").CommandLine`,
        ],
        { encoding: 'utf8', timeout: 15_000 },
      ).trim();
      return output || null;
    }
    const output = execFileSync('ps', ['-ww', '-p', String(pid), '-o', 'args='], {
      encoding: 'utf8',
      timeout: 10_000,
    }).trim();
    return output || null;
  } catch {
    return null;
  }
}

/** Verifies a live recorded PID's command line belongs to this launched role. */
export function isPidOwnedByInstance(pid, role, instance) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  const port =
    role === 'api'
      ? instance?.apiPort
      : role === 'ui'
        ? instance?.uiPort
        : role === 'mock'
          ? instance?.mockPort
          : undefined;
  if (!isValidPort(port)) return false;
  const commandLine = getProcessCommandLine(pid);
  if (!commandLine) return false;
  const portText = String(port);
  if (role === 'api') {
    return /next/i.test(commandLine) && commandLine.includes(portText);
  }
  if (role === 'ui') {
    return /vite/i.test(commandLine) && commandLine.includes(portText);
  }
  if (role === 'mock') {
    return (
      commandLine.includes('mock-ollama-server.mjs') &&
      commandLine.includes(portText)
    );
  }
  return false;
}

export function validatePidOwnership(instance) {
  const roles = [
    ['apiPid', 'api'],
    ['uiPid', 'ui'],
    ['mockPid', 'mock'],
  ];
  for (const [key, role] of roles) {
    const pid = instance[key];
    if (!Number.isInteger(pid)) continue;
    if (!isPidAlive(pid)) continue;
    if (!isPidOwnedByInstance(pid, role, instance)) {
      throw new Error(
        `Refusing to stop ${role} PID ${pid}: process is not owned by verification run ${instance.runId ?? '(unknown)'}`,
      );
    }
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor(check, timeoutMs, intervalMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  const detail = lastError ? `: ${lastError instanceof Error ? lastError.message : String(lastError)}` : '';
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}${detail}`);
}

export async function fetchText(url, timeoutMs = 10_000) {
  const response = await fetch(url, {
    headers: { Origin: 'http://localhost:8080' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  return { status: response.status, text };
}

export function assertPortFree(port, label) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', (error) => {
      reject(new Error(`${label} port ${port} is already in use (${error.code ?? error.message})`));
    });
    server.once('listening', () => {
      server.close(() => resolve());
    });
    server.listen(port, '127.0.0.1');
  });
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error && error.code === 'EPERM';
  }
}

export function killProcessTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (IS_WINDOWS) {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  try {
    // Detached children lead their own process group.
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // Already gone.
    }
  }
}

export function getListeningPid(port) {
  try {
    if (IS_WINDOWS) {
      const output = execFileSync('netstat', ['-ano', '-p', 'tcp'], {
        encoding: 'utf8',
        timeout: 10_000,
      });
      const pattern = new RegExp(`^\\s*TCP\\s+\\S+:${port}\\s+\\S+\\s+LISTENING\\s+(\\d+)\\s*$`, 'im');
      const match = output.match(pattern);
      return match ? Number(match[1]) : null;
    }
    const output = execFileSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], {
      encoding: 'utf8',
      timeout: 10_000,
    }).trim();
    const first = output.split(/\s+/).filter(Boolean)[0];
    return first ? Number(first) : null;
  } catch {
    return null;
  }
}

export function getProcessTreePids(rootPid) {
  const owned = new Set([rootPid]);
  try {
    let lines = [];
    if (IS_WINDOWS) {
      const output = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }',
        ],
        { encoding: 'utf8', timeout: 15_000 },
      );
      lines = output.split(/\r?\n/);
    } else {
      const output = execFileSync('ps', ['-eo', 'pid=,ppid='], {
        encoding: 'utf8',
        timeout: 10_000,
      });
      lines = output.split(/\r?\n/);
    }
    const children = new Map();
    for (const line of lines) {
      const match = line.trim().match(/^(\d+)\s+(\d+)$/);
      if (!match) continue;
      const pid = Number(match[1]);
      const ppid = Number(match[2]);
      const list = children.get(ppid) ?? [];
      list.push(pid);
      children.set(ppid, list);
    }
    const queue = [rootPid];
    while (queue.length > 0) {
      const current = queue.shift();
      for (const child of children.get(current) ?? []) {
        if (owned.has(child)) continue;
        owned.add(child);
        queue.push(child);
      }
    }
  } catch {
    // Fall back to the recorded PID only.
  }
  return owned;
}

export function readInstance(runDir) {
  const canonicalRunDir = resolveScratchRunDir(runDir);
  const instancePath = path.join(canonicalRunDir, 'instance.json');
  if (!fs.existsSync(instancePath)) {
    throw new Error(`No launched instance found at ${instancePath}. Run launch first.`);
  }
  const instance = JSON.parse(fs.readFileSync(instancePath, 'utf8'));
  validateInstance(canonicalRunDir, instance);
  return { ...instance, runDir: canonicalRunDir };
}

export function spawnLogged(name, command, args, cwd, env, logPath) {
  const logFd = fs.openSync(logPath, 'a');
  fs.writeFileSync(
    logFd,
    `\n[${name}] ${new Date().toISOString()} starting ${command} ${args.join(' ')}\n`,
  );
  const child = spawn(command, args, {
    cwd,
    env,
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
    detached: !IS_WINDOWS,
  });
  fs.closeSync(logFd);
  child.on('error', (error) => {
    try {
      fs.appendFileSync(logPath, `[${name}] process error: ${error.message}\n`);
    } catch {
      // Log path may already be removed by cleanup.
    }
  });
  child.unref();
  return { child };
}

function assertSafeRemovalTarget(target, allowedRoot, label, options = {}) {
  const canonical = canonicalizePath(target);
  const root = canonicalizePath(allowedRoot);
  const repoRoot = canonicalizePath(REPO_ROOT);
  const apiDir = canonicalizePath(API_DIR);
  const dataDir = canonicalizePath(EXPECTED_DATA_DIR);
  const scratchRoot = approvedScratchRoot();
  const allowExpectedDataDir =
    Boolean(options.allowExpectedDataDir) && samePath(canonical, dataDir);
  if (
    samePath(canonical, path.parse(canonical).root) ||
    samePath(canonical, root) ||
    samePath(canonical, repoRoot) ||
    samePath(canonical, apiDir) ||
    samePath(canonical, scratchRoot) ||
    (!allowExpectedDataDir && isInsidePath(canonical, repoRoot))
  ) {
    throw new Error(`Refusing recursive deletion of unsafe ${label}: ${canonical}`);
  }
  if (!isInsidePath(canonical, root)) {
    throw new Error(`Refusing recursive deletion outside approved root for ${label}: ${canonical}`);
  }
  return canonical;
}

function safeRemoveDataDir(instance) {
  if (!instance.createdByRun) return;
  const expectedDataDir = canonicalizePath(EXPECTED_DATA_DIR);
  if (!samePath(instance.dataDir, expectedDataDir)) {
    throw new Error(
      `Refusing to delete unexpected PGlite dataDir: expected ${expectedDataDir}, got ${String(instance.dataDir)}`,
    );
  }
  if (!fs.existsSync(expectedDataDir)) return;
  if (fs.lstatSync(expectedDataDir).isSymbolicLink()) {
    throw new Error(`Refusing to delete symlinked PGlite dataDir: ${expectedDataDir}`);
  }
  const target = assertSafeRemovalTarget(
    expectedDataDir,
    API_DIR,
    'PGlite dataDir',
    { allowExpectedDataDir: true },
  );
  fs.rmSync(target, { recursive: true, force: true });
}

export function captureServiceLogTails(
  runDir,
  logNames = ['api.log', 'ui.log', 'mock.log'],
  maxLines = 25,
) {
  const sections = [];
  for (const logName of logNames) {
    const logPath = path.join(runDir, logName);
    if (!fs.existsSync(logPath)) continue;
    const tail = fs
      .readFileSync(logPath, 'utf8')
      .split(/\r?\n/)
      .slice(-maxLines)
      .join('\n');
    if (tail.trim()) sections.push(`--- ${logName} tail ---\n${tail}`);
  }
  return sections.join('\n');
}

export async function cleanupInstance(runDir, instance, options = {}) {
  const validated = validateInstance(runDir, instance);
  validatePidOwnership(instance);
  for (const pid of [instance.uiPid, instance.apiPid, instance.mockPid]) {
    if (Number.isInteger(pid)) killProcessTree(pid);
  }
  await sleep(500);
  safeRemoveDataDir(instance);
  if (!options.keepRunDir && fs.existsSync(validated.runDir)) {
    const target = assertSafeRemovalTarget(
      validated.runDir,
      approvedScratchRoot(),
      'run dir',
    );
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch {
      // Retain scratch if a file handle is still closing on Windows.
    }
  }
}
