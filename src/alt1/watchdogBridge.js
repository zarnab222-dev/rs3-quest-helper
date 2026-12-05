// Non-OCR Watchdog Digital Pixel-Beacon receiver.
// Reads a tiny 96x36 pixel region at (0,0) via A1lib.captureHold at 5 Hz
// (<0.1 ms, zero OCR, zero API calls) and decodes 72-bit checksummed +
// quest-scoped packets emitted by RS3's official Watchdog plugin (Mod.io 6397965).

import {
  CAPTURE_REGION,
  QUEST_COMPLETE_STEP,
  TRIGGER_KIND,
  computeQuestPackId,
  decodeBeaconFromRgba,
} from '../watchdog/protocol.js';

const POLL_MS = 200;
const DEDUPE_MS = 6500; // slightly longer than Watchdog's 4s beacon hold
const MAX_LOOKAHEAD = 6;
const LOG_MAX = 15;

const PURE_TRAVEL_RE = /^\s*(?:walk|run|head|go|travel|enter|climb|teleport|return|make your way|cross|use the .*?(?:lodestone|fairy ring|teleport))\b/i;

// Standard Alt1 exposes captureHold on globalThis.A1lib (libs/a1lib.js), not globalThis.alt1.
export function captureRegionFromAlt1() {
  const a1 = globalThis.alt1;
  if (!a1 || !a1.permissionPixel) return null;
  const a1lib = globalThis.A1lib;
  const capFn = (a1lib && typeof a1lib.captureHold === 'function')
    ? (x, y, w, h) => a1lib.captureHold(x, y, w, h)
    : (typeof a1.captureHold === 'function' ? (x, y, w, h) => a1.captureHold(x, y, w, h) : null);
  if (!capFn) return null;
  try {
    const raw = capFn(CAPTURE_REGION.x, CAPTURE_REGION.y, CAPTURE_REGION.w, CAPTURE_REGION.h);
    if (!raw) return null;
    const data = typeof raw.toData === 'function' ? raw.toData() : raw;
    if (data && data.data && data.width > 0 && data.height > 0) {
      return { rgba: data.data, width: data.width, height: data.height };
    }
  } catch { /* ignore capture hiccups */ }
  return null;
}

function isSkippableTravelStep(step) {
  if (!step) return false;
  if (step.chat || (Array.isArray(step.chatBranches) && step.chatBranches.length)) return false;
  if (step.combatWarning) return false;
  if (step.actionType === 'travel' || step.actionType === 'teleport') return true;
  return PURE_TRAVEL_RE.test(String(step.text || ''));
}

function describePacket(packet, step) {
  const snippet = step && step.shortHeadline ? step.shortHeadline.slice(0, 48) : `step ${packet.stepIndex + 1}`;
  if (packet.stepIndex === QUEST_COMPLETE_STEP) return 'Watchdog: server quest completion message';
  if (packet.kind === TRIGGER_KIND.LOCATION) return `Watchdog coord: arrived (${snippet})`;
  if (packet.kind === TRIGGER_KIND.ITEM_GAIN) return `Watchdog inv: item gained (${snippet})`;
  if (packet.kind === TRIGGER_KIND.ITEM_LOSS) return `Watchdog inv: item used/given (${snippet})`;
  if (packet.kind === TRIGGER_KIND.CHAT) return `Watchdog chat: server message (${snippet})`;
  if (packet.kind === TRIGGER_KIND.NPC_KILL) return `Watchdog npc: boss despawned (${snippet})`;
  if (packet.kind === TRIGGER_KIND.NPC_SPAWN) return `Watchdog npc: target nearby (${snippet})`;
  return `Watchdog signal (${snippet})`;
}

export function resolveWatchdogDecision(packet, flatSteps, currentIndex, isDone, opts = {}) {
  if (!packet || !Array.isArray(flatSteps) || currentIndex < 0) return null;

  // Enforce quest pack isolation: ignore packets emitted by another quest's enabled Watchdog group.
  if (opts.expectedQuestId != null && packet.questId !== opts.expectedQuestId) return null;

  if (packet.stepIndex === QUEST_COMPLETE_STEP) {
    return {
      action: 'complete_quest',
      source: 'watchdog',
      confidence: 1,
      reason: describePacket(packet, null),
    };
  }

  const idx = packet.stepIndex;
  if (idx < currentIndex || idx >= flatSteps.length) return null;

  const allowSkip = opts.lookaheadAutoSkip !== false;
  const maxAhead = allowSkip ? MAX_LOOKAHEAD : 0;
  if (idx - currentIndex > maxAhead) return null;

  const step = flatSteps[idx];
  if (!step || (isDone && isDone(step))) return null;

  // NPCEntityRemoved ("Despawned") fires on walk-away as well as death: log only, never auto-tick.
  if (packet.kind === TRIGGER_KIND.NPC_KILL) {
    return {
      action: 'note',
      stepIndex: idx,
      kind: packet.kind,
      kindName: packet.kindName,
      source: 'watchdog',
      confidence: 0.5,
      reason: describePacket(packet, step),
    };
  }

  const isArrivalKind = packet.kind === TRIGGER_KIND.LOCATION || packet.kind === TRIGGER_KIND.NPC_SPAWN;
  let targetIndex;
  if (isArrivalKind) {
    const isTravelStep = isSkippableTravelStep(step);
    if (idx > currentIndex) {
      // Only skip intervening steps if every skipped step is pure travel/teleport (never skip chat/combat/item work).
      for (let i = currentIndex; i < idx; i++) {
        if (isDone && isDone(flatSteps[i])) continue;
        if (!isSkippableTravelStep(flatSteps[i])) return null;
      }
    }
    targetIndex = isTravelStep ? idx + 1 : idx;
  } else {
    // Completion evidence (item gain/loss, server chat): completes step idx.
    targetIndex = idx + 1;
  }

  if (targetIndex <= currentIndex || targetIndex > flatSteps.length) return null;
  if (!allowSkip && targetIndex > currentIndex + 1) return null;

  return {
    action: 'advance',
    targetIndex,
    stepIndex: idx,
    kind: packet.kind,
    kindName: packet.kindName,
    source: 'watchdog',
    confidence: 1,
    reason: describePacket(packet, step),
  };
}

export function createWatchdogBridge(deps = {}) {
  const now = deps.now || (() => Date.now());
  const setT = deps.setTimeout || ((fn, ms) => setTimeout(fn, ms));
  const clearT = deps.clearTimeout || (id => clearTimeout(id));
  const captureFn = deps.capturePatch || captureRegionFromAlt1;
  const call = (fn, ...args) => { try { return typeof fn === 'function' ? fn(...args) : undefined; } catch { return undefined; } };

  let running = false;
  let timer = null;
  let loopId = 0;
  const seen = new Map();
  const recentLog = [];
  const stats = { packets: 0, advances: 0, lastPacket: null, lastSignalAt: 0 };

  function pushLog(entry) {
    recentLog.push({ at: now(), ...entry });
    if (recentLog.length > LOG_MAX) recentLog.splice(0, recentLog.length - LOG_MAX);
  }

  function getState() {
    return {
      running,
      active: running && stats.lastSignalAt > 0 && (now() - stats.lastSignalAt) < 120000,
      packets: stats.packets,
      advances: stats.advances,
      lastPacket: stats.lastPacket,
      lastSignalAt: stats.lastSignalAt,
      recentLog: recentLog.slice(),
    };
  }

  function notify() {
    call(deps.onStatusChange, getState());
  }

  function tick() {
    if (!running) return;
    const prefs = call(deps.getPrefs) || {};
    if (prefs.autoOn === false) return;
    const guide = call(deps.getGuide);
    if (!guide) return;
    const patch = call(captureFn);
    if (!patch || !patch.rgba) return;

    const packet = decodeBeaconFromRgba(patch.rgba, patch.width, patch.height);
    if (!packet) return;

    const expectedQuestId = computeQuestPackId(guide.name || guide.title || '');
    if (packet.questId !== expectedQuestId) return;

    const t = now();
    const key = `${packet.questId}:${packet.stepIndex}:${packet.kind}`;
    const prev = seen.get(key);
    if (prev !== undefined && t - prev < DEDUPE_MS) return;
    seen.set(key, t);
    if (seen.size > 64) {
      for (const [k, ts] of seen.entries()) if (t - ts > DEDUPE_MS * 2) seen.delete(k);
    }

    stats.packets++;
    stats.lastSignalAt = t;
    stats.lastPacket = { ...packet, at: t };

    const flatSteps = call(deps.getFlatSteps) || [];
    const currentIndex = call(deps.getCurrentIndex);
    const decision = resolveWatchdogDecision(packet, flatSteps, currentIndex, deps.isDone, {
      expectedQuestId,
      lookaheadAutoSkip: prefs.lookaheadAutoSkip !== false,
    });

    if (!decision) {
      pushLog({ kind: packet.kindName, stepIndex: packet.stepIndex, advanced: false, reason: `Watchdog ${packet.kindName} for step ${packet.stepIndex + 1} (ignored)` });
      notify();
      return;
    }

    if (decision.action === 'note') {
      pushLog({ kind: packet.kindName, stepIndex: packet.stepIndex, advanced: false, reason: decision.reason });
      notify();
      return;
    }

    if (decision.action === 'complete_quest') {
      stats.advances++;
      pushLog({ kind: packet.kindName, stepIndex: packet.stepIndex, advanced: true, reason: decision.reason });
      call(deps.onQuestComplete, decision.reason);
      notify();
      return;
    }

    stats.advances++;
    pushLog({ kind: packet.kindName, stepIndex: packet.stepIndex, advanced: true, reason: decision.reason });
    call(deps.onAdvance, decision);
    notify();
  }

  function schedule(id) {
    if (!running || id !== loopId) return;
    timer = setT(() => {
      if (!running || id !== loopId) return;
      tick();
      schedule(id);
    }, POLL_MS);
  }

  function start() {
    if (running) return;
    running = true;
    loopId++;
    notify();
    schedule(loopId);
  }

  function stop() {
    if (!running) return;
    running = false;
    loopId++;
    if (timer) { clearT(timer); timer = null; }
    notify();
  }

  function reset() {
    seen.clear();
  }

  return { start, stop, reset, tick, isRunning: () => running, getState };
}
