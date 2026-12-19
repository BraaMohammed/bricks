import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_CAPABILITIES,
  fetchProviderCapabilitiesDetailed,
  type ProviderCapabilities,
} from '@/lib/providers/providerCapabilities';

export interface UseProviderCapabilitiesResult {
  capabilities: ProviderCapabilities;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

/**
 * Loads GET /api/provider-tools once on mount. Defaults to all-false while
 * loading or on error, and exposes a refresh function.
 */
export const useProviderCapabilities = (): UseProviderCapabilitiesResult => {
  const [capabilities, setCapabilities] = useState<ProviderCapabilities>({ ...DEFAULT_CAPABILITIES });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  const refresh = useCallback(async () => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    setLoading(true);

    const result = await fetchProviderCapabilitiesDetailed();
    if (requestId !== requestIdRef.current) return;

    setCapabilities(result.capabilities);
    setError(result.error);
    setLoading(false);
  }, []);

  useEffect(() => {
    void refresh();
    return () => {
      requestIdRef.current += 1;
    };
  }, [refresh]);

  return { capabilities, loading, error, refresh };
};
