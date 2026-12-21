import type { Env, ProviderRouteId } from './types';

export const ROUTE_FLAG_NAMES: Record<ProviderRouteId, string> = {
    'find-people': 'FIND_PEOPLE_ENABLED',
    'find-email': 'FIND_EMAIL_ENABLED',
    'find-phone': 'FIND_PHONE_ENABLED',
    'verify-email': 'VERIFY_EMAIL_ENABLED',
};

const DISABLED_FLAG_VALUES = new Set(['false', '0', 'off', 'no']);

const SECRET_ENV_KEYS = [
    'ICYPEAS_API_KEY',
    'TOMBA_API_KEY',
    'TOMBA_SECRET_KEY',
    'QUICK_EMAIL_VERIFICATION_KEY',
    'BILLION_VERIFIER_KEY',
    'MILLION_VERIFIER_KEY',
    'VERIFALIA_PASSWORD',
    'ZEROBOUNCE_KEY',
    'EMAILABLE_KEY',
    'HUNTER_KEY',
    'REOON_API_KEY',
];

export function isEnvFlagEnabled(raw: string | undefined): boolean {
    if (raw === undefined) return true;
    return !DISABLED_FLAG_VALUES.has(raw.trim().toLowerCase());
}

export function readNonEmptyEnv(env: Env, key: string): string | undefined {
    const value = env[key];
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

export function redactSecret(message: string, secret: string | undefined): string {
    if (!secret) return message;
    const trimmed = secret.trim();
    if (!trimmed) return message;
    return message.split(secret).join('[REDACTED]').split(trimmed).join('[REDACTED]');
}

export function redactEnvSecrets(message: string, env: Env): string {
    let redacted = message;
    for (const key of SECRET_ENV_KEYS) {
        redacted = redactSecret(redacted, env[key]);
    }
    return redacted;
}

export function errorMessage(error: unknown): string {
    if (error instanceof Error) return error.message || 'Unknown error';
    if (typeof error === 'string') return error;
    return String(error);
}
