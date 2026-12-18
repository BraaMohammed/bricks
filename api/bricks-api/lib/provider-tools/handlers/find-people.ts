import { errorMessage, redactEnvSecrets } from '../env';
import { createIcypeasFindPeopleProvider } from '../icypeas-providers';
import { defaultCorsHeaders, jsonResponse, parseJsonBody } from '../http';
import { evaluateRouteAvailability } from '../registry';
import type {
    Env,
    FindPeopleInput,
    FindPeopleOutcome,
    FindPeopleResponse,
    RouteProvider,
} from '../types';
import { isPlainObject, routeUnavailableError } from '../validation';
import { runProviderWaterfall } from '../waterfall';

const DEFAULT_PAGE_SIZE = 10;
const MAX_PAGE_SIZE = 25;
const MAX_RETURNED_LEADS = 25;

export interface FindPeopleHandlerDeps {
    env?: Env;
    providers?: RouteProvider<FindPeopleInput, FindPeopleOutcome>[];
}

type ValidationResult =
    | { ok: true; input: FindPeopleInput }
    | { ok: false; error: string };

function validateFindPeopleBody(body: unknown): ValidationResult {
    if (!isPlainObject(body)) {
        return { ok: false, error: 'Request body must be a JSON object' };
    }
    const { query, pagination } = body;
    if (!isPlainObject(query) || Object.keys(query).length === 0) {
        return { ok: false, error: 'query must be a non-empty object' };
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

export function createFindPeopleHandler(deps: FindPeopleHandlerDeps = {}) {
    return async (request: Request): Promise<Response> => {
        const env = deps.env ?? process.env;
        try {
            const parsed = await parseJsonBody(request);
            const validation = validateFindPeopleBody(parsed.ok ? parsed.body : undefined);
            if (!validation.ok) {
                return jsonResponse({ error: validation.error }, 400, defaultCorsHeaders);
            }
            const input = validation.input;
            const providers = deps.providers ?? [createIcypeasFindPeopleProvider()];
            const availability = evaluateRouteAvailability('find-people', providers, env);

            if (!availability.available) {
                const reason = availability.reason;
                console.warn(`⚠️ find-people unavailable: ${reason}`);
                const unavailableResponse: FindPeopleResponse = {
                    leads: [],
                    total: 0,
                    pagination: null,
                    service: 'none',
                    error: routeUnavailableError(reason, 'find-people'),
                };
                return jsonResponse(unavailableResponse, 503, defaultCorsHeaders);
            }

            const outcome = await runProviderWaterfall(providers, input, env);

            if (outcome.kind === 'result') {
                const leads = outcome.result.leads.slice(0, MAX_RETURNED_LEADS);
                const response: FindPeopleResponse = {
                    leads,
                    total: outcome.result.total,
                    pagination: outcome.result.pagination,
                    service: outcome.service,
                    error: null,
                };
                console.log(
                    `✅ find-people completed via ${outcome.service}: ${leads.length}/${response.total} leads`,
                );
                return jsonResponse(response, 200, defaultCorsHeaders);
            }

            if (outcome.kind === 'no_providers') {
                const unavailableResponse: FindPeopleResponse = {
                    leads: [],
                    total: 0,
                    pagination: null,
                    service: 'none',
                    error: routeUnavailableError('no_providers_configured', 'find-people'),
                };
                return jsonResponse(unavailableResponse, 503, defaultCorsHeaders);
            }

            const lastError = redactEnvSecrets(outcome.lastError, env);
            console.error(`❌ find-people failed for all providers: ${lastError}`);
            const failedResponse: FindPeopleResponse = {
                leads: [],
                total: 0,
                pagination: null,
                service: 'all_failed',
                error: lastError,
            };
            return jsonResponse(failedResponse, 200, defaultCorsHeaders);
        } catch (error) {
            const message = redactEnvSecrets(errorMessage(error), env);
            console.error(`💥 find-people API error: ${message}`);
            const response: FindPeopleResponse = {
                leads: [],
                total: 0,
                pagination: null,
                service: 'error',
                error: message,
            };
            return jsonResponse(response, 500, defaultCorsHeaders);
        }
    };
}

export const handleFindPeople = createFindPeopleHandler();
