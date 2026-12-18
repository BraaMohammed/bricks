import { promises as dns } from 'dns';

import { errorMessage, isEnvFlagEnabled, redactEnvSecrets } from '../env';
import { defaultCorsHeaders, jsonResponse, parseJsonBody } from '../http';
import { evaluateRouteAvailability } from '../registry';
import type { Env, ValidateEmailResponse } from '../types';
import { EMAIL_PATTERN, isPlainObject } from '../validation';
import {
    createVerificationProviders,
    type VerificationProviderDeps,
} from '../verification-providers';
import { runProviderWaterfall } from '../waterfall';

export interface ValidateEmailHandlerDeps extends VerificationProviderDeps {
    env?: Env;
    resolveMx?: (domain: string) => Promise<Array<{ exchange: string; priority: number }>>;
    random?: () => number;
}

function defaultSleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function hasMxRecords(
    domain: string,
    resolveMx: (domain: string) => Promise<Array<{ exchange: string; priority: number }>>,
): Promise<boolean> {
    try {
        const records = await resolveMx(domain);
        return records.length > 0;
    } catch {
        // DNS error or NXDOMAIN → treat as no records
        return false;
    }
}

function routeDisabledResponse(email: string): Response {
    return jsonResponse(
        {
            email,
            status: 'service_error',
            service: 'none',
            reason: 'route_disabled',
            error: 'Email verification route is disabled',
        } satisfies ValidateEmailResponse,
        503,
        defaultCorsHeaders,
    );
}

function noServicesConfiguredResponse(email: string): Response {
    return jsonResponse(
        {
            email,
            status: 'service_error',
            service: 'none',
            reason: 'no_services_configured',
            error: 'No email validation API keys are configured. Add at least one service key to .env.local',
        } satisfies ValidateEmailResponse,
        200,
        defaultCorsHeaders,
    );
}

export function createValidateEmailHandler(deps: ValidateEmailHandlerDeps = {}) {
    return async (request: Request): Promise<Response> => {
        const env = deps.env ?? process.env;
        try {
            const parsed = await parseJsonBody(request);
            const body = parsed.ok && isPlainObject(parsed.body) ? parsed.body : {};
            const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';

            // ── Input validation ──────────────────────────────────────────────
            if (!email) {
                return jsonResponse(
                    {
                        email: '',
                        status: 'invalid',
                        service: 'syntax',
                        reason: 'missing_email',
                        error: 'Missing required field: email',
                    } satisfies ValidateEmailResponse,
                    400,
                    defaultCorsHeaders,
                );
            }

            // Basic RFC-style format check (we let the paid services do the deep syntax check)
            if (!EMAIL_PATTERN.test(email)) {
                return jsonResponse(
                    {
                        email,
                        status: 'invalid',
                        service: 'syntax',
                        reason: 'invalid_format',
                        error: null,
                    } satisfies ValidateEmailResponse,
                    200,
                    defaultCorsHeaders,
                );
            }

            if (!isEnvFlagEnabled(env.VERIFY_EMAIL_ENABLED)) {
                console.warn('⚠️ verify-email route disabled');
                return routeDisabledResponse(email);
            }

            const domain = email.split('@')[1];
            console.log(`📧 Validate-email request: ${email}`);

            // ── Layer 0: DNS/MX pre-filter ────────────────────────────────────
            // Free, instant — kills dead domains without spending any service credits.
            const resolveMx = deps.resolveMx ?? ((domainToResolve: string) => dns.resolveMx(domainToResolve));
            console.log(`  ↳ [0] DNS/MX check for domain: ${domain}`);
            const mxExists = await hasMxRecords(domain, resolveMx);
            if (!mxExists) {
                console.log(`  ❌ No MX records for ${domain} — email cannot be delivered`);
                return jsonResponse(
                    {
                        email,
                        status: 'invalid',
                        service: 'dns',
                        reason: 'no_mx_records',
                        error: null,
                    } satisfies ValidateEmailResponse,
                    200,
                    defaultCorsHeaders,
                );
            }
            console.log(`  ✅ MX records exist for ${domain} — proceeding to paid waterfall`);

            // ── Paid waterfall ────────────────────────────────────────────────
            const providers = createVerificationProviders(deps);
            const availability = evaluateRouteAvailability('verify-email', providers, env);

            if (!availability.available) {
                if (availability.reason === 'route_disabled') {
                    return routeDisabledResponse(email);
                }
                console.warn('  ⚠️ No email validation services configured (no API keys in env)');
                return noServicesConfiguredResponse(email);
            }

            const sleep = deps.sleep ?? defaultSleep;
            const random = deps.random ?? Math.random;
            const outcome = await runProviderWaterfall(providers, email, env, {
                beforeAttempt: async ({ providerName, attemptIndex }) => {
                    if (attemptIndex > 0) {
                        // Add a random delay between services to avoid slamming APIs after failures
                        const delayMs = 1500 + Math.floor(random() * 2000);
                        console.log(`  ⏱️ Delaying ${delayMs}ms before fallback to ${providerName}...`);
                        await sleep(delayMs);
                    }
                },
            });

            if (outcome.kind === 'result') {
                console.log(
                    `  ✅ ${outcome.service} → ${outcome.result.status} (${outcome.result.reason})`,
                );
                return jsonResponse(outcome.result, 200, defaultCorsHeaders);
            }

            if (outcome.kind === 'no_providers') {
                return noServicesConfiguredResponse(email);
            }

            const lastError = redactEnvSecrets(outcome.lastError, env);
            console.error(`❌ All validation service(s) failed. Last error: ${lastError}`);
            return jsonResponse(
                {
                    email,
                    status: 'service_error',
                    service: 'all_failed',
                    reason: 'all_services_failed',
                    error: lastError,
                } satisfies ValidateEmailResponse,
                200,
                defaultCorsHeaders,
            );
        } catch (error) {
            const message = redactEnvSecrets(errorMessage(error), env);
            console.error(`💥 Validate-email API error: ${message}`);
            return jsonResponse(
                {
                    email: '',
                    status: 'service_error',
                    service: 'error',
                    reason: 'internal_error',
                    error: message,
                } satisfies ValidateEmailResponse,
                500,
                defaultCorsHeaders,
            );
        }
    };
}

export const handleValidateEmail = createValidateEmailHandler();
