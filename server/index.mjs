import { applyProgressRemovals, mergeProgress } from '../src/storage.js';
import { mergeQuestRequirements, parseQuestReqModule } from '../src/parser/tasks.js';
import { createVisionBridgeService } from './bridge.mjs';
import http from 'node:http';
import { createReadStream, realpathSync, watch } from 'node:fs';
import * as fs from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath, URL } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const moduleFile = import.meta.url.startsWith('file:') ? fileURLToPath(import.meta.url) : null;
const root = moduleFile ? path.resolve(path.dirname(moduleFile), '..') : process.cwd();
const week = 7 * 86400000;
const wikiHeaders = { 'User-Agent': 'RS3QuestHelperBespoke/2.0 (local personal Alt1 companion)' };
const wikiSyncHeaders = { 'User-Agent': 'RS3QuestHelperBespoke/3.0', Accept: 'application/json' };
const wikiParams = 'action list cmtitle cmtype cmlimit cmcontinue page titles prop format redirects rvprop rvslots meta exintro explaintext pithumbsize piprop section'.split(' ');
const actions = new Set('next back toggle_overlay toggle_assist toggle_auto toggle_map speak_step scan_backpack heartbeat'.split(' '));
const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.woff2': 'font/woff2',
};
const loopbackHost = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;
// Bridge routes trigger screen capture and paid vision calls: no opaque `null` origins.
const loopbackOrigin = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/i;
const uncachedBytes = Symbol('uncached image');
const safeKey = key => !['__proto__', 'constructor', 'prototype'].includes(key);
const cleanJson = (key, value) => safeKey(key) ? value : undefined;
const hash = value => createHash('sha256').update(value).digest('hex');
const problem = (status, message) => Object.assign(new Error(message), { status });
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const defaultState = () => ({ version: 2, updatedAt: 0, prefs: {}, progress: {}, queue: [], notes: {}, lastQuest: null });

function lookupNames(raw, separator, limit) {
  const names = new Set();
  for (const part of (raw || '').split(separator)) {
    const name = part.trim().normalize('NFC');
    if (!name) continue;
    if (name.length > 80 || !safeKey(name) || /[\\\x00-\x1f\x7f]/u.test(name)) throw problem(400, 'invalid name');
    names.add(name);
    if (names.size === limit) break;
  }
  if (!names.size) throw problem(400, 'names required');
  return [...names];
}

function coordinateNumber(value) {
  const scalar = Array.isArray(value) ? value[0] : value;
  if (typeof scalar !== 'number' && !(typeof scalar === 'string' && /^-?\d+$/.test(scalar))) return null;
  const number = Number(scalar);
  return Number.isSafeInteger(number) ? number : null;
}

async function atomic(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    const handle = await fs.open(tmp, 'wx');
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally { await handle.close(); }
    for (let retry = 0; ; retry++) {
      try { await fs.rename(tmp, file); break; }
      catch (error) {
        if (retry >= 10 || !['EPERM','EBUSY','EACCES'].includes(error.code)) throw error;
        await delay(Math.min(20 * (retry + 1), 150));
      }
    }
  } finally {
    await fs.rm(tmp, { force: true });
  }
}
async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8'), cleanJson); }
  catch (err) { if (err.code === 'ENOENT' || err instanceof SyntaxError) return null; throw err; }
}
function deepMerge(base, patch) {
  const merged = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (!safeKey(key)) continue;
    merged[key] = record(value) && record(merged[key]) ? deepMerge(merged[key], value) : value;
  }
  return merged;
}
async function trimSpeechCache(dir) {
  const files = (await fs.readdir(dir)).filter(name => name.endsWith('.json'));
  if (files.length <= 100) return;
  const entries = await Promise.all(files.map(async name => {
    const file = path.join(dir, name);
    const stat = await fs.stat(file).catch(() => null);
    return { file, ts: stat?.mtimeMs || 0 };
  }));
  entries.sort((a,b) => b.ts - a.ts || a.file.localeCompare(b.file));
  await Promise.all(entries.slice(100).map(({file}) => fs.rm(file, { force: true })));
}
function json(res, value, status = 200) {
  res.writeHead(status, { 'Content-Type': types['.json'], 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}
async function body(req, reviver, limit = 5 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) { req.resume(); throw problem(413, 'body exceeds ' + Math.round(limit / 1048576) + ' MB'); }
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString(), reviver);
    if (record(value)) return value;
  } catch {}
  throw problem(400, 'expected a JSON object');
}
function sendFile(res, file, contentType, head = false) {
  res.setHeader('Content-Type', contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (head) return res.end();
  const stream = createReadStream(file);
  res.on('close', () => stream.destroy());
  stream.on('error', () => res.destroy()).pipe(res);
}

export function createServer({ dataDir = path.join(root, 'data'), distDir = path.join(root, 'dist'), fetchImpl = fetch,
  bridgeFetchImpl = fetchImpl, bridgeApiKey, bridgeCaptureFn, bridgeModel, bridge } = {}) {
  bridge ||= createVisionBridgeService({ fetchImpl: bridgeFetchImpl, apiKey: bridgeApiKey, model: bridgeModel, captureFn: bridgeCaptureFn });
  dataDir = path.resolve(dataDir);
  const stateFile = path.join(dataDir, 'state.json');
  const cache = path.join(dataDir, 'cache');
  const clients = new Set();
  const fills = new Map();
  const hot = new Map();
  const maxEntries = 128;
  const watchers = new Map();
  const prefetchQueue = new Set();
  const runningGuides = new Set();
  let clearing;
  let closing = false;

  function writeEvent(client, message) {
    const disconnect = () => { clients.delete(client); client.destroy(); };
    try { client.write(message, error => { if (error) disconnect(); }); }
    catch { disconnect(); }
  }
  const started = Date.now();
  let lastHotkeyHeartbeat = null;
  let stateQueue = Promise.resolve();

  async function stateTransaction(method, input) {
    let old = await readJson(stateFile);
    const backup = path.join(dataDir, 'state.bak.json');
    if (!record(old)) {
      old = await readJson(backup);
      if (!record(old)) old = defaultState();
      delete old.caches;
      await atomic(stateFile, JSON.stringify(old));
    }
    delete old.caches;
    if (method === 'GET') return old;
    const { caches, forceReplace, progressRemovals, ...incoming } = input;
    const stale = Number(incoming.updatedAt || 0) < Number(old.updatedAt || 0);
    let next = incoming;
    if (method === 'PATCH') next = deepMerge(old, incoming);
    else if (forceReplace !== true) {
      next = stale ? { ...old } : { ...incoming };
      if (record(incoming.progress) || Object.keys(old.progress || {}).length) {
        const previous = structuredClone(old.progress || {});
        applyProgressRemovals(previous, progressRemovals);
        next.progress = record(incoming.progress) ? incoming.progress : {};
        mergeProgress(next.progress, previous);
      }
    }
    await atomic(backup, JSON.stringify(old));
    await atomic(stateFile, JSON.stringify(next));
    return next;
  }
  async function upstream(url, options) {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(15000), ...options });
    if (!response.ok) throw problem(response.status, 'upstream HTTP ' + response.status);
    return response;
  }
  function remember(file, entry) {
    hot.delete(file);
    hot.set(file, entry);
    if (hot.size > maxEntries) hot.delete(hot.keys().next().value);
  }
  function watchEdits(dir) {
    if (watchers.has(dir) || closing) return;
    // In-place disk edits can update fetchedAt. Deleting a backing file leaves a hot value usable.
    try {
      const watcher = watch(dir, { persistent: false }, (event, name) => {
        if (event === 'change' && name) hot.delete(path.join(dir, name));
      });
      watcher.on('error', () => watcher.close());
      watcher.on('close', () => { if (watchers.get(dir) === watcher) watchers.delete(dir); });
      watchers.set(dir, watcher);
    } catch { /* disk storage is optional */ }
  }
  async function loadEntries(ns, misses, ttl, force, load, allowStale) {
    const dir = path.join(cache, ns);
    const results = new Map();
    const expired = [];
    const old = await Promise.all(misses.map(({ file, prior }) => prior ?? readJson(file).catch(() => null)));
    for (const [i, { key, file }] of misses.entries()) {
      const entry = old[i];
      if (!force && entry && Date.now() - entry.fetchedAt < ttl) {
        remember(file, entry);
        watchEdits(dir);
        results.set(key, { ...entry, cached: true });
      } else {
        expired.push({ key, file, entry });
      }
    }
    if (expired.length) {
      let values;
      try { values = await load(expired.map(({ key }) => key)); }
      catch (err) {
        for (const { key, entry } of expired) {
          if (!entry || !allowStale(err)) throw err.status ? err : problem(502, 'upstream unavailable');
          results.set(key, { ...entry, cached: true, error: err.message });
        }
        return results;
      }
      await Promise.all(expired.map(async ({ key, file }, i) => {
        const entry = { value: values[i], fetchedAt: Date.now() };
        if (!entry.value?.[uncachedBytes]) {
          try {
            await atomic(file, JSON.stringify(entry));
            if (ns === 'tts') await trimSpeechCache(dir);
            watchEdits(dir);
          } catch { /* cache storage is optional */ }
          remember(file, entry);
        }
        results.set(key, { ...entry, cached: false });
      }));
    }
    return results;
  }
  async function cachedEntries(ns, keys, ttl, force, load, allowStale) {
    if (clearing) await clearing;
    const misses = [];
    const entries = keys.map((key, index) => {
      const file = path.join(cache, ns, hash(key) + '.json');
      const prior = hot.get(file);
      if (prior) {
        hot.delete(file);
        if (!force && Date.now() - prior.fetchedAt < ttl) {
          hot.set(file, prior);
          return { ...prior, cached: true };
        }
      }
      if (fills.has(file)) {
        const pending = fills.get(file);
        if (!force) return pending;
        return pending.then(entry => {
          if (!entry.cached || entry.error) return entry;
          return cached(ns, key, ttl, true, async () => (await load([key]))[0], allowStale);
        });
      }
      misses.push({ key, file, prior, index });
    });
    if (misses.length) {
      const batch = loadEntries(ns, misses, ttl, force, load, allowStale);
      for (const { key, file, index } of misses) {
        const task = batch.then(results => results.get(key)).finally(() => fills.delete(file));
        fills.set(file, task);
        entries[index] = task;
      }
    }
    return Promise.all(entries);
  }
  async function cached(ns, key, ttl, force, fill, allowStale) {
    return (await cachedEntries(ns, [key], ttl, force, async () => [await fill()], allowStale))[0];
  }
  function wikiPage(query, force) {
    const params = new URLSearchParams();
    for (const key of wikiParams) {
      if (key === 'format') params.set(key, 'json');
      else if (query.has(key)) params.set(key, query.get(key));
    }
    if (!['query','parse'].includes(params.get('action'))) throw problem(400, 'expected query or parse action');
    return cached('wiki', params.toString(), week, force, async () => {
      const data = await (await upstream('https://runescape.wiki/api.php?' + params, { headers: wikiHeaders })).json();
      if (data.error) throw problem(400, data.error.info || 'wiki rejected query');
      return data;
    }, err => !err.status || err.status === 429 || err.status >= 500);
  }
  function drainPrefetch() {
    while (!closing && runningGuides.size < 2 && prefetchQueue.size) {
      const page = prefetchQueue.values().next().value;
      prefetchQueue.delete(page);
      runningGuides.add(page);
      const params = new URLSearchParams({ action: 'parse', page, prop: 'wikitext', redirects: '1' });
      wikiPage(params, false).catch(() => {}).finally(() => {
        runningGuides.delete(page);
        drainPrefetch();
      });
    }
  }
  async function fetchCoordinates(names) {
    const fields = names.map(name => "'page_name','" + name.replaceAll("'", "\\'") + "'");
    const where = fields.length === 1 ? fields[0] : 'bucket.Or(' + fields.map(f => '{' + f + '}').join(',') + ')';
    const groups = new Map(names.map(name => [name.toLowerCase(), []]));
    const prefix = "bucket('coordinates').select('page_name','title','x','y','plane').where(" + where + ').limit(100)';
    for (let offset = 0; ; offset += 100) {
      const query = prefix + (offset ? '.offset(' + offset + ')' : '') + '.run()';
      const params = new URLSearchParams({ action: 'bucket', format: 'json', query });
      const data = await (await upstream('https://runescape.wiki/api.php?' + params, { headers: wikiSyncHeaders })).json();
      if (!Array.isArray(data?.bucket)) throw problem(502, 'unexpected coordinates response');
      for (const row of data.bucket) {
        const group = typeof row?.page_name === 'string' && groups.get(row.page_name.toLowerCase());
        if (!group) continue;
        const x = coordinateNumber(row.x), y = coordinateNumber(row.y), plane = coordinateNumber(row.plane);
        if (x !== null && y !== null && plane !== null && plane >= 0 && plane <= 3) {
          group.push({ x, y, plane, title: typeof row.title === 'string' ? row.title : '' });
        }
      }
      if (data.bucket.length < 100) break;
    }
    return names.map(name => groups.get(name.toLowerCase()));
  }
  async function fetchPrices(names) {
    const params = new URLSearchParams({ name: names.join('|') });
    const data = await (await upstream('https://api.weirdgloop.org/exchange/history/rs/latest?' + params, { headers: wikiSyncHeaders })).json();
    if (data?.error === 'Item(s) not found in the database') return names.map(() => null);
    if (!record(data) || data.error || data.success === false) throw problem(502, 'unexpected GE response');
    const items = new Map(Object.entries(data).map(([name, value]) => [name.toLowerCase(), value]));
    return names.map(name => {
      const item = items.get(name.toLowerCase());
      if (item == null) return null;
      if (!Number.isFinite(item.price)) throw problem(502, 'invalid GE price');
      return { price: item.price, id: item.id ?? null, volume: item.volume ?? null, timestamp: item.timestamp ?? null };
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (!loopbackHost.test(req.headers.host || '')) throw problem(403, 'loopback host required');
      let route;
      try { route = decodeURIComponent(req.url.split('?')[0]); }
      catch { throw problem(400, 'invalid path'); }
      if ((route !== '/' && route.slice(1).split('/').some(part => !part)) || !route.startsWith('/') || /[\\:\x00]/.test(route) || route.split('/').some(part => part.startsWith('.'))) {
        throw problem(403, 'forbidden path');
      }
      const query = new URL(req.url, 'http://127.0.0.1').searchParams;
      const method = req.method;
      const force = query.get('force') === '1';
      if (!route.startsWith('/api/')) {
        if (!['GET','HEAD'].includes(method)) throw problem(405, 'method not allowed');
        const name = route.slice(1) || 'index.html';
        const dirs = [distDir];
        if (/^(?:libs\/|appconfig(?:-tile)?\.json$|icon(?:-tile)?\.png$|tile\.html$)/.test(name)) dirs.push(root);
        for (const dir of dirs) {
          try {
            const lexical = path.relative(dir, path.resolve(dir, name));
            if (lexical.startsWith('..') || path.isAbsolute(lexical)) throw problem(403, 'forbidden path');
            const base = await fs.realpath(dir);
            const file = await fs.realpath(path.resolve(base, name));
            const rel = path.relative(base, file);
            if (rel.startsWith('..') || path.isAbsolute(rel)) throw problem(403, 'forbidden path');
            if ((await fs.stat(file)).isFile()) {
              const hashed = dir === distDir && /^assets\/(?:[^/]+\/)*[^/]+-[\w-]{8}\.[\w.]+$/.test(name);
              res.setHeader('Cache-Control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
              return sendFile(res, file, types[path.extname(file)] || 'application/octet-stream', method === 'HEAD');
            }
          } catch (err) { if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err; }
        }
        throw problem(404, 'file not found');
      }
      res.setHeader('Vary', 'Origin');
      const origin = req.headers.origin;
      if (origin !== undefined) {
        const allowed = (route.startsWith('/api/bridge/') || route.startsWith('/api/watchdog/') || route === '/api/prefetch')
          ? loopbackOrigin.test(origin)
          : origin === 'null' || (origin.startsWith('http://') && loopbackHost.test(origin.slice(7)));
        if (!allowed) throw problem(403, 'loopback origin required');
        res.setHeader('Access-Control-Allow-Origin', origin);
      }
      res.setHeader('Access-Control-Allow-Methods', 'GET,PUT,PATCH,POST,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      if (method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      if (route === '/api/health' && method === 'GET') {
        let files = [];
        try { files = await fs.readdir(cache, { recursive: true, withFileTypes: true }); } catch (err) { if (err.code !== 'ENOENT') throw err; }
        return json(res, { ok: true, pid: process.pid, version: '2.2.0', uptimeSec: Math.floor((Date.now()-started)/1000), companion: true,
          ttsAvailable: Boolean(process.env.GEMINI_API_KEY), visionAvailable: bridge.isAvailable(), watchdogPackAvailable: true, wikiSyncAvailable: true,
          coordsAvailable: true, gePricesAvailable: true, prefetchAvailable: true, apiVersion: 3,
          bridgeProtocol: 1, hotkeysConnected: lastHotkeyHeartbeat !== null && Date.now()-lastHotkeyHeartbeat < 60000,
          lastHotkeyHeartbeat, eventClients: clients.size, cacheEntries: files.filter(f => f.isFile() && f.name.endsWith('.json')).length, dataDir });
      }
      if (route === '/api/state' && ['GET','PUT','PATCH'].includes(method)) {
        const input = method === 'GET' ? null : await body(req, cleanJson);
        const task = stateQueue.then(() => stateTransaction(method, input));
        stateQueue = task.catch(() => {});
        return json(res, await task);
      }
      if (route === '/api/wiki' && method === 'GET') {
        const result = await wikiPage(query, force);
        res.setHeader('X-Cache', result.error ? 'stale' : result.cached ? 'hit' : 'miss');
        return json(res, result.value);
      }
      if ((route === '/api/coords' || route === '/api/ge-prices') && method === 'GET') {
        const coords = route === '/api/coords';
        const names = lookupNames(query.get('names'), coords ? /[,|]/ : '|', coords ? 30 : 50);
        const field = coords ? 'coords' : 'prices';
        try {
          const entries = await cachedEntries(coords ? 'coords' : 'ge', names, coords ? week : 3600000,
            force, coords ? fetchCoordinates : fetchPrices, () => false);
          const values = Object.fromEntries(names.map((name, i) => [name, entries[i].value]));
          const cachedCount = entries.filter(entry => entry.cached).length;
          return json(res, { ok: true, [field]: values, ...(coords && { cachedCount, fetchedCount: names.length - cachedCount }) });
        } catch (err) { return json(res, { ok: false, [field]: {}, error: err.message }, 502); }
      }
      if (route === '/api/prefetch' && method === 'POST') {
        const { titles } = await body(req, cleanJson, 16 * 1024);
        if (!Array.isArray(titles)) throw problem(400, 'titles must be an array');
        const unique = new Set();
        for (const raw of titles) {
          if (typeof raw !== 'string') throw problem(400, 'invalid quest guide title');
          const page = raw.trim();
          if (!page.endsWith('/Quick guide') || page.length <= 12 || page.length > 255 || /[\\\x00-\x1f]/.test(page)) {
            throw problem(400, 'invalid quest guide title');
          }
          unique.add(page);
          if (unique.size === 5) break;
        }
        let queued = 0;
        for (const page of unique) {
          if (prefetchQueue.has(page) || runningGuides.has(page) || prefetchQueue.size >= maxEntries) continue;
          prefetchQueue.add(page);
          queued++;
        }
        drainPrefetch();
        return json(res, { ok: true, queued });
      }
      if (route === '/api/runemetrics' && method === 'GET') {
        const rsn = (query.get('rsn') || '').trim();
        if (!rsn || rsn.length > 32) throw problem(400, 'invalid rsn');
        try {
          const result = await cached('runemetrics', rsn.toLowerCase(), 900000, force, async () => {
            const name = encodeURIComponent(rsn);
            const [questsRaw, profileRaw] = await Promise.all(['quests?user=', 'profile/profile?activities=0&user='].map(async suffix =>
              (await upstream('https://apps.runescape.com/runemetrics/' + suffix + name)).json()));
            if (questsRaw.error || profileRaw.error) throw problem(502, String(questsRaw.error || profileRaw.error));
            return { questsRaw, profileRaw };
          }, () => true);
          const { value, ...metadata } = result;
          return json(res, { ok: true, rsn, ...value, ...metadata });
        } catch (err) { return json(res, { ok: false, rsn, cached: false, questsRaw: null, profileRaw: null, fetchedAt: null, error: err.message }, 502); }
      }
      if (route === '/api/wiki-image' && method === 'GET') {
        const name = query.get('file') || '';
        if (!name || /[\\/\x00-\x1f]/.test(name) || name.includes('..') || name.length > 255) throw problem(400, 'invalid filename');
        const result = await cached('images', name, week, force, async () => {
          const r = await upstream('https://runescape.wiki/w/Special:FilePath/' + encodeURIComponent(name), { headers: wikiHeaders });
          const type = (r.headers.get('content-type') || '').split(';')[0];
          if (!/^image\/(?:png|gif|jpeg|webp|avif|svg\+xml)$/i.test(type)) throw problem(502, 'expected an image');
          const bytes = Buffer.from(await r.arrayBuffer());
          const blob = hash(bytes) + '.bin';
          try { await atomic(path.join(cache, 'images', blob), bytes); }
          catch { return { type, [uncachedBytes]: bytes }; }
          return { type, blob };
        }, () => true);
        res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
        res.setHeader('Cache-Control', 'public,max-age=604800');
        if (result.value[uncachedBytes]) {
          res.setHeader('Content-Type', result.value.type);
          res.setHeader('X-Content-Type-Options', 'nosniff');
          return res.end(result.value[uncachedBytes]);
        }
        return sendFile(res, path.join(cache,'images',result.value.blob), result.value.type);
      }
      if (route === '/api/tts' && method === 'POST') {
        const { text, voice = 'Kore' } = await body(req);
        if (typeof text !== 'string' || !text.trim() || text.length > 12000 || typeof voice !== 'string') throw problem(400, 'invalid speech request');
        if (process.env.GEMINI_API_KEY) {
          try {
            const model = process.env.GEMINI_TTS_MODEL || 'gemini-2.5-flash-preview-tts';
            const audio = await cached('tts', JSON.stringify([model,voice,text]), Infinity, false, async () => {
              const response = await upstream('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
                method: 'POST', headers: { 'x-goog-api-key': process.env.GEMINI_API_KEY, 'Content-Type': 'application/json' },
                body: JSON.stringify({ contents: [{ parts: [{ text }] }], generationConfig: {
                  responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } }
                } })
              });
              const payload = await response.json();
              const part = payload.candidates?.[0]?.content?.parts?.find(p => p.inlineData?.data)?.inlineData;
              if (!part) throw Error('no audio returned');
              return { audioBase64: part.data, mimeType: part.mimeType };
            }, () => false);
            return json(res, { ok: true, mode: 'audio', ...audio.value });
          } catch { /* system voice remains available when cloud speech fails */ }
        }
        return json(res, { ok: true, mode: 'browser_speech' });
      }
      if (route === '/api/events' && method === 'GET') {
        if (closing) throw problem(503, 'companion shutting down');
        const cleanup = () => {
          clearInterval(heartbeat);
          clients.delete(res);
        };
        const heartbeat = setInterval(() => writeEvent(res, ': ping\n\n'), 25000);
        heartbeat.unref();
        req.once('close', cleanup);
        res.once('close', cleanup);
        res.once('error', () => { cleanup(); res.destroy(); });
        clients.add(res);
        res.writeHead(200, { 'Content-Type':'text/event-stream', 'Cache-Control':'no-store', Connection:'keep-alive' });
        writeEvent(res, ': connected\n\n');
        return;
      }
      if (route === '/api/hotkey' && method === 'POST') {
        const { action, source } = await body(req);
        if (!actions.has(action)) throw problem(400, 'unknown hotkey action');
        const ts = Date.now();
        if (source === 'hotkeys-ps1') lastHotkeyHeartbeat = ts;
        if (action !== 'heartbeat') {
          for (const client of clients) writeEvent(client, 'event: hotkey\ndata: ' + JSON.stringify({ action, ts }) + '\n\n');
        }
        return json(res, { ok: true });
      }
      if (route === '/api/bridge/observe' && method === 'POST') {
        return json(res, await bridge.observe(await body(req, cleanJson, 3 * 1024 * 1024)));
      }
      if (route === '/api/bridge/status' && method === 'GET') return json(res, { ok: true, ...bridge.getStatus() });
      if (route === '/api/bridge/reset' && method === 'POST') {
        const input = await body(req, cleanJson, 64 * 1024).catch(err => { if (err.status === 400) return {}; throw err; });
        return json(res, bridge.reset(input.questName));
      }
      if (route === '/api/bridge/frame' && method === 'GET') return json(res, await bridge.captureFrame());
      if (route === '/api/watchdog/pack' && method === 'POST') {
        const input = await body(req, cleanJson, 512 * 1024);
        const rawEnvelope = record(input?.envelope) ? input.envelope : input;
        if (!record(rawEnvelope) || !Array.isArray(rawEnvelope.entries)) throw problem(400, 'invalid watchdog envelope');
        const WATCHDOG_MAX_BYTES = 9999;
        const MAX_ALERTS = 80;
        const countAlerts = entries => {
          let total = 0;
          for (const e of entries) {
            if (!record(e)) continue;
            if (e.kind === 'alert') total++;
            else if (e.kind === 'group' && Array.isArray(e.children)) total += countAlerts(e.children);
          }
          return total;
        };
        const initialCount = countAlerts(rawEnvelope.entries);
        if (initialCount > MAX_ALERTS) throw problem(400, 'watchdog pack exceeds 80-alert ceiling');
        const encodeWd1 = env => {
          const jsonText = JSON.stringify(env);
          const rawBuf = Buffer.from(jsonText, 'utf8');
          const deflated = deflateRawSync(rawBuf, { level: 9 });
          const token = 'WD1' + deflated.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
          return { token, rawBytes: rawBuf.length, bytes: Buffer.byteLength(token, 'utf8') };
        };
        let envelope = {
          schemaVersion: Number(rawEnvelope.schemaVersion) || 1,
          pluginVersion: String(rawEnvelope.pluginVersion || '1.0.0'),
          entries: rawEnvelope.entries,
        };
        let encoded = encodeWd1(envelope);
        let trimmed = 0;
        let emittedCount = initialCount;
        // Binary search trim (<= 7 deflate passes) preserving any completion alert at the end.
        if (encoded.bytes > WATCHDOG_MAX_BYTES && envelope.entries.length === 1 && Array.isArray(envelope.entries[0]?.children)) {
          const allChildren = envelope.entries[0].children;
          const pinned = allChildren.filter(c => record(c) && /^Complete:/i.test(String(c.name || '')));
          const trimmable = allChildren.filter(c => !(record(c) && /^Complete:/i.test(String(c.name || ''))));
          const buildWith = k => ({ ...envelope, entries: [{ ...envelope.entries[0], children: [...trimmable.slice(0, k), ...pinned] }] });
          let lo = 0, hi = trimmable.length, bestEnv = null, bestEnc = null;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            const candEnv = buildWith(mid);
            const candEnc = encodeWd1(candEnv);
            if (candEnc.bytes <= WATCHDOG_MAX_BYTES) {
              bestEnv = candEnv; bestEnc = candEnc;
              lo = mid + 1;
            } else {
              hi = mid - 1;
            }
          }
          if (bestEnv && bestEnc) {
            envelope = bestEnv;
            encoded = bestEnc;
            emittedCount = countAlerts(envelope.entries);
            trimmed = Math.max(0, initialCount - emittedCount);
          }
        }
        if (encoded.bytes > WATCHDOG_MAX_BYTES) throw problem(413, 'watchdog pack exceeds 9999-byte paste limit');
        return json(res, { ok: true, format: 'wd1', maxBytes: WATCHDOG_MAX_BYTES, emittedCount, trimmed, ...encoded });
      }
      if (route === '/api/wikisync' && method === 'GET') {
        const rsn = (query.get('rsn') || '').trim();
        if (!rsn || rsn.length > 32) throw problem(400, 'invalid rsn');
        try {
          const result = await cached('wikisync', rsn.toLowerCase(), 20000, force, async () => {
            const url = 'https://sync.runescape.wiki/runescape/player/' + encodeURIComponent(rsn) + '/STANDARD';
            const data = await (await upstream(url, { headers: wikiSyncHeaders })).json();
            if (!record(data) || !record(data.quests)) throw problem(502, 'unexpected wikisync payload');
            const inProgress = [];
            const completed = [];
            for (const [name, state] of Object.entries(data.quests)) {
              if (state === 1) inProgress.push(name);
              else if (state === 2) completed.push(name);
            }
            return {
              username: data.username || rsn,
              timestamp: data.timestamp || null,
              quests: data.quests,
              inProgress: inProgress.sort(),
              completed: completed.sort(),
              levels: record(data.levels) ? data.levels : {},
            };
          }, () => true);
          const { value, ...metadata } = result;
          return json(res, { ok: true, rsn, ...value, ...metadata });
        } catch (err) {
          return json(res, { ok: false, rsn, cached: false, quests: null, inProgress: [], completed: [], levels: {}, error: err.message }, 502);
        }
      }
      if (route === '/api/quest-reqs' && method === 'GET') {
        try {
          const result = await cached('wiki', 'quest-reqs-v1', week, force, async () => {
            const reqUrl = 'https://runescape.wiki/api.php?action=query&titles=Module:Questreq/data&prop=revisions&rvprop=content&rvslots=main&format=json';
            const bucketUrl = 'https://runescape.wiki/api.php?action=bucket&format=json&query=' +
              encodeURIComponent("bucket('quest').select('page_name','requirement_skill_level').limit(500).run()");
            const [reqJson, bucketJson] = await Promise.all([
              (await upstream(reqUrl, { headers: wikiHeaders })).json(),
              (await upstream(bucketUrl, { headers: wikiHeaders })).json(),
            ]);
            const pages = reqJson?.query?.pages || {};
            const page = Object.values(pages)[0];
            const luaText = page?.revisions?.[0]?.slots?.main?.['*'] || '';
            const reqMap = parseQuestReqModule(luaText);
            const rows = Array.isArray(bucketJson?.bucket) ? bucketJson.bucket : [];
            return mergeQuestRequirements(reqMap, rows);
          }, () => true);
          return json(res, { ok: true, reqs: result.value, cached: result.cached, fetchedAt: result.fetchedAt });
        } catch (err) {
          return json(res, { ok: false, reqs: null, error: err.message }, 502);
        }
      }
      if (route === '/api/cache/clear' && method === 'POST') {
        if (!clearing) {
          prefetchQueue.clear();
          clearing = Promise.allSettled(fills.values()).then(async () => {
            for (const watcher of watchers.values()) watcher.close();
            watchers.clear();
            hot.clear();
            await fs.rm(cache, { recursive: true, force: true });
          }).finally(() => { clearing = undefined; });
        }
        await clearing;
        return json(res, { ok: true });
      }
      throw problem(404, 'unknown endpoint');
    } catch (err) {
      if (!res.headersSent) json(res, { ok: false, error: err.status ? err.message : 'companion request failed' }, err.status || 500);
      else res.destroy();
    }
  });
  const close = server.close;
  server.close = function(callback) {
    closing = true;
    prefetchQueue.clear();
    for (const watcher of watchers.values()) watcher.close();
    for (const client of clients) client.destroy();
    return close.call(this, callback);
  };
  server.on('listening', () => { closing = false; });
  return server;
}

function isEntryPoint() {
  try { return realpathSync(process.argv[1]) === realpathSync(moduleFile); }
  catch { return false; }
}

if (isEntryPoint()) {
  const port = Number(process.env.PORT || 4190);
  const server = createServer();
  server.on('error', error => {
    console.error(error.code === 'EADDRINUSE' ? 'companion port ' + port + ' is already in use' : error.message);
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () => console.log('quest companion listening on http://127.0.0.1:' + port));
}
