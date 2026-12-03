import React,{useEffect,useRef,useState} from 'react';
import {Archive,ChevronRight,X} from 'lucide-react';
import {formatFullDateTime} from '../utils/timeFormat';
import {filingUrl} from '../utils/shareUrls';

type Query={stock:string;from:string;to:string;undated:boolean};
type Page={code:string;items:{id:string;symbol:string;company:string;subject:string;published:number}[];next:string|null;unknown:number};
type View={query:Query;page:Page;cursors:string[]};
type Return={owner:string;view:View;id:string;scroll:number};
export function FilingArchive({initial='',owner,company=false,active=true}:{initial?:string;owner:string;company?:boolean;active?:boolean}){
  const dialog=useRef<HTMLDialogElement>(null);
  const pending=useRef<AbortController|null>(null);
  const [draft,setDraft]=useState<Query>({stock:initial,from:'',to:'',undated:false});
  const [view,setView]=useState<View|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [failed,setFailed]=useState<{query:Query;cursors:string[]}|null>(null);
  const heading=useRef<HTMLHeadingElement>(null);
  const restoring=useRef<Return|null>(null);
  useEffect(()=>{
    const el=dialog.current;
    if(!active){el?.close();return;}
    const saved:Return|undefined=!company && history.state?.archiveReturn;
    if(saved){

      if(saved.owner===owner){
        restoring.current=saved;setView(saved.view);setDraft(saved.view.query);el?.showModal();
      }
    }
    // Native dialogs leave the top layer on unmount. Closing here also closes a
    // restored dialog during React's development effect replay.
    return ()=>{pending.current?.abort();};
  },[active,owner,company]);
  useEffect(()=>{
    if(!view||!dialog.current?.open)return;
    const saved=restoring.current;
    if(saved){
      restoring.current=null;
      dialog.current.scrollTop=saved.scroll;
      Array.from(dialog.current.querySelectorAll<HTMLAnchorElement>('a[data-filing]')).find(a=>a.getAttribute('data-filing')===saved.id)
        ?.focus({preventScroll:true});
    }else heading.current?.focus();
  },[view]);
  async function read(query:Query,cursors:string[]){
    pending.current?.abort();
    const controller=new AbortController();pending.current=controller;
    setBusy(true);setError('');setFailed(null);
    const params=new URLSearchParams({stock:query.stock.trim(),from:query.undated?'':query.from,to:query.undated?'':query.to,
      undated:query.undated?'1':'0',cursor:cursors.at(-1)||''});
    try{
      const res=await fetch('/api/filing-archive?'+params,{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])});
      const data=await res.json();
      if(controller.signal.aborted)return;
      if(!res.ok||!Array.isArray(data.items)){
        setError(data.error||'Archive unavailable.');
        if(res.status!==400)setFailed({query,cursors:res.status===409?['']:cursors});
        return;
      }
      const loaded={query,page:data,cursors};
      setView(loaded);
      if(!company)history.replaceState({...history.state,archiveReturn:{owner,view:loaded,id:'',scroll:0}},'');
    }catch{
      if(!controller.signal.aborted){setError('Could not check stored filings.');setFailed({query,cursors});}
    }finally{if(!controller.signal.aborted)setBusy(false);}
  }
  const page=view?.page;
  return <>
    <button type="button" className="archive-trigger" aria-haspopup="dialog" onClick={()=>{
      if(!view)setDraft({...draft,stock:initial});
      dialog.current?.showModal();
      if(company&&!view&&initial)void read({...draft,stock:initial},['']);
    }}><Archive size={17} aria-hidden="true"/>Older stored filings <ChevronRight size={16} aria-hidden="true"/></button>
    <dialog ref={dialog} aria-label="Stored filing archive" className="filing-archive"
      onClose={()=>{
        pending.current?.abort();setBusy(false);
        if(!company && history.state?.archiveReturn){
          const {archiveReturn,...rest}=history.state;history.replaceState(rest,'');
        }
      }}>
      <header><strong>Stored filing archive</strong><button type="button" aria-label="Close filing archive" onClick={()=>dialog.current?.close()}><X size={20}/></button></header>
      <form onSubmit={e=>{e.preventDefault();void read(draft,['']);}}>
        <p>Find older filings for one company. Some dates may be missing.</p>
        <label>BSE code or exact symbol<input required maxLength={20} placeholder="500325 or RELIANCE" value={draft.stock} onChange={e=>setDraft({...draft,stock:e.target.value})}/></label>
        <details className="archive-filter">
          <summary>{draft.undated?'Only undated filings':draft.from||draft.to?'Dates · '+(draft.from||'Start')+' – '+(draft.to||'Today'):'Filter by date'}</summary>
          <p>Exchange publication date in India</p>
        {!draft.undated&&<div className="archive-dates">
          <label>From<input type="date" value={draft.from} max={draft.to||undefined} onChange={e=>setDraft({...draft,from:e.target.value})}/></label>
          <label>Through<input type="date" value={draft.to} min={draft.from||undefined} onChange={e=>setDraft({...draft,to:e.target.value})}/></label>
        </div>}
        <label className="archive-check"><input type="checkbox" checked={draft.undated} onChange={e=>setDraft({...draft,undated:e.target.checked})}/>Only filings without a publication date</label>
        </details>
        <button type="submit" disabled={busy}>Search archive</button>
      </form>
      <div className="archive-body" aria-busy={busy}>
        {busy&&<p role="status">Checking stored records…</p>}
        {error&&<p role="alert">{error} {view&&'Previous results remain below.'} {failed&&<button onClick={()=>void read(failed.query,failed.cursors)}>Retry</button>}</p>}
        {view&&page&&<>
          <h3 ref={heading} tabIndex={-1}>BSE {page.code} · Page {view.cursors.length}</h3>
          <p>{view.query.undated?'Exchange time unknown':!view.query.from&&!view.query.to?'All stored publication dates':(view.query.from||'Start')+' – '+(view.query.to||'Today')}</p>
          {!view.query.undated&&page.unknown>0&&<button type="button" className="archive-undated" disabled={busy} onClick={()=>{
            const query={...view.query,undated:true};
            setDraft(query);void read(query,['']);
          }}>View {page.unknown} undated {page.unknown===1?'filing':'filings'} for this company</button>}
          {view.query.undated&&<button type="button" disabled={busy} onClick={()=>{
            const query={...view.query,undated:false};
            setDraft(query);void read(query,['']);
          }}>Return to dated filings</button>}
          {!page.items.length&&<p>No stored matches for this selection. Check the exchange for other filings.</p>}
          {page.items.map(item=>{
            const href=new URL(filingUrl(item.symbol,item.id)).pathname;
            return <a key={item.id} href={href} data-filing={item.id} target={company?'_blank':undefined} rel="noopener" onClick={e=>{
              if(company||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey||e.button!==0)return;
              e.preventDefault();
              history.replaceState({...history.state,archiveReturn:{owner,view,id:item.id,scroll:dialog.current?.scrollTop}},'');
              dialog.current?.close();
              history.pushState({fromFeed:true},'',href);window.dispatchEvent(new PopStateEvent('popstate'));
            }}><strong>{item.company}</strong><span>{item.subject}</span><small>{item.published?formatFullDateTime(item.published):'Exchange time unavailable'}</small>
            <b>Open filing{company?' in new tab':''} →</b></a>;
          })}
          <nav aria-label="Archive pages">
            <button disabled={busy||view.cursors.length===1} onClick={()=>void read(view.query,view.cursors.slice(0,-1))}>Previous</button>
            <button disabled={busy||!page.next} onClick={()=>void read(view.query,[...view.cursors,page.next!])}>Next 25</button>
          </nav>
          <a href="https://www.bseindia.com/corporates/ann.html" target="_blank" rel="noopener noreferrer">Check other dates on BSE ↗</a>
        </>}
      </div>
    </dialog>
  </>;
}
