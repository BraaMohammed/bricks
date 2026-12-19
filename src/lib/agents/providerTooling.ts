/**
 * Capability-gated tool resolution shared by the browser-side agents.
 *
 * Fetches /api/provider-tools once per agent run and builds only the tools
 * whose backend route is enabled and configured.
 */

import { fetchProviderCapabilities } from '../providers/providerCapabilities';
import { getAvailableProviderToolNames } from '../providers/providerTools';
import { buildSearchTools } from './searchTools';
import { buildEmailFinderTools } from './emailFinderTools';

export async function resolveSearchAgentTools(baseUrl?: string) {
  const capabilities = await fetchProviderCapabilities(baseUrl);
  return {
    capabilities,
    providerToolNames: getAvailableProviderToolNames(capabilities),
    tools: buildSearchTools(capabilities),
  };
}

export async function resolveEmailFinderTools(baseUrl?: string) {
  const capabilities = await fetchProviderCapabilities(baseUrl);
  return {
    capabilities,
    providerToolNames: getAvailableProviderToolNames(capabilities),
    tools: buildEmailFinderTools(capabilities),
  };
}
