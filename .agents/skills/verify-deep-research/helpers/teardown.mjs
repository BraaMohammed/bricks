import fs from 'node:fs';
import { flagBool, flagString } from './cli.mjs';
import { cleanupInstance, readInstance, resolveScratchRunDir } from './runtime.mjs';

export async function cmdStop(flags) {
  if (!flags['run-dir']) throw new Error('stop requires --run-dir <dir>');
  const runDir = resolveScratchRunDir(flagString(flags, 'run-dir', ''));
  const instance = readInstance(runDir);
  await cleanupInstance(runDir, instance, { keepRunDir: flagBool(flags, 'keep-run-dir') });
  console.log(JSON.stringify({ ok: true, command: 'stop', stopped: [instance.uiPid, instance.apiPid, instance.mockPid].filter(Boolean), removedDataDir: instance.createdByRun && !fs.existsSync(instance.dataDir) }, null, 2));
}
