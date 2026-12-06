import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getSupabase, isSupabaseConfigured } from './supabase.js';
import { readLocalJson, writeLocalJson } from './localStore.js';
import type {
  CanonicalFilingEventName,
  CanonicalFilingEventPayload,
} from '../services/filingEventContract.js';

export type FilingSubscriptionMode = 'all_filings' | 'verified_results';
export type FilingSubscriptionScope = 'company' | 'watchlist';
export type DeliveryChannel = 'inbox' | 'telegram' | 'web_push' | 'mcp_webhook';
export type OutboxDeliveryStatus = 'matched' | 'queued' | 'provider_accepted' | 'failed' | 'unknown';

export interface FilingSubscriptionChannels {
  inbox: boolean;
  telegram: boolean;
  webPush: boolean;
}

export interface FilingEventSubscription {
  id: string;
  uid: string;
  eventMode: FilingSubscriptionMode;
  scopeType: FilingSubscriptionScope;
  scripCode: string | null;
  companyName: string | null;
  watchlistId: string | null;
  delayMinutes: 0 | 5;
  channels: FilingSubscriptionChannels;
  active: boolean;
  subscribedAt: string; // ISO 8601
  updatedAt: string;
}

export interface StoredCanonicalFilingEvent {
  eventId: string;
  sourceExchange: 'BSE';
  eventName: CanonicalFilingEventName;
  scripCode: string;
  filingId: string;
  category: string;
  headline: string;
  exchangePublishedAt: string | null;
  exchangePublishedAtRaw: string | null;
  exchangePublishedAtSource: string;
  exchangePublishedAtPrecision: string;
  sourceObservedAt: string | null;
  verifiedAt: string;
  ingestedAt: string | null;
  sourceUrl: string | null;
  payload: CanonicalFilingEventPayload;
  createdAt: string;
}

export interface FilingDeliveryOutboxItem {
  id: string;
  eventId: string;
  uid: string;
  channel: DeliveryChannel;
  idempotencyKey: string;
  matchedSubscriptionIds: string[];
  status: OutboxDeliveryStatus;
  delayMinutes: 0 | 5;
  dueAt: string;
  isLate: boolean;
  lateReason: string | null;
  attempts: number;
  nextAttemptAt: string;
  expiresAt: string;
  queuedAt: string | null;
  providerAcceptedAt: string | null;
  providerRef: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReconcileCursor {
  workerName: string;
  lastFetchedAt: number;
  lastFilingId: string;
  updatedAt: string;
}

export class FilingSubscriptionError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'FilingSubscriptionError';
  }
}

export interface FilingPushStoreMetrics {
  dbReads: number;
  dbWrites: number;
}

export interface FilingPushStore {
  getMetrics(): FilingPushStoreMetrics;
  resetMetrics(): void;

  // Subscriptions (owner-scoped, default opt-in only)
  listSubscriptionsForUser(uid: string): Promise<FilingEventSubscription[]>;
  createSubscription(input: {
    uid: string;
    eventMode: FilingSubscriptionMode;
    scopeType: FilingSubscriptionScope;
    scripCode?: string | null;
    companyName?: string | null;
    watchlistId?: string | null;
    delayMinutes?: 0 | 5;
    channels?: Partial<FilingSubscriptionChannels>;
    subscribedAtIso?: string;
  }): Promise<FilingEventSubscription>;
  setSubscriptionActive(uid: string, id: string, active: boolean): Promise<FilingEventSubscription | null>;
  deleteSubscription(uid: string, id: string): Promise<boolean>;

  // Indexed matching reads (NO per-user full table scans)
  findActiveSubscriptionsForCompany(
    scripCode: string,
    eventMode: FilingSubscriptionMode
  ): Promise<FilingEventSubscription[]>;
  findActiveWatchlistSubscriptions(
    eventMode: FilingSubscriptionMode
  ): Promise<FilingEventSubscription[]>;

  // Canonical event durable dedupe
  upsertCanonicalEvent(event: CanonicalFilingEventPayload, nowIso?: string): Promise<{
    event: StoredCanonicalFilingEvent;
    created: boolean;
  }>;
  getCanonicalEvent(eventId: string): Promise<StoredCanonicalFilingEvent | null>;

  // Durable outbox & receipt management
  enqueueOutboxBatch(items: Omit<FilingDeliveryOutboxItem, 'id' | 'createdAt' | 'updatedAt'>[], nowIso?: string): Promise<{
    inserted: number;
    deduplicated: number;
  }>;
  claimDueOutboxItems(nowIso: string, limit: number): Promise<FilingDeliveryOutboxItem[]>;
  updateOutboxItem(
    id: string,
    patch: Partial<
      Pick<
        FilingDeliveryOutboxItem,
        'status' | 'attempts' | 'nextAttemptAt' | 'queuedAt' | 'providerAcceptedAt' | 'providerRef' | 'lastError' | 'isLate' | 'lateReason'
      >
    >,
    nowIso?: string
  ): Promise<FilingDeliveryOutboxItem | null>;

  // Scoped paginated user event read (REST & MCP)
  listUserDeliveryEvents(
    uid: string,
    options?: { limit?: number; cursor?: string | null }
  ): Promise<{
    items: Array<FilingDeliveryOutboxItem & { event?: StoredCanonicalFilingEvent | null }>;
    nextCursor: string | null;
  }>;

  // Crash recovery reconciliation cursor
  getReconcileCursor(workerName: string): Promise<ReconcileCursor | null>;
  saveReconcileCursor(workerName: string, lastFetchedAt: number, lastFilingId: string, nowIso?: string): Promise<void>;
}

function validateSubscriptionInput(input: {
  uid: string;
  eventMode: FilingSubscriptionMode;
  scopeType: FilingSubscriptionScope;
  scripCode?: string | null;
  watchlistId?: string | null;
  delayMinutes?: number;
  channels?: Partial<FilingSubscriptionChannels>;
}) {
  if (!input.uid || input.uid === 'guest' || input.uid === 'system') {
    throw new FilingSubscriptionError(401, 'Sign in to manage filing alerts.');
  }
  if (input.eventMode !== 'all_filings' && input.eventMode !== 'verified_results') {
    throw new FilingSubscriptionError(400, 'Choose all_filings or verified_results.');
  }
  if (input.scopeType !== 'company' && input.scopeType !== 'watchlist') {
    throw new FilingSubscriptionError(400, 'Scope must be company or watchlist.');
  }
  if (input.scopeType === 'company') {
    const code = String(input.scripCode || '').trim();
    if (!/^\d{6}$/.test(code)) {
      throw new FilingSubscriptionError(400, 'A verified 6-digit BSE scrip code is required.');
    }
  } else {
    const wl = String(input.watchlistId || '').trim();
    if (!wl || wl.length > 100) {
      throw new FilingSubscriptionError(400, 'A valid owned watchlist ID is required.');
    }
  }
  const delay = input.delayMinutes ?? 0;
  if (delay !== 0 && delay !== 5) {
    throw new FilingSubscriptionError(400, 'Reminder delay must be 0 or 5 minutes.');
  }
  const ch = {
    inbox: input.channels?.inbox ?? true,
    telegram: Boolean(input.channels?.telegram),
    webPush: Boolean(input.channels?.webPush),
  };
  if (!ch.inbox && !ch.telegram && !ch.webPush) {
    throw new FilingSubscriptionError(400, 'Select at least one delivery channel.');
  }
  return { delay: delay as 0 | 5, channels: ch };
}

/**
 * File-backed / in-memory store for local dev and deterministic unit/restart tests.
 */
interface LocalStoreState {
  subscriptions: FilingEventSubscription[];
  events: StoredCanonicalFilingEvent[];
  outbox: FilingDeliveryOutboxItem[];
  cursors: Record<string, ReconcileCursor>;
}

export class InMemoryFilingPushStore implements FilingPushStore {
  private state: LocalStoreState = {
    subscriptions: [],
    events: [],
    outbox: [],
    cursors: {},
  };
  private metrics: FilingPushStoreMetrics = { dbReads: 0, dbWrites: 0 };
  private persistPath: string | null;
  private failAllOperations: Error | null = null;

  constructor(options: { persistPath?: string | null; useDefaultLocalStore?: boolean } = {}) {
    this.persistPath = options.persistPath ?? null;
    if (this.persistPath) {
      this.reloadFromDisk();
    } else if (options.useDefaultLocalStore) {
      const loaded = readLocalJson<Partial<LocalStoreState>>('filing_push_store.json', {});
      this.state = {
        subscriptions: Array.isArray(loaded.subscriptions) ? loaded.subscriptions : [],
        events: Array.isArray(loaded.events) ? loaded.events : [],
        outbox: Array.isArray(loaded.outbox) ? loaded.outbox : [],
        cursors: loaded.cursors && typeof loaded.cursors === 'object' ? loaded.cursors : {},
      };
    }
  }

  /** Test helper to simulate DB outage cleanly without mutating global env. */
  setSimulatedOutage(err: Error | null) {
    this.failAllOperations = err;
  }

  private assertAvailable() {
    if (this.failAllOperations) {
      throw new FilingSubscriptionError(503, this.failAllOperations.message || 'Filing alert store unavailable');
    }
  }

  reloadFromDisk() {
    if (!this.persistPath) return;
    try {
      if (fs.existsSync(this.persistPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.persistPath, 'utf8'));
        this.state = {
          subscriptions: Array.isArray(parsed.subscriptions) ? parsed.subscriptions : [],
          events: Array.isArray(parsed.events) ? parsed.events : [],
          outbox: Array.isArray(parsed.outbox) ? parsed.outbox : [],
          cursors: parsed.cursors && typeof parsed.cursors === 'object' ? parsed.cursors : {},
        };
      }
    } catch {
      // Keep clean state if file unreadable
    }
  }

  private flush() {
    if (this.persistPath) {
      fs.mkdirSync(path.dirname(this.persistPath), { recursive: true });
      fs.writeFileSync(this.persistPath, JSON.stringify(this.state), 'utf8');
    } else {
      try {
        writeLocalJson('filing_push_store.json', this.state);
      } catch {
        // Ignore in ephemeral test dirs
      }
    }
  }

  getMetrics(): FilingPushStoreMetrics {
    return { ...this.metrics };
  }

  resetMetrics(): void {
    this.metrics.dbReads = 0;
    this.metrics.dbWrites = 0;
  }

  async listSubscriptionsForUser(uid: string): Promise<FilingEventSubscription[]> {
    this.assertAvailable();
    this.metrics.dbReads++;
    return this.state.subscriptions
      .filter(s => s.uid === uid)
      .sort((a, b) => b.subscribedAt.localeCompare(a.subscribedAt))
      .map(s => structuredClone(s));
  }

  async createSubscription(input: {
    uid: string;
    eventMode: FilingSubscriptionMode;
    scopeType: FilingSubscriptionScope;
    scripCode?: string | null;
    companyName?: string | null;
    watchlistId?: string | null;
    delayMinutes?: 0 | 5;
    channels?: Partial<FilingSubscriptionChannels>;
    subscribedAtIso?: string;
  }): Promise<FilingEventSubscription> {
    this.assertAvailable();
    const { delay, channels } = validateSubscriptionInput(input);
    const nowIso = input.subscribedAtIso || new Date().toISOString();
    const scripCode = input.scopeType === 'company' ? String(input.scripCode).trim() : null;
    const watchlistId = input.scopeType === 'watchlist' ? String(input.watchlistId).trim() : null;

    // Reuse existing identical subscription (idempotent opt-in)
    const existing = this.state.subscriptions.find(
      s =>
        s.uid === input.uid &&
        s.eventMode === input.eventMode &&
        s.scopeType === input.scopeType &&
        s.scripCode === scripCode &&
        s.watchlistId === watchlistId &&
        s.delayMinutes === delay
    );
    this.metrics.dbWrites++;
    if (existing) {
      existing.active = true;
      existing.channels = channels;
      existing.companyName = input.companyName ?? existing.companyName;
      existing.subscribedAt = nowIso; // Reset cutoff so re-opt-in never replays stale archive
      existing.updatedAt = nowIso;
      this.flush();
      return structuredClone(existing);
    }

    const created: FilingEventSubscription = {
      id: `fsub_${randomUUID()}`,
      uid: input.uid,
      eventMode: input.eventMode,
      scopeType: input.scopeType,
      scripCode,
      companyName: input.companyName ? String(input.companyName).slice(0, 140) : null,
      watchlistId,
      delayMinutes: delay,
      channels,
      active: true,
      subscribedAt: nowIso,
      updatedAt: nowIso,
    };
    this.state.subscriptions.push(created);
    this.flush();
    return structuredClone(created);
  }

  async setSubscriptionActive(uid: string, id: string, active: boolean): Promise<FilingEventSubscription | null> {
    this.assertAvailable();
    this.metrics.dbWrites++;
    const sub = this.state.subscriptions.find(s => s.id === id && s.uid === uid);
    if (!sub) return null;
    sub.active = Boolean(active);
    const nowIso = new Date().toISOString();
    if (active) sub.subscribedAt = nowIso;
    sub.updatedAt = nowIso;
    this.flush();
    return structuredClone(sub);
  }

  async deleteSubscription(uid: string, id: string): Promise<boolean> {
    this.assertAvailable();
    this.metrics.dbWrites++;
    const before = this.state.subscriptions.length;
    this.state.subscriptions = this.state.subscriptions.filter(s => !(s.id === id && s.uid === uid));
    const removed = this.state.subscriptions.length < before;
    if (removed) this.flush();
    return removed;
  }

  async findActiveSubscriptionsForCompany(
    scripCode: string,
    eventMode: FilingSubscriptionMode
  ): Promise<FilingEventSubscription[]> {
    this.assertAvailable();
    this.metrics.dbReads++;
    return this.state.subscriptions
      .filter(s => s.active && s.scopeType === 'company' && s.scripCode === scripCode && s.eventMode === eventMode)
      .map(s => structuredClone(s));
  }

  async findActiveWatchlistSubscriptions(
    eventMode: FilingSubscriptionMode
  ): Promise<FilingEventSubscription[]> {
    this.assertAvailable();
    this.metrics.dbReads++;
    return this.state.subscriptions
      .filter(s => s.active && s.scopeType === 'watchlist' && s.eventMode === eventMode)
      .map(s => structuredClone(s));
  }

  async upsertCanonicalEvent(
    event: CanonicalFilingEventPayload,
    nowIso: string = new Date().toISOString()
  ): Promise<{ event: StoredCanonicalFilingEvent; created: boolean }> {
    this.assertAvailable();
    this.metrics.dbWrites++;
    const existing = this.state.events.find(
      e =>
        e.eventId === event.eventId ||
        (e.sourceExchange === 'BSE' &&
          e.eventName === event.name &&
          e.scripCode === event.data.scripCode &&
          e.filingId === event.data.filingId)
    );
    if (existing) {
      return { event: structuredClone(existing), created: false };
    }
    const stored: StoredCanonicalFilingEvent = {
      eventId: event.eventId,
      sourceExchange: 'BSE',
      eventName: event.name,
      scripCode: event.data.scripCode,
      filingId: event.data.filingId,
      category: event.data.category,
      headline: event.data.headline,
      exchangePublishedAt: event.data.exchangePublishedAt,
      exchangePublishedAtRaw: event.data.exchangePublishedAtRaw,
      exchangePublishedAtSource: event.data.exchangePublishedAtSource,
      exchangePublishedAtPrecision: event.data.exchangePublishedAtPrecision,
      sourceObservedAt: event.data.sourceObservedAt,
      verifiedAt: event.timestamp,
      ingestedAt: event.data.ingestedAt,
      sourceUrl: event.data.sourceUrl,
      payload: structuredClone(event),
      createdAt: nowIso,
    };
    this.state.events.push(stored);
    this.flush();
    return { event: structuredClone(stored), created: true };
  }

  async getCanonicalEvent(eventId: string): Promise<StoredCanonicalFilingEvent | null> {
    this.assertAvailable();
    this.metrics.dbReads++;
    const found = this.state.events.find(e => e.eventId === eventId);
    return found ? structuredClone(found) : null;
  }

  async enqueueOutboxBatch(
    items: Omit<FilingDeliveryOutboxItem, 'id' | 'createdAt' | 'updatedAt'>[],
    nowIso: string = new Date().toISOString()
  ): Promise<{ inserted: number; deduplicated: number }> {
    this.assertAvailable();
    if (!items.length) return { inserted: 0, deduplicated: 0 };
    this.metrics.dbWrites++;
    let inserted = 0;
    let deduplicated = 0;
    for (const item of items) {
      const existing = this.state.outbox.find(
        o =>
          o.idempotencyKey === item.idempotencyKey ||
          (o.eventId === item.eventId && o.uid === item.uid && o.channel === item.channel)
      );
      if (existing) {
        // Merge matched subscription IDs for full auditability without duplicating delivery!
        const mergedIds = new Set([...existing.matchedSubscriptionIds, ...item.matchedSubscriptionIds]);
        existing.matchedSubscriptionIds = [...mergedIds];
        existing.updatedAt = nowIso;
        deduplicated++;
        continue;
      }
      this.state.outbox.push({
        ...structuredClone(item),
        id: `fout_${randomUUID()}`,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      inserted++;
    }
    this.flush();
    return { inserted, deduplicated };
  }

  async claimDueOutboxItems(nowIso: string, limit: number): Promise<FilingDeliveryOutboxItem[]> {
    this.assertAvailable();
    this.metrics.dbReads++;
    const nowMs = Date.parse(nowIso);
    const due = this.state.outbox
      .filter(
        o =>
          (o.status === 'matched' || o.status === 'queued') &&
          Date.parse(o.dueAt) <= nowMs &&
          Date.parse(o.nextAttemptAt) <= nowMs
      )
      .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt) || a.id.localeCompare(b.id))
      .slice(0, Math.max(1, limit));

    if (due.length > 0) {
      this.metrics.dbWrites++;
      for (const item of due) {
        if (item.status === 'matched') {
          item.status = 'queued';
          item.queuedAt = item.queuedAt || nowIso;
          item.updatedAt = nowIso;
        }
      }
      this.flush();
    }
    return due.map(o => structuredClone(o));
  }

  async updateOutboxItem(
    id: string,
    patch: Partial<
      Pick<
        FilingDeliveryOutboxItem,
        'status' | 'attempts' | 'nextAttemptAt' | 'queuedAt' | 'providerAcceptedAt' | 'providerRef' | 'lastError' | 'isLate' | 'lateReason'
      >
    >,
    nowIso: string = new Date().toISOString()
  ): Promise<FilingDeliveryOutboxItem | null> {
    this.assertAvailable();
    this.metrics.dbWrites++;
    const item = this.state.outbox.find(o => o.id === id);
    if (!item) return null;
    Object.assign(item, patch, { updatedAt: nowIso });
    this.flush();
    return structuredClone(item);
  }

  async listUserDeliveryEvents(
    uid: string,
    options: { limit?: number; cursor?: string | null } = {}
  ): Promise<{
    items: Array<FilingDeliveryOutboxItem & { event?: StoredCanonicalFilingEvent | null }>;
    nextCursor: string | null;
  }> {
    this.assertAvailable();
    this.metrics.dbReads++;
    const limit = Math.max(1, Math.min(25, Math.floor(options.limit ?? 15)));
    const all = this.state.outbox
      .filter(o => o.uid === uid)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id));

    let startIdx = 0;
    if (options.cursor) {
      const idx = all.findIndex(o => o.id === options.cursor);
      startIdx = idx >= 0 ? idx + 1 : 0;
    }
    const page = all.slice(startIdx, startIdx + limit);
    const hasMore = startIdx + page.length < all.length;
    const eventsById = new Map(this.state.events.map(e => [e.eventId, e]));
    return {
      items: page.map(o => ({
        ...structuredClone(o),
        event: eventsById.has(o.eventId) ? structuredClone(eventsById.get(o.eventId)!) : null,
      })),
      nextCursor: hasMore && page.length ? page[page.length - 1].id : null,
    };
  }

  async getReconcileCursor(workerName: string): Promise<ReconcileCursor | null> {
    this.assertAvailable();
    this.metrics.dbReads++;
    return this.state.cursors[workerName] ? structuredClone(this.state.cursors[workerName]) : null;
  }

  async saveReconcileCursor(
    workerName: string,
    lastFetchedAt: number,
    lastFilingId: string,
    nowIso: string = new Date().toISOString()
  ): Promise<void> {
    this.assertAvailable();
    this.metrics.dbWrites++;
    this.state.cursors[workerName] = { workerName, lastFetchedAt, lastFilingId, updatedAt: nowIso };
    this.flush();
  }
}

/**
 * Supabase Postgres durable implementation for production.
 * Fails closed (503) on storage outage — never silently reports local success.
 */
class SupabaseFilingPushStore implements FilingPushStore {
  private metrics: FilingPushStoreMetrics = { dbReads: 0, dbWrites: 0 };

  getMetrics(): FilingPushStoreMetrics {
    return { ...this.metrics };
  }

  resetMetrics(): void {
    this.metrics.dbReads = 0;
    this.metrics.dbWrites = 0;
  }

  private async run<T>(op: () => PromiseLike<{ data: T; error: any }>): Promise<T> {
    if (!isSupabaseConfigured()) {
      throw new FilingSubscriptionError(503, 'Filing alert storage is unavailable. Retry safely.');
    }
    try {
      const { data, error } = await op();
      if (error) throw error;
      return data;
    } catch (err: any) {
      if (err instanceof FilingSubscriptionError) throw err;
      throw new FilingSubscriptionError(503, 'Filing alert storage is temporarily unavailable. Retry safely.');
    }
  }

  private mapSub(r: any): FilingEventSubscription {
    return {
      id: String(r.id),
      uid: String(r.uid),
      eventMode: r.event_mode,
      scopeType: r.scope_type,
      scripCode: r.scrip_code || null,
      companyName: r.company_name || null,
      watchlistId: r.watchlist_id || null,
      delayMinutes: r.delay_minutes === 5 ? 5 : 0,
      channels: {
        inbox: r.channels?.inbox !== false,
        telegram: Boolean(r.channels?.telegram),
        webPush: Boolean(r.channels?.webPush),
      },
      active: Boolean(r.active),
      subscribedAt: String(r.subscribed_at),
      updatedAt: String(r.updated_at),
    };
  }

  private mapEvent(r: any): StoredCanonicalFilingEvent {
    return {
      eventId: String(r.event_id),
      sourceExchange: 'BSE',
      eventName: r.event_name,
      scripCode: String(r.scrip_code),
      filingId: String(r.filing_id),
      category: String(r.category || 'OTHER'),
      headline: String(r.headline || ''),
      exchangePublishedAt: r.exchange_published_at || null,
      exchangePublishedAtRaw: r.exchange_published_at_raw || null,
      exchangePublishedAtSource: r.exchange_published_at_source || 'unknown',
      exchangePublishedAtPrecision: r.exchange_published_at_precision || 'unknown',
      sourceObservedAt: r.source_observed_at || null,
      verifiedAt: String(r.verified_at),
      ingestedAt: r.ingested_at || null,
      sourceUrl: r.source_url || null,
      payload: r.payload || {},
      createdAt: String(r.created_at),
    };
  }

  private mapOutbox(r: any): FilingDeliveryOutboxItem {
    return {
      id: String(r.id),
      eventId: String(r.event_id),
      uid: String(r.uid),
      channel: r.channel,
      idempotencyKey: String(r.idempotency_key),
      matchedSubscriptionIds: Array.isArray(r.matched_subscription_ids) ? r.matched_subscription_ids : [],
      status: r.status,
      delayMinutes: r.delay_minutes === 5 ? 5 : 0,
      dueAt: String(r.due_at),
      isLate: Boolean(r.is_late),
      lateReason: r.late_reason || null,
      attempts: Number(r.attempts || 0),
      nextAttemptAt: String(r.next_attempt_at),
      expiresAt: String(r.expires_at),
      queuedAt: r.queued_at || null,
      providerAcceptedAt: r.provider_accepted_at || null,
      providerRef: r.provider_ref || null,
      lastError: r.last_error || null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  async listSubscriptionsForUser(uid: string): Promise<FilingEventSubscription[]> {
    this.metrics.dbReads++;
    const rows = await this.run<any[]>(() =>
      getSupabase()
        .from('filing_event_subscriptions')
        .select('id,uid,event_mode,scope_type,scrip_code,company_name,watchlist_id,delay_minutes,channels,active,subscribed_at,updated_at')
        .eq('uid', uid)
        .order('subscribed_at', { ascending: false })
        .limit(100)
        .abortSignal(AbortSignal.timeout(10_000))
    );
    return (rows || []).map(r => this.mapSub(r));
  }

  async createSubscription(input: {
    uid: string;
    eventMode: FilingSubscriptionMode;
    scopeType: FilingSubscriptionScope;
    scripCode?: string | null;
    companyName?: string | null;
    watchlistId?: string | null;
    delayMinutes?: 0 | 5;
    channels?: Partial<FilingSubscriptionChannels>;
    subscribedAtIso?: string;
  }): Promise<FilingEventSubscription> {
    const { delay, channels } = validateSubscriptionInput(input);
    const nowIso = input.subscribedAtIso || new Date().toISOString();
    const scripCode = input.scopeType === 'company' ? String(input.scripCode).trim() : null;
    const watchlistId = input.scopeType === 'watchlist' ? String(input.watchlistId).trim() : null;
    const id = `fsub_${randomUUID()}`;

    this.metrics.dbWrites++;
    const row = await this.run<any>(() =>
      getSupabase()
        .from('filing_event_subscriptions')
        .insert({
          id,
          uid: input.uid,
          event_mode: input.eventMode,
          scope_type: input.scopeType,
          scrip_code: scripCode,
          company_name: input.companyName ? String(input.companyName).slice(0, 140) : null,
          watchlist_id: watchlistId,
          delay_minutes: delay,
          channels,
          active: true,
          subscribed_at: nowIso,
          updated_at: nowIso,
        })
        .select('id,uid,event_mode,scope_type,scrip_code,company_name,watchlist_id,delay_minutes,channels,active,subscribed_at,updated_at')
        .abortSignal(AbortSignal.timeout(10_000))
        .single()
    );
    return this.mapSub(row);
  }

  async setSubscriptionActive(uid: string, id: string, active: boolean): Promise<FilingEventSubscription | null> {
    this.metrics.dbWrites++;
    const nowIso = new Date().toISOString();
    const patch: Record<string, any> = { active: Boolean(active), updated_at: nowIso };
    if (active) patch.subscribed_at = nowIso;
    const rows = await this.run<any[]>(() =>
      getSupabase()
        .from('filing_event_subscriptions')
        .update(patch)
        .eq('id', id)
        .eq('uid', uid)
        .select('id,uid,event_mode,scope_type,scrip_code,company_name,watchlist_id,delay_minutes,channels,active,subscribed_at,updated_at')
        .abortSignal(AbortSignal.timeout(10_000))
    );
    return rows?.[0] ? this.mapSub(rows[0]) : null;
  }

  async deleteSubscription(uid: string, id: string): Promise<boolean> {
    this.metrics.dbWrites++;
    const rows = await this.run<any[]>(() =>
      getSupabase()
        .from('filing_event_subscriptions')
        .delete()
        .eq('id', id)
        .eq('uid', uid)
        .select('id')
        .abortSignal(AbortSignal.timeout(10_000))
    );
    return Boolean(rows && rows.length > 0);
  }

  async findActiveSubscriptionsForCompany(
    scripCode: string,
    eventMode: FilingSubscriptionMode
  ): Promise<FilingEventSubscription[]> {
    this.metrics.dbReads++;
    const rows = await this.run<any[]>(() =>
      getSupabase()
        .from('filing_event_subscriptions')
        .select('id,uid,event_mode,scope_type,scrip_code,company_name,watchlist_id,delay_minutes,channels,active,subscribed_at,updated_at')
        .eq('active', true)
        .eq('scope_type', 'company')
        .eq('scrip_code', scripCode)
        .eq('event_mode', eventMode)
        .limit(1000)
        .abortSignal(AbortSignal.timeout(10_000))
    );
    return (rows || []).map(r => this.mapSub(r));
  }

  async findActiveWatchlistSubscriptions(
    eventMode: FilingSubscriptionMode
  ): Promise<FilingEventSubscription[]> {
    this.metrics.dbReads++;
    const rows = await this.run<any[]>(() =>
      getSupabase()
        .from('filing_event_subscriptions')
        .select('id,uid,event_mode,scope_type,scrip_code,company_name,watchlist_id,delay_minutes,channels,active,subscribed_at,updated_at')
        .eq('active', true)
        .eq('scope_type', 'watchlist')
        .eq('event_mode', eventMode)
        .limit(1000)
        .abortSignal(AbortSignal.timeout(10_000))
    );
    return (rows || []).map(r => this.mapSub(r));
  }

  async upsertCanonicalEvent(
    event: CanonicalFilingEventPayload,
    nowIso: string = new Date().toISOString()
  ): Promise<{ event: StoredCanonicalFilingEvent; created: boolean }> {
    this.metrics.dbWrites++;
    const row = {
      event_id: event.eventId,
      source_exchange: 'BSE',
      event_name: event.name,
      scrip_code: event.data.scripCode,
      filing_id: event.data.filingId,
      category: event.data.category,
      headline: event.data.headline,
      exchange_published_at: event.data.exchangePublishedAt,
      exchange_published_at_raw: event.data.exchangePublishedAtRaw,
      exchange_published_at_source: event.data.exchangePublishedAtSource,
      exchange_published_at_precision: event.data.exchangePublishedAtPrecision,
      source_observed_at: event.data.sourceObservedAt,
      verified_at: event.timestamp,
      ingested_at: event.data.ingestedAt,
      source_url: event.data.sourceUrl,
      payload: event,
      created_at: nowIso,
    };
    const inserted = await this.run<any[]>(() =>
      getSupabase()
        .from('filing_canonical_events')
        .upsert(row, { onConflict: 'event_id', ignoreDuplicates: true })
        .select('event_id,source_exchange,event_name,scrip_code,filing_id,category,headline,exchange_published_at,exchange_published_at_raw,exchange_published_at_source,exchange_published_at_precision,source_observed_at,verified_at,ingested_at,source_url,payload,created_at')
        .abortSignal(AbortSignal.timeout(10_000))
    );
    if (inserted && inserted.length > 0) {
      return { event: this.mapEvent(inserted[0]), created: true };
    }
    const existing = await this.getCanonicalEvent(event.eventId);
    if (!existing) throw new FilingSubscriptionError(503, 'Canonical event could not be confirmed.');
    return { event: existing, created: false };
  }

  async getCanonicalEvent(eventId: string): Promise<StoredCanonicalFilingEvent | null> {
    this.metrics.dbReads++;
    const row = await this.run<any>(() =>
      getSupabase()
        .from('filing_canonical_events')
        .select('event_id,source_exchange,event_name,scrip_code,filing_id,category,headline,exchange_published_at,exchange_published_at_raw,exchange_published_at_source,exchange_published_at_precision,source_observed_at,verified_at,ingested_at,source_url,payload,created_at')
        .eq('event_id', eventId)
        .abortSignal(AbortSignal.timeout(10_000))
        .maybeSingle()
    );
    return row ? this.mapEvent(row) : null;
  }

  async enqueueOutboxBatch(
    items: Omit<FilingDeliveryOutboxItem, 'id' | 'createdAt' | 'updatedAt'>[],
    nowIso: string = new Date().toISOString()
  ): Promise<{ inserted: number; deduplicated: number }> {
    if (!items.length) return { inserted: 0, deduplicated: 0 };
    this.metrics.dbWrites++;
    const rows = items.map(item => ({
      id: `fout_${randomUUID()}`,
      event_id: item.eventId,
      uid: item.uid,
      channel: item.channel,
      idempotency_key: item.idempotencyKey,
      matched_subscription_ids: item.matchedSubscriptionIds,
      status: item.status,
      delay_minutes: item.delayMinutes,
      due_at: item.dueAt,
      is_late: item.isLate,
      late_reason: item.lateReason,
      attempts: item.attempts,
      next_attempt_at: item.nextAttemptAt,
      expires_at: item.expiresAt,
      queued_at: item.queuedAt,
      provider_accepted_at: item.providerAcceptedAt,
      provider_ref: item.providerRef,
      last_error: item.lastError,
      created_at: nowIso,
      updated_at: nowIso,
    }));
    const data = await this.run<any[]>(() =>
      getSupabase()
        .from('filing_delivery_outbox')
        .upsert(rows, { onConflict: 'event_id,uid,channel', ignoreDuplicates: true })
        .select('id')
        .abortSignal(AbortSignal.timeout(10_000))
    );
    const inserted = Array.isArray(data) ? data.length : 0;
    return { inserted, deduplicated: items.length - inserted };
  }

  async claimDueOutboxItems(nowIso: string, limit: number): Promise<FilingDeliveryOutboxItem[]> {
    this.metrics.dbReads++;
    const rows = await this.run<any[]>(() =>
      getSupabase()
        .from('filing_delivery_outbox')
        .select('id,event_id,uid,channel,idempotency_key,matched_subscription_ids,status,delay_minutes,due_at,is_late,late_reason,attempts,next_attempt_at,expires_at,queued_at,provider_accepted_at,provider_ref,last_error,created_at,updated_at')
        .in('status', ['matched', 'queued'])
        .lte('due_at', nowIso)
        .lte('next_attempt_at', nowIso)
        .order('due_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(Math.max(1, limit))
        .abortSignal(AbortSignal.timeout(10_000))
    );
    return (rows || []).map(r => this.mapOutbox(r));
  }

  async updateOutboxItem(
    id: string,
    patch: Partial<
      Pick<
        FilingDeliveryOutboxItem,
        'status' | 'attempts' | 'nextAttemptAt' | 'queuedAt' | 'providerAcceptedAt' | 'providerRef' | 'lastError' | 'isLate' | 'lateReason'
      >
    >,
    nowIso: string = new Date().toISOString()
  ): Promise<FilingDeliveryOutboxItem | null> {
    this.metrics.dbWrites++;
    const dbPatch: Record<string, any> = { updated_at: nowIso };
    if (patch.status !== undefined) dbPatch.status = patch.status;
    if (patch.attempts !== undefined) dbPatch.attempts = patch.attempts;
    if (patch.nextAttemptAt !== undefined) dbPatch.next_attempt_at = patch.nextAttemptAt;
    if (patch.queuedAt !== undefined) dbPatch.queued_at = patch.queuedAt;
    if (patch.providerAcceptedAt !== undefined) dbPatch.provider_accepted_at = patch.providerAcceptedAt;
    if (patch.providerRef !== undefined) dbPatch.provider_ref = patch.providerRef;
    if (patch.lastError !== undefined) dbPatch.last_error = patch.lastError;
    if (patch.isLate !== undefined) dbPatch.is_late = patch.isLate;
    if (patch.lateReason !== undefined) dbPatch.late_reason = patch.lateReason;

    const rows = await this.run<any[]>(() =>
      getSupabase()
        .from('filing_delivery_outbox')
        .update(dbPatch)
        .eq('id', id)
        .select('id,event_id,uid,channel,idempotency_key,matched_subscription_ids,status,delay_minutes,due_at,is_late,late_reason,attempts,next_attempt_at,expires_at,queued_at,provider_accepted_at,provider_ref,last_error,created_at,updated_at')
        .abortSignal(AbortSignal.timeout(10_000))
    );
    return rows?.[0] ? this.mapOutbox(rows[0]) : null;
  }

  async listUserDeliveryEvents(
    uid: string,
    options: { limit?: number; cursor?: string | null } = {}
  ): Promise<{
    items: Array<FilingDeliveryOutboxItem & { event?: StoredCanonicalFilingEvent | null }>;
    nextCursor: string | null;
  }> {
    this.metrics.dbReads++;
    const limit = Math.max(1, Math.min(25, Math.floor(options.limit ?? 15)));
    let q = getSupabase()
      .from('filing_delivery_outbox')
      .select('id,event_id,uid,channel,idempotency_key,matched_subscription_ids,status,delay_minutes,due_at,is_late,late_reason,attempts,next_attempt_at,expires_at,queued_at,provider_accepted_at,provider_ref,last_error,created_at,updated_at')
      .eq('uid', uid)
      .order('created_at', { ascending: false })
      .order('id', { ascending: true })
      .limit(limit + 1);
    if (options.cursor) q = q.lt('created_at', options.cursor);

    const rows = await this.run<any[]>(() => q.abortSignal(AbortSignal.timeout(10_000)));
    const hasMore = (rows || []).length > limit;
    const slice = (rows || []).slice(0, limit).map(r => this.mapOutbox(r));

    const eventIds = [...new Set(slice.map(o => o.eventId))];
    const eventsById = new Map<string, StoredCanonicalFilingEvent>();
    if (eventIds.length > 0) {
      this.metrics.dbReads++;
      const evRows = await this.run<any[]>(() =>
        getSupabase()
          .from('filing_canonical_events')
          .select('event_id,source_exchange,event_name,scrip_code,filing_id,category,headline,exchange_published_at,exchange_published_at_raw,exchange_published_at_source,exchange_published_at_precision,source_observed_at,verified_at,ingested_at,source_url,payload,created_at')
          .in('event_id', eventIds)
          .abortSignal(AbortSignal.timeout(10_000))
      );
      for (const e of evRows || []) eventsById.set(String(e.event_id), this.mapEvent(e));
    }

    return {
      items: slice.map(o => ({ ...o, event: eventsById.get(o.eventId) || null })),
      nextCursor: hasMore && slice.length ? slice[slice.length - 1].createdAt : null,
    };
  }

  async getReconcileCursor(workerName: string): Promise<ReconcileCursor | null> {
    this.metrics.dbReads++;
    const row = await this.run<any>(() =>
      getSupabase()
        .from('filing_event_reconcile_cursor')
        .select('worker_name,last_fetched_at,last_filing_id,updated_at')
        .eq('worker_name', workerName)
        .abortSignal(AbortSignal.timeout(10_000))
        .maybeSingle()
    );
    if (!row) return null;
    return {
      workerName: String(row.worker_name),
      lastFetchedAt: Number(row.last_fetched_at || 0),
      lastFilingId: String(row.last_filing_id || ''),
      updatedAt: String(row.updated_at),
    };
  }

  async saveReconcileCursor(
    workerName: string,
    lastFetchedAt: number,
    lastFilingId: string,
    nowIso: string = new Date().toISOString()
  ): Promise<void> {
    this.metrics.dbWrites++;
    await this.run(() =>
      getSupabase()
        .from('filing_event_reconcile_cursor')
        .upsert(
          {
            worker_name: workerName,
            last_fetched_at: lastFetchedAt,
            last_filing_id: lastFilingId,
            updated_at: nowIso,
          },
          { onConflict: 'worker_name' }
        )
        .abortSignal(AbortSignal.timeout(10_000))
    );
  }
}

const localStoreSingleton = new InMemoryFilingPushStore({ useDefaultLocalStore: true });
const supabaseStoreSingleton = new SupabaseFilingPushStore();

export function getFilingPushStore(): FilingPushStore {
  return isSupabaseConfigured() || process.env.NODE_ENV === 'production'
    ? supabaseStoreSingleton
    : localStoreSingleton;
}
