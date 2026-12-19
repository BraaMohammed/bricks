/**
 * Shared discovery cache for frontend endpoints. Normal loads reuse a loaded
 * value; explicit `force` loads bypass the loaded cache for user refresh. A
 * failed load is never cached as loaded: rejection propagates and retry works.
 */

export interface CachedLoaderState<T> {
  value: T;
  loaded: boolean;
  error: string | null;
}

export function createCachedLoader<T>(
  initialValue: T,
  loader: () => Promise<T>,
  fallbackError: string,
) {
  let cache: CachedLoaderState<T> = {
    value: initialValue,
    loaded: false,
    error: null,
  };
  let pendingRequest: Promise<CachedLoaderState<T>> | null = null;

  const load = async (options: { force?: boolean } = {}): Promise<CachedLoaderState<T>> => {
    if (!options.force && cache.loaded) return cache;
    if (pendingRequest) return pendingRequest;

    pendingRequest = loader()
      .then((value) => {
        cache = { value, loaded: true, error: null };
        return cache;
      })
      .catch((error) => {
        cache = {
          ...cache,
          loaded: false,
          error: error instanceof Error ? error.message : fallbackError,
        };
        throw error;
      })
      .finally(() => {
        pendingRequest = null;
      });

    return pendingRequest;
  };

  return {
    load,
    get: (): CachedLoaderState<T> => cache,
  };
}
