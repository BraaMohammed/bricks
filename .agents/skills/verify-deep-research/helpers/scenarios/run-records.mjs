import fs from 'node:fs';
import path from 'node:path';
import { fetchText } from '../runtime.mjs';
import { startMockRunFlow, waitForChatCapture, waitForRunCapture } from './common.mjs';

export async function scenarioRunRecords({ page, instance, evidenceDir, goal, network }) {
  const flow = await startMockRunFlow(page, instance, evidenceDir, goal);
  const chat = await waitForChatCapture(network);
  const run = await waitForRunCapture(network);
  if (!chat || !chat.done || !chat.done.runId) {
    throw new Error('Could not capture chat_done with a runId from the chat SSE response');
  }

  const runEvents = run?.events ?? [];
  const runId = chat.done.runId;

  if (run) {
    fs.writeFileSync(path.join(evidenceDir, '03-run-events.txt'), run.raw);
    fs.writeFileSync(path.join(evidenceDir, '03-run-events.json'), JSON.stringify(runEvents, null, 2));
    flow.artifacts.push('03-run-events.txt', '03-run-events.json');
  } else {
    throw new Error('Could not capture the run SSE response');
  }

  const detailResponse = await fetchText(`${instance.apiUrl}/api/deep-research/runs/${runId}`, 10_000);
  if (detailResponse.status !== 200) {
    throw new Error(`GET run detail failed with HTTP ${detailResponse.status}: ${detailResponse.text.slice(0, 200)}`);
  }
  const detail = JSON.parse(detailResponse.text);
  fs.writeFileSync(path.join(evidenceDir, '03-run-detail.json'), JSON.stringify(detail, null, 2));
  flow.artifacts.push('03-run-detail.json');

  if (detail.run.status !== 'completed') {
    throw new Error(`Expected completed run, got status ${detail.run.status}`);
  }
  if (!Array.isArray(detail.run.records)) {
    throw new Error('Persisted run detail has no records array');
  }
  const persistedCount = detail.run.records.length;
  const schemaFields = (detail.run.outputSchema?.fields ?? []).map((field) => field.name);
  if (schemaFields.length === 0) {
    throw new Error('Persisted run detail has no Output Schema fields');
  }
  const tables = await page.evaluate(() => {
    return [...document.querySelectorAll('table')].map((table) => ({
      headers: [...table.querySelectorAll('thead th')].map((th) => th.innerText.trim()),
      rows: table.querySelectorAll('tbody tr').length,
      firstRow: [...(table.querySelector('tbody tr')?.querySelectorAll('td') ?? [])].map((td) => td.innerText.trim()),
    }));
  });
  const normalizeHeader = (header) =>
    header.toLowerCase().replace(/\(id\)\s*$/i, '').trim();
  const recordsTable = tables
    .filter(
      (table) =>
        table.rows > 0 &&
        schemaFields.some((field) =>
          table.headers.some((header) => normalizeHeader(header).includes(field.toLowerCase())),
        ),
    )
    .sort((left, right) => right.rows - left.rows)[0];
  if (!recordsTable) {
    throw new Error(`Records table not found for schema fields ${schemaFields.join(', ')}; tables=${JSON.stringify(tables)}`);
  }
  if (recordsTable.rows !== persistedCount) {
    throw new Error(
      `Live RecordsTable has ${recordsTable.rows} rows but persisted run has ${persistedCount} records`,
    );
  }

  const progressEvents = runEvents.filter((event) => event?.event === 'table_records_progress');
  const readyEvents = runEvents.filter((event) => event?.event === 'table_records_ready');
  const completed = runEvents.find((event) => event?.event === 'deep_research_completed');
  const finalProgress = progressEvents[progressEvents.length - 1];
  if (!completed) throw new Error('Run SSE stream did not include deep_research_completed');
  if (completed.totalRecords !== persistedCount) {
    throw new Error(
      `deep_research_completed totalRecords ${completed.totalRecords} does not match persisted ${persistedCount}`,
    );
  }
  if (!finalProgress || finalProgress.count !== persistedCount) {
    throw new Error(
      `Final table_records_progress count must match persisted ${persistedCount}; got ${JSON.stringify(finalProgress?.count)}`,
    );
  }
  const lastReadyIndex = runEvents.findIndex((event) => event === readyEvents[readyEvents.length - 1]);
  const finalProgressIndex = runEvents.lastIndexOf(finalProgress);
  if (readyEvents.length === 0) {
    throw new Error('Run SSE stream did not include table_records_ready');
  }
  if (finalProgressIndex < lastReadyIndex) {
    throw new Error('Final table_records_progress must follow the last table_records_ready');
  }

  if (instance.mockProvider) {
    if (persistedCount !== 20 || recordsTable.rows !== 20) {
      throw new Error(`Mock flow must trim 25 returned records to the default target of 20; got ${persistedCount}`);
    }
    if (/\b25\s+total\b/i.test(flow.resultsText) || /\b25\s+rows\b/i.test(flow.resultsText)) {
      throw new Error('Results screen still exposes the untrimmed 25-row checkpoint progress');
    }
    if (/\b20\s+rows\b/i.test(flow.resultsText) === false) {
      throw new Error('Results screen does not show "20 rows" for the trimmed final table');
    }
    if (finalProgress.records?.length !== 20) {
      throw new Error(`Final progress event must carry 20 records, got ${finalProgress.records?.length}`);
    }
  }

  const result = {
    scenario: 'run-records',
    ok: true,
    mockProvider: instance.mockProvider,
    goal,
    runId,
    status: detail.run.status,
    records: {
      persisted: persistedCount,
      tableRows: recordsTable.rows,
      headers: recordsTable.headers,
      finalProgressCount: finalProgress.count,
      readyEvents: readyEvents.length,
      progressEvents: progressEvents.length,
    },
    artifacts: flow.artifacts,
    actions: flow.actions,
    networkCaptureErrors: network.errors,
  };
  fs.writeFileSync(path.join(evidenceDir, 'scenario-result.json'), JSON.stringify(result, null, 2));
  return result;
}
