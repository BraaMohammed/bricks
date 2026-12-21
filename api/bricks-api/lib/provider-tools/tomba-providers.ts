import { readNonEmptyEnv } from './env';
import { sanitizeProviderErrorMessage } from './provider-client-utils';
import { createClientRouteProvider } from './provider-factory';
import {
    createTombaClient,
    type TombaClient,
    type TombaClientDeps,
    type TombaCredentials,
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

function requireTombaCredentials(env: Env): TombaCredentials {
    const apiKey = readNonEmptyEnv(env, TOMBA_API_KEY_ENV);
    const secretKey = readNonEmptyEnv(env, TOMBA_SECRET_KEY_ENV);
    if (!apiKey || !secretKey) {
        throw new Error('TOMBA_API_KEY and TOMBA_SECRET_KEY must both be configured');
    }
    return { apiKey, secretKey };
}

function resolveClient(credentials: TombaCredentials, deps: TombaProviderDeps): TombaClient {
    return deps.client ?? createTombaClient({ ...deps.clientDeps, ...credentials });
}

function sanitizeProviderError(error: unknown, env: Env): Error {
    return sanitizeProviderErrorMessage(error, 'Tomba request failed', [
        readNonEmptyEnv(env, TOMBA_API_KEY_ENV),
        readNonEmptyEnv(env, TOMBA_SECRET_KEY_ENV),
    ]);
}

function createTombaProvider<TInput, TResult>(
    deps: TombaProviderDeps,
    invoke: (client: TombaClient, input: TInput) => Promise<TResult>,
): RouteProvider<TInput, TResult> {
    return createClientRouteProvider({
        name: TOMBA_PROVIDER_NAME,
        isConfigured: (env) => isTombaConfigured(env),
        createClient: (env) => resolveClient(requireTombaCredentials(env), deps),
        invoke,
        sanitizeError: sanitizeProviderError,
    });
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
