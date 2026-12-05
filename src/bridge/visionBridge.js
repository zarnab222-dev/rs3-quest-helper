// Companion vision bridge: watches the RS window cheaply on the client and only
// asks the companion to analyze a frame when the screen (or the step) changed.
// Zero dependencies; ES2020 so older Alt1 CEF builds can run it.

const GRID = 16;
const BOTTOM_COLS = 32, BOTTOM_ROWS = 4;   // chat / dialogue band: y 70%..100%
const CENTER_COLS = 16, CENTER_ROWS = 8;   // world / interface band: x 20%..80%, y 20%..70%
const SAMPLES = 6;                         // samples per cell axis; keeps 1080p well under 1ms

export const GATE = Object.freeze({ overall: 0.035, bottom: 0.045, center: 0.04, changed: 0.002, stallMs: 6000 });
// The companion's gate is the sole authority on strict/consensus policy; this is only a sanity floor.
const SANITY_CONFIDENCE = 0.5, WINDOW = 8, LOG_MAX = 20;
// Responses that analyzed nothing: back off and retry the same frame instead of marking it settled.
const TRANSIENT_MODES = new Set(['error', 'busy', 'throttled', 'capture_failed', 'unavailable', 'offline']);
// Extra captures of an unchanged screen while the companion awaits a second agreeing frame.
const MAX_CONFIRMS = 2;

function lumaGrid(rgba, width, height, x0, y0, x1, y1, cols, rows) {
  const out = new Uint8Array(cols * rows);
  const cw = (x1 - x0) / cols, ch = (y1 - y0) / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let sum = 0, n = 0;
      for (let sy = 0; sy < SAMPLES; sy++) {
        const y = Math.min(height - 1, Math.floor(y0 + (r + (sy + 0.5) / SAMPLES) * ch));
        const rowBase = y * width;
        for (let sx = 0; sx < SAMPLES; sx++) {
          const x = Math.min(width - 1, Math.floor(x0 + (c + (sx + 0.5) / SAMPLES) * cw));
          const p = (rowBase + x) * 4;
          // Rec. 601 integer luma.
          sum += (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
          n++;
        }
      }
      out[r * cols + c] = n ? Math.round(sum / n) : 0;
    }
  }
  return out;
}

export function computeFrameSignature(rgba, width, height) {
  width = width | 0; height = height | 0;
  if (!rgba || width <= 0 || height <= 0 || rgba.length < width * height * 4) return null;
  return {
    width, height,
    grid: lumaGrid(rgba, width, height, 0, 0, width, height, GRID, GRID),
    bottom: lumaGrid(rgba, width, height, 0, height * 0.7, width, height, BOTTOM_COLS, BOTTOM_ROWS),
    center: lumaGrid(rgba, width, height, width * 0.2, height * 0.2, width * 0.8, height * 0.7, CENTER_COLS, CENTER_ROWS),
  };
}

function meanAbs(a, b) {
  if (!a || !b || a.length !== b.length || !a.length) return 1;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / (a.length * 255);
}

export function signatureDiff(sigA, sigB) {
  if (!sigA || !sigB) return { overall: 1, bottom: 1, center: 1 };
  // Frames from the companion may only carry an opaque hash: equal or fully changed.
  if (sigA.hash != null || sigB.hash != null) {
    const same = sigA.hash != null && sigA.hash === sigB.hash ? 0 : 1;
    return { overall: same, bottom: same, center: same };
  }
  return { overall: meanAbs(sigA.grid, sigB.grid), bottom: meanAbs(sigA.bottom, sigB.bottom), center: meanAbs(sigA.center, sigB.center) };
}

function hashString(text) {
  // FNV-1a over a strided sample; cheap and good enough to detect identical frames.
  let h = 0x811c9dc5;
  const step = Math.max(1, Math.floor(text.length / 4096));
  for (let i = 0; i < text.length; i += step) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16) + ':' + text.length;
}

function toSource(imgRef) {
  if (!imgRef) return null;
  if (typeof imgRef.getContext === 'function') return { canvas: imgRef, width: imgRef.width, height: imgRef.height };
  let data = imgRef;
  if (typeof imgRef.toData === 'function') data = imgRef.toData();
  if (data && typeof data.toImage === 'function') {
    const canvas = data.toImage();
    if (canvas && typeof canvas.getContext === 'function') return { canvas, width: canvas.width, height: canvas.height, data };
  }
  if (data && data.data && data.width > 0 && data.height > 0) return { data, width: data.width, height: data.height };
  return null;
}

export function encodeCaptureToJpeg(imgRef, maxWidth = 960, quality = 0.72, opts = {}) {
  const src = toSource(imgRef);
  if (!src || !(src.width > 0) || !(src.height > 0)) return null;
  const makeCanvas = opts.createCanvas || (() => globalThis.document.createElement('canvas'));
  const ratio = Math.min(1, maxWidth / src.width);
  const width = Math.max(1, Math.round(src.width * ratio)), height = Math.max(1, Math.round(src.height * ratio));
  let source = src.canvas;
  if (!source) {
    source = makeCanvas();
    source.width = src.width; source.height = src.height;
    source.getContext('2d').putImageData(src.data, 0, 0);
  }
  const out = makeCanvas();
  out.width = width; out.height = height;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(source, 0, 0, width, height);
  const scaled = ctx.getImageData(0, 0, width, height);
  const signature = computeFrameSignature(scaled.data, width, height);
  const url = String(out.toDataURL('image/jpeg', quality) || '');
  const comma = url.indexOf(',');
  const imageBase64 = comma >= 0 ? url.slice(comma + 1) : url;
  if (!imageBase64) return null;
  return { imageBase64, mimeType: 'image/jpeg', width, height, sourceWidth: src.width, sourceHeight: src.height, signature };
}

function list(value) {
  if (Array.isArray(value)) return value.filter(v => typeof v === 'string' && v).slice(0, 8);
  return typeof value === 'string' && value ? [value] : [];
}

export function buildWindowSteps(steps, currentIndex, isDone, size = WINDOW) {
  if (!Array.isArray(steps) || currentIndex < 0) return [];
  return steps.slice(currentIndex, currentIndex + size).map((step, k) => {
    const s = step || {};
    const chat = s.chat || (Array.isArray(s.chatSteps) ? s.chatSteps.map(c => c && (c.raw || c.text)).filter(Boolean).join(' / ') : '');
    return {
      index: currentIndex + k,
      text: String(s.text || ''),
      chat: chat || null,
      actionType: s.actionType || null,
      npcNames: list(s.npcNames || s.npcs || s.npc),
      teleports: list(s.teleports || s.teleport),
      done: !!(isDone && isDone(step)),
    };
  });
}

export function createVisionBridge(deps = {}) {
  const api = deps.api || {};
  const now = deps.now || (() => Date.now());
  const setT = deps.setTimeout || ((fn, ms) => setTimeout(fn, ms));
  const clearT = deps.clearTimeout || (id => clearTimeout(id));
  const call = (fn, ...args) => { try { return typeof fn === 'function' ? fn(...args) : undefined; } catch { return undefined; } };

  let timer = null, running = false, active = false, phase = 'idle';
  // inFlight is a per-tick token so a stopped/reset tick can never clear a newer tick's busy flag.
  let inFlight = null;
  let lastSig = null, lastAnalyzedKey = null, pendingConfirm = false, confirmStreak = 0, retryPending = false;
  // generation invalidates in-flight responses (stop, reset); loopId invalidates poll loops (stop, start).
  let contextKey = null, contextChangedAt = 0, cooldownUntil = 0, generation = 0, loopId = 0;
  const stats = { calls: 0, skippedStatic: 0, advances: 0, errors: 0, latencyTotal: 0 };
  let lastReason = null, lastScreenType = null, lastOption = null, lastDiff = null;
  const recentLog = [];

  function log(kind, detail) {
    recentLog.push({ at: now(), kind, detail: detail == null ? '' : String(detail).slice(0, 200) });
    if (recentLog.length > LOG_MAX) recentLog.splice(0, recentLog.length - LOG_MAX);
  }
  function getState() {
    return {
      running, busy: inFlight !== null, active, phase, calls: stats.calls, skippedStatic: stats.skippedStatic, advances: stats.advances,
      errors: stats.errors, avgLatencyMs: stats.calls ? Math.round(stats.latencyTotal / stats.calls) : 0,
      lastReason, lastScreenType, lastOption, lastDiff, recentLog: recentLog.slice(),
    };
  }
  function setPhase(next, force) {
    if (next === phase && !force) return;
    phase = next;
    call(deps.onStatusChange, getState());
  }
  function prefs() { return call(deps.getPrefs) || {}; }
  function interval() {
    const ms = Number(prefs().visionIntervalMs) || 2500;
    return Math.min(6000, Math.max(1500, ms));
  }
  function available(p) {
    return !!(p.visionBridge && call(api.isCompanionAvailable) && (call(api.getHealth) || {}).visionAvailable);
  }
  function questOf(guide) { return guide ? String(guide.name || guide.title || '') : ''; }

  async function grabFrame() {
    let frame = null;
    try { frame = await call(deps.captureFrame); } catch { frame = null; }
    if (frame && !frame.imageBase64) {
      try { frame = encodeCaptureToJpeg(frame); } catch { frame = null; }
    }
    if (!frame || !frame.imageBase64) {
      try {
        const res = typeof api.captureWindowFrame === 'function' ? await api.captureWindowFrame() : null;
        frame = res && res.ok !== false && res.imageBase64 ? { ...res, source: 'companion' } : null;
      } catch { frame = null; }
    } else if (!frame.source) frame = { ...frame, source: 'alt1' };
    if (!frame) return null;
    let signature = frame.signature && (frame.signature.grid || frame.signature.hash != null) ? frame.signature : null;
    if (!signature) signature = { hash: hashString(frame.imageBase64) };
    return { ...frame, signature };
  }

  function gate(force, sig, signals, key, t) {
    const diff = signatureDiff(lastSig, sig);
    lastDiff = diff;
    if (force) return { fire: true, why: 'forced', diff };
    if (retryPending) return { fire: true, why: 'retry', diff };
    if (key !== lastAnalyzedKey) {
      pendingConfirm = false; confirmStreak = 0;
      if (!lastSig || diff.overall > GATE.changed) return { fire: true, why: lastAnalyzedKey == null ? 'first-frame' : 'step-change', diff };
      // Tier 1 (Alt1 readers) sees nothing on screen; give vision one look after a stall.
      const tierOneBlind = signals.dialogFound !== true && signals.chatFound !== true;
      if (tierOneBlind && t - contextChangedAt >= GATE.stallMs) return { fire: true, why: 'stall', diff };
      return { fire: false, why: 'static', diff };
    }
    if (pendingConfirm) return { fire: true, why: 'consensus-confirm', diff };
    if (diff.overall >= GATE.overall || diff.bottom >= GATE.bottom || diff.center >= GATE.center) {
      const dialogueOnly = diff.overall < GATE.overall && diff.center < GATE.center;
      return { fire: true, why: dialogueOnly ? 'dialogue-change' : 'screen-change', diff };
    }
    return { fire: false, why: 'static', diff };
  }

  async function tick(force = false) {
    if (inFlight) return { skipped: 'busy' };
    const p = prefs();
    if (!available(p)) {
      active = false;
      setPhase(p.visionBridge ? 'unavailable' : 'disabled');
      return { skipped: 'unavailable' };
    }
    active = true;
    const guide = call(deps.getGuide);
    const steps = call(deps.getFlatSteps) || [];
    const index = Number(call(deps.getCurrentIndex));
    if (!guide || !steps.length || !(index >= 0) || index >= steps.length) { setPhase('idle'); return { skipped: 'no-step' }; }
    const t = now();
    if (!force && t < cooldownUntil) return { skipped: 'cooldown' };
    const questName = questOf(guide);
    const key = questName + '#' + index;
    if (key !== contextKey) { contextKey = key; contextChangedAt = t; }

    const token = {};
    inFlight = token;
    const gen = generation, startedRunning = running;
    // A poll tick dies with stop(); a manual "check now" while stopped only dies with reset().
    const mine = () => gen === generation && (running || !startedRunning);
    // Same quest and step as when the request started, else the response describes a stale context.
    const sameContext = () => questOf(call(deps.getGuide)) === questName && Number(call(deps.getCurrentIndex)) === index;
    let finalPhase = 'error';
    try {
      const frame = await grabFrame();
      if (!mine()) { finalPhase = null; return { skipped: 'reset' }; }
      if (!frame) { finalPhase = 'no-frame'; return { skipped: 'no-frame' }; }
      const signals = call(deps.getAlt1Signals) || {};
      const decision = gate(force, frame.signature, signals, key, t);
      if (!decision.fire) {
        stats.skippedStatic++;
        finalPhase = 'static';
        return { skipped: 'static', diff: decision.diff };
      }
      setPhase('analyzing');
      const payload = {
        questName, currentIndex: index, totalSteps: steps.length,
        windowSteps: buildWindowSteps(steps, index, deps.isDone),
        imageBase64: frame.imageBase64, mimeType: frame.mimeType || 'image/jpeg',
        width: frame.width || null, height: frame.height || null, frameSource: frame.source,
        trigger: decision.why, screenDiff: decision.diff,
        alt1: { dialogFound: signals.dialogFound ?? null, chatFound: signals.chatFound ?? null, lastChat: signals.lastChat ?? null },
        strict: !!p.visionStrictMode, lookaheadAutoSkip: p.lookaheadAutoSkip !== false,
      };
      const started = now();
      let res;
      try { res = await api.observeBridge(payload); }
      catch (err) { res = { ok: false, mode: 'error', error: err && err.message }; }
      const latency = Math.max(0, now() - started);
      if (!mine()) { finalPhase = null; return { skipped: 'reset' }; }
      if (!sameContext()) {
        log('stale', 'quest or step changed during analysis');
        finalPhase = 'watching';
        return { skipped: 'stale' };
      }

      if (!res || res.ok === false || TRANSIENT_MODES.has(res.mode)) {
        const failed = !res || res.ok === false || res.mode === 'error';
        if (failed) stats.errors++;
        const retryAfter = res && Number(res.retryAfterMs);
        cooldownUntil = now() + (retryAfter > 0 ? Math.min(900000, retryAfter) : interval() * 2);
        retryPending = true;
        log(failed ? 'error' : 'backoff', (res && (res.error || res.reason || res.mode)) || 'no response');
        finalPhase = res && res.mode === 'offline' ? 'offline' : failed ? 'error' : 'backoff';
        return failed ? { error: res } : { backoff: res };
      }

      stats.calls++;
      stats.latencyTotal += latency;
      retryPending = false;
      lastSig = frame.signature;
      lastAnalyzedKey = key;
      // A held frame is not settled: re-capture once more even if the screen stays static.
      if ((res.gate === 'awaiting_consensus' || res.action === 'hold') && confirmStreak < MAX_CONFIRMS) {
        pendingConfirm = true; confirmStreak++;
      } else {
        pendingConfirm = false; confirmStreak = 0;
      }
      const obs = res.observation || {};
      const journalObjective = res.journalObjective ?? obs.journalObjective ?? null;
      lastReason = res.reason || null;
      lastScreenType = res.screenType ?? obs.screenType ?? '';
      lastOption = res.visionOption || null;
      call(deps.onVisionOption, lastOption);
      log(res.action || 'noop', (decision.why + ' ' + (res.reason || '')).trim());

      const confidence = typeof res.confidence === 'number' ? res.confidence : null;
      const lowConfidence = confidence != null && confidence < SANITY_CONFIDENCE;
      if (res.action === 'advance' && Number.isInteger(res.advanceToIndex) && res.advanceToIndex > index) {
        const total = (call(deps.getFlatSteps) || steps).length;
        let target = res.advanceToIndex;
        if (target > total && obs.questComplete === true) target = total;
        if (lowConfidence) log('held', 'confidence ' + confidence + ' < ' + SANITY_CONFIDENCE);
        else if (target > total) log('rejected', 'impossible index ' + res.advanceToIndex + ' > ' + total);
        else {
          if (p.lookaheadAutoSkip === false) target = Math.min(target, index + 1);
          stats.advances++;
          const decisionOut = { targetIndex: target, source: 'vision-bridge', confidence, reason: res.reason || null, journalObjective };
          if (res.needsJournalMatch === true) decisionOut.needsJournalMatch = true;
          call(deps.onAdvance, decisionOut);
        }
      } else if (res.action === 'complete_quest') {
        if (lowConfidence) log('held', 'completion confidence ' + confidence);
        else call(deps.onQuestComplete, res.reason || null);
      }
      finalPhase = 'watching';
      return { response: res, diff: decision.diff };
    } catch (err) {
      stats.errors++;
      log('error', err && err.message);
      return { error: { ok: false, mode: 'error', error: err && err.message } };
    } finally {
      // Clear busy before the final status so the UI never ends on busy: true.
      if (inFlight === token) inFlight = null;
      if (finalPhase && mine()) setPhase(finalPhase, true);
    }
  }

  function schedule() {
    if (!running) return;
    const myLoop = loopId;
    if (timer != null) clearT(timer);
    timer = setT(async () => {
      timer = null;
      if (myLoop !== loopId || !running) return;
      try { await tick(false); } catch (err) { log('error', err && err.message); }
      if (myLoop === loopId && running && timer == null) schedule();
    }, interval());
  }

  return {
    start() {
      if (running) return;
      running = true;
      loopId++;
      setPhase('watching', true);
      schedule();
    },
    stop() {
      running = false;
      active = false;
      generation++;
      loopId++;
      inFlight = null;
      if (timer != null) clearT(timer);
      timer = null;
      setPhase('stopped', true);
    },
    isRunning: () => running,
    triggerNow: (force = false) => tick(!!force),
    async reset(questName) {
      generation++;
      inFlight = null;
      lastSig = null; lastAnalyzedKey = null; pendingConfirm = false; confirmStreak = 0; retryPending = false;
      contextKey = null; contextChangedAt = 0; cooldownUntil = 0; lastOption = null; lastDiff = null;
      call(deps.onVisionOption, null);
      log('reset', questName || '');
      let res = null;
      try { res = typeof api.resetBridge === 'function' ? await api.resetBridge(questName) : null; } catch { res = null; }
      return res;
    },
    getState,
  };
}
