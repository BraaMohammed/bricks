import { isEnvFlagEnabled, ROUTE_FLAG_NAMES } from './env';
import {
    createIcypeasFindEmailProvider,
    createIcypeasFindPeopleProvider,
    createIcypeasFindPhoneProvider,
} from './icypeas-providers';
import { createVerificationProviders } from './verification-providers';
import type {
    Env,
    ProviderRouteId,
    ProviderToolAvailability,
    UnavailableReason,
} from './types';

export { ROUTE_FLAG_NAMES };

export type RouteAvailability =
    | { available: true }
    | { available: false; reason: UnavailableReason };

export function evaluateRouteAvailability(
    route: ProviderRouteId,
    providers: Array<{ isConfigured(env: Env): boolean }>,
    env: Env = process.env,
): RouteAvailability {
    if (!isEnvFlagEnabled(env[ROUTE_FLAG_NAMES[route]])) {
        return { available: false, reason: 'route_disabled' };
    }
    if (!providers.some((provider) => provider.isConfigured(env))) {
        return { available: false, reason: 'no_providers_configured' };
    }
    return { available: true };
}

export function getDefaultRouteProviders(
    route: ProviderRouteId,
): Array<{ isConfigured(env: Env): boolean }> {
    switch (route) {
        case 'find-people':
            return [createIcypeasFindPeopleProvider()];
        case 'find-email':
            return [createIcypeasFindEmailProvider()];
        case 'find-phone':
            return [createIcypeasFindPhoneProvider()];
        case 'verify-email':
            return createVerificationProviders();
    }
}

export function isRouteAvailable(
    route: ProviderRouteId,
    env: Env = process.env,
): boolean {
    return evaluateRouteAvailability(route, getDefaultRouteProviders(route), env).available;
}

export function getProviderToolAvailability(
    env: Env = process.env,
): ProviderToolAvailability {
    return {
        findPeople: isRouteAvailable('find-people', env),
        findEmail: isRouteAvailable('find-email', env),
        findPhone: isRouteAvailable('find-phone', env),
        verifyEmail: isRouteAvailable('verify-email', env),
    };
}
