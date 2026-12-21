import { truncateText } from './errors';
import {
    firstString,
    isRecord,
    readBoundedJsonResponse,
    sanitizeProviderErrorMessage,
} from './provider-client-utils';
import type {
    EmailCandidate,
    FindEmailInput,
    FindEmailOutcome,
    FindPhoneInput,
    FindPhoneOutcome,
    NormalizedEmailStatus,
} from './types';

export const TOMBA_API_BASE_URL = 'https://api.tomba.io/v1';
export const TOMBA_DEFAULT_REQUEST_TIMEOUT_MS = 45000;
export const TOMBA_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

const MAX_RETURNED_RESULTS = 25;
const MAX_EMAIL_LENGTH = 320;
const MAX_CERTAINTY_LENGTH = 64;
const MAX_PHONE_LENGTH = 1000;
const MAX_STATUS_LABEL_LENGTH = 80;

export type TombaVerifyEmailResult = {
    status: 'valid' | 'invalid' | 'catch_all';
    reason: string;
};

export interface TombaCredentials {
    apiKey: string;
    secretKey: string;
}

export interface TombaClientDeps extends TombaCredentials {
    fetch?: typeof fetch;
    requestTimeoutMs?: number;
}

export interface TombaClient {
    verifyEmail(email: string): Promise<TombaVerifyEmailResult>;
    findEmail(input: FindEmailInput): Promise<FindEmailOutcome>;
    findPhone(input: FindPhoneInput): Promise<FindPhoneOutcome>;
}

const DOMAIN_HOSTNAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
const LINKEDIN_PROFILE_URL_PATTERN = /^(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[^/?#\s]+(?:[/?#]|$)/i;

const FIND_EMAIL_STATUS: ReadonlyMap<string, NormalizedEmailStatus> = new Map([
    ['valid', 'verified'],
    ['accept_all', 'catch_all'],
    ['invalid', 'invalid'],
    ['unknown', 'risky'],
]);

function normalizeDomainHostname(value: string): string | undefined {
    let candidate = value.trim();
    if (!candidate) return undefined;
    candidate = candidate.replace(/^https?:\/\//i, '');
    candidate = candidate.split(/[/?#]/, 1)[0] ?? '';
    candidate = candidate.replace(/:\d+$/, '');
    candidate = candidate.toLowerCase();
    if (candidate.startsWith('www.')) candidate = candidate.slice(4);
    return DOMAIN_HOSTNAME_PATTERN.test(candidate) ? candidate : undefined;
}

function buildFindEmailQuery(input: FindEmailInput): URLSearchParams {
    const query = new URLSearchParams();
    const domain = normalizeDomainHostname(input.domainOrCompany);
    if (domain) {
        query.set('domain', domain);
    } else {
        query.set('company', input.domainOrCompany.trim());
    }

    const firstname = (input.firstname ?? '').trim();
    const lastname = (input.lastname ?? '').trim();
    if (firstname && lastname) {
        query.set('first_name', firstname);
        query.set('last_name', lastname);
    } else {
        query.set('full_name', [firstname, lastname].filter(Boolean).join(' '));
    }
    return query;
}

function mapFindEmailResponse(body: Record<string, unknown>): FindEmailOutcome {
    const data = body.data;
    if (!isRecord(data)) throw new Error('Tomba malformed response');
    const email = firstString(data.email);
    if (!email) return { emails: [], status: 'not_found', reason: 'not_found' };

    const verification = isRecord(data.verification) ? data.verification : undefined;
    const rawStatus = typeof verification?.status === 'string' ? verification.status.trim() : '';
    const candidate: EmailCandidate = {
        email: truncateText(email, MAX_EMAIL_LENGTH),
        status: FIND_EMAIL_STATUS.get(rawStatus) ?? 'unknown',
        certainty: truncateText(rawStatus, MAX_CERTAINTY_LENGTH),
    };
    return { emails: [candidate], status: 'found', reason: 'found' };
}

function mapVerifyEmailResponse(body: Record<string, unknown>): TombaVerifyEmailResult {
    const data = body.data;
    if (!isRecord(data)) throw new Error('Tomba malformed response');
    const emailData = data.email;
    if (!isRecord(emailData)) throw new Error('Tomba malformed response');
    const status = typeof emailData.status === 'string' ? emailData.status.trim() : '';
    if (!status) throw new Error('Tomba malformed response: missing email status');

    if (status === 'valid') return { status: 'valid', reason: 'valid' };
    if (status === 'accept_all') return { status: 'catch_all', reason: 'catch_all_domain' };
    if (status === 'invalid') return { status: 'invalid', reason: 'invalid' };
    if (status === 'disposable') return { status: 'invalid', reason: 'disposable_email' };
    throw new Error(`Tomba: uncertain result — status=${truncateText(status, MAX_STATUS_LABEL_LENGTH)}`);
}

function isLinkedinProfileUrl(value: string): boolean {
    return LINKEDIN_PROFILE_URL_PATTERN.test(value.trim());
}

function buildFindPhoneQuery(input: FindPhoneInput): URLSearchParams {
    const query = new URLSearchParams();
    const email = input.email?.trim();
    const profileUrl = input.profileUrl?.trim();
    if (email) {
        query.set('email', email);
    } else if (profileUrl && isLinkedinProfileUrl(profileUrl)) {
        query.set('linkedin', profileUrl);
    } else {
        throw new Error('Tomba phone search supports email or LinkedIn profile URLs');
    }
    query.set('full', 'true');
    return query;
}

function extractTombaPhones(data: unknown): string[] | undefined {
    if (!Array.isArray(data)) return undefined;
    const phones: string[] = [];
    for (const entry of data) {
        if (phones.length >= MAX_RETURNED_RESULTS) break;
        if (!isRecord(entry)) continue;
        if (entry.valid === false) continue;
        const phone = firstString(entry.e164_format, entry.intl_format, entry.local_format);
        if (!phone) continue;
        phones.push(truncateText(phone, MAX_PHONE_LENGTH));
    }
    return phones;
}

function mapFindPhoneResponse(body: Record<string, unknown>): FindPhoneOutcome {
    const phones = extractTombaPhones(body.data);
    if (!phones) throw new Error('Tomba malformed response');
    if (phones.length === 0) return { phones: [], status: 'not_found', reason: 'not_found' };
    return { phones, status: 'found', reason: 'found' };
}

function formatTombaHttpError(status: number, body: unknown): string {
    const errors = isRecord(body) && isRecord(body.errors) ? body.errors : undefined;
    const type = typeof errors?.type === 'string' ? errors.type.trim() : '';
    const message = typeof errors?.message === 'string' ? errors.message.trim() : '';
    const lowerType = type.toLowerCase();

    if (
        status === 401
        || /auth|unauthorized|invalid.?key|missing.?key|api.?key|credential|token/i.test(lowerType)
        || (status === 400 && /auth|unauthorized|invalid.?key|missing.?key|api.?key|credential|secret/i.test(message))
    ) {
        return `Tomba authentication failed (${status}) — check TOMBA_API_KEY and TOMBA_SECRET_KEY`;
    }
    if (status === 429 || /rate.?limit/i.test(lowerType)) {
        return `Tomba rate limit exceeded (${status})`;
    }
    if (status === 402 || /quota|credit|payment/i.test(lowerType)) {
        return `Tomba quota exceeded (${status})`;
    }
    if (status === 408 || /timeout/i.test(lowerType)) {
        return `Tomba request timed out (${status})`;
    }
    const detail = [type, message].filter(Boolean).join(': ');
    return detail ? `Tomba error: ${detail}` : `Tomba HTTP ${status}`;
}

function sanitizeError(error: unknown, credentials: TombaCredentials): Error {
    return sanitizeProviderErrorMessage(error, 'Tomba request failed', [
        credentials.apiKey,
        credentials.secretKey,
    ]);
}

export function createTombaClient(deps: TombaClientDeps): TombaClient {
    const credentials: TombaCredentials = {
        apiKey: deps.apiKey.trim(),
        secretKey: deps.secretKey.trim(),
    };
    if (!credentials.apiKey) throw new Error('TOMBA_API_KEY is not configured');
    if (!credentials.secretKey) throw new Error('TOMBA_SECRET_KEY is not configured');

    const fetchImpl: typeof fetch = deps.fetch
        ?? ((input, init) => globalThis.fetch(input, init));
    const requestTimeoutMs = deps.requestTimeoutMs ?? TOMBA_DEFAULT_REQUEST_TIMEOUT_MS;

    async function request(path: string, query: URLSearchParams): Promise<Record<string, unknown>> {
        const url = `${TOMBA_API_BASE_URL}${path}?${query.toString()}`;
        let response: Response;
        try {
            response = await fetchImpl(url, {
                method: 'GET',
                headers: {
                    'X-Tomba-Key': credentials.apiKey,
                    'X-Tomba-Secret': credentials.secretKey,
                },
                signal: AbortSignal.timeout(requestTimeoutMs),
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const isTimeout = error instanceof Error && (
                error.name === 'TimeoutError'
                || error.name === 'AbortError'
                || /timeout|timed out|aborted due to timeout/i.test(message)
            );
            if (isTimeout) throw new Error('Tomba request timed out');
            throw new Error(`Tomba network error: ${message || 'request failed'}`);
        }

        const status = typeof response.status === 'number' ? response.status : 200;
        const ok = typeof response.ok === 'boolean'
            ? response.ok
            : status >= 200 && status < 300;
        if (!ok) {
            const errorBody = await readBoundedJsonResponse(response, {
                maxBytes: TOMBA_MAX_RESPONSE_BYTES,
                providerLabel: 'Tomba',
            });
            throw new Error(formatTombaHttpError(status, errorBody));
        }

        const data = await readBoundedJsonResponse(response, {
            maxBytes: TOMBA_MAX_RESPONSE_BYTES,
            providerLabel: 'Tomba',
        });
        if (!isRecord(data)) throw new Error('Tomba malformed response');
        return data;
    }

    function sanitized<T>(operation: () => Promise<T>): Promise<T> {
        return operation().catch((error) => {
            throw sanitizeError(error, credentials);
        });
    }

    async function verifyEmail(email: string): Promise<TombaVerifyEmailResult> {
        return sanitized(async () => {
            const data = await request('/email-verifier', new URLSearchParams({ email }));
            return mapVerifyEmailResponse(data);
        });
    }

    async function findEmail(input: FindEmailInput): Promise<FindEmailOutcome> {
        return sanitized(async () => {
            const data = await request('/email-finder', buildFindEmailQuery(input));
            return mapFindEmailResponse(data);
        });
    }

    async function findPhone(input: FindPhoneInput): Promise<FindPhoneOutcome> {
        return sanitized(async () => {
            const data = await request('/phone-finder', buildFindPhoneQuery(input));
            return mapFindPhoneResponse(data);
        });
    }

    return { verifyEmail, findEmail, findPhone };
}
