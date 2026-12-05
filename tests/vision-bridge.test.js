import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  computeFrameSignature, signatureDiff, encodeCaptureToJpeg, buildWindowSteps, createVisionBridge, GATE,
} from '../src/bridge/visionBridge.js';
import { renderOverlayCard, visionOptionLabel } from '../src/alt1/overlay.js';
import { createApiClient } from '../src/api.js';
import { createStore } from '../src/storage.js';

const W = 320, H = 180;
function frame(paint = () => 40, w = W, h = H) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = paint(x, y), p = (y * w + x) * 4;
    data[p] = data[p + 1] = data[p + 2] = v; data[p + 3] = 255;
  }
  return data;
}
const still = frame();
// A new dialogue line: small, entirely inside the chat band.
const withDialogue = frame((x, y) => (y > H * 0.85 && y < H * 0.92 && x < W / 2 ? 220 : 40));
const newScene = frame((x, y) => ((x >> 4) + (y >> 4)) % 2 ? 200 : 30);
const asCapture = (data, b64 = 'AAAA') => ({ imageBase64: b64, mimeType: 'image/jpeg', width: W, height: H, signature: computeFrameSignature(data, W, H) });

function harness(over = {}) {
  const steps = Array.from({ length: 12 }, (_, i) => ({ text: 'Step ' + i, actionType: i % 2 ? 'travel' : 'talk', chat: i === 1 ? '1 / 2' : '', npcNames: ['Eblis'] }));
  const guide = { name: 'Desert Treasure' };
  let current = 1, screen = still;
  const api = {
    isCompanionAvailable: () => true,
    getHealth: () => ({ visionAvailable: true }),
    observeBridge: vi.fn(async () => ({ ok: true, action: 'noop', visionOption: null })),
    resetBridge: vi.fn(async () => ({ ok: true })),
    captureWindowFrame: vi.fn(async () => ({ ok: false, mode: 'offline' })),
    ...over.api,
  };
  const deps = {
    api, getGuide: () => guide, getFlatSteps: () => steps, getCurrentIndex: () => current, isDone: s => steps.indexOf(s) < current,
    getPrefs: () => ({ visionBridge: true, visionIntervalMs: 2500, lookaheadAutoSkip: true, ...over.prefs }),
    getAlt1Signals: () => ({ dialogFound: false, chatFound: false }),
    captureFrame: () => asCapture(screen),
    onAdvance: vi.fn(), onQuestComplete: vi.fn(), onVisionOption: vi.fn(), onStatusChange: vi.fn(),
    ...over.deps,
  };
  const bridge = createVisionBridge(deps);
  return { bridge, api, deps, steps, setScreen: s => { screen = s; }, setCurrent: i => { current = i; } };
}

afterEach(() => vi.useRealTimers());

describe('frame signature', () => {
  it('is a 256-cell luma grid plus bottom and center bands; identical frames diff to 0', () => {
    const a = computeFrameSignature(still, W, H), b = computeFrameSignature(frame(), W, H);
    expect(a.grid).toHaveLength(256);
    expect(a.bottom.length).toBeGreaterThan(0);
    expect(a.center.length).toBeGreaterThan(0);
    expect(signatureDiff(a, b)).toEqual({ overall: 0, bottom: 0, center: 0 });
  });

  it('flags a dialogue change in the bottom band even when the center is untouched', () => {
    const d = signatureDiff(computeFrameSignature(still, W, H), computeFrameSignature(withDialogue, W, H));
    expect(d.center).toBe(0);
    expect(d.bottom).toBeGreaterThanOrEqual(GATE.bottom);
    expect(d.overall).toBeLessThan(GATE.overall);
  });

  it('treats missing signatures as fully changed and opaque hashes as equal-or-changed', () => {
    expect(signatureDiff(null, computeFrameSignature(still, W, H)).overall).toBe(1);
    expect(signatureDiff({ hash: 'a' }, { hash: 'a' }).overall).toBe(0);
    expect(signatureDiff({ hash: 'a' }, { hash: 'b' }).bottom).toBe(1);
    expect(computeFrameSignature(new Uint8ClampedArray(4), 10, 10)).toBeNull();
  });

  it('signs a 1080p frame quickly', () => {
    const big = new Uint8ClampedArray(1920 * 1080 * 4).fill(90);
    computeFrameSignature(big, 1920, 1080);
    const t = performance.now();
    for (let i = 0; i < 20; i++) computeFrameSignature(big, 1920, 1080);
    expect((performance.now() - t) / 20).toBeLessThan(5);
  });
});

describe('encodeCaptureToJpeg', () => {
  it('downscales ImageData to <= maxWidth and strips the data URL prefix', () => {
    const made = [];
    const createCanvas = () => {
      const c = { width: 0, height: 0, toDataURL: vi.fn(() => 'data:image/jpeg;base64,QUJD'),
        getContext: () => ({ putImageData: vi.fn(), drawImage: vi.fn(), getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(50), width: w, height: h }) }) };
      made.push(c); return c;
    };
    const out = encodeCaptureToJpeg({ toData: () => ({ data: new Uint8ClampedArray(1920 * 1080 * 4), width: 1920, height: 1080 }) }, 960, 0.72, { createCanvas });
    expect(out).toMatchObject({ imageBase64: 'QUJD', mimeType: 'image/jpeg', width: 960, height: 540 });
    expect(out.signature.grid).toHaveLength(256);
    expect(made.at(-1).toDataURL).toHaveBeenCalledWith('image/jpeg', 0.72);
    expect(encodeCaptureToJpeg(null)).toBeNull();
  });
});

describe('vision bridge', () => {
  it('sends exactly one request for five identical frames', async () => {
    const { bridge, api } = harness();
    for (let i = 0; i < 5; i++) await bridge.triggerNow();
    expect(api.observeBridge).toHaveBeenCalledTimes(1);
    expect(bridge.getState()).toMatchObject({ calls: 1, skippedStatic: 4 });
  });

  it('builds an 8-step window from the current index', async () => {
    const { bridge, api } = harness();
    await bridge.triggerNow();
    const payload = api.observeBridge.mock.calls[0][0];
    expect(payload.questName).toBe('Desert Treasure');
    expect(payload.windowSteps.map(s => s.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(payload.windowSteps[0]).toEqual({ index: 1, text: 'Step 1', chat: '1 / 2', actionType: 'travel', npcNames: ['Eblis'], teleports: [], done: false });
    expect(payload.imageBase64).toBe('AAAA');
    expect(buildWindowSteps([{ text: 'a' }], 0)).toHaveLength(1);
  });

  it('re-observes on a screen transition and dispatches onAdvance', async () => {
    const { bridge, api, deps, setScreen } = harness();
    await bridge.triggerNow();
    api.observeBridge.mockResolvedValueOnce({ ok: true, action: 'advance', advanceToIndex: 4, confidence: 0.92, reason: 'reached the ruins', journalObjective: 'Find Eblis' });
    setScreen(newScene);
    await bridge.triggerNow();
    expect(api.observeBridge).toHaveBeenCalledTimes(2);
    expect(api.observeBridge.mock.calls[1][0].trigger).toBe('screen-change');
    expect(deps.onAdvance).toHaveBeenCalledExactlyOnceWith({ targetIndex: 4, source: 'vision-bridge', confidence: 0.92, reason: 'reached the ruins', journalObjective: 'Find Eblis' });
    expect(bridge.getState().advances).toBe(1);
  });

  it('fires on a bottom-band dialogue change alone', async () => {
    const { bridge, api, setScreen } = harness();
    await bridge.triggerNow();
    setScreen(withDialogue);
    await bridge.triggerNow();
    expect(api.observeBridge).toHaveBeenCalledTimes(2);
    expect(api.observeBridge.mock.calls[1][0].trigger).toBe('dialogue-change');
  });

  it('ignores non-forward advances, trusts the server strict decision above a sanity floor, and honours lookahead', async () => {
    const h = harness({ prefs: { visionStrictMode: true, lookaheadAutoSkip: false } });
    h.api.observeBridge.mockResolvedValueOnce({ ok: true, action: 'advance', advanceToIndex: 1 });
    await h.bridge.triggerNow();
    h.api.observeBridge.mockResolvedValueOnce({ ok: true, action: 'advance', advanceToIndex: 6, confidence: 0.4 });
    await h.bridge.triggerNow(true);
    expect(h.deps.onAdvance).not.toHaveBeenCalled();
    expect(h.api.observeBridge.mock.calls[0][0].strict).toBe(true);
    // A server-validated strict consensus at 0.80 must not be re-vetoed by a client 0.85 threshold.
    h.api.observeBridge.mockResolvedValueOnce({ ok: true, action: 'advance', advanceToIndex: 6, confidence: 0.8, gate: 'consensus' });
    await h.bridge.triggerNow(true);
    expect(h.deps.onAdvance).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ targetIndex: 2 }));
  });

  it('re-captures a static screen while the server awaits consensus instead of stalling', async () => {
    const h = harness();
    h.api.observeBridge
      .mockResolvedValueOnce({ ok: true, mode: 'vision', action: 'hold', gate: 'awaiting_consensus', confidence: 0.75, observation: { screenType: 'quest_journal' } })
      .mockResolvedValueOnce({ ok: true, mode: 'vision', action: 'advance', gate: 'consensus', advanceToIndex: 3, confidence: 0.75 });
    await h.bridge.triggerNow();
    await h.bridge.triggerNow();
    expect(h.api.observeBridge).toHaveBeenCalledTimes(2);
    expect(h.api.observeBridge.mock.calls[1][0].trigger).toBe('consensus-confirm');
    expect(h.deps.onAdvance).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ targetIndex: 3 }));
    await h.bridge.triggerNow();
    expect(h.api.observeBridge).toHaveBeenCalledTimes(2);
  });

  it('caps consecutive consensus re-captures on an unchanged screen', async () => {
    const h = harness();
    h.api.observeBridge.mockResolvedValue({ ok: true, mode: 'vision', action: 'hold', gate: 'awaiting_consensus', confidence: 0.75 });
    for (let i = 0; i < 6; i++) await h.bridge.triggerNow();
    expect(h.api.observeBridge).toHaveBeenCalledTimes(3);
  });

  it('backs off on transient error/busy/throttled responses and retries the same static frame', async () => {
    let t = 1000;
    const h = harness({ deps: { now: () => t } });
    h.api.observeBridge
      .mockResolvedValueOnce({ ok: true, mode: 'error', action: 'noop', reason: 'vision upstream timed out' })
      .mockResolvedValueOnce({ ok: true, mode: 'throttled', action: 'noop', retryAfterMs: 800 })
      .mockResolvedValueOnce({ ok: true, mode: 'busy', action: 'noop' })
      .mockResolvedValueOnce({ ok: true, mode: 'vision', action: 'noop' });
    await h.bridge.triggerNow();
    expect(h.bridge.getState()).toMatchObject({ errors: 1, calls: 0, phase: 'error', busy: false });
    expect(await h.bridge.triggerNow()).toEqual({ skipped: 'cooldown' });
    t += 5000;
    await h.bridge.triggerNow();
    expect(h.api.observeBridge.mock.calls[1][0].trigger).toBe('retry');
    t += 799;
    expect(await h.bridge.triggerNow()).toEqual({ skipped: 'cooldown' });
    t += 1;
    await h.bridge.triggerNow();
    expect(h.bridge.getState().phase).toBe('backoff');
    t += 5000;
    await h.bridge.triggerNow();
    expect(h.api.observeBridge).toHaveBeenCalledTimes(4);
    expect(h.api.observeBridge.mock.calls[3][0].trigger).toBe('retry');
    t += 5000;
    expect(await h.bridge.triggerNow()).toMatchObject({ skipped: 'static' });
    expect(h.bridge.getState()).toMatchObject({ calls: 1, errors: 1 });
  });

  it('stop() mid-flight suppresses the delayed advance and schedules no new timers', async () => {
    vi.useFakeTimers();
    let release;
    const setTimeoutSpy = vi.fn((fn, ms) => setTimeout(fn, ms));
    const h = harness({ deps: { setTimeout: setTimeoutSpy } });
    h.api.observeBridge.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    h.bridge.start();
    await vi.advanceTimersByTimeAsync(2500);
    expect(h.api.observeBridge).toHaveBeenCalledTimes(1);
    expect(h.bridge.getState().busy).toBe(true);
    h.bridge.stop();
    expect(h.deps.onStatusChange).toHaveBeenLastCalledWith(expect.objectContaining({ phase: 'stopped', busy: false }));
    const timersAtStop = setTimeoutSpy.mock.calls.length;
    const statusAtStop = h.deps.onStatusChange.mock.calls.length;
    release({ ok: true, mode: 'vision', action: 'advance', advanceToIndex: 4, confidence: 0.95, visionOption: { index: 1, text: 'Yes' } });
    await vi.advanceTimersByTimeAsync(20000);
    expect(h.deps.onAdvance).not.toHaveBeenCalled();
    expect(h.deps.onVisionOption).not.toHaveBeenCalled();
    expect(h.deps.onStatusChange).toHaveBeenCalledTimes(statusAtStop);
    expect(setTimeoutSpy).toHaveBeenCalledTimes(timersAtStop);
    expect(vi.getTimerCount()).toBe(0);
    // Restarting after the stale tick settles runs exactly one poll loop.
    h.bridge.start();
    await vi.advanceTimersByTimeAsync(2500 * 3);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('drops a response whose quest step moved while it was in flight', async () => {
    const h = harness();
    h.api.observeBridge.mockImplementationOnce(async () => { h.setCurrent(3); return { ok: true, action: 'advance', advanceToIndex: 4, confidence: 0.95 }; });
    expect(await h.bridge.triggerNow()).toEqual({ skipped: 'stale' });
    expect(h.deps.onAdvance).not.toHaveBeenCalled();
    expect(h.deps.onVisionOption).not.toHaveBeenCalled();
  });

  it('ends every triggerNow path with busy: false in the final status', async () => {
    const h = harness();
    await h.bridge.triggerNow();
    expect(h.deps.onStatusChange.mock.calls.at(-1)[0]).toMatchObject({ phase: 'watching', busy: false });
    await h.bridge.triggerNow();
    expect(h.deps.onStatusChange.mock.calls.at(-1)[0]).toMatchObject({ phase: 'static', busy: false });
    h.api.observeBridge.mockRejectedValueOnce(new Error('socket hang up'));
    await h.bridge.triggerNow(true);
    expect(h.deps.onStatusChange.mock.calls.at(-1)[0]).toMatchObject({ phase: 'error', busy: false });
    expect(h.bridge.getState().busy).toBe(false);
  });

  it('reads journalObjective and screenType nested under observation and rejects impossible indices', async () => {
    const h = harness();
    h.api.observeBridge.mockResolvedValueOnce({ ok: true, action: 'advance', advanceToIndex: 4, confidence: 0.9, reason: 'journal',
      needsJournalMatch: true, observation: { journalObjective: 'Find Eblis', screenType: 'quest_journal' } });
    await h.bridge.triggerNow();
    expect(h.deps.onAdvance).toHaveBeenCalledExactlyOnceWith({ targetIndex: 4, source: 'vision-bridge', confidence: 0.9, reason: 'journal',
      journalObjective: 'Find Eblis', needsJournalMatch: true });
    expect(h.bridge.getState().lastScreenType).toBe('quest_journal');
    h.api.observeBridge.mockResolvedValueOnce({ ok: true, action: 'advance', advanceToIndex: 13, confidence: 0.95, observation: { questComplete: false } });
    await h.bridge.triggerNow(true);
    expect(h.deps.onAdvance).toHaveBeenCalledTimes(1);
    expect(h.bridge.getState().recentLog.at(-1)).toMatchObject({ kind: 'rejected' });
    h.api.observeBridge.mockResolvedValueOnce({ ok: true, action: 'advance', advanceToIndex: 12, confidence: 0.95 });
    await h.bridge.triggerNow(true);
    expect(h.deps.onAdvance).toHaveBeenLastCalledWith(expect.objectContaining({ targetIndex: 12 }));
    h.api.observeBridge.mockResolvedValueOnce({ ok: true, action: 'advance', advanceToIndex: 40, confidence: 0.95, observation: { questComplete: true } });
    await h.bridge.triggerNow(true);
    expect(h.deps.onAdvance).toHaveBeenLastCalledWith(expect.objectContaining({ targetIndex: 12 }));
    expect(h.deps.onAdvance).toHaveBeenCalledTimes(3);
  });

  it('forwards visionOption even on noop and reports quest completion', async () => {
    const { bridge, api, deps, setScreen } = harness();
    const opt = { index: 2, text: 'Ask about Desert Treasure', speaker: 'Eblis' };
    api.observeBridge.mockResolvedValueOnce({ ok: true, action: 'noop', visionOption: opt, screenType: 'dialogue' });
    await bridge.triggerNow();
    expect(deps.onVisionOption).toHaveBeenLastCalledWith(opt);
    expect(deps.onAdvance).not.toHaveBeenCalled();
    expect(bridge.getState()).toMatchObject({ lastOption: opt, lastScreenType: 'dialogue' });
    api.observeBridge.mockResolvedValueOnce({ ok: true, action: 'complete_quest', reason: 'quest complete scroll' });
    setScreen(newScene);
    await bridge.triggerNow();
    expect(deps.onVisionOption).toHaveBeenLastCalledWith(null);
    expect(deps.onQuestComplete).toHaveBeenCalledExactlyOnceWith('quest complete scroll');
  });

  it('reset clears the last signature and calls api.resetBridge', async () => {
    const { bridge, api } = harness();
    await bridge.triggerNow();
    await bridge.triggerNow();
    expect(api.observeBridge).toHaveBeenCalledTimes(1);
    await bridge.reset('Desert Treasure');
    expect(api.resetBridge).toHaveBeenCalledWith('Desert Treasure');
    await bridge.triggerNow();
    expect(api.observeBridge).toHaveBeenCalledTimes(2);
  });

  it('a step change with an unchanged screen waits for a 6s Tier-1 stall', async () => {
    let t = 1000;
    const h = harness({ deps: { now: () => t } });
    await h.bridge.triggerNow();
    h.setCurrent(2);
    await h.bridge.triggerNow();
    expect(h.api.observeBridge).toHaveBeenCalledTimes(1);
    t += 6500;
    await h.bridge.triggerNow();
    expect(h.api.observeBridge).toHaveBeenCalledTimes(2);
    expect(h.api.observeBridge.mock.calls[1][0].trigger).toBe('stall');
  });

  it('falls back to the companion frame grabber and stays idle when vision is unavailable', async () => {
    const h = harness({ deps: { captureFrame: () => null } });
    h.api.captureWindowFrame.mockResolvedValue({ ok: true, imageBase64: 'Rk9P', width: 960, height: 540 });
    await h.bridge.triggerNow();
    await h.bridge.triggerNow();
    expect(h.api.captureWindowFrame).toHaveBeenCalledTimes(2);
    expect(h.api.observeBridge).toHaveBeenCalledTimes(1);
    expect(h.api.observeBridge.mock.calls[0][0].frameSource).toBe('companion');

    const off = harness({ api: { getHealth: () => ({ visionAvailable: false }) } });
    expect(await off.bridge.triggerNow(true)).toEqual({ skipped: 'unavailable' });
    expect(off.api.observeBridge).not.toHaveBeenCalled();
    const disabled = harness({ prefs: { visionBridge: false } });
    await disabled.bridge.triggerNow(true);
    expect(disabled.bridge.getState().phase).toBe('disabled');
  });

  it('backs off after an offline response instead of hammering the companion', async () => {
    const h = harness();
    h.api.observeBridge.mockResolvedValue({ ok: false, mode: 'offline' });
    await h.bridge.triggerNow();
    expect(await h.bridge.triggerNow()).toEqual({ skipped: 'cooldown' });
    expect(h.bridge.getState()).toMatchObject({ calls: 0, errors: 1, phase: 'offline' });
  });

  it('polls on a clamped interval and stops cleanly', async () => {
    vi.useFakeTimers();
    const h = harness({ prefs: { visionIntervalMs: 200 } });
    h.bridge.start();
    expect(h.bridge.isRunning()).toBe(true);
    await vi.advanceTimersByTimeAsync(1499);
    expect(h.api.observeBridge).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.api.observeBridge).toHaveBeenCalledTimes(1);
    h.bridge.stop();
    await vi.advanceTimersByTimeAsync(10000);
    expect(h.api.observeBridge).toHaveBeenCalledTimes(1);
    expect(h.bridge.isRunning()).toBe(false);
  });
});

describe('api bridge methods', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('return offline without the companion and POST to the bridge routes with it', async () => {
    const api = createApiClient('http://x');
    expect(await api.observeBridge({})).toEqual({ ok: false, mode: 'offline' });
    expect(await api.captureWindowFrame()).toEqual({ ok: false, mode: 'offline' });
    const fetch = vi.fn(async url => ({ ok: true, json: async () => (url.endsWith('/health') ? { ok: true, companion: true, visionAvailable: true } : { ok: true, url }) }));
    vi.stubGlobal('fetch', fetch);
    await api.checkHealth();
    expect(await api.observeBridge({ questName: 'Q' })).toEqual({ ok: true, url: 'http://x/api/bridge/observe' });
    expect(fetch.mock.calls.at(-1)[1]).toMatchObject({ method: 'POST', body: JSON.stringify({ questName: 'Q' }) });
    expect((await api.getBridgeStatus()).url).toBe('http://x/api/bridge/status');
    await api.resetBridge('Q');
    expect(fetch.mock.calls.at(-1)[0]).toBe('http://x/api/bridge/reset');
    expect(JSON.parse(fetch.mock.calls.at(-1)[1].body)).toEqual({ questName: 'Q' });
    expect((await api.captureWindowFrame()).url).toBe('http://x/api/bridge/frame');
    fetch.mockImplementationOnce(async () => { throw new Error('socket hang up'); });
    expect(await api.observeBridge({})).toMatchObject({ ok: false, mode: 'offline' });
  });
});

describe('vision prefs', () => {
  it('default off for passive vision (watchdog on) and clamp the poll interval', () => {
    localStorage.clear();
    const store = createStore(null);
    expect(store.getPrefs()).toMatchObject({ visionBridge: false, watchdogBridge: true, visionIntervalMs: 2500, lookaheadAutoSkip: true, visionStrictMode: false, overlayOn: true });
    store.updatePrefs({ visionIntervalMs: 100 });
    expect(store.getPrefs().visionIntervalMs).toBe(1500);
    store.updatePrefs({ visionIntervalMs: 99999 });
    expect(store.getPrefs().visionIntervalMs).toBe(6000);
    store.updatePrefs({ visionIntervalMs: 'junk' });
    expect(store.getPrefs().visionIntervalMs).toBe(2500);
    localStorage.clear();
  });
});

describe('overlay vision callout', () => {
  function draw(step, telemetry, next = null) {
    const labels = [], rects = [];
    const ctx = {
      measureText: text => ({ width: text.length * 7 }), beginPath() {}, arcTo() {}, moveTo() {}, closePath() {}, stroke() {}, fill() {}, scale() {},
      fillRect(x, y, w, h) { rects.push({ x, y, w, h, style: this.fillStyle }); },
      fillText(text, x, y) { labels.push({ text, y, style: this.fillStyle }); },
      getImageData: (_x, _y, width, height) => ({ width, height }),
    };
    const card = renderOverlayCard(step, next, 3, 10, { canvas: { getContext: () => ctx }, telemetry, questName: 'Desert Treasure' });
    return { ...card, labels, rects };
  }
  const opt = { index: 2, text: 'Ask about Desert Treasure', speaker: 'Eblis' };

  it('renders a gold PRESS [2] bar and the AUTO+VISION badge', () => {
    const plain = draw({ text: 'Talk to Eblis.' }, { running: true, auto: true });
    const card = draw({ text: 'Talk to Eblis.' }, { running: true, auto: true, visionActive: true, visionOption: opt });
    const press = card.labels.find(l => l.text === '▶ PRESS [2]: Ask about Desert Treasure');
    expect(press).toBeTruthy();
    expect(press.style).toBe('#0f1419');
    expect(card.rects).toContainEqual(expect.objectContaining({ style: '#f5b841', w: 450 - 26 }));
    expect(card.labels).toContainEqual(expect.objectContaining({ text: 'AUTO+VISION', style: '#67e8f9' }));
    expect(plain.labels.map(l => l.text)).toContain('AUTO • WATCHING');
    expect(card.height).toBe(plain.height + 30);
    expect(visionOptionLabel(null)).toBeNull();
    expect(visionOptionLabel({ index: 0, text: 'Continue' })).toBe('▶ PRESS Continue');
  });

  it('keeps a crowded card within MAXH with the callout and NEXT footer last', () => {
    const card = draw({ text: 'Follow the path past the bank. '.repeat(20), chat: 'One / Two / Three / Four',
      sub: Array.from({ length: 10 }, () => ({ text: 'Find Bob.' })), navigation: { summaryLine: 'Varrock Lodestone' } },
    { running: true, visionActive: true, visionOption: opt }, { text: 'Open the gate.' });
    expect(card.height).toBeLessThanOrEqual(400);
    expect(Math.max(...card.labels.map(l => l.y))).toBeLessThan(card.height);
    expect(card.labels.map(l => l.text)).toContain('▶ PRESS [2]: Ask about Desert Treasure');
    expect(card.labels.at(-1).text).toContain('Open the gate.');
  });

  it('paused telemetry keeps PAUSED even with vision active', () => {
    const card = draw({ text: 'x' }, { running: false, visionActive: true });
    expect(card.labels.map(l => l.text)).toContain('PAUSED');
  });
});
