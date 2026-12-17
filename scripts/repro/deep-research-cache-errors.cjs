const { createServer } = require('vite');

const storage = new Map();

function stubLocalStorage() {
  globalThis.localStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
    clear: () => storage.clear(),
  };
  globalThis.localStorage.setItem('backend_api_url', 'http://127.0.0.1:3107');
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
    const providersMod = await server.ssrLoadModule(
      '/src/lib/deepResearch/searchProvidersCache.ts',
    );
    let failProviders = true;
    let providerFetches = 0;
    let providerConfigured = false;
    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/deep-research/providers')) {
        providerFetches++;
        if (failProviders) {
          return new Response('down', { status: 503 });
        }
        return new Response(
          JSON.stringify([
            {
              id: 'exa',
              label: providerConfigured ? 'Exa refreshed' : 'Exa',
              configured: providerConfigured,
              levels: [{ id: 'medium', label: 'Medium', priceLabel: '$', timeLabel: '1m' }],
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    };

    let providerError = null;
    try {
      await providersMod.loadSearchProviders();
    } catch (error) {
      providerError = error;
    }
    assert(Boolean(providerError), 'failed search-provider fetch rejects instead of returning cache');
    assert(
      providersMod.getSearchProvidersCache().loaded === false &&
        typeof providersMod.getSearchProvidersCache().error === 'string',
      'failed search-provider fetch is not cached as loaded',
    );

    failProviders = false;
    const providers = await providersMod.loadSearchProviders();
    assert(
      providers.loaded === true &&
        providers.providers.length === 1 &&
        providers.providers[0].id === 'exa',
      'retrying search-provider fetch succeeds after an earlier failure',
    );

    providerConfigured = true;
    const fetchesBeforeRefresh = providerFetches;
    const refreshedProviders = await providersMod.loadSearchProviders({ force: true });
    assert(
      providerFetches === fetchesBeforeRefresh + 1 &&
        refreshedProviders.providers[0].label === 'Exa refreshed' &&
        refreshedProviders.providers[0].configured === true,
      'forced search-provider refresh bypasses the loaded cache and refetches live data',
    );

    const modelsMod = await server.ssrLoadModule(
      '/src/lib/providers/openCodeGoModelsCache.ts',
    );
    let failModels = true;
    let modelFetches = 0;
    let liveModelId = 'deepseek-v4.1-flash';
    globalThis.fetch = async (url) => {
      const href = String(url);
      if (href.includes('/api/ai/opencode-go/v1/models')) {
        modelFetches++;
        if (failModels) return new Response('down', { status: 503 });
        return new Response(
          JSON.stringify({ data: [{ id: liveModelId }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (href.includes('/api/ai/opencode-go/v1/status')) {
        if (failModels) return new Response('down', { status: 503 });
        return new Response(JSON.stringify({ configured: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    };

    let modelError = null;
    try {
      await modelsMod.loadOpenCodeGoModels();
    } catch (error) {
      modelError = error;
    }
    assert(Boolean(modelError), 'failed OpenCode Go model fetch rejects instead of fallback silently');
    assert(
      modelsMod.getOpenCodeGoModelsCache().loaded === false &&
        typeof modelsMod.getOpenCodeGoModelsCache().error === 'string',
      'failed OpenCode Go fetch is not cached as loaded',
    );

    failModels = false;
    const models = await modelsMod.loadOpenCodeGoModels();
    assert(
      models.loaded === true &&
        models.configured === true &&
        models.models[0].id === 'opencode-go/deepseek-v4.1-flash',
      'retrying OpenCode Go fetch succeeds after an earlier failure',
    );

    liveModelId = 'refreshed-live-model';
    const modelFetchesBeforeRefresh = modelFetches;
    const refreshedModels = await modelsMod.loadOpenCodeGoModels({ force: true });
    assert(
      modelFetches === modelFetchesBeforeRefresh + 1 &&
        refreshedModels.models.some(
          (model) => model.id === 'opencode-go/refreshed-live-model',
        ),
      'forced OpenCode Go refresh bypasses the loaded cache and refetches live models',
    );
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
