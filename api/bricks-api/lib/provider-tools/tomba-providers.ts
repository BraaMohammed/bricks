import { errorMessage, readNonEmptyEnv, redactSecret } from './env';
import { truncateErrorMessage } from './errors';
import {
    createTombaClient,
    type TombaClient,
    type TombaClientDeps,
} from './tomba-client';
import type {
    Env,
    FindEmailInput,
    FindEmailOutcome,
    FindPhoneInput,
    FindPhoneOutcome,
    RouteProvider,
    ValidateEmailResponse,
} from './types';

export const TOMBA_PROVIDER_NAME = 'tomba';
const TOMBA_API_KEY_ENV = 'TOMBA_API_KEY';
const TOMBA_SECRET_KEY_ENV = 'TOMBA_SECRET_KEY';

export interface TombaProviderDeps {
    client?: TombaClient;
    clientDeps?: Omit<TombaClientDeps, 'apiKey' | 'secretKey'>;
}

export function isTombaConfigured(env: Env = process.env): boolean {
    return readNonEmptyEnv(env, TOMBA_API_KEY_ENV) !== undefined
        && readNonEmptyEnv(env, TOMBA_SECRET_KEY_ENV) !== undefined;
}

function requireTombaCredentials(env: Env): { apiKey: string; secretKey: string } {
    const apiKey = readNonEmptyEnv(env, TOMBA_API_KEY_ENV);
    const secretKey = readNonEmptyEnv(env, TOMBA_SECRET_KEY_ENV);
    if (!apiKey || !secretKey) {
        throw new Error('TOMBA_API_KEY and TOMBA_SECRET_KEY must both be configured');
    }
    return { apiKey, secretKey };
}

function resolveClient(
    credentials: { apiKey: string; secretKey: string },
    deps: TombaProviderDeps,
): TombaClient {
    return deps.client ?? createTombaClient({ ...deps.clientDeps, ...credentials });
}

function sanitizeProviderError(error: unknown, apiKey: string, secretKey: string): Error {
    const raw = errorMessage(error) || 'Tomba request failed';
    const redacted = redactSecret(redactSecret(raw, apiKey), secretKey);
    return new Error(truncateErrorMessage(redacted));
}

function createTombaProvider<TInput, TResult>(
    deps: TombaProviderDeps,
    invoke: (client: TombaClient, input: TInput) => Promise<TResult>,
): RouteProvider<TInput, TResult> {
    return {
        name: TOMBA_PROVIDER_NAME,
        isConfigured: (env) => isTombaConfigured(env),
        run: async (input, env) => {
            const credentials = requireTombaCredentials(env);
            const client = resolveClient(credentials, deps);
            try {
                return await invoke(client, input);
            } catch (error) {
                throw sanitizeProviderError(error, credentials.apiKey, credentials.secretKey);
            }
        },
    };
}

export function createTombaVerifyEmailProvider(
    deps: TombaProviderDeps = {},
): RouteProvider<string, ValidateEmailResponse> {
    return createTombaProvider<string, ValidateEmailResponse>(deps, async (client, email) => {
        const result = await client.verifyEmail(email);
        return {
            email,
            status: result.status,
            service: TOMBA_PROVIDER_NAME,
            reason: result.reason,
            error: null,
        };
    });
}

export function createTombaFindEmailProvider(
    deps: TombaProviderDeps = {},
): RouteProvider<FindEmailInput, FindEmailOutcome> {
    return createTombaProvider<FindEmailInput, FindEmailOutcome>(deps, (client, input) =>
        client.findEmail({
            firstname: input.firstname,
            lastname: input.lastname,
            domainOrCompany: input.domainOrCompany,
        }),
    );
}

export function createTombaFindPhoneProvider(
    deps: TombaProviderDeps = {},
): RouteProvider<FindPhoneInput, FindPhoneOutcome> {
    return createTombaProvider<FindPhoneInput, FindPhoneOutcome>(
        deps,
        (client, input) => client.findPhone(input),
    );
}
