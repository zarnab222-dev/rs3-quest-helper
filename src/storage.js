// Core state (prefs, progress, queue, notes) is a few KB and written synchronously on
// every change; wiki caches (up to 30 parsed guides) live under CACHE_KEY and are
// written at most once per CACHE_DELAY_MS, so a step tick never re-serializes them.
export const KEY = 'rs3qh-bespoke-state-v2';
export const CACHE_KEY = 'rs3qh-bespoke-caches-v2';
export const CACHE_DELAY_MS = 400;
const dirtyCacheWriters = new Set();
let pagehideHooked = false;
function hookPagehide() {
  if (pagehideHooked || typeof globalThis.addEventListener !== 'function') return;
  pagehideHooked = true;
  globalThis.addEventListener('pagehide', () => { for (const write of [...dirtyCacheWriters]) write(); });
}
const defaults = {
  rsn: '', hideDone: false, eligibleOnly: false, inProgressOnly: false, queuedOnly: false,
  sort: 'optimal', theme: 'dark', floors: 'us', overlayPos: 'tc', overlayBg: 'solid', overlayScale: 100,
  appScale: 100, autoArm: true, assistOn: true, autoOn: true, overlayOn: true, gatherWatch: true,
  compactMode: false, voiceEnabled: false, voiceRate: 1.1,
  visionBridge: false, visionIntervalMs: 2500, lookaheadAutoSkip: true, visionStrictMode: false, watchdogBridge: true,
};
export const VISION_INTERVAL = Object.freeze({ min: 1500, max: 6000 });
function clampPrefs(prefs) {
  const ms = Number(prefs.visionIntervalMs);
  prefs.visionIntervalMs = Number.isFinite(ms)
    ? Math.min(VISION_INTERVAL.max, Math.max(VISION_INTERVAL.min, Math.round(ms))) : defaults.visionIntervalMs;
  return prefs;
}
const dict = value => !!value && typeof value === 'object' && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const safe = key => typeof key === 'string' && !['__proto__','constructor','prototype'].includes(key);
const emptyProgress = () => ({ done: {}, items: {} });

const owns = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const validTitle = value => typeof value === 'string' && value.trim() ? value : null;

function trimGuides(caches) {
  if (!dict(caches.guides)) return;
  const entries = Object.entries(caches.guides);
  if (entries.length <= 30) return;
  entries.reverse().sort((a, b) => (b[1]?.ts || 0) - (a[1]?.ts || 0));
  for (const [key] of entries.slice(30)) delete caches.guides[key];
}
function normalize(value) {
  const caches = dict(value.caches) ? value.caches : {};
  trimGuides(caches);
  return { version: 2, updatedAt: Number(value.updatedAt) || 0,
    prefs: clampPrefs({ ...defaults, ...(dict(value.prefs) ? value.prefs : {}) }), progress: dict(value.progress) ? value.progress : {},
    queue: Array.isArray(value.queue) ? [...new Set(value.queue.filter(safe))] : [],
    notes: dict(value.notes) ? value.notes : {}, lastQuest: validTitle(value.lastQuest),
    caches };
}
function read(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function migrate() {
  const prefs = { ...read('rs3qh-prefs-v1') };
  if (prefs.guideScale != null && prefs.appScale == null) prefs.appScale = prefs.guideScale;
  const auto = read('rs3qh-auto-v1');
  if (typeof auto === 'boolean') prefs.autoOn = auto;
  const state = normalize({ prefs, progress: read('rs3qh-progress-v2') });
  for (const [ns, key] of [['runemetrics','rs3qh-rm-v2'],['rmlevels','rs3qh-rmlevels-v1']]) {
    const entry = read(key);
    if (ns === 'runemetrics' && !state.prefs.rsn && validTitle(entry?.name)) state.prefs.rsn = entry.name;
    if (entry && safe(entry.name)) state.caches[ns] = { [entry.name.toLowerCase()]: { ts: entry.ts, val: entry } };
  }
  for (const [ns,id,key,field] of [
    ['index','quests','rs3qh-index-v1','list'], ['orders','optimal','rs3qh-order-v1','rank'], ['orders','timeline','rs3qh-timeline-v2','rank']
  ]) {
    const entry = read(key);
    if (entry?.[field]) bucket(state.caches, ns)[id] = { ts: entry.ts, val: entry[field] };
  }
  for (const [ns,key] of [['guides','rs3qh-guides-v11'],['tasks','rs3qh-tasks-v1'],['fullimg','rs3qh-fullimg-v1']]) {
    const entries = Object.entries(read(key) || {}).filter(([name,entry]) => safe(name) && entry?.data);
    if (entries.length) state.caches[ns] = Object.fromEntries(entries.map(([name,entry]) => [name,{ts:entry.ts,val:entry.data}]));
  }
  trimGuides(state.caches);
  return state;
}

export function encodeProgress(obj) {
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(obj || {}));
    return 'RS3QH1:' + btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
  } catch { return ''; }
}
export function decodeProgress(code) {
  try {
    const text = code.trim();
    if (!text.startsWith('RS3QH1:')) return null;
    const bytes = Uint8Array.from(atob(text.slice(7)), c => c.charCodeAt(0));
    const obj = JSON.parse(new TextDecoder().decode(bytes));
    return dict(obj) ? obj : null;
  } catch { return null; }
}
function bucket(map, key, make = () => ({})) {
  if (!safe(key)) throw TypeError('invalid map key');
  if (!owns(map, key) || !dict(map[key])) map[key] = make();
  return map[key];
}
export function mergeProgress(target, incoming) {
  let count = 0;
  for (const [title, progress] of Object.entries(incoming || {})) {
    if (!safe(title) || !dict(progress)) continue;
    const quest = bucket(target, title, emptyProgress);
    let touched = false;
    for (const field of ['done','items']) {
      const map = bucket(quest, field);
      if (!dict(progress[field])) continue;
      for (const [key, value] of Object.entries(progress[field])) {
        if (safe(key) && value && !(owns(map,key) && map[key])) {
          map[key] = true;
          touched = true;
        }
      }
    }
    if (touched) count++;
  }
  return count;
}
export function applyProgressRemovals(progress, removals) {
  for (const removal of Array.isArray(removals) ? removals : []) {
    if (!Array.isArray(removal)) continue;
    const [title, field, key] = removal;
    if (!safe(title) || !owns(progress, title)) continue;
    if (removal.length === 1) delete progress[title];
    else if ((field === 'items' || field === 'done') && safe(key) && dict(progress[title]?.[field])) {
      delete progress[title][field][key];
    }
  }
}
export function describeProgressKeys(keys) {
  const tiers = keys.filter(key => key.startsWith('tasks:')).length;
  const quests = keys.length - tiers;
  const parts = [];
  if (quests || !tiers) parts.push(quests + (quests === 1 ? ' quest' : ' quests'));
  if (tiers) parts.push(tiers + (tiers === 1 ? ' task tier' : ' task tiers'));
  return parts.join(' and ');
}

// Union two cache maps entry by entry, keeping the newer timestamp.
function mergeCaches(base, extra) {
  const out = {};
  for (const source of [base, extra]) {
    if (!dict(source)) continue;
    for (const [ns, entries] of Object.entries(source)) {
      if (!safe(ns) || !dict(entries)) continue;
      const target = bucket(out, ns);
      for (const [key, hit] of Object.entries(entries)) {
        if (safe(key) && (!owns(target, key) || (hit?.ts || 0) >= (target[key]?.ts || 0))) target[key] = hit;
      }
    }
  }
  trimGuides(out);
  return out;
}
const hasEntries = value => dict(value) && Object.keys(value).length > 0;

export function createStore(apiClient) {
  const local = read(KEY);
  const storedCaches = read(CACHE_KEY);
  let state = dict(local) ? normalize(local) : migrate();
  // Pre-split snapshots kept caches inline in KEY; fold them in so nothing is lost.
  const inlineCaches = dict(local) && hasEntries(local.caches);
  const migrateCaches = inlineCaches || (!dict(local) && hasEntries(state.caches));
  if (dict(storedCaches)) state.caches = mergeCaches(storedCaches, migrateCaches ? state.caches : null);
  let timer, initPromise, cacheTimer = null, cachesDirty = false, replaceCachesOnWrite = false;
  let serverLoaded = false;
  let saves = Promise.resolve();
  let removals = Array.isArray(local?.pendingSync?.removals) ? local.pendingSync.removals : [];
  let replacement = local?.pendingSync?.replace === true ? {} : null;
  const writer = Math.random().toString(36).slice(2);
  const listeners = new Set();
  function persist() {
    const { caches, ...core } = state;
    const localState = replacement || removals.length
      ? { ...core, pendingSync: { writer, replace: !!replacement, removals } }
      : core;
    const text = JSON.stringify(localState);
    try { localStorage.setItem(KEY, text); }
    catch {
      // Quota pressure from wiki caches must not displace quest progress.
      try { localStorage.removeItem(CACHE_KEY); localStorage.setItem(KEY, text); markCaches(); } catch {}
    }
  }
  function writeCaches() {
    clearTimeout(cacheTimer);
    cacheTimer = null;
    dirtyCacheWriters.delete(writeCaches);
    if (!cachesDirty) return true;
    cachesDirty = false;
    const replace = replaceCachesOnWrite;
    replaceCachesOnWrite = false;
    let toWrite = state.caches;
    if (!replace) {
      const disk = read(CACHE_KEY);
      if (dict(disk)) {
        toWrite = mergeCaches(disk, state.caches);
        state.caches = toWrite;
      }
    }
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(toWrite));
      return true;
    } catch {
      /* caches are refetchable */
      return false;
    }
  }
  // Coalesce: the first dirtying change arms one timer; later ones ride it.
  function markCaches() {
    cachesDirty = true;
    dirtyCacheWriters.add(writeCaches);
    hookPagehide();
    if (cacheTimer == null) cacheTimer = setTimeout(writeCaches, CACHE_DELAY_MS);
  }
  if (migrateCaches) {
    cachesDirty = true;
    const migrated = writeCaches();
    // Only drop legacy inline caches from KEY once CACHE_KEY persisted cleanly.
    if (inlineCaches && migrated) persist();
  }
  function flush() {
    writeCaches();
    if (timer == null) return saves;
    clearTimeout(timer);
    timer = null;
    const { caches, ...synced } = state;
    const snapshot = JSON.parse(JSON.stringify(synced));
    const removed = [...removals];
    const replace = replacement;
    saves = saves.catch(() => {}).then(async () => {
      const pending = new Set(removals);
      const toSend = removed.filter(removal => pending.has(removal));
      if (replace && replacement === replace) snapshot.forceReplace = true;
      if (toSend.length) snapshot.progressRemovals = toSend;
      await apiClient.saveState(snapshot);
      const sent = new Set(toSend);
      removals = removals.filter(removal => !sent.has(removal));
      if (replacement === replace) replacement = null;
      if ((snapshot.forceReplace || sent.size) && read(KEY)?.pendingSync?.writer === writer) persist();
    });
    return saves;
  }
  function notify() { for (const fn of listeners) fn(state); }
  function publish() {
    persist();
    clearTimeout(timer);
    timer = null;
    if (serverLoaded && apiClient?.isCompanionAvailable?.()) {
      timer = setTimeout(() => flush().catch(() => {}), 400);
    }
    notify();
  }
  function changed() { state.updatedAt = Math.max(Date.now(), state.updatedAt + 1); publish(); }
  function quest(title) {
    const p = bucket(state.progress, title, emptyProgress);
    bucket(p, 'done');
    bucket(p, 'items');
    return p;
  }
  function mark(title, field, keys, on) {
    const values = quest(title)[field];
    for (const key of keys) {
      if (!safe(key)) continue;
      if (on) values[key] = true;
      else {
        delete values[key];
        removals.push([title, field, key]);
      }
    }
    changed();
  }
  async function initialize() {
    const previous = state.updatedAt;
    serverLoaded = false;
    try {
      if (apiClient?.checkHealth) await apiClient.checkHealth();
      if (apiClient?.isCompanionAvailable?.()) {
        const remote = await apiClient.loadState();
        serverLoaded = dict(remote);
        if (serverLoaded && !replacement) {
          const next = normalize(remote);
          applyProgressRemovals(next.progress, removals);
          const preferRemote = next.updatedAt > state.updatedAt || (!local && !state.updatedAt && Object.keys(next.progress).length);
          if (preferRemote && previous === state.updatedAt) {
            mergeProgress(next.progress, state.progress);
            next.caches = state.caches;
            state = next;
          } else {
            mergeProgress(state.progress, next.progress);
          }
        }
      }
    } catch { /* offline startup uses the existing local snapshot */ }
    if (!state.updatedAt) state.updatedAt = Date.now();
    publish();
    return state;
  }
  return {
    flush,
    init: () => initPromise ||= initialize(),
    reconnect: initialize,
    getState: () => state, getPrefs: () => state.prefs,
    updatePrefs(patch) { state.prefs = clampPrefs({ ...state.prefs, ...patch }); changed(); },
    getProgress(title) {
      const p = owns(state.progress, title) && state.progress[title];
      return { done: dict(p?.done) ? p.done : {}, items: dict(p?.items) ? p.items : {} };
    },
    setStepDone: (title,key,on) => mark(title,'done',[key],on),
    setStepsDoneBulk: (title,keys,on) => mark(title,'done',keys,on),
    setItemChecked: (title,name,on) => mark(title,'items',[name.trim().toLowerCase()],on),
    clearQuestProgress(title) { delete state.progress[title]; removals.push([title]); changed(); },
    getQueue: () => [...state.queue],
    setQueue(titles) {
      if (!Array.isArray(titles)) return;
      state.queue = [...new Set(titles.filter(safe))];
      changed();
    },
    toggleQueue(title) {
      if (!safe(title)) return false;
      const add = !state.queue.includes(title);
      state.queue = add ? [...state.queue,title] : state.queue.filter(t => t !== title);
      changed();
      return add;
    },
    moveQueue(title, delta) {
      const i = state.queue.indexOf(title);
      if (i < 0 || !Number.isInteger(delta)) return;
      state.queue.splice(i,1);
      state.queue.splice(Math.max(0, Math.min(state.queue.length, i+delta)),0,title);
      changed();
    },
    getNote: title => owns(state.notes,title) ? state.notes[title] : '',
    setNote(title, text) { if (safe(title)) { state.notes[title] = text; changed(); } },
    getLastQuest: () => state.lastQuest,
    setLastQuest(title) { state.lastQuest = validTitle(title); changed(); },
    getCache(ns, key, ttlMs = Infinity) {
      if (!owns(state.caches,ns)) return null;
      const hit = state.caches[ns]?.[key];
      return hit && Date.now() - hit.ts <= ttlMs ? hit.val : null;
    },
    setCache(ns,key,val) {
      if (!safe(ns) || !safe(key)) return;
      const entries = bucket(state.caches, ns);
      delete entries[key];
      entries[key] = { ts: Date.now(), val };
      if (ns === 'guides') trimGuides(state.caches);
      markCaches();
      notify();
    },
    clearCaches() { state.caches = {}; replaceCachesOnWrite = true; cachesDirty = true; writeCaches(); notify(); },
    exportStateJson: () => JSON.stringify(state,null,2),
    importStateJson(jsonStr) {
      let value;
      try { value = JSON.parse(jsonStr, (key, v) => safe(key) ? v : undefined); }
      catch { return false; }
      if (!dict(value) || !dict(value.progress)) return false;
      if (['prefs','notes','caches'].some(key => owns(value, key) && !dict(value[key]))) return false;
      if (owns(value, 'queue') && !(Array.isArray(value.queue) && value.queue.every(safe))) return false;
      replacement = {};
      removals = [];
      state = normalize(value);
      replaceCachesOnWrite = true;
      markCaches();
      changed();
      return state;
    },
    encodeProgress, decodeProgress, mergeProgress(target,incoming) {
      const count = mergeProgress(target,incoming);
      if (target === state.progress && count) changed();
      return count;
    }, describeProgressKeys,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
