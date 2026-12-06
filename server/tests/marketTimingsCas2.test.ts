import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAS_2_EFFECTIVE_DATE_IST,
  evaluateIndianMarketSession,
  getMarketScheduleSummary,
  isCas2ScheduleActive,
} from '../../src/shared/marketTimings.js';
import { getMarketSessionStatus } from '../services/marketIndicesService.js';

function istDate(isoWithIst: string): Date {
  return new Date(isoWithIst);
}

test('CAS 2.0 schedule activates on Monday 2026-12-07 IST and stays legacy before it', () => {
  assert.equal(CAS_2_EFFECTIVE_DATE_IST, '2026-12-07');
  assert.equal(isCas2ScheduleActive('2026-12-06'), false);
  assert.equal(isCas2ScheduleActive('2026-12-07'), true);

  // Friday 4 Dec 2026 15:42 IST -> pre-CAS-2.0 post-market
  const preCas = evaluateIndianMarketSession(istDate('2026-12-04T15:42:00+05:30'));
  assert.equal(preCas.isCas2Active, false);
  assert.equal(preCas.isDerivativesOpen, false);
  assert.equal(preCas.phase, 'POST_CLOSE_CASH');

  // Monday 7 Dec 2026 15:42 IST -> CAS 2.0 matching & derivatives open till 15:45
  const cas2 = evaluateIndianMarketSession(istDate('2026-12-07T15:42:00+05:30'));
  assert.equal(cas2.isCas2Active, true);
  assert.equal(cas2.isMarketOpen, false);
  assert.equal(cas2.isDerivativesOpen, true);
  assert.equal(cas2.phase, 'CAS_MATCHING_AND_DERIVATIVES');
});

test('CAS 2.0 session boundaries on 7 Dec 2026 match primary-source SEBI/NSE schedule', () => {
  // Pre-open order entry: 09:05 IST
  const preOpenOrder = evaluateIndianMarketSession(istDate('2026-12-07T09:05:00+05:30'));
  assert.equal(preOpenOrder.phase, 'PRE_OPEN_ORDER');
  assert.equal(preOpenOrder.isMarketOpen, false);

  // Pre-open discovery: 09:10 IST
  const preOpenDisc = evaluateIndianMarketSession(istDate('2026-12-07T09:10:00+05:30'));
  assert.equal(preOpenDisc.phase, 'PRE_OPEN_DISCOVERY');

  // Continuous Trading Session (CTS): 09:15 - 15:30 IST (includes non-F&O cash stocks)
  const cts = evaluateIndianMarketSession(istDate('2026-12-07T14:30:00+05:30'));
  assert.equal(cts.phase, 'CTS_LIVE');
  assert.equal(cts.isMarketOpen, true);
  assert.equal(cts.isDerivativesOpen, true);
  assert.match(cts.clockDesc, /non-F&O/i);

  // Closing Auction Session (CAS): 15:30 - 15:40 IST
  const casOrder = evaluateIndianMarketSession(istDate('2026-12-07T15:35:00+05:30'));
  assert.equal(casOrder.phase, 'CAS_ORDER_ENTRY');
  assert.equal(casOrder.isMarketOpen, false);
  assert.equal(casOrder.isDerivativesOpen, true);
  assert.match(casOrder.clockDesc, /3:31-3:36/);
  assert.match(casOrder.clockDesc, /3:38-3:40/);

  // Expiry-day caveat: expiring index derivatives stop at 15:30, stock F&O continues till 15:45
  const casExpiry = evaluateIndianMarketSession(istDate('2026-12-10T15:35:00+05:30'), { isIndexExpiryDay: true });
  assert.match(casExpiry.statusText, /Expiring index F&O closed at 15:30/i);
  assert.match(casExpiry.statusText, /15:45 IST/);

  // CAS Matching & Derivatives final 5 mins: 15:40 - 15:45 IST
  const casMatch = evaluateIndianMarketSession(istDate('2026-12-07T15:44:00+05:30'));
  assert.equal(casMatch.phase, 'CAS_MATCHING_AND_DERIVATIVES');
  assert.equal(casMatch.isDerivativesOpen, true);

  // Transition gap: 15:45 - 15:50 IST (derivatives closed, post-close cash opens 15:50)
  const gap = evaluateIndianMarketSession(istDate('2026-12-07T15:47:00+05:30'));
  assert.equal(gap.phase, 'POST_CLOSE_TRANSITION');
  assert.equal(gap.isDerivativesOpen, false);
  assert.match(gap.statusText, /15:50 IST/);

  // Post-close cash session: 15:50 - 16:00 IST at closing price
  const postClose = evaluateIndianMarketSession(istDate('2026-12-07T15:55:00+05:30'));
  assert.equal(postClose.phase, 'POST_CLOSE_CASH');
  assert.equal(postClose.isMarketOpen, false);
  assert.equal(postClose.isDerivativesOpen, false);
  assert.match(postClose.statusText, /15:50 - 16:00 IST/);

  // Closed at 16:01 IST
  const closed = evaluateIndianMarketSession(istDate('2026-12-07T16:01:00+05:30'));
  assert.equal(closed.phase, 'CLOSED');
  assert.equal(closed.session, 'CLOSED');
});

test('Market schedule summary reflects CAS 2.0, VWAP settlement, and never claims 3:20 PM universal exchange cutoff', () => {
  const summary = getMarketScheduleSummary(istDate('2026-12-07T11:00:00+05:30'));
  assert.equal(summary.isCas2Active, true);
  const fullText = JSON.stringify(summary);
  assert.match(fullText, /09:15 - 15:30 IST/);
  assert.match(fullText, /15:30 - 15:40 IST/);
  assert.match(fullText, /09:15 - 15:45 IST/);
  assert.match(fullText, /15:50 - 16:00 IST/);
  assert.match(fullText, /15:00-15:30 CTS VWAP/i);
  assert.doesNotMatch(fullText, /3:20|15:20/);

  // Server helper stays backward-compatible while exposing CAS 2.0 fields
  const apiStatus = getMarketSessionStatus(istDate('2026-12-07T15:42:00+05:30'));
  assert.equal(apiStatus.isCas2Active, true);
  assert.equal(apiStatus.isDerivativesOpen, true);
  assert.equal(apiStatus.phase, 'CAS_MATCHING_AND_DERIVATIVES');
  assert.doesNotMatch(JSON.stringify(apiStatus), /3:20|15:20/);
});
