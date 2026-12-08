import YahooFinance from 'yahoo-finance2';
import {
  evaluateIndianMarketSession,
  getIstClockParts,
  getMarketScheduleSummary,
  type MarketScheduleSummary,
  type MarketSessionPhase,
} from '../../src/shared/marketTimings.js';

let yfClient: any = null;
function getYF() {
  if (!yfClient) {
    const rawModule = YahooFinance as any;
    const YFClass = rawModule?.default?.default || rawModule?.default || rawModule;
    if (typeof YFClass === 'function') {
      try {
        yfClient = new YFClass({ suppressNotices: ['yahooSurvey'] });
      } catch {
        yfClient = YFClass;
      }
    } else if (typeof rawModule?.quote === 'function') {
      yfClient = rawModule;
    } else {
      yfClient = YFClass;
    }
  }
  return yfClient;
}

export interface MarketIndexItem {
  id: string;
  symbol: string;
  alternateSymbols?: string[];
  name: string;
  category: 'EQUITY_INDEX' | 'VOLATILITY' | 'CURRENCY';
  price: number;
  change: number;
  changePercent: number;
  dayHigh?: number;
  dayLow?: number;
  previousClose?: number;
  currency: string;
  lastUpdated: string;
  /** Exchange or market venue that originated the quote (e.g. 'BSE', 'NSE', 'FX'). */
  exchange?: string;
  /** Exchange-reported quote timestamp when available (separate from provider refresh time). */
  quoteTimestamp?: string;
  /** Timestamp when Bsenexus refreshed this quote from upstream provider. */
  providerRefreshedAt?: string;
  description?: string;
  source?: string;
  stale?: boolean;
}

export interface MarketOverviewData {
  indices: MarketIndexItem[];
  isMarketOpen: boolean;
  marketSession: 'REGULAR' | 'CLOSED' | 'PRE_MARKET' | 'CLOSING_WINDOW_10MIN' | 'POST_MARKET';
  marketPhase?: MarketSessionPhase;
  lastRefreshed: number;
  providerRefreshedAt?: number;
  marketStatusText: string;
  sessionBadge: string;
  stale?: boolean;
  fetchAttemptedAt?: number;
}

/** Successful quote observations are distinct from an attempted source refresh. */
export function buildMarketFreshnessSnapshot(items: MarketIndexItem[], refreshedIds: Set<string>, attemptedAt: number) {
  const indices = items.filter(item=>item.source !== 'UNAVAILABLE').map(item=>({...item,stale:!refreshedIds.has(item.id)}));
  const times=indices.map(item=>Date.parse(item.lastUpdated)).filter(Number.isFinite);
  return {indices,stale:indices.some(item=>item.stale),lastRefreshed:times.length?Math.min(...times):0,fetchAttemptedAt:attemptedAt};
}

// Indian Stock Exchange (NSE/BSE) Official Trading Holidays (Month-Day format MM-DD)
const NSE_BSE_HOLIDAYS_MAP: Record<string, string> = {
  '01-26': 'Republic Day',
  '03-08': 'Mahashivratri',
  '03-25': 'Holi',
  '03-29': 'Good Friday',
  '04-11': 'Id-Ul-Fitr (Ramzan Id)',
  '04-17': 'Shri Ram Navami',
  '04-21': 'Mahavir Jayanti',
  '05-01': 'Maharashtra Day',
  '06-17': 'Bakri Id / Eid ul-Adha',
  '07-17': 'Muharram',
  '08-15': 'Independence Day',
  '09-07': 'Ganesh Chaturthi',
  '10-02': 'Mahatma Gandhi Jayanti',
  '10-12': 'Dussehra',
  '11-01': 'Diwali Laxmi Pujan',
  '11-15': 'Gurunanak Jayanti',
  '12-25': 'Christmas'
};

// Rolling in-memory live state
const ROLLING_INDICES_STATE: MarketIndexItem[] = [
  {
    "id": "sensex",
    "symbol": "^BSESN",
    "name": "SENSEX (BSE 30)",
    "category": "EQUITY_INDEX",
    "currency": "INR",
    "description": "BSE SENSEX 30 Blue-Chips",
    "price": 0,
    "change": 0,
    "changePercent": 0,
    "lastUpdated": "",
    "source": "UNAVAILABLE"
  },
  {
    "id": "nifty50",
    "symbol": "^NSEI",
    "name": "NIFTY 50",
    "category": "EQUITY_INDEX",
    "currency": "INR",
    "description": "NSE Top 50 Benchmark",
    "price": 0,
    "change": 0,
    "changePercent": 0,
    "lastUpdated": "",
    "source": "UNAVAILABLE"
  },
  {
    "id": "banknifty",
    "symbol": "^NSEBANK",
    "name": "BANK NIFTY",
    "category": "EQUITY_INDEX",
    "currency": "INR",
    "description": "Indian Banking Sector Benchmark",
    "price": 0,
    "change": 0,
    "changePercent": 0,
    "lastUpdated": "",
    "source": "UNAVAILABLE"
  },
  {
    "id": "niftymidcap",
    "symbol": "NIFTY_MIDCAP_100.NS",
    "name": "NIFTY MIDCAP",
    "category": "EQUITY_INDEX",
    "currency": "INR",
    "description": "Top 100 Midcap Equities",
    "price": 0,
    "change": 0,
    "changePercent": 0,
    "lastUpdated": "",
    "source": "UNAVAILABLE"
  },
  {
    "id": "indiavix",
    "symbol": "^INDIAVIX",
    "name": "INDIA VIX",
    "category": "VOLATILITY",
    "currency": "POINTS",
    "description": "NSE Volatility & Fear Index",
    "price": 0,
    "change": 0,
    "changePercent": 0,
    "lastUpdated": "",
    "source": "UNAVAILABLE"
  },
  {
    "id": "usdinr",
    "symbol": "INR=X",
    "name": "USD / INR",
    "category": "CURRENCY",
    "currency": "INR",
    "description": "US Dollar to Indian Rupee Exchange Rate",
    "price": 0,
    "change": 0,
    "changePercent": 0,
    "lastUpdated": "",
    "source": "UNAVAILABLE"
  }
];

let cachedMarketData: MarketOverviewData | null = null;
let lastFetchTime = 0;
let inFlightFetchPromise: Promise<MarketOverviewData> | null = null;

// NSE Cookie Session Holder
let nseCookie: string = '';
let nseCookieExpiry = 0;

// Rate-limiting intervals (4 req/min during market, 1 req/min when closed)
const LIVE_MARKET_TTL_MS = 15000; // 15 seconds (4 requests/minute)
const CLOSED_MARKET_TTL_MS = 60000; // 60 seconds (1 request/minute)

export function getMarketSessionStatus(now: Date = new Date()): {
  isMarketOpen: boolean;
  isDerivativesOpen: boolean;
  isCas2Active: boolean;
  session: 'REGULAR' | 'CLOSED' | 'PRE_MARKET' | 'CLOSING_WINDOW_10MIN' | 'POST_MARKET';
  phase: MarketSessionPhase;
  statusText: string;
  sessionBadge: string;
  schedule: MarketScheduleSummary;
} {
  const parts = getIstClockParts(now);
  const holidayName = NSE_BSE_HOLIDAYS_MAP[parts.monthDateKey] || null;
  const evaluated = evaluateIndianMarketSession(now, { holidayName });
  return {
    isMarketOpen: evaluated.isMarketOpen,
    isDerivativesOpen: evaluated.isDerivativesOpen,
    isCas2Active: evaluated.isCas2Active,
    session: evaluated.session,
    phase: evaluated.phase,
    statusText: evaluated.statusText,
    sessionBadge: evaluated.sessionBadge,
    schedule: getMarketScheduleSummary(now),
  };
}

// -------------------------------------------------------------
// 1. Direct Official BSE India API for SENSEX (BSE 30)
// -------------------------------------------------------------
async function fetchDirectBseSensex(): Promise<MarketIndexItem | null> {
  const bseEndpoints = [
    'https://api.bseindia.com/BseIndiaAPI/api/GetSensexDataLive/w',
    'https://api.bseindia.com/BseIndiaAPI/api/GetIndexData/w?index=16'
  ];

  for (const url of bseEndpoints) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);

      const res = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Referer': 'https://www.bseindia.com/',
          'Origin': 'https://www.bseindia.com',
          'Accept': 'application/json, text/plain, */*'
        },
        signal: controller.signal
      });
      clearTimeout(timeout);

      if (res.ok) {
        const data = await res.json();
        const curval = parseFloat(data.curval || data.CurVal || data.currentValue || data.ltp || (Array.isArray(data) && data[0]?.curval));
        if (!isNaN(curval) && curval > 1000) {
          const chg = parseFloat(data.chg || data.Chg || data.change || (Array.isArray(data) && data[0]?.chg) || '0');
          const pChg = parseFloat(data.pChg || data.PChg || data.percentChange || (Array.isArray(data) && data[0]?.pChg) || '0');
          const highRaw = data.high ?? data.High;
          const lowRaw = data.low ?? data.Low;
          const high = highRaw != null ? parseFloat(highRaw) : NaN;
          const low = lowRaw != null ? parseFloat(lowRaw) : NaN;
          const prevClose = parseFloat(data.prevclose || data.PrevClose || (curval - chg));

          const refreshedIso = new Date().toISOString();
          const rawBseTime = data.dttm || data.DT_TM || (Array.isArray(data) && (data[0]?.dttm || data[0]?.DT_TM)) || '';
          const parsedBseTs = rawBseTime ? Date.parse(String(rawBseTime)) : NaN;
          const quoteTimestamp = Number.isFinite(parsedBseTs) ? new Date(parsedBseTs).toISOString() : undefined;

          return {
            id: 'sensex',
            symbol: '^BSESN',
            name: 'SENSEX (BSE 30)',
            category: 'EQUITY_INDEX',
            price: curval,
            change: isNaN(chg) ? 0 : chg,
            changePercent: isNaN(pChg) ? 0 : pChg,
            dayHigh: isNaN(high) ? undefined : high,
            dayLow: isNaN(low) ? undefined : low,
            previousClose: isNaN(prevClose) ? (curval - chg) : prevClose,
            currency: 'INR',
            lastUpdated: refreshedIso,
            exchange: 'BSE',
            quoteTimestamp,
            providerRefreshedAt: refreshedIso,
            description: 'BSE SENSEX 30 Blue-Chips (Official BSE Live Feed)',
            source: 'BSE_OFFICIAL_DIRECT'
          };
        }
      }
    } catch {
      // try next endpoint or fallback
    }
  }

  return null;
}

// -------------------------------------------------------------
// 2. Direct Official NSE India API for NIFTY, BANK NIFTY, MIDCAP, VIX, USDINR
// -------------------------------------------------------------
async function refreshNseSessionCookie(): Promise<string> {
  const now = Date.now();
  if (nseCookie && now < nseCookieExpiry) {
    return nseCookie;
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);

    const res = await fetch('https://www.nseindia.com', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9'
      },
      signal: controller.signal
    });
    clearTimeout(timeout);

    const rawCookies = res.headers.get('set-cookie');
    if (rawCookies) {
      nseCookie = rawCookies.split(',').map(c => c.split(';')[0]).join('; ');
      nseCookieExpiry = now + (10 * 60 * 1000); // 10 min session validity
      return nseCookie;
    }
  } catch {
    // ignore
  }

  return '';
}

async function fetchDirectNseIndices(): Promise<Partial<Record<string, MarketIndexItem>>> {
  const results: Partial<Record<string, MarketIndexItem>> = {};

  try {
    const cookie = await refreshNseSessionCookie();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);

    const res = await fetch('https://www.nseindia.com/api/allIndices', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Referer': 'https://www.nseindia.com/market-data/live-equity-market',
        'Accept': 'application/json, text/plain, */*',
        'Accept-Language': 'en-US,en;q=0.9',
        ...(cookie ? { 'Cookie': cookie } : {})
      },
      signal: controller.signal
    });
    clearTimeout(timeout);

    if (res.ok) {
      const json = await res.json();
      const items = json.data || [];
      const refreshedIso = new Date().toISOString();
      const parsedNseTs = json.timestamp ? Date.parse(String(json.timestamp)) : NaN;
      const nseQuoteTs = Number.isFinite(parsedNseTs) ? new Date(parsedNseTs).toISOString() : undefined;

      for (const item of items) {
        const indexName = (item.index || item.indexSymbol || '').toUpperCase();
        const last = parseFloat(item.last || item.lastPrice);
        const change = parseFloat(item.change || 0);
        const percentChange = parseFloat(item.percentChange || item.pChange || 0);
        const highRaw = item.high ?? null;
        const lowRaw = item.low ?? null;
        const high = highRaw != null ? parseFloat(highRaw) : NaN;
        const low = lowRaw != null ? parseFloat(lowRaw) : NaN;
        const previousClose = parseFloat(item.previousClose || (last - change));

        if (!isNaN(last) && last > 0) {
          if (indexName === 'NIFTY 50') {
            results['nifty50'] = {
              id: 'nifty50',
              symbol: '^NSEI',
              name: 'NIFTY 50',
              category: 'EQUITY_INDEX',
              price: last,
              change,
              changePercent: percentChange,
              dayHigh: isNaN(high) ? undefined : high,
              dayLow: isNaN(low) ? undefined : low,
              previousClose,
              currency: 'INR',
              lastUpdated: refreshedIso,
              exchange: 'NSE',
              quoteTimestamp: nseQuoteTs,
              providerRefreshedAt: refreshedIso,
              description: 'NSE Top 50 Benchmark (Official NSE Live Feed)',
              source: 'NSE_OFFICIAL_DIRECT'
            };
          } else if (indexName === 'NIFTY BANK') {
            results['banknifty'] = {
              id: 'banknifty',
              symbol: '^NSEBANK',
              name: 'BANK NIFTY',
              category: 'EQUITY_INDEX',
              price: last,
              change,
              changePercent: percentChange,
              dayHigh: isNaN(high) ? undefined : high,
              dayLow: isNaN(low) ? undefined : low,
              previousClose,
              currency: 'INR',
              lastUpdated: refreshedIso,
              exchange: 'NSE',
              quoteTimestamp: nseQuoteTs,
              providerRefreshedAt: refreshedIso,
              description: 'Indian Banking Sector Benchmark (Official NSE Live Feed)',
              source: 'NSE_OFFICIAL_DIRECT'
            };
          } else if (indexName.includes('MIDCAP 100') || indexName === 'NIFTY MIDCAP 100') {
            results['niftymidcap'] = {
              id: 'niftymidcap',
              symbol: 'NIFTY_MIDCAP_100.NS',
              name: 'NIFTY MIDCAP',
              category: 'EQUITY_INDEX',
              price: last,
              change,
              changePercent: percentChange,
              dayHigh: isNaN(high) ? undefined : high,
              dayLow: isNaN(low) ? undefined : low,
              previousClose,
              currency: 'INR',
              lastUpdated: refreshedIso,
              exchange: 'NSE',
              quoteTimestamp: nseQuoteTs,
              providerRefreshedAt: refreshedIso,
              description: 'Top 100 Midcap Equities (Official NSE Live Feed)',
              source: 'NSE_OFFICIAL_DIRECT'
            };
          } else if (indexName === 'INDIA VIX') {
            results['indiavix'] = {
              id: 'indiavix',
              symbol: '^INDIAVIX',
              name: 'INDIA VIX',
              category: 'VOLATILITY',
              price: last,
              change,
              changePercent: percentChange,
              dayHigh: isNaN(high) ? undefined : high,
              dayLow: isNaN(low) ? undefined : low,
              previousClose,
              currency: 'POINTS',
              lastUpdated: refreshedIso,
              exchange: 'NSE',
              quoteTimestamp: nseQuoteTs,
              providerRefreshedAt: refreshedIso,
              description: 'NSE Volatility & Fear Index (Official NSE Live Feed)',
              source: 'NSE_OFFICIAL_DIRECT'
            };
          }
        }
      }
    }
  } catch {
    // fallback will handle
  }

  return results;
}

// -------------------------------------------------------------
// 3. Parallel Secondary Fallback Layer (Yahoo Finance Quote)
// -------------------------------------------------------------
const FALLBACK_CONFIG = [
  { id: 'sensex', symbol: '^BSESN', name: 'SENSEX (BSE 30)', category: 'EQUITY_INDEX' as const, description: 'BSE SENSEX 30 Blue-Chips' },
  { id: 'nifty50', symbol: '^NSEI', name: 'NIFTY 50', category: 'EQUITY_INDEX' as const, description: 'NSE Top 50 Companies' },
  { id: 'banknifty', symbol: '^NSEBANK', name: 'BANK NIFTY', category: 'EQUITY_INDEX' as const, description: 'Indian Banking Sector' },
  { id: 'niftymidcap', symbol: 'NIFTY_MIDCAP_100.NS', alternateSymbols: ['^CRSLDX'], name: 'NIFTY MIDCAP', category: 'EQUITY_INDEX' as const, description: 'Top 100 Midcap Equities' },
  { id: 'indiavix', symbol: '^INDIAVIX', name: 'INDIA VIX', category: 'VOLATILITY' as const, description: 'Market Volatility & Fear Index' },
  { id: 'usdinr', symbol: 'INR=X', alternateSymbols: ['USDINR=X'], name: 'USD / INR', category: 'CURRENCY' as const, description: 'US Dollar to Indian Rupee' }
];

async function fetchSingleFallbackQuote(cfg: typeof FALLBACK_CONFIG[0]): Promise<MarketIndexItem | null> {
  const yf = getYF();
  const candidates = [cfg.symbol, ...(cfg.alternateSymbols || [])];

  for (const sym of candidates) {
    try {
      const q = await Promise.race([
        yf.quote(sym),
        new Promise<null>((_, reject) => setTimeout(() => reject(new Error('Timeout')), 2500))
      ]);

      if (q && q.regularMarketPrice !== undefined && q.regularMarketPrice !== null) {
        const price = Number(q.regularMarketPrice);
        const change = q.regularMarketChange !== undefined ? Number(q.regularMarketChange) : 0;
        const changePercent = q.regularMarketChangePercent !== undefined ? Number(q.regularMarketChangePercent) : 0;

        const refreshedIso = new Date().toISOString();
        const rawMarketTime = q.regularMarketTime;
        let quoteTimestamp: string | undefined;
        if (rawMarketTime instanceof Date && !isNaN(rawMarketTime.getTime())) {
          quoteTimestamp = rawMarketTime.toISOString();
        } else if (typeof rawMarketTime === 'number' && Number.isFinite(rawMarketTime) && rawMarketTime > 0) {
          quoteTimestamp = new Date(rawMarketTime > 1e12 ? rawMarketTime : rawMarketTime * 1000).toISOString();
        } else if (typeof rawMarketTime === 'string' && !isNaN(Date.parse(rawMarketTime))) {
          quoteTimestamp = new Date(Date.parse(rawMarketTime)).toISOString();
        }
        const exchange = cfg.id === 'sensex' ? 'BSE' : cfg.category === 'CURRENCY' ? 'FX' : 'NSE';

        return {
          id: cfg.id,
          symbol: cfg.symbol,
          name: cfg.name,
          category: cfg.category,
          price,
          change,
          changePercent,
          dayHigh: q.regularMarketDayHigh || q.dayHigh || price,
          dayLow: q.regularMarketDayLow || q.dayLow || price,
          previousClose: q.regularMarketPreviousClose || q.previousClose || (price - change),
          currency: cfg.category === 'VOLATILITY' ? 'POINTS' : (q.currency || 'INR'),
          lastUpdated: refreshedIso,
          exchange,
          quoteTimestamp,
          providerRefreshedAt: refreshedIso,
          description: cfg.description,
          source: 'PARALLEL_BACKUP'
        };
      }
    } catch {
      // continue
    }
  }

  return null;
}

// -------------------------------------------------------------
// 4. Central Fetch Orchestrator with Shared Mutex & Rate-Limit
// -------------------------------------------------------------
async function executeInternalFetch(): Promise<MarketOverviewData> {
  const now = Date.now();
  const { isMarketOpen, session, phase, statusText, sessionBadge } = getMarketSessionStatus();

  const refreshedIds = new Set<string>();
  // Execute Direct BSE & Direct NSE in parallel
  const [bseSensex, nseIndices] = await Promise.all([
    fetchDirectBseSensex(),
    fetchDirectNseIndices()
  ]);

  // Update rolling state from Direct Official feeds
  if (bseSensex) {
    const idx = ROLLING_INDICES_STATE.findIndex(r => r.id === 'sensex');
    if (idx !== -1) { ROLLING_INDICES_STATE[idx] = bseSensex; refreshedIds.add(bseSensex.id); }
  }

  if (nseIndices.nifty50) {
    const idx = ROLLING_INDICES_STATE.findIndex(r => r.id === 'nifty50');
    if (idx !== -1) { ROLLING_INDICES_STATE[idx] = nseIndices.nifty50; refreshedIds.add(nseIndices.nifty50.id); }
  }

  if (nseIndices.banknifty) {
    const idx = ROLLING_INDICES_STATE.findIndex(r => r.id === 'banknifty');
    if (idx !== -1) { ROLLING_INDICES_STATE[idx] = nseIndices.banknifty; refreshedIds.add(nseIndices.banknifty.id); }
  }

  if (nseIndices.niftymidcap) {
    const idx = ROLLING_INDICES_STATE.findIndex(r => r.id === 'niftymidcap');
    if (idx !== -1) { ROLLING_INDICES_STATE[idx] = nseIndices.niftymidcap; refreshedIds.add(nseIndices.niftymidcap.id); }
  }

  if (nseIndices.indiavix) {
    const idx = ROLLING_INDICES_STATE.findIndex(r => r.id === 'indiavix');
    if (idx !== -1) { ROLLING_INDICES_STATE[idx] = nseIndices.indiavix; refreshedIds.add(nseIndices.indiavix.id); }
  }

  // Check if any symbols still need refresh (e.g. USDINR or missing values)
  const missingConfigs = FALLBACK_CONFIG.filter(cfg => {
    if (cfg.id === 'sensex' && bseSensex) return false;
    if (nseIndices[cfg.id]) return false;
    return true;
  });

  if (missingConfigs.length > 0) {
    const fallbackResults = await Promise.allSettled(
      missingConfigs.map(cfg => fetchSingleFallbackQuote(cfg))
    );

    fallbackResults.forEach((res, i) => {
      const cfg = missingConfigs[i];
      if (res.status === 'fulfilled' && res.value) {
        const idx = ROLLING_INDICES_STATE.findIndex(r => r.id === cfg.id);
        if (idx !== -1) { ROLLING_INDICES_STATE[idx] = res.value; refreshedIds.add(res.value.id); }
      }
    });
  }

  cachedMarketData = {
    ...buildMarketFreshnessSnapshot(ROLLING_INDICES_STATE, refreshedIds, now),
    isMarketOpen,
    marketSession: session,
    marketPhase: phase,
    providerRefreshedAt: now,
    marketStatusText: statusText,
    sessionBadge
  };
  lastFetchTime = now;

  return cachedMarketData;
}

export async function fetchLiveMarketIndices(): Promise<MarketOverviewData> {
  const now = Date.now();
  const { isMarketOpen } = getMarketSessionStatus();
  const currentTtl = isMarketOpen ? LIVE_MARKET_TTL_MS : CLOSED_MARKET_TTL_MS;

  // 1. Return fresh cached data if within TTL
  if (cachedMarketData && (now - lastFetchTime) < currentTtl) {
    return cachedMarketData;
  }

  // 2. Reuse in-flight promise to prevent concurrent duplicate network requests
  if (inFlightFetchPromise) {
    return inFlightFetchPromise;
  }

  // 3. Initiate fetch with mutex lock
  inFlightFetchPromise = executeInternalFetch()
    .finally(() => {
      inFlightFetchPromise = null;
    });

  return inFlightFetchPromise;
}
