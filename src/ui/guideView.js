/**
 * guideView.js — the lean-back quest guide: pinned hero step card, prep
 * checklist, notes, sectioned step list, bottom control dock, item popup.
 *
 *   const guide = createGuideView(document.getElementById('view-guide'), handlers);
 *   guide.render(model);
 *
 * handlers (all optional):
 *   onBackHome()
 *   onToggleStep(step, done)          step = the object from model.sections[].steps[]
 *   onToggleSub(step, subIdx, done)
 *   onAdvance()   onUndo()   onCompleteAll()   onResetQuest()
 *   onCompleteUpTo(step, info)        "tick up to here": mark every step BEFORE `step` done so it
 *                                     becomes the current one. info = { index, count, steps, keys }
 *                                     — the not-yet-done earlier steps, in order. the "✓ here"
 *                                     button only exists when this handler is wired.
 *   onToggleOverlay()   onToggleAssist()   onToggleAuto()   onToggleCompact()
 *   onSpeakCurrent()   onScanBackpack()
 *   onToggleItem(name, checked)        name = the item's own name, without its quantity ("Rope")
 *   onOpenMap(pins, activeIdx, title)  pins = [{ x, y, plane, mapId }]
 *   onOpenItemInfo(pageName)
 *   onSaveNote(text, questTitle)       may return a promise; rejection shows "not saved".
 *                                      questTitle is the quest the edit was typed on — a debounced
 *                                      save can land after the view moved to another quest
 *   onOpenSettings()
 *   onOpenNextQueued(title)
 *   onOverlayPosChange(pos)            'tc' | 'tl' | 'tr' | 'bc' | 'free'
 *   onOverlayFreePos(fx, fy)           fractions 0..1 of the game screen
 *   onToggleVision()                   the dock "vision" toggle (gemini flash screen bridge). the
 *                                      button only exists when this handler is wired or the model
 *                                      carries visionOn / visionAvailable
 *   onScanVisionNow()                  "↻ check now" in the auto-progress inspector: one frame, now
 *   onUndoAutoAdvance(decision)        "↶ undo" on the auto reason strip; falls back to onUndo()
 *   onCopyWatchdogPack()               "⚡ watchdog 3d" in the quick kit (and the inspector)
 *   onCopyBankQuery()                  "🏦 bank query" in the quick kit: copy a RuneQL / bank
 *                                      search query for every missing item
 *   onLoadGePrices()                   first open of "💰 ge list" (and its ↻). may return a promise
 *                                      of / or a geShopping object; otherwise stream it with
 *                                      updateGeShopping(). the copy handlers may return false (or a
 *                                      promise of false) to show "copy failed"
 *   onQueueNextQuest(title)            "★ queue" next to "start next quest" on the completion card
 *   itemPopupEl                        optional element (default: #item-popup)
 *
 * model (every field optional):
 *   title, name            quest id / display name
 *   wikiUrl                link target for the "wiki" button
 *   isTasks                area-task tier (hides assist / auto / scan)
 *   sections   [{ title, needed?: [string], images?: [Image], steps: [Step] }]
 *              (or a flat `steps: [Step]`)
 *   currentIndex           flat index of the current step; default = first not done;
 *                          -1 or >= step count means the quest is complete
 *   compactMode, overlayOn, assistOn, autoOn      booleans
 *   overlayPos             'tc' | 'tl' | 'tr' | 'bc' | 'free'
 *   overlayFree            { fx, fy }
 *   loading                true while the guide is being fetched; false with no steps shows
 *                          "no steps parsed" and a wiki link instead of the loading line
 *   items      [{ name, qty?, label?, group?, checked?, scan?, count?, page?, plain?, duringQuest? }]
 *              a bare "3 Rope" string (or name) is read as { name: 'Rope', qty: 3, label: '3 Rope' }
 *              group: 'required' | 'teleports' | 'combat' | 'recommended' | 'during'
 *              scan:  'ok' | 'missing' | 'unknown'
 *   itemGroups { required, teleports, combat, recommended, obtainedDuring }  — the
 *              groupQuestItems() buckets (strings or item objects); used when items is absent
 *   checkedItems  { [name]: true } | [name]   ticks for items without their own `checked`;
 *                                             names are matched case-insensitively
 *   requirements [{ text, met? }]      chips in the prep drawer. met: true | false, or the
 *                                      reqState() strings 'met' | 'unmet' | 'unknown'
 *   rewards    [string], claim: string (area tasks)
 *   prepOpen               force the prep drawer open / closed
 *   canScan, scanning, scanStatus
 *   note                   personal note text for this quest
 *   nextQuest  { title, name? } | null    shown on the completion card
 *   ttsAvailable           false hides the speak button
 *   status                 one-line status message under the hero card
 *   visionOn, visionAvailable    vision bridge state; visionAvailable false (no api key)
 *                                disables the dock toggle unless vision is on
 *   visionOption     { index, text, speaker? } | null   the dialogue option the vision bridge read
 *                    off the screen. index is the 1-based number on the keycap ([2]); a 0 is
 *                    read as 0-based. `key` (a display string) wins over index when present
 *   lastAutoDecision { fromIdx, toIdx, source, confidence, reason, skippedCount, ts } | null
 *                    toIdx = flat index of the step that became current (>= step count when the
 *                    auto-advance finished the quest). the reason strip shows for 30s after ts,
 *                    and only while that step is still the current one
 *                    confidence 0..1 (or 0..100); source 'dialog' | 'chat' | 'vision' | 'lookahead' | …
 *   bridgeStatus     { running, busy, calls, advances, avgLatencyMs, lastScreenType, lastReason,
 *                      alt1?: { dialog, chat }, recentLog: [{ ts, source, confidence, reason }] } | null
 *                    alt1.dialog / alt1.chat light the inspector's reader pills; without them the
 *                    pills follow the assist telemetry
 *   the five bridge fields can also be streamed with updateBridgeState(state) — same keys,
 *   only the ones present change — without re-rendering the step list
 *   watchdogSummary  { triggers?, coords?, inv? }   counts for the quick-kit watchdog tooltip
 *   prepMissingCount number   the bank-query pill; default = prep items not yet ticked or seen
 *   geShopping       { loading?, error?, rows?: [{ name, qty?, price? | unitPrice?, priceFormatted?,
 *                      total? | lineTotal?, totalFormatted? }], total?, totalFormatted? } | null
 *                    the inline ge list; stream it with updateGeShopping(geShopping)
 *   nextQuest.queued true hides the completion card's "★ queue" button
 *   the quick-kit bar shows on quest guides (not area tasks) when one of its handlers is wired
 *
 * Step  { key?, text, links?: [{ label, page }], done?, actionType? | type?, chat?, chatSteps?,
 *         teleports?: [string | { label }], fairyCodes?: [string], combatWarning?,
 *         maps?: [Pin], note?, images?: [Image],
 *         navigation?: { primaryPin, fromPrev: { dir, arrow, tiles }, fairyRingInfo: [{ code, name }],
 *                        nearestTeleports: [{ kind, name, code?, hotkey?, tiles, bearing }] }
 *                      the computeStepNavigation() shape; drives the hero route strip and the
 *                      one-chip route hint on step rows (bearing = { dir } or a plain 'SW')
 *         sub? | subs?: [{ text, links?, chat?, maps?, done? }],
 *         task?: { name, description?, reqs?: [{ text, met? }], notes?, page?, members? } }
 *         this is the enrichStep() shape from the parser, taken as-is.
 *         actionType: 'talk' | 'teleport' | 'combat' | 'item' | 'puzzle' | 'travel' | 'generic'
 *         (inferred from the text when absent)
 *         chatSteps: [{ num, text, isAny?, isAccept? } | { option, text } | number | string]
 * Image { file?, src?, caption? }    src: http(s) or a same-origin /api/ url (the companion's
 *                                    /api/wiki-image proxy); anything else is dropped
 *
 * telemetry for updateAssistTelemetry(tel):
 *   the assist controller's telemetry object, taken as-is:
 *   { running, auto, state: 'paused'|'watching'|'matched', statusText, matchedOptionIdx,
 *     matchedOptionText, chainIndex, lastAutoTick }      chainIndex is 0-based into chatSteps
 *   also accepted: state 'off'|'ticked'|'error', option, text, message, label
 *
 * scan results for updateScanResults(results, statusText?):
 *   [{ name, state, count? }]  or  { [name]: 'ok'|'missing'|'unknown' | { state, count? } }
 *   names are matched to prep items case-insensitively, by the item's name without its quantity
 *
 * item popup data for showItemPopup(data):
 *   { title, page?, url?, loading?, error?, image?, intro?, paragraphs?: [string],
 *     recipe?: { mats: [string], skill?, level? }, shops?: [{ text, lock? }],
 *     actions?: [{ label, onClick }] }
 *
 * returns { render(model), updateAssistTelemetry(tel), updateScanResults(results),
 *           updateBridgeState({ bridgeStatus?, visionOption?, lastAutoDecision?, visionOn?, visionAvailable? }),
 *           showItemPopup(data), hideItemPopup(), scrollToCurrent(),
 *           openJumpBar(focusFilter?), closeJumpBar(),
 *           showQuestSwitchBanner(event, onSwitch, opts?), hideQuestSwitchBanner(),
 *           flushPendingNote(), patchSteps(updates), updateGeShopping(geShopping), destroy() }
 *
 * patchSteps(updates)  fast tick path: [{ key | index, done }] (or { steps: [...], currentIndex? },
 *                      or nothing to re-read model.isStepDone) re-paints only the step rows,
 *                      section counts, header and hero that changed. falls back to a list rebuild
 *                      when a section would open / close or the step filter is on. the overrides
 *                      last until the next render()
 * updateGeShopping(g)  paints the ge list in place; the step list is not touched
 *
 * flushPendingNote()   saves a note edit that is still waiting on its debounce, to the quest it
 *                      was typed on. call it before leaving the view; render() does it by itself
 *                      when the model moves to another quest
 * destroy()            saves any pending note, then drops every document / window listener and timer
 *
 * showQuestSwitchBanner(event, onSwitch, opts?)
 *   event    { kind: 'started' | 'completed', questTitle, questName } — the
 *            autoQuestDetect event, taken as-is
 *   onSwitch called with the event when "▶ open" is clicked
 *   opts     { timeoutMs }  auto-dismiss delay, default 60000; 0 keeps it up
 *   returns false (and shows nothing) when the event has no name or names the
 *   quest that is already open
 *
 * in-view keys: "/" opens the jump bar and focuses the step filter; esc in the
 * filter clears it, then closes the bar.
 */

const WIKI = 'https://runescape.wiki/w/';

const TYPES = {
  talk: { label: 'talk', glyph: '💬', tone: 'info' },
  teleport: { label: 'teleport', glyph: '✦', tone: 'cur' },
  combat: { label: 'combat', glyph: '⚔', tone: 'bad' },
  item: { label: 'item', glyph: '◈', tone: 'plain' },
  puzzle: { label: 'puzzle', glyph: '❖', tone: 'plain' },
  goto: { label: 'go to', glyph: '➜', tone: 'plain' },
  step: { label: 'step', glyph: '•', tone: 'plain' },
  task: { label: 'task', glyph: '☑', tone: 'plain' },
};

const GROUPS = [
  { key: 'required', label: 'required', counts: true },
  { key: 'teleports', label: 'teleports', counts: true },
  { key: 'combat', label: 'combat', counts: true },
  { key: 'recommended', label: 'recommended', counts: false },
  { key: 'during', label: 'obtained during quest', counts: false },
];

const SCAN = {
  ok: { cls: 'is-done', text: '✓ ok', title: 'found in your backpack' },
  missing: { cls: 'is-bad', text: '✕ missing', title: 'not found in your backpack' },
  unknown: { cls: 'is-warn', text: '? check', title: 'could not tell — check by hand' },
};

const TICK_FLASH_MS = 2500;
// how long the "⚡ auto · why" strip (and its undo) stays after an auto-advance
const AUTO_REASON_MS = 30000;
const BRIDGE_LOG_ROWS = 8;
const BRIDGE_KEYS = ['bridgeStatus', 'visionOption', 'lastAutoDecision', 'visionOn', 'visionAvailable'];

// source of an auto-progress observation -> short badge word
const SOURCES = {
  dialog: 'dialog', dialogue: 'dialog', 'alt1-dialog': 'dialog', alt1: 'dialog', assist: 'dialog',
  chat: 'chat', chatbox: 'chat', 'alt1-chat': 'chat',
  watchdog: 'watchdog', wikisync: 'wikisync',
  vision: 'vision', gemini: 'vision', bridge: 'vision', flash: 'vision',
  lookahead: 'skip', skip: 'skip',
  error: 'error',
};

function confPct(v) {
  const n = Number(v);
  if (v === null || v === undefined || v === '' || !isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n <= 1 ? n * 100 : n)));
}

function clockTime(ts) {
  const n = Number(ts);
  if (!isFinite(n) || n <= 0) return '';
  const d = new Date(n);
  function two(x) { return (x < 10 ? '0' : '') + x; }
  return two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds());
}

function sourceWord(src) {
  const s = lower(src);
  return SOURCES[s] || (s ? s.slice(0, 10) : 'auto');
}

function optionKey(opt) {
  if (!opt) return '';
  if (opt.key !== undefined && opt.key !== null && String(opt.key) !== '') return String(opt.key);
  const n = Number(opt.index);
  if (!isFinite(n) || n < 0) return '';
  return String(n < 1 ? n + 1 : n);
}

const POSITIONS = [
  ['tc', 'top'],
  ['tl', 'top-left'],
  ['tr', 'top-right'],
  ['bc', 'bottom'],
  ['free', 'free…'],
];

// fairy-ring codes (A-D, I-L, P-S) and "<Place> lodestone" phrases get an inline pill
const CODE_RE = /\b([A-D][IJKL][PQRS])\b|((?:[A-Z][A-Za-z'’-]+ ){1,3}[Ll]odestone)\b/g;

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

// http(s), or a same-origin companion endpoint such as /api/wiki-image?file=…
// (never "//host", javascript:, data: or any other scheme)
function safeUrl(url) {
  const s = String(url || '').trim();
  if (/^https?:\/\//i.test(s)) return s;
  if (/^\.?\/api\/[^\s\\]*$/.test(s)) return s;
  return '';
}

// requirement state: true / 'met', false / 'unmet', anything else is unknown
function metState(v) {
  if (v === true) return true;
  if (v === false) return false;
  const t = String(v === undefined || v === null ? '' : v).toLowerCase();
  if (t === 'met') return true;
  if (t === 'unmet') return false;
  return null;
}

function lower(v) {
  return String(v === undefined || v === null ? '' : v).trim().toLowerCase();
}

function hasQty(q) {
  return q !== undefined && q !== null && String(q) !== '';
}

// "3 Rope", "3x Rope", "3 × Rope", "Rope x3" -> { qty: '3', name: 'Rope' };
// "5 or more planks" and "3rd age amulet" are left alone
function splitQty(text) {
  const t = String(text || '').trim();
  let m = /^(\d[\d,]*)(?:\s*[x×])?\s+(\S.*)$/.exec(t);
  if (m && !/^(?:or|to|more|of|and|x|×|[-–—+\/])(?:\s|$)/i.test(m[2])) return { qty: m[1], name: m[2].trim() };
  m = /^(.*\S)\s*[x×]\s*(\d[\d,]*)$/.exec(t);
  if (m) return { qty: m[2], name: m[1].trim() };
  return null;
}

// one prep entry -> { name, qty, label, page, key, legacyKey, … }. key is the
// lower-cased name without its quantity: the same key storage ticks and
// backpack scan results use. legacyKey is the old "3 rope" spelling.
function normItem(entry) {
  const it = typeof entry === 'string' ? { name: entry } : Object.assign({}, entry);
  if (!it.name && it.text && !it.plain) it.name = it.text;
  if (it.plain || !it.name) return it;
  const raw = String(it.name).trim();
  const split = hasQty(it.qty) ? null : splitQty(raw);
  if (split) {
    it.name = split.name;
    it.qty = split.qty;
  } else {
    it.name = raw;
  }
  if (!it.label) it.label = raw;
  if (!it.page) it.page = it.name;
  it.key = lower(it.name);
  it.legacyKey = lower(raw);
  return it;
}

function wikiPageUrl(page) {
  return WIKI + encodeURIComponent(String(page || '').replace(/ /g, '_'));
}

function wikiImageUrl(file, width) {
  return WIKI + 'Special:FilePath/' + encodeURIComponent(String(file || '').replace(/ /g, '_')) + (width ? '?width=' + width : '');
}

function oneLine(text, max) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s;
}

function inferType(step) {
  if (step.task) return 'task';
  const explicit = String(step.actionType || step.type || '').toLowerCase().replace(/[\s_-]+/g, '');
  if (explicit === 'goto' || explicit === 'go' || explicit === 'walk' || explicit === 'travel') return 'goto';
  if (explicit === 'generic') return 'step';
  if (TYPES[explicit]) return explicit;
  const t = String(step.text || '');
  if (/\b(kill|defeat|fight|attack|slay)\b/i.test(t)) return 'combat';
  if (/^\s*(talk|speak)\b/i.test(t)) return 'talk';
  if ((step.teleports && step.teleports.length) || /\b(teleport|lodestone|fairy ring|spirit tree)\b/i.test(t)) return 'teleport';
  if ((step.chatSteps && step.chatSteps.length) || step.chat || /\b(talk|speak) to\b/i.test(t)) return 'talk';
  if (/\b(puzzle|solve|riddle|combination|lever|pattern)\b/i.test(t)) return 'puzzle';
  if (/\b(use|take|pick up|grab|collect|buy|make|craft|give|search|equip|wield|wear|withdraw|mine|chop|cook|smith|fish)\b/i.test(t)) return 'item';
  return 'goto';
}

function normChat(step) {
  let raw = step.chatSteps;
  if (!raw || !raw.length) {
    const chat = Array.isArray(step.chat) ? step.chat.join('•') : step.chat;
    raw = chat ? String(chat).split(/\s*[\/•·,>→]\s*/).filter(Boolean) : [];
  }
  return raw.map(function (c, i) {
    if (c && typeof c === 'object') {
      const text = String(c.text || c.label || c.title || '');
      let key = c.num !== undefined && c.num !== null ? c.num : c.option !== undefined ? c.option : c.n !== undefined ? c.n : c.key !== undefined ? c.key : c.index;
      if (key === undefined || key === null) {
        if (c.isAny) return { key: 'any', text: '' };
        if (c.isAccept) return { key: '✓', text: text };
        key = i + 1;
      }
      return { key: String(key), text: /^any$/i.test(text) ? '' : text };
    }
    const s = String(c).trim();
    if (/^(\d+|[✓✔~?]|any)$/i.test(s)) return { key: s, text: '' };
    return { key: String(i + 1), text: s };
  });
}

function stepSubs(step) {
  return step.sub || step.subs || [];
}

function isTyping(target) {
  if (!target || !target.tagName) return false;
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable === true;
}

// ---- route / teleport helpers ---------------------------------------------
const COMPASS = {
  N: 'north', NE: 'north-east', E: 'east', SE: 'south-east',
  S: 'south', SW: 'south-west', W: 'west', NW: 'north-west',
};

// each network gets its own glyph, so the kind never rides on colour
const TELE_KINDS = {
  lodestone: { glyph: '✦', word: 'lodestone' },
  fairy_ring: { glyph: '❀', word: 'fairy ring' },
  spirit_tree: { glyph: '♣', word: 'spirit tree' },
  hub: { glyph: '⌂', word: 'teleport' },
};

function stepNav(step) {
  const n = step && step.navigation;
  return n && typeof n === 'object' ? n : null;
}

function teleKey(t) {
  return t ? String(t.kind || '') + '|' + String(t.code || t.name || t.label || '') : '';
}

function bearingDir(t) {
  const b = t && t.bearing;
  const dir = typeof b === 'string' ? b : b && b.dir;
  return dir ? String(dir).toUpperCase() : '';
}

function walkText(tiles, dir) {
  const n = Math.round(num(tiles));
  if (!n || dir === 'HERE') return 'here';
  return n + 't' + (dir ? ' ' + dir : '');
}

function walkWords(tiles, dir) {
  const n = Math.round(num(tiles));
  if (!n || dir === 'HERE') return 'you arrive right on the spot';
  return 'then go about ' + n + ' tile' + (n === 1 ? '' : 's') + (COMPASS[dir] ? ' ' + COMPASS[dir] : '');
}

// { glyph, name, key, walk, title } for one nearestTeleports entry
function describeTeleport(t, short) {
  const meta = TELE_KINDS[t.kind] || { glyph: '✦', word: 'teleport' };
  const dir = bearingDir(t);
  let name = String(t.name || '');
  let key = '';
  let keyFirst = false;
  let spoken;
  if (t.kind === 'lodestone') {
    key = t.hotkey ? String(t.hotkey) : '';
    spoken = 'teleport to the ' + name + ' lodestone' + (key ? ' (lodestone key ' + key + ')' : '');
    if (!short) name += ' Lodestone';
  } else if (t.kind === 'fairy_ring') {
    key = t.code ? String(t.code) : '';
    keyFirst = true;
    spoken = 'take fairy ring ' + key + (name ? ' to ' + name : '');
  } else if (t.kind === 'spirit_tree') {
    spoken = 'take a spirit tree to ' + name;
    name += short ? ' tree' : ' Spirit Tree';
  } else {
    if (!name) name = String(t.label || t.summary || 'teleport').replace(/\s*\(\d+t [A-Z]+\)\s*$/, '');
    spoken = 'teleport to ' + name;
  }
  // a fairy ring named by the guide has no measured walk unless it is also a nearest teleport
  const measured = t.tiles !== undefined && t.tiles !== null;
  return {
    kind: TELE_KINDS[t.kind] ? t.kind : 'other',
    glyph: meta.glyph,
    name: name,
    key: key,
    keyFirst: keyFirst,
    walk: measured ? walkText(t.tiles, dir) : '',
    title: spoken + (measured ? ', ' + walkWords(t.tiles, dir) : ''),
  };
}

// a runner-up teleport earns a pill only when it is a real alternative: about
// as close as the nearest one, or the lodestone you can always fall back on
// when the nearest is a fairy ring or spirit tree
function worthSecond(first, second) {
  if (first.kind !== 'lodestone' && second.kind === 'lodestone') return true;
  const a = num(first.tiles);
  return num(second.tiles) <= Math.max(a * 2, a + 60);
}

/**
 * The "quest detected in chat" toast, shared by the guide and home views.
 *   const banner = createQuestSwitchBanner(viewEl);
 *   banner.show({ kind, questTitle, questName }, onSwitch, { timeoutMs });
 */
export function createQuestSwitchBanner(hostEl) {
  const el = h('div', 'quest-toast hidden');
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  const glyph = h('span', 'quest-toast-glyph', '✦');
  glyph.setAttribute('aria-hidden', 'true');
  const text = h('div', 'quest-toast-text');
  const label = h('div', 'quest-toast-label');
  const name = h('div', 'quest-toast-name');
  text.appendChild(label);
  text.appendChild(name);
  const openBtn = button('btn btn-small btn-primary quest-toast-open', '', 'open this quest guide');
  openBtn.appendChild(h('span', 'btn-glyph', '▶'));
  openBtn.appendChild(h('span', null, 'open'));
  const closeBtn = button('icon-btn quest-toast-close', '✕', 'dismiss');
  closeBtn.setAttribute('aria-label', 'dismiss');
  el.appendChild(glyph);
  el.appendChild(text);
  el.appendChild(openBtn);
  el.appendChild(closeBtn);
  hostEl.appendChild(el);

  let timer = null;
  let timeoutMs = 0;
  let current = null;
  let onSwitchFn = null;

  function stopTimer() {
    if (timer) { clearTimeout(timer); timer = null; }
  }

  function startTimer() {
    stopTimer();
    if (timeoutMs > 0) timer = setTimeout(hide, timeoutMs);
  }

  function hide() {
    stopTimer();
    current = null;
    onSwitchFn = null;
    el.classList.add('hidden');
  }

  function show(event, onSwitch, opts) {
    const ev = event && typeof event === 'object' ? event : { questName: event };
    const questName = String(ev.questName || ev.name || ev.questTitle || ev.title || '').replace(/\/Quick guide$/i, '').trim();
    if (!questName) return false;
    current = ev;
    onSwitchFn = typeof onSwitch === 'function' ? onSwitch : null;
    const completed = String(ev.kind || '').toLowerCase() === 'completed';
    el.setAttribute('data-kind', completed ? 'completed' : 'started');
    glyph.textContent = completed ? '✓' : '✦';
    label.textContent = completed ? 'detected quest completed' : 'detected quest started';
    name.textContent = questName;
    name.title = questName;
    openBtn.classList.toggle('hidden', !onSwitchFn);
    const t = opts && opts.timeoutMs !== undefined ? Number(opts.timeoutMs) : 60000;
    timeoutMs = isFinite(t) && t > 0 ? t : 0;
    // re-adding the node restarts the slide-in when a second quest is detected
    el.classList.remove('hidden');
    hostEl.appendChild(el);
    startTimer();
    return true;
  }

  openBtn.addEventListener('click', function () {
    const ev = current;
    const fn = onSwitchFn;
    hide();
    if (fn) fn(ev);
  });
  closeBtn.addEventListener('click', hide);
  // do not let it vanish from under the pointer
  el.addEventListener('mouseenter', stopTimer);
  el.addEventListener('mouseleave', function () { if (current) startTimer(); });

  return {
    show: show,
    hide: hide,
    isOpen: function () { return !!current; },
  };
}

function groupKey(item) {
  if (item.duringQuest) return 'during';
  const g = String(item.group || 'required').toLowerCase();
  if (g.indexOf('tele') === 0) return 'teleports';
  if (g.indexOf('combat') === 0 || g === 'gear' || g === 'weapons') return 'combat';
  if (g.indexOf('rec') === 0 || g === 'optional') return 'recommended';
  if (g.indexOf('during') === 0 || g.indexOf('obtain') === 0) return 'during';
  return 'required';
}

export function createGuideView(containerEl, handlers) {
  const on = handlers || {};
  function call(name) {
    const fn = on[name];
    if (typeof fn !== 'function') return undefined;
    return fn.apply(null, Array.prototype.slice.call(arguments, 1));
  }

  // ---- view state -------------------------------------------------------
  let model = {};
  let flat = [];
  let sections = [];
  let curEntry = null;
  let questKey = null;
  let lastScrolledKey = null;
  let alignDeadline = 0;
  let chainStepKey = null;
  let chainManual = 0;
  let telChain = null;
  let lastTel = null;
  let tickTimer = null;
  let chainPills = [];
  let scanStore = {};
  let scanStatusText = '';
  const sectionOpen = {};
  let noteTimer = null;
  let noteDirty = false;
  // the quest a not-yet-saved note edit was typed on
  let pendingNoteTitle = null;
  let destroyed = false;
  let checkedLookup = {};
  // the chain option last scrolled into view, as "stepKey|index"
  let chainSeen = '';
  let menuOpen = false;
  let freeDragging = false;
  const itemRows = {};
  // jump bar: null = automatic (shown on long quests), true / false = the user's choice
  let jumpPref = null;
  let filterText = '';
  let matchCount = 0;
  let secSignature = '';
  // "tick up to here": the armed step key waits for a confirming second click
  let upToArmedKey = null;
  let upToTimer = null;
  let upToPaint = {};
  const JUMP_AUTO_STEPS = 60;
  const canCompleteUpTo = typeof on.onCompleteUpTo === 'function';
  // vision bridge / auto-progress: the latest of the model's fields and updateBridgeState()
  const bridge = { bridgeStatus: null, visionOption: null, lastAutoDecision: null, visionOn: false, visionAvailable: undefined };
  // auto decisions seen this session, newest first (merged into the inspector log)
  let autoLog = [];
  let reasonTimer = null;
  // the decision whose strip was undone or expired, as decisionId()
  let reasonGone = '';
  // "↻ check now" was clicked and no bridge update has arrived since
  let scanPending = false;
  // quick kit: the ge list's latest data, whether it is open / was asked for on this quest
  let geState = null;
  let geOpen = false;
  let geRequested = false;
  let bankCopied = false;
  let wdCopied = false;
  let kitFlashTimer = null;
  // prep items not ticked or seen yet (the bank-query pill when the model has no count)
  let prepMissing = 0;
  // patchSteps(): done overrides until the next render(), and the rendered rows / sections
  let doneOverride = {};
  let cardEls = {};
  let secEls = {};

  // ---- static skeleton --------------------------------------------------
  clear(containerEl);
  containerEl.classList.add('view', 'guide');

  // header
  const head = h('header', 'guide-head');
  const backBtn = button('icon-btn', '◀', 'back to the quest list');
  backBtn.setAttribute('aria-label', 'back to the quest list');
  const titleWrap = h('div', 'guide-title-wrap');
  const titleEl = h('div', 'guide-title');
  const progWrap = h('div', 'guide-progress');
  const progBar = h('span', 'bar');
  const progFill = h('span', 'bar-fill');
  progBar.appendChild(progFill);
  const progLabel = h('span', 'guide-progress-label mono');
  progWrap.appendChild(progBar);
  progWrap.appendChild(progLabel);
  // only present in compact mode: says why the list is gone, one click brings it back
  const compactPill = button('compact-pill hidden', '', 'compact mode is on — click to show the full step list');
  compactPill.appendChild(h('span', 'compact-pill-glyph', '▤'));
  compactPill.appendChild(h('span', 'compact-pill-text', 'compact'));
  compactPill.appendChild(h('span', 'compact-pill-x', '✕'));
  progWrap.appendChild(compactPill);
  titleWrap.appendChild(titleEl);
  titleWrap.appendChild(progWrap);
  const jumpBtn = button('icon-btn jump-btn', '', 'jump to a section or filter the steps ( / )');
  jumpBtn.appendChild(h('span', 'jump-btn-glyph', '⌕'));
  jumpBtn.appendChild(h('span', 'jump-btn-label', 'jump'));
  jumpBtn.setAttribute('aria-pressed', 'false');
  const wikiLink = h('a', 'icon-btn wiki-btn', 'wiki ↗');
  wikiLink.target = '_blank';
  wikiLink.rel = 'noopener';
  wikiLink.title = 'open the wiki guide in your browser';
  head.appendChild(backBtn);
  head.appendChild(titleWrap);
  head.appendChild(jumpBtn);
  head.appendChild(wikiLink);

  // hero
  const hero = h('section', 'hero');
  hero.setAttribute('aria-live', 'polite');
  const heroTop = h('div', 'hero-top');
  const heroBody = h('div', 'hero-body');
  const telemetry = h('div', 'telemetry');
  const telGlyph = h('span', 'tel-glyph');
  const telText = h('span', 'tel-text');
  telemetry.appendChild(telGlyph);
  telemetry.appendChild(telText);
  const heroActions = h('div', 'hero-actions');
  // every hero button holds one .btn-fit row: glyph, label, keycap. the row is
  // exactly one line tall and clips, so whatever does not fit (keycap first,
  // then the label) wraps out of sight instead of crowding or overflowing
  function heroButton(cls, title, parts) {
    const b = button(cls, '', title);
    const fit = h('span', 'btn-fit');
    parts.forEach(function (p) { fit.appendChild(p); });
    b.appendChild(fit);
    return b;
  }
  const undoBtn = heroButton('btn hero-undo', 'un-complete the previous step ( [ here, alt+left while playing )', [
    h('span', 'btn-glyph', '◀'),
    h('span', 'btn-label', 'back'),
  ]);
  const doneBtn = heroButton('btn btn-primary hero-done', 'complete the current step ( ] here, alt+1 or alt+right while playing )', [
    h('span', 'btn-glyph', '✓'),
    h('span', 'hero-done-label', 'done'),
    h('kbd', 'kbd', 'alt+1'),
  ]);
  const mapBtn = heroButton('btn hero-map', 'show this step on the world map ( m here, alt+down while playing )', [
    h('span', 'btn-glyph emoji', '🗺'),
    h('span', 'btn-label', 'map'),
    h('kbd', 'kbd', 'm'),
  ]);
  const speakBtn = heroButton('btn hero-speak', 'read this step aloud ( s here, alt+s while playing )', [
    h('span', 'btn-glyph emoji', '🔊'),
    h('span', 'btn-label', 'speak'),
    h('kbd', 'kbd', 's'),
  ]);
  const compactGlyph = h('span', 'btn-glyph', '▤');
  const compactLabel = h('span', 'btn-label', 'compact');
  const compactBtn = heroButton('btn hero-compact', '', [compactGlyph, compactLabel]);
  heroActions.appendChild(undoBtn);
  heroActions.appendChild(doneBtn);
  heroActions.appendChild(mapBtn);
  heroActions.appendChild(speakBtn);
  heroActions.appendChild(compactBtn);
  const heroNext = h('div', 'hero-next');
  // vision-read dialogue option: its own slot outside the scrolling body, so a
  // long step text can never scroll the key out of sight, and bridge updates
  // repaint it without rebuilding the card
  const visionCallout = h('div', 'vision-callout hidden');
  visionCallout.setAttribute('role', 'status');
  const vcLead = h('span', 'vision-callout-lead');
  vcLead.appendChild(h('span', 'vision-callout-glyph', '▶'));
  vcLead.appendChild(h('span', 'vision-callout-word', 'press'));
  const vcKey = h('kbd', 'vision-key');
  vcLead.appendChild(vcKey);
  const vcSpeaker = h('span', 'vision-speaker hidden');
  const vcText = h('span', 'vision-callout-text');
  visionCallout.appendChild(vcLead);
  visionCallout.appendChild(vcSpeaker);
  visionCallout.appendChild(vcText);
  hero.appendChild(heroTop);
  hero.appendChild(visionCallout);
  hero.appendChild(heroBody);
  hero.appendChild(heroActions);
  hero.appendChild(heroNext);

  // "⚡ auto · why" strip under the hero, with a one-click undo
  const reasonBar = h('div', 'auto-reason-bar hidden');
  reasonBar.setAttribute('role', 'status');
  reasonBar.setAttribute('aria-live', 'polite');
  const reasonLead = h('span', 'auto-reason-lead');
  reasonLead.appendChild(h('span', 'auto-reason-glyph', '⚡'));
  reasonLead.appendChild(h('span', 'auto-reason-word', 'auto'));
  const reasonText = h('span', 'auto-reason-text');
  const reasonMeta = h('span', 'auto-reason-meta mono');
  const reasonUndo = button('mini-btn auto-reason-undo', '', 'undo this automatic advance');
  reasonUndo.appendChild(h('span', 'auto-reason-undo-glyph', '↶'));
  reasonUndo.appendChild(h('span', 'auto-reason-undo-word', 'undo'));
  reasonBar.appendChild(reasonLead);
  reasonBar.appendChild(reasonText);
  reasonBar.appendChild(reasonMeta);
  reasonBar.appendChild(reasonUndo);

  // 1-click quick kit under the hero: watchdog pack, bank query, ge list
  const kitBar = h('div', 'quick-kit-bar hidden');
  kitBar.setAttribute('role', 'toolbar');
  kitBar.setAttribute('aria-label', 'quick kit');
  function kitButton(cls, glyph, label, title) {
    const b = button('btn btn-small kit-btn ' + cls, '', title);
    b.appendChild(h('span', 'kit-glyph emoji', glyph));
    b.appendChild(h('span', 'kit-label', label));
    return b;
  }
  const kitWatchdog = kitButton('kit-watchdog', '⚡', 'watchdog 3d', '');
  const kitWdState = h('span', 'kit-state hidden');
  kitWatchdog.appendChild(kitWdState);
  const kitBank = kitButton('kit-bank', '🏦', 'bank query', '');
  const kitBankPill = h('span', 'kit-pill mono hidden');
  kitBank.appendChild(kitBankPill);
  const kitGe = kitButton('kit-ge', '💰', 'ge list', 'missing items with live ge prices and a grand total');
  const kitGeCaret = h('span', 'kit-caret', '▾');
  kitGe.appendChild(kitGeCaret);
  kitGe.setAttribute('aria-expanded', 'false');
  const kitFlash = h('span', 'kit-flash hidden');
  kitFlash.setAttribute('role', 'status');
  kitFlash.setAttribute('aria-live', 'polite');
  kitBar.appendChild(kitWatchdog);
  kitBar.appendChild(kitBank);
  kitBar.appendChild(kitGe);
  kitBar.appendChild(kitFlash);

  const gePanel = h('div', 'ge-panel hidden');
  const geHead = h('div', 'ge-head');
  geHead.appendChild(h('span', 'ge-title', 'ge shopping list'));
  const geRefresh = button('mini-btn ge-refresh', '↻', 'reload live ge prices');
  geRefresh.setAttribute('aria-label', 'reload ge prices');
  geHead.appendChild(geRefresh);
  const geBody = h('div', 'ge-body');
  gePanel.appendChild(geHead);
  gePanel.appendChild(geBody);

  const statusEl = h('div', 'guide-status hidden');

  // scroll area: prep, notes, steps
  const scroll = h('div', 'guide-scroll');

  const prep = h('details', 'drawer prep');
  const prepSummary = h('summary', 'drawer-summary');
  prepSummary.appendChild(h('span', 'drawer-title', 'prep checklist'));
  const prepCount = h('span', 'badge is-muted prep-count');
  const scanBtn = button('btn btn-small scan-btn', 'scan backpack', "look for each item's icon on the game screen — open your backpack first ( ctrl+alt+b while playing )");
  prepSummary.appendChild(prepCount);
  prepSummary.appendChild(scanBtn);
  const prepBody = h('div', 'drawer-body');
  const scanStatus = h('div', 'scan-status hidden');
  const prepGroups = h('div', 'prep-groups');
  prepBody.appendChild(scanStatus);
  prepBody.appendChild(prepGroups);
  prep.appendChild(prepSummary);
  prep.appendChild(prepBody);

  const notes = h('details', 'drawer notes');
  const notesSummary = h('summary', 'drawer-summary');
  notesSummary.appendChild(h('span', 'drawer-title', 'my notes'));
  const notesState = h('span', 'notes-state');
  notesSummary.appendChild(notesState);
  const notesBody = h('div', 'drawer-body');
  const noteArea = h('textarea', 'input note-area');
  noteArea.rows = 3;
  noteArea.spellcheck = false;
  noteArea.placeholder = 'anything worth remembering for this quest — saved to your companion disk';
  notesBody.appendChild(noteArea);
  notes.appendChild(notesSummary);
  notes.appendChild(notesBody);

  // auto-progress inspector: collapsed by default; says what each reader sees
  // and why auto did (or did not) fire
  const inspector = h('details', 'drawer bridge-inspector');
  const inspSummary = h('summary', 'drawer-summary');
  inspSummary.appendChild(h('span', 'drawer-title', 'auto-progress inspector'));
  const inspState = h('span', 'bridge-summary-state');
  inspSummary.appendChild(inspState);
  const inspBody = h('div', 'drawer-body bridge-body');
  const signalRow = h('div', 'bridge-signals');
  function signalPill(label) {
    const p = h('span', 'bridge-signal');
    const g = h('span', 'bridge-signal-glyph', '○');
    const w = h('span', 'bridge-signal-text', label);
    p.appendChild(w);
    p.appendChild(g);
    return { el: p, glyph: g, word: w, label: label };
  }
  const sigDialog = signalPill('alt1 dialog');
  const sigChat = signalPill('alt1 chat');
  const sigWatchdog = signalPill('watchdog');
  const sigVision = signalPill('vision bridge');
  const watchdogPackBtn = button('btn btn-small bridge-watchdog', '', 'copy compressed Watchdog pack (WD1) for this quest — paste in RS3 Watchdog → Import');
  watchdogPackBtn.appendChild(h('span', 'bridge-check-glyph', '⚡'));
  watchdogPackBtn.appendChild(h('span', 'bridge-check-word', 'watchdog pack'));
  const checkNowBtn = button('btn btn-small bridge-check', '', 'run one vision bridge check on the current game frame now');
  checkNowBtn.appendChild(h('span', 'bridge-check-glyph', '↻'));
  checkNowBtn.appendChild(h('span', 'bridge-check-word', 'check now'));
  signalRow.appendChild(sigWatchdog.el);
  signalRow.appendChild(sigDialog.el);
  signalRow.appendChild(sigChat.el);
  signalRow.appendChild(sigVision.el);
  signalRow.appendChild(watchdogPackBtn);
  signalRow.appendChild(checkNowBtn);
  const bridgeStats = h('div', 'bridge-stats mono hidden');
  const bridgeLast = h('div', 'bridge-last hidden');
  const logTitle = h('div', 'bridge-log-title', 'recent observations');
  const bridgeLog = h('ol', 'bridge-log');
  const logEmpty = h('div', 'bridge-log-empty', 'nothing yet — auto-advances and bridge reads show up here with their reason.');
  inspBody.appendChild(signalRow);
  inspBody.appendChild(bridgeStats);
  inspBody.appendChild(bridgeLast);
  inspBody.appendChild(logTitle);
  inspBody.appendChild(bridgeLog);
  inspBody.appendChild(logEmpty);
  inspector.appendChild(inspSummary);
  inspector.appendChild(inspBody);

  // jump / filter bar: sticks to the top of the list while it scrolls
  const jumpBar = h('div', 'jump-bar hidden');
  const secSelect = h('select', 'select jump-select');
  secSelect.title = 'jump straight to a section';
  secSelect.setAttribute('aria-label', 'jump to a section');
  const filterWrap = h('label', 'search jump-filter');
  filterWrap.appendChild(h('span', 'search-glyph', '⌕'));
  const filterInput = h('input', 'search-input');
  filterInput.type = 'text';
  filterInput.autocomplete = 'off';
  filterInput.spellcheck = false;
  filterInput.placeholder = 'filter steps…';
  filterInput.setAttribute('aria-label', 'filter steps');
  const filterCount = h('span', 'jump-count mono hidden');
  filterCount.setAttribute('aria-live', 'polite');
  const filterKey = h('kbd', 'kbd search-kbd', '/');
  const filterClear = button('mini-btn jump-clear hidden', '✕', 'clear the filter (esc)');
  filterClear.setAttribute('aria-label', 'clear the filter');
  filterWrap.appendChild(filterInput);
  filterWrap.appendChild(filterCount);
  filterWrap.appendChild(filterKey);
  filterWrap.appendChild(filterClear);
  jumpBar.appendChild(secSelect);
  jumpBar.appendChild(filterWrap);

  // stands in for the step list while compact mode hides it
  const compactNote = button('compact-note hidden', '', 'show the full step list');
  compactNote.appendChild(h('span', 'compact-note-glyph', '☰'));
  const compactNoteText = h('span', 'compact-note-text');
  compactNote.appendChild(compactNoteText);

  const stepsEl = h('div', 'steps');
  scroll.appendChild(prep);
  scroll.appendChild(notes);
  scroll.appendChild(inspector);
  scroll.appendChild(jumpBar);
  scroll.appendChild(compactNote);
  scroll.appendChild(stepsEl);

  // free-position pad
  const freePad = h('div', 'free-pos hidden');
  const freeBox = h('div', 'free-pos-box');
  freeBox.title = 'click or drag to place the overlay on the game screen';
  const freeDot = h('div', 'free-pos-dot');
  freeBox.appendChild(freeDot);
  const freeHelp = h('div', 'free-pos-help');
  freeHelp.appendChild(h('div', null, 'click or drag inside the box to place the overlay. it stays there until you move it.'));
  const freeCoords = h('div', 'mono free-pos-coords');
  freeHelp.appendChild(freeCoords);
  freePad.appendChild(freeBox);
  freePad.appendChild(freeHelp);

  // more menu
  const menu = h('div', 'more-menu hidden');
  menu.setAttribute('role', 'menu');
  const completeBtn = button('menu-item', '', 'mark every step complete when you finished outside the helper');
  const resetBtn = button('menu-item menu-danger', '', 'clear all progress for this quest');
  const settingsBtn = button('menu-item', '⚙ settings');
  menu.appendChild(completeBtn);
  menu.appendChild(resetBtn);
  menu.appendChild(settingsBtn);

  // dock
  const dock = h('footer', 'dock');
  function dockToggle(label, title) {
    const b = button('dock-btn', '', title);
    const state = h('span', 'dock-state');
    const glyph = h('span', 'dock-glyph', '○');
    const word = h('span', 'dock-word', 'off');
    state.appendChild(glyph);
    state.appendChild(word);
    b.appendChild(state);
    b.appendChild(h('span', 'dock-label', label));
    b.setAttribute('aria-pressed', 'false');
    return { el: b, glyph: glyph, word: word };
  }
  const overlayT = dockToggle('overlay', 'show the current step on top of the game screen (alt+up)');
  const assistT = dockToggle('assist', 'highlight matching dialogue options in game and watch the chatbox');
  const autoT = dockToggle('auto', 'tick dialogue steps automatically when the conversation ends (needs assist)');
  const visionT = dockToggle('vision', '');
  visionT.el.classList.add('dock-vision');
  const posCell = h('label', 'dock-btn dock-pos');
  posCell.title = 'where the overlay card appears on the game screen';
  const posSelect = h('select', 'dock-select');
  POSITIONS.forEach(function (p) {
    const o = h('option', null, p[1]);
    o.value = p[0];
    posSelect.appendChild(o);
  });
  posCell.appendChild(posSelect);
  posCell.appendChild(h('span', 'dock-label', 'pos'));
  const moreBtn = button('dock-btn dock-more', '', 'complete all, reset, settings');
  moreBtn.appendChild(h('span', 'dock-state', '⋯'));
  moreBtn.appendChild(h('span', 'dock-label', 'more'));
  moreBtn.setAttribute('aria-haspopup', 'true');
  dock.appendChild(overlayT.el);
  dock.appendChild(assistT.el);
  dock.appendChild(autoT.el);
  dock.appendChild(visionT.el);
  dock.appendChild(posCell);
  dock.appendChild(moreBtn);

  containerEl.appendChild(head);
  containerEl.appendChild(hero);
  containerEl.appendChild(kitBar);
  containerEl.appendChild(gePanel);
  containerEl.appendChild(reasonBar);
  containerEl.appendChild(statusEl);
  containerEl.appendChild(scroll);
  containerEl.appendChild(freePad);
  containerEl.appendChild(menu);
  containerEl.appendChild(dock);
  const questBanner = createQuestSwitchBanner(containerEl);

  // ---- item popup (lives at document level) -----------------------------
  let popup = on.itemPopupEl || document.getElementById('item-popup');
  if (!popup) {
    popup = h('div', 'modal hidden');
    popup.id = 'item-popup';
    document.body.appendChild(popup);
  }
  popup.classList.add('modal');
  clear(popup);
  const popCard = h('div', 'modal-card item-card');
  popCard.setAttribute('role', 'dialog');
  popCard.setAttribute('aria-modal', 'true');
  const popHead = h('div', 'modal-head');
  const popTitle = h('div', 'modal-title');
  const popLink = h('a', 'link pop-link', 'full wiki page ↗');
  popLink.target = '_blank';
  popLink.rel = 'noopener';
  const popClose = button('icon-btn', '✕', 'close');
  popClose.setAttribute('aria-label', 'close');
  popHead.appendChild(popTitle);
  popHead.appendChild(popLink);
  popHead.appendChild(popClose);
  const popBody = h('div', 'modal-body item-body');
  popCard.appendChild(popHead);
  popCard.appendChild(popBody);
  popup.appendChild(popCard);

  // ---- shared builders --------------------------------------------------
  function isStepDone(step) {
    return typeof model.isStepDone === 'function' ? !!model.isStepDone(step) : !!step.done;
  }

  function isSubDone(step, k) {
    if (typeof model.isSubDone === 'function') return !!model.isSubDone(step, k);
    const s = stepSubs(step)[k];
    return !!(s && s.done);
  }

  function appendCoded(container, text) {
    if (!text) return;
    let last = 0;
    let m;
    CODE_RE.lastIndex = 0;
    while ((m = CODE_RE.exec(text)) !== null) {
      if (m.index > last) container.appendChild(document.createTextNode(text.slice(last, m.index)));
      const pill = h('span', m[1] ? 'code-pill mono' : 'code-pill tele-pill', m[0]);
      pill.title = m[1] ? 'fairy ring code' : 'lodestone teleport';
      container.appendChild(pill);
      last = m.index + m[0].length;
    }
    if (last < text.length) container.appendChild(document.createTextNode(text.slice(last)));
  }

  function appendRich(container, text, links) {
    let rest = String(text || '');
    (links || []).forEach(function (lk) {
      if (!lk || !lk.label) return;
      const idx = rest.indexOf(lk.label);
      if (idx === -1) return;
      appendCoded(container, rest.slice(0, idx));
      const a = h('a', 'wiki-link', lk.label);
      a.href = wikiPageUrl(lk.page || lk.label);
      a.title = 'show info from the wiki';
      a.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        call('onOpenItemInfo', lk.page || lk.label);
      });
      container.appendChild(a);
      rest = rest.slice(idx + lk.label.length);
    });
    appendCoded(container, rest);
  }

  function mapChip(pins, idx, label) {
    const m = pins[idx];
    const chip = button('chip chip-map mono', '', 'show this location on the world map');
    chip.appendChild(h('span', 'chip-glyph', '⌖'));
    chip.appendChild(h('span', null, m.x + ', ' + m.y + (num(m.plane) > 0 ? ' · p' + m.plane : '')));
    chip.addEventListener('click', function (e) {
      e.stopPropagation();
      call('onOpenMap', pins, idx, label);
    });
    return chip;
  }

  // ---- route strip ------------------------------------------------------
  function openPinMap(step, pin, label) {
    const maps = step.maps || [];
    let idx = -1;
    if (pin) {
      for (let i = 0; i < maps.length; i++) {
        if (maps[i] && maps[i].x === pin.x && maps[i].y === pin.y) { idx = i; break; }
      }
    }
    if (idx !== -1) call('onOpenMap', maps, idx, label);
    else if (pin) call('onOpenMap', [pin], 0, label);
    else if (maps.length) call('onOpenMap', maps, 0, label);
  }

  // glyph + name + keycap + "· 32t SW" into el (a hero pill or a row chip)
  function fillTeleport(el, t, short) {
    const d = describeTeleport(t, short);
    el.setAttribute('data-kind', d.kind);
    el.appendChild(h('span', 'route-glyph', d.glyph));
    const nameEl = d.name ? h('span', 'route-name', d.name) : null;
    const keyEl = d.key ? h('kbd', 'kbd route-key', d.key) : null;
    const first = d.keyFirst ? keyEl : nameEl;
    const second = d.keyFirst ? nameEl : keyEl;
    if (first) el.appendChild(first);
    if (second) el.appendChild(second);
    if (d.walk) el.appendChild(h('span', 'route-walk mono', '· ' + d.walk));
    return d;
  }

  function bearingChip(fromPrev, cls) {
    const tiles = Math.round(num(fromPrev.tiles));
    const dir = String(fromPrev.dir || '').toUpperCase();
    const here = !tiles || dir === 'HERE';
    const chip = h('span', cls);
    chip.appendChild(h('span', 'route-arrow', here ? '●' : (fromPrev.arrow || '➜')));
    chip.appendChild(h('span', null, here ? 'same spot' : (dir ? dir + ' ' : '') + '~' + tiles + 't'));
    chip.title = here
      ? 'same spot as the previous step'
      : 'from the previous step: about ' + tiles + ' tile' + (tiles === 1 ? '' : 's') + (COMPASS[dir] ? ' ' + COMPASS[dir] : '');
    return chip;
  }

  function navTeleports(nav) {
    return Array.isArray(nav.nearestTeleports) ? nav.nearestTeleports.filter(Boolean) : [];
  }

  function navRings(nav) {
    return Array.isArray(nav.fairyRingInfo) ? nav.fairyRingInfo.filter(function (r) { return r && r.code; }) : [];
  }

  // the guide's own fairy ring, with the measured walk when it is also a nearest teleport
  function ringTeleport(ring, teles) {
    for (let i = 0; i < teles.length; i++) {
      if (teles[i].kind === 'fairy_ring' && teles[i].code === ring.code) return teles[i];
    }
    return { kind: 'fairy_ring', code: ring.code, name: ring.name };
  }

  // hero: the guide's fairy ring(s), the nearest teleport(s), the bearing from
  // the previous step. returns { el, ringCodes } or null when there is no route
  function routeStrip(step) {
    const nav = stepNav(step);
    if (!nav) return null;
    const strip = h('div', 'route-strip');
    strip.setAttribute('aria-label', 'route');
    const label = oneLine(step.text || (step.task && step.task.name), 60);
    const pin = nav.primaryPin || null;
    const canMap = !!pin || !!(step.maps && step.maps.length);
    const teles = navTeleports(nav);
    const rings = navRings(nav).slice(0, 2);
    const ringCodes = {};

    function pill(t) {
      const el = canMap ? button('route-pill') : h('span', 'route-pill');
      const d = fillTeleport(el, t, false);
      el.title = d.title + (canMap ? ' — click to show the spot on the map' : '');
      if (canMap) el.addEventListener('click', function () { openPinMap(step, pin, label); });
      strip.appendChild(el);
    }

    rings.forEach(function (r) {
      ringCodes[r.code] = true;
      pill(ringTeleport(r, teles));
    });
    const others = teles.filter(function (t) { return !(t.kind === 'fairy_ring' && ringCodes[t.code]); });
    if (others[0]) pill(others[0]);
    if (others[1] && !rings.length && worthSecond(others[0], others[1])) pill(others[1]);
    if (nav.fromPrev) strip.appendChild(bearingChip(nav.fromPrev, 'route-bearing mono'));
    return strip.firstChild ? { el: strip, ringCodes: ringCodes } : null;
  }

  // step rows get one chip at most: the guide's fairy ring, else the nearest
  // teleport where the route moves on, else the bearing from the previous step
  function rowRouteChip(entry, always) {
    const r = entry.route;
    if (!r) return null;
    if (r.ring || (r.tele && (r.moved || always))) {
      const chip = h('span', 'chip chip-route');
      const d = fillTeleport(chip, r.ring ? ringTeleport(r.ring, r.teles) : r.tele, true);
      chip.title = d.title;
      return chip;
    }
    if (r.fromPrev && Math.round(num(r.fromPrev.tiles)) > 0) return bearingChip(r.fromPrev, 'chip chip-bearing mono');
    return null;
  }

  function guideImage(im) {
    if (!im) return null;
    // a src that is not http(s) or /api/ falls back to the wiki's own file url
    const src = (im.src ? safeUrl(im.src) : '') || (im.file ? wikiImageUrl(im.file, 480) : '');
    if (!src) return null;
    const fig = h('figure', 'guide-img');
    const img = h('img');
    img.loading = 'lazy';
    img.alt = im.caption || im.file || 'guide image';
    img.title = 'click to enlarge';
    img.src = src;
    img.addEventListener('click', function (e) {
      e.stopPropagation();
      const expanded = fig.classList.toggle('expanded');
      img.title = expanded ? 'click to shrink' : 'click to enlarge';
    });
    fig.appendChild(img);
    if (im.caption) fig.appendChild(h('figcaption', null, im.caption));
    return fig;
  }

  function reqChip(r) {
    const text = typeof r === 'string' ? r : (r && r.text) || '';
    // met is a boolean, or the reqState() string 'met' | 'unmet' | 'unknown'
    const met = r && typeof r === 'object' ? metState(r.met) : null;
    const chip = h('span', 'badge req ' + (met === true ? 'is-ready' : met === false ? 'is-bad' : 'is-muted'));
    chip.appendChild(h('span', 'badge-glyph', met === true ? '✓' : met === false ? '✕' : '·'));
    chip.appendChild(h('span', 'badge-text', text));
    chip.title = met === true ? 'requirement met' : met === false ? 'requirement not met' : 'not checked — sync your quests to check this';
    return chip;
  }

  function checkBox(state) {
    // state: 'done' | 'current' | 'todo'
    const box = h('span', 'check');
    box.setAttribute('data-state', state);
    box.textContent = state === 'done' ? '✓' : state === 'current' ? '▶' : '';
    return box;
  }

  function subList(step, cls) {
    const subs = stepSubs(step);
    if (!subs.length) return null;
    const ul = h('ul', 'subs' + (cls ? ' ' + cls : ''));
    subs.forEach(function (sub, k) {
      const done = isSubDone(step, k);
      const li = h('li', 'sub' + (done ? ' done' : ''));
      li.setAttribute('role', 'checkbox');
      li.setAttribute('aria-checked', String(done));
      li.tabIndex = 0;
      li.appendChild(checkBox(done ? 'done' : 'todo'));
      const body = h('span', 'sub-text');
      appendRich(body, sub.text, sub.links);
      if (sub.chat) body.appendChild(h('span', 'chip chip-chat mono', 'chat ' + (Array.isArray(sub.chat) ? sub.chat.join(' • ') : sub.chat)));
      (sub.maps || []).forEach(function (m, i) { body.appendChild(mapChip(sub.maps, i, oneLine(sub.text, 60))); });
      li.appendChild(body);
      function toggle(e) {
        e.stopPropagation();
        call('onToggleSub', step, k, !done);
      }
      li.addEventListener('click', toggle);
      li.addEventListener('keydown', function (e) {
        if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggle(e); }
      });
      ul.appendChild(li);
    });
    return ul;
  }

  function taskBody(container, t) {
    const headRow = h('div', 'task-head');
    headRow.appendChild(h('span', 'task-name', t.name));
    if (t.members) headRow.appendChild(h('span', 'badge is-muted', 'members'));
    if (t.page) {
      const a = h('a', 'link task-wiki', 'wiki ↗');
      a.href = wikiPageUrl(t.page);
      a.target = '_blank';
      a.rel = 'noopener';
      a.addEventListener('click', function (e) { e.stopPropagation(); });
      headRow.appendChild(a);
    }
    container.appendChild(headRow);
    if (t.description) container.appendChild(h('div', 'task-desc', t.description));
    if (t.reqs && t.reqs.length) {
      const reqs = h('div', 'req-row');
      t.reqs.forEach(function (r) { reqs.appendChild(reqChip(r)); });
      container.appendChild(reqs);
    }
    if (t.notes) container.appendChild(h('div', 'step-note', t.notes));
  }

  // ---- hero -------------------------------------------------------------
  // long chains scroll inside the hero card: keep the live option on screen.
  // it moves only when the live option changes (or the card was rebuilt), so
  // it never fights a hand scroll, and option 1 never pushes the step text away
  function revealLivePill(idx, rebuilt) {
    const pill = chainPills[idx];
    const sig = String(chainStepKey) + '|' + idx;
    if (!pill) { chainSeen = sig; return; }
    if (!rebuilt && sig === chainSeen) return;
    chainSeen = sig;
    if (idx <= 0) return;
    if (typeof pill.el.scrollIntoView === 'function') {
      try {
        pill.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        return;
      } catch (e) { /* older engines: fall through */ }
    }
    const box = heroBody.getBoundingClientRect();
    const r = pill.el.getBoundingClientRect();
    if (r.top < box.top) heroBody.scrollTop -= box.top - r.top + 4;
    else if (r.bottom > box.bottom) heroBody.scrollTop += r.bottom - box.bottom + 4;
  }

  function applyChain(rebuilt) {
    const fromAssist = telChain !== null;
    const idx = fromAssist ? telChain : chainManual;
    if (chainPills.length) revealLivePill(idx, rebuilt === true);
    chainPills.forEach(function (pill, i) {
      const state = i < idx ? 'done' : i === idx ? 'live' : 'todo';
      pill.el.setAttribute('data-state', state);
      pill.el.setAttribute('data-source', fromAssist ? 'assist' : 'manual');
      pill.mark.textContent = state === 'done' ? '✓' : state === 'live' ? '▶' : '';
      pill.el.title = state === 'live'
        ? (fromAssist ? 'assist sees you on this option' : 'next option to pick — click when chosen')
        : 'click to mark this option as picked';
    });
  }

  function buildChain(step) {
    chainPills = [];
    const items = normChat(step);
    if (!items.length) return null;
    const wrap = h('div', 'chain-wrap');
    wrap.appendChild(h('span', 'chain-label', 'chat'));
    const ol = h('ol', 'chain');
    items.forEach(function (c, i) {
      const li = h('li', 'chain-item');
      const pill = button('chain-pill');
      const mark = h('span', 'chain-mark');
      pill.appendChild(mark);
      pill.appendChild(h('span', 'chain-key mono', c.key));
      if (c.text) pill.appendChild(h('span', 'chain-text', c.text));
      pill.addEventListener('click', function () {
        telChain = null;
        chainManual = chainManual === i + 1 ? i : i + 1;
        applyChain();
      });
      li.appendChild(pill);
      ol.appendChild(li);
      chainPills.push({ el: pill, mark: mark });
    });
    wrap.appendChild(ol);
    return wrap;
  }

  function renderTelemetry() {
    const tel = lastTel || {};
    if (tickTimer) { clearTimeout(tickTimer); tickTimer = null; }
    let state = String(tel.state || '').toLowerCase();
    if (!state) state = model.assistOn ? 'watching' : 'off';
    if (tel.running === false || (!model.assistOn && tel.running === undefined && (state === 'watching' || state === 'paused'))) state = 'off';
    const sinceTick = tel.lastAutoTick ? Date.now() - tel.lastAutoTick : Infinity;
    if (sinceTick >= 0 && sinceTick < TICK_FLASH_MS && state !== 'matched' && state !== 'off') {
      state = 'ticked';
      tickTimer = setTimeout(function () { tickTimer = null; if (curEntry) renderTelemetry(); }, TICK_FLASH_MS - sinceTick + 30);
    }
    const auto = tel.auto !== undefined ? !!tel.auto : !!model.autoOn;
    const option = tel.option !== undefined && tel.option !== null ? tel.option
      : (typeof tel.matchedOptionIdx === 'number' && tel.matchedOptionIdx >= 0 ? tel.matchedOptionIdx + 1 : null);
    const matchedText = tel.text || tel.matchedOptionText || '';
    let glyph = '○';
    let text = 'assist off';
    if (state === 'watching' || state === 'idle') {
      glyph = '●';
      text = (auto ? 'auto' : 'assist') + ' • watching';
    } else if (state === 'paused') {
      glyph = '○';
      text = (auto ? 'auto' : 'assist') + ' • paused';
    } else if (state === 'matched') {
      glyph = '◆';
      const opt = option !== null ? ' [' + option + ']' : (typeof tel.chainIndex === 'number' && tel.chainIndex >= 0 ? ' [' + (tel.chainIndex + 1) + ']' : '');
      text = 'matched' + opt + (matchedText ? ' “' + oneLine(matchedText, 34) + '”' : '');
    } else if (state === 'ticked') {
      glyph = '✓';
      text = 'ticked' + (tel.message ? ' — ' + tel.message : '');
    } else if (state === 'error' || state === 'blocked') {
      glyph = '✕';
      text = tel.message || 'assist cannot see the game';
    } else if (state !== 'off' && tel.message) {
      glyph = '●';
      text = tel.message;
    }
    if (tel.label) text = tel.label;
    else if (tel.message && (state === 'watching' || state === 'matched')) text += ' — ' + tel.message;
    telemetry.setAttribute('data-state', state === 'idle' ? 'watching' : state === 'blocked' ? 'error' : state);
    telGlyph.textContent = glyph;
    telText.textContent = text;
    telemetry.title = tel.statusText || text;
  }

  function renderHero() {
    clear(heroTop);
    clear(heroBody);
    clear(heroNext);
    const total = flat.length;
    const complete = !curEntry && total > 0;
    hero.setAttribute('data-state', complete ? 'complete' : curEntry ? 'current' : 'empty');
    heroActions.classList.toggle('hidden', !curEntry);
    heroNext.classList.toggle('hidden', !curEntry);

    if (!curEntry) {
      chainPills = [];
      hero.removeAttribute('data-type');
      hero.removeAttribute('data-tone');
      if (!complete) {
        // before the first model, while main says so, or (older callers
        // without the flag) while the status line reads "loading …"
        const loading = model.loading === true
          || !(model.title || model.name)
          || (model.loading === undefined && /^\s*loading\b/i.test(String(model.status || '')));
        if (loading) {
          heroBody.appendChild(h('div', 'hero-empty', model.status || 'loading the guide…'));
          return;
        }
        // loaded, but there is nothing to step through
        const empty = h('div', 'hero-empty');
        const url = guideWikiUrl();
        empty.appendChild(document.createTextNode(model.status || ('no steps parsed for this guide' + (url ? ' — ' : ''))));
        if (url) {
          if (model.status) empty.appendChild(document.createTextNode(' — '));
          const a = h('a', 'link', 'open the full wiki page ↗');
          a.href = url;
          a.target = '_blank';
          a.rel = 'noopener';
          empty.appendChild(a);
        }
        heroBody.appendChild(empty);
        return;
      }
      const card = h('div', 'complete');
      card.appendChild(h('div', 'complete-mark', '✓'));
      card.appendChild(h('div', 'complete-title', model.isTasks ? 'tier complete' : 'quest complete'));
      card.appendChild(h('div', 'complete-name', model.name || model.title || ''));
      if (model.isTasks) card.appendChild(h('div', 'complete-sub', 'claim the rewards listed in the prep drawer.'));
      const row = h('div', 'complete-actions');
      const next = model.nextQuest;
      if (next && next.title) {
        const go = button('btn btn-primary complete-next', '▶ start next quest: ' + (next.name || next.title), 'open the next quest in your queue');
        go.addEventListener('click', function () { call('onOpenNextQueued', next.title); });
        row.appendChild(go);
        if (typeof on.onQueueNextQuest === 'function' && next.queued !== true) {
          const q = button('btn complete-queue', '★ queue', 'pin ' + (next.name || next.title) + ' to your quest queue');
          q.addEventListener('click', function () {
            q.disabled = true;
            q.textContent = '★ queued';
            call('onQueueNextQuest', next.title);
          });
          row.appendChild(q);
        }
      }
      const home = button('btn', '◀ quest list');
      home.addEventListener('click', function () { call('onBackHome'); });
      const undo = button('btn', '↶ undo last step', 'un-complete the last step');
      undo.addEventListener('click', function () { call('onUndo'); });
      row.appendChild(home);
      row.appendChild(undo);
      card.appendChild(row);
      heroBody.appendChild(card);
      return;
    }

    const step = curEntry.step;
    const type = inferType(step);
    const meta = TYPES[type];
    hero.setAttribute('data-type', type);
    hero.setAttribute('data-tone', meta.tone);

    const pill = h('span', 'type-pill tone-' + meta.tone);
    pill.appendChild(h('span', 'type-glyph' + (type === 'talk' ? ' emoji' : ''), meta.glyph));
    pill.appendChild(h('span', 'type-label', meta.label));
    heroTop.appendChild(pill);
    heroTop.appendChild(h('span', 'hero-count mono', 'step ' + (curEntry.index + 1) + ' of ' + total));
    if (step.combatWarning && type !== 'combat') {
      const warn = h('span', 'badge is-bad');
      warn.appendChild(h('span', 'badge-glyph', '⚔'));
      warn.appendChild(h('span', 'badge-text', 'combat'));
      warn.title = 'this step involves a fight';
      heroTop.appendChild(warn);
    }
    // the live assist pill rides in the top row; tasks have no dialogue, so
    // they show the section name there instead
    const sec = sections[curEntry.si];
    if (model.isTasks) {
      if (sec && sec.title) {
        const s = h('span', 'hero-section', sec.title);
        s.title = sec.title;
        heroTop.appendChild(s);
      }
    } else {
      if (sec && sec.title) heroTop.lastChild.title = sec.title;
      heroTop.appendChild(telemetry);
    }

    const text = h('div', 'hero-text');
    if (step.task) taskBody(text, step.task);
    else appendRich(text, step.text, step.links);
    heroBody.appendChild(text);

    const route = routeStrip(step);
    if (route) heroBody.appendChild(route.el);

    const pills = h('div', 'hero-pills');
    // codes and lodestones already highlighted inline are not repeated here,
    // and neither is a fairy ring the route strip already names
    const shownText = String(step.text || '').toLowerCase();
    const seenPills = {};
    (step.fairyCodes || []).concat(step.teleports || []).forEach(function (t) {
      const label = typeof t === 'string' ? t : t && (t.label || t.code || t.name);
      if (!label) return;
      const low = String(label).toLowerCase();
      const fairy = /^[A-D][IJKL][PQRS]$/.test(label);
      const inline = fairy ? String(step.text || '').indexOf(label) !== -1 : (/lodestone$/.test(low) && shownText.indexOf(low) !== -1);
      if (fairy && route && route.ringCodes[label]) return;
      if (inline || seenPills[low]) return;
      seenPills[low] = true;
      const p = h('span', 'code-pill ' + (fairy ? 'mono' : 'tele-pill'), label);
      p.title = fairy ? 'fairy ring code' : 'teleport';
      pills.appendChild(p);
    });
    const maps = step.maps || [];
    maps.forEach(function (m, i) { pills.appendChild(mapChip(maps, i, oneLine(step.text, 60))); });
    if (pills.firstChild) heroBody.appendChild(pills);

    if (step.note) heroBody.appendChild(h('div', 'step-note hero-note', step.note));

    if (chainStepKey !== curEntry.key) {
      chainStepKey = curEntry.key;
      chainManual = 0;
      telChain = null;
    }
    const chain = buildChain(step);
    if (chain) {
      heroBody.appendChild(chain);
      // the card was rebuilt (its scroll reset): bring the live option back
      applyChain(true);
    }

    const subs = subList(step, 'hero-subs');
    if (subs) heroBody.appendChild(subs);

    if (model.compactMode) {
      (step.images || []).forEach(function (im) {
        const fig = guideImage(im);
        if (fig) heroBody.appendChild(fig);
      });
    }

    mapBtn.classList.toggle('hidden', !maps.length);
    speakBtn.classList.toggle('hidden', model.ttsAvailable === false);
    undoBtn.disabled = curEntry.index === 0 && !flat.some(function (f) { return f.done; });

    let nextEntry = null;
    for (let i = curEntry.index + 1; i < flat.length; i++) {
      if (!flat[i].done) { nextEntry = flat[i]; break; }
    }
    heroNext.appendChild(h('span', 'hero-next-label', 'next ▶'));
    const nextText = nextEntry
      ? (nextEntry.step.task ? nextEntry.step.task.name : oneLine(nextEntry.step.text, 140))
      : (model.isTasks ? 'tier complete' : 'quest complete');
    const nt = h('span', 'hero-next-text', nextText);
    nt.title = nextText;
    heroNext.appendChild(nt);

    renderTelemetry();
  }

  // ---- prep drawer ------------------------------------------------------
  // model.checkedItems as { lower-cased name: true }, whatever shape and case
  // it arrived in (storage keeps its keys lower-cased)
  function buildCheckedLookup() {
    const out = {};
    const c = model.checkedItems;
    if (!c) return out;
    if (Array.isArray(c)) {
      c.forEach(function (k) { out[lower(k)] = true; });
    } else if (typeof c.forEach === 'function') {
      c.forEach(function (k) { out[lower(k)] = true; });
    } else if (typeof c === 'object') {
      Object.keys(c).forEach(function (k) { if (c[k]) out[lower(k)] = true; });
    }
    return out;
  }

  function isChecked(item) {
    return !!((item.key && checkedLookup[item.key]) || (item.legacyKey && checkedLookup[item.legacyKey]));
  }

  function prepItems() {
    const list = [];
    if (Array.isArray(model.items)) {
      model.items.forEach(function (entry) {
        if (entry) list.push(normItem(entry));
      });
    } else if (model.itemGroups && typeof model.itemGroups === 'object') {
      Object.keys(model.itemGroups).forEach(function (group) {
        (model.itemGroups[group] || []).forEach(function (entry) {
          if (!entry) return;
          const it = normItem(entry);
          it.group = group;
          list.push(it);
        });
      });
    }
    checkedLookup = buildCheckedLookup();
    list.forEach(function (it) {
      if (it.checked === undefined && it.key && isChecked(it)) it.checked = true;
    });
    return list;
  }

  function scanOf(item) {
    const live = scanStore[item.key];
    const state = live ? live.state : item.scan;
    const count = live && live.count !== undefined ? live.count : item.count;
    return { state: SCAN[state] ? state : null, count: count };
  }

  function updatePrepCount() {
    const items = prepItems();
    let need = 0;
    let ready = 0;
    let missing = 0;
    let anyCounted = false;
    items.forEach(function (it) {
      const g = groupKey(it);
      if (g === 'required' || g === 'teleports' || g === 'combat') anyCounted = true;
    });
    items.forEach(function (it) {
      if (it.plain) return;
      const g = groupKey(it);
      if (anyCounted && !(g === 'required' || g === 'teleports' || g === 'combat')) return;
      if (!anyCounted && g === 'during') return;
      need++;
      const sc = scanOf(it);
      if (it.checked || sc.state === 'ok') ready++;
      else if (sc.state === 'missing') missing++;
    });
    prepMissing = need - ready;
    paintKit();
    prepCount.classList.toggle('hidden', need === 0);
    prepCount.className = 'badge prep-count ' + (need && ready === need ? 'is-done' : missing ? 'is-bad' : 'is-muted') + (need === 0 ? ' hidden' : '');
    prepCount.textContent = need && ready === need ? '✓ ' + ready + '/' + need + ' ready' : missing ? '✕ ' + missing + ' missing · ' + ready + '/' + need : ready + '/' + need + ' ready';
  }

  // itemRows[key] is a list: the same item can sit in two groups
  function applyScanBadge(key) {
    (itemRows[key] || []).forEach(function (row) {
      const sc = scanOf(row.item);
      const s = sc.state ? SCAN[sc.state] : null;
      row.badge.className = 'badge scan-badge ' + (s ? s.cls : 'hidden');
      row.badge.textContent = s ? s.text : '';
      row.badge.title = s ? s.title : '';
      row.count.textContent = sc.count !== undefined && sc.count !== null && sc.state ? 'have ' + sc.count : '';
      row.li.setAttribute('data-scan', sc.state || 'none');
    });
  }

  function renderPrep() {
    clear(prepGroups);
    Object.keys(itemRows).forEach(function (k) { delete itemRows[k]; });
    const items = prepItems();
    const reqs = Array.isArray(model.requirements) ? model.requirements : [];
    const rewards = Array.isArray(model.rewards) ? model.rewards : [];
    const hasAny = items.length || reqs.length || rewards.length || model.claim;
    prep.classList.toggle('hidden', !hasAny);
    if (!hasAny) {
      prepMissing = 0;
      return;
    }

    if (reqs.length) {
      const g = h('div', 'prep-group');
      g.appendChild(h('div', 'prep-group-title', 'requirements'));
      const row = h('div', 'req-row');
      reqs.forEach(function (r) { row.appendChild(reqChip(r)); });
      g.appendChild(row);
      prepGroups.appendChild(g);
    }

    GROUPS.forEach(function (group) {
      const members = items.filter(function (it) { return groupKey(it) === group.key; });
      if (!members.length) return;
      const g = h('div', 'prep-group');
      g.setAttribute('data-group', group.key);
      const title = h('div', 'prep-group-title');
      title.appendChild(h('span', null, group.label));
      title.appendChild(h('span', 'prep-group-count mono', String(members.length)));
      g.appendChild(title);
      const ul = h('ul', 'items');
      members.forEach(function (it) {
        const depth = Math.max(0, Math.min(3, num(it.depth)));
        if (it.plain || !it.name) {
          const li = h('li', 'item item-plain');
          if (depth) li.style.paddingLeft = (depth * 14) + 'px';
          li.appendChild(h('span', 'item-bullet', '•'));
          li.appendChild(h('span', 'item-name', it.text || it.name));
          ul.appendChild(li);
          return;
        }
        const li = h('li', 'item' + (it.checked ? ' done' : ''));
        if (depth) li.style.paddingLeft = (depth * 14) + 'px';
        li.setAttribute('role', 'checkbox');
        li.setAttribute('aria-checked', String(!!it.checked));
        li.tabIndex = 0;
        li.title = 'click to tick by hand';
        li.appendChild(checkBox(it.checked ? 'done' : 'todo'));
        // "3× Rope": the count leads, the name stays the item's own
        const counted = hasQty(it.qty) && String(it.qty) !== '1';
        const name = h('span', 'item-name');
        if (counted) {
          name.appendChild(h('span', 'item-qty mono', it.qty + '×'));
          name.appendChild(document.createTextNode(' ' + it.name));
        } else {
          name.textContent = it.label || it.name;
        }
        if (it.label && it.label !== it.name) name.title = it.label;
        li.appendChild(name);
        const count = h('span', 'item-count mono');
        const sb = h('span', 'badge scan-badge hidden');
        li.appendChild(count);
        li.appendChild(sb);
        const info = button('mini-btn item-info', 'ℹ', 'how to get this item (wiki summary)');
        info.setAttribute('aria-label', 'item info');
        info.addEventListener('click', function (e) {
          e.stopPropagation();
          call('onOpenItemInfo', it.page || it.name);
        });
        li.appendChild(info);
        function toggle() {
          const next = !it.checked;
          call('onToggleItem', it.name, next);
          // a tick saved under the old "3 rope" spelling has to go too
          if (!next && it.legacyKey !== it.key && checkedLookup[it.legacyKey]) call('onToggleItem', it.legacyKey, false);
        }
        li.addEventListener('click', toggle);
        li.addEventListener('keydown', function (e) {
          if (e.target !== li) return;
          if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggle(); }
        });
        ul.appendChild(li);
        (itemRows[it.key] = itemRows[it.key] || []).push({ li: li, badge: sb, count: count, item: it });
        applyScanBadge(it.key);
      });
      g.appendChild(ul);
      prepGroups.appendChild(g);
    });

    if (rewards.length || model.claim) {
      const g = h('div', 'prep-group');
      g.appendChild(h('div', 'prep-group-title', 'rewards'));
      const ul = h('ul', 'items');
      rewards.forEach(function (r) {
        const li = h('li', 'item item-plain');
        li.appendChild(h('span', 'item-bullet', '•'));
        li.appendChild(h('span', 'item-name', r));
        ul.appendChild(li);
      });
      g.appendChild(ul);
      if (model.claim) g.appendChild(h('div', 'step-note', model.claim));
      prepGroups.appendChild(g);
    }

    const scannable = items.some(function (it) { return !it.plain && it.name; });
    const canScan = model.canScan !== undefined ? !!model.canScan : (scannable && !model.isTasks);
    scanBtn.classList.toggle('hidden', !canScan);
    scanBtn.disabled = !!model.scanning;
    scanBtn.textContent = model.scanning ? 'scanning…' : 'scan backpack';
    const st = model.scanStatus || scanStatusText;
    scanStatus.classList.toggle('hidden', !st);
    scanStatus.textContent = st || '';
    updatePrepCount();
  }

  // ---- notes ------------------------------------------------------------
  function setNotesState(kind, text) {
    notesState.className = 'notes-state' + (kind ? ' ' + kind : '');
    notesState.textContent = text || '';
  }

  // saves a pending edit to the quest it was typed on. the state line is only
  // touched while that quest is still the one on screen
  function flushNote() {
    if (noteTimer) { clearTimeout(noteTimer); noteTimer = null; }
    if (!noteDirty) return undefined;
    noteDirty = false;
    const title = pendingNoteTitle !== null ? pendingNoteTitle : questKey;
    pendingNoteTitle = null;
    const text = noteArea.value;
    function showing() { return !destroyed && title === questKey; }
    let res;
    try {
      res = call('onSaveNote', text, title);
    } catch (err) {
      if (showing()) setNotesState('is-bad', '✕ not saved');
      throw err;
    }
    if (res && typeof res.then === 'function') {
      if (showing()) setNotesState('', 'saving…');
      res.then(function () {
        if (showing() && !noteDirty) setNotesState('is-done', '✓ saved');
      }, function () {
        if (showing()) setNotesState('is-bad', '✕ not saved');
      });
    } else if (showing()) {
      setNotesState('is-done', '✓ saved');
    }
    return res;
  }

  function renderNotes(questChanged) {
    const incoming = typeof model.note === 'string' ? model.note : '';
    if (questChanged || (document.activeElement !== noteArea && !noteDirty)) {
      if (noteArea.value !== incoming) noteArea.value = incoming;
      if (questChanged) setNotesState(incoming ? 'has-note' : '', incoming ? '● has notes' : '');
    }
  }

  // ---- step list --------------------------------------------------------
  function filterTerms() {
    return filterText.toLowerCase().split(/\s+/).filter(Boolean);
  }

  function haystack(entry) {
    if (entry.hay === undefined) {
      const s = entry.step;
      const parts = [s.text, s.note];
      if (s.task) parts.push(s.task.name, s.task.description, s.task.notes);
      stepSubs(s).forEach(function (sub) { parts.push(sub && sub.text); });
      normChat(s).forEach(function (c) { parts.push(c.text); });
      entry.hay = parts.filter(Boolean).join(' \n ').toLowerCase();
    }
    return entry.hay;
  }

  function matchesFilter(entry, terms) {
    const hay = haystack(entry);
    for (let i = 0; i < terms.length; i++) {
      if (hay.indexOf(terms[i]) === -1) return false;
    }
    return true;
  }

  function disarmUpTo() {
    if (upToTimer) { clearTimeout(upToTimer); upToTimer = null; }
    const key = upToArmedKey;
    upToArmedKey = null;
    if (key !== null && upToPaint[key]) upToPaint[key]();
  }

  // "tick up to here": for a later step, when the game is already further along
  function upToButton(entry) {
    const n = entry.undoneBefore;
    const steps = n + ' earlier step' + (n === 1 ? '' : 's');
    const btn = button('step-upto');
    btn.appendChild(h('span', 'step-upto-glyph', '✓'));
    const text = h('span', 'step-upto-text');
    btn.appendChild(text);
    function paint() {
      const armed = upToArmedKey === entry.key;
      btn.classList.toggle('armed', armed);
      text.textContent = armed ? 'tick ' + n + ' earlier?' : 'here';
      btn.title = armed
        ? 'click again to tick the ' + steps
        : 'tick up to here — already at this step in game? marks the ' + steps + ' done';
      btn.setAttribute('aria-label', armed ? 'confirm: tick the ' + steps : 'tick up to here (' + steps + ')');
    }
    upToPaint[entry.key] = paint;
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      // one step is a plain tick; a bulk tick asks for a second click
      if (n > 1 && upToArmedKey !== entry.key) {
        disarmUpTo();
        upToArmedKey = entry.key;
        upToTimer = setTimeout(disarmUpTo, 3500);
        paint();
        return;
      }
      disarmUpTo();
      const earlier = flat.slice(0, entry.index).filter(function (f) { return !f.done; });
      call('onCompleteUpTo', entry.step, {
        index: entry.index,
        count: earlier.length,
        steps: earlier.map(function (f) { return f.step; }),
        keys: earlier.map(function (f) { return f.key; }),
      });
    });
    paint();
    return btn;
  }

  function stepCard(entry, filtering) {
    const step = entry.step;
    const isCur = curEntry === entry;
    const state = entry.done ? 'done' : isCur ? 'current' : 'todo';
    const card = h('div', 'step step-card');
    cardEls[entry.key] = card;
    card.setAttribute('data-state', state);
    card.setAttribute('data-key', entry.key);
    card.setAttribute('role', 'checkbox');
    card.setAttribute('aria-checked', String(entry.done));
    card.tabIndex = 0;
    card.appendChild(checkBox(state));
    const body = h('div', 'step-main');
    const label = oneLine(step.text || (step.task && step.task.name), 60);
    if (step.task) {
      taskBody(body, step.task);
    } else {
      const text = h('div', 'step-text');
      appendRich(text, step.text, step.links);
      body.appendChild(text);
      const chips = h('div', 'step-chips');
      if (!entry.done) {
        const routeChip = rowRouteChip(entry, filtering);
        if (routeChip) chips.appendChild(routeChip);
      }
      const chat = normChat(step);
      if (chat.length) {
        chips.appendChild(h('span', 'chip chip-chat mono', 'chat ' + chat.map(function (c) { return c.key; }).join(' • ')));
      }
      (step.maps || []).forEach(function (m, i) { chips.appendChild(mapChip(step.maps, i, label)); });
      if (chips.firstChild) body.appendChild(chips);
      if (step.note) body.appendChild(h('div', 'step-note', step.note));
      (step.images || []).forEach(function (im) {
        const fig = guideImage(im);
        if (fig) body.appendChild(fig);
      });
      const subs = subList(step);
      if (subs) body.appendChild(subs);
    }
    card.appendChild(body);
    if (canCompleteUpTo && !entry.done && entry.undoneBefore > 0) card.appendChild(upToButton(entry));
    function toggle() { call('onToggleStep', step, !entry.done); }
    card.addEventListener('click', toggle);
    card.addEventListener('keydown', function (e) {
      if (e.target !== card) return;
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggle(); }
    });
    return card;
  }

  function jumpShown() {
    if (model.compactMode || !flat.length) return false;
    return jumpPref !== null ? jumpPref : flat.length >= JUMP_AUTO_STEPS;
  }

  function paintJump() {
    const shown = jumpShown();
    jumpBar.classList.toggle('hidden', !shown);
    jumpBtn.classList.toggle('hidden', !flat.length);
    jumpBtn.classList.toggle('active', shown);
    jumpBtn.setAttribute('aria-pressed', String(shown));
    jumpBtn.title = shown
      ? 'hide the jump / filter bar'
      : 'jump to a section or filter the steps ( / )';
    const filtering = shown && filterTerms().length > 0;
    filterCount.classList.toggle('hidden', !filtering);
    filterCount.classList.toggle('is-none', filtering && matchCount === 0);
    filterCount.textContent = filtering ? matchCount + '/' + flat.length : '';
    filterCount.title = filtering ? matchCount + ' of ' + flat.length + ' steps match' : '';
    filterClear.classList.toggle('hidden', !filterText);
    filterKey.classList.toggle('hidden', !!filterText || document.activeElement === filterInput);
  }

  // section quick-jump: every section with its done/total, plus "current step"
  function renderSecSelect(allBySection) {
    const named = sections.length > 1 || !!(sections[0] && sections[0].title);
    secSelect.classList.toggle('hidden', !named);
    if (!named || document.activeElement === secSelect) return;
    const rows = [];
    sections.forEach(function (sec, si) {
      const entries = allBySection[si] || [];
      if (!entries.length) return;
      const done = entries.filter(function (e) { return e.done; }).length;
      const mark = done === entries.length ? '✓' : (curEntry && curEntry.si === si) ? '▶' : '·';
      rows.push([String(si), mark + ' ' + (sec.title || 'steps') + '  ' + done + '/' + entries.length]);
    });
    const sig = (curEntry ? 'c' : '-') + '|' + rows.map(function (r) { return r[1]; }).join('|');
    if (sig === secSignature) return;
    secSignature = sig;
    clear(secSelect);
    const lead = h('option', null, '§ jump to…');
    lead.value = '';
    secSelect.appendChild(lead);
    if (curEntry) {
      const cur = h('option', null, '▶ current step');
      cur.value = 'cur';
      secSelect.appendChild(cur);
    }
    rows.forEach(function (r) {
      const o = h('option', null, r[1]);
      o.value = r[0];
      secSelect.appendChild(o);
    });
    secSelect.value = '';
  }

  // a section's counts and whether it is open; filtering opens every section
  function sectionState(si, all) {
    const doneCount = all.filter(function (e) { return e.done; }).length;
    const complete = all.length > 0 && doneCount === all.length;
    const hasCur = !!curEntry && curEntry.si === si;
    const open = sectionOpen[si] !== undefined ? sectionOpen[si] : (!complete || hasCur);
    return { doneCount: doneCount, complete: complete, hasCur: hasCur, open: open, total: all.length };
  }

  function entriesBySection() {
    const out = {};
    flat.forEach(function (e) { (out[e.si] = out[e.si] || []).push(e); });
    return out;
  }

  function renderSteps() {
    const keep = scroll.scrollTop;
    clear(stepsEl);
    upToPaint = {};
    cardEls = {};
    secEls = {};
    matchCount = 0;
    stepsEl.classList.toggle('hidden', !!model.compactMode);
    if (model.compactMode) {
      paintJump();
      return keep;
    }
    const terms = jumpShown() ? filterTerms() : [];
    const filtering = terms.length > 0;
    const allBySection = {};
    const bySection = {};
    flat.forEach(function (e) {
      (allBySection[e.si] = allBySection[e.si] || []).push(e);
      if (filtering && !matchesFilter(e, terms)) return;
      if (filtering) matchCount++;
      (bySection[e.si] = bySection[e.si] || []).push(e);
    });
    const frag = document.createDocumentFragment();
    sections.forEach(function (sec, si) {
      const all = allBySection[si] || [];
      const entries = bySection[si] || [];
      // the filter never hides the hero card, only rows and empty sections
      if (filtering && !entries.length) return;
      const ss = sectionState(si, all);
      const doneCount = ss.doneCount;
      const complete = ss.complete;
      const hasCur = ss.hasCur;
      const open = filtering || ss.open;
      const block = h('section', 'sec' + (open ? ' open' : ''));
      block.setAttribute('data-state', complete ? 'done' : hasCur ? 'current' : 'todo');
      block.setAttribute('data-si', String(si));
      secEls[si] = { block: block, frac: null };
      if (sec.title || sections.length > 1) {
        const headBtn = button('sec-head', '', filtering
          ? 'clear the filter to collapse sections'
          : open ? 'collapse this section' : 'expand this section');
        headBtn.setAttribute('aria-expanded', String(open));
        headBtn.appendChild(h('span', 'caret', open ? '▾' : '▸'));
        headBtn.appendChild(h('span', 'sec-title', sec.title || 'steps'));
        if (filtering) headBtn.appendChild(h('span', 'sec-match mono', entries.length + (entries.length === 1 ? ' match' : ' matches')));
        const frac = h('span', 'sec-frac mono' + (complete ? ' is-done' : ''), (complete ? '✓ ' : '') + doneCount + '/' + all.length);
        headBtn.appendChild(frac);
        secEls[si].frac = frac;
        headBtn.addEventListener('click', function () {
          if (filtering) return;
          sectionOpen[si] = !open;
          const top = renderSteps();
          scroll.scrollTop = top;
        });
        block.appendChild(headBtn);
      }
      if (open) {
        if (!filtering) {
          (sec.needed || []).forEach(function (n) { block.appendChild(h('div', 'sec-needed', n)); });
          (sec.images || []).forEach(function (im) {
            const fig = guideImage(im);
            if (fig) block.appendChild(fig);
          });
        }
        entries.forEach(function (e) { block.appendChild(stepCard(e, filtering)); });
      }
      frag.appendChild(block);
    });
    if (filtering && !matchCount) {
      const none = h('div', 'steps-empty');
      none.appendChild(h('span', 'steps-empty-text', 'no step matches “' + oneLine(filterText, 40) + '”'));
      const clearBtn = button('btn btn-small', '✕ clear filter');
      clearBtn.addEventListener('click', function () { setFilter(''); });
      none.appendChild(clearBtn);
      frag.appendChild(none);
    }
    stepsEl.appendChild(frag);
    renderSecSelect(allBySection);
    paintJump();
    return keep;
  }

  function scrollTargetFor(active) {
    for (let prev = active.previousElementSibling; prev; prev = prev.previousElementSibling) {
      if (prev.classList.contains('step')) return active;
      if (prev.classList.contains('sec-head')) return prev;
    }
    return active;
  }

  // the sticky jump bar covers the top of the list, so targets stop below it
  function stickyPad() {
    return 8 + (jumpBar.classList.contains('hidden') ? 0 : jumpBar.offsetHeight);
  }

  function scrollToEl(target, smooth) {
    const delta = target.getBoundingClientRect().top - scroll.getBoundingClientRect().top - stickyPad();
    const top = Math.max(0, scroll.scrollTop + delta);
    if (smooth && typeof scroll.scrollTo === 'function') {
      try { scroll.scrollTo({ top: top, behavior: 'smooth' }); return; } catch (e) { /* older engines */ }
    }
    scroll.scrollTop = top;
  }

  function scrollToCurrent(smooth) {
    const active = stepsEl.querySelector('.step[data-state="current"]');
    if (!active) return;
    scrollToEl(scrollTargetFor(active), smooth);
  }

  // ---- jump / filter bar ------------------------------------------------
  function setFilter(text) {
    filterText = String(text || '');
    if (filterInput.value !== filterText) filterInput.value = filterText;
    renderSteps();
    if (filterTerms().length) {
      // matches start right under the bar
      const delta = stepsEl.getBoundingClientRect().top - scroll.getBoundingClientRect().top - stickyPad() + 4;
      scroll.scrollTop = Math.max(0, scroll.scrollTop + delta);
    } else {
      scrollToCurrent(false);
    }
  }

  function openJumpBar(focus) {
    jumpPref = true;
    // the list is hidden in compact mode; leaving it re-renders with the bar
    if (model.compactMode) call('onToggleCompact');
    else paintJump();
    if (focus !== false && jumpShown()) {
      filterInput.focus();
      filterInput.select();
    }
  }

  function closeJumpBar() {
    jumpPref = false;
    if (document.activeElement === filterInput || document.activeElement === secSelect) document.activeElement.blur();
    if (filterText) setFilter('');
    else paintJump();
  }

  function jumpToSection(si) {
    if (filterText) {
      filterText = '';
      filterInput.value = '';
    }
    sectionOpen[si] = true;
    renderSteps();
    const block = stepsEl.querySelector('.sec[data-si="' + si + '"]');
    if (block) scrollToEl(block, true);
  }

  function jumpToCurrent() {
    if (!curEntry) return;
    if (filterText) {
      filterText = '';
      filterInput.value = '';
    }
    sectionOpen[curEntry.si] = true;
    renderSteps();
    scrollToCurrent(true);
  }

  function realignOnImageLoad(key) {
    const imgs = stepsEl.querySelectorAll('.guide-img img');
    Array.prototype.forEach.call(imgs, function (im) {
      if (im.complete) return;
      function realign() {
        im.removeEventListener('load', realign);
        im.removeEventListener('error', realign);
        if (lastScrolledKey === key && Date.now() <= alignDeadline) scrollToCurrent(false);
      }
      im.addEventListener('load', realign);
      im.addEventListener('error', realign);
    });
  }

  // ---- dock / menu / free pad -------------------------------------------
  function setToggle(t, isOn) {
    t.el.classList.toggle('active', !!isOn);
    t.el.setAttribute('aria-pressed', String(!!isOn));
    t.glyph.textContent = isOn ? '●' : '○';
    t.word.textContent = isOn ? 'on' : 'off';
  }

  function placeFreeDot(fx, fy) {
    freeDot.style.left = (fx * 100) + '%';
    freeDot.style.top = (fy * 100) + '%';
    freeCoords.textContent = 'x ' + Math.round(fx * 100) + '% · y ' + Math.round(fy * 100) + '%';
  }

  function renderDock() {
    setToggle(overlayT, model.overlayOn);
    setToggle(assistT, model.assistOn);
    setToggle(autoT, model.autoOn);
    assistT.el.classList.toggle('hidden', !!model.isTasks);
    autoT.el.classList.toggle('hidden', !!model.isTasks);
    const vision = visionShown();
    visionT.el.classList.toggle('hidden', !vision);
    dock.setAttribute('data-cols', model.isTasks ? '3' : vision ? '6' : '5');
    paintVisionDock();
    autoT.el.disabled = !model.assistOn && !model.autoOn;
    const pos = model.overlayPos || 'tc';
    if (posSelect.value !== pos) posSelect.value = pos;
    freePad.classList.toggle('hidden', pos !== 'free');
    if (pos === 'free' && !freeDragging) {
      const f = model.overlayFree || {};
      placeFreeDot(f.fx !== undefined ? num(f.fx) : 0.5, f.fy !== undefined ? num(f.fy) : 0.1);
    }
    compactGlyph.textContent = model.compactMode ? '☰' : '▤';
    compactLabel.textContent = model.compactMode ? 'expand' : 'compact';
    compactBtn.title = model.compactMode ? 'show the full step list' : 'hide the step list — just this card';
    compactBtn.classList.toggle('active', !!model.compactMode);
    containerEl.setAttribute('data-compact', model.compactMode ? 'true' : 'false');
    compactPill.classList.toggle('hidden', !model.compactMode);
    compactNote.classList.toggle('hidden', !model.compactMode || !flat.length);
    compactNoteText.textContent = 'step list hidden — show all ' + flat.length + ' steps';
  }

  // ---- vision bridge / auto-progress ------------------------------------
  // the dock toggle and inspector only exist where something can drive them
  function visionWired() {
    return typeof on.onToggleVision === 'function' || bridge.visionAvailable !== undefined || !!bridge.visionOn;
  }
  function visionShown() {
    return !model.isTasks && visionWired();
  }
  function visionUsable() {
    return bridge.visionAvailable !== false;
  }

  function paintVisionDock() {
    const isOn = !!bridge.visionOn;
    const bs = bridge.bridgeStatus || {};
    setToggle(visionT, isOn);
    const busy = isOn && !!bs.busy;
    visionT.el.classList.toggle('busy', busy);
    if (busy) visionT.word.textContent = 'read';
    // with no api key it can still be switched off, never on
    visionT.el.disabled = !visionUsable() && !isOn;
    visionT.el.title = !visionUsable()
      ? 'vision bridge unavailable — add a gemini api key to the companion server to read the screen with gemini flash'
      : (isOn ? 'vision bridge on — ' + (busy ? 'reading the game screen now. ' : '') : 'vision bridge off — ')
        + 'gemini flash reads scaled or transparent dialogue, non-dialogue steps and the activity tracker to drive auto';
  }

  function paintVisionCallout() {
    const opt = bridge.visionOption;
    const key = optionKey(opt);
    const text = opt && opt.text ? String(opt.text) : '';
    const show = !!curEntry && !model.isTasks && !!opt && !!(key || text);
    visionCallout.classList.toggle('hidden', !show);
    if (!show) return;
    vcKey.textContent = key ? '[' + key + ']' : '[?]';
    vcKey.classList.toggle('is-unknown', !key);
    vcText.textContent = text ? '“' + text + '”' : 'option read by the vision bridge';
    const speaker = opt.speaker ? String(opt.speaker) : '';
    vcSpeaker.classList.toggle('hidden', !speaker);
    vcSpeaker.textContent = speaker;
    vcSpeaker.title = speaker ? 'speaking: ' + speaker : '';
    visionCallout.title = 'vision bridge read this dialogue option off the screen — press ' + (key || 'it') + ' in game';
  }

  function decisionId(d) {
    return d ? String(d.ts || '') + '|' + String(d.fromIdx) + '>' + String(d.toIdx) + '|' + String(d.reason || '') : '';
  }

  function decisionReason(d) {
    let text = d.reason ? String(d.reason) : (typeof d.toIdx === 'number' ? 'moved on to step ' + (d.toIdx + 1) : 'step ticked');
    const skipped = num(d.skippedCount);
    if (skipped > 0 && !/skip/i.test(text)) text += ' (skipped ' + skipped + ' step' + (skipped === 1 ? '' : 's') + ')';
    return text;
  }

  function decisionFresh(d) {
    if (!d || model.isTasks) return false;
    if (decisionId(d) === reasonGone) return false;
    const ts = Number(d.ts);
    if (isFinite(ts) && ts > 0 && Date.now() - ts > AUTO_REASON_MS) return false;
    // the undo only makes sense while the step auto moved to is still current
    if (typeof d.toIdx === 'number') {
      if (curEntry) return curEntry.index === d.toIdx;
      return flat.length > 0 && (d.toIdx >= flat.length || d.toIdx < 0);
    }
    return true;
  }

  function paintReasonBar() {
    if (reasonTimer) { clearTimeout(reasonTimer); reasonTimer = null; }
    const d = bridge.lastAutoDecision;
    const show = decisionFresh(d);
    reasonBar.classList.toggle('hidden', !show);
    if (!show) return;
    const text = decisionReason(d);
    reasonText.textContent = text;
    const pct = confPct(d.confidence);
    const meta = sourceWord(d.source) + (pct !== null ? ' · ' + pct + '%' : '');
    reasonMeta.textContent = meta;
    reasonBar.setAttribute('data-source', sourceWord(d.source));
    reasonBar.title = 'auto-advanced: ' + text + ' — ' + meta + (d.ts ? ' at ' + clockTime(d.ts) : '');
    const ts = Number(d.ts);
    if (isFinite(ts) && ts > 0) {
      reasonTimer = setTimeout(function () {
        reasonTimer = null;
        if (!destroyed) paintReasonBar();
      }, Math.max(50, AUTO_REASON_MS - (Date.now() - ts) + 30));
    }
  }

  function setSignal(sig, isOn, onText, offText) {
    sig.el.setAttribute('data-on', isOn ? 'true' : 'false');
    sig.glyph.textContent = isOn ? onText : offText;
  }

  function logEntries() {
    const bs = bridge.bridgeStatus || {};
    const out = [];
    const seen = {};
    function add(e, fromAuto) {
      if (!e || typeof e !== 'object') return;
      const reason = e.reason || e.text || e.message || '';
      const ts = Number(e.ts || e.time || e.at) || 0;
      const id = ts + '|' + reason;
      if (seen[id]) return;
      seen[id] = true;
      out.push({
        ts: ts,
        source: sourceWord(e.source || e.kind || (fromAuto ? 'auto' : '')),
        confidence: confPct(e.confidence !== undefined ? e.confidence : e.conf),
        reason: fromAuto ? decisionReason(e) : String(reason || e.screenType || '—'),
        advanced: fromAuto || !!e.advanced,
      });
    }
    autoLog.forEach(function (d) { add(d, true); });
    (Array.isArray(bs.recentLog) ? bs.recentLog : []).forEach(function (e) { add(e, false); });
    out.sort(function (a, b) { return b.ts - a.ts; });
    return out.slice(0, BRIDGE_LOG_ROWS);
  }

  function paintInspector() {
    const show = !model.isTasks;
    inspector.classList.toggle('hidden', !show);
    if (!show) return;
    const bs = bridge.bridgeStatus || {};
    const tel = lastTel || {};
    const telState = lower(tel.state);
    const assistLive = !!model.assistOn && tel.running !== false && telState !== 'off' && telState !== 'error' && telState !== 'blocked';
    const a1 = bs.alt1 || bs.signals || {};
    const dialogOn = a1.dialog !== undefined ? !!a1.dialog : assistLive;
    const chatOn = a1.chat !== undefined ? !!a1.chat : assistLive;
    const wd = bs.watchdog || {};
    const wdRunning = !!wd.running;
    const wdActive = !!wd.active;
    const visionLive = !!bridge.visionOn && bs.running !== false;
    setSignal(sigWatchdog, wdRunning, wdActive ? '● live' : '✓ armed', '○ off');
    setSignal(sigDialog, dialogOn, '✓', '○');
    setSignal(sigChat, chatOn, '✓', '○');
    setSignal(sigVision, visionLive, '● live', visionUsable() ? '○ off' : '○ no key');
    sigWatchdog.el.title = wdRunning
      ? ('listening for Watchdog digital RGB beacons (non-OCR' + (wd.packets ? ' · ' + wd.packets + ' seen' : '') + ')')
      : 'Watchdog digital beacon receiver is idle (enable auto in Alt1)';
    sigDialog.el.title = dialogOn ? 'alt1 is reading the dialogue box' : 'alt1 dialogue reader is idle (turn on assist)';
    sigChat.el.title = chatOn ? 'alt1 is watching the chatbox' : 'alt1 chatbox watcher is idle (turn on assist)';
    sigVision.el.title = visionLive ? 'the gemini flash vision bridge is reading the screen'
      : visionUsable() ? 'vision bridge is off' : 'vision bridge needs a gemini api key on the companion server';

    watchdogPackBtn.classList.toggle('hidden', typeof on.onCopyWatchdogPack !== 'function');
    const canCheck = typeof on.onScanVisionNow === 'function' && visionUsable();
    checkNowBtn.classList.toggle('hidden', typeof on.onScanVisionNow !== 'function');
    checkNowBtn.disabled = !canCheck || scanPending || !!bs.busy;
    checkNowBtn.lastChild.textContent = scanPending || bs.busy ? 'checking…' : 'check now';

    inspState.textContent = wdActive ? '● watchdog live' : visionLive ? (bs.busy ? '● reading' : '● vision live') : (wdRunning ? '✓ watchdog armed' : dialogOn ? '✓ alt1 only' : '○ idle');
    inspState.setAttribute('data-state', (wdActive || visionLive) ? 'live' : (wdRunning || dialogOn) ? 'alt1' : 'off');

    const stats = [];
    if (typeof bs.calls === 'number') stats.push(bs.calls + ' call' + (bs.calls === 1 ? '' : 's'));
    if (typeof bs.advances === 'number') stats.push(bs.advances + ' advance' + (bs.advances === 1 ? '' : 's'));
    if (typeof bs.avgLatencyMs === 'number' && bs.avgLatencyMs > 0) stats.push(Math.round(bs.avgLatencyMs) + ' ms avg');
    bridgeStats.classList.toggle('hidden', !stats.length);
    bridgeStats.textContent = stats.join(' · ');

    clear(bridgeLast);
    const lastBits = bs.lastScreenType || bs.lastReason;
    bridgeLast.classList.toggle('hidden', !lastBits);
    if (lastBits) {
      bridgeLast.appendChild(h('span', 'bridge-last-label', 'last look'));
      if (bs.lastScreenType) bridgeLast.appendChild(h('span', 'bridge-screen mono', String(bs.lastScreenType)));
      if (bs.lastReason) bridgeLast.appendChild(h('span', 'bridge-last-reason', String(bs.lastReason)));
    }

    clear(bridgeLog);
    const rows = logEntries();
    rows.forEach(function (e) {
      const li = h('li', 'bridge-log-row' + (e.advanced ? ' is-advance' : ''));
      li.setAttribute('data-source', e.source);
      if (e.ts) li.appendChild(h('span', 'bridge-log-time mono', clockTime(e.ts)));
      const src = h('span', 'bridge-src', (e.advanced ? '⚡ ' : '') + e.source);
      src.setAttribute('data-source', e.source);
      li.appendChild(src);
      if (e.confidence !== null) {
        const c = h('span', 'bridge-conf mono' + (e.confidence < 60 ? ' is-low' : ''), e.confidence + '%');
        c.title = 'confidence';
        li.appendChild(c);
      }
      li.appendChild(h('span', 'bridge-log-reason', e.reason));
      bridgeLog.appendChild(li);
    });
    logEmpty.classList.toggle('hidden', rows.length > 0);
    bridgeLog.classList.toggle('hidden', !rows.length);
  }

  function noteDecision(d) {
    if (!d || typeof d !== 'object') return;
    const id = decisionId(d);
    if (autoLog.length && decisionId(autoLog[0]) === id) return;
    autoLog = [d].concat(autoLog.filter(function (x) { return decisionId(x) !== id; })).slice(0, 20);
  }

  function paintBridge() {
    paintVisionCallout();
    paintReasonBar();
    paintInspector();
    paintVisionDock();
    paintKit();
  }

  // ---- quick kit ----------------------------------------------------------
  function wired(name) {
    return typeof on[name] === 'function';
  }

  function geWired() {
    return wired('onLoadGePrices') || !!geState;
  }

  function paintKit() {
    const wdOn = wired('onCopyWatchdogPack');
    const bankOn = wired('onCopyBankQuery');
    const geOn = geWired();
    const show = !model.isTasks && !!(model.title || model.name) && (wdOn || bankOn || geOn);
    kitBar.classList.toggle('hidden', !show);
    gePanel.classList.toggle('hidden', !(show && geOn && geOpen));
    if (!show) return;

    kitWatchdog.classList.toggle('hidden', !wdOn);
    const wd = (bridge.bridgeStatus && bridge.bridgeStatus.watchdog) || {};
    const wdState = wd.active ? 'live' : wd.running ? 'armed' : 'off';
    kitWatchdog.setAttribute('data-state', wdState);
    kitWdState.classList.toggle('hidden', wdState === 'off');
    kitWdState.textContent = wdState === 'live' ? '● live' : wdState === 'armed' ? '✓ armed' : '';
    const sum = model.watchdogSummary && typeof model.watchdogSummary === 'object' ? model.watchdogSummary : null;
    const bits = [];
    if (sum) {
      if (sum.triggers !== undefined) bits.push(num(sum.triggers) + ' triggers');
      if (sum.coords !== undefined) bits.push(num(sum.coords) + ' coords');
      if (sum.inv !== undefined) bits.push(num(sum.inv) + ' inventory checks');
    }
    kitWatchdog.title = 'copy the Watchdog 3D trigger pack for this quest — paste in RS3 Watchdog → Import'
      + (bits.length ? ' (' + bits.join(' · ') + ')' : '')
      + (wdState === 'live' ? ' · watchdog is live' : wdState === 'armed' ? ' · watchdog is armed' : '');

    kitBank.classList.toggle('hidden', !bankOn);
    const missing = typeof model.prepMissingCount === 'number' && isFinite(model.prepMissingCount)
      ? Math.max(0, Math.round(model.prepMissingCount)) : prepMissing;
    kitBankPill.classList.toggle('hidden', !(missing > 0));
    kitBankPill.textContent = missing > 0 ? String(missing) : '';
    kitBank.title = missing > 0
      ? 'copy a RuneQL bank search query for the ' + missing + ' missing item' + (missing === 1 ? '' : 's')
      : 'copy a RuneQL bank search query for this quest’s items';
    kitBank.setAttribute('aria-label', 'bank query' + (missing > 0 ? ', ' + missing + ' missing' : ''));

    kitGe.classList.toggle('hidden', !geOn);
    kitGe.classList.toggle('active', geOpen);
    kitGe.setAttribute('aria-expanded', String(geOpen));
    kitGeCaret.textContent = geOpen ? '▴' : '▾';
    geRefresh.classList.toggle('hidden', !wired('onLoadGePrices'));

    // "click blue" breadcrumb spotlight: only the ONE next setup step glows cyan.
    const nextIsBank = bankOn && missing > 0 && !bankCopied;
    const nextIsWd = !nextIsBank && wdOn && !wdCopied && wdState !== 'live';
    kitBank.classList.toggle('is-next-click', nextIsBank);
    kitBank.classList.toggle('is-step-done', bankCopied);
    kitWatchdog.classList.toggle('is-next-click', nextIsWd);
    kitWatchdog.classList.toggle('is-step-done', wdCopied || wdState === 'live');
  }

  function flashKit(ok, text) {
    if (destroyed) return;
    if (kitFlashTimer) clearTimeout(kitFlashTimer);
    kitFlash.classList.remove('hidden');
    kitFlash.setAttribute('data-state', ok ? 'ok' : 'bad');
    kitFlash.textContent = (ok ? '✓ ' : '✕ ') + text;
    kitFlashTimer = setTimeout(function () {
      kitFlashTimer = null;
      kitFlash.classList.add('hidden');
    }, 3200);
  }

  // runs a copy handler; false (or a promise of false / a rejection) reads as a failure
  function kitCopy(name, okText, onSuccess) {
    const startQuest = questKey;
    const finish = function (ok) {
      if (destroyed || questKey !== startQuest) return;
      if (ok && typeof onSuccess === 'function') onSuccess();
      flashKit(ok, ok ? okText : 'copy failed');
      paintKit();
    };
    let res;
    try { res = call(name); } catch (e) { finish(false); return; }
    if (res && typeof res.then === 'function') {
      res.then(function (v) { finish(v !== false); }, function () { finish(false); });
    } else {
      finish(res !== false);
    }
  }

  // 950 -> "950", 12,400 -> "12.4k", 3,250,000 -> "3.25m"
  function fmtGp(v) {
    if (v === null || v === undefined || v === '') return '?';
    const n = Number(v);
    if (!isFinite(n)) return '?';
    const a = Math.abs(n);
    function fix(x, d) { return String(Number(x.toFixed(d))); }
    if (a >= 1e9) return fix(n / 1e9, 2) + 'b';
    if (a >= 1e6) return fix(n / 1e6, a >= 1e8 ? 0 : a >= 1e7 ? 1 : 2) + 'm';
    if (a >= 1e4) return fix(n / 1e3, a >= 1e5 ? 0 : 1) + 'k';
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function geRowData(r) {
    const qty = hasQty(r.qty) ? num(r.qty) : 1;
    const unit = r.price !== undefined ? r.price : r.unitPrice;
    const priced = unit !== null && unit !== undefined && unit !== '' && isFinite(Number(unit));
    let line = r.total !== undefined ? r.total : r.lineTotal;
    if ((line === undefined || line === null) && priced) line = Number(unit) * qty;
    return { name: r.dose || r.name || r.item || '', qty: qty, unit: unit, priced: priced || !!r.priceFormatted, line: line, raw: r };
  }

  function paintGe() {
    clear(geBody);
    const g = geState || {};
    const rows = (Array.isArray(g.rows) ? g.rows : []).filter(Boolean).map(geRowData);
    gePanel.setAttribute('data-state', g.error ? 'error' : g.loading ? 'loading' : 'ready');
    if (g.loading) geBody.appendChild(h('div', 'ge-status', rows.length ? '↻ refreshing live prices…' : '… loading live ge prices'));
    if (g.error) {
      const err = h('div', 'ge-status is-bad');
      err.appendChild(h('span', 'ge-status-glyph', '✕'));
      err.appendChild(document.createTextNode(' ' + g.error));
      geBody.appendChild(err);
    }
    if (!rows.length) {
      if (!g.loading && !g.error) {
        geBody.appendChild(h('div', 'ge-status is-done', geState ? '✓ nothing missing — no ge shopping needed' : 'no prices loaded yet'));
      }
      return;
    }
    const cols = h('div', 'ge-row ge-cols');
    ['item', 'qty', 'each', 'total'].forEach(function (c, i) { cols.appendChild(h('span', i ? 'ge-col-num' : 'ge-col', c)); });
    geBody.appendChild(cols);
    let sum = 0;
    let unpriced = 0;
    rows.forEach(function (r) {
      const row = h('div', 'ge-row');
      row.setAttribute('data-priced', String(r.priced));
      const name = h('span', 'ge-name', r.name);
      name.title = r.name;
      row.appendChild(name);
      row.appendChild(h('span', 'ge-qty mono', r.qty + '×'));
      const unit = h('span', 'ge-unit mono', r.raw.priceFormatted || fmtGp(r.unit));
      if (!r.priced) unit.title = 'no ge price — untradeable or unknown';
      row.appendChild(unit);
      row.appendChild(h('span', 'ge-line mono', r.raw.totalFormatted || fmtGp(r.line)));
      if (r.priced && isFinite(Number(r.line))) sum += Number(r.line);
      if (!r.priced) unpriced++;
      geBody.appendChild(row);
    });
    const total = h('div', 'ge-total');
    total.appendChild(h('span', 'ge-total-label', '💰 total'));
    if (unpriced) total.appendChild(h('span', 'ge-total-note', '+ ' + unpriced + ' unpriced'));
    const totalText = g.totalFormatted || fmtGp(g.total !== undefined && g.total !== null ? g.total : sum);
    total.appendChild(h('span', 'ge-total-value mono', /\bgp$/i.test(totalText) ? totalText : totalText + ' gp'));
    geBody.appendChild(total);
  }

  function loadGe() {
    const forQuest = questKey;
    const prevRows = geState && Array.isArray(geState.rows) ? geState.rows : undefined;
    // loading goes up first: the handler may answer synchronously through updateGeShopping()
    geState = { loading: true, rows: prevRows };
    paintGe();
    let res;
    try { res = call('onLoadGePrices'); } catch (e) {
      updateGeShopping({ error: (e && e.message) || 'could not load ge prices' });
      return;
    }
    function stale() { return destroyed || questKey !== forQuest; }
    if (res && typeof res.then === 'function') {
      res.then(function (v) {
        if (!stale() && v && typeof v === 'object') updateGeShopping(v);
      }, function (err) {
        if (!stale()) updateGeShopping({ error: String((err && err.message) || err || 'could not load ge prices') });
      });
    } else if (res && typeof res === 'object') {
      updateGeShopping(res);
    }
  }

  function updateGeShopping(next) {
    if (destroyed) return;
    geState = next && typeof next === 'object' ? next : null;
    paintKit();
    paintGe();
  }

  // ---- fast step patching ---------------------------------------------------
  function entryByKey(key) {
    for (let i = 0; i < flat.length; i++) if (flat[i].key === key) return flat[i];
    return null;
  }

  function entryDone(e) {
    return doneOverride[e.key] !== undefined ? doneOverride[e.key] : isStepDone(e.step);
  }

  function paintCardState(card, e) {
    const state = e.done ? 'done' : curEntry === e ? 'current' : 'todo';
    card.setAttribute('data-state', state);
    card.setAttribute('aria-checked', String(e.done));
    const box = card.firstChild;
    if (box && box.classList && box.classList.contains('check')) {
      box.setAttribute('data-state', state);
      box.textContent = state === 'done' ? '✓' : state === 'current' ? '▶' : '';
    }
    for (let c = card.lastChild; c; c = c.previousSibling) {
      if (c.classList && c.classList.contains('step-upto')) { card.removeChild(c); break; }
    }
    if (canCompleteUpTo && !e.done && e.undoneBefore > 0) card.appendChild(upToButton(e));
  }

  function patchSteps(updates) {
    if (destroyed) return false;
    let list = updates;
    let nextIndex;
    if (updates && !Array.isArray(updates) && typeof updates === 'object') {
      nextIndex = updates.currentIndex;
      if (Array.isArray(updates.steps)) list = updates.steps;
      else if (updates.key !== undefined || updates.index !== undefined) list = [updates];
      else list = [];
    }
    (Array.isArray(list) ? list : []).forEach(function (u) {
      if (!u || u.done === undefined) return;
      let e = null;
      if (u.key !== undefined && u.key !== null) e = entryByKey(String(u.key));
      else if (typeof u.index === 'number') e = flat[u.index] || null;
      if (e) doneOverride[e.key] = !!u.done;
    });
    if (!flat.length) return false;

    const prevCur = curEntry;
    const before = flat.map(function (e) { return { done: e.done, ub: e.undoneBefore }; });
    const groupedBefore = entriesBySection();
    const openBefore = sections.map(function (s, si) { return sectionState(si, groupedBefore[si] || []).open; });

    let undone = 0;
    flat.forEach(function (e) {
      e.done = entryDone(e);
      e.undoneBefore = undone;
      if (!e.done) undone++;
    });
    if (typeof nextIndex === 'number') {
      curEntry = nextIndex >= 0 && nextIndex < flat.length ? flat[nextIndex] : null;
    } else {
      curEntry = null;
      for (let i = 0; i < flat.length; i++) {
        if (!flat[i].done) { curEntry = flat[i]; break; }
      }
    }
    disarmUpTo();

    const doneCount = flat.filter(function (e) { return e.done; }).length;
    progFill.style.width = pct(doneCount, flat.length) + '%';
    progLabel.textContent = doneCount + '/' + flat.length;
    statusEl.classList.toggle('hidden', !model.status || !curEntry);
    // one card: cheap, and its "next ▶" / back button follow any tick
    renderHero();
    paintBridge();

    if (!model.compactMode) {
      const grouped = entriesBySection();
      const states = sections.map(function (s, si) { return sectionState(si, grouped[si] || []); });
      const filtering = jumpShown() && filterTerms().length > 0;
      const reshaped = filtering || states.some(function (s, si) { return s.open !== openBefore[si]; });
      if (reshaped) {
        scroll.scrollTop = renderSteps();
      } else {
        flat.forEach(function (e, i) {
          const b = before[i];
          const curChanged = (e === prevCur) !== (e === curEntry);
          if (b.done === e.done && !curChanged && b.ub === e.undoneBefore) return;
          const card = cardEls[e.key];
          if (!card || !card.parentNode) return;
          // the row's chips depend on done: rebuild that one row, re-mark the rest
          if (b.done !== e.done) card.parentNode.replaceChild(stepCard(e, false), card);
          else paintCardState(card, e);
        });
        states.forEach(function (s, si) {
          const el = secEls[si];
          if (!el) return;
          el.block.setAttribute('data-state', s.complete ? 'done' : s.hasCur ? 'current' : 'todo');
          if (el.frac) {
            el.frac.className = 'sec-frac mono' + (s.complete ? ' is-done' : '');
            el.frac.textContent = (s.complete ? '✓ ' : '') + s.doneCount + '/' + s.total;
          }
        });
        renderSecSelect(grouped);
        paintJump();
      }
      if (curEntry && curEntry.key !== lastScrolledKey) {
        lastScrolledKey = curEntry.key;
        scrollToCurrent(true);
      } else if (!curEntry) {
        lastScrolledKey = null;
      }
    }
    return true;
  }

  function setMenu(open) {
    menuOpen = open;
    menu.classList.toggle('hidden', !open);
    moreBtn.classList.toggle('active', open);
    moreBtn.setAttribute('aria-expanded', String(open));
    if (!open) { completeArm.disarm(); resetArm.disarm(); }
  }

  function confirmable(btn, label, armedLabel, action) {
    let armed = false;
    let timer = null;
    function paint() {
      btn.textContent = armed ? armedLabel : label;
      btn.classList.toggle('armed', armed);
    }
    function disarm() {
      armed = false;
      if (timer) { clearTimeout(timer); timer = null; }
      paint();
    }
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (!armed) {
        armed = true;
        paint();
        timer = setTimeout(disarm, 3500);
        return;
      }
      disarm();
      setMenu(false);
      action();
    });
    paint();
    return { disarm: disarm };
  }

  const completeArm = confirmable(completeBtn, '✓✓ complete all steps', '✓✓ click again to complete all', function () { call('onCompleteAll'); });
  const resetArm = confirmable(resetBtn, '↺ reset quest progress', '✕ click again to wipe progress', function () { call('onResetQuest'); });

  function freeFromEvent(e) {
    const r = freeBox.getBoundingClientRect();
    const fx = Math.max(0, Math.min(1, (e.clientX - r.left) / (r.width || 1)));
    const fy = Math.max(0, Math.min(1, (e.clientY - r.top) / (r.height || 1)));
    placeFreeDot(fx, fy);
    call('onOverlayFreePos', fx, fy);
  }

  function onFreeMove(e) { if (freeDragging) freeFromEvent(e); }
  function onFreeUp() {
    freeDragging = false;
    window.removeEventListener('mousemove', onFreeMove);
    window.removeEventListener('mouseup', onFreeUp);
  }

  // ---- main render ------------------------------------------------------
  function guideWikiUrl() {
    return safeUrl(model.wikiUrl) || (model.title && !model.isTasks ? wikiPageUrl(model.title) : '');
  }

  function render(next) {
    if (destroyed) return;
    const nextModel = next || model;
    const newQuest = (nextModel.title || nextModel.name || '') !== questKey;
    if (newQuest) {
      // an unsaved edit belongs to the quest it was typed on: save it there
      // now, before the textarea is refilled, so it can never land on (or be
      // lost to) the quest that is about to open
      try { flushNote(); } catch (e) { /* the handler threw; the switch still goes ahead */ }
      noteDirty = false;
      pendingNoteTitle = null;
    }
    model = nextModel;
    if (newQuest) {
      questKey = model.title || model.name || '';
      chainSeen = '';
      scanStore = {};
      scanStatusText = '';
      lastScrolledKey = null;
      chainStepKey = null;
      lastTel = null;
      telChain = null;
      Object.keys(sectionOpen).forEach(function (k) { delete sectionOpen[k]; });
      setMenu(false);
      disarmUpTo();
      jumpPref = null;
      filterText = '';
      filterInput.value = '';
      secSignature = '';
      // what the bridge read and decided belongs to the quest it happened on
      bridge.visionOption = null;
      bridge.lastAutoDecision = null;
      reasonGone = '';
      scanPending = false;
      // the ge list belongs to the quest it was priced for
      geState = null;
      geOpen = false;
      geRequested = false;
      bankCopied = false;
      wdCopied = false;
    }
    // the model is the source of truth again
    doneOverride = {};
    if (model.geShopping !== undefined) geState = model.geShopping && typeof model.geShopping === 'object' ? model.geShopping : null;
    BRIDGE_KEYS.forEach(function (k) {
      if (model[k] !== undefined) bridge[k] = model[k];
    });
    if (model.lastAutoDecision) noteDecision(model.lastAutoDecision);

    sections = Array.isArray(model.sections) ? model.sections
      : Array.isArray(model.steps) ? [{ title: '', steps: model.steps }] : [];
    flat = [];
    sections.forEach(function (sec, si) {
      (sec.steps || []).forEach(function (step, ti) {
        flat.push({
          step: step,
          si: si,
          ti: ti,
          index: flat.length,
          key: step.key !== undefined && step.key !== null ? String(step.key) : step.id !== undefined && step.id !== null ? String(step.id) : si + ':' + ti,
          done: isStepDone(step),
        });
      });
    });
    // per-row extras: how many earlier steps are still open ("tick up to
    // here"), and the route hint. a row names its nearest teleport only where
    // the route moves on — a new teleport, a new map, or a long haul — so a
    // run of steps in one area does not repeat the same lodestone
    let undone = 0;
    let lastTele = '';
    flat.forEach(function (e) {
      e.undoneBefore = undone;
      if (!e.done) undone++;
      e.route = null;
      const nav = stepNav(e.step);
      if (!nav) return;
      const teles = navTeleports(nav);
      const tele = teles[0] || null;
      const fromPrev = nav.fromPrev || null;
      const key = teleKey(tele);
      const moved = !!tele && (key !== lastTele || !fromPrev || num(fromPrev.tiles) > 120);
      if (tele) lastTele = key;
      e.route = { ring: navRings(nav)[0] || null, tele: tele, teles: teles, fromPrev: fromPrev, moved: moved };
    });
    if (typeof model.currentIndex === 'number') {
      curEntry = model.currentIndex >= 0 && model.currentIndex < flat.length ? flat[model.currentIndex] : null;
    } else {
      curEntry = null;
      for (let i = 0; i < flat.length; i++) {
        if (!flat[i].done) { curEntry = flat[i]; break; }
      }
    }

    // header
    const doneCount = flat.filter(function (e) { return e.done; }).length;
    titleEl.textContent = model.name || model.title || '';
    titleEl.title = model.name || model.title || '';
    progFill.style.width = pct(doneCount, flat.length) + '%';
    progLabel.textContent = flat.length ? doneCount + '/' + flat.length : '';
    const url = guideWikiUrl();
    wikiLink.classList.toggle('hidden', !url);
    if (url) wikiLink.href = url;

    statusEl.classList.toggle('hidden', !model.status || !curEntry);
    statusEl.textContent = model.status || '';

    renderDock();
    renderHero();
    paintBridge();
    if (newQuest) {
      prep.open = model.prepOpen !== undefined ? !!model.prepOpen : doneCount === 0;
      notes.open = false;
    }
    renderPrep();
    paintKit();
    if (geOpen) paintGe();
    renderNotes(newQuest);
    const keep = renderSteps();

    if (curEntry && !model.compactMode) {
      if (curEntry.key !== lastScrolledKey) {
        const first = lastScrolledKey === null;
        lastScrolledKey = curEntry.key;
        alignDeadline = Date.now() + 2500;
        scrollToCurrent(!first);
        realignOnImageLoad(curEntry.key);
      } else {
        scroll.scrollTop = keep;
        if (Date.now() <= alignDeadline) realignOnImageLoad(curEntry.key);
      }
    } else {
      scroll.scrollTop = newQuest ? 0 : keep;
      if (!curEntry) lastScrolledKey = null;
    }
  }

  // ---- events -----------------------------------------------------------
  backBtn.addEventListener('click', function () { flushNote(); call('onBackHome'); });
  undoBtn.addEventListener('click', function () { call('onUndo'); });
  doneBtn.addEventListener('click', function () { call('onAdvance'); });
  mapBtn.addEventListener('click', function () {
    if (!curEntry) return;
    const maps = curEntry.step.maps || [];
    if (maps.length) call('onOpenMap', maps, 0, oneLine(curEntry.step.text, 60));
  });
  speakBtn.addEventListener('click', function () { call('onSpeakCurrent'); });
  compactBtn.addEventListener('click', function () { call('onToggleCompact'); });
  compactPill.addEventListener('click', function () { call('onToggleCompact'); });
  compactNote.addEventListener('click', function () { call('onToggleCompact'); });

  jumpBtn.addEventListener('click', function () {
    if (jumpShown()) closeJumpBar();
    else openJumpBar(true);
  });
  secSelect.addEventListener('change', function () {
    const v = secSelect.value;
    secSelect.value = '';
    secSelect.blur();
    if (v === 'cur') jumpToCurrent();
    else if (v !== '') jumpToSection(Number(v));
  });
  filterInput.addEventListener('input', function () { setFilter(filterInput.value); });
  filterInput.addEventListener('focus', paintJump);
  filterInput.addEventListener('blur', paintJump);
  filterInput.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      // first esc clears the filter, the next one puts the bar away
      e.stopPropagation();
      if (filterInput.value) setFilter('');
      else closeJumpBar();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const first = stepsEl.querySelector('.step');
      if (first) first.focus();
    }
  });
  filterClear.addEventListener('click', function (e) {
    e.preventDefault();
    setFilter('');
    filterInput.focus();
  });
  // a settings sheet or item popup on top owns the keyboard
  function modalOpen() {
    const sheet = document.getElementById('settings-modal');
    if (sheet && !sheet.classList.contains('hidden')) return true;
    if (!popup.classList.contains('hidden')) return true;
    const pop = document.getElementById('item-popup');
    if (pop && !pop.classList.contains('hidden')) return true;
    return !!document.querySelector('.modal:not(.hidden)');
  }

  function onSlashKey(e) {
    if (e.key !== '/' || e.ctrlKey || e.altKey || e.metaKey) return;
    if (modalOpen()) return;
    if (isTyping(e.target)) return;
    if (containerEl.classList.contains('hidden') || containerEl.offsetParent === null) return;
    if (!flat.length) return;
    e.preventDefault();
    openJumpBar(true);
  }
  document.addEventListener('keydown', onSlashKey);

  scanBtn.addEventListener('click', function (e) {
    // inside <summary>: do not toggle the drawer
    e.preventDefault();
    e.stopPropagation();
    prep.open = true;
    call('onScanBackpack');
  });

  noteArea.addEventListener('input', function () {
    noteDirty = true;
    pendingNoteTitle = questKey;
    setNotesState('', 'editing…');
    if (noteTimer) clearTimeout(noteTimer);
    noteTimer = setTimeout(flushNote, 800);
  });
  noteArea.addEventListener('blur', flushNote);

  overlayT.el.addEventListener('click', function () { call('onToggleOverlay'); });
  assistT.el.addEventListener('click', function () { call('onToggleAssist'); });
  autoT.el.addEventListener('click', function () { call('onToggleAuto'); });
  visionT.el.addEventListener('click', function () { call('onToggleVision'); });
  inspector.addEventListener('toggle', function () { if (inspector.open && !destroyed) paintInspector(); });
  watchdogPackBtn.addEventListener('click', function (e) {
    e.preventDefault();
    call('onCopyWatchdogPack');
  });
  kitWatchdog.addEventListener('click', function () {
    kitCopy('onCopyWatchdogPack', 'copied — RS3 Watchdog → Import → Ctrl+V', function () { wdCopied = true; });
  });
  kitBank.addEventListener('click', function () {
    kitCopy('onCopyBankQuery', 'copied — paste in RS3 bank search (Ctrl+V)', function () { bankCopied = true; });
  });
  kitGe.addEventListener('click', function () {
    geOpen = !geOpen;
    if (geOpen && !geRequested && wired('onLoadGePrices')) {
      geRequested = true;
      paintKit();
      loadGe();
      return;
    }
    paintKit();
    if (geOpen) paintGe();
  });
  geRefresh.addEventListener('click', function () {
    geRequested = true;
    loadGe();
  });
  checkNowBtn.addEventListener('click', function (e) {
    e.preventDefault();
    if (checkNowBtn.disabled) return;
    scanPending = true;
    paintInspector();
    call('onScanVisionNow');
  });
  reasonUndo.addEventListener('click', function () {
    const d = bridge.lastAutoDecision;
    reasonGone = decisionId(d);
    paintReasonBar();
    if (typeof on.onUndoAutoAdvance === 'function') call('onUndoAutoAdvance', d);
    else call('onUndo');
  });
  posSelect.addEventListener('change', function () {
    freePad.classList.toggle('hidden', posSelect.value !== 'free');
    call('onOverlayPosChange', posSelect.value);
  });
  moreBtn.addEventListener('click', function (e) {
    e.stopPropagation();
    setMenu(!menuOpen);
  });
  settingsBtn.addEventListener('click', function () {
    setMenu(false);
    call('onOpenSettings');
  });
  menu.addEventListener('click', function (e) { e.stopPropagation(); });
  function onDocClick() { if (menuOpen) setMenu(false); }
  document.addEventListener('click', onDocClick);

  freeBox.addEventListener('mousedown', function (e) {
    e.preventDefault();
    freeDragging = true;
    freeFromEvent(e);
    window.addEventListener('mousemove', onFreeMove);
    window.addEventListener('mouseup', onFreeUp);
  });

  popClose.addEventListener('click', hideItemPopup);
  popup.addEventListener('click', function (e) { if (e.target === popup) hideItemPopup(); });
  function onEscapeKey(e) {
    if (e.key !== 'Escape') return;
    if (!popup.classList.contains('hidden')) { hideItemPopup(); return; }
    if (menuOpen) setMenu(false);
  }
  document.addEventListener('keydown', onEscapeKey);

  // ---- public api -------------------------------------------------------
  function updateAssistTelemetry(tel) {
    lastTel = tel || null;
    const off = !tel || tel.running === false || String(tel.state || '').toLowerCase() === 'off';
    // a live pick from assist wins; -1 hands the stepper back to manual clicks
    telChain = !off && typeof tel.chainIndex === 'number' && tel.chainIndex >= 0 ? tel.chainIndex : null;
    applyChain();
    if (curEntry) renderTelemetry();
    // the inspector's alt1 reader pills follow assist when the bridge does not say
    if (!destroyed && inspector.open) paintInspector();
  }

  // streams live bridge state without re-rendering the step list; only the
  // keys present in `state` change
  function updateBridgeState(state) {
    if (destroyed || !state || typeof state !== 'object') return;
    const wasShown = visionShown();
    BRIDGE_KEYS.forEach(function (k) {
      if (state[k] !== undefined) bridge[k] = state[k];
    });
    if (state.lastAutoDecision) noteDecision(state.lastAutoDecision);
    if (state.bridgeStatus !== undefined) scanPending = false;
    if (visionShown() !== wasShown) renderDock();
    paintBridge();
  }

  function updateScanResults(results, statusText) {
    if (Array.isArray(results)) {
      results.forEach(function (r) {
        if (r && r.name) scanStore[lower(r.name)] = { state: r.state || r.status, count: r.count };
      });
    } else if (results && typeof results === 'object') {
      Object.keys(results).forEach(function (name) {
        const r = results[name];
        scanStore[lower(name)] = typeof r === 'string' ? { state: r } : { state: r && (r.state || r.status), count: r && r.count };
      });
    }
    if (typeof statusText === 'string') {
      scanStatusText = statusText;
      scanStatus.classList.toggle('hidden', !statusText);
      scanStatus.textContent = statusText;
    }
    Object.keys(itemRows).forEach(applyScanBadge);
    updatePrepCount();
  }

  function showItemPopup(data) {
    const d = data || {};
    const title = d.title || d.page || '';
    popTitle.textContent = title;
    const url = safeUrl(d.url) || (d.page || d.title ? wikiPageUrl(d.page || d.title) : '');
    popLink.classList.toggle('hidden', !url);
    if (url) popLink.href = url;
    clear(popBody);

    if (d.loading) {
      popBody.appendChild(h('p', 'pop-loading', 'loading from the wiki…'));
    } else {
      const img = safeUrl(d.image);
      if (img) {
        const im = h('img', 'entity-img');
        im.loading = 'lazy';
        im.alt = title;
        im.src = img;
        popBody.appendChild(im);
      }
      if (d.error) {
        const err = h('p', 'pop-error');
        err.appendChild(h('span', 'badge is-bad', '✕ error'));
        err.appendChild(document.createTextNode(' ' + d.error));
        popBody.appendChild(err);
      }
      if (d.intro) popBody.appendChild(h('p', null, d.intro));
      (d.paragraphs || []).forEach(function (p) { if (p) popBody.appendChild(h('p', null, p)); });
      if (d.recipe && d.recipe.mats && d.recipe.mats.length) {
        popBody.appendChild(h('div', 'pop-head', 'how to make'));
        const r = d.recipe;
        popBody.appendChild(h('p', null, r.mats.join(', ') + (r.skill ? ' (' + r.skill + (r.level ? ' level ' + r.level : '') + ')' : '')));
      }
      if (d.shops && d.shops.length) {
        popBody.appendChild(h('div', 'pop-head', 'sold by'));
        const ul = h('ul', 'pop-list');
        d.shops.forEach(function (s) {
          const li = h('li', null, typeof s === 'string' ? s : s.text);
          if (s && s.lock) {
            const lock = h('div', 'shop-lock');
            lock.appendChild(h('span', 'badge is-warn', '▲ locked'));
            lock.appendChild(document.createTextNode(' ' + s.lock));
            li.appendChild(lock);
          }
          ul.appendChild(li);
        });
        popBody.appendChild(ul);
      }
      const empty = !img && !d.error && !d.intro && !(d.paragraphs && d.paragraphs.length) && !(d.recipe && d.recipe.mats && d.recipe.mats.length) && !(d.shops && d.shops.length);
      if (empty) popBody.appendChild(h('p', 'pop-loading', 'no summary available — use the full wiki page link above.'));
      if (d.actions && d.actions.length) {
        const row = h('div', 'pop-actions');
        d.actions.forEach(function (a) {
          if (!a || !a.label) return;
          const b = button('btn btn-primary', a.label);
          b.addEventListener('click', function () {
            hideItemPopup();
            if (typeof a.onClick === 'function') a.onClick();
          });
          row.appendChild(b);
        });
        popBody.appendChild(row);
      }
    }
    popup.classList.remove('hidden');
  }

  function hideItemPopup() {
    popup.classList.add('hidden');
  }

  // saves what is pending, then lets go of every document / window listener
  // and timer. the view is dead afterwards: render() does nothing
  function destroy() {
    if (destroyed) return;
    try { flushNote(); } catch (e) { /* nothing left to show the failure on */ }
    destroyed = true;
    if (noteTimer) { clearTimeout(noteTimer); noteTimer = null; }
    if (tickTimer) { clearTimeout(tickTimer); tickTimer = null; }
    if (upToTimer) { clearTimeout(upToTimer); upToTimer = null; }
    if (reasonTimer) { clearTimeout(reasonTimer); reasonTimer = null; }
    if (kitFlashTimer) { clearTimeout(kitFlashTimer); kitFlashTimer = null; }
    upToArmedKey = null;
    completeArm.disarm();
    resetArm.disarm();
    questBanner.hide();
    document.removeEventListener('keydown', onSlashKey);
    document.removeEventListener('keydown', onEscapeKey);
    document.removeEventListener('click', onDocClick);
    freeDragging = false;
    window.removeEventListener('mousemove', onFreeMove);
    window.removeEventListener('mouseup', onFreeUp);
    hideItemPopup();
  }

  renderDock();
  paintInspector();

  return {
    render: render,
    flushPendingNote: flushNote,
    destroy: destroy,
    updateAssistTelemetry: updateAssistTelemetry,
    updateScanResults: updateScanResults,
    updateBridgeState: updateBridgeState,
    updateGeShopping: updateGeShopping,
    patchSteps: patchSteps,
    showItemPopup: showItemPopup,
    hideItemPopup: hideItemPopup,
    scrollToCurrent: function () { scrollToCurrent(true); },
    openJumpBar: openJumpBar,
    closeJumpBar: closeJumpBar,
    showQuestSwitchBanner: function (event, onSwitch, opts) {
      // already reading this quest: nothing to switch to
      const title = event && typeof event === 'object' ? event.questTitle : '';
      if (title && title === model.title) return false;
      return questBanner.show(event, onSwitch, opts);
    },
    hideQuestSwitchBanner: questBanner.hide,
  };
}
