import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { once } from 'node:events';
import {
  buildCanonicalHostRedirect,
  canonicalHostRedirectMiddleware,
} from '../services/hostCanonical.js';
import {
  RELIANCE_DEC1_GST_PILOT,
  evaluateFilingIndexability,
  matchEditorialPilotFiling,
} from '../services/filingPilotContent.js';
import {
  buildCoreSitemapXml,
  buildCompaniesSitemapXml,
  buildGuidesSitemapXml,
  buildHotFilingsSitemapXml,
  getCachedSitemapXml,
  clearSitemapCache,
} from '../services/sitemapService.js';
import {
  filingCard,
  publicFilingDocumentTitle,
  publicFilingShareTitle,
  truncatePreservingDateTokens,
} from '../services/publicCards.js';
import { renderCard } from '../services/cardImage.js';
import {
  prerenderCompanyHtml,
  prerenderFilingHtml,
} from '../services/seoPrerender.js';
import {
  buildStorySessionPayload,
  selectSignedMovers,
  type LiveMoverItem,
} from '../services/storyFeedService.js';
import {
  evaluateStoryMarketSession,
  resolveTickerSessionChip,
} from '../../src/shared/marketTimings.js';
import { buildStoryChapters } from '../../src/components/story/storyBuilder.js';

const MOCK_TEMPLATE =
  '<!DOCTYPE html><html><head><title>Bsenexus</title><meta name="robots" content="index, follow" /></head><body><div id="root"></div></body></html>';

describe('1. Canonical Host Consolidation (www.bsenexus.in -> https://bsenexus.in)', () => {
  test('single-hop 301 preserves path and safe query across public routes, no loop on apex/localhost', async (t) => {
    const app = express();
    app.use(canonicalHostRedirectMiddleware);
    app.get('/company/:symbol', (req, res) => res.status(200).send(`ok:${req.params.symbol}`));
    app.get('/nonexistent-404', (_req, res) => res.status(404).send('not-found'));
    app.all('/api/announcements', (_req, res) => res.status(200).json({ ok: true }));
    app.all('/mcp', (_req, res) => res.status(200).json({ mcp: true }));

    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const port = (server.address() as any).port;
    const rawRequest = (method: string, reqPath: string, host: string) =>
      new Promise<{ status: number; location: string | undefined }>((resolve, reject) => {
        const req = http.request(
          { host: '127.0.0.1', port, method, path: reqPath, headers: { Host: host } },
          (res) => {
            res.resume();
            res.on('end', () => resolve({ status: res.statusCode || 0, location: res.headers.location }));
          }
        );
        req.on('error', reject);
        req.end();
      });

    for (const [reqPath, expectedLoc] of [
      ['/', 'https://bsenexus.in/'],
      ['/company/RELIANCE', 'https://bsenexus.in/company/RELIANCE'],
      ['/filing/RELIANCE/ann_123?tab=pdf', 'https://bsenexus.in/filing/RELIANCE/ann_123?tab=pdf'],
      ['/results-calendar', 'https://bsenexus.in/results-calendar'],
      ['/sitemap.xml', 'https://bsenexus.in/sitemap.xml'],
      ['/nonexistent-404', 'https://bsenexus.in/nonexistent-404'],
    ]) {
      const res = await rawRequest('GET', reqPath, 'www.bsenexus.in');
      assert.equal(res.status, 301, `expected 301 for www ${reqPath}`);
      assert.equal(res.location, expectedLoc);
    }

    // HEAD request also redirects 301
    const headRes = await rawRequest('HEAD', '/company/RELIANCE', 'www.bsenexus.in');
    assert.equal(headRes.status, 301);
    assert.equal(headRes.location, 'https://bsenexus.in/company/RELIANCE');

    // Apex host and localhost never loop
    const apexRes = await rawRequest('GET', '/company/RELIANCE', 'bsenexus.in');
    assert.equal(apexRes.status, 200);

    const apex404 = await rawRequest('GET', '/nonexistent-404', 'bsenexus.in');
    assert.equal(apex404.status, 404);

    // Protected routes bypass redirect
    const apiRes = await rawRequest('GET', '/api/announcements', 'www.bsenexus.in');
    assert.equal(apiRes.status, 200);

    const mcpRes = await rawRequest('GET', '/mcp', 'www.bsenexus.in');
    assert.equal(mcpRes.status, 200);
  });

  test('blocks protocol-relative open redirects, CRLF injection, unsafe query redirects, and POST methods', () => {
    assert.equal(
      buildCanonicalHostRedirect('www.bsenexus.in', '//evil.com/phish', 'GET'),
      'https://bsenexus.in/evil.com/phish'
    );
    assert.equal(
      buildCanonicalHostRedirect('www.bsenexus.in', '/company/TCS?redirect=https://evil.com&tab=filings', 'GET'),
      'https://bsenexus.in/company/TCS?tab=filings'
    );
    assert.equal(
      buildCanonicalHostRedirect('www.bsenexus.in', '/company/TCS\r\nSet-Cookie: bad=1', 'GET'),
      'https://bsenexus.in/company/TCSSet-Cookie:%20bad=1'
    );
    assert.equal(buildCanonicalHostRedirect('www.bsenexus.in', '/company/TCS', 'POST'), null);
    assert.equal(buildCanonicalHostRedirect('www.bsenexus.in', '/auth/google/callback', 'GET'), null);
    assert.equal(buildCanonicalHostRedirect('www.bsenexus.in', '/token', 'GET'), null);
    assert.equal(buildCanonicalHostRedirect('www.bsenexus.in', '/register', 'GET'), null);
    assert.equal(buildCanonicalHostRedirect('www.bsenexus.in', '/health', 'GET'), null);
    assert.equal(buildCanonicalHostRedirect('bsenexus.in', '/company/TCS', 'GET'), null);
    assert.equal(buildCanonicalHostRedirect('localhost:3000', '/company/TCS', 'GET'), null);
  });
});

describe('2. Sitemaps & Archive Indexability Parity', () => {
  const auditNow = Date.parse('2026-12-07T12:00:00Z');

  const recentHotFiling = {
    id: 'hot_500180_dec06',
    symbol: 'HDFCBANK',
    scripCode: '500180',
    companyName: 'HDFC Bank Limited',
    subject: 'Intimation of Schedule of Analyst Meet',
    bseTime: '2026-12-06T11:30:00',
    pdfLink: 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/hdfc.pdf',
  };

  const oldArchiveFiling = {
    id: 'old_500325_oct30',
    symbol: 'RELIANCE',
    scripCode: '500325',
    companyName: 'Reliance Industries Ltd',
    subject: 'Financial Results for Q2 FY27',
    bseTime: '2026-10-30T17:15:00',
    pdfLink: 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/rel-oct30.pdf',
  };

  const incompleteFiling = {
    id: 'incomplete_dec06',
    symbol: 'TCS',
    scripCode: '532540',
    companyName: 'TCS Ltd',
    subject: 'Update without PDF',
    bseTime: '2026-12-06T12:00:00',
  };

  const batchTestFiling = {
    id: 'batch_test_999',
    symbol: 'INFY',
    scripCode: '500209',
    companyName: 'Infosys Ltd',
    subject: 'Test filing',
    bseTime: '2026-12-06T12:00:00',
    pdfLink: 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/test.pdf',
  };

  const dec1RelianceGstPilot = {
    id: 'rel_gst_dec01_2026',
    symbol: 'RELIANCE',
    scripCode: '500325',
    companyName: 'Reliance Industries Ltd',
    subject: 'Reliance Industries Ltd - 500325 - Disclosure under Regulation 30 of SEBI (LODR) Regulations, 2015',
    details: 'Disclosure under Regulation 30',
    bseTime: '2026-12-01T16:23:50',
    fetched_at: Date.parse('2026-12-01T16:24:25+05:30'),
    pdfLink: 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/ril-gst-dec1.pdf',
  };

  test('shared indexability policy keeps old archive noindex while admitting recent hot filings and approved pilot', () => {
    const hotDecision = evaluateFilingIndexability(recentHotFiling, recentHotFiling.id, auditNow);
    assert.equal(hotDecision.indexable, true);
    assert.equal(hotDecision.reason, 'recent_hot_filing');

    const oldDecision = evaluateFilingIndexability(oldArchiveFiling, oldArchiveFiling.id, auditNow);
    assert.equal(oldDecision.indexable, false);
    assert.equal(oldDecision.robots, 'noindex, follow');

    const incDecision = evaluateFilingIndexability(incompleteFiling, incompleteFiling.id, auditNow);
    assert.equal(incDecision.indexable, false);
    assert.equal(incDecision.robots, 'noindex, follow');

    const testDecision = evaluateFilingIndexability(batchTestFiling, batchTestFiling.id, auditNow);
    assert.equal(testDecision.indexable, false);
    assert.equal(testDecision.robots, 'noindex, nofollow');

    const pilotDecision = evaluateFilingIndexability(dec1RelianceGstPilot, dec1RelianceGstPilot.id, auditNow);
    assert.equal(pilotDecision.indexable, true);
    assert.equal(pilotDecision.reason, 'editorial_pilot');
    assert.ok(pilotDecision.robots.startsWith('index, follow'));

    // HTML prerender agrees 100% with the sitemap decision
    const oldHtml = prerenderFilingHtml(oldArchiveFiling, 'RELIANCE', oldArchiveFiling.id, MOCK_TEMPLATE);
    assert.ok(oldHtml.includes('<meta name="robots" content="noindex, follow"'));
    // Still renders full content for users
    assert.ok(oldHtml.includes('Financial Results for Q2 FY27'));
  });

  test('hot-filings sitemap excludes noindex, incomplete, and batch_test_ entries; core/companies exclude aliases and fake lastmod', () => {
    const hotXml = buildHotFilingsSitemapXml(
      [recentHotFiling, oldArchiveFiling, incompleteFiling, batchTestFiling, dec1RelianceGstPilot],
      auditNow
    );
    assert.ok(hotXml.includes('https://bsenexus.in/filing/HDFCBANK/hot_500180_dec06'));
    assert.ok(hotXml.includes('https://bsenexus.in/filing/RELIANCE/rel_gst_dec01_2026'));
    assert.ok(!hotXml.includes('old_500325_oct30'), 'old noindex archive filing must NOT enter hot sitemap');
    assert.ok(!hotXml.includes('incomplete_dec06'), 'incomplete filing must NOT enter hot sitemap');
    assert.ok(!hotXml.includes('batch_test_999'), 'batch_test_ must NEVER enter hot sitemap');
    assert.ok(!hotXml.includes('www.bsenexus.in'), 'sitemap must never emit www URLs');

    const coreXml = buildCoreSitemapXml([{ slug: 'sebi-lodr-regulation-30', updatedAt: '2026-11-15' }]);
    assert.ok(!coreXml.includes('www.bsenexus.in'));
    assert.ok(!coreXml.includes('/live<'));
    assert.ok(!coreXml.includes('/privacy<'));
    assert.ok(!coreXml.includes('/settings<'));
    // Static core pages do not stamp fake wall-clock today lastmod
    const homeBlock = coreXml.match(/<url>[\s\S]*?<loc>https:\/\/bsenexus\.in\/<\/loc>[\s\S]*?<\/url>/)?.[0] || '';
    assert.ok(!homeBlock.includes('<lastmod>'), 'home URL must not stamp synthetic wall-clock lastmod');
    assert.ok(coreXml.includes('<lastmod>2026-11-15</lastmod>'), 'genuine guide updatedAt lastmod is preserved');

    const companiesXml = buildCompaniesSitemapXml([
      { symbol: 'RELIANCE' },
      { symbol: 'TCS' },
      { symbol: 'ZOMATO' },
      { symbol: 'BAJAJAUTO' },
      { symbol: 'RELIANCE' },
    ]);
    assert.ok(companiesXml.includes('https://bsenexus.in/company/RELIANCE'));
    assert.ok(companiesXml.includes('https://bsenexus.in/company/TCS'));
    assert.ok(!companiesXml.includes('/company/ZOMATO'));
    assert.ok(!companiesXml.includes('/company/BAJAJAUTO'));
    assert.equal(companiesXml.match(/\/company\/RELIANCE/g)?.length, 1);

    const guidesXml = buildGuidesSitemapXml([{ slug: 'sebi-lodr-regulation-30' }]);
    assert.ok(guidesXml.includes('https://bsenexus.in/guides/sebi-lodr-regulation-30'));
    assert.ok(!guidesXml.includes('<lastmod>'));
  });

  test('getCachedSitemapXml serves cached XML on repeated crawler hits without re-running builder', async () => {
    clearSitemapCache('test-sitemap-key');
    let builds = 0;
    const first = await getCachedSitemapXml('test-sitemap-key', 60_000, async () => {
      builds++;
      return '<urlset></urlset>';
    });
    const second = await getCachedSitemapXml('test-sitemap-key', 60_000, async () => {
      builds++;
      return '<urlset><url/></urlset>';
    });
    assert.equal(first.hit, false);
    assert.equal(second.hit, true);
    assert.equal(builds, 1);
    assert.equal(second.xml, '<urlset></urlset>');
    clearSitemapCache('test-sitemap-key');
  });
});

describe('3. Share Cards, Event-First Filing Titles, Date Preservation & Honest Latency Copy', () => {
  test('Wipro-style filing builds event-first OG and document title without repeating issuer name', () => {
    const wipro = {
      id: 'wipro_2026_01',
      companyName: 'Wipro Limited',
      symbol: 'WIPRO',
      scripCode: '507685',
      subject: 'Wipro Limited - 507685 - Grant of Restricted Stock Units under Employee Stock Option Plan',
      bseTime: '2026-12-06T14:15:00',
      pdfLink: 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/wipro.pdf',
    };

    const shareTitle = publicFilingShareTitle(wipro.companyName, wipro.subject, wipro.scripCode);
    const docTitle = publicFilingDocumentTitle(wipro.companyName, wipro.subject, wipro.scripCode);
    assert.ok(shareTitle.startsWith('Grant of Restricted Stock Units'), `expected event-first title, got: ${shareTitle}`);
    assert.equal((shareTitle.match(/Wipro/gi) || []).length, 1, 'issuer must appear only once in OG title');
    assert.equal((docTitle.match(/Wipro/gi) || []).length, 1, 'issuer must appear only once in <title>');

    const html = prerenderFilingHtml(wipro, 'WIPRO', wipro.id, MOCK_TEMPLATE);
    const titleTag = html.match(/<title>([^<]+)<\/title>/)?.[1] || '';
    assert.equal((titleTag.match(/Wipro/gi) || []).length, 1, `document <title> repeated issuer: ${titleTag}`);
  });

  test('Dynacons-style long filing preserves exact date & year 2026 intact without cutting off year', () => {
    const longDynaconsSubject =
      'Dynacons Systems & Solutions Limited - 532365 - Intimation of Schedule of Analyst / Institutional Investor Meeting under Regulation 30 of SEBI (LODR) Regulations scheduled on December 11, 2026';

    const shareTitle = publicFilingShareTitle(
      'Dynacons Systems & Solutions Limited',
      longDynaconsSubject,
      '532365'
    );
    assert.ok(shareTitle.includes('December 11, 2026'), `year/date must stay intact, got: ${shareTitle}`);
    assert.ok(!shareTitle.includes('20…'), 'must never cut off the year mid-digits');
    assert.equal((shareTitle.match(/Dynacons/gi) || []).length, 1, 'issuer must not repeat');

    const truncated = truncatePreservingDateTokens(
      'Intimation of Extra-Ordinary General Meeting and Postal Ballot Notice scheduled on 11 Dec 2026',
      65
    );
    assert.ok(truncated.includes('11 Dec 2026'), `date token must stay intact, got: ${truncated}`);
  });

  test('1200x630 share card PNG renders cleanly for long company names with revisioned URL', async () => {
    const longCompanyFiling = {
      id: 'dynacons_dec_2026',
      companyName: 'Dynacons Systems & Solutions Limited (Enterprise IT Infrastructure & Cloud Services)',
      symbol: 'DSSL',
      scripCode: '532365',
      subject: 'Intimation of Schedule of Analyst Meeting on December 11, 2026',
      bseTime: '2026-12-06T16:10:00',
      pdfLink: 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/dssl.pdf',
    };
    const card = filingCard(longCompanyFiling, longCompanyFiling.id);
    const png = await renderCard(card.art);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);

    // Changing artwork updates revision hash while canonical filing URL stays identical
    const card2 = filingCard({ ...longCompanyFiling, subject: 'Updated schedule on December 12, 2026' }, longCompanyFiling.id);
    assert.notEqual(card.image, card2.image);
  });

  test('homepage HTML, SEO pre-renderer, and LLM docs replace unsupported 15s latency claims', () => {
    const filesToCheck = [
      'index.html',
      'public/llms.txt',
      'public/llms-full.txt',
      'server/services/seoPrerender.ts',
    ];
    for (const rel of filesToCheck) {
      const content = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
      assert.doesNotMatch(
        content,
        /within\s+15\s+seconds|<15s\s+latency|15s\s+BSE/i,
        `${rel} still contains an unsupported 15-second latency claim`
      );
    }
    const indexHtml = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
    assert.ok(
      indexHtml.includes('as soon as we receive the exchange filing'),
      'index.html must state honest exchange-receipt phrasing'
    );
  });
});

describe('4. Controlled Editorial Pilot (Dec 1, 2026 Reliance GST Reg 30 Filing)', () => {
  const reliancePilotRow = {
    id: 'ril_dec1_gst_2026',
    symbol: 'RELIANCE',
    scripCode: '500325',
    companyName: 'Reliance Industries Ltd',
    subject: 'Reliance Industries Ltd - 500325 - Disclosure under Regulation 30 of SEBI (LODR) Regulations, 2015',
    details: 'Regulation 30 disclosure',
    bseTime: '2026-12-01T16:23:50',
    fetched_at: Date.parse('2026-12-01T16:24:31+05:30'),
    pdfLink: 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/ril-gst-20261201.pdf',
  };

  test('SSR HTML renders approved summary, preserves alleged qualifier, exact BSE timestamp, hub link, and indexability', () => {
    const matched = matchEditorialPilotFiling(reliancePilotRow, reliancePilotRow.id);
    assert.equal(matched?.id, RELIANCE_DEC1_GST_PILOT.id);

    const html = prerenderFilingHtml(reliancePilotRow, 'RELIANCE', reliancePilotRow.id, MOCK_TEMPLATE);
    assert.ok(html.includes(RELIANCE_DEC1_GST_PILOT.approvedSummary), 'must include exact approved summary');
    assert.ok(html.includes('alleged'), 'must preserve "alleged" qualification');
    assert.ok(html.includes('01 Dec 2026, 04:23:50 PM IST'), 'must display exact BSE publication timestamp');
    assert.ok(html.includes('2026-12-01T16:23:50+05:30'), 'must embed exact ISO exchange publication timestamp');
    assert.ok(html.includes('Distinct from the GST order date'), 'must distinguish exchange time from order/ingestion times');
    assert.ok(html.includes('primary source'), 'must state exchange PDF is primary source');
    assert.ok(html.includes('href="/company/RELIANCE"'), 'must link back to Reliance company hub');
    assert.ok(html.includes('<meta name="robots" content="index, follow'), 'approved pilot must be indexable');
    assert.ok(html.includes('https://www.bseindia.com/xml-data/corpfiling/AttachLive/ril-gst-20261201.pdf'));

    const titleTag = html.match(/<title>([^<]+)<\/title>/)?.[1] || '';
    assert.equal((titleTag.match(/Reliance/gi) || []).length, 1, `pilot <title> must not repeat issuer: ${titleTag}`);
    assert.ok(titleTag.includes('₹1.40 Cr GST Penalty Order'));
  });

  test('/company/RELIANCE hub links to the Dec 1 GST pilot with specific anchor text', () => {
    const html = prerenderCompanyHtml(
      {
        companyName: 'Reliance Industries Limited',
        recentFilings: [
          {
            id: reliancePilotRow.id,
            scripCode: '500325',
            symbol: 'RELIANCE',
            headline: reliancePilotRow.subject,
            bseTime: reliancePilotRow.bseTime,
          },
        ],
      },
      'RELIANCE',
      '500325',
      MOCK_TEMPLATE
    );
    assert.ok(
      html.includes(`href="/filing/RELIANCE/${reliancePilotRow.id}"`),
      'hub must link to exact canonical filing path'
    );
    assert.ok(
      html.includes(RELIANCE_DEC1_GST_PILOT.hubAnchorText),
      'hub must use specific anchor text for the pilot filing'
    );
  });

  test('unrelated Reliance archive filing is NOT matched by the Dec 1 pilot and stays noindex', () => {
    const unrelatedReliance = {
      ...reliancePilotRow,
      id: 'ril_oct30_results',
      subject: 'Financial Results for Q2 FY27',
      bseTime: '2026-10-30T17:15:00',
    };
    assert.equal(matchEditorialPilotFiling(unrelatedReliance, unrelatedReliance.id), null);
    const decision = evaluateFilingIndexability(unrelatedReliance, unrelatedReliance.id, Date.parse('2026-12-07T12:00:00Z'));
    assert.equal(decision.indexable, false);
    assert.equal(decision.robots, 'noindex, follow');
  });
});

describe('5. Market-Close QA Replay (15:29 / 15:35 / 15:46 / 15:55 IST) & Strict Mover Sign Filtering', () => {
  test('15:29 IST: continuous trading — Story API does NOT advertise closing edition or full-day wrap', () => {
    const t1529 = new Date('2026-12-08T15:29:00+05:30');
    const storySession = buildStorySessionPayload(t1529, { holidayName: null, verifiedCashClose: false });
    const tickerChip = resolveTickerSessionChip({
      hasIndices: true,
      stale: false,
      marketSession: storySession.marketSession,
      marketPhase: storySession.phase,
    });

    assert.equal(storySession.phase, 'CTS_LIVE');
    assert.equal(storySession.isMarketOpen, true);
    assert.equal(storySession.officialClosePending, true);
    assert.doesNotMatch(storySession.editionBadge, /closing|wrap/i);
    assert.doesNotMatch(storySession.description, /full-day wrap|closing edition/i);
    assert.equal(tickerChip.label, 'MARKET LIVE');
  });

  test('15:35 IST: closing auction — Story labels Official close pending with exchange + quote timestamp + separate refresh time', () => {
    const t1535 = new Date('2026-12-08T15:35:00+05:30');
    const storySession = buildStorySessionPayload(t1535, { holidayName: null, verifiedCashClose: false });
    const tickerChip = resolveTickerSessionChip({
      hasIndices: true,
      stale: false,
      marketSession: storySession.marketSession,
      marketPhase: storySession.phase,
    });

    assert.equal(storySession.phase, 'CAS_ORDER_ENTRY');
    assert.equal(storySession.officialClosePending, true);
    assert.match(storySession.closeLabel, /official close pending/i);
    assert.equal(tickerChip.label, 'CLOSING AUCTION');

    const chapters = buildStoryChapters(
      {
        timestamp: t1535.getTime(),
        providerRefreshedAt: t1535.toISOString(),
        session: storySession,
        indices: {
          sensex: {
            price: 81420.5,
            change: 185.2,
            changePercent: 0.23,
            exchange: 'BSE',
            quoteTimestamp: '2026-12-08T15:30:00+05:30',
            providerRefreshedAt: t1535.toISOString(),
          },
          nifty: {
            price: 24610.75,
            change: 52.4,
            changePercent: 0.21,
            exchange: 'NSE',
            quoteTimestamp: '2026-12-08T15:30:00+05:30',
            providerRefreshedAt: t1535.toISOString(),
          },
        },
        movers: {
          quoteExchange: 'NSE',
          exchangeNote: 'NSE quote sample (does not establish BSE official cash close)',
          quoteTimestamp: '2026-12-08T15:30:00+05:30',
          providerRefreshedAt: t1535.toISOString(),
          topGainers: [
            { symbol: 'BEL', name: 'Bharat Electronics', scripCode: '500049', price: 312.4, change: 0.25, changePercent: 0.08, exchange: 'NSE' },
          ],
          topLosers: [],
        },
      },
      t1535.getTime(),
      true
    );

    const pulse = chapters.find((c) => c.id === 'market-pulse');
    assert.ok(pulse, 'market-pulse chapter should exist');
    const serialized = JSON.stringify(pulse);
    assert.doesNotMatch(serialized, /Latest available session/i, 'must not use vague "Latest available session"');
    assert.match(serialized, /Official close pending/i);
    assert.match(serialized, /Refreshed/i, 'provider refresh time must be shown separately');
    assert.match(serialized, /NSE/i, 'exchange source must be stated');
  });

  test('15:46 IST: post-close transition — ticker chip is CLOSING PREP (never POST-CLOSE TRADE) and agrees with Story API', () => {
    const t1546 = new Date('2026-12-08T15:46:00+05:30');
    const storySession = buildStorySessionPayload(t1546, { holidayName: null, verifiedCashClose: false });
    const tickerChip = resolveTickerSessionChip({
      hasIndices: true,
      stale: false,
      marketSession: storySession.marketSession,
      marketPhase: storySession.phase,
    });

    assert.equal(storySession.phase, 'POST_CLOSE_TRANSITION');
    assert.equal(storySession.marketSession, 'POST_MARKET');
    assert.equal(storySession.officialClosePending, true);
    assert.match(storySession.statusText, /15:50 IST/);
    assert.equal(tickerChip.label, 'CLOSING PREP');
    assert.notEqual(tickerChip.label, 'POST-CLOSE TRADE');
  });

  test('15:55 IST: post-close cash session — ticker chip is POST-CLOSE; unverified NSE sample keeps officialClosePending true', () => {
    const t1555 = new Date('2026-12-08T15:55:00+05:30');
    const storySession = buildStorySessionPayload(t1555, { holidayName: null, verifiedCashClose: false });
    const tickerChip = resolveTickerSessionChip({
      hasIndices: true,
      stale: false,
      marketSession: storySession.marketSession,
      marketPhase: storySession.phase,
    });

    assert.equal(storySession.phase, 'POST_CLOSE_CASH');
    assert.equal(tickerChip.label, 'POST-CLOSE');
    assert.equal(storySession.officialClosePending, true);
    assert.match(storySession.exchangeCloseNote, /NSE quote samples do not establish BSE official cash close/i);

    // Only when verifiedCashClose is explicitly true does closeStatus become VERIFIED_CLOSE
    const verified = evaluateStoryMarketSession(t1555, { holidayName: null, verifiedCashClose: true });
    assert.equal(verified.officialClosePending, false);
    assert.equal(verified.closeStatus, 'VERIFIED_CLOSE');
  });

  test('strict mover sign filtering handles all-positive (Bharat Electronics +0.08%), all-negative, all-flat, and mixed inputs', () => {
    const mk = (symbol: string, name: string, changePercent: number): LiveMoverItem => ({
      symbol,
      name,
      scripCode: '500049',
      price: 300,
      change: Number((3 * changePercent).toFixed(2)),
      changePercent,
      direction: changePercent > 0 ? 'up' : changePercent < 0 ? 'down' : 'flat',
      exchange: 'NSE',
    });

    // 1. All-positive basket including Bharat Electronics +0.08%
    const allPos = selectSignedMovers([
      mk('RELIANCE', 'Reliance Industries', 1.45),
      mk('TCS', 'TCS', 0.92),
      mk('BEL', 'Bharat Electronics', 0.08),
    ]);
    assert.equal(allPos.topGainers.length, 3);
    assert.equal(allPos.topLosers.length, 0, 'all-positive input must yield ZERO losers');
    assert.ok(!allPos.topLosers.some((m) => m.symbol === 'BEL'), 'Bharat Electronics +0.08% must NEVER appear under losers');

    // Also verify buildStoryChapters omits losers slide when given positive stock in topLosers (defense-in-depth)
    const t1546 = Date.parse('2026-12-08T15:46:00+05:30');
    const chaptersAllPos = buildStoryChapters(
      {
        timestamp: t1546,
        movers: {
          topGainers: allPos.topGainers,
          topLosers: [mk('BEL', 'Bharat Electronics', 0.08)], // even if misrouted upstream
        },
      },
      t1546,
      true
    );
    const pulsePos = chaptersAllPos.find((c) => c.id === 'market-pulse')!;
    assert.ok(pulsePos.slides.some((s) => s.id.startsWith('market-topGainers-')));
    assert.ok(!pulsePos.slides.some((s) => s.id.startsWith('market-topLosers-')), 'losers slide must be omitted when no negative movers exist');

    // 2. All-negative basket
    const allNeg = selectSignedMovers([
      mk('INFY', 'Infosys', -1.8),
      mk('WIPRO', 'Wipro', -0.4),
    ]);
    assert.equal(allNeg.topGainers.length, 0, 'all-negative input must yield ZERO gainers');
    assert.equal(allNeg.topLosers.length, 2);
    assert.equal(allNeg.topLosers[0].symbol, 'INFY');

    const chaptersAllNeg = buildStoryChapters(
      {
        timestamp: t1546,
        movers: {
          topGainers: [mk('WIPRO', 'Wipro', -0.4)],
          topLosers: allNeg.topLosers,
        },
      },
      t1546,
      true
    );
    const pulseNeg = chaptersAllNeg.find((c) => c.id === 'market-pulse')!;
    assert.ok(!pulseNeg.slides.some((s) => s.id.startsWith('market-topGainers-')), 'gainers slide must be omitted when all stocks are negative');
    assert.ok(pulseNeg.slides.some((s) => s.id.startsWith('market-topLosers-')));

    // 3. All-flat (0%) basket
    const allFlat = selectSignedMovers([
      mk('ITC', 'ITC Ltd', 0),
      mk('SBIN', 'SBI', 0),
    ]);
    assert.equal(allFlat.topGainers.length, 0);
    assert.equal(allFlat.topLosers.length, 0);
    const chaptersFlat = buildStoryChapters(
      {
        timestamp: t1546,
        movers: {
          topGainers: [mk('ITC', 'ITC Ltd', 0)],
          topLosers: [mk('SBIN', 'SBI', 0)],
        },
      },
      t1546,
      true
    );
    assert.equal(chaptersFlat.find((c) => c.id === 'market-pulse'), undefined, 'empty mover lists must omit market-pulse');

    // 4. Mixed basket
    const mixed = selectSignedMovers([
      mk('RELIANCE', 'Reliance', 2.1),
      mk('BEL', 'Bharat Electronics', 0.08),
      mk('ITC', 'ITC', 0),
      mk('INFY', 'Infosys', -1.2),
      mk('TCS', 'TCS', -0.35),
    ]);
    assert.deepEqual(mixed.topGainers.map((m) => m.symbol), ['RELIANCE', 'BEL']);
    assert.deepEqual(mixed.topLosers.map((m) => m.symbol), ['INFY', 'TCS']);
  });
});
