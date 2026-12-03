import { reactionCandidates,reactionPrices,saveReactionBatch,saveReactionCursor } from '../database/radarReactionDao.js';
import { evaluateRadarReaction,type ReactionCalendar } from '../../src/shared/radarReaction.js';
import { refreshReactionCalendar } from './radarReactionCalendar.js';
import { enrichRadarCompanyContexts } from './radarCompanyContextService.js';
interface Dependencies {enrich:typeof enrichRadarCompanyContexts;candidates:typeof reactionCandidates;prices:typeof reactionPrices;save:typeof saveReactionBatch;cursor:typeof saveReactionCursor;calendar:(now:number)=>Promise<ReactionCalendar|null>;now:()=>number;log:(line:string)=>void}
export function createRadarReactionLearning(overrides:Partial<Dependencies>={}) {
 const deps:Dependencies={enrich:enrichRadarCompanyContexts,candidates:reactionCandidates,prices:reactionPrices,save:saveReactionBatch,cursor:saveReactionCursor,calendar:refreshReactionCalendar,now:Date.now,log:console.info,...overrides};
 let running:Promise<void>|null=null,retryAt=0;
 return function refresh():Promise<void> {
  if(running)return running;if(deps.now()<retryAt)return Promise.resolve();retryAt=deps.now()+5*60000;
  running=(async()=>{
   const now=deps.now(),deadline=Date.now()+25000;let saved=0,failed=false,contextFailures=0;
   try {
    const [batch,calendar]=await Promise.all([deps.candidates(now),deps.calendar(now)]);
    let checkpoint=false, priceReads=0, reused=0, writes=0;
    // Same exact security and effective session window share one read within this pass.
    // A new pass always sees corrected exchange prices.
    const reads=new Map<string,ReturnType<Dependencies['prices']>>();
    const staged: Parameters<Dependencies['save']>[0]=[];
    const flush=async()=>{
      while(staged.length){
        const rows=staged.splice(0,60);
        await deps.save(rows);
        writes++;saved+=rows.length;
        // Context enrichment retains its original small input and concurrency bounds.
        for(let i=0;i<rows.length;i+=9){
          await Promise.all([0,3,6].map(async offset=>{
            const part=rows.slice(i+offset,i+offset+3);
            if(part.length)try{await deps.enrich(part);}catch{contextFailures++;}
          }));
        }
      }
    };
    for(let start=0;start<batch.items.length;start+=3) {
     if(Date.now()>=deadline){failed=true;break;}
     const groups=await Promise.all(batch.items.slice(start,start+3).map(async({event,update})=>{
      const rows:typeof staged=[];
      for(const company of event.companies) {
       if(Date.now()>=deadline)throw Error('Research time budget reached');
       const through=Math.min(now,Date.parse(update.publishedAt)+15*86400000);
       const day=new Date(through+19800000).toISOString().slice(0,10);
       const key=JSON.stringify([company.scripCode,company.symbol,day]);
       let prices=reads.get(key);
       if(!prices){
         prices=deps.prices([company.scripCode],[company.symbol],now,update.publishedAt);
         reads.set(key,prices);priceReads++;
       }else reused++;
       rows.push(evaluateRadarReaction(event,update,company,await prices,now,calendar));
      }
      return rows;
     }));
     staged.push(...groups.flat());
     const checkpointDue=!checkpoint && batch.historyCount!==undefined && start+3>=batch.historyCount;
     if(staged.length>=12 || checkpointDue)await flush();
     if(checkpointDue){await deps.cursor(batch.cursor,now);checkpoint=true;}
    }
    await flush();
    if(saved&&!contextFailures&&!failed)deps.log('[RadarResearch] '+JSON.stringify({priceReads,reused,writes,saved}));
    if(!failed&&!checkpoint)await deps.cursor(batch.cursor,now);
   } catch{failed=true;}
   finally{if(failed||contextFailures){retryAt=deps.now()+60000;deps.log(`[RadarResearch] ${JSON.stringify({saved,failed,contextFailures})}`);}running=null;}
  })();return running;
 };
}
export const refreshRadarReactionLearning=createRadarReactionLearning();
