import {createHash} from 'node:crypto';
import type {RequestHandler} from 'express';
import {compactCompanyFilings} from '../database/announcementDao.js';
import {getAllStockEntries} from '../utils/stockResolver.js';
import {exchangeMillis} from '../services/publicCards.js';
import {hasExactScripCode} from '../../src/shared/scripMatching.js';
import {isBseFiling} from '../../src/shared/filingSource.js';

export class ArchiveInput extends Error {}
export class ChangedArchive extends Error {}
const identity=(v:unknown)=>typeof v==='string'?v.trim():'';
const date=(v:string)=>{
  if(!v)return 0;
  const utc=Date.parse(v+'T00:00:00Z');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(utc)||new Date(utc).toISOString().slice(0,10)!==v)throw new ArchiveInput();
  return utc-19800000;
};
function filters(from:string,to:string,undated:boolean){
  const start=date(from),end=date(to);
  if((end&&start>end)||(undated&&(start||end)))throw new ArchiveInput();
  return {start,end};
}
type Item={id:string;symbol:string;company:string;subject:string;published:number};
const order=(a:Item,b:Item)=>b.published-a.published||(a.id<b.id?-1:a.id>b.id?1:0);
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,24);

// The next tuple is the first unread record. Verify the remaining IDs to detect
// late imports or corrections, while allowing newer arrivals above the page.
export function archivePage(rows:any[],code:string,from='',to='',undated=false,cursor='',now=Date.now()){
  const {start,end}=filters(from,to,undated);
  let bound=now, next:Item|undefined, signature='';
  if(cursor){
    try{
      const token=JSON.parse(Buffer.from(cursor,'base64url').toString());
      if(!Number.isSafeInteger(token.bound)||token.bound<1||token.bound>now+120000||
        !Number.isSafeInteger(token.time)||!identity(token.id)||typeof token.hash!=='string')throw Error();
      bound=token.bound;next={published:token.time,id:token.id} as Item;signature=token.hash;
    }catch{throw new ArchiveInput();}
  }
  const unique=new Map<string,Item>();
  let unknown=0;
  for(const row of rows){
    const id=identity(row.id||row.newsId);
    if(!id||/^(bm_|hist_)/.test(id)||/batch_test_/i.test(id)||!hasExactScripCode(row,code)||!isBseFiling(row))continue;
    const ts=exchangeMillis(row.bseTime);
    if(ts>bound)continue;
    const published=ts>0?ts:0;
    if(!published)unknown++;
    if(undated!==!published||published<start||(end&&published>=end+86400000))continue;
    const symbol=identity(row.symbol||row.scrip_id).toUpperCase();
    const item={id,published,symbol:/^[A-Z0-9&.-]{2,20}$/.test(symbol)?symbol:code,
      company:identity(row.companyName||row.SLONGNAME).slice(0,140)||'BSE '+code,
      subject:identity(row.subject||row.NEWSSUB).slice(0,200)||'Corporate filing'};
    if(!next||order(item,next)>=0)unique.set(id,item);
  }
  const sorted=[...unique.values()].sort(order);
  const hash=(list:Item[])=>digest([code,from,to,undated,bound,list.map(r=>[r.published,r.id])]);
  if(next&&signature!==hash(sorted))throw new ChangedArchive();
  const first=sorted[25];
  const more=first?Buffer.from(JSON.stringify({bound,time:first.published,id:first.id,hash:hash(sorted.slice(25))})).toString('base64url'):null;
  return {code,items:sorted.slice(0,25),next:more,unknown};
}

export const filingArchive:RequestHandler=async(req,res)=>{
  res.set('Cache-Control','no-store');
  try{
    const param=(key:string)=>{
      const value=req.query[key]??'';
      if(typeof value!=='string'||value.length>1024)throw new ArchiveInput();
      return value.trim();
    };
    const input=param('stock').toUpperCase(),from=param('from'),to=param('to'),mode=param('undated'),cursor=param('cursor');
    if(!/^[A-Z0-9&.-]{2,20}$/.test(input)||!['','0','1'].includes(mode))throw new ArchiveInput();
    filters(from,to,mode==='1');
    const codes=/^\d{6}$/.test(input)?[input]:[...new Set(getAllStockEntries().filter(e=>e.symbol?.toUpperCase()===input && input!=='BSE').map(e=>e.scripCode))];
    const code=codes[0];
    if(codes.length!==1||!code||!/^\d{6}$/.test(code))throw new ArchiveInput();
    const result=archivePage(await compactCompanyFilings(code),code,from,to,mode==='1',cursor);
    res.set('Cache-Control','public, max-age=15, s-maxage=30').json(result);
  }catch(error){
    if(error instanceof ChangedArchive){res.status(409).json({error:'History changed. Start again to include updates.'});return;}
    if(error instanceof ArchiveInput){res.status(400).json({error:'Enter an exact BSE code or symbol and check the date range.'});return;}
    res.status(503).json({error:'Stored filings could not be checked. Please retry.'});
  }
};
