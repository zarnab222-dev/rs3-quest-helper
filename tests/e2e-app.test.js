// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from '../server/index.mjs';
import corpus from './fixtures/quests-corpus.json';

const html = await fs.readFile('index.html', 'utf8');
const taskScript = await fs.readFile('test-tasks-fixture.js', 'utf8');
const realFetch = globalThis.fetch;
const dragon = 'Dragon Slayer', waterfall = 'Waterfall Quest', recipe = 'Recipe for Disaster';
const pinned = 'Rune Memories';
const title = name => name + '/Quick guide';
const rsn = 'Test Miner';
const statuses = [
  [recipe, 'COMPLETED', true], [dragon, 'STARTED', true],
  [waterfall, 'NOT_STARTED', true], [pinned, 'NOT_STARTED', false],
];
const members = corpus.map(({title}) => ({title}));
let dom, app, server, dataDir, baseUrl, taskHtml, requests, unexpected;
const one = selector => document.querySelector(selector);
const all = selector => [...document.querySelectorAll(selector)];
const byText = (selector, value) => all(selector).find(el => el.textContent === value);
const row = name => byText('.q-name', name)?.closest('.q-row');
const wait = assertion => vi.waitFor(assertion, { timeout: 3000, interval: 15 });
const disk = async () => JSON.parse(await fs.readFile(path.join(dataDir, 'state.json'), 'utf8'));

function fixtureFetch(input) {
  const url = new URL(input);
  const page = url.searchParams.get('page');
  const prop = url.searchParams.get('prop');
  const guide = corpus.find(q => q.title === page);
  let content;
  if (url.origin === 'https://apps.runescape.com' && url.searchParams.get('user') === rsn) {
    if (url.pathname.endsWith('/quests')) return Response.json({
      quests: statuses.map(([title, status, userEligible]) => ({ title, status, userEligible })),
    });
    if (url.pathname.endsWith('/profile')) return Response.json({ skillvalues: [{ id: 12, level: 10 }, { id: 14, level: 9 }] });
  }
  if (url.origin === 'https://runescape.wiki' && url.pathname === '/api.php') {
    if (url.searchParams.get('list') === 'categorymembers') return Response.json({ query: { categorymembers: members } });
    if (guide && prop === 'wikitext') content = guide.wikitext;
    // Full articles are optional enrichment and aren't included in the quick-guide corpus.
    if (corpus.some(q => q.quest === page) && prop === 'wikitext') content = '';
    if (page === 'Quests/Strategy') content = [waterfall, dragon].map(n => `<tr data-rowid="${n}"></tr>`).join('');
    if (page === 'List of quests by timeline') content = '<table class="wikitable"><tr><td><a title="Dragon Slayer"></a></td></tr></table>';
    if (page === 'Ardougne achievements') content = ''; // The tasks tab preloads its first area.
    if (page === 'Lumbridge achievements') content = taskHtml;
    if (content !== undefined) return Response.json({ parse: { [prop]: { '*': content } } });
  }
  if (url.hostname === 'sync.runescape.wiki') {
    return Response.json({ username: 'Test Miner', timestamp: '2026-12-05T19:00:00Z', quests: {}, levels: {} });
  }
  if (url.hostname === 'runescape.wiki' && url.searchParams.get('action') === 'bucket') {
    return Response.json({ bucket: [] });
  }
  unexpected.push(url.href);
  throw Error('unexpected upstream request: ' + url.href);
}

function mount() {
  dom = new JSDOM(html, { url: baseUrl, runScripts: 'outside-only' });
  for (const key of ['window', 'document', 'localStorage', 'DOMParser', 'navigator']) {
    vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key]);
  }
  dom.window.eval(taskScript);
  taskHtml = dom.window.TASK_FIXTURE_HTML;
}
async function boot() {
  const { bootApp } = await import('../src/main.js');
  app = await bootApp({ baseUrl });
  await wait(() => expect(app.store.getCache('orders', 'timeline', Infinity)).toBeTruthy());
  await wait(() => expect(app.store.getCache('orders', 'optimal', Infinity)).toBeTruthy());
}
beforeEach(async () => {
  unexpected = [];
  requests = [];
  vi.stubEnv('GEMINI_API_KEY', '');
  vi.stubGlobal('__RS3QH_NO_AUTOBOOT__', true);
  dataDir = await fs.mkdtemp(path.resolve('.e2e-app-'));
  server = createServer({ port: 0, dataDir, fetchImpl: fixtureFetch });
  server.on('request', req => requests.push(new URL(req.url, baseUrl)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = 'http://127.0.0.1:' + server.address().port;
  vi.stubGlobal('fetch', (input, init) => {
    if (new URL(input).origin !== baseUrl) {
      unexpected.push(String(input));
      throw Error('non-loopback browser request: ' + input);
    }
    return realFetch(input, init);
  });
  mount();
});
afterEach(async () => {
  try {
    try { app?.destroy(); } finally { await app?.store.flush(); }
  } finally {
    app = null;
    dom?.window.close();
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    if (path.dirname(dataDir) === process.cwd() && path.basename(dataDir).startsWith('.e2e-app-')) {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    delete globalThis.__rs3qh;
  }
  expect(unexpected).toEqual([]);
});
function input(selector, value) {
  const el = one(selector);
  el.value = value;
  el.dispatchEvent(new window.Event('input', { bubbles: true }));
}
async function sync() {
  input('.rsn-input', rsn);
  one('.rsn-row button').click();
  await wait(() => expect(one('.sync-btn').dataset.state).toBe('ok'));
}
async function ready(name) {
  await wait(() => {
    expect(app.getGuide()?.title).toBe(title(name));
    expect(app.getGuide()?.details).toBeTruthy();
    expect(app.store.getCache('fullimg', name, Infinity)).toBeTruthy();
    expect(app.getFlatSteps().length).toBeGreaterThan(0);
  });
}
async function open(name) {
  row(name).querySelector('.q-open').click();
  await ready(name);
}
const pin = name => row(name).querySelector('.star').click();

it('boots against the companion, renders the corpus index and caches the index response on disk', async () => {
  await boot();
  expect(one('#companion-bar').dataset.state).toBe('connected');
  expect(requests.some(r => r.pathname === '/api/health')).toBe(true);
  expect(requests.some(r => r.pathname === '/api/wiki' && r.searchParams.get('list') === 'categorymembers')).toBe(true);
  expect(all('.q-name').map(el => el.textContent)).toEqual(expect.arrayContaining(corpus.map(q => q.quest)));
  const cache = path.join(dataDir, 'cache', 'wiki');
  const entries = await Promise.all((await fs.readdir(cache)).map(async n => JSON.parse(await fs.readFile(path.join(cache,n),'utf8'))));
  expect(entries.find(e => e.value.query)?.value.query.categorymembers).toEqual(members);
});

it('syncs an RSN over loopback and applies quest badges, eligibility and optimal order', async () => {
  await boot();
  await sync();
  expect(requests.some(r => r.pathname === '/api/runemetrics' && r.searchParams.get('rsn') === rsn)).toBe(true);
  for (const [name, status] of [[recipe,'done'],[dragon,'started'],[waterfall,'ready'],[pinned,'locked']]) {
    expect(row(name).dataset.status).toBe(status);
    expect(row(name).querySelector('.badge')).toBeTruthy();
  }
  byText('.chip-label', 'can do now').click();
  const sort = one('.sort-select');
  const names = () => all('.q-name').map(el => el.textContent).filter(n => corpus.some(q => q.quest === n));
  for (const [value, expected] of [['az',[dragon,waterfall]],['optimal',[waterfall,dragon]]]) {
    sort.value = value;
    sort.dispatchEvent(new window.Event('change'));
    expect(names()).toEqual(expected);
  }
});

it('pins and reorders two quests and saves the exact order to disk', async () => {
  await boot();
  pin(dragon);
  pin(waterfall);
  all('.queue-item')[1].querySelector('[title="move earlier"]').click();
  expect(all('.queue-name').map(el => el.textContent)).toEqual([waterfall, dragon]);
  await app.store.flush();
  expect((await disk()).queue).toEqual([title(waterfall),title(dragon)]);
});

it('renders the Dragon Slayer hero, chat sequence and preparation groups, and routes a pinned corpus step', async () => {
  await boot();
  await open(dragon);
  expect(one('.hero .type-label').textContent.toLowerCase()).toContain('talk');
  expect(one('.hero-text').textContent).toContain('Guildmaster');
  expect(all('.hero .chain-pill').map(p => p.textContent).join(' ')).toMatch(/Can I have a quest.*Accept/i);
  expect(one('[data-group="required"]')?.textContent).toMatch(/maze key/i);
  expect(one('[data-group="recommended"]')?.textContent).toMatch(/food and combat equipment/i);
  await app.openQuest(title(pinned));
  await ready(pinned);
  const nearest = app.getCurrentStep().navigation.nearestTeleports[0];
  expect(one('.hero .route-pill').textContent).toContain(nearest.code || nearest.name);
  expect(one('.hero .route-walk').textContent).toContain(String(nearest.tiles));
});

it('confirms tick up to here once and commits just the earlier steps together', async () => {
  await boot();
  await open(dragon);
  const steps = app.getFlatSteps();
  const bulk = vi.spyOn(app.store,'setStepsDoneBulk');
  const btn = one(`.step[data-key="${steps[4].key}"] .step-upto`);
  btn.click();
  expect(btn.textContent).toContain('4 earlier?');
  expect(bulk).not.toHaveBeenCalled();
  btn.click();
  expect(bulk).toHaveBeenCalledTimes(1);
  expect(app.getCurrentStep().key).toBe(steps[4].key);
  expect(one('.hero-count').textContent).toMatch(/^step 5 of /);
  await app.store.flush();
  const done = (await disk()).progress[title(dragon)].done;
  expect(steps.filter(s => done[s.key]).map(s => s.key)).toEqual(steps.slice(0,4).map(s => s.key));
});

// JSDOM lacks EventSource. Consume the server's real event stream through its
// XMLHttpRequest, dispatching only complete SSE frames received over loopback.
class LoopbackEventSource extends EventTarget {
  constructor(url) {
    super();
    this.xhr = new window.XMLHttpRequest();
    this.xhr.open('GET', url);
    let offset = 0;
    this.xhr.onprogress = () => {
      const stream = this.xhr.responseText;
      let end;
      while ((end = stream.indexOf('\n\n', offset)) !== -1) {
        const frame = stream.slice(offset, end);
        offset = end + 2;
        const event = /^event: (.+)$/m.exec(frame)?.[1];
        const data = /^data: (.+)$/m.exec(frame)?.[1];
        if (event && data) this.dispatchEvent(new MessageEvent(event, {data}));
      }
    };
    this.xhr.send();
  }
  close() { this.xhr.abort(); }
}

it('delivers a posted next hotkey over SSE and handles back, map pins and speech', async () => {
  vi.stubGlobal('EventSource', LoopbackEventSource);
  const speak = vi.fn();
  vi.stubGlobal('speechSynthesis', { cancel: vi.fn(), speak });
  vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(text) { this.text = text; } });
  await boot();
  await open(pinned);
  const first = app.getCurrentStep();
  await wait(async () => expect((await (await fetch(baseUrl + '/api/health')).json()).eventClients).toBe(1));
  const res = await fetch(baseUrl + '/api/hotkey', { method:'POST', body: JSON.stringify({action:'next'}) });
  expect(res.ok).toBe(true);
  await wait(() => expect(app.getCurrentStep().key).toBe(app.getFlatSteps()[1].key));
  app.handleGlobalHotkey('back');
  expect(app.getCurrentStep().key).toBe(first.key);
  app.handleGlobalHotkey('toggle_map');
  expect(one('#map-drawer').getAttribute('aria-hidden')).toBe('false');
  expect(one('.map-pin.active').textContent).toContain('(3101, 3158)');
  app.handleGlobalHotkey('speak_step');
  expect(speak.mock.lastCall[0].text).toContain(first.shortHeadline || first.text);
});

it('detects a fresh Alt1 chat line and opens the suggested Waterfall Quest', async () => {
  const read = vi.fn().mockReturnValueOnce([{ text: 'Welcome to RuneScape.' }]).mockReturnValue([{ text: "You have started the quest 'Waterfall Quest'" }]);
  vi.stubGlobal('alt1', {
    permissionPixel: true, permissionOverlay: true,
    overLaySetGroup() {}, overLayClearGroup() {}, overLayRefreshGroup() {},
  });
  vi.stubGlobal('A1lib', { captureHoldFullRs: () => ({}) });
  vi.stubGlobal('Dialog', { default: class { find() { return null; } read() { return null; } } });
  vi.stubGlobal('Chatbox', { default: class { find() { return { mainbox: {} }; } read() { return read(); } } });
  await boot();
  app.store.updatePrefs({ overlayOn: false, autoOn: false });
  await open(dragon);
  expect(app.assist.isRunning()).toBe(true);
  for (let i = 0; read.mock.calls.length < 2 && i < 16; i++) app.assist.tick();
  const toast = one('#view-guide .quest-toast[data-kind="started"]:not(.hidden)');
  expect(toast?.textContent).toContain(waterfall);
  toast.querySelector('.quest-toast-open').click();
  await ready(waterfall);
});

it('offers and opens the next queued quest after completing a guide', async () => {
  await boot();
  pin(dragon);
  pin(waterfall);
  await open(dragon);
  one('.dock-more').click();
  const complete = one('[title="mark every step complete when you finished outside the helper"]');
  complete.click();
  complete.click();
  expect(one('.complete-title')?.textContent).toBe('quest complete');
  const next = one('.complete-next');
  expect(next.textContent).toContain(waterfall);
  next.click();
  await ready(waterfall);
});

it('restores the note, RSN, progress and queue from disk into a fresh browser session', async () => {
  await boot();
  await sync();
  pin(waterfall);
  await open(dragon);
  const key = app.getCurrentStep().key;
  one('.hero-done').click();
  const note = 'Bring a spare shield.';
  one('.notes summary').click();
  input('.note-area', note);
  await wait(() => expect(app.store.getNote(title(dragon))).toBe(note));
  await app.store.flush();
  expect(await disk()).toMatchObject({ notes:{[title(dragon)]:note}, prefs:{rsn}, queue:[title(waterfall)], progress:{[title(dragon)]:{done:{[key]:true}}} });
  app.destroy();
  localStorage.clear();
  dom.window.close();
  mount();
  expect(localStorage.length).toBe(0);
  await boot();
  expect(one('.rsn-input').value).toBe(rsn);
  expect(one('.queue-name').textContent).toBe(waterfall);
  await open(dragon);
  expect(one('.note-area').value).toBe(note);
  expect(one('.hero-count').textContent).toMatch(/^step 2 of /);
});

it('loads Lumbridge Easy, marks Artisan Crafting done and evaluates its skill requirement', async () => {
  await boot();
  await sync();
  byText('.tab-label','area tasks').click();
  const area = () => byText('.area-name','Lumbridge').closest('.area');
  area().querySelector('.area-toggle').click();
  area().querySelector('.area-reload').click();
  const easy = () => [...area().querySelectorAll('.tier')].find(b => b.querySelector('.tier-name').textContent === 'easy');
  await wait(() => expect(easy()?.querySelector('.tier-count').textContent).toBe('0/3'));
  easy().click();
  await wait(() => expect(app.getCurrentStep()?.key).toBe('a806'));
  const req = one('.step[data-key="a806"] .req');
  expect(req.textContent).toContain('4 Crafting');
  const reqClass = req.className;
  const tierMining = all('.prep .req').find(chip => chip.textContent.includes('10 Mining'))?.className ?? '(badge missing)';
  expect(app.store.getCache('runemetrics', rsn.toLowerCase(), Infinity).levels.Crafting).toBe(10);
  one('.hero-done').click();
  one('[title="back to the quest list"]').click();
  expect(easy().querySelector('.tier-count').textContent).toBe('1/3');
  await app.store.flush();
  expect((await disk()).progress['tasks:Lumbridge:Easy'].done.a806).toBe(true);
  expect.soft(reqClass, 'level 10 Crafting meets the level 4 Artisan Crafting requirement').toContain('is-ready');
  expect(tierMining, 'level 9 Mining falls short of the level 10 Easy tier requirement').toContain('is-bad');
});

