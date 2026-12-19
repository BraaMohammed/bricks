import { redactSecret } from './env';
import { truncateErrorMessage } from './errors';
import { utf8ByteLength } from './http';
import { createRateGate, type RateGate } from './read-gate';
import type {
    EmailCandidate,
    FindEmailInput,
    FindEmailOutcome,
    FindPeopleInput,
    FindPeopleOutcome,
    FindPeoplePagination,
    FindPhoneInput,
    FindPhoneOutcome,
    NormalizedEmailStatus,
    NormalizedLead,
} from './types';

export { createRateGate } from './read-gate';
export type { RateGate } from './read-gate';

export const ICYPEAS_API_BASE_URL = 'https://app.icypeas.com/api';

const DEFAULT_POLL_INTERVAL_MS = 3000;
const DEFAULT_TIMEOUT_MS = 45000;
const DEFAULT_READ_MIN_SPACING_MS = 2100;
const DEFAULT_REQUEST_TIMEOUT_MS = 15000;
const MAX_RETURNED_RESULTS = 25;

// Provider-controlled payload bounds applied at the client boundary.
export const MAX_PROVIDER_TEXT_LENGTH = 1000;
export const MAX_EMAIL_LENGTH = 320;
export const MAX_CERTAINTY_LENGTH = 64;
export const MAX_MX_PROVIDER_LENGTH = 128;
export const MAX_PROVIDER_TOKEN_LENGTH = 32768;
export const ICYPEAS_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

const MAX_VALIDATION_ARRAY_ENTRIES = 5;
const MAX_VALIDATION_RECURSION_DEPTH = 2;

const PENDING_SEARCH_STATUSES = new Set(['NONE', 'SCHEDULED', 'IN_PROGRESS']);
const TERMINAL_ERROR_STATUSES = new Set(['BAD_INPUT', 'INSUFFICIENT_FUNDS', 'ABORTED']);

export type IcypeasVerifyEmailResult = {
    status: 'valid' | 'invalid' | 'catch_all';
    reason: string;
};

// Icypeas verification certainty semantics: `not_found` means Icypeas cannot
// tell whether the address is deliverable (typically a catch-all domain), so
// it maps to the definitive `catch_all` verification status rather than
// `invalid`. This differs from email-search certainty `not_found` below.
const CERTAINTY_STATUS: Record<string, IcypeasVerifyEmailResult> = {
    ultra_sure: { status: 'valid', reason: 'ultra_sure' },
    very_sure: { status: 'valid', reason: 'very_sure' },
    probable: { status: 'valid', reason: 'probable' },
    undeliverable: { status: 'invalid', reason: 'undeliverable' },
    not_found: { status: 'catch_all', reason: 'catch_all_domain' },
};

export interface IcypeasClientDeps {
    apiKey: string;
    fetch?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    pollIntervalMs?: number;
    timeoutMs?: number;
    readMinSpacingMs?: number;
    requestTimeoutMs?: number;
    readGate?: RateGate;
}

export interface IcypeasClient {
    verifyEmail(email: string): Promise<IcypeasVerifyEmailResult>;
    findEmail(input: FindEmailInput): Promise<FindEmailOutcome>;
    findPhone(input: FindPhoneInput): Promise<FindPhoneOutcome>;
    findPeople(input: FindPeopleInput): Promise<FindPeopleOutcome>;
}

function defaultSleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

let defaultReadGate: RateGate | undefined;

export function getDefaultIcypeasReadGate(): RateGate {
    if (!defaultReadGate) {
        defaultReadGate = createRateGate({
            minSpacingMs: DEFAULT_READ_MIN_SPACING_MS,
            now: () => Date.now(),
            sleep: defaultSleep,
        });
    }
    return defaultReadGate;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function firstString(...values: unknown[]): string | undefined {
    for (const value of values) {
        if (typeof value === 'string' && value.trim().length > 0) return value.trim();
    }
    return undefined;
}

function truncate(value: string, maxLength: number): string {
    return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value;
}

function formatValidationErrorEntry(entry: unknown, depth = 0): string {
    if (typeof entry === 'string') return entry;
    if (Array.isArray(entry)) {
        if (depth > MAX_VALIDATION_RECURSION_DEPTH) return '';
        return entry
            .slice(0, MAX_VALIDATION_ARRAY_ENTRIES)
            .map((item) => formatValidationErrorEntry(item, depth + 1))
            .filter(Boolean)
            .join('; ');
    }
    if (!isRecord(entry)) return '';
    const field = firstString(entry.field, entry.path, entry.param, entry.property);
    let message = firstString(
        entry.humanReadableMessage,
        entry.message,
        entry.error,
        entry.reason,
    );
    if (!message) {
        const nested = Array.isArray(entry.errors)
            ? entry.errors
            : Array.isArray(entry.messages)
                ? entry.messages
                : undefined;
        if (nested && depth < MAX_VALIDATION_RECURSION_DEPTH) {
            message = nested
                .slice(0, MAX_VALIDATION_ARRAY_ENTRIES)
                .map((item) => formatValidationErrorEntry(item, depth + 1))
                .filter(Boolean)
                .join('; ');
        }
    }
    if (field && message) return `${field}: ${message}`;
    return message ?? field ?? '';
}

function summarizeValidationErrors(validationErrors: unknown, apiKey: string): string {
    const entries = Array.isArray(validationErrors) ? validationErrors : [validationErrors];
    const parts: string[] = [];
    for (const entry of entries.slice(0, 5)) {
        const part = formatValidationErrorEntry(entry);
        if (part) parts.push(truncate(redactSecret(part, apiKey), 200));
    }
    const summary = truncate(parts.join('; '), 500);
    return summary || 'invalid input';
}

function formatHttp422(data: unknown, apiKey: string): string {
    if (isRecord(data)) {
        if (data.validationErrors !== undefined && data.validationErrors !== null) {
            return `Icypeas validation error: ${summarizeValidationErrors(data.validationErrors, apiKey)}`;
        }
        const message = firstString(
            data.humanReadableMessage,
            data.message,
            typeof data.error === 'string' ? data.error : undefined,
        );
        if (message) {
            return `Icypeas validation error: ${truncate(redactSecret(message, apiKey), 300)}`;
        }
    }
    return 'Icypeas HTTP 422';
}

function sanitizeError(error: unknown, apiKey: string): Error {
    const raw = error instanceof Error ? error.message : String(error);
    const message = truncateErrorMessage(redactSecret(raw || 'Icypeas request failed', apiKey));
    return new Error(message);
}

function declaredContentLength(response: Response): number | undefined {
    const headers = (response as { headers?: unknown }).headers;
    let raw: string | null = null;
    if (headers && typeof (headers as Headers).get === 'function') {
        raw = (headers as Headers).get('content-length');
    } else if (headers && typeof headers === 'object') {
        const record = headers as Record<string, unknown>;
        const key = Object.keys(record).find((name) => name.toLowerCase() === 'content-length');
        if (key) raw = String(record[key]);
    }
    if (!raw) return undefined;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

async function tryReadJson(response: Response): Promise<unknown> {
    const declared = declaredContentLength(response);
    if (declared !== undefined && declared > ICYPEAS_MAX_RESPONSE_BYTES) {
        throw new Error('Icypeas response exceeds maximum size');
    }
    if (typeof response.text === 'function') {
        let text: string;
        try {
            text = await response.text();
        } catch {
            return undefined;
        }
        if (utf8ByteLength(text) > ICYPEAS_MAX_RESPONSE_BYTES) {
            throw new Error('Icypeas response exceeds maximum size');
        }
        try {
            return JSON.parse(text);
        } catch {
            return undefined;
        }
    }
    if (typeof response.json === 'function') {
        try {
            return await response.json();
        } catch {
            return undefined;
        }
    }
    return undefined;
}

function readSearchStatus(item: Record<string, unknown>): string {
    return typeof item.status === 'string' ? item.status.trim() : '';
}

function statusLabel(status: string): string {
    return status ? truncate(status, 80) : 'unknown';
}

function firstResultEmail(item: Record<string, unknown>): Record<string, unknown> | undefined {
    const results = item.results;
    if (!isRecord(results)) return undefined;
    const emails = results.emails;
    if (!Array.isArray(emails) || emails.length === 0) return undefined;
    return isRecord(emails[0]) ? emails[0] : undefined;
}

function mapCertainty(emailEntry: Record<string, unknown>): IcypeasVerifyEmailResult {
    const certainty = typeof emailEntry.certainty === 'string' ? emailEntry.certainty.trim() : '';
    const mapped = CERTAINTY_STATUS[certainty];
    if (!mapped) {
        throw new Error(`Icypeas: uncertain result — certainty=${statusLabel(certainty)}`);
    }
    return mapped;
}

function mapVerificationItem(item: Record<string, unknown>): IcypeasVerifyEmailResult {
    const status = readSearchStatus(item);
    if (TERMINAL_ERROR_STATUSES.has(status)) {
        throw new Error(`Icypeas verification failed — status=${statusLabel(status)}`);
    }
    if (status === 'FOUND' || status === 'DEBITED') {
        const emailEntry = firstResultEmail(item);
        if (!emailEntry) {
            throw new Error(`Icypeas: uncertain result — status=${statusLabel(status)}, no email entry`);
        }
        return mapCertainty(emailEntry);
    }
    if (status === 'NOT_FOUND' || status === 'DEBITED_NOT_FOUND') {
        const emailEntry = firstResultEmail(item);
        return emailEntry ? mapCertainty(emailEntry) : { status: 'catch_all', reason: 'catch_all_domain' };
    }
    throw new Error(`Icypeas: uncertain result — status=${statusLabel(status)}`);
}

// Icypeas email-search certainty semantics diverge from verification:
// `not_found` here means the search found no email address for the person, so
// it normalizes to `unknown` (not `catch_all`). `catch_all` in the normalized
// status union is reserved for providers that expose a catch-all signal.
const NORMALIZED_EMAIL_STATUS: ReadonlyMap<string, NormalizedEmailStatus> = new Map([
    ['ultra_sure', 'verified'],
    ['very_sure', 'verified'],
    ['probable', 'risky'],
    ['undeliverable', 'invalid'],
    ['not_found', 'unknown'],
]);

function normalizeEmailStatus(certainty: string): NormalizedEmailStatus {
    return NORMALIZED_EMAIL_STATUS.get(certainty) ?? 'unknown';
}

function extractEmailCandidates(item: Record<string, unknown>): EmailCandidate[] {
    const results = item.results;
    if (!isRecord(results) || !Array.isArray(results.emails)) return [];
    const candidates: EmailCandidate[] = [];
    for (const entry of results.emails) {
        if (candidates.length >= MAX_RETURNED_RESULTS) break;
        if (!isRecord(entry)) continue;
        const email = truncate(firstString(entry.email) ?? '', MAX_EMAIL_LENGTH);
        if (!email) continue;
        const rawCertainty = typeof entry.certainty === 'string' ? entry.certainty.trim() : '';
        const certainty = truncate(rawCertainty, MAX_CERTAINTY_LENGTH);
        const mxProvider = truncate(firstString(entry.mxProvider) ?? '', MAX_MX_PROVIDER_LENGTH);
        candidates.push({
            email,
            status: normalizeEmailStatus(certainty),
            certainty,
            ...(mxProvider ? { mxProvider } : {}),
        });
    }
    return candidates;
}

function boundedString(...values: unknown[]): string {
    return truncate(firstString(...values) ?? '', MAX_PROVIDER_TEXT_LENGTH);
}

function normalizeLead(lead: Record<string, unknown>): NormalizedLead {
    const firstName = boundedString(lead.firstname, lead.firstName);
    const lastName = boundedString(lead.lastname, lead.lastName);
    const fullName = truncate(
        firstString(lead.fullName) ?? [firstName, lastName].filter(Boolean).join(' '),
        MAX_PROVIDER_TEXT_LENGTH,
    );
    return {
        fullName,
        firstName,
        lastName,
        headline: boundedString(lead.headline),
        profileUrl: boundedString(lead.profileUrl),
        jobTitle: boundedString(lead.lastJobTitle, lead.jobTitle),
        companyName: boundedString(lead.lastCompanyName, lead.companyName),
        companyWebsite: boundedString(lead.lastCompanyWebsite, lead.companyWebsite),
        companyLinkedin: boundedString(lead.lastCompanyUrl, lead.companyLinkedin),
        location: boundedString(lead.address, lead.location),
    };
}

function normalizeFindPeoplePagination(raw: unknown): FindPeoplePagination | null {
    if (raw === undefined || raw === null) return null;
    if (!isRecord(raw)) throw new Error('Icypeas malformed response');
    const hasSize = Object.prototype.hasOwnProperty.call(raw, 'size');
    const hasToken = Object.prototype.hasOwnProperty.call(raw, 'token');
    let size: number | undefined;
    if (hasSize) {
        if (
            typeof raw.size !== 'number'
            || !Number.isInteger(raw.size)
            || raw.size < 1
            || raw.size > MAX_RETURNED_RESULTS
        ) {
            throw new Error('Icypeas malformed response');
        }
        size = raw.size;
    }
    let token: string | undefined;
    if (hasToken) {
        if (
            typeof raw.token !== 'string'
            || raw.token.trim().length === 0
            || raw.token.length > MAX_PROVIDER_TOKEN_LENGTH
        ) {
            throw new Error('Icypeas malformed response');
        }
        token = raw.token;
    }
    if (size === undefined && token === undefined) return null;
    return {
        ...(size !== undefined ? { size } : {}),
        ...(token !== undefined ? { token } : {}),
    };
}

function mapEmailSearchItem(item: Record<string, unknown>): FindEmailOutcome {
    const status = readSearchStatus(item);
    if (TERMINAL_ERROR_STATUSES.has(status)) {
        throw new Error(`Icypeas email search failed — status=${statusLabel(status)}`);
    }
    if (status === 'FOUND' || status === 'DEBITED') {
        const emails = extractEmailCandidates(item);
        if (emails.length === 0) return { emails: [], status: 'not_found', reason: 'not_found' };
        return { emails, status: 'found', reason: 'found' };
    }
    if (status === 'NOT_FOUND' || status === 'DEBITED_NOT_FOUND') {
        return { emails: [], status: 'not_found', reason: 'not_found' };
    }
    throw new Error(`Icypeas: uncertain result — status=${statusLabel(status)}`);
}

export function createIcypeasClient(deps: IcypeasClientDeps): IcypeasClient {
    const apiKey = deps.apiKey.trim();
    if (!apiKey) throw new Error('ICYPEAS_API_KEY is not configured');

    const fetchImpl: typeof fetch = deps.fetch
        ?? ((input, init) => globalThis.fetch(input, init));
    const now = deps.now ?? (() => Date.now());
    const sleep = deps.sleep ?? defaultSleep;
    const pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const requestTimeoutMs = deps.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    const readMinSpacingMs = deps.readMinSpacingMs ?? DEFAULT_READ_MIN_SPACING_MS;
    const readGate = deps.readGate ?? (
        deps.now || deps.sleep || deps.readMinSpacingMs !== undefined
            ? createRateGate({ minSpacingMs: readMinSpacingMs, now, sleep })
            : getDefaultIcypeasReadGate()
    );

    async function request(
        path: string,
        body: Record<string, unknown>,
        options: { throughReadGate?: boolean } = {},
    ): Promise<Record<string, unknown>> {
        try {
            if (options.throughReadGate) await readGate.acquire();

            let response: Response;
            try {
                response = await fetchImpl(`${ICYPEAS_API_BASE_URL}${path}`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: apiKey,
                    },
                    body: JSON.stringify(body),
                    signal: AbortSignal.timeout(requestTimeoutMs),
                });
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                const isTimeout = error instanceof Error && (
                    error.name === 'TimeoutError'
                    || error.name === 'AbortError'
                    || /timeout|timed out|aborted due to timeout/i.test(message)
                );
                if (isTimeout) throw new Error('Icypeas request timed out');
                throw new Error(`Icypeas network error: ${message || 'request failed'}`);
            }

            const status = typeof response.status === 'number' ? response.status : 200;
            const ok = typeof response.ok === 'boolean'
                ? response.ok
                : status >= 200 && status < 300;

            if (status === 401) {
                throw new Error('Icypeas unauthorized (401) — check ICYPEAS_API_KEY');
            }
            if (status === 429) {
                throw new Error('Icypeas rate limit exceeded (429)');
            }
            if (!ok) {
                if (status === 422) {
                    const errorBody = await tryReadJson(response);
                    throw new Error(formatHttp422(errorBody, apiKey));
                }
                throw new Error(`Icypeas HTTP ${status}`);
            }

            const data = await tryReadJson(response);
            if (!isRecord(data)) throw new Error('Icypeas malformed response');
            if (data.success === false) {
                if (data.validationErrors !== undefined && data.validationErrors !== null) {
                    throw new Error(
                        `Icypeas validation error: ${summarizeValidationErrors(data.validationErrors, apiKey)}`,
                    );
                }
                throw new Error('Icypeas service unavailable');
            }
            if (data.success !== true) throw new Error('Icypeas malformed response');
            return data;
        } catch (error) {
            throw sanitizeError(error, apiKey);
        }
    }

    async function startAsyncSearch(
        path: '/email-verification' | '/email-search',
        body: Record<string, unknown>,
    ): Promise<{ searchId: string; status: string }> {
        const data = await request(path, body);
        const item = data.item;
        if (!isRecord(item)) throw new Error('Icypeas malformed response');
        const searchId = firstString(item._id);
        if (!searchId) throw new Error('Icypeas malformed response');
        return { searchId, status: readSearchStatus(item) };
    }

    async function readSearchItem(searchId: string): Promise<Record<string, unknown>> {
        const data = await request(
            '/bulk-single-searchs/read',
            { id: searchId },
            { throughReadGate: true },
        );
        const items = data.items;
        if (!Array.isArray(items) || items.length === 0 || !isRecord(items[0])) {
            throw new Error('Icypeas malformed response');
        }
        return items[0];
    }

    async function waitForSearchItem(
        searchId: string,
        label: string,
    ): Promise<Record<string, unknown>> {
        const deadline = now() + timeoutMs;
        const pollInterval = Math.max(1, pollIntervalMs);
        const maxPolls = Math.max(1, Math.ceil(timeoutMs / pollInterval) + 1);
        const timeoutError = () => new Error(`Icypeas ${label} timed out waiting for result`);

        for (let pollIndex = 0; pollIndex < maxPolls; pollIndex++) {
            if (pollIndex > 0) {
                const remaining = deadline - now();
                if (remaining <= 0) throw timeoutError();
                await sleep(Math.min(pollInterval, remaining));
                if (now() >= deadline) throw timeoutError();
            }
            const item = await readSearchItem(searchId);
            if (!PENDING_SEARCH_STATUSES.has(readSearchStatus(item))) return item;
            if (now() >= deadline) throw timeoutError();
        }
        throw timeoutError();
    }

    function sanitized<T>(operation: () => Promise<T>): Promise<T> {
        return operation().catch((error) => {
            throw sanitizeError(error, apiKey);
        });
    }

    async function verifyEmail(email: string): Promise<IcypeasVerifyEmailResult> {
        return sanitized(async () => {
            const start = await startAsyncSearch('/email-verification', { email });
            const item = await waitForSearchItem(start.searchId, 'email verification');
            return mapVerificationItem(item);
        });
    }

    async function findEmail(input: FindEmailInput): Promise<FindEmailOutcome> {
        return sanitized(async () => {
            const start = await startAsyncSearch('/email-search', {
                firstname: input.firstname ?? '',
                lastname: input.lastname ?? '',
                domainOrCompany: input.domainOrCompany,
            });
            const item = await waitForSearchItem(start.searchId, 'email search');
            return mapEmailSearchItem(item);
        });
    }

    async function findPhone(input: FindPhoneInput): Promise<FindPhoneOutcome> {
        return sanitized(async () => {
            let body: Record<string, unknown>;
            if (input.email) {
                body = { email: input.email };
            } else if (input.profileUrl) {
                body = { profileUrl: input.profileUrl };
            } else {
                throw new Error('Icypeas phone search requires an email or profileUrl');
            }

            const data = await request('/sync/phone-search', body);
            const status = readSearchStatus(data);
            if (status === 'FOUND') {
                if (!Array.isArray(data.phones)) throw new Error('Icypeas malformed response');
                const phones = data.phones
                    .filter((phone): phone is string => typeof phone === 'string' && phone.trim().length > 0)
                    .slice(0, MAX_RETURNED_RESULTS)
                    .map((phone) => truncate(phone, MAX_PROVIDER_TEXT_LENGTH));
                if (phones.length === 0) {
                    return { phones: [], status: 'not_found', reason: 'not_found' };
                }
                return { phones, status: 'found', reason: 'found' };
            }
            if (status === 'NOT_FOUND') {
                return { phones: [], status: 'not_found', reason: 'not_found' };
            }
            if (TERMINAL_ERROR_STATUSES.has(status)) {
                throw new Error(`Icypeas phone search failed — status=${statusLabel(status)}`);
            }
            throw new Error(`Icypeas: uncertain result — status=${statusLabel(status)}`);
        });
    }

    async function findPeople(input: FindPeopleInput): Promise<FindPeopleOutcome> {
        return sanitized(async () => {
            const paginationBody: Record<string, unknown> = { size: input.pagination.size };
            if (input.pagination.token) paginationBody.token = input.pagination.token;

            const data = await request('/find-people', {
                query: input.query,
                pagination: paginationBody,
            });
            if (!Array.isArray(data.leads) || typeof data.total !== 'number' || !Number.isFinite(data.total)) {
                throw new Error('Icypeas malformed response');
            }
            const rawLeads = data.leads.slice(0, MAX_RETURNED_RESULTS);
            if (!rawLeads.every(isRecord)) throw new Error('Icypeas malformed response');
            const pagination = normalizeFindPeoplePagination(data.pagination);

            return {
                leads: rawLeads.map((lead) => normalizeLead(lead)),
                total: data.total,
                pagination,
            };
        });
    }

    return {
        verifyEmail,
        findEmail,
        findPhone,
        findPeople,
    };
}
