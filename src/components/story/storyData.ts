import { isDateMarketHoliday } from '../../utils/marketHolidays';
import {
  evaluateStoryMarketSession,
  getIstClockParts,
  type MarketCloseStatus,
  type MarketSessionPhase,
} from '../../shared/marketTimings';
import { createStoryFeedClient } from './storyFeedClient';
import type { StoryChapter, StorySlide } from './storyTypes';
export type { StoryChapter, StorySlide } from './storyTypes';
export { MAX_MAJOR_STORY_AGE_MS } from './storyBuilder';
export const MAX_MAJOR_STORY_AGE_HOURS = 18;

export interface MarketSessionInfo {
  hour: number;
  minute: number;
  dateStr: string;
  dayOfWeek: number;
  isTradingDay: boolean;
  isMarketHours: boolean;
  showMarketMoves: boolean;
  phase: MarketSessionPhase;
  closeStatus: MarketCloseStatus;
  officialClosePending: boolean;
  closeLabel: string;
  sessionEdition: 'MORNING_RADAR' | 'MARKET_WRAP' | 'WEEKEND_EDITION';
  editionLabel: string;
  editionBadge: string;
  storySessionId: string;
}

export function getISTMarketSession(now: Date = new Date()): MarketSessionInfo {
  const parts = getIstClockParts(now);
  const holiday = isDateMarketHoliday(parts.dateKey);
  const holidayName = typeof holiday === 'string' ? holiday : holiday ? 'Exchange Holiday' : null;
  const unified = evaluateStoryMarketSession(now, { holidayName, verifiedCashClose: false });

  const sessionEdition: MarketSessionInfo['sessionEdition'] =
    unified.sessionType === 'WEEKEND'
      ? 'WEEKEND_EDITION'
      : unified.sessionType === 'MORNING' || unified.sessionType === 'INTRADAY'
      ? 'MORNING_RADAR'
      : 'MARKET_WRAP';

  return {
    hour: parts.hours,
    minute: parts.minutes,
    dateStr: parts.dateKey,
    dayOfWeek: parts.dayOfWeek,
    isTradingDay: unified.isTradingDay,
    isMarketHours: unified.isMarketOpen,
    showMarketMoves: unified.showMarketMoves,
    phase: unified.phase,
    closeStatus: unified.closeStatus,
    officialClosePending: unified.officialClosePending,
    closeLabel: unified.closeLabel,
    sessionEdition,
    editionLabel: unified.editionLabel,
    editionBadge: unified.editionBadge,
    storySessionId: unified.storySessionId,
  };
}

export function getStorySessionStorageKey(): string {
  const session = getISTMarketSession();
  return `bse_story_viewed_${session.storySessionId}`;
}

export function parseBseDate(dateStr?: string): number {
  if (!dateStr) return 0;
  const str = String(dateStr).trim();
  if (!str) return 0;

  // 1. /Date(123456789)/
  const msMatch = str.match(/\/Date\((\d+)\)\//);
  if (msMatch) {
    const ts = parseInt(msMatch[1], 10);
    return isNaN(ts) ? 0 : ts;
  }

  // 2. Standard ISO with Z or explicit offset
  if (/^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(str)) {
    const ts = Date.parse(str.replace(' ', 'T'));
    if (!isNaN(ts)) return ts;
  }

  // 3. YYYY-MM-DDTHH:mm:ss without offset (native BSE IST +05:30)
  const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?$/);
  if (isoMatch) {
    const [, y, m, d, hh, mm, ss, ms] = isoMatch;
    const isoString = `${y}-${m}-${d}T${hh}:${mm}:${ss}${ms ? '.' + ms.padEnd(3, '0').slice(0, 3) : ''}+05:30`;
    const ts = Date.parse(isoString);
    if (!isNaN(ts)) return ts;
  }

  // 4. Date only: YYYY-MM-DD
  const dateOnlyMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnlyMatch) {
    const [, y, m, d] = dateOnlyMatch;
    const isoString = `${y}-${m}-${d}T00:00:00+05:30`;
    const ts = Date.parse(isoString);
    if (!isNaN(ts)) return ts;
  }

  // 5. DD/MM/YYYY HH:mm:ss
  const dmyMatch = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?)?$/i);
  if (dmyMatch) {
    const [, d, m, y, hhStr, mmStr = '00', ssStr = '00', ampm] = dmyMatch;
    let hh = hhStr !== undefined ? parseInt(hhStr, 10) : 0;
    const mm = parseInt(mmStr, 10);
    const ss = parseInt(ssStr, 10);
    if (ampm) {
      if (ampm.toUpperCase() === 'PM' && hh < 12) hh += 12;
      if (ampm.toUpperCase() === 'AM' && hh === 12) hh = 0;
    }
    const isoString = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}+05:30`;
    const ts = Date.parse(isoString);
    if (!isNaN(ts)) return ts;
  }

  const fallback = Date.parse(str);
  return isNaN(fallback) ? 0 : fallback;
}


// Templates never contain sample financial facts. Only a validated public feed creates slides.
const storyFeed = createStoryFeedClient({
  session: getISTMarketSession,
  request: async force => {
    const { customFetch } = await import('../../api');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await customFetch(`/api/story/feed${force ? '?refresh=true' : ''}`, { signal: controller.signal });
      if (!response.ok) throw new Error('The story feed could not be loaded');
      return await response.json();
    } finally { clearTimeout(timeout); }
  },
});
export function getInitialStoryChapters(): StoryChapter[] { return storyFeed.peek(); }
export function getAllSlides(chapters: StoryChapter[]): StorySlide[] { return chapters.flatMap(chapter => chapter.slides); }
export function fetchLiveStoryChapters(forceRefresh = false): Promise<StoryChapter[]> { return storyFeed.load(forceRefresh); }
