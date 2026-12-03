import { adrSnapshotStore } from '../database/adrSnapshotDao.js';
import { ADR_COMPANIES, readAdrSnapshot, type AdrCompany, type AdrQuote, type AdrSnapshot } from '../../src/shared/adr.js';

const nyDay = (time: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(time));
const stamp = (value: unknown) => value instanceof Date ? value.getTime() : typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
/** 16:00 New York, converted with the date's real DST offset. */
export function regularCloseAt(day: string): number {
  const utc = Date.parse(`${day}T20:00:00Z`);
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date(utc)));
  return utc + (16 - hour) * 3600000;
}
export function adrFromChart(company: AdrCompany, result: any, now: number): AdrQuote | null {
  const meta = result?.meta;
  if (meta?.symbol !== company.adrSymbol || meta.currency !== 'USD' || meta.exchangeTimezoneName !== 'America/New_York' || !['NYQ', 'NYSE'].includes(meta.exchangeName)) return null;
  if (!Array.isArray(result.quotes)) return null;
  const suppliedEnd = stamp(meta.currentTradingPeriod?.regular?.end);
  const suppliedDay = Number.isFinite(suppliedEnd) ? nyDay(suppliedEnd) : '';
  const rows = result.quotes.flatMap((row: any) => {
    const time = stamp(row.date);
    if (!Number.isFinite(time) || !Number.isFinite(row.close) || row.close <= 0 || !Number.isFinite(row.volume) || row.volume <= 0) return [];
    const day = nyDay(time);
    const closeAt = day === suppliedDay ? suppliedEnd : regularCloseAt(day);
    // Current-session intraday bars and future/invalid end times are never daily closes.
    if (closeAt + 15 * 60000 > now || closeAt < time || closeAt - time > 9 * 3600000) return [];
    return [{ day, closeAt, close: row.close as number, volume: row.volume as number }];
  }).sort((a: any, b: any) => a.day.localeCompare(b.day));
  const distinct = [...new Map<string, any>(rows.map((row: any) => [row.day, row])).values()];
  if (distinct.length < 2) return null;
  const [previous, last] = distinct.slice(-2);
  if (now - last.closeAt > 7 * 86400000) return null;
  const corporateAction = (result.events?.splits || []).some((event: any) => {
    const time = stamp(event.date);
    return Number.isFinite(time) && nyDay(time) > previous.day && nyDay(time) <= last.day;
  });
  return { ...company, close: last.close, previousClose: previous.close, changePercent: (last.close / previous.close - 1) * 100,
    volume: last.volume, sessionDate: last.day, previousSessionDate: previous.day, sessionCloseAt: last.closeAt,
    currency: 'USD', source: 'Yahoo Finance', sourceUrl: `https://finance.yahoo.com/quote/${company.adrSymbol}/`, corporateAction };
}

// Bound the caller even if an SDK queue or storage implementation ignores cancellation.
async function withDeadline<T>(work: (signal: AbortSignal) => Promise<T>, timeoutMs: number): Promise<T> {
  const controller = new AbortController();
  const timeout = new Error('ADR operation timed out');
  timeout.name = 'TimeoutError';
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(() => work(controller.signal)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => { reject(timeout); controller.abort(timeout); }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function createAdrService(fetchChart: (symbol: string, now: number, signal: AbortSignal) => Promise<unknown>, clock = Date.now,
  store?: { read: () => Promise<unknown>; save: (snapshot: AdrSnapshot) => Promise<void> },
  budgets = { providerMs: 22000, storageMs: 2200 }) {
  let cached: AdrSnapshot | null = null;
  let lastAttempt = 0;
  let pending: Promise<AdrSnapshot> | null = null;
  let hydrated = false;
  let failedBatches = 0;
  async function load(): Promise<AdrSnapshot> {
    const now = clock();
    if (pending) return pending;
    // First failure retries after one minute; repeated failures back off to 15 minutes.
    const ttl = cached?.status === 'ready' && !cached.refreshFailed ? 5 * 60000 : Math.min(15 * 60000, 60000 * 2 ** Math.max(0, failedBatches - 1));
    if (cached && now - lastAttempt < ttl) return readAdrSnapshot(cached, now)!;
    lastAttempt = now;
    pending = (async () => {
      // Restore the last-good snapshot in parallel with source checks so their
      // deadlines don't add together when the origin starts cold.
      const restore = !hydrated && store ? (async () => {
        try {
          const saved = readAdrSnapshot(await withDeadline(() => store.read(), budgets.storageMs), now);
          if (saved?.items.length && !cached?.items.length) cached = { ...saved, refreshFailed: true };
          hydrated = true;
        } catch { console.warn('[ADR] Saved snapshot read unavailable'); }
      })() : Promise.resolve();
      const source = Promise.allSettled(ADR_COMPANIES.map(async company =>
        adrFromChart(company, await withDeadline(signal => fetchChart(company.adrSymbol, now, signal), budgets.providerMs), now)));
      const [results] = await Promise.all([source, restore]);
      const items = results.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
      const failures = results.flatMap((result, index) => result.status === 'fulfilled' && result.value ? [] : [{
        symbol: ADR_COMPANIES[index].adrSymbol,
        reason: result.status === 'rejected' && result.reason instanceof Error ? result.reason.name : 'InvalidChart',
      }]);
      if (failures.length) console.warn('[ADR] Incomplete source batch', { failures });
      // Retain missing symbols on partial success, never downgrade a newer session.
      const merged = new Map((cached?.items || []).map(item => [item.adrSymbol, item]));
      let olderSource = false;
      for (const item of items) {
        if (!merged.has(item.adrSymbol) || merged.get(item.adrSymbol)!.sessionDate <= item.sessionDate) merged.set(item.adrSymbol, item);
        else olderSource = true;
      }
      const unconfirmed = failures.length > 0 || olderSource;
      failedBatches = unconfirmed ? failedBatches + 1 : 0;
      const checkedAt = unconfirmed && cached?.items.length ? cached.checkedAt : now;
      cached = readAdrSnapshot({ checkedAt, items: [...merged.values()], refreshFailed: unconfirmed }, now)!;
      if (items.length && store) {
        const snapshot = cached;
        try { await withDeadline(() => store.save(snapshot), budgets.storageMs); }
        catch { console.warn('[ADR] Saved snapshot write unavailable'); }
      }
      return cached;
    })().finally(() => { pending = null; });
    return pending;
  }

  // A slow quote batch can finish for the next reader while the page stays responsive.
  async function readWithin(waitMs: number) {
    const batch = load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([batch, new Promise<AdrSnapshot & { refreshing: true }>(resolve => {
        timer = setTimeout(() => {
          const now = clock();
          const saved = readAdrSnapshot(cached, now);
          const snapshot = saved || readAdrSnapshot({ checkedAt: now, items: [] }, now)!;
          resolve({ ...snapshot, refreshFailed: true, refreshing: true });
        }, waitMs);
      })]);
    } finally {
      clearTimeout(timer);
    }
  }
  return { load, readWithin };
}
// Direct Yahoo chart API. The yahoo-finance2 SDK's crumb/cookie negotiation is
// what kept failing from Cloud Run (every batch unavailable while the raw API
// answers fine), so the service now reads the same chart endpoint directly,
// query1 first and query2 as the backup host, and adapts the payload to the
// shape adrFromChart already validates.
const YAHOO_HOSTS = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
const YAHOO_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function adaptYahooChart(json: any) {
  const result = json?.chart?.result?.[0];
  if (!result?.meta || !Array.isArray(result.timestamp) || !Array.isArray(result.indicators?.quote?.[0]?.close)) {
    const error = new Error('Yahoo chart payload incomplete');
    error.name = 'InvalidChart';
    throw error;
  }
  const meta = { ...result.meta };
  const regular = meta.currentTradingPeriod?.regular;
  if (regular && Number.isFinite(regular.end)) {
    meta.currentTradingPeriod = { ...meta.currentTradingPeriod, regular: { ...regular, end: new Date(regular.end * 1000) } };
  }
  const quote = result.indicators.quote[0];
  const quotes = result.timestamp.map((time: number, index: number) => ({
    date: new Date(time * 1000), close: quote.close?.[index], volume: quote.volume?.[index],
  }));
  const rawSplits = result.events?.splits;
  const splits = (Array.isArray(rawSplits) ? rawSplits : Object.values(rawSplits || {}))
    .map((event: any) => ({ date: new Date(event.date * 1000) }));
  return { meta, quotes, events: { splits } };
}

export async function fetchYahooChart(symbol: string, now: number, signal: AbortSignal) {
  const period1 = Math.floor((now - 16 * 86400000) / 1000);
  const period2 = Math.floor(now / 1000);
  let lastError: unknown;
  for (const host of YAHOO_HOSTS) {
    try {
      const response = await fetch(
        `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${period1}&period2=${period2}&interval=1d&events=splits`,
        { signal: AbortSignal.any([AbortSignal.timeout(21000), signal]), headers: { 'User-Agent': YAHOO_UA, Accept: 'application/json' } });
      if (!response.ok) {
        const error = new Error(`Yahoo chart HTTP ${response.status}`);
        error.name = 'HTTPError';
        throw error;
      }
      return adaptYahooChart(await response.json());
    } catch (error) {
      lastError = error;
      if (signal.aborted) throw error;
    }
  }
  throw lastError;
}

const service = createAdrService(fetchYahooChart, Date.now, adrSnapshotStore);
export const getAdrSnapshot = () => service.readWithin(8000);
