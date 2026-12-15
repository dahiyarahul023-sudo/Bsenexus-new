# 15 December • BSE Nexus interface and interaction audit

Base `9a05c0146ce70b974d2e08b609f85eb9e0cb92a4`. Frontend scope, GitHub delivery. No change to ingestion, 30-second production route, 12-second active filing reads, pricing, account privileges, server permissions or release version.

## Before implementation

Local Chromium 158 at 390 × 844 and 1366 × 844. Real App, synthetic Pro/guest session and local market responses. Direct entry to each screen, fresh page. Browser counts below are requests, not billable DB actions. Home baseline 799,645 JS bytes (230,892 gzip). Entry 653,250 (184,189 gzip). Ran map:impact across App, Layout, HomeForYou, Announcements, WatchlistManager, ResultsCalendar, NewsPortal, SettingsTab, AiPluginPage, CompaniesPage, landing children, auth, ticker, shared CSS, haptics and account reads. Inspected routes, browser events, consumers, backend response shapes and domains.

| Action / entry | Reproduced or traced | Intended fix and acceptance |
| --- | --- | --- |
| landing.open | LandingPage tracks every pointer, renders canvas, numbered stages, repeated logo groups, an extra metadata banner and a generic action on an expanded company | Remove idle decoration. Search and link to the selected public profile in one tap. Keep lazy previews, pricing and compliance |
| session.resume | Landing and feature Watchlist send singular watchlist while App renders watchlists. Auth modal and pending-user effect compete to consume intent | Resolve both aliases, handle after identity, keep cancel and eligibility. Check modal focus, keyboard, sign-in and guest |
| shell.navigate | Six screens show the push prompt above their content. Desktop ticker repeats CLOSED / Market Closed. Tab colours and shapes change for each destination | One accent, consistent icon positions. Limit permission prompt. Leave it reachable from Settings. Test motion, dock, short screens |
| home.open | Header repeats a slogan, card has three badges and a generic Details row | Prioritise the company and disclosure with official time. Keep existing detail and empty/error handling |
| feed.open | Toolbar offers an unrelated feed copy with unconfirmed success. Filing drawer repeats date and meeting. Source status tied to alerts | Reserve sharing for the item, preserve exact BSE time, separate unknown time and meeting from freshness. Keep PDF one tap |
| watchlist.open | Three list reads in local cold Watchlist navigation, two in Filings and Calendar. Count and priority compete | Avoid unrelated shell read, keep owner validation, previous values, retries and removal recovery |
| calendar.browse | Time of refresh competes with meeting identity, small controls, repeated date | Keep IST, date grouping, Today, Upcoming and archive. Separate admin actions |
| news.filter | General and private feed both requested with one loading flag. Mounted hidden tab still has a timer. Failed reads can look empty. Recent displayed without publication evidence | Only load the selected feed, guard late reads, pause hidden work, handle errors and stale snapshots. Show publisher time |
| settings.find | Duplicate prompt, truncated placeholder and long explanatory labels | Compact navigation and search. Preserve all roles and saved notes |
| connections.manage | Long setup precedes practical controls, any 2xx treated as a successful revoke and redirects accepted without checking displayed destination | Prioritise the selected platform, keep permissions clear, require server evidence, check callback, test refusal, retry and duplicate submission |
| directory.find | Search starts halfway down a phone, symbol appears three times, sector substring match and untrimmed search | Compact directory with direct profile links, exact sector match, clean search and reset |
| radar / ADR | Shared shell and watchlist identity. Synthetic missing resources cannot establish live provider health | Keep real availability and retries. No generated prices or false live statuses |

Unproven until exercised separately: provider sign-in, web push delivery, production egress, native haptics and physical Safari, owner operations, full exchange-day performance.

## Follow-up before indexing

The read-only provider sample identified a repeated failed lookup shape on announcements with OR, id ordering, limit 500 and symbol/companyName comparisons. This matches the BSE operator history read. A read-only query plan filters the primary-key walk. Exact cause of each individual error remains unproven. Test a small partial index for that predicate against PostgreSQL with synthetic BSE, legacy and unrelated identities, two pages, new writes and a query plan. Place the concurrent SQL outside automatic migrations. No provider mutation or change to the DAO, symbols, account scope, RLS, source cadence or ingestion policy.

The public announcements preloader repeated issuer and security code inside its subject and promoted fetch time to publication time. Use the shared event extractor and official timestamp contract for the common HTML and JSON-LD projection. Preserve filing identity, escaped output and canonical URL. Verify a retained unrelated security code and missing exchange timestamp.

## Implementation and verification

- Changed landing, session, shell, consent and permission entry points. Search by company identity, return focus on cancellation, restore Watchlist after authorization and keep one active navigation treatment. Motion and vibration are optional. Active-page reselect still uses its original scroll or refresh owner.
- Changed Home, filing list, details and public prerender. Home can present a disclosure while earnings are pending. No speculative hover read. Open a supplied PDF directly. Item sharing, issuer-first reading order, official time where available and independent source health. Social previews keep the event and one issuer. Kept canonical filing URLs, history, alerts, archive and PDF resolver contracts.
- Changed Watchlist, Calendar, News, Settings and directory. Kept account boundaries and existing undo, reminder and operator permissions. A failed count can be retried once for the group. News loads the selected scope only, discards late replies and distinguishes a failed refresh from a valid empty result.
- Changed connection setup, consent and revocation. Explicit opt-in for optional write access, check returned destination, await positive acknowledgement before removing a grant, keep recovery after failure. Reviewed server authorization, callback validation, quotas and issuer identity as independent checks. No expanded scopes.
- Changed standalone ADR and Radar style and recovery. Reviewed their source adapters and calendar recovery as compatible. These changes do not repair upstream availability or claim archive completeness. Company detail, pricing, owner operations and account actions retain their existing controllers.
- Optional operator lookup SQL and fixture only. The synthetic Postgres test exercises two pages, current and legacy identities, repeated DDL, new writes and index selection. No index applied to production. Validate the real PostgREST plan, index validity and ingestion cost in staging first.

Chromium revisits with local fixtures found zero document-width overflows in 13 views at each of 320, 390, 768 and 1366 px. The interaction suite in `scripts/verify-workspace.mjs` also ran at 360 and 1024 px with dark theme and motion. Exercises include failed reads, retries, account scope, delayed responses, focus, PDF and sharing, connector refusal and revoke recovery. Existing mobile, public startup, OAuth routing, Radar research, gift access, admin quota and development runtime checks passed locally. Real Google authorization, live grants, notification delivery, physical Safari and native haptics remain unverified.

At 390 px the cold General News entry issued one of the four tracked news, preferences and watchlist reads. Watchlist list reads went from 3 to 1 in the editor, 2 to 1 on Filings and Calendar, 1 to 0 on Settings, Companies and AI setup. Home remained at 1. Built public Home dependency graph measures 764,921 bytes (223,435 gzip, 30 files versus 27), entry 652,766 bytes (184,136 gzip). These synthetic and build checks do not quantify network latency, exchange-to-screen delay or billed egress.

Type check, build with release hooks skipped, map generation and verification, six map tests and diff whitespace checks passed. The host-specific compile_applet and lint_applet commands were unavailable. No deploy or production configuration change performed.

The full local suite passed all 1,101 tests without skips. An earlier concurrent run hit a V8 JIT allocation failure. The affected FAQ file passed all six tests on its own before the successful complete run.
