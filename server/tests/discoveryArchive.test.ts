import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {once} from 'node:events';
import {archivePage,ChangedArchive,ArchiveInput} from '../api/filingArchive.js';
import {filingCard,companyCard,calendarCard} from '../services/publicCards.js';
import {cardImageHandler} from '../services/cardImage.js';
import {prerenderFilingHtml} from '../services/seoPrerender.js';

const now=Date.parse('2026-12-03T12:00Z');
const base={id:'report',scrip_cd:'540699',companyName:'A & B Ltd',subject:'A & B Ltd - 540699 - Project update',bseTime:'2026-12-02T00:01:00'};
test('396 equal-time filings survive ties, cursor paging and a newer arrival without duplicates',()=>{
  const rows=Array.from({length:396},(_,i)=>({...base,id:'r'+i}));
  rows.push(rows[0],{...base,id:'foreign',scrip_cd:'500325'},{...base,id:'nse_sample'});
  const seen:string[]=[];
  let cursor='';
  do{
    const page=archivePage(rows,base.scrip_cd,'','',false,cursor,now);
    assert.ok(page.items.length<=25);
    seen.push(...page.items.map(r=>r.id));
    if(!cursor)rows.push({...base,id:'fresh',bseTime:'2026-12-03T10:00:00'});
    cursor=page.next||'';
  }while(cursor);
  assert.equal(seen.length,396);assert.equal(new Set(seen).size,396);
  assert.ok(!seen.includes('fresh')&&!seen.includes('foreign')&&!seen.includes('nse_sample'));
  const first=archivePage(rows,base.scrip_cd,'','',false,'',now);
  assert.throws(()=>archivePage(rows.filter(r=>r.id!=='r99'),base.scrip_cd,'','',false,first.next!,now),ChangedArchive);
});
test('IST boundaries, unknown dates and malformed ranges stay separate',()=>{
  const rows=[base,{...base,id:'unknown',bseTime:'',fetched_at:now,bseTimestamp:now},{...base,id:'older',bseTime:'2026-12-01T18:29:59Z'}];
  const page=archivePage(rows,base.scrip_cd,'2026-12-02','2026-12-02',false,'',now);
  assert.deepEqual(page.items.map(r=>r.id),['report']);assert.equal(page.unknown,1);
  assert.equal(archivePage(rows,base.scrip_cd,'','',true,'',now).items[0].published,0);
  assert.throws(()=>archivePage(rows,base.scrip_cd,'2026-02-31'),ArchiveInput);
  assert.throws(()=>archivePage(rows,base.scrip_cd,'','',false,'bad'),ArchiveInput);
});
test('filing HTML has a single matching image across OG, secure URL and X, with honest dates',()=>{
  const template='<html><head><meta property="og:image:secure_url" content="old"><meta name="twitter:image:alt" content="old"></head><body><div id="root"></div></body></html>';
  const html=prerenderFilingHtml(base,'EXAMPLE',base.id,template);
  const card=filingCard(base,base.id);
  assert.equal(card.title,'Project update — A & B Ltd');
  assert.equal(html.split('content="'+card.image+'"').length-1,3);
  assert.ok(!html.includes('content="old"'));assert.match(html,/02 Dec 2026/);
  assert.notEqual(card.image,filingCard({...base,subject:'Revision'},base.id).image);
  const unknown=prerenderFilingHtml({...base,bseTime:null,fetched_at:now},'EXAMPLE',base.id,template);
  assert.doesNotMatch(unknown,/datePublished/);
  assert.match(unknown,/Exchange time unavailable/);
});
test('public PNG requests use registered evidence, cache by revision and fall back on a miss',async t=>{
  let reads=0;
  const app=express();app.get('/share-card/v1/:kind/:id/:revision',cardImageHandler(async()=>{reads++;return null;}));
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const url='http://127.0.0.1:'+(server.address() as any).port;
  for(const card of [filingCard(base,base.id),companyCard('RELIANCE'),calendarCard()]){
    const response=await fetch(url+new URL(card.image).pathname,{redirect:'manual'});
    assert.equal(response.status,200);assert.match(response.headers.get('cache-control')||'',/immutable/);
    const bytes=Buffer.from(await response.arrayBuffer());assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20)],[1200,630]);
  }
  assert.equal(reads,0);
  const miss=await fetch(url+'/share-card/v1/filing/missing/0123456789abcdef0123.png',{redirect:'manual'});
  assert.equal(miss.status,302);assert.equal(miss.headers.get('cache-control'),'no-store');assert.equal(miss.headers.get('location'),'/og-image.png');
});

test('exchange source, literal replacement characters, numeric fallback and impossible dates',()=>{
  const pdf='https://www.bseindia.com/xml-data/report.pdf';
  const row={...base,subject:'Growth $& dividend',pdfLink:pdf,bseTime:'2026-02-30T12:00:00'};
  const html=prerenderFilingHtml(row,base.scrip_cd,base.id,'<html><head><title>old</title></head><body><div id="root"></div></body></html>');
  assert.ok(html.includes('href="'+pdf+'"'));
  assert.ok(html.includes('Growth $&amp; dividend'));
  assert.ok(html.includes('https://bsenexus.in/announcement/report'));
  assert.doesNotMatch(html,/datePublished/);
  assert.equal(filingCard({...row,pdfLink:'https://example.com/report.pdf'},base.id).pdf,'');
  assert.equal(archivePage([row],base.scrip_cd,'','',true,'',now).items.length,1);
});
