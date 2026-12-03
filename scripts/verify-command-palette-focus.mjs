import assert from 'node:assert/strict';
import {createServer} from 'vite';
import {chromium} from 'playwright';

const html = '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/@focusFixture"></script></body></html>';
const entry = `import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
import {CommandPalette} from '/src/components/ui/CommandPalette.tsx';
import {IntelModalProvider} from '/src/context/IntelModalContext.tsx';
import '/src/index.css';
function Fixture(){const[open,change]=useState(false);return React.createElement(IntelModalProvider,null,React.createElement('button',{onClick:()=>change(true)},'Open search'),React.createElement(CommandPalette,{isOpen:open,onClose:()=>change(false),activeTab:'dashboard',onTabChange:()=>{},theme:'light',setTheme:()=>{}}))};
createRoot(document.getElementById('root')).render(React.createElement(Fixture));`;
const server = await createServer({server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{
  name:'focus-fixture', enforce:'pre',
  resolveId(id){if(id==='/@focusFixture')return '\0focusFixture.jsx';},
  load(id){if(id==='\0focusFixture.jsx')return entry;},
  configureServer(s){s.middlewares.use((req,res,next)=>{
    if(req.url==='/focus-fixture'){res.setHeader('content-type','text/html');res.end(html);}
    else if(req.url?.startsWith('/api/')){res.setHeader('content-type','application/json');res.end('[]');}
    else next();
  });},
}]});
let browser;
try {
  await server.listen();
  const origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch({headless:true,args:['--no-sandbox'],...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{})});
  for(const width of [320,360,390,430,768,1440]) for(const [label,dark,soft] of [
    ['classic light',false,false],['classic dark',true,false],['soft glass light',false,true],['soft glass dark',true,true],
  ]){
    const page=await browser.newPage({viewport:{width,height:850},reducedMotion:'reduce'});
    await page.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort());
    await page.goto(origin+'/focus-fixture');
    await page.evaluate(([dark,soft])=>{if(dark)document.documentElement.classList.add('dark');if(soft)document.documentElement.dataset.designTheme='softglass';},[dark,soft]);
    await page.getByRole('button',{name:'Open search'}).press('Enter');
    const input=page.getByRole('textbox',{name:'Search companies, filings and commands'});
    await input.waitFor();
    await page.waitForFunction(()=>{
      const el=document.querySelector('.command-palette-search > input');
      return el===document.activeElement && getComputedStyle(el).boxShadow==='none' &&
        getComputedStyle(el.parentElement).outlineOffset==='-2px';
    });
    assert.deepEqual(await input.evaluate(el=>[document.activeElement===el,getComputedStyle(el).boxShadow,getComputedStyle(el.parentElement).outlineStyle,getComputedStyle(el.parentElement).outlineOffset,parseFloat(getComputedStyle(el.parentElement).outlineWidth)>=1]),[true,'none','solid','-2px',true]);
    await page.keyboard.press('Tab');
    const close=page.getByRole('button',{name:'Close search'});
    assert.equal(await close.evaluate(el=>document.activeElement===el && el.matches(':focus-visible')),true);
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('.command-palette-search')).outlineStyle==='none');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    console.log('PASS',width,label);
    await page.close();
  }
} finally {await browser?.close();await server.close();}
