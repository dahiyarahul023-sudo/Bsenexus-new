import { isBseFiling } from './filingSource';

export type FilingExchange = 'BSE' | 'NSE' | 'MIXED' | 'UNKNOWN';
export type ExchangePublishedAtSource =
  | 'bse_submission'
  | 'bse_dt_tm'
  | 'bse_news_dt'
  | 'bse_stored'
  | 'nse_published'
  | 'unknown';
export type ExchangePublishedAtPrecision = 'second' | 'minute' | 'date' | 'unknown';

export interface OfficialTimestampMetadata {
  exchange: FilingExchange;
  exchangePublishedAt: string | null;
  exchangePublishedAtMs: number | null;
  exchangePublishedAtRaw: string | null;
  exchangePublishedAtSource: ExchangePublishedAtSource;
  exchangePublishedAtPrecision: ExchangePublishedAtPrecision;
  sourceObservedAt: string | null;
  ingestedAt: string | null;
}

export interface FormattedOfficialFilingTime {
  exchange: FilingExchange;
  isBse: boolean;
  isAvailable: boolean;
  label: string;
  displayText: string;
  fullWithLabel: string;
  relativeText: string;
  iso: string | null;
  precision: ExchangePublishedAtPrecision;
  source: ExchangePublishedAtSource;
}

const IST_OFFSET_MS = 19_800_000; // +05:30 fixed
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || year < 1990 || year > 2100) return false;
  if (!Number.isInteger(month) || month < 1 || month > 12) return false;
  if (!Number.isInteger(day) || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function isValidClock(hh: number, mm: number, ss: number): boolean {
  return (
    Number.isInteger(hh) && hh >= 0 && hh <= 23 &&
    Number.isInteger(mm) && mm >= 0 && mm <= 59 &&
    Number.isInteger(ss) && ss >= 0 && ss <= 59
  );
}

export function formatEpochAsIstIso(epochMs: number): string {
  const ist = new Date(epochMs + IST_OFFSET_MS);
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  const y = ist.getUTCFullYear();
  const m = pad(ist.getUTCMonth() + 1);
  const d = pad(ist.getUTCDate());
  const hh = pad(ist.getUTCHours());
  const mm = pad(ist.getUTCMinutes());
  const ss = pad(ist.getUTCSeconds());
  return `${y}-${m}-${d}T${hh}:${mm}:${ss}+05:30`;
}

/**
 * Validates that a non-null ISO 8601 timestamp carries an explicit timezone offset
 * (`Z` or `+HH:MM` / `-HH:MM`). Rejects naive timestamps without offset to match
 * the strict event contract and prevent double IST conversion.
 */
export function assertExplicitOffsetIso(value: string | null | undefined, fieldName = 'exchangePublishedAt'): string | null {
  if (value === null || value === undefined || value === '') return null;
  const str = String(value).trim();
  const match = str.match(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:\d{2})$/i
  );
  if (!match) {
    throw new Error(`Exchange offset missing or malformed ISO 8601 timestamp for ${fieldName}`);
  }
  const [, yStr, mStr, dStr, hhStr, mmStr, ssStr = '00'] = match;
  const y = Number(yStr), m = Number(mStr), d = Number(dStr);
  const hh = Number(hhStr), mm = Number(mmStr), ss = Number(ssStr);
  if (!isValidCalendarDate(y, m, d) || !isValidClock(hh, mm, ss)) {
    throw new Error(`Invalid calendar date/time in ${fieldName}`);
  }
  const parsed = Date.parse(str);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Unparseable ISO 8601 timestamp for ${fieldName}`);
  }
  return str;
}

export function detectFilingExchange(item: any): FilingExchange {
  if (!item || typeof item !== 'object') return 'UNKNOWN';
  const explicit = String(item.exchange || item.sourceExchange || '').trim().toUpperCase();
  if (explicit === 'BSE' || explicit === 'NSE' || explicit === 'MIXED') return explicit;

  const id = String(item.NEWSID || item.newsId || item.id || '');
  const source = String(item._source || item.source || '');
  const url = String(item.pdfLink || item.pdfUrl || item.attachmentUrl || item.ATTACHMENTNAME || '');
  const scrip = String(item.scrip_cd || item.scripCode || item.SCRIP_CD || '').trim();

  const looksNse =
    /^(?:corp_)?nse_/i.test(id) ||
    /^NSE(?:_|\b)/i.test(source) ||
    /^https?:\/\/(?:nsearchives|archives|www)\.nseindia\.com(?:\/|$)/i.test(url);
  const looksBse =
    /^BSE(?:_|\b)/i.test(source) ||
    /^https?:\/\/(?:www\.|api\.)?bseindia\.com(?:\/|$)/i.test(url) ||
    (/^\d{6}$/.test(scrip) && isBseFiling(item));

  if (looksNse && looksBse) return 'MIXED';
  if (looksNse) return 'NSE';
  if (looksBse) return 'BSE';
  return 'UNKNOWN';
}

interface ParsedOfficialValue {
  iso: string;
  ms: number;
  precision: ExchangePublishedAtPrecision;
}

/**
 * Parses an official exchange publication string without double IST conversion.
 * - Explicit offset (`Z` or `+HH:MM` / `-HH:MM`): preserves exact instant and converts to IST ISO (+05:30).
 * - Native BSE exchange string (no offset, e.g., `2026-12-07T14:10:20`, `07-12-2026 14:10:20`, `07 Dec 2026 02:10:20 PM`):
 *   interprets ONCE as Asia/Kolkata (+05:30) when `allowNativeIst` is true.
 * - Rejects impossible dates (e.g., 2026-02-30) and future meeting dates (> now + 120s).
 */
export function parseOfficialExchangeTimestamp(
  raw: unknown,
  options: { allowNativeIst?: boolean; nowMs?: number } = {}
): ParsedOfficialValue | null {
  if (raw === null || raw === undefined) return null;
  const allowNativeIst = options.allowNativeIst !== false;
  const nowMs = options.nowMs ?? Date.now();

  if (typeof raw === 'number') {
    // Numeric epochs lack provenance/precision; only accept positive finite timestamps if explicitly passed
    return null;
  }

  const str = String(raw).trim();
  if (!str) return null;

  // 1. ISO 8601 WITH explicit timezone offset (Z or +/-HH:MM or +/-HHMM)
  const isoWithTz = str.match(
    /^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})$/i
  );
  if (isoWithTz) {
    const [, yStr, mStr, dStr, hhStr, mmStr, ssStr, , tzRaw] = isoWithTz;
    const y = Number(yStr), m = Number(mStr), d = Number(dStr);
    const hh = Number(hhStr), mm = Number(mmStr), ss = Number(ssStr ?? '0');
    if (!isValidCalendarDate(y, m, d) || !isValidClock(hh, mm, ss)) return null;
    const tzNorm = tzRaw.toUpperCase() === 'Z'
      ? 'Z'
      : tzRaw.includes(':') ? tzRaw : `${tzRaw.slice(0, 3)}:${tzRaw.slice(3)}`;
    const normalizedInput = `${yStr}-${mStr}-${dStr}T${hhStr}:${mmStr}:${ssStr ?? '00'}${tzNorm}`;
    const ms = Date.parse(normalizedInput);
    if (!Number.isFinite(ms) || ms <= 0 || ms > nowMs + 120_000) return null;
    const precision: ExchangePublishedAtPrecision = ssStr !== undefined ? 'second' : 'minute';
    // Keep exact instant as +05:30 ISO (no double conversion)
    return {
      iso: tzNorm === '+05:30' && ssStr !== undefined ? normalizedInput : formatEpochAsIstIso(ms),
      ms,
      precision,
    };
  }

  if (!allowNativeIst) return null;

  // 2. Native BSE ISO without timezone offset: YYYY-MM-DDTHH:mm(:ss)?(.ms)?
  const isoLocal = str.match(
    /^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/
  );
  if (isoLocal) {
    const [, yStr, mStr, dStr, hhStr, mmStr, ssStr] = isoLocal;
    const y = Number(yStr), m = Number(mStr), d = Number(dStr);
    const hh = Number(hhStr), mm = Number(mmStr), ss = Number(ssStr ?? '0');
    if (!isValidCalendarDate(y, m, d) || !isValidClock(hh, mm, ss)) return null;
    const iso = `${yStr}-${mStr}-${dStr}T${hhStr}:${mmStr}:${ssStr ?? '00'}+05:30`;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms) || ms <= 0 || ms > nowMs + 120_000) return null;
    return { iso, ms, precision: ssStr !== undefined ? 'second' : 'minute' };
  }

  // 3. DD/MM/YYYY or DD-MM-YYYY with optional HH:mm(:ss)? (AM|PM)?
  const dmy = str.match(
    /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?)?$/i
  );
  if (dmy) {
    const [, dStr, mStr, yStr, hhStr, mmStr, ssStr, ampm] = dmy;
    const y = Number(yStr), m = Number(mStr), d = Number(dStr);
    if (!isValidCalendarDate(y, m, d)) return null;
    let hh = hhStr !== undefined ? Number(hhStr) : 0;
    const mm = mmStr !== undefined ? Number(mmStr) : 0;
    const ss = ssStr !== undefined ? Number(ssStr) : 0;
    if (ampm) {
      if (hh < 1 || hh > 12) return null;
      if (ampm.toUpperCase() === 'PM' && hh < 12) hh += 12;
      if (ampm.toUpperCase() === 'AM' && hh === 12) hh = 0;
    }
    if (!isValidClock(hh, mm, ss)) return null;
    const pad = (n: number) => String(n).padStart(2, '0');
    const iso = `${yStr}-${pad(m)}-${pad(d)}T${pad(hh)}:${pad(mm)}:${pad(ss)}+05:30`;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms) || ms <= 0 || ms > nowMs + 120_000) return null;
    const precision: ExchangePublishedAtPrecision =
      hhStr === undefined ? 'date' : ssStr !== undefined ? 'second' : 'minute';
    return { iso, ms, precision };
  }

  // 4. Text month: "07 Dec 2026 02:10:20 PM" or "07-Dec-2026 14:10:20"
  const textMonth = str.match(
    /^(\d{1,2})[\s\-]+([A-Za-z]{3,9})[\s\-]+(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?)?$/i
  );
  if (textMonth) {
    const [, dStr, monthName, yStr, hhStr, mmStr, ssStr, ampm] = textMonth;
    const mIdx = MONTHS.indexOf(monthName.toLowerCase().slice(0, 3));
    if (mIdx < 0) return null;
    const y = Number(yStr), m = mIdx + 1, d = Number(dStr);
    if (!isValidCalendarDate(y, m, d)) return null;
    let hh = hhStr !== undefined ? Number(hhStr) : 0;
    const mm = mmStr !== undefined ? Number(mmStr) : 0;
    const ss = ssStr !== undefined ? Number(ssStr) : 0;
    if (ampm) {
      if (hh < 1 || hh > 12) return null;
      if (ampm.toUpperCase() === 'PM' && hh < 12) hh += 12;
      if (ampm.toUpperCase() === 'AM' && hh === 12) hh = 0;
    }
    if (!isValidClock(hh, mm, ss)) return null;
    const pad = (n: number) => String(n).padStart(2, '0');
    const iso = `${yStr}-${pad(m)}-${pad(d)}T${pad(hh)}:${pad(mm)}:${pad(ss)}+05:30`;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms) || ms <= 0 || ms > nowMs + 120_000) return null;
    const precision: ExchangePublishedAtPrecision =
      hhStr === undefined ? 'date' : ssStr !== undefined ? 'second' : 'minute';
    return { iso, ms, precision };
  }

  // 5. Date-only YYYY-MM-DD (treated as date precision only — never claims seconds)
  const dateOnly = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) {
    const [, yStr, mStr, dStr] = dateOnly;
    const y = Number(yStr), m = Number(mStr), d = Number(dStr);
    if (!isValidCalendarDate(y, m, d)) return null;
    const iso = `${yStr}-${mStr}-${dStr}T00:00:00+05:30`;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms) || ms <= 0 || ms > nowMs + 120_000) return null;
    return { iso, ms, precision: 'date' };
  }

  return null;
}

function toOptionalIso(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    const ms = value < 10_000_000_000 ? value * 1000 : value;
    return formatEpochAsIstIso(ms);
  }
  const str = String(value).trim();
  if (!str) return null;
  if (/^\d{10,13}$/.test(str)) {
    const n = Number(str);
    const ms = str.length === 10 ? n * 1000 : n;
    return Number.isFinite(ms) && ms > 0 ? formatEpochAsIstIso(ms) : null;
  }
  const parsed = Date.parse(str);
  return Number.isFinite(parsed) && parsed > 0 ? formatEpochAsIstIso(parsed) : null;
}

/**
 * Resolves the additive official timestamp contract from a raw or stored filing record.
 * NEVER promotes `fetched_at`, `ingestedAt`, `sourceObservedAt`, or a future `meetingDate`
 * into `exchangePublishedAt`.
 */
export function resolveOfficialFilingTimestamps(
  item: any,
  options: { nowMs?: number } = {}
): OfficialTimestampMetadata {
  const nowMs = options.nowMs ?? Date.now();
  const exchange = detectFilingExchange(item);
  const sourceObservedAt = toOptionalIso(item?.sourceObservedAt ?? item?._sourceObservedAt ?? null);
  const ingestedAt = toOptionalIso(item?.ingestedAt ?? item?.fetched_at ?? null);

  // If the record already carries a valid canonical `exchangePublishedAt` with explicit offset, honor it directly.
  if (typeof item?.exchangePublishedAt === 'string' && item.exchangePublishedAt.trim()) {
    const parsedExplicit = parseOfficialExchangeTimestamp(item.exchangePublishedAt, {
      allowNativeIst: false,
      nowMs,
    });
    if (parsedExplicit) {
      const precision: ExchangePublishedAtPrecision =
        item.exchangePublishedAtPrecision && ['second', 'minute', 'date', 'unknown'].includes(item.exchangePublishedAtPrecision)
          ? item.exchangePublishedAtPrecision
          : parsedExplicit.precision;
      const source: ExchangePublishedAtSource =
        item.exchangePublishedAtSource &&
        ['bse_submission', 'bse_dt_tm', 'bse_news_dt', 'bse_stored', 'nse_published', 'unknown'].includes(item.exchangePublishedAtSource)
          ? item.exchangePublishedAtSource
          : exchange === 'NSE'
            ? 'nse_published'
            : 'bse_stored';
      return {
        exchange,
        exchangePublishedAt: parsedExplicit.iso,
        exchangePublishedAtMs: parsedExplicit.ms,
        exchangePublishedAtRaw:
          typeof item.exchangePublishedAtRaw === 'string' && item.exchangePublishedAtRaw.trim()
            ? item.exchangePublishedAtRaw.trim()
            : item.exchangePublishedAt.trim(),
        exchangePublishedAtSource: source,
        exchangePublishedAtPrecision: precision,
        sourceObservedAt,
        ingestedAt,
      };
    }
  }

  // Otherwise inspect official exchange fields in strict provenance priority order.
  // Never inspect fetched_at, ingestedAt, _sourceObservedAt, or meetingDate.
  const candidates: Array<{ raw: unknown; source: ExchangePublishedAtSource }> = [
    { raw: item?.News_submission_dt, source: 'bse_submission' },
    { raw: item?.DT_TM ?? item?.dt_tm, source: 'bse_dt_tm' },
    { raw: item?.NEWS_DT, source: 'bse_news_dt' },
    { raw: item?.exchangePublishedAtRaw, source: exchange === 'NSE' ? 'nse_published' : 'bse_stored' },
    {
      raw: item?.bseTime,
      source: exchange === 'NSE' ? 'nse_published' : 'bse_stored',
    },
    {
      raw: item?.resultDeclarationTime,
      source: exchange === 'NSE' ? 'nse_published' : 'bse_stored',
    },
  ];

  // Guard: legacy saveAnnouncementsBatch previously overwrote `bseTime` with `new Date(fetched_at).toISOString()`
  // when the original bseTime was a future meeting date. Detect and refuse to mislabel that as official BSE time!
  const fetchedMs = typeof item?.fetched_at === 'number' ? item.fetched_at : 0;
  const hasMeetingDateOverwrite =
    Boolean(item?.meetingDate) &&
    typeof item?.bseTime === 'string' &&
    fetchedMs > 0 &&
    Math.abs(Date.parse(item.bseTime) - fetchedMs) <= 2000;

  for (const candidate of candidates) {
    if (candidate.raw === null || candidate.raw === undefined) continue;
    const rawStr = String(candidate.raw).trim();
    if (!rawStr) continue;
    if (candidate.raw === item?.bseTime && hasMeetingDateOverwrite) continue;

    const parsed = parseOfficialExchangeTimestamp(rawStr, { allowNativeIst: true, nowMs });
    if (parsed) {
      return {
        exchange,
        exchangePublishedAt: parsed.iso,
        exchangePublishedAtMs: parsed.ms,
        exchangePublishedAtRaw: rawStr,
        exchangePublishedAtSource: candidate.source,
        exchangePublishedAtPrecision: parsed.precision,
        sourceObservedAt,
        ingestedAt,
      };
    }
  }

  return {
    exchange,
    exchangePublishedAt: null,
    exchangePublishedAtMs: null,
    exchangePublishedAtRaw: null,
    exchangePublishedAtSource: 'unknown',
    exchangePublishedAtPrecision: 'unknown',
    sourceObservedAt,
    ingestedAt,
  };
}

function formatIstParts(epochMs: number, includeSeconds: boolean, includeTime: boolean): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: includeTime ? '2-digit' : undefined,
    minute: includeTime ? '2-digit' : undefined,
    second: includeTime && includeSeconds ? '2-digit' : undefined,
    hour12: true,
  }).formatToParts(new Date(epochMs));

  const get = (type: string) => parts.find(p => p.type === type)?.value || '';
  const datePart = `${get('day')} ${get('month')} ${get('year')}`;
  if (!includeTime) return datePart;

  const period = get('dayPeriod').toUpperCase();
  const timePart = includeSeconds
    ? `${get('hour')}:${get('minute')}:${get('second')} ${period}`
    : `${get('hour')}:${get('minute')} ${period}`;
  return `${datePart}, ${timePart} IST`;
}

function formatRelativeFromOfficialMs(epochMs: number, precision: ExchangePublishedAtPrecision, nowMs: number): string {
  const diffMs = nowMs - epochMs;
  if (precision === 'date') {
    return formatIstParts(epochMs, false, false);
  }
  if (diffMs >= 0 && diffMs < 60 * 60 * 1000) {
    const mins = Math.floor(diffMs / 60_000);
    return mins < 1 ? 'Just now' : `${mins}m ago`;
  }
  const istNow = new Date(nowMs + IST_OFFSET_MS);
  const istTarget = new Date(epochMs + IST_OFFSET_MS);
  const sameDay =
    istNow.getUTCFullYear() === istTarget.getUTCFullYear() &&
    istNow.getUTCMonth() === istTarget.getUTCMonth() &&
    istNow.getUTCDate() === istTarget.getUTCDate();
  const istYest = new Date(nowMs - 86_400_000 + IST_OFFSET_MS);
  const isYesterday =
    istYest.getUTCFullYear() === istTarget.getUTCFullYear() &&
    istYest.getUTCMonth() === istTarget.getUTCMonth() &&
    istYest.getUTCDate() === istTarget.getUTCDate();

  const includeSeconds = precision === 'second';
  const timeParts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    second: includeSeconds ? '2-digit' : undefined,
    hour12: true,
  }).formatToParts(new Date(epochMs));
  const get = (t: string) => timeParts.find(p => p.type === t)?.value || '';
  const timeStr = includeSeconds
    ? `${get('hour')}:${get('minute')}:${get('second')} ${get('dayPeriod').toUpperCase()} IST`
    : `${get('hour')}:${get('minute')} ${get('dayPeriod').toUpperCase()} IST`;

  if (sameDay) return timeStr;
  if (isYesterday) return `Yesterday ${timeStr}`;

  const shortDate = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
  }).format(new Date(epochMs));
  return `${shortDate} · ${timeStr}`;
}

/**
 * Unified official publication display formatter for Feed, Filing Detail, Watchlist Results,
 * Calendar confirmed filings, and MCP responses.
 */
export function formatOfficialFilingTime(
  item: any,
  options: { nowMs?: number } = {}
): FormattedOfficialFilingTime {
  const nowMs = options.nowMs ?? Date.now();
  const meta = resolveOfficialFilingTimestamps(item, { nowMs });
  const isBse = meta.exchange === 'BSE';
  const label =
    meta.exchange === 'BSE'
      ? 'Published on BSE'
      : meta.exchange === 'NSE'
        ? 'Published on NSE'
        : 'Exchange published';
  const unavailableText =
    meta.exchange === 'BSE'
      ? 'BSE time unavailable'
      : meta.exchange === 'NSE'
        ? 'NSE time unavailable'
        : 'Exchange time unavailable';

  if (!meta.exchangePublishedAt || meta.exchangePublishedAtMs === null) {
    return {
      exchange: meta.exchange,
      isBse,
      isAvailable: false,
      label,
      displayText: unavailableText,
      fullWithLabel: unavailableText,
      relativeText: unavailableText,
      iso: null,
      precision: 'unknown',
      source: meta.exchangePublishedAtSource,
    };
  }

  const includeTime = meta.exchangePublishedAtPrecision !== 'date';
  const includeSeconds = meta.exchangePublishedAtPrecision === 'second';
  const displayText = formatIstParts(meta.exchangePublishedAtMs, includeSeconds, includeTime);
  const relativeText = formatRelativeFromOfficialMs(meta.exchangePublishedAtMs, meta.exchangePublishedAtPrecision, nowMs);

  return {
    exchange: meta.exchange,
    isBse,
    isAvailable: true,
    label,
    displayText,
    fullWithLabel: `${label}: ${displayText}`,
    relativeText,
    iso: meta.exchangePublishedAt,
    precision: meta.exchangePublishedAtPrecision,
    source: meta.exchangePublishedAtSource,
  };
}
