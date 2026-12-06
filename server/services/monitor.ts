import { getAccessProfile } from './subscriptionAccess.js';
import { giftsEnabled } from './giftAccessPolicy.js';
import { requireVerifiedTelegramTarget } from '../database/telegramLinksDao.js';
import { PollCycle, PollStageTimeout } from '../utils/pollCycle.js';
import { getSettings } from '../database/settingsDao.js';
import { addLog } from '../database/logDao.js';
import { fetchBSEAnnouncements, getLastBseError } from './bse.js';
import { isBseFiling } from '../../src/shared/filingSource.js';
import { resolveOfficialFilingTimestamps } from '../../src/shared/filingTimestampContract.js';
import { sendToTelegram } from './telegram.js';
import { generateAndSendSummary } from './gemini.js';
import { getActiveWatchlistSymbols, getActiveWatchlistSymbolMap } from '../database/watchlistDao.js';
import { getAllUserProfiles } from '../database/usersDao.js';
import { isAnnouncementProcessed, isAnnouncementSent, markAnnouncementSent, saveAnnouncement, pruneAndCheckStorageCapacity, initAnnouncementCache, flushSupabaseWriteQueue, flushLocalDiskSave } from '../database/announcementDao.js';
import { escapeHTML, determinePriority, isSymbolMatch, parseBseDate, isMarketHoursIST, getScripCodeForSymbolOrName } from '../utils/helpers.js';
import { addNotification, initNotificationsFromCloud } from '../database/notificationDao.js';
import { evaluateAlertRulesForUser, initAlertRulesFromCloud } from '../database/alertRulesDao.js';
import { classifyMaterialEvent } from './timelineClassifier.js';
import { doesAnnouncementMatchUserPrefs, personalAlertChannels } from '../utils/alertDecision.js';
import { sendOneSignalPush, isOneSignalConfigured } from './oneSignal.js';
import { recordFilingDeliveryTiming } from '../database/telegramResultDao.js';
import { indexNowQueue } from './indexNow';

export { pruneAndCheckStorageCapacity };

let consecutiveFailures = 0;
let isBseOutageActive = false;
let lastAlertTime = 0;
const ALERT_COOLDOWN_MS = 60 * 60 * 1000;
// Startup grace: after a (re)deploy the cold boot fires a burst of BSE requests
// (backfill + parallel syncs) that can trip Akamai rate-limiting for a
// few minutes. Never send the outage Telegram alert during this window — the
// feed genuinely failing AFTER the grace period still alerts normally.
const PROCESS_BOOT_MS = Date.now();
const OUTAGE_ALERT_STARTUP_GRACE_MS = 10 * 60 * 1000;

export function getConsecutiveFailures(): number {
  return consecutiveFailures;
}

let isPolling = false;
let pollCycleNumber = 0;
let isCacheInitialized = false;

// Per-User Watchlist Cache with 10-minute TTL to drastically reduce Firestore read volume
// Per-user watchlist snapshot for the monitor loop. Kept SHORT (60s, same as
// the main config cache): a stock deleted from a watchlist must stop matching
// for Telegram within a minute, even on a Cloud Run instance that did not
// handle the delete request (in-memory invalidation is per-instance only).
const USER_WATCHLIST_CACHE_TTL_MS = 60 * 1000; // 60 seconds
const monitorUserWatchlistCache = new Map<string, { symbols: string[]; map: any; fetchedAt: number }>();
// Uids already warned about personal-chat == admin-channel overlap (once per process).
const warnedAdminOverlap = new Set<string>();

// In-Memory Configuration Cache with ~60s TTL to prevent repeated DB lookups on 15s critical loop
let configCache: {
  settings: any;
  activeSymbols: string[];
  activeSymbolMap: any;
  allUsers: any[];
  userWatchlistCache: Map<string, { symbols: string[]; map: any }>;
  lastFetched: number;
} | null = null;

export function invalidateMonitorConfigCache(userId?: string) {
  configCache = null;
  if (userId) {
    monitorUserWatchlistCache.delete(userId);
  } else {
    monitorUserWatchlistCache.clear();
  }
}

async function getCachedMonitorConfig() {
  const now = Date.now();
  if (configCache && (now - configCache.lastFetched < 60000)) {
    return configCache;
  }

  // 1. Fetch settings, global active symbols, and ALL user profiles.
  // In-app notifications must work for every user — NOT only those with a
  // linked Telegram chat ID. Telegram dispatch stays gated on chat ID
  // separately in the per-user loop below.
  // noCreate: the scan is read-only — it must never manufacture default
  // watchlists (71 starter stocks) for users as a side effect.
  const [settings, activeSymbols, activeSymbolMap, allProfiles] = await Promise.all([
    getSettings(),
    getActiveWatchlistSymbols('all', { noCreate: true }),
    getActiveWatchlistSymbolMap('all', { noCreate: true }),
    getAllUserProfiles()
  ]);

  const notifyUsers = (allProfiles || []).filter(u => u && u.uid && u.uid !== 'guest');

  const userWatchlistCache = new Map<string, { symbols: string[]; map: any }>();
  if (notifyUsers.length > 0) {
    await Promise.all(
      notifyUsers.map(async (u) => {
        const cached = monitorUserWatchlistCache.get(u.uid);
        if (cached && (now - cached.fetchedAt < USER_WATCHLIST_CACHE_TTL_MS)) {
          userWatchlistCache.set(u.uid, { symbols: cached.symbols, map: cached.map });
        } else {
          const [symbols, map] = await Promise.all([
            getActiveWatchlistSymbols(u.uid, { noCreate: true }),
            getActiveWatchlistSymbolMap(u.uid, { noCreate: true })
          ]);
          monitorUserWatchlistCache.set(u.uid, { symbols, map, fetchedAt: now });
          userWatchlistCache.set(u.uid, { symbols, map });
        }
      })
    );
  }

  configCache = {
    settings,
    activeSymbols,
    activeSymbolMap,
    allUsers: notifyUsers,
    userWatchlistCache,
    lastFetched: now
  };
  return configCache;
}

export interface AnnouncementPollResult {
  fetched: number;
  new: number;
  durationMs: number;
  mode: string;
}

export async function processAnnouncements(): Promise<AnnouncementPollResult> {
  const startedAt = Date.now();
  const cycleNumber = ++pollCycleNumber;
  let fetched = 0;
  let newCount = 0;
  const result = (mode: string): AnnouncementPollResult => ({ fetched, new: newCount, durationMs: Date.now() - startedAt, mode });
  const logSummary = (mode: string) => {
    const message = JSON.stringify({
      event: 'poll-cycle',
      timestampIST: new Date(startedAt + 19_800_000).toISOString().replace('Z', '+05:30'),
      cycleNumber,
      durationMs: Date.now() - startedAt,
      fetched,
      newFilingsCount: newCount,
      skipped: mode === 'busy',
      ...(mode !== 'success' && mode !== 'busy' ? { error: true } : {}),
      mode,
      ...(mode === 'busy' ? { reason: 'skipped: previous cycle running' } : {}),
    });
    const level = mode === 'success' || mode === 'busy' ? 'INFO' : mode === 'error' ? 'ERROR' : 'WARNING';
    if (level === 'ERROR') console.error(`[POLLER_CYCLE] ${message}`);
    else if (level === 'WARNING') console.warn(`[POLLER_CYCLE] ${message}`);
    else console.log(`[POLLER_CYCLE] ${message}`);
    void addLog(level, 'POLLER_CYCLE', message).catch(() => {});
  };
  if (isPolling) {
    logSummary('busy');
    return result('busy');
  }
  isPolling = true;
  const releaseIndexNowBatch = indexNowQueue.beginBatch();
  const cycleId = Date.now().toString(36);
  let outcome = 'success';
  let cycle: PollCycle | undefined;
  try {
    cycle = new PollCycle(event => {
      const message = `cycle=${cycleId} ${event}`;
      console.log(`[POLLER_CYCLE] ${message}`);
      void addLog('INFO', 'POLLER_CYCLE', message).catch(() => {});
    });
    if (!isCacheInitialized) {
      await cycle.step('cache-init', () => initAnnouncementCache());
      // Restore in-app notifications from Supabase in the background (never blocks polling)
      initNotificationsFromCloud().catch(() => {});
      isCacheInitialized = true;
    }

    const announcements = await cycle.step('exchange-fetch', () => fetchBSEAnnouncements(cycle.signal), 60_000);
    
    if (!announcements) {
      outcome = 'source-unavailable';
      consecutiveFailures++;
      // Fire outage alert ONLY when all tiers fail for 6 consecutive cycles and cooldown has elapsed.
      // Suppressed during the post-boot grace window: a fresh deploy's cold-start burst can fail
      // transiently (Akamai rate-limit) without the feed being genuinely down.
      const pastStartupGrace = (Date.now() - PROCESS_BOOT_MS) > OUTAGE_ALERT_STARTUP_GRACE_MS;
      const canAlert = ((lastAlertTime === 0) || (Date.now() - lastAlertTime > ALERT_COOLDOWN_MS)) && pastStartupGrace;
      if (consecutiveFailures >= 12 && !isBseOutageActive && canAlert) {
        const settings = await cycle.step('outage-settings', () => getSettings());
        if (settings.botToken && settings.chatId) {
          isBseOutageActive = true;
          lastAlertTime = Date.now();
          const errDetail = getLastBseError();
          const alertMsg = `⚠️ <b>BSE Nexus System Alert</b>\n\nUnable to fetch live feed from BSE India (${errDetail}). Both primary and backup endpoints failed.\n\n<b>Diagnostics:</b>\n• Exchange API unreachable or cloud IP filtered.\n• Exponential backoff retries active.\n• Recovery notification will be sent automatically upon reconnection.\n\n<i>No further outage alerts will be sent during this episode.</i>`;
          await cycle.step('outage-notice', () => sendToTelegram(alertMsg));
          await cycle.step('outage-log', () => addLog('CRITICAL', 'SYSTEM', `Sent BSE Outage Alert to Telegram: ${errDetail}`));
        }
      }
      return result(outcome);
    }
    fetched = announcements.length;
    
    // If the feed was previously in an outage state, send one recovery notice!
    if (isBseOutageActive) {
      isBseOutageActive = false;
      const settings = await cycle.step('outage-settings', () => getSettings());
      if (settings.botToken && settings.chatId) {
        const recoveryMsg = `✅ <b>BSE Live Feed Restored</b>\n\nLive corporate filings feed has successfully reconnected to BSE India. Scheduled HTTP polling resumed.`;
        await cycle.step('recovery-notice', () => sendToTelegram(recoveryMsg));
        await cycle.step('recovery-log', () => addLog('INFO', 'SYSTEM', 'Sent BSE Feed Recovery Notice to Telegram'));
      }
    }

    consecutiveFailures = 0;

    // Instant in-memory configuration read (~60s TTL) - Zero DB latency on critical path
    const { settings, activeSymbols, activeSymbolMap, allUsers, userWatchlistCache } = await cycle.step('config-refresh', () => getCachedMonitorConfig());
    const alertRulesSnapshot = await cycle.step('alert-rules', () => initAlertRulesFromCloud());
    
    // Pass 1: Find pending items (all unprocessed items in batch)
    const pendingAnnouncements = [];
    
    for (const item of announcements) {
      if (!isBseFiling(item)) continue;
      const newsId = item.NEWSID;
      if (!newsId) continue;
      if (!(await cycle.step('dedupe-read', () => isAnnouncementProcessed(newsId)))) {
        pendingAnnouncements.push(item);
      }
    }

    if (pendingAnnouncements.length > 0) {
      addLog('INFO', 'MONITOR', `Found ${pendingAnnouncements.length} new announcements to process`);
    }

    // Sort pending announcements: Watchlist matches & HIGH priority first, then others
    const prioritizedPending = pendingAnnouncements.slice().sort((a, b) => {
      const compA = a.SLONGNAME || a.scrip_cd || "";
      const subA = a.NEWSSUB || "";
      const scripA = String(a.SCRIP_CD || a.scrip_cd || "");
      const isWlA = activeSymbols.some(kw => isSymbolMatch(compA, subA, kw, scripA));

      const compB = b.SLONGNAME || b.scrip_cd || "";
      const subB = b.NEWSSUB || "";
      const scripB = String(b.SCRIP_CD || b.scrip_cd || "");
      const isWlB = activeSymbols.some(kw => isSymbolMatch(compB, subB, kw, scripB));

      if (isWlA && !isWlB) return -1;
      if (!isWlA && isWlB) return 1;
      return 0;
    });

    // Pass 2: Process them with Watchlist items at the top of the queue
    const pendingDeliveries: Promise<void>[] = [];
    for (const item of prioritizedPending) {
      try {
        const newsId = item.NEWSID;
        
        const companyName = item.SLONGNAME || item.scrip_cd || "Unknown Company";
        const subject = item.NEWSSUB || "No Subject";
        const details = item.HEADLINE || "";
        
        let shouldSendAdminTelegram = true;
        let isRealTimeFiling = true;

        // 0. Strict Live Real-Time Age Check & Ingestion Delay Telemetry
        const bseTimeStr = item.News_submission_dt || item.DT_TM || item.NEWS_DT || "";
        const itemTs = parseBseDate(bseTimeStr);
        const now = Date.now();
        const ingestLagSec = itemTs > 0 ? Math.max(0, Math.round((now - itemTs) / 1000)) : 0;
        const sourceName = item._source || 'BSE_PRIMARY';

        // Ingest telemetry logging
        if (itemTs > 0) {
          const ageHours = (now - itemTs) / (1000 * 60 * 60);
          
          if (ingestLagSec > 90) {
            // Diagnostic logging for filings that exceed the 90s delay threshold
            addLog('WARNING', 'DELAY_DIAGNOSTIC', `Filing latency alert: ${companyName} (${newsId}) took ${ingestLagSec}s to reach platform. BSE Time: ${bseTimeStr} | Source: ${sourceName} | Fetch Latency: ${item._fetchLatency || 0}ms.`);
          }

          // If older than 2 hours or in the future by > 5 min, do not send to Telegram
          if (ageHours > 2 || ageHours < -0.1) {
            shouldSendAdminTelegram = false;
            isRealTimeFiling = false;
          }
        } else {
          shouldSendAdminTelegram = false;
          isRealTimeFiling = false;
        }

        // 1. Exclude Keywords Check (Spam Filter) - ONLY if filter is enabled in settings
        if (settings.isFilterEnabled && settings.excludeKeywords && settings.excludeKeywords.trim() !== '') {
          const keywords = settings.excludeKeywords.split(',').map(k => k.trim()).filter(k => k.length > 0);
          const contentToSearch = `${subject} ${details}`;
          
          for (const kw of keywords) {
            const escapedKw = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const regex = new RegExp(`\\b${escapedKw}\\b`, 'i');
            if (regex.test(contentToSearch)) {
              shouldSendAdminTelegram = false;
              break;
            }
          }
        }

        // 2. Watchlist Check & Priority Determination
        const priority = determinePriority(subject, details);
        const pdfLink = item.pdfLink || (item.ATTACHMENTNAME ? `https://www.bseindia.com/xml-data/corpfiling/AttachLive/${item.ATTACHMENTNAME}` : '');
        const rawScrip = String(item.SCRIP_CD || item.scrip_cd || item.Scrip_Code || item.SCRIPCODE || "").trim();
        const scrip_cd = rawScrip || getScripCodeForSymbolOrName(item.symbol || '') || getScripCodeForSymbolOrName(companyName) || "";

        let isWatchlistMatch = false;
        let matchedStockPriority: 'HIGH' | 'MEDIUM' | 'LOW' | null = null;

        for (const kw of activeSymbols) {
          if (isSymbolMatch(companyName, subject, kw, scrip_cd)) {
            isWatchlistMatch = true;
            matchedStockPriority = activeSymbolMap[kw]?.priority || 'HIGH';
            break;
          }
        }

        // 3. Telegram Priority & Category & Scope Filters for Admin/Root channel
        const alertPrioritySetting = settings.telegramAlertPriority || 'HIGH_ONLY';
        const alertCategorySetting = settings.telegramAlertCategory || 'RESULTS_ONLY';
        const isWatchlistOnly = settings.telegramWatchlistOnly !== false;

        // Check Watchlist Scope for Admin
        if (isWatchlistOnly && !isWatchlistMatch) {
          shouldSendAdminTelegram = false;
        }

        // Check Priority Level for Admin (LOW priority watchlist stocks are strictly muted)
        if (matchedStockPriority === 'LOW') {
          shouldSendAdminTelegram = false;
        } else if (alertPrioritySetting === 'HIGH_ONLY' && priority.level !== 'HIGH' && matchedStockPriority !== 'HIGH') {
          shouldSendAdminTelegram = false;
        } else if (alertPrioritySetting === 'HIGH_MEDIUM') {
          const isHighOrMed = (priority.level === 'HIGH' || priority.level === 'MEDIUM' || matchedStockPriority === 'HIGH' || matchedStockPriority === 'MEDIUM');
          if (!isHighOrMed) {
            shouldSendAdminTelegram = false;
          }
        }

        // Check Event Category Filter for Admin
        if (alertCategorySetting === 'RESULTS_ONLY' && priority.category !== 'RESULTS') {
          shouldSendAdminTelegram = false;
        } else if (alertCategorySetting === 'RESULTS_AND_CONCALLS' && priority.category !== 'RESULTS' && priority.category !== 'CONFERENCE_CALL') {
          shouldSendAdminTelegram = false;
        } else if (alertCategorySetting === 'RESULTS_AND_MATERIAL' && priority.category !== 'RESULTS' && priority.category !== 'CONFERENCE_CALL' && priority.category !== 'MATERIAL_EVENT' && !isWatchlistMatch) {
          shouldSendAdminTelegram = false;
        }

        // Double check against duplicate Telegram alert storms on service restart or cache clear
        const alreadySent = await cycle.step('sent-read', () => isAnnouncementSent(newsId));
        if (alreadySent) {
          shouldSendAdminTelegram = false;
        }

        // ALWAYS save to DB and in-memory cache so website UI shows it in real-time
        const officialTimestamp = resolveOfficialFilingTimestamps(
          {
            ...item,
            id: newsId,
            scrip_cd,
            pdfLink,
            source: sourceName,
            _sourceObservedAt: item._sourceObservedAt,
            fetched_at: now,
          },
          { nowMs: now }
        );
        try {
          await cycle.step('filing-save', () => saveAnnouncement({
            newsId, companyName, subject, details, pdfLink, scrip_cd,
            symbol: item.symbol, source: sourceName,
            exchange: officialTimestamp.exchange,
            bseTime: item.News_submission_dt || item.DT_TM || item.NEWS_DT,
            exchangePublishedAt: officialTimestamp.exchangePublishedAt,
            exchangePublishedAtRaw: officialTimestamp.exchangePublishedAtRaw,
            exchangePublishedAtSource: officialTimestamp.exchangePublishedAtSource,
            exchangePublishedAtPrecision: officialTimestamp.exchangePublishedAtPrecision,
            sourceObservedAt: officialTimestamp.sourceObservedAt,
            ingestedAt: officialTimestamp.ingestedAt,
            priority: priority.level,
            category: priority.category,
            isWatchlist: isWatchlistMatch
          }));
          newCount++;
        } catch (e: any) {
          if (e instanceof PollStageTimeout) throw e;
          outcome = 'error';
          console.error("[POLLER] Filing save failed");
        }

        // Classify Material Event if applicable
        const materialEvt = classifyMaterialEvent({
          id: newsId,
          subject,
          details,
          companyName,
          scrip_cd,
          bseTime: item.News_submission_dt || item.DT_TM || item.NEWS_DT,
          pdfLink
        });

        // Filing inbox entries are created per verified recipient below. Broadcasting
        // the global watchlist as userId=system bypassed every personal preset/channel.

        // Build notification message text
        let message = ``;
        if (priority.category === 'RESULTS') {
          const isOutcome = /outcome/i.test(subject + ' ' + details);
          if (isOutcome) {
            message += `🔴 <b>HIGH PRIORITY</b>\n\n📊 <b>BOARD MEETING OUTCOME / RESULTS</b>\n\n`;
          } else {
            message += `🔴 <b>HIGH PRIORITY</b>\n\n📊 <b>FINANCIAL RESULTS</b>\n\n`;
          }
        } else if (priority.category === 'CONFERENCE_CALL') {
          message += `🔴 <b>HIGH PRIORITY</b>\n\n📞 <b>CONFERENCE CALL / INVESTOR MEET</b>\n\n`;
        } else {
          message += `${priority.icon} <b>${priority.level} IMPACT</b>\n\n`;
        }
        
        message += `🏢 <b>Company:</b> ${escapeHTML(companyName)}\n`;
        message += `📌 <b>Subject:</b> ${escapeHTML(subject)}\n\n`;
        
        let truncatedDetails = details;
        if (truncatedDetails.length > 3000) truncatedDetails = truncatedDetails.substring(0, 3000) + "...";
        if (priority.category !== 'RESULTS' && priority.category !== 'CONFERENCE_CALL' && details) {
            message += `📝 <b>Details:</b> ${escapeHTML(truncatedDetails)}\n`;
        }
        
        const safePdfUrl = (pdfLink && /^https?:\/\/[^\s"<>]+$/i.test(pdfLink.trim())) 
          ? pdfLink.trim().replace(/"/g, '%22') 
          : null;
        if (safePdfUrl) {
          message += `\n📎 <a href="${safePdfUrl}">Original ${sourceName.startsWith('NSE') ? 'NSE' : 'BSE'} Filing</a>`;
        }

        // 1. Dispatch to Admin Telegram & Individual Pro/Registered Users (Asynchronous dispatch)
        const dispatchPromises: Promise<void>[] = [];
        const sentTelegramChatIds = new Set<string>();

        if (settings.isRunning && settings.botToken && settings.chatId && settings.telegramAlertsEnabled !== false && shouldSendAdminTelegram) {
          const adminChatId = String(settings.chatId).trim();
          sentTelegramChatIds.add(adminChatId);

          // Write-ahead persistence: mark is_sent flag FIRST before Telegram network dispatch
          markAnnouncementSent(newsId);

          dispatchPromises.push((async () => {
            try {
              const result = await sendToTelegram(message, adminChatId);
              if (result.success) {
                void addLog('INFO', 'FILING_DELIVERY', JSON.stringify({ newsId, source: sourceName,
                  exchangeAt: itemTs, observedAt: item._sourceObservedAt || null,
                  processedAt: now, acceptedAt: result.acceptedAtMs || Date.now(),
                  ingestLagMs: itemTs > 0 ? now - itemTs : null }));
                if (result.messageId) await recordFilingDeliveryTiming({ news_id: newsId,
                  telegram_message_id: result.messageId, source: sourceName,
                  exchange_at: itemTs > 0 ? itemTs : null, observed_at: item._sourceObservedAt || null,
                  processed_at: now, accepted_at: result.acceptedAtMs || Date.now(),
                }).catch(() => addLog('WARNING', 'FILING_DELIVERY', `Timing persistence unavailable for ${newsId}`));
                if (result.messageId) {
                  markAnnouncementSent(newsId, result.messageId);
                }
                addLog('SUCCESS', 'TELEGRAM', `Dispatched Admin ${priority.level} alert for ${companyName} (${priority.category})`);
                
                // Telegram Alert Purity: Only dispatch AI summary reply if explicitly opted-in by user/admin
                if (priority.category === 'RESULTS' && result.messageId && settings.telegramAiSummaryEnabled !== false) {
                  generateAndSendSummary(result.messageId, companyName, subject, details, priority.category, pdfLink, newsId, adminChatId, 'english', scrip_cd)
                    .catch(e => addLog('ERROR', 'GEMINI', `[${companyName}] Summary dispatch exception: ${e.message}`));
                }
              } else {
                addLog('ERROR', 'TELEGRAM', `Failed to send alert for ${companyName}: ${result.error}`);
              }
            } catch (err: any) {
              addLog('ERROR', 'TELEGRAM', `Exception sending alert for ${companyName}: ${err.message}`);
            }
          })());
        }

        // 1b. Dispatch Web Push via OneSignal to all browser/mobile subscribers (Free + Pro)
        if (isOneSignalConfigured() && (priority.level === 'HIGH' || priority.category === 'RESULTS' || priority.category === 'CONFERENCE_CALL')) {
          dispatchPromises.push((async () => {
            try {
              const cleanSub = subject.length > 95 ? subject.substring(0, 92) + '...' : subject;
              await sendOneSignalPush({
                title: `🚨 ${companyName} (${scrip_cd || 'BSE'})`,
                message: cleanSub,
                newsId,
                scripCode: scrip_cd,
                category: priority.category,
                url: `https://bsenexus.in/?id=${newsId}`
              });
            } catch (pushErr: any) {
              console.info('[OneSignal] Push dispatch notice:', pushErr?.message || pushErr);
            }
          })());
        }

        // 2. Dispatch to individual Pro/Registered Users (Strict Data Isolation & Per-User Filter Rules)
        // NOTE: in-app notifications are created for EVERY user with a matching
        // watchlist or custom alert rule — a linked Telegram chat ID is NOT required.
        // Only the Telegram dispatch below stays gated on rawUserChatId.
        if (settings.isRunning && allUsers.length > 0) {
          for (const u of allUsers) {
            const rawUserChatId = u.telegramChatId ? String(u.telegramChatId).trim() : '';

            // Fail-closed: a profile with no saved preferences behaves like
            // defaults (WATCHLIST_ONLY scope), never "match everything".
            const uPrefs = u.notificationPreferences || {};
            // Diagnostic: this user's personal chat IS the global admin channel.
            // The admin channel gets operational broadcasts (BSE outage,
            // calendar, storage, manual admin sends) independent of the
            // personal toggle — that is the expected explanation if such a
            // user reports "messages despite toggle OFF". Warn once.
            const adminChatIdNorm = settings.chatId ? String(settings.chatId).trim() : '';
            if (rawUserChatId && adminChatIdNorm && rawUserChatId === adminChatIdNorm
                && uPrefs.telegramAlertsEnabled === false && !warnedAdminOverlap.has(u.uid)) {
              warnedAdminOverlap.add(u.uid);
              console.warn(`[TELEGRAM] user ${u.uid}: personal chat == admin channel and personal toggle is OFF; admin-channel broadcasts will still reach this chat by design`);
            }
            // Telegram is a PRO-ONLY feature: skip dispatch when the user's
            // trial/pack has expired (in-app notifications above are unaffected).
            const accessUser = rawUserChatId && uPrefs.telegramAlertsEnabled !== false && giftsEnabled() ? await getAccessProfile(u.uid, { durable: true }) : u;
            const userProActive = Boolean(accessUser && (accessUser.tier === 'admin' || (accessUser.proExpiresAt && accessUser.proExpiresAt > Date.now())));
            // Respect user toggle to turn OFF/ON Telegram alerts
            const isUserTelegramActive = userProActive && uPrefs.telegramAlertsEnabled !== false;

            const cachedUserWl = userWatchlistCache.get(u.uid);
            const userSymbols = cachedUserWl?.symbols || [];
            const userSymbolMap = cachedUserWl?.map || {};

            // Check this specific user's active watchlist from memory cache
            let uWatchlistMatch = false;
            let uMatchedStockPriority: 'HIGH' | 'MEDIUM' | 'LOW' | null = null;

            for (const kw of userSymbols) {
              if (isSymbolMatch(companyName, subject, kw, scrip_cd)) {
                uWatchlistMatch = true;
                uMatchedStockPriority = userSymbolMap[kw]?.priority || 'HIGH';
                break;
              }
            }

            // Evaluate user custom alert rules (in-memory, cheap)
            const userRuleEval = evaluateAlertRulesForUser({
              companyName,
              symbol: companyName,
              scripCode: scrip_cd,
              subject,
              details,
              category: priority.category,
              priority: priority.level,
              isWatchlist: uWatchlistMatch
            }, u.uid, alertRulesSnapshot);

            const effectiveScope = uPrefs?.telegramAlertScope || uPrefs?.alertScope || 'WATCHLIST_ONLY';
            // Skip alert processing entirely only when nothing could match:
            // empty watchlist + watchlist-only scope + no custom rule matched.
            if (userSymbols.length === 0 && effectiveScope === 'WATCHLIST_ONLY'
                && !userRuleEval.shouldSendInApp && !userRuleEval.shouldSendTelegram) {
              continue;
            }

            const prefsMatch = doesAnnouncementMatchUserPrefs(uPrefs, priority, uMatchedStockPriority, subject, details, uWatchlistMatch);
            // Telegram fires ONLY on telegram-eligible matches: the user's own
            // filter rules, or an alert rule whose telegram channel is ON.
            // An in-app-only rule match (e.g. the system buyback preset:
            // ALL_STOCKS scope, telegram off) must never trigger a Telegram
            // message for companies outside the user's watchlist.
            const channels = personalAlertChannels(userRuleEval, prefsMatch, uWatchlistMatch);
            const telegramEligible = channels.telegram;
            const matchesUser = telegramEligible || channels.inApp;
            
            const userNotifMuted = Boolean(u.muteInAppNotifications ?? uPrefs?.muteInAppNotifications);
            if (matchesUser) {
              if (!userNotifMuted && channels.inApp) {
                const notifType = materialEvt ? (materialEvt.eventType as any) : (priority.category === 'RESULTS' ? 'RESULT' : (userRuleEval.shouldSendInApp ? 'RULE_MATCH' : 'GENERAL'));
                await cycle.step('inbox-save', () => addNotification({
                  id: `notif_${newsId}_${u.uid}`,
                  userId: u.uid,
                  title: materialEvt ? materialEvt.title : `${companyName}: ${subject}`,
                  message: subject,
                  type: notifType,
                  priority: (priority.level as any) || 'HIGH',
                  symbol: companyName,
                  scripCode: scrip_cd,
                  newsId,
                  pdfLink,
                  timestamp: itemTs || Date.now(),
                  isRead: false,
                  isWatchlist: uWatchlistMatch
                }));
              }

              // Deduplicate Telegram dispatch: skip if the match is not
              // telegram-eligible, user disabled Telegram, no chat ID, filing is not real-time, or already sent
              if (rawUserChatId && adminChatIdNorm && rawUserChatId === adminChatIdNorm) {
                // Personal alert should not duplicate into the shared admin channel (which already receives admin alerts)
                continue;
              }
              if (telegramEligible && isUserTelegramActive && rawUserChatId && isRealTimeFiling && !sentTelegramChatIds.has(rawUserChatId)) {
                // STRICT DELETE RULE — final fresh check before firing. The
                // match above was computed from a ≤60s snapshot; re-read the
                // user's watchlist straight from the DAO (its own cache is
                // only ~2s) when the Telegram eligibility came from a
                // watchlist match. A stock deleted seconds ago can never
                // trigger this send. (Custom alert rules with telegram ON are
                // explicit per-rule opt-ins and are not affected by this.)
                if (uWatchlistMatch) {
                  const freshSymbols = await cycle.step('watchlist-recheck', () => getActiveWatchlistSymbols(u.uid, { noCreate: true }));
                  const stillWatched = freshSymbols.some(kw => isSymbolMatch(companyName, subject, kw, scrip_cd));
                  // Opportunistically refresh the snapshot for later items.
                  monitorUserWatchlistCache.set(u.uid, { symbols: freshSymbols, map: userSymbolMap, fetchedAt: Date.now() });
                  const withoutWatchlist = evaluateAlertRulesForUser({companyName, symbol: companyName, scripCode: scrip_cd, subject, details, category: priority.category, priority: priority.level, isWatchlist: false}, u.uid, alertRulesSnapshot);
                  const prefsWithoutWatchlist = doesAnnouncementMatchUserPrefs(uPrefs, priority, null, subject, details, false);
                  if (!stillWatched && !personalAlertChannels(withoutWatchlist, prefsWithoutWatchlist, false).telegram) {
                    console.debug(`[TELEGRAM] skip user ${u.uid} for ${companyName}: no longer in watchlist (deleted after snapshot)`);
                    continue;
                  }
                }
                sentTelegramChatIds.add(rawUserChatId);
                dispatchPromises.push((async () => {
                  try {
                    const verifiedChat = await requireVerifiedTelegramTarget(u.uid, rawUserChatId, settings.chatId || process.env.TELEGRAM_CHAT_ID);
                    const userRes = await sendToTelegram(message, verifiedChat);
                    if (userRes.success && userRes.messageId) {
                      const viaRule = !prefsMatch && userRuleEval.shouldSendTelegram;
                      await addLog('SUCCESS', 'TELEGRAM', `Personal alert -> user ${u.uid}: ${companyName} [${priority.category}] via ${viaRule ? 'alert-rule(telegram-on)' : 'watchlist-prefs'}`);
                      const userWantsAiSummary = uPrefs?.telegramAiSummaryEnabled !== false;
                      if (priority.category === 'RESULTS' && userWantsAiSummary) {
                        const userSummaryLang = (uPrefs as any)?.aiSummaryLang === 'hinglish' ? 'hinglish' : 'english';
                        generateAndSendSummary(userRes.messageId, companyName, subject, details, priority.category, pdfLink, newsId, rawUserChatId, userSummaryLang, scrip_cd, u.uid)
                          .catch(() => {});
                      }
                    }
                  } catch (userErr: any) {
                    console.warn(`Failed sending user telegram to ${rawUserChatId}:`, userErr?.message);
                  }
                })());
              } else if (matchesUser && rawUserChatId && !sentTelegramChatIds.has(rawUserChatId)) {
                // Skip diagnostics (console only, no Firestore cost): explains
                // "why didn't I get it" without spamming the activity log.
                console.debug(`[TELEGRAM] skip user ${u.uid} for ${companyName}: telegramEligible=${telegramEligible} toggleActive=${isUserTelegramActive}`);
              }
            }
          }
        }

        // Execute dispatches concurrently without stalling the loop
        if (dispatchPromises.length > 0) {
          pendingDeliveries.push(...dispatchPromises);
        }

      } catch (itemErr: any) {
        if (itemErr instanceof PollStageTimeout) throw itemErr;
        outcome = 'error';
        addLog('ERROR', 'MONITOR', `Error processing item ${item?.NEWSID || 'unknown'} (${item?.SLONGNAME || 'unknown'}): ${itemErr.message}`);
      }
    }
    // Retain request-based hosting CPU through plain filing delivery. AI work is
    // tracked separately and never holds the poller's ingestion mutex.
    if (pendingDeliveries.length) await cycle.step('delivery-drain', () => Promise.race([Promise.allSettled(pendingDeliveries), new Promise(r => setTimeout(r, 4000))]), 12_000);
    // Keep the existing DAO writes on request CPU until drained (bounded stage).
    await cycle.step('write-drain', () => flushSupabaseWriteQueue(3000));
    flushLocalDiskSave();
  } catch (error) {
    outcome = error instanceof PollStageTimeout ? 'timeout' : 'error';
    if (error instanceof PollStageTimeout) {
      if (error.stage === 'exchange-fetch') consecutiveFailures++;
      console.warn(`[POLLER_CYCLE] cycle=${cycleId} timeout stage=${error.stage}`);
      void addLog('WARNING', 'POLLER_CYCLE', `cycle=${cycleId} timeout stage=${error.stage}; monitor released; underlying operation outcome unknown`).catch(() => {});
    } else {
      console.error('[POLLER] Cycle failed');
    }
  } finally {
    try {
      cycle?.finish(outcome);
    } finally {
      isPolling = false;
      releaseIndexNowBatch();
      logSummary(outcome);
    }
  }
  return result(outcome);
}
