import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from './worker.mjs';

function setup(t, status = 200) {
  const previous = globalThis.caches;
  const store = new Map(), origins = [];
  globalThis.caches = {default: {
    async match(key) { return store.get(key.url)?.clone(); },
    async put(key, response) { store.set(key.url, response); },
  }};
  t.after(() => { globalThis.caches = previous; });
  t.mock.method(globalThis,'fetch', async (url, init) => {
    origins.push({url, init});
    return new Response('[]', {status, headers:{'content-type':'application/json',
      'cache-control':'public, max-age=5, s-maxage=6','x-bse-feed-updated-at':'234','retry-after':'60'}});
  });
  const send = (path, options) => worker.fetch(new Request('https://bsenexus.in'+path,options), {}, {waitUntil(){}});
  return {send, store, origins};
}

test('SSR, auth, MCP, pdf and user data bypass shared cache, query and credentials intact', async t => {
  const {send,store,origins}=setup(t);
  for (const path of ['/','/company/ABC','/announcement/foo','/api/pdf-open?id=xyz','/api/users/profile','/api/settings','/auth/status','/mcp']) {
    await send(path,{headers:{authorization:'Bearer fixture'}});
    const {url,init}=origins.at(-1);
    assert.equal(url, 'https://bse-studio.ai.studio'+path);
    assert.equal(init.headers.get('authorization'),'Bearer fixture');
  }
  await send('/mcp',{method:'POST',body:'payload'});
  assert.equal(origins.at(-1).init.method,'POST');
  assert.equal(await new Response(origins.at(-1).init.body).text(),'payload');
  assert.equal(store.size,0);
});
test('only anonymous filing lists share a snapshot, preserving metadata', async t => {
  const {send, store, origins}=setup(t);
  const path='/api/announcements?limit=300';
  await send(path); const again=await send(path);
  assert.equal(again.headers.get('x-bse-feed-updated-at'),'234');
  assert.equal(origins.length,1);
  for(const h of ['authorization','cookie','range','if-none-match','x-api-key','x-firebase-appcheck']) await send(path,{headers:{[h]:'fixture'}});
  assert.equal(origins.length,7);
  assert.equal(store.size,1);
});
test('rate limit is visible and never cached', async t => {
  const {send,store}=setup(t,429);
  const r=await send('/api/announcements');
  assert.equal(r.status,429); assert.equal(r.headers.get('retry-after'),'60');
  assert.equal(store.size,0);
});
