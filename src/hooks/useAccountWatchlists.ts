import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { customFetch } from '../api';
import { activeWatchlistIdentities } from '../shared/watchlistIdentity';
import { readHomeResource } from '../utils/homeResources';
import { useVisibilityInterval } from './useVisibilityInterval';

type State = {
  owner: string;
  status: 'loading' | 'ready' | 'error';
  lists: any[];
  stale: boolean;
};

function initial(owner: string): State {
  return { owner, status: owner === 'guest' ? 'ready' : 'loading', lists: [], stale: false };
}

// Home, ADR and Radar share one account boundary. The editor and
// calendar own their own reads. Inactive consumers catch up on next entry.
export function useAccountWatchlists(owner: string, visible: boolean) {
  const [state, setState] = useState(() => initial(owner));
  const pending = useRef<AbortController | null>(null);
  const verified = useRef({ owner: '', at: 0 });
  const current = useMemo(() => state.owner === owner ? state : initial(owner), [state, owner]);
  const refresh = useCallback(async () => {
    pending.current?.abort();
    if (owner === 'guest') return;
    const controller = new AbortController();
    pending.current = controller;
    setState(old => old.owner !== owner || old.status === 'error' ? initial(owner) : old);
    const result = await readHomeResource<any[]>(customFetch, '/api/watchlists', controller.signal, Array.isArray)
      .catch(() => null);
    if (!result || controller.signal.aborted) return;
    if (result.ok === true) {
      verified.current = { owner, at: Date.now() };
      const lists = result.value;
      setState({ owner, status: 'ready', lists, stale: false });
      try { localStorage.setItem('bse_nexus_watchlist_cache', JSON.stringify({ items: lists, ts: Date.now(), owner })); } catch {}
    } else {
      const denied = result.status === 401 || result.status === 403;
      setState(old => !denied && old.owner === owner && old.status === 'ready'
        ? { ...old, stale: true }
        : { ...initial(owner), status: 'error' });
    }
  }, [owner]);

  useEffect(() => {
    setState(initial(owner));
    verified.current = { owner, at: 0 };
  }, [owner]);

  useEffect(() => {
    if (owner === 'guest') return;
    const invalidate = () => {
      verified.current.at = 0;
      if (visible) void refresh();
    };
    if (visible && (verified.current.owner !== owner || !verified.current.at || Date.now() - verified.current.at >= 120000)) {
      void refresh();
    }
    window.addEventListener('watchlists-changed', invalidate);
    window.addEventListener('online', invalidate);
    return () => {
      pending.current?.abort();
      window.removeEventListener('watchlists-changed', invalidate);
      window.removeEventListener('online', invalidate);
    };
  }, [owner, refresh, visible]);
  useVisibilityInterval(refresh, 120000, visible && owner !== 'guest');

  const symbols = useMemo(() => {
    const keys = new Set<string>();
    for (const stock of activeWatchlistIdentities(current.lists)) {
      keys.add(stock.symbol);
      if (stock.scripCode) keys.add(stock.scripCode);
    }
    return [...keys];
  }, [current.lists]);

  const update = (change: (lists: any[]) => any[]) => {
    setState(old => old.owner === owner && old.status === 'ready' ? { ...old, lists: change(old.lists) } : old);
  };
  return { ...current, symbols, refresh, update };
}
