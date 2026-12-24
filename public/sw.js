// Bsenexus - Progressive Web App Service Worker
// Version: 4.5.0

// This value is prefixed by the /sw.js server route, never a request query flag.
const CSP_REPORT_ONLY_ENABLED = self.__BSENEXUS_CSP_REPORT_ONLY__ === true;
const CACHE_NAME = `bse-nexus-v4.5-${CSP_REPORT_ONLY_ENABLED ? 'nonce' : 'offline'}`;
const STATIC_ASSETS = [
  ...(CSP_REPORT_ONLY_ENABLED ? [] : ['/', '/index.html']),
  '/manifest.json',
  '/opensearch.xml',
  '/favicon.ico',
  '/icon.svg',
  '/favicon-32x32.png',
  '/favicon-16x16.png',
  '/apple-touch-icon.png',
  '/android-chrome-192x192.png',
  '/android-chrome-512x512.png',
  '/icon-192.png',
  '/icon-512.png',
  '/screenshots/desktop.png',
  '/screenshots/mobile.png'
];

// Install Event: Precaches essential offline application shell
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS);
    }).then(() => {
      return self.skipWaiting();
    })
  );
});

// Activate Event: Cleans up obsolete cache versions and claims clients immediately
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const isDevHost = self.location.hostname === 'localhost' || 
                        self.location.hostname === '127.0.0.1' || 
                        self.location.hostname.includes('-dev-') || 
                        self.location.hostname.includes('-pre-') || 
                        self.location.hostname.includes('run.app') || 
                        self.location.port === '3000';
      if (isDevHost) {
        const cacheNames = await caches.keys();
        await Promise.all(cacheNames.map((name) => caches.delete(name)));
        await self.registration.unregister();
        return;
      }
      const cacheNames = await caches.keys();
      await Promise.all(
        cacheNames
          .filter((name) => name !== CACHE_NAME)
          .map((name) => caches.delete(name))
      );
      await self.clients.claim();
    })()
  );
});

// Helper: Check if an API endpoint is strictly public and safe for offline caching
function isPublicCacheableApi(pathname) {
  // Only public, anonymous data like market announcements, results, market status or stock master
  const publicEndpoints = [
    '/api/announcements',
    '/api/results',
    '/api/market-status',
    '/api/market/status',
    '/api/market/indices',
    '/api/stock-master',
    '/api/news/sources',
    '/api/stats'
  ];
  return publicEndpoints.some(endpoint => pathname === endpoint || pathname.startsWith(endpoint + '?') || pathname.startsWith(endpoint + '/'));
}

// Only identical, anonymous GETs may share a successful public response.
// No bearer tokens, user data, or previous error responses cross tabs.
const pendingFeeds = new Map();
function shareableFeed(res) {
  const policy = res.headers.get('cache-control') || '';
  return res.status === 200 && /^application\/json\b/i.test(res.headers.get('content-type') || '') &&
    /\bpublic\b/i.test(policy) && !/\b(private|no-store|no-cache)\b/i.test(policy) &&
    !res.headers.has('set-cookie') && !res.headers.has('x-bse-source-blocked') &&
    !res.headers.has('x-bse-feed-stale') && !/^(?!accept-encoding$).+/i.test(res.headers.get('vary') || '');
}

async function readPublicFeed(request) {
  const share = request.cache === 'default' && !request.headers.has('x-api-key') &&
    !request.headers.has('x-firebase-appcheck') && !request.headers.has('if-none-match') &&
    !request.headers.has('if-modified-since') && !request.headers.has('cache-control');
  const key = request.url;
  const pending = share && pendingFeeds.get(key);
  if (pending) {
    const result = await pending;
    if (result) return result.clone();
  }
  const network = fetch(request);
  // Keep a separate copy for waiters. Never share redirects or denials.
  const copy = share && network.then(res => shareableFeed(res) && !res.redirected ? res.clone() : null, () => null);
  if (copy) pendingFeeds.set(key, copy);
  try {
    const res = await network;
    if (share && shareableFeed(res) && !res.redirected) {
      const snapshot = res.clone();
      await caches.open(CACHE_NAME).then(cache => cache.put(request, snapshot)).catch(() => {});
    }
    return res;
  } catch (error) {
    if (request.signal.aborted) throw error;
    const cached = share && await caches.match(request).catch(() => null);
    if (cached && shareableFeed(cached)) {
      const headers = new Headers(cached.headers);
      headers.set('x-bse-feed-stale', 'true');
      headers.set('cache-control', 'no-store');
      return new Response(cached.body, {headers});
    }
    return new Response(JSON.stringify({error:'Offline', offline:true}), {
      status:503, headers:{'Content-Type':'application/json', 'Cache-Control':'no-store'}
    });
  } finally {
    if (copy && pendingFeeds.get(key) === copy) pendingFeeds.delete(key);
  }
}

// Fetch Event: Intelligent multi-strategy caching
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (url.pathname.toLowerCase().replace(/\/+$/, '') === '/activate-gift' || url.pathname.startsWith('/api/gifts')) return;

  // Only handle HTTP/HTTPS requests
  if (!url.protocol.startsWith('http')) return;

  // 0. Development & Vite internal dev server bypass
  // Never intercept or cache in dev mode, or for Vite dev paths and cache-busting query strings
  const isDevHost = url.hostname === 'localhost' || 
                    url.hostname === '127.0.0.1' || 
                    url.hostname.includes('-dev-') || 
                    url.hostname.includes('-pre-') || 
                    url.hostname.includes('run.app') || 
                    url.port === '3000';
  if (
    isDevHost ||
    url.pathname.startsWith('/@') ||
    url.pathname.startsWith('/src/') ||
    url.pathname.startsWith('/node_modules/') ||
    url.searchParams.has('v') ||
    url.searchParams.has('t') ||
    url.searchParams.has('import')
  ) {
    return; // Pass through to browser native network
  }

  // OAuth consent, codes and connection responses never enter offline caches.
  if (url.pathname === '/plugin' || url.pathname === '/ai-plugin' || url.pathname === '/mcp' || ['/authorize','/token','/register','/revoke'].includes(url.pathname) || url.pathname.startsWith('/api/ai/')) return;

  // 1. Nonce-bearing HTML must always have a fresh response/header pair.
  // Do not store navigations in Cache API (it ignores Cache-Control: no-store).
  // Version activation removes old cached HTML. Public data/assets stay offline.
  if (request.mode === 'navigate') {
    if (CSP_REPORT_ONLY_ENABLED) {
      event.respondWith(fetch(request).catch(() => new Response(
        'Offline - Bsenexus is available once connection resumes.',
        { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } }
      )));
    } else {
      const network = fetch(request);
      event.waitUntil(network.then(response => {
        if (response && response.status === 200) {
          const copy = response.clone();
          return caches.open(CACHE_NAME).then(cache => cache.put(request, copy));
        }
      }).catch(() => undefined));
      event.respondWith(network.catch(async () => {
        const cached = await caches.match(request) || await caches.match('/index.html');
        return cached || new Response('Offline - Bsenexus is available once connection resumes.', {
          status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }));
    }
    return;
  }

  // 2. API requests
  if (url.pathname.startsWith('/api/')) {
    // Never hide a failed refresh behind a stale success, especially on 429.
    if (url.origin === self.location.origin && url.pathname === '/api/announcements' &&
        request.method === 'GET' && !request.headers.has('authorization') &&
        !request.headers.has('range')) {
      event.respondWith(readPublicFeed(request));
      return;
    }

    // SECURITY & PRIVACY RULE:
    // Never cache private user/account data (watchlists, profile, settings, notifications, auth, admin)
    const isPrivateOrAuth = 
      request.headers.has('authorization') ||
      url.pathname.includes('/users') ||
      url.pathname.includes('/watchlists') ||
      url.pathname.includes('/settings') ||
      url.pathname.includes('/notifications') ||
      url.pathname.includes('/alert-rules') ||
      url.pathname.includes('/auth') ||
      url.pathname.includes('/admin') ||
      url.pathname.includes('/logs');

    if (isPrivateOrAuth || request.method !== 'GET' || !isPublicCacheableApi(url.pathname)) {
      // Network-only for all private/user/dynamic API requests - bypass Cache API completely
      event.respondWith(
        fetch(request).catch(() => {
          return new Response(JSON.stringify({ error: 'Network error or offline', offline: true }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' }
          });
        })
      );
      return;
    }

    // Public feeds only: Network first with cache fallback for offline reading
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.status === 200) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          if (cached) return cached;
          return new Response(JSON.stringify({ error: 'Offline', offline: true }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' }
          });
        })
    );
    return;
  }

  // 3. Static assets: ONLY cache known production build assets (/assets/*) or items in STATIC_ASSETS
  const isCacheableAsset = url.pathname.startsWith('/assets/') || STATIC_ASSETS.includes(url.pathname);
  if (!isCacheableAsset) {
    return; // Do not cache arbitrary JS/CSS or dev modules
  }

  event.respondWith(
    caches.match(request).then((cachedResponse) => {
      // Content-hashed Vite chunks are immutable. A new build has new URLs.
      if (cachedResponse && request.method === 'GET' && request.cache === 'default' &&
          url.origin === self.location.origin && !url.search &&
          /^\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.(?:js|css)$/.test(url.pathname) &&
          cachedResponse.status === 200 &&
          /^(?:application\/javascript|text\/javascript|text\/css)\b/i.test(cachedResponse.headers.get('content-type') || '')) {
        return cachedResponse;
      }
      const fetchPromise = fetch(request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200 && request.method === 'GET') {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return networkResponse;
        })
        .catch(() => cachedResponse);

      return cachedResponse || fetchPromise;
    })
  );
});

// 4. Background Sync Event (Sync queued disclosures using correct /api/announcements)
self.addEventListener('sync', (event) => {
  if (event.tag === 'sync-bse-disclosures' || event.tag === 'sync-watchlist') {
    event.waitUntil(
      caches.open(CACHE_NAME).then(async (cache) => {
        try {
          const response = await fetch('/api/announcements');
          if (shareableFeed(response) && !response.redirected) {
            await cache.put('/api/announcements', response);
          }
        } catch (e) {
          console.warn('[PWA] Background sync fetch fallback:', e);
        }
      })
    );
  }
});

// 5. Periodic Background Sync Event (Periodic update of announcements)
self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'update-market-pulse' || event.tag === 'update-disclosures') {
    event.waitUntil(
      fetch('/api/announcements')
        .then((res) => {
          if (res && res.status === 200) {
            return caches.open(CACHE_NAME).then((cache) => cache.put('/api/announcements', res));
          }
        })
        .catch((err) => console.warn('[PWA] Periodic sync warning:', err))
    );
  }
});

// 6. Push Notification Event (Real-time BSE Material Filings & Telegram alerts)
self.addEventListener('push', (event) => {
  let data = {
    title: 'Bsenexus Alert',
    body: 'New price-sensitive corporate disclosure published on BSE.',
    icon: '/android-chrome-192x192.png',
    badge: '/favicon-32x32.png',
    tag: 'bse-filing-notification',
    data: { url: '/?tab=announcements' }
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      data = { ...data, ...parsed };
    } catch (e) {
      data.body = event.data.text();
    }
  }

  const options = {
    body: data.body,
    icon: data.icon || '/android-chrome-192x192.png',
    badge: data.badge || '/favicon-32x32.png',
    tag: data.tag || 'bse-alert',
    vibrate: [100, 50, 100],
    data: data.data || { url: '/' },
    actions: [
      { action: 'open', title: 'Open Filing' },
      { action: 'dismiss', title: 'Dismiss' }
    ]
  };

  event.waitUntil(
    self.registration.showNotification(data.title, options)
  );
});

// 7. Notification Click Handler
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification.data && event.notification.data.url) || '/';

  if (event.action === 'dismiss') return;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if (client.url.includes(self.location.origin) && 'focus' in client) {
          client.navigate(targetUrl);
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});

