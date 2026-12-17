/**
 * Focused wall-clock tests for Bricks continuations: capReached pipeline
 * threading and early-loop interruption authoritative snapshots.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDbClient } from '../lib/db/client';
import { runBricksContinuation } from '../lib/deep-research/bricks-continuation';
import { executeDeepResearchRun } from '../lib/deep-research/pipeline';
import {
  registerRunListener,
  unregisterRunListener,
} from '../lib/deep-research/event-bus';
import { stopLocalPgliteSocket } from '../lib/deep-research/storage';
import {
  createRun,
  getRun,
  getRunRecords,
  replaceRunMessages,
  replaceRunRecords,
  updateRun,
} from '../lib/deep-research/repository';
import type {
  DeepResearchEvent,
  OutputSchema,
  ResearchRecord,
} from '../lib/deep-research/types';
import { freePort } from './helpers/free-port';

const tempDataDir = fs.mkdtempSync(
  path.join(os.tmpdir(), 'bricks-deep-research-continuation-wall-clock-'),
);
const savedCap = process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
const savedSelfBaseUrl = process.env.SELF_BASE_URL;
const savedModel = process.env.DEEP_RESEARCH_MODEL;
const savedOllamaUrl = process.env.OLLAMA_BASE_URL;
const savedPgliteDataDir = process.env.PGLITE_DATA_DIR;
const savedPgliteSocketPort = process.env.PGLITE_SOCKET_PORT;
process.env.SELF_BASE_URL = 'http://127.0.0.1:3000';
process.env.DEEP_RESEARCH_MODEL = 'deepseek-v4-pro';
process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:3000';
process.env.PGLITE_DATA_DIR = tempDataDir;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      setTimeout(() => reject(new Error(`Timed out: ${label}`)), ms);
    }),
  ]);
}

const schema: OutputSchema = {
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

const existingRecords: ResearchRecord[] = [
  { company: 'Acme', website: 'https://acme.test' },
  { company: 'Globex', website: 'https://globex.test' },
];

function sseText(text: string): Response {
  return new Response(
    `data: ${JSON.stringify({
      id: 'chatcmpl-test',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'deepseek-v4-pro',
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content: text },
          finish_reason: null,
        },
      ],
    })}\n\ndata: ${JSON.stringify({
      id: 'chatcmpl-test',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'deepseek-v4-pro',
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    })}\n\ndata: [DONE]\n\n`,
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
}

function systemText(body: Record<string, unknown>): string {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  return messages
    .filter((message) => (message as { role?: string }).role === 'system')
    .map((message) => String((message as { content?: unknown }).content ?? ''))
    .join('\n');
}

function rejectOnAbort(
  init: RequestInit | undefined,
  onAbort: () => void,
): Promise<Response> {
  return new Promise((_resolve, reject) => {
    const signal = init?.signal;
    const fail = () => {
      onAbort();
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    };
    if (signal?.aborted) {
      fail();
      return;
    }
    signal?.addEventListener('abort', fail, { once: true });
  });
}

async function testBricksContinuationWallClockCapThreadsThroughPipeline(): Promise<void> {
  const previousCap = process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
  process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = '350';
  const originalFetch = globalThis.fetch;
  let aborts = 0;
  globalThis.fetch = (async (
    _input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    return rejectOnAbort(init, () => {
      aborts += 1;
    });
  }) as typeof fetch;
  const run = await createRun('Find coffee roasters');
  await updateRun(run.id, { status: 'failed', outputSchema: schema });
  await replaceRunMessages(run.id, [
    { role: 'user', content: 'Find coffee roasters' },
    { role: 'assistant', content: 'Here is the proposed schema.' },
  ]);
  await replaceRunRecords(run.id, existingRecords);
  const events: DeepResearchEvent[] = [];
  registerRunListener(run.id, (event) => events.push(event));
  try {
    await withTimeout(
      executeDeepResearchRun({
        runId: run.id,
        goal: 'Find coffee roasters',
        outputSchema: schema,
        baseOutputSchema: schema,
        existingRecords,
        targetCount: 4,
        mode: 'more_records',
        model: 'deepseek-v4-pro',
      }),
      8_000,
      'Bricks continuation wall-clock cap pipeline',
    );
    assert.ok(aborts > 0, 'continuation fetch observed the wall-clock abort');
    const stored = await getRun(run.id);
    assert.equal(stored?.status, 'completed');
    const completed = events.find(
      (event) => event.event === 'deep_research_completed',
    );
    assert.ok(completed);
    assert.equal(
      completed.capReached,
      true,
      'continuation wall-clock cap threads capReached into deep_research_completed',
    );
    assert.equal(completed.totalRecords, existingRecords.length);
    const ready = events.find((event) => event.event === 'table_records_ready');
    assert.ok(ready, 'continuation wall-clock cap emits authoritative ready snapshot');
    assert.equal(ready.records.length, existingRecords.length);
    assert.deepEqual(await getRunRecords(run.id), existingRecords);
  } finally {
    unregisterRunListener(run.id);
    globalThis.fetch = originalFetch;
    if (previousCap === undefined) delete process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
    else process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = previousCap;
  }
}

async function testBricksContinuationEarlyLoopInterruptionEmitsSnapshot(): Promise<void> {
  const previousCap = process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
  process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = '60000';
  const originalFetch = globalThis.fetch;
  const controller = new AbortController();
  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/api/ai/v1/chat/completions/stream')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<
        string,
        unknown
      >;
      const system = systemText(body);
      if (system.includes('planning one Deep Research Run')) {
        return sseText(
          JSON.stringify({
            sourceNames: ['web-search'],
            reason: 'General web search.',
          }),
        );
      }
      controller.abort(new Error('client stop after opening brief'));
      return sseText('I will search the web for the requested table.');
    }
    throw new Error(`Unexpected continuation early-loop URL: ${url}`);
  }) as typeof fetch;
  const run = await createRun('Find coffee roasters');
  const events: DeepResearchEvent[] = [];
  registerRunListener(run.id, (event) => events.push(event));
  try {
    const result = await withTimeout(
      runBricksContinuation({
        runId: run.id,
        goal: 'Find coffee roasters',
        outputSchema: schema,
        baseOutputSchema: schema,
        existingRecords,
        targetCount: 4,
        mode: 'more_records',
        model: 'deepseek-v4-pro',
        signal: controller.signal,
      }),
      5_000,
      'Bricks continuation early loop interruption snapshot',
    );
    assert.equal(result.totalRecords, existingRecords.length);
    const coverage = events.find(
      (event) => event.event === 'coverage_review_completed',
    );
    assert.ok(coverage);
    assert.match(String(coverage.reason), /stopped/i);
    assert.ok(
      events.some(
        (event) =>
          event.event === 'table_records_ready' &&
          event.records.length === existingRecords.length,
      ),
      'early loop interruption persists/emits authoritative table_records_ready',
    );
    assert.deepEqual(await getRunRecords(run.id), existingRecords);
  } finally {
    unregisterRunListener(run.id);
    globalThis.fetch = originalFetch;
    if (previousCap === undefined) delete process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
    else process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = previousCap;
  }
}
async function main(): Promise<void> {
  process.env.PGLITE_SOCKET_PORT = String(await freePort());
  try {
    await testBricksContinuationWallClockCapThreadsThroughPipeline();
    await testBricksContinuationEarlyLoopInterruptionEmitsSnapshot();
    console.log('deep-research continuation wall-clock tests passed');
  } finally {
    await stopLocalPgliteSocket();
    await closeDbClient();
    fs.rmSync(tempDataDir, { recursive: true, force: true });
    if (savedPgliteSocketPort === undefined) {
      delete process.env.PGLITE_SOCKET_PORT;
    } else {
      process.env.PGLITE_SOCKET_PORT = savedPgliteSocketPort;
    }
    if (savedCap === undefined) delete process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS;
    else process.env.DEEP_RESEARCH_MAX_WALL_CLOCK_MS = savedCap;
    if (savedSelfBaseUrl === undefined) delete process.env.SELF_BASE_URL;
    else process.env.SELF_BASE_URL = savedSelfBaseUrl;
    if (savedModel === undefined) delete process.env.DEEP_RESEARCH_MODEL;
    else process.env.DEEP_RESEARCH_MODEL = savedModel;
    if (savedOllamaUrl === undefined) delete process.env.OLLAMA_BASE_URL;
    else process.env.OLLAMA_BASE_URL = savedOllamaUrl;
    if (savedPgliteDataDir === undefined) delete process.env.PGLITE_DATA_DIR;
    else process.env.PGLITE_DATA_DIR = savedPgliteDataDir;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
