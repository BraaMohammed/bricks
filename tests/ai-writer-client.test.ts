/**
 * AI Writer Agent client helper tests: legacy formula decoding/clamping,
 * preferred model defaults, shared model capability heuristics, and preview
 * tag semantics.
 *
 * Run with: node api/bricks-api/node_modules/tsx/dist/cli.mjs tests/ai-writer-client.test.ts
 */

import assert from 'node:assert/strict';
import {
  decodeAIAgentsFormula,
  normalizeAgentMaxIterations,
  resolveRowTagsPreview,
} from '../src/lib/aiAgents';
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

function main(): void {
  testDecodeCurrentFormulaAndClamp();
  testDecodeLegacySingleQuotedFormula();
  testDecodeClampValidation();
  testPreferredDefaults();
  testModelCapabilities();
  testPreviewTagResolution();
  console.log('ai-writer client tests passed');
}

main();
