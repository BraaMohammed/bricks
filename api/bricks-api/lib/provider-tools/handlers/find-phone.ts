import { errorMessage, redactEnvSecrets } from '../env';
import { createIcypeasFindPhoneProvider } from '../icypeas-providers';
import { defaultCorsHeaders, jsonResponse, parseJsonBody } from '../http';
import { evaluateRouteAvailability } from '../registry';
import type {
    Env,
    FindPhoneInput,
    FindPhoneOutcome,
    FindPhoneResponse,
    RouteProvider,
} from '../types';
import { EMAIL_PATTERN, isPlainObject, routeUnavailableError } from '../validation';
import { runProviderWaterfall } from '../waterfall';

export interface FindPhoneHandlerDeps {
    env?: Env;
    providers?: RouteProvider<FindPhoneInput, FindPhoneOutcome>[];
}

type ValidationResult =
    | { ok: true; input: FindPhoneInput }
    | { ok: false; error: string };

function validateFindPhoneBody(body: unknown): ValidationResult {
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
    if (hasEmail && !EMAIL_PATTERN.test(normalizedEmail)) {
        return { ok: false, error: 'email must be a valid email address' };
    }
    return {
        ok: true,
        input: hasEmail ? { email: normalizedEmail } : { profileUrl: normalizedProfileUrl },
    };
}

export function createFindPhoneHandler(deps: FindPhoneHandlerDeps = {}) {
    return async (request: Request): Promise<Response> => {
        const env = deps.env ?? process.env;
        try {
            const parsed = await parseJsonBody(request);
            const validation = validateFindPhoneBody(parsed.ok ? parsed.body : undefined);
            if (!validation.ok) {
                return jsonResponse({ error: validation.error }, 400, defaultCorsHeaders);
            }
            const input = validation.input;
            const providers = deps.providers ?? [createIcypeasFindPhoneProvider()];
            const availability = evaluateRouteAvailability('find-phone', providers, env);

            if (!availability.available) {
                const reason = availability.reason;
                const unavailableResponse: FindPhoneResponse = {
                    phones: [],
                    status: 'service_error',
                    service: 'none',
                    reason,
                    error: routeUnavailableError(reason, 'find-phone'),
                };
                console.warn(`⚠️ find-phone unavailable: ${reason}`);
                return jsonResponse(unavailableResponse, 503, defaultCorsHeaders);
            }

            const outcome = await runProviderWaterfall(providers, input, env);

            if (outcome.kind === 'result') {
                const response: FindPhoneResponse = {
                    phones: outcome.result.phones,
                    status: outcome.result.status,
                    service: outcome.service,
                    reason: outcome.result.reason,
                    error: null,
                };
                console.log(`✅ find-phone completed via ${outcome.service}: ${response.status}`);
                return jsonResponse(response, 200, defaultCorsHeaders);
            }

            if (outcome.kind === 'no_providers') {
                const unavailableResponse: FindPhoneResponse = {
                    phones: [],
                    status: 'service_error',
                    service: 'none',
                    reason: 'no_providers_configured',
                    error: routeUnavailableError('no_providers_configured', 'find-phone'),
                };
                return jsonResponse(unavailableResponse, 503, defaultCorsHeaders);
            }

            const lastError = redactEnvSecrets(outcome.lastError, env);
            console.error(`❌ find-phone failed for all providers: ${lastError}`);
            const failedResponse: FindPhoneResponse = {
                phones: [],
                status: 'service_error',
                service: 'all_failed',
                reason: 'all_services_failed',
                error: lastError,
            };
            return jsonResponse(failedResponse, 200, defaultCorsHeaders);
        } catch (error) {
            const message = redactEnvSecrets(errorMessage(error), env);
            console.error(`💥 find-phone API error: ${message}`);
            const response: FindPhoneResponse = {
                phones: [],
                status: 'service_error',
                service: 'error',
                reason: 'internal_error',
                error: message,
            };
            return jsonResponse(response, 500, defaultCorsHeaders);
        }
    };
}

export const handleFindPhone = createFindPhoneHandler();
