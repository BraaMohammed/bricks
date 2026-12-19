import type { OutputSchema, ResearchRecord } from '../../lib/deep-research/types';

export interface LlmStubOptions {
  schema?: OutputSchema;
  enrichedSchema?: OutputSchema;
  initialRecords?: ResearchRecord[];
  moreRecords?: ResearchRecord[];
  enrichPatches?: ResearchRecord[];
  additionalCount?: number;
}

export interface LlmStubCall {
  kind: string;
  url: string;
  body: Record<string, unknown>;
}

const defaultSchema: OutputSchema = {
  fields: [
    { name: 'company', description: 'Company name' },
    { name: 'website', description: 'Company website' },
  ],
  identityColumns: ['company'],
  sampleRows: [
    { company: 'Example 1', website: 'https://example-1.test' },
    { company: 'Example 2', website: 'https://example-2.test' },
    { company: 'Example 3', website: 'https://example-3.test' },
  ],
};

const defaultEnrichedSchema: OutputSchema = {
  fields: [
    ...defaultSchema.fields,
    { name: 'founded', description: 'Founding year' },
  ],
  identityColumns: ['company'],
  sampleRows: defaultSchema.sampleRows.map((row) => ({ ...row, founded: '2000' })),
};

const defaultRecords: ResearchRecord[] = [
  { company: 'Acme', website: 'https://acme.test' },
  { company: 'Globex', website: 'https://globex.test' },
];

const defaultMore: ResearchRecord[] = [
  { company: 'Initech', website: 'https://initech.test' },
];

const defaultPatches: ResearchRecord[] = [
  { company: 'Acme', founded: '1998' },
  { company: 'Globex', founded: '2001' },
];

function contentText(body: Record<string, unknown>, role: string): string[] {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  return messages
    .filter((message) => {
      const record = message as { role?: unknown };
      return record.role === role;
    })
    .map((message) => String((message as { content?: unknown }).content ?? ''));
}

function lastUserText(body: Record<string, unknown>): string {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index] as { role?: unknown; content?: unknown };
    if (message.role === 'user') return String(message.content ?? '');
  }
  return '';
}

function toolNames(body: Record<string, unknown>): string[] {
  const tools = Array.isArray(body.tools) ? body.tools : [];
  return tools.map((tool) => {
    const record = tool as { function?: { name?: unknown } };
    return typeof record.function?.name === 'string' ? record.function.name : '';
  });
}

function sseText(text: string, model: string): Response {
  const midpoint = Math.max(1, Math.floor(text.length / 2));
  const parts = text.length > 1 ? [text.slice(0, midpoint), text.slice(midpoint)] : [text];
  const frames = parts.map(
    (part, index) =>
      `data: ${JSON.stringify({
        id: 'chatcmpl-test',
        object: 'chat.completion.chunk',
        created: 0,
        model,
        choices: [
          {
            index: 0,
            delta: {
              ...(index === 0 ? { role: 'assistant' } : {}),
              content: part,
            },
            finish_reason: null,
          },
        ],
      })}\n\n`,
  );
  frames.push(
    `data: ${JSON.stringify({
      id: 'chatcmpl-test',
      object: 'chat.completion.chunk',
      created: 0,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    })}\n\n`,
    'data: [DONE]\n\n',
  );
  return new Response(frames.join(''), {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function sseToolCall(
  name: string,
  args: Record<string, unknown>,
  model: string,
): Response {
  const frames = [
    {
      id: 'chatcmpl-test',
      object: 'chat.completion.chunk',
      created: 0,
      model,
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                index: 0,
                id: 'call_test_1',
                type: 'function',
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    },
    {
      id: 'chatcmpl-test',
      object: 'chat.completion.chunk',
      created: 0,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
    },
  ]
    .map((frame) => `data: ${JSON.stringify(frame)}\n\n`)
    .join('');
  return new Response(`${frames}data: [DONE]\n\n`, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function jsonCompletion(content: string, model: string): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl-test',
      object: 'chat.completion',
      created: 0,
      model,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content },
          finish_reason: 'stop',
          logprobs: null,
        },
      ],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

export function installLlmStubFetch(options: LlmStubOptions = {}): {
  restore: () => void;
  calls: LlmStubCall[];
} {
  const schema = options.schema ?? defaultSchema;
  const enrichedSchema = options.enrichedSchema ?? defaultEnrichedSchema;
  const initialRecords = options.initialRecords ?? defaultRecords;
  const moreRecords = options.moreRecords ?? defaultMore;
  const enrichPatches = options.enrichPatches ?? defaultPatches;
  const additionalCount = options.additionalCount ?? 2;
  const originalFetch = globalThis.fetch;
  const calls: LlmStubCall[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const rawBody = typeof init?.body === 'string' ? init.body : '{}';
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      body = {};
    }
    const system = contentText(body, 'system').join('\n');
    const user = lastUserText(body);
    const model = typeof body.model === 'string' ? body.model : 'test-model';
    const stream = body.stream === true;

    let kind = 'fallback';
    if (url.includes('/api/ai/v1/chat/completions/stream')) {
      if (system.includes('You are the Coverage Reviewer')) kind = 'coverage';
      else if (system.includes('planning one Deep Research Run')) kind = 'plan_sources';
      else if (system.includes('continuing an existing run')) kind = 'continuation';
      else if (system.includes('Your reply streams to the user as it is written')) {
        kind = 'initial_clarify_stream';
      } else if (system.includes('You are a Search Sub-Agent for Bricks')) {
        kind = 'search_sub_agent';
      } else if (
        system.includes('Speak briefly and concretely') ||
        system.includes('Write 2-4 sentences')
      ) {
        kind = 'opening_brief';
      }
    } else if (url.endsWith('/chat/completions')) {
      if (system.includes('You are the Coverage Reviewer')) kind = 'coverage';
      else if (system.includes('Decide one of two outcomes')) kind = 'clarify_json';
    }
    calls.push({ kind, url, body });

    if (!stream) {
      if (kind === 'coverage') {
        return jsonCompletion(
          JSON.stringify({
            decision: 'sufficient',
            reason: 'The collected Records satisfy the goal.',
          }),
          model,
        );
      }
      if (kind === 'clarify_json') {
        return jsonCompletion(
          JSON.stringify({
            kind: 'output_schema_proposal',
            text: 'Here is the proposed schema.',
            outputSchema: schema,
          }),
          model,
        );
      }
      return jsonCompletion(JSON.stringify({ kind: 'clarification', text: 'OK' }), model);
    }

    if (kind === 'plan_sources') {
      return sseText(
        JSON.stringify({ sourceNames: ['web-search'], reason: 'General web search.' }),
        model,
      );
    }
    if (kind === 'opening_brief') {
      return sseText('I will search the web for the requested table.', model);
    }
    if (kind === 'coverage') {
      return sseText(
        JSON.stringify({
          decision: 'sufficient',
          reason: 'The collected Records satisfy the goal.',
        }),
        model,
      );
    }
    if (kind === 'search_sub_agent') {
      const mode = system.includes('Mode: enrich_records')
        ? 'enrich_records'
        : system.includes('Mode: more_records')
          ? 'more_records'
          : 'new_run';
      const records =
        mode === 'enrich_records'
          ? enrichPatches
          : mode === 'more_records'
            ? moreRecords
            : initialRecords;
      const names = toolNames(body);
      if (names.includes('save_records')) {
        return sseToolCall('save_records', { records }, model);
      }
      return sseText(JSON.stringify({ records }), model);
    }
    if (kind === 'initial_clarify_stream') {
      return sseText(
        `I will research that goal.\n\`\`\`proposal\n${JSON.stringify({
          kind: 'output_schema_proposal',
          outputSchema: schema,
        })}\n\`\`\``,
        model,
      );
    }
    if (kind === 'continuation') {
      const lower = user.toLowerCase();
      if (
        lower.includes('germany') ||
        lower.includes('new run') ||
        lower.includes('separate run')
      ) {
        return sseText(
          `I'll start a separate run.\n\`\`\`continuation\n${JSON.stringify({
            kind: 'new_run',
            text: "I'll start a separate run.",
          })}\n\`\`\``,
          model,
        );
      }
      if (lower.includes('founded') || lower.includes('enrich')) {
        return sseText(
          `I'll enrich the rows.\n\`\`\`continuation\n${JSON.stringify({
            kind: 'enrich_records',
            text: 'I will enrich the existing rows.',
            outputSchema: enrichedSchema,
          })}\n\`\`\``,
          model,
        );
      }
      if (
        lower.includes('more') ||
        lower.includes('another') ||
        lower.includes('additional')
      ) {
        return sseText(
          `I'll find more records.\n\`\`\`continuation\n${JSON.stringify({
            kind: 'more_records',
            text: "I'll find more records.",
            additionalCount,
          })}\n\`\`\``,
          model,
        );
      }
      return sseText(
        `Could you clarify the goal?\n\`\`\`continuation\n${JSON.stringify({
          kind: 'clarification',
        })}\n\`\`\``,
        model,
      );
    }
    return sseText('OK', model);
  }) as typeof fetch;

  return {
    calls,
    restore: () => {
      globalThis.fetch = originalFetch;
    },
  };
}
