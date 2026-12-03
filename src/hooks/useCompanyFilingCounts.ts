import { useEffect, useState } from 'react';
import { customFetch } from '../api';
type FilingCount = { last30Days?: number; available: boolean; stale?: boolean };
const NO_COUNTS: Record<string, FilingCount> = {};

export function useCompanyFilingCounts(keys: string[], owner: string, active: boolean) {
  const key = [...new Set(keys.filter(k => /^\d{6}$/.test(k) || k === 'BSE'))].sort().join(',');
  const [snapshot, setSnapshot] = useState<{ owner: string; counts: Record<string, FilingCount> }>({ owner, counts: {} });
  const counts = snapshot.owner === owner ? snapshot.counts : NO_COUNTS;
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    setSnapshot(previous => previous.owner === owner ? previous : { owner, counts: {} });
  }, [owner]);

  useEffect(() => {
    if (!active || !key) return;
    let alive = true;
    let activeRequest: AbortController | undefined;
    let refreshing = false;
    const updateChunk = (chunk: string[], items?: Record<string, FilingCount>) => {
      if (!alive) return;
      setSnapshot(previous => {
        const saved = previous.owner === owner ? previous.counts : NO_COUNTS;
        return { owner, counts: { ...saved, ...Object.fromEntries(chunk.map(code => {
          const item = items?.[code];
          if (item?.available === true && typeof item.last30Days === 'number' && Number.isSafeInteger(item.last30Days) && item.last30Days >= 0) {
            return [code, { available: true, last30Days: item.last30Days }];
          }
          const last = saved[code];
          return [code, last?.available ? { ...last, stale: true } : { available: false }];
        })) } };
      });
    };
    const refresh = async () => {
      if (refreshing) return;
      refreshing = true;
      const stocks = key ? key.split(',') : [];
      for (let i = 0; i < stocks.length && alive; i += 20) {
        const chunk = stocks.slice(i, i + 20);
        const controller = new AbortController(); activeRequest = controller;
        const timeout = setTimeout(() => controller.abort(), 20_000);
        try {
          const response = await customFetch(`/api/company-filing-counts?stocks=${encodeURIComponent(chunk.join(','))}`, { signal: controller.signal });
          const data = await response.json();
          if (controller.signal.aborted || !response.ok || data.success !== true || !data.items) throw new Error('Counts unavailable');
          updateChunk(chunk, data.items);
        } catch {
          updateChunk(chunk);
        } finally { clearTimeout(timeout); }
      }
      refreshing = false;
    };
    void refresh();
    const changed = () => { void refresh(); };
    const visible = () => { if (!document.hidden) void refresh(); };
    const timer = setInterval(visible, 180_000);
    window.addEventListener('company-filings-changed', changed);
    window.addEventListener('online', visible);
    return () => { alive = false; activeRequest?.abort(); clearInterval(timer); window.removeEventListener('company-filings-changed', changed); window.removeEventListener('online', visible); };
  }, [key, owner, retry, active]);
  return { counts, retry: () => setRetry(value => value + 1) };
}
