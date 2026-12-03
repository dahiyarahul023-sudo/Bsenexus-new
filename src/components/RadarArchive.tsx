import React,{useEffect,useRef,useState} from 'react';
import {isRadarEvent,type RadarEvent} from '../shared/impactRadar';
import {formatFullDateTime} from '../utils/timeFormat';

type Filters={code:string;day:string;status:string};
type Cursor={before:string;id:string};
type Page={items:RadarEvent[];next:Cursor|null};
export function RadarArchive({hidden,open}:{hidden:boolean;open:(e:RadarEvent,button:HTMLButtonElement)=>void}){
  const [filters,setFilters]=useState<Filters>({code:'',day:'',status:''});
  const [view,setView]=useState<{query:Filters;pages:Page[]}|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const request=useRef<AbortController|null>(null);
  const results=useRef<HTMLParagraphElement>(null);
  useEffect(()=>()=>request.current?.abort(),[]);
  const page=view?.pages.at(-1);
  async function load(more=false){
    const query=more&&view?view.query:filters;
    const params=new URLSearchParams({...query,...(more?page?.next:{})});
    request.current?.abort();
    const controller=new AbortController();request.current=controller;
    setBusy(true);setError('');
    try{
      const res=await fetch('/api/impact-radar/archive/events?'+params,{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(12000)])});
      const data=await res.json();
      if(!res.ok||!Array.isArray(data.items)||!data.items.every((e:unknown)=>isRadarEvent(e)))throw Error();
      if(!controller.signal.aborted){
        setView({query,pages:[...(more&&view?view.pages:[]),data]});
        requestAnimationFrame(()=>results.current?.focus());
      }
    }catch{if(!controller.signal.aborted)setError('Could not check the archive. Try the same search or page again.');}
    finally{if(!controller.signal.aborted)setBusy(false);}
  }
  const field='radar-archive-field block mt-1 w-full min-w-0 min-h-11 rounded-xl border border-slate-400 px-3 text-base';
  return <div hidden={hidden}><details className="my-3 rounded-xl border border-slate-400/40 p-3 text-sm">
    <summary className="cursor-pointer min-h-11 py-3 font-semibold">Search older Radar reports</summary>
    <p>Search all stored reports. Dates use the last update in India.</p>
    <form className="grid gap-3 mt-3 sm:grid-cols-2" onSubmit={e=>{e.preventDefault();void load();}}>
      <label className="min-w-0">BSE code (optional)<input className={field} inputMode="numeric" pattern="[0-9]{6}" maxLength={6} placeholder="500325" value={filters.code} onChange={e=>setFilters({...filters,code:e.target.value})}/></label>
      <label className="min-w-0">Updated on<input type="date" className={field} value={filters.day} onChange={e=>setFilters({...filters,day:e.target.value})}/></label>
      <label>Status<select className={field} value={filters.status} onChange={e=>setFilters({...filters,status:e.target.value})}>
        <option value="">Any status</option>{['active','scheduled','monitoring','closed'].map(s=><option key={s}>{s}</option>)}
      </select></label>
      <button disabled={busy} className="self-end min-h-11 rounded-xl bg-emerald-800 text-white font-semibold">Search stored reports</button>
    </form>
    {busy&&<p role="status">Checking reports…</p>}{error&&<p role="alert">{error} {view&&'Previous results remain below.'}</p>}
    {view&&page&&<>
      <p ref={results} tabIndex={-1} className="my-3 font-semibold">Page {view.pages.length} · {view.query.code||'All companies'} · {view.query.day||'All dates'} · {view.query.status||'Any status'}</p>
      {!page.items.length&&<p>{page.next?'No eligible reports on this page. Try the next page.':'No more stored matches.'}</p>}
      {page.items.map(e=><button className="grid w-full gap-1 text-left py-4 border-t border-slate-400/30 break-words" key={e.id} onClick={ev=>open(e,ev.currentTarget)}>
        <strong>{e.companies.map(c=>c.name).join(', ')} · {e.status}</strong>
        <span>{e.title}</span><span>{e.source.name} · Updated {formatFullDateTime(e.updatedAt)}</span>
      </button>)}
      <div className="flex justify-between"><button className="min-h-11 px-2 disabled:opacity-50" disabled={busy||view.pages.length===1} onClick={()=>{setView({...view,pages:view.pages.slice(0,-1)});setError('');results.current?.focus();}}>Previous page</button>
      <button className="min-h-11 px-2 disabled:opacity-50" disabled={busy||!page.next} onClick={()=>void load(true)}>Next page</button></div>
    </>}
  </details></div>;
}
