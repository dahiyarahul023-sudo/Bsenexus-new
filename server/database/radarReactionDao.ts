import { getSupabase } from './supabase.js';
import { isRadarEvent,isRadarUpdate,isRadarEventInScope,type RadarEvent,type RadarUpdate } from '../../src/shared/impactRadar.js';
import { isRadarReaction,type RadarReaction,type RadarResearch } from '../../src/shared/radarReaction.js';
import { isRadarSessionMove,type RadarSessionMove } from '../../src/shared/radarMovement.js';
import { readRadarCompanyContexts } from './radarCompanyContextDao.js';
import { usableSizeSnapshot } from '../../src/shared/radarMateriality.js';
const checked=<T>(r:{data:T;error:unknown}):T=>{if(r.error)throw Error('Radar research storage unavailable');return r.data;};
export interface ReactionCandidate {event:RadarEvent;update:RadarUpdate}
export async function reactionCandidates(now:number):Promise<{items:ReactionCandidate[];cursor:string;historyCount?:number}> {
 const db=getSupabase(),since=new Date(now-365*86400000).toISOString();
 const cursor=checked(await db.from('impact_radar_reaction_progress').select('cursor_id').eq('id','history').abortSignal(AbortSignal.timeout(6000)).maybeSingle())?.cursor_id||'';
 const query=()=>db.from('impact_radar_updates').select('id,data,impact_radar_events(data)').gte('published_at',since).lte('published_at',new Date(now).toISOString());
 const q=query().order('id').limit(30);if(cursor)q.gt('id',cursor);
 const batchSignal=AbortSignal.timeout(6000);
 const [recent,history,pending]=await Promise.all([
  query().order('published_at',{ascending:false}).limit(30).abortSignal(batchSignal).then(checked),q.abortSignal(batchSignal).then(checked),
  db.from('impact_radar_reactions').select('update_id').neq('state','observed').gte('published_at',since).order('checked_at').limit(30).abortSignal(batchSignal).then(checked),
 ]);
 const retry=pending?.length?checked(await query().in('id',pending.map(r=>r.update_id)).abortSignal(AbortSignal.timeout(6000))):[];
 const historical=new Set((history||[]).map(r=>r.id));
 const items=[...new Map([...(history||[]),...(retry||[]),...(recent||[])].map((r:any)=>[r.id,r])).values()].flatMap((r:any)=>{
  const event=r.impact_radar_events?.data,update=r.data;
  return isRadarEvent(event)&&isRadarEventInScope(event)&&isRadarUpdate(update)&&update.eventId===event.id?[{event,update}]:[];
 });
 return {items,cursor:history?.length?history[history.length-1].id:'',historyCount:items.filter(r=>historical.has(r.update.id)).length};
}
export async function reactionPrices(codes:string[],symbols:string[],now:number,publishedAt?:string):Promise<RadarSessionMove[]> {
 const through=Math.min(now,publishedAt?Date.parse(publishedAt)+15*86400000:now);
 const groups=await Promise.all(codes.map(async(code,i)=>checked(await getSupabase().from('impact_price_sessions').select('symbol,session_date,data').in('symbol',[code,symbols[i]]).lte('session_date',new Date(through+19800000).toISOString().slice(0,10)).order('session_date',{ascending:false}).limit(60).abortSignal(AbortSignal.timeout(2500)))));
 return groups.flatMap(rows=>(rows||[]).filter(r=>isRadarSessionMove(r.data)&&r.data.symbol===r.symbol&&r.data.date===r.session_date).map(r=>r.data));
}
export async function saveReactionBatch(rows:RadarReaction[]) {
 if(rows.length>120||!rows.every(isRadarReaction))throw Error('Invalid reaction batch');
 if(rows.length)checked(await getSupabase().rpc('save_radar_reactions',{p_rows:rows}).abortSignal(AbortSignal.timeout(4000)));
}
export async function saveReactionCursor(cursor:string,now:number) {
 checked(await getSupabase().from('impact_radar_reaction_progress').upsert({id:'history',cursor_id:cursor,checked_at:new Date(now).toISOString()}).abortSignal(AbortSignal.timeout(2500)));
}
export async function readRadarResearch(ids:string[],now=Date.now()):Promise<RadarResearch> {
 try {
  const raw=ids.length?await getSupabase().from('impact_radar_reactions').select('data').in('event_id',ids.slice(0,200)).order('published_at',{ascending:false}).limit(600).abortSignal(AbortSignal.timeout(3000)).then(checked):[];
  const base=(raw||[]).map((r:any)=>r.data).filter(isRadarReaction);
  const contexts=await readRadarCompanyContexts(base.map(r=>r.id));
  const rows=base.map(r=>{const m=contexts.get(r.id);return m&&m.snapshot.scripCode===r.scripCode&&usableSizeSnapshot(m.snapshot,r.publishedAt,r.sessionDate)?{...r,materiality:m}:r;});
  const keys=[...new Map(rows.map(r=>{const k={fact:r.fact,scope:r.scope,sourceKind:r.source.kind,sizeBand:r.materiality?.sizeBand||'unknown',exposureBand:r.materiality?.exposureBand||'unknown'};return [JSON.stringify(k),k];})).values()];
  const patterns=checked(await getSupabase().rpc('radar_volatility_patterns',{p_as_of:new Date(now).toISOString(),p_keys:keys}).abortSignal(AbortSignal.timeout(4000)));
  return {status:'ready',rows,patterns:patterns as any,checkedAt:new Date(now).toISOString()};
 } catch{return {status:'unavailable',rows:[],patterns:[],checkedAt:new Date(now).toISOString()};}
}
