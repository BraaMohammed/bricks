import { truncateErrorMessage } from './errors';
import type { Env, RouteProvider } from './types';

export type { RouteProvider } from './types';

export type WaterfallOutcome<TResult> =
    | { kind: 'result'; service: string; result: TResult }
    | { kind: 'all_failed'; lastError: string }
    | { kind: 'no_providers' };

export interface WaterfallOptions {
    beforeAttempt?: (info: { providerName: string; attemptIndex: number }) => Promise<void>;
}

export async function runProviderWaterfall<TInput, TResult>(
    providers: RouteProvider<TInput, TResult>[],
    input: TInput,
    env: Env = process.env,
    options: WaterfallOptions = {},
): Promise<WaterfallOutcome<TResult>> {
    let attemptIndex = 0;
    let lastError = '';

    for (const provider of providers) {
        if (!provider.isConfigured(env)) continue;

        const currentAttemptIndex = attemptIndex;
        attemptIndex += 1;

        if (options.beforeAttempt) {
            await options.beforeAttempt({
                providerName: provider.name,
                attemptIndex: currentAttemptIndex,
            });
        }

        try {
            const result = await provider.run(input, env);
            return { kind: 'result', service: provider.name, result };
        } catch (error) {
            lastError = truncateErrorMessage(error instanceof Error
                ? (error.message || 'Provider failed')
                : String(error));
        }
    }

    if (attemptIndex === 0) return { kind: 'no_providers' };
    return { kind: 'all_failed', lastError };
}
