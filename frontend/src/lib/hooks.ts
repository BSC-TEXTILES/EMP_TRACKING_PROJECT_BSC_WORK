import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errorMessage } from './api';

export function useApi<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(Boolean(path));
  const [error, setError] = useState<string | null>(null);
  const pathRef = useRef(path);
  pathRef.current = path;
  const latest = useRef(0);

  const reload = useCallback(async () => {
    if (!pathRef.current) return;
    // After a quick change of store or date, a slow earlier answer must not replace the newer one.
    const mine = ++latest.current;
    setLoading(true);
    try {
      const result = await api.get<T>(pathRef.current);
      if (mine !== latest.current) return;
      setData(result);
      setError(null);
    } catch (caught) {
      if (mine === latest.current) setError(errorMessage(caught));
    } finally {
      if (mine === latest.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!path) {
      latest.current += 1;
      setData(null);
      setLoading(false);
      return;
    }
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, reload, ...deps]);

  return { data, loading, error, reload, setData };
}

export function useDebounced<T>(value: T, delay = 350): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

export function useDocumentTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} · Workforce`;
  }, [title]);
}

/**
 * Clock for the live attendance timer: the seconds the server counted, plus the time since they
 * arrived. The device's own time of day is never compared with the server's, as it may be wrong.
 */
export function useServerClock(serverNow: string | null, elapsedSeconds: number, running: boolean) {
  const [, setTick] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const receivedAt = useMemo(() => Date.now(), [serverNow, elapsedSeconds]);

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  if (!running) return elapsedSeconds;
  return elapsedSeconds + Math.max(0, Math.floor((Date.now() - receivedAt) / 1000));
}
