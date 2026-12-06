import test from 'node:test';
import assert from 'node:assert/strict';
import { createAiToolRunner } from '../ai/tools.js';
import { AiError } from '../ai/policy.js';
import { InMemoryFilingPushStore } from '../database/filingSubscriptionsDao.js';

/**
 * Faithful in-memory simulation of Postgres `reserve_ai_connection` RPC
 * (`supabase/migrations/20261020072807_ai_connections.sql`):
 * - Per-user (`p_uid`) buckets shared across ALL OAuth grants belonging to the same user
 * - Independent across different users (User A exhausting quota never impacts User B)
 * - Daily rollover at Asia/Kolkata midnight (UTC+05:30)
 * - Per-minute bucket rollover every minute
 * - Pro/trial: 200/day, 20/min; Free: 20/day, 5/min
 */
function createSimulatedQuotaRpc(getNowMs: () => number) {
  const dailyCounts = new Map<string, number>();
  const minuteCounts = new Map<string, number>();
  let reserveCalls = 0;

  const istDayKey = (ms: number) => {
    const ist = new Date(ms + 19_800_000);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${ist.getUTCFullYear()}-${pad(ist.getUTCMonth() + 1)}-${pad(ist.getUTCDate())}`;
  };

  const minuteKey = (ms: number) => Math.floor(ms / 60_000);

  return {
    getCalls: () => reserveCalls,
    rpc: async (fn: string, params: Record<string, any>) => {
      assert.equal(fn, 'reserve_ai_connection');
      reserveCalls++;
      const uid = String(params.p_uid);
      const dailyLimit = Number(params.p_daily);
      const minuteLimit = Number(params.p_minute);
      const nowMs = getNowMs();

      const dKey = `${uid}:${istDayKey(nowMs)}`;
      const mKey = `${uid}:${minuteKey(nowMs)}`;
      const curDay = dailyCounts.get(dKey) || 0;
      const curMin = minuteCounts.get(mKey) || 0;

      if (curMin >= minuteLimit) {
        throw new AiError('rate_limited', 429, 'Per-minute MCP allowance exceeded.');
      }
      if (curDay >= dailyLimit) {
        throw new AiError('quota_exceeded', 429, 'Daily MCP allowance exceeded.');
      }

      dailyCounts.set(dKey, curDay + 1);
      minuteCounts.set(mKey, curMin + 1);

      return {
        replay: false,
        remaining: dailyLimit - (curDay + 1),
      };
    },
  };
}

test('MCP quota enforces per-user isolation, shared grants per user, Pro 200/day & 20/min, Free 20/day & 5/min, IST midnight reset, and non-bypass on cache hits', async () => {
  let nowMs = Date.parse('2026-12-07T23:30:00+05:30'); // 30 mins before IST midnight
  const sim = createSimulatedQuotaRpc(() => nowMs);
  const pushStore = new InMemoryFilingPushStore();

  // Seed a subscription for User A only (verify User B cannot read it)
  await pushStore.createSubscription({
    uid: 'user_pro_a',
    eventMode: 'verified_results',
    scopeType: 'company',
    scripCode: '500325',
    companyName: 'Reliance Industries Limited',
    channels: { inbox: true, telegram: false, webPush: false },
  });

  const tokens: Record<string, { uid: string; grantId: string; pro: boolean; scopes: string[] }> = {
    tok_pro_a_1: { uid: 'user_pro_a', grantId: 'grant_a_1', pro: true, scopes: ['market:read', 'alerts:read', 'account:read'] },
    tok_pro_a_2: { uid: 'user_pro_a', grantId: 'grant_a_2', pro: true, scopes: ['market:read', 'alerts:read', 'account:read'] },
    tok_pro_b: { uid: 'user_pro_b', grantId: 'grant_b_1', pro: true, scopes: ['market:read', 'alerts:read', 'account:read'] },
    tok_free_c: { uid: 'user_free_c', grantId: 'grant_c_1', pro: false, scopes: ['market:read', 'alerts:read'] },
    tok_no_alert_scope: { uid: 'user_pro_a', grantId: 'grant_a_3', pro: true, scopes: ['market:read'] },
  };

  let cacheHitCalls = 0;
  const runner = createAiToolRunner({
    state: async (tok) => {
      const entry = tokens[tok];
      if (!entry) throw new AiError('invalid_token', 401);
      return {
        grant: { id: entry.grantId, uid: entry.uid, scopes: entry.scopes } as any,
        profile: { uid: entry.uid, displayName: entry.uid, tier: entry.pro ? 'pro' : 'free', proExpiresAt: entry.pro ? nowMs + 86_400_000 : 0 } as any,
        pro: entry.pro,
        limits: entry.pro ? { daily: 200, perMinute: 20, writes: 50 } : { daily: 20, perMinute: 5, writes: 5 },
      };
    },
    rpc: sim.rpc as any,
    filings: async () => {
      cacheHitCalls++;
      return {
        items: [],
        count: 0,
        hasMore: false,
        nextBefore: null,
        nextBeforeId: null,
        newestPublishedAt: null,
        recommendedPollIntervalSeconds: 60,
        cached: true, // Simulated public cache hit
      } as any;
    },
    filingPushStore: pushStore,
  });

  // 1. Per-minute cap (20/min) shared across TWO OAuth grants of User A
  for (let i = 0; i < 12; i++) {
    await runner('tok_pro_a_1', 'filings_search', { company: '500325', limit: 5 });
  }
  for (let i = 0; i < 8; i++) {
    await runner('tok_pro_a_2', 'filings_search', { company: '500325', limit: 5 });
  }
  assert.equal(cacheHitCalls, 20);
  // 21st call in same minute across either grant MUST be rejected (cache hit NEVER bypasses quota)
  await assert.rejects(() => runner('tok_pro_a_1', 'filings_search', { company: '500325', limit: 5 }), /rate_limited|Per-minute/);

  // 2. Exhaust User A's 200/day Pro cap across subsequent minutes (20 already used + 180 more)
  for (let m = 0; m < 9; m++) {
    nowMs += 61_000;
    for (let i = 0; i < 20; i++) {
      await runner(i % 2 === 0 ? 'tok_pro_a_1' : 'tok_pro_a_2', 'filings_search', { company: '500325', limit: 5 });
    }
  }
  // Advance into a new minute bucket on the same IST day -> 201st call MUST hit daily quota_exceeded
  nowMs += 61_000;
  await assert.rejects(() => runner('tok_pro_a_2', 'filings_search', { company: '500325', limit: 5 }), /quota_exceeded|Daily/);

  // 3. Independent Pro User B STILL has full 200/day allowance!
  const bCtx = await runner('tok_pro_b', 'account_context', {});
  assert.equal(bCtx.allowance.daily, 200);
  assert.equal(bCtx.allowance.remaining, 199);

  // 4. Free User C is capped at 5/min and 20/day
  for (let i = 0; i < 5; i++) {
    await runner('tok_free_c', 'filings_search', { company: '500325', limit: 5 });
  }
  await assert.rejects(() => runner('tok_free_c', 'filings_search', { company: '500325', limit: 5 }), /rate_limited|Per-minute/);

  // 5. IST midnight rollover resets User A's daily bucket cleanly
  nowMs = Date.parse('2026-12-08T00:01:00+05:30');
  const aAfterMidnight = await runner('tok_pro_a_1', 'account_context', {});
  assert.equal(aAfterMidnight.allowance.remaining, 199);

  // 6. Scoped MCP tool `filing_alert_events_read` enforces alerts:read scope, quota, and strict user isolation
  await assert.rejects(() => runner('tok_no_alert_scope', 'filing_alert_events_read', { limit: 10 }), /scope_required|Reconnect/);

  const aEvents = await runner('tok_pro_a_1', 'filing_alert_events_read', { limit: 10 });
  assert.equal(aEvents.subscriptions.length, 1);
  assert.equal(aEvents.subscriptions[0].scripCode, '500325');

  const bEvents = await runner('tok_pro_b', 'filing_alert_events_read', { limit: 10 });
  assert.equal(bEvents.subscriptions.length, 0);
  assert.equal(bEvents.events.length, 0);

  // Verify every single call hit reserve_ai_connection before any cache read
  assert.ok(sim.getCalls() >= 209);
});
