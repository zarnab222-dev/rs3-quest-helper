// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from '../server/index.mjs';
import { createApiClient } from '../src/api.js';

vi.mock('node:fs/promises', async importOriginal => {
  const original = await importOriginal();
  return { ...original, readFile: vi.fn(original.readFile) };
});

let server, base, dir, upstream;
const get = route => fetch(base + route);
const lookup = (route, names) => get('/api/' + route + '?' + new URLSearchParams({ names }));
const post = (route, data, headers) => fetch(base + '/api/' + route, {
  method: 'POST', headers, body: JSON.stringify(data),
});
const queryFor = i => new URL(upstream.mock.calls[i][0]).searchParams.get('query');
const row = (name, extra = {}) => ({ page_name: name, title: name, x: [3185], y: ['2983'], plane: 0, ...extra });
const point = title => ({ title, x: 3185, y: 2983, plane: 0 });
const guideRoute = page => '/api/wiki?' + new URLSearchParams({ page, action: 'parse', prop: 'wikitext', redirects: '1' });

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(tmpdir(), 'rs3-v3-test-'));
  upstream = vi.fn(async () => { throw Error('unexpected upstream request'); });
  server = createServer({ dataDir: dir, distDir: path.join(dir, 'dist'), fetchImpl: upstream });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});
afterEach(async () => {
  vi.useRealTimers();
  await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  await fs.rm(dir, { recursive: true, force: true });
});

it('serves a hot wiki entry after disk deletion without readFile and invalidates force and clear', async () => {
  const route = guideRoute('Example/Quick guide');
  let version = 0;
  upstream.mockImplementation(() => Response.json({ version: ++version }));
  expect(await (await get(route)).json()).toEqual({ version: 1 });
  const folder = path.join(dir, 'cache', 'wiki');
  const [file] = await fs.readdir(folder);
  await fs.unlink(path.join(folder, file));
  fs.readFile.mockClear();
  const hit = await get(route);
  expect(hit.headers.get('x-cache')).toBe('hit');
  expect(await hit.json()).toEqual({ version: 1 });
  expect(upstream).toHaveBeenCalledTimes(1);
  expect(fs.readFile).not.toHaveBeenCalled();
  expect(await (await get(route + '&force=1')).json()).toEqual({ version: 2 });
  expect((await post('cache/clear', {})).status).toBe(200);
  expect(await (await get(route)).json()).toEqual({ version: 3 });
});

it('evicts the least recently used entry at 128 and recovers it from disk', async () => {
  upstream.mockImplementation(() => Response.json({}));
  const names = Array.from({ length: 129 }, (_, i) => 'Item ' + i);
  const prices = names => lookup('ge-prices', names.join('|'));
  for (let i = 0; i < 128; i += 32) expect((await prices(names.slice(i, i + 32))).status).toBe(200);
  expect((await prices(names.slice(0, 31))).status).toBe(200);
  expect((await prices([names[128]])).status).toBe(200);
  fs.readFile.mockClear();
  await prices([names[0]]);
  expect(fs.readFile).not.toHaveBeenCalled();
  await prices([names[31]]);
  expect(fs.readFile).toHaveBeenCalledTimes(1);
  expect(upstream).toHaveBeenCalledTimes(5);
});

it('resolves single and batched coordinates, normalizes valid rows, and queries only misses', async () => {
  upstream.mockResolvedValueOnce(Response.json({ bucket: [
    row('Eblis'), row('Eblis', { x: [] }), row('Eblis', { plane: 4 }), row('Eblis', { y: 4.5 }),
  ] })).mockResolvedValueOnce(Response.json({ bucket: [row('Ruantun'), row('Asgarnia Smith')] }));
  expect(await (await lookup('coords', ' Eblis, Eblis ')).json()).toEqual({
    ok: true, coords: { Eblis: [point('Eblis')] }, cachedCount: 0, fetchedCount: 1,
  });
  expect(queryFor(0)).toBe("bucket('coordinates').select('page_name','title','x','y','plane').where('page_name','Eblis').limit(100).run()");
  const batch = await (await lookup('coords', 'Eblis|Ruantun,Asgarnia Smith')).json();
  expect(batch).toEqual({ ok: true, coords: { Eblis: [point('Eblis')], Ruantun: [point('Ruantun')], 'Asgarnia Smith': [point('Asgarnia Smith')] },
    cachedCount: 1, fetchedCount: 2 });
  expect(queryFor(1)).toContain("where(bucket.Or({'page_name','Ruantun'},{'page_name','Asgarnia Smith'}))");
  expect(queryFor(1)).not.toContain('Eblis');
  expect(await (await lookup('coords', 'Asgarnia Smith|Eblis')).json()).toMatchObject({ cachedCount: 2, fetchedCount: 0 });
  expect(upstream).toHaveBeenCalledTimes(2);
});

it('escapes Lua apostrophes, rejects unsafe or empty names and bounds lookups', async () => {
  upstream.mockImplementation(() => Response.json({ bucket: [] }));
  expect((await lookup('coords', "Death's office")).status).toBe(200);
  expect(queryFor(0)).toContain("where('page_name','Death\\'s office')");
  for (const invalid of ['', '| , ', 'a'.repeat(81), "a\\'b", 'A\0B', '__proto__']) {
    expect((await lookup('coords', invalid)).status).toBe(400);
  }
  const names = Array.from({ length: 31 }, (_, i) => 'NPC' + i);
  expect((await (await lookup('coords', names.join(','))).json()).fetchedCount).toBe(30);
  expect(queryFor(1)).not.toContain("'NPC30'");
  expect(upstream).toHaveBeenCalledTimes(2);
});

it('returns JSON 502 on coordinate errors without caching an upstream failure', async () => {
  upstream.mockResolvedValueOnce(Response.json({ error: { code: 'invalid-bucket' } }))
    .mockResolvedValueOnce(Response.json({ bucket: [] }));
  const failed = await lookup('coords', 'Eblis');
  expect(failed.status).toBe(502);
  expect(await failed.json()).toMatchObject({ ok: false, coords: {} });
  expect(await (await lookup('coords', 'Eblis')).json()).toMatchObject({ ok: true, coords: { Eblis: [] } });
});

it('expires per-page coordinates after seven days and matches the canonical wiki case', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  upstream.mockImplementation(() => Response.json({ bucket: [row('Eblis')] }));
  const read = async () => (await lookup('coords', 'eblis')).json();
  expect(await read()).toMatchObject({ coords: { eblis: [point('Eblis')] }, fetchedCount: 1 });
  vi.setSystemTime(Date.now() + 7 * 86400000 - 1);
  expect(await read()).toMatchObject({ cachedCount: 1 });
  vi.setSystemTime(Date.now() + 1);
  expect(await read()).toMatchObject({ fetchedCount: 1 });
  expect(upstream).toHaveBeenCalledTimes(2);
});

it('batches GE prices, caches untradeable items and refreshes after one hour', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const item = { price: 500, id: '2355', volume: 12, timestamp: '2026-01-12T04:00:00Z' };
  upstream.mockResolvedValueOnce(Response.json({ 'Silver bar': item }))
    .mockResolvedValueOnce(Response.json({ success: false, error: 'Item(s) not found in the database' }))
    .mockResolvedValueOnce(Response.json({ 'Silver bar': { ...item, price: 550 } }));
  expect(await (await lookup('ge-prices', 'Silver bar|Quest item')).json()).toEqual({
    ok: true, prices: { 'Silver bar': item, 'Quest item': null },
  });
  const [url, opts] = upstream.mock.calls[0];
  expect(new URL(url).origin + new URL(url).pathname).toBe('https://api.weirdgloop.org/exchange/history/rs/latest');
  expect(new URL(url).searchParams.get('name')).toBe('Silver bar|Quest item');
  expect(opts.headers).toMatchObject({ 'User-Agent': 'RS3QuestHelperBespoke/3.0', Accept: 'application/json' });
  expect(await (await lookup('ge-prices', 'Quest item|Another')).json()).toMatchObject({ prices: { 'Quest item': null, Another: null } });
  expect(new URL(upstream.mock.calls[1][0]).searchParams.get('name')).toBe('Another');
  vi.setSystemTime(Date.now() + 3599999);
  expect(await (await lookup('ge-prices', 'Silver bar')).json()).toMatchObject({ prices: { 'Silver bar': item } });
  vi.setSystemTime(Date.now() + 2);
  expect(await (await lookup('ge-prices', 'Silver bar')).json()).toMatchObject({ prices: { 'Silver bar': { price: 550 } } });
});

it('gives clients empty maps offline and on HTTP errors, and honors force', async () => {
  const api = createApiClient(base);
  const coords = { ok: false, coords: {} }, prices = { ok: false, prices: {} };
  expect(await api.resolveCoords(['Eblis'])).toEqual(coords);
  expect(await api.fetchGePrices(['Shark'])).toEqual(prices);
  expect(api.prefetchGuides(['Example/Quick guide'])).toBeUndefined();
  expect(await api.checkHealth()).toMatchObject({ apiVersion: 3, coordsAvailable: true, gePricesAvailable: true, prefetchAvailable: true });
  upstream.mockResolvedValueOnce(Response.json({ bucket: [] }));
  expect(await api.resolveCoords(['Eblis'])).toMatchObject({ ok: true });
  expect(await api.resolveCoords(['Eblis'], { force: true })).toEqual(coords);
  upstream.mockResolvedValueOnce(new Response(null, { status: 429 }));
  const failed = await lookup('ge-prices', 'Shark');
  expect(failed.status).toBe(502);
  expect(await failed.json()).toMatchObject(prices);
  expect(await api.fetchGePrices(['Shark'])).toEqual(prices);
  expect((await lookup('ge-prices', '')).status).toBe(400);
});

it('returns while prefetch is blocked, limits concurrent work to two, and warms the foreground keys', async () => {
  const titles = Array.from({ length: 6 }, (_, i) => 'Quest ' + i + '/Quick guide');
  const blocked = [];
  upstream.mockImplementation(url => new Promise(resolve => {
    blocked.push(() => resolve(Response.json({ parse: { wikitext: new URL(url).searchParams.get('page') } })));
  }));
  expect((await post('prefetch', { titles }, { Origin: 'null' })).status).toBe(403);
  expect((await post('prefetch', { titles: ['Not a guide'] })).status).toBe(400);
  expect(upstream).not.toHaveBeenCalled();
  expect(await (await post('prefetch', { titles }, { Origin: base })).json()).toEqual({ ok: true, queued: 5 });
  await vi.waitFor(() => expect(blocked).toHaveLength(2));
  expect(await (await post('prefetch', { titles })).json()).toEqual({ ok: true, queued: 0 });
  blocked.splice(0).forEach(release => release());
  await vi.waitFor(() => expect(blocked).toHaveLength(2));
  blocked.splice(0).forEach(release => release());
  await vi.waitFor(() => expect(blocked).toHaveLength(1));
  blocked.pop()();
  await vi.waitFor(async () => expect((await get(guideRoute(titles[4]))).headers.get('x-cache')).toBe('hit'));
  for (const page of titles.slice(0, 5)) {
    const r = await get(guideRoute(page));
    expect(r.headers.get('x-cache')).toBe('hit');
    expect(await r.json()).toEqual({ parse: { wikitext: page } });
  }
  expect(upstream).toHaveBeenCalledTimes(5);
});

it('shares a pending client prefetch with a foreground guide read and clears both cache layers', async () => {
  const api = createApiClient(base);
  await api.checkHealth();
  const page = 'Quest/Subquest/Quick guide';
  let release;
  upstream.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(Response.json({ parse: { wikitext: 'old' } })); }));
  expect(api.prefetchGuides([page])).toBeUndefined();
  await vi.waitFor(() => expect(release).toBeTypeOf('function'));
  const guideStarted = new Promise(resolve => server.once('request', resolve));
  const foreground = api.fetchGuideRaw(page);
  await guideStarted;
  const clearStarted = new Promise(resolve => server.once('request', resolve));
  const cleared = post('cache/clear', {});
  await clearStarted;
  release();
  expect(await foreground).toBe('old');
  expect((await cleared).status).toBe(200);
  upstream.mockResolvedValueOnce(Response.json({ parse: { wikitext: 'new' } }));
  expect(await api.fetchGuideRaw(page)).toBe('new');
  expect(upstream).toHaveBeenCalledTimes(2);
});

it('marks hashed assets immutable and revalidates entry points', async () => {
  const dist = path.join(dir, 'dist');
  await fs.mkdir(path.join(dist, 'assets'), { recursive: true });
  for (const name of ['index.html', 'appconfig.json', 'assets/plain.js', 'assets/app-bootstrap.js', 'assets/app-D8sk3_1z.js']) {
    await fs.writeFile(path.join(dist, name), '');
    const r = await get('/' + name);
    expect(r.headers.get('cache-control')).toBe(name.includes('D8sk3_1z') ? 'public, max-age=31536000, immutable' : 'no-cache');
  }
});
