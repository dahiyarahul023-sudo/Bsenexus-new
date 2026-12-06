import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { isBseFiling } from '../../src/shared/filingSource.js';
import { isVerifiedResultFiling } from '../../src/shared/resultFiling.js';
import {
  assertExplicitOffsetIso,
  formatEpochAsIstIso,
  resolveOfficialFilingTimestamps,
  type ExchangePublishedAtPrecision,
  type ExchangePublishedAtSource,
} from '../../src/shared/filingTimestampContract.js';

export type CanonicalFilingEventName = 'bse.filing.published' | 'bse.result.verified';

export interface CanonicalFilingEventPayload {
  eventId: string;
  name: CanonicalFilingEventName;
  timestamp: string; // verifiedAt / emittedAt ISO with explicit offset
  cursor: string | null;
  data: {
    filingId: string;
    scripCode: string;
    companyName: string;
    category: string;
    headline: string;
    exchangePublishedAt: string | null;
    exchangePublishedAtRaw: string | null;
    exchangePublishedAtSource: ExchangePublishedAtSource;
    exchangePublishedAtPrecision: ExchangePublishedAtPrecision;
    sourceObservedAt: string | null;
    ingestedAt: string | null;
    sourceUrl: string | null;
  };
}

/**
 * Deterministic canonical event ID matching the offline contract fixture:
 *   "evt_" + sha256("BSE:" + eventName + ":" + scripCode + ":" + filingId)[:25]
 */
export function computeCanonicalEventId(
  eventName: CanonicalFilingEventName,
  scripCode: string,
  filingId: string
): string {
  const hash = createHash('sha256')
    .update(`BSE:${eventName}:${scripCode}:${filingId}`)
    .digest('hex')
    .slice(0, 25);
  return `evt_${hash}`;
}

export function normalizeOfficialFilingUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      (!u.port || u.port === '443') &&
      /(^|\.)(bseindia|nseindia)\.com$/i.test(u.hostname)
    ) {
      return u.href;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Builds one normalized canonical filing event from an accepted BSE filing record.
 * - `bse.filing.published` fires on accepted BSE filings without waiting for verified-result evidence.
 * - `bse.result.verified` consumes the existing `isVerifiedResultFiling` decision without altering
 *   Calendar or alert rules precedence; unverified/ambiguous filings return `null`.
 * - Rejects naive official timestamps (missing timezone offset) when explicitly supplied without offset.
 * - Missing official publication time stays `null` (NEVER replaced with sourceObservedAt or verifiedAt).
 */
export function buildCanonicalFilingEvent(
  filing: any,
  eventName: CanonicalFilingEventName,
  options: {
    nowMs?: number;
    verifiedAtIso?: string;
    strictExplicitOffset?: boolean;
  } = {}
): CanonicalFilingEventPayload | null {
  if (!filing || typeof filing !== 'object') return null;
  if (!isBseFiling(filing)) return null;

  const scripCode = String(filing.scrip_cd ?? filing.scripCode ?? filing.SCRIP_CD ?? '').trim();
  const filingId = String(filing.id ?? filing.newsId ?? filing.NEWSID ?? '').trim();
  if (!/^\d{6}$/.test(scripCode) || !filingId) return null;

  // Strict verified-result gate: reuse existing definitive decision (never coarse category or keyword alone).
  if (eventName === 'bse.result.verified' && !isVerifiedResultFiling(filing)) {
    return null;
  }

  const nowMs = options.nowMs ?? Date.now();

  // If caller explicitly supplied an `exchangePublishedAt` string, enforce explicit offset (matching fixture).
  if (
    options.strictExplicitOffset !== false &&
    typeof filing.exchangePublishedAt === 'string' &&
    filing.exchangePublishedAt.trim().length > 0
  ) {
    assertExplicitOffsetIso(filing.exchangePublishedAt, 'exchangePublishedAt');
  }

  const official = resolveOfficialFilingTimestamps(filing, { nowMs });
  if (official.exchangePublishedAt !== null) {
    assertExplicitOffsetIso(official.exchangePublishedAt, 'exchangePublishedAt');
  }

  const verifiedAt = options.verifiedAtIso
    ? assertExplicitOffsetIso(options.verifiedAtIso, 'verifiedAt')!
    : formatEpochAsIstIso(nowMs);

  const eventId = computeCanonicalEventId(eventName, scripCode, filingId);
  const companyName = String(filing.companyName ?? filing.SLONGNAME ?? `BSE ${scripCode}`).trim().slice(0, 180);
  const headline = String(filing.subject ?? filing.NEWSSUB ?? 'Corporate filing').trim().slice(0, 500);
  const category = String(filing.category || (eventName === 'bse.result.verified' ? 'RESULTS' : 'OTHER'))
    .trim()
    .toUpperCase()
    .slice(0, 64);
  const sourceUrl = normalizeOfficialFilingUrl(filing.pdfLink ?? filing.pdfUrl ?? filing.attachmentUrl ?? filing.sourceUrl);

  return {
    eventId,
    name: eventName,
    timestamp: verifiedAt,
    cursor: null,
    data: {
      filingId,
      scripCode,
      companyName,
      category,
      headline,
      exchangePublishedAt: official.exchangePublishedAt,
      exchangePublishedAtRaw: official.exchangePublishedAtRaw,
      exchangePublishedAtSource: official.exchangePublishedAtSource,
      exchangePublishedAtPrecision: official.exchangePublishedAtPrecision,
      sourceObservedAt: official.sourceObservedAt,
      ingestedAt: official.ingestedAt,
      sourceUrl,
    },
  };
}

// ============================================================================
// Signed Webhook Delivery Contract (Staging / Disabled-by-default Feature Flag)
// Mirrors offline fixture `test_filing_event.py` exact signing & header format.
// ============================================================================

export function signWebhookPayload(
  secret: Buffer | string,
  eventId: string,
  timestampSec: number,
  body: Buffer | string
): string {
  const key = Buffer.isBuffer(secret) ? secret : Buffer.from(secret, 'utf8');
  const bodyBuf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
  const prefix = Buffer.from(`${eventId}.${timestampSec}.`, 'utf8');
  const signed = Buffer.concat([prefix, bodyBuf]);
  const digest = createHmac('sha256', key).update(signed).digest('base64');
  return `v1,${digest}`;
}

export function buildSignedWebhookRequest(
  event: CanonicalFilingEventPayload,
  secret: Buffer | string,
  subscriptionId: string,
  signedAtSec: number = Math.floor(Date.now() / 1000)
): { headers: Record<string, string>; body: Buffer } {
  const body = Buffer.from(JSON.stringify(event), 'utf8');
  const signature = signWebhookPayload(secret, event.eventId, signedAtSec, body);
  return {
    headers: {
      'Content-Type': 'application/json',
      'webhook-id': event.eventId,
      'webhook-timestamp': String(signedAtSec),
      'webhook-signature': signature,
      'X-MCP-Subscription-Id': subscriptionId,
    },
    body,
  };
}

export function verifySignedWebhookRequest(
  headers: Record<string, string | undefined>,
  body: Buffer | string,
  secret: Buffer | string,
  options: { nowSec?: number; toleranceSec?: number } = {}
): { valid: boolean; reason?: string } {
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const toleranceSec = options.toleranceSec ?? 300;
  const eventId = headers['webhook-id'] || headers['Webhook-Id'] || '';
  const tsRaw = headers['webhook-timestamp'] || headers['Webhook-Timestamp'] || '';
  const sig = headers['webhook-signature'] || headers['Webhook-Signature'] || '';
  if (!eventId || !tsRaw || !sig) {
    return { valid: false, reason: 'missing_signature_headers' };
  }
  const ts = Number(tsRaw);
  if (!Number.isSafeInteger(ts) || Math.abs(nowSec - ts) > toleranceSec) {
    return { valid: false, reason: 'stale_or_invalid_timestamp' };
  }
  const expected = signWebhookPayload(secret, eventId, ts, body);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(sig, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { valid: false, reason: 'invalid_signature' };
  }
  return { valid: true };
}

function isPrivateOrReservedIp(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (isIP(clean) === 4) {
    const parts = clean.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    return false;
  }
  if (isIP(clean) === 6) {
    return (
      clean === '::1' ||
      clean === '::' ||
      clean.startsWith('fc') ||
      clean.startsWith('fd') ||
      clean.startsWith('fe80') ||
      clean.startsWith('::ffff:')
    );
  }
  return false;
}

/**
 * Strict anti-SSRF validator for staging MCP Events webhook callbacks.
 * No arbitrary user URLs are ever permitted; destination host MUST be in the explicit allowlist.
 */
export function validateWebhookCallbackUrl(rawUrl: string, allowlistedHosts: readonly string[]): string {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new Error('Invalid webhook callback URL');
  }
  if (u.protocol !== 'https:') throw new Error('Webhook callback must use HTTPS');
  if (u.username || u.password || u.hash) throw new Error('Webhook callback URL must not include credentials or hash');
  if (u.port && u.port !== '443') throw new Error('Webhook callback must use standard HTTPS port 443');

  const host = u.hostname.toLowerCase();
  if (!host || !host.includes('.') || isIP(host) || isPrivateOrReservedIp(host)) {
    throw new Error('Webhook callback host must be a public domain');
  }
  if (/(^|\.)(localhost|local|internal|invalid|lan|home|arpa)$/i.test(host)) {
    throw new Error('Webhook callback host is reserved');
  }

  const normalizedAllowlist = allowlistedHosts.map(h => h.trim().toLowerCase()).filter(Boolean);
  if (normalizedAllowlist.length === 0) {
    throw new Error('No webhook callback hosts are allowlisted');
  }
  const permitted = normalizedAllowlist.some(allowed =>
    allowed.startsWith('*.')
      ? host.endsWith(allowed.slice(1)) && host.length > allowed.length - 1
      : host === allowed
  );
  if (!permitted) {
    throw new Error('Webhook callback host is not in the explicit allowlist');
  }
  return u.href;
}

/**
 * Staging MCP Events push webhook prototype is STRICTLY disabled by default.
 * Requires explicit opt-in env flag AND explicit host allowlist.
 */
export function isMcpFilingEventsPushEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.MCP_FILING_EVENTS_PUSH_ENABLED !== 'true') return false;
  const hosts = String(env.MCP_FILING_EVENTS_ALLOWED_HOSTS || '')
    .split(',')
    .map(h => h.trim())
    .filter(Boolean);
  return hosts.length > 0;
}
