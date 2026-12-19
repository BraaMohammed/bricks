const { createServer } = require('vite');

function assert(condition, message) {
  if (!condition) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`PASS: ${message}`);
  }
}

const models = [
  { id: 'opencode-go/deepseek-v4.1-flash', name: 'Default', supportsThinking: false, cost: 'Go' },
  { id: 'opencode-go/other-live', name: 'Other', supportsThinking: false, cost: 'Go' },
];

async function main() {
  const server = await createServer({
    server: { middlewareMode: true },
    logLevel: 'error',
  });
  try {
    const mod = await server.ssrLoadModule('/src/lib/providers/modelFallback.ts');
    const resolve = mod.resolveStaleModelSelection;
    const isLoading = mod.isModelListLoading;

    assert(
      resolve({
        provider: 'opencode-go',
        selectedModel: 'opencode-go/removed',
        models,
        preferredDefault: 'opencode-go/deepseek-v4.1-flash',
      })?.model === 'opencode-go/deepseek-v4.1-flash',
      'stale OpenCode Go model falls back provider-wide to configured default',
    );
    assert(
      resolve({
        provider: 'opencode-go',
        selectedModel: 'opencode-go/removed',
        models,
        preferredDefault: 'opencode-go/missing-default',
      })?.model === 'opencode-go/deepseek-v4.1-flash',
      'missing preferred default falls back to first available provider model',
    );
    assert(
      resolve({
        provider: 'waterfall',
        selectedModel: 'removed-waterfall-model',
        models,
      })?.model === 'opencode-go/deepseek-v4.1-flash',
      'stale waterfall model falls back to first available provider model',
    );
    assert(
      resolve({
        provider: 'openai',
        selectedModel: 'gpt-removed',
        models,
        preferredDefault: 'gpt-4o-mini',
      })?.model === 'opencode-go/deepseek-v4.1-flash',
      'preferred default not present in provider list falls back to first available',
    );
    assert(
      resolve({
        provider: 'opencode-go',
        selectedModel: 'opencode-go/removed',
        models,
        loading: true,
      }) === null,
      'stale fallback waits while provider models are loading',
    );
    assert(
      resolve({
        provider: 'opencode-go',
        selectedModel: 'opencode-go/removed',
        models: [],
      }) === null,
      'empty model list never triggers fallback/toast',
    );
    assert(
      resolve({
        provider: 'custom:local',
        selectedModel: 'anything',
        models,
      }) === null,
      'custom providers keep free-text model ids',
    );
    assert(
      resolve({
        provider: 'opencode-go',
        selectedModel: 'opencode-go/other-live',
        models,
      }) === null,
      'valid selected model is left untouched',
    );
    const initialized = resolve({
      provider: 'openai',
      selectedModel: '',
      models,
    });
    assert(
      initialized?.model === 'opencode-go/deepseek-v4.1-flash' &&
        initialized.fellBack === false,
      'empty initial model selects first model without a stale-model toast',
    );

    // Provider loading flags: waterfall waits for the backend probe; Go waits
    // for its model/status fetch or error; Ollama waits for its own check.
    assert(
      isLoading('waterfall', { backendChecking: true }) === true,
      'waterfall model list is loading while backend status checking is true',
    );
    assert(
      isLoading('waterfall', { backendChecking: false, goLoading: true }) === false,
      'waterfall ignores unrelated OpenCode Go loading',
    );
    assert(
      isLoading('opencode-go', { goLoading: true }) === true &&
        isLoading('opencode-go', { goError: true }) === true &&
        isLoading('opencode-go', { goLoading: false, goError: false }) === false,
      'OpenCode Go loading covers in-flight fetch and fetch error retry state',
    );
    assert(
      isLoading('ollama', { ollamaChecking: true }) === true &&
        isLoading('ollama', { backendChecking: true }) === false,
      'Ollama uses its own checking flag only',
    );
    const waterfallLoading = isLoading('waterfall', { backendChecking: true });
    assert(
      resolve({
        provider: 'waterfall',
        selectedModel: 'live-only-new-model',
        models,
        loading: waterfallLoading,
      }) === null,
      'live-only waterfall model is not switched away while backend load is in flight',
    );
    const afterLoading = isLoading('waterfall', { backendChecking: false });
    assert(
      resolve({
        provider: 'waterfall',
        selectedModel: 'live-only-new-model',
        models,
        loading: afterLoading,
      })?.fellBack === true,
      'stale model falls back only after backend loading completes',
    );
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
