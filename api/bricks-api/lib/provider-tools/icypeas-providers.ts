import { errorMessage, readNonEmptyEnv, redactSecret } from './env';
import { truncateErrorMessage } from './errors';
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
    return new Error(truncateErrorMessage(
        redactSecret(errorMessage(error) || 'Icypeas request failed', apiKey),
    ));
}

function createIcypeasProvider<TInput, TResult>(
    deps: IcypeasProviderDeps,
    invoke: (client: IcypeasClient, input: TInput) => Promise<TResult>,
): RouteProvider<TInput, TResult> {
    return {
        name: ICYPEAS_PROVIDER_NAME,
        isConfigured: (env) => isIcypeasConfigured(env),
        run: async (input, env) => {
            const apiKey = requireIcypeasApiKey(env);
            const client = resolveClient(apiKey, deps);
            try {
                return await invoke(client, input);
            } catch (error) {
                throw sanitizeProviderError(error, apiKey);
            }
        },
    };
}

export function createIcypeasVerifyEmailProvider(
    deps: IcypeasProviderDeps = {},
): RouteProvider<string, ValidateEmailResponse> {
    return createIcypeasProvider<string, ValidateEmailResponse>(deps, async (client, email) => {
        const result = await client.verifyEmail(email);
        return {
            email,
            status: result.status,
            service: ICYPEAS_PROVIDER_NAME,
            reason: result.reason,
            error: null,
        };
    });
}

export function createIcypeasFindEmailProvider(
    deps: IcypeasProviderDeps = {},
): RouteProvider<FindEmailInput, FindEmailOutcome> {
    return createIcypeasProvider<FindEmailInput, FindEmailOutcome>(deps, (client, input) =>
        client.findEmail({
            firstname: input.firstname,
            lastname: input.lastname,
            domainOrCompany: input.domainOrCompany,
        }),
    );
}

export function createIcypeasFindPhoneProvider(
    deps: IcypeasProviderDeps = {},
): RouteProvider<FindPhoneInput, FindPhoneOutcome> {
    return createIcypeasProvider<FindPhoneInput, FindPhoneOutcome>(
        deps,
        (client, input) => client.findPhone(input),
    );
}

export function createIcypeasFindPeopleProvider(
    deps: IcypeasProviderDeps = {},
): RouteProvider<FindPeopleInput, FindPeopleOutcome> {
    return createIcypeasProvider<FindPeopleInput, FindPeopleOutcome>(deps, (client, input) =>
        client.findPeople({
            query: input.query,
            pagination: input.pagination,
        }),
    );
}
