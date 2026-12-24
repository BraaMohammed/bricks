import type { AtsType, CompanyJobsResponse } from './types';
import { ATS_TYPES } from './types';
import {
  asRecord,
  errorMessage,
  redactJobErrorText,
  resolveNow,
  type FetchLike,
} from './http';
import { parseJsonBody, jsonResponse } from '../provider-tools/http';
import {
  boardUrlFor,
  deriveCompanyFromAtsUrl,
  fetchAtsBoard,
  parseAtsUrl,
  type AtsBoardFetchResult,
  type ParsedAtsUrl,
} from './ats-api';
import { extractAtsBoardName, mapAtsBoardJobs } from './ats-map';
import { dedupeJobs } from './dedupe';

type Env = Record<string, string | undefined>;

const DEFAULT_PROBE_TIMEOUT_MS = 4_000;
/** Overall probe budget, kept well below the route's 60s maxDuration. */
const DEFAULT_PROBE_DEADLINE_MS = 20_000;
const PROBE_CONCURRENCY = 6;
const DEFAULT_BOARD_TIMEOUT_MS = 15_000;
const SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const PROBE_SUPERSEDED = Symbol('probe-superseded');

const COMPANY_SUFFIXES = new Set([
  'inc',
  'incorporated',
  'llc',
  'ltd',
  'limited',
  'corp',
  'corporation',
  'co',
  'company',
  'gmbh',
  'plc',
  'sa',
  'ag',
  'bv',
  'pvt',
]);

const ATS_LABELS: Record<AtsType, string> = {
  greenhouse: 'Greenhouse',
  lever: 'Lever',
  ashby: 'Ashby',
  workable: 'Workable',
};

const UNRESOLVED_MESSAGE =
  'Could not resolve an ATS board. Pass atsUrl, source+slug, or a company domain whose ATS board was found.';

export interface CompanyJobsRequest {
  company: string | null;
  domain: string | null;
  atsUrl: ParsedAtsUrl | null;
  source: AtsType | null;
  slug: string | null;
}

export type CompanyRequestValidation =
  | { ok: true; value: CompanyJobsRequest }
  | { ok: false; status: 400 | 422; error: string };

function normalizeDomain(raw: string): string | null {
  let value = raw.trim().toLowerCase();
  if (!value) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//.test(value) ? value : `http://${value}`;
  try {
    value = new URL(candidate).hostname;
  } catch {
    return null;
  }
  value = value.replace(/^www\./, '').replace(/\.+$/, '');
  if (!value || /\s/.test(value)) return null;
  return value;
}

/** Validates and normalizes a POST /api/jobs/company JSON body. */
export function validateCompanyRequest(body: unknown): CompanyRequestValidation {
  const record = asRecord(body);
  if (!record) {
    return { ok: false, status: 400, error: 'Request body must be a JSON object' };
  }

  let company: string | null = null;
  if (record.company !== undefined) {
    if (typeof record.company !== 'string') {
      return { ok: false, status: 400, error: 'company must be a string' };
    }
    company = record.company.trim() || null;
  }

  let domain: string | null = null;
  if (record.domain !== undefined) {
    if (typeof record.domain !== 'string') {
      return { ok: false, status: 400, error: 'domain must be a string' };
    }
    if (record.domain.trim()) {
      domain = normalizeDomain(record.domain);
      if (!domain) {
        return { ok: false, status: 400, error: 'domain must be a valid domain name' };
      }
    }
  }

  let atsUrl: ParsedAtsUrl | null = null;
  if (record.atsUrl !== undefined) {
    if (typeof record.atsUrl !== 'string') {
      return { ok: false, status: 400, error: 'atsUrl must be a string' };
    }
    const rawAtsUrl = record.atsUrl.trim();
    if (!rawAtsUrl) {
      return { ok: false, status: 400, error: 'atsUrl must be a non-empty string' };
    }
    let isHttpUrl = false;
    try {
      const parsedUrl = new URL(rawAtsUrl);
      isHttpUrl =
        (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:') &&
        !parsedUrl.username &&
        !parsedUrl.password;
    } catch {
      isHttpUrl = false;
    }
    if (!isHttpUrl) {
      return { ok: false, status: 400, error: 'atsUrl must be a valid absolute http(s) URL' };
    }
    const parsed = parseAtsUrl(rawAtsUrl);
    if (!parsed) {
      return {
        ok: false,
        status: 422,
        error: 'Unsupported atsUrl host or format. Supported ATS hosts: Greenhouse, Lever, Ashby, Workable.',
      };
    }
    if (!parsed.slug) {
      return {
        ok: false,
        status: 422,
        error: 'Could not resolve an ATS board slug from atsUrl. Pass a board URL or source+slug.',
      };
    }
    atsUrl = parsed;
  }

  let source: AtsType | null = null;
  if (record.source !== undefined) {
    if (
      typeof record.source !== 'string' ||
      !(ATS_TYPES as readonly string[]).includes(record.source)
    ) {
      return {
        ok: false,
        status: 400,
        error: `source must be one of: ${ATS_TYPES.join(', ')}`,
      };
    }
    source = record.source as AtsType;
  }

  let slug: string | null = null;
  if (record.slug !== undefined) {
    if (typeof record.slug !== 'string') {
      return { ok: false, status: 400, error: 'slug must be a string' };
    }
    const trimmed = record.slug.trim();
    if (!trimmed || !SLUG_PATTERN.test(trimmed)) {
      return {
        ok: false,
        status: 400,
        error: 'slug must be a non-empty board slug (letters, numbers, ".", "_", "-")',
      };
    }
    slug = trimmed;
  }

  if (source && !slug) {
    return { ok: false, status: 400, error: 'slug is required when source is specified' };
  }
  if (!atsUrl && !(source && slug) && !company && !domain) {
    return {
      ok: false,
      status: 400,
      error: 'Provide at least one of: atsUrl, source+slug, company, or domain',
    };
  }

  return { ok: true, value: { company, domain, atsUrl, source, slug } };
}

function slugCandidatesFromDomain(domain: string): string[] {
  const labels = domain.split('.').filter(Boolean);
  if (labels.length === 0) return [];
  const commonSecondLevel = new Set(['co', 'com', 'net', 'org', 'gov', 'ac', 'edu']);
  let label: string | undefined;
  if (
    labels.length >= 3 &&
    commonSecondLevel.has(labels[labels.length - 2]) &&
    labels[labels.length - 1].length === 2
  ) {
    label = labels[labels.length - 3];
  } else {
    label = labels.length >= 2 ? labels[labels.length - 2] : labels[0];
  }
  const cleaned = label?.toLowerCase().replace(/[^a-z0-9-]/g, '');
  if (!cleaned) return [];
  const compact = cleaned.replace(/-/g, '');
  return compact && compact !== cleaned ? [cleaned, compact] : [cleaned];
}

function slugCandidatesFromCompany(company: string): string[] {
  const rawTokens = company
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  while (rawTokens.length > 1 && COMPANY_SUFFIXES.has(rawTokens[rawTokens.length - 1])) {
    rawTokens.pop();
  }
  if (rawTokens.length === 0) return [];
  const compact = rawTokens.join('');
  const hyphenated = rawTokens.join('-');
  return hyphenated !== compact ? [compact, hyphenated] : [compact];
}

/** Deterministic probe order: explicit slug, domain label, normalized company. */
export function deriveCompanySlugCandidates(request: {
  company: string | null;
  domain: string | null;
  slug: string | null;
}): string[] {
  const seen = new Set<string>();
  const candidates: string[] = [];
  const add = (candidate: string | null | undefined): void => {
    if (!candidate || seen.has(candidate) || candidates.length >= 8) return;
    seen.add(candidate);
    candidates.push(candidate);
  };
  add(request.slug);
  if (request.domain) {
    for (const candidate of slugCandidatesFromDomain(request.domain)) add(candidate);
  }
  if (request.company) {
    for (const candidate of slugCandidatesFromCompany(request.company)) add(candidate);
  }
  return candidates;
}

export interface CompanyJobsDeps {
  /** Injected fetch boundary (defaults to globalThis.fetch at call time). */
  fetchFn?: FetchLike;
  /** Injected environment (defaults to process.env). */
  env?: Env;
  /** Fixed date or clock injection for deterministic tests. */
  now?: Date | (() => Date);
  /** Timeout for the resolved board request. */
  boardTimeoutMs?: number;
  /** Timeout for each probe attempt. */
  probeTimeoutMs?: number;
  /** Overall deadline for all probe attempts. */
  probeDeadlineMs?: number;
}

interface ResolvedBoard {
  type: AtsType;
  slug: string;
  eu: boolean;
  payload: unknown;
}

export type CompanyResolution =
  | { ok: true; value: CompanyJobsResponse }
  | { ok: false; status: 422 | 502; error: string };

async function fetchResolvedBoard(
  type: AtsType,
  slug: string,
  eu: boolean | undefined,
  deps: CompanyJobsDeps,
  fetchFn: FetchLike,
): Promise<{ ok: true; board: ResolvedBoard } | { ok: false; status: 422 | 502; error: string }> {
  const result = await fetchAtsBoard(type, slug, {
    fetchFn,
    timeoutMs: deps.boardTimeoutMs ?? DEFAULT_BOARD_TIMEOUT_MS,
    ...(eu !== undefined ? { eu } : {}),
  });
  if (result.ok) {
    return { ok: true, board: { type, slug, eu: result.eu, payload: result.payload } };
  }
  if (result.notFound) {
    return {
      ok: false,
      status: 422,
      error: `ATS board not found for ${ATS_LABELS[type]} slug "${slug}". Verify the ATS URL or slug.`,
    };
  }
  return {
    ok: false,
    status: 502,
    error: `Failed to fetch ${ATS_LABELS[type]} board: ${result.error}`,
  };
}

function boardPayloadHasJobs(type: AtsType, payload: unknown): boolean {
  if (type === 'lever') return Array.isArray(payload) && payload.length > 0;
  const record = asRecord(payload);
  return Boolean(record && Array.isArray(record.jobs) && record.jobs.length > 0);
}

interface ProbeOutcome {
  board: ResolvedBoard | null;
  upstreamError: string | null;
}

interface ProbeTask {
  order: number;
  slug: string;
  type: AtsType;
}

type ProbeTaskOutcome =
  | { kind: 'board'; board: ResolvedBoard; hasJobs: boolean }
  | { kind: 'error'; error: string };

type ProbeFetchOutcome =
  | { status: 'settled'; result: AtsBoardFetchResult }
  | { status: 'cancelled' }
  | { status: 'timedOut'; error: string };

function createProbeTasks(candidates: readonly string[]): ProbeTask[] {
  const tasks: ProbeTask[] = [];
  for (const slug of candidates) {
    for (const type of ATS_TYPES) {
      tasks.push({ order: tasks.length, slug, type });
    }
  }
  return tasks;
}

function raceProbeFetch(
  fetchPromise: Promise<AtsBoardFetchResult>,
  timeoutMs: number,
  controller: AbortController,
  label: string,
): Promise<ProbeFetchOutcome> {
  return new Promise((resolve) => {
    // eslint-disable-next-line prefer-const -- finish() may read it before assignment
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    function finish(outcome: ProbeFetchOutcome): void {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      controller.signal.removeEventListener('abort', onAbort);
      resolve(outcome);
    }
    function onAbort(): void {
      finish({ status: 'cancelled' });
    }
    if (controller.signal.aborted) {
      finish({ status: 'cancelled' });
      return;
    }
    timer = setTimeout(() => {
      const error = `${label} timed out after ${timeoutMs}ms`;
      finish({ status: 'timedOut', error });
      controller.abort(new Error(error));
    }, timeoutMs);
    controller.signal.addEventListener('abort', onAbort, { once: true });
    fetchPromise.then(
      (result) => finish({ status: 'settled', result }),
      (error) =>
        finish({
          status: 'settled',
          result: { ok: false, notFound: false, status: null, error: errorMessage(error) },
        }),
    );
  });
}

async function probeBoard(
  candidates: readonly string[],
  deps: CompanyJobsDeps,
  fetchFn: FetchLike,
): Promise<ProbeOutcome> {
  const timeoutMs = deps.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const deadlineMs = Math.max(1, deps.probeDeadlineMs ?? DEFAULT_PROBE_DEADLINE_MS);
  const deadlineAt = Date.now() + deadlineMs;
  const tasks = createProbeTasks(candidates);
  const outcomes: Array<ProbeTaskOutcome | null> = tasks.map(() => null);
  const active = new Map<number, AbortController>();
  let nextIndex = 0;
  let bestNonEmptyOrder: number | null = null;
  let deadlineHit = false;

  const supersedeAfter = (order: number): void => {
    for (const [taskOrder, controller] of active) {
      if (taskOrder > order) {
        active.delete(taskOrder);
        controller.abort(PROBE_SUPERSEDED);
      }
    }
  };

  const runTask = async (task: ProbeTask): Promise<void> => {
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) {
      deadlineHit = true;
      return;
    }
    const controller = new AbortController();
    active.set(task.order, controller);
    const requestTimeoutMs = Math.max(1, Math.min(timeoutMs, remainingMs));
    const fetchOutcome = await raceProbeFetch(
      fetchAtsBoard(task.type, task.slug, {
        fetchFn,
        timeoutMs: requestTimeoutMs,
        signal: controller.signal,
      }),
      requestTimeoutMs,
      controller,
      ATS_LABELS[task.type],
    );
    if (active.get(task.order) === controller) active.delete(task.order);
    if (fetchOutcome.status === 'cancelled') return;

    let outcome: ProbeTaskOutcome;
    if (fetchOutcome.status === 'timedOut') {
      outcome = { kind: 'error', error: fetchOutcome.error };
    } else if (fetchOutcome.result.ok) {
      const board: ResolvedBoard = {
        type: task.type,
        slug: task.slug,
        eu: fetchOutcome.result.eu,
        payload: fetchOutcome.result.payload,
      };
      const hasJobs = boardPayloadHasJobs(task.type, fetchOutcome.result.payload);
      outcome = { kind: 'board', board, hasJobs };
      if (hasJobs && (bestNonEmptyOrder === null || task.order < bestNonEmptyOrder)) {
        bestNonEmptyOrder = task.order;
        supersedeAfter(task.order);
      }
    } else if (fetchOutcome.result.notFound) {
      return;
    } else {
      outcome = { kind: 'error', error: fetchOutcome.result.error };
    }
    outcomes[task.order] = outcome;
  };

  const worker = async (): Promise<void> => {
    while (bestNonEmptyOrder === null && nextIndex < tasks.length) {
      if (Date.now() >= deadlineAt) {
        deadlineHit = true;
        return;
      }
      const task = tasks[nextIndex];
      nextIndex += 1;
      await runTask(task);
    }
  };

  const workerCount = Math.min(PROBE_CONCURRENCY, tasks.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  let nonEmptyBoard: ResolvedBoard | null = null;
  let emptyBoard: ResolvedBoard | null = null;
  let upstreamError: string | null = null;
  for (const outcome of outcomes) {
    if (!outcome) continue;
    if (outcome.kind === 'board') {
      if (outcome.hasJobs) {
        if (!nonEmptyBoard) nonEmptyBoard = outcome.board;
      } else if (!emptyBoard) {
        emptyBoard = outcome.board;
      }
    } else if (!upstreamError) {
      upstreamError = outcome.error;
    }
  }
  if (nonEmptyBoard) return { board: nonEmptyBoard, upstreamError: null };
  if (emptyBoard) return { board: emptyBoard, upstreamError: null };
  if (!upstreamError && deadlineHit) {
    upstreamError = `ATS board probe timed out after ${deadlineMs}ms`;
  }
  return { board: null, upstreamError };
}

function buildCompanyResponse(
  board: ResolvedBoard,
  request: CompanyJobsRequest,
  now: Date,
): CompanyJobsResponse {
  const boardUrl = boardUrlFor(board.type, board.slug, board.eu);
  const boardName = extractAtsBoardName(board.type, board.payload);
  const derivedName = deriveCompanyFromAtsUrl(boardUrl) || board.slug;
  const companyName = request.company ?? boardName ?? derivedName;
  const jobs = dedupeJobs(
    mapAtsBoardJobs(board.type, board.payload, { company: companyName, now }),
  );
  return {
    company: {
      name: companyName,
      domain: request.domain,
      company_slug: board.slug,
    },
    ats: {
      type: board.type,
      slug: board.slug,
      board_url: boardUrl,
    },
    jobs,
    count: jobs.length,
    fetched_at: now.toISOString(),
  };
}

/** Resolves the company's ATS board and returns all normalized open roles. */
export async function resolveCompanyJobs(
  request: CompanyJobsRequest,
  deps: CompanyJobsDeps = {},
): Promise<CompanyResolution> {
  const now = resolveNow(deps.now);
  const fetchFn: FetchLike =
    deps.fetchFn ?? ((input, init) => globalThis.fetch(input, init));

  if (request.atsUrl?.slug) {
    const direct = await fetchResolvedBoard(
      request.atsUrl.type,
      request.atsUrl.slug,
      request.atsUrl.eu,
      deps,
      fetchFn,
    );
    if (!direct.ok) return direct;
    return { ok: true, value: buildCompanyResponse(direct.board, request, now) };
  }

  if (request.source && request.slug) {
    const direct = await fetchResolvedBoard(request.source, request.slug, undefined, deps, fetchFn);
    if (!direct.ok) return direct;
    return { ok: true, value: buildCompanyResponse(direct.board, request, now) };
  }

  const candidates = deriveCompanySlugCandidates(request);
  if (candidates.length === 0) {
    return { ok: false, status: 422, error: UNRESOLVED_MESSAGE };
  }
  const probe = await probeBoard(candidates, deps, fetchFn);
  if (!probe.board) {
    if (probe.upstreamError) {
      return {
        ok: false,
        status: 502,
        error: `Failed to probe ATS boards: ${probe.upstreamError}`,
      };
    }
    return { ok: false, status: 422, error: UNRESOLVED_MESSAGE };
  }
  return { ok: true, value: buildCompanyResponse(probe.board, request, now) };
}

/** Creates a POST handler with injectable dependencies for tests. */
export function createCompanyJobsHandler(
  deps: CompanyJobsDeps = {},
): (request: Request) => Promise<Response> {
  return async function handleCompanyJobs(request: Request): Promise<Response> {
    const parsed = await parseJsonBody(request);
    if (!parsed.ok) {
      return jsonResponse({ error: 'Invalid or empty JSON request body' }, 400);
    }
    const validated = validateCompanyRequest(parsed.body);
    if (!validated.ok) {
      return jsonResponse({ error: validated.error }, validated.status);
    }
    const env = deps.env ?? process.env;
    try {
      const result = await resolveCompanyJobs(validated.value, deps);
      if (!result.ok) {
        const error = redactJobErrorText(result.error, env);
        console.warn(`[jobs/company] status=${result.status} error=${error}`);
        return jsonResponse({ error }, result.status);
      }
      console.log(
        `[jobs/company] status=ok ats=${result.value.ats.type} jobs=${result.value.count}`,
      );
      return jsonResponse(result.value, 200);
    } catch (error) {
      const message = redactJobErrorText(errorMessage(error), env);
      console.error(`[jobs/company] status=500 error=${message}`);
      return jsonResponse({ error: `Company job lookup failed: ${message}` }, 500);
    }
  };
}

export const handleCompanyJobs = createCompanyJobsHandler();
