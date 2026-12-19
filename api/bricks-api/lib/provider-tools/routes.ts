import { sanitizeErrorMessage } from './errors';
import { defaultCorsHeaders, jsonResponse, parseJsonBody, utf8ByteLength } from './http';
import type {
    Env,
    FindEmailInput,
    FindEmailOutcome,
    FindEmailResponse,
    FindPeopleInput,
    FindPeopleOutcome,
    FindPeopleResponse,
    FindPhoneInput,
    FindPhoneOutcome,
    FindPhoneResponse,
    ProviderRouteId,
    RouteProvider,
} from './types';
import { getDefaultRouteProviders, isRouteFlagEnabled } from './registry';
import { EMAIL_PATTERN, isPlainObject, routeUnavailableError } from './validation';
import { runProviderWaterfall } from './waterfall';

const MAX_FIND_EMAIL_NAME_LENGTH = 200;
const MAX_FIND_EMAIL_DOMAIN_LENGTH = 255;
const MAX_FIND_PHONE_EMAIL_LENGTH = 320;
const MAX_FIND_PHONE_PROFILE_URL_LENGTH = 2048;
const MAX_PEOPLE_QUERY_KEYS = 50;
const MAX_PEOPLE_QUERY_DEPTH = 6;
const MAX_PEOPLE_QUERY_ARRAY_LENGTH = 200;
const MAX_PEOPLE_QUERY_STRING_LENGTH = 1000;
const MAX_PEOPLE_QUERY_BYTES = 16 * 1024;
const MAX_PAGINATION_TOKEN_LENGTH = 32768;
const MAX_RETURNED_LEADS = 25;
const DEFAULT_PAGE_SIZE = 10;
const MAX_PAGE_SIZE = 25;

export type RouteValidationResult<TInput> =
    | { ok: true; input: TInput }
    | { ok: false; error: string };

export interface RouteHandlerDeps<TInput, TResult> {
    env?: Env;
    providers?: RouteProvider<TInput, TResult>[];
}

export interface RouteServiceErrorContext {
    service: string;
    reason: string;
    error: string;
}

export interface WaterfallRouteDefinition<TInput, TResult> {
    id: ProviderRouteId;
    label: string;
    validateBody: (body: unknown) => RouteValidationResult<TInput>;
    defaultProviders: () => RouteProvider<TInput, TResult>[];
    buildSuccessResponse: (service: string, result: TResult) => unknown;
    buildServiceErrorResponse: (context: RouteServiceErrorContext) => unknown;
    summarizeSuccess?: (result: TResult) => string;
}

export function createWaterfallRouteHandler<TInput, TResult>(
    definition: WaterfallRouteDefinition<TInput, TResult>,
    deps: RouteHandlerDeps<TInput, TResult> = {},
): (request: Request) => Promise<Response> {
    return async (request: Request): Promise<Response> => {
        const env = deps.env ?? process.env;
        try {
            const parsed = await parseJsonBody(request);
            const validation = definition.validateBody(parsed.ok ? parsed.body : undefined);
            if (!validation.ok) {
                return jsonResponse({ error: validation.error }, 400, defaultCorsHeaders);
            }
            const input = validation.input;

            if (!isRouteFlagEnabled(definition.id, env)) {
                const reason = 'route_disabled';
                console.warn(`⚠️ ${definition.label} unavailable: ${reason}`);
                return jsonResponse(
                    definition.buildServiceErrorResponse({
                        service: 'none',
                        reason,
                        error: routeUnavailableError(reason, definition.label),
                    }),
                    503,
                    defaultCorsHeaders,
                );
            }

            const providers = deps.providers ?? definition.defaultProviders();
            const outcome = await runProviderWaterfall(providers, input, env);

            if (outcome.kind === 'result') {
                const response = definition.buildSuccessResponse(outcome.service, outcome.result);
                const summary = definition.summarizeSuccess?.(outcome.result);
                console.log(
                    `✅ ${definition.label} completed via ${outcome.service}${summary ? `: ${summary}` : ''}`,
                );
                return jsonResponse(response, 200, defaultCorsHeaders);
            }

            if (outcome.kind === 'no_providers') {
                const reason = 'no_providers_configured';
                return jsonResponse(
                    definition.buildServiceErrorResponse({
                        service: 'none',
                        reason,
                        error: routeUnavailableError(reason, definition.label),
                    }),
                    503,
                    defaultCorsHeaders,
                );
            }

            const lastError = sanitizeErrorMessage(outcome.lastError, env);
            console.error(`❌ ${definition.label} failed for all providers: ${lastError}`);
            return jsonResponse(
                definition.buildServiceErrorResponse({
                    service: 'all_failed',
                    reason: 'all_services_failed',
                    error: lastError,
                }),
                200,
                defaultCorsHeaders,
            );
        } catch (error) {
            const message = sanitizeErrorMessage(error, env);
            console.error(`💥 ${definition.label} API error: ${message}`);
            return jsonResponse(
                definition.buildServiceErrorResponse({
                    service: 'error',
                    reason: 'internal_error',
                    error: message,
                }),
                500,
                defaultCorsHeaders,
            );
        }
    };
}

export function validateFindEmailBody(body: unknown): RouteValidationResult<FindEmailInput> {
    if (!isPlainObject(body)) {
        return { ok: false, error: 'Request body must be a JSON object' };
    }
    const { firstname, lastname, domainOrCompany } = body;
    if (firstname !== undefined && typeof firstname !== 'string') {
        return { ok: false, error: 'firstname must be a string' };
    }
    if (lastname !== undefined && typeof lastname !== 'string') {
        return { ok: false, error: 'lastname must be a string' };
    }
    if (typeof domainOrCompany !== 'string' || domainOrCompany.trim().length === 0) {
        return { ok: false, error: 'domainOrCompany must be a non-empty string' };
    }
    const normalizedFirstname = (firstname ?? '').trim();
    const normalizedLastname = (lastname ?? '').trim();
    const normalizedDomainOrCompany = domainOrCompany.trim();
    if (normalizedFirstname.length > MAX_FIND_EMAIL_NAME_LENGTH) {
        return { ok: false, error: `firstname must be at most ${MAX_FIND_EMAIL_NAME_LENGTH} characters` };
    }
    if (normalizedLastname.length > MAX_FIND_EMAIL_NAME_LENGTH) {
        return { ok: false, error: `lastname must be at most ${MAX_FIND_EMAIL_NAME_LENGTH} characters` };
    }
    if (normalizedDomainOrCompany.length > MAX_FIND_EMAIL_DOMAIN_LENGTH) {
        return {
            ok: false,
            error: `domainOrCompany must be at most ${MAX_FIND_EMAIL_DOMAIN_LENGTH} characters`,
        };
    }
    if (!normalizedFirstname && !normalizedLastname) {
        return { ok: false, error: 'At least one of firstname or lastname is required' };
    }
    return {
        ok: true,
        input: {
            firstname: normalizedFirstname,
            lastname: normalizedLastname,
            domainOrCompany: normalizedDomainOrCompany,
        },
    };
}

const PROFILE_URL_PATTERN = /^(?:https?:\/\/[^\s/?#]+(?:[/?#]\S*)?|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?)$/i;

function isValidProfileUrl(value: string): boolean {
    return PROFILE_URL_PATTERN.test(value);
}

export function validateFindPhoneBody(body: unknown): RouteValidationResult<FindPhoneInput> {
    if (!isPlainObject(body)) {
        return { ok: false, error: 'Request body must be a JSON object' };
    }
    const { email, profileUrl } = body;
    if (email !== undefined && typeof email !== 'string') {
        return { ok: false, error: 'email must be a string' };
    }
    if (profileUrl !== undefined && typeof profileUrl !== 'string') {
        return { ok: false, error: 'profileUrl must be a string' };
    }
    const normalizedEmail = (email ?? '').trim();
    const normalizedProfileUrl = (profileUrl ?? '').trim();
    const hasEmail = normalizedEmail.length > 0;
    const hasProfileUrl = normalizedProfileUrl.length > 0;

    if (hasEmail && hasProfileUrl) {
        return { ok: false, error: 'Provide exactly one of email or profileUrl' };
    }
    if (!hasEmail && !hasProfileUrl) {
        return { ok: false, error: 'Provide one of email or profileUrl' };
    }
    if (hasEmail) {
        if (normalizedEmail.length > MAX_FIND_PHONE_EMAIL_LENGTH) {
            return { ok: false, error: `email must be at most ${MAX_FIND_PHONE_EMAIL_LENGTH} characters` };
        }
        if (!EMAIL_PATTERN.test(normalizedEmail)) {
            return { ok: false, error: 'email must be a valid email address' };
        }
    }
    if (hasProfileUrl) {
        if (normalizedProfileUrl.length > MAX_FIND_PHONE_PROFILE_URL_LENGTH) {
            return {
                ok: false,
                error: `profileUrl must be at most ${MAX_FIND_PHONE_PROFILE_URL_LENGTH} characters`,
            };
        }
        if (!isValidProfileUrl(normalizedProfileUrl)) {
            return { ok: false, error: 'profileUrl must be a valid URL or profile path' };
        }
    }
    return {
        ok: true,
        input: hasEmail ? { email: normalizedEmail } : { profileUrl: normalizedProfileUrl },
    };
}

function validateQueryValue(value: unknown, depth: number): string | null {
    if (depth > MAX_PEOPLE_QUERY_DEPTH) {
        return `query must not be nested deeper than ${MAX_PEOPLE_QUERY_DEPTH} levels`;
    }
    if (typeof value === 'string') {
        return value.length > MAX_PEOPLE_QUERY_STRING_LENGTH
            ? `query strings must be at most ${MAX_PEOPLE_QUERY_STRING_LENGTH} characters`
            : null;
    }
    if (value === null || typeof value === 'number' || typeof value === 'boolean') {
        return null;
    }
    if (Array.isArray(value)) {
        if (value.length > MAX_PEOPLE_QUERY_ARRAY_LENGTH) {
            return `query arrays must contain at most ${MAX_PEOPLE_QUERY_ARRAY_LENGTH} items`;
        }
        for (const item of value) {
            const error = validateQueryValue(item, depth + 1);
            if (error) return error;
        }
        return null;
    }
    if (isPlainObject(value)) {
        for (const nested of Object.values(value)) {
            const error = validateQueryValue(nested, depth + 1);
            if (error) return error;
        }
        return null;
    }
    return 'query contains an unsupported value';
}

export function validateFindPeopleBody(body: unknown): RouteValidationResult<FindPeopleInput> {
    if (!isPlainObject(body)) {
        return { ok: false, error: 'Request body must be a JSON object' };
    }
    const { query, pagination } = body;
    if (!isPlainObject(query) || Object.keys(query).length === 0) {
        return { ok: false, error: 'query must be a non-empty object' };
    }
    if (Object.keys(query).length > MAX_PEOPLE_QUERY_KEYS) {
        return { ok: false, error: `query must have at most ${MAX_PEOPLE_QUERY_KEYS} top-level keys` };
    }
    let serializedQuery: string;
    try {
        serializedQuery = JSON.stringify(query);
    } catch {
        return { ok: false, error: 'query must be JSON-serializable' };
    }
    if (utf8ByteLength(serializedQuery) > MAX_PEOPLE_QUERY_BYTES) {
        return { ok: false, error: 'query must be at most 16 KiB when serialized' };
    }
    const queryError = validateQueryValue(query, 0);
    if (queryError) {
        return { ok: false, error: queryError };
    }

    let size = DEFAULT_PAGE_SIZE;
    let token: string | undefined;

    if (pagination !== undefined) {
        if (!isPlainObject(pagination)) {
            return { ok: false, error: 'pagination must be an object' };
        }
        const rawSize = pagination.size;
        if (rawSize !== undefined) {
            if (typeof rawSize !== 'number' || !Number.isInteger(rawSize) || rawSize < 1) {
                return { ok: false, error: 'pagination.size must be an integer of at least 1' };
            }
            size = Math.min(MAX_PAGE_SIZE, rawSize);
        }
        const rawToken = pagination.token;
        if (rawToken !== undefined) {
            if (typeof rawToken !== 'string') {
                return { ok: false, error: 'pagination.token must be a string' };
            }
            if (rawToken.length > MAX_PAGINATION_TOKEN_LENGTH) {
                return {
                    ok: false,
                    error: `pagination.token must be at most ${MAX_PAGINATION_TOKEN_LENGTH} characters`,
                };
            }
            if (rawToken) token = rawToken;
        }
    }

    const forwardPagination: FindPeopleInput['pagination'] = { size };
    if (token) forwardPagination.token = token;

    return {
        ok: true,
        input: {
            query,
            pagination: forwardPagination,
        },
    };
}

function findEmailSuccessResponse(service: string, outcome: FindEmailOutcome): FindEmailResponse {
    return {
        emails: outcome.emails,
        status: outcome.status,
        service,
        reason: outcome.reason,
        error: null,
    };
}

function findEmailServiceErrorResponse(context: RouteServiceErrorContext): FindEmailResponse {
    return {
        emails: [],
        status: 'service_error',
        service: context.service,
        reason: context.reason,
        error: context.error,
    };
}

export const findEmailRouteDefinition: WaterfallRouteDefinition<FindEmailInput, FindEmailOutcome> = {
    id: 'find-email',
    label: 'find-email',
    validateBody: validateFindEmailBody,
    defaultProviders: () => getDefaultRouteProviders('find-email'),
    buildSuccessResponse: findEmailSuccessResponse,
    buildServiceErrorResponse: findEmailServiceErrorResponse,
    summarizeSuccess: (result) => result.status,
};

function findPhoneSuccessResponse(service: string, outcome: FindPhoneOutcome): FindPhoneResponse {
    return {
        phones: outcome.phones,
        status: outcome.status,
        service,
        reason: outcome.reason,
        error: null,
    };
}

function findPhoneServiceErrorResponse(context: RouteServiceErrorContext): FindPhoneResponse {
    return {
        phones: [],
        status: 'service_error',
        service: context.service,
        reason: context.reason,
        error: context.error,
    };
}

export const findPhoneRouteDefinition: WaterfallRouteDefinition<FindPhoneInput, FindPhoneOutcome> = {
    id: 'find-phone',
    label: 'find-phone',
    validateBody: validateFindPhoneBody,
    defaultProviders: () => getDefaultRouteProviders('find-phone'),
    buildSuccessResponse: findPhoneSuccessResponse,
    buildServiceErrorResponse: findPhoneServiceErrorResponse,
    summarizeSuccess: (result) => result.status,
};

function findPeopleSuccessResponse(service: string, outcome: FindPeopleOutcome): FindPeopleResponse {
    return {
        leads: outcome.leads.slice(0, MAX_RETURNED_LEADS),
        total: outcome.total,
        pagination: outcome.pagination,
        service,
        error: null,
    };
}

function findPeopleServiceErrorResponse(context: RouteServiceErrorContext): FindPeopleResponse {
    return {
        leads: [],
        total: 0,
        pagination: null,
        service: context.service,
        error: context.error,
    };
}

export const findPeopleRouteDefinition: WaterfallRouteDefinition<FindPeopleInput, FindPeopleOutcome> = {
    id: 'find-people',
    label: 'find-people',
    validateBody: validateFindPeopleBody,
    defaultProviders: () => getDefaultRouteProviders('find-people'),
    buildSuccessResponse: findPeopleSuccessResponse,
    buildServiceErrorResponse: findPeopleServiceErrorResponse,
    summarizeSuccess: (result) => `${Math.min(result.leads.length, MAX_RETURNED_LEADS)}/${result.total} leads`,
};
