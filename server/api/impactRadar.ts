import { ReadCache } from '../utils/readCache.js';
import express from 'express';
import { readRadarResearch } from '../database/radarReactionDao.js';
import { requireAuth, requireAdmin, apiRateLimiter } from '../security/auth.js';
import { radarArchivePage, listRadarEvents, listRadarCompanyReports, getRadarEvent, listRadarUpdates, firstRadarUpdate, getRadarFollowing, setRadarFollowing, publishRadarRecords, getRadarCategories } from '../database/impactRadarDao.js';
import { getRadarMovement } from '../services/radarMovementService.js';
import { durableRadarIntakeStatus } from '../services/impactRadarService.js';
import { RADAR_ID, isRadarEvent, isRadarEventInScope, isRadarUpdate, publicRadarEvent, type RadarEvent } from '../../src/shared/impactRadar.js';

export const impactRadarRouter = express.Router();
impactRadarRouter.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
const unavailable = (res: express.Response) => res.status(503).json({ success: false, error: 'Impact Radar is unavailable. Please retry; previous information may be out of date.' });
let lastPublicSnapshot: { items: RadarEvent[]; checkedAt: string } | null = null;
let retryPublicSnapshotAt = 0;
const publicSnapshotUnavailable = (res: express.Response) => {
  if (lastPublicSnapshot && Date.now() - Date.parse(lastPublicSnapshot.checkedAt) < 24 * 60 * 60_000) {
    return res.json({ success: true, ...lastPublicSnapshot, refreshFailed: true, intake: { unavailable: true }, limit: 200 });
  }
  return unavailable(res);
};
// Keep rank/filter evidence available, but share simultaneous public enrichment reads.
const researchCache=new ReadCache<Awaited<ReturnType<typeof readRadarResearch>>>({
  maxEntries:3,ttlMs:value=>value.status==='ready'?45000:0
});
impactRadarRouter.get('/', apiRateLimiter, async (_req, res) => {
  if (Date.now() < retryPublicSnapshotAt) return publicSnapshotUnavailable(res);
  try {
    const [items,intake] = await Promise.all([listRadarEvents(),durableRadarIntakeStatus()]);
    let research;
    try { const key=JSON.stringify(items.map(item=>[item.id,item.updatedAt]));
      research=await researchCache.get(key,()=>readRadarResearch(items.map(item=>item.id))); } catch { /* Research never hides sourced news. */ }
    lastPublicSnapshot = { items, checkedAt: new Date().toISOString() };
    res.json({ success: true, ...lastPublicSnapshot, intake, limit: 200, research });
  } catch {
    retryPublicSnapshotAt = Date.now() + 60_000;
    publicSnapshotUnavailable(res);
  }
});
impactRadarRouter.get('/archive/events',apiRateLimiter,async(req,res)=>{
  const {code='',status='',day='',before='',id=''}=req.query;
  if(typeof code!=='string'||(code!==''&&!/^\d{6}$/.test(code))||
    typeof status!=='string'||!['','active','scheduled','monitoring','closed'].includes(status)||
    typeof day!=='string'||(day!==''&&(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day))||
    typeof before!=='string'||typeof id!=='string'||Boolean(before)!==Boolean(id)||
    (before&&(!RADAR_ID.test(id)||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(before)||!Number.isFinite(Date.parse(before))))){
    return res.status(400).json({error:'Check the BSE code, update date and status.'});
  }
  try{
    const page=await radarArchivePage(code,status,before,id,day);
    return res.set('Cache-Control','public, max-age=30').json({items:page.items.map(publicRadarEvent),next:page.next});
  }catch{return res.status(503).json({error:'Stored events could not be checked.'});}
});
impactRadarRouter.get('/categories', apiRateLimiter, async (_req, res) => {
  try { res.json({ success: true, categories: await getRadarCategories() }); } catch { unavailable(res); }
});
impactRadarRouter.get('/following', requireAuth, async (req, res) => {
  try { res.json({ success: true, ...await getRadarFollowing((req as any).user.uid) }); }
  catch { unavailable(res); }
});
impactRadarRouter.put('/:id/follow', requireAuth, apiRateLimiter, async (req, res) => {
  const id = String(req.params.id);
  if (!RADAR_ID.test(id) || typeof req.body?.followed !== 'boolean') return res.status(400).json({ success: false, error: 'Invalid event or tracking choice.' });
  try {
    if (!await getRadarEvent(id)) return res.status(404).json({ success: false, error: 'Event not found.' });
    await setRadarFollowing((req as any).user.uid, id, req.body.followed);
    res.json({ success: true, id, followed: req.body.followed });
  } catch { unavailable(res); }
});
// Explicit source-backed publishing also links later developments to an existing event ID.
impactRadarRouter.post('/admin/publish', requireAuth, requireAdmin, apiRateLimiter, async (req, res) => {
  const { event, update } = req.body || {};
  if (!isRadarEvent(event) || !isRadarEventInScope(event) || !isRadarUpdate(update) || update.eventId !== event.id || Date.parse(update.publishedAt) > Date.parse(event.updatedAt) || Date.parse(event.updatedAt) > Date.now() || Date.parse(update.publishedAt) > Date.now()) return res.status(400).json({ success: false, error: 'Use a specific sourced Radar development, a listed Indian company and valid dates. Routine corporate transactions belong in ordinary news. The event timestamp must include its latest evidence.' });
  try {
    const companies = await import('../utils/stockResolver.js');
    if (event.companies.some(c => {
      const real = companies.resolveStockDetailsStrict(c.scripCode);
      return !real || real.scripCode !== c.scripCode || real.symbol !== c.symbol || real.name !== c.name;
    })) return res.status(400).json({ success: false, error: 'Company code, symbol and name must match the Indian stock master.' });
    if (!isRadarEvent(event, new Set((await getRadarCategories()).map(c => c.id)))) return res.status(400).json({ success: false, error: 'Use a registered event category.' });
    await publishRadarRecords([{ event: publicRadarEvent(event), update }]);
    res.json({ success: true, id: event.id });
  } catch { unavailable(res); }
});
impactRadarRouter.get('/:id/movement', apiRateLimiter, async (req, res) => {
  if (!RADAR_ID.test(String(req.params.id))) return res.status(400).json({ success: false, error: 'Invalid event.' });
  try {
    const [event, first] = await Promise.all([getRadarEvent(String(req.params.id)), firstRadarUpdate(String(req.params.id))]);
    if (!event) return res.status(404).json({ success: false, error: 'Event not found.' });
    // Keep the first recorded report's session visible when a later disclosure joins its timeline.
    const anchor = !event.occurredDate && first && Date.parse(first.publishedAt) < Date.parse(event.publishedAt) ? { ...event, publishedAt: first.publishedAt } : event;
    res.json({ success: true, id: event.id, movement: await getRadarMovement(anchor) });
  } catch { unavailable(res); }
});
impactRadarRouter.get('/:id', apiRateLimiter, async (req, res) => {
  if (!RADAR_ID.test(String(req.params.id))) return res.status(400).json({ success: false, error: 'Invalid event.' });
  try {
    const event = await getRadarEvent(String(req.params.id));
    if (!event) return res.status(404).json({ success: false, error: 'Event not found.' });
    const [updates, firstUpdate, related, research] = await Promise.all([listRadarUpdates(event.id), firstRadarUpdate(event.id), listRadarCompanyReports(event), readRadarResearch([event.id])]);
    res.json({ success: true, event, updates, firstUpdate, related, research, timelineLimit: 50 });
  } catch { unavailable(res); }
});
