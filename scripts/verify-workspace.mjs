// No provider calls. Render the real app against an isolated in-memory adapter.
import { createServer } from "vite";
import assert from "node:assert/strict";
import { chromium } from "playwright";

const root = process.cwd();
const auth = `import React from 'react';
const Auth=React.createContext(null);
const profile={uid:'demo',displayName:'Aman Jain',email:'demo@example.test',tier:'pro',notificationPreferences:{}};
const person={uid:'demo',displayName:'Aman Jain',email:'demo@example.test',getIdToken:async()=>'demo'};
export function AuthProvider({children}){const [user,log]=React.useState(sessionStorage.guest?null:person); const [isAuthModalOpen,setIsAuthModalOpen]=React.useState(false);const [isProModalOpen,setIsProModalOpen]=React.useState(false);const blank=()=>{};const login=async()=>{log(person);return {success:true}};return React.createElement(Auth.Provider,{value:{user,profile:user?profile:null,isAuthModalOpen,setIsAuthModalOpen,isProModalOpen,setIsProModalOpen,authLoading:false,isAdmin:false,isPro:!!user,isPaidProActive:!!user,proDaysLeft:12,isPaidPro:!!user,loginWithGoogle:login,quickDemoLogin:login,updateNotificationPreferences:async()=>true,refreshProfile:blank,setIsAdminPinModalOpen:blank,setCheckoutPlanId:blank,setIsCheckoutOpen:blank,setReceipt:blank}},children)}
export function useAuth(){return React.useContext(Auth)}`;
const entry = `import React from 'react';import{createRoot}from'react-dom/client';import{LazyMotion,domAnimation}from'framer-motion';import App from '/src/App.tsx';import '/src/index.css';import '/src/styles/rich-ui.css';import '/src/styles/avatars.css';import '/src/styles/payment.css';createRoot(document.getElementById('root')).render(React.createElement(LazyMotion,{features:domAnimation},React.createElement(App)));`;
const now = Date.now(),
  items = [
    [
      "RELIANCE",
      "500325",
      "Reliance Industries Ltd",
      "Board approves interim dividend of ₹6 per equity share",
    ],
    [
      "TCS",
      "532540",
      "Tata Consultancy Services Ltd",
      "Financial results for the quarter ended September 30",
    ],
    ["HDFCBANK", "500180", "HDFC Bank Ltd", "Intimation of board meeting"],
  ];
const stocks = items.map(([symbol, scripCode, companyName]) => ({
  symbol,
  scripCode,
  companyName,
  priority: "HIGH",
}));
const rows = stocks.map((s, i) => ({
  ...s,
  id: "demo-" + i,
  scrip_cd: s.scripCode,
  subject: items[i][3],
  bseTime: new Date(now - 500000 * (i + 1)).toISOString(),
  timestamp: now - 500000 * (i + 1),
  category: i === 1 ? "RESULTS" : "GENERAL",
  pdfLink: "https://www.bseindia.com/xml-data/corpfiling/AttachLive/demo.pdf",
}));
const news = rows.map((r, i) => ({
  ...r,
  title: r.companyName + " | " + r.subject,
  source: "LiveMint",
  publishedAt: r.bseTime,
  snippet:
    "The company informed the exchange after its board meeting on Monday.",
  link: "https://example.org/article-" + i,
  category: "corporate",
}));
const responses = {
  "/auth/status": { isAuthenticated: true },
  "/api/settings": { isRunning: true },
  "/api/watchlists": [
    { id: "demo", name: "My stocks", is_active: 1, items: stocks },
  ],
  "/api/announcements": rows,
  "/api/company-filing-counts": {
    success: true,
    items: Object.fromEntries(
      stocks.map((s, i) => [
        s.scripCode,
        { last30Days: i + 5, available: true },
      ]),
    ),
  },
  "/api/results-calendar": {
    items: stocks.map((s, i) => ({
      ...s,
      id: "meeting" + i,
      daysLeft: i,
      status: i ? "UPCOMING" : "TODAY",
      purpose: "Quarterly financial results",
      meetingDate: new Date(now + 86400000 * i).toLocaleDateString("en-GB", {
        timeZone: "Asia/Kolkata",
      }),
      meetingTimestamp: now + 86400000 * i,
    })),
    lastUpdated: now,
    resultsCheckedAt: now,
  },
  "/api/news/general": { success: true, items: news },
  "/api/news/watchlist": {
    success: true,
    items: news.slice(0, 1),
    symbols: ["RELIANCE"],
  },
  "/api/market/indices": {
    indices: [
      {
        id: "sensex",
        name: "SENSEX",
        price: 84500,
        previousClose: 84350,
        change: 150,
        changePercent: 0.18,
      },
      {
        id: "nifty",
        name: "NIFTY 50",
        price: 24224,
        previousClose: 24266,
        change: -42,
        changePercent: -0.17,
      },
    ],
    marketSession: "CLOSED",
    sessionBadge: "CLOSED",
  },
  "/api/ai/connections": {
    success: true,
    plan: "pro",
    used: 3,
    limits: { daily: 20, perMinute: 10, writes: 5 },
    mcpUrl: "https://bsenexus.in/mcp",
    scopeLabels: { "notes:read": "Read notes" },
    connections: [
      {
        id: "1",
        name: "ChatGPT",
        scopes: ["notes:read"],
        expiresAt: new Date(now + 864000000).toISOString(),
      },
    ],
  },
  "/api/ai/connections/request": {
    success: true,
    name: "Demo application",
    callbackOrigin: "https://example.org",
    scopes: ["notes:read", "notes:write"],
    scopeLabels: { "notes:read": "Read notes", "notes:write": "Edit notes" },
  },
};
const server = await createServer({
  root,
  server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
  plugins: [
    {
      name: "qa",
      enforce: "pre",
      resolveId(s, i) {
        if (s === "/@qa") return "\0qa.js";
        if (i && /AuthContext/.test(s)) return "\0auth";
        if (i && s.endsWith("/api")) return "\0api";
      },
      load(id) {
        if (id === "\0qa.js") return entry;
        if (id === "\0auth") return auth;
        if (id === "\0api")
          return "export const customFetch=(...a)=>fetch(...a)";
      },
      configureServer(v) {
        v.middlewares.use(async (req, res, next) => {
          let path = req.url.split("?")[0];
          if (path.startsWith("/api/") || path.startsWith("/auth/")) {
            res.setHeader("Content-Type", "application/json");
            return res.end(JSON.stringify(responses[path] || {}));
          }
          if (req.headers.accept?.includes("text/html")) {
            res.setHeader("content-type", "text/html");
            res.end(
              '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/@qa"></script></body></html>',
            );
            return;
          }
          next();
        });
      },
    },
  ],
});
await server.listen();
const origin = "http://127.0.0.1:" + server.httpServer.address().port;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
});
try {
  for (const width of (process.env.WIDTHS || "390").split(",").map(Number)) {
    const errors = [];
    const page = await browser.newPage({
      viewport: { width, height: 844 },
      reducedMotion: process.env.MOTION ? "no-preference" : "reduce",
      timezoneId: "Asia/Kolkata",
      hasTouch: width < 800,
    });
    page.setDefaultTimeout(15000);
    let requests = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (
        msg.type() === "error" &&
        !/Failed to load resource|favicon|ERR_FAILED/.test(msg.text())
      )
        console.log("error", msg.text().slice(0, 165));
    });
    await page.addInitScript(
      ({ theme }) => {
        localStorage.theme = theme;
        localStorage.bse_nexus_cookie_consent_v1 = JSON.stringify({
          essential: true,
          preferences: false,
          analytics: false,
        });
        if (location.search.includes("guest")) sessionStorage.guest = "1";
        else delete sessionStorage.guest;
      },
      { theme: process.env.THEME || "light" },
    );
    await page.route("**/*", (route) => {
      let u = route.request().url();
      if (u.startsWith(origin + "/api/")) requests.push(u.slice(origin.length));
      return u.startsWith(origin) ? route.continue() : route.abort();
    });

    const button = (name) => page.getByRole("button", { name, exact: true });
    const go = async (path) => {
      requests = [];
      await page.goto(origin + path);
    };
    const assertFits = async () =>
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        page.url(),
      );
    await go("/adr");
    const retryAdr = button("Retry ADR quotes");
    await retryAdr.waitFor();
    assert.equal(await retryAdr.count(), 1);
    assert.ok(
      await page
        .locator(".adr-panel")
        .evaluate(
          (panel) => parseFloat(getComputedStyle(panel).paddingLeft) > 0,
        ),
    );
    await assertFits();
    await go("/impact-radar");
    await page
      .locator(".impact-radar-status")
      .filter({ hasText: /Radar/ })
      .getByRole("button", { name: "Retry" })
      .waitFor();
    assert.equal(
      await page
        .locator(".impact-radar-status")
        .filter({ hasText: /tracking list/ })
        .count(),
      1,
    );
    await assertFits();
    console.log("PASS direct ADR styles and combined Radar recovery");

    await go("/?guest");
    await page
      .getByRole("searchbox", { name: "Search company profiles" })
      .fill(" 532540 ");
    assert.equal(
      await page.locator(".nx-lookup-list a").first().getAttribute("href"),
      "/company/TCS",
    );
    assert.equal(await page.locator("canvas").count(), 0);
    const watchlist = button("Watchlist");
    await watchlist.click();
    await button("Google").waitFor();
    await page.keyboard.press("Escape");
    await button("Google").waitFor({ state: "detached" });
    assert.ok(await watchlist.evaluate((el) => document.activeElement === el));
    await watchlist.click();
    await button("Google").click();
    await page.getByRole("heading", { name: "Your Stock Watchlist" }).waitFor();
    await assertFits();
    console.log("PASS landing search and signed-in return to watchlist");

    await go("/results-calendar");
    const filter = button("Filter");
    await filter.waitFor();
    const bounds = await filter.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width);
    await assertFits();
    console.log("PASS calendar filter stays in view");
    await go("/companies");
    await page
      .getByRole("searchbox", { name: "Search profiles" })
      .fill(" missing ");
    await page.getByText(/No matching profile/).waitFor();
    await button("Clear filters").click();
    await page
      .getByRole("searchbox", { name: "Search profiles" })
      .fill(" bse limited ");
    assert.equal(await page.locator('main a[href="/company/BSE"]').count(), 1);
    await assertFits();
    console.log("PASS directory lookup and reset");

    let finishCalendar;
    const slowCalendar = new Promise((resolve) => {
      finishCalendar = resolve;
    });
    await page.route("**/api/results-calendar*", async (route) => {
      await slowCalendar;
      await route.fulfill({ json: responses["/api/results-calendar"] });
    });
    await go("/");
    await page
      .getByRole("button", { name: /Reliance Industries.*Details/ })
      .waitFor();
    await page.getByText("Checking dates…").waitFor();
    finishCalendar();
    await page.getByText("Watchlist earnings").waitFor();
    await page.unroute("**/api/results-calendar*");
    console.log("PASS filings render before slow earnings");

    await go("/announcements");
    const card = page.locator("article[id^=filing-]").first();
    await card.waitFor();
    await card.hover();
    assert.equal(
      requests.filter((s) => s.startsWith("/api/announcements/")).length,
      0,
    );
    assert.match(
      await card.getByRole("link", { name: /Open PDF/ }).getAttribute("href"),
      /^\/api\/pdf-open\?/,
    );
    await card.getByText(/Published on BSE.*IST/).waitFor();
    const share = card.getByRole("button", { name: "Share options" });
    await share.click();
    assert.equal(await share.getAttribute("aria-expanded"), "true");
    await page.keyboard.press("Escape");
    assert.equal(await share.getAttribute("aria-expanded"), "false");
    await assertFits();
    console.log("PASS filing hover, PDF target, publication and share");

    await go("/?tab=news");
    await page.locator(".news-cards-grid").waitFor();
    assert.deepEqual(
      requests.filter((s) => /^\/api\/(news|watchlists)/.test(s)),
      ["/api/news/general?"],
    );
    let delayed;
    const firstPersonal = new Promise((resolve) => {
      delayed = resolve;
    });
    let personal = 0;
    await page.route("**/api/news/watchlist*", async (route) => {
      if (!personal++) await firstPersonal;
      await route.fulfill({ json: responses["/api/news/watchlist"] });
    });
    const toolbar = page.locator('[data-screen-page="news"]');
    const scope = (name) => toolbar.getByRole("button", { name, exact: true });
    const pending = page.waitForRequest("**/api/news/watchlist*");
    await scope("My Watchlist").click();
    await pending;
    await scope("All News").click();
    await page
      .locator(".news-cards-grid")
      .getByText(/Tata Consultancy/)
      .first()
      .waitFor();
    delayed();
    await page.route("**/api/news/general*", (route) =>
      route.fulfill({ status: 503, json: { success: false } }),
    );
    await scope("Refresh news feed").click();
    await page.getByText(/Showing earlier stories/).waitFor();
    assert.ok(
      await page
        .locator(".news-cards-grid")
        .getByText(/Tata Consultancy/)
        .first()
        .isVisible(),
    );
    await page.unroute("**/api/news/general*");
    await scope("Retry").click();
    await page
      .getByText(/Showing earlier stories/)
      .waitFor({ state: "hidden" });
    await scope("My Watchlist").click();
    await page.locator(".news-cards-grid").waitFor();
    assert.equal(
      await page
        .locator(".news-cards-grid")
        .getByText(/Tata Consultancy/)
        .count(),
      0,
    );
    await assertFits();
    console.log(
      "PASS news request isolation, delayed response, stale refresh and retry",
    );

    await go("/plugin?request=sample");
    const write = page.getByRole("checkbox", { name: /Edit notes/ });
    assert.equal(await write.isChecked(), false);
    assert.equal(
      await page.getByRole("checkbox", { name: /Read notes/ }).isChecked(),
      true,
    );
    const grants = [];
    await page.route("**/api/ai/connections/authorize", async (route) => {
      const body = route.request().postDataJSON();
      grants.push(body);
      await route.fulfill({
        json: body.allow
          ? {
              success: true,
              redirect: "https://other.example.org/callback?code=fake",
            }
          : { success: true, cancelled: true },
      });
    });
    await button("Allow selected access").click();
    await page
      .getByRole("alert")
      .filter({ hasText: /Unexpected return address/ })
      .waitFor();
    assert.deepEqual(grants[0].scopes, ["notes:read"]);
    await button("Cancel setup").click();
    await page.getByText(/Connection cancelled/).waitFor();
    assert.equal(grants.length, 2);
    assert.equal(grants[1].allow, false);
    assert.equal(new URL(page.url()).search, "");
    let revokes = 0;
    await page.route("**/api/ai/connections/1/revoke", (route) =>
      route.fulfill({ json: { success: ++revokes > 1 } }),
    );
    page.on("dialog", (dialog) => dialog.accept());
    await button("Disconnect ChatGPT").click();
    await page.getByText(/Could not confirm this change/).waitFor();
    await button("Disconnect ChatGPT").click();
    await button("Disconnect ChatGPT").waitFor({ state: "detached" });
    assert.equal(revokes, 2);
    await assertFits();
    assert.deepEqual(errors, []);
    console.log(
      "PASS consent, invalid return address, cancel, unconfirmed disconnect and retry",
      width,
    );
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
