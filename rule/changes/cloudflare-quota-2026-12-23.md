# Worker request budget, 23 December 2026

Base commit 5af9a662d7fc9fbd7f8cdc113c58050de67af0fa. The 22 December UTC zone sample had 84,871 individual announcement requests and 1,986 API requests. Zone requests, Worker invocations and origin fetches are different counts.

## Delivery and recovery

The two production custom domains share the Worker in ops/cloudflare/worker.mjs. Its origin remains unchanged. Static asset matches are served before code, with HTML handling and not-found handling set to none. The deployed manifest includes public robots, llms and llms-full text, manifest.json, opensearch.xml, icon.svg (also the legacy vite.svg alias), favicon.ico, favicon 16 and 32, apple-touch-icon, android-chrome 192 and 512, icon 192 and 512 and og-image.png. Refresh these snapshots on changes. Keep HTML, server code, service workers and the CSP flag out of this manifest. Vite chunks stay on the origin until the matching release files are available. The service worker reuses previously cached hashed JS and CSS. A different chunk URL still requires a fetch.

The zone blocks verified SEO analysis tools except robots.txt. A managed challenge is narrowly scoped to three observed high-volume IP and user-agent pairs on public detail pages. Review matches after traffic changes. The six per ten seconds IP rule only covers /announcement/ and /filing/ and exempts verified bots. Disable individual rules to revert. No IPs or credentials are committed. Restore the preceding Worker deployment separately if needed. Check anonymous and authenticated routes, source-delay headers, 429s and hourly Worker totals after any rollout.

## Code impact

The public feed alone uses a short shared cache for successful, explicitly public anonymous JSON. Bypass credentials, errors and delayed responses. The source cadence and notification jobs are unchanged. Identical concurrent anonymous list reads can reuse a public result across tabs. The UI keeps its visible 12-second interval, skips overlapping automatic requests, times out stalled requests and backs off on errors. Manual refresh remains available. The public RSS and widget links and related cards use the sitemap URL helper. Existing links and RSS identifiers stay stable. No schema, private storage or navigation changes.

Reviewed server/api/routes.ts, src/api.ts, the feed status and merge helpers, tab visibility, offline policy, public sitemap and the origin CSP service worker route. Ran map:impact on the working subset and reviewed the base map for transitive consumers. Regenerated affected graph entries using the repository generator and unchanged base graph. The partial checkout cannot run full map:check, type check or full build. Host applet checks are unavailable. The focused test command below passed 29 tests.

    node --import tsx --test ops/cloudflare/*.test.mjs server/tests/announcementFeed.test.ts server/tests/announcementCadence.test.ts scripts/verify-filing-social-preview.mjs scripts/spider-map.test.mjs

The edge rollout is independent of the app deployment. Repository changes to polling, links and offline behavior take effect after the app host deploys them.
