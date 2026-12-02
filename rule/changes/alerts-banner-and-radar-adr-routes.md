# Change: honest alerts banner + /impact-radar and /adr routes

- Starting commit: d5aca60 (Merge PR #79), live v2.6.88 on 2 Dec 2026.
- User objective and acceptance cases: (1) The Filings banner must not claim ingestion is paused while filings flow; Resume must surface why it failed instead of silently doing nothing. (2) /impact-radar must load the Impact Radar instead of 404. (3) /adr must load the Overnight ADR view instead of 404. Acceptance: direct entry, refresh and Back/Forward agree for both routes (F08); banner text matches the server fact; a failed toggle shows the server's reason.
- Verified facts (file + symbol):
  - Poller loops in `server.ts` (`startBackgroundWorkers`, 60s watchdog + 15s fast poller) call `processAnnouncements()` unconditionally; `settings.isRunning` never gates ingestion.
  - `server/services/monitor.ts` lines ~427/~489: `isRunning` gates Telegram admin alerts and user alert dispatch only. `server/services/adrRuntime.ts`: ADR alerts enabled when `isRunning !== false`.
  - `server/api/routes.ts` POST /toggle → `requireAdmin` (`server/security/auth.ts`): needs verified admin email AND unexpired PIN elevation (`adminElevatedUntil`), else 403 `adminElevationRequired`.
  - `src/App.tsx` `handleToggle` ignored the response body/status and only refetched settings — a 403 was invisible.
  - `src/components/Announcements.tsx`: banner rendered for every viewer when `!effectiveIsRunning`, text claimed "BSE live ingestion is on standby / Poller is idle" — false per server facts above.
  - `src/App.tsx` `getAppPathRoute()` home-like list lacks `/impact-radar` and `/adr` → '404'. No pathname→tab mapping exists for either.
  - Live evidence 2 Dec 2026 22:15–22:18 IST: Resume pressed once; banner unchanged; newer filings appeared during watch (Vodafone Idea 22:15:39, Intense Technologies 22:15:55) — ingestion live, banner wrong. Both routes returned 404 at 22:16 IST.
- Assumptions/unknowns and how they will be resolved: Whether `settings.isRunning=false` in production is intentional (alerts deliberately off) or a stale default (`settingsDao` default false). This change does not flip the stored value; it makes the UI honest either way. Resolved by: no server value change in this commit.
- Changed source of truth: none on the server. Client copy + route table only.
- Impact command and affected semantic domains: `npm run map:impact -- src/App.tsx src/components/Announcements.tsx` (run after npm ci; results recorded below).
- Related consumers: API — POST /api/toggle (unchanged contract; client now reads its error body). UI — Announcements banner, App tab routing, HomeForYou (unchanged; still mounts ImpactRadar/OvernightAdr sections). Storage/RPC — none. Jobs — none. Caches — none. Manual copy — banner text only.
- For each relevant consumer: Announcements banner: changed (admin-only, honest alerts wording). App.handleToggle: changed (error toast). App routing: changed (two new tabs). HomeForYou sections: reviewed-and-compatible (same components reused standalone). Server: reviewed-and-compatible (no change). Settings/Admin PIN flow: reviewed-and-compatible (toast points to existing flow).
- Assignment scope: frontend only; no backend policy change.
- Frontend: routes /impact-radar, /adr added as tabs; state owner stays AppContent `activeTab`; styles reuse existing panels (ImpactRadar, OvernightAdr) with `useFeedDensity`; focus/scroll follow existing tab behavior.
- UI state/device matrix: to be exercised after build — direct entry /impact-radar + /adr, refresh, Back/Forward, phone ~390px + desktop widths, guest + admin. Recorded below when run.
- Expected user-visible effect: banner only for admin, says alerts are paused while filings keep updating; Resume failure shows the PIN reason; both URLs load real pages.
- Failure/security/concurrency cases: toggle 403 without PIN → toast with server message, state unchanged; toggle network failure → toast, settings refetched; double-click Resume → second POST flips back (existing behavior; not worsened). No auth weakening: requireAdmin unchanged (F17).
- Implementation and coordinated updates: this commit (App.tsx, Announcements.tsx, this record, regenerated map).
- Commands actually run and results: `npm run map:impact -- src/App.tsx src/components/Announcements.tsx` (consumers reviewed); `npx tsc --noEmit` → 0 errors; `npm run build` → pass (startup + public-home budgets pass); `npm test` full suite → only pre-existing `deepAuditAuth` failures (proven identical with changes stashed); route/radar/adr subset (routeResolution, spaRouteParity, routeHeading, impactRadarRender, impactRadarApi, adr) → 50 pass 0 fail; `npm run map:generate` + `npm run map:check` → verified; `npm run lint` → pass. Server chain also fixed: `SPA_PATHS` in `server/utils/spaRoutes.ts` lacked both paths (server 404 before SPA load), plus `TAB_SEO_CONFIG` entries, dev+prod tab derivation, and sitemap entries in `server.ts`.
- Required checks unavailable: production PIN-elevated toggle success path cannot be exercised locally without the admin PIN; recorded as untested, not passed.
- Deployment/migration requirements and rollback: normal AI Studio Republish flow; rollback = revert commit. No DB migration.
- Remaining risks and next bounded step: standalone radar/ADR panels pass `watched=[]`, so watchlist-scoped highlights on those pages are empty until a shared watchlist owner is wired; home sections keep full behavior.
- Graph/domain/documentation refreshed: map regenerated in same commit.

- Delivery status: commit / merge / CI / deployment, reported separately: (filled at handoff)

## Frontend action and consistency record

- Stable action IDs and all entry points: "Resume alerts" button (Announcements banner, admin only); direct URLs /impact-radar, /adr; internal navigation via handleTabChange.
- Authoritative fact: server `settings.isRunning` (alerts on/off). Client synchronization owner: AppContent `settings` state via fetchSettings; Announcements internal fallback unchanged.
- Required/conditional/optional effects: toggle POST → on success refetch settings (banner clears); on failure toast server error, no state change.
- Every affected reader: banner (changed), green live dot in Filings header (reviewed — still keyed to effectiveIsRunning; means alerts on, acceptable), Layout engine indicator if any (reviewed via map:impact).
- Failure/retry/duplicate/late-response/remount/account-switch: failed POST keeps banner + toast; remount refetches settings; account switch re-derives isAdmin.
- Shared primitive/token dependencies: existing banner classes kept; panels reuse heliosCard via components.
- Evidence status per action: banner copy — implemented; toggle error surfacing — implemented; routes — implemented; browser-verified — pending live check after publish.
