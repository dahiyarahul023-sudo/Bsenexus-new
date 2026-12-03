# Change: tracked Radar events past the public cap receive refreshed dates

- Starting commit: `59993be` (PR #80 merge, live 3 December 2026).
- Objective: a followed/tracked Impact Radar event that falls outside the public feed's 200-event cap must still pick up updates (for example a changed hearing date) from the personal tracking read.
- Defect (found by automated review of PR #80, confirmed by reading `src/utils/impactRadarFeed.ts` at `59993be`): in `readFollowing`, `merge(this.state.items, followedItems)` gives the existing snapshot precedence, so a stale tracked copy already in state shadowed the fresh copy returned by `/api/impact-radar/following`. Tracked events inside the public cap were unaffected because the public read refreshes them; events past the cap only ever refresh through the tracking read, so their dates could stay stale indefinitely.
- Fix: `refreshTracked(current, fresh)` replaces tracked copies in place (order preserved, untracked cards untouched) and appends newly tracked events; it is applied to both `items` and `pending` in `readFollowing`. Old tracking data is still kept when the tracking read fails (existing `followingError` path unchanged). The pending/accept gate for new public arrivals is unchanged.
- Regression test: `server/tests/impactRadar.test.ts` — "a tracked event past the public cap still receives its refreshed date". The test fails on the pre-fix code (9 pass / 1 fail) and passes with the fix (10/10).
- Reviewed and compatible: public feed read, pending/accept flow, tracking writes (`toggle`), guest identity, error states. No API contract, storage, polling cadence or Supabase changes; round-3 caches and the 12-second feed poll are untouched.
- Rollback: revert this change; no data migration.
