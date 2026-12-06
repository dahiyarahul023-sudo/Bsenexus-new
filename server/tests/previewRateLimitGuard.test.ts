import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

function loadTelemetryModule(storageData: Record<string, string>, opts: { withBeacon?: boolean } = {}) {
  const source = fs.readFileSync('src/utils/telemetry.ts', 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;

  const beacons: Array<{ url: string; body: any }> = [];
  const fetches: Array<{ url: string; init: any }> = [];

  const localStorage = {
    getItem(key: string) {
      return Object.prototype.hasOwnProperty.call(storageData, key) ? storageData[key] : null;
    },
  };

  const windowObj: any = {
    localStorage,
    screen: { width: 1280, height: 800 },
    innerWidth: 1280,
    innerHeight: 800,
    location: { pathname: '/', search: '' },
    addEventListener() {},
  };

  const navigatorObj: any = {
    userAgent: 'Mozilla/5.0 Chrome/120.0',
    ...(opts.withBeacon
      ? {
          sendBeacon(url: string, blob: any) {
            beacons.push({ url, body: blob });
            return true;
          },
        }
      : {}),
  };

  const fetchMock = async (url: string, init: any) => {
    fetches.push({ url, init });
    return { ok: true };
  };

  const exports: any = {};
  const requireFn = (id: string) => {
    if (id === './navigationMetrics') {
      return { navigationMetrics: () => null };
    }
    throw new Error(`Unexpected require in telemetry test: ${id}`);
  };

  new Function('exports', 'require', 'window', 'navigator', 'fetch', 'Blob', compiled)(
    exports,
    requireFn,
    windowObj,
    navigatorObj,
    fetchMock,
    class FakeBlob {
      constructor(public parts: any[], public options: any) {}
    }
  );

  return { exports, beacons, fetches };
}

test('sendTelemetryEvent skips unauthenticated and guest sessions to avoid 401/rate-limit burn', () => {
  const loggedOut = loadTelemetryModule({}, { withBeacon: true });
  loggedOut.exports.sendTelemetryEvent({ type: 'PERFORMANCE', performance: { totalMs: 420 } });
  assert.equal(loggedOut.beacons.length, 0);
  assert.equal(loggedOut.fetches.length, 0);

  const guest = loadTelemetryModule(
    { bse_nexus_auth_session: JSON.stringify({ user: { uid: 'guest', isAnonymous: true } }) },
    { withBeacon: true }
  );
  guest.exports.sendTelemetryEvent({ type: 'PERFORMANCE', performance: { totalMs: 420 } });
  assert.equal(guest.beacons.length, 0);
  assert.equal(guest.fetches.length, 0);
});

test('sendTelemetryEvent sends Bearer-authenticated fetch for signed-in users', () => {
  const signedIn = loadTelemetryModule(
    {
      bse_nexus_auth_session: JSON.stringify({ user: { uid: 'user-123', isAnonymous: false } }),
      bse_nexus_fb_id_token: 'valid-token-abc',
    },
    { withBeacon: true }
  );
  signedIn.exports.sendTelemetryEvent({ type: 'PERFORMANCE', performance: { totalMs: 310 } });
  assert.equal(signedIn.beacons.length, 0);
  assert.equal(signedIn.fetches.length, 1);
  assert.equal(signedIn.fetches[0].url, '/api/telemetry/event');
  assert.equal(signedIn.fetches[0].init.headers.Authorization, 'Bearer valid-token-abc');
});

test('App.tsx never pre-warms Layout on startup and guards pre-warm behind !import.meta.env.DEV', () => {
  const appSource = fs.readFileSync('src/App.tsx', 'utf8');
  assert.doesNotMatch(
    appSource,
    /void\s+import\(['"]\.\/components\/Layout['"]\)/,
    'App.tsx must not eagerly pre-warm Layout on startup'
  );
  assert.match(
    appSource,
    /if\s*\(\s*import\.meta\.env\.DEV\s*\)\s*return;/,
    'App.tsx pre-warm effect must skip Vite dev mode'
  );
});

test('Layout.tsx keeps heavy closed modals lazy-loaded instead of statically imported', () => {
  const layoutSource = fs.readFileSync('src/components/Layout.tsx', 'utf8');
  const mustStayLazy = [
    'CompanyIntelligenceModal',
    'TodayMarketStoryModal',
    'AlertRulesModal',
    'UserProfileModal',
    'AuthModal',
    'ProUpgradeModal',
    'AdminPinModal',
    'CommandPalette',
    'SpecialDayStoryModal',
    'ReferralDashboardModal',
  ];
  for (const name of mustStayLazy) {
    assert.doesNotMatch(
      layoutSource,
      new RegExp(`^import\\s+\\{[^}]*\\b${name}\\b[^}]*\\}\\s+from`, 'm'),
      `${name} must not be statically imported in Layout.tsx`
    );
  }
});
