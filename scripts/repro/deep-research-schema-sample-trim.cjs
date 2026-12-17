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
    useStore.getState().resetRun();

    const payload = {
      event: 'chat_done',
      runId: 'run-schema-trim',
      reply: {
        kind: 'output_schema_proposal',
        text: 'Proposal',
        outputSchema: {
          fields: [
            { name: ' Name ', description: 'Company name' },
            { name: ' Website ', description: 'Website' },
          ],
          identityColumns: [' name ', ' WEBSITE ', 'website'],
          sampleRows: [
            { ' Name ': 'Acme', ' WEBSITE ': 'https://acme.example.com' },
            { ' Name ': 'Beta', ' Website ': 'https://beta.example.com' },
            { ' Name ': 'Gamma', ' Website ': 'https://gamma.example.com' },
          ],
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
    const { outputSchema } = useStore.getState();

    assert(
      outputSchema?.fields[0]?.name === 'Name',
      'proposed field name is trimmed'
    );
    assert(
      outputSchema?.fields?.[1]?.name === 'Website',
      'second proposed field name is trimmed'
    );
    assert(
      Array.isArray(outputSchema?.identityColumns) &&
        outputSchema.identityColumns.length === 2 &&
        outputSchema.identityColumns[0] === 'Name' &&
        outputSchema.identityColumns[1] === 'Website',
      `proposed identity columns are matched case-insensitively to trimmed fields and deduped (got ${JSON.stringify(
        outputSchema?.identityColumns
      )})`
    );
    assert(
      outputSchema?.sampleRows?.[0]?.Name === 'Acme' &&
        outputSchema?.sampleRows?.[0]?.Website === 'https://acme.example.com' &&
        outputSchema.sampleRows[0][' Name '] === undefined &&
        outputSchema.sampleRows[0][' WEBSITE '] === undefined,
      `proposed sample rows are keyed by trimmed field names (got ${JSON.stringify(
        outputSchema?.sampleRows?.[0]
      )})`
    );
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
