import { errorMessage, readNonEmptyEnv, redactSecret } from './env';
import {
    createIcypeasClient,
    type IcypeasClient,
    type IcypeasClientDeps,
} from './icypeas-client';
import type {
    Env,
    FindEmailInput,
    FindEmailOutcome,
    FindPeopleInput,
    FindPeopleOutcome,
    FindPhoneInput,
    FindPhoneOutcome,
    RouteProvider,
    ValidateEmailResponse,
} from './types';

export const ICYPEAS_PROVIDER_NAME = 'icypeas';
const ICYPEAS_API_KEY_ENV = 'ICYPEAS_API_KEY';

export interface IcypeasProviderDeps {
    client?: IcypeasClient;
    clientDeps?: Omit<IcypeasClientDeps, 'apiKey'>;
}

export function isIcypeasConfigured(env: Env = process.env): boolean {
    return readNonEmptyEnv(env, ICYPEAS_API_KEY_ENV) !== undefined;
}

function requireIcypeasApiKey(env: Env): string {
    const apiKey = readNonEmptyEnv(env, ICYPEAS_API_KEY_ENV);
    if (!apiKey) throw new Error('ICYPEAS_API_KEY is not configured');
    return apiKey;
}

function resolveClient(apiKey: string, deps: IcypeasProviderDeps): IcypeasClient {
    return deps.client ?? createIcypeasClient({ ...deps.clientDeps, apiKey });
}

function sanitizeProviderError(error: unknown, apiKey: string): Error {
    return new Error(redactSecret(errorMessage(error) || 'Icypeas request failed', apiKey));
}

export function createIcypeasVerifyEmailProvider(
    deps: IcypeasProviderDeps = {},
): RouteProvider<string, ValidateEmailResponse> {
    return {
        name: ICYPEAS_PROVIDER_NAME,
        isConfigured: (env) => isIcypeasConfigured(env),
        run: async (email, env) => {
            const apiKey = requireIcypeasApiKey(env);
            const client = resolveClient(apiKey, deps);
            try {
                const result = await client.verifyEmail(email);
                return {
                    email,
                    status: result.status,
                    service: ICYPEAS_PROVIDER_NAME,
                    reason: result.reason,
                    error: null,
                };
            } catch (error) {
                throw sanitizeProviderError(error, apiKey);
            }
        },
    };
}

export function createIcypeasFindEmailProvider(
    deps: IcypeasProviderDeps = {},
): RouteProvider<FindEmailInput, FindEmailOutcome> {
    return {
        name: ICYPEAS_PROVIDER_NAME,
        isConfigured: (env) => isIcypeasConfigured(env),
        run: async (input, env) => {
            const apiKey = requireIcypeasApiKey(env);
            const client = resolveClient(apiKey, deps);
            try {
                return await client.findEmail({
                    firstname: input.firstname,
                    lastname: input.lastname,
                    domainOrCompany: input.domainOrCompany,
                });
            } catch (error) {
                throw sanitizeProviderError(error, apiKey);
            }
        },
    };
}

export function createIcypeasFindPhoneProvider(
    deps: IcypeasProviderDeps = {},
): RouteProvider<FindPhoneInput, FindPhoneOutcome> {
    return {
        name: ICYPEAS_PROVIDER_NAME,
        isConfigured: (env) => isIcypeasConfigured(env),
        run: async (input, env) => {
            const apiKey = requireIcypeasApiKey(env);
            const client = resolveClient(apiKey, deps);
            try {
                return await client.findPhone(input);
            } catch (error) {
                throw sanitizeProviderError(error, apiKey);
            }
        },
    };
}

export function createIcypeasFindPeopleProvider(
    deps: IcypeasProviderDeps = {},
): RouteProvider<FindPeopleInput, FindPeopleOutcome> {
    return {
        name: ICYPEAS_PROVIDER_NAME,
        isConfigured: (env) => isIcypeasConfigured(env),
        run: async (input, env) => {
            const apiKey = requireIcypeasApiKey(env);
            const client = resolveClient(apiKey, deps);
            try {
                return await client.findPeople({
                    query: input.query,
                    pagination: input.pagination,
                });
            } catch (error) {
                throw sanitizeProviderError(error, apiKey);
            }
        },
    };
}
