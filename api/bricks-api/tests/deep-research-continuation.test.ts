/**
 * Focused backend tests for continuation modes, handoff, provider request
 * mapping, successful-call budget and execution lock.
 *
 * All provider HTTP is mocked; this script never makes a paid call.
 * Run with: npx tsx tests/deep-research-continuation.test.ts
 */

import assert from 'node:assert/strict';
import {
  parseRunMode,
  resolveContinuationMode,
  resolveRunExecution,
  resolveRunSchema,
  runModeRequiresExistingRecords,
} from '../lib/deep-research/run-mode';
import {
  normalizeContinuationReply,
  parseContinuationReply,
} from '../lib/deep-research/orchestrator';
import {
  buildNewRunGoal,
  createNewRunSplit,
  newRunHandoffMessages,
} from '../lib/deep-research/handoff';
import {
  asSearchProviderError,
  buildExaInput,
  buildFirecrawlPrompt,
  buildParallelInput,
  providerHttpError,
  SearchProviderError,
} from '../lib/deep-research/search-providers/continuation';
import {
  foldProviderRound,
  moreRecordsTargetMet,
  type ProviderRoundOutcome,
} from '../lib/deep-research/provider-round';
import {
  firstUserMessageContent,
  latestUserMessageContent,
} from '../lib/deep-research/chat-turn';
import {
  acquireRunExecution,
  releaseRunExecution,
} from '../lib/deep-research/execution-lock';
import {
  companies,
  companiesEnriched,
  schemaOf,
} from './helpers/deep-research-fixtures';
function testRunModes(): void {
  assert.equal(parseRunMode(undefined), 'new_run');
  assert.equal(parseRunMode(null), 'new_run');
  assert.equal(parseRunMode('more_records'), 'more_records');
  assert.equal(parseRunMode('enrich_records'), 'enrich_records');
  assert.equal(parseRunMode('other'), null);

  assert.equal(
    resolveContinuationMode('new_run', 0),
    'new_run',
    'fresh new_run stays new_run',
  );
  assert.equal(
    resolveContinuationMode('new_run', 2),
    'more_records',
    'new_run retry with saved Records resumes as an append continuation',
  );
  assert.equal(
    resolveContinuationMode('more_records', 2),
    'more_records',
  );
  assert.equal(
    resolveContinuationMode('enrich_records', 0),
    'enrich_records',
  );

  const locked = resolveRunSchema(
    'more_records',
    companies,
    schemaOf([{ name: 'x', description: 'x' }], ['x']),
  );
  assert.equal(locked.error, undefined);
  assert.deepEqual(locked.schema?.fields, companies.fields);
  assert.deepEqual(locked.baseSchema?.fields, companies.fields);

  assert.match(
    resolveRunSchema('more_records', null, companies).error ?? '',
    /no valid Output Schema/,
  );

  const noIdentity = schemaOf([{ name: 'x', description: 'x' }], []);
  assert.match(
    resolveRunSchema('new_run', null, noIdentity).error ?? '',
    /Identity Column/,
  );

  const additive = resolveRunSchema(
    'enrich_records',
    companies,
    companiesEnriched,
  );
  assert.equal(additive.error, undefined);
  assert.deepEqual(additive.schema?.fields, companiesEnriched.fields);
  assert.deepEqual(additive.baseSchema?.fields, companies.fields);

  const fillOnly = resolveRunSchema('enrich_records', companies, undefined);
  assert.equal(fillOnly.error, undefined);
  assert.deepEqual(fillOnly.schema?.fields, companies.fields);

  const legacyZeroIdentity = schemaOf(
    [
      { name: 'company', description: 'Company name' },
      { name: 'website', description: 'Official website' },
    ],
    [],
  );
  const legacyMore = resolveRunSchema(
    'more_records',
    legacyZeroIdentity,
    undefined,
  );
  assert.equal(legacyMore.error, undefined);
  assert.deepEqual(legacyMore.schema?.fields, legacyZeroIdentity.fields);
  assert.deepEqual(legacyMore.baseSchema?.fields, legacyZeroIdentity.fields);

  // targetCount semantics: additional for more_records, total for new_run,
  // ignored for enrich_records.
  const target = (input: Parameters<typeof resolveRunExecution>[0]) =>
    resolveRunExecution(input).targetCount;
  assert.equal(
    target({
      mode: 'more_records',
      existingCount: 5,
      requestedTarget: 3,
      defaultTarget: 20,
      maxRecords: 150,
    }),
    8,
  );
  assert.equal(
    target({
      mode: 'more_records',
      existingCount: 5,
      defaultTarget: 20,
      maxRecords: 150,
    }),
    25,
  );
  assert.equal(
    target({
      mode: 'more_records',
      existingCount: 140,
      requestedTarget: 20,
      defaultTarget: 20,
      maxRecords: 150,
    }),
    150,
  );
  assert.equal(
    target({
      mode: 'more_records',
      existingCount: 160,
      requestedTarget: 20,
      defaultTarget: 20,
      maxRecords: 150,
    }),
    160,
  );
  assert.equal(
    target({
      mode: 'enrich_records',
      existingCount: 5,
      requestedTarget: 100,
      defaultTarget: 20,
      maxRecords: 150,
    }),
    5,
  );
  assert.equal(
    target({
      mode: 'new_run',
      existingCount: 0,
      requestedTarget: 7,
      defaultTarget: 20,
      maxRecords: 150,
    }),
    7,
  );
}

function testFailedEnrichmentRetryPreservesStoredAdditiveFields(): void {
  const proposedRevenue = schemaOf(
    [
      ...companies.fields,
      { name: 'revenue', description: 'Annual revenue' },
    ],
    ['company'],
  );
  const retry = resolveRunSchema(
    'enrich_records',
    companiesEnriched,
    proposedRevenue,
    { persistedBaseSchema: companies },
  );
  assert.equal(
    retry.error,
    undefined,
    'a failed enrichment retry may add another field while reusing the persisted base',
  );
  assert.deepEqual(retry.baseSchema?.fields, companies.fields);
  const retriedFields = retry.schema?.fields ?? [];
  assert.deepEqual(
    retriedFields.map((field) => field.name).sort(),
    ['city', 'company', 'founded', 'revenue', 'website'],
    'the retry keeps the previously stored additive field and the newly proposed field',
  );
  assert.equal(
    retriedFields.find((field) => field.name === 'founded')?.description,
    'Founding year',
    'stored additive field descriptions are preserved',
  );
  assert.deepEqual(
    retry.schema?.identityColumns,
    ['company'],
    'retry identity columns stay locked to the base schema',
  );

  const fillOnlyRetry = resolveRunSchema(
    'enrich_records',
    companiesEnriched,
    undefined,
    { persistedBaseSchema: companies },
  );
  assert.equal(fillOnlyRetry.error, undefined);
  assert.deepEqual(
    fillOnlyRetry.schema?.fields.map((field) => field.name),
    ['company', 'website', 'city', 'founded'],
    'a fill-only retry keeps the stored additive schema',
  );

  const repurposedStoredField = schemaOf(
    [
      ...companies.fields,
      { name: 'founded', description: 'Different stored meaning' },
    ],
    ['company'],
  );
  const repurposeError = resolveRunSchema(
    'enrich_records',
    companiesEnriched,
    repurposedStoredField,
    { persistedBaseSchema: companies },
  );
  assert.match(
    repurposeError.error ?? '',
    /repurpose/,
    'a retry cannot repurpose a previously stored additive field',
  );
}

function testRunModeErrorBranches(): void {
  assert.match(
    resolveRunSchema('enrich_records', null, companies).error ?? '',
    /no valid Output Schema/,
  );
  assert.match(
    resolveRunSchema('enrich_records', companies, { fields: [] }).error ?? '',
    /invalid/,
  );
  const noIdentity = schemaOf([{ name: 'x', description: 'x' }], []);
  assert.match(
    resolveRunSchema('enrich_records', noIdentity, undefined).error ?? '',
    /Identity Column/,
  );
  assert.match(
    resolveRunSchema('new_run', null, null).error ?? '',
    /at least one valid field/,
  );
  assert.match(
    resolveRunSchema('new_run', null, noIdentity).error ?? '',
    /Identity Column/,
  );
  const malformedPersistedBase = resolveRunSchema(
    'enrich_records',
    companies,
    companies,
    { persistedBaseSchema: { fields: 'bad' } },
  );
  assert.equal(
    malformedPersistedBase.error,
    undefined,
    'malformed persisted base falls back to the stored schema',
  );
  assert.deepEqual(malformedPersistedBase.schema?.fields, companies.fields);
}

function testRunExecutionTargets(): void {
  assert.equal(runModeRequiresExistingRecords('enrich_records'), true);
  assert.equal(runModeRequiresExistingRecords('more_records'), false);
  assert.equal(runModeRequiresExistingRecords('new_run'), false);

  const initialMore = resolveRunExecution({
    mode: 'more_records',
    existingCount: 10,
    requestedTarget: 5,
    defaultTarget: 20,
    maxRecords: 150,
    status: 'failed',
    priorExecution: null,
  });
  assert.equal(initialMore.targetCount, 15);
  assert.equal(initialMore.requestedAdditional, 5);

  const retriedMore = resolveRunExecution({
    mode: 'more_records',
    existingCount: 12,
    requestedTarget: 5,
    defaultTarget: 20,
    maxRecords: 150,
    status: 'failed',
    priorExecution: {
      mode: 'more_records',
      targetCount: 15,
      requestedAdditional: 5,
    },
  });
  assert.equal(retriedMore.targetCount, 15, 'retry resumes the same target');
  assert.equal(retriedMore.requestedAdditional, 5);

  const nextMore = resolveRunExecution({
    mode: 'more_records',
    existingCount: 15,
    requestedTarget: 5,
    defaultTarget: 20,
    maxRecords: 150,
    status: 'completed',
    priorExecution: {
      mode: 'more_records',
      targetCount: 15,
      requestedAdditional: 5,
    },
  });
  assert.equal(nextMore.targetCount, 20, 'a completed run starts a new delta');

  const changedMore = resolveRunExecution({
    mode: 'more_records',
    existingCount: 12,
    requestedTarget: 2,
    defaultTarget: 20,
    maxRecords: 150,
    status: 'failed',
    priorExecution: {
      mode: 'more_records',
      targetCount: 15,
      requestedAdditional: 5,
    },
  });
  assert.equal(changedMore.targetCount, 14);

  const retriedNewRun = resolveRunExecution({
    mode: 'new_run',
    existingCount: 8,
    defaultTarget: 20,
    maxRecords: 150,
    status: 'failed',
    priorExecution: { mode: 'new_run', targetCount: 20 },
  });
  assert.equal(retriedNewRun.targetCount, 20);

  const freshNewRun = resolveRunExecution({
    mode: 'new_run',
    existingCount: 0,
    requestedTarget: 7,
    defaultTarget: 20,
    maxRecords: 150,
    status: 'clarifying',
    priorExecution: null,
  });
  assert.equal(freshNewRun.targetCount, 7);

  const retriedNewRunWithZeroSaved = resolveRunExecution({
    mode: 'new_run',
    existingCount: 0,
    defaultTarget: 20,
    maxRecords: 150,
    status: 'failed',
    priorExecution: { mode: 'new_run', targetCount: 7 },
  });
  assert.equal(
    retriedNewRunWithZeroSaved.targetCount,
    7,
    'a failed new_run retry with zero saved Records resumes its persisted target',
  );

  const overriddenNewRun = resolveRunExecution({
    mode: 'new_run',
    existingCount: 8,
    requestedTarget: 30,
    defaultTarget: 20,
    maxRecords: 150,
    status: 'failed',
    priorExecution: { mode: 'new_run', targetCount: 20 },
  });
  assert.equal(
    overriddenNewRun.targetCount,
    20,
    'a failed new_run retry honors its persisted final target and ignores a conflicting targetCount',
  );

  const conflictingZeroSavedRetry = resolveRunExecution({
    mode: 'new_run',
    existingCount: 0,
    requestedTarget: 99,
    defaultTarget: 20,
    maxRecords: 150,
    status: 'failed',
    priorExecution: { mode: 'new_run', targetCount: 7 },
  });
  assert.equal(
    conflictingZeroSavedRetry.targetCount,
    7,
    'conflicting explicit targetCount is ignored even with zero saved Records',
  );

  const clampedRetry = resolveRunExecution({
    mode: 'more_records',
    existingCount: 10,
    requestedTarget: 5,
    defaultTarget: 20,
    maxRecords: 12,
    status: 'failed',
    priorExecution: {
      mode: 'more_records',
      targetCount: 15,
      requestedAdditional: 5,
    },
  });
  assert.equal(clampedRetry.targetCount, 12);

  const retriedZeroSavedMore = resolveRunExecution({
    mode: 'more_records',
    existingCount: 0,
    requestedTarget: 5,
    defaultTarget: 20,
    maxRecords: 150,
    status: 'failed',
    priorExecution: {
      mode: 'more_records',
      targetCount: 5,
      requestedAdditional: 5,
    },
  });
  assert.equal(
    retriedZeroSavedMore.targetCount,
    5,
    'a failed more_records retry with zero saved Records resumes its persisted target',
  );
  assert.equal(retriedZeroSavedMore.requestedAdditional, 5);

  const retriedZeroSavedMoreOmitted = resolveRunExecution({
    mode: 'more_records',
    existingCount: 0,
    defaultTarget: 20,
    maxRecords: 150,
    status: 'failed',
    priorExecution: {
      mode: 'more_records',
      targetCount: 5,
      requestedAdditional: 5,
    },
  });
  assert.equal(
    retriedZeroSavedMoreOmitted.targetCount,
    5,
    'omitting targetCount also resumes the persisted zero-record more_records target',
  );

  const conflictingZeroSavedMore = resolveRunExecution({
    mode: 'more_records',
    existingCount: 0,
    requestedTarget: 9,
    defaultTarget: 20,
    maxRecords: 150,
    status: 'failed',
    priorExecution: {
      mode: 'more_records',
      targetCount: 5,
      requestedAdditional: 5,
    },
  });
  assert.equal(
    conflictingZeroSavedMore.targetCount,
    9,
    'a conflicting more_records target starts a new delta rather than resuming',
  );
  assert.equal(conflictingZeroSavedMore.requestedAdditional, 9);
}

function testMoreRecordsEmptyTableAndTargetGuard(): void {
  const emptyMore = resolveRunExecution({
    mode: 'more_records',
    existingCount: 0,
    requestedTarget: 5,
    defaultTarget: 20,
    maxRecords: 150,
    status: 'completed',
    priorExecution: null,
  });
  assert.equal(emptyMore.targetCount, 5);
  assert.equal(emptyMore.requestedAdditional, 5);

  const emptyEnrich = normalizeContinuationReply(
    { kind: 'enrich_records', text: 'I will enrich the rows.' },
    companies,
    0,
  );
  assert.equal(emptyEnrich?.kind, 'clarification');
  const emptyMoreReply = normalizeContinuationReply(
    { kind: 'more_records', text: 'I will find more.', additionalCount: 5 },
    companies,
    0,
  );
  assert.equal(emptyMoreReply?.kind, 'more_records');
  const nonEmptyEnrich = normalizeContinuationReply(
    { kind: 'enrich_records', text: 'I will enrich the rows.' },
    companies,
    3,
  );
  assert.equal(nonEmptyEnrich?.kind, 'enrich_records');

  assert.equal(moreRecordsTargetMet('more_records', 15, 15), true);
  assert.equal(moreRecordsTargetMet('more_records', 16, 15), true);
  assert.equal(moreRecordsTargetMet('more_records', 14, 15), false);
  assert.equal(
    moreRecordsTargetMet('enrich_records', 15, 15),
    false,
    'enrichment has no target stop',
  );
  assert.equal(moreRecordsTargetMet('new_run', 15, 15), false);
}

function testContinuationClarificationUsesVisibleProse(): void {
  const reply = parseContinuationReply(
    'Should I focus on European roasters or worldwide?\n```continuation\n{"kind":"clarification"}\n```',
    companies,
    3,
  );
  assert.equal(reply?.kind, 'clarification');
  assert.equal(
    reply?.kind === 'clarification' ? reply.text : '',
    'Should I focus on European roasters or worldwide?',
    'streamed clarification prose must not be replaced by a placeholder',
  );
}

function testInlineContinuationJsonPreservesReplyText(): void {
  const more = parseContinuationReply(
    '{"kind":"more_records","text":"I will find two more inline.","additionalCount":2}',
    companies,
    3,
  );
  assert.equal(more?.kind, 'more_records');
  assert.equal(
    more?.text,
    'I will find two more inline.',
    'inline JSON without fences preserves the parsed user-facing text',
  );
  assert.equal(
    more?.kind === 'more_records' ? more.additionalCount : undefined,
    2,
    'inline JSON preserves parsed structured fields',
  );

  const enrich = parseContinuationReply(
    JSON.stringify({
      kind: 'enrich_records',
      text: 'I will enrich inline.',
      outputSchema: companiesEnriched,
    }),
    companies,
    3,
  );
  assert.equal(enrich?.kind, 'enrich_records');
  assert.equal(
    enrich?.text,
    'I will enrich inline.',
    'inline enrichment JSON keeps its reply text and outputSchema',
  );
  assert.deepEqual(
    enrich?.kind === 'enrich_records' ? enrich.outputSchema.fields : [],
    companiesEnriched.fields,
  );
}

function testNewRunHandoffContext(): void {
  assert.equal(
    latestUserMessageContent([
      { role: 'user', content: ' First goal ' },
      { role: 'assistant', content: 'Reply' },
      { role: 'user', content: '  Latest follow-up  ' },
      { role: 'assistant', content: 'Trailing assistant' },
    ]),
    'Latest follow-up',
  );
  assert.equal(
    latestUserMessageContent([{ role: 'assistant', content: 'No user turn' }]),
    undefined,
  );
  assert.equal(
    firstUserMessageContent([
      { role: 'assistant', content: 'Greeting' },
      { role: 'user', content: ' Find roasters ' },
      { role: 'user', content: 'Second' },
    ]),
    ' Find roasters ',
  );
  assert.equal(
    firstUserMessageContent([{ role: 'assistant', content: 'Only assistant' }]),
    'Only assistant',
  );
  assert.equal(
    buildNewRunGoal('Find US coffee roasters', 'Do the same for Germany'),
    'Find US coffee roasters\n\nLatest instruction: Do the same for Germany',
  );
  assert.equal(buildNewRunGoal('', 'Find leads'), 'Find leads');
  assert.equal(buildNewRunGoal('Find leads', undefined), 'Find leads');

  const turns = Array.from({ length: 20 }, (_, index) => ({
    role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
    content: `turn ${index}`,
  }));
  const handoff = newRunHandoffMessages(turns, 4);
  assert.deepEqual(
    handoff.map((turn) => turn.content),
    ['turn 16', 'turn 17', 'turn 18'],
    'a trailing assistant turn is dropped before appending the new proposal',
  );

  const messy = [
    { role: 'user' as const, content: 'goal' },
    { role: 'assistant' as const, content: 'first reply' },
    { role: 'assistant' as const, content: 'second reply' },
    { role: 'user' as const, content: 'follow up' },
    { role: 'assistant' as const, content: 'stray trailing reply' },
  ];
  const cleaned = newRunHandoffMessages(messy, 12);
  assert.deepEqual(
    cleaned,
    [
      { role: 'user', content: 'goal' },
      { role: 'assistant', content: 'first reply\n\nsecond reply' },
      { role: 'user', content: 'follow up' },
    ],
    'handoff merges consecutive assistants and drops a trailing assistant before the new proposal',
  );
}

async function testNewRunSplitAbortBeforePersistenceDiscardsDraft(): Promise<void> {
  const discarded: string[] = [];
  let updateCalls = 0;
  let replaceCalls = 0;
  const controller = new AbortController();
  await assert.rejects(
    () =>
      createNewRunSplit(
        {
          createRun: async () => ({ id: 'new-run-abort-id' }),
          proposeOrClarify: async (_turns, _model, abortSignal) => {
            assert.equal(
              abortSignal,
              controller.signal,
              'new-run split forwards its abort signal to the proposal LLM',
            );
            controller.abort(new Error('client stopped split proposal'));
            return {
              reply: { kind: 'clarification', text: 'Should I start a new run?' },
              proposed: false,
            };
          },
          updateRun: async () => {
            updateCalls += 1;
          },
          replaceRunMessages: async () => {
            replaceCalls += 1;
          },
          discardDraftRun: async (id) => {
            discarded.push(id);
            return 'deleted';
          },
        },
        {
          priorGoal: 'Find US coffee roasters',
          latestUserMessage: 'Do the same for Germany',
          turns: [{ role: 'user', content: 'Do the same for Germany' }],
          model: 'test-model',
          abortSignal: controller.signal,
        },
      ),
    /client stopped split proposal/,
  );
  assert.deepEqual(
    discarded,
    ['new-run-abort-id'],
    'an aborted new-run split discards the empty draft run',
  );
  assert.equal(
    updateCalls,
    0,
    'an aborted new-run split checks abort before persisting status/schema',
  );
  assert.equal(
    replaceCalls,
    0,
    'an aborted new-run split never persists draft messages',
  );
}

async function testNewRunSplitCleansUpOnFailure(): Promise<void> {
  const discarded: string[] = [];
  await assert.rejects(
    () =>
      createNewRunSplit(
        {
          createRun: async () => ({ id: 'new-run-id' }),
          proposeOrClarify: async () => {
            throw new Error('proposal persistence failed');
          },
          updateRun: async () => {},
          replaceRunMessages: async () => {},
          discardDraftRun: async (id) => {
            discarded.push(id);
            return 'deleted';
          },
        },
        {
          priorGoal: 'Find US coffee roasters',
          latestUserMessage: 'Do the same for Germany',
          turns: [{ role: 'user', content: 'Do the same for Germany' }],
          model: 'test-model',
        },
      ),
    /proposal persistence failed/,
  );
  assert.deepEqual(
    discarded,
    ['new-run-id'],
    'a failed new-run split cleans up the empty draft run',
  );

  const warnings: unknown[][] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args);
  };
  try {
    await assert.rejects(
      () =>
        createNewRunSplit(
          {
            createRun: async () => ({ id: 'new-run-log-id' }),
            proposeOrClarify: async () => {
              throw new Error('proposal persistence failed');
            },
            updateRun: async () => {},
            replaceRunMessages: async () => {},
            discardDraftRun: async () => {
              throw new Error('discard cleanup failed');
            },
          },
          {
            priorGoal: 'Find US coffee roasters',
            latestUserMessage: 'Do the same for Germany',
            turns: [{ role: 'user', content: 'Do the same for Germany' }],
            model: 'test-model',
          },
        ),
      /proposal persistence failed/,
      'the original split failure is preserved when cleanup also fails',
    );
    assert.equal(warnings.length, 1);
    assert.match(
      String(warnings[0][0]),
      /failed to discard draft run new-run-log-id/,
      'a swallowed draft-cleanup failure is logged with the draft run id',
    );
  } finally {
    console.warn = originalWarn;
  }
}

function testProviderRequestMapping(): void {
  const selected = [
    { rowIndex: 1, record: { company: 'Acme', city: '' } },
    { rowIndex: 2, record: { company: 'Globex', city: 'Boston' } },
  ];

  assert.deepEqual(buildExaInput('find more'), { query: 'find more' });
  const exaMore = buildExaInput('find more', {
    mode: 'more_records',
    previousId: 'run_prev',
    exclusions: [{ company: 'Acme' }],
  });
  assert.deepEqual(exaMore, {
    query: 'find more',
    input: { exclusion: [{ company: 'Acme' }] },
    previousRunId: 'run_prev',
  });
  const exaEnrich = buildExaInput('enrich', {
    mode: 'enrich_records',
    previousId: 'run_prev',
    selectedRecords: selected,
  });
  assert.deepEqual(exaEnrich, {
    query: 'enrich',
    input: { data: [{ company: 'Acme', city: '' }, { company: 'Globex', city: 'Boston' }] },
    previousRunId: 'run_prev',
  });

  assert.equal(buildParallelInput('find more'), 'find more');
  assert.deepEqual(
    buildParallelInput('find more', {
      mode: 'more_records',
      exclusions: [{ company: 'Acme' }],
    }),
    { query: 'find more', exclusions: [{ company: 'Acme' }] },
  );
  assert.deepEqual(
    buildParallelInput('enrich', {
      mode: 'enrich_records',
      selectedRecords: selected,
    }),
    {
      query: 'enrich',
      records: [
        { company: 'Acme', city: '' },
        { company: 'Globex', city: 'Boston' },
      ],
    },
  );

  assert.equal(buildFirecrawlPrompt('find more'), 'find more');
  const firecrawlMore = buildFirecrawlPrompt('find more', {
    mode: 'more_records',
    exclusions: [{ company: 'Acme' }],
  });
  assert.match(firecrawlMore, /exclusions/);
  assert.match(firecrawlMore, /Acme/);
  const firecrawlEnrich = buildFirecrawlPrompt('enrich', {
    mode: 'enrich_records',
    selectedRecords: selected,
  });
  assert.match(firecrawlEnrich, /selectedRecords/);
  assert.match(firecrawlEnrich, /Globex/);

  assert.equal(providerHttpError('x', 401, '').kind, 'fatal');
  assert.equal(providerHttpError('x', 403, '').kind, 'fatal');
  assert.equal(providerHttpError('x', 429, '').kind, 'retryable');
  assert.equal(providerHttpError('x', 503, '').kind, 'retryable');
  assert.equal(providerHttpError('x', 400, '').kind, 'correctable');
  assert.equal(
    new SearchProviderError('missing config', 'fatal').kind,
    'fatal',
  );
  for (const message of [
    'EXA_API_KEY is not configured',
    'provider key not set',
    'missing required provider header',
  ]) {
    assert.equal(
      asSearchProviderError(new Error(message), 'Exa').kind,
      'retryable',
      `plain provider error text "${message}" is not reclassified fatal without structured kind/status`,
    );
  }
  assert.equal(
    asSearchProviderError(new SearchProviderError('EXA_API_KEY is not set', 'fatal'), 'Exa')
      .kind,
    'fatal',
    'explicit adapter configuration errors remain fatal by structured kind',
  );
  assert.equal(
    asSearchProviderError(new Error('socket hang up'), 'Parallel').kind,
    'retryable',
  );
}

function testSuccessfulCallBudget(): void {
  const initial = [{ company: 'Acme', website: '', city: '' }];
  const outcomes: ProviderRoundOutcome[] = [
    { successful: false, candidates: [{ company: 'Failed', website: '', city: '' }] },
    { successful: true, candidates: [], continuationId: 'run_a' },
    {
      successful: true,
      candidates: [{ company: 'Globex', website: '', city: '' }],
      continuationId: 'run_b',
    },
    {
      successful: true,
      candidates: [
        { company: ' acme ', website: '', city: '' },
        { company: 'Initech', website: '', city: '' },
      ],
    },
  ];

  const folded = foldProviderRound(
    { records: initial, successfulCalls: 0 },
    outcomes,
    'more_records',
    companies,
    Number.POSITIVE_INFINITY,
  );
  assert.equal(folded.successfulCalls, 3, 'failed calls do not consume budget');
  assert.deepEqual(
    folded.records.map((row) => row.company),
    ['Acme', 'Globex', 'Initech'],
  );
  assert.equal(folded.latestContinuationId, 'run_b');

  const enrichFold = foldProviderRound(
    {
      records: [
        { company: 'Acme', website: '', city: '' },
        { company: 'Globex', website: '', city: '' },
      ],
      successfulCalls: 7,
    },
    [
      { successful: false, candidates: [] },
      {
        successful: true,
        candidates: [{ company: 'Acme', website: '', city: 'Austin' }],
      },
    ],
    'enrich_records',
    companies,
    2,
  );
  assert.equal(enrichFold.successfulCalls, 8);
  assert.equal(enrichFold.records.length, 2);
  assert.equal(enrichFold.records[0].city, 'Austin');

  const preserved = foldProviderRound(
    { records: initial, successfulCalls: 2, latestContinuationId: 'run_old' },
    [
      { successful: false, candidates: [] },
      { successful: false, candidates: [{ company: 'Ignored', website: '', city: '' }] },
    ],
    'more_records',
    companies,
    Number.POSITIVE_INFINITY,
  );
  assert.deepEqual(preserved.records, initial);
  assert.equal(preserved.successfulCalls, 2);
  assert.equal(preserved.latestContinuationId, 'run_old');
}

function testExecutionLock(): void {
  const runId = '00000000-0000-4000-8000-000000000001';
  assert.equal(acquireRunExecution(runId), true);
  assert.equal(acquireRunExecution(runId), false);
  releaseRunExecution(runId);
  assert.equal(acquireRunExecution(runId), true);
  releaseRunExecution(runId);
}

async function testExecutionLockPersistsAcrossModuleReload(): Promise<void> {
  const runId = '00000000-0000-4000-8000-000000000002';
  assert.equal(acquireRunExecution(runId), true);
  try {
    const spec = `../lib/deep-research/execution-lock.ts?reload=${Date.now()}`;
    const reloaded = (await import(spec)) as typeof import('../lib/deep-research/execution-lock');
    assert.equal(
      reloaded.acquireRunExecution(runId),
      false,
      'execution lock state survives a fresh module instance (HMR) via globalThis',
    );
    reloaded.releaseRunExecution(runId);
    assert.equal(acquireRunExecution(runId), true);
    releaseRunExecution(runId);
  } finally {
    releaseRunExecution(runId);
  }
}

async function main(): Promise<void> {
  await testNewRunSplitAbortBeforePersistenceDiscardsDraft();
  testRunModes();
  testFailedEnrichmentRetryPreservesStoredAdditiveFields();
  testRunModeErrorBranches();
  testRunExecutionTargets();
  testMoreRecordsEmptyTableAndTargetGuard();
  testContinuationClarificationUsesVisibleProse();
  testInlineContinuationJsonPreservesReplyText();
  testNewRunHandoffContext();
  await testNewRunSplitCleansUpOnFailure();
  testProviderRequestMapping();
  testSuccessfulCallBudget();
  testExecutionLock();
  await testExecutionLockPersistsAcrossModuleReload();
  console.log('deep-research continuation tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
