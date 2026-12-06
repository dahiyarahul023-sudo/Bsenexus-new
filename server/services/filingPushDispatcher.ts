import {
  buildCanonicalFilingEvent,
  buildSignedWebhookRequest,
  isMcpFilingEventsPushEnabled,
  validateWebhookCallbackUrl,
  type CanonicalFilingEventName,
  type CanonicalFilingEventPayload,
} from './filingEventContract.js';
import {
  getFilingPushStore,
  type DeliveryChannel,
  type FilingDeliveryOutboxItem,
  type FilingEventSubscription,
  type FilingPushStore,
  type FilingSubscriptionMode,
} from '../database/filingSubscriptionsDao.js';
import { isVerifiedResultFiling } from '../../src/shared/resultFiling.js';
import { formatEpochAsIstIso } from '../../src/shared/filingTimestampContract.js';

export type ProviderDeliveryResult =
  | { outcome: 'accepted'; providerRef?: string }
  | { outcome: 'rate_limited'; retryAfterSec?: number; error?: string }
  | { outcome: 'transient_error'; error?: string }
  | { outcome: 'uncertain_timeout'; error?: string }
  | { outcome: 'permanent_error'; error?: string };

export interface DeliveryProviderContext {
  outbox: FilingDeliveryOutboxItem;
  event: CanonicalFilingEventPayload;
  idempotencyKey: string;
}

export interface WatchlistMembershipResolver {
  /** Returns whether `uid` currently owns active `watchlistId` AND it contains exact 6-digit `scripCode`. */
  isWatchlistAuthorizedAndContains(uid: string, watchlistId: string, scripCode: string): Promise<boolean>;
}

export interface ChannelAuthorizationResolver {
  /** Re-checks consent & plan entitlement right before queueing/dispatching a channel. */
  isChannelAuthorized(uid: string, channel: DeliveryChannel): Promise<{ authorized: boolean; reason?: string }>;
}

export interface DeliveryStageTimingLog {
  eventId: string;
  eventName: CanonicalFilingEventName;
  scripCode: string;
  filingId: string;
  channel: DeliveryChannel;
  status: string;
  isLate: boolean;
  lateReason: string | null;
  exchangePublishedAt: string | null;
  sourceObservedAt: string | null;
  verifiedAt: string;
  queuedAt: string | null;
  providerAcceptedAt: string | null;
}

export interface FilingPushDispatcherOptions {
  store?: FilingPushStore;
  now?: () => number;
  watchlistResolver?: WatchlistMembershipResolver;
  channelAuth?: ChannelAuthorizationResolver;
  providers?: Partial<Record<DeliveryChannel, (ctx: DeliveryProviderContext) => Promise<ProviderDeliveryResult>>>;
  maxAttempts?: number;
  backoffSeconds?: readonly number[];
  deliveryWindowMs?: number;
  batchSize?: number;
  concurrency?: number;
  onTimingLog?: (entry: DeliveryStageTimingLog) => void;
}

const DEFAULT_BACKOFF_SECONDS = [5, 15, 60, 300] as const;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_DELIVERY_WINDOW_MS = 2 * 60 * 60 * 1000; // 2 hours
const DEFAULT_BATCH_SIZE = 20;
const DEFAULT_CONCURRENCY = 5;

function eventModeForEventName(eventName: CanonicalFilingEventName): FilingSubscriptionMode {
  return eventName === 'bse.result.verified' ? 'verified_results' : 'all_filings';
}

function channelsEnabledOnSub(sub: FilingEventSubscription): DeliveryChannel[] {
  const list: DeliveryChannel[] = [];
  if (sub.channels.inbox) list.push('inbox');
  if (sub.channels.telegram) list.push('telegram');
  if (sub.channels.webPush) list.push('web_push');
  return list;
}

/**
 * Computes whether a filing occurred strictly before the user subscribed (no stale archive replay!).
 * Uses official `exchangePublishedAt` when available; otherwise `sourceObservedAt` or `verifiedAt`.
 */
function isStaleForSubscription(event: CanonicalFilingEventPayload, sub: FilingEventSubscription): boolean {
  const subMs = Date.parse(sub.subscribedAt);
  if (!Number.isFinite(subMs)) return false;
  const pubMs = event.data.exchangePublishedAt ? Date.parse(event.data.exchangePublishedAt) : NaN;
  const obsMs = event.data.sourceObservedAt ? Date.parse(event.data.sourceObservedAt) : NaN;
  const refMs = Number.isFinite(pubMs) ? pubMs : (Number.isFinite(obsMs) ? obsMs : Date.parse(event.timestamp));
  return Number.isFinite(refMs) && refMs < subMs;
}

/**
 * Computes opt-in reminder schedule (`delayMinutes = 0 | 5`):
 * - For `delayMinutes === 5`:
 *   - Requires verified `exchangePublishedAt`: `dueAt = exchangePublishedAt + 5m`.
 *   - If event arrives when `now >= dueAt`, marks `isLate = true`, `lateReason = 'arrived_after_due_window'`
 *     so actual times are reported honestly (NEVER fake on-time status).
 *   - If official `exchangePublishedAt` is missing, NEVER claims an exact 5-min-after-BSE reminder:
 *     marks `isLate = true`, `lateReason = 'official_timestamp_unavailable'`, `dueAt = now`.
 */
export function computeReminderSchedule(
  event: CanonicalFilingEventPayload,
  delayMinutes: 0 | 5,
  nowMs: number
): { dueAtIso: string; isLate: boolean; lateReason: string | null } {
  if (delayMinutes === 0) {
    return { dueAtIso: formatEpochAsIstIso(nowMs), isLate: false, lateReason: null };
  }
  const pubIso = event.data.exchangePublishedAt;
  const pubMs = pubIso ? Date.parse(pubIso) : NaN;
  if (!pubIso || !Number.isFinite(pubMs)) {
    return {
      dueAtIso: formatEpochAsIstIso(nowMs),
      isLate: true,
      lateReason: 'official_timestamp_unavailable',
    };
  }
  const dueMs = pubMs + delayMinutes * 60_000;
  if (nowMs >= dueMs) {
    return {
      dueAtIso: formatEpochAsIstIso(nowMs),
      isLate: true,
      lateReason: 'arrived_after_due_window',
    };
  }
  return {
    dueAtIso: formatEpochAsIstIso(dueMs),
    isLate: false,
    lateReason: null,
  };
}

export function createFilingPushDispatcher(options: FilingPushDispatcherOptions = {}) {
  const store = options.store || getFilingPushStore();
  const now = options.now || Date.now;
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const backoffSeconds = options.backoffSeconds ?? DEFAULT_BACKOFF_SECONDS;
  const deliveryWindowMs = options.deliveryWindowMs ?? DEFAULT_DELIVERY_WINDOW_MS;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
  const providers = options.providers || {};
  const timingLogs: DeliveryStageTimingLog[] = [];

  const recordTiming = (entry: DeliveryStageTimingLog) => {
    timingLogs.push(entry);
    if (timingLogs.length > 500) timingLogs.shift();
    options.onTimingLog?.(entry);
  };

  /**
   * Matches active opt-in subscriptions for a single canonical event and enqueues deduplicated
   * outbox rows (`UNIQUE(eventId, uid, channel)`), preserving all matched subscription IDs for auditability.
   *
   * 50-user fanout guarantee:
   * - 1 canonical event upsert
   * - 1 indexed company subscription query (+ optional watchlist subscription query)
   * - 0 extra DB filing reads
   * - 1 batch outbox upsert (<= 1 row per authorized recipient/channel)
   */
  async function publishEvent(event: CanonicalFilingEventPayload): Promise<{
    eventId: string;
    canonicalCreated: boolean;
    matchedUsers: number;
    enqueued: number;
    deduplicated: number;
  }> {
    const nowMs = now();
    const nowIso = formatEpochAsIstIso(nowMs);
    const { created } = await store.upsertCanonicalEvent(event, nowIso);
    const mode = eventModeForEventName(event.name);

    const [companySubs, watchlistSubs] = await Promise.all([
      store.findActiveSubscriptionsForCompany(event.data.scripCode, mode),
      store.findActiveWatchlistSubscriptions(mode),
    ]);

    const matchedSubs: FilingEventSubscription[] = [];
    for (const sub of companySubs) {
      if (!sub.active || isStaleForSubscription(event, sub)) continue;
      matchedSubs.push(sub);
    }

    if (watchlistSubs.length > 0 && options.watchlistResolver) {
      for (const sub of watchlistSubs) {
        if (!sub.active || !sub.watchlistId || isStaleForSubscription(event, sub)) continue;
        const allowed = await options.watchlistResolver.isWatchlistAuthorizedAndContains(
          sub.uid,
          sub.watchlistId,
          event.data.scripCode
        );
        if (allowed) matchedSubs.push(sub);
      }
    }

    if (matchedSubs.length === 0) {
      return { eventId: event.eventId, canonicalCreated: created, matchedUsers: 0, enqueued: 0, deduplicated: 0 };
    }

    // Deduplicate overlapping subscriptions per (uid, channel) WITHOUT losing auditability.
    // If both immediate (0) and delayed (5) overlap for the same recipient+channel, honor the earliest dueAt
    // while recording every matched subscription ID in `matchedSubscriptionIds`.
    const grouped = new Map<
      string,
      {
        uid: string;
        channel: DeliveryChannel;
        subIds: Set<string>;
        delayMinutes: 0 | 5;
        dueAtIso: string;
        isLate: boolean;
        lateReason: string | null;
      }
    >();

    for (const sub of matchedSubs) {
      for (const channel of channelsEnabledOnSub(sub)) {
        const schedule = computeReminderSchedule(event, sub.delayMinutes, nowMs);
        const key = `${sub.uid}:${channel}`;
        const existing = grouped.get(key);
        if (existing) {
          existing.subIds.add(sub.id);
          if (Date.parse(schedule.dueAtIso) < Date.parse(existing.dueAtIso)) {
            existing.delayMinutes = sub.delayMinutes;
            existing.dueAtIso = schedule.dueAtIso;
            existing.isLate = schedule.isLate;
            existing.lateReason = schedule.lateReason;
          }
        } else {
          grouped.set(key, {
            uid: sub.uid,
            channel,
            subIds: new Set([sub.id]),
            delayMinutes: sub.delayMinutes,
            dueAtIso: schedule.dueAtIso,
            isLate: schedule.isLate,
            lateReason: schedule.lateReason,
          });
        }
      }
    }

    const outboxBatch: Omit<FilingDeliveryOutboxItem, 'id' | 'createdAt' | 'updatedAt'>[] = [];
    const expiresAtIso = formatEpochAsIstIso(nowMs + deliveryWindowMs);
    const matchedUids = new Set<string>();

    for (const entry of grouped.values()) {
      if (options.channelAuth) {
        const auth = await options.channelAuth.isChannelAuthorized(entry.uid, entry.channel);
        if (!auth.authorized) continue;
      }
      matchedUids.add(entry.uid);
      outboxBatch.push({
        eventId: event.eventId,
        uid: entry.uid,
        channel: entry.channel,
        idempotencyKey: `${event.eventId}:${entry.uid}:${entry.channel}`,
        matchedSubscriptionIds: [...entry.subIds],
        status: 'matched',
        delayMinutes: entry.delayMinutes,
        dueAt: entry.dueAtIso,
        isLate: entry.isLate,
        lateReason: entry.lateReason,
        attempts: 0,
        nextAttemptAt: entry.dueAtIso,
        expiresAt: expiresAtIso,
        queuedAt: null,
        providerAcceptedAt: null,
        providerRef: null,
        lastError: null,
      });
    }

    const { inserted, deduplicated } = await store.enqueueOutboxBatch(outboxBatch, nowIso);
    return {
      eventId: event.eventId,
      canonicalCreated: created,
      matchedUsers: matchedUids.size,
      enqueued: inserted,
      deduplicated,
    };
  }

  /**
   * Publishes canonical events for a confirmed persisted filing:
   * - Always emits `bse.filing.published` for `all_filings` subscribers (never waits for result proof).
   * - Emits `bse.result.verified` ONLY when `isVerifiedResultFiling(filing)` is true (including
   *   when an ambiguous board outcome later receives a valid `resultDocumentCheck.verdict === 'result'`,
   *   emitting that verified transition once via durable unique key).
   */
  async function publishConfirmedFiling(filing: any): Promise<{
    allFilings?: Awaited<ReturnType<typeof publishEvent>>;
    verifiedResults?: Awaited<ReturnType<typeof publishEvent>>;
  }> {
    const nowMs = now();
    const result: {
      allFilings?: Awaited<ReturnType<typeof publishEvent>>;
      verifiedResults?: Awaited<ReturnType<typeof publishEvent>>;
    } = {};

    const allEvent = buildCanonicalFilingEvent(filing, 'bse.filing.published', {
      nowMs,
      strictExplicitOffset: false,
    });
    if (allEvent) {
      result.allFilings = await publishEvent(allEvent);
    }

    if (isVerifiedResultFiling(filing)) {
      const verifiedEvent = buildCanonicalFilingEvent(filing, 'bse.result.verified', {
        nowMs,
        strictExplicitOffset: false,
      });
      if (verifiedEvent) {
        result.verifiedResults = await publishEvent(verifiedEvent);
      }
    }

    return result;
  }

  async function deliverSingleOutboxItem(item: FilingDeliveryOutboxItem): Promise<void> {
    const nowMs = now();
    const nowIso = formatEpochAsIstIso(nowMs);
    const storedEvent = await store.getCanonicalEvent(item.eventId);
    if (!storedEvent) {
      await store.updateOutboxItem(item.id, { status: 'failed', lastError: 'canonical_event_missing' }, nowIso);
      return;
    }

    // Respect delivery-window expiry (never blast stale retries hours later).
    if (nowMs > Date.parse(item.expiresAt)) {
      await store.updateOutboxItem(item.id, { status: 'failed', lastError: 'delivery_window_expired' }, nowIso);
      recordTiming({
        eventId: item.eventId,
        eventName: storedEvent.eventName,
        scripCode: storedEvent.scripCode,
        filingId: storedEvent.filingId,
        channel: item.channel,
        status: 'failed',
        isLate: item.isLate,
        lateReason: item.lateReason,
        exchangePublishedAt: storedEvent.exchangePublishedAt,
        sourceObservedAt: storedEvent.sourceObservedAt,
        verifiedAt: storedEvent.verifiedAt,
        queuedAt: item.queuedAt || nowIso,
        providerAcceptedAt: null,
      });
      return;
    }

    // Re-verify channel authorization right before sending (handles revoked permissions / opt-out / expired Pro).
    if (options.channelAuth) {
      const auth = await options.channelAuth.isChannelAuthorized(item.uid, item.channel);
      if (!auth.authorized) {
        await store.updateOutboxItem(
          item.id,
          { status: 'failed', lastError: auth.reason || 'permission_revoked' },
          nowIso
        );
        return;
      }
    }

    const provider = providers[item.channel];
    if (!provider) {
      await store.updateOutboxItem(item.id, { status: 'failed', lastError: 'channel_provider_unavailable' }, nowIso);
      return;
    }

    const queuedAt = item.queuedAt || nowIso;
    const nextAttemptNumber = item.attempts + 1;
    let res: ProviderDeliveryResult;
    try {
      res = await provider({
        outbox: item,
        event: storedEvent.payload,
        idempotencyKey: item.idempotencyKey,
      });
    } catch (err: any) {
      res = { outcome: 'transient_error', error: String(err?.message || 'provider_exception').slice(0, 200) };
    }

    const afterMs = now();
    const afterIso = formatEpochAsIstIso(afterMs);

    if (res.outcome === 'accepted') {
      await store.updateOutboxItem(
        item.id,
        {
          status: 'provider_accepted',
          attempts: nextAttemptNumber,
          queuedAt,
          providerAcceptedAt: afterIso,
          providerRef: res.providerRef ? String(res.providerRef).slice(0, 120) : null,
          lastError: null,
        },
        afterIso
      );
      recordTiming({
        eventId: item.eventId,
        eventName: storedEvent.eventName,
        scripCode: storedEvent.scripCode,
        filingId: storedEvent.filingId,
        channel: item.channel,
        status: 'provider_accepted',
        isLate: item.isLate,
        lateReason: item.lateReason,
        exchangePublishedAt: storedEvent.exchangePublishedAt,
        sourceObservedAt: storedEvent.sourceObservedAt,
        verifiedAt: storedEvent.verifiedAt,
        queuedAt,
        providerAcceptedAt: afterIso,
      });
      return;
    }

    if (res.outcome === 'uncertain_timeout') {
      // CRITICAL: Never blindly resend or mark delivered when acceptance is uncertain!
      await store.updateOutboxItem(
        item.id,
        {
          status: 'unknown',
          attempts: nextAttemptNumber,
          queuedAt,
          lastError: res.error ? String(res.error).slice(0, 200) : 'provider_timeout_outcome_unknown',
        },
        afterIso
      );
      recordTiming({
        eventId: item.eventId,
        eventName: storedEvent.eventName,
        scripCode: storedEvent.scripCode,
        filingId: storedEvent.filingId,
        channel: item.channel,
        status: 'unknown',
        isLate: item.isLate,
        lateReason: item.lateReason,
        exchangePublishedAt: storedEvent.exchangePublishedAt,
        sourceObservedAt: storedEvent.sourceObservedAt,
        verifiedAt: storedEvent.verifiedAt,
        queuedAt,
        providerAcceptedAt: null,
      });
      return;
    }

    if (res.outcome === 'permanent_error' || nextAttemptNumber >= maxAttempts) {
      await store.updateOutboxItem(
        item.id,
        {
          status: 'failed',
          attempts: nextAttemptNumber,
          queuedAt,
          lastError: res.error ? String(res.error).slice(0, 200) : res.outcome,
        },
        afterIso
      );
      return;
    }

    // Rate-limited (429) or transient error: schedule retry with capped exponential backoff
    const defaultDelaySec = backoffSeconds[Math.min(nextAttemptNumber - 1, backoffSeconds.length - 1)] || 300;
    const retrySec =
      res.outcome === 'rate_limited' && typeof res.retryAfterSec === 'number' && res.retryAfterSec > 0
        ? Math.min(300, Math.max(1, res.retryAfterSec))
        : defaultDelaySec;
    const nextAttemptIso = formatEpochAsIstIso(afterMs + retrySec * 1000);
    await store.updateOutboxItem(
      item.id,
      {
        status: 'queued',
        attempts: nextAttemptNumber,
        queuedAt,
        nextAttemptAt: nextAttemptIso,
        lastError: res.error ? String(res.error).slice(0, 200) : res.outcome,
      },
      afterIso
    );
  }

  /**
   * Drains due outbox rows in bounded batch size with bounded concurrency (outside ingestion lock).
   */
  async function drainOutboxBatch(limit = batchSize): Promise<{ processed: number }> {
    const nowIso = formatEpochAsIstIso(now());
    const due = await store.claimDueOutboxItems(nowIso, limit);
    if (due.length === 0) return { processed: 0 };

    let idx = 0;
    const workers = Array.from({ length: Math.min(concurrency, due.length) }, async () => {
      while (idx < due.length) {
        const current = due[idx++];
        await deliverSingleOutboxItem(current);
      }
    });
    await Promise.all(workers);
    return { processed: due.length };
  }

  /**
   * Crash-recovery reconciliation using durable `(lastFetchedAt, lastFilingId)` cursor (NOT per-user scans).
   */
  async function reconcileSinceCursor(
    workerName: string,
    fetchConfirmedFilingsSince: (cursor: { lastFetchedAt: number; lastFilingId: string }) => Promise<any[]>
  ): Promise<{ scanned: number; published: number }> {
    const cursor = (await store.getReconcileCursor(workerName)) || {
      workerName,
      lastFetchedAt: 0,
      lastFilingId: '',
      updatedAt: formatEpochAsIstIso(now()),
    };
    const filings = await fetchConfirmedFilingsSince({
      lastFetchedAt: cursor.lastFetchedAt,
      lastFilingId: cursor.lastFilingId,
    });
    if (!filings.length) return { scanned: 0, published: 0 };

    let lastFetchedAt = cursor.lastFetchedAt;
    let lastFilingId = cursor.lastFilingId;
    let published = 0;
    for (const filing of filings) {
      await publishConfirmedFiling(filing);
      published++;
      const fTs = Number(filing.fetched_at || 0);
      const fId = String(filing.id || filing.newsId || '');
      if (fTs > lastFetchedAt || (fTs === lastFetchedAt && fId > lastFilingId)) {
        lastFetchedAt = fTs;
        lastFilingId = fId;
      }
    }
    await store.saveReconcileCursor(workerName, lastFetchedAt, lastFilingId, formatEpochAsIstIso(now()));
    return { scanned: filings.length, published };
  }

  /**
   * Staging-only MCP Events signed webhook prototype.
   * Disabled by default unless MCP_FILING_EVENTS_PUSH_ENABLED=true AND explicit host allowlist is set.
   */
  async function sendStagingMcpWebhook(params: {
    event: CanonicalFilingEventPayload;
    callbackUrl: string;
    subscriptionId: string;
    signingSecret: string;
    env?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
  }): Promise<ProviderDeliveryResult> {
    const env = params.env || process.env;
    if (!isMcpFilingEventsPushEnabled(env)) {
      return { outcome: 'permanent_error', error: 'mcp_events_push_disabled' };
    }
    const allowlist = String(env.MCP_FILING_EVENTS_ALLOWED_HOSTS || '')
      .split(',')
      .map(h => h.trim())
      .filter(Boolean);
    const safeUrl = validateWebhookCallbackUrl(params.callbackUrl, allowlist);
    const { headers, body } = buildSignedWebhookRequest(
      params.event,
      params.signingSecret,
      params.subscriptionId,
      Math.floor(now() / 1000)
    );
    const doFetch = params.fetchImpl || fetch;
    try {
      const res = await doFetch(safeUrl, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(8_000),
      });
      if (res.status >= 200 && res.status < 300) {
        return { outcome: 'accepted', providerRef: `http_${res.status}` };
      }
      if (res.status === 429) {
        const retryAfter = Number(res.headers.get('retry-after') || '0');
        return { outcome: 'rate_limited', retryAfterSec: Number.isFinite(retryAfter) ? retryAfter : undefined, error: 'http_429' };
      }
      if (res.status >= 500) {
        return { outcome: 'transient_error', error: `http_${res.status}` };
      }
      return { outcome: 'permanent_error', error: `http_${res.status}` };
    } catch (err: any) {
      if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
        return { outcome: 'uncertain_timeout', error: 'webhook_timeout_outcome_unknown' };
      }
      return { outcome: 'transient_error', error: 'webhook_network_error' };
    }
  }

  return {
    store,
    publishEvent,
    publishConfirmedFiling,
    drainOutboxBatch,
    reconcileSinceCursor,
    sendStagingMcpWebhook,
    getTimingLogs: () => timingLogs.map(t => ({ ...t })),
    getMetrics: () => store.getMetrics(),
  };
}
