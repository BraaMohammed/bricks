import fs from 'node:fs';
import path from 'node:path';
import { fetchText, sleep, waitFor } from '../runtime.mjs';
import {
  capture,
  clickButtonByText,
  startMockRunFlow,
  waitForBodyText,
  waitForChatCapture,
} from './common.mjs';

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out: ${label}`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function fillComposer(page, text) {
  await page.waitForSelector('textarea', { timeout: 15_000 });
  await page.click('textarea');
  await page.keyboard.down('Control');
  await page.keyboard.press('A');
  await page.keyboard.up('Control');
  await page.keyboard.press('Backspace');
  await page.type('textarea', text);
}

async function openContinuationChat(page) {
  await clickButtonByText(page, 'Continue chatting');
  await waitForBodyText(
    page,
    'records collected with this schema',
    15_000,
    'continuation chat schema bar',
  );
}

async function runDetail(instance, runId) {
  const response = await fetchText(
    `${instance.apiUrl}/api/deep-research/runs/${runId}`,
    10_000,
  );
  if (response.status !== 200) {
    throw new Error(
      `GET run detail failed with HTTP ${response.status}: ${response.text.slice(0, 200)}`,
    );
  }
  return JSON.parse(response.text);
}

export async function scenarioContinueChat({ page, instance, evidenceDir, goal, network }) {
  const artifactDir = path.join(evidenceDir, 'continue-chat');
  fs.mkdirSync(artifactDir, { recursive: true });
  const flow = await startMockRunFlow(page, instance, artifactDir, goal);
  const firstChat = await waitForChatCapture(network);
  if (!firstChat || !firstChat.done || !firstChat.done.runId) {
    throw new Error('Could not capture chat_done with a runId from the initial chat');
  }
  const oldRunId = firstChat.done.runId;
  const oldDetail = await runDetail(instance, oldRunId);
  if (oldDetail.run?.status !== 'completed' || oldDetail.run.records?.length !== 20) {
    throw new Error(
      `Expected completed 20-record base run before continuing, got ${oldDetail.run?.status}/${oldDetail.run?.records?.length}`,
    );
  }
  fs.writeFileSync(
    path.join(artifactDir, 'old-run-before.json'),
    JSON.stringify(oldDetail, null, 2),
  );
  const artifacts = [...flow.artifacts, 'continue-chat/old-run-before.json'];
  const actions = [...flow.actions];

  // 1. more_records: append only additional unique records to the same run.
  await openContinuationChat(page);
  let beforeChats = network.chatResponses.length;
  await fillComposer(page, 'Find 2 more unique coffee roasters');
  await clickButtonByText(page, 'Send');
  await waitFor(
    () => network.chatResponses.length > beforeChats,
    15_000,
    100,
    'more_records chat SSE response',
  );
  await waitForBodyText(page, '22 records collected', 60_000, 'more_records completion');
  await capture(page, artifactDir, 'after-more', artifacts);
  const moreDetail = await runDetail(instance, oldRunId);
  fs.writeFileSync(
    path.join(artifactDir, 'after-more-run.json'),
    JSON.stringify(moreDetail, null, 2),
  );
  artifacts.push('continue-chat/after-more-run.json');
  if (
    moreDetail.run?.status !== 'completed' ||
    moreDetail.run?.records?.length !== 22
  ) {
    throw new Error(
      `more_records must keep the same run at 22 records, got ${moreDetail.run?.status}/${moreDetail.run?.records?.length}`,
    );
  }
  const extraNames = moreDetail.run.records
    .slice(20)
    .map((record) => record.company_name);
  if (
    !extraNames.includes('Extra Roaster 1') ||
    !extraNames.includes('Extra Roaster 2')
  ) {
    throw new Error(`more_records did not append the unique extra rows: ${JSON.stringify(extraNames)}`);
  }
  actions.push({
    action: 'Continue chatting, send "Find 2 more unique coffee roasters"',
    result: 'same run completed with 22 records (20 existing + 2 unique extras)',
  });

  // 2. enrich_records: additive schema, rows preserved, blank values filled.
  await openContinuationChat(page);
  beforeChats = network.chatResponses.length;
  await fillComposer(page, 'Add founding year and enrich the existing rows');
  await clickButtonByText(page, 'Send');
  await waitFor(
    () => network.chatResponses.length > beforeChats,
    15_000,
    100,
    'enrich_records chat SSE response',
  );
  await waitForBodyText(page, 'Push to enrichment', 60_000, 'enrich_records completion');
  await waitForBodyText(page, 'founded', 15_000, 'founded schema column');
  await capture(page, artifactDir, 'after-enrich', artifacts);
  const enrichedDetail = await runDetail(instance, oldRunId);
  fs.writeFileSync(
    path.join(artifactDir, 'after-enrich-run.json'),
    JSON.stringify(enrichedDetail, null, 2),
  );
  artifacts.push('continue-chat/after-enrich-run.json');
  const fields = (enrichedDetail.run?.outputSchema?.fields ?? []).map((field) => field.name);
  if (!fields.includes('founded')) {
    throw new Error(`enrich_records did not persist the additive founded field: ${JSON.stringify(fields)}`);
  }
  if (enrichedDetail.run?.records?.length !== 22) {
    throw new Error(`enrich_records must not change row count, got ${enrichedDetail.run?.records?.length}`);
  }
  if (
    enrichedDetail.run.records[0].founded !== '1998' ||
    enrichedDetail.run.records[1].founded !== '2001'
  ) {
    throw new Error(
      `enrich_records did not fill matching identities: ${JSON.stringify(enrichedDetail.run.records.slice(0, 2))}`,
    );
  }
  if (enrichedDetail.run.records.some((record) => record.company_name === 'Unknown Roastery')) {
    throw new Error('enrich_records appended an unknown-identity patch as a new row');
  }
  actions.push({
    action: 'Continue chatting, send "Add founding year and enrich the existing rows"',
    result: 'same 22 rows kept, additive founded field persisted and filled by identity',
  });

  // 3. clarification stays in chat and never mutates the completed run.
  await openContinuationChat(page);
  beforeChats = network.chatResponses.length;
  const runsBeforeClarify = network.runResponses.length;
  await fillComposer(page, 'Can you make it better?');
  await clickButtonByText(page, 'Send');
  await waitFor(
    () => network.chatResponses.length > beforeChats,
    15_000,
    100,
    'clarification chat SSE response',
  );
  await waitForBodyText(
    page,
    'Should I add more records',
    15_000,
    'clarification continuation reply',
  );
  await sleep(300);
  if (network.runResponses.length !== runsBeforeClarify) {
    throw new Error('clarification continuation must not auto-start a run');
  }
  await capture(page, artifactDir, 'after-clarification', artifacts);
  const clarifyDetail = await runDetail(instance, oldRunId);
  if (clarifyDetail.run?.status !== 'completed' || clarifyDetail.run?.records?.length !== 22) {
    throw new Error('clarification mutated the completed run');
  }
  actions.push({
    action: 'Continue chatting, send ambiguous follow-up',
    result: 'clarification reply shown in chat; no run auto-started; old run untouched',
  });

  // 4. Dismissing a new_run confirmation discards the empty draft and leaves the old run intact.
  const discards = [];
  const onResponse = (response) => {
    if (
      response.request().method() === 'DELETE' &&
      response.url().includes('/api/deep-research/runs/')
    ) {
      discards.push({ url: response.url(), status: response.status() });
    }
  };
  page.on('response', onResponse);
  let dialogPromise = new Promise((resolve, reject) => {
    page.once('dialog', async (dialog) => {
      try {
        await dialog.dismiss();
        resolve(dialog.message());
      } catch (error) {
        reject(error);
      }
    });
  });
  beforeChats = network.chatResponses.length;
  await fillComposer(page, 'Do the same for Germany, start a new run');
  await clickButtonByText(page, 'Send');
  const dismissMessage = await withTimeout(dialogPromise, 30_000, 'new-run dismiss dialog');
  await waitFor(
    () => discards.length > 0,
    15_000,
    100,
    'draft discard DELETE response',
  );
  await waitForBodyText(
    page,
    'records collected with this schema',
    15_000,
    'old run chat bar after dismiss',
  );
  await capture(page, artifactDir, 'after-cancel', artifacts);
  const dismissedChat = await waitForChatCapture(network);
  const dismissedDraftId = dismissedChat?.done?.runId;
  if (!dismissedDraftId || dismissedDraftId === oldRunId) {
    throw new Error('dismissed new-run split did not return a separate draft run id');
  }
  const afterCancelDetail = await runDetail(instance, oldRunId);
  if (afterCancelDetail.run?.records?.length !== 22 || afterCancelDetail.run?.status !== 'completed') {
    throw new Error('dismissing a new-run confirmation mutated the old run');
  }
  if (discards[discards.length - 1].status !== 200) {
    throw new Error(`draft discard DELETE returned ${discards[discards.length - 1].status}`);
  }
  const discardedLookup = await fetchText(
    `${instance.apiUrl}/api/deep-research/runs/${dismissedDraftId}`,
    10_000,
  );
  if (discardedLookup.status !== 404) {
    throw new Error(`discarded draft should be gone, got HTTP ${discardedLookup.status}`);
  }
  actions.push({
    action: 'Send new-run follow-up, dismiss confirmation',
    result: `old run unchanged; draft ${dismissedDraftId} discarded with DELETE 200`,
  });

  // 5. Accepting a new_run confirmation switches to the draft run and preserves the old run.
  dialogPromise = new Promise((resolve, reject) => {
    page.once('dialog', async (dialog) => {
      try {
        await dialog.accept();
        resolve(dialog.message());
      } catch (error) {
        reject(error);
      }
    });
  });
  await fillComposer(page, 'Do the same for Germany, start a new run');
  await clickButtonByText(page, 'Send');
  const acceptMessage = await withTimeout(dialogPromise, 30_000, 'new-run accept dialog');
  await waitForBodyText(
    page,
    'Approve & start research',
    30_000,
    'accepted new run schema editor',
  );
  await capture(page, artifactDir, 'after-new-run', artifacts);
  const acceptedChat = await waitForChatCapture(network);
  const newRunId = acceptedChat?.done?.runId;
  if (!newRunId || newRunId === oldRunId) {
    throw new Error('accepted new-run split did not switch to a separate run id');
  }
  const acceptedDetail = await runDetail(instance, newRunId);
  if (
    acceptedDetail.run?.status !== 'schema_proposed' ||
    acceptedDetail.run?.records?.length !== 0
  ) {
    throw new Error(
      `accepted draft should be schema_proposed with zero records, got ${acceptedDetail.run?.status}/${acceptedDetail.run?.records?.length}`,
    );
  }
  const oldAfterAccept = await runDetail(instance, oldRunId);
  if (oldAfterAccept.run?.records?.length !== 22 || oldAfterAccept.run?.status !== 'completed') {
    throw new Error('accepting a new-run split mutated the old run');
  }
  fs.writeFileSync(
    path.join(artifactDir, 'accepted-new-run.json'),
    JSON.stringify(acceptedDetail, null, 2),
  );
  artifacts.push('continue-chat/accepted-new-run.json', 'continue-chat/after-new-run.png', 'continue-chat/after-new-run.txt');
  actions.push({
    action: 'Send new-run follow-up, accept confirmation',
    result: `switched to new draft run ${newRunId} with schema editor; old run ${oldRunId} unchanged`,
  });
  page.off('response', onResponse);

  const result = {
    scenario: 'continue-chat',
    ok: true,
    mockProvider: instance.mockProvider,
    goal,
    oldRunId,
    newRunId,
    records: {
      before: oldDetail.run.records.length,
      afterMore: moreDetail.run.records.length,
      afterEnrich: enrichedDetail.run.records.length,
    },
    dialogs: { dismissed: dismissMessage, accepted: acceptMessage },
    discard: discards[discards.length - 1],
    artifacts,
    actions,
    networkCaptureErrors: network.errors,
  };
  fs.writeFileSync(path.join(artifactDir, 'scenario-result.json'), JSON.stringify(result, null, 2));
  return result;
}
