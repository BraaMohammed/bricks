/**
 * AI Writer Agent unit tests: prompt construction, row-tag resolution,
 * response parsing, and request config normalization.
 *
 * Run with: npx tsx tests/ai-writer-agent.test.ts
 */

import assert from 'node:assert/strict';
import { AiProviderError } from '../lib/ai-providers';
import {
  buildRoleplayPrompt,
  buildWriterPrompt,
  formatFeedbackHistory,
  parseRoleplayFeedback,
  parseWriterMessage,
  prepareWriterAgentRequest,
  resolveRowTags,
  ROLEPLAY_RESPONSE_SCHEMA,
  WRITER_RESPONSE_SCHEMA,
  type FeedbackRound,
} from '../lib/writer-agent';

async function captureAiProviderError(
  fn: () => unknown | Promise<unknown>,
): Promise<AiProviderError> {
  try {
    await fn();
  } catch (error) {
    if (error instanceof AiProviderError) return error;
    throw error;
  }
  throw new Error('Expected AiProviderError, but call succeeded');
}

function testResolveRowTagsSinglePass(): void {
  assert.equal(
    resolveRowTags('Hi {Name}, from {Company}', {
      Name: '{Company}',
      Company: 'Acme',
    }),
    'Hi {Company}, from Acme',
  );
  assert.equal(
    resolveRowTags('{Company} / {Name}', {
      Name: 'Bob',
      Company: '{Name}',
    }),
    '{Name} / Bob',
  );
  assert.equal(
    resolveRowTags('{Name}', { Name: '{Name}' }),
    '{Name}',
  );
  assert.equal(
    resolveRowTags(
      '{First Name}|{Missing}|{Empty}|{Num}|{Flag}|{Null}|{Undef}',
      {
        'First Name': 'Ada',
        Empty: '',
        Num: 42,
        Flag: false,
        Null: null,
        Undef: undefined,
      },
    ),
    'Ada|{Missing}||42|false||',
  );
  assert.equal(
    resolveRowTags('{toString} {constructor} {}', {}),
    '{toString} {constructor} {}',
  );
  assert.equal(resolveRowTags('', { Name: 'Ada' }), '');
}

function testWriterPromptPrecedenceRulesAndHistory(): void {
  const rounds: FeedbackRound[] = [
    {
      iteration: 1,
      message: 'first draft',
      score: 6,
      feedback: 'Add a concrete proof point.',
    },
    {
      iteration: 2,
      message: 'second draft',
      score: 7,
      feedback: 'Tighten the opener.',
    },
    {
      iteration: 3,
      message: 'third draft',
      score: 7.5,
      feedback: 'Make the CTA lower friction.',
    },
  ];

  const prompt = buildWriterPrompt('  Greet {Name} warmly.  ', rounds);
  assert.match(prompt, /PRECEDENCE/);
  assert.match(prompt, /user's instructions are the top priority/i);
  assert.match(prompt, /follow the user's instructions/i);
  assert.match(prompt, /LENGTH \(user instructions win\)/);
  assert.match(prompt, /DEFAULT STYLE \(overridable by user instructions\)/);
  assert.ok(prompt.includes('  Greet {Name} warmly.  '));
  assert.doesNotMatch(prompt, /No additional instructions\./);
  assert.match(prompt, /Round 1:/);
  assert.match(prompt, /Round 2:/);
  assert.match(prompt, /Round 3:/);
  assert.match(prompt, /Previous message: first draft/);
  assert.match(prompt, /Previous message: second draft/);
  assert.match(prompt, /Previous message: third draft/);
  assert.match(prompt, /Score: 6\/10/);
  assert.match(prompt, /Score: 7\/10/);
  assert.match(prompt, /Score: 7\.5\/10/);
  assert.match(prompt, /Feedback: Add a concrete proof point\./);
  assert.match(prompt, /Feedback: Tighten the opener\./);
  assert.match(prompt, /Feedback: Make the CTA lower friction\./);
  assert.ok(prompt.indexOf('Round 1:') < prompt.indexOf('Round 2:'));
  assert.ok(prompt.indexOf('Round 2:') < prompt.indexOf('Round 3:'));
  assert.match(prompt, /Write the message now as JSON only\./);

  const firstAttempt = buildWriterPrompt('   ', []);
  assert.match(firstAttempt, /No additional instructions\./);
  assert.match(
    firstAttempt,
    /Reviewer feedback from all previous rounds:\nNone \(first attempt\)/,
  );
  assert.equal(formatFeedbackHistory([]), 'None (first attempt)');
  assert.ok(
    formatFeedbackHistory(rounds.slice(0, 1)).includes(
      'Round 1:\n- Previous message: first draft\n- Score: 6/10\n- Feedback: Add a concrete proof point.',
    ),
  );

  assert.deepEqual(WRITER_RESPONSE_SCHEMA.required, ['message']);
  assert.equal(WRITER_RESPONSE_SCHEMA.additionalProperties, false);
  assert.deepEqual(ROLEPLAY_RESPONSE_SCHEMA.required, [
    'approved',
    'score',
    'feedback',
  ]);
  assert.equal(ROLEPLAY_RESPONSE_SCHEMA.additionalProperties, false);
}

function testRoleplayPromptRubric(): void {
  const prompt = buildRoleplayPrompt(
    '  Lead is VP Ops at {Company}.  ',
    'Hi Pat, short note about the win.',
  );
  assert.match(prompt, /SCORING \(1-10\)/);
  assert.match(
    prompt,
    /Score relevance, personalization, offer appeal, professionalism, and likelihood that you would respond\./,
  );
  assert.match(prompt, /Approve only when the score is 8 or higher/);
  assert.match(prompt, /Reject for any of these: generic openers/);
  assert.ok(prompt.includes('  Lead is VP Ops at {Company}.  '));
  assert.match(
    prompt,
    /Message to evaluate:\nHi Pat, short note about the win\./,
  );
  assert.match(prompt, /Respond with JSON only\./);

  const fallback = buildRoleplayPrompt('   ', 'Hello there');
  assert.match(fallback, /No additional instructions\./);
  assert.match(fallback, /Message to evaluate:\nHello there/);
}

async function testParseWriterMessage(): Promise<void> {
  assert.equal(
    parseWriterMessage('{"message":"  Hello there  "}'),
    'Hello there',
  );
  assert.equal(
    parseWriterMessage('```json\n{"message":"Fenced hello"}\n```'),
    'Fenced hello',
  );
  assert.equal(
    parseWriterMessage('hidden thinking</think>\n{"message":"After thinking"}'),
    'After thinking',
  );
  assert.equal(
    parseWriterMessage(
      'Here you go: {"message":"Embedded {literal} braces"} thanks',
    ),
    'Embedded {literal} braces',
  );
  assert.equal(
    parseWriterMessage('plain text fallback\nsecond line'),
    'plain text fallback\nsecond line',
  );

  for (const raw of [
    '{"message":""}',
    '{"message":"   "}',
    '{"other":"x"}',
    '{"message":42}',
  ]) {
    const error = await captureAiProviderError(() => parseWriterMessage(raw));
    assert.equal(error.status, 502);
    assert.equal(error.type, 'upstream_error');
    assert.match(error.message, /non-empty "message" field/);
  }

  for (const raw of [
    '',
    '   ',
    '<thinking>only thinking</thinking>',
    '<think>hidden</think>   ',
  ]) {
    const error = await captureAiProviderError(() => parseWriterMessage(raw));
    assert.equal(error.status, 502);
    assert.equal(error.type, 'upstream_error');
    assert.match(error.message, /empty message/);
  }
}

function testParseRoleplayFeedback(): void {
  assert.deepEqual(
    parseRoleplayFeedback(
      '{"approved":true,"score":9,"feedback":"  Strong and specific.  "}',
    ),
    { approved: true, score: 9, feedback: 'Strong and specific.' },
  );
  assert.deepEqual(
    parseRoleplayFeedback(
      'hidden</think>```json\n{"approved":"true","score":"8","feedback":"ok"}\n```',
    ),
    { approved: true, score: 8, feedback: 'ok' },
  );
  assert.equal(
    parseRoleplayFeedback(
      '{"approved":false,"score":12,"feedback":"Too much"}',
    ).score,
    10,
  );
  assert.equal(
    parseRoleplayFeedback(
      '{"approved":false,"score":0,"feedback":"Weak"}',
    ).score,
    1,
  );
  assert.equal(
    parseRoleplayFeedback(
      '{"approved":false,"score":-5,"feedback":"Weak"}',
    ).score,
    1,
  );
  assert.equal(
    parseRoleplayFeedback(
      '{"approved":false,"score":"not-a-number","feedback":"x"}',
    ).score,
    5,
  );
  assert.equal(
    parseRoleplayFeedback('{"approved":"yes","score":10,"feedback":"x"}')
      .approved,
    false,
  );
  assert.deepEqual(parseRoleplayFeedback('{"approved":false}'), {
    approved: false,
    score: 5,
    feedback: 'No feedback provided.',
  });
  assert.deepEqual(parseRoleplayFeedback('plain reviewer text'), {
    approved: false,
    score: 5,
    feedback: 'plain reviewer text',
  });
  assert.deepEqual(parseRoleplayFeedback(''), {
    approved: false,
    score: 5,
    feedback: 'Reviewer response could not be parsed as JSON.',
  });
}

async function testConfigNormalization(): Promise<void> {
  const baseConfig = {
    creatorProvider: 'openai',
    roleplayProvider: 'openai',
    messageCreatorModel: 'gpt-5',
    leadRoleplayModel: 'gpt-5',
  };

  const legacy = prepareWriterAgentRequest({
    config: {
      creatorProvider: 'openai',
      roleplayProvider: 'gemini',
      messageCreatorModel: 'gpt-5',
      leadRoleplayModel: 'gemini-2.5-pro',
      messageCreatorInstructions: 'Write to {Name} at {Company}.',
      leadRoleplayInstructions: 'You are {Name}, {Role} at {Company}.',
    },
    row: { Name: 'Pat', Company: 'Acme', Role: 'VP' },
  });
  assert.equal(legacy.config.roleplayEnabled, true);
  assert.equal(legacy.config.roleplayProvider, 'gemini');
  assert.equal(legacy.config.leadRoleplayModel, 'gemini-2.5-pro');
  assert.equal(legacy.config.maxIterations, 5);
  assert.equal(legacy.config.messageCreatorInstructions, 'Write to Pat at Acme.');
  assert.equal(
    legacy.config.roleplayInstructions,
    'You are Pat, VP at Acme.',
  );
  assert.equal(legacy.config.messageCreatorThinking, false);
  assert.equal(legacy.config.leadRoleplayThinking, false);
  assert.equal('roleplayPromptEnabled' in legacy.config, false);

  const legacyEmptyPrompt = prepareWriterAgentRequest({
    config: {
      ...baseConfig,
      leadRoleplayInstructions: '   ',
    },
    row: {},
  });
  assert.equal(
    legacyEmptyPrompt.config.roleplayInstructions,
    'No additional instructions.',
  );

  const legacyInstructionsFromEmptyRow = prepareWriterAgentRequest({
    config: {
      ...baseConfig,
      leadRoleplayInstructions: '{Name}',
    },
    row: { Name: '  ' },
  });
  assert.equal(
    legacyInstructionsFromEmptyRow.config.roleplayInstructions,
    'No additional instructions.',
  );

  const toggleOff = prepareWriterAgentRequest({
    config: {
      ...baseConfig,
      leadRoleplayInstructions: 'Be {Name}.',
      roleplayPromptEnabled: false,
    },
    row: { Name: 'Sam' },
  });
  assert.equal(
    toggleOff.config.roleplayInstructions,
    'No additional instructions.',
  );

  const toggleOn = prepareWriterAgentRequest({
    config: {
      ...baseConfig,
      leadRoleplayInstructions: 'Be {Name}.',
      roleplayPromptEnabled: true,
    },
    row: { Name: 'Sam' },
  });
  assert.equal(toggleOn.config.roleplayInstructions, 'Be Sam.');

  const toggleOnWithoutInstructions = prepareWriterAgentRequest({
    config: {
      ...baseConfig,
      leadRoleplayInstructions: '   ',
      roleplayPromptEnabled: true,
    },
    row: {},
  });
  assert.equal(
    toggleOnWithoutInstructions.config.roleplayInstructions,
    'No additional instructions.',
  );

  const disabled = prepareWriterAgentRequest({
    config: {
      creatorProvider: 'openai',
      messageCreatorModel: 'gpt-5',
      roleplayEnabled: false,
      messageCreatorInstructions: '  Write to {Name}.  ',
      leadRoleplayInstructions: 'Should not be used',
    },
    row: { Name: 'Pat' },
  });
  assert.equal(disabled.config.roleplayEnabled, false);
  assert.equal(disabled.config.roleplayProvider, null);
  assert.equal(disabled.config.leadRoleplayModel, null);
  assert.equal(disabled.config.maxIterations, 1);
  assert.equal(disabled.config.messageCreatorInstructions, '  Write to Pat.  ');
  assert.equal(
    disabled.config.roleplayInstructions,
    'No additional instructions.',
  );

  const emptyCreatorInstructions = prepareWriterAgentRequest({
    config: { ...baseConfig, messageCreatorInstructions: '   ' },
    row: {},
  });
  assert.equal(
    emptyCreatorInstructions.config.messageCreatorInstructions,
    'No additional instructions.',
  );

  for (const value of ['true', 'false', 1, 0, null, {}, []]) {
    const error = await captureAiProviderError(() =>
      prepareWriterAgentRequest({
        config: { ...baseConfig, roleplayEnabled: value },
        row: {},
      }),
    );
    assert.equal(error.status, 400);
    assert.equal(error.type, 'invalid_request_error');
    assert.match(error.message, /config\.roleplayEnabled must be a boolean\./);
  }

  for (const value of ['true', 'false', 1, 0, null, {}, []]) {
    const error = await captureAiProviderError(() =>
      prepareWriterAgentRequest({
        config: { ...baseConfig, roleplayPromptEnabled: value },
        row: {},
      }),
    );
    assert.equal(error.status, 400);
    assert.equal(error.type, 'invalid_request_error');
    assert.match(
      error.message,
      /config\.roleplayPromptEnabled must be a boolean\./,
    );
  }

  const explicitBooleans = prepareWriterAgentRequest({
    config: {
      ...baseConfig,
      roleplayEnabled: true,
      roleplayPromptEnabled: true,
      maxIterations: 10,
    },
    row: {},
  });
  assert.equal(explicitBooleans.config.roleplayEnabled, true);
  assert.equal(explicitBooleans.config.maxIterations, 10);

  for (const value of [
    11,
    100,
    1.5,
    0,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    '5',
    true,
  ]) {
    const error = await captureAiProviderError(() =>
      prepareWriterAgentRequest({
        config: { ...baseConfig, maxIterations: value },
        row: {},
      }),
    );
    assert.equal(error.status, 400);
    assert.equal(error.type, 'invalid_request_error');
    assert.match(
      error.message,
      /config\.maxIterations must be a positive integer between 1 and 10\./,
    );
  }

  for (const value of [1, 5, 10]) {
    const parsed = prepareWriterAgentRequest({
      config: { ...baseConfig, maxIterations: value },
      row: {},
    });
    assert.equal(parsed.config.maxIterations, value);
  }

  const defaultIterations = prepareWriterAgentRequest({
    config: { ...baseConfig },
    row: {},
  });
  assert.equal(defaultIterations.config.maxIterations, 5);

  const nullIterations = prepareWriterAgentRequest({
    config: { ...baseConfig, maxIterations: null },
    row: {},
  });
  assert.equal(nullIterations.config.maxIterations, 5);
}

async function main(): Promise<void> {
  testResolveRowTagsSinglePass();
  testWriterPromptPrecedenceRulesAndHistory();
  testRoleplayPromptRubric();
  await testParseWriterMessage();
  testParseRoleplayFeedback();
  await testConfigNormalization();
  console.log('ai-writer-agent tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
