import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildCanonicalFilingEvent,
  buildSignedWebhookRequest,
  computeCanonicalEventId,
  isMcpFilingEventsPushEnabled,
  validateWebhookCallbackUrl,
  verifySignedWebhookRequest,
} from '../services/filingEventContract.js';
import { InMemoryFilingPushStore } from '../database/filingSubscriptionsDao.js';
import { createFilingPushDispatcher, type ProviderDeliveryResult } from '../services/filingPushDispatcher.js';

function makeRelianceFiling(overrides: Record<string, any> = {}) {
  return {
    id: '20261207_500325_001',
    scrip_cd: '500325',
    companyName: 'Reliance Industries Limited',
    category: 'RESULTS',
    subject: 'Standalone and Consolidated Audited Financial Results for the quarter ended September 30, 2026',
    News_submission_dt: '2026-12-07T14:10:20',
    _sourceObservedAt: Date.parse('2026-12-07T14:10:40+05:30'),
    fetched_at: Date.parse('2026-12-07T14:10:42+05:30'),
    pdfLink: 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/reliance-q2.pdf',
    ...overrides,
  };
}

test('Contract parity with offline test_filing_event.py: eventId, explicit offset rejection, missing official time null, signed webhook, SSRF & feature flag', async () => {
  // Exact SHA-256 eventId formula from test_filing_event.py
  const evId = computeCanonicalEventId('bse.result.verified', '500325', 'filing-123');
  assert.match(evId, /^evt_[0-9a-f]{25}$/);
  assert.equal(evId, computeCanonicalEventId('bse.result.verified', '500325', 'filing-123'));

  // Reject naive official timestamp without timezone offset when strictExplicitOffset is true
  assert.throws(
    () =>
      buildCanonicalFilingEvent(
        makeRelianceFiling({ exchangePublishedAt: '2026-12-07T14:10:20' }),
        'bse.result.verified',
        { nowMs: Date.parse('2026-12-07T14:15:00+05:30'), strictExplicitOffset: true }
      ),
    /offset/i
  );

  // Missing official time stays null (NEVER replaced with sourceObservedAt)
  const missingTimeEv = buildCanonicalFilingEvent(
    makeRelianceFiling({
      News_submission_dt: undefined,
      bseTime: undefined,
      exchangePublishedAt: null,
      _sourceObservedAt: Date.parse('2026-12-07T14:10:40+05:30'),
    }),
    'bse.result.verified',
    { nowMs: Date.parse('2026-12-07T14:15:00+05:30') }
  );
  assert.ok(missingTimeEv);
  assert.equal(missingTimeEv.data.exchangePublishedAt, null);
  assert.equal(missingTimeEv.data.sourceObservedAt, '2026-12-07T14:10:40+05:30');

  // Signed webhook verification (valid, tampered body, stale timestamp)
  const secret = 'test-signing-secret-32bytes-minimum';
  const signedAtSec = 1_796_632_900;
  const req = buildSignedWebhookRequest(missingTimeEv, secret, 'sub_001', signedAtSec);
  assert.equal(req.headers['webhook-id'], missingTimeEv.eventId);
  assert.equal(req.headers['webhook-timestamp'], String(signedAtSec));
  assert.match(req.headers['webhook-signature'], /^v1,[A-Za-z0-9+/]+=*$/);
  assert.equal(req.headers['X-MCP-Subscription-Id'], 'sub_001');

  assert.equal(verifySignedWebhookRequest(req.headers, req.body, secret, { nowSec: signedAtSec + 10 }).valid, true);
  assert.equal(verifySignedWebhookRequest(req.headers, Buffer.from('{"tampered":true}'), secret, { nowSec: signedAtSec + 10 }).valid, false);
  assert.equal(verifySignedWebhookRequest(req.headers, req.body, secret, { nowSec: signedAtSec + 600 }).valid, false);

  // Disabled-by-default MCP webhook feature flag & anti-SSRF host allowlist
  assert.equal(isMcpFilingEventsPushEnabled({}), false);
  assert.equal(isMcpFilingEventsPushEnabled({ MCP_FILING_EVENTS_PUSH_ENABLED: 'true' }), false); // missing allowlist
  assert.equal(
    isMcpFilingEventsPushEnabled({
      MCP_FILING_EVENTS_PUSH_ENABLED: 'true',
      MCP_FILING_EVENTS_ALLOWED_HOSTS: 'events.staging.example.com',
    }),
    true
  );

  assert.throws(() => validateWebhookCallbackUrl('http://events.staging.example.com/hook', ['events.staging.example.com']), /HTTPS/);
  assert.throws(() => validateWebhookCallbackUrl('https://127.0.0.1/hook', ['127.0.0.1']), /public domain/);
  assert.throws(() => validateWebhookCallbackUrl('https://169.254.169.254/latest/meta-data', ['169.254.169.254']), /public domain/);
  assert.throws(() => validateWebhookCallbackUrl('https://evil.example.net/hook', ['events.staging.example.com']), /allowlist/);
  assert.equal(
    validateWebhookCallbackUrl('https://events.staging.example.com/v1/cb', ['events.staging.example.com']),
    'https://events.staging.example.com/v1/cb'
  );

  // Staging webhook call refuses when flag is off
  const store = new InMemoryFilingPushStore();
  const dispatcher = createFilingPushDispatcher({ store });
  const disabledRes = await dispatcher.sendStagingMcpWebhook({
    event: missingTimeEv,
    callbackUrl: 'https://events.staging.example.com/v1/cb',
    subscriptionId: 'sub_001',
    signingSecret: secret,
    env: {},
  });
  assert.equal(disabledRes.outcome, 'permanent_error');
  assert.equal(disabledRes.error, 'mcp_events_push_disabled');
});

test('Verified result vs board meeting notice vs generic outcome vs later verified transition, duplicates, same-second filings, and corrected filing', async () => {
  let nowMs = Date.parse('2026-12-07T14:00:00+05:30');
  const store = new InMemoryFilingPushStore();
  const sent: Array<{ uid: string; eventName: string; filingId: string }> = [];

  const dispatcher = createFilingPushDispatcher({
    store,
    now: () => nowMs,
    providers: {
      inbox: async (ctx) => {
        sent.push({ uid: ctx.outbox.uid, eventName: ctx.event.name, filingId: ctx.event.data.filingId });
        return { outcome: 'accepted', providerRef: `ok:${ctx.idempotencyKey}` };
      },
    },
  });

  await store.createSubscription({
    uid: 'u_all',
    eventMode: 'all_filings',
    scopeType: 'company',
    scripCode: '500325',
    subscribedAtIso: '2026-12-07T14:00:00+05:30',
  });
  await store.createSubscription({
    uid: 'u_res',
    eventMode: 'verified_results',
    scopeType: 'company',
    scripCode: '500325',
    subscribedAtIso: '2026-12-07T14:00:00+05:30',
  });

  // 1. True Reliance result -> triggers BOTH all_filings and verified_results
  nowMs = Date.parse('2026-12-07T14:10:45+05:30');
  await dispatcher.publishConfirmedFiling(makeRelianceFiling({ id: 'f_true_res' }));
  await dispatcher.drainOutboxBatch();
  const sortedSent = [...sent].sort((a, b) => a.uid.localeCompare(b.uid));
  assert.deepEqual(sortedSent, [
    { uid: 'u_all', eventName: 'bse.filing.published', filingId: 'f_true_res' },
    { uid: 'u_res', eventName: 'bse.result.verified', filingId: 'f_true_res' },
  ]);

  // 2. Duplicate / replay of same BSE record -> zero new deliveries
  await dispatcher.publishConfirmedFiling(makeRelianceFiling({ id: 'f_true_res' }));
  await dispatcher.drainOutboxBatch();
  assert.equal(sent.length, 2);

  // 3. Board meeting notice (Reg 29 / "to consider financial results") -> all_filings ONLY, NEVER verified_results
  sent.length = 0;
  await dispatcher.publishConfirmedFiling(
    makeRelianceFiling({
      id: 'f_bm_notice',
      category: 'BOARD_MEETING',
      subject: 'Board Meeting Intimation for considering Unaudited Financial Results for Q2 FY27',
    })
  );
  await dispatcher.drainOutboxBatch();
  assert.deepEqual(sent, [{ uid: 'u_all', eventName: 'bse.filing.published', filingId: 'f_bm_notice' }]);

  // 4. Generic board meeting outcome without proof -> all_filings ONLY, NEVER verified_results
  sent.length = 0;
  const ambiguousOutcome = makeRelianceFiling({
    id: 'f_bm_ambiguous',
    category: 'BOARD_MEETING',
    subject: 'Outcome of Board Meeting held on December 07, 2026',
  });
  await dispatcher.publishConfirmedFiling(ambiguousOutcome);
  await dispatcher.drainOutboxBatch();
  assert.deepEqual(sent, [{ uid: 'u_all', eventName: 'bse.filing.published', filingId: 'f_bm_ambiguous' }]);

  // 5. Same ambiguous filing LATER verified by document evidence -> emits bse.result.verified ONCE (and re-saving does NOT re-emit!)
  sent.length = 0;
  const nowVerified = {
    ...ambiguousOutcome,
    resultDocumentCheck: {
      version: 1 as const,
      filingId: ambiguousOutcome.id,
      scripCode: '500325',
      pdfUrl: ambiguousOutcome.pdfLink,
      documentSha256: 'a'.repeat(64),
      checkedAt: new Date(nowMs + 10_000).toISOString(),
      verdict: 'result' as const,
      excerpt: 'Statement of Unaudited Financial Results for the quarter ended September 30, 2026',
    },
  };
  await dispatcher.publishConfirmedFiling(nowVerified);
  await dispatcher.drainOutboxBatch();
  assert.deepEqual(sent, [{ uid: 'u_res', eventName: 'bse.result.verified', filingId: 'f_bm_ambiguous' }]);

  // Re-saving verified record does NOT re-emit
  sent.length = 0;
  await dispatcher.publishConfirmedFiling(nowVerified);
  await dispatcher.drainOutboxBatch();
  assert.equal(sent.length, 0);

  // 6. Two distinct filings at the exact same second + corrected filing (distinct filingId) -> all delivered
  sent.length = 0;
  await dispatcher.publishConfirmedFiling(makeRelianceFiling({ id: 'f_same_sec_1', News_submission_dt: '2026-12-07T14:11:00' }));
  await dispatcher.publishConfirmedFiling(makeRelianceFiling({ id: 'f_same_sec_2', News_submission_dt: '2026-12-07T14:11:00' }));
  await dispatcher.publishConfirmedFiling(
    makeRelianceFiling({
      id: 'f_corrected_3',
      News_submission_dt: '2026-12-07T14:12:00',
      subject: 'Corrigendum / Revised Financial Results for Q2 FY27',
    })
  );
  await dispatcher.drainOutboxBatch();
  const resIds = sent.filter(s => s.uid === 'u_res').map(s => s.filingId).sort();
  assert.deepEqual(resIds, ['f_corrected_3', 'f_same_sec_1', 'f_same_sec_2']);
});

test('Opt-in +5 min reminder: on-time wait, late arrival labeling, missing timestamp honest handling, no stale archive replay', async () => {
  let nowMs = Date.parse('2026-12-07T14:00:00+05:30');
  const store = new InMemoryFilingPushStore();
  const delivered: Array<{ filingId: string; isLate: boolean; lateReason: string | null; dueAt: string }> = [];

  const dispatcher = createFilingPushDispatcher({
    store,
    now: () => nowMs,
    providers: {
      inbox: async (ctx) => {
        delivered.push({
          filingId: ctx.event.data.filingId,
          isLate: ctx.outbox.isLate,
          lateReason: ctx.outbox.lateReason,
          dueAt: ctx.outbox.dueAt,
        });
        return { outcome: 'accepted' };
      },
    },
  });

  await store.createSubscription({
    uid: 'u_delay',
    eventMode: 'verified_results',
    scopeType: 'company',
    scripCode: '500325',
    delayMinutes: 5,
    subscribedAtIso: '2026-12-07T14:00:00+05:30',
  });

  // 1. Stale archive filing from BEFORE subscribedAt MUST NOT replay
  nowMs = Date.parse('2026-12-07T14:01:00+05:30');
  await dispatcher.publishConfirmedFiling(
    makeRelianceFiling({ id: 'f_stale_old', News_submission_dt: '2026-12-07T13:30:00' })
  );
  await dispatcher.drainOutboxBatch();
  assert.equal(delivered.length, 0);

  // 2. On-time filing published 14:10:20, observed 14:10:40 -> dueAt = 14:15:20, NOT sent at 14:14:00, sent at 14:15:20
  nowMs = Date.parse('2026-12-07T14:10:45+05:30');
  await dispatcher.publishConfirmedFiling(
    makeRelianceFiling({ id: 'f_ontime_5m', News_submission_dt: '2026-12-07T14:10:20' })
  );
  nowMs = Date.parse('2026-12-07T14:14:00+05:30');
  await dispatcher.drainOutboxBatch();
  assert.equal(delivered.length, 0);

  nowMs = Date.parse('2026-12-07T14:15:20+05:30');
  await dispatcher.drainOutboxBatch();
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].filingId, 'f_ontime_5m');
  assert.equal(delivered[0].isLate, false);
  assert.equal(delivered[0].dueAt, '2026-12-07T14:15:20+05:30');

  // 3. Late filing (published 14:10:00, observed 14:18:00 -> past +5m window) labeled late honestly
  delivered.length = 0;
  nowMs = Date.parse('2026-12-07T14:18:00+05:30');
  await dispatcher.publishConfirmedFiling(
    makeRelianceFiling({ id: 'f_late_5m', News_submission_dt: '2026-12-07T14:10:00' })
  );
  await dispatcher.drainOutboxBatch();
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].isLate, true);
  assert.equal(delivered[0].lateReason, 'arrived_after_due_window');

  // 4. Missing official timestamp -> never fakes exact 5-min delay; labeled official_timestamp_unavailable
  delivered.length = 0;
  nowMs = Date.parse('2026-12-07T14:20:00+05:30');
  await dispatcher.publishConfirmedFiling(
    makeRelianceFiling({
      id: 'f_no_ts_5m',
      News_submission_dt: undefined,
      bseTime: undefined,
      _sourceObservedAt: nowMs,
    })
  );
  await dispatcher.drainOutboxBatch();
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].isLate, true);
  assert.equal(delivered[0].lateReason, 'official_timestamp_unavailable');
});

test('Watchlist isolation, overlapping subscription dedupe with auditability, opt-out, revoked channel, DB outage, 429 retry, uncertain timeout unknown, and restart recovery', async () => {
  const tmpFile = path.join(os.tmpdir(), `bsenexus-push-test-${Date.now()}.json`);
  try {
    let nowMs = Date.parse('2026-12-07T14:00:00+05:30');
    let store = new InMemoryFilingPushStore({ persistPath: tmpFile });
    const watchlistMembers = new Map<string, Set<string>>([
      ['u1:wl_core', new Set(['500325'])],
      ['u2:wl_other', new Set(['532540'])], // TCS only, not Reliance
    ]);
    let u1Authorized = true;
    let mode: 'ok' | '429_once' | 'timeout' = 'ok';
    let providerCalls = 0;
    let first429Done = false;

    const makeDispatcher = (s: InMemoryFilingPushStore) =>
      createFilingPushDispatcher({
        store: s,
        now: () => nowMs,
        watchlistResolver: {
          isWatchlistAuthorizedAndContains: async (uid, wlId, code) =>
            watchlistMembers.get(`${uid}:${wlId}`)?.has(code) ?? false,
        },
        channelAuth: {
          isChannelAuthorized: async (uid) =>
            uid === 'u1' && !u1Authorized ? { authorized: false, reason: 'revoked' } : { authorized: true },
        },
        providers: {
          inbox: async (): Promise<ProviderDeliveryResult> => {
            providerCalls++;
            if (mode === '429_once' && !first429Done) {
              first429Done = true;
              return { outcome: 'rate_limited', retryAfterSec: 10, error: 'http_429' };
            }
            if (mode === 'timeout') {
              return { outcome: 'uncertain_timeout', error: 'socket_timeout' };
            }
            return { outcome: 'accepted', providerRef: `ref_${providerCalls}` };
          },
        },
      });

    let dispatcher = makeDispatcher(store);

    // Overlapping company + watchlist subscriptions for u1 -> deduped to 1 delivery with BOTH sub IDs audited!
    const subCompany = await store.createSubscription({
      uid: 'u1',
      eventMode: 'verified_results',
      scopeType: 'company',
      scripCode: '500325',
      subscribedAtIso: '2026-12-07T14:00:00+05:30',
    });
    const subWatchlist = await store.createSubscription({
      uid: 'u1',
      eventMode: 'verified_results',
      scopeType: 'watchlist',
      watchlistId: 'wl_core',
      subscribedAtIso: '2026-12-07T14:00:00+05:30',
    });
    // u2 watchlist does NOT contain 500325 -> must receive zero deliveries
    await store.createSubscription({
      uid: 'u2',
      eventMode: 'verified_results',
      scopeType: 'watchlist',
      watchlistId: 'wl_other',
      subscribedAtIso: '2026-12-07T14:00:00+05:30',
    });

    // 1. Overlapping dedupe + 429 retry with backoff
    mode = '429_once';
    nowMs = Date.parse('2026-12-07T14:05:00+05:30');
    const pub1 = await dispatcher.publishConfirmedFiling(
      makeRelianceFiling({ id: 'f_overlap_429', News_submission_dt: '2026-12-07T14:04:50' })
    );
    assert.equal(pub1.verifiedResults?.enqueued, 1);

    await dispatcher.drainOutboxBatch();
    assert.equal(providerCalls, 1);
    const u1Mid = await store.listUserDeliveryEvents('u1');
    assert.equal(u1Mid.items[0].status, 'queued');
    assert.equal(u1Mid.items[0].matchedSubscriptionIds.length, 2);
    assert.ok(u1Mid.items[0].matchedSubscriptionIds.includes(subCompany.id));
    assert.ok(u1Mid.items[0].matchedSubscriptionIds.includes(subWatchlist.id));

    // Before backoff expires -> no premature retry
    nowMs += 5_000;
    await dispatcher.drainOutboxBatch();
    assert.equal(providerCalls, 1);

    // After backoff expires -> succeeds cleanly
    nowMs += 6_000;
    await dispatcher.drainOutboxBatch();
    assert.equal(providerCalls, 2);
    const u1Done = await store.listUserDeliveryEvents('u1');
    assert.equal(u1Done.items[0].status, 'provider_accepted');
    const u2Events = await store.listUserDeliveryEvents('u2');
    assert.equal(u2Events.items.length, 0);

    // 2. Uncertain provider timeout -> transitions to `unknown` and NEVER blindly resends!
    mode = 'timeout';
    providerCalls = 0;
    nowMs = Date.parse('2026-12-07T14:07:00+05:30');
    await dispatcher.publishConfirmedFiling(
      makeRelianceFiling({ id: 'f_uncertain_timeout', News_submission_dt: '2026-12-07T14:06:50' })
    );
    await dispatcher.drainOutboxBatch();
    assert.equal(providerCalls, 1);
    nowMs += 60_000;
    await dispatcher.drainOutboxBatch(); // MUST NOT re-send unknown row
    assert.equal(providerCalls, 1);
    const afterTimeout = await store.listUserDeliveryEvents('u1');
    assert.equal(afterTimeout.items[0].status, 'unknown');

    // 3. Worker restart recovery via durable disk store + reconcileSinceCursor
    mode = 'ok';
    providerCalls = 0;
    store = new InMemoryFilingPushStore({ persistPath: tmpFile });
    dispatcher = makeDispatcher(store);
    const missedFiling = makeRelianceFiling({
      id: 'f_after_restart',
      News_submission_dt: '2026-12-07T14:10:00',
      fetched_at: Date.parse('2026-12-07T14:10:05+05:30'),
    });
    nowMs = Date.parse('2026-12-07T14:10:10+05:30');
    const rec = await dispatcher.reconcileSinceCursor('default', async () => [
      makeRelianceFiling({ id: 'f_overlap_429', News_submission_dt: '2026-12-07T14:04:50', fetched_at: Date.parse('2026-12-07T14:04:55+05:30') }),
      missedFiling,
    ]);
    assert.equal(rec.scanned, 2);
    await dispatcher.drainOutboxBatch();
    // Only the missed filing was delivered; already-accepted f_overlap_429 was NOT duplicated!
    assert.equal(providerCalls, 1);

    // 4. Revoked channel permission & opt-out block future deliveries
    u1Authorized = false;
    providerCalls = 0;
    nowMs = Date.parse('2026-12-07T14:12:00+05:30');
    await dispatcher.publishConfirmedFiling(
      makeRelianceFiling({ id: 'f_revoked', News_submission_dt: '2026-12-07T14:11:50' })
    );
    await dispatcher.drainOutboxBatch();
    assert.equal(providerCalls, 0);

    u1Authorized = true;
    await store.setSubscriptionActive('u1', subCompany.id, false);
    watchlistMembers.get('u1:wl_core')!.delete('500325');
    await dispatcher.publishConfirmedFiling(
      makeRelianceFiling({ id: 'f_unsub_removed', News_submission_dt: '2026-12-07T14:13:00' })
    );
    await dispatcher.drainOutboxBatch();
    assert.equal(providerCalls, 0);

    // 5. DB outage fails visibly with 503 (never reports fake success)
    store.setSimulatedOutage(new Error('supabase_unavailable'));
    await assert.rejects(
      () => store.listSubscriptionsForUser('u1'),
      (err: any) => err?.status === 503
    );
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
});

test('50-user fanout on same symbol (500325) for 1 filing: 1 canonical event, 0 extra filing DB reads, <=1 delivery per user, bounded timings', async () => {
  let nowMs = Date.parse('2026-12-07T14:00:00+05:30');
  const store = new InMemoryFilingPushStore();
  const receivedByUser = new Map<string, number>();

  const dispatcher = createFilingPushDispatcher({
    store,
    now: () => nowMs,
    batchSize: 50,
    concurrency: 5,
    providers: {
      inbox: async (ctx) => {
        receivedByUser.set(ctx.outbox.uid, (receivedByUser.get(ctx.outbox.uid) || 0) + 1);
        return { outcome: 'accepted', providerRef: `ok:${ctx.outbox.uid}` };
      },
    },
  });

  // Subscribe 50 distinct users to 500325 verified_results
  for (let i = 1; i <= 50; i++) {
    await store.createSubscription({
      uid: `fanout_user_${i}`,
      eventMode: 'verified_results',
      scopeType: 'company',
      scripCode: '500325',
      subscribedAtIso: '2026-12-07T14:00:00+05:30',
    });
  }

  store.resetMetrics();
  nowMs = Date.parse('2026-12-07T14:10:45+05:30');
  const pub = await dispatcher.publishConfirmedFiling(
    makeRelianceFiling({ id: 'f_fanout_50', News_submission_dt: '2026-12-07T14:10:20' })
  );

  // Verify bounded publish cost (NO per-user DB queries; 1 canonical event + 1 batch outbox write)
  assert.equal(pub.verifiedResults?.canonicalCreated, true);
  assert.equal(pub.verifiedResults?.matchedUsers, 50);
  assert.equal(pub.verifiedResults?.enqueued, 50);
  const publishMetrics = store.getMetrics();
  assert.ok(publishMetrics.dbReads <= 4, `Expected <=4 indexed subscription reads, got ${publishMetrics.dbReads}`);
  assert.ok(publishMetrics.dbWrites <= 3, `Expected <=3 batched writes (events + outbox), got ${publishMetrics.dbWrites}`);

  // Drain all 50 with bounded concurrency=5
  const drained = await dispatcher.drainOutboxBatch(50);
  assert.equal(drained.processed, 50);
  assert.equal(receivedByUser.size, 50);
  for (const [uid, count] of receivedByUser.entries()) {
    assert.equal(count, 1, `User ${uid} received ${count} deliveries instead of 1`);
  }

  // Timing logs capture all stages without leaking secrets or PII
  const logs = dispatcher.getTimingLogs();
  assert.equal(logs.length, 50);
  assert.equal(logs[0].exchangePublishedAt, '2026-12-07T14:10:20+05:30');
  assert.equal(logs[0].sourceObservedAt, '2026-12-07T14:10:40+05:30');
  assert.ok(logs[0].verifiedAt);
  assert.ok(logs[0].queuedAt);
  assert.ok(logs[0].providerAcceptedAt);
  assert.equal('uid' in logs[0], false); // No user PII in structured stage timing logs
});
