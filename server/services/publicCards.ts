import { createHash } from 'node:crypto';
import { DIRECTORY_COMPANIES } from '../../src/config/companyDirectory.js';
import { formatFullDateTime, parseFilingTimestamp } from '../../src/utils/timeFormat.js';

export type Artwork = { kind: 'filing' | 'company' | 'calendar'; headline: string; issuer: string; foot: string };
const origin = 'https://bsenexus.in';
const clean = (s: unknown) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
const short = (s: string, n: number) => {
  const chars = Array.from(s);
  return chars.length > n ? chars.slice(0,n-1).join('').trimEnd() + '…' : s;
};
function eventName(company: string, original: string, code: string) {
  const name=clean(company), subject=clean(original);
  if(!name || subject.slice(0,name.length).toLowerCase()!==name.toLowerCase()) return subject;
  const rest=subject.slice(name.length);
  if(!rest) return '';
  if(!/^(?:\s+-\s*|\s*[:–—]\s*)/.test(rest)) return subject;
  const event=rest.replace(/^(?:\s+-\s*|\s*[:–—]\s*)/,'');
  return /^\d{6}$/.test(code) ? event.replace(new RegExp('^'+code+'\\s*[-–—:]\\s*'),'') : event;
}
export function publicFilingShareTitle(company: string, subject: string, code: string | number) {
  return short([clean(company),eventName(company,subject,clean(code))].filter(Boolean).join(': ') || 'Corporate filing',95);
}

const recent = new Map<string,Artwork>();
function image(id:string, art:Artwork) {
  const revision=createHash('sha256').update(JSON.stringify(art)).digest('hex').slice(0,20);
  const path='/share-card/v1/'+art.kind+'/'+encodeURIComponent(id)+'/'+revision+'.png';
  recent.set(path,art);
  if(recent.size>512) recent.delete(recent.keys().next().value!);
  return {image:origin+path,alt:[art.headline,art.issuer,art.foot].filter(Boolean).join(' · '),art};
}
// JS Date.parse normalises 30 February. Only publish dates that existed.
export function exchangeMillis(value:unknown){
  const raw=String(value??'').trim();
  const iso=raw.match(/^(\d{4})-(\d\d)-(\d\d)(?:[ T]|$)/);
  const local=raw.match(/^(\d{1,2})[- /]([a-z]+|\d{1,2})[- /](\d{4})(?:\s|$)/i);
  if(iso||local){
    const y=Number(iso?.[1]||local?.[3]), d=Number(iso?.[3]||local?.[1]);
    const month=iso?.[2]||local![2];
    const m=Number(month)||'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ').indexOf(month.toLowerCase().slice(0,3))+1;
    const day=new Date(Date.UTC(y,m-1,d));
    if(day.getUTCFullYear()!==y||day.getUTCMonth()!==m-1||day.getUTCDate()!==d)return 0;
  }
  const t=parseFilingTimestamp(value as string);
  return Number.isFinite(t)&&t>0?t:0;
}
function exchangePdf(row:any){
  for(const input of [row.pdfLink,row.pdfUrl,row.attachmentUrl]){
    if(typeof input!=='string')continue;
    try{
      const u=new URL(input);
      if(u.protocol==='https:'&&!u.port&&!u.username&&!u.password
        && /(^|\.)(bseindia|nseindia)\.com$/i.test(u.hostname)&&/\.pdf$/i.test(u.pathname))return u.href;
    }catch{ /* Check the next exchange field. */ }
  }
  return '';
}
export function filingCard(row:any,id:string) {
  const company=clean(row.companyName || row.SLONGNAME) || 'Listed company';
  const subject=clean(row.subject || row.NEWSSUB) || 'Corporate announcement';
  const code=clean(row.scripCode || row.scrip_cd || row.SCRIP_CD);
  // The ingestion timestamp can be copied into bseTimestamp by older readers.
  const raw=exchangeMillis(row.bseTime);
  const ts=raw>0 && raw<=Date.now()+120000 ? raw : 0;
  const date=ts ? formatFullDateTime(ts) : '';
  const title=publicFilingShareTitle(company,subject,code);
  const details=typeof row.details==='string'?clean(row.details):'';
  const blurb=details && ![subject,title].some(s=>s.toLowerCase()===details.toLowerCase()) ? details : 'Read the filing and check the exchange source.';
  const description=short((date ? date+'. ' : '')+blurb,154);
  const exchange=/^NSE/i.test(row.source||row._source||'') || /^(corp_)?nse_/i.test(id) ? 'NSE' : /^\d{6}$/.test(code) ? 'BSE '+code : 'Exchange disclosure';
  return {title,description,date,pdf:exchangePdf(row),iso:ts ? new Date(ts).toISOString() : '',
    ...image(id,{kind:'filing',headline:short(eventName(company,subject,code)||'Corporate filing',110),
      issuer:short(company,88),foot:[exchange,date].filter(Boolean).join('   /   ')})};
}
export function companyCard(symbol:string) {
  const row=DIRECTORY_COMPANIES.find(c=>c.symbol===symbol);
  return row ? image(symbol,{kind:'company',headline:row.name,issuer:'Filings, results and company updates',
    foot:[symbol,row.scripCode ? 'BSE '+row.scripCode : ''].filter(Boolean).join('   /   ')})
    : {image:origin+'/og-image.png',alt:'BSE Nexus · Company filings and results'};
}
export const calendarCard=()=>image('earnings',{kind:'calendar',headline:'Earnings calendar',issuer:'Upcoming results and board meetings',foot:'Check the latest dates   /   India time'});
export async function resolveArtwork(path:string,kind:string,id:string,lookup:(id:string)=>Promise<any>) {
  const hit=recent.get(path);
  if(hit)return hit;
  if(kind==='company')companyCard(id);
  if(kind==='calendar' && id==='earnings')calendarCard();
  if(kind==='filing' && id.length<=180 && /^[\w.:-]+$/.test(id)){
    const row=await lookup(id);
    if(row)filingCard(row,id);
  }
  return recent.get(path);
}
