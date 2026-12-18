import { errorMessage, redactEnvSecrets } from '../env';
import { createIcypeasFindEmailProvider } from '../icypeas-providers';
import { defaultCorsHeaders, jsonResponse, parseJsonBody } from '../http';
import { evaluateRouteAvailability } from '../registry';
import type {
    Env,
    FindEmailInput,
    FindEmailOutcome,
    FindEmailResponse,
    RouteProvider,
} from '../types';
import { isPlainObject, routeUnavailableError } from '../validation';
import { runProviderWaterfall } from '../waterfall';

export interface FindEmailHandlerDeps {
    env?: Env;
    providers?: RouteProvider<FindEmailInput, FindEmailOutcome>[];
}

type ValidationResult =
    | { ok: true; input: FindEmailInput }
    | { ok: false; error: string };

function validateFindEmailBody(body: unknown): ValidationResult {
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
    if (!normalizedFirstname && !normalizedLastname) {
        return { ok: false, error: 'At least one of firstname or lastname is required' };
    }
    return {
        ok: true,
        input: {
            firstname: normalizedFirstname,
            lastname: normalizedLastname,
            domainOrCompany: domainOrCompany.trim(),
        },
    };
}

export function createFindEmailHandler(deps: FindEmailHandlerDeps = {}) {
    return async (request: Request): Promise<Response> => {
        const env = deps.env ?? process.env;
        try {
            const parsed = await parseJsonBody(request);
            const validation = validateFindEmailBody(parsed.ok ? parsed.body : undefined);
            if (!validation.ok) {
                return jsonResponse({ error: validation.error }, 400, defaultCorsHeaders);
            }
            const input = validation.input;
            const providers = deps.providers ?? [createIcypeasFindEmailProvider()];
            const availability = evaluateRouteAvailability('find-email', providers, env);

            if (!availability.available) {
                const reason = availability.reason;
                const unavailableResponse: FindEmailResponse = {
                    emails: [],
                    status: 'service_error',
                    service: 'none',
                    reason,
                    error: routeUnavailableError(reason, 'find-email'),
                };
                console.warn(`⚠️ find-email unavailable: ${reason}`);
                return jsonResponse(unavailableResponse, 503, defaultCorsHeaders);
            }

            const outcome = await runProviderWaterfall(providers, input, env);

            if (outcome.kind === 'result') {
                const response: FindEmailResponse = {
                    emails: outcome.result.emails,
                    status: outcome.result.status,
                    service: outcome.service,
                    reason: outcome.result.reason,
                    error: null,
                };
                console.log(`✅ find-email completed via ${outcome.service}: ${response.status}`);
                return jsonResponse(response, 200, defaultCorsHeaders);
            }

            if (outcome.kind === 'no_providers') {
                const unavailableResponse: FindEmailResponse = {
                    emails: [],
                    status: 'service_error',
                    service: 'none',
                    reason: 'no_providers_configured',
                    error: routeUnavailableError('no_providers_configured', 'find-email'),
                };
                return jsonResponse(unavailableResponse, 503, defaultCorsHeaders);
            }

            const lastError = redactEnvSecrets(outcome.lastError, env);
            console.error(`❌ find-email failed for all providers: ${lastError}`);
            const failedResponse: FindEmailResponse = {
                emails: [],
                status: 'service_error',
                service: 'all_failed',
                reason: 'all_services_failed',
                error: lastError,
            };
            return jsonResponse(failedResponse, 200, defaultCorsHeaders);
        } catch (error) {
            const message = redactEnvSecrets(errorMessage(error), env);
            console.error(`💥 find-email API error: ${message}`);
            const response: FindEmailResponse = {
                emails: [],
                status: 'service_error',
                service: 'error',
                reason: 'internal_error',
                error: message,
            };
            return jsonResponse(response, 500, defaultCorsHeaders);
        }
    };
}

export const handleFindEmail = createFindEmailHandler();
