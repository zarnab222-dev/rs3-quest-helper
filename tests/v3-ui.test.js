import { afterEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHomeView } from '../src/ui/homeView.js';
import { createGuideView } from '../src/ui/guideView.js';
import { fuzzySearchQuests, fuzzyHighlightRanges } from '../src/quest/fuzzy.js';

const views = [];
afterEach(() => {
  views.splice(0).forEach(v => v.destroy());
  vi.useRealTimers();
  document.body.textContent = '';
});

function mountHome(handlers) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const view = createHomeView(root, handlers);
  views.push(view);
  return { root, view, one: s => root.querySelector(s), all: s => [...root.querySelectorAll(s)] };
}

function mountGuide(handlers) {
  const root = document.createElement('div');
  document.body.appendChild(root);
  const view = createGuideView(root, Object.assign({ itemPopupEl: document.createElement('div') }, handlers));
  views.push(view);
  return { root, view, one: s => root.querySelector(s), all: s => [...root.querySelectorAll(s)] };
}

const quests = [
  { title: "Plague's End", status: 'locked', optimalRank: 40 },
  { title: 'Dragon Slayer', status: 'started', done: 3, total: 12, optimalRank: 2 },
  { title: 'Waterfall Quest', status: 'ready', optimalRank: 0 },
  { title: 'Cook\'s Assistant', status: 'done', optimalRank: 1 },
  { title: 'Making History', status: 'ready', optimalRank: 5 },
];

it('home: hides the up-next strip and planner when the model and handlers lack them', () => {
  const { one, view } = mountHome({});
  view.render({ quests });
  expect(one('.upnext-strip')).toBeNull();
  expect(one('.goal-drawer')).toBeNull();
  expect(view.updateGoalPlan).toBeTypeOf('function');
});

it('home: renders continue + up-next cards with unlock badges and opens on click', () => {
  const onOpenQuest = vi.fn();
  const { one, all, view } = mountHome({ onOpenQuest });
  view.render({
    quests,
    lastQuest: 'Dragon Slayer',
    inProgressCards: [{ title: 'Dragon Slayer' }, { title: 'Making History', done: 1, total: 8 }],
    recommendations: [
      { title: 'Waterfall Quest', unlocks: 4, rank: 1 },
      { title: 'Making History', unlocks: 2, rank: 3 },
      { title: 'Cook\'s Assistant' },
      { title: 'extra', unlocks: 1 },
    ],
  });
  const progress = all('.upnext-card[data-kind="progress"]');
  // the resume card's quest is not repeated
  expect(progress.map(c => c.querySelector('.upnext-name').textContent)).toEqual(['Making History']);
  expect(progress[0].querySelector('.upnext-prog').textContent).toBe('1/8');
  const next = all('.upnext-card[data-kind="next"]');
  expect(next).toHaveLength(3);
  expect(next[0].querySelector('.upnext-badge').textContent).toBe('unlocks 4 · #1');
  // falls back to the quest's optimal rank (zero-based -> one-based)
  expect(next[2].querySelector('.upnext-badge').textContent).toBe('#2');
  next[0].click();
  expect(onOpenQuest).toHaveBeenCalledWith('Waterfall Quest');
  // same data: the strip is not rebuilt
  const strip = one('.upnext-strip');
  view.render({ quests, lastQuest: 'Dragon Slayer', inProgressCards: [{ title: 'Dragon Slayer' }, { title: 'Making History', done: 1, total: 8 }], recommendations: [{ title: 'Waterfall Quest', unlocks: 4, rank: 1 }, { title: 'Making History', unlocks: 2, rank: 3 }, { title: 'Cook\'s Assistant' }] });
  expect(one('.upnext-strip')).toBe(strip);
  // the tasks tab has no strip
  view.render({ tab: 'tasks', quests, recommendations: [{ title: 'Waterfall Quest' }] });
  expect(one('.upnext-strip')).toBeNull();
});

it('home: debounces onHoverQuest by 75ms and drops quick pass-overs', () => {
  vi.useFakeTimers();
  const onHoverQuest = vi.fn();
  const { all, view } = mountHome({ onHoverQuest });
  view.render({ quests });
  const rows = all('.q-row');
  rows[0].dispatchEvent(new Event('mouseenter'));
  rows[0].dispatchEvent(new Event('pointerenter'));
  vi.advanceTimersByTime(74);
  expect(onHoverQuest).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(onHoverQuest).toHaveBeenCalledTimes(1);
  expect(onHoverQuest).toHaveBeenCalledWith(rows[0].querySelector('.q-name').textContent);
  // a pass-over shorter than the debounce never fires
  rows[1].dispatchEvent(new Event('mouseenter'));
  vi.advanceTimersByTime(40);
  rows[1].dispatchEvent(new Event('mouseleave'));
  vi.advanceTimersByTime(200);
  expect(onHoverQuest).toHaveBeenCalledTimes(1);
});

it('home: search reuses row nodes instead of rebuilding the list', () => {
  const { one, all, view } = mountHome({});
  view.render({ quests, filters: { sort: 'az' } });
  const before = all('.q-row');
  const dragonRow = before.find(r => r.textContent.includes('Dragon Slayer'));
  const input = one('.search-input');
  input.value = 'DRAGON';
  input.dispatchEvent(new Event('input'));
  const after = all('.q-row');
  expect(after).toHaveLength(1);
  expect(after[0]).toBe(dragonRow);
  input.value = '';
  input.dispatchEvent(new Event('input'));
  expect(all('.q-row')).toHaveLength(quests.length);
  expect(all('.q-row').every(r => before.includes(r))).toBe(true);
  // a status change rebuilds just that row
  view.render({ quests: quests.map(q => q.title === 'Dragon Slayer' ? { ...q, status: 'done', done: 12 } : q) });
  const rebuilt = all('.q-row').find(r => r.textContent.includes('Dragon Slayer'));
  expect(rebuilt).not.toBe(dragonRow);
  expect(rebuilt.getAttribute('data-status')).toBe('done');
});

it('home: goal planner calls onPlanGoal, paints the chain in place and queues it', async () => {
  const onQueueChain = vi.fn();
  const onOpenQuest = vi.fn();
  let resolvePlan;
  const onPlanGoal = vi.fn(() => new Promise(r => { resolvePlan = r; }));
  const { one, all, view } = mountHome({ onPlanGoal, onQueueChain, onOpenQuest });
  view.render({ quests });
  const drawer = one('.goal-drawer');
  expect(drawer).not.toBeNull();
  expect(one('.goal-body').classList.contains('hidden')).toBe(true);
  one('.goal-head').click();
  expect(one('.goal-body').classList.contains('hidden')).toBe(false);
  // the datalist offers quests not yet done
  expect([...one('datalist').children].map(o => o.value)).not.toContain('Cook\'s Assistant');

  const input = one('.goal-input');
  input.value = "plague's end";
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  expect(onPlanGoal).toHaveBeenCalledWith("Plague's End", "Plague's End");
  expect(one('.goal-status').textContent).toContain('planning');

  const listBefore = all('.q-row');
  resolvePlan({
    goal: "Plague's End",
    chain: [
      { title: 'Making History', status: 'ready' },
      { title: 'Dragon Slayer', status: 'started' },
      { title: 'Cook\'s Assistant', status: 'done' },
      { title: 'Within the Light', ready: false },
    ],
    skills: [{ skill: 'Agility', have: 42, need: 75 }, { name: 'Dungeoneering', current: 70, required: 75 }],
  });
  await Promise.resolve();
  await Promise.resolve();
  const items = all('.goal-chain-item');
  expect(items.map(li => li.getAttribute('data-status'))).toEqual(['ready', 'started', 'done', 'locked']);
  expect(items[3].querySelector('.goal-chain-glyph').textContent).toBe('🔒');
  expect(all('.goal-skill').map(s => s.textContent)).toEqual(['Agility 42→75 (+33)', 'Dungeoneering 70→75 (+5)']);
  // the 400-row list was not touched
  expect(all('.q-row').every((r, i) => r === listBefore[i])).toBe(true);
  expect(one('.goal-head-sum').textContent).toBe("Plague's End · 3 left");

  const queueBtn = one('.goal-queue');
  expect(queueBtn.textContent).toBe('★ queue chain (4)');
  queueBtn.click();
  expect(onQueueChain).toHaveBeenCalledWith(['Making History', 'Dragon Slayer', 'Within the Light', "Plague's End"]);
  items[0].querySelector('.goal-chain-open').click();
  expect(onOpenQuest).toHaveBeenCalledWith('Making History');

  // updateGoalPlan repaints in place; a later render without goalPlan keeps it
  view.updateGoalPlan({ goal: { title: 'River of Blood' }, chain: [], skills: [] });
  expect(one('.goal-status.is-done').textContent).toContain('River of Blood');
  view.render({ quests });
  expect(one('.goal-status.is-done')).not.toBeNull();
  view.updateGoalPlan(null);
  expect(one('.goal-chain-item')).toBeNull();
});

const guideModel = (extra) => Object.assign({
  title: 'Dragon Slayer',
  sections: [
    { title: 'Start', steps: [{ key: 'a', text: 'Talk to the Guildmaster.' }, { key: 'b', text: 'Talk to Oziach.' }] },
    { title: 'Map', steps: [{ key: 'c', text: 'Get the map pieces.' }, { key: 'd', text: 'Sail to Crandor.' }] },
  ],
  items: [{ name: 'Rope', group: 'required' }, { name: 'Lobster', qty: 5, group: 'required' }, { name: 'Hammer', group: 'required', checked: true }],
}, extra);

it('guide: quick kit is absent without its handlers and on area tasks', () => {
  const { one, view } = mountGuide({});
  view.render(guideModel());
  expect(one('.quick-kit-bar').classList.contains('hidden')).toBe(true);
  const t = mountGuide({ onCopyBankQuery() {} });
  t.view.render(guideModel({ isTasks: true }));
  expect(t.one('.quick-kit-bar').classList.contains('hidden')).toBe(true);
});

it('guide: quick kit copies the watchdog pack and bank query, with live dot and missing pill', async () => {
  const onCopyWatchdogPack = vi.fn(() => true);
  const onCopyBankQuery = vi.fn(() => Promise.resolve(false));
  const { one, view } = mountGuide({ onCopyWatchdogPack, onCopyBankQuery });
  view.render(guideModel({ watchdogSummary: { triggers: 34, coords: 12, inv: 11 } }));
  const bar = one('.quick-kit-bar');
  expect(bar.classList.contains('hidden')).toBe(false);
  // the bar sits right under the hero card
  expect(one('.hero').nextElementSibling).toBe(bar);
  const wd = one('.kit-watchdog');
  expect(wd.textContent).toContain('watchdog 3d');
  expect(wd.title).toContain('34 triggers');
  expect(one('.kit-ge').classList.contains('hidden')).toBe(true);
  // 2 of 3 required items are neither ticked nor seen -> bank query is the active blue next-click
  expect(one('.kit-pill').textContent).toBe('2');
  expect(one('.kit-bank').classList.contains('is-next-click')).toBe(true);
  view.render(guideModel({ prepMissingCount: 0 }));
  expect(one('.kit-pill').classList.contains('hidden')).toBe(true);
  expect(wd.classList.contains('is-next-click')).toBe(true);

  wd.click();
  expect(onCopyWatchdogPack).toHaveBeenCalledTimes(1);
  expect(one('.kit-flash').textContent).toContain('Watchdog → Import → Ctrl+V');
  expect(wd.classList.contains('is-next-click')).toBe(false);
  one('.kit-bank').click();
  expect(onCopyBankQuery).toHaveBeenCalledTimes(1);
  await Promise.resolve();
  await Promise.resolve();
  expect(one('.kit-flash').textContent).toBe('✕ copy failed');

  expect(wd.getAttribute('data-state')).toBe('off');
  view.updateBridgeState({ bridgeStatus: { watchdog: { running: true, active: true } } });
  expect(wd.getAttribute('data-state')).toBe('live');
  expect(one('.kit-state').textContent).toBe('● live');
  view.updateBridgeState({ bridgeStatus: { watchdog: { running: true, active: false } } });
  expect(one('.kit-state').textContent).toBe('✓ armed');
});

it('guide: ge list loads on first open and updateGeShopping paints in place without touching steps', () => {
  const onLoadGePrices = vi.fn();
  const { one, all, view } = mountGuide({ onLoadGePrices });
  view.render(guideModel());
  const stepsBefore = all('.step');
  const hero = one('.hero-text');
  const ge = one('.kit-ge');
  expect(one('.ge-panel').classList.contains('hidden')).toBe(true);
  ge.click();
  expect(onLoadGePrices).toHaveBeenCalledTimes(1);
  expect(ge.getAttribute('aria-expanded')).toBe('true');
  expect(one('.ge-panel').classList.contains('hidden')).toBe(false);
  expect(one('.ge-status').textContent).toContain('loading');

  view.updateGeShopping({
    rows: [
      { name: 'Lobster', qty: 5, price: 250 },
      { name: 'Rope', qty: 1, price: 12400 },
      { name: 'Wizard mind bomb', qty: 1, price: null },
    ],
  });
  const rows = all('.ge-row:not(.ge-cols)');
  expect(rows.map(r => r.querySelector('.ge-name').textContent)).toEqual(['Lobster', 'Rope', 'Wizard mind bomb']);
  expect(rows[0].querySelector('.ge-line').textContent).toBe('1,250');
  expect(rows[1].querySelector('.ge-unit').textContent).toBe('12.4k');
  expect(rows[2].getAttribute('data-priced')).toBe('false');
  expect(one('.ge-total-value').textContent).toBe('13.7k gp');
  expect(one('.ge-total-note').textContent).toBe('+ 1 unpriced');
  // step DOM untouched by the price update
  expect(all('.step').every((s, i) => s === stepsBefore[i])).toBe(true);
  expect(one('.hero-text')).toBe(hero);

  view.updateGeShopping({ rows: [{ name: 'Rope', qty: 2, price: 100 }], totalFormatted: '200' });
  expect(one('.ge-total-value').textContent).toBe('200 gp');
  view.updateGeShopping({ error: 'ge api down' });
  expect(one('.ge-status.is-bad').textContent).toContain('ge api down');

  // closing and reopening does not reload; a new quest does
  ge.click();
  ge.click();
  expect(onLoadGePrices).toHaveBeenCalledTimes(1);
  view.render(guideModel({ title: 'Waterfall Quest' }));
  expect(one('.ge-panel').classList.contains('hidden')).toBe(true);
  one('.kit-ge').click();
  expect(onLoadGePrices).toHaveBeenCalledTimes(2);
});

  it('guide: onLoadGePrices may return the list (or a promise of it)', async () => {
  const { one, view } = mountGuide({ onLoadGePrices: () => Promise.resolve({ rows: [{ name: 'Super restore', dose: 'Super restore (4)', qty: 1, price: 9000 }], totalFormatted: '9k gp' }) });
  view.render(guideModel());
  one('.kit-ge').click();
  await Promise.resolve();
  await Promise.resolve();
  expect(one('.ge-name').textContent).toBe('Super restore (4)');
  expect(one('.ge-total-value').textContent).toBe('9k gp');
});

it('guide: kitCopy drops stale async resolution after switching quests', async () => {
  let resolveCopy;
  const onCopyWatchdogPack = vi.fn(() => new Promise(r => { resolveCopy = r; }));
  const { one, view } = mountGuide({ onCopyWatchdogPack });
  view.render(guideModel({ title: 'Quest One', prepMissingCount: 0 }));
  one('.kit-watchdog').click();
  // Switch to a different quest before the copy resolves
  view.render(guideModel({ title: 'Quest Two', prepMissingCount: 0 }));
  resolveCopy(true);
  await Promise.resolve();
  await Promise.resolve();
  expect(one('.kit-watchdog').classList.contains('is-step-done')).toBe(false);
  expect(one('.kit-flash').classList.contains('hidden')).toBe(true);
});

it('home: goal planner renders unknown skill status as ? check skills', () => {
  const { all, view } = mountHome({ onPlanGoal() {} });
  view.render({ quests });
  view.updateGoalPlan({
    goal: "Plague's End",
    chain: [{ title: 'Making History', status: 'unknown', ready: false }],
    skills: [{ skill: 'agility', have: null, need: 75 }],
  });
  const row = all('.goal-chain-item')[0];
  expect(row.getAttribute('data-status')).toBe('unknown');
  expect(row.querySelector('.goal-chain-glyph').textContent).toBe('?');
  expect(row.querySelector('.goal-chain-state').textContent).toBe('check skills');
});

it('home: goal planner and quest search fuzzy-match partials, acronyms, and typos', () => {
  const corpus = [
    ...quests,
    { title: 'The Temple at Senntisten/Quick guide', name: 'The Temple at Senntisten', status: 'locked' },
    { title: 'Ritual of the Mahjarrat/Quick guide', name: 'Ritual of the Mahjarrat', status: 'locked' },
    { title: 'While Guthix Sleeps/Quick guide', name: 'While Guthix Sleeps', status: 'locked' },
    { title: 'Desert Treasure/Quick guide', name: 'Desert Treasure', status: 'done' },
    { title: 'Recipe for Disaster/Quick guide', name: 'Recipe for Disaster', status: 'started' },
  ];
  expect(fuzzySearchQuests(corpus, 'temple at')[0].name).toBe('The Temple at Senntisten');
  expect(fuzzySearchQuests(corpus, 'sennisten')[0].name).toBe('The Temple at Senntisten');
  expect(fuzzySearchQuests(corpus, 'tmple at')[0].name).toBe('The Temple at Senntisten');
  expect(fuzzySearchQuests(corpus, 'rotm')[0].name).toBe('Ritual of the Mahjarrat');
  expect(fuzzySearchQuests(corpus, 'wgs')[0].name).toBe('While Guthix Sleeps');
  expect(fuzzySearchQuests(corpus, 'rfd')[0].name).toBe('Recipe for Disaster');
  expect(fuzzySearchQuests(corpus, 'plauges end')[0].name).toBe("Plague's End");
  expect(fuzzySearchQuests(corpus, 'zzzzqqq999')).toEqual([]);
  expect(fuzzyHighlightRanges('The Temple at Senntisten', 'temple at')).toEqual([[4, 13]]);

  const onPlanGoal = vi.fn();
  const { one, all, view } = mountHome({ onPlanGoal });
  view.render({ quests: corpus });
  one('.goal-head').click();
  const input = one('.goal-input');
  input.value = 'temple at';
  input.dispatchEvent(new Event('input'));
  const items = all('.goal-suggest-item');
  expect(items.length).toBeGreaterThanOrEqual(1);
  expect(items[0].querySelector('.goal-suggest-name').textContent).toBe('The Temple at Senntisten');
  expect(items[0].getAttribute('data-active')).toBe('true');
  expect(items[0].querySelector('mark.fuzzy-hl').textContent).toBe('Temple at');

  // Pressing Enter immediately plans the top fuzzy match and updates input text
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  expect(onPlanGoal).toHaveBeenCalledWith('The Temple at Senntisten', 'The Temple at Senntisten/Quick guide');
  expect(input.value).toBe('The Temple at Senntisten');
  expect(one('.goal-suggest').classList.contains('hidden')).toBe(true);

  // Clicking a suggestion plans in 1 click without pressing plan
  input.value = 'rotm';
  input.dispatchEvent(new Event('input'));
  one('.goal-suggest-item').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  expect(onPlanGoal).toHaveBeenCalledWith('Ritual of the Mahjarrat', 'Ritual of the Mahjarrat/Quick guide');

  // Main quest search bar also fuzzy-matches acronyms and typos
  const search = one('.search-input');
  search.value = 'sennisten';
  search.dispatchEvent(new Event('input'));
  expect(all('.q-row').map(r => r.querySelector('.q-name').textContent)).toContain('The Temple at Senntisten');
});

it('guide: patchSteps re-marks rows in place and moves the current step', () => {
  const { one, all, view } = mountGuide({ onCompleteUpTo() {} });
  view.render(guideModel());
  const cards = all('.step');
  expect(cards.map(c => c.getAttribute('data-state'))).toEqual(['current', 'todo', 'todo', 'todo']);
  expect(view.patchSteps([{ key: 'a', done: true }])).toBe(true);
  const after = all('.step');
  // only the ticked row is rebuilt; the rest are the same nodes re-marked
  expect(after[0]).not.toBe(cards[0]);
  expect(after.slice(1).every((c, i) => c === cards[i + 1])).toBe(true);
  expect(after.map(c => c.getAttribute('data-state'))).toEqual(['done', 'current', 'todo', 'todo']);
  expect(after[1].querySelector('.check').textContent).toBe('▶');
  expect(one('.hero-text').textContent).toContain('Oziach');
  expect(one('.guide-progress-label').textContent).toBe('1/4');
  expect(one('.sec-frac').textContent).toBe('1/2');
  // the "✓ here" button follows the open-step count
  expect(after[1].querySelector('.step-upto')).toBeNull();
  expect(after[2].querySelector('.step-upto')).not.toBeNull();
  // a section that completes and closes falls back to a list rebuild
  view.patchSteps([{ key: 'b', done: true }]);
  expect(all('.sec')[0].classList.contains('open')).toBe(false);
  expect(all('.step').map(c => c.getAttribute('data-state'))).toEqual(['current', 'todo']);
  // render() hands the truth back to the model
  view.render(guideModel());
  expect(all('.step')[0].getAttribute('data-state')).toBe('current');
});

it('guide: completion card offers onQueueNextQuest', () => {
  const onQueueNextQuest = vi.fn();
  const { one, view } = mountGuide({ onQueueNextQuest });
  view.render(guideModel({ currentIndex: -1, nextQuest: { title: 'Waterfall Quest' } }));
  one('.complete-queue').click();
  expect(onQueueNextQuest).toHaveBeenCalledWith('Waterfall Quest');
  view.render(guideModel({ currentIndex: -1, nextQuest: { title: 'Waterfall Quest', queued: true } }));
  expect(one('.complete-queue')).toBeNull();
});

it('never writes innerHTML in the home or guide views', () => {
  for (const file of ['src/ui/homeView.js', 'src/ui/guideView.js']) {
    const src = readFileSync(file, 'utf8');
    expect(src, file).not.toMatch(/\.(innerHTML|outerHTML)\s*[+]?=/);
    expect(src, file).not.toMatch(/insertAdjacentHTML|document\.write\(/);
  }
});

it('styles: off-screen rows skip rendering and micro-state transitions stay under 90ms', () => {
  const css = readFileSync('src/ui/styles.css', 'utf8');
  for (const sel of ['.q-row', '.step', '.upnext-strip', '.goal-drawer', '.goal-chain-list', '.goal-skill-pills', '.quick-kit-bar', '.ge-panel', '.ge-row', '.ge-total', '.upnext-card', '.upnext-badge']) {
    expect(css, sel).toContain(sel);
  }
  expect(css).toMatch(/content-visibility:\s*auto/);
  expect(css).toMatch(/contain-intrinsic-size:\s*0 56px/);
  const block = sel => {
    const m = css.match(new RegExp('\\n' + sel.replace(/[.[\]"=]/g, '\\$&') + ' \\{([^}]*)\\}'));
    return m ? m[1] : '';
  };
  for (const sel of ['.step', '.q-row', '.check', '.chip-toggle']) {
    const t = block(sel).match(/transition:\s*([^;]+);/);
    if (!t) continue;
    for (const part of t[1].split(',')) {
      const secs = [...part.matchAll(/(\d*\.?\d+)s/g)].map(x => Number(x[1]));
      expect(Math.max(0, ...secs), sel + ': ' + part).toBeLessThanOrEqual(0.09);
    }
  }
  expect(block('.bar-fill')).not.toMatch(/transition:\s*width/);
});
