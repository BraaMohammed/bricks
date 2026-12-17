import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const originalCwd = process.cwd();
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bricks-chat-abort-'));
const drizzleSource = path.join(originalCwd, 'drizzle');

function cleanup(): void {
  process.chdir(originalCwd);
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Best-effort temp cleanup.
  }
}

process.env.SELF_BASE_URL = 'http://127.0.0.1:3997';
const realFetch = globalThis.fetch;
let capturedSignal: AbortSignal | undefined;
let streamReady: () => void = () => {};
const streamStarted = new Promise<void>((resolve) => {
  streamReady = resolve;
});

globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const href = String(input);
  if (!href.includes('/api/ai/v1/chat/completions/stream')) {
    throw new Error(`unexpected fetch ${href}`);
  }
  capturedSignal = init?.signal ?? undefined;
  const encoder = new TextEncoder();
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: { content: 'partial answer' }, finish_reason: null }],
          })}\n\n`,
        ),
      );
      streamReady();
      const fail = () => {
        try {
          controller.error(new DOMException('Aborted', 'AbortError'));
        } catch {
          // Stream may already be closed.
        }
      };
      init?.signal?.addEventListener('abort', fail, { once: true });
      closeTimer = setTimeout(fail, 2_000);
    },
    cancel() {
      if (closeTimer) clearTimeout(closeTimer);
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}) as typeof fetch;

let timedOut = false;
const guard = setTimeout(() => {
  timedOut = true;
  console.error('FAIL: chat route request-signal test did not finish in time');
  cleanup();
  process.exit(1);
}, 15_000);

async function main(): Promise<void> {
  fs.cpSync(drizzleSource, path.join(tempDir, 'drizzle'), { recursive: true });
  process.chdir(tempDir);

  const { NextRequest } = await import('next/server');
  const { POST } = await import('../../app/api/deep-research/chat/route');
  const { createRun, getRun, getRunMessages, updateRun } = await import(
    '../../lib/deep-research/repository'
  );
  const { closeDbClient } = await import('../../lib/db/client');

  const run = await createRun('Find coffee roasters');
  await updateRun(run.id, { status: 'schema_proposed' });

  const controller = new AbortController();
  const request = new NextRequest('http://localhost/api/deep-research/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      runId: run.id,
      messages: [{ role: 'user', content: 'Find coffee roasters' }],
    }),
    signal: controller.signal,
  });
  const response = await POST(request);
  assert.equal(response.status, 200);
  assert.ok(response.body, 'chat route should return an SSE body');

  await Promise.race([
    streamStarted,
    new Promise<never>((_resolve, reject) =>
      setTimeout(() => reject(new Error('chat route never started upstream stream')), 2_000),
    ),
  ]);

  const reader = response.body.getReader();
  const first = await reader.read();
  assert.ok(
    first.value && new TextDecoder().decode(first.value).includes('partial answer'),
    'chat route should stream the first partial token before abort',
  );

  const abortedAt = Date.now();
  controller.abort(new Error('client disconnected'));
  let abortedPromptly = false;
  for (let i = 0; i < 30; i++) {
    if (capturedSignal?.aborted) {
      abortedPromptly = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (!abortedPromptly) {
    await reader.cancel().catch(() => {});
    controller.abort();
  }
  assert.ok(
    abortedPromptly && capturedSignal?.aborted,
    `request.signal abort must abort the chat Orchestrator/LLM signal promptly (${Date.now() - abortedAt}ms)`,
  );

  // Drain/closing the route stream must finish cleanly without late writes.
  await Promise.race([
    (async () => {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
      }
    })(),
    new Promise((resolve) => setTimeout(resolve, 500)),
  ]).catch(() => {});

  const statusAfter = await getRun(run.id);
  const messagesAfter = await getRunMessages(run.id);
  assert.equal(
    statusAfter?.status,
    'schema_proposed',
    'request-signal abort must skip late status/schema persistence',
  );
  assert.equal(
    messagesAfter.filter((message) => message.role === 'assistant').length,
    0,
    'request-signal abort must not persist an assistant message after abort',
  );

  await closeDbClient();
  clearTimeout(guard);
  if (timedOut) return;
  console.log('PASS: chat route request.signal abort cancels LLM work and skips late persistence');
  cleanup();
  process.exit(0);
}

main().catch(async (error) => {
  clearTimeout(guard);
  try {
    const { closeDbClient } = await import('../../lib/db/client');
    await closeDbClient();
  } catch {
    // Best-effort cleanup.
  }
  globalThis.fetch = realFetch;
  console.error(error);
  cleanup();
  process.exit(1);
});
