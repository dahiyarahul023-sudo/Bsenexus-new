# 2026-12-03 — Preview Rate-Limit & Lazy Modal Startup Fix

## Problem
In the AI Studio Cloud Run dev preview (`NODE_ENV=development`, Vite unbundled ESM middleware), loading `/` or `/announcements` blasted **225+ concurrent HTTP requests** in under 2 seconds, tripping the preview proxy's burst rate limiter (`HTTP 429 — Rate exceeded`). When lazy chunks failed with 429, `lazyWithRetry` retried at a flat 800ms cadence into the rate-limit window while Suspense held the page on its loading screen.

Additionally, `src/utils/telemetry.ts` fired `POST /api/telemetry/event` on every unauthenticated/guest load via `navigator.sendBeacon`, producing a guaranteed `401 Unauthorized` console error and burning `aiRateLimiter` (20 req/min).

## Changes
- `src/App.tsx`:
  - Removed eager `Layout` pre-warm and disabled dev-mode pre-warming (`if (import.meta.env.DEV) return;`), keeping only idle production `AuthModal` pre-warming after 1500ms.
  - Initialized `visitedTabs` to `new Set([activeTab])` instead of `new Set(['home', activeTab])`, preventing `HomeForYou` (+ Impact Radar, Overnight ADR, Story modules) from mounting hidden on `/announcements`, `/results-calendar`, and `/settings`.
  - Updated `lazyWithRetry` to exponential backoff (`1000ms -> 2000ms -> 4000ms`).
  - Wrapped `<LandingPage>` in `<TabErrorBoundary label="home">` so transient chunk failures recover cleanly instead of hanging/crashing.
- `src/components/Announcements.tsx`:
  - Guarded `fetchUserWatchlists` to skip anonymous/guest sessions (`!user || user.isAnonymous === true || user.uid === 'guest'`), eliminating `401 /api/watchlists` errors in Guest mode.
- `scripts/check-performance-budget.mjs`:
  - Matched Vite's `_<Name>-<hash>.js` dynamic-entry manifest keys in `checkPerformanceBudget` (matching `checkPublicPageBudget`) while strictly failing if any deferred feature enters the initial static closure.
- `src/components/Layout.tsx`:
  - Converted 15 closed global modals/dialogs (`UserProfileModal`, `AuthModal`, `ProUpgradeModal`, `AdminPinModal`, `HelpModal`, `TermsModal`, `SecurityAuditModal`, `AlertRulesModal`, `CompanyIntelligenceModal`, `TodayMarketStoryModal`, `ReferralDashboardModal`, `SpecialDayStoryModal`, `SupportModal`, `CommandPalette`, and `NoteEditorHost` via `LayoutNoteEditorHost`) from static imports to `React.lazy` inside `<Suspense fallback={null}>`.
  - Added a lightweight `⌘K` / `Ctrl+K` listener in `Layout` so `CommandPalette` opens on keyboard shortcut while staying lazy until opened.
  - Skipped hover `preloadTabChunk` in `import.meta.env.DEV`.
- `src/components/ui/MarketClock.tsx`:
  - Converted `MarketHolidaysModal` to `React.lazy`, mounted only when `showFullCalendarModal` is open.
- `src/utils/telemetry.ts`:
  - Added `getTelemetryAuthToken()` guard so `sendTelemetryEvent` skips unauthenticated/guest visitors and includes `Authorization: Bearer <token>` when a verified Firebase ID token is stored.
- `server/tests/previewRateLimitGuard.test.ts`:
  - Added unit tests for telemetry auth gating and dev-mode eager-preload / lazy-modal invariants.

## Consumers Reviewed
- `src/App.tsx`, `src/components/Layout.tsx`, `src/components/ui/MarketClock.tsx`, `src/utils/telemetry.ts`: **changed**.
- `src/components/NotificationInbox.tsx`, `src/components/CookieConsentBanner.tsx`, `src/components/ui/CommandPalette.tsx`, `src/components/notes/NoteEditor.tsx`: **reviewed-and-compatible** (`NotificationInbox` stays mounted to preserve confirmed same-owner snapshots; `CommandPalette` focus restoration via `useCalendarDialog` verified; `NoteEditorHost` defers chunk load until opened).
- `server/api/routes.ts` (`/api/telemetry/event` auth + `aiRateLimiter`): **reviewed-and-compatible** (backend security preserved untouched).
- `scripts/check-performance-budget.mjs` (`DEFERRED_FEATURES`): **reviewed-and-compatible**.
