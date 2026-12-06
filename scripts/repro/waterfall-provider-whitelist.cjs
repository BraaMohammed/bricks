const { createServer } = require('vite');

function stubLocalStorage(providerValue) {
  globalThis.localStorage = {
    getItem: (key) => (key === 'ai_provider' ? providerValue : null),
    setItem: () => {},
    removeItem: () => {},
    clear: () => {},
  };
}

async function main() {
  stubLocalStorage('waterfall');
  const server = await createServer({
    server: { middlewareMode: true },
    logLevel: 'error',
  });
  try {
    const mod = await server.ssrLoadModule('/src/lib/storage/aiConfigStorage.ts');
    const provider = mod.aiConfigStorage.getProvider();
    console.log('getProvider() returned:', provider);
    if (provider !== 'waterfall') {
      console.error('FAIL: persisted provider "waterfall" was coerced to', provider);
      process.exitCode = 1;
    } else {
      console.log('PASS: persisted provider "waterfall" is preserved');
    }
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
