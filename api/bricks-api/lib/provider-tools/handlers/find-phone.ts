import { createWaterfallRouteHandler, findPhoneRouteDefinition } from '../routes';
import type { Env, FindPhoneInput, FindPhoneOutcome, RouteProvider } from '../types';

export interface FindPhoneHandlerDeps {
    env?: Env;
    providers?: RouteProvider<FindPhoneInput, FindPhoneOutcome>[];
}

export function createFindPhoneHandler(deps: FindPhoneHandlerDeps = {}) {
    return createWaterfallRouteHandler(findPhoneRouteDefinition, deps);
}

export const handleFindPhone = createFindPhoneHandler();
