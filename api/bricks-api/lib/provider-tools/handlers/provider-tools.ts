import { jsonResponse, providerToolsCorsHeaders } from '../http';
import { getProviderToolAvailability } from '../registry';
import type { Env } from '../types';

export interface ProviderToolsHandlerDeps {
    env?: Env;
}

export function createProviderToolsHandler(deps: ProviderToolsHandlerDeps = {}) {
    return async (_request?: Request): Promise<Response> => {
        const env = deps.env ?? process.env;
        return jsonResponse(getProviderToolAvailability(env), 200, providerToolsCorsHeaders);
    };
}

export const handleProviderToolsGet = createProviderToolsHandler();
