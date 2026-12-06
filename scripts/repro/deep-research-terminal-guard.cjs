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
    const mod = await server.ssrLoadModule('/src/stores/useDeepResearchStore.ts');
    const useStore = mod.useDeepResearchStore;
    const apply = (event) => useStore.getState().applyEvent(event);

    useStore.getState().resetRun();
    apply({
      event: 'deep_research_failed',
      error: 'boom',
    });
    assert(useStore.getState().phase === 'failed', 'failed event applies normally');

    apply({
      event: 'table_records_progress',
      count: 1,
      records: [{ Name: 'late' }],
    });
    assert(
      useStore.getState().records.length === 0,
      'records/table updates ignored after terminal event'
    );

    apply({
      event: 'deep_research_completed',
      totalRecords: 5,
    });
    assert(
      useStore.getState().phase === 'failed',
      'late deep_research_completed does not flip phase out of failed'
    );
    assert(
      useStore.getState().totalRecords === null,
      'totalRecords untouched by late completion'
    );

    useStore.getState().resetRun();
    apply({ event: 'deep_research_started', runId: 'run-2', sources: [] });
    apply({
      event: 'table_records_ready',
      records: [{ Name: 'fresh' }],
    });
    assert(
      useStore.getState().phase === 'researching' &&
        useStore.getState().records.length === 1,
      'new run after reset accepts events again'
    );
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
