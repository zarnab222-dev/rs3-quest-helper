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
 *
 * returns { render(model), setTab(tab), focusSearch(), showManualRmImport(show, rsn),
 *           showQuestSwitchBanner(event, onSwitch, opts?), hideQuestSwitchBanner(), destroy() }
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

const RM_URL = 'https://apps.runescape.com/runemetrics/quests?user=';
const TASK_MATCHES_MAX = 8;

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
  const queueSlot = h('div', 'queue-slot');
  lead.appendChild(resumeSlot);
  lead.appendChild(queueSlot);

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

  function questRow(q, st, queued) {
    const row = h('div', 'q-row');
    row.setAttribute('data-status', st);
    const open = button('q-open', '', 'open ' + (q.name || q.title));
    const rankKey = filters.sort === 'timeline' ? 'timelineRank' : filters.sort === 'optimal' ? 'optimalRank' : null;
    // the rank is a zero-based sort key; people count from 1
    if (rankKey && typeof q[rankKey] === 'number' && isFinite(q[rankKey])) open.appendChild(h('span', 'q-rank mono', String(q[rankKey] + 1)));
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
    return row;
  }

  function renderQuests() {
    clear(questList);
    const needle = search.trim().toLowerCase();
    const all = quests();
    const queued = queuedSet();
    const shown = [];
    all.forEach(function (q) {
      const st = questStatus(q);
      const isQueued = !!(q.queued || queued[q.title]);
      if (!matchesSearch((q.name || '') + ' ' + q.title, needle)) return;
      if (filters.hideDone && st === 'done') return;
      if (filters.eligibleOnly && !(st === 'ready' || st === 'started' || (q.canDo === true && st !== 'done'))) return;
      if (filters.inProgressOnly && st !== 'started') return;
      if (filters.queuedOnly && !isQueued) return;
      shown.push({ q: q, st: st, queued: isQueued });
    });

    const order = sortQuests(shown.map(function (x) { return x.q; }));
    const byTitle = {};
    shown.forEach(function (x) { byTitle[x.q.title] = x; });

    clear(listCount);
    if (all.length) {
      listCount.appendChild(h('span', 'mono', shown.length === all.length ? String(all.length) : shown.length + ' of ' + all.length));
      listCount.appendChild(h('span', null, shown.length === all.length ? ' quests' : ' quests shown'));
    }
    const frag = document.createDocumentFragment();
    order.forEach(function (q) {
      const x = byTitle[q.title];
      frag.appendChild(questRow(q, x.st, x.queued));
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
    renderTabs();
    renderResume();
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
    // the toast is the only thing here that runs a timer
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
    showQuestSwitchBanner: questBanner.show,
    hideQuestSwitchBanner: questBanner.hide,
  };
}
