const { createServer } = require('vite');

const store = new Map();

function stubLocalStorage() {
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    clear: () => store.clear(),
  };
}

function assert(condition, message) {
  if (!condition) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`PASS: ${message}`);
  }
}

function jsonResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function main() {
  stubLocalStorage();
  const server = await createServer({
    server: { middlewareMode: true },
    logLevel: 'error',
  });
  try {
    const reconnect = await server.ssrLoadModule('/src/lib/deepResearch/reconnect.ts');
    const storeMod = await server.ssrLoadModule('/src/stores/useDeepResearchStore.ts');
    const useStore = storeMod.useDeepResearchStore;
    const reconcile = reconnect.reconcileRunAfterStreamEnd;
    const applyOutcome = reconnect.applyReconnectOutcome;

    const completed = await reconcile(
      'run-stream-error-completed',
      async () =>
        jsonResponse({
          run: {
            status: 'completed',
            records: [{ name: 'One' }, { name: 'Two' }],
          },
        }),
      'socket hang up mid-stream',
    );
    assert(
      completed.events.length === 2 &&
        completed.events[0].event === 'table_records_progress' &&
        completed.events[0].records.length === 2 &&
        completed.events[1].event === 'deep_research_completed' &&
        completed.events.every((event) => event.event !== 'deep_research_failed'),
      'stream error reconciled against a completed backend run yields authoritative completion, not local failure',
    );

    useStore.getState().resetRun();
    useStore.getState().applyEvent({
      event: 'deep_research_started',
      runId: 'run-stream-error-store',
      sources: [],
    });
    for (const event of completed.events) useStore.getState().applyEvent(event);
    assert(
      useStore.getState().phase === 'results_review' &&
        useStore.getState().records.length === 2 &&
        useStore.getState().error === null,
      'applying reconciled completion events clears the false local failure state',
    );

    const failed = await reconcile(
      'run-stream-error-failed',
      async () => jsonResponse({ run: { status: 'failed' } }),
      'socket hang up mid-stream',
    );
    assert(
      failed.events.length === 2 &&
        failed.events[0].event === 'table_records_progress' &&
        failed.events[0].records.length === 0 &&
        failed.events[1].event === 'deep_research_failed' &&
        /failed on the backend/i.test(failed.events[1].error),
      'stream error reconciled against a failed backend run replays records then maps to backend failure',
    );

    const active = await reconcile(
      'run-stream-error-active',
      async () => jsonResponse({ run: { status: 'researching' } }),
      'socket hang up mid-stream',
    );
    assert(
      active.events.length === 0 &&
        typeof active.notice === 'string' &&
        /still in progress/i.test(active.notice),
      'stream error while backend still researching does not falsely fail the run',
    );

    const unreachable = await reconcile(
      'run-stream-error-unreachable',
      async () => {
        throw new Error('offline');
      },
      'socket hang up mid-stream',
    );
    assert(
      unreachable.events.length === 1 &&
        unreachable.events[0].event === 'deep_research_failed' &&
        unreachable.events[0].error === 'socket hang up mid-stream',
      'stream error with unreachable status endpoint fails with the stream error',
    );

    // Non-2xx reconcile result with a failed event + notice must preserve the
    // refresh notice after phase changes to failed (hook-path regression).
    const nonOkOutcome = await reconcile(
      'run-stream-error-non-2xx',
      async () =>
        new Response('service unavailable', {
          status: 503,
          headers: { 'Content-Type': 'text/plain' },
        }),
      'Run is already in progress',
    );
    assert(
      nonOkOutcome.events.length === 1 &&
        nonOkOutcome.events[0].event === 'deep_research_failed' &&
        typeof nonOkOutcome.notice === 'string' &&
        /refresh to see results/i.test(nonOkOutcome.notice),
      'non-2xx status check returns failed event plus refresh notice',
    );
    useStore.getState().resetRun();
    useStore.getState().applyEvent({
      event: 'deep_research_started',
      runId: 'run-stream-error-notice',
      sources: [],
    });
    applyOutcome(
      {
        applyEvent: (event) => useStore.getState().applyEvent(event),
        setRunNotice: (message) => useStore.getState().setRunNotice(message),
        getError: () => useStore.getState().error,
      },
      nonOkOutcome,
    );
    const afterNotice = useStore.getState();
    assert(
      afterNotice.phase === 'failed' &&
        /Run is already in progress/i.test(afterNotice.error ?? '') &&
        /refresh to see results/i.test(afterNotice.error ?? ''),
      'reconnect notice must not be dropped after failed event changes phase (got ' +
        JSON.stringify(afterNotice.error) +
        ')',
    );
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
