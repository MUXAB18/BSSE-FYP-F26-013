import { useCallback, useEffect, useState } from 'react';

import { api } from '@/lib/api';

/** Loads a GET route when the screen opens and again on pull-to-refresh. Keeps the last good data if a reload fails. */
export function useFetch<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const load = useCallback(() => api<T>(path).then((d) => { setData(d); setError(false); }).catch(() => setError(true)).finally(() => setLoading(false)), [path]);
  useEffect(() => { void load(); }, [load]);
  return { data, error, loading, reload: load };
}
