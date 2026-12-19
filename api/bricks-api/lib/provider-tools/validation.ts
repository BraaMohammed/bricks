import type { UnavailableReason } from './types';

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

export function routeUnavailableError(reason: UnavailableReason, routeLabel: string): string {
    return reason === 'route_disabled'
        ? `${routeLabel} route is disabled`
        : `No providers are configured for ${routeLabel}`;
}
