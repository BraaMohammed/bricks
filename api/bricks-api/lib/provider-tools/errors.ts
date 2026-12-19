import { errorMessage, redactEnvSecrets } from './env';
import type { Env } from './types';

/** Maximum length for provider or handler error strings returned to callers/logs. */
export const MAX_ERROR_MESSAGE_LENGTH = 500;

export function truncateText(value: string, maxLength: number): string {
    if (maxLength <= 0) return '';
    if (value.length <= maxLength) return value;
    return `${value.slice(0, maxLength - 1)}…`;
}

export function truncateErrorMessage(
    value: string,
    maxLength: number = MAX_ERROR_MESSAGE_LENGTH,
): string {
    return truncateText(value, maxLength);
}

/** Redact configured secrets first, then bound the message length. */
export function sanitizeErrorMessage(
    error: unknown,
    env?: Env,
    maxLength: number = MAX_ERROR_MESSAGE_LENGTH,
): string {
    const raw = errorMessage(error);
    const redacted = env ? redactEnvSecrets(raw, env) : raw;
    return truncateErrorMessage(redacted || 'Unknown error', maxLength);
}
