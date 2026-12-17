#!/usr/bin/env node
/**
 * Runnable repro/test check for the repository:
 *   npm test
 * Runs every frontend CJS repro under scripts/repro and every backend TS/MTS
 * repro under api/bricks-api/scripts/repro, with a per-script timeout.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const runFrontend = !args.has('--backend-only');
const runBackend = !args.has('--frontend-only');
const timeoutMs = Number(process.env.REPRO_TIMEOUT_MS || 90_000);

function runProcess(command, commandArgs, cwd, timeout) {
  return new Promise((resolve) => {
    const child = spawn(command, commandArgs, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    const collect = (chunk) => {
      output += chunk.toString();
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const timer = setTimeout(() => {
      output += `\n[timeout after ${timeout}ms]`;
      if (process.platform === 'win32') {
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        child.kill('SIGKILL');
      }
      resolve({ code: 124, output });
    }, timeout);
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: 1, output: `${output}\n${error.message}` });
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, output });
    });
  });
}

async function main() {
  const candidates = [];
  if (runFrontend) {
    const dir = path.join(root, 'scripts', 'repro');
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      throw new Error(`Missing frontend repro directory: ${dir}`);
    }
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.cjs')).sort();
    if (files.length === 0) {
      throw new Error(`No frontend repro scripts found in ${dir}`);
    }
    for (const name of files) {
      candidates.push({
        label: `frontend/${name}`,
        command: process.execPath,
        args: [path.join(dir, name)],
        cwd: root,
      });
    }
  }
  if (runBackend) {
    const dir = path.join(root, 'api', 'bricks-api', 'scripts', 'repro');
    const apiDir = path.join(root, 'api', 'bricks-api');
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      throw new Error(`Missing backend repro directory: ${dir}`);
    }
    const files = fs
      .readdirSync(dir)
      .filter((f) => /\.(ts|mts)$/.test(f))
      .sort();
    if (files.length === 0) {
      throw new Error(`No backend repro scripts found in ${dir}`);
    }
    const tsxCli = path.join(apiDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
    if (!fs.existsSync(tsxCli)) {
      throw new Error('api/bricks-api dependencies missing; run npm ci in api/bricks-api');
    }
    for (const name of files) {
      candidates.push({
        label: `backend/${name}`,
        command: process.execPath,
        args: [tsxCli, path.join(dir, name)],
        cwd: apiDir,
      });
    }
  }

  if (candidates.length === 0) {
    throw new Error(
      'No repro cases selected; refusing to report an empty test run as passing',
    );
  }
  const cases = candidates;

  let failures = 0;
  for (const testCase of cases) {
    const result = await runProcess(
      testCase.command,
      testCase.args,
      testCase.cwd,
      timeoutMs,
    );
    if (result.code === 0) {
      console.log(`PASS ${testCase.label}`);
    } else {
      failures += 1;
      console.error(`FAIL ${testCase.label} (exit ${result.code})`);
      console.error(
        result.output
          .split(/\r?\n/)
          .filter(Boolean)
          .slice(-12)
          .join('\n'),
      );
    }
  }
  console.log(`\n${cases.length - failures}/${cases.length} repro scripts passed`);
  if (failures > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
