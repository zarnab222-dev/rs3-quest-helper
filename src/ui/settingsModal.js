/**
 * settingsModal.js — single-user settings sheet.
 *
 *   const settings = createSettingsModal(document.getElementById('settings-modal'), handlers);
 *   settings.open(model);
 *
 * handlers (all optional):
 *   onChange(patch)          one or more of the setting keys below changed
 *   onTestVoice()
 *   onRetryCompanion()       re-probe the localhost companion
 *   onClearCache()
 *   onExportState()          may return the state text (or a promise of it) to show
 *   onImportState(text)
 *   onRunDiag()
 *   onSaveCapture()
 *   onClose()
 *   applyAppearance          false = do not touch <html> (theme / text scale) here
 *
 * model (every field optional):
 *   companion { connected, host?, hotkeys?, tts?, version?, message? }
 *             the /api/health payload also works as-is
 *             (ok + companion, hotkeysConnected, ttsAvailable)
 *   settings  the storage prefs object, same key names — patches use them too:
 *     theme: 'dark' | 'light' | 'black',       floors: 'uk' | 'us',
 *     appScale: 80..160 (%),                   overlayBg: 'solid' | 'off',
 *     overlayScale: 100..200 (%),
 *     autoArm,                                 arm the three below when a quest opens
 *     overlayOn, assistOn, autoOn,
 *     gatherWatch,                             background backpack watcher
 *     voiceEnabled, voiceRate: 0.5..2
 *   (a flat model with these keys also works; floorMode is accepted for floors)
 *   hotkeys   [[keys, action]]                 overrides the default cheat sheet
 *   appKeys   [[keys, action]]                 overrides the in-window key list
 *             keys: 'a / b' string or ['a', 'b'] (use the array form for the "/" key)
 *   status, diagReport
 *
 * returns { open(model), close(), render(model), setDiagReport(text), setStatus(msg, kind),
 *           getOverlayPreviewCanvas(), isOpen(), setStateText(text), destroy() }
 *
 * destroy() hides the sheet without calling onClose and drops the document escape listener.
 */

const DEFAULT_HOTKEYS = [
  ['alt+1 / alt+right', 'done, next step'],
  ['alt+left', 'back one step'],
  ['alt+up', 'toggle overlay'],
  ['alt+down', 'toggle map'],
  ['alt+s', 'speak current step'],
  ['ctrl+alt+b', 'scan backpack'],
];

// keys that work while this window has focus (no companion needed)
const APP_KEYS = [
  [['/'], 'search quests · on a guide: open the jump bar and filter steps'],
  [['[', ']'], 'back one step / done, next step'],
  [['m'], 'show the current step on the map · again: next pin, or close'],
  [['s'], 'speak the current step'],
  [['esc'], 'clear the step filter · close the map, popup or settings'],
];

// mouse-only actions worth knowing about; shown as the button they are
const APP_CLICKS = [
  ['✓ here', 'tick up to here — hover a later step in the guide and click it to tick every earlier step when the game is already further along. more than one step asks for a second click.'],
  ['⌕ jump', 'jump to a section or filter the steps of a long guide'],
];

const THEMES = [
  ['dark', 'obsidian dark'],
  ['light', 'parchment light'],
  ['black', 'pure black'],
];

const DEFAULTS = {
  theme: 'dark',
  floors: 'uk',
  appScale: 100,
  overlayBg: 'solid',
  overlayScale: 100,
  autoArm: false,
  overlayOn: false,
  assistOn: false,
  autoOn: false,
  gatherWatch: false,
  voiceEnabled: false,
  voiceRate: 1,
};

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

function clamp(v, lo, hi, fallback) {
  const n = Number(v);
  if (!isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

export function createSettingsModal(containerEl, handlers) {
  const on = handlers || {};
  function call(name) {
    const fn = on[name];
    if (typeof fn !== 'function') return undefined;
    return fn.apply(null, Array.prototype.slice.call(arguments, 1));
  }

  let model = {};
  const values = Object.assign({}, DEFAULTS);
  let opened = false;
  let lastFocus = null;

  function change(key, value) {
    values[key] = value;
    const patch = {};
    patch[key] = value;
    call('onChange', patch);
  }

  function applyAppearance() {
    if (on.applyAppearance === false) return;
    const root = document.documentElement;
    root.setAttribute('data-theme', values.theme);
    root.style.setProperty('--app-font-scale', String(values.appScale / 100));
  }

  // ---- skeleton ---------------------------------------------------------
  clear(containerEl);
  containerEl.classList.add('modal');
  const card = h('div', 'modal-card settings-card');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-label', 'settings');
  const head = h('div', 'modal-head');
  head.appendChild(h('div', 'modal-title', 'settings'));
  const closeBtn = button('icon-btn', '✕', 'close (esc)');
  closeBtn.setAttribute('aria-label', 'close settings');
  head.appendChild(closeBtn);
  const body = h('div', 'modal-body settings-body');
  card.appendChild(head);
  card.appendChild(body);
  containerEl.appendChild(card);

  function section(title) {
    const s = h('section', 'set-card');
    s.appendChild(h('h3', 'set-title', title));
    body.appendChild(s);
    return s;
  }

  function row(parent, labelText, hint) {
    const r = h('div', 'set-row');
    const l = h('div', 'set-label');
    l.appendChild(h('div', 'set-label-text', labelText));
    if (hint) l.appendChild(h('div', 'set-hint', hint));
    const c = h('div', 'set-control');
    r.appendChild(l);
    r.appendChild(c);
    parent.appendChild(r);
    return c;
  }

  const switches = {};
  function switchRow(parent, key, labelText, hint) {
    const c = row(parent, labelText, hint);
    const sw = button('switch');
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-label', labelText);
    const track = h('span', 'switch-track');
    track.appendChild(h('span', 'switch-knob'));
    const word = h('span', 'switch-word', 'off');
    sw.appendChild(track);
    sw.appendChild(word);
    sw.addEventListener('click', function () {
      change(key, !values[key]);
      paintSwitch(key);
      paintArm();
      paintVoice();
    });
    c.appendChild(sw);
    switches[key] = { el: sw, word: word, row: c.parentNode };
    return sw;
  }

  function paintSwitch(key) {
    const s = switches[key];
    const isOn = !!values[key];
    s.el.classList.toggle('on', isOn);
    s.el.setAttribute('aria-checked', String(isOn));
    s.word.textContent = isOn ? 'on' : 'off';
  }

  const segments = {};
  function segmentRow(parent, key, labelText, options, hint, onPick) {
    const c = row(parent, labelText, hint);
    c.classList.add('set-control-wide');
    const seg = h('div', 'segmented');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', labelText);
    const buttons = [];
    options.forEach(function (o) {
      const b = button('segment');
      b.appendChild(h('span', 'segment-mark'));
      b.appendChild(h('span', 'segment-label', o[1]));
      b.addEventListener('click', function () {
        change(key, o[0]);
        paintSegment(key);
        if (onPick) onPick();
      });
      seg.appendChild(b);
      buttons.push({ value: o[0], el: b });
    });
    c.appendChild(seg);
    segments[key] = buttons;
  }

  function paintSegment(key) {
    segments[key].forEach(function (b) {
      const active = b.value === values[key];
      b.el.classList.toggle('active', active);
      b.el.setAttribute('aria-pressed', String(active));
      b.el.firstChild.textContent = active ? '✓' : '';
    });
  }

  const sliders = {};
  function sliderRow(parent, key, labelText, min, max, step, format, hint, live) {
    const c = row(parent, labelText, hint);
    c.classList.add('set-control-wide');
    const wrap = h('div', 'slider');
    const input = h('input', 'slider-input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.setAttribute('aria-label', labelText);
    const out = h('span', 'slider-value mono');
    input.addEventListener('input', function () {
      out.textContent = format(Number(input.value));
      if (live) change(key, Number(input.value));
    });
    input.addEventListener('change', function () {
      change(key, Number(input.value));
      out.textContent = format(values[key]);
      if (key === 'appScale') applyAppearance();
    });
    wrap.appendChild(input);
    wrap.appendChild(out);
    c.appendChild(wrap);
    sliders[key] = { input: input, out: out, format: format };
  }

  function paintSlider(key) {
    const s = sliders[key];
    if (document.activeElement !== s.input) s.input.value = String(values[key]);
    s.out.textContent = s.format(Number(s.input.value));
  }

  const percent = function (v) { return Math.round(v) + '%'; };

  // ---- companion --------------------------------------------------------
  const secCompanion = section('companion server');
  const compLine = h('div', 'companion-line');
  const compGlyph = h('span', 'companion-glyph', '○');
  const compText = h('span', 'companion-text', 'standalone');
  const compRetry = button('btn btn-small', '⟳ retry', 'look for the localhost companion again');
  compLine.appendChild(compGlyph);
  compLine.appendChild(compText);
  compLine.appendChild(compRetry);
  const compNote = h('div', 'set-hint companion-note');
  const caps = h('div', 'cap-row');
  const capHotkeys = h('span', 'badge is-muted');
  const capTts = h('span', 'badge is-muted');
  caps.appendChild(capHotkeys);
  caps.appendChild(capTts);
  const hotkeyTitle = h('div', 'hotkeys-title', 'global hotkeys · while the game has focus');
  const hotkeyTable = h('dl', 'hotkeys');
  const appKeyTitle = h('div', 'hotkeys-title', 'in this window · while the helper has focus');
  const appKeyTable = h('dl', 'hotkeys');
  secCompanion.appendChild(compLine);
  secCompanion.appendChild(compNote);
  secCompanion.appendChild(caps);
  secCompanion.appendChild(hotkeyTitle);
  secCompanion.appendChild(hotkeyTable);
  secCompanion.appendChild(appKeyTitle);
  secCompanion.appendChild(appKeyTable);

  // one cheat-sheet row: keycaps on the left, what they do on the right
  function keyRow(table, keys, action, live, capClass) {
    const list = Array.isArray(keys) ? keys : String(keys).split(/\s*\/\s*/);
    const dt = h('dt', 'hotkey-keys' + (live ? '' : ' dim'));
    list.forEach(function (k, j) {
      if (j) dt.appendChild(document.createTextNode(' / '));
      dt.appendChild(h('kbd', capClass || 'kbd', k));
    });
    table.appendChild(dt);
    table.appendChild(h('dd', 'hotkey-action' + (live ? '' : ' dim'), action));
  }

  function pairOf(pair) {
    return Array.isArray(pair) ? { keys: pair[0], action: pair[1] } : { keys: pair.keys, action: pair.action };
  }

  // ---- automation -------------------------------------------------------
  const secAuto = section('automation & lean-back');
  switchRow(secAuto, 'autoArm', 'auto-arm on quest open', 'switch the three below on by themselves whenever a guide opens');
  switchRow(secAuto, 'overlayOn', 'overlay', 'the step card drawn over the game');
  switchRow(secAuto, 'assistOn', 'assist', 'highlight dialogue options and watch the chatbox');
  switchRow(secAuto, 'autoOn', 'auto', 'tick dialogue steps when the conversation ends');
  ['overlayOn', 'assistOn', 'autoOn'].forEach(function (k) { switches[k].row.classList.add('set-row-sub'); });
  switchRow(secAuto, 'gatherWatch', 'background backpack watcher', 'tick prep items as they appear in your backpack');
  switchRow(secAuto, 'voiceEnabled', 'voice step readout', 'read each new step aloud');
  sliderRow(secAuto, 'voiceRate', 'speech rate', 0.5, 2, 0.1, function (v) { return v.toFixed(1) + '×'; }, null, false);
  const voiceRow = row(secAuto, 'test the voice', 'speaks a sample line at the current rate');
  const voiceBtn = button('btn', '🔊 test voice');
  voiceRow.appendChild(voiceBtn);
  const voiceNote = h('div', 'set-hint hidden');
  secAuto.appendChild(voiceNote);

  function paintArm() {
    ['overlayOn', 'assistOn', 'autoOn'].forEach(function (k) {
      switches[k].row.classList.toggle('dim', !values.autoArm);
    });
  }

  function companion() {
    const c = model.companion || {};
    return {
      connected: c.connected !== undefined ? !!c.connected : !!(c.ok && c.companion),
      host: c.host,
      hotkeys: c.hotkeys !== undefined ? c.hotkeys : c.hotkeysConnected,
      tts: c.tts !== undefined ? c.tts : c.ttsAvailable,
      version: c.version,
      message: c.message,
    };
  }

  // the browser's own Web Speech voice: speech works without the companion
  function webSpeech() {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }

  function paintVoice() {
    const comp = companion();
    // only "no voice" when the companion says it has none AND the browser has none either
    const unavailable = !comp.tts && !webSpeech() && comp.tts !== undefined;
    sliders.voiceRate.input.disabled = !values.voiceEnabled;
    voiceBtn.disabled = unavailable;
    voiceNote.classList.toggle('hidden', !unavailable);
    voiceNote.textContent = unavailable ? '✕ no voice available — start the companion server for speech.' : '';
  }

  // ---- appearance -------------------------------------------------------
  const secLook = section('appearance & overlay');
  segmentRow(secLook, 'theme', 'theme', THEMES, null, applyAppearance);
  segmentRow(secLook, 'floors', 'floor numbering', [['uk', 'uk · ground, 1st'], ['us', 'us · 1st, 2nd']], 'uk counts the ground floor separately; us calls it the 1st floor');
  sliderRow(secLook, 'appScale', 'app text scale', 80, 160, 10, percent, 'applies when you release the slider', false);
  segmentRow(secLook, 'overlayBg', 'overlay background', [['solid', 'solid card'], ['off', 'text only']], 'alt1 cannot blend a see-through card with the game, so it is all or nothing');
  sliderRow(secLook, 'overlayScale', 'overlay text scale', 100, 200, 10, percent, 'make the in-game card bigger at high resolutions', true);
  const previewWrap = h('div', 'preview');
  previewWrap.appendChild(h('div', 'preview-label', 'live overlay preview'));
  const stage = h('div', 'preview-stage');
  const canvas = h('canvas', 'preview-canvas');
  canvas.id = 'settings-overlay-preview';
  canvas.width = 360;
  canvas.height = 120;
  canvas.setAttribute('aria-label', 'overlay preview');
  stage.appendChild(canvas);
  previewWrap.appendChild(stage);
  secLook.appendChild(previewWrap);

  // ---- cache & backup ---------------------------------------------------
  const secData = section('cache & backup');
  const cacheCtl = row(secData, 'wiki data cache', 'guides refresh from the wiki every 7 days. clearing keeps your progress and settings.');
  const cacheBtn = button('btn', 'clear & reload');
  cacheCtl.appendChild(cacheBtn);
  const backupCtl = row(secData, 'state backup', 'export all progress as json, or paste a backup (or a legacy progress code) and import. import only adds ticks.');
  const exportBtn = button('btn', 'export');
  const importBtn = button('btn', 'import');
  backupCtl.classList.add('set-buttons');
  backupCtl.appendChild(exportBtn);
  backupCtl.appendChild(importBtn);
  const stateArea = h('textarea', 'input mono set-code');
  stateArea.rows = 3;
  stateArea.spellcheck = false;
  stateArea.autocomplete = 'off';
  stateArea.placeholder = 'export fills this box — or paste a backup here and click import';
  stateArea.setAttribute('aria-label', 'state backup text');
  secData.appendChild(stateArea);

  // ---- diagnostics ------------------------------------------------------
  const secDiag = section('diagnostics');
  const diagCtl = row(secDiag, 'self-check', 'tests the wiki connection, alt1 permissions and whether chat and dialogue boxes are recognised');
  diagCtl.classList.add('set-buttons');
  const diagRun = button('btn', 'run check');
  const diagCapture = button('btn', 'save capture', 'save exactly what alt1 sees of the game as a lossless png');
  diagCtl.appendChild(diagRun);
  diagCtl.appendChild(diagCapture);
  const diagArea = h('textarea', 'input mono set-code diag-report hidden');
  diagArea.rows = 9;
  diagArea.readOnly = true;
  diagArea.spellcheck = false;
  diagArea.setAttribute('aria-label', 'diagnostics report');
  secDiag.appendChild(diagArea);

  const statusEl = h('div', 'set-status hidden');
  statusEl.setAttribute('role', 'status');
  card.appendChild(statusEl);

  // ---- paint ------------------------------------------------------------
  function paintCompanion() {
    const comp = companion();
    const connected = !!comp.connected;
    const host = comp.host || '127.0.0.1:4190';
    compLine.setAttribute('data-state', connected ? 'connected' : 'offline');
    compGlyph.textContent = connected ? '●' : '○';
    compText.textContent = connected ? 'connected (' + host + ')' + (comp.version ? ' · v' + comp.version : '') : 'standalone';
    compRetry.classList.toggle('hidden', connected);
    compNote.textContent = comp.message || (connected
      ? 'progress, notes and hotkeys run through the local companion.'
      : 'no companion on ' + host + ' — progress stays in this browser, and only alt+1 (alt1\'s own app hotkey) works while the game is focused.');

    const hk = connected && (comp.hotkeys === undefined || !!comp.hotkeys);
    capHotkeys.className = 'badge ' + (hk ? 'is-done' : 'is-bad');
    capHotkeys.textContent = (hk ? '✓' : '✕') + ' global hotkeys';
    const companionTts = comp.tts !== undefined ? !!comp.tts : connected;
    const tts = companionTts || webSpeech();
    capTts.className = 'badge ' + (tts ? 'is-done' : 'is-bad');
    capTts.textContent = (tts ? '✓' : '✕') + ' voice (tts)';
    capTts.title = companionTts ? 'spoken by the companion server' : tts ? "spoken by this browser's built-in voice" : 'no voice available';

    clear(hotkeyTable);
    const list = Array.isArray(model.hotkeys) && model.hotkeys.length ? model.hotkeys : DEFAULT_HOTKEYS;
    list.forEach(function (pair, i) {
      const p = pairOf(pair);
      // alt+1 is alt1's own app hotkey, so it works without the companion
      keyRow(hotkeyTable, p.keys, p.action, hk || i === 0);
    });

    clear(appKeyTable);
    const appList = Array.isArray(model.appKeys) && model.appKeys.length ? model.appKeys : APP_KEYS;
    appList.forEach(function (pair) {
      const p = pairOf(pair);
      keyRow(appKeyTable, p.keys, p.action, true);
    });
    APP_CLICKS.forEach(function (pair) {
      keyRow(appKeyTable, [pair[0]], pair[1], true, 'kbd kbd-click');
    });
  }

  function render(next) {
    if (next) model = next;
    const s = model.settings && typeof model.settings === 'object' ? model.settings : model;
    Object.keys(DEFAULTS).forEach(function (k) {
      if (s[k] !== undefined && s[k] !== null) values[k] = s[k];
    });
    if ((s.floors === undefined || s.floors === null) && s.floorMode) values.floors = s.floorMode;
    values.theme = values.theme === 'light' || values.theme === 'black' ? values.theme : 'dark';
    values.floors = values.floors === 'us' ? 'us' : 'uk';
    values.overlayBg = values.overlayBg === 'off' ? 'off' : 'solid';
    values.appScale = clamp(values.appScale, 80, 160, 100);
    values.overlayScale = clamp(values.overlayScale, 100, 200, 100);
    values.voiceRate = clamp(values.voiceRate, 0.5, 2, 1);

    paintCompanion();
    Object.keys(switches).forEach(paintSwitch);
    paintArm();
    Object.keys(segments).forEach(paintSegment);
    Object.keys(sliders).forEach(paintSlider);
    paintVoice();
    if (typeof model.diagReport === 'string') setDiagReport(model.diagReport);
    if (typeof model.status === 'string') setStatus(model.status);
  }

  function setStatus(msg, kind) {
    statusEl.classList.toggle('hidden', !msg);
    statusEl.setAttribute('data-kind', kind === 'error' ? 'error' : kind === 'ok' ? 'ok' : 'info');
    statusEl.textContent = msg ? (kind === 'error' ? '✕ ' : kind === 'ok' ? '✓ ' : '') + msg : '';
  }

  function setDiagReport(text) {
    diagArea.classList.toggle('hidden', !text);
    diagArea.value = text || '';
    if (text) diagArea.scrollTop = 0;
  }

  function open(next) {
    render(next);
    if (opened) return;
    opened = true;
    lastFocus = document.activeElement;
    containerEl.classList.remove('hidden');
    body.scrollTop = 0;
    closeBtn.focus();
  }

  function close() {
    if (!opened) return;
    opened = false;
    containerEl.classList.add('hidden');
    if (lastFocus && typeof lastFocus.focus === 'function' && document.body.contains(lastFocus)) lastFocus.focus();
    lastFocus = null;
    call('onClose');
  }

  // ---- events -----------------------------------------------------------
  closeBtn.addEventListener('click', close);
  containerEl.addEventListener('mousedown', function (e) { if (e.target === containerEl) close(); });
  function onEscapeKey(e) {
    if (e.key === 'Escape' && opened) {
      e.stopPropagation();
      close();
    }
  }
  document.addEventListener('keydown', onEscapeKey, true);

  compRetry.addEventListener('click', function () { call('onRetryCompanion'); });
  voiceBtn.addEventListener('click', function () { call('onTestVoice'); });
  cacheBtn.addEventListener('click', function () { call('onClearCache'); });
  exportBtn.addEventListener('click', function () {
    function show(text) {
      if (typeof text !== 'string' || !text) return;
      stateArea.value = text;
      stateArea.focus();
      stateArea.select();
      setStatus('exported — press ctrl+c to copy', 'ok');
    }
    const res = call('onExportState');
    if (res && typeof res.then === 'function') {
      res.then(show, function (err) { setStatus('export failed' + (err && err.message ? ': ' + err.message : ''), 'error'); });
    } else {
      show(res);
    }
  });
  importBtn.addEventListener('click', function () {
    const text = stateArea.value.trim();
    if (!text) {
      setStatus('paste a backup into the box first', 'error');
      stateArea.focus();
      return;
    }
    call('onImportState', text);
  });
  diagRun.addEventListener('click', function () { call('onRunDiag'); });
  diagCapture.addEventListener('click', function () { call('onSaveCapture'); });

  function destroy() {
    // same options as the add: a capture listener is only removed as a capture listener
    document.removeEventListener('keydown', onEscapeKey, true);
    opened = false;
    lastFocus = null;
    containerEl.classList.add('hidden');
  }

  containerEl.classList.add('hidden');
  render({});

  return {
    destroy: destroy,
    open: open,
    close: close,
    render: render,
    setDiagReport: setDiagReport,
    setStatus: setStatus,
    getOverlayPreviewCanvas: function () { return canvas; },
    isOpen: function () { return opened; },
    setStateText: function (text) { stateArea.value = text || ''; },
  };
}
