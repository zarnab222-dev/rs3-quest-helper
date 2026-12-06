/**
 * homeView.js — quest index + area tasks home screen.
 *
 *   const home = createHomeView(document.getElementById('view-home'), handlers);
 *   home.render(model);
 *
 * handlers (all optional):
 *   onOpenQuest(title)            open a quest guide
 *   onOpenTask(area, tier)        open an area-task tier checklist
 *   onSyncRsn(rsn, force)         sync quest statuses (force = bypass cache; shift-click or retry)
 *   onManualRmImport(jsonText)    import pasted RuneMetrics JSON
 *   onToggleQueue(title)          pin / unpin a quest in the personal queue
 *   onMoveQueue(title, dir)       reorder the queue, dir = -1 (earlier) | 1 (later)
 *   onFilterChange(patch)         { hideDone?, eligibleOnly?, inProgressOnly?, queuedOnly?, sort?, search? }
 *                                 (same key names as the storage prefs)
 *   onOpenSettings()
 *   onLoadAllTasks()
 *   onReloadArea(areaName)
 *   onSelectTab(tab)              'quests' | 'tasks'
 *   onHoverQuest(title)           the pointer (or keyboard focus) rested 75ms on a quest row or
 *                                 card: a hint to pre-warm that guide
 *   onPlanGoal(name, title)       "plan a goal quest": the typed quest, resolved against the list
 *                                 (title = the quest id, name = its display name; both are the
 *                                 typed text when nothing matched). may return a goalPlan or a
 *                                 promise of one; otherwise push it with updateGoalPlan(). the
 *                                 planner bar only exists when this handler is wired
 *   onQueueChain(titles)          "queue chain (N)": the plan's open quests in order, goal last
 *
 * model (every field optional, missing fields keep the previous / local value):
 *   tab        'quests' | 'tasks'
 *   search     string (ignored while the search box has focus)
 *   rsn        string
 *   sync       { state: 'idle'|'syncing'|'ok'|'error', message?: string }
 *   companion  { connected: boolean }
 *   filters    { hideDone, eligibleOnly, inProgressOnly, queuedOnly, sort: 'optimal'|'timeline'|'az' }
 *              (the prefs object can be passed as-is; canDoNow / inProgress / queued also accepted)
 *   lastQuest  title | { title, name?, done, total, step?, stepText? } | null
 *              (a bare title is looked up in quests for its name and progress)
 *   queue      [title | { title, name?, done?, total? }]   in launch order
 *   quests     [{ title, name?, status?, done?, total?, queued?, canDo?, meta?,
 *                 optimalRank?, timelineRank? }]
 *              the ranks are zero-based sort keys; rows show them one-based (#1 first)
 *              status: 'done' | 'started' | 'ready' | 'locked' (RuneMetrics
 *              COMPLETED / STARTED also accepted). The view filters, searches
 *              and sorts this list locally, so pass the full list.
 *   questCounts { done, total }    (computed from quests when absent)
 *   areas      [{ name, loaded?, loading?, error?, done?, total?,
 *                 tiers: [{ name, done?, total?, tasks?: [{ name, description?, done? }] }] }]
 *   taskCounts { done, total }     (computed from areas when absent)
 *   status     string — list status line ("loading quest list…")
 *   inProgressCards [{ title, name?, done?, total?, stepText? }]   "▶ continue" cards (first 3;
 *              the resume card's quest is left out). progress falls back to the quest list
 *   recommendations [{ title, name?, unlocks?, rank?, reason? }]   "◆ up next" cards (first 3);
 *              rank is shown as-is (#1 first). the strip is hidden when both lists are empty
 *   goalPlan   { goal: title | { title, name? }, loading?, error?,
 *                chain: [{ title, name?, status?, ready? }]   prerequisites in the order to do them
 *                skills: [{ skill, have?, need }] } | null    (current / required also accepted)
 *              absent keeps the plan already shown; push one in place with updateGoalPlan()
 *
 * returns { render(model), setTab(tab), focusSearch(), showManualRmImport(show, rsn),
 *           showQuestSwitchBanner(event, onSwitch, opts?), hideQuestSwitchBanner(),
 *           updateGoalPlan(goalPlan), destroy() }
 *
 * updateGoalPlan(goalPlan) paints the planner drawer (and opens it) without touching the list.
 * search and filter changes only re-sort the list: rows are built once and reused while their
 * quest's status, rank and progress stay the same.
 *
 * destroy() drops the document key listener and the toast timer; render() does nothing after it.
 *
 * showQuestSwitchBanner(event, onSwitch, opts?)
 *   the "quest detected in chat" toast, same contract as the guide view's:
 *   event { kind: 'started' | 'completed', questTitle, questName }, onSwitch(event)
 *   runs when "▶ open" is clicked, opts { timeoutMs } (default 60000, 0 = stay).
 *   returns false when the event carries no quest name.
 */

import { createQuestSwitchBanner } from './guideView.js';
import { fuzzyScoreName, fuzzySearchQuests, fuzzyHighlightRanges, prepareQuest } from '../quest/fuzzy.js';

const RM_URL = 'https://apps.runescape.com/runemetrics/quests?user=';
const TASK_MATCHES_MAX = 8;
const HOVER_MS = 75;
const UPNEXT_MAX = 3;
let goalListSeq = 0;

// the goal planner's chain rows: same marks as the list, with a lock for "not yet"
const CHAIN_STATUS = {
  done: { glyph: '✓', label: 'done' },
  started: { glyph: '▶', label: 'in progress' },
  ready: { glyph: '◆', label: 'ready' },
  unknown: { glyph: '?', label: 'check skills' },
  locked: { glyph: '🔒', label: 'locked' },
  none: { glyph: '○', label: 'to do' },
};

const STATUS = {
  done: { cls: 'is-done', glyph: '✓', label: 'done' },
  started: { cls: 'is-cur', glyph: '▶', label: 'in progress' },
  ready: { cls: 'is-ready', glyph: '◆', label: 'ready' },
  locked: { cls: 'is-bad', glyph: '✕', label: 'locked' },
};

const CHIPS = [
  { key: 'hideDone', label: 'hide done', title: 'hide quests and tiers you have finished', tabs: 'both' },
  { key: 'eligibleOnly', label: 'can do now', title: 'only quests you meet the requirements for (needs a sync)', tabs: 'quests' },
  { key: 'inProgressOnly', label: 'in progress', title: 'only quests you have started', tabs: 'quests' },
  { key: 'queuedOnly', label: 'queued', title: 'only quests pinned to your queue', tabs: 'quests' },
];

const SORTS = [
  ['optimal', 'optimal'],
  ['timeline', 'timeline'],
  ['az', 'a–z'],
];

function h(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null && text !== '') n.textContent = String(text);
  return n;
}

function clear(n) {
  while (n.firstChild) n.removeChild(n.firstChild);
}

function button(cls, text, title) {
  const b = h('button', cls, text);
  b.type = 'button';
  if (title) b.title = title;
  return b;
}

function num(v) {
  const n = Number(v);
  return isFinite(n) ? n : 0;
}

function pct(done, total) {
  if (!(total > 0)) return 0;
  return Math.max(0, Math.min(100, Math.round((done / total) * 100)));
}

function bar(done, total, cls) {
  const wrap = h('span', 'bar' + (cls ? ' ' + cls : ''));
  const fill = h('span', 'bar-fill');
  fill.style.width = pct(done, total) + '%';
  wrap.appendChild(fill);
  return wrap;
}

function badge(kind) {
  const s = STATUS[kind];
  if (!s) return null;
  const b = h('span', 'badge ' + s.cls);
  b.appendChild(h('span', 'badge-glyph', s.glyph));
  b.appendChild(h('span', 'badge-text', s.label));
  return b;
}

function questStatus(q) {
  const s = String(q.status || '').toLowerCase().replace(/[\s_-]+/g, '');
  const done = num(q.done);
  const total = num(q.total);
  let st = 'none';
  if (s === 'done' || s === 'completed' || s === 'complete') st = 'done';
  else if (s === 'started' || s === 'inprogress' || s === 'current') st = 'started';
  else if (s === 'ready' || s === 'eligible' || s === 'cando') st = 'ready';
  else if (s === 'locked' || s === 'blocked' || s === 'ineligible') st = 'locked';
  else if (q.canDo === true) st = 'ready';
  else if (q.canDo === false) st = 'locked';
  if (st !== 'done') {
    if (total > 0 && done >= total) st = 'done';
    else if (done > 0) st = 'started';
  }
  return st;
}

function tierStatus(t) {
  const total = num(t.total);
  const done = num(t.done);
  if (t.total === undefined || t.total === null) return 'unloaded';
  if (total > 0 && done >= total) return 'done';
  if (done > 0) return 'started';
  return 'todo';
}

function isTyping(target) {
  if (!target || !target.tagName) return false;
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable === true;
}

export function createHomeView(containerEl, handlers) {
  const on = handlers || {};
  function call(name) {
    const fn = on[name];
    if (typeof fn !== 'function') return undefined;
    return fn.apply(null, Array.prototype.slice.call(arguments, 1));
  }

  // ---- view state -------------------------------------------------------
  let model = {};
  let tab = 'quests';
  let search = '';
  const filters = { hideDone: false, eligibleOnly: false, inProgressOnly: false, queuedOnly: false, sort: 'optimal' };
  const FILTER_ALIASES = { eligibleOnly: 'canDoNow', inProgressOnly: 'inProgress', queuedOnly: 'queued' };
  let rsnDrawerOpen = null; // null = automatic (open while no name is set)
  let manualOpen = false;
  let manualRsn = '';
  let queueCollapsed = null; // null = automatic: collapse once it is longer than two
  let destroyed = false;
  const areaOpen = {}; // area name -> explicit user choice
  // search index: built once per quest list (each render), reused per keystroke
  let indexRef = null;
  let index = [];
  // title -> { el, sig }: a row is rebuilt only when what it shows changed
  let rowCache = {};
  let hoverTimer = null;
  let hoverTitle = null;
  let upnextSig = null;
  const goalWired = typeof on.onPlanGoal === 'function';
  let goalOpen = false;
  let goalPlan = null;
  let goalReq = 0;
  let goalListRef = null;
  let goalMatches = [];
  let goalActiveIdx = -1;
  let goalSuggestOpen = false;

  // ---- static skeleton --------------------------------------------------
  clear(containerEl);
  containerEl.classList.add('view', 'home');

  const top = h('header', 'home-top');
  const tabs = h('nav', 'tabs');
  tabs.setAttribute('role', 'tablist');
  const tabQuests = button('tab', '', 'quest guides');
  const tabTasks = button('tab', '', 'area tasks (achievement diaries) per area and tier');
  [tabQuests, tabTasks].forEach(function (t) { t.setAttribute('role', 'tab'); });
  const tabQuestsLabel = h('span', 'tab-label', 'quests');
  const tabQuestsCount = h('span', 'tab-count mono');
  const tabTasksLabel = h('span', 'tab-label', 'area tasks');
  const tabTasksCount = h('span', 'tab-count mono');
  tabQuests.appendChild(tabQuestsLabel);
  tabQuests.appendChild(tabQuestsCount);
  tabTasks.appendChild(tabTasksLabel);
  tabTasks.appendChild(tabTasksCount);
  tabs.appendChild(tabQuests);
  tabs.appendChild(tabTasks);
  const settingsBtn = button('icon-btn', '⚙', 'settings');
  settingsBtn.setAttribute('aria-label', 'settings');
  top.appendChild(tabs);
  top.appendChild(settingsBtn);

  const scroll = h('div', 'home-scroll');
  const lead = h('div', 'home-lead');
  const resumeSlot = h('div', 'resume-slot');
  const upnextSlot = h('div', 'upnext-slot');
  const queueSlot = h('div', 'queue-slot');
  lead.appendChild(resumeSlot);
  lead.appendChild(upnextSlot);
  lead.appendChild(queueSlot);

  // goal / prerequisite chain planner: built once, so its input keeps focus across renders
  const goalDrawer = h('section', 'goal-drawer hidden');
  const goalHead = button('goal-head', '', 'plan the prerequisite chain for any quest');
  goalHead.setAttribute('aria-expanded', 'false');
  const goalCaret = h('span', 'caret', '▸');
  const goalHeadSum = h('span', 'goal-head-sum');
  goalHead.appendChild(goalCaret);
  goalHead.appendChild(h('span', 'goal-head-glyph emoji', '🎯'));
  goalHead.appendChild(h('span', 'goal-head-title', 'plan a goal quest'));
  goalHead.appendChild(goalHeadSum);
  const goalBody = h('div', 'goal-body hidden');
  const goalForm = h('div', 'goal-form');
  const goalInput = h('input', 'input goal-input');
  goalInput.type = 'text';
  goalInput.autocomplete = 'off';
  goalInput.spellcheck = false;
  goalInput.placeholder = 'fuzzy search any quest, e.g. temple at, rotm, plagues…';
  goalInput.setAttribute('aria-label', 'goal quest');
  goalInput.setAttribute('aria-autocomplete', 'list');
  const goalOptions = h('datalist');
  goalOptions.id = 'goal-quests-' + (++goalListSeq);
  const goalGo = button('btn btn-primary goal-go', 'plan', 'work out the quests and skills still between you and this quest');
  goalForm.appendChild(goalInput);
  goalForm.appendChild(goalGo);
  goalForm.appendChild(goalOptions);
  const goalSuggest = h('div', 'goal-suggest hidden');
  goalSuggest.setAttribute('role', 'listbox');
  const goalResult = h('div', 'goal-result');
  goalResult.setAttribute('aria-live', 'polite');
  goalBody.appendChild(goalForm);
  goalBody.appendChild(goalSuggest);
  goalBody.appendChild(goalResult);
  goalDrawer.appendChild(goalHead);
  goalDrawer.appendChild(goalBody);
  if (goalWired) lead.appendChild(goalDrawer);

  const tools = h('div', 'home-tools');
  const toolRow = h('div', 'tool-row');
  const searchWrap = h('label', 'search');
  searchWrap.appendChild(h('span', 'search-glyph', '⌕'));
  const searchInput = h('input', 'search-input');
  searchInput.type = 'search';
  searchInput.autocomplete = 'off';
  searchInput.spellcheck = false;
  searchInput.placeholder = 'search quests…';
  searchInput.setAttribute('aria-label', 'search');
  const searchKey = h('kbd', 'kbd search-kbd', '/');
  searchWrap.appendChild(searchInput);
  searchWrap.appendChild(searchKey);

  const syncGroup = h('div', 'sync-group');
  const syncBtn = button('btn sync-btn', '');
  const syncGlyph = h('span', 'sync-glyph', '⟳');
  const syncLabel = h('span', 'sync-label', 'sync');
  syncBtn.appendChild(syncGlyph);
  syncBtn.appendChild(syncLabel);
  const rsnToggle = button('btn rsn-toggle', '▾', 'change your runescape name');
  rsnToggle.setAttribute('aria-label', 'runescape name');
  syncGroup.appendChild(syncBtn);
  syncGroup.appendChild(rsnToggle);
  toolRow.appendChild(searchWrap);
  toolRow.appendChild(syncGroup);

  const rsnDrawer = h('div', 'rsn-drawer hidden');
  const rsnRow = h('div', 'rsn-row');
  const rsnInput = h('input', 'input rsn-input');
  rsnInput.type = 'text';
  rsnInput.autocomplete = 'off';
  rsnInput.spellcheck = false;
  rsnInput.maxLength = 12;
  rsnInput.placeholder = 'runescape name';
  rsnInput.title = 'your in-game name, used to sync live quest progress and skills from WikiSync';
  rsnInput.setAttribute('aria-label', 'runescape name');
  const rsnGo = button('btn btn-primary', '⟳ sync', 'fetch your quest statuses (shift-click forces a fresh fetch)');
  rsnRow.appendChild(rsnInput);
  rsnRow.appendChild(rsnGo);
  const syncStatus = h('div', 'sync-status hidden');
  const syncStatusGlyph = h('span', 'sync-status-glyph');
  const syncStatusText = h('span', 'sync-status-text');
  syncStatus.appendChild(syncStatusGlyph);
  syncStatus.appendChild(syncStatusText);

  const manual = h('div', 'rm-import hidden');
  const manualHead = h('div', 'rm-import-head');
  manualHead.appendChild(h('span', 'badge is-bad', '✕ auto-sync unavailable'));
  manualHead.appendChild(h('span', 'rm-import-title', 'paste it by hand'));
  const manualSteps = h('div', 'rm-import-steps');
  const manualLink = h('a', 'link', '1. open your runemetrics data ↗');
  manualLink.target = '_blank';
  manualLink.rel = 'noopener';
  manualSteps.appendChild(manualLink);
  manualSteps.appendChild(h('span', null, ' — copy the whole page (ctrl+a, ctrl+c) and paste it below.'));
  const manualText = h('textarea', 'input mono rm-import-text');
  manualText.rows = 3;
  manualText.spellcheck = false;
  manualText.placeholder = 'paste the {"quests":[...]} text here';
  const manualRow = h('div', 'rm-import-row');
  const manualGo = button('btn btn-primary', '2. import');
  const manualCancel = button('btn', 'cancel');
  manualRow.appendChild(manualGo);
  manualRow.appendChild(manualCancel);
  manual.appendChild(manualHead);
  manual.appendChild(manualSteps);
  manual.appendChild(manualText);
  manual.appendChild(manualRow);

  rsnDrawer.appendChild(rsnRow);
  rsnDrawer.appendChild(syncStatus);
  rsnDrawer.appendChild(manual);

  const chipRow = h('div', 'chip-row');
  const chipEls = {};
  CHIPS.forEach(function (c) {
    const b = button('chip-toggle', '', c.title);
    b.appendChild(h('span', 'chip-mark'));
    b.appendChild(h('span', 'chip-label', c.label));
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', function () {
      filters[c.key] = !filters[c.key];
      const patch = {};
      patch[c.key] = filters[c.key];
      call('onFilterChange', patch);
      renderTools();
      renderList();
    });
    chipEls[c.key] = b;
    chipRow.appendChild(b);
  });
  const sortWrap = h('label', 'sort');
  sortWrap.appendChild(h('span', 'sort-label', 'sort'));
  const sortSelect = h('select', 'select sort-select');
  sortSelect.title = 'sort order';
  SORTS.forEach(function (s) {
    const o = h('option', null, s[1]);
    o.value = s[0];
    sortSelect.appendChild(o);
  });
  sortWrap.appendChild(sortSelect);
  const listHead = h('div', 'list-head');
  const listCount = h('div', 'list-count');
  listHead.appendChild(listCount);
  listHead.appendChild(sortWrap);

  tools.appendChild(toolRow);
  tools.appendChild(rsnDrawer);
  tools.appendChild(chipRow);
  tools.appendChild(listHead);

  const listStatus = h('div', 'list-status hidden');
  const questList = h('div', 'quest-list');
  const taskList = h('div', 'task-list hidden');

  scroll.appendChild(lead);
  scroll.appendChild(tools);
  scroll.appendChild(listStatus);
  scroll.appendChild(questList);
  scroll.appendChild(taskList);

  containerEl.appendChild(top);
  containerEl.appendChild(scroll);
  const questBanner = createQuestSwitchBanner(containerEl);

  // ---- helpers ----------------------------------------------------------
  function quests() {
    return Array.isArray(model.quests) ? model.quests : [];
  }

  function areas() {
    return Array.isArray(model.areas) ? model.areas : [];
  }

  function questByTitle(title) {
    const list = quests();
    for (let i = 0; i < list.length; i++) if (list[i].title === title) return list[i];
    return null;
  }

  function queueEntries() {
    const out = [];
    (Array.isArray(model.queue) ? model.queue : []).forEach(function (entry) {
      const title = typeof entry === 'string' ? entry : entry && entry.title;
      if (!title) return;
      const q = questByTitle(title) || {};
      const e = typeof entry === 'object' ? entry : {};
      out.push({
        title: title,
        name: e.name || q.name || title,
        done: num(e.done !== undefined ? e.done : q.done),
        total: num(e.total !== undefined ? e.total : q.total),
        status: questStatus({ status: e.status || q.status, done: e.done !== undefined ? e.done : q.done, total: e.total !== undefined ? e.total : q.total }),
      });
    });
    return out;
  }

  function queuedSet() {
    const set = {};
    queueEntries().forEach(function (e) { set[e.title] = true; });
    return set;
  }

  function currentRsn() {
    return rsnInput.value.trim();
  }

  function doSync(force) {
    const rsn = currentRsn();
    if (!rsn) {
      rsnDrawerOpen = true;
      renderTools();
      rsnInput.focus();
      return;
    }
    call('onSyncRsn', rsn, !!force);
  }

  function setLocalTab(next, notify) {
    const t = next === 'tasks' ? 'tasks' : 'quests';
    if (t === tab && !notify) return;
    tab = t;
    if (notify) call('onSelectTab', tab);
    renderTabs();
    renderUpNext();
    paintGoal();
    renderQueue();
    renderTools();
    renderList();
  }

  // ---- render pieces ----------------------------------------------------
  function renderTabs() {
    const isTasks = tab === 'tasks';
    tabQuests.classList.toggle('active', !isTasks);
    tabTasks.classList.toggle('active', isTasks);
    tabQuests.setAttribute('aria-selected', String(!isTasks));
    tabTasks.setAttribute('aria-selected', String(isTasks));

    let qc = model.questCounts;
    if (!qc) {
      const list = quests();
      let done = 0;
      list.forEach(function (q) { if (questStatus(q) === 'done') done++; });
      qc = { done: done, total: list.length };
    }
    tabQuestsCount.textContent = qc.total ? qc.done + '/' + qc.total : '';

    let tc = model.taskCounts;
    if (!tc) {
      let d = 0;
      let t = 0;
      areas().forEach(function (a) {
        (a.tiers || []).forEach(function (tier) { d += num(tier.done); t += num(tier.total); });
      });
      tc = { done: d, total: t };
    }
    tabTasksCount.textContent = tc.total ? tc.done + '/' + tc.total : '';
  }

  function renderResume() {
    clear(resumeSlot);
    let last = model.lastQuest;
    if (typeof last === 'string' && last) {
      const known = questByTitle(last) || {};
      last = { title: last, name: known.name, done: known.done, total: known.total };
    }
    if (!last || !last.title) return;
    const total = num(last.total);
    const done = num(last.done);
    const finished = total > 0 && done >= total;
    const card = h('section', 'resume-card');
    const info = h('div', 'resume-info');
    info.appendChild(h('div', 'eyebrow', finished ? 'last quest · complete' : 'pick up where you left off'));
    info.appendChild(h('div', 'resume-name', last.name || last.title));
    const prog = h('div', 'resume-prog');
    prog.appendChild(bar(done, total));
    const stepNo = last.step !== undefined ? num(last.step) : Math.min(done + 1, total || done + 1);
    prog.appendChild(h('span', 'resume-step mono', total ? (finished ? total + '/' + total + ' steps' : 'step ' + stepNo + ' of ' + total) : 'not started'));
    info.appendChild(prog);
    if (last.stepText && !finished) info.appendChild(h('div', 'resume-peek', last.stepText));
    const go = button('btn btn-primary resume-btn', finished ? '▶ open' : '▶ resume', 'jump straight back into ' + (last.name || last.title));
    go.addEventListener('click', function () { call('onOpenQuest', last.title); });
    card.appendChild(info);
    card.appendChild(go);
    resumeSlot.appendChild(card);
  }

  function renderQueue() {
    clear(queueSlot);
    const entries = queueEntries();
    if (!entries.length || tab === 'tasks') return;
    const collapsed = queueCollapsed === null ? entries.length > 2 : queueCollapsed;
    const box = h('section', 'queue' + (collapsed ? ' collapsed' : ''));
    const headRow = h('div', 'queue-head-row');
    const head = button('queue-head', '', 'show or hide your quest queue');
    head.setAttribute('aria-expanded', String(!collapsed));
    head.appendChild(h('span', 'caret', collapsed ? '▸' : '▾'));
    head.appendChild(h('span', 'queue-title', '★ queue'));
    head.appendChild(h('span', 'queue-count mono', String(entries.length)));
    head.addEventListener('click', function () {
      queueCollapsed = !collapsed;
      renderQueue();
    });
    headRow.appendChild(head);
    const firstOpen = entries.filter(function (e) { return e.status !== 'done'; })[0];
    if (collapsed && firstOpen) {
      const go = button('queue-next', '', 'open the next quest in your queue: ' + firstOpen.name);
      go.appendChild(h('span', 'queue-next-label', 'next'));
      go.appendChild(h('span', 'queue-next-name', firstOpen.name));
      go.appendChild(h('span', 'queue-next-glyph', '▶'));
      go.addEventListener('click', function () { call('onOpenQuest', firstOpen.title); });
      headRow.appendChild(go);
    }
    box.appendChild(headRow);

    if (!collapsed) {
      const list = h('ol', 'queue-list');
      entries.forEach(function (e, i) {
        const li = h('li', 'queue-item');
        li.setAttribute('data-status', e.status);
        const open = button('queue-open', '', 'open ' + e.name);
        open.appendChild(h('span', 'queue-pos mono', String(i + 1)));
        open.appendChild(h('span', 'queue-name', e.name));
        if (e.status === 'done') open.appendChild(h('span', 'queue-state is-done', '✓'));
        else if (e.status === 'started') open.appendChild(h('span', 'queue-state is-cur mono', '▶ ' + e.done + '/' + e.total));
        open.addEventListener('click', function () { call('onOpenQuest', e.title); });
        const up = button('mini-btn', '▲', 'move earlier');
        up.disabled = i === 0;
        up.addEventListener('click', function () { call('onMoveQueue', e.title, -1); });
        const down = button('mini-btn', '▼', 'move later');
        down.disabled = i === entries.length - 1;
        down.addEventListener('click', function () { call('onMoveQueue', e.title, 1); });
        const rm = button('mini-btn mini-remove', '✕', 'remove from queue');
        rm.addEventListener('click', function () { call('onToggleQueue', e.title); });
        li.appendChild(open);
        li.appendChild(up);
        li.appendChild(down);
        li.appendChild(rm);
        list.appendChild(li);
      });
      box.appendChild(list);
    }
    queueSlot.appendChild(box);
  }

  // ---- hover prefetch ---------------------------------------------------
  function hoverStart(title) {
    if (typeof on.onHoverQuest !== 'function' || !title || destroyed) return;
    // pointerenter and mouseenter both arrive for one hover
    if (hoverTimer && hoverTitle === title) return;
    if (hoverTimer) clearTimeout(hoverTimer);
    hoverTitle = title;
    hoverTimer = setTimeout(function () {
      hoverTimer = null;
      if (!destroyed) call('onHoverQuest', title);
    }, HOVER_MS);
  }

  function hoverEnd(title) {
    if (hoverTimer && hoverTitle === title) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
  }

  function prefetchOn(el, title) {
    if (typeof on.onHoverQuest !== 'function') return;
    function start() { hoverStart(title); }
    function end() { hoverEnd(title); }
    el.addEventListener('pointerenter', start);
    el.addEventListener('mouseenter', start);
    el.addEventListener('focusin', start);
    el.addEventListener('pointerleave', end);
    el.addEventListener('mouseleave', end);
    el.addEventListener('focusout', end);
  }

  // ---- continue & up next strip -----------------------------------------
  function lastQuestTitle() {
    const last = model.lastQuest;
    return typeof last === 'string' ? last : last && last.title;
  }

  function upnextCard(kind, entry) {
    const q = questByTitle(entry.title) || {};
    const name = entry.name || q.name || entry.title;
    const card = button('upnext-card', '', (kind === 'progress' ? 'resume ' : 'open ') + name);
    card.setAttribute('data-kind', kind);
    card.appendChild(h('span', 'upnext-glyph', kind === 'progress' ? '▶' : '◆'));
    const main = h('span', 'upnext-main');
    main.appendChild(h('span', 'upnext-name', name));
    if (kind === 'progress') {
      const total = num(entry.total !== undefined ? entry.total : q.total);
      const done = num(entry.done !== undefined ? entry.done : q.done);
      const sub = h('span', 'upnext-sub');
      if (total > 0) {
        sub.appendChild(bar(done, total, 'upnext-bar'));
        sub.appendChild(h('span', 'upnext-prog mono', done + '/' + total));
      } else {
        sub.appendChild(h('span', 'upnext-prog', 'in progress'));
      }
      main.appendChild(sub);
      if (entry.stepText) main.appendChild(h('span', 'upnext-peek', entry.stepText));
    } else {
      const unlocks = entry.unlocks !== undefined ? entry.unlocks : entry.unlockCount;
      let rank = null;
      if (typeof entry.rank === 'number' && isFinite(entry.rank)) rank = entry.rank;
      else if (typeof q.optimalRank === 'number' && isFinite(q.optimalRank)) rank = q.optimalRank + 1;
      const bits = [];
      if (unlocks !== undefined && unlocks !== null) bits.push('unlocks ' + num(unlocks));
      if (rank !== null) bits.push('#' + rank);
      if (bits.length) {
        const b = h('span', 'upnext-badge mono', bits.join(' · '));
        b.title = (unlocks !== undefined && unlocks !== null ? 'finishing it opens ' + num(unlocks) + ' more quest' + (num(unlocks) === 1 ? '' : 's') : '')
          + (rank !== null ? (unlocks !== undefined && unlocks !== null ? ' · ' : '') + 'optimal-order rank ' + rank : '');
        main.appendChild(b);
      }
      if (entry.reason) main.appendChild(h('span', 'upnext-peek', entry.reason));
    }
    card.appendChild(main);
    card.addEventListener('click', function () { call('onOpenQuest', entry.title); });
    prefetchOn(card, entry.title);
    return card;
  }

  function renderUpNext() {
    const lastTitle = lastQuestTitle();
    const valid = function (e) { return e && typeof e === 'object' && e.title; };
    const prog = tab === 'tasks' ? [] : (Array.isArray(model.inProgressCards) ? model.inProgressCards : [])
      .filter(function (e) { return valid(e) && e.title !== lastTitle; }).slice(0, UPNEXT_MAX);
    const recs = tab === 'tasks' ? [] : (Array.isArray(model.recommendations) ? model.recommendations : [])
      .filter(valid).slice(0, UPNEXT_MAX);
    // the strip only changes with its own data: skip the rebuild otherwise
    const sig = JSON.stringify([prog, recs, recs.map(function (e) {
      const q = questByTitle(e.title);
      return q ? [q.name, q.optimalRank] : null;
    }), prog.map(function (e) {
      const q = questByTitle(e.title);
      return q ? [q.name, q.done, q.total] : null;
    })]);
    if (sig === upnextSig) return;
    upnextSig = sig;
    clear(upnextSlot);
    if (!prog.length && !recs.length) return;
    const strip = h('section', 'upnext-strip');
    function group(kind, title, list) {
      if (!list.length) return;
      const g = h('div', 'upnext-group');
      g.setAttribute('data-kind', kind);
      g.appendChild(h('div', 'upnext-group-title', title));
      const cards = h('div', 'upnext-cards');
      list.forEach(function (e) { cards.appendChild(upnextCard(kind, e)); });
      g.appendChild(cards);
      strip.appendChild(g);
    }
    group('progress', '▶ continue', prog);
    group('next', '◆ up next', recs);
    upnextSlot.appendChild(strip);
  }

  // ---- goal / prerequisite chain planner --------------------------------
  function lower(v) {
    return String(v === undefined || v === null ? '' : v).trim().toLowerCase();
  }

  function fillGoalOptions() {
    const list = quests();
    if (goalListRef === list) return;
    goalListRef = list;
    clear(goalOptions);
    const frag = document.createDocumentFragment();
    list.forEach(function (q) {
      if (questStatus(q) === 'done') return;
      const o = h('option');
      o.value = q.name || q.title;
      frag.appendChild(o);
    });
    goalOptions.appendChild(frag);
  }

  function findQuest(text) {
    const want = lower(text);
    const list = quests();
    for (let i = 0; i < list.length; i++) {
      if (lower(list[i].name) === want || lower(list[i].title) === want) return list[i];
    }
    const fuzzy = fuzzySearchQuests(list, text, { limit: 1, preferUnfinished: true, statusOf: questStatus });
    return fuzzy.length ? fuzzy[0].quest : null;
  }

  function appendHighlighted(parent, text, query) {
    const str = String(text || '');
    const ranges = fuzzyHighlightRanges(str, query);
    if (!ranges.length) {
      parent.appendChild(document.createTextNode(str));
      return;
    }
    let pos = 0;
    for (let i = 0; i < ranges.length; i++) {
      const start = ranges[i][0];
      const end = ranges[i][1];
      if (start > pos) parent.appendChild(document.createTextNode(str.slice(pos, start)));
      parent.appendChild(h('mark', 'fuzzy-hl', str.slice(start, end)));
      pos = end;
    }
    if (pos < str.length) parent.appendChild(document.createTextNode(str.slice(pos)));
  }

  function closeGoalSuggest() {
    goalSuggestOpen = false;
    goalMatches = [];
    goalActiveIdx = -1;
    goalSuggest.classList.add('hidden');
    clear(goalSuggest);
  }

  function paintGoalSuggest() {
    clear(goalSuggest);
    const query = goalInput.value.trim();
    if (!goalOpen || !goalSuggestOpen || !query) {
      goalMatches = [];
      goalActiveIdx = -1;
      goalSuggest.classList.add('hidden');
      return;
    }
    goalMatches = fuzzySearchQuests(quests(), query, { limit: 6, preferUnfinished: true, statusOf: questStatus });
    goalSuggest.classList.remove('hidden');
    if (!goalMatches.length) {
      goalActiveIdx = -1;
      goalSuggest.appendChild(h('div', 'goal-suggest-empty', 'no matching quest for “' + query + '”'));
      return;
    }
    if (goalActiveIdx < 0 || goalActiveIdx >= goalMatches.length) goalActiveIdx = 0;
    goalMatches.forEach(function (hit, idx) {
      const st = questStatus(hit.quest);
      const meta = CHAIN_STATUS[st] || CHAIN_STATUS.none;
      const item = button('goal-suggest-item', '', 'plan ' + hit.name);
      item.setAttribute('role', 'option');
      item.setAttribute('data-status', st);
      item.setAttribute('data-active', String(idx === goalActiveIdx));
      item.setAttribute('aria-selected', String(idx === goalActiveIdx));
      item.appendChild(h('span', 'goal-suggest-glyph', meta.glyph));
      const nameSpan = h('span', 'goal-suggest-name');
      appendHighlighted(nameSpan, hit.name, query);
      item.appendChild(nameSpan);
      if (st !== 'none') item.appendChild(h('span', 'goal-suggest-state', meta.label));
      item.addEventListener('mousedown', function (e) {
        e.preventDefault();
        goalInput.value = hit.name;
        closeGoalSuggest();
        planGoal(hit.quest);
      });
      item.addEventListener('mouseenter', function () {
        if (goalActiveIdx === idx) return;
        goalActiveIdx = idx;
        Array.prototype.forEach.call(goalSuggest.children, function (el, j) {
          el.setAttribute('data-active', String(j === idx));
          el.setAttribute('aria-selected', String(j === idx));
        });
      });
      goalSuggest.appendChild(item);
    });
  }

  function goalOf(plan) {
    const g = plan && (plan.goal !== undefined ? plan.goal : plan.goalTitle || plan.title);
    if (!g) return null;
    if (typeof g === 'string') {
      const q = questByTitle(g) || findQuest(g);
      return { title: q ? q.title : g, name: q ? (q.name || q.title) : g };
    }
    if (!g.title && !g.name) return null;
    const q = g.title ? questByTitle(g.title) : null;
    return { title: g.title || g.name, name: g.name || (q && q.name) || g.title, status: g.status, ready: g.ready };
  }

  function chainOf(plan) {
    const raw = plan ? (plan.chain || plan.steps || plan.quests) : null;
    return (Array.isArray(raw) ? raw : []).map(function (e) {
      const c = typeof e === 'string' ? { title: e } : e;
      if (!c || !(c.title || c.name)) return null;
      const title = c.title || c.name;
      const q = questByTitle(title) || {};
      const rawStatus = lower(c.status);
      const status = (rawStatus === 'unknown' || rawStatus === 'unverified')
        ? 'unknown'
        : (c.status !== undefined || c.ready !== undefined
          ? questStatus({ status: c.status, canDo: c.ready, done: c.done, total: c.total })
          : questStatus(q));
      return { title: title, name: c.name || q.name || title, status: status };
    }).filter(Boolean);
  }

  function skillsOf(plan) {
    const raw = plan ? (plan.skills || plan.skillGaps) : null;
    return (Array.isArray(raw) ? raw : []).map(function (s) {
      if (typeof s === 'string') return { text: s };
      if (!s) return null;
      const skill = s.skill || s.name || '';
      const haveRaw = s.have !== undefined ? s.have : s.current !== undefined ? s.current : s.level;
      const needRaw = s.need !== undefined ? s.need : s.required !== undefined ? s.required : s.target;
      if (!skill || needRaw === undefined || needRaw === null) return null;
      const need = num(needRaw);
      if (haveRaw === undefined || haveRaw === null) return { text: skill + ' ' + need };
      const have = num(haveRaw);
      return { text: skill + ' ' + have + '→' + need + ' (+' + Math.max(0, need - have) + ')' };
    }).filter(Boolean);
  }

  function goalQueueTitles(plan) {
    const goal = goalOf(plan);
    const titles = [];
    chainOf(plan).forEach(function (c) {
      if (c.status !== 'done' && titles.indexOf(c.title) === -1) titles.push(c.title);
    });
    if (goal && titles.indexOf(goal.title) === -1) {
      const gq = questByTitle(goal.title);
      if (!(gq && questStatus(gq) === 'done')) titles.push(goal.title);
    }
    return titles;
  }

  function paintGoal() {
    if (!goalWired) return;
    goalDrawer.classList.toggle('hidden', tab === 'tasks');
    goalDrawer.classList.toggle('open', goalOpen);
    goalHead.setAttribute('aria-expanded', String(goalOpen));
    goalCaret.textContent = goalOpen ? '▾' : '▸';
    goalBody.classList.toggle('hidden', !goalOpen);
    if (goalOpen) fillGoalOptions();

    const plan = goalPlan && typeof goalPlan === 'object' ? goalPlan : null;
    const goal = goalOf(plan);
    const chain = chainOf(plan);
    const skills = skillsOf(plan);
    const left = chain.filter(function (c) { return c.status !== 'done'; }).length;
    goalHeadSum.textContent = goal && !plan.loading && !plan.error
      ? goal.name + (left ? ' · ' + left + ' left' : ' · ready')
      : '';
    clear(goalResult);
    if (!plan) return;
    const who = goal ? goal.name : 'that quest';
    if (plan.loading) {
      goalResult.appendChild(h('div', 'goal-status', '… planning the chain to ' + who));
      return;
    }
    if (plan.error) {
      const err = h('div', 'goal-status is-bad');
      err.appendChild(h('span', 'badge is-bad', '✕ error'));
      err.appendChild(document.createTextNode(' ' + plan.error));
      goalResult.appendChild(err);
      return;
    }
    const titleRow = h('div', 'goal-plan-title');
    titleRow.appendChild(h('span', 'goal-plan-name', '🎯 ' + who));
    titleRow.appendChild(h('span', 'goal-plan-left mono', left
      ? left + ' quest' + (left === 1 ? '' : 's') + ' first'
      : skills.length ? 'skills only' : '✓ ready'));
    goalResult.appendChild(titleRow);

    if (!chain.length && !skills.length) {
      goalResult.appendChild(h('div', 'goal-status is-done', '✓ nothing left in the way — ' + who + ' is ready'));
    }
    if (chain.length) {
      const ol = h('ol', 'goal-chain-list');
      chain.forEach(function (c, i) {
        const st = CHAIN_STATUS[c.status] || CHAIN_STATUS.none;
        const li = h('li', 'goal-chain-item');
        li.setAttribute('data-status', c.status);
        const open = button('goal-chain-open', '', 'open ' + c.name);
        open.appendChild(h('span', 'goal-chain-pos mono', String(i + 1)));
        open.appendChild(h('span', 'goal-chain-glyph', st.glyph));
        open.appendChild(h('span', 'goal-chain-name', c.name));
        open.appendChild(h('span', 'goal-chain-state', st.label));
        open.addEventListener('click', function () { call('onOpenQuest', c.title); });
        prefetchOn(open, c.title);
        li.appendChild(open);
        ol.appendChild(li);
      });
      goalResult.appendChild(ol);
    }
    if (skills.length) {
      const pills = h('div', 'goal-skill-pills');
      pills.appendChild(h('span', 'goal-skill-label', 'skills'));
      skills.forEach(function (s) { pills.appendChild(h('span', 'goal-skill mono', s.text)); });
      goalResult.appendChild(pills);
    }
    if (typeof on.onQueueChain === 'function') {
      const titles = goalQueueTitles(plan);
      const q = button('btn goal-queue', '★ queue chain (' + titles.length + ')', 'pin these quests to your queue in this order, goal last');
      q.disabled = !titles.length;
      q.addEventListener('click', function () { call('onQueueChain', titles.slice()); });
      goalResult.appendChild(q);
    }
  }

  function updateGoalPlan(plan) {
    if (destroyed) return;
    goalPlan = plan && typeof plan === 'object' ? plan : null;
    if (goalPlan) goalOpen = true;
    paintGoal();
  }

  function planGoal(chosenQuest) {
    const picked = chosenQuest && typeof chosenQuest === 'object' && (chosenQuest.title || chosenQuest.name) ? chosenQuest : null;
    const text = picked ? (picked.name || picked.title) : goalInput.value.trim();
    if (!text) { goalInput.focus(); return; }
    const q = picked || findQuest(text);
    const title = q ? q.title : text;
    const name = q ? (q.name || q.title) : text;
    if (q) goalInput.value = name;
    closeGoalSuggest();
    const req = ++goalReq;
    const goal = { title: title, name: name };
    // loading goes up first: the handler may answer synchronously through updateGoalPlan()
    goalPlan = { goal: goal, loading: true };
    goalOpen = true;
    paintGoal();
    let res;
    try { res = call('onPlanGoal', name, title); } catch (e) {
      updateGoalPlan({ goal: goal, error: (e && e.message) || 'could not plan that quest' });
      return;
    }
    if (res && typeof res.then === 'function') {
      res.then(function (v) {
        if (req === goalReq && v && typeof v === 'object') updateGoalPlan(v);
      }, function (err) {
        if (req === goalReq) updateGoalPlan({ goal: goal, error: String((err && err.message) || err || 'could not plan that quest') });
      });
    } else if (res && typeof res === 'object') {
      updateGoalPlan(res);
    }
  }

  function renderTools() {
    const isTasks = tab === 'tasks';
    searchInput.placeholder = isTasks ? 'search area tasks…' : 'search quests…';
    searchKey.classList.toggle('hidden', !!searchInput.value);

    CHIPS.forEach(function (c) {
      const el = chipEls[c.key];
      const on2 = !!filters[c.key];
      el.classList.toggle('hidden', isTasks && c.tabs === 'quests');
      el.classList.toggle('active', on2);
      el.setAttribute('aria-pressed', String(on2));
      el.firstChild.textContent = on2 ? '✓' : '';
    });
    sortWrap.classList.toggle('hidden', isTasks);
    if (sortSelect.value !== filters.sort) sortSelect.value = filters.sort;

    // sync button + drawer
    const sync = model.sync || {};
    const state = sync.state || 'idle';
    const rsn = currentRsn();
    syncBtn.setAttribute('data-state', state);
    syncBtn.disabled = state === 'syncing';
    rsnGo.disabled = state === 'syncing';
    if (state === 'syncing') { syncGlyph.textContent = '…'; syncLabel.textContent = 'syncing'; }
    else if (state === 'ok') { syncGlyph.textContent = '✓'; syncLabel.textContent = 'synced'; }
    else if (state === 'error') { syncGlyph.textContent = '✕'; syncLabel.textContent = 'retry'; }
    else { syncGlyph.textContent = '⟳'; syncLabel.textContent = 'sync'; }
    syncBtn.title = rsn
      ? (state === 'error' ? 'sync failed — click to retry for ' + rsn : 'sync quest statuses for ' + rsn + ' (shift-click forces a fresh fetch)')
      : 'set your runescape name to sync quest statuses';

    const drawerOpen = rsnDrawerOpen === null ? (!rsn || manualOpen) : (rsnDrawerOpen || manualOpen);
    rsnDrawer.classList.toggle('hidden', !drawerOpen);
    rsnToggle.textContent = drawerOpen ? '▴' : '▾';
    rsnToggle.setAttribute('aria-expanded', String(drawerOpen));

    const msg = sync.message || '';
    syncStatus.classList.toggle('hidden', !msg);
    syncStatus.setAttribute('data-state', state);
    syncStatusGlyph.textContent = state === 'ok' ? '✓' : state === 'error' ? '✕' : state === 'syncing' ? '…' : '·';
    syncStatusText.textContent = msg;

    manual.classList.toggle('hidden', !manualOpen);
    if (manualOpen) {
      const who = manualRsn || rsn;
      manualLink.href = RM_URL + encodeURIComponent(who);
    }
  }

  function matchesSearch(text, needle) {
    return !needle || String(text || '').toLowerCase().indexOf(needle) !== -1;
  }

  function sortQuests(list) {
    const mode = filters.sort;
    if (mode === 'az') {
      return list.slice().sort(function (a, b) {
        return String(a.name || a.title).localeCompare(String(b.name || b.title));
      });
    }
    const key = mode === 'timeline' ? 'timelineRank' : 'optimalRank';
    const ranked = list.some(function (q) { return typeof q[key] === 'number'; });
    if (!ranked) return list; // the caller already ordered it
    return list
      .map(function (q, i) { return { q: q, i: i }; })
      .sort(function (a, b) {
        const ra = typeof a.q[key] === 'number' ? a.q[key] : Infinity;
        const rb = typeof b.q[key] === 'number' ? b.q[key] : Infinity;
        return ra === rb ? a.i - b.i : ra - rb;
      })
      .map(function (x) { return x.q; });
  }

  function rankText(q) {
    const rankKey = filters.sort === 'timeline' ? 'timelineRank' : filters.sort === 'optimal' ? 'optimalRank' : null;
    // the rank is a zero-based sort key; people count from 1
    return rankKey && typeof q[rankKey] === 'number' && isFinite(q[rankKey]) ? String(q[rankKey] + 1) : '';
  }

  // the cached row when nothing it shows has changed, a fresh one otherwise
  function cachedRow(q, st, queued) {
    const sig = [st, queued ? 1 : 0, rankText(q), q.name || '', q.meta || '', num(q.done), num(q.total)].join('\u0001');
    const hit = rowCache[q.title];
    if (hit && hit.sig === sig) return hit.el;
    const el = questRow(q, st, queued);
    rowCache[q.title] = { el: el, sig: sig };
    return el;
  }

  function questRow(q, st, queued) {
    const row = h('div', 'q-row quest-row');
    row.setAttribute('data-status', st);
    const open = button('q-open', '', 'open ' + (q.name || q.title));
    const rank = rankText(q);
    if (rank) open.appendChild(h('span', 'q-rank mono', rank));
    const main = h('span', 'q-main');
    main.appendChild(h('span', 'q-name', q.name || q.title));
    if (q.meta) main.appendChild(h('span', 'q-meta', q.meta));
    const total = num(q.total);
    const done = num(q.done);
    if (st === 'started' && total > 0) {
      const prog = h('span', 'q-prog');
      prog.appendChild(bar(done, total));
      prog.appendChild(h('span', 'q-prog-label mono', done + '/' + total));
      main.appendChild(prog);
    }
    open.appendChild(main);
    const b = badge(st);
    if (b) open.appendChild(b);
    open.addEventListener('click', function () { call('onOpenQuest', q.title); });

    const star = button('star' + (queued ? ' active' : ''), queued ? '★' : '☆', queued ? 'remove from your queue' : 'add to your queue');
    star.setAttribute('aria-pressed', String(queued));
    star.setAttribute('aria-label', queued ? 'remove from queue' : 'add to queue');
    star.addEventListener('click', function () { call('onToggleQueue', q.title); });

    row.appendChild(open);
    row.appendChild(star);
    prefetchOn(row, q.title);
    return row;
  }

  // lower-cased search text and status per quest, once per quest list
  function questIndex() {
    const list = quests();
    if (indexRef === list && index.length === list.length) return index;
    indexRef = list;
    const seen = {};
    index = list.map(function (q) {
      seen[q.title] = true;
      const displayName = q.name || String(q.title || '').replace(/\/Quick guide$/i, '');
      return { q: q, hay: (displayName + ' ' + q.title).toLowerCase(), prep: prepareQuest(displayName), st: questStatus(q) };
    });
    // rows of quests that left the list
    Object.keys(rowCache).forEach(function (t) { if (!seen[t]) delete rowCache[t]; });
    return index;
  }

  function renderQuests() {
    clear(questList);
    const needle = search.trim().toLowerCase();
    const all = quests();
    const idx = questIndex();
    const queued = queuedSet();
    const shown = [];
    idx.forEach(function (x) {
      const q = x.q;
      const st = x.st;
      let score = 0;
      if (needle) {
        score = fuzzyScoreName(needle, x.prep);
        if (score <= 0 && x.hay.indexOf(needle) !== -1) score = 500;
        if (score <= 0) return;
      }
      const isQueued = !!(q.queued || queued[q.title]);
      if (filters.hideDone && st === 'done') return;
      if (filters.eligibleOnly && !(st === 'ready' || st === 'started' || (q.canDo === true && st !== 'done'))) return;
      if (filters.inProgressOnly && st !== 'started') return;
      if (filters.queuedOnly && !isQueued) return;
      shown.push({ q: q, st: st, queued: isQueued, score: score });
    });

    const baseOrder = sortQuests(shown.map(function (x) { return x.q; }));
    const byTitle = {};
    shown.forEach(function (x) { byTitle[x.q.title] = x; });
    const order = needle
      ? baseOrder.slice().sort(function (a, b) { return byTitle[b.title].score - byTitle[a.title].score; })
      : baseOrder;

    clear(listCount);
    if (all.length) {
      listCount.appendChild(h('span', 'mono', shown.length === all.length ? String(all.length) : shown.length + ' of ' + all.length));
      listCount.appendChild(h('span', null, shown.length === all.length ? ' quests' : ' quests shown'));
    }
    const frag = document.createDocumentFragment();
    order.forEach(function (q) {
      const x = byTitle[q.title];
      frag.appendChild(cachedRow(q, x.st, x.queued));
    });
    questList.appendChild(frag);

    if (!shown.length && all.length) {
      const empty = h('div', 'empty');
      empty.appendChild(h('div', 'empty-title', needle ? 'no quests match “' + search.trim() + '”' : 'nothing left under these filters'));
      const anyFilter = filters.hideDone || filters.eligibleOnly || filters.inProgressOnly || filters.queuedOnly;
      if (anyFilter || needle) {
        const reset = button('btn', 'clear search and filters');
        reset.addEventListener('click', function () {
          search = '';
          searchInput.value = '';
          filters.hideDone = filters.eligibleOnly = filters.inProgressOnly = filters.queuedOnly = false;
          call('onFilterChange', { hideDone: false, eligibleOnly: false, inProgressOnly: false, queuedOnly: false, search: '' });
          renderTools();
          renderList();
        });
        empty.appendChild(reset);
      }
      questList.appendChild(empty);
    }
  }

  function areaCard(area, needle) {
    const tiers = Array.isArray(area.tiers) ? area.tiers : [];
    const loaded = area.loaded !== undefined ? !!area.loaded : tiers.some(function (t) { return t.total !== undefined && t.total !== null; });
    let done = 0;
    let total = 0;
    let tiersDone = 0;
    tiers.forEach(function (t) {
      done += num(t.done);
      total += num(t.total);
      if (tierStatus(t) === 'done') tiersDone++;
    });
    if (area.done !== undefined) done = num(area.done);
    if (area.total !== undefined) total = num(area.total);
    const complete = loaded && tiers.length > 0 && tiersDone === tiers.length;

    const areaHit = matchesSearch(area.name, needle);
    const matches = [];
    if (needle) {
      tiers.forEach(function (t) {
        (t.tasks || []).forEach(function (k) {
          if (matchesSearch((k.name || '') + ' ' + (k.description || ''), needle)) matches.push({ tier: t.name, task: k });
        });
      });
    }
    if (!areaHit && !matches.length) return null;
    if (filters.hideDone && complete && !matches.length) return { hidden: true };

    const started = done > 0 && !complete;
    const open = areaOpen[area.name] !== undefined ? areaOpen[area.name] : (started || !!needle || !!area.error || !!area.loading);

    const card = h('section', 'area' + (open ? ' open' : ''));
    card.setAttribute('data-status', complete ? 'done' : started ? 'started' : loaded ? 'todo' : 'unloaded');
    const head = h('div', 'area-head');
    const toggle = button('area-toggle', '', (open ? 'collapse ' : 'expand ') + area.name);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.appendChild(h('span', 'caret', open ? '▾' : '▸'));
    toggle.appendChild(h('span', 'area-name', area.name));
    if (complete) toggle.appendChild(h('span', 'badge is-done', '✓ done'));
    if (loaded) {
      toggle.appendChild(bar(done, total, 'area-bar'));
      toggle.appendChild(h('span', 'area-count mono', done + '/' + total));
    } else {
      toggle.appendChild(h('span', 'area-count area-unloaded', 'not loaded'));
    }
    toggle.addEventListener('click', function () {
      areaOpen[area.name] = !open;
      renderList();
    });
    const reload = button('mini-btn area-reload', area.loading ? '…' : loaded ? '↻' : 'load', loaded ? 'reload this area from the wiki' : 'load this area from the wiki');
    reload.disabled = !!area.loading;
    reload.addEventListener('click', function () { call('onReloadArea', area.name); });
    head.appendChild(toggle);
    head.appendChild(reload);
    card.appendChild(head);

    if (open) {
      const body = h('div', 'area-body');
      const row = h('div', 'tiers');
      tiers.forEach(function (t) {
        const st = tierStatus(t);
        if (filters.hideDone && st === 'done' && !needle) return;
        const pill = button('tier');
        pill.setAttribute('data-status', st);
        pill.title = st === 'unloaded'
          ? 'open ' + t.name + ' ' + area.name + ' tasks'
          : t.name + ' ' + area.name + ': ' + num(t.done) + ' of ' + num(t.total) + ' tasks done';
        const line = h('span', 'tier-line');
        line.appendChild(h('span', 'tier-glyph', st === 'done' ? '✓' : st === 'started' ? '▶' : '○'));
        line.appendChild(h('span', 'tier-name', String(t.name || '').toLowerCase()));
        pill.appendChild(line);
        const meter = h('span', 'tier-meter');
        meter.appendChild(bar(num(t.done), num(t.total), 'tier-bar'));
        meter.appendChild(h('span', 'tier-count mono', st === 'unloaded' ? '–' : num(t.done) + '/' + num(t.total)));
        pill.appendChild(meter);
        pill.addEventListener('click', function () { call('onOpenTask', area.name, t.name); });
        row.appendChild(pill);
      });
      body.appendChild(row);
      if (area.error) {
        const err = h('div', 'area-error');
        err.appendChild(h('span', 'badge is-bad', '✕ error'));
        err.appendChild(h('span', null, ' ' + area.error));
        body.appendChild(err);
      }
      matches.slice(0, TASK_MATCHES_MAX).forEach(function (m) {
        const mrow = button('task-match' + (m.task.done ? ' done' : ''), '', m.task.description || '');
        mrow.appendChild(h('span', 'task-match-glyph', m.task.done ? '✓' : '○'));
        mrow.appendChild(h('span', 'task-match-tier', String(m.tier || '').toLowerCase()));
        mrow.appendChild(h('span', 'task-match-name', m.task.name));
        mrow.addEventListener('click', function () { call('onOpenTask', area.name, m.tier); });
        body.appendChild(mrow);
      });
      if (matches.length > TASK_MATCHES_MAX) body.appendChild(h('div', 'task-match-more', 'and ' + (matches.length - TASK_MATCHES_MAX) + ' more'));
      card.appendChild(body);
    }
    return { el: card, loaded: loaded };
  }

  function renderTasks() {
    clear(taskList);
    const needle = search.trim().toLowerCase();
    const list = areas();
    let shown = 0;
    let hidden = 0;
    let missing = 0;
    const frag = document.createDocumentFragment();
    list.forEach(function (area) {
      const tiers = Array.isArray(area.tiers) ? area.tiers : [];
      const loaded = area.loaded !== undefined ? !!area.loaded : tiers.some(function (t) { return t.total !== undefined && t.total !== null; });
      if (!loaded) missing++;
      const res = areaCard(area, needle);
      if (!res) return;
      if (res.hidden) { hidden++; return; }
      shown++;
      frag.appendChild(res.el);
    });

    if (missing) {
      const bar2 = h('div', 'task-tools');
      bar2.appendChild(h('span', 'task-tools-text', needle
        ? 'searching task names in loaded areas only.'
        : missing + ' area' + (missing === 1 ? '' : 's') + ' not loaded yet.'));
      const all = button('btn', 'load all', "fetch every area's tasks from the wiki, so counts and search cover them all");
      all.addEventListener('click', function () { call('onLoadAllTasks'); });
      bar2.appendChild(all);
      taskList.appendChild(bar2);
    }
    taskList.appendChild(frag);
    clear(listCount);
    if (list.length) {
      listCount.appendChild(h('span', 'mono', shown === list.length ? String(list.length) : shown + ' of ' + list.length));
      listCount.appendChild(h('span', null, shown === list.length ? ' areas' : ' areas shown'));
    }
    if (!shown) {
      const empty = h('div', 'empty');
      empty.appendChild(h('div', 'empty-title', !list.length ? 'no areas to show yet'
        : needle ? 'no areas or loaded tasks match “' + search.trim() + '”'
        : hidden ? 'every loaded area is done — turn off “hide done” to see them' : 'no areas to show'));
      taskList.appendChild(empty);
    }
  }

  function renderList() {
    const keep = scroll.scrollTop;
    const isTasks = tab === 'tasks';
    questList.classList.toggle('hidden', isTasks);
    taskList.classList.toggle('hidden', !isTasks);
    const status = model.status || '';
    listStatus.classList.toggle('hidden', !status);
    listStatus.textContent = status;
    if (isTasks) renderTasks();
    else renderQuests();
    scroll.scrollTop = keep;
  }

  function render(next) {
    if (destroyed) return;
    if (next) model = next;
    if (model.tab === 'tasks' || model.tab === 'quests') tab = model.tab;
    if (model.filters && typeof model.filters === 'object') {
      ['hideDone', 'eligibleOnly', 'inProgressOnly', 'queuedOnly'].forEach(function (k) {
        const alias = FILTER_ALIASES[k];
        if (model.filters[k] !== undefined) filters[k] = !!model.filters[k];
        else if (alias && model.filters[alias] !== undefined) filters[k] = !!model.filters[alias];
      });
      const s = model.filters.sort;
      if (s === 'optimal' || s === 'timeline' || s === 'az') filters.sort = s;
    }
    if (typeof model.search === 'string' && document.activeElement !== searchInput) {
      search = model.search;
      searchInput.value = search;
    }
    if (typeof model.rsn === 'string' && document.activeElement !== rsnInput) rsnInput.value = model.rsn;
    // a new model may carry new statuses in the same array: re-index once here, not per keystroke
    indexRef = null;
    if (model.goalPlan !== undefined) goalPlan = model.goalPlan && typeof model.goalPlan === 'object' ? model.goalPlan : null;
    renderTabs();
    renderResume();
    renderUpNext();
    paintGoal();
    renderQueue();
    renderTools();
    renderList();
  }

  // ---- events -----------------------------------------------------------
  tabQuests.addEventListener('click', function () { setLocalTab('quests', true); });
  tabTasks.addEventListener('click', function () { setLocalTab('tasks', true); });
  settingsBtn.addEventListener('click', function () { call('onOpenSettings'); });

  searchInput.addEventListener('input', function () {
    search = searchInput.value;
    searchKey.classList.toggle('hidden', !!search);
    call('onFilterChange', { search: search });
    renderList();
  });
  searchInput.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (searchInput.value) {
        searchInput.value = '';
        search = '';
        call('onFilterChange', { search: '' });
        renderTools();
        renderList();
      } else {
        searchInput.blur();
      }
      e.stopPropagation();
    }
  });

  sortSelect.addEventListener('change', function () {
    filters.sort = sortSelect.value;
    call('onFilterChange', { sort: filters.sort });
    renderList();
  });

  syncBtn.addEventListener('click', function (e) {
    const state = (model.sync && model.sync.state) || 'idle';
    doSync(e.shiftKey || state === 'error');
  });
  rsnGo.addEventListener('click', function (e) { doSync(e.shiftKey); });
  rsnInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') doSync(e.shiftKey);
    if (e.key === 'Escape') rsnInput.blur();
  });
  rsnInput.addEventListener('input', function () { renderTools(); });
  rsnToggle.addEventListener('click', function () {
    const isOpen = !rsnDrawer.classList.contains('hidden');
    rsnDrawerOpen = !isOpen;
    if (isOpen) manualOpen = false;
    renderTools();
    if (!isOpen) rsnInput.focus();
  });

  manualGo.addEventListener('click', function () {
    const text = manualText.value.trim();
    if (!text) { manualText.focus(); return; }
    call('onManualRmImport', text);
  });
  manualCancel.addEventListener('click', function () {
    manualOpen = false;
    manualText.value = '';
    renderTools();
  });

  goalHead.addEventListener('click', function () {
    goalOpen = !goalOpen;
    if (!goalOpen) closeGoalSuggest();
    paintGoal();
    if (goalOpen) goalInput.focus();
  });
  goalGo.addEventListener('click', function () { planGoal(); });
  goalInput.addEventListener('input', function () {
    goalSuggestOpen = true;
    goalActiveIdx = 0;
    paintGoalSuggest();
  });
  goalInput.addEventListener('focus', function () {
    if (goalInput.value.trim()) {
      goalSuggestOpen = true;
      paintGoalSuggest();
    }
  });
  goalInput.addEventListener('blur', function () { closeGoalSuggest(); });
  goalInput.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowDown') {
      if (!goalSuggestOpen && goalInput.value.trim()) {
        goalSuggestOpen = true;
        goalActiveIdx = 0;
        paintGoalSuggest();
      } else if (goalMatches.length) {
        goalActiveIdx = (goalActiveIdx + 1) % goalMatches.length;
        paintGoalSuggest();
      }
      e.preventDefault();
      return;
    }
    if (e.key === 'ArrowUp') {
      if (goalMatches.length) {
        goalActiveIdx = (goalActiveIdx - 1 + goalMatches.length) % goalMatches.length;
        paintGoalSuggest();
      }
      e.preventDefault();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (goalSuggestOpen && goalActiveIdx >= 0 && goalMatches[goalActiveIdx]) {
        planGoal(goalMatches[goalActiveIdx].quest);
      } else {
        planGoal();
      }
      return;
    }
    if (e.key === 'Escape') {
      e.stopPropagation();
      if (goalSuggestOpen) closeGoalSuggest();
      else if (goalInput.value) goalInput.value = '';
      else goalInput.blur();
    }
  });

  // a settings sheet or item popup on top owns the keyboard
  function modalOpen() {
    const sheet = document.getElementById('settings-modal');
    if (sheet && !sheet.classList.contains('hidden')) return true;
    const pop = document.getElementById('item-popup');
    if (pop && !pop.classList.contains('hidden')) return true;
    return !!document.querySelector('.modal:not(.hidden)');
  }

  function onSlashKey(e) {
    if (e.key !== '/' || e.ctrlKey || e.altKey || e.metaKey) return;
    if (modalOpen()) return;
    if (isTyping(e.target)) return;
    if (containerEl.classList.contains('hidden') || containerEl.offsetParent === null) return;
    e.preventDefault();
    focusSearch();
  }
  document.addEventListener('keydown', onSlashKey);

  // ---- public api -------------------------------------------------------
  function focusSearch() {
    searchInput.focus();
    searchInput.select();
  }

  function showManualRmImport(show, rsn) {
    manualOpen = !!show;
    if (typeof rsn === 'string') manualRsn = rsn;
    if (!show) manualText.value = '';
    renderTools();
    if (show) {
      const keep = scroll.scrollTop;
      manualText.focus();
      scroll.scrollTop = keep;
    }
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    document.removeEventListener('keydown', onSlashKey);
    if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null; }
    questBanner.hide();
  }

  renderTabs();
  renderTools();

  return {
    render: render,
    destroy: destroy,
    setTab: function (t) { setLocalTab(t, false); },
    focusSearch: focusSearch,
    showManualRmImport: showManualRmImport,
    updateGoalPlan: updateGoalPlan,
    showQuestSwitchBanner: questBanner.show,
    hideQuestSwitchBanner: questBanner.hide,
  };
}
