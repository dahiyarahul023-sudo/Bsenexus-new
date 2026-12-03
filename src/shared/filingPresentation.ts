import { formatFullDateTime, parseFilingTimestamp } from '../utils/timeFormat';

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
}) {
  const label = String(filing.category || 'Corporate announcement').replace(/[_-]+/g, ' ').toLowerCase();
  const timestamp = parseFilingTimestamp(filing.bseTimestamp) || parseFilingTimestamp(filing.bseTime);
  const iso = timestamp > 0 ? new Date(timestamp).toISOString() : '';
  return {
    category: label === 'board meeting' && isShareholdingDisclosure([filing.subject, filing.details].join(' '))
      ? 'Shareholding disclosure'
      : label.charAt(0).toUpperCase() + label.slice(1),
    iso,
    date: iso ? formatFullDateTime(iso) : '',
  };
}
