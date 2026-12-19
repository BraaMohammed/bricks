import assert from 'node:assert/strict';
import { SearchProviderError } from '../lib/deep-research/search-providers/continuation';
import { exaSearchProvider } from '../lib/deep-research/search-providers/exa';
import { firecrawlSearchProvider } from '../lib/deep-research/search-providers/firecrawl';
import { WallClockTimeoutError } from '../lib/deep-research/signals';

const savedEnv = {
  EXA_API_KEY: process.env.EXA_API_KEY,
  FIRECRAWL_KEY: process.env.FIRECRAWL_KEY,
  FIRECRAWL_POLL_INTERVAL_MS: process.env.FIRECRAWL_POLL_INTERVAL_MS,
};
process.env.EXA_API_KEY = 'test-key';
process.env.FIRECRAWL_KEY = 'test-key';
const originalFetch = globalThis.fetch;

function restoreEnv(): void {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  globalThis.fetch = originalFetch;
}

async function testExaPreAbortedDoesNotCallProvider(): Promise<void> {
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  const controller = new AbortController();
  controller.abort();
  try {
    const result = await exaSearchProvider.runSearch({
      prompt: 'Find coffee roasters',
      schema: { type: 'object' },
      level: 'medium',
      maxWaitMs: 5_000,
      signal: controller.signal,
      onEvent: () => {},
    });
    assert.equal(fetchCalls, 0, 'pre-aborted Exa call must not start a paid run');
    assert.equal(result.stopReason, 'stopped');
    assert.equal(result.records, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function testFirecrawlPreAbortedDoesNotCallProvider(): Promise<void> {
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  const controller = new AbortController();
  controller.abort();
  try {
    const result = await firecrawlSearchProvider.runSearch({
      prompt: 'Find coffee roasters',
      schema: { type: 'object' },
      level: 'medium',
      maxWaitMs: 5_000,
      signal: controller.signal,
      onEvent: () => {},
    });
    assert.equal(fetchCalls, 0, 'pre-aborted Firecrawl call must not start a paid job');
    assert.equal(result.stopReason, 'aborted');
    assert.equal(result.records, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function testFirecrawlActiveCreateOuterAbortReturnsPartialStop(): Promise<void> {
  for (const scenario of [
    {
      name: 'client abort',
      abort: (controller: AbortController) =>
        controller.abort(new Error('client stopped during create')),
      expected: 'aborted',
    },
    {
      name: 'wall-clock abort',
      abort: (controller: AbortController) =>
        controller.abort(new WallClockTimeoutError()),
      expected: 'timeout',
    },
  ]) {
    let fetchCalls = 0;
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    globalThis.fetch = (async (
      _input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      fetchCalls += 1;
      markStarted?.();
      return await new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        const fail = () =>
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        if (signal?.aborted) {
          fail();
          return;
        }
        signal?.addEventListener('abort', fail, { once: true });
      });
    }) as typeof fetch;
    const controller = new AbortController();
    try {
      const pending = firecrawlSearchProvider.runSearch({
        prompt: 'Find coffee roasters',
        schema: { type: 'object' },
        level: 'medium',
        maxWaitMs: 5_000,
        signal: controller.signal,
        onEvent: () => {},
      });
      await started;
      scenario.abort(controller);
      const result = await pending;
      assert.equal(fetchCalls, 1, `active create fetch started (${scenario.name})`);
      assert.equal(
        result.stopReason,
        scenario.expected,
        `active Firecrawl create outer abort returns documented partial ${scenario.expected} stop (${scenario.name})`,
      );
      assert.equal(result.records, undefined);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
}

async function testFirecrawlActiveStatusOuterAbortPreservesPartial(): Promise<void> {
  const previousPoll = process.env.FIRECRAWL_POLL_INTERVAL_MS;
  process.env.FIRECRAWL_POLL_INTERVAL_MS = '5';
  const acme = [{ company: 'Acme', website: 'https://acme.test' }];
  const globex = [{ company: 'Globex', website: 'https://globex.test' }];
  try {
    for (const scenario of [
      {
        name: 'client abort',
        abort: (controller: AbortController) =>
          controller.abort(new Error('client stopped during status poll')),
        expected: 'aborted',
      },
      {
        name: 'wall-clock abort',
        abort: (controller: AbortController) =>
          controller.abort(new WallClockTimeoutError()),
        expected: 'timeout',
      },
    ]) {
      let statusCalls = 0;
      let markSecondStatus: (() => void) | undefined;
      const secondStatusStarted = new Promise<void>((resolve) => {
        markSecondStatus = resolve;
      });
      globalThis.fetch = (async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ) => {
        const url = String(input);
        if (url === 'https://api.firecrawl.dev/v2/agent') {
          return new Response(
            JSON.stringify({ success: true, id: 'job_status_abort' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/agent/job_status_abort/trace')) {
          return new Response(
            JSON.stringify({ success: true, id: 'job_status_abort', events: [] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/agent/job_status_abort') && init?.method === 'DELETE') {
          return new Response('{}', { status: 200 });
        }
        if (url.endsWith('/agent/job_status_abort')) {
          statusCalls += 1;
          if (statusCalls === 1) {
            return new Response(
              JSON.stringify({
                success: true,
                status: 'processing',
                partial: { records: acme },
                data: { records: globex },
                creditsUsed: 4,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          markSecondStatus?.();
          return await new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal;
            const fail = () =>
              reject(new DOMException('The operation was aborted.', 'AbortError'));
            if (signal?.aborted) {
              fail();
              return;
            }
            signal?.addEventListener('abort', fail, { once: true });
          });
        }
        throw new Error(`Unexpected Firecrawl status abort URL: ${url}`);
      }) as typeof fetch;
      const controller = new AbortController();
      try {
        const pending = firecrawlSearchProvider.runSearch({
          prompt: 'Find coffee roasters',
          schema: { type: 'object' },
          level: 'medium',
          maxWaitMs: 5_000,
          signal: controller.signal,
          onEvent: () => {},
        });
        await secondStatusStarted;
        scenario.abort(controller);
        const result = await pending;
        assert.equal(statusCalls, 2, `status poll count (${scenario.name})`);
        assert.equal(
          result.stopReason,
          scenario.expected,
          `active Firecrawl status outer abort returns partial ${scenario.expected} stop (${scenario.name})`,
        );
        assert.deepEqual(
          result.records,
          acme,
          `active status abort preserves latest partial ?? data records (${scenario.name})`,
        );
        assert.equal(result.usage?.credits, 4);
      } finally {
        globalThis.fetch = originalFetch;
      }
    }
  } finally {
    if (previousPoll === undefined) delete process.env.FIRECRAWL_POLL_INTERVAL_MS;
    else process.env.FIRECRAWL_POLL_INTERVAL_MS = previousPoll;
  }
}

async function testFirecrawlCreateTimeoutReturnsPartialStop(): Promise<void> {
  let fetchCalls = 0;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    fetchCalls += 1;
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      const fail = () =>
        reject(new DOMException('The operation was aborted.', 'AbortError'));
      if (signal?.aborted) {
        fail();
        return;
      }
      signal?.addEventListener('abort', fail, { once: true });
    });
  }) as typeof fetch;
  try {
    const result = await firecrawlSearchProvider.runSearch({
      prompt: 'Find coffee roasters',
      schema: { type: 'object' },
      level: 'medium',
      maxWaitMs: 200,
      signal: new AbortController().signal,
      onEvent: () => {},
    });
    assert.equal(fetchCalls, 1);
    assert.equal(
      result.stopReason,
      'timeout',
      'a timed-out create request is a partial cap stop, not a thrown provider error',
    );
    assert.equal(result.records, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function testExaPreAbortedWithoutKey(): Promise<void> {
  const previousKey = process.env.EXA_API_KEY;
  delete process.env.EXA_API_KEY;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    return new Response('{}', { status: 200 });
  }) as typeof fetch;
  const controller = new AbortController();
  controller.abort();
  try {
    const result = await exaSearchProvider.runSearch({
      prompt: 'Find coffee roasters',
      schema: { type: 'object' },
      level: 'medium',
      maxWaitMs: 5_000,
      signal: controller.signal,
      onEvent: () => {},
    });
    assert.equal(
      fetchCalls,
      0,
      'pre-aborted Exa call returns before any paid request',
    );
    assert.equal(
      result.stopReason,
      'stopped',
      'pre-abort is checked before EXA_API_KEY configuration lookup',
    );
    assert.equal(result.records, undefined);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousKey === undefined) delete process.env.EXA_API_KEY;
    else process.env.EXA_API_KEY = previousKey;
  }
}

async function testFirecrawlCreditLimitReachedStopsPartially(): Promise<void> {
  process.env.FIRECRAWL_POLL_INTERVAL_MS = '5';
  const acme = [{ company: 'Acme', website: 'https://acme.test' }];
  const globex = [{ company: 'Globex', website: 'https://globex.test' }];
  const cases: Array<{
    name: string;
    partial?: unknown;
    data?: unknown;
    traceOutcome?: string;
    expected: unknown[];
  }> = [
    {
      name: 'no partial or data',
      expected: [],
    },
    {
      name: 'partial present',
      partial: { records: acme },
      expected: acme,
    },
    {
      name: 'data fallback',
      data: { records: globex },
      expected: globex,
    },
    {
      name: 'partial wins over data',
      partial: { records: acme },
      data: { records: globex },
      expected: acme,
    },
    {
      name: 'trace succeeded conflicts with status credit_limit_reached',
      partial: { records: acme },
      traceOutcome: 'succeeded',
      expected: acme,
    },
    {
      name: 'trace completed conflicts with status credit_limit_reached',
      data: { records: globex },
      traceOutcome: 'completed',
      expected: globex,
    },
    {
      name: 'trace failed conflicts with status credit_limit_reached',
      partial: { records: acme },
      traceOutcome: 'failed',
      expected: acme,
    },
  ];
  for (const entry of cases) {
    const traceEvents = entry.traceOutcome
      ? [
          {
            eventId: 'evt_run_finished',
            runId: 'job_credit',
            occurredAt: new Date(0).toISOString(),
            producerSequence: 1,
            agent: {
              id: 'orchestrator',
              role: 'orchestrator',
              name: 'Orchestrator',
            },
            type: 'run.finished',
            outcome: entry.traceOutcome,
            error:
              entry.traceOutcome === 'failed'
                ? { code: 'failed', message: 'conflicting trace failure' }
                : null,
          },
        ]
      : [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://api.firecrawl.dev/v2/agent') {
        return new Response(
          JSON.stringify({ success: true, id: 'job_credit' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/agent/job_credit/trace')) {
        return new Response(
          JSON.stringify({
            success: true,
            id: 'job_credit',
            events: traceEvents,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/agent/job_credit')) {
        return new Response(
          JSON.stringify({
            success: true,
            status: 'failed',
            stopReason: 'credit_limit_reached',
            creditsUsed: 5,
            ...(entry.partial ? { partial: entry.partial } : {}),
            ...(entry.data ? { data: entry.data } : {}),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected Firecrawl URL: ${url}`);
    }) as typeof fetch;
    try {
      const result = await firecrawlSearchProvider.runSearch({
        prompt: 'Find coffee roasters',
        schema: { type: 'object' },
        level: 'medium',
        maxWaitMs: 5_000,
        signal: new AbortController().signal,
        onEvent: () => {},
      });
      assert.equal(
        result.stopReason,
        'credit_limit_reached',
        `status.stopReason is honored even without a trace run.finished event (${entry.name})`,
      );
      assert.deepEqual(
        result.records,
        entry.expected,
        `credit_limit_reached partially preserves partial ?? data, otherwise empty (${entry.name})`,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
}

async function testFirecrawlDocumentedPartialStopReasons(): Promise<void> {
  process.env.FIRECRAWL_POLL_INTERVAL_MS = '5';
  const reasons = [
    'aborted',
    'action_required',
    'cancelled',
    'credit_limit_reached',
    'stopped',
    'timeout',
    'max_wait_timeout',
    'time_limit_reached',
  ];
  for (const [index, reason] of reasons.entries()) {
    const records = [
      {
        company: `Company ${reason}`,
        website: `https://example.test/${reason}`,
      },
    ];
    const usePartial = index % 2 === 0;
    const omitData = reason === 'stopped';
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'https://api.firecrawl.dev/v2/agent') {
        return new Response(
          JSON.stringify({ success: true, id: 'job_partial' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/agent/job_partial/trace')) {
        return new Response(
          JSON.stringify({ success: true, id: 'job_partial', events: [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/agent/job_partial')) {
        return new Response(
          JSON.stringify({
            success: true,
            status: 'completed',
            stopReason: reason,
            creditsUsed: 3,
            ...(!omitData && usePartial ? { partial: { records } } : {}),
            ...(!omitData && !usePartial ? { data: { records } } : {}),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected Firecrawl URL: ${url}`);
    }) as typeof fetch;
    try {
      const result = await firecrawlSearchProvider.runSearch({
        prompt: 'Find coffee roasters',
        schema: { type: 'object' },
        level: 'medium',
        maxWaitMs: 5_000,
        signal: new AbortController().signal,
        onEvent: () => {},
      });
      assert.equal(
        result.stopReason,
        reason,
        `documented partial stop reason ${reason} is preserved on a completed status`,
      );
      assert.deepEqual(
        result.records,
        omitData ? [] : records,
        `partial stop reason ${reason} preserves partial ?? data or empty records`,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
}

async function testFirecrawlAuthAndNonPartialFailures(): Promise<void> {
  for (const status of [401, 403]) {
    globalThis.fetch = (async () =>
      new Response('unauthorized provider', { status })) as typeof fetch;
    try {
      await assert.rejects(
        () =>
          firecrawlSearchProvider.runSearch({
            prompt: 'Find coffee roasters',
            schema: { type: 'object' },
            level: 'medium',
            maxWaitMs: 5_000,
            signal: new AbortController().signal,
            onEvent: () => {},
          }),
        (error: unknown) =>
          error instanceof SearchProviderError &&
          error.kind === 'fatal' &&
          error.httpStatus === status,
        `Firecrawl HTTP ${status} is a fatal provider error`,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  process.env.FIRECRAWL_POLL_INTERVAL_MS = '5';
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === 'https://api.firecrawl.dev/v2/agent') {
      return new Response(
        JSON.stringify({ success: true, id: 'job_failed' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/agent/job_failed/trace')) {
      return new Response(
        JSON.stringify({
          success: true,
          id: 'job_failed',
          events: [
            {
              eventId: 'evt_failed',
              runId: 'job_failed',
              occurredAt: new Date(0).toISOString(),
              producerSequence: 1,
              agent: {
                id: 'orchestrator',
                role: 'orchestrator',
                name: 'Orchestrator',
              },
              type: 'run.finished',
              outcome: 'failed',
              error: { code: 'failed', message: 'agent exploded' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/agent/job_failed')) {
      return new Response(
        JSON.stringify({
          success: true,
          status: 'failed',
          creditsUsed: 1,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected Firecrawl failure URL: ${url}`);
  }) as typeof fetch;
  try {
    await assert.rejects(
      () =>
        firecrawlSearchProvider.runSearch({
          prompt: 'Find coffee roasters',
          schema: { type: 'object' },
          level: 'medium',
          maxWaitMs: 5_000,
          signal: new AbortController().signal,
          onEvent: () => {},
        }),
      (error: unknown) =>
        error instanceof SearchProviderError &&
        error.kind === 'retryable' &&
        /Firecrawl Agent failed: agent exploded/.test(error.message),
      'a non-partial failed Firecrawl run throws a retryable provider error',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function testExaTerminalFlows(): Promise<void> {
  const sse = (frames: Array<[string, unknown]>) =>
    frames
      .map(
        ([event, data]) =>
          `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
      )
      .join('');

  const flow = async (body: string) => {
    globalThis.fetch = (async () =>
      new Response(body, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })) as typeof fetch;
    try {
      return await exaSearchProvider.runSearch({
        prompt: 'Find coffee roasters',
        schema: { type: 'object' },
        level: 'medium',
        maxWaitMs: 5_000,
        signal: new AbortController().signal,
        onEvent: () => {},
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  };

  const completed = await flow(
    sse([
      ['agent_run.created', { id: 'run_exa_ok' }],
      [
        'agent_run.completed',
        {
          id: 'run_exa_ok',
          output: {
            structured: { records: [{ company: 'Acme' }] },
            text: 'done',
          },
          costDollars: { total: 0.1 },
        },
      ],
    ]),
  );
  assert.deepEqual(completed.records, [{ company: 'Acme' }]);
  assert.equal(completed.continuationId, 'run_exa_ok');
  assert.equal(completed.usage?.costUsd, 0.1);

  const cancelled = await flow(
    sse([
      [
        'agent_run.cancelled',
        {
          id: 'run_exa_cancel',
          output: { structured: { records: [{ company: 'Globex' }] } },
          stopReason: 'cancelled',
        },
      ],
    ]),
  );
  assert.deepEqual(cancelled.records, [{ company: 'Globex' }]);
  assert.equal(cancelled.stopReason, 'cancelled');

  await assert.rejects(
    () =>
      flow(
        sse([
          [
            'agent_run.failed',
            { error: { code: 'bad', message: 'agent exploded' } },
          ],
        ]),
      ),
    (error: unknown) =>
      error instanceof SearchProviderError &&
      error.kind === 'retryable' &&
      /Exa Agent failed: bad agent exploded/.test(error.message),
    'agent_run.failed is surfaced as a retryable terminal error',
  );
}

async function testFirecrawlTimeoutBranchesUsePartialThenData(): Promise<void> {
  const previousPoll = process.env.FIRECRAWL_POLL_INTERVAL_MS;
  process.env.FIRECRAWL_POLL_INTERVAL_MS = '500';
  const acme = [{ company: 'Acme', website: 'https://acme.test' }];
  const globex = [{ company: 'Globex', website: 'https://globex.test' }];
  const cases: Array<{
    name: string;
    partial?: unknown;
    data?: unknown;
    expected: unknown[];
  }> = [
    {
      name: 'partial wins over data during polling timeout',
      partial: { records: acme },
      data: { records: globex },
      expected: acme,
    },
    {
      name: 'data fallback during polling timeout',
      data: { records: globex },
      expected: globex,
    },
  ];
  try {
    for (const entry of cases) {
      let pollCalls = 0;
      globalThis.fetch = (async (
        input: RequestInfo | URL,
        init?: RequestInit,
      ) => {
        const url = String(input);
        if (url === 'https://api.firecrawl.dev/v2/agent') {
          return new Response(
            JSON.stringify({ success: true, id: 'job_poll' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/agent/job_poll/trace')) {
          return new Response(
            JSON.stringify({ success: true, id: 'job_poll', events: [] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (url.endsWith('/agent/job_poll')) {
          pollCalls += 1;
          return new Response(
            JSON.stringify({
              success: true,
              status: 'processing',
              creditsUsed: 2,
              ...(entry.partial ? { partial: entry.partial } : {}),
              ...(entry.data ? { data: entry.data } : {}),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        throw new Error(`Unexpected Firecrawl polling URL: ${url}`);
      }) as typeof fetch;
      try {
        const result = await firecrawlSearchProvider.runSearch({
          prompt: 'Find coffee roasters',
          schema: { type: 'object' },
          level: 'medium',
          maxWaitMs: 120,
          signal: new AbortController().signal,
          onEvent: () => {},
        });
        assert.equal(result.stopReason, 'timeout');
        assert.deepEqual(
          result.records,
          entry.expected,
          `polling timeout uses partial ?? data (${entry.name})`,
        );
        assert.ok(pollCalls >= 1);
      } finally {
        globalThis.fetch = originalFetch;
      }
    }
  } finally {
    if (previousPoll === undefined) delete process.env.FIRECRAWL_POLL_INTERVAL_MS;
    else process.env.FIRECRAWL_POLL_INTERVAL_MS = previousPoll;
  }
}

async function testFirecrawlQuietPollDeadlinePreservesPartialStop(): Promise<void> {
  const previousPoll = process.env.FIRECRAWL_POLL_INTERVAL_MS;
  process.env.FIRECRAWL_POLL_INTERVAL_MS = '500';
  const acme = [{ company: 'Acme', website: 'https://acme.test' }];
  const globex = [{ company: 'Globex', website: 'https://globex.test' }];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === 'https://api.firecrawl.dev/v2/agent') {
      return new Response(
        JSON.stringify({ success: true, id: 'job_credit_poll' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/agent/job_credit_poll/trace')) {
      return new Response(
        JSON.stringify({ success: true, id: 'job_credit_poll', events: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/agent/job_credit_poll')) {
      return new Response(
        JSON.stringify({
          success: true,
          status: 'failed',
          stopReason: 'credit_limit_reached',
          partial: { records: acme },
          data: { records: globex },
          creditsUsed: 5,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected quiet-poll URL: ${url}`);
  }) as typeof fetch;
  try {
    const result = await firecrawlSearchProvider.runSearch({
      prompt: 'Find coffee roasters',
      schema: { type: 'object' },
      level: 'medium',
      maxWaitMs: 120,
      signal: new AbortController().signal,
      onEvent: () => {},
    });
    assert.equal(
      result.stopReason,
      'credit_limit_reached',
      'polling deadline during quiet polls preserves established partial stopReason',
    );
    assert.deepEqual(result.records, acme);
    assert.equal(result.usage?.credits, 5);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousPoll === undefined) delete process.env.FIRECRAWL_POLL_INTERVAL_MS;
    else process.env.FIRECRAWL_POLL_INTERVAL_MS = previousPoll;
  }
}

async function main(): Promise<void> {
  try {
    await testExaPreAbortedDoesNotCallProvider();
    await testExaPreAbortedWithoutKey();
    await testFirecrawlPreAbortedDoesNotCallProvider();
    await testFirecrawlActiveCreateOuterAbortReturnsPartialStop();
    await testFirecrawlActiveStatusOuterAbortPreservesPartial();
    await testFirecrawlCreateTimeoutReturnsPartialStop();
    await testFirecrawlCreditLimitReachedStopsPartially();
    await testFirecrawlDocumentedPartialStopReasons();
    await testFirecrawlAuthAndNonPartialFailures();
    await testFirecrawlTimeoutBranchesUsePartialThenData();
    await testFirecrawlQuietPollDeadlinePreservesPartialStop();
    await testExaTerminalFlows();
    console.log('deep-research provider adapter tests passed');
  } finally {
    restoreEnv();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
