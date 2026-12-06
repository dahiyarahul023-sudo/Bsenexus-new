import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertExplicitOffsetIso,
  formatOfficialFilingTime,
  parseOfficialExchangeTimestamp,
  resolveOfficialFilingTimestamps,
} from '../../src/shared/filingTimestampContract.js';
import { publicFilingPresentation } from '../../src/shared/filingPresentation.js';
import { filingsData, resultsData } from '../ai/market.js';

const FIXED_NOW = Date.parse('2026-12-05T14:25:00+05:30');

test('Official BSE publication timestamp formats in IST with seconds and never double-converts', () => {
  const filing = {
    id: 'bse_9001',
    scrip_cd: '500325',
    companyName: 'Reliance Industries Limited',
    subject: 'Standalone and Consolidated Financial Results',
    News_submission_dt: '2026-12-05T14:10:20',
    _sourceObservedAt: Date.parse('2026-12-05T14:10:55+05:30'),
    fetched_at: Date.parse('2026-12-05T14:11:10+05:30'),
    pdfLink: 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/rel-q2.pdf',
  };

  const resolved = resolveOfficialFilingTimestamps(filing, { nowMs: FIXED_NOW });
  assert.equal(resolved.exchange, 'BSE');
  assert.equal(resolved.exchangePublishedAt, '2026-12-05T14:10:20+05:30');
  assert.equal(resolved.exchangePublishedAtSource, 'bse_submission');
  assert.equal(resolved.exchangePublishedAtPrecision, 'second');
  assert.equal(resolved.sourceObservedAt, '2026-12-05T14:10:55+05:30');
  assert.equal(resolved.ingestedAt, '2026-12-05T14:11:10+05:30');

  // Feeding the resolved ISO back in MUST NOT shift by +05:30 again!
  const reParsed = resolveOfficialFilingTimestamps(
    { ...filing, exchangePublishedAt: resolved.exchangePublishedAt },
    { nowMs: FIXED_NOW }
  );
  assert.equal(reParsed.exchangePublishedAt, '2026-12-05T14:10:20+05:30');

  // Unified display across Feed, Filing Detail, Watchlist Results, Calendar confirmed filing
  const formatted = formatOfficialFilingTime(filing, { nowMs: FIXED_NOW });
  assert.equal(formatted.isAvailable, true);
  assert.equal(formatted.label, 'Published on BSE');
  assert.match(formatted.displayText, /05 Dec 2026, 02:10:20 PM IST/);
  assert.equal(formatted.fullWithLabel, 'Published on BSE: 05 Dec 2026, 02:10:20 PM IST');
  assert.equal(formatted.relativeText, '14m ago'); // Strictly from official 14:10:20, not ingested 14:11:10

  // Filing detail presentation agrees with Feed formatter
  const detail = publicFilingPresentation({
    ...filing,
    exchangePublishedAt: resolved.exchangePublishedAt,
  });
  assert.equal(detail.publishedLabel, 'Published on BSE');
  assert.match(detail.date, /05 Dec 2026, 02:10:20 PM IST/);
  assert.equal(detail.fullDateWithLabel, 'Published on BSE: 05 Dec 2026, 02:10:20 PM IST');
});

test('Missing or malformed official timestamp stays null and displays BSE time unavailable (never fetched_at or meetingDate)', () => {
  const filingMissing = {
    id: 'bse_missing_time',
    scrip_cd: '500325',
    companyName: 'Reliance Industries Limited',
    subject: 'Board Meeting Intimation',
    meetingDate: '2026-12-20',
    _sourceObservedAt: Date.parse('2026-12-05T14:12:00+05:30'),
    fetched_at: Date.parse('2026-12-05T14:12:05+05:30'),
    bseTime: 'not-a-valid-date',
  };

  const resolved = resolveOfficialFilingTimestamps(filingMissing, { nowMs: FIXED_NOW });
  assert.equal(resolved.exchangePublishedAt, null);
  assert.equal(resolved.exchangePublishedAtMs, null);
  assert.equal(resolved.sourceObservedAt, '2026-12-05T14:12:00+05:30');

  const formatted = formatOfficialFilingTime(filingMissing, { nowMs: FIXED_NOW });
  assert.equal(formatted.isAvailable, false);
  assert.equal(formatted.displayText, 'BSE time unavailable');
  assert.equal(formatted.fullWithLabel, 'BSE time unavailable');
  assert.equal(formatted.relativeText, 'BSE time unavailable');

  // Legacy overwritten bseTime equal to fetched_at on a meetingDate row must NOT be mislabeled as official BSE time
  const legacyOverwritten = {
    id: 'bse_legacy_overwrite',
    scrip_cd: '500325',
    meetingDate: '2026-12-20',
    fetched_at: Date.parse('2026-12-05T14:12:05+05:30'),
    bseTime: new Date(Date.parse('2026-12-05T14:12:05+05:30')).toISOString(),
  };
  assert.equal(resolveOfficialFilingTimestamps(legacyOverwritten, { nowMs: FIXED_NOW }).exchangePublishedAt, null);
});

test('Naive official timestamp without explicit offset is rejected by assertExplicitOffsetIso and strict parser', () => {
  assert.throws(() => assertExplicitOffsetIso('2026-12-05T14:10:20'), /offset/i);
  assert.equal(assertExplicitOffsetIso('2026-12-05T14:10:20+05:30'), '2026-12-05T14:10:20+05:30');
  assert.equal(assertExplicitOffsetIso('2026-12-05T08:40:20Z'), '2026-12-05T08:40:20Z');
  assert.equal(assertExplicitOffsetIso(null), null);

  assert.equal(parseOfficialExchangeTimestamp('2026-12-05T14:10:20', { allowNativeIst: false, nowMs: FIXED_NOW }), null);
  assert.equal(parseOfficialExchangeTimestamp('2026-02-30T14:10:20+05:30', { nowMs: FIXED_NOW }), null);
});

test('NSE and mixed filings never display "Published on BSE"', () => {
  const nseFiling = {
    id: 'corp_nse_12345',
    _source: 'NSE_CORP',
    exchangePublishedAt: '2026-12-05T14:10:20+05:30',
    pdfLink: 'https://nsearchives.nseindia.com/corporate/test.pdf',
  };
  const nseFmt = formatOfficialFilingTime(nseFiling, { nowMs: FIXED_NOW });
  assert.equal(nseFmt.exchange, 'NSE');
  assert.equal(nseFmt.label, 'Published on NSE');
  assert.doesNotMatch(nseFmt.fullWithLabel, /Published on BSE/);

  const mixedFiling = {
    id: 'corp_nse_999',
    scrip_cd: '500325',
    exchange: 'MIXED',
    exchangePublishedAt: '2026-12-05T14:10:20+05:30',
  };
  const mixedFmt = formatOfficialFilingTime(mixedFiling, { nowMs: FIXED_NOW });
  assert.equal(mixedFmt.label, 'Exchange published');
  assert.doesNotMatch(mixedFmt.fullWithLabel, /Published on BSE/);
});

test('MCP filingsData bounded keyset read handles inclusive after, same-second ties, DB errors, and empty watchlist without widening', async () => {
  const t1 = Date.parse('2026-12-05T14:10:20+05:30');
  const t2 = Date.parse('2026-12-05T14:10:20+05:30'); // Exact same second tie!
  const t3 = Date.parse('2026-12-05T13:00:00+05:30');

  const rows = [
    {
      id: 'f_a',
      scrip_cd: '500325',
      companyName: 'Reliance Industries Limited',
      subject: 'Filing A',
      category: 'RESULTS',
      bseTimestamp: t1,
      exchangePublishedAt: '2026-12-05T14:10:20+05:30',
      exchangePublishedAtPrecision: 'second',
      _sourceObservedAt: t1 + 5000,
      fetched_at: t1 + 8000,
      pdfLink: 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/a.pdf',
    },
    {
      id: 'f_b',
      scrip_cd: '500325',
      companyName: 'Reliance Industries Limited',
      subject: 'Filing B same second',
      category: 'OTHER',
      bseTimestamp: t2,
      exchangePublishedAt: '2026-12-05T14:10:20+05:30',
      exchangePublishedAtPrecision: 'second',
      _sourceObservedAt: t2 + 6000,
      fetched_at: t2 + 9000,
      pdfLink: 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/b.pdf',
    },
    {
      id: 'f_c',
      scrip_cd: '500325',
      companyName: 'Reliance Industries Limited',
      subject: 'Older filing C',
      category: 'OTHER',
      bseTimestamp: t3,
      exchangePublishedAt: '2026-12-05T13:00:00+05:30',
      exchangePublishedAtPrecision: 'second',
      fetched_at: t3 + 5000,
    },
  ];

  // Bounded company read mock simulating keyset pagination
  let boundedCalls = 0;
  const mockBoundedCompany = async (opts: any) => {
    boundedCalls++;
    const filtered = rows
      .filter(r => r.scrip_cd === opts.scripCode)
      .filter(r => (opts.afterMs == null ? true : r.bseTimestamp >= opts.afterMs))
      .filter(r => {
        if (opts.beforeMs == null) return true;
        if (r.bseTimestamp < opts.beforeMs) return true;
        if (r.bseTimestamp === opts.beforeMs && opts.beforeId) return r.id > opts.beforeId;
        return false;
      })
      .sort((a, b) => b.bseTimestamp - a.bseTimestamp || a.id.localeCompare(b.id));
    return {
      rows: filtered.slice(0, opts.limit),
      hasMore: filtered.length > opts.limit,
      scanned: filtered.length,
      usedCanonicalIndex: true,
      fromCache: false,
    };
  };

  // Page 1 (limit 1) gets f_a and exposes keyset nextBefore + nextBeforeId
  const p1 = await filingsData(
    { company: '500325', limit: 1, detail: 'brief' },
    { boundedCompany: mockBoundedCompany as any }
  );
  assert.equal(boundedCalls, 1);
  assert.equal(p1.filings.length, 1);
  assert.equal(p1.filings[0].id, 'f_a');
  assert.equal(p1.filings[0].exchangePublishedAt, '2026-12-05T14:10:20+05:30');
  assert.equal(p1.filings[0].publishedLabel, 'Published on BSE');
  assert.equal(p1.hasMore, true);
  assert.equal(p1.nextBeforeId, 'f_a');

  // Page 2 using before + beforeId returns same-second tie f_b without skipping or duplicating f_a
  const p2 = await filingsData(
    { company: '500325', limit: 2, before: p1.nextBefore!, beforeId: p1.nextBeforeId!, detail: 'full' },
    { boundedCompany: mockBoundedCompany as any }
  );
  assert.deepEqual(
    p2.filings.map((i: any) => i.id),
    ['f_b', 'f_c']
  );

  // Inclusive after at exact timestamp returns BOTH same-second records
  const afterRes = await filingsData(
    { company: '500325', limit: 5, after: '2026-12-05T14:10:20+05:30' },
    { boundedCompany: mockBoundedCompany as any }
  );
  assert.deepEqual(
    afterRes.filings.map((i: any) => i.id),
    ['f_a', 'f_b']
  );

  // Empty watchlist MUST return 0 items without widening to market-wide feed
  let marketCalled = false;
  const emptyWl = await filingsData(
    { limit: 10 },
    {
      scripCodes: [],
      recent: async () => {
        marketCalled = true;
        return rows;
      },
    }
  );
  assert.equal(emptyWl.count, 0);
  assert.equal(emptyWl.filings.length, 0);
  assert.equal(marketCalled, false);

  // DB failure MUST throw (never silently pretend "no filings")
  await assert.rejects(
    () =>
      filingsData(
        { company: '500325', limit: 5 },
        {
          boundedCompany: async () => {
            throw new Error('supabase_down');
          },
        }
      ),
    /supabase_down/
  );

  // resultsData preserves additive official timestamps & provenance
  const resultsOut = await resultsData(
    '500325',
    { limit: 4, offset: 0, detail: 'brief' },
    async () => [
      {
        id: 'res_1',
        scrip_cd: '500325',
        companyName: 'Reliance Industries Limited',
        subject: 'Q2 Financial Results',
        periodOrMeeting: 'Q2 FY27',
        status: 'declared',
        isOutcome: true,
        resultDeclarationTime: '2026-12-05T14:10:20+05:30',
        pdfLink: 'https://www.bseindia.com/xml-data/corpfiling/AttachLive/rel-q2.pdf',
      },
    ]
  );
  assert.equal(resultsOut.results.length, 1);
  assert.equal(resultsOut.results[0].exchangePublishedAt, '2026-12-05T14:10:20+05:30');
  assert.equal(resultsOut.results[0].publishedLabel, 'Published on BSE');
});
