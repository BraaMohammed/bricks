#!/usr/bin/env node
/**
 * Verification harness for Bricks' AI Deep Researcher.
 *
 * Commands:
 *   launch  Start isolated API + UI (+ optional deterministic provider) and write instance.json.
 *   doctor  Read-only health check for a launched instance.
 *   drive   Drive one mapped feature in a real browser and capture named evidence.
 *   stop    Tear down only the processes and scratch state created by launch.
 *
 * Run with --help for flags.
 */

import { parseCli, usage } from './cli.mjs';
import { cmdDoctor } from './doctor.mjs';
import { cmdDrive } from './drive.mjs';
import { cmdLaunch } from './launch.mjs';
import { cmdStop } from './teardown.mjs';

async function main() {
  const { command, flags } = parseCli(process.argv.slice(2));
  if (!command || flags.help || command === 'help') {
    usage();
    return;
  }
  switch (command) {
    case 'launch':
      await cmdLaunch(flags);
      break;
    case 'doctor':
      await cmdDoctor(flags);
      break;
    case 'drive':
      await cmdDrive(flags);
      break;
    case 'stop':
      await cmdStop(flags);
      break;
    default:
      throw new Error(`Unknown command "${command}". Run --help.`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
