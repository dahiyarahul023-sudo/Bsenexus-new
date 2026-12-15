# Correspondence between public filing time and connector search

## Plan before editing

A read-only comparison of stored public records showed that the official timestamp was present in recent JSON documents but the dedicated timestamp column was missing. The UI reads the JSON. The company connector filters the indexed column on a cold read. This can omit filings from a time range even when the UI can show them.

Trace the announcement batch, partial updates, cache invalidation, alert dispatch, timestamp parser, write failures and bounded reader. Mirror only explicit official times into the existing column with the normal batch. Keep the original path on older schemas and never use fetch time. No change to the query budget, identity or grant scope. Verify new rows, merged documents, missing evidence, corrections and legacy schema in fixtures. No live backfill or migration.

## Scope and verification

Changed the existing read-modify-write batch in announcementDao. Read the prior typed value alongside the JSON in a single request. Resolve only an explicit, valid offset-bearing exchangePublishedAt with the shared parser. Preserve prior evidence for a metadata patch, allow explicit corrections and clear an explicitly removed timestamp. A missing-column response uses the previous projection and rechecks after five minutes. Timeouts, authorization failures and unrelated errors retain the existing queue retry path. No extra per-item network call, callback change or new permissions.

Reviewed the connector's company-time filters in server/ai/market.ts, cold queryCompanyFilingsBounded, partial metadata updates, existing cache invalidation on queue and confirmation, post-confirmation delivery and public rendering. The JSON and API contracts remain unchanged. The previous migration already defines the optional timestamp column and an operator-controlled bounded backfill. Old rows can still be absent from timestamp-filtered queries until repaired. Check invalid or future dates and staging write cost before any historical repair. No provider write, production backfill, automatic migration, quota, deployment or polling change.

Ran map:impact on both source and test, regenerated and checked the dependency map. Type check, six map tests and eight focused fixture tests passed, including a new cold company delta with an indexed timestamp, a correction after a cache hit, missing and invalid evidence, mixed batches, partial updates and a simulated legacy installation. Host-specific compile_applet and lint_applet were unavailable. Production timing and origin-to-screen latency are unverified.
