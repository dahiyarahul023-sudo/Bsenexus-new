// Custom domains point at this Worker. Unmatched assets, SSR, OAuth and APIs
// must still reach the same backend with the original method, query and body.
import { fetchFilingFeed } from './filing-cache.mjs';

export function fetchOrigin(request) {
  const url = new URL(request.url);
  url.hostname = 'bse-studio.ai.studio';
  const headers = new Headers(request.headers);
  headers.set('host', url.hostname);
  return fetch(url.toString(), {
    method: request.method, headers, body: request.body, redirect: 'follow',
  });
}

export default {
  async fetch(request, env, ctx) {
    if (new URL(request.url).pathname !== '/api/announcements') return fetchOrigin(request);
    return fetchFilingFeed(request, {
      cache: caches.default, fetchOrigin, waitUntil: ctx.waitUntil.bind(ctx),
    });
  },
};
