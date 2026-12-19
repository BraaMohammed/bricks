import type {
  ProviderSearchOutcome,
  RetryableStreakState,
} from './types';

export const MAX_PROVIDER_CONSECUTIVE_RETRYABLE_FAILURES = 3;

export function createRetryableStreak(): RetryableStreakState {
  return { consecutive: 0 };
}

export function trackConsecutiveRetryableFailures(
  outcomes: ProviderSearchOutcome[],
  streak: RetryableStreakState,
): string | undefined {
  let capFailureError: string | undefined;
  for (const outcome of outcomes) {
    if (outcome.local) continue;
    if (outcome.successful) {
      streak.consecutive = 0;
      streak.lastError = undefined;
    } else if (outcome.errorKind === 'retryable') {
      streak.consecutive += 1;
      streak.lastError = outcome.error;
      if (
        streak.consecutive >= MAX_PROVIDER_CONSECUTIVE_RETRYABLE_FAILURES &&
        !capFailureError
      ) {
        capFailureError = streak.lastError;
      }
    } else {
      streak.consecutive = 0;
      streak.lastError = undefined;
    }
  }
  return capFailureError;
}
