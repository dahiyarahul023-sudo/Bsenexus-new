import { getSupabase, isSupabaseConfigured } from './supabase.js';
import { readLocalJson, writeLocalJson } from './localStore.js';
import { readAdrSnapshot, type AdrSnapshot } from '../../src/shared/adr.js';

// Public market evidence only. Separate keys never touch the global bot settings.
// Immutable per-session keys avoid an older instance overwriting a newer close.
export const adrSnapshotStore = {
  async read(): Promise<unknown> {
    const local = readAdrSnapshot(readLocalJson('adr-snapshot.json', null));
    if (!isSupabaseConfigured()) return local;
    const { data, error } = await getSupabase().from('settings').select('key,value')
      .like('key', 'market:adr:v1:%').order('key', { ascending: false }).limit(40)
      .abortSignal(AbortSignal.timeout(2000));
    if (error && !local?.items.length) throw error;
    const saved = (data || []).map(row => readAdrSnapshot(row.value)).filter(snapshot => snapshot !== null);
    if (local?.items.length) saved.push(local);
    const items = saved.flatMap(snapshot => snapshot.items).sort((a, b) => b.sessionDate.localeCompare(a.sessionDate));
    const checkedAt = Math.min(Date.now(), ...saved.filter(snapshot => snapshot.items.length).map(snapshot => snapshot.checkedAt));
    return { checkedAt, items, refreshFailed: true };
  },
  async save(snapshot: AdrSnapshot): Promise<void> {
    if (!snapshot.items.length) return;
    const validated = readAdrSnapshot(snapshot);
    if (validated?.items.length) writeLocalJson('adr-snapshot.json', validated);
    if (!isSupabaseConfigured()) return;
    const rows = snapshot.items.map(item => ({ key: `market:adr:v1:${item.sessionDate}:${item.adrSymbol}`,
      value: { checkedAt: snapshot.checkedAt, items: [item] } }));
    const { error } = await getSupabase().from('settings').upsert(rows, { onConflict: 'key', ignoreDuplicates: true })
      .abortSignal(AbortSignal.timeout(2000));
    if (error) throw error;
  },
};
