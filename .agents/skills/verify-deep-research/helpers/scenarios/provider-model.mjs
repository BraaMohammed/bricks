import fs from 'node:fs';
import path from 'node:path';
import { fetchText, sleep, waitFor } from '../runtime.mjs';
import { capture, openDeepResearch, waitForBodyText } from './common.mjs';

export async function scenarioProviderModel({ page, instance, evidenceDir, goal }) {
  const artifacts = [];
  const providerResponse = await fetchText(`${instance.apiUrl}/api/deep-research/providers`, 10_000);
  if (providerResponse.status !== 200) {
    throw new Error(`GET search providers failed with HTTP ${providerResponse.status}`);
  }
  const providerStatuses = JSON.parse(providerResponse.text);
  if (!Array.isArray(providerStatuses) || providerStatuses.length !== 3) {
    throw new Error(
      `Expected 3 paid Search Provider statuses, got ${JSON.stringify(providerStatuses)}`,
    );
  }
  const providerEnvKeys = {
    exa: 'EXA_API_KEY',
    firecrawl: 'FIRECRAWL_KEY',
    parallel: 'PARALLEL_API_KEY',
  };

  const goStatusResponse = await fetchText(`${instance.apiUrl}/api/ai/opencode-go/status`, 10_000);
  if (goStatusResponse.status !== 200) {
    throw new Error(`GET OpenCode Go status failed with HTTP ${goStatusResponse.status}`);
  }
  const goConfigured = Boolean(JSON.parse(goStatusResponse.text).configured);

  await openDeepResearch(page, instance);
  await page.waitForSelector('#search-provider', { timeout: 15_000 });
  await page.waitForSelector('#research-model', { timeout: 15_000 });
  const triggerText = await page.$eval('#search-provider', (node) => node.textContent.replace(/\s+/g, ' ').trim());
  if (!triggerText.includes('Bricks (local)')) {
    throw new Error(`Expected default search provider Bricks (local), got "${triggerText}"`);
  }
  await page.click('#search-provider');
  await waitForBodyText(page, 'Exa', 10_000, 'search provider options');
  await page.waitForSelector('[data-provider-id]', { timeout: 10_000 });
  const providerMenuText = await capture(page, evidenceDir, '01-provider-menu', artifacts);
  for (const expected of ['bricks (local)', 'exa', 'firecrawl', 'parallel']) {
    if (!providerMenuText.toLowerCase().includes(expected)) {
      throw new Error(`Search provider menu missing "${expected}"`);
    }
  }
  const providerItems = await page.$$eval('[data-provider-id]', (nodes) =>
    Object.fromEntries(
      nodes.map((node) => [
        node.getAttribute('data-provider-id'),
        {
          text: (node.innerText ?? '').replace(/\s+/g, ' ').trim(),
          state: node.getAttribute('data-provider-state'),
        },
      ]),
    ),
  );
  for (const status of providerStatuses) {
    const item = providerItems[status.id];
    if (!item) throw new Error(`Search provider menu missing status item for ${status.id}`);
    const expectedState = status.configured ? 'configured' : 'missing-key';
    if (item.state !== expectedState) {
      throw new Error(
        `Search provider ${status.id} state mismatch: expected ${expectedState}, got ${item.state}`,
      );
    }
    if (status.configured) {
      if (/no key/i.test(item.text)) {
        throw new Error(`Configured provider ${status.id} unexpectedly shows "No key": ${item.text}`);
      }
    } else {
      if (!/no key/i.test(item.text)) {
        throw new Error(`Unconfigured provider ${status.id} missing "No key" badge: ${item.text}`);
      }
      const envKey = providerEnvKeys[status.id];
      if (!item.text.includes(envKey)) {
        throw new Error(
          `Unconfigured provider ${status.id} missing env hint ${envKey}: ${item.text}`,
        );
      }
    }
  }
  await page.keyboard.press('Escape');
  await sleep(150);

  await page.click('#research-model');
  const expectedGoState = goConfigured ? 'available' : 'disabled-no-key';
  await waitFor(
    () =>
      page.evaluate((expected) => {
        const nodes = [...document.querySelectorAll('[data-model-id]')];
        const goNodes = nodes.filter((node) =>
          (node.getAttribute('data-model-id') ?? '').startsWith('opencode-go/'),
        );
        if (goNodes.length === 0) return false;
        if (!goNodes.every((node) => node.getAttribute('data-model-state') === expected)) {
          return false;
        }
        if (expected === 'available') return true;
        return document.body.innerText.includes('OPENCODE_GO_API_KEY');
      }, expectedGoState),
    10_000,
    100,
    `OpenCode Go model state ${expectedGoState}`,
  );
  const modelOptions = await page.$$eval('[data-model-id]', (nodes) => nodes.length);
  if (modelOptions < 1) throw new Error('Research model menu has no options');
  const modelItems = await page.$$eval('[data-model-id]', (nodes) =>
    nodes.map((node) => ({
      id: node.getAttribute('data-model-id'),
      state: node.getAttribute('data-model-state'),
    })),
  );
  const goItems = modelItems.filter((item) => String(item.id).startsWith('opencode-go/'));
  if (goItems.length === 0) {
    throw new Error('Research model menu has no OpenCode Go model entries');
  }
  for (const item of goItems) {
    if (item.state !== expectedGoState) {
      throw new Error(
        `OpenCode Go model ${item.id} expected state ${expectedGoState}, got ${item.state}`,
      );
    }
  }
  const modelMenuText = await capture(page, evidenceDir, '02-model-menu', artifacts);
  if (!goConfigured && !/OPENCODE_GO_API_KEY/.test(modelMenuText)) {
    throw new Error('Unconfigured OpenCode Go model selector missing OPENCODE_GO_API_KEY hint');
  }
  if (goConfigured && /Set OPENCODE_GO_API_KEY/.test(modelMenuText)) {
    throw new Error('Configured OpenCode Go model selector still shows missing-key hint');
  }
  await page.keyboard.press('Escape');
  const result = {
    scenario: 'provider-model',
    ok: true,
    mockProvider: instance.mockProvider,
    goal,
    defaultProviderTrigger: triggerText,
    providerStates: providerStatuses.map((status) => ({
      id: status.id,
      configured: Boolean(status.configured),
    })),
    goConfigured,
    modelOptions,
    artifacts,
    actions: [
      { action: 'open /deep-research', result: `search provider trigger "${triggerText}"` },
      { action: 'open Search provider menu', result: 'Bricks (local), Exa, Firecrawl, Parallel listed' },
      { action: 'assert Search provider No key/env hints', result: 'mapped to backend provider statuses' },
      { action: 'open Research model menu', result: `${modelOptions} model option(s) listed` },
    ],
  };
  if (!modelMenuText.trim()) throw new Error('Model menu text snapshot is empty');
  fs.writeFileSync(path.join(evidenceDir, 'scenario-result.json'), JSON.stringify(result, null, 2));
  return result;
}
