import fs from 'node:fs';
import path from 'node:path';
import { flagBool, flagInt, flagString } from './cli.mjs';
import {
  API_DIR,
  DATA_DIR,
  MOCK_PROVIDER_SCRIPT,
  REPO_ROOT,
  assertPortFree,
  cleanupInstance,
  fetchText,
  isPidAlive,
  resolveScratchRunDir,
  spawnLogged,
  waitFor,
} from './runtime.mjs';

export async function cmdLaunch(flags) {
  if (!flags['run-dir']) throw new Error('launch requires --run-dir <dir>');
  const runDir = resolveScratchRunDir(flagString(flags, 'run-dir', ''));
  const apiPort = flagInt(flags, 'api-port', 3107);
  const uiPort = flagInt(flags, 'ui-port', 8117);
  const dataPort = flagInt(flags, 'data-port', 55432);
  const mockProvider = flagBool(flags, 'mock-provider');
  const mockPort = flagInt(flags, 'mock-port', 3199);
  const reuseData = flagBool(flags, 'reuse-data');

  if (fs.existsSync(path.join(runDir, 'instance.json'))) {
    throw new Error(`A run directory with an instance already exists: ${runDir}. Stop it first.`);
  }
  if (fs.existsSync(DATA_DIR)) {
    if (!reuseData) {
      throw new Error(
        `PGlite data directory already exists at ${DATA_DIR}. Launch needs an empty data dir; ` +
          `use a fresh worktree or pass --reuse-data to append to existing local data (cleanup will not delete it).`,
      );
    }
  }

  const nextBin = path.join(API_DIR, 'node_modules', 'next', 'dist', 'bin', 'next');
  const viteBin = path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(nextBin) || !fs.existsSync(viteBin)) {
    throw new Error(
      `Dependencies are missing. Run npm ci in the repo root and in api/bricks-api before launching.`,
    );
  }

  await assertPortFree(apiPort, 'API');
  await assertPortFree(uiPort, 'UI');
  await assertPortFree(dataPort, 'PGlite socket');
  if (mockProvider) await assertPortFree(mockPort, 'mock provider');

  fs.mkdirSync(runDir, { recursive: true });
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const uiUrl = `http://127.0.0.1:${uiPort}`;
  const instance = {
    runId: `verify-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    repoRoot: REPO_ROOT,
    apiDir: API_DIR,
    dataDir: DATA_DIR,
    createdByRun: !fs.existsSync(DATA_DIR),
    runDir,
    apiPort,
    uiPort,
    dataPort,
    apiUrl,
    uiUrl,
    mockProvider,
    mockPort: mockProvider ? mockPort : null,
    mockUrl: mockProvider ? `http://127.0.0.1:${mockPort}` : null,
    startedAt: new Date().toISOString(),
    apiPid: null,
    uiPid: null,
    mockPid: null,
  };

  try {
    fs.writeFileSync(path.join(runDir, 'instance.json'), JSON.stringify(instance, null, 2));

    if (mockProvider) {
      const mock = spawnLogged(
        'mock-provider',
        process.execPath,
        [MOCK_PROVIDER_SCRIPT, '--port', String(mockPort)],
        REPO_ROOT,
        process.env,
        path.join(runDir, 'mock.log'),
      );
      instance.mockPid = mock.child.pid;
      await waitFor(
        async () => {
          const response = await fetchText(`${instance.mockUrl}/health`, 3000);
          return response.status === 200;
        },
        15_000,
        200,
        'mock provider health',
      );
    }

    const apiEnv = {
      ...process.env,
      NEXT_TELEMETRY_DISABLED: '1',
      PGLITE_SOCKET_PORT: String(dataPort),
      SELF_BASE_URL: apiUrl,
      ...(mockProvider ? { OLLAMA_BASE_URL: instance.mockUrl } : {}),
    };
    const api = spawnLogged(
      'api',
      process.execPath,
      [nextBin, 'dev', '--turbopack', '-p', String(apiPort)],
      API_DIR,
      apiEnv,
      path.join(runDir, 'api.log'),
    );
    instance.apiPid = api.child.pid;
    await waitFor(
      async () => {
        const response = await fetchText(`${apiUrl}/api/ai/v1/models`, 5000);
        if (response.status !== 200) return false;
        const json = JSON.parse(response.text);
        return Array.isArray(json.data);
      },
      120_000,
      500,
      'API /api/ai/v1/models',
    );

    const ui = spawnLogged(
      'ui',
      process.execPath,
      [viteBin, '--host', '127.0.0.1', '--port', String(uiPort), '--strictPort'],
      REPO_ROOT,
      { ...process.env, BROWSER: 'none' },
      path.join(runDir, 'ui.log'),
    );
    instance.uiPid = ui.child.pid;
    await waitFor(
      async () => {
        const response = await fetchText(`${uiUrl}/deep-research`, 5000);
        return response.status === 200 && response.text.includes('id="root"');
      },
      60_000,
      500,
      'UI /deep-research',
    );

    fs.writeFileSync(path.join(runDir, 'instance.json'), JSON.stringify(instance, null, 2));
    console.log(JSON.stringify({ ok: true, command: 'launch', instance }, null, 2));
    // Stay alive as a supervisor so harnesses that reap a command's process
    // tree do not kill the launched services while verification is running.
    // `stop` tears down the recorded children; this process then exits.
    const supervisedPids = [instance.mockPid, instance.apiPid, instance.uiPid].filter(
      (pid) => Number.isInteger(pid),
    );
    await new Promise((resolve) => {
      const timer = setInterval(() => {
        if (supervisedPids.every((pid) => !isPidAlive(pid))) {
          clearInterval(timer);
          resolve();
        }
      }, 1000);
    });
    console.log('All launched processes stopped; supervisor exiting.');
  } catch (error) {
    for (const logName of ['api.log', 'ui.log', 'mock.log']) {
      const logPath = path.join(runDir, logName);
      if (fs.existsSync(logPath)) {
        const tail = fs.readFileSync(logPath, 'utf8').split(/\r?\n/).slice(-25).join('\n');
        if (tail.trim()) console.error(`--- ${logName} tail ---\n${tail}`);
      }
    }
    await cleanupInstance(runDir, instance, { keepRunDir: false });
    throw error;
  }
}
