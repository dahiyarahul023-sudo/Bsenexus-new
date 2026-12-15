import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createServer} from 'vite';
import {chromium} from 'playwright';

const earlyTheme = [...readFileSync('index.html','utf8').matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
  .map(m=>m[1]).find(s=>s.includes('bse_nexus_auth_session')&&s.includes('root.dataset.designTheme'));
assert.ok(earlyTheme);
const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><script>${earlyTheme}</script></head><body><div id="root"></div><script type="module" src="/@glassFixture"></script></body></html>`;
const entry = `import React from 'react';
import {createRoot} from 'react-dom/client';
import {UserAvatar} from '/src/components/ui/UserAvatar.tsx';
import {MarketTickerTape} from '/src/components/ui/MarketTickerTape.tsx';
import {ShareActionMenu} from '/src/components/ui/motion/ShareActionMenu.tsx';
import {ProSubscriberBadge,Layout} from '/src/components/Layout.tsx';
import {IntelModalProvider} from '/src/context/IntelModalContext.tsx';
import {NoteEditorProvider} from '/src/context/NoteEditorContext.tsx';
import {SettingsTab} from '/src/components/SettingsTab.tsx';
import {UserProfileModal} from '/src/components/UserProfileModal.tsx';
import '/src/index.css'; import '/src/styles/rich-ui.css';
const h=React.createElement;
function Fixture(){return h('main',null,
 h(MarketTickerTape),h(ProSubscriberBadge),
 h(UserAvatar,{name:'Fixture Fox',photoURL:'/avatars/v1/fox-512.webp',replayable:true}),
 h(UserAvatar,{name:'Fallback Initial',replayable:true}),
 h('section',{className:'rich-panel helios-card','data-test-panel':''},
   h('h2',{tabIndex:-1,id:'event-title'},'Sun Granite Export Ltd: Event Brief'),
   h('input',{'aria-label':'Find a company',className:'rounded-xl border'}),
   h(ShareActionMenu,{title:'Test stock',newsId:'test-id',headline:'Test filing',size:'xs'})))}
function SettingsFixture(){
 const[theme,update]=React.useState('dark');
 function apply(value){document.documentElement.classList.toggle('dark',value==='dark');update(value);}
 return h(SettingsTab,{settings:{},setSettings:()=>{},fetchSettings:()=>{},theme,setTheme:apply,designTheme:'softglass',canUseSoftGlass:true});
}
function LayoutFixture(){
 const[active,onTabChange]=React.useState('home');
 return h(NoteEditorProvider,{owner:'fixture'},h(IntelModalProvider,null,h(Layout,{activeTab:active,onTabChange,theme:'dark',setTheme:()=>{},onLogout:()=>{}},h('p',{'data-active':active},active))));
}
const mode=new URLSearchParams(location.search).get('view');
createRoot(document.getElementById('root')).render(mode==='settings'?h(SettingsFixture):mode==='profile'?h(UserProfileModal,{isOpen:true,onClose:()=>{}}):mode==='layout'?h(LayoutFixture):h(Fixture));`;
const authFixture=`const profile={uid:'fixture',displayName:'Fixture Fox',email:'fixture@example.test',photoURL:'/avatars/v1/fox-512.webp',tier:'pro',notificationPreferences:{}};const user={uid:'fixture',displayName:'Fixture Fox',email:'fixture@example.test'};export const useAuth=()=>({user,profile,isPro:true,isPaidProActive:true,proDaysLeft:12});`;
const data=JSON.stringify({indices:Array.from({length:7},(_,i)=>({id:'idx'+i,name:'INDEX '+i, price:53431, previousClose:53000,change:430,changePercent:.8})),marketSession:'CLOSED',sessionBadge:'CLOSED'});
const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{
 name:'glass-fixture',enforce:'pre',
 resolveId(id, importer){if(id==='/@glassFixture')return '\0glassFixture.js';if(importer&&id.endsWith('/AuthContext'))return '\0glass-auth';},
 load(id){if(id==='\0glassFixture.js')return entry;if(id==='\0glass-auth')return authFixture;},
 configureServer(s){s.middlewares.use((req,res,next)=>{
   if(req.url.split('?')[0]==='/glass-fixture'){res.setHeader('content-type','text/html');res.end(html);}
   else if(req.url.startsWith('/api/')){res.setHeader('content-type','application/json');res.end(req.url.includes('/market/indices')?data:'{}');}
   else next();
 });},
}]});
let browser;
try {
 await server.listen();
 const origin='http://127.0.0.1:'+server.httpServer.address().port;
 browser=await chromium.launch({headless:true,args:['--no-sandbox'],...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{})});
 for(const width of [320,390,430,1280]) for(const reduced of ['no-preference','reduce']){
   const page=await browser.newPage({viewport:{width,height:850},reducedMotion:reduced});
   page.setDefaultTimeout(9000);
   await page.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort());
   await page.addInitScript(()=>{localStorage.setItem('bse_design_theme','softglass');localStorage.setItem('theme','dark');});
   await page.goto(origin+'/glass-fixture');
   const panel=page.locator('[data-test-panel]');
   await panel.waitFor();
   assert.equal(await page.locator('html').evaluate(e=>e.dataset.designTheme==='softglass' && e.classList.contains('dark')),true);
   assert.equal(await panel.evaluate(e=>getComputedStyle(e).getPropertyValue('--rich-surface').trim()),'#192637');
   const heading=page.locator('#event-title');
   await heading.focus();
   assert.deepEqual(await heading.evaluate(e=>[e===document.activeElement,getComputedStyle(e).boxShadow,getComputedStyle(e).outlineStyle]),[true,'none','none']);
   await page.keyboard.press('Tab');
   const input=page.getByRole('textbox',{name:'Find a company'});
   assert.equal(await input.evaluate(e=>e===document.activeElement && getComputedStyle(e).outlineStyle==='solid'),true);
   const ticker=page.getByRole('region',{name:'Market indices'});
   const tape=ticker.locator('.animate-ticker-smooth');
   await ticker.getByText('INDEX 0',{exact:true}).first().waitFor();
   if(width<768 || reduced==='reduce'){
     assert.equal(await page.getByRole('button',{name:'Pause market ticker',exact:true}).isVisible(),false);
     assert.equal(await tape.evaluate(e=>getComputedStyle(e).animationName),'none');
     assert.equal(await ticker.evaluate(e=>e.scrollWidth>e.clientWidth),true);
     await ticker.evaluate(e=>{e.scrollLeft=e.scrollWidth;});
     await page.waitForFunction(()=>document.querySelector('.market-ticker-viewport').scrollLeft>0);
   }else{
     const pause=page.getByRole('button',{name:'Pause market ticker',exact:true});
     await pause.click();
     assert.equal(await tape.evaluate(e=>getComputedStyle(e).animationName),'none');
     await page.getByRole('button',{name:'Resume market ticker',exact:true}).click();
     await page.getByRole('button',{name:'Pause market ticker',exact:true}).waitFor();
   }
   const avatar=page.getByRole('button',{name:'Animate avatar for Fixture Fox'});
   await avatar.locator('img').evaluate(e=>e.decode());
   await avatar.press('Enter');
   assert.equal(await avatar.locator('img').evaluate(e=>e.getAnimations().length),reduced==='reduce'?0:1);
   await avatar.click();
   assert.equal(await avatar.locator('img').evaluate(e=>e.getAnimations().length),reduced==='reduce'?0:1);
   assert.equal(await page.getByRole('button',{name:'Animate avatar for Fallback Initial'}).count(),0);
   const badge=page.getByRole('button',{name:'Pro subscriber, replay badge shimmer'});
   const sheen=badge.locator('[data-pro-sheen]');
   const initial=reduced==='reduce'?null:await sheen.elementHandle();
   await badge.press('Space');
   if(initial)assert.equal(await initial.evaluate(e=>e.isConnected),false);
   else assert.equal(await sheen.count(),0);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   const share=page.getByRole('button',{name:'Share options',exact:true});
   await share.click();
   assert.equal(await share.getAttribute('aria-expanded'),'true');
   await page.keyboard.press('Escape');
   assert.equal(await share.getAttribute('aria-expanded'),'false');
   assert.equal(await share.evaluate(el=>document.activeElement===el),true);
   assert.equal(await page.locator('button button').count(),0);
   await page.close();
   console.log('PASS',width,reduced);
 }

 const landscape=await browser.newPage({viewport:{width:844,height:390},hasTouch:true});
 await landscape.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort());
 await landscape.goto(origin+'/glass-fixture');
 const landscapeTicker=landscape.getByRole('region',{name:'Market indices'});
 await landscapeTicker.getByText('INDEX 0',{exact:true}).first().waitFor();
 assert.equal(await landscape.getByRole('button',{name:'Pause market ticker'}).count(),0);
 assert.equal(await landscapeTicker.locator('.animate-ticker-smooth').evaluate(el=>getComputedStyle(el).animationName),'none');
 await landscape.close();

 const settings=await browser.newPage({viewport:{width:390,height:850}});
 settings.setDefaultTimeout(10000);
 settings.on('pageerror',e=>console.error('fixture page',e.message));
 await settings.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort());
 await settings.addInitScript(()=>{localStorage.setItem('bse_design_theme','softglass');localStorage.setItem('theme','dark');});
 await settings.goto(origin+'/glass-fixture?view=settings');
 const settingsAvatar=settings.getByRole('button',{name:'Animate avatar for Fixture Fox',exact:true});
 const account=settings.getByRole('button',{name:/Account & Identity/});
 await settingsAvatar.locator('img').evaluate(e=>e.decode());
 await settingsAvatar.click();
 assert.equal(await settingsAvatar.locator('img').evaluate(e=>e.getAnimations().length),1);
 assert.equal(await account.isVisible(),true,'avatar replay does not navigate');
 await account.click();
 const profileRow=settings.getByRole('button',{name:/Profile & Display Name/});
 await profileRow.waitFor();
 await settingsAvatar.click();
 assert.equal(await profileRow.isVisible(),true);
 await profileRow.click();
 await settings.getByRole('heading',{name:'Edit Profile'}).waitFor();
 const editAvatar=settingsAvatar.last();
 await editAvatar.press('Space');
 assert.equal(await editAvatar.locator('img').evaluate(e=>e.getAnimations().length),1);
 assert.equal(await settings.locator('button button').count(),0);
 await settings.goto(origin+'/glass-fixture?view=settings');
 await account.click();
 await settings.getByRole('button',{name:/Telegram Alerts & AI Summaries/}).click();
 const official=settings.locator('img[src="/telegram-original.svg"]');
 await official.waitFor();
 assert.equal(await official.evaluate(async e=>{await e.decode();return e.naturalWidth;}),128);
 assert.equal(await settings.locator('.settings-ai-mark').count(),1);
 await settings.goto(origin+'/glass-fixture?view=settings');
 await settings.getByRole('button',{name:/^Preferences/}).click();
 await settings.getByRole('button',{name:'Switch to Light appearance'}).click();
 assert.equal(await settings.locator('html').evaluate(e=>e.dataset.designTheme==='softglass' && !e.classList.contains('dark')),true);
 await settings.getByRole('button',{name:'Switch to Dark appearance'}).click();
 assert.equal(await settings.locator('html').evaluate(e=>e.dataset.designTheme==='softglass' && e.classList.contains('dark')),true);
 await settings.goto(origin+'/glass-fixture?view=profile');
 await settings.getByRole('dialog',{name:'Account Profile'}).waitFor();
 await settingsAvatar.click();
 assert.equal(await settingsAvatar.locator('img').evaluate(e=>e.getAnimations().length),1);
 await settings.goto(origin+'/glass-fixture?view=layout');
 const dock=settings.getByRole('navigation',{name:'Mobile Navigation'});
 await dock.waitFor();
 const consent=settings.getByRole('region',{name:'Cookie and Privacy Consent Banner'});
 await consent.waitFor();
 const consentBox=await consent.boundingBox(), dockBox=await dock.boundingBox();
 assert.ok(consentBox.y+consentBox.height<=dockBox.y,'cookie banner must not cover the mobile navigation');
 const labels=[/For You/,/Filings/,/Watchlist/,/Earnings/,/News/];
 const tones=[];
 for(const name of labels){
   const tab=dock.getByRole('button',{name});
   const original=await tab.boundingBox();
   await tab.click();
   assert.equal(await tab.getAttribute('aria-current'),'page');
   assert.equal(await dock.locator('[aria-current="page"]').count(),1);
   const activeBox=await tab.boundingBox();
   assert.equal(Math.round(original.width),Math.round(activeBox.width));
   // Compare the settled colour, never a sampled frame during a CSS transition.
   await tab.evaluate(e=>Promise.allSettled(e.getAnimations().map(animation=>animation.finished)));
   const tone=await tab.evaluate(e=>getComputedStyle(e).color);
   assert.notEqual(tone,await dock.locator('button:not([aria-current="page"])').first().evaluate(e=>getComputedStyle(e).color));
   tones.push(tone);
 }
 assert.equal(new Set(tones).size,1,'one consistent selected accent on all five tabs '+tones.join(', '));
 await settings.getByRole('button',{name:'Pro subscriber, replay badge shimmer'}).click();
 assert.equal(await dock.getByRole('button',{name:/News/}).getAttribute('aria-current'),'page');
 const pro = settings.getByRole('button',{name:/Pro subscriber/});
 for (const width of [320, 360, 390, 430]) {
   await settings.setViewportSize({width,height:850});
   const utilityBoxes = await settings.locator('.shell-utilities .shell-utility-button:visible').evaluateAll(
     nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
   const brandBox = await settings.locator('.shell-brand').boundingBox();
   const badgeBox = await pro.boundingBox();
   assert.equal(utilityBoxes.length,4);
   assert.ok(brandBox.x+brandBox.width<=utilityBoxes[0].x, 'brand and utility controls must not overlap');
   assert.ok(utilityBoxes.every(box => box.width>=44 && box.height>=44 && box.right<=width
     && Math.abs(box.y+box.height/2-(brandBox.y+brandBox.height/2))<2), 'subscribed header must stay aligned at '+width);
   assert.ok(badgeBox.width>=24 && badgeBox.height>=24);
   if (process.env.NEXUS_UI_SCREENSHOTS && [320,390].includes(width)){
     await settings.locator('header').first().screenshot({path:process.env.NEXUS_UI_SCREENSHOTS+'/header-'+width+'.png'});
   }
 }
 assert.equal(await settings.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await settings.close();
 console.log('PASS Settings avatars, Telegram marks and appearance');
}finally{await browser?.close();await server.close();}
