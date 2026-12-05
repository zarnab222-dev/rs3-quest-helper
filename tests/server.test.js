// @vitest-environment node
import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from '../server/index.mjs';
import { createStore, describeProgressKeys, encodeProgress, decodeProgress, mergeProgress } from '../src/storage.js';
import { createApiClient } from '../src/api.js';

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal();
  return { ...fs, rename: vi.fn(fs.rename) };
});

let server, dir, url, upstream;
const json = value => Response.json(value);
const put = (endpoint, value, method='PUT') => fetch(url+endpoint, { method, body: JSON.stringify(value) });
beforeEach(async () => {
  dir = await fs.mkdtemp(path.resolve('.companion-test-'));
  upstream = vi.fn(() => { throw Error('unexpected upstream call'); });
  server = createServer({ dataDir: dir, distDir: path.join(dir,'dist'), fetchImpl: upstream });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  url = 'http://127.0.0.1:' + server.address().port;
  vi.stubGlobal('localStorage', new JSDOM('', { url: 'http://localhost' }).window.localStorage);
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  if (path.dirname(dir) === process.cwd() && path.basename(dir).startsWith('.companion-test-')) {
    await fs.rm(dir,{ recursive:true, force:true });
  }
});

it('reports companion health and CORS preflight', async () => {
  const r = await fetch(url+'/api/health');
  expect(r.headers.get('access-control-allow-origin')).toBeNull();
  expect(await r.json()).toMatchObject({ ok:true, companion:true, pid:process.pid, cacheEntries:0, dataDir:dir, hotkeysConnected:false, lastHotkeyHeartbeat:null });
  expect((await fetch(url+'/api/state',{method:'OPTIONS'})).status).toBe(204);
});
it('initializes state, replaces it, and keeps a previous valid backup after a patch', async () => {
  const read = async file => JSON.parse(await fs.readFile(path.join(dir,file),'utf8'));
  const initial = await (await fetch(url+'/api/state')).json();
  expect(await read('state.json')).toEqual(initial);
  expect(initial.progress).toEqual({});
  const replacement = { progress: { Example:{} }, notes:{} };
  await put('/api/state',replacement);
  expect(await read('state.bak.json')).toEqual(initial);
  await put('/api/state',{ notes:{ Example:'test' } },'PATCH');
  expect(await read('state.bak.json')).toEqual(replacement);
  expect(await read('state.json')).toEqual({...replacement,notes:{Example:'test'}});
  expect((await fs.readdir(dir)).some(name => name.endsWith('.tmp'))).toBe(false);
});
it('serializes concurrent patches', async () => {
  await Promise.all([put('/api/state',{ a:1 },'PATCH'),put('/api/state',{ b:2 },'PATCH')]);
  expect(await (await fetch(url+'/api/state')).json()).toMatchObject({ a:1,b:2 });
});
it('rejects malformed, non-object, and oversized state', async () => {
  expect((await fetch(url+'/api/state',{method:'PUT',body:'{'})).status).toBe(400);
  expect((await put('/api/state',[])).status).toBe(400);
  expect((await put('/api/state',{ text:'a'.repeat(5*1024*1024) })).status).toBe(413);
});
it('caches wiki JSON, filters parameters, refreshes on force, serves stale on 429', async () => {
  upstream.mockResolvedValueOnce(json({ n:1 })).mockResolvedValueOnce(json({ n:2 })).mockResolvedValueOnce(new Response('',{status:429}));
  const route = url+'/api/wiki?action=query&secret=x';
  expect(await (await fetch(route)).json()).toEqual({n:1});
  expect((await fetch(route)).headers.get('x-cache')).toBe('hit');
  expect(upstream.mock.calls[0][0]).not.toContain('secret');
  expect(upstream.mock.calls[0][1].headers['User-Agent']).toContain('RS3QuestHelperBespoke');
  expect(await (await fetch(route+'&force=1')).json()).toEqual({n:2});
  const stale = await fetch(route+'&force=1');
  expect(stale.headers.get('x-cache')).toBe('stale');
  expect(await stale.json()).toEqual({n:2});
});
it('refreshes expired wiki entries and preserves upstream 403', async () => {
  const route = url+'/api/wiki?action=parse';
  upstream.mockResolvedValueOnce(json({a:1})).mockResolvedValueOnce(json({a:2})).mockResolvedValueOnce(new Response('',{status:403}));
  await fetch(route);
  const folder = path.join(dir,'cache','wiki');
  const file = path.join(folder,(await fs.readdir(folder))[0]);
  const entry = JSON.parse(await fs.readFile(file,'utf8'));
  await fs.writeFile(file, JSON.stringify({...entry,fetchedAt:1}));
  expect(await (await fetch(route)).json()).toEqual({a:2});
  expect((await fetch(route+'&force=1')).status).toBe(403);
});
it('fetches both RuneMetrics payloads and falls back to disk on errors', async () => {
  const questsRaw = { quests:[] }, profileRaw = { skillvalues:[] };
  upstream.mockResolvedValueOnce(json(questsRaw)).mockResolvedValueOnce(json(profileRaw));
  const route = url+'/api/runemetrics?rsn=A%20B';
  expect(await (await fetch(route)).json()).toMatchObject({ ok:true, cached:false, rsn:'A B', questsRaw, profileRaw });
  expect(await (await fetch(route)).json()).toMatchObject({ cached:true, profileRaw });
  expect(upstream.mock.calls.map(([u]) => u)).toEqual(['https://apps.runescape.com/runemetrics/quests?user=A%20B','https://apps.runescape.com/runemetrics/profile/profile?activities=0&user=A%20B']);
  expect(await (await fetch(route+'&force=1')).json()).toMatchObject({ cached:true, questsRaw, error:expect.any(String) });
});
it('caches image bytes with their type and clears cache independently of state', async () => {
  upstream.mockResolvedValueOnce(new Response(new Uint8Array([0,128,255]),{ headers:{'Content-Type':'image/png'} }));
  await put('/api/state',{test:true});
  for (let i=0; i<2; i++) {
    const r = await fetch(url+'/api/wiki-image?file=Bucket.png');
    expect(r.headers.get('content-type')).toBe('image/png');
    expect([...new Uint8Array(await r.arrayBuffer())]).toEqual([0,128,255]);
  }
  expect(upstream).toHaveBeenCalledTimes(1);
  await put('/api/cache/clear',{},'POST');
  expect(await (await fetch(url+'/api/health')).json()).toMatchObject({cacheEntries:0});
  expect(await (await fetch(url+'/api/state')).json()).toEqual({test:true});
});
it('rejects traversal in static paths and image filenames', async () => {
  const status = await new Promise((resolve,reject) => {
    http.get(url,{path:'/%2e%2e%2fpackage.json'},r => {r.resume(); resolve(r.statusCode);}).on('error',reject);
  });
  expect(status).toBe(403);
  expect((await fetch(url+'/package.json')).status).toBe(404);
  expect((await fetch(url+'/api/wiki-image?file=..%5Cfoo')).status).toBe(400);
  expect(upstream).not.toHaveBeenCalled();
});
it('falls back to browser speech for absent credentials and failed synthesis', async () => {
  for (const key of ['', 'dummy-test-value']) {
    vi.stubEnv('GEMINI_API_KEY',key);
    expect(await (await put('/api/tts',{text:'hello'},'POST')).json()).toEqual({ ok:true, mode:'browser_speech' });
  }
  expect(upstream).toHaveBeenCalledTimes(1);
});
it('caches speech per text and voice', async () => {
  vi.stubEnv('GEMINI_API_KEY','dummy');
  upstream.mockResolvedValueOnce(json({candidates:[{content:{parts:[{inlineData:{data:'AAAA',mimeType:'audio/L16;rate=24000'}}]}}]}));
  for (let i=0; i<2; i++) expect(await (await put('/api/tts',{text:'walk'},'POST')).json()).toMatchObject({mode:'audio', audioBase64:'AAAA'});
  expect(upstream).toHaveBeenCalledTimes(1);
});
it('broadcasts actions over SSE and records sidecar heartbeat', async () => {
  const ctrl = new AbortController();
  try {
    const r = await fetch(url+'/api/events',{signal:ctrl.signal});
    expect(r.headers.get('content-type')).toBe('text/event-stream');
    const reader = r.body.getReader();
    await reader.read();
    await put('/api/hotkey',{action:'heartbeat',source:'hotkeys-ps1'},'POST');
    expect(await (await fetch(url+'/api/health')).json()).toMatchObject({hotkeysConnected:true,lastHotkeyHeartbeat:expect.any(Number)});
    expect((await put('/api/hotkey',{action:'other'},'POST')).status).toBe(400);
    await put('/api/hotkey',{action:'next'},'POST');
    expect(new TextDecoder().decode((await reader.read()).value)).toMatch(/^event: hotkey\ndata: {"action":"next","ts":\d+}\n\n$/);
  } finally { ctrl.abort(); }
});
it('migrates progress, preferences, explicit auto-off, and both legacy RuneMetrics caches once', async () => {
  for (const [key,val] of Object.entries({
    'rs3qh-progress-v2': { Quest:{done:{k:true}} }, 'rs3qh-prefs-v1': {rsn:'Me',guideScale:125},
    'rs3qh-auto-v1':false,'rs3qh-rm-v2':{name:'Me',ts:100,statuses:{}},'rs3qh-rmlevels-v1':{name:'Me',ts:100,levels:{Mining:44}},
  })) localStorage.setItem(key,JSON.stringify(val));
  const store = createStore();
  await store.init();
  expect(store.getProgress('Quest')).toEqual({done:{k:true},items:{}});
  expect(store.getPrefs()).toMatchObject({rsn:'Me', appScale:125, autoOn:false, compactMode:false});
  expect(store.getCache('runemetrics','me')).toHaveProperty('statuses');
  expect(store.getCache('rmlevels','me').levels.Mining).toBe(44);
  store.setStepDone('Quest','k',false);
  expect(createStore().getProgress('Quest').done).toEqual({});
});
it('union-merges Unicode legacy codes and counts quest and task changes', () => {
  const data = { '雪':{done:{a:true},items:{bucket:true}}, 'tasks:easy':{done:{b:true}} };
  const target = {'雪':{done:{old:true}}};
  expect(decodeProgress(encodeProgress(data))).toEqual(data);
  expect(decodeProgress('invalid')).toBeNull();
  expect(mergeProgress(target,data)).toBe(2);
  expect(target['雪'].done).toEqual({old:true,a:true});
  expect(mergeProgress(target,data)).toBe(0);
  expect(describeProgressKeys(Object.keys(target))).toBe('1 quest and 1 task tier');
});
it('persists local changes immediately and coalesces server writes', async () => {
  vi.useFakeTimers();
  const saveState = vi.fn();
  const store = createStore({isCompanionAvailable:()=>true,loadState:async()=>({updatedAt:1,notes:{Quest:'server note'}}),saveState});
  await store.init();
  expect(store.getNote('Quest')).toBe('server note');
  store.toggleQueue('Quest');
  store.setItemChecked('Quest','Bucket',true);
  expect(createStore().getProgress('Quest').items.bucket).toBe(true);
  await vi.advanceTimersByTimeAsync(399);
  expect(saveState).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(saveState).toHaveBeenCalledTimes(1);
  expect(saveState.mock.calls[0][0].queue).toEqual(['Quest']);
});
it('serves parsed wiki content and paginated quest names through the client', async () => {
  const api = createApiClient(url);
  await api.checkHealth();
  upstream.mockResolvedValueOnce(json({query:{categorymembers:[{title:'Example/Quick guide'}]},continue:{cmcontinue:'next'}}))
    .mockResolvedValueOnce(json({query:{categorymembers:[]}})).mockResolvedValueOnce(json({parse:{wikitext:{'*':'wiki text'}}}));
  expect(await api.fetchQuestIndex()).toEqual([{name:'Example',title:'Example/Quick guide'}]);
  expect(await api.fetchGuideRaw('Example/Quick guide')).toBe('wiki text');
});

it('persists simultaneous replacements and leaves two complete snapshots', async () => {
  const states = Array.from({length:16}, (_,i) => ({notes:{example:String(i)}}));
  const replies = await Promise.all(states.map(state => put('/api/state',state).then(r => r.json())));
  expect(replies).toEqual(states);
  const snapshots = await Promise.all(['state.json','state.bak.json'].map(async f => JSON.parse(await fs.readFile(path.join(dir,f),'utf8'))));
  for (const s of snapshots) expect(states).toContainEqual(s);
  expect(snapshots[0]).not.toEqual(snapshots[1]);
  expect(await fs.readdir(dir)).toHaveLength(2);
});

it.each(['PUT','PATCH'])('strips reserved keys recursively for %s', async method => {
  const r = await fetch(url+'/api/state',{method,body:'{"constructor":{},"notes":[{"__proto__":{},"nested":{"prototype":1,"ok":2}}]}'});
  expect(r.status).toBe(200);
  const saved = await (await fetch(url+'/api/state')).json();
  expect(Object.hasOwn(saved,'constructor')).toBe(false);
  expect(saved.notes).toEqual([{nested:{ok:2}}]);
});

it.each(['/api/wiki?action=query','/api/wiki-image?file=Bucket.png'])('shares one concurrent upstream fill for %s', async route => {
  upstream.mockImplementation(async () => {
    await new Promise(resolve => setTimeout(resolve,40));
    return route.includes('image') ? new Response('icon',{headers:{'Content-Type':'image/png'}}) : json({n:1});
  });
  const bodies = await Promise.all(Array.from({length:5},async () => {
    const r = await fetch(url+route);
    expect(r.status).toBe(200);
    return r.text();
  }));
  expect(new Set(bodies).size).toBe(1);
  expect(upstream).toHaveBeenCalledTimes(1);
});

it('removes disconnected event streams and closes with a subscribed client', async () => {
  const stream = () => new Promise((resolve,reject) => http.get(url+'/api/events',resolve).on('error',reject));
  const first = await stream();
  const count = async () => (await (await fetch(url+'/api/health')).json()).eventClients;
  expect(await count()).toBe(1);
  first.destroy();
  await vi.waitFor(async () => expect(await count()).toBe(0));
  await stream();
  await new Promise((resolve,reject) => server.close(err => err ? reject(err) : resolve()));
});

it('flushes bulk step changes once before the debounce expires', async () => {
  const saveState=vi.fn();
  const store=createStore({isCompanionAvailable:()=>true,loadState:async()=>({}),saveState});
  await store.init();
  store.setStepsDoneBulk('quest',['first','second'],true);
  await store.flush();
  await store.flush();
  expect(saveState).toHaveBeenCalledTimes(1);
  expect(saveState.mock.calls[0][0].progress.quest.done).toEqual({first:true,second:true});
});

it('explains empty quest lists and private RuneMetrics profiles through the companion', async () => {
  const api=createApiClient(url);
  await api.checkHealth();
  upstream.mockResolvedValueOnce(json({quests:[]})).mockResolvedValueOnce(json({}));
  expect(await api.syncRuneMetrics('Example')).toMatchObject({ok:false,error:expect.stringContaining('no quest data')});
  upstream.mockResolvedValueOnce(json({error:'PROFILE_PRIVATE'})).mockResolvedValueOnce(json({}));
  expect(await api.syncRuneMetrics('Another')).toMatchObject({ok:false,error:expect.stringContaining('profile is private')});
});

it('keeps the native hotkey stream through reconnects and detaches on cleanup', async () => {
  let stream;
  class MockEventSource extends EventTarget {
    constructor() { super(); stream=this; }
    close=vi.fn();
  }
  vi.stubGlobal('EventSource', MockEventSource);
  const api=createApiClient(url);
  await api.checkHealth();
  const action=vi.fn(), cleanup=api.connectHotkeys(action);
  stream.dispatchEvent(new Event('error'));
  expect(stream.close).not.toHaveBeenCalled();
  stream.dispatchEvent(new Event('open'));
  const message=new MessageEvent('hotkey',{data:'{"action":"next"}'});
  stream.dispatchEvent(message);
  cleanup();
  stream.dispatchEvent(message);
  expect(action).toHaveBeenCalledExactlyOnceWith('next',{action:'next'});
  expect(stream.close).toHaveBeenCalledTimes(1);
});
it('accepts loopback and opaque origins and denies foreign origins and hosts', async () => {
  for (const origin of [url, 'http://localhost:4211', 'http://[::1]:4190', 'null']) {
    const r = await fetch(url + '/api/health', { headers: { Origin: origin } });
    expect(r.status).toBe(200);
    expect(r.headers.get('access-control-allow-origin')).toBe(origin);
  }
  const denied = await fetch(url + '/api/state', { headers: { Origin: 'https://example.org' } });
  expect(denied.status).toBe(403);
  expect(denied.headers.get('access-control-allow-origin')).toBeNull();
  const status = await new Promise((resolve, reject) => {
    http.get(url, { headers: { Host: 'example.org' } }, r => { r.resume(); resolve(r.statusCode); }).on('error', reject);
  });
  expect(status).toBe(403);
});

it('recovers a corrupt primary state from backup, then defaults if both are corrupt', async () => {
  const primary = path.join(dir, 'state.json'), backup = path.join(dir, 'state.bak.json');
  const good = { progress: { Quest: { done: { tick: true } } } };
  await put('/api/state', good);
  await put('/api/state', { updatedAt: 31 }, 'PATCH');
  await fs.writeFile(primary, '{');
  expect(await (await fetch(url + '/api/state')).json()).toEqual(good);
  await Promise.all([primary, backup].map(file => fs.writeFile(file, '{')));
  expect(await (await fetch(url + '/api/state')).json()).toMatchObject({ version: 2, updatedAt: 0, progress: {} });
});

it('unions stale and concurrent progress, strips caches, and honors explicit replacement', async () => {
  const save = async (stamp, step) => (await put('/api/state', {
    updatedAt: stamp, prefs: { stamp }, progress: { Quest: { done: { [step]: true } } }, caches: { guides: {} }
  })).json();
  await save(20, 'first');
  const stale = await save(10, 'second');
  expect(stale).toMatchObject({ updatedAt: 20, prefs: { stamp: 20 }, progress: { Quest: { done: { first: true, second: true } } } });
  expect((await save(30, 'third')).progress.Quest.done).toEqual({ first: true, second: true, third: true });
  const patched = await (await put('/api/state', { prefs: { theme: 'dark' }, progress: { Quest: { items: { pot: true } } } }, 'PATCH')).json();
  expect(patched.prefs).toEqual({ stamp: 30, theme: 'dark' });
  expect(patched.progress.Quest.done.third).toBe(true);
  expect(await fs.readFile(path.join(dir, 'state.json'), 'utf8')).not.toContain('"caches"');
  expect(await (await put('/api/state', { forceReplace: true, progress: {} })).json()).toEqual({ progress: {} });
});

it('preserves a concurrent tick when another store unchecks a step or clears a quest', async () => {
  const tab = createStore(createApiClient(url));
  await tab.init();
  tab.setStepDone('Quest', 'a', true);
  await tab.flush();
  await put('/api/state', { progress: { Quest: { done: { b: true } }, Other: { done: { c: true } } } });
  tab.setStepDone('Quest', 'a', false);
  await tab.flush();
  const load = async () => (await (await fetch(url + '/api/state')).json()).progress;
  expect((await load()).Quest.done).toEqual({ b: true });
  tab.clearQuestProgress('Quest');
  await tab.flush();
  expect(Object.keys(await load())).toEqual(['Other']);
});

it('serves fresh wiki, image and RuneMetrics responses with unavailable cache storage', async () => {
  await fs.writeFile(path.join(dir, 'cache'), 'unwritable as a directory');
  const extras = new URLSearchParams({ meta: 'siteinfo', exintro: '1', explaintext: '1', pithumbsize: '50', piprop: 'thumbnail', section: '2' });
  upstream.mockResolvedValueOnce(json({ query: {} }))
    .mockResolvedValueOnce(new Response('icon', { headers: { 'Content-Type': 'image/png' } }))
    .mockResolvedValueOnce(json({ quests: [] })).mockResolvedValueOnce(json({ profile: {} }));
  expect(await (await fetch(url + '/api/wiki?action=query&' + extras)).json()).toEqual({ query: {} });
  const params = new URL(upstream.mock.calls[0][0]).searchParams;
  for (const [key, value] of extras) expect(params.get(key)).toBe(value);
  expect(await (await fetch(url + '/api/wiki-image?file=Pot.png')).text()).toBe('icon');
  expect(await (await fetch(url + '/api/runemetrics?rsn=Me')).json()).toMatchObject({ ok: true, cached: false });
});

it('replaces truncated wiki cache entries from the upstream response', async () => {
  const endpoint = url + '/api/wiki?action=query';
  upstream.mockResolvedValueOnce(json({ n: 1 })).mockResolvedValueOnce(json({ n: 2 }));
  await fetch(endpoint);
  const folder = path.join(dir, 'cache', 'wiki');
  const [file] = await fs.readdir(folder);
  await fs.writeFile(path.join(folder, file), '{');
  expect(await (await fetch(endpoint)).json()).toEqual({ n: 2 });
});

it('uses the configured speech model and evicts the oldest speech file', async () => {
  const folder = path.join(dir, 'cache', 'tts');
  await fs.mkdir(folder, { recursive: true });
  await Promise.all(Array.from({ length: 100 }, (_, i) => fs.writeFile(path.join(folder, i + '.json'), '{}')));
  await fs.utimes(path.join(folder, '0.json'), 1, 1);
  vi.stubEnv('GEMINI_API_KEY', 'dummy');
  vi.stubEnv('GEMINI_TTS_MODEL', 'test-model');
  upstream.mockResolvedValueOnce(json({ candidates: [{ content: { parts: [{ inlineData: { data: 'AAAA', mimeType: 'audio/L16' } }] } }] }));
  expect(await (await put('/api/tts', { text: 'step' }, 'POST')).json()).toHaveProperty('mode', 'audio');
  expect(upstream.mock.calls[0][0]).toContain('/models/test-model:generateContent');
  const files = await fs.readdir(folder);
  expect(files).toHaveLength(100);
  expect(files).not.toContain('0.json');
});

it('validates backup shapes and reads absent progress without creating a quest', () => {
  const store = createStore();
  for (const bad of ['{', 'null', '{"progress":[]}', '{"progress":{},"prefs":[]}', '{"progress":{},"notes":1}',
    '{"progress":{},"caches":"bad"}', '{"progress":{},"queue":["ok",2]}']) {
    expect(store.importStateJson(bad)).toBe(false);
  }
  expect(store.importStateJson('{"progress":{},"lastQuest":42}')).toBeTruthy();
  expect(store.getLastQuest()).toBeNull();
  expect(store.getProgress('unseen')).toEqual({ done: {}, items: {} });
  expect(store.getState().progress).toEqual({});
});

it('retains local ticks on startup and reconnect and keeps the latest 30 guides local', async () => {
  localStorage.setItem('rs3qh-bespoke-state-v2', JSON.stringify({ updatedAt: 1, progress: { Q: { done: { local: true } } } }));
  let online = true;
  const client = { isCompanionAvailable: () => online, loadState: async () => ({
    updatedAt: 2, progress: { Q: { done: { remote: true } } }
  }), saveState: vi.fn() };
  const store = createStore(client);
  await store.init();
  expect(store.getProgress('Q').done).toEqual({ local: true, remote: true });
  await store.flush();
  const stamp = store.getState().updatedAt;
  for (let i = 0; i < 35; i++) store.setCache('guides', 'guide-' + i, i);
  expect(store.getState().updatedAt).toBe(stamp);
  expect(Object.keys(store.getState().caches.guides)).toHaveLength(30);
  expect(store.getCache('guides', 'guide-4')).toBeNull();
  expect(store.getCache('guides', 'guide-5')).toBe(5);
  await store.flush();
  expect(client.saveState).toHaveBeenCalledTimes(1);
  online = false;
  await store.reconnect();
  store.setItemChecked('Q', ' BUCKET ', true);
  online = true;
  client.loadState = async () => ({ updatedAt: Date.now() + 5000, progress: { Q: { done: { newer: true } } } });
  await store.reconnect();
  await store.flush();
  expect(client.saveState).toHaveBeenCalledTimes(2);
  const [snapshot] = client.saveState.mock.lastCall;
  expect(snapshot).not.toHaveProperty('caches');
  expect(snapshot.progress.Q).toEqual({ done: { local: true, remote: true, newer: true }, items: { bucket: true } });
  expect(store.getCache('guides', 'guide-5')).toBe(5);
});

it('restores the legacy character name and the cache keys used by the app', () => {
  for (const [key, value] of Object.entries({
    'rs3qh-rm-v2': { name: 'Example' }, 'rs3qh-index-v1': { list: ['Q'] },
    'rs3qh-order-v1': { rank: { Q: 1 } }, 'rs3qh-timeline-v2': { rank: { Q: 2 } }
  })) localStorage.setItem(key, JSON.stringify({ ts: Date.now(), ...value }));
  const store = createStore();
  expect(store.getPrefs().rsn).toBe('Example');
  expect(store.getCache('index', 'quests')).toEqual(['Q']);
  expect(store.getCache('orders', 'optimal')).toEqual({ Q: 1 });
  expect(store.getCache('orders', 'timeline')).toEqual({ Q: 2 });
});

it('resolves companion images against the page and reprobes after a wiki network error', async () => {
  vi.stubGlobal('location', new URL(url + '/'));
  const mock = vi.fn().mockResolvedValueOnce(json({ ok: true, companion: true }))
    .mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce(json({ ok: true, companion: true }))
    .mockResolvedValueOnce(json({ query: {} }));
  vi.stubGlobal('fetch', mock);
  const api = createApiClient();
  await api.checkHealth();
  expect(api.wikiFileUrl('Example icon.png')).toBe(url + '/api/wiki-image?file=Example_icon.png');
  expect(await api.wikiGet({ action: 'query' })).toEqual({ query: {} });
  expect(mock.mock.calls[2][0]).toBe('/api/health');
  expect(api.isCompanionAvailable()).toBe(true);
});


it('retries transient Windows rename failures before committing state', async () => {
  for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
    vi.mocked(fs.rename).mockRejectedValueOnce(Object.assign(Error('file busy'), { code }));
  }
  expect((await put('/api/state', { notes: { Q: 'saved' } })).status).toBe(200);
  expect(JSON.parse(await fs.readFile(path.join(dir, 'state.json'), 'utf8'))).toEqual({ notes: { Q: 'saved' } });
  expect(await fs.readdir(dir)).toHaveLength(2);
});

it('serves static asset types and refuses paths with empty components', async () => {
  const folder = path.join(dir, 'dist');
  await fs.mkdir(folder);
  for (const [ext, type] of Object.entries({
    html: 'text/html; charset=utf-8', json: 'application/json; charset=utf-8', map: 'application/json; charset=utf-8',
    js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', ico: 'image/x-icon', gif: 'image/gif',
    jpeg: 'image/jpeg', jpg: 'image/jpeg', webp: 'image/webp', woff2: 'font/woff2'
  })) {
    await fs.writeFile(path.join(folder, 'sample.' + ext), '');
    const res = await fetch(url + '/sample.' + ext, { method: 'HEAD' });
    expect(res.headers.get('content-type')).toBe(type);
  }
  expect((await fetch(url + '/assets//icon.png')).status).toBe(403);
});

it('recognizes both CLI entry points through a directory junction', async () => {
  const alias = path.join(dir, 'server-alias');
  await fs.symlink(path.resolve('server'), alias, process.platform === 'win32' ? 'junction' : 'dir');
  const run = promisify(execFile);
  const options = { windowsHide: true, timeout: 15000, env: { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir, PORT: String(server.address().port) } };
  try {
    const doctor = await run(process.execPath, [path.join(alias, 'preflight.mjs')], options);
    expect(doctor.stdout).toMatch(/^pass\s+companion-boot/m);
    await expect(run(process.execPath, [path.join(alias, 'index.mjs')], options))
      .rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('already in use') });
  } finally { await fs.unlink(alias); }
}, 20000);


it('retains an explicit offline uncheck across a reload until the companion acknowledges it', async () => {
  await put('/api/state', { updatedAt: 5, progress: { Q: { done: { a: true, b: true } } } });
  const offline = createStore();
  offline.setStepDone('Q', 'a', false);
  const tab = createStore(createApiClient(url));
  await tab.init();
  expect(tab.getProgress('Q').done).toEqual({ b: true });
  await tab.flush();
  expect((await (await fetch(url + '/api/state')).json()).progress.Q.done).toEqual({ b: true });
  expect(JSON.parse(localStorage.getItem('rs3qh-bespoke-state-v2'))).not.toHaveProperty('pendingSync');
});

it('times out a stalled health probe without AbortSignal.timeout and can probe again', async () => {
  vi.useFakeTimers();
  const mock = vi.fn().mockImplementationOnce((_url, {signal}) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(Error('aborted')), { once: true });
  })).mockResolvedValueOnce(json({ ok: true, companion: true }));
  vi.stubGlobal('fetch', mock);
  const api = createApiClient(url);
  const first = api.checkHealth();
  await vi.advanceTimersByTimeAsync(2500);
  expect(await first).toBeNull();
  expect(await api.checkHealth()).toHaveProperty('companion', true);
  expect(vi.getTimerCount()).toBe(0);
});

it.runIf(process.platform === 'win32')('adopts the listening companion from the foreground launcher', async () => {
  await fs.copyFile(path.resolve('start-bespoke.ps1'), path.join(dir, 'start-bespoke.ps1'));
  await fs.mkdir(path.join(dir, 'dist'));
  await fs.writeFile(path.join(dir, 'dist', 'index.html'), '');
  const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(dir, 'start-bespoke.ps1'), '-NoHotkeys', '-Port', String(server.address().port)], { windowsHide: true, timeout: 10000 });
  expect(stdout).toContain('alt1://addapp/' + url + '/appconfig.json');
  expect((await (await fetch(url + '/api/health')).json()).pid).toBe(process.pid);
}, 15000);
