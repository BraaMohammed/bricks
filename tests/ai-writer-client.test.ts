/**
 * AI Writer Agent client helper tests: legacy formula decoding/clamping,
 * preferred model defaults, shared model capability heuristics, preview tag
 * semantics, the runAIAgents fetch wrapper, and provider-status retry/cache
 * helpers.
 *
 * Run with: node api/bricks-api/node_modules/tsx/dist/cli.mjs tests/ai-writer-client.test.ts
 */

import assert from 'node:assert/strict';
import {
  decodeAIAgentsFormula,
  normalizeAgentMaxIterations,
  resolveRowTagsPreview,
  runAIAgents,
  type AgentConfig,
} from '../src/lib/aiAgents';
import {
  createProviderStatusLoader,
  fetchProviderStatus,
  normalizeProviderStatusPayload,
  type ProviderStatusCache,
} from '../src/hooks/useProviderStatus';
import {
  detectThinkingSupport,
  usesMaxCompletionTokensField,
} from '../src/lib/providers/modelCapabilities';
import {
  detectThinkingSupport as detectThinkingSupportFromProviders,
  usesMaxCompletionTokensField as usesMaxCompletionTokensFieldFromProviders,
} from '../src/lib/providers/aiProviders';
import {
  getPreferredDefaultModel,
  isLiveProvider,
  resolveDefaultModel,
  resolveProviderModelOptions,
  usesBackendLiveModels,
} from '../src/hooks/useProviderModels';
import {
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GROQ_MODEL,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OPENCODE_GO_MODEL,
  getProviderModels,
} from '../src/lib/constants/aiModels';
import {
  buildLiveModels,
  extractModelIds,
} from '../src/lib/providers/providerModelsCache';
import { generateAIAgentsFormulaCode } from '../src/lib/generators/formulaGenerators';

function testDecodeCurrentFormulaAndClamp(): void {
  const formula = generateAIAgentsFormulaCode({
    creatorProvider: 'openai',
    roleplayProvider: 'anthropic',
    messageCreatorModel: 'gpt-6-luna',
    leadRoleplayModel: 'claude-sonnet-5-5',
    messageCreatorInstructions: 'Write to {First Name}',
    leadRoleplayInstructions: 'Review as {Job Title}',
    maxIterations: 50,
    roleplayEnabled: true,
    roleplayPromptEnabled: true,
  });
  assert.ok(!formula.includes('Thinking'), 'new formulas must not emit removed writing thinking flags');

  const decoded = decodeAIAgentsFormula(formula);
  assert.ok(decoded, 'current JSON formula must decode');
  assert.equal(decoded.creatorProvider, 'openai');
  assert.equal(decoded.roleplayProvider, 'anthropic');
  assert.equal(decoded.messageCreatorModel, 'gpt-6-luna');
  assert.equal(decoded.leadRoleplayModel, 'claude-sonnet-5-5');
  assert.ok(!('messageCreatorThinking' in decoded), 'thinking flag must not be decoded');
  assert.ok(!('leadRoleplayThinking' in decoded), 'roleplay thinking flag must not be decoded');
  assert.equal(decoded.messageCreatorInstructions, 'Write to {First Name}');
  assert.equal(decoded.leadRoleplayInstructions, 'Review as {Job Title}');
  assert.equal(decoded.maxIterations, 10, 'decoded maxIterations must clamp 50 -> 10');
  assert.equal(decoded.roleplayEnabled, true);
  assert.equal(decoded.roleplayPromptEnabled, true);

  const valid = decodeAIAgentsFormula(
    generateAIAgentsFormulaCode({
      creatorProvider: 'openai',
      roleplayProvider: 'openai',
      messageCreatorModel: 'gpt-6-luna',
      leadRoleplayModel: 'gpt-6-luna',
      messageCreatorInstructions: 'Write',
      leadRoleplayInstructions: '',
      maxIterations: 3,
      roleplayEnabled: true,
      roleplayPromptEnabled: false,
    }),
  );
  assert.equal(valid?.maxIterations, 3, 'valid maxIterations within 1..10 is preserved');
  assert.equal(valid?.roleplayPromptEnabled, false);
}

function testDecodeLegacySingleQuotedFormula(): void {
  const legacyFormula = `// AI Copy Agents Formula
const { runAIAgents } = await import('/src/lib/aiAgents');
const config = {
  creatorProvider: 'openai',
  roleplayProvider: 'ollama',
  messageCreatorModel: 'gpt-4o-mini',
  leadRoleplayModel: 'llama3:8b',
  messageCreatorThinking: true,
  leadRoleplayThinking: false,
  messageCreatorInstructions: 'Write to {First Name}',
  leadRoleplayInstructions: 'Review as {Job Title}',
  maxIterations: 50,
  roleplayEnabled: false,
  roleplayPromptEnabled: true,
};
return await runAIAgents(config, row);`;

  const decoded = decodeAIAgentsFormula(legacyFormula);
  assert.ok(decoded, 'legacy single-quoted formula must decode');
  assert.equal(decoded.creatorProvider, 'openai');
  assert.equal(decoded.roleplayProvider, 'ollama');
  assert.equal(decoded.messageCreatorModel, 'gpt-4o-mini');
  assert.equal(decoded.leadRoleplayModel, 'llama3:8b');
  assert.ok(
    !('messageCreatorThinking' in decoded) && !('leadRoleplayThinking' in decoded),
    'legacy thinking fields must be ignored without failing decode',
  );
  assert.equal(decoded.messageCreatorInstructions, 'Write to {First Name}');
  assert.equal(decoded.leadRoleplayInstructions, 'Review as {Job Title}');
  assert.equal(decoded.maxIterations, 10, 'legacy maxIterations must clamp 50 -> 10');
  assert.equal(decoded.roleplayEnabled, false, 'legacy roleplayEnabled false must be preserved');
  assert.equal(decoded.roleplayPromptEnabled, true);

  const inline = decodeAIAgentsFormula(`return runAIAgents({
    creatorProvider: 'gemini',
    messageCreatorModel: 'gemini-3.5-flash-lite',
    messageCreatorInstructions: 'Hi'
  }, row);`);
  assert.ok(inline, 'inline legacy runAIAgents config must decode');
  assert.equal(inline.creatorProvider, 'gemini');
  assert.equal(inline.roleplayProvider, 'openai');
  assert.equal(inline.maxIterations, 5, 'missing maxIterations must fall back to 5');
  assert.equal(inline.roleplayEnabled, undefined);
  assert.equal(inline.roleplayPromptEnabled, undefined);
}

function testDecodeClampValidation(): void {
  const cases: Array<[string, number]> = [
    ['maxIterations: 0', 5],
    ['maxIterations: -3', 5],
    ['maxIterations: 2.5', 5],
    ["maxIterations: '7'", 5],
    ['maxIterations: null', 5],
    ['maxIterations: 1', 1],
    ['maxIterations: 10', 10],
    ['maxIterations: 11', 10],
    ['maxIterations: 999', 10],
  ];
  for (const [field, expected] of cases) {
    const decoded = decodeAIAgentsFormula(
      `const config = { creatorProvider: 'openai', messageCreatorInstructions: 'Hi', ${field} };\nreturn await runAIAgents(config, row);`,
    );
    assert.ok(decoded, `formula with ${field} should decode`);
    assert.equal(decoded.maxIterations, expected, `${field} -> ${expected}`);
  }

  const missing = decodeAIAgentsFormula(
    `const config = { creatorProvider: 'openai', messageCreatorInstructions: 'Hi' };\nreturn await runAIAgents(config, row);`,
  );
  assert.equal(missing?.maxIterations, 5);
  assert.equal(normalizeAgentMaxIterations(50), 10);
  assert.equal(normalizeAgentMaxIterations(0), 5);
  assert.equal(normalizeAgentMaxIterations(-1), 5);
  assert.equal(normalizeAgentMaxIterations(undefined), 5);
  assert.equal(normalizeAgentMaxIterations(4), 4);
  assert.equal(decodeAIAgentsFormula('const x = 1;'), null);
}

function testPreferredDefaults(): void {
  assert.equal(getPreferredDefaultModel('openai'), DEFAULT_OPENAI_MODEL);
  assert.equal(getPreferredDefaultModel('gemini'), DEFAULT_GEMINI_MODEL);
  assert.equal(getPreferredDefaultModel('groq'), DEFAULT_GROQ_MODEL);
  assert.equal(getPreferredDefaultModel('anthropic'), DEFAULT_ANTHROPIC_MODEL);
  assert.equal(getPreferredDefaultModel('opencode-go'), DEFAULT_OPENCODE_GO_MODEL);
  assert.equal(getPreferredDefaultModel('custom:foo'), undefined);
  assert.equal(getPreferredDefaultModel('ollama'), undefined);
  assert.equal(DEFAULT_GEMINI_MODEL, 'gemini-3.5-flash-lite');
  assert.equal(DEFAULT_GROQ_MODEL, 'openai/gpt-oss-120b');
  assert.equal(DEFAULT_OPENAI_MODEL, 'gpt-6-luna');

  assert.equal(
    resolveDefaultModel('gemini', getProviderModels('gemini')),
    'gemini-3.5-flash-lite',
  );
  assert.equal(
    resolveDefaultModel('groq', getProviderModels('groq')),
    'openai/gpt-oss-120b',
  );
  assert.equal(
    resolveDefaultModel('anthropic', getProviderModels('anthropic')),
    'claude-sonnet-5-5',
  );
  assert.equal(
    resolveDefaultModel('openai', getProviderModels('openai')),
    'gpt-6-luna',
  );
  assert.equal(
    resolveDefaultModel('gemini', [
      { id: 'gemini-live-only', name: 'Live', supportsThinking: false, cost: '' },
    ]),
    'gemini-live-only',
    'when preferred default is absent, the first available model is used',
  );
  assert.equal(
    resolveDefaultModel('ollama', []),
    '',
    'switching with an empty Ollama list must not invent a model',
  );
  assert.equal(isLiveProvider('openai'), true);
  assert.equal(isLiveProvider('ollama'), true);
  assert.equal(isLiveProvider('waterfall'), false);
}

function testCanonicalProviderModels(): void {
  assert.deepEqual(
    getProviderModels('openai').map((model) => model.id),
    ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna'],
  );
  assert.ok(getProviderModels('opencode-go').every((model) => model.id.startsWith('opencode-go/')));
  assert.ok(getProviderModels('anthropic').some((model) => model.id === 'claude-sonnet-5-5'));
  assert.ok(getProviderModels('gemini').some((model) => model.id === 'gemini-3.5-flash-lite'));
  assert.ok(getProviderModels('groq').some((model) => model.id === 'openai/gpt-oss-120b'));

  const ollama = getProviderModels('ollama', ['deepseek-r1:8b', 'llama3:8b']);
  assert.deepEqual(
    ollama.map((model) => ({ id: model.id, name: model.name, cost: model.cost, supportsThinking: model.supportsThinking })),
    [
      { id: 'deepseek-r1:8b', name: 'deepseek-r1:8b', cost: 'Free (Local)', supportsThinking: true },
      { id: 'llama3:8b', name: 'llama3:8b', cost: 'Free (Local)', supportsThinking: false },
    ],
  );

  const staticWaterfall = getProviderModels('waterfall');
  assert.ok(staticWaterfall.some((model) => model.id === 'deepseek-v4.1-flash'));
  const dynamicWaterfall = [
    { id: 'live-waterfall-model', name: 'Live Waterfall', supportsThinking: false, cost: 'Free' },
  ];
  assert.equal(
    getProviderModels('waterfall', [], dynamicWaterfall),
    dynamicWaterfall,
    'non-empty dynamic waterfall list must replace the static catalog',
  );
  assert.deepEqual(getProviderModels('custom:local', ['llama3:8b']), []);
}

function testProviderModelSourcePolicy(): void {
  assert.equal(usesBackendLiveModels('openai', 'backend'), true);
  assert.equal(usesBackendLiveModels('ollama', 'backend'), true);
  assert.equal(usesBackendLiveModels('anthropic', 'backend'), true);
  assert.equal(usesBackendLiveModels('waterfall', 'backend'), false);
  assert.equal(usesBackendLiveModels('opencode-go', 'backend'), false);
  assert.equal(usesBackendLiveModels('custom:local', 'backend'), false);
  assert.equal(usesBackendLiveModels('openai', 'browser'), false);
  assert.equal(usesBackendLiveModels('ollama', 'browser'), false);

  const noopRefresh = async (): Promise<void> => {};
  const liveModels = [
    { id: 'live-openai', name: 'Live OpenAI', supportsThinking: false, cost: 'Live' },
  ];
  const liveState = {
    models: liveModels,
    loading: false,
    error: null,
    refresh: noopRefresh,
  };
  const goModels = [
    { id: 'opencode-go/live', name: 'Live Go', supportsThinking: false, cost: 'Go plan' },
  ];
  const goState = {
    models: goModels,
    loading: false,
    error: null,
    refresh: noopRefresh,
  };

  const browserOpenAi = resolveProviderModelOptions({
    provider: 'openai',
    modelSource: 'browser',
    live: { ...liveState, loading: true, error: 'ignored' },
    openCodeGo: goState,
  });
  assert.ok(browserOpenAi.models.some((model) => model.id === 'gpt-6.3-astra'));
  assert.equal(browserOpenAi.error, null);
  assert.equal(browserOpenAi.loading, false);
  assert.equal(browserOpenAi.staleFallbackBlocked, false);

  const backendOpenAi = resolveProviderModelOptions({
    provider: 'openai',
    modelSource: 'backend',
    live: { ...liveState, loading: true, error: 'backend down' },
    openCodeGo: goState,
  });
  assert.equal(backendOpenAi.models, liveModels);
  assert.equal(backendOpenAi.loading, true);
  assert.equal(backendOpenAi.error, 'backend down');
  assert.equal(backendOpenAi.refresh, noopRefresh);
  assert.equal(backendOpenAi.staleFallbackBlocked, true);

  const backendOllama = resolveProviderModelOptions({
    provider: 'ollama',
    modelSource: 'backend',
    ollamaModels: ['llama3:8b'],
    live: liveState,
    openCodeGo: goState,
  });
  assert.equal(backendOllama.models, liveModels, 'backend Ollama must use live backend models');
  assert.equal(backendOllama.staleFallbackBlocked, false);

  const browserOllama = resolveProviderModelOptions({
    provider: 'ollama',
    modelSource: 'browser',
    ollamaModels: ['deepseek-r1:8b', 'llama3:8b'],
    ollamaChecking: true,
    live: { ...liveState, loading: true },
    openCodeGo: goState,
  });
  assert.deepEqual(
    browserOllama.models.map((model) => [model.id, model.supportsThinking]),
    [['deepseek-r1:8b', true], ['llama3:8b', false]],
  );
  assert.equal(browserOllama.loading, true);
  assert.equal(browserOllama.staleFallbackBlocked, true);

  const dynamicWaterfall = [
    { id: 'live-waterfall-model', name: 'Live Waterfall', supportsThinking: false, cost: 'Free' },
  ];
  const browserWaterfall = resolveProviderModelOptions({
    provider: 'waterfall',
    modelSource: 'browser',
    backendModels: dynamicWaterfall,
    backendChecking: true,
    live: liveState,
    openCodeGo: goState,
  });
  assert.equal(browserWaterfall.models, dynamicWaterfall);
  assert.equal(browserWaterfall.loading, true);
  assert.equal(browserWaterfall.staleFallbackBlocked, true);

  const backendWaterfall = resolveProviderModelOptions({
    provider: 'waterfall',
    modelSource: 'backend',
    backendModels: dynamicWaterfall,
    backendChecking: false,
    live: { ...liveState, error: 'ignored' },
    openCodeGo: goState,
  });
  assert.equal(backendWaterfall.models, dynamicWaterfall);
  assert.equal(backendWaterfall.error, null);
  assert.equal(backendWaterfall.staleFallbackBlocked, false);

  const openCodeGo = resolveProviderModelOptions({
    provider: 'opencode-go',
    modelSource: 'browser',
    backendChecking: true,
    live: liveState,
    openCodeGo: { ...goState, error: 'Go offline' },
  });
  assert.equal(openCodeGo.models, goModels);
  assert.equal(openCodeGo.error, 'Go offline');
  assert.equal(openCodeGo.refresh, noopRefresh);
  assert.equal(openCodeGo.staleFallbackBlocked, true, 'OpenCode Go errors must keep stale fallback blocked');

  const staticOverride = [
    { id: 'static-override', name: 'Static Override', supportsThinking: false, cost: '' },
  ];
  const overridden = resolveProviderModelOptions({
    provider: 'openai',
    modelSource: 'browser',
    staticModels: staticOverride,
    live: liveState,
    openCodeGo: goState,
  });
  assert.equal(overridden.models, staticOverride);
  assert.equal(typeof overridden.refresh, 'function');

  const customProvider = resolveProviderModelOptions({
    provider: 'custom:local',
    modelSource: 'browser',
    ollamaModels: ['llama3:8b'],
    live: liveState,
    openCodeGo: goState,
  });
  assert.deepEqual(customProvider.models, []);
}

function testLiveModelHelpers(): void {
  assert.deepEqual(
    extractModelIds({
      data: ['plain-id', { id: ' object-id ' }, { id: 42 }, { missing: true }, '   ', null],
    }),
    ['plain-id', ' object-id '],
  );
  assert.deepEqual(extractModelIds({ data: 'not-an-array' }), []);
  assert.deepEqual(extractModelIds(null), []);

  const openAi = buildLiveModels('openai', ['gpt-6-luna', 'gpt-6-luna', 'gpt-7-preview']);
  assert.deepEqual(
    openAi.map((model) => ({ id: model.id, name: model.name, cost: model.cost })),
    [
      { id: 'gpt-6-luna', name: 'GPT-6 Luna (Fast & Cheap)', cost: '$0.10/$0.50 per 1M tokens' },
      { id: 'gpt-7-preview', name: 'Gpt 7 Preview', cost: 'Live' },
    ],
  );
  const ollama = buildLiveModels('ollama', ['deepseek-r1:8b']);
  assert.deepEqual(
    { id: ollama[0].id, name: ollama[0].name, cost: ollama[0].cost, supportsThinking: ollama[0].supportsThinking },
    { id: 'deepseek-r1:8b', name: 'deepseek-r1:8b', cost: 'Free (Local)', supportsThinking: true },
  );
}

function testModelCapabilities(): void {
  assert.equal(usesMaxCompletionTokensField('gpt-5.2'), true);
  assert.equal(usesMaxCompletionTokensField('gpt-6-luna'), true);
  assert.equal(usesMaxCompletionTokensField('opencode-go/gpt-6-luna'), true);
  assert.equal(usesMaxCompletionTokensField('o1'), true);
  assert.equal(usesMaxCompletionTokensField('o3-mini'), true);
  assert.equal(usesMaxCompletionTokensField('o4-mini'), true);
  assert.equal(usesMaxCompletionTokensField('gpt-4o-mini'), false);
  assert.equal(usesMaxCompletionTokensField('deepseek-v4-pro'), false);
  assert.equal(usesMaxCompletionTokensField('o0'), false);
  assert.equal(
    usesMaxCompletionTokensFieldFromProviders('gpt-6-luna'),
    true,
    'aiProviders must re-export the shared token-field helper',
  );

  const thinkingModels = [
    'deepseek-v4-pro',
    'deepseek-r1',
    'openai/gpt-oss-120b',
    'gpt-oss-20b',
    'some-reasoner',
    'qwq-32b',
    'r1',
    'claude-sonnet-5-5',
    'gpt-6-luna',
    'gpt-5.2',
    'o1-mini',
    'o3-mini',
    'model-thinking',
    'model-reasoning',
    'qwen3.8-max',
  ];
  for (const model of thinkingModels) {
    assert.equal(detectThinkingSupport(model), true, `${model} supports thinking`);
  }
  const nonThinkingModels = [
    'gpt-4o-mini',
    'llama-3.3-70b-versatile',
    'glm-5.2',
    'gemini-3.5-flash-lite',
    'o0',
    '',
  ];
  for (const model of nonThinkingModels) {
    assert.equal(detectThinkingSupport(model), false, `${model} is not thinking`);
  }
  assert.equal(
    detectThinkingSupportFromProviders('deepseek-v4-pro'),
    true,
    'aiProviders must re-export the shared thinking helper',
  );
}

function testPreviewTagResolution(): void {
  const row = {
    'First Name': 'Ada',
    Empty: '',
    Num: 0,
    Count: 42,
    Flag: false,
    On: true,
    Null: null,
    Undef: undefined,
    'Spaced ': 'value',
  };

  assert.equal(
    resolveRowTagsPreview(
      '{First Name}|{Missing}|{Empty}|{Num}|{Flag}|{On}|{Null}|{Undef}',
      row,
    ),
    'Ada|{Missing}||0|false|true||',
    'preview must match server semantics for 0/false/null/undefined/unknown tags',
  );
  assert.equal(
    resolveRowTagsPreview('{ Spaced }|{Spaced }', row),
    '{ Spaced }|value',
    'preview uses exact key lookup without trimming',
  );
  assert.equal(
    resolveRowTagsPreview('{First Name} {First Name}', row),
    'Ada Ada',
  );
  assert.equal(
    resolveRowTagsPreview('{toString} {constructor} {}', {}),
    '{toString} {constructor} {}',
    'unknown/own-property-unsafe tags stay literal',
  );
  assert.equal(
    resolveRowTagsPreview('{Name}', { Name: '{Company}', Company: 'Acme' }),
    '{Company}',
    'inserted values are never re-scanned in a single pass',
  );
  assert.equal(resolveRowTagsPreview('plain', null), 'plain');
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

interface MockBackendGlobals {
  storage: Map<string, string>;
  calls: Array<{ url: string; init?: RequestInit }>;
  setFetch: (handler: (url: string, init?: RequestInit) => Promise<Response>) => void;
  resetCalls: () => void;
}

async function withMockedBackendGlobals(
  fn: (mock: MockBackendGlobals) => Promise<void>,
): Promise<void> {
  const originalFetch = globalThis.fetch;
  const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'localStorage',
  );
  const originalConsoleLog = console.log;
  const originalConsoleError = console.error;
  const storage = new Map<string, string>();
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  let handler: (url: string, init?: RequestInit) => Promise<Response> = () =>
    Promise.reject(new Error('Unexpected fetch call'));

  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, String(value));
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
      clear: () => {
        storage.clear();
      },
    },
  });
  console.log = () => {};
  console.error = () => {};
  globalThis.fetch = async (input, init) => {
    const call = { url: String(input), init };
    calls.push(call);
    return handler(call.url, call.init);
  };

  try {
    await fn({
      storage,
      calls,
      setFetch: (next) => {
        handler = next;
      },
      resetCalls: () => {
        calls.length = 0;
      },
    });
  } finally {
    console.log = originalConsoleLog;
    console.error = originalConsoleError;
    globalThis.fetch = originalFetch;
    if (originalLocalStorageDescriptor) {
      Object.defineProperty(globalThis, 'localStorage', originalLocalStorageDescriptor);
    } else {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  }
}

async function testRunAIAgentsWrapper(): Promise<void> {
  await withMockedBackendGlobals(async ({ storage, calls, setFetch, resetCalls }) => {
    const config: AgentConfig = {
      creatorProvider: 'openai',
      roleplayProvider: 'anthropic',
      messageCreatorModel: 'gpt-6-luna',
      leadRoleplayModel: 'claude-sonnet-5-5',
      messageCreatorInstructions: 'Write to {First Name}',
      leadRoleplayInstructions: 'Review as a lead',
      maxIterations: 3,
      roleplayEnabled: true,
      roleplayPromptEnabled: false,
    };
    const row = { 'First Name': 'Ada', Verified: true, Score: 0 };

    storage.set('backend_api_url', 'http://backend.example:4100/');
    resetCalls();
    setFetch(async () => jsonResponse({ message: 'Hello Ada', approved: true, iterations: 2 }));
    const success = await runAIAgents(config, row);
    assert.equal(success, 'Hello Ada');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://backend.example:4100/api/ai/writer-agent/run');
    assert.equal(calls[0].init?.method, 'POST');
    assert.deepEqual(calls[0].init?.headers, { 'Content-Type': 'application/json' });
    assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { config, row });

    storage.clear();
    resetCalls();
    setFetch(async () => jsonResponse({ message: 'Default URL', approved: false, iterations: 1 }));
    assert.equal(await runAIAgents(config, row), 'Default URL');
    assert.equal(calls[0].url, 'http://127.0.0.1:3000/api/ai/writer-agent/run');

    setFetch(async () =>
      jsonResponse({ error: { message: '  Creator provider not configured  ' } }, 400),
    );
    assert.equal(
      await runAIAgents(config, row),
      'Error: Creator provider not configured',
    );

    setFetch(async () => jsonResponse({ error: 'Model not allowed' }, 403));
    assert.equal(await runAIAgents(config, row), 'Error: Model not allowed');

    setFetch(async () => jsonResponse({ message: 'Rate limited' }, 429));
    assert.equal(await runAIAgents(config, row), 'Error: Rate limited');

    setFetch(async () => ({
      ok: false,
      status: 502,
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON');
      },
      text: async () => '  Backend exploded  ',
    } as unknown as Response));
    assert.equal(await runAIAgents(config, row), 'Error: Backend exploded');

    setFetch(async () => ({
      ok: false,
      status: 503,
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON');
      },
      text: async () => '   ',
    } as unknown as Response));
    assert.equal(await runAIAgents(config, row), 'Error: Writer Agent request failed (503)');

    setFetch(async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON');
      },
      text: async () => '',
    } as unknown as Response));
    assert.equal(await runAIAgents(config, row), 'Error: Unexpected token < in JSON');

    setFetch(async () => jsonResponse({ message: '   ', approved: true, iterations: 1 }));
    assert.equal(await runAIAgents(config, row), 'Error: Writer Agent returned no message');

    setFetch(async () => {
      throw new TypeError('fetch failed');
    });
    assert.equal(await runAIAgents(config, row), 'Error: fetch failed');

    setFetch(() => Promise.reject('offline'));
    assert.equal(await runAIAgents(config, row), 'Error: Unknown error');
  });
}

// React hook rendering is not available in this plain Node/tsx test (no DOM).
// useProviderStatus's exported fetch/normalization/loader helpers cover its
// retry/cache behavior here; the hook wiring itself is not rendered here.
function testProviderStatusNormalization(): void {
  assert.deepEqual(normalizeProviderStatusPayload(null), {});
  assert.deepEqual(normalizeProviderStatusPayload([]), {});
  assert.deepEqual(normalizeProviderStatusPayload({ providers: [] }), {});

  assert.deepEqual(
    normalizeProviderStatusPayload({
      providers: {
        openai: { configured: true, envVar: ' OPENAI_API_KEY ' },
        gemini: { configured: 1, envVar: '' },
        groq: { configured: 0, envVar: '   ' },
        broken: null,
        invalid: ['array'],
      },
    }),
    {
      openai: { configured: true, envVar: 'OPENAI_API_KEY' },
      gemini: { configured: true, envVar: null },
      groq: { configured: false, envVar: null },
    },
  );
}

async function testProviderStatusLoaderRetryAndCache(): Promise<void> {
  const failed: ProviderStatusCache = {
    providers: {},
    loaded: false,
    error: 'Failed to load provider status (HTTP 503)',
  };
  const firstSuccess: ProviderStatusCache = {
    providers: { openai: { configured: true, envVar: 'OPENAI_API_KEY' } },
    loaded: true,
    error: null,
  };
  const refreshedSuccess: ProviderStatusCache = {
    providers: { openai: { configured: false, envVar: 'OPENAI_API_KEY' } },
    loaded: true,
    error: null,
  };

  let calls = 0;
  const deferreds: Array<{
    resolve: (value: ProviderStatusCache) => void;
    reject: (error: unknown) => void;
  }> = [];
  const loader = createProviderStatusLoader(
    () =>
      new Promise<ProviderStatusCache>((resolve, reject) => {
        calls++;
        deferreds.push({ resolve, reject });
      }),
  );

  assert.deepEqual(loader.getCache(), { providers: {}, loaded: false, error: null });

  const failedLoad = loader.load();
  assert.equal(calls, 1);
  deferreds[0].resolve(failed);
  assert.deepEqual(await failedLoad, failed);
  assert.deepEqual(
    loader.getCache(),
    { providers: {}, loaded: false, error: null },
    'a failed load must not be cached as loaded',
  );

  const concurrentA = loader.load();
  const concurrentB = loader.load();
  assert.equal(calls, 2, 'concurrent loads must share one pending request');
  deferreds[1].resolve(firstSuccess);
  const [resultA, resultB] = await Promise.all([concurrentA, concurrentB]);
  assert.deepEqual(resultA, firstSuccess);
  assert.deepEqual(resultB, firstSuccess);
  assert.deepEqual(loader.getCache(), firstSuccess);

  const refreshedLoad = loader.load();
  assert.equal(calls, 3, 'explicit refresh must issue a new fetch after success');
  deferreds[2].resolve(refreshedSuccess);
  assert.deepEqual(await refreshedLoad, refreshedSuccess);
  assert.deepEqual(loader.getCache(), refreshedSuccess);

  let attempts = 0;
  const rejectingLoader = createProviderStatusLoader(async () => {
    attempts++;
    if (attempts === 1) throw new Error('network down');
    return firstSuccess;
  });
  assert.deepEqual(await rejectingLoader.load(), {
    providers: {},
    loaded: false,
    error: 'Failed to load provider status',
  });
  assert.deepEqual(rejectingLoader.getCache(), {
    providers: {},
    loaded: false,
    error: null,
  });
  assert.deepEqual(await rejectingLoader.load(), firstSuccess);
  assert.equal(attempts, 2, 'rejected load must remain retryable');
  assert.deepEqual(rejectingLoader.getCache(), firstSuccess);
}

async function testFetchProviderStatusPaths(): Promise<void> {
  await withMockedBackendGlobals(async ({ storage, calls, setFetch, resetCalls }) => {
    storage.set('backend_api_url', 'http://status.example:4200/');
    resetCalls();
    setFetch(async () =>
      jsonResponse({
        providers: {
          openai: { configured: true, envVar: ' OPENAI_API_KEY ' },
          gemini: { configured: false, envVar: '   ' },
        },
      }),
    );
    const ok = await fetchProviderStatus();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://status.example:4200/api/ai/providers/status');
    assert.equal(calls[0].init?.method, 'GET');
    assert.deepEqual(ok, {
      providers: {
        openai: { configured: true, envVar: 'OPENAI_API_KEY' },
        gemini: { configured: false, envVar: null },
      },
      loaded: true,
      error: null,
    });

    setFetch(async () => ({
      ok: false,
      status: 503,
      json: async () => ({}),
      text: async () => '',
    } as unknown as Response));
    assert.deepEqual(await fetchProviderStatus(), {
      providers: {},
      loaded: false,
      error: 'Failed to load provider status (HTTP 503)',
    });

    setFetch(async () => ({
      ok: false,
      status: 403,
      json: async () => ({ error: 'Add http://x to BRICKS_ALLOWED_ORIGINS' }),
    } as unknown as Response));
    assert.equal(
      (await fetchProviderStatus()).error,
      'Add http://x to BRICKS_ALLOWED_ORIGINS',
    );

    setFetch(async () => jsonResponse({ providers: {} }));
    assert.deepEqual(await fetchProviderStatus(), {
      providers: {},
      loaded: false,
      error: 'Provider status response was empty',
    });

    setFetch(async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected end of JSON input');
      },
      text: async () => '',
    } as unknown as Response));
    assert.deepEqual(await fetchProviderStatus(), {
      providers: {},
      loaded: false,
      error: 'Unexpected end of JSON input',
    });

    setFetch(async () => {
      throw new TypeError('fetch failed');
    });
    assert.deepEqual(await fetchProviderStatus(), {
      providers: {},
      loaded: false,
      error: 'fetch failed',
    });

    setFetch(() => Promise.reject('offline'));
    assert.deepEqual(await fetchProviderStatus(), {
      providers: {},
      loaded: false,
      error: 'Failed to load provider status',
    });
  });
}

async function main(): Promise<void> {
  testDecodeCurrentFormulaAndClamp();
  testDecodeLegacySingleQuotedFormula();
  testDecodeClampValidation();
  testPreferredDefaults();
  testCanonicalProviderModels();
  testProviderModelSourcePolicy();
  testLiveModelHelpers();
  testModelCapabilities();
  testPreviewTagResolution();
  await testRunAIAgentsWrapper();
  testProviderStatusNormalization();
  await testProviderStatusLoaderRetryAndCache();
  await testFetchProviderStatusPaths();
  console.log('ai-writer client tests passed');
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
