import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

const origin = 'https://bsenexus.in';
const feed = '/api/announcements?limit=300';
function fixture() {
  const handlers = {}, saved = new Map();
  const self = { location: new URL(origin), addEventListener:(type,handler)=>{handlers[type]=handler;} };
  const cache = {match:async req=>saved.get(req.url)?.clone(), put:async (req,res)=>saved.set(req.url,res)};
  let calls = 0, status = 200;
  const fetch = async request => {
    calls++;
    if (status === 0) throw Error('Offline');
    const js = request.url.endsWith('.js');
    return new Response(js ? 'export default {}' : '[]', {status,headers:{
      'content-type':js?'text/javascript':'application/json', 'cache-control':'public, max-age=5'
    }});
  };
  vm.runInNewContext(fs.readFileSync('public/sw.js','utf8'),{self,caches:{...cache,open:async()=>cache},fetch,URL,Headers,Response,Request,console});
  return {calls:()=>calls, status:s=>{status=s;}, read:async (path,opts={})=>{
    let result;
    handlers.fetch({request:new Request(origin+path,opts), respondWith:r=>{result=r;},waitUntil:()=>{}});
    assert.ok(result);return result;
  }};
}
test('an installed app reads its cached hashed JS chunk without re-downloading it',async()=>{
  const f=fixture(); await f.read('/assets/main-12345678.js'); await f.read('/assets/main-12345678.js');
  assert.equal(f.calls(),1); await f.read('/assets/main-12345679.js'); assert.equal(f.calls(),2);
});
test('identical public requests share the same healthy snapshot, never signed-in requests',async()=>{
  const f=fixture();
  const pair=await Promise.all([f.read(feed),f.read(feed)]);
  assert.deepEqual(await Promise.all(pair.map(x=>x.json())),[[],[]]);assert.equal(f.calls(),1);
  await f.read(feed,{headers:{authorization:'Bearer fixture'}});await f.read(feed,{cache:'no-store'});
  assert.equal(f.calls(),3);
});
test('a cached success cannot hide throttling, offline responses disclose the stale snapshot',async()=>{
  const f=fixture();await f.read(feed); f.status(429);assert.equal((await f.read(feed)).status,429);
  f.status(0);assert.equal((await f.read(feed)).headers.get('x-bse-feed-stale'),'true');
  assert.equal((await f.read('/api/announcements?limit=10')).status,503);
});
test('slow request is not aborted by polling, 429 pauses automatic retries and success restores them',async()=>{
  const component=fs.readFileSync('src/components/Announcements.tsx','utf8');
  const src=component.slice(component.indexOf('  const fetchData = async'),component.indexOf('  const feedStatus = getAnnouncementFeedStatus'));
  let now=1000,calls=0,status=429;const noop=()=>{};
  const state={window:{setTimeout,clearTimeout},Date:class extends Date{static now(){return now;}},AbortController,feedRetry:{current:{failures:0,resumeAt:0}},feedRequestSequence:{current:0},feedRequestController:{current:null},announcements:[],setIsLoading:noop,setFeedRefreshing:noop,setFeedError:noop,setFeedChecked:noop,setFeedDelayed:noop,setFeedStaleAt:noop,setAnnouncements:noop,
    customFetch:async()=>{calls++;return new Response('[]',{status,headers:{'retry-after':'75'}});}};
  const run=vm.runInNewContext(ts.transpileModule(src+'\nfetchData;', {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,state);
  await Promise.all([run(),run()]);assert.equal(calls,1);
  now+=72000;await run();assert.equal(calls,1);
  now+=12000;status=200;await run();assert.equal(calls,2);assert.equal(state.feedRetry.current.resumeAt,0);
  now+=12000;await run();assert.equal(calls,3);
});
