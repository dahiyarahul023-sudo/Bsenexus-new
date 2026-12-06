import { onConfirmedAnnouncementWrites } from '../database/announcementDao.js';
import { getFilingPushStore } from '../database/filingSubscriptionsDao.js';
import { addNotificationOnce } from '../database/notificationDao.js';
import { getSettings } from '../database/settingsDao.js';
import { requireVerifiedTelegramTarget } from '../database/telegramLinksDao.js';
import { getAllWatchlists } from '../database/watchlistDao.js';
import { getAccessProfile } from './subscriptionAccess.js';
import { sendToTelegram } from './telegram.js';
import { escapeHTML } from '../utils/helpers.js';
import { resolveStockDetailsSync } from '../utils/stockResolver.js';
import {
  createFilingPushDispatcher,
  type DeliveryProviderContext,
  type ProviderDeliveryResult,
} from './filingPushDispatcher.js';
import { formatOfficialFilingTime } from '../../src/shared/filingTimestampContract.js';
import { companyCandidates } from '../ai/market.js';

function isActiveProProfile(profile: any): boolean {
  if (!profile) return false;
  return profile.tier === 'admin' || Number(profile.proExpiresAt || 0) > Date.now();
}

function buildOfficialTimeLine(ctx: DeliveryProviderContext): string {
  const formatted = formatOfficialFilingTime({
    exchange: 'BSE',
    exchangePublishedAt: ctx.event.data.exchangePublishedAt,
    exchangePublishedAtPrecision: ctx.event.data.exchangePublishedAtPrecision,
  });
  return formatted.isAvailable ? formatted.fullWithLabel : formatted.displayText;
}

function buildLateNotice(ctx: DeliveryProviderContext): string | null {
  if (!ctx.outbox.isLate) return null;
  if (ctx.outbox.lateReason === 'official_timestamp_unavailable') {
    return 'Late reminder: Official BSE publication time was unavailable; sent on observation.';
  }
  return `Late +${ctx.outbox.delayMinutes}m reminder: Arrived after the 5-minute window from BSE publication.`;
}

function createRuntimeDispatcher() {
  return createFilingPushDispatcher({
    store: getFilingPushStore(),
    watchlistResolver: {
      async isWatchlistAuthorizedAndContains(uid: string, watchlistId: string, scripCode: string): Promise<boolean> {
        const lists = await getAllWatchlists(uid, { noCreate: true }).catch(() => []);
        const list = (Array.isArray(lists) ? lists : []).find(
          (l: any) => String(l.id) === watchlistId && l.is_active !== 0 && l.is_active !== false
        );
        if (!list) return false;
        const items = Array.isArray(list.items) ? list.items : [];
        for (const raw of items) {
          const code = typeof raw === 'object' && raw?.scripCode ? String(raw.scripCode).trim() : '';
          if (code && code === scripCode) return true;
          const sym = typeof raw === 'string' ? raw.trim() : String(raw?.symbol || '').trim();
          if (sym) {
            const exact = companyCandidates(sym);
            if (exact.length === 1 && exact[0].scripCode === scripCode) return true;
            const resolved = resolveStockDetailsSync(sym);
            if (resolved?.scripCode === scripCode) return true;
          }
        }
        return false;
      },
    },
    channelAuth: {
      async isChannelAuthorized(uid, channel) {
        const profile = await getAccessProfile(uid, { durable: true }).catch(() => null);
        if (!profile) return { authorized: false, reason: 'account_missing' };

        if (channel === 'inbox') {
          if ((profile.notificationPreferences as any)?.muteInAppNotifications === true) {
            return { authorized: false, reason: 'inbox_muted' };
          }
          return { authorized: true };
        }

        if (channel === 'telegram') {
          if (!isActiveProProfile(profile)) {
            return { authorized: false, reason: 'pro_required_for_telegram' };
          }
          if ((profile.notificationPreferences as any)?.telegramAlertsEnabled === false) {
            return { authorized: false, reason: 'telegram_alerts_disabled' };
          }
          if (!profile.telegramChatId) {
            return { authorized: false, reason: 'telegram_not_linked' };
          }
          try {
            const settings = await getSettings();
            await requireVerifiedTelegramTarget(
              uid,
              profile.telegramChatId,
              settings.chatId || process.env.TELEGRAM_CHAT_ID
            );
            return { authorized: true };
          } catch {
            return { authorized: false, reason: 'telegram_target_unverified' };
          }
        }

        // OneSignal integration in this repo currently sends to broadcast segments only;
        // never route private per-user filing subscriptions to a broadcast web push channel.
        if (channel === 'web_push') {
          return { authorized: false, reason: 'per_user_web_push_not_configured' };
        }

        return { authorized: false, reason: 'unsupported_channel' };
      },
    },
    providers: {
      async inbox(ctx): Promise<ProviderDeliveryResult> {
        const isResult = ctx.event.name === 'bse.result.verified';
        const timeLine = buildOfficialTimeLine(ctx);
        const lateNote = buildLateNotice(ctx);
        const companyLabel = ctx.event.data.companyName || ctx.event.data.scripCode;
        const messageParts = [ctx.event.data.headline, timeLine];
        if (lateNote) messageParts.push(lateNote);

        const pubMs = ctx.event.data.exchangePublishedAt
          ? Date.parse(ctx.event.data.exchangePublishedAt)
          : NaN;
        const ts = Number.isFinite(pubMs) ? pubMs : Date.now();

        try {
          await addNotificationOnce({
            id: `fpush_${ctx.idempotencyKey}`.slice(0, 120),
            userId: ctx.outbox.uid,
            title: isResult
              ? `${companyLabel} — Verified Results Filing`
              : `${companyLabel} — New BSE Filing`,
            message: messageParts.filter(Boolean).join(' · ').slice(0, 500),
            type: isResult ? 'RESULT' : 'RULE_MATCH',
            priority: isResult ? 'HIGH' : 'MEDIUM',
            symbol: ctx.event.data.scripCode,
            scripCode: ctx.event.data.scripCode,
            newsId: ctx.event.data.filingId,
            pdfLink: ctx.event.data.sourceUrl || undefined,
            timestamp: ts,
            isRead: false,
            isWatchlist: true,
            metadata: {
              eventId: ctx.event.eventId,
              eventName: ctx.event.name,
              exchangePublishedAt: ctx.event.data.exchangePublishedAt,
              sourceObservedAt: ctx.event.data.sourceObservedAt,
              delayMinutes: ctx.outbox.delayMinutes,
              dueAt: ctx.outbox.dueAt,
              isLate: ctx.outbox.isLate,
              lateReason: ctx.outbox.lateReason,
            },
          });
          return { outcome: 'accepted', providerRef: `inbox:${ctx.event.eventId}` };
        } catch (err: any) {
          return { outcome: 'transient_error', error: err?.message || 'inbox_write_failed' };
        }
      },
      async telegram(ctx): Promise<ProviderDeliveryResult> {
        const profile = await getAccessProfile(ctx.outbox.uid, { durable: true }).catch(() => null);
        if (!profile?.telegramChatId || !isActiveProProfile(profile)) {
          return { outcome: 'permanent_error', error: 'telegram_not_authorized' };
        }
        const settings = await getSettings();
        let verifiedChatId: string;
        try {
          verifiedChatId = await requireVerifiedTelegramTarget(
            ctx.outbox.uid,
            profile.telegramChatId,
            settings.chatId || process.env.TELEGRAM_CHAT_ID
          );
        } catch {
          return { outcome: 'permanent_error', error: 'telegram_target_unverified' };
        }

        const isResult = ctx.event.name === 'bse.result.verified';
        const companyLabel = escapeHTML(ctx.event.data.companyName || ctx.event.data.scripCode);
        const headline = escapeHTML(ctx.event.data.headline);
        const timeLine = escapeHTML(buildOfficialTimeLine(ctx));
        const lateNote = buildLateNotice(ctx);
        const lines = [
          `<b>${isResult ? 'VERIFIED RESULTS' : 'BSE FILING'}: ${companyLabel}</b> (${escapeHTML(ctx.event.data.scripCode)})`,
          headline,
          `<i>${timeLine}</i>`,
        ];
        if (lateNote) lines.push(`⚠️ ${escapeHTML(lateNote)}`);
        if (ctx.event.data.sourceUrl) {
          lines.push(`<a href="${escapeHTML(ctx.event.data.sourceUrl)}">Official BSE PDF</a>`);
        }

        const res = await sendToTelegram(lines.join('\n'), verifiedChatId);
        if (res.success) {
          return { outcome: 'accepted', providerRef: res.messageId ? `tg:${res.messageId}` : undefined };
        }
        const errText = String(res.error || '').toLowerCase();
        if (errText.includes('too many requests') || errText.includes('429')) {
          return { outcome: 'rate_limited', error: res.error };
        }
        if (errText.includes('timed out') || errText.includes('timeout') || errText.includes('aborted')) {
          return { outcome: 'uncertain_timeout', error: res.error };
        }
        if (errText.includes('blocked') || errText.includes('chat not found') || errText.includes('forbidden')) {
          return { outcome: 'permanent_error', error: res.error };
        }
        return { outcome: 'transient_error', error: res.error || 'telegram_send_failed' };
      },
    },
  });
}

let runtimeDispatcher: ReturnType<typeof createRuntimeDispatcher> | null = null;
let initialized = false;
let drainInFlight = false;

export function getFilingPushRuntime() {
  if (!runtimeDispatcher) {
    runtimeDispatcher = createRuntimeDispatcher();
  }
  return runtimeDispatcher;
}

/**
 * Safe bounded outbox drain — runs strictly outside filing ingestion lock/poll cadence.
 * Note for Cloud Run scale-to-zero: in-memory timers are not durable across cold starts;
 * calling this from the existing scheduled cron/afterPoll hook ensures due `+5 min`
 * reminders persisted in Postgres are picked up reliably on each scheduler tick.
 */
export async function drainFilingPushOutbox(limit = 20): Promise<{ processed: number }> {
  if (drainInFlight) return { processed: 0 };
  drainInFlight = true;
  try {
    return await getFilingPushRuntime().drainOutboxBatch(limit);
  } catch (err: any) {
    console.warn('[FilingPush] Outbox drain skipped:', err?.message || err);
    return { processed: 0 };
  } finally {
    drainInFlight = false;
  }
}

/**
 * Registers the confirmed-write listener once at server startup.
 * Strictly fire-and-forget via `setImmediate` so filing ingestion & poll cadence are never blocked.
 */
export function initFilingPushRuntime(): void {
  if (initialized) return;
  initialized = true;
  const dispatcher = getFilingPushRuntime();

  onConfirmedAnnouncementWrites((rows) => {
    if (!rows.length) return;
    setImmediate(() => {
      void (async () => {
        for (const row of rows) {
          try {
            await dispatcher.publishConfirmedFiling(row.data);
          } catch (err: any) {
            console.warn('[FilingPush] Canonical publish failed:', err?.message || err);
          }
        }
        await drainFilingPushOutbox(20);
      })();
    });
  });
}
