import assert from 'node:assert/strict';
import {
  NEW_RUN_REPLACEMENT_CONFIRM,
  autoRunRequestForReply,
  processChatCompletion,
} from '../src/lib/deepResearch/chatReply';
import {
  DISCARD_DRAFT_FAILED_DESCRIPTION,
  DISCARD_DRAFT_FAILED_TITLE,
  discardDraftRunWithNotice,
} from '../src/lib/deepResearch/draftDiscard';
import {
  isCompletedZeroRecordRun,
  useDeepResearchStore,
  type DeepResearchState,
} from '../src/stores/useDeepResearchStore';

const schema = {
  fields: [
    { name: 'company', description: 'Company name' },
    { name: 'website', description: 'Company website' },
  ],
  identityColumns: ['company'],
  sampleRows: [
    { company: 'Example Co 1', website: 'https://example-1.test' },
    { company: 'Example Co 2', website: 'https://example-2.test' },
    { company: 'Example Co 3', website: 'https://example-3.test' },
  ],
};

function sseResponse(events: unknown[]): Response {
  const body = events
    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join('');
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

async function testInitialChatStartsRunAndKeepsUserGoal(): Promise<void> {
  useDeepResearchStore.setState({
    phase: 'idle',
    runId: null,
    messages: [],
    outputSchema: null,
    records: [],
    totalRecords: null,
    isSendingChat: false,
    error: null,
  });

  const newRunId = '33333333-3333-4333-8333-333333333333';
  const proposalText = 'Here is the proposed schema.';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    sseResponse([
      {
        event: 'clarifier_token_delta',
        text: proposalText,
      },
      {
        event: 'chat_done',
        runId: newRunId,
        reply: {
          kind: 'output_schema_proposal',
          text: proposalText,
          outputSchema: schema,
        },
      },
    ])) as typeof fetch;

  try {
    const completion =
      await useDeepResearchStore
        .getState()
        .sendClarificationMessage('Find coffee roasters');
    assert.ok(completion);
    const state = useDeepResearchStore.getState();
    assert.equal(
      state.runId,
      newRunId,
      'the first chat turn must adopt the run id created by the backend',
    );
    assert.deepEqual(
      state.messages,
      [
        { role: 'user', content: 'Find coffee roasters' },
        { role: 'assistant', content: proposalText },
      ],
      'initial chat keeps the user goal alongside the assistant proposal',
    );
    assert.equal(state.phase, 'schema_review');
  } finally {
    globalThis.fetch = originalFetch;
    useDeepResearchStore.setState({
      phase: 'idle',
      runId: null,
      messages: [],
      outputSchema: null,
      records: [],
      totalRecords: null,
      isSendingChat: false,
      error: null,
    });
  }
}

async function testNewRunCancellationLeavesConversationUntouched(): Promise<void> {
  const originalMessages = [
    { role: 'user' as const, content: 'Find coffee roasters' },
    { role: 'assistant' as const, content: 'Here is the proposed schema.' },
  ];
  const completedRun: Partial<DeepResearchState> = {
    phase: 'schema_review',
    runId: '11111111-1111-4111-8111-111111111111',
    messages: originalMessages,
    outputSchema: schema,
    records: [{ company: 'Acme Coffee', website: 'https://acme.test' }],
    totalRecords: 1,
    error: null,
  };
  useDeepResearchStore.setState(completedRun);

  const newRunMessages = [
    ...originalMessages,
    { role: 'user' as const, content: 'Do the same for Germany' },
    {
      role: 'assistant' as const,
      content: 'Here is the proposed schema for Germany.',
    },
  ];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    sseResponse([
      {
        event: 'clarifier_token_delta',
        text: "I'll start a separate run for Germany.",
      },
      {
        event: 'chat_done',
        runId: '22222222-2222-4222-8222-222222222222',
        reply: {
          kind: 'output_schema_proposal',
          text: 'Here is the proposed schema for Germany.',
          outputSchema: schema,
        },
        messages: newRunMessages,
      },
    ])) as typeof fetch;

  try {
    const completion =
      await useDeepResearchStore
        .getState()
        .sendClarificationMessage('Do the same for Germany');
    assert.ok(completion, 'completion should be returned');
    assert.equal(
      completion.runId,
      '22222222-2222-4222-8222-222222222222',
    );

    const state = useDeepResearchStore.getState();
    assert.equal(
      state.runId,
      completedRun.runId,
      'the visible table still belongs to the old run until confirmed',
    );
    assert.deepEqual(
      state.messages,
      originalMessages,
      'cancelling the new-run confirmation must leave the conversation unchanged',
    );
    assert.deepEqual(state.records, completedRun.records);
    assert.equal(state.isSendingChat, false);
  } finally {
    globalThis.fetch = originalFetch;
    useDeepResearchStore.setState({
      phase: 'idle',
      runId: null,
      messages: [],
      outputSchema: null,
      records: [],
      totalRecords: null,
      isSendingChat: false,
      error: null,
    });
  }
}

async function testServerSnapshotIsAuthoritative(): Promise<void> {
  useDeepResearchStore.setState({
    phase: 'researching',
    runId: '44444444-4444-4444-8444-444444444444',
    outputSchema: schema,
    records: [
      { company: 'Acme', website: 'https://old.test' },
      { company: 'Globex', website: '' },
    ],
    runMode: 'enrich_records',
  });
  const serverSnapshot = [
    { company: 'Globex', website: 'https://new.test' },
    { company: 'Acme', website: 'https://acme.test' },
    { company: 'Initech', website: 'https://initech.test' },
  ];
  useDeepResearchStore
    .getState()
    .applyEvent({ event: 'table_records_ready', records: serverSnapshot });
  assert.deepEqual(
    useDeepResearchStore.getState().records,
    serverSnapshot,
    'the frontend displays the server full-table snapshot without local merge or reordering',
  );

  // Even a retry snapshot that replaces the table is accepted as-is.
  const retrySnapshot = [{ company: 'Acme', website: 'https://retry.test' }];
  useDeepResearchStore
    .getState()
    .applyEvent({ event: 'table_records_ready', records: retrySnapshot });
  assert.deepEqual(useDeepResearchStore.getState().records, retrySnapshot);

  useDeepResearchStore.setState({
    phase: 'idle',
    runId: null,
    records: [],
    outputSchema: null,
    runMode: 'new_run',
  });
}

function testAutoRunRequestMapping(): void {
  assert.deepEqual(
    autoRunRequestForReply({
      kind: 'more_records',
      text: 'more',
      additionalCount: 3,
    }),
    { mode: 'more_records', targetCount: 3 },
  );
  assert.deepEqual(
    autoRunRequestForReply({ kind: 'more_records', text: 'more' }),
    { mode: 'more_records' },
  );
  assert.deepEqual(
    autoRunRequestForReply({
      kind: 'enrich_records',
      text: 'enrich',
      outputSchema: schema,
    }),
    { mode: 'enrich_records' },
  );
  assert.equal(
    autoRunRequestForReply({ kind: 'clarification', text: 'which country?' }),
    null,
  );
  assert.equal(
    autoRunRequestForReply({
      kind: 'output_schema_proposal',
      text: 'proposal',
      outputSchema: schema,
    }),
    null,
  );
}

async function testPageLevelChatCompletionFlows(): Promise<void> {
  const oldRunId = '12121212-1212-4212-8212-121212121212';
  const draftRunId = '34343434-3434-4434-8434-343434343434';
  const newRunCompletion = {
    runId: draftRunId,
    reply: {
      kind: 'output_schema_proposal' as const,
      text: 'New run proposal',
      outputSchema: schema,
    },
    messages: [
      { role: 'user' as const, content: 'Do Germany' },
      { role: 'assistant' as const, content: 'New run proposal' },
    ],
  };

  const discarded: string[] = [];
  const notices: Array<{ title: string }> = [];
  let confirmedMessage = '';
  let activated = 0;
  let autoRuns = 0;
  const dismissed = await processChatCompletion(newRunCompletion, {
    current: {
      runId: oldRunId,
      records: [{ company: 'Acme', website: 'https://acme.test' }],
    },
    confirm: (message) => {
      confirmedMessage = message;
      return false;
    },
    discardDraftRun: async (id) => {
      discarded.push(id);
      return false;
    },
    notifyDiscardFailure: (notice) => notices.push(notice),
    activateNewRun: () => {
      activated += 1;
    },
    startRun: () => {
      autoRuns += 1;
    },
  });
  assert.equal(dismissed, 'dismissed');
  assert.equal(confirmedMessage, NEW_RUN_REPLACEMENT_CONFIRM);
  assert.deepEqual(discarded, [draftRunId]);
  assert.equal(notices.length, 1);
  assert.equal(activated, 0);
  assert.equal(autoRuns, 0);

  let acceptedCompletion: unknown;
  const accepted = await processChatCompletion(newRunCompletion, {
    current: {
      runId: oldRunId,
      records: [{ company: 'Acme', website: 'https://acme.test' }],
    },
    confirm: () => true,
    discardDraftRun: async () => true,
    notifyDiscardFailure: () => {},
    activateNewRun: (completion) => {
      acceptedCompletion = completion;
    },
    startRun: () => {
      autoRuns += 1;
    },
  });
  assert.equal(accepted, 'accepted');
  assert.equal(acceptedCompletion, newRunCompletion);
  assert.equal(autoRuns, 0);

  const starts: Array<[string, number | undefined]> = [];
  const moreOutcome = await processChatCompletion(
    {
      runId: oldRunId,
      reply: {
        kind: 'more_records',
        text: 'Find more',
        additionalCount: 4,
      },
    },
    {
      current: { runId: oldRunId, records: [] },
      confirm: () => true,
      discardDraftRun: async () => true,
      notifyDiscardFailure: () => {},
      activateNewRun: () => {},
      startRun: (mode, targetCount) => {
        starts.push([mode, targetCount]);
      },
    },
  );
  assert.equal(moreOutcome, 'auto_run');
  const enrichOutcome = await processChatCompletion(
    {
      runId: oldRunId,
      reply: {
        kind: 'enrich_records',
        text: 'Enrich',
        outputSchema: schema,
      },
    },
    {
      current: { runId: oldRunId, records: [] },
      confirm: () => true,
      discardDraftRun: async () => true,
      notifyDiscardFailure: () => {},
      activateNewRun: () => {},
      startRun: (mode, targetCount) => {
        starts.push([mode, targetCount]);
      },
    },
  );
  assert.equal(enrichOutcome, 'auto_run');
  assert.deepEqual(starts, [
    ['more_records', 4],
    ['enrich_records', undefined],
  ]);

  const noneOutcome = await processChatCompletion(
    {
      runId: oldRunId,
      reply: { kind: 'clarification', text: 'Which country?' },
    },
    {
      current: { runId: oldRunId, records: [] },
      confirm: () => true,
      discardDraftRun: async () => true,
      notifyDiscardFailure: () => {},
      activateNewRun: () => {},
      startRun: () => {
        autoRuns += 1;
      },
    },
  );
  assert.equal(noneOutcome, 'none');
  assert.equal(autoRuns, 0);
}

async function testDismissDiscardFailureShowsToast(): Promise<void> {
  const notices: Array<{
    title: string;
    description: string;
    variant?: string;
  }> = [];
  const discardFailed = await discardDraftRunWithNotice(
    '55555555-5555-4555-8555-555555555555',
    async () => false,
    (notice) => notices.push(notice),
  );
  assert.equal(discardFailed, false);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].title, DISCARD_DRAFT_FAILED_TITLE);
  assert.equal(notices[0].description, DISCARD_DRAFT_FAILED_DESCRIPTION);
  assert.equal(notices[0].variant, 'destructive');

  const successNotices: typeof notices = [];
  const discarded = await discardDraftRunWithNotice(
    '55555555-5555-4555-8555-555555555555',
    async () => true,
    (notice) => successNotices.push(notice),
  );
  assert.equal(discarded, true);
  assert.equal(
    successNotices.length,
    0,
    'successful draft discard shows no failure toast',
  );

  const missingIdNotices: typeof notices = [];
  assert.equal(
    await discardDraftRunWithNotice(
      null,
      async () => true,
      (notice) => missingIdNotices.push(notice),
    ),
    false,
  );
  assert.equal(missingIdNotices.length, 0);
}

async function testContinuationSnapshotAndStopUpdateBannerTotal(): Promise<void> {
  const oldRecords = Array.from({ length: 5 }, (_, index) => ({
    company: `Old Co ${index + 1}`,
    website: `https://old-${index + 1}.test`,
  }));
  const newRecords = [
    ...oldRecords,
    { company: 'New Co 6', website: 'https://new-6.test' },
    { company: 'New Co 7', website: 'https://new-7.test' },
  ];
  useDeepResearchStore.setState({
    phase: 'researching',
    runId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    outputSchema: schema,
    records: oldRecords,
    totalRecords: 5,
    runMode: 'more_records',
    targetCount: 2,
    transcript: [],
    error: null,
  });
  useDeepResearchStore
    .getState()
    .applyEvent({ event: 'table_records_ready', records: newRecords });
  const afterSnapshot = useDeepResearchStore.getState();
  assert.equal(
    afterSnapshot.totalRecords,
    7,
    'a continuation snapshot updates the authoritative total shown in the banner',
  );
  afterSnapshot.stopRun();
  const stopped = useDeepResearchStore.getState();
  assert.equal(
    stopped.phase,
    'failed',
    'stopping a continuation ends in the explicit failed/stopped state',
  );
  assert.equal(stopped.runStatus, 'failed');
  assert.match(String(stopped.error), /stopped by the user/i);
  assert.match(String(stopped.error), /7 records/i);
  assert.equal(
    stopped.records.length,
    7,
    'partial Records remain available after stopping a continuation',
  );
  const doneCount =
    stopped.totalRecords !== null ? stopped.totalRecords : stopped.records.length;
  assert.equal(
    doneCount,
    7,
    'stopping a continuation keeps the banner and table counts aligned',
  );
  useDeepResearchStore.setState({
    phase: 'idle',
    runId: null,
    records: [],
    outputSchema: null,
    totalRecords: null,
    transcript: [],
    error: null,
    runMode: 'new_run',
    targetCount: null,
  });
}

async function testContinuationWallClockCapWiresCompletionAndBanner(): Promise<void> {
  const records = [
    { company: 'Acme', website: 'https://acme.test' },
    { company: 'Globex', website: 'https://globex.test' },
  ];
  useDeepResearchStore.setState({
    phase: 'researching',
    runId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    runStatus: 'active',
    outputSchema: schema,
    records,
    totalRecords: records.length,
    runMode: 'more_records',
    targetCount: 2,
    capReached: false,
    orchestratorFailed: false,
    transcript: [],
    error: null,
  });
  useDeepResearchStore.getState().applyEvent({
    event: 'deep_research_completed',
    totalRecords: records.length,
    capReached: true,
  });
  const completed = useDeepResearchStore.getState();
  assert.equal(completed.phase, 'results_review');
  assert.equal(completed.runStatus, 'completed');
  assert.equal(
    completed.capReached,
    true,
    'a continuation wall-clock completion wires capReached to the UI banner state',
  );
  assert.equal(
    completed.orchestratorFailed,
    false,
    'wall-clock completion is not labeled as an Orchestrator failure',
  );
  assert.equal(completed.totalRecords, records.length);
  useDeepResearchStore.setState({
    phase: 'idle',
    runId: null,
    runStatus: 'active',
    records: [],
    outputSchema: null,
    totalRecords: null,
    transcript: [],
    error: null,
    runMode: 'new_run',
    targetCount: null,
    capReached: false,
    orchestratorFailed: false,
  });
}

async function testCompletedZeroRecordRunCannotApproveNewRun(): Promise<void> {
  const runId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  useDeepResearchStore.setState({
    phase: 'schema_review',
    runStatus: 'active',
    runId,
    messages: [
      { role: 'user', content: 'Find coffee roasters' },
      { role: 'assistant', content: 'Proposed schema.' },
    ],
    outputSchema: schema,
    records: [],
    totalRecords: null,
    isSendingChat: false,
    error: null,
  });
  useDeepResearchStore
    .getState()
    .applyEvent({ event: 'deep_research_completed', totalRecords: 0 });
  const completed = useDeepResearchStore.getState();
  assert.equal(completed.runStatus, 'completed');
  assert.equal(
    isCompletedZeroRecordRun(completed),
    true,
    'UI detects a completed zero-record run and hides the approve editor',
  );

  completed.continueChatting();
  const inReview = useDeepResearchStore.getState();
  assert.equal(inReview.phase, 'schema_review');
  assert.equal(isCompletedZeroRecordRun(inReview), true);
  assert.equal(
    inReview.startRun(),
    false,
    'completed zero-record approve cannot call default new_run -> 409',
  );
  const guarded = useDeepResearchStore.getState();
  assert.equal(guarded.runStatus, 'completed');
  assert.match(guarded.error ?? '', /completed with no Records/i);

  useDeepResearchStore.setState({
    phase: 'idle',
    runStatus: 'idle',
    runId: null,
    messages: [],
    outputSchema: null,
    records: [],
    totalRecords: null,
    isSendingChat: false,
    error: null,
  });
}

async function testDiscardDraftRunCallsDelete(): Promise<void> {
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method?: string }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: typeof input === 'string' ? input : input.toString(),
      method: init?.method,
    });
    return new Response(JSON.stringify({ discarded: true }), { status: 200 });
  }) as typeof fetch;
  try {
    const ok = await useDeepResearchStore
      .getState()
      .discardDraftRun('55555555-5555-4555-8555-555555555555');
    assert.equal(ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'DELETE');
    assert.match(
      calls[0].url,
      /\/api\/deep-research\/runs\/55555555-5555-4555-8555-555555555555$/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: 'not found' }), { status: 404 })) as typeof fetch;
  try {
    assert.equal(
      await useDeepResearchStore
        .getState()
        .discardDraftRun('55555555-5555-4555-8555-555555555555'),
      false,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  globalThis.fetch = (async () => {
    throw new Error('network down');
  }) as typeof fetch;
  try {
    assert.equal(
      await useDeepResearchStore
        .getState()
        .discardDraftRun('55555555-5555-4555-8555-555555555555'),
      false,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function testChatConflictDisplaysBackendGuidance(): Promise<void> {
  const runId = '77777777-7777-4777-8777-777777777777';
  const originalMessages = [
    { role: 'user' as const, content: 'Find coffee roasters' },
    { role: 'assistant' as const, content: 'Old proposal' },
  ];
  useDeepResearchStore.setState({
    phase: 'schema_review',
    runId,
    messages: originalMessages,
    outputSchema: schema,
    isSendingChat: false,
    error: null,
  });
  const guidance =
    'This completed Deep Research Run has a missing or invalid Output Schema and cannot continue. Start a new run instead.';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: guidance }), {
      status: 409,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
  try {
    const result = await useDeepResearchStore
      .getState()
      .sendClarificationMessage('Find 2 more');
    assert.equal(result, null);
    const state = useDeepResearchStore.getState();
    assert.equal(
      state.error,
      guidance,
      'the frontend displays the backend continuation-safe 409 guidance',
    );
    assert.equal(state.isSendingChat, false);
    assert.equal(state.runId, runId);
    assert.equal(state.phase, 'schema_review');
  } finally {
    globalThis.fetch = originalFetch;
  }

  globalThis.fetch = (async () =>
    new Response('upstream error', { status: 500 })) as typeof fetch;
  try {
    const result = await useDeepResearchStore
      .getState()
      .sendClarificationMessage('Find 3 more');
    assert.equal(result, null);
    assert.equal(
      useDeepResearchStore.getState().error,
      'The Orchestrator chat request failed (500).',
      'a non-JSON error body falls back to the status message',
    );
  } finally {
    globalThis.fetch = originalFetch;
    useDeepResearchStore.setState({
      phase: 'idle',
      runId: null,
      messages: [],
      outputSchema: null,
      records: [],
      totalRecords: null,
      isSendingChat: false,
      error: null,
    });
  }
}

async function testActivateNewRunSwitchesAndPreservesSettings(): Promise<void> {
  useDeepResearchStore.setState({
    phase: 'results_review',
    runId: '88888888-8888-4888-8888-888888888888',
    messages: [{ role: 'assistant', content: 'old reply' }],
    outputSchema: schema,
    records: [{ company: 'Old Co', website: 'https://old.test' }],
    totalRecords: 1,
    model: 'custom-model',
    searchProvider: 'exa',
    maxSearches: 5,
    providerLevel: { exa: 'deep' },
    error: 'old error',
  });
  const newRunId = '99999999-9999-4999-8999-999999999999';
  const newMessages = [
    { role: 'user' as const, content: 'Do the same for Germany' },
    { role: 'assistant' as const, content: 'Here is the proposal.' },
  ];
  useDeepResearchStore.getState().activateNewRun({
    runId: newRunId,
    messages: newMessages,
    reply: {
      kind: 'output_schema_proposal',
      text: 'Here is the proposal.',
      outputSchema: schema,
    },
  });
  const state = useDeepResearchStore.getState();
  assert.equal(state.runId, newRunId);
  assert.deepEqual(state.messages, newMessages);
  assert.deepEqual(state.outputSchema, schema);
  assert.equal(state.phase, 'schema_review');
  assert.deepEqual(state.records, []);
  assert.equal(state.totalRecords, null);
  assert.equal(state.error, null);
  assert.equal(state.model, 'custom-model');
  assert.equal(state.searchProvider, 'exa');
  assert.equal(state.maxSearches, 5);
  assert.deepEqual(state.providerLevel, { exa: 'deep' });

  useDeepResearchStore.getState().activateNewRun({
    runId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    reply: { kind: 'clarification', text: 'Which country?' },
  });
  const clarified = useDeepResearchStore.getState();
  assert.equal(clarified.phase, 'clarifying');
  assert.equal(clarified.outputSchema, null);
  assert.deepEqual(clarified.messages, [
    { role: 'assistant', content: 'Which country?' },
  ]);
  assert.equal(clarified.model, 'custom-model');
  assert.equal(clarified.searchProvider, 'exa');
  assert.equal(clarified.maxSearches, 5);
  assert.deepEqual(clarified.providerLevel, { exa: 'deep' });

  useDeepResearchStore.getState().resetRun();
  const reset = useDeepResearchStore.getState();
  assert.equal(reset.runId, null);
  assert.equal(reset.model, 'custom-model');
  assert.equal(reset.searchProvider, 'exa');
  assert.equal(reset.maxSearches, 5);
  assert.deepEqual(reset.providerLevel, { exa: 'deep' });
}

async function testDismissNewRunLeavesConversationAndDeletesDraft(): Promise<void> {
  const oldRunId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const oldMessages = [
    { role: 'user' as const, content: 'Find coffee roasters' },
    { role: 'assistant' as const, content: 'Old proposal' },
  ];
  const oldRecords = [{ company: 'Acme', website: 'https://acme.test' }];
  useDeepResearchStore.setState({
    phase: 'schema_review',
    runId: oldRunId,
    messages: oldMessages,
    outputSchema: schema,
    records: oldRecords,
    totalRecords: 1,
    isSendingChat: false,
    error: null,
  });
  const draftRunId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method?: string }> = [];
  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const url = typeof input === 'string' ? input : input.toString();
    calls.push({ url, method: init?.method });
    if (url.endsWith('/chat')) {
      return sseResponse([
        {
          event: 'chat_done',
          runId: draftRunId,
          reply: {
            kind: 'output_schema_proposal',
            text: 'Germany proposal.',
            outputSchema: schema,
          },
          messages: [
            ...oldMessages,
            { role: 'user', content: 'Do the same for Germany' },
            { role: 'assistant', content: 'Germany proposal.' },
          ],
        },
      ]);
    }
    if (url.endsWith(`/runs/${draftRunId}`)) {
      return new Response(JSON.stringify({ discarded: true }), { status: 200 });
    }
    throw new Error(`Unexpected URL: ${url}`);
  }) as typeof fetch;
  try {
    const completion = await useDeepResearchStore
      .getState()
      .sendClarificationMessage('Do the same for Germany');
    assert.ok(completion);
    assert.equal(completion.runId, draftRunId);
    assert.equal(useDeepResearchStore.getState().runId, oldRunId);
    assert.deepEqual(useDeepResearchStore.getState().messages, oldMessages);
    assert.deepEqual(useDeepResearchStore.getState().records, oldRecords);
    assert.equal(
      await useDeepResearchStore.getState().discardDraftRun(draftRunId),
      true,
    );
    assert.equal(calls[1].method, 'DELETE');
    assert.match(calls[1].url, new RegExp(`/runs/${draftRunId}$`));
    const state = useDeepResearchStore.getState();
    assert.equal(state.runId, oldRunId);
    assert.deepEqual(state.messages, oldMessages);
    assert.deepEqual(state.records, oldRecords);
  } finally {
    globalThis.fetch = originalFetch;
    useDeepResearchStore.setState({
      phase: 'idle',
      runId: null,
      messages: [],
      outputSchema: null,
      records: [],
      totalRecords: null,
      isSendingChat: false,
      error: null,
    });
  }
}

async function testLegacyZeroIdentityMoreRecordsStartAllowed(): Promise<void> {
  const legacySchema = { ...schema, identityColumns: [] };
  useDeepResearchStore.setState({
    phase: 'schema_review',
    runId: '66666666-6666-4666-8666-666666666666',
    outputSchema: legacySchema,
    messages: [
      { role: 'user', content: 'Find coffee roasters' },
      { role: 'assistant', content: 'Old schema' },
    ],
    records: [{ company: 'Acme Coffee', website: 'https://acme.test' }],
    isSendingChat: false,
    error: null,
  });

  const started = useDeepResearchStore
    .getState()
    .startRun('more_records', 2);
  assert.equal(
    started,
    true,
    'legacy zero-identity more_records continuation must be allowed',
  );
  assert.equal(useDeepResearchStore.getState().phase, 'researching');
  assert.equal(useDeepResearchStore.getState().runMode, 'more_records');
  assert.equal(useDeepResearchStore.getState().targetCount, 2);

  useDeepResearchStore.setState({
    phase: 'schema_review',
    runId: '66666666-6666-4666-8666-666666666666',
    outputSchema: legacySchema,
    messages: [],
    records: [{ company: 'Acme Coffee', website: 'https://acme.test' }],
    error: null,
  });
  assert.equal(
    useDeepResearchStore.getState().startRun('new_run'),
    false,
    'new_run still requires an Identity Column',
  );
  assert.match(useDeepResearchStore.getState().error ?? '', /unique key/i);
}

async function main(): Promise<void> {
  await testLegacyZeroIdentityMoreRecordsStartAllowed();
  await testInitialChatStartsRunAndKeepsUserGoal();
  await testNewRunCancellationLeavesConversationUntouched();
  await testServerSnapshotIsAuthoritative();
  await testContinuationSnapshotAndStopUpdateBannerTotal();
  await testContinuationWallClockCapWiresCompletionAndBanner();
  await testCompletedZeroRecordRunCannotApproveNewRun();
  await testDiscardDraftRunCallsDelete();
  testAutoRunRequestMapping();
  await testPageLevelChatCompletionFlows();
  await testDismissDiscardFailureShowsToast();
  await testChatConflictDisplaysBackendGuidance();
  await testActivateNewRunSwitchesAndPreservesSettings();
  await testDismissNewRunLeavesConversationAndDeletesDraft();
  console.log('deep-research store tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
