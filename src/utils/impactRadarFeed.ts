import { isRadarEvent, publicRadarEvent, type RadarEvent } from '../shared/impactRadar';
import { isRadarResearch, type RadarResearch } from '../shared/radarReaction';

type Request = (url: string, options?: RequestInit) => Promise<Response>;
export interface RadarFeedState {
  research?: RadarResearch | null;
  items: RadarEvent[]; pending: RadarEvent[] | null; following: string[];
  followingReady: boolean; followingError: boolean; saving: string[];
  loading: boolean; checkedAt: number | null; error: string | null; sourceUnavailable: boolean;
  actionError: string | null; sourceStale: boolean;
  sourceCheckedAt: number | null; sourcePending: boolean; newsUnavailable: boolean;
}
const merge = (items: RadarEvent[], followed: RadarEvent[]) => [...new Map([...followed, ...items].map(e => [e.id, e])).values()];
// Fresh tracked copies replace stale ones in place; order and untracked cards stay put.
const refreshTracked = (current: RadarEvent[], fresh: RadarEvent[]) => {
  const byId = new Map(current.map(e => [e.id, e]));
  for (const e of fresh) byId.set(e.id, e);
  return [...byId.values()];
};
export class ImpactRadarFeed {
  private state: RadarFeedState;
  private listeners = new Set<() => void>();
  private read: AbortController | null = null;
  private writes = new Map<string, AbortController>();
  private revision = 0;
  private followingRevision = 0;
  constructor(private identity: string, private request: Request) {
    this.state = { items: [], pending: null, following: [], followingReady: identity === 'guest', followingError: false,
      saving: [], loading: false, checkedAt: null, error: null, sourceUnavailable: false, sourceStale: false, actionError: null, sourceCheckedAt:null,sourcePending:true,newsUnavailable:false };
  }
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => this.listeners.delete(fn); };
  getSnapshot = () => this.state;
  private set(patch: Partial<RadarFeedState>) { this.state = { ...this.state, ...patch }; this.listeners.forEach(fn => fn()); }
  cancelRead = () => { this.revision++; this.read?.abort(); this.read = null; if (this.state.loading) this.set({ loading: false }); };
  dispose = () => { this.cancelRead(); this.writes.forEach(c => c.abort()); this.writes.clear(); this.set({ saving: [] }); };
  accept = () => { if (this.state.pending) this.set({ items: this.state.pending, pending: null }); };
  async refresh() {
    if (this.read) {
      if (this.state.loading) return;
      this.cancelRead(); // Manual refresh can replace a lingering tracking read.
    }
    const controller = new AbortController(); this.read = controller;
    const revision = ++this.revision, followRevision = this.followingRevision;
    const timeout = setTimeout(() => controller.abort(), 20_000);
    // A slow personal tracking read must not hold or invalidate the public feed.
    // Race the abort itself as well, since adapters can settle late after cancellation.
    const aborted = new Promise<never>((_, reject) => controller.signal.addEventListener(
      'abort', () => reject(new Error('Radar check timed out. Please retry.')), { once: true }));
    this.set({ loading: true });
    const readJson = async (path: string) => Promise.race([
      this.request(path, { signal: controller.signal }).then(async r => {
        if (!r.ok) throw new Error('Could not check Impact Radar. Please retry.');
        return r.json();
      }), aborted,
    ]);
    let publicItems: RadarEvent[] | null = null;
    let followedItems: RadarEvent[] | null = null;
    const applyItems = () => {
      if (!publicItems) return;
      const extra = (followedItems ?? [...this.state.items, ...(this.state.pending || [])]).filter(e => this.state.following.includes(e.id));
      const items = merge(publicItems, extra);
      const changed = JSON.stringify(items) !== JSON.stringify(this.state.items);
      return this.state.checkedAt !== null && this.state.items.length && changed ? { pending: items } : { items, pending: null };
    };
    const readFollowing = async () => {
      if (this.identity === 'guest') return;
      try {
        const followed = await readJson('/api/impact-radar/following');
        if (revision !== this.revision || followRevision !== this.followingRevision || this.writes.size) return;
        if (followed?.success !== true || !Array.isArray(followed.ids) || !Array.isArray(followed.events)) throw new Error('Tracking unavailable');
        const ids: string[] = followed.ids.filter((x: unknown) => typeof x === 'string');
        const idSet = new Set(ids);
        followedItems = followed.events.filter((e: unknown): e is RadarEvent => isRadarEvent(e) && idSet.has(e.id)).map(publicRadarEvent);
        // Hydrating personal tracking after public paint is not a newly
        // published update. Do not make users accept it to see tracked history.
        // Fresh tracked copies must replace stale ones: a tracked event past
        // the public cap only ever refreshes through this read.
        const items = refreshTracked(this.state.items, followedItems);
        const pending = this.state.pending ? refreshTracked(this.state.pending, followedItems) : this.state.pending;
        this.set({ following: ids, followingReady: true, followingError: false, actionError: null, items, pending });
      } catch {
        if (revision === this.revision && followRevision === this.followingRevision) this.set({ followingError: true });
      }
    };
    const readPublic = async () => {
      try {
        const result = await readJson('/api/impact-radar');
        if (revision !== this.revision) return;
        if (result?.success !== true || !Array.isArray(result.items)) throw new Error('Could not check Impact Radar. Please retry.');
        if (result.items.some((e: unknown) => !isRadarEvent(e))) throw new Error('The radar response could not be verified. Please retry.');
        const refreshFailed = result.refreshFailed === true;
        const reported = Date.parse(result.checkedAt);
        // A failed fallback from a different instance cannot displace a
        // newer snapshot (or erase existing cards with an empty body).
        const keepCurrent = refreshFailed && this.state.items.length > 0 &&
          (!result.items.length || !Number.isFinite(reported) || reported < (this.state.checkedAt ?? 0));
        const checkedAt = keepCurrent ? this.state.checkedAt :
          Number.isFinite(reported) ? reported : refreshFailed ? this.state.checkedAt : Date.now();
        if (!keepCurrent) publicItems = result.items.map(publicRadarEvent);
        this.set({ ...applyItems(),
          research: isRadarResearch(result.research) && result.research.status==='ready' ? result.research :
            this.state.research ? {...this.state.research,status:'unavailable'} : null,
          checkedAt,
          error: refreshFailed ? (this.state.items.length || publicItems?.length ? 'Showing saved Radar events. The latest check is unavailable.' : 'The latest Radar check is unavailable. Please retry.') : null,
          sourceUnavailable: refreshFailed || result.intake?.unavailable === true, sourceStale: refreshFailed || result.intake?.stale === true,
          sourceCheckedAt: typeof result.intake?.checkedAt === 'number' ? result.intake.checkedAt : refreshFailed ? this.state.sourceCheckedAt : null,
          sourcePending: result.intake?.pending === true, newsUnavailable: result.intake?.newsUnavailable === true });
      } catch (e) {
        if (revision === this.revision) this.set({ error: (e as Error).message });
      } finally {
        if (revision === this.revision) this.set({ loading: false });
      }
    };
    try { await Promise.all([readPublic(), readFollowing()]); }
    finally {
      clearTimeout(timeout);
      if (revision === this.revision) this.read = null;
    }
  }
  async toggle(id: string): Promise<void> {
    if (this.identity === 'guest' || !this.state.followingReady || this.writes.has(id)) return;
    const followed = !this.state.following.includes(id), controller = new AbortController();
    this.writes.set(id, controller); ++this.followingRevision;
    this.set({ saving: [...this.writes.keys()], actionError: null });
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const r = await this.request(`/api/impact-radar/${encodeURIComponent(id)}/follow`, { method: 'PUT', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ followed }) });
      const data = await r.json();
      if (!r.ok || data.success !== true || data.id !== id || data.followed !== followed) throw new Error('Tracking was not confirmed. Refresh or retry.');
      if (controller.signal.aborted || this.writes.get(id) !== controller) return;
      const ids = new Set(this.state.following); followed ? ids.add(id) : ids.delete(id);
      this.set({ following: [...ids], actionError: null });
    } catch {
      if (this.writes.get(id) === controller) this.set({ actionError: 'Tracking could not be confirmed. Refresh to check its status, then retry.' });
    } finally {
      clearTimeout(timeout);
      if (this.writes.get(id) === controller) { this.writes.delete(id); ++this.followingRevision; this.set({ saving: [...this.writes.keys()] }); }
    }
  }
}
