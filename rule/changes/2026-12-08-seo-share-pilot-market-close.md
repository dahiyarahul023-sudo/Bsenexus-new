# Change Record: SEO Consolidation, Sitemaps, Share Cards, Editorial Pilot & Market-Close QA (2026-12-08)

## Scope
Implemented the engineering remediation items from the December 7, 2026 SEO, Discovery, Share-Card, Editorial Pilot, and Market-Close QA audit report while preserving existing CAS 2.0 exchange timings, live filing polling cadence, calendar result-selection rules, and unrelated archive `noindex` policies.

## Changed Modules & Consumers

### 1. Canonical Host Consolidation (`www.bsenexus.in` -> `https://bsenexus.in`)
- **Changed**: `server/services/hostCanonical.ts` — single-hop `301` redirect preserving path and safe query parameters on public `GET`/`HEAD` routes, with protocol-relative (`//evil.com`) collapse, CRLF stripping, unsafe redirect query stripping, and bypass for protected routes (`/api/*`, `/auth/*`, `/oauth/*`, `/mcp`, `/register`, `/token`, `/revoke`, `/.well-known/*`, `/health`, `/healthz`).
- **Changed**: `server.ts` — mounted `canonicalHostRedirectMiddleware` ahead of public SSR routes.
- **Note on production edge**: Cloudflare edge redirect rules and DNS/WAF settings are external to this repo and must be verified/staged separately in production.

### 2. Sitemaps & Archive Indexability Parity
- **Changed**: `server/services/sitemapService.ts` — canonical XML builders (`buildCoreSitemapXml`, `buildCompaniesSitemapXml`, `buildGuidesSitemapXml`, `buildHotFilingsSitemapXml`) plus TTL response cache (`getCachedSitemapXml`) so crawler hits do not query large archives per request, exclude `www`, alias, `batch_test_`, and `noindex` URLs, and avoid synthetic wall-clock `<lastmod>` churn.
- **Changed**: `server/services/filingPilotContent.ts` — single shared `evaluateFilingIndexability` contract consumed by both filing HTML renderers and `/sitemap-filings-hot.xml`, keeping user archive access (HTTP 200) independent of SEO `noindex, follow`.
- **Changed**: `server.ts` — wired cached sitemap builders for `/sitemap-core.xml`, `/sitemap-companies.xml`, `/sitemap-guides.xml`, and `/sitemap-filings-hot.xml`.

### 3. Share Cards, Event-First Filing Titles & Honest Latency Copy
- **Changed**: `server/services/publicCards.ts` — added `truncatePreservingDateTokens`, `extractFilingEventName`, event-first `publicFilingShareTitle` & `publicFilingDocumentTitle` (no duplicate issuer, intact date/year tokens), and bumped `CARD_LAYOUT_VERSION = 2` so only image revision hashes change while page URLs stay stable.
- **Changed**: `server/services/cardImage.ts` — tuned headline/issuer typography and increased issuer box height (`108px` at `top: 358px`) so long company names wrap across two lines cleanly on 1200x630 PNG artwork.
- **Changed**: `index.html`, `public/llms.txt`, `public/llms-full.txt`, `server/services/seoPrerender.ts`, `server.ts` — replaced unsupported `"within 15 seconds"` / `"<15s"` latency claims with `"as soon as we receive the exchange filing"` (polling intervals unchanged).

### 4. Controlled Editorial Pilot (Dec 1, 2026 Reliance GST Reg 30 Filing)
- **Changed**: `server/services/filingPilotContent.ts`, `server/services/seoPrerender.ts`, `server.ts` — added static editorial-reviewed SSR summary (zero request-time model calls) preserving the `"alleged"` qualification and primary-source PDF caveat, exact BSE publication timestamp (`01 Dec 2026, 04:23:50 PM IST` / `2026-12-01T16:23:50+05:30`) distinguished from order/notification/ingestion times, concise title without repeating issuer, hub link back to `/company/RELIANCE`, specific anchor text from `/company/RELIANCE`, and opt-in indexability (`index, follow`) + hot-sitemap eligibility for this single approved pilot only.

### 5. Market-Close Session Consistency & Strict Mover Sign Filtering
- **Changed**: `src/shared/marketTimings.ts` — added `evaluateStoryMarketSession` and `resolveTickerSessionChip` without altering CAS 2.0 timing boundaries.
- **Changed**: `server/services/marketIndicesService.ts`, `server/services/storyFeedService.ts`, `src/components/story/storyData.ts`, `src/components/story/storyBuilder.ts`, `src/hooks/useMarketIndices.ts`, `src/components/ui/MarketTickerTape.tsx` — unified Story API, client Story builder, Indices API, and `MarketTickerTape` on one session state; enforced `"Official close pending"` before verified same-exchange cash close; exposed exchange + quote timestamp separately from provider refresh time with explicit NSE/BSE caveat; enforced strict sign filtering (`topGainers > 0`, `topLosers < 0`) before slicing and omitted empty lists; aligned `15:46 IST` ticker chip (`CLOSING PREP`, never `POST-CLOSE TRADE`).

### Reviewed-and-Compatible Consumers
- `server/services/resultsCalendarService.ts` — reviewed-and-compatible; calendar result-selection rules unchanged.
- `server/tests/sevenFixes.test.ts`, `server/tests/marketTimingsCas2.test.ts`, `server/tests/searchEngineDiscovery.test.ts`, `server/tests/productClaims.test.ts` — reviewed-and-compatible; all existing assertions pass.
- `server/tests/seoPrehydration.test.ts`, `server/tests/discoveryArchive.test.ts`, `server/tests/marketStories.test.ts`, `server/tests/marketTickerTruth.test.ts` — updated assertions for event-first titles, strict mover sign filtering, and shared `marketTimings` chip helper.
- `server/tests/seoShareMarketCloseAudit.test.ts` — added comprehensive unit and integration suite for all five remediation areas.

## Status Breakdown
- **Specified**: Complete (Dec 7, 2026 audit report).
- **Implemented**: Complete in local workspace.
- **Unit/Integration Tested**: Verified locally via `node --test`.
- **Browser-Verified**: Verified locally against `http://localhost:3000` (see turn report).
- **Deployed / Search Console / External AI Citations**: Pending external production publish, Cloudflare edge verification, and Google Search Console recrawl (outside this local workspace).
