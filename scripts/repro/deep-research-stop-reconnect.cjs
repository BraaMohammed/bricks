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

async function main() {
  stubLocalStorage();
  const server = await createServer({
    server: { middlewareMode: true },
    logLevel: 'error',
  });
  try {
    const storeMod = await server.ssrLoadModule('/src/stores/useDeepResearchStore.ts');
    const reconnectMod = await server.ssrLoadModule('/src/lib/deepResearch/reconnect.ts');
    const useStore = storeMod.useDeepResearchStore;
    const reconcile = reconnectMod.reconcileRunAfterStreamEnd;

    useStore.getState().resetRun();
    useStore.getState().applyEvent({
      event: 'deep_research_started',
      runId: 'run-stop',
      sources: [],
    });
    useStore.getState().applyEvent({
      event: 'table_records_progress',
      count: 2,
      records: [{ name: 'A' }, { name: 'B' }],
    });
    const controller = new AbortController();
    storeMod.setDeepResearchAbortController(controller);
    useStore.getState().stopRun();
    const stopped = useStore.getState();
    assert(controller.signal.aborted, 'stopRun aborts the active request controller');
    assert(
      stopped.phase === 'failed',
      `user stop must end in an explicit failed/stopped state (got ${stopped.phase})`,
    );
    assert(
      typeof stopped.error === 'string' &&
        /stopped by the user/i.test(stopped.error) &&
        /2 records/i.test(stopped.error),
      `stop notice must be honest about stopping and kept records (got ${JSON.stringify(stopped.error)})`,
    );
    assert(
      stopped.records.length === 2,
      'records collected before stopping remain available for review',
    );
    useStore.getState().applyEvent({
      event: 'deep_research_completed',
      totalRecords: 99,
    });
    assert(
      useStore.getState().phase === 'failed' && useStore.getState().totalRecords === 2,
      'late completion after stop is ignored until a retry starts',
    );

    const completed = await reconcile(
      'run-1',
      async () =>
        new Response(
          JSON.stringify({
            run: {
              status: 'completed',
              records: [{ name: 'One' }, { name: 'Two' }],
            },
          }),
          { status: 200 },
        ),
    );
    assert(
      completed.events.length === 2 &&
        completed.events[0].event === 'table_records_progress' &&
        completed.events[0].records.length === 2 &&
        completed.events[1].event === 'deep_research_completed' &&
        completed.events[1].totalRecords === 2,
      'reconnect after disconnect reconciles a completed persisted run',
    );

    const failed = await reconcile(
      'run-2',
      async () =>
        new Response(
          JSON.stringify({
            run: {
              status: 'failed',
              records: [{ name: 'Partial One' }, { name: 'Partial Two' }],
            },
          }),
          { status: 200 },
        ),
    );
    assert(
      failed.events.length === 2 &&
        failed.events[0].event === 'table_records_progress' &&
        failed.events[0].count === 2 &&
        failed.events[0].records.length === 2 &&
        failed.events[1].event === 'deep_research_failed' &&
        /failed on the backend/i.test(failed.events[1].error),
      'reconnect preserves persisted records before mapping a failed persisted run to deep_research_failed',
    );

    const active = await reconcile(
      'run-3',
      async () => new Response(JSON.stringify({ run: { status: 'researching' } }), { status: 200 }),
    );
    assert(
      active.events.length === 0 &&
        typeof active.notice === 'string' &&
        /still in progress/i.test(active.notice),
      'reconnect notice says a researching run is still in progress',
    );

    const unavailable = await reconcile('run-4', async () => {
      throw new Error('offline');
    });
    assert(
      unavailable.events.length === 0 &&
        typeof unavailable.notice === 'string' &&
        /could not be checked|refresh/i.test(unavailable.notice),
      'reconnect failure uses an honest notice instead of claiming progress',
    );
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
