import { createHash } from 'node:crypto';
import { DIRECTORY_COMPANIES } from '../../src/config/companyDirectory.js';
import { formatFullDateTime, parseFilingTimestamp } from '../../src/utils/timeFormat.js';

export type Artwork = { kind: 'filing' | 'company' | 'calendar'; headline: string; issuer: string; foot: string };
const CARD_LAYOUT_VERSION = 2;
const origin = 'https://bsenexus.in';
const clean = (s: unknown) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();

// Matches intact calendar dates and years so truncation never splits a date or cuts off a year.
const DATE_TOKEN_RE =
  /(?:\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?(?:,)?\s+\d{4}\b|\b\d{1,2}(?:st|nd|rd|th)?[\s/-]+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?:,)?[\s/-]+\d{4}\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b|\bQ[1-4]\s*FY\d{2,4}\b|\b(?:19|20)\d{2}\b)/gi;

/**
 * Truncates text to `maxLen` on whole-word boundaries while guaranteeing that
 * any date/year token (e.g. "December 11, 2026", "11 Dec 2026", "2026") is never
 * cut in half or stripped of its year.
 */
export function truncatePreservingDateTokens(input: string, maxLen: number): string {
  const s = clean(input);
  const chars = Array.from(s);
  if (chars.length <= maxLen) return s;
  if (maxLen <= 1) return '…';

  // Find all intact date/year tokens in the string.
  const matches: Array<{ text: string; start: number; end: number }> = [];
  DATE_TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = DATE_TOKEN_RE.exec(s)) !== null) {
    matches.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  }

  // If the string contains a date token that would be truncated or dropped,
  // keep the last date token intact at the end of the truncated prefix.
  const lastDate = matches[matches.length - 1];
  if (lastDate && lastDate.end > maxLen - 1) {
    const tail = lastDate.text.trim();
    const budgetForPrefix = maxLen - tail.length - 3; // space + '…' + space
    if (budgetForPrefix >= 12) {
      let prefix = s.slice(0, Math.min(lastDate.start, budgetForPrefix)).trimEnd();
      // Step back to a word boundary so we never chop a word in half.
      const lastSpace = prefix.lastIndexOf(' ');
      if (lastSpace >= Math.floor(budgetForPrefix * 0.5)) {
        prefix = prefix.slice(0, lastSpace);
      }
      prefix = prefix.replace(/[\s,;:\-–—/(]+$/, '').trimEnd();
      if (prefix) {
        return `${prefix} … ${tail}`;
      }
    }
  }

  // Otherwise truncate cleanly at a word boundary, ensuring we never land inside a date token.
  let cut = maxLen - 1;
  for (const token of matches) {
    if (token.start < cut && token.end > cut) {
      cut = token.start;
      break;
    }
  }
  let head = Array.from(s).slice(0, cut).join('').trimEnd();
  const lastSpace = head.lastIndexOf(' ');
  if (lastSpace >= Math.floor(maxLen * 0.55) && head.length < s.length) {
    head = head.slice(0, lastSpace);
  }
  head = head.replace(/[\s,;:\-–—/(]+$/, '').trimEnd();
  return head ? `${head}…` : Array.from(s).slice(0, maxLen - 1).join('').trimEnd() + '…';
}

const short = (s: string, n: number) => truncatePreservingDateTokens(s, n);

export function extractFilingEventName(company: string, original: string, code: string): string {
  const name = clean(company);
  let subject = clean(original);
  if (!subject) return '';

  // Strip leading scrip code if subject begins directly with "507685 - ..."
  if (/^\d{6}$/.test(code)) {
    subject = subject.replace(new RegExp('^' + code + '\\s*[-–—:]\\s*'), '').trim();
  }

  if (name) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const shortName = name.replace(/\s+(?:Limited|Ltd\.?)$/i, '').trim();
    const candidates = shortName && shortName.toLowerCase() !== name.toLowerCase()
      ? [name, shortName]
      : [name];

    for (const candidate of candidates) {
      if (subject.slice(0, candidate.length).toLowerCase() === candidate.toLowerCase()) {
        const rest = subject.slice(candidate.length);
        if (!rest) return '';
        if (/^(?:\s*[-–—:]\s*|\s+\(\d{6}\)\s*[-–—:]?\s*)/.test(rest)) {
          let event = rest.replace(/^(?:\s*\(\d{6}\))?\s*[-–—:]\s*/, '').trim();
          if (/^\d{6}$/.test(code)) {
            event = event.replace(new RegExp('^' + code + '\\s*[-–—:]\\s*'), '').trim();
          }
          return event;
        }
      }
    }

    // Also strip trailing duplicate " - <Company>" if present
    const trailingRe = new RegExp(`\\s*[-–—|]\\s*${escaped}$`, 'i');
    subject = subject.replace(trailingRe, '').trim();
  }

  return subject;
}

function issuerAlreadyInEvent(event: string, company: string): boolean {
  const ev = clean(event).toLowerCase();
  const comp = clean(company).toLowerCase();
  if (!ev || !comp) return false;
  if (ev.includes(comp)) return true;
  const bare = comp.replace(/\s+(?:limited|ltd\.?)$/i, '').trim();
  return bare.length >= 4 && ev.includes(bare);
}

/**
 * Builds an event-first, issuer-deduplicated title for OG/social cards and document titles.
 * Preserves exact date/year tokens intact and never duplicates the company name.
 */
export function publicFilingShareTitle(
  company: string,
  subject: string,
  code: string | number,
  maxLen = 95
): string {
  const cleanCompany = clean(company);
  const cleanCode = clean(code);
  const event = extractFilingEventName(cleanCompany, subject, cleanCode);

  if (!event) {
    return short(cleanCompany || 'Corporate filing', maxLen);
  }
  if (!cleanCompany || issuerAlreadyInEvent(event, cleanCompany)) {
    return short(event, maxLen);
  }

  const full = `${event} — ${cleanCompany}`;
  if (Array.from(full).length <= maxLen) {
    return full;
  }

  // Reserve space for the issuer suffix so the event leads and dates remain intact.
  const compactCompany = cleanCompany.replace(/\s+Limited$/i, ' Ltd').trim();
  const suffixCompany = Array.from(compactCompany).length <= 36 ? compactCompany : short(compactCompany, 36);
  const suffix = ` — ${suffixCompany}`;
  const eventBudget = maxLen - Array.from(suffix).length;

  if (eventBudget >= 24) {
    return `${truncatePreservingDateTokens(event, eventBudget)}${suffix}`;
  }
  return truncatePreservingDateTokens(full, maxLen);
}

/**
 * Concise HTML `<title>` for filing detail pages (event-first, never repeats issuer).
 */
export function publicFilingDocumentTitle(
  company: string,
  subject: string,
  code: string | number
): string {
  return `${publicFilingShareTitle(company, subject, code, 95)} | Bsenexus`;
}

const recent = new Map<string, Artwork>();
function image(id: string, art: Artwork) {
  const revision = createHash('sha256')
    .update(JSON.stringify({ v: CARD_LAYOUT_VERSION, ...art }))
    .digest('hex')
    .slice(0, 20);
  const path = '/share-card/v1/' + art.kind + '/' + encodeURIComponent(id) + '/' + revision + '.png';
  recent.set(path, art);
  if (recent.size > 512) recent.delete(recent.keys().next().value!);
  return { image: origin + path, alt: [art.headline, art.issuer, art.foot].filter(Boolean).join(' · '), art };
}

// JS Date.parse normalises 30 February. Only publish dates that existed.
export function exchangeMillis(value: unknown) {
  const raw = String(value ?? '').trim();
  const iso = raw.match(/^(\d{4})-(\d\d)-(\d\d)(?:[ T]|$)/);
  const local = raw.match(/^(\d{1,2})[- /]([a-z]+|\d{1,2})[- /](\d{4})(?:\s|$)/i);
  if (iso || local) {
    const y = Number(iso?.[1] || local?.[3]),
      d = Number(iso?.[3] || local?.[1]);
    const month = iso?.[2] || local![2];
    const m =
      Number(month) ||
      'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ').indexOf(month.toLowerCase().slice(0, 3)) + 1;
    const day = new Date(Date.UTC(y, m - 1, d));
    if (day.getUTCFullYear() !== y || day.getUTCMonth() !== m - 1 || day.getUTCDate() !== d) return 0;
  }
  const t = parseFilingTimestamp(value as string);
  return Number.isFinite(t) && t > 0 ? t : 0;
}

function exchangePdf(row: any) {
  for (const input of [row.pdfLink, row.pdfUrl, row.attachmentUrl]) {
    if (typeof input !== 'string') continue;
    try {
      const u = new URL(input);
      if (
        u.protocol === 'https:' &&
        !u.port &&
        !u.username &&
        !u.password &&
        /(^|\.)(bseindia|nseindia)\.com$/i.test(u.hostname) &&
        /\.pdf$/i.test(u.pathname)
      )
        return u.href;
    } catch {
      /* Check the next exchange field. */
    }
  }
  return '';
}

export function filingCard(row: any, id: string) {
  const company = clean(row.companyName || row.SLONGNAME) || 'Listed company';
  const subject = clean(row.subject || row.NEWSSUB) || 'Corporate announcement';
  const code = clean(row.scripCode || row.scrip_cd || row.SCRIP_CD);
  // The ingestion timestamp can be copied into bseTimestamp by older readers.
  const raw = exchangeMillis(row.bseTime);
  const ts = raw > 0 && raw <= Date.now() + 120000 ? raw : 0;
  const date = ts ? formatFullDateTime(ts) : '';
  const eventHeadline = extractFilingEventName(company, subject, code) || 'Corporate filing';
  const title = publicFilingShareTitle(company, subject, code);
  const details = typeof row.details === 'string' ? clean(row.details) : '';
  const blurb =
    details && ![subject, title].some((s) => s.toLowerCase() === details.toLowerCase())
      ? details
      : 'Read the filing and check the exchange source.';
  const description = short((date ? date + '. ' : '') + blurb, 154);
  const exchange =
    /^NSE/i.test(row.source || row._source || '') || /^(corp_)?nse_/i.test(id)
      ? 'NSE'
      : /^\d{6}$/.test(code)
      ? 'BSE ' + code
      : 'Exchange disclosure';
  return {
    title,
    description,
    date,
    pdf: exchangePdf(row),
    iso: ts ? new Date(ts).toISOString() : '',
    ...image(id, {
      kind: 'filing',
      headline: truncatePreservingDateTokens(eventHeadline, 110),
      issuer: short(company, 88),
      foot: [exchange, date].filter(Boolean).join('   /   '),
    }),
  };
}

export function companyCard(symbol: string) {
  const row = DIRECTORY_COMPANIES.find((c) => c.symbol === symbol);
  return row
    ? image(symbol, {
        kind: 'company',
        headline: row.name,
        issuer: 'Filings, results and company updates',
        foot: [symbol, row.scripCode ? 'BSE ' + row.scripCode : ''].filter(Boolean).join('   /   '),
      })
    : { image: origin + '/og-image.png', alt: 'BSE Nexus · Company filings and results' };
}

export const calendarCard = () =>
  image('earnings', {
    kind: 'calendar',
    headline: 'Earnings calendar',
    issuer: 'Upcoming results and board meetings',
    foot: 'Check the latest dates   /   India time',
  });

export async function resolveArtwork(path: string, kind: string, id: string, lookup: (id: string) => Promise<any>) {
  const hit = recent.get(path);
  if (hit) return hit;
  if (kind === 'company') companyCard(id);
  if (kind === 'calendar' && id === 'earnings') calendarCard();
  if (kind === 'filing' && id.length <= 180 && /^[\w.:-]+$/.test(id)) {
    const row = await lookup(id);
    if (row) filingCard(row, id);
  }
  return recent.get(path);
}
