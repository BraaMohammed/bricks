import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { flagString } from './cli.mjs';
import { buildDoctorReport } from './doctor.mjs';
import { API_DIR, IS_WINDOWS, readInstance, resolveScratchRunDir } from './runtime.mjs';
import { SCENARIO_NAMES, SCENARIOS } from './scenarios/index.mjs';

function findBrowserExecutable(puppeteer) {
  const configured = process.env.VERIFY_BROWSER_PATH || process.env.PUPPETEER_BROWSER_PATH;
  const candidates = [
    configured,
    IS_WINDOWS ? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' : null,
    IS_WINDOWS ? 'C:/Program Files/Microsoft/Edge/Application/msedge.exe' : null,
    IS_WINDOWS ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : null,
    IS_WINDOWS ? 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe' : null,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  try {
    const bundled = puppeteer.executablePath();
    if (bundled && fs.existsSync(bundled)) return bundled;
  } catch {
    // Fall through to the explicit error.
  }
  throw new Error(
    'No Chrome/Edge executable found. Set VERIFY_BROWSER_PATH to a Chrome/Edge/Chromium binary.',
  );
}

function attachNetworkCapture(page, network) {
  page.on('response', (response) => {
    const request = response.request();
    if (request.method() !== 'POST') return;
    const url = response.url();
    if (!url.includes('/api/deep-research/chat') && !url.includes('/api/deep-research/run')) return;
    response
      .text()
      .then((text) => {
        if (url.includes('/api/deep-research/chat')) {
          network.chatResponses.push({ url, text });
        } else {
          network.runResponses.push({ url, text });
        }
      })
      .catch((error) => {
        network.errors.push(
          `${url.includes('/chat') ? 'chat' : 'run'} response body unavailable: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
  });
}

export async function cmdDrive(flags) {
  if (!flags['run-dir'] || !flags['evidence'] || !flags['scenario']) {
    throw new Error('drive requires --run-dir <dir> --evidence <dir> --scenario <id>');
  }
  const runDir = resolveScratchRunDir(flagString(flags, 'run-dir', ''));
  const evidenceDir = path.resolve(flagString(flags, 'evidence', ''));
  const scenario = flagString(flags, 'scenario', '');
  const instance = readInstance(runDir);
  let model = flagString(flags, 'model', '');
  if (instance.mockProvider && !model) {
    throw new Error(
      'Mock-provider instances serve the Ollama mapping for qwen-3.6-35b; pass --model qwen-3.6-35b.',
    );
  }
  if (instance.mockProvider && model && model !== 'qwen-3.6-35b') {
    throw new Error(`Mock provider only supports --model qwen-3.6-35b, got ${model}`);
  }

  const doctor = await buildDoctorReport(instance);
  if (!doctor.ok) {
    throw new Error(`Instance failed doctor before driving: ${JSON.stringify(doctor.checks.filter((c) => !c.ok))}`);
  }

  fs.mkdirSync(evidenceDir, { recursive: true });
  const requireFromApi = createRequire(path.join(API_DIR, 'package.json'));
  // Node 26 rejects yargs 17's extensionless CJS `yargs/yargs` re-export when
  // puppeteer's transitive @puppeteer/browsers module loads its unused CLI.
  // Stub those two modules in the require cache before loading puppeteer.
  const Module = requireFromApi('node:module');
  for (const specifier of ['yargs/yargs', 'yargs/helpers']) {
    try {
      const resolved = requireFromApi.resolve(specifier);
      if (!requireFromApi.cache[resolved]) {
        const stub = new Module(resolved);
        stub.exports = specifier.endsWith('helpers')
          ? { hideBin: (argv) => argv.slice(2) }
          : () => ({});
        stub.loaded = true;
        stub.filename = resolved;
        requireFromApi.cache[resolved] = stub;
      }
    } catch {
      // Resolution differences are harmless if the module is never required.
    }
  }
  const puppeteerModule = requireFromApi('puppeteer');
  const puppeteer = puppeteerModule.default ?? puppeteerModule;
  const executablePath = findBrowserExecutable(puppeteer);
  const profileDir = path.join(runDir, 'browser-profile');
  fs.mkdirSync(profileDir, { recursive: true });

  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    userDataDir: profileDir,
    args: ['--no-first-run', '--no-default-browser-check', '--disable-features=LocalNetworkAccessChecks'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 1000 });
  await page.evaluateOnNewDocument(
    (apiUrl, selectedModel) => {
      try {
        localStorage.setItem('backend_api_url', apiUrl);
        if (selectedModel) localStorage.setItem('deep_research_model', selectedModel);
        localStorage.setItem('builder-promo-dismissed', String(Date.now()));
      } catch {
        // Origin not ready yet.
      }
    },
    instance.apiUrl,
    model || null,
  );
  const network = { chatResponses: [], runResponses: [], errors: [] };
  const consoleErrors = [];
  attachNetworkCapture(page, network);
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`));

  const goal = 'Find indie coffee roasters in Berlin with their website';
  let result;
  try {
    const scenarioRunner = SCENARIOS[scenario];
    if (!scenarioRunner) {
      throw new Error(
        `Unknown scenario "${scenario}". Expected ${SCENARIO_NAMES.join(', ')}.`,
      );
    }
    result = await scenarioRunner({ page, instance, evidenceDir, goal, network });
    result.browserExecutable = executablePath;
    result.consoleErrors = consoleErrors;
    fs.writeFileSync(path.join(evidenceDir, 'scenario-result.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify({ command: 'drive', ...result }, null, 2));
  } catch (error) {
    try {
      await page.screenshot({ path: path.join(evidenceDir, 'failure.png'), fullPage: true }).catch(() => {});
      const text = await page.evaluate(() => document.body?.innerText ?? '').catch(() => '');
      fs.writeFileSync(path.join(evidenceDir, 'failure.txt'), text);
    } catch {
      // Keep original error.
    }
    fs.writeFileSync(
      path.join(evidenceDir, 'scenario-error.json'),
      JSON.stringify(
        {
          scenario,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          mockProvider: instance.mockProvider,
          goal,
          networkCaptureErrors: network.errors,
          consoleErrors,
        },
        null,
        2,
      ),
    );
    throw error;
  } finally {
    await browser.close().catch(() => {});
  }
}
