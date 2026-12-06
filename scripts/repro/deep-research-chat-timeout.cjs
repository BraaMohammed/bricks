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

    const requested = [];
    const realTimeout = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = (ms) => {
      requested.push(ms);
      return realTimeout(50);
    };

    globalThis.fetch = (_url, init) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          reject(init.signal.reason ?? new Error('aborted'));
        });
      });

    const sendPromise = useStore.getState().sendClarificationMessage('find leads');
    assert(useStore.getState().isSendingChat === true, 'send marks isSendingChat');
    await sendPromise;

    const state = useStore.getState();
    assert(
      state.isSendingChat === false,
      'isSendingChat becomes false after timeout abort'
    );
    assert(requested[0] === mod.CHAT_TIMEOUT_MS, `store passes CHAT_TIMEOUT_MS (${requested[0]})`);
    assert(
      state.messages.length === 1 &&
        state.messages[0].role === 'user' &&
        state.error?.includes('timed out'),
      'streaming bubble cleared and timeout notice set'
    );
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
