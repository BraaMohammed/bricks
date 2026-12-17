/**
 * prove-deep-research-persistence.ts
 *
 * Round-trips a Deep Research Run through lib/deep-research/repository.ts and
 * prints the public tables plus the stored run, messages and records.
 *
 * Run with: npx --yes tsx scripts/prove-deep-research-persistence.ts
 */

import assert from 'node:assert/strict';
import { closeDbClient, getDbClient } from '../lib/db/client';
import {
  appendRunMessage,
  createRun,
  getRun,
  getRunMessages,
  getRunRecords,
  replaceRunRecords,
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

async function main(): Promise<void> {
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

    const run = await createRun('Find B2B SaaS companies in Europe');
    await appendRunMessage(run.id, {
      role: 'user',
      content: 'Find B2B SaaS companies in Europe',
    });
    await appendRunMessage(run.id, {
      role: 'assistant',
      content: 'Which countries and company size?',
    });
    await updateRun(run.id, { outputSchema });
    await updateRun(run.id, { status: 'researching' });
    await updateRun(run.id, { status: 'completed' });
    await replaceRunRecords(run.id, records);
    const stored = await getRun(run.id);
    const messages = await getRunMessages(run.id);
    const storedRecords = await getRunRecords(run.id);

    assert.ok(stored, 'run should exist');
    assert.equal(stored.status, 'completed');
    assert.equal(stored.outputSchema?.identityColumns[0], 'company');
    assert.equal(messages.length, 2);
    assert.equal(messages[0].role, 'user');
    assert.equal(messages[1].role, 'assistant');
    assert.equal(storedRecords.length, records.length);
    for (const expected of records) {
      assert.deepEqual(
        storedRecords.find((record) => record.company === expected.company),
        expected,
      );
    }
    assert.ok(stored.createdAt && stored.updatedAt);

    console.log(
      JSON.stringify(
        {
          tables: tables.rows.map((row) => row.table_name),
          foreignKeys: foreignKeys.rows,
          insertedCount: storedRecords.length,
          run: stored,
          messages,
          records: storedRecords,
        },
        null,
        2,
      ),
    );
  } finally {
    await closeDbClient();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
