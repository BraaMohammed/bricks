/**
 * Focused backend tests for the AI Deep Researcher continuation design.
 *
 * All provider HTTP is mocked; this script never makes a paid call.
 * Run with: npx tsx tests/deep-research-continuation.test.ts
 */

import assert from 'node:assert/strict';
import {
  appendUniqueRecords,
  identityKeyForRecord,
  leftJoinEnrichmentRecords,
  mergeTableRecords,
  normalizeIdentityPart,
  parseOutputSchema,
  selectRecordsForEnrichment,
  validateEnrichmentSchema,
} from '../lib/deep-research/output-schema';
import {
  parseRunMode,
  resolveRunExecution,
  resolveRunSchema,
  resolveRunTargetCount,
  runModeRequiresExistingRecords,
} from '../lib/deep-research/run-mode';
import { normalizeContinuationReply } from '../lib/deep-research/orchestrator';
import {
  buildNewRunGoal,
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
import { exaSearchProvider } from '../lib/deep-research/search-providers/exa';
import { parallelSearchProvider } from '../lib/deep-research/search-providers/parallel';
import {
  acquireRunExecution,
  releaseRunExecution,
} from '../lib/deep-research/execution-lock';
import type { OutputSchema } from '../lib/deep-research/types';

function schemaOf(
  fields: { name: string; description: string }[],
  identityColumns: string[],
): OutputSchema {
  const schema = parseOutputSchema({
    fields,
    identityColumns,
    sampleRows: [],
  });
  assert.ok(schema, 'test schema should parse');
  return schema;
}

const companies = schemaOf(
  [
    { name: 'company', description: 'Company name' },
    { name: 'website', description: 'Official website' },
    { name: 'city', description: 'Headquarters city' },
  ],
  ['company'],
);

const companiesEnriched = schemaOf(
  [
    { name: 'company', description: 'Company name' },
    { name: 'website', description: 'Official website' },
    { name: 'city', description: 'Headquarters city' },
    { name: 'founded', description: 'Founding year' },
  ],
  ['company'],
);

function testIdentityNormalization(): void {
  assert.equal(normalizeIdentityPart('  Acme Corp '), 'acme corp');
  assert.equal(normalizeIdentityPart(''), '');
  assert.equal(normalizeIdentityPart('   '), '');

  assert.equal(
    normalizeIdentityPart('HTTPS://Example.COM/Path/'),
    'https://example.com/Path',
  );
  assert.equal(
    normalizeIdentityPart('https://example.com/Path'),
    'https://example.com/Path',
  );
  // Path case is significant; www is significant (no suffix stripping).
  assert.notEqual(
    normalizeIdentityPart('https://example.com/Path'),
    normalizeIdentityPart('https://example.com/path'),
  );
  assert.notEqual(
    normalizeIdentityPart('https://example.com/Company'),
    normalizeIdentityPart('https://www.example.com/Company'),
  );
  assert.equal(
    normalizeIdentityPart('https://example.com/A?B=1#C'),
    'https://example.com/A?B=1#C',
  );

  assert.equal(
    identityKeyForRecord({ company: '  ACME ', website: '', city: '' }, companies),
    JSON.stringify(['acme']),
  );
  assert.equal(
    identityKeyForRecord({ company: '  ', website: '', city: '' }, companies),
    null,
  );

  const composite = schemaOf(
    [
      { name: 'company', description: 'Company name' },
      { name: 'city', description: 'City' },
    ],
    ['company', 'city'],
  );
  assert.notEqual(
    identityKeyForRecord({ company: 'Acme', city: 'Austin' }, composite),
    identityKeyForRecord({ company: 'Acme', city: 'Boston' }, composite),
  );
  assert.equal(
    identityKeyForRecord({ company: 'Acme', city: '' }, composite),
    null,
  );
}

function testAppendUniqueness(): void {
  const existing = [
    { company: 'Acme', website: 'https://acme.test', city: 'Austin' },
    { company: 'Globex', website: 'https://globex.test', city: 'Boston' },
  ];
  const candidates = [
    { company: ' acme ', website: 'https://other.test', city: 'Dallas' },
    { company: 'Initech', website: 'https://initech.test', city: '' },
    { company: 'Globex', website: 'https://globex.test', city: 'Boston' },
    { company: '', website: 'https://blank.test', city: '' },
    { company: 'Initech', website: 'https://initech.test', city: 'Austin' },
  ];

  const result = appendUniqueRecords(existing, candidates, companies);
  assert.equal(result.records.length, 3);
  assert.deepEqual(result.records[0], existing[0]);
  assert.deepEqual(result.records[1], existing[1]);
  assert.equal(result.records[2].company, 'Initech');
  assert.equal(result.accepted.length, 1);

  const capped = appendUniqueRecords(existing, candidates, companies, 3);
  assert.equal(capped.records.length, 3);
  assert.equal(capped.accepted.length, 1);

  const additional = appendUniqueRecords(existing, candidates, companies, 2);
  assert.equal(additional.records.length, 2, 'target below existing never trims');

  const merged = mergeTableRecords('more_records', existing, candidates, companies, 3);
  assert.deepEqual(merged, result.records);
}

function testEnrichmentJoin(): void {
  const existing = [
    { company: 'Acme', website: 'https://acme.test', city: '' },
    { company: 'Globex', website: 'https://globex.test', city: 'Boston' },
    { company: 'Hooli', website: 'https://hooli.test', city: '' },
    { company: 'Hooli', website: 'https://hooli.test', city: '' },
  ];
  const patches = [
    { company: 'acme', website: '', city: 'Austin', founded: '1999' },
    { company: 'Globex', website: '', city: 'Overwrite' },
    { company: 'Hooli', website: '', city: 'Palo Alto' },
    { company: 'Unknown', website: '', city: 'Nowhere' },
    { company: 'Acme', website: 'https://ignored.test', city: '' },
  ];

  const joined = leftJoinEnrichmentRecords(existing, patches, companies);
  assert.equal(joined.length, existing.length);
  assert.deepEqual(
    joined.map((row) => row.company),
    ['Acme', 'Globex', 'Hooli', 'Hooli'],
  );
  assert.equal(joined[0].city, 'Austin');
  assert.equal(joined[1].city, 'Boston', 'nonblank values are never overwritten');
  assert.equal(joined[2].city, '', 'ambiguous identities are ignored');
  assert.equal(joined[3].city, '', 'ambiguous identities are ignored');
  assert.equal((joined[0] as Record<string, string>).founded, undefined);

  // Patches are never appended as new rows, even for unknown identities.
  assert.equal(joined.some((row) => row.company === 'Unknown'), false);

  assert.deepEqual(
    mergeTableRecords('enrich_records', existing, patches, companies),
    joined,
  );
}

function testEnrichmentSchemaValidation(): void {
  assert.equal(validateEnrichmentSchema(companies, companiesEnriched), null);
  assert.match(
    validateEnrichmentSchema(companies, schemaOf([companies.fields[0]], ['company'])) ??
      '',
    /remove or rename/,
  );

  const repurposed = schemaOf(
    [
      { name: 'company', description: 'Something else' },
      ...companies.fields.slice(1),
    ],
    ['company'],
  );
  assert.match(
    validateEnrichmentSchema(companies, repurposed) ?? '',
    /repurpose/,
  );

  const renamed = schemaOf(
    [
      { name: 'company_name', description: 'Company name' },
      ...companies.fields.slice(1),
    ],
    ['company_name'],
  );
  assert.match(
    validateEnrichmentSchema(companies, renamed) ?? '',
    /remove or rename|Identity Columns/,
  );

  const changedIdentity = schemaOf(companiesEnriched.fields, ['company', 'city']);
  assert.match(
    validateEnrichmentSchema(companies, changedIdentity) ?? '',
    /Identity Columns unchanged/,
  );

  const reordered = schemaOf(
    [companies.fields[1], companies.fields[0], companies.fields[2]],
    ['company'],
  );
  assert.match(
    validateEnrichmentSchema(companies, reordered) ?? '',
    /remove or rename|additive/,
  );
}

function testRunModes(): void {
  assert.equal(parseRunMode(undefined), 'new_run');
  assert.equal(parseRunMode(null), 'new_run');
  assert.equal(parseRunMode('more_records'), 'more_records');
  assert.equal(parseRunMode('enrich_records'), 'enrich_records');
  assert.equal(parseRunMode('other'), null);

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

  // targetCount semantics: additional for more_records, total for new_run,
  // ignored for enrich_records.
  assert.equal(
    resolveRunTargetCount({
      mode: 'more_records',
      existingCount: 5,
      requestedTarget: 3,
      defaultTarget: 20,
      maxRecords: 150,
    }),
    8,
  );
  assert.equal(
    resolveRunTargetCount({
      mode: 'more_records',
      existingCount: 5,
      defaultTarget: 20,
      maxRecords: 150,
    }),
    25,
  );
  assert.equal(
    resolveRunTargetCount({
      mode: 'more_records',
      existingCount: 140,
      requestedTarget: 20,
      defaultTarget: 20,
      maxRecords: 150,
    }),
    150,
  );
  assert.equal(
    resolveRunTargetCount({
      mode: 'more_records',
      existingCount: 160,
      requestedTarget: 20,
      defaultTarget: 20,
      maxRecords: 150,
    }),
    160,
  );
  assert.equal(
    resolveRunTargetCount({
      mode: 'enrich_records',
      existingCount: 5,
      requestedTarget: 100,
      defaultTarget: 20,
      maxRecords: 150,
    }),
    5,
  );
  assert.equal(
    resolveRunTargetCount({
      mode: 'new_run',
      existingCount: 0,
      requestedTarget: 7,
      defaultTarget: 20,
      maxRecords: 150,
    }),
    7,
  );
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

  const overriddenNewRun = resolveRunExecution({
    mode: 'new_run',
    existingCount: 8,
    requestedTarget: 30,
    defaultTarget: 20,
    maxRecords: 150,
    status: 'failed',
    priorExecution: { mode: 'new_run', targetCount: 20 },
  });
  assert.equal(overriddenNewRun.targetCount, 30);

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

function testNewRunHandoffContext(): void {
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
  const handoff = newRunHandoffMessages(turns, 'Starting a new run.', 4);
  assert.deepEqual(
    handoff.map((turn) => turn.content),
    ['turn 16', 'turn 17', 'turn 18', 'turn 19', 'Starting a new run.'],
  );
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
    selectedRecords: [],
  });
  assert.deepEqual(exaMore, {
    query: 'find more',
    input: { exclusion: [{ company: 'Acme' }] },
    previousRunId: 'run_prev',
  });
  const exaEnrich = buildExaInput('enrich', {
    mode: 'enrich_records',
    previousId: 'run_prev',
    exclusions: [],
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
      selectedRecords: [],
    }),
    { query: 'find more', exclusions: [{ company: 'Acme' }] },
  );
  assert.deepEqual(
    buildParallelInput('enrich', {
      mode: 'enrich_records',
      exclusions: [],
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
    selectedRecords: [],
  });
  assert.match(firecrawlMore, /exclusions/);
  assert.match(firecrawlMore, /Acme/);
  const firecrawlEnrich = buildFirecrawlPrompt('enrich', {
    mode: 'enrich_records',
    exclusions: [],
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
  assert.equal(
    asSearchProviderError(new Error('EXA_API_KEY is not configured'), 'Exa')
      .kind,
    'fatal',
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

function testBricksEnrichmentSelection(): void {
  const records = [
    { company: 'Acme', website: 'https://acme.test', city: '' },
    { company: 'Globex', website: 'https://globex.test', city: 'Boston' },
  ];
  assert.deepEqual(
    selectRecordsForEnrichment(records, companies, companies),
    [records[0]],
    'fill-only enrichment selects only rows with blanks',
  );

  const withNewField = [
    { company: 'Acme', website: 'https://acme.test', city: 'Austin' },
    { company: 'Globex', website: 'https://globex.test', city: 'Boston' },
  ];
  assert.equal(
    selectRecordsForEnrichment(withNewField, companiesEnriched, companies).length,
    2,
    'an added field makes every row a target',
  );
}

async function testExaContinuationHttp(): Promise<void> {
  const previousKey = process.env.EXA_API_KEY;
  process.env.EXA_API_KEY = 'test-key';
  const originalFetch = globalThis.fetch;
  let capturedBody: Record<string, unknown> | undefined;

  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<
      string,
      unknown
    >;
    const sse = [
      'event: agent_run.created',
      'data: {"id":"run_exa_1"}',
      '',
      'event: agent_run.completed',
      'data: {"id":"run_exa_1","output":{"structured":{"records":[{"company":"Acme"}]},"text":"done"},"costDollars":{"total":0.1}}',
      '',
    ].join('\n');
    return new Response(sse, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
  }) as typeof fetch;

  try {
    const controller = new AbortController();
    const result = await exaSearchProvider.runSearch({
      prompt: 'find more companies',
      schema: { type: 'object' },
      level: 'medium',
      maxWaitMs: 5_000,
      continuation: {
        mode: 'more_records',
        previousId: 'run_prev',
        exclusions: [{ company: 'Globex' }],
        selectedRecords: [],
      },
      signal: controller.signal,
      onEvent: () => {},
    });

    assert.ok(capturedBody, 'Exa create request was made');
    assert.ok(
      capturedBody.input &&
        typeof capturedBody.input === 'object' &&
        'exclusion' in (capturedBody.input as Record<string, unknown>),
    );
    assert.equal(capturedBody.previousRunId, 'run_prev');
    assert.equal(result.continuationId, 'run_exa_1');
    assert.equal(result.records?.length, 1);
    assert.equal(result.records?.[0].company, 'Acme');
  } finally {
    globalThis.fetch = originalFetch;
    if (previousKey === undefined) delete process.env.EXA_API_KEY;
    else process.env.EXA_API_KEY = previousKey;
  }
}

async function testParallelContinuationHttp(): Promise<void> {
  const previousKey = process.env.PARALLEL_API_KEY;
  process.env.PARALLEL_API_KEY = 'test-key';
  const originalFetch = globalThis.fetch;
  let createBody: Record<string, unknown> | undefined;

  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const target = String(url);
    if (init?.method === 'POST') {
      createBody = JSON.parse(String(init.body ?? '{}')) as Record<
        string,
        unknown
      >;
      return new Response(
        JSON.stringify({ run_id: 'run_par_1', interaction_id: 'int_1' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    assert.match(target, /\/v1\/tasks\/runs\/run_par_1\/events/);
    const sse =
      'event: task_run.state\n' +
      'data: {"type":"task_run.state","run":{"status":"completed","is_active":false},"output":{"content":{"records":[{"company":"Acme"}]}}}\n\n';
    return new Response(sse, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
  }) as typeof fetch;

  try {
    const controller = new AbortController();
    const result = await parallelSearchProvider.runSearch({
      prompt: 'enrich selected rows',
      schema: { type: 'object' },
      level: 'base',
      maxWaitMs: 5_000,
      continuation: {
        mode: 'enrich_records',
        previousId: 'int_prev',
        exclusions: [],
        selectedRecords: [
          { rowIndex: 1, record: { company: 'Acme', city: '' } },
        ],
      },
      signal: controller.signal,
      onEvent: () => {},
    });

    assert.ok(createBody, 'Parallel create request was made');
    assert.equal(createBody.previous_interaction_id, 'int_prev');
    assert.deepEqual(createBody.input, {
      query: 'enrich selected rows',
      records: [{ company: 'Acme', city: '' }],
    });
    assert.equal(result.continuationId, 'int_1');
    assert.equal(result.records?.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousKey === undefined) delete process.env.PARALLEL_API_KEY;
    else process.env.PARALLEL_API_KEY = previousKey;
  }
}

async function main(): Promise<void> {
  testIdentityNormalization();
  testAppendUniqueness();
  testEnrichmentJoin();
  testEnrichmentSchemaValidation();
  testRunModes();
  testRunExecutionTargets();
  testMoreRecordsEmptyTableAndTargetGuard();
  testNewRunHandoffContext();
  testProviderRequestMapping();
  testSuccessfulCallBudget();
  testExecutionLock();
  testBricksEnrichmentSelection();
  await testExaContinuationHttp();
  await testParallelContinuationHttp();
  console.log('deep-research continuation tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
