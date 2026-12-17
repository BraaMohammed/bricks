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

function sseResponse(events) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      }
      controller.close();
    },
  });
  return new Response(body, { status: 200 });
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

    globalThis.fetch = async () =>
      sseResponse([
        { event: 'clarifier_token_delta', text: 'Partial assistant reply' },
      ]);

    await useStore.getState().sendClarificationMessage('first goal');
    const afterFailure = useStore.getState();
    assert(
      afterFailure.isSendingChat === false,
      'isSendingChat is cleared after a truncated reply'
    );
    assert(
      afterFailure.messages.length === 1 &&
        afterFailure.messages[0].role === 'user',
      `truncated assistant bubble is dropped from conversation state (got ${JSON.stringify(
        afterFailure.messages
      )})`
    );

    let secondBody = null;
    globalThis.fetch = async (_url, init) => {
      secondBody = JSON.parse(init.body);
      return sseResponse([
        {
          event: 'chat_done',
          runId: 'run-1',
          reply: { kind: 'clarification', text: 'What geography?' },
        },
      ]);
    };

    await useStore.getState().sendClarificationMessage('second goal');
    const sentRoles = (secondBody?.messages ?? []).map((message) => message.role);
    assert(
      !sentRoles.includes('assistant') &&
        (secondBody?.messages ?? []).every(
          (message) => !String(message.content).includes('Partial assistant reply')
        ),
      `truncated assistant reply is not resent as context (sent ${JSON.stringify(
        secondBody?.messages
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
