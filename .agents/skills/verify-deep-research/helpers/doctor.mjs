import { flagString } from './cli.mjs';
import {
  fetchText,
  getListeningPid,
  getProcessTreePids,
  isPidAlive,
  readInstance,
} from './runtime.mjs';

export async function buildDoctorReport(instance) {
  const checks = [];
  const add = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), detail });
    return Boolean(ok);
  };

  add('api process alive', isPidAlive(instance.apiPid), `pid ${instance.apiPid}`);
  add('ui process alive', isPidAlive(instance.uiPid), `pid ${instance.uiPid}`);
  if (instance.mockProvider) {
    add('mock provider process alive', isPidAlive(instance.mockPid), `pid ${instance.mockPid}`);
  }

  try {
    const response = await fetchText(`${instance.apiUrl}/api/ai/v1/models`, 5000);
    let parses = false;
    try {
      const json = JSON.parse(response.text);
      parses = Array.isArray(json.data);
    } catch {
      parses = false;
    }
    add(
      'API up-check returns JSON model list',
      response.status === 200 && parses,
      `GET ${instance.apiUrl}/api/ai/v1/models -> HTTP ${response.status}`,
    );
  } catch (error) {
    add('API up-check returns JSON model list', false, error instanceof Error ? error.message : String(error));
  }

  try {
    const response = await fetchText(`${instance.apiUrl}/api/deep-research/providers`, 5000);
    let count = -1;
    try {
      const json = JSON.parse(response.text);
      if (Array.isArray(json)) count = json.length;
    } catch {
      count = -1;
    }
    add(
      'search provider status route responds',
      response.status === 200 && count >= 0,
      `HTTP ${response.status}, ${count} provider statuses`,
    );
  } catch (error) {
    add('search provider status route responds', false, error instanceof Error ? error.message : String(error));
  }

  try {
    const response = await fetchText(`${instance.uiUrl}/deep-research`, 5000);
    add(
      'UI serves the app shell',
      response.status === 200 && response.text.includes('id="root"'),
      `GET ${instance.uiUrl}/deep-research -> HTTP ${response.status}`,
    );
  } catch (error) {
    add('UI serves the app shell', false, error instanceof Error ? error.message : String(error));
  }

  if (instance.mockProvider) {
    try {
      const response = await fetchText(`${instance.mockUrl}/health`, 3000);
      add('mock provider boundary healthy', response.status === 200, `GET ${instance.mockUrl}/health`);
    } catch (error) {
      add('mock provider boundary healthy', false, error instanceof Error ? error.message : String(error));
    }
  }

  const portChecks = [
    { name: 'API port owned by launched process tree', port: instance.apiPort, pid: instance.apiPid },
    { name: 'UI port owned by launched process tree', port: instance.uiPort, pid: instance.uiPid },
  ];
  if (instance.mockProvider) {
    portChecks.push({
      name: 'mock provider port owned by launched process tree',
      port: instance.mockPort,
      pid: instance.mockPid,
    });
  }
  for (const check of portChecks) {
    const owner = getListeningPid(check.port);
    const owned = owner ? getProcessTreePids(check.pid).has(owner) : false;
    add(
      check.name,
      Boolean(owner) && owned,
      owner ? `port ${check.port} listener pid ${owner}` : `port ${check.port} has no listener`,
    );
  }

  return { ok: checks.every((check) => check.ok), checks };
}

export async function cmdDoctor(flags) {
  if (!flags['run-dir']) throw new Error('doctor requires --run-dir <dir>');
  const runDir = flagString(flags, 'run-dir', '');
  const instance = readInstance(runDir);
  const report = await buildDoctorReport(instance);
  console.log(JSON.stringify({ command: 'doctor', ...report }, null, 2));
  if (!report.ok) process.exitCode = 1;
}
