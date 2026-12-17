import fs from 'node:fs';
import path from 'node:path';
import { sleep } from '../runtime.mjs';
import {
  capture,
  clickButtonByText,
  openDeepResearch,
  sendGoal,
  waitForSchemaEditor,
} from './common.mjs';

export async function scenarioClarifySchema({ page, instance, evidenceDir, goal }) {
  const artifacts = [];
  const actions = [];
  await openDeepResearch(page, instance);
  await capture(page, evidenceDir, '00-start', artifacts);
  actions.push({ action: 'open /deep-research', result: 'Deep Research page visible' });

  await sendGoal(page, goal);
  await waitForSchemaEditor(page);
  const proposalText = await capture(page, evidenceDir, '01-schema-proposal', artifacts);
  actions.push({ action: `type goal and click Send: "${goal}"`, result: 'schema proposal rendered' });

  const fieldInputs = await page.$$eval('input[aria-label^="Name of field "]', (nodes) => nodes.length);
  if (fieldInputs < 1) throw new Error('Expected at least one editable Output Schema field input');
  const proposalLower = proposalText.toLowerCase();
  if (!proposalLower.includes('field name') || !proposalLower.includes('unique key')) {
    throw new Error('Output Schema editor is missing field-name / unique-key controls');
  }

  await clickButtonByText(page, 'Sample rows');
  await sleep(150);
  const samplesText = await capture(page, evidenceDir, '02-schema-samples', artifacts);
  actions.push({ action: 'click Sample rows', result: 'sample rows table expanded' });
  if (instance.mockProvider && !samplesText.toLowerCase().includes('example roastery 1')) {
    throw new Error('Mock sample rows did not render in the sample rows table');
  }

  const result = {
    scenario: 'clarify-schema',
    ok: true,
    mockProvider: instance.mockProvider,
    goal,
    fieldInputs,
    artifacts,
    actions,
    actionsExecuted: actions.length,
  };
  fs.writeFileSync(path.join(evidenceDir, 'scenario-result.json'), JSON.stringify(result, null, 2));
  return result;
}
