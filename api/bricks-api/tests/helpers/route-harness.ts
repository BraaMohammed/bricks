import { NextRequest } from 'next/server';
import { POST as postChat } from '../../app/api/deep-research/chat/route';
import { POST as postRun } from '../../app/api/deep-research/run/route';
import {
  DELETE as deleteRunRoute,
  GET as getRunRoute,
} from '../../app/api/deep-research/runs/[id]/route';
import {
  createRun,
  replaceRunMessages,
  replaceRunRecords,
  updateRun,
} from '../../lib/deep-research/repository';
import type { OutputSchema, ResearchRecord } from '../../lib/deep-research/types';

export const schema: OutputSchema = {
  fields: [
    { name: 'company', description: 'Company name' },
    { name: 'website', description: 'Company website' },
  ],
  identityColumns: ['company'],
  sampleRows: [
    { company: 'Example 1', website: 'https://example-1.test' },
    { company: 'Example 2', website: 'https://example-2.test' },
    { company: 'Example 3', website: 'https://example-3.test' },
  ],
};

export const enrichedSchema: OutputSchema = {
  fields: [
    ...schema.fields,
    { name: 'founded', description: 'Founding year' },
  ],
  identityColumns: ['company'],
  sampleRows: schema.sampleRows.map((row) => ({ ...row, founded: '2000' })),
};

export const legacySchema: OutputSchema = {
  ...schema,
  identityColumns: [],
};

export const initialRecords: ResearchRecord[] = [
  { company: 'Acme', website: 'https://acme.test' },
  { company: 'Globex', website: 'https://globex.test' },
];

export function sseEvents(text: string): Array<Record<string, unknown>> {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n\n')
    .map((block) =>
      block
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .join('\n'),
    )
    .filter(Boolean)
    .map((payload) => JSON.parse(payload) as Record<string, unknown>);
}

export function maybeSseEvents(text: string): Array<Record<string, unknown>> {
  if (!text.includes('data:')) return [];
  return sseEvents(text);
}

export async function chat(body: Record<string, unknown>) {
  const response = await postChat(
    new NextRequest('http://localhost:3000/api/deep-research/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
  const text = await response.text();
  return { response, events: maybeSseEvents(text), text };
}

export async function run(body: Record<string, unknown>) {
  const response = await postRun(
    new NextRequest('http://localhost:3000/api/deep-research/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
  const text = await response.text();
  return { response, events: maybeSseEvents(text), text };
}

export async function deleteRun(id: string) {
  const response = await deleteRunRoute(
    new NextRequest(
      `http://localhost:3000/api/deep-research/runs/${id}`,
      { method: 'DELETE' },
    ),
    { params: Promise.resolve({ id }) },
  );
  const text = await response.text();
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(text) as Record<string, unknown>;
  } catch {
    payload = {};
  }
  return { response, payload };
}

export async function getRunRouteResponse(id: string) {
  const response = await getRunRoute(
    new Request(`http://localhost:3000/api/deep-research/runs/${id}`),
    { params: Promise.resolve({ id }) },
  );
  const text = await response.text();
  return { response, text };
}

export async function seedCompletedRun(options?: {
  schema?: OutputSchema;
  records?: ResearchRecord[];
  messages?: Array<{ role: 'user' | 'assistant'; content: string }>;
  status?: 'completed' | 'failed';
}) {
  const runRow = await createRun('Find coffee roasters');
  const runSchema = options?.schema ?? schema;
  const records = options?.records ?? initialRecords;
  const messages = options?.messages ?? [
    { role: 'user' as const, content: 'Find coffee roasters' },
    { role: 'assistant' as const, content: 'Here is the proposed schema.' },
  ];
  await updateRun(runRow.id, {
    status: options?.status ?? 'completed',
    outputSchema: runSchema,
  });
  await replaceRunMessages(runRow.id, messages);
  await replaceRunRecords(runRow.id, records);
  return runRow.id;
}

export function callSystem(call: { body: Record<string, unknown> }): string {
  const messages = Array.isArray(call.body.messages) ? call.body.messages : [];
  return messages
    .filter((message) => (message as { role?: string }).role === 'system')
    .map((message) => String((message as { content?: unknown }).content ?? ''))
    .join('\n');
}

export function callUserText(call: { body: Record<string, unknown> }): string {
  const messages = Array.isArray(call.body.messages) ? call.body.messages : [];
  return messages
    .filter((message) => (message as { role?: string }).role === 'user')
    .map((message) => String((message as { content?: unknown }).content ?? ''))
    .join('\n');
}

export function schemaWithField(name: string): OutputSchema {
  return {
    fields: [{ name, description: 'Proposed field' }],
    identityColumns: [name],
    sampleRows: [
      { [name]: 'Example 1' },
      { [name]: 'Example 2' },
      { [name]: 'Example 3' },
    ],
  };
}

export async function seedFailedZeroRecordRun(): Promise<string> {
  const runRow = await createRun('Find coffee roasters');
  await updateRun(runRow.id, {
    status: 'failed',
    outputSchema: schema,
    providerState: {
      provider: 'bricks',
      execution: { mode: 'new_run', targetCount: 5 },
    },
  });
  await replaceRunMessages(runRow.id, [
    { role: 'user', content: 'Find coffee roasters' },
    { role: 'assistant', content: 'Here is the proposed schema.' },
  ]);
  return runRow.id;
}
