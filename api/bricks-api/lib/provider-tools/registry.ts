import { isEnvFlagEnabled, ROUTE_FLAG_NAMES } from './env';
import {
    createIcypeasFindEmailProvider,
    createIcypeasFindPeopleProvider,
    createIcypeasFindPhoneProvider,
} from './icypeas-providers';
import {
    createTombaFindEmailProvider,
    createTombaFindPhoneProvider,
    type TombaProviderDeps,
} from './tomba-providers';
import { createVerificationProviders, type VerificationProviderDeps } from './verification-providers';
import type {
    Env,
    ProviderRouteId,
    ProviderToolAvailability,
    RouteInput,
    RouteOutcome,
    RouteProvider,
    UnavailableReason,
} from './types';

export { ROUTE_FLAG_NAMES };

export type RouteAvailability =
    | { available: true }
    | { available: false; reason: UnavailableReason };

export interface DefaultRouteProviderDeps {
    verification?: VerificationProviderDeps;
    tomba?: TombaProviderDeps;
}

export function evaluateRouteAvailability(
    route: ProviderRouteId,
    providers: Array<{ isConfigured(env: Env): boolean }>,
    env: Env = process.env,
): RouteAvailability {
    if (!isRouteFlagEnabled(route, env)) {
        return { available: false, reason: 'route_disabled' };
    }
    if (!providers.some((provider) => provider.isConfigured(env))) {
        return { available: false, reason: 'no_providers_configured' };
    }
    return { available: true };
}

export function isRouteFlagEnabled(route: ProviderRouteId, env: Env = process.env): boolean {
    return isEnvFlagEnabled(env[ROUTE_FLAG_NAMES[route]]);
}

/**
 * Single source of truth for each route's default provider list. The
 * capability endpoint and every route handler read from this function so
 * adding a provider only requires editing the registry (and the route
 * definition's adapters when its response shape changes).
 */
export function getDefaultRouteProviders<R extends ProviderRouteId>(
    route: R,
    deps: DefaultRouteProviderDeps = {},
): RouteProvider<RouteInput<R>, RouteOutcome<R>>[] {
    switch (route) {
        case 'find-people':
            return [createIcypeasFindPeopleProvider()] as RouteProvider<RouteInput<R>, RouteOutcome<R>>[];
        case 'find-email':
            return [
                createIcypeasFindEmailProvider(),
                createTombaFindEmailProvider(deps.tomba),
            ] as RouteProvider<RouteInput<R>, RouteOutcome<R>>[];
        case 'find-phone':
            return [
                createIcypeasFindPhoneProvider(),
                createTombaFindPhoneProvider(deps.tomba),
            ] as RouteProvider<RouteInput<R>, RouteOutcome<R>>[];
        case 'verify-email':
            return createVerificationProviders(deps.verification) as RouteProvider<RouteInput<R>, RouteOutcome<R>>[];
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
