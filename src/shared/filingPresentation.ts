import { formatFullDateTime, parseFilingTimestamp } from '../utils/timeFormat';
import { formatOfficialFilingTime } from './filingTimestampContract';

// SAST 29(2) covers shareholding changes. LODR 29 covers prior board notices.
export function isShareholdingDisclosure(text: string) {
  return /\breg(?:ulation)?\.?\s*29\s*\(\s*2\s*\)/i.test(text)
    && /\b(?:substantial acquisition of shares|SAST)\b/i.test(text)
    && !/\b(?:board meeting|meeting of (?:the )?board|LODR|listing obligations)\b/i.test(text);
}

export function publicFilingPresentation(filing: {
  category?: unknown;
  subject?: string;
  details?: string;
  bseTimestamp?: number | string;
  bseTime?: string;
  exchangePublishedAt?: string | null;
  source?: string;
  _source?: string;
  scrip_cd?: string;
  scripCode?: string;
  pdfLink?: string;
  fetched_at?: number;
}) {
  const label = String(filing.category || 'Corporate announcement').replace(/[_-]+/g, ' ').toLowerCase();
  const official = formatOfficialFilingTime(filing);
  const legacyTimestamp = official.iso
    ? Date.parse(official.iso)
    : (!filing.fetched_at ? (parseFilingTimestamp(filing.bseTimestamp) || parseFilingTimestamp(filing.bseTime)) : 0);
  const iso = official.iso || (legacyTimestamp > 0 ? new Date(legacyTimestamp).toISOString() : '');
  return {
    category: label === 'board meeting' && isShareholdingDisclosure([filing.subject, filing.details].join(' '))
      ? 'Shareholding disclosure'
      : label.charAt(0).toUpperCase() + label.slice(1),
    iso,
    date: official.isAvailable ? official.displayText : (iso ? formatFullDateTime(iso) : ''),
    publishedLabel: official.label,
    fullDateWithLabel: official.isAvailable ? official.fullWithLabel : official.displayText,
  };
}
