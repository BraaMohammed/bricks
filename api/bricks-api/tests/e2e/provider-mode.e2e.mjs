/**
 * Real-app verification for Provider Mode.
 *
 * Uploads a one-row CSV in the browser, configures the four Provider Mode
 * options through the Formula Editor UI, runs each column's cell, and captures
 * the resulting cell values + a screenshot. Uses the configured backend and
 * may spend provider credits (live Icypeas calls).
 *
 * Usage (from api/bricks-api):
 *   node tests/e2e/provider-mode.e2e.mjs
 *
 * Env:
 *   UI_URL        default http://127.0.0.1:8080
 *   API_URL       default http://localhost:3000
 *   EVIDENCE_DIR  default <os.tmpdir()>/bricks-verify-provider-mode/<timestamp>
 *   SKIP_ACTIONS  comma-separated column names to skip configuring/executing/checking
 *                 (Find Email, Phone Result, People Result, Verify Result); default none
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const puppeteer = (await import('puppeteer')).default;

const UI_URL = process.env.UI_URL || 'http://127.0.0.1:8080';
const API_URL = (process.env.API_URL || 'http://localhost:3000').replace(/\/+$/, '');
const EVIDENCE_DIR = process.env.EVIDENCE_DIR || path.join(os.tmpdir(), 'bricks-verify-provider-mode', String(Date.now()));

const CSV = [
  'First Name,Last Name,Company Domain,Work Email,Profile URL,Find Email,Phone Result,People Result,Verify Result',
  'Pierre-Baptiste,Landoin,icypeas.com,pierre.landoin@icypeas.com,https://www.linkedin.com/in/pierre-baptiste-landoin-icypeas,,,,',
].join('\n');

const ACTIONS = [
  { column: 'Find Email', optionLabel: 'Find Email' },
  { column: 'Phone Result', optionLabel: 'Find Phone Number' },
  { column: 'People Result', optionLabel: 'Find People' },
  { column: 'Verify Result', optionLabel: 'Verify Email' },
];

async function waitForHttp(url, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { headers: { Origin: UI_URL } });
      if (res.ok || res.status < 500) return;
      lastError = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`Timed out waiting for ${url}: ${lastError?.message ?? 'no response'}`);
}

async function setInputValue(page, selector, value) {
  const handle = await page.$(selector);
  if (!handle) throw new Error(`Input not found: ${selector}`);
  await handle.evaluate((el, nextValue) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, nextValue);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

async function clickByText(page, selector, text) {
  const found = await page.evaluate((sel, label) => {
    document.querySelectorAll('[data-verify-click]').forEach((el) => el.removeAttribute('data-verify-click'));
    const matches = [...document.querySelectorAll(sel)].filter((candidate) => {
      const normalized = candidate.textContent?.replace(/\s+/g, ' ').trim();
      if (normalized !== label) return false;
      const rect = candidate.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    const el = matches[matches.length - 1];
    if (!el) return false;
    el.setAttribute('data-verify-click', '1');
    return true;
  }, selector, text);
  if (!found) throw new Error(`Element not found: ${selector} with text "${text}"`);
  await page.click('[data-verify-click="1"]');
}

async function openFormulaEditorForColumn(page, column) {
  const clicked = await page.evaluate((label) => {
    const th = [...document.querySelectorAll('thead th')].find((cell) =>
      [...cell.querySelectorAll('span')].some((span) => span.textContent?.trim() === label),
    );
    if (!th) return { ok: false, reason: 'header not found' };
    const buttons = th.querySelectorAll('button');
    if (buttons.length < 2) return { ok: false, reason: `expected >=2 header buttons, got ${buttons.length}` };
    buttons[1].click();
    return { ok: true };
  }, column);
  if (!clicked.ok) throw new Error(`Could not open formula editor for ${column}: ${clicked.reason}`);
  await page.waitForFunction(
    (label) => document.body.textContent?.includes(`Edit Formula: ${label}`),
    { timeout: 10_000 },
    column,
  );
  await page.waitForFunction(() => {
    const tab = [...document.querySelectorAll('button[role="tab"]')].find(
      (button) => button.textContent?.replace(/\s+/g, ' ').trim() === 'Provider Mode',
    );
    if (!tab) return false;
    const rect = tab.getBoundingClientRect();
    return rect.width > 0 && rect.left >= 0 && rect.right <= window.innerWidth;
  }, { timeout: 5_000 });
}

async function selectProviderOption(page, optionLabel) {
  await page.click('#provider-option');
  await page.waitForSelector('[role="option"]', { timeout: 5_000 });
  await new Promise((resolve) => setTimeout(resolve, 200));
  await clickByText(page, '[role="option"]', optionLabel);
  await page.waitForFunction(
    (label) => document.querySelector('#provider-option')?.textContent?.includes(label),
    { timeout: 5_000 },
    optionLabel,
  );
  await new Promise((resolve) => setTimeout(resolve, 150));
}

async function fillActionInputs(page, optionLabel) {
  if (optionLabel === 'Find Email') {
    await setInputValue(page, 'input[placeholder="{First Name}"]', '{First Name}');
    await setInputValue(page, 'input[placeholder="{Last Name}"]', '{Last Name}');
    await setInputValue(page, 'input[placeholder="{Company Domain}"]', '{Company Domain}');
  } else if (optionLabel === 'Find Phone Number') {
    await setInputValue(page, 'input[placeholder="{Email or LinkedIn URL}"]', '{Work Email}');
  } else if (optionLabel === 'Verify Email') {
    await setInputValue(page, 'input[placeholder="{Email}"]', '{Work Email}');
  } else if (optionLabel === 'Find People') {
    await setInputValue(page, 'input[placeholder="{Company}"]', 'Icypeas');
  } else {
    throw new Error(`Unsupported option ${optionLabel}`);
  }
}

async function configureColumn(page, { column, optionLabel }) {
  await openFormulaEditorForColumn(page, column);
  await clickByText(page, 'button[role="tab"]', 'Provider Mode');
  await page.waitForFunction(() => document.body.textContent?.includes('Provider action'), { timeout: 10_000 });
  const columnsPlacement = await page.evaluate(() => {
    const columnsHeading = [...document.querySelectorAll('h4')].find((el) =>
      el.textContent?.includes('Available Columns'),
    );
    const featureTitle = [...document.querySelectorAll('p')].find(
      (el) => el.textContent?.trim() === 'Provider Mode',
    );
    const actionSelect = document.querySelector('#provider-option');
    if (!columnsHeading || !featureTitle || !actionSelect) return false;
    const featureCard = featureTitle.closest('.border-dashed') ?? featureTitle.parentElement?.parentElement?.parentElement;
    if (!featureCard) return false;
    const cardBottom = featureCard.getBoundingClientRect().bottom;
    const headingTop = columnsHeading.getBoundingClientRect().top;
    return cardBottom <= headingTop && headingTop < actionSelect.getBoundingClientRect().top;
  });
  if (!columnsPlacement) {
    throw new Error('Available Columns must sit below the feature description card and above the inputs');
  }
  await selectProviderOption(page, optionLabel);
  await fillActionInputs(page, optionLabel);
  await clickByText(page, 'button', 'Save Formula');
  await page.waitForFunction(
    (label) => !document.body.textContent?.includes(`Edit Formula: ${label}`),
    { timeout: 10_000 },
    column,
  );
}

async function executeCellForColumn(page, column, headers, timeoutMs = 75_000) {
  const columnIndex = headers.indexOf(column);
  if (columnIndex < 0) throw new Error(`Column not in headers: ${column}`);

  const clicked = await page.evaluate((idx) => {
    const row = document.querySelector('tbody tr');
    if (!row) return { ok: false, reason: 'no table row' };
    const td = row.querySelectorAll('td')[idx + 1];
    if (!td) return { ok: false, reason: 'no cell' };
    const buttons = td.querySelectorAll('button');
    if (!buttons.length) return { ok: false, reason: 'no execute button in cell' };
    buttons[0].click();
    return { ok: true, buttonCount: buttons.length };
  }, columnIndex);
  if (!clicked.ok) throw new Error(`Could not execute cell for ${column}: ${clicked.reason}`);

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await page.evaluate((idx) => {
      const row = document.querySelector('tbody tr');
      const td = row?.querySelectorAll('td')[idx + 1];
      if (!td) return '';
      const titled = td.querySelector('[title]');
      return titled?.getAttribute('title') ?? td.innerText.trim();
    }, columnIndex);
    const text = (value ?? '').trim();
    if (text && text !== '—' && !text.includes('running')) return text;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Timed out waiting for cell "${column}" to finish`);
}

async function main() {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  const csvPath = path.join(EVIDENCE_DIR, 'provider-mode-input.csv');
  fs.writeFileSync(csvPath, CSV, 'utf8');

  await waitForHttp(`${API_URL}/api/provider-tools`);
  await waitForHttp(UI_URL);

  const capabilities = await fetch(`${API_URL}/api/provider-tools`, { headers: { Origin: UI_URL } }).then((res) => res.json());
  const browser = await puppeteer.launch({
    headless: true,
    ...(process.env.PUPPETEER_EXECUTABLE_PATH
      ? { executablePath: process.env.PUPPETEER_EXECUTABLE_PATH }
      : {}),
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
    defaultViewport: { width: 1600, height: 1000 },
  });
  const results = { capabilities, cells: {}, checks: {}, skipped: [], evidenceDir: EVIDENCE_DIR };
  let page;
  try {
    const columnNameByLowercase = new Map(ACTIONS.map((action) => [action.column.toLowerCase(), action.column]));
    const requestedSkips = (process.env.SKIP_ACTIONS || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    const unknownSkips = requestedSkips.filter((column) => !columnNameByLowercase.has(column.toLowerCase()));
    if (unknownSkips.length > 0) {
      throw new Error(
        `Unknown SKIP_ACTIONS entries: ${unknownSkips.join(', ')}. Valid columns: ${ACTIONS.map((action) => action.column).join(', ')}`,
      );
    }
    const skippedColumns = new Set(requestedSkips.map((column) => columnNameByLowercase.get(column.toLowerCase())));
    results.skipped = [...skippedColumns];

    page = await browser.newPage();
    page.on('console', (message) => {
      if (message.type() === 'error') console.error('[browser console]', message.text());
    });
    await page.goto(`${UI_URL}/app`, { waitUntil: 'networkidle0', timeout: 60_000 });
    await page.waitForFunction(() => document.body.textContent?.includes('Drop your CSV'), { timeout: 20_000 });

    const fileInput = await page.$('input[type="file"]');
    if (!fileInput) throw new Error('CSV file input not found');
    await fileInput.uploadFile(csvPath);
    await page.waitForFunction(() => document.body.textContent?.includes('Data table'), { timeout: 20_000 });
    await page.waitForSelector('table thead th', { timeout: 10_000 });

    const headers = await page.evaluate(() =>
      [...document.querySelectorAll('table thead th')]
        .map((th) => th.querySelector('span')?.textContent?.trim() ?? '')
        .filter((text) => text && text !== '#'),
    );
    results.headers = headers;

    for (const action of ACTIONS) {
      if (skippedColumns.has(action.column)) {
        console.log(`[verify] skipping ${action.column} (${action.optionLabel}) via SKIP_ACTIONS`);
        continue;
      }
      console.log(`[verify] configuring ${action.column} (${action.optionLabel})`);
      await configureColumn(page, action);
      await page.screenshot({
        path: path.join(EVIDENCE_DIR, `configured-${action.column.replace(/\s+/g, '-').toLowerCase()}.png`),
        fullPage: true,
      });
      console.log(`[verify] executing ${action.column}`);
      const value = await executeCellForColumn(page, action.column, headers);
      results.cells[action.column] = value;
      console.log(`[verify] ${action.column} -> ${value}`);
    }

    await page.screenshot({ path: path.join(EVIDENCE_DIR, 'provider-mode-final.png'), fullPage: true });

    const email = results.cells['Find Email'];
    const phone = results.cells['Phone Result'];
    const people = results.cells['People Result'];
    const verify = results.cells['Verify Result'];
    if (email !== undefined) {
      results.checks.emailFound = /@.+\+\s*(verified|catch_all|risky|invalid|unknown)/.test(email);
    }
    if (phone !== undefined) {
      const text = phone.trim();
      results.checks.phoneNoError = text === 'not found'
        || /^\+?[0-9][0-9\s\-().]{6,}$/.test(text);
    }
    if (people !== undefined) {
      const text = people.trim();
      results.checks.peopleText = text.length > 0
        && !text.startsWith('{')
        && !text.startsWith('[')
        && text.includes('Pierre-Baptiste Landoin')
        && text.includes('Company: Icypeas')
        && text.includes('LinkedIn: https://www.linkedin.com/in/pierre-baptiste-landoin-icypeas');
    }
    if (verify !== undefined) {
      results.checks.verifyStatus = ['valid', 'invalid', 'catch_all', 'service_error'].includes(verify);
    }

    if (Object.keys(results.checks).length === 0) {
      throw new Error('No actions executed; refusing to report PASS');
    }
    const failed = Object.entries(results.checks).filter(([, ok]) => !ok);
    if (failed.length > 0) {
      throw new Error(`Verification checks failed: ${failed.map(([name]) => name).join(', ')}`);
    }
  } catch (error) {
    results.error = error instanceof Error ? error.message : String(error);
    if (page) {
      await page
        .screenshot({ path: path.join(EVIDENCE_DIR, 'provider-mode-failure.png'), fullPage: true })
        .catch(() => {});
    }
    throw error;
  } finally {
    fs.writeFileSync(path.join(EVIDENCE_DIR, 'result.json'), JSON.stringify(results, null, 2), 'utf8');
    await browser.close();
  }

  console.log(`[verify] PASS. Evidence: ${EVIDENCE_DIR}`);
}

main().catch((error) => {
  console.error('[verify] FAIL:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
