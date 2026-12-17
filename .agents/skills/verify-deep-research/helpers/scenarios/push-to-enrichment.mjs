import fs from 'node:fs';
import path from 'node:path';
import { fetchText, waitFor } from '../runtime.mjs';
import {
  capture,
  clickButtonByText,
  startMockRunFlow,
  waitForBodyText,
  waitForChatCapture,
} from './common.mjs';

export async function scenarioPushToEnrichment({ page, instance, evidenceDir, goal, network }) {
  const flow = await startMockRunFlow(page, instance, evidenceDir, goal);
  const chat = await waitForChatCapture(network);
  if (!chat || !chat.done || !chat.done.runId) {
    throw new Error('Could not capture chat_done with a runId before pushing to enrichment');
  }
  const runId = chat.done.runId;
  const response = await fetchText(`${instance.apiUrl}/api/deep-research/runs/${runId}`, 10_000);
  if (response.status !== 200) {
    throw new Error(`GET run detail for enrichment failed with HTTP ${response.status}`);
  }
  const detail = JSON.parse(response.text);
  if (detail.run?.status !== 'completed') {
    throw new Error(`Expected completed run before enrichment push, got ${detail.run?.status}`);
  }
  if (!Array.isArray(detail.run.records)) {
    throw new Error('Persisted run detail has no records array before enrichment push');
  }
  const persistedCount = detail.run.records.length;
  const schemaFields = (detail.run.outputSchema?.fields ?? []).map((field) => field.name);
  if (schemaFields.length === 0) {
    throw new Error('Persisted run detail has no Output Schema fields before enrichment push');
  }

  await clickButtonByText(page, 'Push to enrichment');
  await waitFor(
    () => page.evaluate(() => window.location.pathname === '/app'),
    15_000,
    150,
    'enrichment grid route /app',
  );
  await waitForBodyText(page, schemaFields[0], 15_000, `grid header ${schemaFields[0]}`);
  const gridText = await capture(page, evidenceDir, '04-enrichment-grid', flow.artifacts);
  flow.actions.push({ action: 'click Push to enrichment', result: 'navigated to /app grid' });
  const tables = await page.evaluate(() =>
    [...document.querySelectorAll('table')].map((table) => ({
      headers: [...table.querySelectorAll('thead th')].map((th) => th.innerText.trim()),
      rows: table.querySelectorAll('tbody tr').length,
      footer: table.closest('div')?.parentElement?.innerText ?? '',
    })),
  );
  const gridTable = tables.filter((table) => table.rows > 0).sort((left, right) => right.rows - left.rows)[0];
  if (!gridTable) throw new Error('Enrichment grid table with rows not found');
  if (gridTable.rows !== persistedCount) {
    throw new Error(`Grid has ${gridTable.rows} rows but persisted run has ${persistedCount}`);
  }
  for (const field of schemaFields) {
    if (
      !gridTable.headers.some((header) =>
        header.toLowerCase().includes(field.toLowerCase()),
      )
    ) {
      throw new Error(`Grid headers missing schema field "${field}": ${JSON.stringify(gridTable.headers)}`);
    }
  }
  if (instance.mockProvider) {
    if (persistedCount !== 20 || gridTable.rows !== 20) {
      throw new Error(`Mock flow must persist and push 20 rows, got ${persistedCount}/${gridTable.rows}`);
    }
    if (!/records pushed to enrichment/i.test(gridText) && !/20\s+rows/i.test(gridText)) {
      throw new Error('Grid screen did not show pushed-records confirmation');
    }
  }
  const result = {
    scenario: 'push-to-enrichment',
    ok: true,
    mockProvider: instance.mockProvider,
    goal,
    runId,
    records: { persisted: persistedCount, gridRows: gridTable.rows, gridHeaders: gridTable.headers },
    artifacts: flow.artifacts,
    actions: flow.actions,
  };
  fs.writeFileSync(path.join(evidenceDir, 'scenario-result.json'), JSON.stringify(result, null, 2));
  return result;
}
