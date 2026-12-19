import { handleProviderToolsGet } from '../../../lib/provider-tools/handlers/provider-tools';
import { optionsResponse, providerToolsCorsHeaders } from '../../../lib/provider-tools/http';

export const runtime = 'nodejs';

export async function GET(): Promise<Response> {
    return handleProviderToolsGet();
}

export async function OPTIONS(): Promise<Response> {
    return optionsResponse(providerToolsCorsHeaders);
}
