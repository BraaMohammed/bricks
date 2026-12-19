import { createWaterfallRouteHandler, findPeopleRouteDefinition } from '../routes';
import type { Env, FindPeopleInput, FindPeopleOutcome, RouteProvider } from '../types';

export interface FindPeopleHandlerDeps {
    env?: Env;
    providers?: RouteProvider<FindPeopleInput, FindPeopleOutcome>[];
}

export function createFindPeopleHandler(deps: FindPeopleHandlerDeps = {}) {
    return createWaterfallRouteHandler(findPeopleRouteDefinition, deps);
}

export const handleFindPeople = createFindPeopleHandler();
