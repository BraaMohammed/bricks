import { createWaterfallRouteHandler, findEmailRouteDefinition } from '../routes';
import type { Env, FindEmailInput, FindEmailOutcome, RouteProvider } from '../types';

export interface FindEmailHandlerDeps {
    env?: Env;
    providers?: RouteProvider<FindEmailInput, FindEmailOutcome>[];
}

export function createFindEmailHandler(deps: FindEmailHandlerDeps = {}) {
    return createWaterfallRouteHandler(findEmailRouteDefinition, deps);
}

export const handleFindEmail = createFindEmailHandler();
