/**
 * prove-deep-research-persistence.ts
 *
 * Round-trips a Deep Research Run through lib/deep-research/repository.ts and
 * prints the public tables plus the stored run, messages and records.
 *
 * Run with: npx --yes tsx scripts/prove-deep-research-persistence.ts
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDbClient, getDbClient } from '../lib/db/client';
import {
  appendRunMessage,
  appendRunRecords,
  createRun,
  getRun,
  getRunMessageRows,
  getRunRecords,
  replaceRunMessages,
  updateRun,
} from '../lib/deep-research/repository';
import type { OutputSchema, ResearchRecord } from '../lib/deep-research/types';

const outputSchema: OutputSchema = {
  fields: [
    { name: 'company', description: 'Company name' },
    { name: 'website', description: 'Company website' },
  ],
  identityColumns: ['company'],
  sampleRows: [
    { company: 'Acme', website: 'https://acme.test' },
    { company: 'Globex', website: 'https://globex.test' },
    { company: 'Initech', website: 'https://initech.test' },
  ],
};

const records: ResearchRecord[] = [
  { company: 'Acme', website: 'https://acme.example' },
  { company: 'Globex', website: 'https://globex.example' },
];

async function loadRun(id: string) {
  const [run, messageRows, storedRecords] = await Promise.all([
    getRun(id),
    getRunMessageRows(id),
    getRunRecords(id),
  ]);
  if (!run) return null;
  return {
    run: {
      id: run.id,
      goal: run.goal,
      status: run.status,
      outputSchema: run.outputSchema,
      providerState: run.providerState,
      createdAt: run.createdAt.toISOString(),
      updatedAt: run.updatedAt.toISOString(),
    },
    messages: messageRows.map((row) => ({
      id: row.id,
      runId: row.runId,
      role: row.role,
      content: row.content,
      createdAt: row.createdAt.toISOString(),
    })),
    records: storedRecords,
  };
}

async function main(): Promise<void> {
  const previousDataDir = process.env.PGLITE_DATA_DIR;
  const temporaryDataDir = previousDataDir
    ? null
    : fs.mkdtempSync(path.join(os.tmpdir(), 'bricks-persistence-proof-'));
  if (temporaryDataDir) process.env.PGLITE_DATA_DIR = temporaryDataDir;
  const { pglite } = await getDbClient();

  try {
    const tables = await pglite.query<{ table_name: string }>(
      `select table_name from information_schema.tables
       where table_schema = 'public' order by table_name`,
    );
    const foreignKeys = await pglite.query<{
      table_name: string;
      constraint_name: string;
      delete_rule: string;
    }>(
      `select tc.table_name, tc.constraint_name, rc.delete_rule
       from information_schema.table_constraints tc
       join information_schema.referential_constraints rc
         on rc.constraint_name = tc.constraint_name
       where tc.constraint_type = 'FOREIGN KEY'
         and tc.table_name in ('deep_research_run_messages', 'deep_research_records')
       order by tc.table_name`,
    );

    const created = await createRun('Find B2B SaaS companies in Europe');
    await appendRunMessage(created.id, {
      role: 'user',
      content: 'Find B2B SaaS companies in Europe',
    });
    await appendRunMessage(created.id, {
      role: 'assistant',
      content: 'Which countries and company size?',
    });
    await updateRun(created.id, { outputSchema });
    await updateRun(created.id, { status: 'researching' });
    await updateRun(created.id, { status: 'completed' });
    const insertedCount = await appendRunRecords(created.id, records);
    const stored = await loadRun(created.id);

    assert.ok(stored, 'run should exist');
    assert.equal(stored.run.status, 'completed');
    assert.equal(stored.run.outputSchema?.identityColumns[0], 'company');
    assert.equal(stored.messages.length, 2);
    assert.equal(stored.messages[0].role, 'user');
    assert.equal(stored.messages[1].role, 'assistant');
    assert.equal(insertedCount, records.length);
    assert.equal(stored.records.length, records.length);
    for (const expected of records) {
      assert.deepEqual(
        stored.records.find((record) => record.company === expected.company),
        expected,
      );
    }
    assert.ok(stored.run.createdAt && stored.run.updatedAt);

    // Equal createdAt values within one batch must not randomize message order.
    const orderedRun = await createRun('Message ordering check');
    const orderedContents = [
      'first instruction',
      'first reply',
      'second instruction',
      'second reply',
    ];
    await replaceRunMessages(
      orderedRun.id,
      orderedContents.map((content, index) => ({
        role: index % 2 === 0 ? 'user' : 'assistant',
        content,
      })),
    );
    await appendRunMessage(orderedRun.id, {
      role: 'user',
      content: 'third instruction',
    });
    await appendRunMessage(orderedRun.id, {
      role: 'assistant',
      content: 'third reply',
    });
    const ordered = await loadRun(orderedRun.id);
    assert.ok(ordered, 'ordered run should exist');
    assert.deepEqual(
      ordered.messages.map((message) => message.content),
      [...orderedContents, 'third instruction', 'third reply'],
    );

    console.log(
      JSON.stringify(
        {
          tables: tables.rows.map((row) => row.table_name),
          foreignKeys: foreignKeys.rows,
          insertedCount,
          run: stored.run,
          messages: stored.messages,
          records: stored.records,
        },
        null,
        2,
      ),
    );
  } finally {
    await closeDbClient();
    if (temporaryDataDir) {
      fs.rmSync(temporaryDataDir, { recursive: true, force: true });
      if (previousDataDir === undefined) delete process.env.PGLITE_DATA_DIR;
      else process.env.PGLITE_DATA_DIR = previousDataDir;
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
