// Exercise the real dev module graph, lazy tabs, styles and Sentry SDK.
// APIs have empty offline fixtures; external requests never reach a provider.
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createServer} from 'vite';
import {chromium} from 'playwright';

process.env.DISABLE_HMR = 'true';
process.env.VITE_SENTRY_DSN = '';
const cacheDir = await mkdtemp(path.join(os.tmpdir(), 'bsenexus-dev-smoke-'));
const server = await createServer({
  cacheDir,
  server: {host: '127.0.0.1', port: 0, strictPort: false},
  plugins: [{name: 'offline-browser-fixtures', configureServer(vite) {
    vite.middlewares.use((req, res, next) => {
      if (!req.url.startsWith('/api/')) return next();
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      if (req.url === '/api/market/indices') {
        return res.end(JSON.stringify({indices:[{id:'fixture',name:'Test Index',price:123.45,change:1,changePercent:0.8}],marketSession:'REGULAR'}));
      }
      res.end(JSON.stringify({success: true, settings: {}, items: [], data: [], announcements: [], news: [], watchlists: [], indices: [], stories: [], profile: null, enabled: false, sentryDsn: 'https://public@example.invalid/1'}));
    });
  }}],
});
let browser;
try {
  await server.listen();
  const address = server.httpServer.address();
  const origin = `http://127.0.0.1:${address.port}`;
  const errors = [], sockets = [], graphs = new Set();
  for (const width of [390, 768, 1440]) {
    browser = await chromium.launch({
      headless: true,
      ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? {executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE} : {}),
      ...(process.env.PLAYWRIGHT_CHROMIUM_ARGS ? {args: JSON.parse(process.env.PLAYWRIGHT_CHROMIUM_ARGS)} : {}),
    });
    const context = await browser.newContext({viewport: {width, height: 900}, reducedMotion: 'reduce'});
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === origin ? route.continue() : route.fulfill({status: 200, contentType: 'application/json', body: '{}'});
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (/Invalid hook call|Cannot read properties of null|Rendered (?:more|fewer) hooks|beforeSendTransaction.*ignored|failed to connect to websocket/i.test(message.text())) errors.push(message.text());
    });
    page.on('websocket', socket => sockets.push(socket.url()));
    page.on('request', request => {
      const url = new URL(request.url());
      if (/react(?:-dom)?(?:_|\.|\/)|\/chunk-/.test(url.pathname) && url.searchParams.has('v')) graphs.add(url.searchParams.get('v'));
    });
    await page.goto(`${origin}/settings`, {waitUntil: 'networkidle'});
    await page.getByRole('heading', {name: 'Settings', exact: true}).waitFor();
    await page.waitForFunction(() => performance.getEntriesByType('resource').some(entry => entry.name.includes('/src/lib/sentrySdk.ts')));
    assert.equal(await page.locator('body').evaluate(el => getComputedStyle(el).margin), '0px', 'Vite CSS helpers must still apply Tailwind styles');
    // Use desktop navigation to change retained lazy tabs without reloading React.
    if (width >= 768) {
      const nav = page.getByRole('navigation', {name: 'Primary Navigation', exact: true});
      for (const label of ['Filings', 'Earnings Calendar', 'Market News', 'Settings', 'Filings', 'Settings']) {
        await nav.getByRole('button', {name: label, exact: true}).click();
        await page.waitForLoadState('networkidle');
        await nav.getByRole('button', {name: label, exact: true}).getAttribute('aria-current').then(value => assert.equal(value, 'page'));
        assert.equal(await page.getByText(/Something went wrong|Unable to load this section/).count(), 0);
      }
      await nav.getByRole('button', {name: 'Filings', exact: true}).click();
      await page.getByRole('button', {name: 'Open Filing Filters, Grouping, Sorting & Preferences'}).click();
      const filingFilters=page.getByRole('dialog',{name:'Filters & Preferences'});
      await filingFilters.waitFor();
      assert.equal(await filingFilters.getByRole('button',{name:'Sync Now',exact:true}).count(),0);
      await filingFilters.getByRole('button',{name:'Close filters and preferences'}).click();
      await page.getByText('Filing source status',{exact:true}).click();
      await page.getByText(/BSE source unverified/).first().waitFor();
    } else {
      // The cold Settings entry exercises the same actual SettingsTab on mobile.
      assert.ok(await page.getByText('Preferences', {exact: true}).isVisible());
      await page.getByRole('button', {name: /^Saved Notes/}).click();
      await page.waitForURL('**/settings?section=notes');
      await page.getByRole('heading', {name: 'Saved Notes', exact: true}).first().waitFor();
      await page.reload({waitUntil: 'networkidle'});
      await page.getByRole('heading', {name: 'Saved Notes', exact: true}).first().waitFor();
      await page.getByRole('button', {name: 'Back to settings'}).click();
      await page.waitForURL('**/settings');
      await page.getByRole('heading', {name: 'Settings', exact: true}).waitFor();
      await page.goBack();
      await page.getByRole('heading', {name: 'Saved Notes', exact: true}).first().waitFor();
    }
    if (width === 1440) {
      await page.goto(origin+'/announcements?design=softglass');
      await page.getByRole('heading', {name:'Filings',exact:true}).waitFor();
      assert.equal(await page.locator('html').getAttribute('data-design-theme'),'softglass');
      assert.equal(await page.getByRole('button',{name:/Switch to (light|dark) mode/i}).count(),1);
      await page.getByRole('button',{name:/Search companies, filings, commands/}).click();
      const palette=page.getByRole('dialog',{name:'Command Palette'});
      await page.setViewportSize({width:740,height:360});
      await page.locator('html').evaluate(el=>el.style.fontSize='200%');
      const closeSearch=palette.getByRole('button',{name:'Close search'});
      const bounds=await closeSearch.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x+bounds.width <= 740 && bounds.y+bounds.height <= 360);
      await page.locator('html').evaluate(el=>el.style.removeProperty('font-size'));
      await page.setViewportSize({width:1440,height:900});
      await page.keyboard.press('Escape');
      const searchTrigger=page.getByRole('button',{name:/Search companies, filings, commands/});
      assert.ok(await searchTrigger.evaluate(el=>el===document.activeElement));
      const lightSwitch=page.getByRole('button',{name:'Switch to light mode',exact:true});
      await lightSwitch.click();
      await page.waitForFunction(()=>localStorage.getItem('theme')==='light');
      // URL canonicalization deliberately drops the development-only query.
      await page.goto(origin+'/announcements?design=softglass');
      await page.getByRole('button',{name:'Switch to dark mode',exact:true}).waitFor();
      await page.waitForFunction(()=>document.documentElement.dataset.designTheme==='softglass' && !document.documentElement.classList.contains('dark'));
      await searchTrigger.click();
      await palette.getByRole('textbox').fill('switch to dark mode');
      await palette.getByText('Switch to Dark Mode',{exact:true}).click();
      await page.waitForFunction(()=>document.documentElement.classList.contains('dark')&&localStorage.getItem('theme')==='dark');
      const inbox = page.getByRole('button',{name:/In-app notifications/});
      await inbox.press('Enter');
      await page.getByRole('button',{name:'Close notification inbox'}).waitFor();
      await page.keyboard.press('Escape');
      assert.ok(await inbox.evaluate(el=>el===document.activeElement));
      await page.goto(origin+'/announcements');
      await page.getByRole('button',{name:/Switch to (light|dark) mode/i}).waitFor();
    }
    if (width === 390) {
      await page.goto(origin+'/announcements');
      await page.getByRole('heading',{name:'Filings',exact:true}).waitFor();
      for (const phoneWidth of [320,360,390,430]) {
        await page.setViewportSize({width:phoneWidth,height:844});
        const controls = await page.locator('.shell-utilities .shell-utility-button:visible').evaluateAll(buttons => buttons.map(button => {
          const bounds = button.getBoundingClientRect();
          return {x:bounds.x, y:bounds.y, width:bounds.width, height:bounds.height};
        }));
        assert.equal(controls.length,4);
        assert.ok(controls.every(control => control.width >= 44 && control.height >= 44 && Math.abs(control.y-controls[0].y) < 1));
        const brand = await page.getByRole('button',{name:'BSE Nexus home — For You'}).boundingBox();
        assert.ok(brand && Math.abs((brand.y+brand.height/2)-(controls[0].y+22)) < 2);
        assert.ok(brand.x+brand.width <= controls[0].x && controls.at(-1).x+controls.at(-1).width <= phoneWidth);
      }
      const row = {id:'keyboard-filing',newsId:'keyboard-filing',companyName:'Fixture Industries',symbol:'FIXTURE',
        subject:'Company update',scrip_cd:'500325',source:'BSE_PRIMARY',bseTime:new Date().toISOString(),fetched_at:Date.now()};
      await page.route('**/api/announcements**', route => route.fulfill({json:route.request().url().includes('/keyboard-filing') ? row : [row]}));
      await page.reload();
      const openFiling = page.getByRole('button',{name:/Open filing for Fixture Industries/});
      await openFiling.press('Enter');
      await page.getByRole('button',{name:'Back to feed'}).click();
      await openFiling.waitFor();
      await page.waitForFunction(() => document.activeElement?.id === 'open-filing-keyboard-filing');
      const brand=page.getByRole('button',{name:'BSE Nexus home — For You'});
      for(const phone of [320,360,390,430]){
        await page.setViewportSize({width:phone,height:844});
        const boxes=await brand.evaluate(el=>[el,...document.querySelectorAll('.shell-utilities .shell-utility-button')]
          .filter(b=>b.getBoundingClientRect().width>0).map(b=>b.getBoundingClientRect().toJSON()));
        assert.equal(boxes.length,5);
        const centers=boxes.map(b=>b.y+b.height/2);
        assert.ok(Math.max(...centers)-Math.min(...centers)<2,'Brand and actions must stay on one row at '+phone);
        assert.ok(boxes.every((b,i)=>b.width>=44&&b.height>=44&&b.right<=phone&&(!i||b.left>=boxes[i-1].right)));
      }
      await page.setViewportSize({width,height:900});
      let archiveReads=0;
      await page.route('**/api/filing-archive?*',route=>{
        archiveReads++;
        if(archiveReads===1)return route.fulfill({status:503,json:{error:'Archive offline'}});
        const later=new URL(route.request().url()).searchParams.get('cursor')==='second';
        return route.fulfill({json:{code:'500325',unknown:1,items:[{id:'keyboard-filing',symbol:'FIXTURE',company:'Fixture Industries',subject:later?'Earlier disclosure':'Current disclosure',published:Date.now()}],next:later?null:'second'}});
      });
      const archive=page.getByRole('dialog',{name:'Stored filing archive'});
      await page.getByRole('button',{name:'Older stored filings'}).press('Enter');
      await archive.getByLabel('BSE code or exact symbol').fill('500325');
      await archive.getByRole('button',{name:'Search archive'}).click();
      await archive.getByRole('button',{name:'Retry'}).click();
      await archive.getByRole('button',{name:'Next 25'}).click();
      await archive.getByText('Earlier disclosure').waitFor();
      await page.setViewportSize({width:320,height:640});
      assert.ok(await archive.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await archive.getByText('Earlier disclosure').click();
      await page.getByRole('button',{name:'Back to feed'}).click();
      await archive.getByText('Earlier disclosure').waitFor();
      await page.waitForFunction(()=>document.activeElement?.getAttribute('data-filing')==='keyboard-filing');
      assert.equal(archiveReads,3);
      await page.keyboard.press('Escape');
      await archive.waitFor({state:'hidden'});
      await page.setViewportSize({width:430,height:844});
      const checkedAt=Date.now();
      const close=checkedAt-86400000;
      const session=ts=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York'}).format(new Date(ts));
      const adr={symbol:'INFY',scripCode:'500209',name:'Infosys',adrSymbol:'INFY',currency:'USD',source:'Yahoo Finance',
        close:105,previousClose:100,changePercent:5,volume:150000,sessionCloseAt:close,sessionDate:session(close),
        previousSessionDate:session(close-86400000),corporateAction:false};
      let quoteReads=0;
      await page.route('**/api/market/adr',route=>route.fulfill(++quoteReads===1
        ? {status:202,headers:{'Retry-After':'1'},json:{items:[],refreshing:true}}
        : {json:{checkedAt,items:[adr]}}));
      await page.goto(origin+'/impact-radar');
      await page.getByRole('button',{name:'Watchlist Radar',exact:true}).waitFor();
      assert.equal(new URL(page.url()).pathname,'/impact-radar');
      await page.goto(origin+'/adr');
      const story=page.getByRole('button',{name:'Market story',exact:true});
      await story.press('Enter');
      assert.equal(quoteReads,2);
      await page.getByRole('button',{name:'Close stories'}).waitFor();
      assert.equal(new URL(page.url()).pathname,'/adr');
      await page.keyboard.press('Escape');
      await page.getByRole('button',{name:'Close stories'}).waitFor({state:'hidden'});
      await story.waitFor();
      assert.ok(await story.evaluate(el=>el===document.activeElement));
      await page.setViewportSize({width:500,height:736});
      await page.goto(origin);
      await page.getByRole('heading',{name:'BSE filings and earnings, in one place'}).waitFor();
      const landingHeight=await page.evaluate(()=>document.documentElement.scrollHeight);
      assert.ok(landingHeight < 6500, 'landing remains compact with examples collapsed');
      console.log('Landing height at 500 × 736:',landingHeight);
      assert.equal(await page.getByRole('link',{name:/\bEarnings calendar\b/i}).getAttribute('href'),'/results-calendar');
      let reads=0;
      await page.route('**/api/announcements?limit=1',route=>route.fulfill({json:++reads===1 ? [] : [row]}));
      const showFiling=page.getByRole('button',{name:'Preview a filing from the feed'});
      await showFiling.click();
      await page.getByRole('button',{name:'Retry filing preview'}).click();
      const evidence=page.getByRole('link',{name:/From the filing feed .*IST.*Fixture Industries/});
      assert.equal(await evidence.getAttribute('href'),'/filing/FIXTURE/keyboard-filing');
      assert.equal(reads,2);
      assert.ok(await evidence.evaluate(el=>el===document.activeElement));
      const preview=page.getByText('Preview the calendar and filing analysis',{exact:true});
      assert.equal(await page.getByText('Demo · Quarterly Earnings Deck',{exact:true}).count(),0);
      await preview.click();
      await page.getByText('Demo · Quarterly Earnings Deck',{exact:true}).waitFor();
      await preview.click();
      await page.getByText('Demo · Quarterly Earnings Deck',{exact:true}).waitFor({state:'detached'});
      await page.emulateMedia({reducedMotion:'no-preference'});
      const ticker=page.getByRole('region',{name:'Market indices'});
      assert.equal(await page.getByRole('button',{name:'Pause market ticker'}).count(),0);
      assert.equal(await ticker.locator('.animate-ticker-smooth').evaluate(el=>getComputedStyle(el).animationName),'none');
      await page.setViewportSize({width:1280,height:800});
      await page.getByRole('button',{name:'Pause market ticker'}).click();
      assert.equal(await ticker.locator('.animate-ticker-smooth').evaluate(element=>getComputedStyle(element).animationName),'none');
      assert.equal(await ticker.locator('.market-ticker-copy[aria-hidden="true"]').count(),3);
      await page.getByRole('button',{name:'Resume market ticker'}).click();
      await page.emulateMedia({reducedMotion:'reduce'});
      assert.equal(await ticker.locator('.animate-ticker-smooth').evaluate(element=>getComputedStyle(element).animationName),'none');
    }
    await context.close();
    await browser.close();
  }
  console.log(JSON.stringify({runtimeErrors: errors, hmrSockets: sockets.length, reactGraphs: graphs.size}));
  assert.deepEqual(errors, [], 'Development render/Sentry errors');
  assert.deepEqual(sockets, [], 'DISABLE_HMR=true must never open an HMR socket');
  assert.equal(graphs.size, 1, 'Every optimized React module must share one immutable browser graph');
  console.log('Development runtime passed: cold Settings, retained lazy tabs, 390/768/1440px, one React graph, CSS, Sentry, zero HMR sockets.');
} finally {
  await browser?.close();
  await server.close();
  await rm(cacheDir, {recursive: true, force: true});
}
