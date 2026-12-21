import type { Env, RouteProvider } from './types';

export interface ClientRouteProviderOptions<TInput, TResult, TClient> {
    name: string;
    isConfigured(env: Env): boolean;
    createClient(env: Env): TClient;
    invoke(client: TClient, input: TInput): Promise<TResult>;
    sanitizeError(error: unknown, env: Env): Error;
}

export function createClientRouteProvider<TInput, TResult, TClient>(
    options: ClientRouteProviderOptions<TInput, TResult, TClient>,
): RouteProvider<TInput, TResult> {
    return {
        name: options.name,
        isConfigured: (env) => options.isConfigured(env),
        run: async (input, env) => {
            const client = options.createClient(env);
            try {
                return await options.invoke(client, input);
            } catch (error) {
                throw options.sanitizeError(error, env);
            }
        },
    };
}
