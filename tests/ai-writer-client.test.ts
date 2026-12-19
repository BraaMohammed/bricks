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
} from '../src/hooks/useProviderModels';
import {
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GROQ_MODEL,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OPENCODE_GO_MODEL,
  getProviderModels,
} from '../src/lib/constants/aiModels';
import { generateAIAgentsFormulaCode } from '../src/lib/generators/formulaGenerators';

function testDecodeCurrentFormulaAndClamp(): void {
  const formula = generateAIAgentsFormulaCode({
    creatorProvider: 'openai',
    roleplayProvider: 'anthropic',
    messageCreatorModel: 'gpt-6-luna',
    leadRoleplayModel: 'claude-sonnet-5-5',
    messageCreatorThinking: true,
    leadRoleplayThinking: false,
    messageCreatorInstructions: 'Write to {First Name}',
    leadRoleplayInstructions: 'Review as {Job Title}',
    maxIterations: 50,
    roleplayEnabled: true,
    roleplayPromptEnabled: true,
  });

  const decoded = decodeAIAgentsFormula(formula);
  assert.ok(decoded, 'current JSON formula must decode');
  assert.equal(decoded.creatorProvider, 'openai');
  assert.equal(decoded.roleplayProvider, 'anthropic');
  assert.equal(decoded.messageCreatorModel, 'gpt-6-luna');
  assert.equal(decoded.leadRoleplayModel, 'claude-sonnet-5-5');
  assert.equal(decoded.messageCreatorThinking, true);
  assert.equal(decoded.leadRoleplayThinking, false);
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
      messageCreatorThinking: false,
      leadRoleplayThinking: false,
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
  assert.equal(decoded.messageCreatorThinking, true);
  assert.equal(decoded.leadRoleplayThinking, false);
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
      messageCreatorThinking: true,
      leadRoleplayThinking: false,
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
