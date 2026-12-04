import { AdminApiError, isAbortError } from '../api/client.js';
import { ScopeRequestGuard } from './request-guard.js';
import { useCallback, useEffect, useRef, useState } from 'react';

export interface AsyncResourceState<T> {
  data: T | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  reload: (opts?: { clearStale?: boolean }) => Promise<void>;
  setError: (message: string | null) => void;
  setData: React.Dispatch<React.SetStateAction<T | null>>;
}

export function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof AdminApiError) return err.message;
  if (err instanceof Error && err.message.trim()) return err.message;
  return fallback;
}

export function useAsyncResource<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  scopeKey: string | number = 'default',
  options: {
    fallbackError?: string;
    clearOnScopeChange?: boolean;
  } = {}
): AsyncResourceState<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const guardRef = useRef<ScopeRequestGuard | null>(null);
  if (!guardRef.current) {
    guardRef.current = new ScopeRequestGuard();
  }
  const hasLoadedRef = useRef<boolean>(false);
  const fallbackError = options.fallbackError ?? 'Failed to load data.';
  const clearOnScopeChange = options.clearOnScopeChange ?? true;

  const execute = useCallback(
    async (opts?: { clearStale?: boolean }): Promise<void> => {
      const guard = guardRef.current!;
      const token = guard.begin(String(scopeKey));
      const shouldClear = opts?.clearStale ?? (!hasLoadedRef.current || clearOnScopeChange);

      setError(null);
      if (shouldClear) {
        setData(null);
        setLoading(true);
        setRefreshing(false);
      } else if (hasLoadedRef.current) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }

      try {
        const result = await fetcherRef.current(token.signal);
        if (!guard.isCurrent(token)) return;
        hasLoadedRef.current = true;
        setData(result);
      } catch (err) {
        if (isAbortError(err) || !guard.isCurrent(token)) return;
        setError(extractErrorMessage(err, fallbackError));
      } finally {
        if (guard.isCurrent(token)) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [scopeKey, clearOnScopeChange, fallbackError]
  );

  useEffect(() => {
    void execute({ clearStale: clearOnScopeChange || !hasLoadedRef.current });
    return () => {
      guardRef.current?.cancelAll();
    };
  }, [execute, clearOnScopeChange]);

  const reload = useCallback(
    async (opts?: { clearStale?: boolean }): Promise<void> => {
      await execute({ clearStale: opts?.clearStale ?? false });
    },
    [execute]
  );

  return { data, loading, refreshing, error, reload, setError, setData };
}
