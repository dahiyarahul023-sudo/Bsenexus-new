import { evaluateFilingIndexability } from './filingPilotContent.js';

const ORIGIN = 'https://bsenexus.in';

function escapeXml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface CoreSitemapPage {
  path: string;
  priority: string;
  changefreq: string;
  /** Optional genuine last-modified date (YYYY-MM-DD). Omit rather than stamping wall-clock today. */
  lastmod?: string;
}

// Canonical, HTTP 200, index-eligible static pages only.
// Excludes aliases (/live, /privacy), private/auth states (/settings, /admin, /api, /auth), and non-canonical hosts.
export const CORE_INDEXABLE_PAGES: readonly CoreSitemapPage[] = [
  { path: '/', priority: '1.0', changefreq: 'daily' },
  { path: '/announcements', priority: '0.9', changefreq: 'hourly' },
  { path: '/results-calendar', priority: '0.9', changefreq: 'daily' },
  { path: '/watchlist', priority: '0.8', changefreq: 'weekly' },
  { path: '/companies', priority: '0.8', changefreq: 'weekly' },
  { path: '/pricing', priority: '0.8', changefreq: 'weekly' },
  { path: '/guides', priority: '0.8', changefreq: 'weekly' },
  { path: '/faq', priority: '0.7', changefreq: 'monthly' },
  { path: '/about', priority: '0.8', changefreq: 'monthly' },
  { path: '/contact', priority: '0.8', changefreq: 'monthly' },
  { path: '/disclaimer', priority: '0.8', changefreq: 'monthly' },
  { path: '/privacy-policy', priority: '0.7', changefreq: 'monthly' },
  { path: '/terms', priority: '0.7', changefreq: 'monthly' },
  { path: '/plugin', priority: '0.8', changefreq: 'weekly' },
];

const EXCLUDED_COMPANY_ALIASES = new Set(['BAJAJAUTO', 'JBMMA', 'ZOMATO']);

export function canonicalFilingUrl(announcement: any, newsId: string): string {
  const annSymbol = String(announcement?.symbol || announcement?.scrip_id || '').trim().toUpperCase();
  const route = /^[A-Z0-9&.-]{2,20}$/.test(annSymbol)
    ? `filing/${encodeURIComponent(annSymbol)}`
    : 'announcement';
  return `${ORIGIN}/${route}/${encodeURIComponent(newsId)}`;
}

export function buildCoreSitemapXml(guides: Array<{ slug?: string; id?: string; updatedAt?: string }>): string {
  let xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`;
  for (const page of CORE_INDEXABLE_PAGES) {
    xml += `  <url>\n    <loc>${ORIGIN}${page.path}</loc>\n`;
    if (page.lastmod) {
      xml += `    <lastmod>${escapeXml(page.lastmod)}</lastmod>\n`;
    }
    xml += `    <changefreq>${page.changefreq}</changefreq>\n    <priority>${page.priority}</priority>\n  </url>\n`;
  }
  const seenSlugs = new Set<string>();
  for (const guide of guides || []) {
    const slug = String(guide?.slug || guide?.id || '').trim();
    if (!slug || seenSlugs.has(slug)) continue;
    seenSlugs.add(slug);
    xml += `  <url>\n    <loc>${ORIGIN}/guides/${escapeXml(encodeURIComponent(slug))}</loc>\n`;
    if (guide.updatedAt && /^\d{4}-\d{2}-\d{2}$/.test(guide.updatedAt)) {
      xml += `    <lastmod>${escapeXml(guide.updatedAt)}</lastmod>\n`;
    }
    xml += `    <changefreq>monthly</changefreq>\n    <priority>0.7</priority>\n  </url>\n`;
  }
  xml += `</urlset>\n`;
  return xml;
}

export function buildCompaniesSitemapXml(entries: Array<{ symbol?: string }>): string {
  const seenSymbols = new Set<string>();
  let xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`;
  for (const entry of entries || []) {
    const sym = entry?.symbol?.trim().toUpperCase();
    if (!sym || seenSymbols.has(sym) || EXCLUDED_COMPANY_ALIASES.has(sym) || !/^[A-Z0-9&.-]{2,20}$/.test(sym)) {
      continue;
    }
    seenSymbols.add(sym);
    xml += `  <url>\n    <loc>${ORIGIN}/company/${escapeXml(encodeURIComponent(sym))}</loc>\n    <changefreq>daily</changefreq>\n    <priority>0.8</priority>\n  </url>\n`;
  }
  xml += `</urlset>\n`;
  return xml;
}

export function buildGuidesSitemapXml(guides: Array<{ slug?: string; id?: string; updatedAt?: string }>): string {
  let xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`;
  for (const staticPath of ['/pricing', '/guides', '/faq']) {
    xml += `  <url>\n    <loc>${ORIGIN}${staticPath}</loc>\n    <changefreq>weekly</changefreq>\n    <priority>${staticPath === '/faq' ? '0.8' : '0.9'}</priority>\n  </url>\n`;
  }
  const seenSlugs = new Set<string>();
  for (const guide of guides || []) {
    const slug = String(guide?.slug || guide?.id || '').trim();
    if (!slug || seenSlugs.has(slug)) continue;
    seenSlugs.add(slug);
    xml += `  <url>\n    <loc>${ORIGIN}/guides/${escapeXml(encodeURIComponent(slug))}</loc>\n`;
    if (guide.updatedAt && /^\d{4}-\d{2}-\d{2}$/.test(guide.updatedAt)) {
      xml += `    <lastmod>${escapeXml(guide.updatedAt)}</lastmod>\n`;
    }
    xml += `    <changefreq>weekly</changefreq>\n    <priority>0.8</priority>\n  </url>\n`;
  }
  xml += `</urlset>\n`;
  return xml;
}

/**
 * Builds `/sitemap-filings-hot.xml` using the exact same `evaluateFilingIndexability`
 * contract as the filing page renderers. Guarantees zero `noindex`, `batch_test_`,
 * incomplete, or non-canonical URLs can ever slip into the sitemap.
 */
export function buildHotFilingsSitemapXml(announcements: any[], now: number = Date.now()): string {
  const seenIds = new Set<string>();
  const seenLocs = new Set<string>();
  let xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`;

  for (const ann of announcements || []) {
    const newsId = String(ann?.id || ann?.newsId || '').trim();
    if (!newsId || seenIds.has(newsId)) continue;
    seenIds.add(newsId);

    const decision = evaluateFilingIndexability(ann, newsId, now);
    if (!decision.indexable) continue;

    const loc = canonicalFilingUrl(ann, newsId);
    if (seenLocs.has(loc)) continue;
    seenLocs.add(loc);

    const lastmodTag = decision.lastmodDate ? `<lastmod>${escapeXml(decision.lastmodDate)}</lastmod>` : '';
    xml += `  <url><loc>${escapeXml(loc)}</loc>${lastmodTag}</url>\n`;
  }

  xml += `</urlset>\n`;
  return xml;
}

export interface CachedSitemapEntry {
  xml: string;
  expiresAt: number;
}

const sitemapCache = new Map<string, CachedSitemapEntry>();

export async function getCachedSitemapXml(
  key: string,
  ttlMs: number,
  builder: () => Promise<string> | string
): Promise<{ xml: string; hit: boolean }> {
  const now = Date.now();
  const cached = sitemapCache.get(key);
  if (cached && cached.expiresAt > now) {
    return { xml: cached.xml, hit: true };
  }
  const xml = await builder();
  sitemapCache.set(key, { xml, expiresAt: now + ttlMs });
  return { xml, hit: false };
}

export function clearSitemapCache(key?: string): void {
  if (key) {
    sitemapCache.delete(key);
  } else {
    sitemapCache.clear();
  }
}
