# Change: Results-date titles + metas for 11 company pages and 3 guides

- Starting commit: 17db078
- User objective and acceptance cases: Implement the 14 title/meta samples Rohit approved 7 Dec 2026 ("Approve all — implement karo") from the sheet `seo-title-samples-dec-2026.pdf` (8 pages: 3 guides + 11 company pages). Acceptance: (1) live `/company/<SYMBOL>` title is `<TICKER> Results Date: Next Quarterly Results, Board Meeting & Live Filings` and meta is the approved per-symbol text; (2) live guide pages carry the approved titles + summaries as title/meta; (3) `tsc --noEmit` 0 errors, `npm run build` passes, targeted + full tests pass, `map:check` + `test:map` pass; (4) no change to feed poll (12s), pricing, filing content, or any other page.
- Verified facts (file + symbol):
  - Live company title/meta is built in `server.ts` `renderCompanyPage` (line 832; title line 853, description lines ~864-868), NOT in `seoPrerender.ts`. `prerenderCompanyHtml` (`server/services/seoPrerender.ts:227`, title line 236) is a parallel implementation imported by `server.ts:54` but with no call site outside tests — keep both in sync via one shared helper.
  - Live guide title/meta is built in `server.ts` `renderGuidePage` (line 4677; title line 4682 `guide.title + ' | Bsenexus'`, description = `guide.summary` trimmed/sliced to 155). Source data is `MARKET_GUIDES` in `server/services/marketGuidesService.ts`.
  - Client copy of 2 guides exists in `src/components/MarketGuidesSection.tsx` (results-calendar-guide line 288, shareholding line 334); the SEBI guide exists ONLY server-side (client has a different guide `sebi-lodr-reg-30`).
  - Current company title template (verbatim, both impls): `{CleanName} ({SYMBOL}) Announcements & Filings | BSE Nexus`. Current meta rotates with the latest filing headline.
  - Search Console baseline (6 Dec 2026, 3 mo): 13,147 impressions / 196 clicks / 1.5% CTR. Winning angle: "reliance q2 results date" ranks ~1 with clicks.
- Assumptions/unknowns and how they will be resolved:
  - Guide `summary` IS the meta description (verified on live guide page 7 Dec 2026). Changing it also changes the guides-list card text and BlogReaderModal subtitle — same field, wording still describes the guide; noted in report.
  - No scheduled Q3 FY27 results dates exist yet (live pages: "No upcoming board meeting is currently tracked"), so titles use the quarter phrase, never a specific date.
  - The approved per-symbol metas are implemented as a full-string map for the 11 symbols + a generic fallback following the same template for all other company pages.
- Changed source of truth: `server.ts` `renderCompanyPage` title/description; `server/services/seoPrerender.ts` same template via shared helper `companyResultsTitle`/`companyResultsMeta` + `COMPANY_RESULTS_META` map; `server/services/marketGuidesService.ts` 3 guide titles + summaries; `src/components/MarketGuidesSection.tsx` 2 guide titles + summaries (client copy).
- Impact command and affected semantic domains: `npm run map:impact -- server/services/seoPrerender.ts server/services/marketGuidesService.ts src/components/MarketGuidesSection.tsx` — no SEO/guide/company entries in `rule/domains.json`; event peers listed are share/popstate (App.tsx), unrelated to this change. No domain to update.
- Related consumers: API, UI, storage/RPC, jobs, caches, manual copy:
  - Google SERP (title/meta) for 11 company pages + 3 guide pages — changed (intended).
  - Guides list page (`server.ts` renderGuidesPage, `getIndexableMarketGuides`) + SPA guides tab/modal (`MarketGuidesSection`, `BlogReaderModal`) — summaries shown there change to the new wording — reviewed-and-compatible.
  - Sitemap (`server.ts` sitemap builders) — slugs unchanged — compatible.
  - `public/llms.txt`, AI Guide prompt (`server/services/gemini.ts`) — no guide-title copy found — compatible.
  - In-memory caches: guide pages 24h (`staticGuideCache`), company pages 15 min (`pageRenderCache`) + Cloudflare s-maxage 300s — new deploy starts cold; live verification must allow for edge-cache staleness (re-fetch after a few minutes).
  - `server/tests/seoPrehydration.test.ts` company title assert — changed with the implementation.
  - `server/tests/sevenFixes.test.ts` extracts `renderCompanyPage` from `server.ts` source and evals it in a vm with explicit globals — the new `companyResultsTitle`/`companyResultsMeta` helpers had to be imported and passed as globals in its three `load()` calls, and its BSE title assert updated to the new results-date title (the BSE operator page itself now uses the template).
  - NOT in scope: `/results-calendar` page title (not in the approved sheet), `/results/:symbol` page (`server.ts:5814`), BSE/NSE operator profiles (`server/services/exchangeProfiles.ts`), filing pages, `routeHeading.ts` UI headings, `sevenFixes.test.ts` BSE-profile assert.
- For each relevant consumer: changed / reviewed-and-compatible / blocked, with evidence:
  - Google SERP copy (11 company pages + 3 guides): CHANGED — `renderCompanyPage` title/meta now use `companyResultsTitle`/`companyResultsMeta`; guide pages use new titles + summaries via `renderGuidePage`. Verified by targeted tests + full text comparison of all 11 metas against the approved sheet (match).
  - Guides list + SPA modal: CHANGED (same wording) — server + client copies both updated; summaries identical in both copies now.
  - Sitemap/llms.txt/AI Guide prompt: reviewed-and-compatible — slugs unchanged, no title copy found in manual-copy surfaces.
  - Caches: reviewed — new deploy starts cold; edge cache ≤300s + in-memory 15 min/24h; live verification re-fetches after deploy.
  - Tests: CHANGED — `seoPrehydration.test.ts` title + new meta assert; `sevenFixes.test.ts` vm globals + BSE title assert.
  - Feed poll, pricing, filing content, `/results-calendar`, `/results/:symbol`, operator profiles: reviewed-and-compatible — untouched (diff confirms).
- Assignment scope: shared contract (server-rendered SEO copy) + frontend copy (client guides list). No visual redesign, no behavior change, no pricing/feed change.
- Frontend: routes `/company/:symbol`, `/guides/:slug`, `/guides`; state owner: server render functions; no events/styles/tokens touched.
- UI state/device matrix: server-rendered HTML — verify via live fetch of 3 company pages + 1 guide page after Republish (titles/metas in HTML); phone visual check by Rohit if he wants it (titles are SERP copy, not on-screen layout).
- Expected user-visible effect: Google results for the 14 pages show results-date-first titles and specific metas instead of the generic "Announcements & Filings" title; no on-page content changes except guide card/modal summary wording.
- Failure/security/concurrency cases relevant to this change: copy-only change; no auth, money, or data flow. Risk: Cloudflare/in-memory cache serves the old title for minutes after deploy — verify with fresh fetches, not a single load. Rollback: revert the 4 source files + test, re-upload, republish.
- Implementation and coordinated updates: edits to `server.ts`, `server/services/seoPrerender.ts`, `server/services/marketGuidesService.ts`, `src/components/MarketGuidesSection.tsx`, `server/tests/seoPrehydration.test.ts`; this record; `npm run map:generate` + `map:check` in the same commit.
- Commands actually run and results:
  - `npm run map:impact -- server/services/seoPrerender.ts server/services/marketGuidesService.ts src/components/MarketGuidesSection.tsx` — no SEO/guide/company domains in domains.json; event peers are share/popstate, unrelated.
  - `npx tsc --noEmit` — 0 errors (run twice: before and after the sevenFixes harness fix).
  - Targeted tests (`seoPrehydration`, `sevenFixes`, `keywordGuides`, `calendarDiscovery`) — 43 pass, 0 fail (after fixing the sevenFixes vm-globals gap found in the first run).
  - `npm run map:generate` + `map:check` + `test:map` — all pass; 701 files, 1857 import edges, 27 domains.
  - `npm run build` — pass (vite 17s, perf budgets pass, esbuild server bundle 1.7 MB). Prebuild bumped `src/version.ts` (auto-bump rule: left as-is, not reverted).
  - `npm test` (full suite) — 1079 pass, 2 fail; both failures are the known pre-existing `deepAuditAuth` tests (PIN-elevation cookie + Telegram webhook challenge), failing identically before this change (28 Nov, 3 Dec, 7 Dec runs) and untouched by it. Suite total 1081 matches the 7 Dec baseline minus the 6 fixed harness gaps.
  - `git diff` reviewed — 9 modified + 1 new file, all scoped to this change.
  - Copy check — all 11 company metas in `seoPrerender.ts` match the approved sheet text (normalized comparison); all 3 guide titles present in `marketGuidesService.ts`.
- Required checks unavailable (reason; do not mark passed): none expected; live SERP display itself takes days (Google re-crawl) — judged later by the 14/28-day GSC re-check in the sheet.
- Deployment/migration requirements and rollback: GitHub web upload (direct git push from VM does not work) → Gemini sync verbatim in AI Studio → Republish (needs Rohit's Google 2FA) → live-verify titles/metas page by page. No migration, no env change.
- Remaining risks and next bounded step: Google may take days to show new titles; GSC re-check at 14/28 days per the sheet.
- Graph/domain/documentation refreshed: `map:generate` + `map:check` run; no domains.json change (no SEO domain exists).

- Delivery status: commit / merge / CI / deployment, reported separately:

## Frontend action and consistency record (when applicable)

- Not a user-action change: no buttons/forms/entries. Evidence status per page: specified (approved sheet) / source-traced (render functions above) / implemented (this commit) / automated-tested (seoPrehydration test updated) / browser-verified (live fetch after Republish — pending at commit time).
