# Test Harness Repair After Filing Timestamp / Push Infrastructure (95424f5)

Commit `95424f5` ("feat: implement filing events push infrastructure") added a new
import of `src/shared/filingTimestampContract.ts` to `server/services/monitor.ts`
and `server/database/announcementDao.ts`, and a 24th MCP tool
(`filing_alert_events_read`). Three existing test files were not updated for those
changes, so the suite went red even though production behaviour is unchanged:

- `server/tests/pollerStall.test.ts` (10 failures): the VM harness loads
  `monitor.ts` with mocked dependencies; `resolveOfficialFilingTimestamps` was
  undefined in the sandbox, so every monitor cycle aborted before `save`.
  Fix: import the real `resolveOfficialFilingTimestamps` and provide it in the
  harness dependency map.
- `server/tests/announcementEgress.test.ts` (5 failures): the VM harness
  `require` asserts on unknown paths; `announcementDao.ts` now imports
  `../../src/shared/filingTimestampContract.js`. Fix: import the real
  `resolveOfficialFilingTimestamps` and add it to the harness deps.
- `server/tests/aiIngress.test.ts` (1 failure): hardcoded MCP tool count
  `23` is stale after `filing_alert_events_read` landed (the commit's own
  `mcpToolMatrix.test.ts` already asserts 24). Fix: expect `24`.

## Verification

- Before: full suite 1081 tests — 1073 pass, 8 fail (2 pre-existing
  `deepAuditAuth` failures + the 6 above; pollerStall counted within the 8 via
  its 10 subtests failing as one file in the aggregate run).
- After: `pollerStall` 14/14, `announcementEgress` + `aiIngress` +
  `pollerStall` combined 21/21 pass with the real modules in the harnesses.
- No production code changed in this fix. `npx tsc --noEmit` 0 errors,
  `npm run build` passes (verified on 95424f5 before publish).
- 95424f5 was published live 7 Dec 2026 00:13 IST (AI Studio Republish,
  bundle `index-B5UmWjQH.js`, live-verified). The Supabase migration
  `20261206000001_filing_timestamp_and_push_outbox.sql` is applied separately
  via the Supabase SQL Editor with the bounded backfill RPC run to zero.
