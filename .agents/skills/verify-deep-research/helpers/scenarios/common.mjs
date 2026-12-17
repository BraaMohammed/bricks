import fs from 'node:fs';
import path from 'node:path';
import { sleep, waitFor } from '../runtime.mjs';

export function parseSseEvents(text) {
  const events = [];
  for (const block of text.replace(/\r\n/g, '\n').split('\n\n')) {
    const lines = block
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''));
    if (lines.length === 0) continue;
    const payload = lines.join('\n');
    try {
      events.push(JSON.parse(payload));
    } catch {
      // Ignore non-JSON keep-alive payloads.
    }
  }
  return events;
}

export async function capture(page, evidenceDir, name, artifacts) {
  artifacts.push(`${name}.png`, `${name}.txt`);
  await page.screenshot({ path: path.join(evidenceDir, `${name}.png`), fullPage: true });
  const text = await page.evaluate(() => document.body.innerText);
  fs.writeFileSync(path.join(evidenceDir, `${name}.txt`), text);
  return text;
}

export async function waitForBodyText(page, text, timeoutMs, label = text) {
  await page.waitForFunction(
    (expected) =>
      document.body && document.body.innerText.toLowerCase().includes(expected.toLowerCase()),
    { timeout: timeoutMs },
    text,
  ).catch(() => {
    throw new Error(`Timed out waiting for page text: ${label}`);
  });
}

export async function clickButtonByText(page, text, timeoutMs = 15_000) {
  await page.waitForFunction(
    (expected) =>
      [...document.querySelectorAll('button')].some((button) =>
        button.textContent.replace(/\s+/g, ' ').trim().includes(expected),
      ),
    { timeout: timeoutMs },
    text,
  ).catch(() => {
    throw new Error(`No button containing "${text}" appeared`);
  });
  await page.evaluate((expected) => {
    const button = [...document.querySelectorAll('button')].find((candidate) =>
      candidate.textContent.replace(/\s+/g, ' ').trim().includes(expected),
    );
    if (!button) throw new Error(`Button not found: ${expected}`);
    button.click();
  }, text);
}

export async function openDeepResearch(page, instance) {
  await page.goto(`${instance.uiUrl}/deep-research`, {
    waitUntil: 'domcontentloaded',
    timeout: 30_000,
  });
  await waitForBodyText(page, 'Research anything', 30_000, 'Deep Research page heading');
  await page.waitForSelector('textarea', { timeout: 15_000 });
}

export async function sendGoal(page, goal) {
  await page.click('textarea');
  await page.type('textarea', goal, { delay: 0 });
  await clickButtonByText(page, 'Send');
}

export async function waitForSchemaEditor(page) {
  await waitForBodyText(page, 'Approve & start research', 30_000, 'Output Schema editor');
}

export async function waitForChatCapture(network, timeoutMs = 5000) {
  await waitFor(
    () => network.chatResponses.length > 0,
    timeoutMs,
    100,
    'chat SSE response capture',
  ).catch(() => null);
  for (let index = network.chatResponses.length - 1; index >= 0; index -= 1) {
    const events = parseSseEvents(network.chatResponses[index].text);
    const done = events.find((event) => event?.event === 'chat_done');
    if (done) return { events, done };
  }
  return null;
}

export async function waitForRunCapture(network, timeoutMs = 5000) {
  await waitFor(
    () => network.runResponses.length > 0,
    timeoutMs,
    100,
    'run SSE response capture',
  ).catch(() => null);
  const captured = network.runResponses[network.runResponses.length - 1];
  if (!captured) return null;
  return { events: parseSseEvents(captured.text), raw: captured.text };
}

export async function startMockRunFlow(page, instance, evidenceDir, goal) {
  const artifacts = [];
  const actions = [];
  await openDeepResearch(page, instance);
  await capture(page, evidenceDir, '00-start', artifacts);
  actions.push({ action: 'open /deep-research', result: 'Deep Research page visible' });

  await sendGoal(page, goal);
  actions.push({ action: `type goal and click Send: "${goal}"`, result: 'chat stream sent' });
  await waitForSchemaEditor(page);
  await capture(page, evidenceDir, '01-schema-proposal', artifacts);
  actions.push({ action: 'wait for schema proposal', result: 'Output Schema editor visible' });

  await clickButtonByText(page, 'Approve & start research');
  await waitFor(
    () =>
      page.evaluate(() => {
        const text = document.body.innerText;
        return /stop/i.test(text) || /researching/i.test(text);
      }),
    10_000,
    100,
    'researching phase Stop control',
  );
  const researchingText = await capture(page, evidenceDir, '02-researching', artifacts);
  if (!/researching/i.test(researchingText) && !/\bstop\b/i.test(researchingText)) {
    throw new Error('Researching screenshot was captured after the run had already finished');
  }
  actions.push({ action: 'click Approve & start research', result: 'research stream started' });

  await waitForBodyText(page, 'Push to enrichment', 60_000, 'results review banner');
  await waitForBodyText(page, 'Records collected', 10_000, 'records collected count');
  await sleep(300);
  const resultsText = await capture(page, evidenceDir, '03-results', artifacts);
  actions.push({ action: 'wait for Deep Research Run completion', result: 'results review visible' });
  return { artifacts, actions, resultsText };
}
