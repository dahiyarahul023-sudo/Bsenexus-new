/**
 * Indian Equity & Derivatives Market Session Schedule (IST, UTC+05:30).
 *
 * Primary-source verified CAS 2.0 timings effective Monday, 7 December 2026:
 * - SEBI circular HO/47/11/11(3)2025-MRD-POD2/I/23843/2026 (15 Oct 2026), para 6.1
 * - NSE CAS 2.0 FAQ (applicable from 7 Dec 2026)
 *
 * Note: Intraday auto square-off cutoffs (e.g., 3:20 PM) are broker-specific and
 * are intentionally never stated as a universal exchange rule.
 */

export const CAS_2_EFFECTIVE_DATE_IST = '2026-12-07';

export type MarketSessionKind =
  | 'REGULAR'
  | 'CLOSED'
  | 'PRE_MARKET'
  | 'CLOSING_WINDOW_10MIN'
  | 'POST_MARKET';

export type MarketSessionPhase =
  | 'WEEKEND'
  | 'HOLIDAY'
  | 'MUHURAT'
  | 'PRE_OPEN_ORDER'
  | 'PRE_OPEN_DISCOVERY'
  | 'CTS_LIVE'
  | 'CAS_ORDER_ENTRY'
  | 'CAS_MATCHING_AND_DERIVATIVES'
  | 'POST_CLOSE_TRANSITION'
  | 'POST_CLOSE_CASH'
  | 'CLOSED';

export interface MarketTimingStatus {
  isMarketOpen: boolean;
  isDerivativesOpen: boolean;
  isCas2Active: boolean;
  session: MarketSessionKind;
  phase: MarketSessionPhase;
  statusText: string;
  sessionBadge: string;
  clockLabel: string;
  clockDesc: string;
  istDateKey: string; // YYYY-MM-DD
  totalMinutes: number;
}

export interface MarketScheduleRow {
  label: string;
  window: string;
  note?: string;
}

export interface MarketScheduleSummary {
  isCas2Active: boolean;
  effectiveDate: string;
  rows: MarketScheduleRow[];
  expiryNote: string;
}

export function getIstClockParts(date: Date = new Date()): {
  year: number;
  month: number;
  day: number;
  dayOfWeek: number;
  hours: number;
  minutes: number;
  seconds: number;
  totalMinutes: number;
  dateKey: string;
  monthDateKey: string;
} {
  const istMs = date.getTime() + 19_800_000; // Fixed UTC+05:30 (no DST in India)
  const ist = new Date(istMs);
  const year = ist.getUTCFullYear();
  const month = ist.getUTCMonth() + 1;
  const day = ist.getUTCDate();
  const dayOfWeek = ist.getUTCDay();
  const hours = ist.getUTCHours();
  const minutes = ist.getUTCMinutes();
  const seconds = ist.getUTCSeconds();
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    year,
    month,
    day,
    dayOfWeek,
    hours,
    minutes,
    seconds,
    totalMinutes: hours * 60 + minutes,
    dateKey: `${year}-${pad(month)}-${pad(day)}`,
    monthDateKey: `${pad(month)}-${pad(day)}`,
  };
}

export function isCas2ScheduleActive(istDateKey: string): boolean {
  return istDateKey >= CAS_2_EFFECTIVE_DATE_IST;
}

export function getMarketScheduleSummary(date: Date = new Date()): MarketScheduleSummary {
  const { dateKey } = getIstClockParts(date);
  const cas2 = isCas2ScheduleActive(dateKey);

  if (!cas2) {
    return {
      isCas2Active: false,
      effectiveDate: CAS_2_EFFECTIVE_DATE_IST,
      rows: [
        { label: 'Pre-Open Session', window: '09:00 - 09:15 IST' },
        { label: 'Regular Trading', window: '09:15 - 15:30 IST' },
        { label: 'Closing Window', window: '15:30 - 15:40 IST' },
        { label: 'Post-Close Session', window: '15:40 - 16:00 IST' },
      ],
      expiryNote: 'CAS 2.0 revised timings take effect Monday, 7 Dec 2026.',
    };
  }

  return {
    isCas2Active: true,
    effectiveDate: CAS_2_EFFECTIVE_DATE_IST,
    rows: [
      { label: 'Pre-Open Session', window: '09:00 - 09:15 IST' },
      {
        label: 'Cash Continuous (CTS)',
        window: '09:15 - 15:30 IST',
        note: 'Includes non-F&O cash stocks',
      },
      {
        label: 'Closing Auction (CAS)',
        window: '15:30 - 15:40 IST',
        note: '3:31-3:36 limit+mkt · 3:36-3:40 limit only (random close 3:38-3:40) · match 3:40-3:45',
      },
      {
        label: 'Equity Derivatives',
        window: '09:15 - 15:45 IST',
        note: 'Expiring index contracts stop at 15:30 on expiry day; stock F&O till 15:45',
      },
      {
        label: 'Post-Close Cash',
        window: '15:50 - 16:00 IST',
        note: 'Trades at closing price',
      },
    ],
    expiryNote: 'Expiry settlement uses 15:00-15:30 CTS VWAP (not CAS price).',
  };
}

export function evaluateIndianMarketSession(
  date: Date = new Date(),
  options: {
    holidayName?: string | null;
    isMuhuratTrading?: boolean;
    muhuratTiming?: string | null;
    isIndexExpiryDay?: boolean;
  } = {}
): MarketTimingStatus {
  const parts = getIstClockParts(date);
  const { dayOfWeek, totalMinutes, dateKey } = parts;
  const cas2 = isCas2ScheduleActive(dateKey);

  // 1. Holiday (checked before weekend only for Muhurat, otherwise closed)
  if (options.holidayName) {
    if (options.isMuhuratTrading) {
      return {
        isMarketOpen: false,
        isDerivativesOpen: false,
        isCas2Active: cas2,
        session: 'CLOSED',
        phase: 'MUHURAT',
        statusText: `Muhurat Session (${options.muhuratTiming || '06:15 PM - 07:15 PM IST'})`,
        sessionBadge: 'MUHURAT',
        clockLabel: 'Muhurat Session Today',
        clockDesc: `Diwali Muhurat Trading Session (${options.muhuratTiming || '06:15 PM - 07:15 PM IST'})`,
        istDateKey: dateKey,
        totalMinutes,
      };
    }
    return {
      isMarketOpen: false,
      isDerivativesOpen: false,
      isCas2Active: cas2,
      session: 'CLOSED',
      phase: 'HOLIDAY',
      statusText: `Market Closed (${options.holidayName})`,
      sessionBadge: 'HOLIDAY',
      clockLabel: 'Holiday (Closed)',
      clockDesc: `Indian Stock Markets closed today for ${options.holidayName}`,
      istDateKey: dateKey,
      totalMinutes,
    };
  }

  // 2. Weekend
  if (dayOfWeek === 0 || dayOfWeek === 6) {
    return {
      isMarketOpen: false,
      isDerivativesOpen: false,
      isCas2Active: cas2,
      session: 'CLOSED',
      phase: 'WEEKEND',
      statusText: 'Market Closed (Weekend)',
      sessionBadge: 'WEEKEND',
      clockLabel: 'Weekend (Closed)',
      clockDesc: 'Weekend - BSE/NSE will reopen on Monday at 09:00 AM IST (Pre-Open)',
      istDateKey: dateKey,
      totalMinutes,
    };
  }

  // 3. Pre-Market (09:00 - 09:15 IST)
  if (totalMinutes >= 540 && totalMinutes < 555) {
    if (totalMinutes < 548) {
      return {
        isMarketOpen: false,
        isDerivativesOpen: false,
        isCas2Active: cas2,
        session: 'PRE_MARKET',
        phase: 'PRE_OPEN_ORDER',
        statusText: 'Pre-Market Order Placement (09:00 - 09:08 IST)',
        sessionBadge: 'PRE-OPEN',
        clockLabel: 'Pre-Open Call',
        clockDesc: 'Pre-Market Order Placement (09:00 - 09:08 IST)',
        istDateKey: dateKey,
        totalMinutes,
      };
    }
    return {
      isMarketOpen: false,
      isDerivativesOpen: false,
      isCas2Active: cas2,
      session: 'PRE_MARKET',
      phase: 'PRE_OPEN_DISCOVERY',
      statusText: 'Pre-Market Price Discovery (09:08 - 09:15 IST)',
      sessionBadge: 'PRICE DISCOVERY',
      clockLabel: 'Pre-Open Call',
      clockDesc: 'Pre-Market Price Discovery & Matching (09:08 - 09:15 IST)',
      istDateKey: dateKey,
      totalMinutes,
    };
  }

  // 4. Continuous Trading Session (CTS): 09:15 - 15:30 IST
  if (totalMinutes >= 555 && totalMinutes < 930) {
    return {
      isMarketOpen: true,
      isDerivativesOpen: true,
      isCas2Active: cas2,
      session: 'REGULAR',
      phase: 'CTS_LIVE',
      statusText: 'Live Market Open (09:15 - 15:30 IST)',
      sessionBadge: 'MARKET LIVE',
      clockLabel: 'Market Open',
      clockDesc: cas2
        ? 'Cash Continuous Trading (09:15 - 15:30 IST, incl. non-F&O) · Derivatives till 15:45 IST'
        : 'Live BSE / NSE Regular Trading Session (09:15 AM - 03:30 PM IST)',
      istDateKey: dateKey,
      totalMinutes,
    };
  }

  if (cas2) {
    // 5a. CAS 2.0 Closing Auction Session: 15:30 - 15:40 IST (F&O cash stocks; derivatives continue till 15:45 except expiring index F&O)
    if (totalMinutes >= 930 && totalMinutes < 940) {
      const expiryCaveat = options.isIndexExpiryDay
        ? 'Expiring index F&O closed at 15:30; stock & other F&O open till 15:45 IST'
        : 'Equity derivatives open till 15:45 IST (non-F&O cash closed at 15:30)';
      return {
        isMarketOpen: false,
        isDerivativesOpen: true,
        isCas2Active: true,
        session: 'CLOSING_WINDOW_10MIN',
        phase: 'CAS_ORDER_ENTRY',
        statusText: `Closing Auction Session (15:30 - 15:40 IST) · ${expiryCaveat}`,
        sessionBadge: 'CLOSING AUCTION',
        clockLabel: 'Closing Auction',
        clockDesc: `CAS 15:30 - 15:40 IST (3:31-3:36 limit+mkt, 3:36-3:40 limit only w/ random close 3:38-3:40). ${expiryCaveat}`,
        istDateKey: dateKey,
        totalMinutes,
      };
    }

    // 5b. CAS Matching & Derivatives Final 5 Mins: 15:40 - 15:45 IST
    if (totalMinutes >= 940 && totalMinutes < 945) {
      const expiryCaveat = options.isIndexExpiryDay
        ? 'Expiring index F&O closed at 15:30; stock & non-expiring F&O open till 15:45 IST'
        : 'Equity derivatives open till 15:45 IST';
      return {
        isMarketOpen: false,
        isDerivativesOpen: true,
        isCas2Active: true,
        session: 'POST_MARKET',
        phase: 'CAS_MATCHING_AND_DERIVATIVES',
        statusText: `CAS Matching (15:40 - 15:45 IST) · ${expiryCaveat}`,
        sessionBadge: 'CAS MATCHING',
        clockLabel: 'CAS Matching / F&O',
        clockDesc: `CAS order matching & trade confirmation (15:40 - 15:45 IST). ${expiryCaveat}.`,
        istDateKey: dateKey,
        totalMinutes,
      };
    }

    // 5c. Transition gap before Post-Close Cash: 15:45 - 15:50 IST
    if (totalMinutes >= 945 && totalMinutes < 950) {
      return {
        isMarketOpen: false,
        isDerivativesOpen: false,
        isCas2Active: true,
        session: 'POST_MARKET',
        phase: 'POST_CLOSE_TRANSITION',
        statusText: 'Derivatives Closed (15:45 IST) · Post-Close Cash opens 15:50 IST',
        sessionBadge: 'CLOSING PREP',
        clockLabel: 'Pre Post-Close',
        clockDesc: 'Equity derivatives closed at 15:45 IST. Post-close cash session runs 15:50 - 16:00 IST at closing price.',
        istDateKey: dateKey,
        totalMinutes,
      };
    }

    // 5d. Post-Close Cash Session: 15:50 - 16:00 IST (trades at closing price)
    if (totalMinutes >= 950 && totalMinutes < 960) {
      return {
        isMarketOpen: false,
        isDerivativesOpen: false,
        isCas2Active: true,
        session: 'POST_MARKET',
        phase: 'POST_CLOSE_CASH',
        statusText: 'Post-Close Cash Session (15:50 - 16:00 IST, Closing Price)',
        sessionBadge: 'POST-CLOSE',
        clockLabel: 'Post-Close Cash',
        clockDesc: 'Post-Close Equity Cash Session (15:50 - 16:00 IST) at official closing price.',
        istDateKey: dateKey,
        totalMinutes,
      };
    }
  } else {
    // Legacy pre-7-Dec-2026 schedule
    if (totalMinutes >= 930 && totalMinutes < 940) {
      return {
        isMarketOpen: false,
        isDerivativesOpen: false,
        isCas2Active: false,
        session: 'CLOSING_WINDOW_10MIN',
        phase: 'CAS_ORDER_ENTRY',
        statusText: '10-Min Closing Price Window (15:30 - 15:40 IST)',
        sessionBadge: '10-MIN POST-CLOSE',
        clockLabel: 'Post-Closing',
        clockDesc: '10-Min Closing Price Window (15:30 - 15:40 IST)',
        istDateKey: dateKey,
        totalMinutes,
      };
    }
    if (totalMinutes >= 940 && totalMinutes < 960) {
      return {
        isMarketOpen: false,
        isDerivativesOpen: false,
        isCas2Active: false,
        session: 'POST_MARKET',
        phase: 'POST_CLOSE_CASH',
        statusText: 'Post-Market Trading (15:40 - 16:00 IST)',
        sessionBadge: 'POST-CLOSE',
        clockLabel: 'Post-Closing',
        clockDesc: 'Post-Market Trading Session (15:40 - 16:00 IST)',
        istDateKey: dateKey,
        totalMinutes,
      };
    }
  }

  // 6. Night / After-Hours Closed
  return {
    isMarketOpen: false,
    isDerivativesOpen: false,
    isCas2Active: cas2,
    session: 'CLOSED',
    phase: 'CLOSED',
    statusText: 'Market Closed (Re-opens 09:00 AM IST)',
    sessionBadge: 'CLOSED',
    clockLabel: 'Market Closed',
    clockDesc: 'Regular session closed. Next Pre-Open starts at 09:00 AM IST (CTS at 09:15 AM IST).',
    istDateKey: dateKey,
    totalMinutes,
  };
}
