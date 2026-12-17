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
    // Seed the schema via the chat flow.
    const encoder = new TextEncoder();
    const schemaPayload = {
      event: 'chat_done',
      runId: 'run-snapshots',
      reply: {
        kind: 'output_schema_proposal',
        text: 'proposal',
        outputSchema: {
          fields: [{ name: ' name ', description: 'Company' }],
          identityColumns: [' NAME '],
          sampleRows: [{ ' name ': 'x' }],
        },
      },
    };
    globalThis.fetch = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify(schemaPayload)}\n\n`),
            );
            controller.close();
          },
        }),
        { status: 200 },
      );
    await useStore.getState().sendClarificationMessage('find companies');
    const schema = useStore.getState().outputSchema;
    assert(
      schema?.fields[0]?.name === 'name' &&
        schema.identityColumns[0] === 'name' &&
        schema.sampleRows[0].name === 'x',
      `schema normalization trims fields, Identity Columns and sample row keys consistently (got ${JSON.stringify(schema)})`,
    );

    useStore.getState().resetRun();
    apply({ event: 'deep_research_started', runId: 'run-snapshots', sources: [] });
    apply({
      event: 'table_records_progress',
      count: 3,
      records: [{ name: 'A' }, { name: 'B' }, { name: 'C' }],
    });
    assert(
      useStore.getState().records.length === 3 &&
        useStore.getState().totalRecords === 3,
      'progress snapshot populates three Records',
    );

    apply({
      event: 'table_records_progress',
      count: 2,
      records: [{ name: 'A' }, { name: 'B' }],
    });
    assert(
      useStore.getState().records.length === 2 &&
        useStore.getState().records[1].name === 'B',
      'a smaller progress snapshot replaces the older snapshot instead of merging',
    );

    apply({
      event: 'table_records_ready',
      records: [{ name: 'A' }],
    });
    assert(
      useStore.getState().records.length === 1 &&
        useStore.getState().records[0].name === 'A',
      'table_records_ready replaces Records authoritatively instead of merging',
    );

    apply({
      event: 'table_records_ready',
      records: [{ name: 'A' }, { name: 'B' }, { name: 'C' }],
    });
    assert(
      useStore.getState().records.length === 3,
      'a larger authoritative snapshot also replaces the previous Records',
    );

    apply({
      event: 'deep_research_completed',
      totalRecords: 3,
      capReached: true,
    });
    assert(
      useStore.getState().capReached === true &&
        useStore.getState().orchestratorFailed === false,
      'completed capReached event records a cap notice distinct from orchestrator failure',
    );
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
