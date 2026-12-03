// Actual Radar controls and detail, synthetic source/price/API providers. No production traffic.
import {createServer} from 'vite';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
const root=process.cwd(),now=Date.parse('2026-11-03T03:30:00Z');
const source={name:'BSE',kind:'disclosure',url:'https://www.bseindia.com/report.pdf'};
const company={symbol:'YESBANK',name:'Yes Bank Ltd',scripCode:'532648'};
const base={category:'legal',authority:'High Court',status:'monitoring',scheduledDate:null,scheduleConfirmed:false,nextTrigger:null,source};
const pending={...base,id:'pending',title:'Court granted interim stay',information:'The court granted an interim stay on an adjudication order concerning a ₹50 crore penalty.',companies:[company],publishedAt:'2026-11-02T12:00:00Z',updatedAt:'2026-11-02T12:00:00Z'};
const observed={...base,id:'observed',title:'Operating licence revoked',information:'The operating licence has been revoked.',companies:[{symbol:'PNCINFRA',name:'PNC Infratech Ltd',scripCode:'539150'}],publishedAt:'2026-10-26T12:00:00Z',updatedAt:'2026-10-26T12:00:00Z'};
const row=e=>({version:1,id:e.id+':'+e.companies[0].scripCode,eventId:e.id,updateId:e.id,scripCode:e.companies[0].scripCode,symbol:e.companies[0].symbol,companyName:e.companies[0].name,category:e.category,fact:e.id==='pending'?'relief':'licence',scope:e.id==='pending'?'interim':'unspecified',amounts:e.id==='pending'?['₹50 crore']:[],authority:e.authority,excerpt:e.information,source,publishedAt:e.publishedAt,checkedAt:new Date(now-60000).toISOString(),sessionDate:e.id==='pending'?'2026-11-03':'2026-10-27',state:e.id==='pending'?'awaiting-session':'observed'});
const price={date:'2026-10-27',symbol:'PNCINFRA',series:'EQ',close:100,previousClose:100,changePercent:0,high:110,low:90,sourceUrl:'https://nsearchives.nseindia.com/content/cm/BhavCopy_NSE_CM_0_0_0_20261027_F_0000.csv.zip'};
const research={status:'ready',checkedAt:new Date(now).toISOString(),rows:[{...row(pending),materiality:{snapshot:{scripCode:'532648',marketCapInr:1000e7,currency:'INR',quotedAt:'2026-11-02T10:00:00Z',capturedAt:'2026-11-02T13:00:00Z',sourceUrl:'https://finance.yahoo.com/quote/532648.BO/'},amountInr:50e7,amountToCapPercent:5,sizeBand:'under-5000cr',exposureBand:'over-1pct'}},{...row(observed),observation:{session:price,rangePercent:20,volatile:true,baselineMedian:1,baselineCount:12,unusual:false,baselineRangeMedian:2,baselineRangeCount:12,unusualRange:true}}],patterns:[{fact:'relief',scope:'interim',sourceKind:'disclosure',sizeBand:'under-5000cr',exposureBand:'over-1pct',days:365,samples:20,volatile:14,up:10,down:10,medianAbsMove:2,medianRange:7,rangeSamples:20}]};
let unavailable=false;
const entry=`import React from 'react';
import {createRoot} from 'react-dom/client';
import {LazyMotion,domAnimation} from 'framer-motion';
import {ImpactRadar} from '/src/components/ImpactRadar.tsx';
import {useAccountWatchlists} from '/src/hooks/useAccountWatchlists.ts';
import '/src/index.css';
function Fixture(){
  const [owner,setOwner]=React.useState('guest');
  const lists=useAccountWatchlists(owner,true);
  return <main className="bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white" style={{minHeight:'100vh',padding:12}}>
    <button onClick={()=>setOwner('one')}>First account</button>
    <button onClick={()=>setOwner('two')}>Second account</button>
    <ImpactRadar key={owner} active identity={owner} density="compact" onNavigate={()=>{}}
      watched={lists.symbols} watchlistStatus={lists.status} onRefreshWatchlist={lists.refresh}/>
  </main>;
}
createRoot(document.getElementById('root')).render(<LazyMotion features={domAnimation}><Fixture/></LazyMotion>);`;
const server=await createServer({root,configFile:root+'/vite.config.ts',server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{name:'radar-qa',enforce:'pre',resolveId(s,i){if(s==='/@radar-qa')return '\0radar-qa';if(i&&/AuthContext/.test(s))return '\0auth';if(i&&s.endsWith('/api'))return '\0api';},load(id){if(id==='\0auth')return 'export const useAuth=()=>({setIsAuthModalOpen(){}})';if(id==='\0api')return 'export const customFetch=(...a)=>fetch(...a)';if(id==='\0radar-qa')return entry;},async transform(s,id){if(id==='\0radar-qa')return (await import('esbuild')).transform(s,{loader:'jsx',jsx:'automatic'});},configureServer(v){v.middlewares.use(async(req,res,next)=>{
 if(req.url.startsWith('/api/impact-radar')){res.setHeader('Content-Type','application/json');let out;
 const activeResearch=unavailable?{...research,status:'unavailable',rows:[]}:research;
 if(req.url.startsWith('/api/impact-radar/archive/events?'))out={items:[observed],next:null};
 else if(req.url.endsWith('/follow') && req.method==='PUT'){
   let body='';req.on('data',part=>body+=part);req.on('end',()=>res.end(JSON.stringify({success:true,id:req.url.split('/').at(-2),followed:JSON.parse(body).followed})));return;
 }
 else if(req.url.endsWith('/following'))out={success:true,ids:[],events:[]};
 else if(req.url.endsWith('/categories'))out={success:true,categories:[]};
 else if(req.url.endsWith('/movement'))out={success:true,id:req.url.split('/').at(-2),movement:{basis:'report-date',anchorDate:'2026-11-03',afterClose:true,status:'unavailable',checkedAt:new Date(now).toISOString(),companies:[]}};
 else if(req.url==='/api/impact-radar')out={success:true,items:[observed,pending],intake:{checkedAt:now},research:activeResearch};
 else {const e=req.url.endsWith('pending')?pending:observed;out={success:true,event:e,updates:[],related:[],research:activeResearch};}
 return res.end(JSON.stringify(out));}
 if(req.url==='/radar-fixture'){res.setHeader('Content-Type','text/html');return res.end(await v.transformIndexHtml(req.url,'<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0"><div id="root"></div><script type="module" src="/@radar-qa"></script></body></html>'));}next();
 });}}]});await server.listen();let browser;
try {
 browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{})});
 const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 const origin=`http://127.0.0.1:${server.httpServer.address().port}`;
 await page.route('**/*',r=>r.request().url().startsWith(origin)?r.continue():r.abort());await page.clock.install({time:new Date(now)});await page.goto(origin+'/radar-fixture');
 await page.getByText('Morning watch',{exact:true}).waitFor();
 for(const width of [320,360,390,430,768,1440])for(const dark of [false,true]){
  await page.setViewportSize({width,height:844});await page.locator('html').evaluate((e,d)=>e.classList.toggle('dark',d),dark);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 }
 await page.setViewportSize({width:390,height:844});
 await page.getByRole('button',{name:/See more/}).click();
 const dialog=page.getByRole('dialog');
 await dialog.getByText('Search older Radar reports').click();
 for(const dark of [false,true]){
   await page.locator('html').evaluate((e,d)=>e.classList.toggle('dark',d),dark);
   await page.setViewportSize({width:320,height:844});
   await page.waitForFunction(d=>[...document.querySelectorAll('.radar-archive-field')].length===3 &&
     [...document.querySelectorAll('.radar-archive-field')].every(el=>{
       const style=getComputedStyle(el);
       return style.color===(d?'rgb(241, 245, 255)':'rgb(22, 35, 51)') &&
         style.backgroundColor===(d?'rgb(23, 29, 43)':'rgb(255, 255, 255)') &&
         el.getBoundingClientRect().right<=innerWidth;
     }),dark);
 }
 await page.setViewportSize({width:390,height:844});
 await dialog.getByRole('button',{name:'Search stored reports'}).click();
 const archived=dialog.locator('details').getByRole('button',{name:/PNC/});
 await archived.waitFor();
 await archived.click();
 await dialog.getByRole('heading',{name:'What changed & market reaction'}).waitFor();
 await dialog.getByRole('button',{name:/Back/}).first().click();
 await archived.waitFor();
 await dialog.getByText('Search older Radar reports').click();
 await dialog.getByRole('button',{name:'Morning watch',exact:true}).click();
 assert.equal(await dialog.locator('article').count(),1);assert.match(await dialog.locator('article').innerText(),/Yes Bank/);
 await dialog.getByRole('button',{name:'Historical volatility watch',exact:true}).click();assert.equal(await dialog.locator('article').count(),1);assert.match(await dialog.locator('article').innerText(),/Yes Bank/);
 await dialog.getByRole('button',{name:/^Yes Bank Ltd: Court granted interim stay/}).click();await dialog.getByText(/Stated amount: 5% of market cap/).waitFor();await dialog.getByText(/14\/20 matched archived observations/).waitFor();
 await page.keyboard.press('Escape');await page.getByRole('button',{name:/See more/}).click();
 await dialog.getByRole('button',{name:'Volatility observed',exact:true}).click();assert.equal(await dialog.locator('article').count(),1);assert.match(await dialog.locator('article').innerText(),/PNC/);
 await dialog.getByRole('button',{name:/^PNC Infratech Ltd: Operating licence revoked/}).click();await dialog.getByRole('heading',{name:'What changed & market reaction'}).waitFor();
 await dialog.getByText(/Absolute close move 0.00%/).waitFor();await dialog.getByText(/Daily range 20.00%/).waitFor();await dialog.getByText(/10.0× usual range/).waitFor();
 for(const width of [320,360,390,430,768,1440])for(const dark of [false,true]){await page.setViewportSize({width,height:844});await page.locator('html').evaluate((e,d)=>e.classList.toggle('dark',d),dark);assert.equal(await dialog.evaluate(e=>e.scrollWidth<=e.clientWidth+1),true,'dialog has no horizontal overflow');}
 assert.equal(await dialog.getByText(/Daily data cannot/).isVisible(),false,'method starts collapsed');
 await dialog.getByText('Pattern archive · 30 / 60 / 365 days',{exact:true}).click();await dialog.getByText(/No completed comparable samples yet/).waitFor();
 await page.keyboard.press('Escape');await page.getByRole('button',{name:/See more/}).waitFor();
 unavailable=true;await page.getByRole('button',{name:'Refresh Impact Radar',exact:true}).click();await page.getByRole('button',{name:/See more/}).click();
 await dialog.getByRole('group',{name:'Market reaction'}).getByRole('button',{name:'All reactions',exact:true}).click();
 await dialog.getByText(/Reaction research is unavailable/).waitFor();assert.equal(await dialog.getByText('Volatility observed',{exact:true}).count()>=1,true,'saved observed badge survives research outage');
 await page.keyboard.press('Escape');
 unavailable=false;
 let deliver;
 await page.route('**/api/watchlists', route => deliver(route));
 const scope=page.getByRole('button',{name:'Watchlist Radar',exact:true});
 async function request(action){
   let timer;
   const pending=new Promise((resolve,reject)=>{
     deliver=resolve;
     timer=setTimeout(()=>reject(new Error('Watchlist request timed out')),15000);
   });
   try {
     const [route]=await Promise.all([pending,action()]);
     return (status,lists)=>route.fulfill({status,json:lists});
   } finally {clearTimeout(timer);}
 }
 const first=await request(()=>page.getByText('First account').click());
 await scope.click();
 await page.getByText('Checking your watchlist…').waitFor();
 await first(200,[{is_active:1,items:[{symbol:'532648'}]},{is_active:0,items:['PNCINFRA']}]);
 await page.getByRole('button',{name:/^Yes Bank Ltd: Court granted/}).waitFor();
 assert.equal(await page.locator('article').count(),1);
 const follow=page.getByRole('button',{name:/^Track /}).first();
 await follow.click();
 const stop=page.getByRole('button',{name:/^Stop tracking /}).first();
 await stop.click();
 await page.getByRole('button',{name:'Undo',exact:true}).click();
 await stop.waitFor();
 await stop.click();
 await page.getByRole('button',{name:'Undo',exact:true}).waitFor();
 const second=await request(()=>page.getByText('Second account').click());
 await scope.click();
 await page.getByText('Checking your watchlist…').waitFor();
 assert.equal(await page.locator('article').count(),0);
 assert.equal(await page.getByRole('button',{name:'Undo',exact:true}).count(),0);
 await second(503,[]);
 const retry=await request(()=>page.getByRole('button',{name:'Retry watchlist'}).click());
 await retry(200,[]);
 await page.getByRole('button',{name:'Open Watchlist'}).waitFor();
 assert.deepEqual(errors,[]);console.log('Radar research browser passed: company-relative volatility watch, flat-close high range, morning priority, volatility filter, sourced detail, missing history, retained outage, modal dismissal, account switching, delayed membership, retry, 320/360/390/430/768/1440 widths and light/dark.');
}finally{await browser?.close();await server.close();}
