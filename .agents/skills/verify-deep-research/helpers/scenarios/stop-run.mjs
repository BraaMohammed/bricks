import fs from 'node:fs';
import path from 'node:path';
import { fetchText, waitFor } from '../runtime.mjs';
import {
  capture,
  clickButtonByText,
  openDeepResearch,
  sendGoal,
  waitForBodyText,
  waitForChatCapture,
  waitForSchemaEditor,
} from './common.mjs';

export async function scenarioStopRun({ page, instance, evidenceDir, goal, network }) {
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

  const runResponsePromise = page.waitForResponse(
    (response) =>
      response.url().includes('/api/deep-research/run') &&
      response.request().method() === 'POST',
    { timeout: 10_000 },
  );
  await clickButtonByText(page, 'Approve & start research');
  await runResponsePromise;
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
  await capture(page, evidenceDir, '02-researching', artifacts);
  actions.push({ action: 'click Approve & start research', result: 'research stream started' });

  await clickButtonByText(page, 'Stop');
  await waitForBodyText(page, 'Deep Research Run failed', 15_000, 'stopped run failure state');
  await waitForBodyText(page, 'stopped by the user', 5_000, 'stopped-by-user notice');
  const stoppedText = await capture(page, evidenceDir, '03-stopped', artifacts);
  actions.push({ action: 'click Stop', result: 'explicit stopped/failed state shown' });

  if (!/stopped by the user/i.test(stoppedText)) {
    throw new Error('Stopped run screen did not say the run was stopped by the user');
  }

  const chat = await waitForChatCapture(network, 10_000);
  if (!chat || !chat.done || !chat.done.runId) {
    throw new Error('Could not capture chat_done runId for stop-run scenario');
  }
  const runId = chat.done.runId;

  let detail = null;
  await waitFor(
    async () => {
      const response = await fetchText(
        `${instance.apiUrl}/api/deep-research/runs/${runId}`,
        5_000,
      );
      if (response.status !== 200) return false;
      detail = JSON.parse(response.text);
      return detail?.run?.status === 'failed';
    },
    15_000,
    250,
    'backend run status failed after Stop',
  );
  fs.writeFileSync(
    path.join(evidenceDir, '03-run-detail.json'),
    JSON.stringify(detail, null, 2),
  );
  artifacts.push('03-run-detail.json');

  const result = {
    scenario: 'stop-run',
    ok: true,
    mockProvider: instance.mockProvider,
    goal,
    runId,
    status: detail.run.status,
    recordsKept: detail.run.records?.length ?? 0,
    artifacts,
    actions,
    networkCaptureErrors: network.errors,
  };
  fs.writeFileSync(path.join(evidenceDir, 'scenario-result.json'), JSON.stringify(result, null, 2));
  return result;
}
