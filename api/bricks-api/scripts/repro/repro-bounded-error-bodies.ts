import assert from 'node:assert/strict';

process.env.OPENCODE_GO_API_KEY = 'test-secret';
process.env.OPENCODE_GO_UPSTREAM_TIMEOUT_MS = '30000';
process.env.PARALLEL_API_KEY = 'test-key';
process.env.EXA_API_KEY = 'test-key';
process.env.FIRECRAWL_KEY = 'test-key';

interface TrickleResponse {
  response: Response;
  close: () => void;
  wasCancelled: () => boolean;
}

function createTricklingResponse(status: number): TrickleResponse {
  let cancelled = false;
  let interval: ReturnType<typeof setInterval> | undefined;
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | undefined;
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
      interval = setInterval(() => {
        try {
          controller.enqueue(encoder.encode('x'));
        } catch {
          if (interval) clearInterval(interval);
        }
      }, 20);
    },
    cancel() {
      cancelled = true;
      if (interval) clearInterval(interval);
    },
  });
  return {
    response: new Response(body, {
      status,
      headers: { 'Content-Type': 'text/plain' },
    }),
    close: () => {
      if (interval) clearInterval(interval);
      try {
        controllerRef?.close();
      } catch {
        // already closed/cancelled
      }
    },
    wasCancelled: () => cancelled,
  };
}

async function settleWithin<T>(
  promise: Promise<T>,
  ms: number,
  close: () => void,
): Promise<{ value?: T; error?: unknown; elapsed: number; timedOut: boolean }> {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), ms);
  });
  const outcome = await Promise.race([
    promise.then(
      (value) => ({ value }),
      (error) => ({ error }),
    ),
    timeout.then(() => 'timeout' as const),
  ]);
  if (timer) clearTimeout(timer);
  const elapsed = Date.now() - started;
  if (outcome === 'timeout') {
    close();
    // Let the pending read settle after closing the stream so the process exits.
    await Promise.race([promise.catch(() => {}), new Promise((r) => setTimeout(r, 250))]);
    return { elapsed, timedOut: true };
  }
  return { ...outcome, elapsed, timedOut: false };
}

const realFetch = globalThis.fetch;

async function main(): Promise<void> {
  // Shared helper: caller signal cancels a trickling/no-close body promptly.
  const { readResponseErrorSnippet } = await import('../../lib/http/abortable');
  {
    const trickle = createTricklingResponse(503);
    const controller = new AbortController();
    const started = Date.now();
    setTimeout(() => controller.abort(new Error('stop')), 40);
    const snippet = await readResponseErrorSnippet(trickle.response, {
      maxChars: 300,
      timeoutMs: 5_000,
      signal: controller.signal,
    });
    const elapsed = Date.now() - started;
    trickle.close();
    assert.ok(elapsed < 800, `shared helper must honor caller abort promptly, took ${elapsed}ms`);
    assert.equal(trickle.wasCancelled(), true, 'shared helper must cancel reader on abort');
    assert.ok(snippet.length <= 300);
  }

  // OpenCode Go route: bounded error body + caller abort cancels upstream reader.
  const { GET } = await import('../../app/api/ai/opencode-go/[...path]/route');
  const { NextRequest } = await import('next/server');
  {
    const trickle = createTricklingResponse(500);
    globalThis.fetch = (async () => trickle.response) as typeof fetch;
    const controller = new AbortController();
    const request = new NextRequest('http://localhost/api/ai/opencode-go/models', {
      signal: controller.signal,
    });
    const pending = GET(request, { params: Promise.resolve({ path: ['models'] }) });
    setTimeout(() => controller.abort(new Error('caller disconnected')), 40);
    const outcome = await settleWithin(pending, 1_200, trickle.close);
    assert.equal(
      outcome.timedOut,
      false,
      `OpenCode Go error body read ignored abort/deadline (${outcome.elapsed}ms)`,
    );
    assert.ok(
      outcome.elapsed < 1_000,
      `OpenCode Go error body route took ${outcome.elapsed}ms, expected bounded`,
    );
    assert.equal(outcome.value?.status, 500);
    assert.equal(trickle.wasCancelled(), true, 'OpenCode Go route must cancel error reader');
  }

  // Parallel create-run error body: bounded/canceling reader with caller signal.
  const { parallelSearchProvider } = await import(
    '../../lib/deep-research/search-providers/parallel'
  );
  {
    const trickle = createTricklingResponse(500);
    globalThis.fetch = (async () => trickle.response) as typeof fetch;
    const controller = new AbortController();
    const pending = parallelSearchProvider.runSearch({
      prompt: 'goal',
      level: 'base',
      maxWaitMs: 5_000,
      signal: controller.signal,
      onEvent: () => {},
    });
    setTimeout(() => controller.abort(new Error('stop')), 40);
    const outcome = await settleWithin(pending, 1_200, trickle.close);
    assert.equal(
      outcome.timedOut,
      false,
      `Parallel create error body ignored abort/deadline (${outcome.elapsed}ms)`,
    );
    assert.ok(outcome.elapsed < 1_000, `Parallel create error read took ${outcome.elapsed}ms`);
    assert.equal(outcome.value?.stopReason, 'aborted');
    assert.equal(trickle.wasCancelled(), true, 'Parallel create must cancel error reader');
  }

  // Parallel events-stream error body: bounded/canceling reader with caller signal.
  {
    const trickle = createTricklingResponse(503);
    globalThis.fetch = (async (input: unknown) => {
      const href = String(input);
      if (href.endsWith('/v1/tasks/runs')) {
        return new Response(JSON.stringify({ run_id: 'r-events' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (href.endsWith('/r-events/events')) return trickle.response;
      throw new Error(`unexpected fetch ${href}`);
    }) as typeof fetch;
    const controller = new AbortController();
    const pending = parallelSearchProvider.runSearch({
      prompt: 'goal',
      level: 'base',
      maxWaitMs: 5_000,
      signal: controller.signal,
      onEvent: () => {},
    });
    setTimeout(() => controller.abort(new Error('stop')), 40);
    const outcome = await settleWithin(pending, 1_200, trickle.close);
    assert.equal(
      outcome.timedOut,
      false,
      `Parallel events error body ignored abort/deadline (${outcome.elapsed}ms)`,
    );
    assert.ok(outcome.elapsed < 1_000, `Parallel events error read took ${outcome.elapsed}ms`);
    assert.equal(outcome.value?.stopReason, 'aborted');
    assert.equal(trickle.wasCancelled(), true, 'Parallel events must cancel error reader');
  }

  // Exa create error body: bounded/canceling reader with caller signal.
  const { exaSearchProvider } = await import('../../lib/deep-research/search-providers/exa');
  {
    const trickle = createTricklingResponse(503);
    globalThis.fetch = (async () => trickle.response) as typeof fetch;
    const controller = new AbortController();
    const pending = exaSearchProvider.runSearch({
      prompt: 'goal',
      level: 'medium',
      maxWaitMs: 5_000,
      signal: controller.signal,
      onEvent: () => {},
    });
    setTimeout(() => controller.abort(new Error('stop')), 40);
    const outcome = await settleWithin(pending, 1_200, trickle.close);
    assert.equal(
      outcome.timedOut,
      false,
      `Exa create error body ignored abort/deadline (${outcome.elapsed}ms)`,
    );
    assert.ok(outcome.elapsed < 1_000, `Exa create error read took ${outcome.elapsed}ms`);
    assert.equal(outcome.value?.stopReason, 'stopped');
    assert.equal(trickle.wasCancelled(), true, 'Exa create must cancel error reader');
  }

  // Firecrawl create error body: bounded/canceling reader with caller signal.
  const { firecrawlSearchProvider } = await import(
    '../../lib/deep-research/search-providers/firecrawl'
  );
  {
    const trickle = createTricklingResponse(503);
    globalThis.fetch = (async () => trickle.response) as typeof fetch;
    const controller = new AbortController();
    const pending = firecrawlSearchProvider.runSearch({
      prompt: 'goal',
      level: 'medium',
      maxWaitMs: 5_000,
      signal: controller.signal,
      onEvent: () => {},
    });
    setTimeout(() => controller.abort(new Error('stop')), 40);
    const outcome = await settleWithin(pending, 1_200, trickle.close);
    assert.equal(
      outcome.timedOut,
      false,
      `Firecrawl create error body ignored abort/deadline (${outcome.elapsed}ms)`,
    );
    assert.ok(outcome.elapsed < 1_000, `Firecrawl create error read took ${outcome.elapsed}ms`);
    assert.match(
      outcome.error instanceof Error ? outcome.error.message : String(outcome.error),
      /HTTP 503/,
    );
    assert.equal(trickle.wasCancelled(), true, 'Firecrawl create must cancel error reader');
  }

  globalThis.fetch = realFetch;
  console.log('PASS: bounded/canceling error-body reads cover OpenCode Go, Parallel, Exa, and Firecrawl');
}

main()
  .catch((error) => {
    globalThis.fetch = realFetch;
    console.error(error);
    process.exitCode = 1;
  });
