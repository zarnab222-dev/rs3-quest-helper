import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  extractPrepItems, parseItemText, buildRuneQlQuery, planRuneQlQuery, quoteRuneQl,
  buildAdvancedBankSearchCode, planAdvancedBankSearchCode, absQueryName, buildShoppingList, formatGp,
  ABS_FORMAT, ABS_VERSION, ABS_INPUT_LIMIT, ABS_NAME_MAX_BYTES,
} from '../src/prep/bankPrep.js';
import { createStore, KEY, CACHE_KEY, CACHE_DELAY_MS } from '../src/storage.js';

const utf8 = s => new TextEncoder().encode(s).length;

// Minimal port of RuneQL lexer.lua delimited(): reads a "..." phrase with \ escapes.
function runeQlPhrases(query) {
  const out = [];
  for (let i = 0; i < query.length; i++) {
    if (query[i] !== '"') continue;
    let value = '';
    for (i++; i < query.length && query[i] !== '"'; i++) value += query[i] === '\\' ? query[++i] : query[i];
    if (query[i] !== '"') throw Error('unterminated phrase');
    out.push(value);
  }
  return out;
}

describe('parseItemText', () => {
  it.each([
    ['6 Clay', 'Clay', 6], ['2x Rope', 'Rope', 2], ['2 x Rope', 'Rope', 2], ['3-5 Super restore', 'Super restore', 5],
    ['Rope x2', 'Rope', 2], ['Coins (x500)', 'Coins', 500], ['1,000 Coins', 'Coins', 1000],
    ['Bucket of milk (not noted)', 'Bucket of milk', 1], ['Pickaxe (or better)', 'Pickaxe', 1],
    ["1 Xeric's talisman", "Xeric's talisman", 1], ['3rd age platebody', '3rd age platebody', 1],
    ['Super restore (4)', 'Super restore', 1], ['4× Iron bar', 'Iron bar', 4],
  ])('%s -> %s ×%i', (text, name, qty) => {
    expect(parseItemText(text)).toMatchObject({ name, qty });
  });
  it('keeps the potion dose for GE lookups', () => {
    expect(parseItemText('2 Super restore (4) (or better)').dose).toBe('Super restore (4)');
  });
});

describe('extractPrepItems', () => {
  const guide = {
    details: {
      items: ['6 Clay', '2x Rope', '3-5 Super restore', 'Bucket of milk (not noted)', 'None', 'Combat gear', 'Food',
        'Armour', 'Weapon', 'Prayer potions', 'Runes for Varrock Teleport', 'Rope', 'Combat bracelet'],
      recommended: ['Varrock teleport', 'Prayer potion (4)', '2 Clay'],
    },
    sections: [],
  };
  it('parses quantities, strips notes, drops prose and dedupes by name', () => {
    const { all, missing, checkedCount, totalCount } = extractPrepItems(guide);
    const byName = Object.fromEntries(all.map(it => [it.name, it]));
    expect(Object.keys(byName).sort()).toEqual(['Bucket of milk', 'Clay', 'Combat bracelet', 'Prayer potion', 'Rope', 'Super restore', 'Varrock teleport'].sort());
    expect(byName.Clay).toMatchObject({ qty: 6, group: 'required' });
    expect(byName.Rope.qty).toBe(2);
    expect(byName['Super restore'].qty).toBe(5);
    expect(byName['Bucket of milk'].rawText).toBe('Bucket of milk (not noted)');
    expect(byName['Varrock teleport'].group).toBe('teleports');
    expect(byName['Prayer potion'].group).toBe('combat'); // groupQuestItems buckets potions as combat supplies
    expect(byName['Combat bracelet'].group).toBe('combat');
    expect(totalCount).toBe(7);
    expect(checkedCount).toBe(0);
    expect(missing).toHaveLength(7);
  });
  it('splits missing from checked using lower-cased storage keys', () => {
    const res = extractPrepItems(guide, { clay: true, 'bucket of milk (not noted)': true, rope: false });
    expect(res.all.find(it => it.name === 'Clay').checked).toBe(true);
    expect(res.all.find(it => it.name === 'Bucket of milk').checked).toBe(true);
    expect(res.checkedCount).toBe(2);
    expect(res.missing.map(it => it.name)).not.toContain('Clay');
    expect(res.missing.map(it => it.name)).toContain('Rope');
  });
  it('accepts plain lists and already-grouped buckets', () => {
    expect(extractPrepItems(['2x Rope', 'None', { name: 'Hammer', qty: 1 }]).all.map(it => it.name)).toEqual(['Rope', 'Hammer']);
    const grouped = extractPrepItems({ required: ['Rope'], combat: ['Food', 'Anti-dragon shield'], obtainedDuring: ['Key'] }, ['rope']);
    expect(grouped.all.map(it => [it.name, it.group])).toEqual([['Rope', 'required'], ['Anti-dragon shield', 'combat']]);
    expect(grouped.missing.map(it => it.name)).toEqual(['Anti-dragon shield']);
  });
  it('reads linked guide item objects from groupQuestItems', () => {
    const res = extractPrepItems({ details: { items: [{ name: 'Iron bar', qty: 4, page: 'Iron bar' }] }, sections: [] }, { 'iron bar': true });
    expect(res.all[0]).toMatchObject({ name: 'Iron bar', qty: 4, checked: true });
  });
  it('preserves distinct potion doses for GE lookup while deduping RuneQL bank queries', () => {
    const res = extractPrepItems(['2 Super restore (4)', '1 Super restore (3)']);
    expect(res.all.map(it => it.dose)).toEqual(['Super restore (4)', 'Super restore (3)']);
    expect(buildRuneQlQuery(res)).toBe('name:"Super restore"');
    const shop = buildShoppingList(res.all, { 'Super restore (4)': 9000, 'Super restore (3)': 6500 });
    expect(shop.rows.map(r => [r.dose, r.lineTotal])).toEqual([['Super restore (4)', 18000], ['Super restore (3)', 6500]]);
    expect(shop.totalGp).toBe(24500);
  });
});

describe('buildRuneQlQuery', () => {
  it('emits ABS "has phrase" clauses joined by OR', () => {
    expect(buildRuneQlQuery([{ name: 'Silver bar' }, { name: 'Ice gloves' }, 'silver bar'])).toBe('name:"Silver bar" OR name:"Ice gloves"');
  });
  it('escapes quotes and backslashes exactly like query_builder.lua quote()', () => {
    expect(quoteRuneQl('a"b\\c')).toBe('"a\\"b\\\\c"');
    const names = ['Odd "quoted" item', 'Back\\slash', "Xeric's talisman"];
    const query = buildRuneQlQuery(names.map(name => ({ name })));
    expect(runeQlPhrases(query)).toEqual(names);
  });
  it('supports exact whole-name range clauses', () => {
    expect(buildRuneQlQuery([{ name: 'Clay' }], { mode: 'exact' })).toBe('name:["Clay" TO "Clay"]');
  });
  it('skips names RuneQL cannot match and caps the byte length', () => {
    expect(buildRuneQlQuery([{ name: '???' }, { name: '' }])).toBe('');
    const items = Array.from({ length: 500 }, (_, i) => ({ name: 'Item number ' + i }));
    const plan = planRuneQlQuery(items, { maxBytes: 200 });
    expect(utf8(plan.query)).toBeLessThanOrEqual(200);
    expect(plan.included.length + plan.omitted.length).toBe(500);
    expect(plan.query.endsWith(' OR ')).toBe(false);
  });
  it('takes an extractPrepItems result and searches only missing items', () => {
    const res = extractPrepItems(['Clay', 'Rope'], { clay: true });
    expect(buildRuneQlQuery(res)).toBe('name:"Rope"');
  });
});

describe('buildAdvancedBankSearchCode', () => {
  it('matches the query_code.lua v1 envelope with visual builder metadata', () => {
    const code = buildAdvancedBankSearchCode("Cook's Assistant/Quick guide", [{ name: 'Egg' }, { name: 'Bucket of milk' }]);
    const data = JSON.parse(code);
    expect(data).toEqual({
      format: ABS_FORMAT, version: ABS_VERSION,
      queries: [{ name: "Cook's Assistant prep", query: 'name:"Egg" OR name:"Bucket of milk"',
        builder: { match: 'any', rules: [{ field: 'name', operator: 'phrase', value: 'Egg' }, { field: 'name', operator: 'phrase', value: 'Bucket of milk' }] } }],
      folders: [], order: [{ kind: 'query', name: "Cook's Assistant prep" }],
    });
    expect(format(data)).toBe('advancedbanksearch-queries/1');
  });
  function format(data) { return data.format + '/' + data.version; }
  it('caps names at 40 UTF-8 bytes without splitting characters', () => {
    const name = absQueryName('Ë'.repeat(30));
    expect(utf8(name)).toBeLessThanOrEqual(ABS_NAME_MAX_BYTES);
    expect(name).toBe('Ë'.repeat(20));
    expect(absQueryName('Song from the Depths')).toBe('Song from the Depths prep');
    expect(utf8(absQueryName('A'.repeat(39)))).toBe(39);
    expect(absQueryName('')).toBe('Quest prep');
  });
  it('drops builder metadata beyond 6 rules and fits the 9,999-byte import box', () => {
    const many = Array.from({ length: 2000 }, (_, i) => ({ name: 'Quote "heavy" item ' + i }));
    const { code, included, omitted } = planAdvancedBankSearchCode('Big quest', many);
    expect(utf8(code)).toBeLessThanOrEqual(ABS_INPUT_LIMIT);
    const record = JSON.parse(code).queries[0];
    expect(record.builder).toBeUndefined();
    expect(utf8(record.query)).toBeLessThanOrEqual(9999);
    expect(included.length).toBeGreaterThan(50);
    expect(included.length + omitted.length).toBe(2000);
    expect(runeQlPhrases(record.query)).toEqual(included);
  });
  it('returns an empty string when nothing is searchable', () => {
    expect(buildAdvancedBankSearchCode('Q', [])).toBe('');
  });
});

describe('buildShoppingList and formatGp', () => {
  it.each([[0, '0 gp'], [850, '850 gp'], [1500, '1.5k gp'], [14200, '14.2k gp'], [1350000, '1.35M gp'],
    [1450000, '1.45M gp'], [999999, '1M gp'], [250000, '250k gp'], [2.5e9, '2.5B gp'], [NaN, '0 gp']])('formatGp(%s) = %s', (n, s) => {
    expect(formatGp(n)).toBe(s);
  });
  it('prices tradeable items case-insensitively and totals only unchecked ones', () => {
    const items = [
      { name: 'Clay', rawText: '6 Clay', qty: 6, group: 'required', checked: false },
      { name: 'Super restore', rawText: '3-5 Super restore', qty: 5, group: 'required', checked: false, dose: 'Super restore (4)' },
      { name: 'Rope', rawText: '2x Rope', qty: 2, group: 'required', checked: true },
      { name: 'Ghostspeak amulet', rawText: 'Ghostspeak amulet', qty: 1, group: 'required', checked: false },
      { name: 'Coins', rawText: '500 Coins', qty: 500, group: 'required', checked: false },
    ];
    const list = buildShoppingList(items, { clay: { price: 110 }, 'Super restore (4)': 9000, Rope: { price: 150 }, Junk: null });
    const row = name => list.rows.find(r => r.name === name);
    expect(row('Clay')).toMatchObject({ unitPrice: 110, lineTotal: 660, tradeable: true, rawText: '6 Clay' });
    expect(row('Super restore')).toMatchObject({ unitPrice: 9000, lineTotal: 45000 });
    expect(row('Rope')).toMatchObject({ checked: true, lineTotal: 300 });
    expect(row('Ghostspeak amulet')).toMatchObject({ unitPrice: null, lineTotal: 0, tradeable: false });
    expect(list.totalGp).toBe(660 + 45000 + 500);
    expect(list.totalFormatted).toBe('46.2k gp');
    expect(list.tradeableCount).toBe(4);
    expect(list.untradeableCount).toBe(1);
    expect(buildShoppingList([], {}).totalFormatted).toBe('0 gp');
  });
});

describe('storage cache split', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); localStorage.clear(); });

  it('step ticks write only the small core key, never the caches', () => {
    vi.useFakeTimers();
    const store = createStore(null);
    store.setCache('guides', 'Big guide', { steps: 'x'.repeat(50000) });
    vi.advanceTimersByTime(CACHE_DELAY_MS);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    store.setStepDone('Quest', '0:0', true);
    store.setStepsDoneBulk('Quest', ['0:1', '0:2'], true);
    store.updatePrefs({ theme: 'light' });
    store.setItemChecked('Quest', 'Rope', true);
    store.setNote('Quest', 'note');
    expect(setItem.mock.calls.map(c => c[0])).toEqual([KEY, KEY, KEY, KEY, KEY]);
    for (const [, text] of setItem.mock.calls) {
      expect(text).not.toContain('Big guide');
      expect(text.length).toBeLessThan(2000);
    }
    const core = JSON.parse(localStorage.getItem(KEY));
    expect(core).not.toHaveProperty('caches');
    expect(core.progress.Quest.done).toEqual({ '0:0': true, '0:1': true, '0:2': true });
    expect(core.prefs.theme).toBe('light');
  });

  it('coalesces cache writes onto one debounced timer and flushes on demand', async () => {
    vi.useFakeTimers();
    const store = createStore(null);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    for (let i = 0; i < 10; i++) store.setCache('guides', 'g' + i, i);
    expect(setItem).not.toHaveBeenCalled();
    expect(store.getCache('guides', 'g3')).toBe(3);
    vi.advanceTimersByTime(CACHE_DELAY_MS);
    expect(setItem.mock.calls.filter(c => c[0] === CACHE_KEY)).toHaveLength(1);
    store.setCache('index', 'quests', ['Q']);
    await store.flush();
    expect(setItem.mock.calls.filter(c => c[0] === CACHE_KEY)).toHaveLength(2);
    vi.advanceTimersByTime(CACHE_DELAY_MS * 2);
    expect(setItem.mock.calls.filter(c => c[0] === CACHE_KEY)).toHaveLength(2);
  });

  it('persists caches across a fresh store after flush() and on pagehide', async () => {
    const store = createStore(null);
    store.setCache('guides', 'Dragon Slayer', { title: 'DS' });
    store.setStepDone('Dragon Slayer', 'k', true);
    await store.flush();
    const fresh = createStore(null);
    expect(fresh.getCache('guides', 'Dragon Slayer')).toEqual({ title: 'DS' });
    expect(fresh.getProgress('Dragon Slayer').done).toEqual({ k: true });
    fresh.setCache('index', 'quests', ['DS']);
    window.dispatchEvent(new Event('pagehide'));
    expect(JSON.parse(localStorage.getItem(CACHE_KEY)).index.quests.val).toEqual(['DS']);
  });

  it('migrates inline caches from the pre-split core key without losing them', () => {
    localStorage.setItem(KEY, JSON.stringify({ updatedAt: 5, progress: { Q: { done: { a: true } } },
      caches: { guides: { Old: { ts: 1, val: 'old guide' } }, index: { quests: { ts: 1, val: ['Q'] } } } }));
    const store = createStore(null);
    expect(store.getCache('guides', 'Old')).toBe('old guide');
    expect(store.getProgress('Q').done).toEqual({ a: true });
    expect(JSON.parse(localStorage.getItem(KEY))).not.toHaveProperty('caches');
    expect(JSON.parse(localStorage.getItem(CACHE_KEY)).guides.Old.val).toBe('old guide');
    const again = createStore(null);
    expect(again.getCache('index', 'quests')).toEqual(['Q']);
  });

  it('never stringifies the cache blob on a step tick, even with a cache write pending', () => {
    vi.useFakeTimers();
    const store = createStore(null);
    const big = { steps: 'x'.repeat(50000) };
    store.setCache('guides', 'Big guide', big);
    const stringify = vi.spyOn(JSON, 'stringify');
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    store.setStepDone('Quest', '0:0', true);
    store.setStepDone('Quest', '0:0', false);
    expect(setItem.mock.calls.map(c => c[0])).toEqual([KEY, KEY]);
    const touchedCaches = stringify.mock.calls.some(([v]) => v === big || v?.guides || v?.caches);
    expect(touchedCaches).toBe(false);
    vi.advanceTimersByTime(CACHE_DELAY_MS);
    expect(setItem.mock.calls.filter(c => c[0] === CACHE_KEY)).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem(CACHE_KEY)).guides['Big guide'].val).toEqual(big);
  });

  it('merges inline legacy caches into an existing cache key, newer timestamp wins', () => {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ guides: { A: { ts: 10, val: 'split A' }, B: { ts: 1, val: 'split B' } } }));
    localStorage.setItem(KEY, JSON.stringify({ updatedAt: 5, progress: {},
      caches: { guides: { A: { ts: 2, val: 'inline A' }, B: { ts: 9, val: 'inline B' }, C: { ts: 3, val: 'inline C' } } } }));
    const store = createStore(null);
    expect(['A', 'B', 'C'].map(k => store.getCache('guides', k))).toEqual(['split A', 'inline B', 'inline C']);
    const stored = JSON.parse(localStorage.getItem(CACHE_KEY)).guides;
    expect(Object.fromEntries(Object.entries(stored).map(([k, v]) => [k, v.val]))).toEqual({ A: 'split A', B: 'inline B', C: 'inline C' });
    expect(JSON.parse(localStorage.getItem(KEY))).not.toHaveProperty('caches');
  });

  it('clearCaches empties the cache key immediately and keeps progress', () => {
    const store = createStore(null);
    store.setStepDone('Q', 'a', true);
    store.setCache('guides', 'G', 1);
    store.clearCaches();
    expect(JSON.parse(localStorage.getItem(CACHE_KEY))).toEqual({});
    expect(createStore(null).getProgress('Q').done).toEqual({ a: true });
  });

  it('keeps legacy inline caches in KEY when CACHE_KEY migration fails under quota pressure', () => {
    localStorage.setItem(KEY, JSON.stringify({ updatedAt: 5, progress: { Q: { done: { a: true } } },
      caches: { guides: { Saved: { ts: 10, val: 'keep me' } } } }));
    const origSet = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (k, v) {
      if (k === CACHE_KEY) throw new Error('QuotaExceededError');
      return origSet.call(this, k, v);
    });
    const store = createStore(null);
    expect(store.getCache('guides', 'Saved')).toBe('keep me');
    expect(JSON.parse(localStorage.getItem(KEY)).caches.guides.Saved.val).toBe('keep me');
    spy.mockRestore();
  });

  it('merges concurrent tab cache writes instead of clobbering another tab', async () => {
    const tabA = createStore(null);
    const tabB = createStore(null);
    tabA.setCache('guides', 'QuestA', 'from-A');
    await tabA.flush();
    tabB.setCache('guides', 'QuestB', 'from-B');
    await tabB.flush();
    const stored = JSON.parse(localStorage.getItem(CACHE_KEY)).guides;
    expect(stored.QuestA.val).toBe('from-A');
    expect(stored.QuestB.val).toBe('from-B');
  });

  it('setQueue replaces and deduplicates queue order atomically', () => {
    const store = createStore(null);
    store.setQueue(['A', 'B', 'A', 'C']);
    expect(store.getQueue()).toEqual(['A', 'B', 'C']);
    expect(createStore(null).getQueue()).toEqual(['A', 'B', 'C']);
  });
});
