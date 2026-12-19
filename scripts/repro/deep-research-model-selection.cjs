const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createServer } = require('vite');

const repoRoot = path.resolve(__dirname, '..', '..');

function assert(condition, message) {
  if (!condition) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`PASS: ${message}`);
  }
}

function installDom() {
  const jsdomPath = path.join(repoRoot, 'api', 'bricks-api', 'node_modules', 'jsdom');
  const { JSDOM } = require(jsdomPath);
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost/',
  });
  const { window } = dom;
  global.window = window;
  global.document = window.document;
  global.navigator = window.navigator;
  global.HTMLElement = window.HTMLElement;
  global.Element = window.Element;
  global.Node = window.Node;
  global.NodeFilter = window.NodeFilter;
  global.DocumentFragment = window.DocumentFragment;
  global.SVGElement = window.SVGElement;
  global.HTMLInputElement = window.HTMLInputElement;
  global.HTMLTextAreaElement = window.HTMLTextAreaElement;
  global.HTMLButtonElement = window.HTMLButtonElement;
  global.Event = window.Event;
  global.CustomEvent = window.CustomEvent;
  global.MouseEvent = window.MouseEvent;
  global.KeyboardEvent = window.KeyboardEvent;
  global.PointerEvent = window.PointerEvent || window.MouseEvent;
  global.localStorage = window.localStorage;
  global.sessionStorage = window.sessionStorage;
  global.getComputedStyle = window.getComputedStyle.bind(window);
  global.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  global.cancelAnimationFrame = (id) => clearTimeout(id);
  global.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  global.MutationObserver = window.MutationObserver;
  global.DOMRect = window.DOMRect;
  global.matchMedia = window.matchMedia || (() => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
  }));
  if (!window.HTMLElement.prototype.hasPointerCapture) {
    window.HTMLElement.prototype.hasPointerCapture = () => false;
  }
  if (!window.HTMLElement.prototype.setPointerCapture) {
    window.HTMLElement.prototype.setPointerCapture = () => {};
  }
  if (!window.HTMLElement.prototype.releasePointerCapture) {
    window.HTMLElement.prototype.releasePointerCapture = () => {};
  }
  if (!window.HTMLElement.prototype.scrollIntoView) {
    window.HTMLElement.prototype.scrollIntoView = () => {};
  }
  return dom;
}

async function main() {
  const dom = installDom();
  const React = require('react');
  const { createRoot } = require('react-dom/client');
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const act = React.act || require('react-dom/test-utils').act;

  let goModelsResponse = null;
  let resolveGoModels = null;
  let backendModelsData = [];
  let searchProvidersData = [];
  let searchProviderFetches = 0;
  let providerModelsMode = 'error';
  let providerModelsFetches = 0;
  const goRequests = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/api/ai/providers/status')) {
      return new Response(JSON.stringify({
        providers: {
          openai: { configured: true, envVar: 'OPENAI_API_KEY' },
          gemini: { configured: false, envVar: 'GOOGLE_AI_STUDIO_API_KEY' },
          groq: { configured: false, envVar: 'GROQ_API_KEY' },
          anthropic: { configured: false, envVar: 'ANTHROPIC_API_KEY' },
          ollama: { configured: true, envVar: 'OLLAMA_BASE_URL' },
          waterfall: { configured: true, envVar: null },
        },
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const providerModelsMatch = /\/api\/ai\/providers\/([^/]+)\/models/.exec(url);
    if (providerModelsMatch) {
      providerModelsFetches++;
      if (providerModelsMode === 'error') {
        return new Response(JSON.stringify({
          error: { message: 'OPENAI_API_KEY is not set in api/bricks-api/.env.local' },
        }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({
        data: [{ id: 'gpt-6.3-astra' }, { id: 'gpt-6-luna' }],
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/api/ai/v1/models')) {
      return new Response(JSON.stringify({ data: backendModelsData }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/api/ai/opencode-go/v1/models')) {
      goRequests.push(url);
      return new Promise((resolve) => {
        resolveGoModels = () => resolve(new Response(JSON.stringify(goModelsResponse), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }));
      });
    }
    if (url.includes('/api/ai/opencode-go/v1/status')) {
      return new Response(JSON.stringify({ configured: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/api/deep-research/providers')) {
      searchProviderFetches++;
      return new Response(JSON.stringify(searchProvidersData), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/api/ollama')) {
      return new Response(JSON.stringify({ connected: false, models: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('{}', { status: 404 });
  };

  const server = await createServer({
    server: { middlewareMode: true },
    logLevel: 'error',
  });
  try {
    const { useAgentStore } = await server.ssrLoadModule('/src/stores/editor/useAgentStore.ts');
    const { AgentModeEditor } = await server.ssrLoadModule('/src/components/FormulaEditor/modes/AgentModeEditor.tsx');
    const { FormulaEditor } = await server.ssrLoadModule('/src/components/FormulaEditor.tsx');
    const { useDataStore } = await server.ssrLoadModule('/src/stores/useDataStore.ts');
    const { useEmailFinderStore } = await server.ssrLoadModule('/src/stores/editor/useEmailFinderStore.ts');
    const { encodeAgentFormula } = await server.ssrLoadModule('/src/lib/agents/agentFormula.ts');
    const { encodeEmailFinderFormula } = await server.ssrLoadModule(
      '/src/lib/agents/emailFinderFormula.ts',
    );
    const { useToast } = await server.ssrLoadModule('/src/hooks/use-toast.ts');
    const { useOpenCodeGoModels } = await server.ssrLoadModule('/src/hooks/useOpenCodeGoModels.ts');
    const { useProviderModels } = await server.ssrLoadModule('/src/hooks/useProviderModels.ts');
    const { useSearchProviders } = await server.ssrLoadModule('/src/hooks/useSearchProviders.ts');
    const { SearchProviderSelector } = await server.ssrLoadModule(
      '/src/components/deepResearch/SearchProviderSelector.tsx',
    );
    const { useDeepResearchStore } = await server.ssrLoadModule(
      '/src/stores/useDeepResearchStore.ts',
    );
    const { useStaleModelFallback } = await server.ssrLoadModule('/src/hooks/useStaleModelFallback.ts');
    const { isModelListLoading } = await server.ssrLoadModule('/src/lib/providers/modelFallback.ts');

    let latestToasts = [];
    function ToastProbe() {
      const { toasts } = useToast();
      latestToasts = toasts;
      return React.createElement('div', { 'data-toasts': toasts.length });
    }

    const container = document.getElementById('root');
    const root = createRoot(container);

    // B1: stale OpenAI selection must use the shared preferred default (gpt-6-luna),
    // not an editor-level effect overriding it with the first model.
    useAgentStore.setState({
      agentProvider: 'openai',
      agentModel: 'gpt-removed',
    });
    await act(async () => {
      root.render(
        React.createElement(
          React.Fragment,
          null,
          React.createElement(ToastProbe),
          React.createElement(AgentModeEditor),
        ),
      );
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const selectedAfterStale = useAgentStore.getState().agentModel;
    assert(
      selectedAfterStale === 'gpt-6-luna',
      `stale OpenAI editor selection must match preferred default gpt-6-luna, got ${selectedAfterStale}`,
    );
    assert(
      latestToasts.some((toast) => String(toast.description || '').includes('gpt-6-luna')),
      `stale OpenAI fallback toast must name gpt-6-luna, got ${JSON.stringify(latestToasts.map((t) => t.description))}`,
    );

    // Provider-models live loads: a failed live fetch returns static fallback
    // models + error, and is NOT cached as loaded so a remount retries.
    let liveProviderState = null;
    function ProviderModelsProbe() {
      const live = useProviderModels('openai');
      liveProviderState = live;
      return React.createElement('div', {
        'data-error': live.error || '',
        'data-models': live.models.map((m) => m.id).join(','),
      });
    }
    providerModelsMode = 'error';
    providerModelsFetches = 0;
    let providerModelsRoot = createRoot(document.createElement('div'));
    await act(async () => {
      providerModelsRoot.render(React.createElement(ProviderModelsProbe));
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    assert(
      providerModelsFetches === 1,
      `useProviderModels must issue a provider-models request, got ${providerModelsFetches}`,
    );
    assert(
      liveProviderState?.error?.includes('OPENAI_API_KEY is not set'),
      `failed live load must surface backend error, got ${JSON.stringify(liveProviderState?.error)}`,
    );
    assert(
      liveProviderState?.loading === false &&
        liveProviderState?.models?.some((model) => model.id === 'gpt-6-luna'),
      `failed live load must return static fallback models, got ${JSON.stringify(liveProviderState?.models?.map((m) => m.id))}`,
    );
    await act(async () => {
      providerModelsRoot.unmount();
    });
    providerModelsMode = 'ok';
    providerModelsRoot = createRoot(document.createElement('div'));
    await act(async () => {
      providerModelsRoot.render(React.createElement(ProviderModelsProbe));
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    assert(
      providerModelsFetches === 2,
      `failed live load must not persist as loaded; remount must retry, got ${providerModelsFetches} fetch(es)`,
    );
    assert(
      liveProviderState?.error === null &&
        liveProviderState?.models?.some((model) => model.id === 'gpt-6.3-astra'),
      `retried provider-models load must surface live models, got ${JSON.stringify({
        error: liveProviderState?.error,
        models: liveProviderState?.models?.map((m) => m.id),
      })}`,
    );
    await act(async () => {
      providerModelsRoot.unmount();
    });

    // B2: enabling OpenCode Go during a provider switch must report loading=true
    // before its refresh effect runs, so stale static models cannot trigger an
    // early fallback/toast before the live model list resolves.
    let modelHistory = [];
    let latestLoading = null;
    let latestModels = null;
    let latestGoRefresh = null;
    let goRenderHistory = [];
    function ProviderSwitchProbe({ enabled, preferredDefault }) {
      const [model, setModel] = React.useState('gpt-6-luna');
      const go = useOpenCodeGoModels(enabled);
      latestLoading = go.loading;
      latestModels = go.models;
      latestGoRefresh = go.refresh;
      goRenderHistory.push({
        enabled,
        loading: go.loading,
        models: go.models.map((entry) => entry.id),
      });
      const provider = enabled ? 'opencode-go' : 'openai';
      const models = enabled
        ? go.models
        : [{ id: 'gpt-6-luna', name: 'GPT-6 Luna', supportsThinking: false, cost: '' }];
      useStaleModelFallback({
        provider,
        selectedModel: model,
        models,
        loading: enabled
          ? isModelListLoading('opencode-go', {
              goLoading: go.loading,
              goError: Boolean(go.error),
            })
          : false,
        preferredDefault,
        onModelChange: (next) => {
          modelHistory.push(next);
          setModel(next);
        },
      });
      return React.createElement('div', { 'data-model': model, 'data-loading': String(go.loading) });
    }

    modelHistory = [];
    latestLoading = null;
    latestModels = null;
    goRenderHistory = [];
    goModelsResponse = [
      { id: 'live-model-b' },
      { id: 'opencode-go/deepseek-v4.1-flash' },
    ];
    const switchRoot = createRoot(document.createElement('div'));
    await act(async () => {
      switchRoot.render(
        React.createElement(ProviderSwitchProbe, {
          enabled: false,
          preferredDefault: 'opencode-go/deepseek-v4.1-flash',
        }),
      );
      await Promise.resolve();
    });
    assert(latestLoading === false, 'disabled OpenCode Go hook reports loading=false');
    assert(goRequests.length === 0, 'disabled OpenCode Go hook must not fetch live models');

    await act(async () => {
      // Same component instance switches provider to opencode-go.
      switchRoot.render(
        React.createElement(ProviderSwitchProbe, {
          enabled: true,
          preferredDefault: 'opencode-go/deepseek-v4.1-flash',
        }),
      );
      await Promise.resolve();
    });
    // During the provider-switch render the hook must already report
    // loading=true before its refresh effect runs; otherwise stale static
    // models can trigger an early fallback/toast.
    const earlyEnabledRender = goRenderHistory.find((entry) => entry.enabled);
    assert(
      earlyEnabledRender?.loading === true,
      'enabling OpenCode Go must report loading=true on the first enabled render',
    );
    assert(
      modelHistory.length === 0,
      `no fallback may run while OpenCode Go live models are loading, got ${JSON.stringify(modelHistory)}`,
    );

    await act(async () => {
      if (resolveGoModels) resolveGoModels();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    assert(
      latestLoading === false,
      'OpenCode Go hook reports loading=false after live models resolve',
    );
    assert(
      latestModels.length === 2 && latestModels[0].id === 'opencode-go/live-model-b',
      `live OpenCode Go models must replace static list, got ${JSON.stringify(latestModels)}`,
    );
    assert(
      modelHistory.length === 1 &&
        modelHistory[0] === 'opencode-go/deepseek-v4.1-flash',
      `stale OpenCode Go model must fall back to preferred live default after load, got ${JSON.stringify(modelHistory)}`,
    );
    assert(
      latestToasts.some((toast) =>
        String(toast.description || '').includes('opencode-go/deepseek-v4.1-flash'),
      ),
      'post-load fallback toast must name the preferred live fallback model',
    );

    // Explicit hook refresh must bypass a successful loaded cache and refetch.
    goModelsResponse = [{ id: 'live-model-refreshed' }];
    let goRefreshPromise;
    await act(async () => {
      goRefreshPromise = latestGoRefresh();
      await Promise.resolve();
    });
    await act(async () => {
      if (resolveGoModels) resolveGoModels();
      await goRefreshPromise;
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    assert(goRequests.length === 2, 'OpenCode Go hook refresh must issue a new fetch after success');
    assert(
      latestModels.some((model) => model.id === 'opencode-go/live-model-refreshed'),
      `OpenCode Go hook refresh must replace models with refetched data, got ${JSON.stringify(latestModels.map((m) => m.id))}`,
    );

    let latestSearchProviders = [];
    let latestSearchRefresh = null;
    function SearchProvidersProbe() {
      const search = useSearchProviders();
      latestSearchProviders = search.providers;
      latestSearchRefresh = search.refresh;
      return React.createElement('div', { 'data-search-providers': search.providers.length });
    }
    searchProvidersData = [
      {
        id: 'exa',
        label: 'Exa',
        configured: false,
        levels: [{ id: 'medium', label: 'Medium', priceLabel: '$', timeLabel: '1m' }],
      },
    ];
    const searchRoot = createRoot(document.createElement('div'));
    await act(async () => {
      searchRoot.render(React.createElement(SearchProvidersProbe));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    searchProvidersData = [
      {
        id: 'exa',
        label: 'Exa refreshed',
        configured: true,
        levels: [{ id: 'medium', label: 'Medium', priceLabel: '$', timeLabel: '1m' }],
      },
    ];
    const searchFetchesBeforeRefresh = searchProviderFetches;
    await act(async () => {
      await latestSearchRefresh();
    });
    assert(
      searchProviderFetches === searchFetchesBeforeRefresh + 1 &&
        latestSearchProviders[0]?.label === 'Exa refreshed',
      `useSearchProviders refresh must refetch after success, got ${JSON.stringify(latestSearchProviders)}`,
    );

    // The selector must expose a refresh control even when the provider list
    // loaded successfully (not only on error), and clicking it must force refetch.
    useDeepResearchStore.setState({ searchProvider: 'exa', providerLevel: {} });
    const selectorContainer = document.createElement('div');
    document.body.appendChild(selectorContainer);
    const selectorRoot = createRoot(selectorContainer);
    await act(async () => {
      selectorRoot.render(React.createElement(SearchProviderSelector));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const refreshButton = selectorContainer.querySelector(
      'button[title="Refresh search providers"]',
    );
    assert(
      Boolean(refreshButton),
      'SearchProviderSelector must render a refresh control when loaded',
    );
    searchProvidersData = [
      {
        id: 'exa',
        label: 'Exa ui-refreshed',
        configured: true,
        levels: [{ id: 'medium', label: 'Medium', priceLabel: '$', timeLabel: '1m' }],
      },
    ];
    const selectorFetchesBefore = searchProviderFetches;
    await act(async () => {
      refreshButton.click();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    assert(
      searchProviderFetches === selectorFetchesBefore + 1 &&
        selectorContainer.textContent.includes('Exa ui-refreshed'),
      `SearchProviderSelector refresh must force refetch and update UI, got ${selectorContainer.textContent}`,
    );

    await act(async () => {
      root.unmount();
      switchRoot.unmount();
      searchRoot.unmount();
      selectorRoot.unmount();
    });
    selectorContainer.remove();

    // FormulaEditor is always mounted and wraps mode editors. Its parent
    // effects must not race child ModelSelector fallback or reset live models.
    const header = 'Company Name';
    const dataStore = useDataStore;
    function setActiveFormula(column, formula) {
      dataStore.setState({
        headers: [header],
        rows: [{ [header]: 'Acme' }],
        formulas: { [column]: formula },
        activeColumn: column,
      });
    }
    const wrapperRoot = createRoot(container);
    const openStable = () => {};
    const staleAgentFormula = encodeAgentFormula({
      provider: 'openai',
      model: 'gpt-wrapper-removed',
      maxSteps: 10,
      temperature: 0.7,
      thinkingMode: false,
      instruction: 'Find the CEO of {Company Name}',
    });
    setActiveFormula('AgentColumn', staleAgentFormula);
    await act(async () => {
      wrapperRoot.render(
        React.createElement(
          React.Fragment,
          null,
          React.createElement(ToastProbe),
          React.createElement(FormulaEditor, { open: true, onOpenChange: openStable }),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    const wrapperAgentModel = useAgentStore.getState().agentModel;
    assert(
      wrapperAgentModel === 'gpt-6-luna',
      `FormulaEditor stale OpenAI agent selection must land on preferred default gpt-6-luna, got ${wrapperAgentModel}`,
    );
    assert(
      latestToasts.some(
        (toast) =>
          String(toast.description || '').includes('gpt-wrapper-removed') &&
          String(toast.description || '').includes('gpt-6-luna'),
      ),
      `FormulaEditor stale agent toast must match the selected preferred default, got ${JSON.stringify(latestToasts.map((t) => t.description))}`,
    );

    const staleEmailFormula = encodeEmailFinderFormula({
      provider: 'openai',
      model: 'gpt-email-removed',
      maxSteps: 15,
      temperature: 0.3,
      context: '{Company Name}',
    });
    await act(async () => {
      setActiveFormula('EmailColumn', staleEmailFormula);
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    const wrapperEmailModel = useEmailFinderStore.getState().emailModel;
    assert(
      wrapperEmailModel === 'gpt-6-luna',
      `FormulaEditor stale OpenAI email selection must land on preferred default gpt-6-luna, got ${wrapperEmailModel}`,
    );
    assert(
      latestToasts.some(
        (toast) =>
          String(toast.description || '').includes('gpt-email-removed') &&
          String(toast.description || '').includes('gpt-6-luna'),
      ),
      `FormulaEditor stale email toast must match the selected preferred default, got ${JSON.stringify(latestToasts.map((t) => t.description))}`,
    );

    // Live OpenCode Go model selected in Agent mode must not be reset to the
    // static provider list by FormulaEditor.
    const liveGoFormula = encodeAgentFormula({
      provider: 'opencode-go',
      model: 'opencode-go/live-model-refreshed',
      maxSteps: 10,
      temperature: 0.7,
      thinkingMode: false,
      instruction: 'Find the CEO of {Company Name}',
    });
    await act(async () => {
      setActiveFormula('GoColumn', liveGoFormula);
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    assert(
      useAgentStore.getState().agentModel === 'opencode-go/live-model-refreshed',
      `FormulaEditor must not reset a live OpenCode Go agent model, got ${useAgentStore.getState().agentModel}`,
    );

    // Live backend waterfall model selected in Email Finder mode must not be
    // reset to static waterfall models by FormulaEditor.
    backendModelsData = [
      {
        id: 'live-waterfall-model',
        object: 'model',
        created: 1,
        owned_by: 'test',
        x_providers: ['openrouter'],
        x_available: true,
      },
    ];
    const liveWaterfallFormula = encodeEmailFinderFormula({
      provider: 'waterfall',
      model: 'live-waterfall-model',
      maxSteps: 15,
      temperature: 0.3,
      context: '{Company Name}',
    });
    await act(async () => {
      setActiveFormula('WaterfallColumn', liveWaterfallFormula);
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    assert(
      useEmailFinderStore.getState().emailModel === 'live-waterfall-model',
      `FormulaEditor must not reset a live backend waterfall email model, got ${useEmailFinderStore.getState().emailModel}`,
    );

    await act(async () => {
      wrapperRoot.unmount();
    });
  } finally {
    globalThis.fetch = realFetch;
    await server.close();
    dom.window.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
