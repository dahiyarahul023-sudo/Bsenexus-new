import { exchangeMillis } from './publicCards.js';
import { formatFullDateTime } from '../../src/utils/timeFormat.js';

export interface EditorialPilotFiling {
  id: string;
  /** Optional explicit filing newsId allowlist (including env override). */
  knownNewsIds: string[];
  symbol: string;
  scripCode: string;
  companyName: string;
  disclosureCategory: string;
  /** Exact, editorial-reviewed visible summary (no request-time model call). */
  approvedSummary: string;
  /** Concise page title without repeating issuer name. */
  conciseEventTitle: string;
  /** Specific anchor text used when linking from the company hub (/company/:symbol). */
  hubAnchorText: string;
  /** Exact BSE exchange publication ISO timestamp (IST +05:30). */
  exchangePublishedIso: string;
  /** Human-readable exact exchange publication time as stored on BSE. */
  exchangePublishedDisplay: string;
  /** Explicit provenance note distinguishing BSE publication time from order/ingestion times. */
  timestampDistinctionNote: string;
  /** Primary source caveat keeping the official exchange PDF authoritative. */
  primarySourceNote: string;
  /** Editorial review gate: only approved pilot pages become indexable exceptions. */
  editorialApproved: boolean;
  /** Match predicate for locating this specific filing without touching unrelated archive rows. */
  matchesAnnouncement: (announcement: any, newsId: string) => boolean;
}

const HOT_FILING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const FUTURE_TOLERANCE_MS = 120 * 1000;

function envPilotIds(key: string): string[] {
  const raw = String(process.env[key] || '').trim();
  if (!raw) return [];
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

export const RELIANCE_DEC1_GST_PILOT: EditorialPilotFiling = {
  id: 'reliance-dec1-2026-gst-order',
  knownNewsIds: [
    '52d19207-c243-4ba8-8d6a-8083f6d41a0b',
    ...envPilotIds('PILOT_RELIANCE_GST_FILING_ID'),
  ],
  symbol: 'RELIANCE',
  scripCode: '500325',
  companyName: 'Reliance Industries Ltd',
  disclosureCategory: 'SEBI Reg 30 Disclosure',
  approvedSummary:
    'Reliance Industries disclosed that it received a ₹1.40 crore GST penalty order relating to alleged incorrect availment of input-tax credit. The company said it intends to appeal.',
  conciseEventTitle: '₹1.40 Cr GST Penalty Order (Reg 30) — Reliance Industries',
  hubAnchorText: 'Reliance Industries ₹1.40 Cr GST penalty order disclosure (1 Dec 2026)',
  exchangePublishedIso: '2026-12-01T16:23:50+05:30',
  exchangePublishedDisplay: '01 Dec 2026, 04:23:50 PM IST',
  timestampDistinctionNote:
    'Exchange publication timestamp (BSE entry: 01 Dec 2026, 4:23:50 PM IST). Distinct from the GST order date, company notification time, and Bsenexus ingestion time.',
  primarySourceNote:
    'The official exchange-hosted PDF is the primary source; this editorial summary is provided for quick context and retains the issuer’s “alleged” qualification.',
  editorialApproved: process.env.PILOT_FILING_INDEX_ENABLED !== 'false',
  matchesAnnouncement(announcement: any, newsId: string): boolean {
    if (!announcement) return false;
    const cleanId = String(newsId || announcement.id || announcement.newsId || '').trim();
    const configuredIds = [
      ...this.knownNewsIds,
      ...envPilotIds('PILOT_RELIANCE_GST_FILING_ID'),
    ];
    if (cleanId && configuredIds.includes(cleanId)) {
      return true;
    }

    const scrip = String(announcement.scripCode || announcement.scrip_cd || announcement.SCRIP_CD || '').trim();
    const sym = String(announcement.symbol || announcement.scrip_id || '').trim().toUpperCase();
    const isReliance = scrip === '500325' || sym === 'RELIANCE';
    if (!isReliance) return false;

    const pubTs = exchangeMillis(announcement.bseTime);
    if (!pubTs) return false;

    // Dec 1, 2026 16:23:50 IST = 2026-12-01T10:53:50Z.
    // Match strictly within the exact Dec 1 2026 16:20–16:28 IST window so no other
    // Reliance disclosure or unrelated archive page is ever matched.
    const targetMs = Date.parse('2026-12-01T16:23:50+05:30');
    const withinExactWindow = Math.abs(pubTs - targetMs) <= 5 * 60 * 1000;
    if (!withinExactWindow) return false;

    const text = [
      announcement.subject,
      announcement.NEWSSUB,
      announcement.details,
      announcement.headline,
      announcement.category,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    return (
      text.includes('regulation 30') ||
      text.includes('reg 30') ||
      text.includes('gst') ||
      text.includes('penalty') ||
      text.includes('litigation') ||
      text.includes('order')
    );
  },
};

export const EDITORIAL_PILOT_FILINGS: readonly EditorialPilotFiling[] = [
  RELIANCE_DEC1_GST_PILOT,
];

export function matchEditorialPilotFiling(announcement: any, newsId: string): EditorialPilotFiling | null {
  if (!announcement) return null;
  for (const pilot of EDITORIAL_PILOT_FILINGS) {
    if (pilot.matchesAnnouncement(announcement, newsId)) {
      return pilot;
    }
  }
  return null;
}

export function getPilotFilingsForSymbol(symbol: string): EditorialPilotFiling[] {
  const upper = String(symbol || '').trim().toUpperCase();
  if (!upper) return [];
  return EDITORIAL_PILOT_FILINGS.filter((p) => p.symbol === upper);
}

export interface FilingIndexabilityDecision {
  indexable: boolean;
  robots: string;
  reason: 'test_or_invalid' | 'editorial_pilot' | 'recent_hot_filing' | 'archive_or_incomplete';
  pilot: EditorialPilotFiling | null;
  pubTs: number;
  lastmodDate: string | null;
}

const INDEX_FOLLOW_ROBOTS = 'index, follow, max-snippet:-1, max-image-preview:large, max-video-preview:-1';

function hasExchangePdfField(announcement: any): boolean {
  const raw = String(
    announcement?.pdfLink ||
      announcement?.pdfUrl ||
      announcement?.attachmentUrl ||
      announcement?.ATTACHMENTNAME ||
      ''
  ).trim();
  return raw.length > 0;
}

/**
 * Single shared indexability policy used by filing HTML renderers AND `/sitemap-filings-hot.xml`.
 *
 * Guarantees:
 * 1. Users can always read archive filings (HTTP 200) independent of SEO robots directives.
 * 2. Older/generic archive filings (>7 days or missing official PDF/timestamp) stay `noindex, follow`
 *    and are NEVER admitted to any sitemap.
 * 3. Approved editorial pilot filings (e.g. Dec 1 Reliance GST disclosure) are explicitly indexable
 *    without altering unrelated archive rules.
 */
export function evaluateFilingIndexability(
  announcement: any,
  newsId: string,
  now: number = Date.now()
): FilingIndexabilityDecision {
  const cleanId = String(newsId || announcement?.id || announcement?.newsId || '').trim();
  if (!cleanId || cleanId.toLowerCase().includes('batch_test_')) {
    return {
      indexable: false,
      robots: 'noindex, nofollow',
      reason: 'test_or_invalid',
      pilot: null,
      pubTs: 0,
      lastmodDate: null,
    };
  }

  const pubTs = exchangeMillis(announcement?.bseTime);
  const lastmodDate = pubTs > 0 ? new Date(pubTs).toISOString().split('T')[0] : null;
  const pilot = matchEditorialPilotFiling(announcement, cleanId);

  if (pilot && pilot.editorialApproved && process.env.PILOT_FILING_INDEX_ENABLED !== 'false') {
    const pilotTs = pubTs || Date.parse(pilot.exchangePublishedIso);
    return {
      indexable: true,
      robots: INDEX_FOLLOW_ROBOTS,
      reason: 'editorial_pilot',
      pilot,
      pubTs: pilotTs,
      lastmodDate: pilotTs > 0 ? new Date(pilotTs).toISOString().split('T')[0] : null,
    };
  }

  const hasCompany = Boolean(String(announcement?.companyName || announcement?.SLONGNAME || '').trim());
  const hasSubject = Boolean(String(announcement?.subject || announcement?.NEWSSUB || '').trim());
  const hasPdf = hasExchangePdfField(announcement);
  const inHotWindow = pubTs > 0 && pubTs >= now - HOT_FILING_WINDOW_MS && pubTs <= now + FUTURE_TOLERANCE_MS;

  if (hasCompany && hasSubject && hasPdf && inHotWindow) {
    return {
      indexable: true,
      robots: INDEX_FOLLOW_ROBOTS,
      reason: 'recent_hot_filing',
      pilot: null,
      pubTs,
      lastmodDate,
    };
  }

  return {
    indexable: false,
    robots: 'noindex, follow',
    reason: 'archive_or_incomplete',
    pilot,
    pubTs,
    lastmodDate,
  };
}

/**
 * Formats an optional app ingestion timestamp separately from the exchange publication timestamp
 * so crawlers and readers never confuse exchange publication time with ingestion time.
 */
export function formatIngestionTimestamp(announcement: any): string {
  const raw = announcement?.fetched_at || announcement?.ingestedAt;
  if (!raw) return '';
  const ms = typeof raw === 'number' ? raw : Date.parse(String(raw));
  if (!Number.isFinite(ms) || ms <= 0) return '';
  return formatFullDateTime(ms);
}
