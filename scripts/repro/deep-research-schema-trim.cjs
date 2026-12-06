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

async function main() {
  stubLocalStorage();
  const server = await createServer({
    server: { middlewareMode: true },
    logLevel: 'error',
  });
  try {
    const mod = await server.ssrLoadModule('/src/stores/useDeepResearchStore.ts');
    const useStore = mod.useDeepResearchStore;

    const payload = {
      event: 'chat_done',
      runId: 'run-1',
      reply: {
        kind: 'output_schema_proposal',
        text: 'Proposal',
        outputSchema: {
          fields: [{ name: ' Name ', description: '' }],
          identityColumns: [],
          sampleRows: [],
        },
      },
    };
    const encoder = new TextEncoder();
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        controller.close();
      },
    });
    globalThis.fetch = async () => new Response(body, { status: 200 });

    await useStore.getState().sendClarificationMessage('find leads');
    useStore.getState().applyEvent({
      event: 'table_records_ready',
      records: [{ Name: 'x' }],
    });

    const { outputSchema, records } = useStore.getState();
    const fieldNames = outputSchema ? outputSchema.fields.map((f) => f.name) : [];
    console.log('schema field names:', JSON.stringify(fieldNames));
    console.log('records:', JSON.stringify(records));

    const readable = records.length > 0 && records[0][fieldNames[0]] === 'x';
    const validation = mod.validateOutputSchema(outputSchema);
    console.log('validateOutputSchema on proposed name:', JSON.stringify(validation));

    if (fieldNames[0] !== 'Name' || !readable) {
      console.error('FAIL: schema/records not keyed by trimmed field name');
      process.exitCode = 1;
    } else {
      console.log('PASS: schema trimmed and record readable under field name');
    }
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
