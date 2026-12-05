import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const captureScript = path.join(path.dirname(fileURLToPath(import.meta.url)), 'win-capture.ps1');
// gemini-2.5-flash returns 404 "no longer available to new users" as of 2026-12.
export const DEFAULT_VISION_MODEL = 'gemini-3.5-flash';
const maxImageBytes = 2 * 1024 * 1024;
const maxSteps = 8;
const maxJump = 5;
const consensusNeeded = 2;
const consensusWindowMs = 20000;
const maxQuestBuffers = 50;
const screenTypes = ['world', 'dialogue', 'options', 'cutscene', 'combat', 'bank', 'interface', 'quest_journal', 'quest_complete'];
const mimeTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const safeKey = key => !['__proto__', 'constructor', 'prototype'].includes(key);
const cleanJson = (key, value) => safeKey(key) ? value : undefined;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const invalid = message => Object.assign(new Error(message), { status: 400 });
const str = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const strOrNull = (value, max) => str(value, max) || null;
const intOrNull = value => Number.isInteger(value) ? value : (typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : null);
const strList = (value, maxItems, maxLen) => (Array.isArray(value) ? value : typeof value === 'string' ? [value] : [])
  .map(item => str(item, maxLen)).filter(Boolean).slice(0, maxItems);
const asGetter = (value, fallback) => typeof value === 'function' ? value : value === undefined ? fallback : () => value;

const responseSchema = {
  type: 'OBJECT',
  properties: {
    screenType: { type: 'STRING', enum: screenTypes },
    speaker: { type: 'STRING', nullable: true },
    options: { type: 'ARRAY', items: { type: 'OBJECT', properties: { index: { type: 'INTEGER' }, text: { type: 'STRING' } }, required: ['index', 'text'] } },
    recommendedOptionIndex: { type: 'INTEGER', nullable: true },
    recommendedOptionText: { type: 'STRING', nullable: true },
    chatHighlights: { type: 'ARRAY', items: { type: 'STRING' } },
    journalObjective: { type: 'STRING', nullable: true },
    detectedStepIndex: { type: 'INTEGER', nullable: true },
    completedUpToIndex: { type: 'INTEGER', nullable: true },
    confidence: { type: 'NUMBER' },
    reason: { type: 'STRING' },
    questComplete: { type: 'BOOLEAN' },
  },
  required: ['screenType', 'options', 'chatHighlights', 'confidence', 'reason', 'questComplete'],
  propertyOrdering: ['screenType', 'speaker', 'options', 'recommendedOptionIndex', 'recommendedOptionText', 'chatHighlights',
    'journalObjective', 'detectedStepIndex', 'completedUpToIndex', 'confidence', 'reason', 'questComplete'],
};

function sanitizeStep(step) {
  if (!record(step) || !Number.isInteger(step.index) || step.index < 0) throw invalid('each window step needs a non-negative integer index');
  return {
    index: step.index,
    text: str(step.text, 600),
    chat: strList(step.chat, 12, 120),
    actionType: str(step.actionType, 40) || null,
    npcNames: strList(step.npcNames, 8, 60),
    items: strList(step.items, 12, 80),
    teleports: strList(step.teleports, 6, 80),
    done: step.done === true,
  };
}

function sanitizeSignals(value) {
  if (!record(value)) return {};
  const out = {};
  for (const [key, item] of Object.entries(value).slice(0, 24)) {
    if (!safeKey(key) || key.length > 40) continue;
    if (typeof item === 'string') out[key] = item.slice(0, 300);
    else if (typeof item === 'number' && Number.isFinite(item)) out[key] = item;
    else if (typeof item === 'boolean' || item === null) out[key] = item;
    else if (Array.isArray(item)) out[key] = strList(item, 12, 160);
  }
  return out;
}

export function validateObservePayload(payload) {
  if (!record(payload)) throw invalid('expected an observation object');
  let image = typeof payload.imageBase64 === 'string' ? payload.imageBase64.trim() : '';
  let mimeType = typeof payload.mimeType === 'string' ? payload.mimeType.toLowerCase() : 'image/jpeg';
  const dataUrl = /^data:(image\/[a-z+.-]+);base64,/i.exec(image);
  if (dataUrl) { mimeType = dataUrl[1].toLowerCase(); image = image.slice(dataUrl[0].length); }
  image = image.replace(/\s+/g, '');
  if (image) {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(image)) throw invalid('imageBase64 is not valid base64');
    const bytes = Math.floor(image.length * 3 / 4) - (image.endsWith('==') ? 2 : image.endsWith('=') ? 1 : 0);
    if (bytes > maxImageBytes) throw Object.assign(new Error('image exceeds 2 MB'), { status: 413 });
  }
  if (!mimeTypes.has(mimeType)) throw invalid('mimeType must be image/jpeg, image/png or image/webp');
  const questName = str(payload.questName, 200);
  if (!questName) throw invalid('questName is required');
  if (!Number.isInteger(payload.currentIndex) || payload.currentIndex < 0) throw invalid('currentIndex must be a non-negative integer');
  if (payload.windowSteps !== undefined && !Array.isArray(payload.windowSteps)) throw invalid('windowSteps must be an array');
  let totalSteps = null;
  if (payload.totalSteps !== undefined && payload.totalSteps !== null) {
    if (!Number.isInteger(payload.totalSteps) || payload.totalSteps < 1) throw invalid('totalSteps must be a positive integer');
    if (payload.currentIndex > payload.totalSteps) throw invalid('currentIndex exceeds totalSteps');
    totalSteps = payload.totalSteps;
  }
  return {
    imageBase64: image,
    mimeType,
    questName,
    currentIndex: payload.currentIndex,
    totalSteps,
    windowSteps: (payload.windowSteps || []).slice(0, maxSteps).map(sanitizeStep),
    strictMode: payload.strictMode === true || payload.strict === true,
    alt1Signals: sanitizeSignals(payload.alt1Signals !== undefined ? payload.alt1Signals : payload.alt1),
    force: payload.force === true,
    capture: payload.capture === true,
  };
}

export function buildVisionPrompt({ questName, currentIndex, windowSteps, alt1Signals }) {
  const steps = windowSteps.map(step => ({
    index: step.index, text: step.text, chat: step.chat, npcNames: step.npcNames, actionType: step.actionType, done: step.done,
  }));
  return [
    'You are the vision module of a RuneScape 3 (RS3) quest helper. The attached image is a live screenshot of the RS3 game client.',
    'The interface may be scaled, HDR, transparent, or use a non-default layout; read text carefully, including small or semi-transparent text.',
    '',
    'Quest: ' + JSON.stringify(questName),
    'The player\'s guide is currently on step index ' + currentIndex + '.',
    'Candidate window of guide steps (JSON): ' + JSON.stringify(steps),
    Object.keys(alt1Signals).length ? 'Signals already read by the Alt1 toolkit (may be incomplete): ' + JSON.stringify(alt1Signals) : '',
    '',
    'Inspect the screenshot in this priority order and stop trusting lower sources when a higher one is visible:',
    '1. RS3 Activity Tracker, pinned quest box, or an open Quest Journal. This is the highest authority: copy its current objective text verbatim into journalObjective.',
    '2. An open dialogue box or chat options box. Read the speaker name, every numbered option (1-based, top to bottom), and pick the option that matches the active guide step\'s chat hints. Set recommendedOptionIndex/recommendedOptionText only if that option is actually on screen.',
    '3. Chatbox game messages (even if transparent or scaled). Quote relevant lines in chatHighlights.',
    '4. Visible gameplay state: location, NPCs present, combat or boss fight, cutscene, inventory or bank, puzzle interface, quest completion banner.',
    '',
    'Rules:',
    '- NEVER guess. Only set completedUpToIndex or detectedStepIndex when concrete on-screen evidence ties the screen to a specific step in the candidate window (or, for completedUpToIndex beyond the window, when the Quest Journal or Activity Tracker states it).',
    '- completedUpToIndex is the highest step index you can CONFIRM is already finished. detectedStepIndex is the step the player is performing right now. Use null when unsure.',
    '- Set questComplete true only if a quest completion banner/scroll for this quest is clearly visible.',
    '- confidence is 0..1 and must reflect how directly the visible evidence supports your step indices; use low values when evidence is indirect.',
    '- reason must cite the specific visible evidence (quoted text, speaker name, interface) in one or two sentences.',
    '- If the screen shows nothing relevant, return screenType "world", null indices, and a low confidence.',
  ].filter(line => line !== '').join('\n');
}

function normalizeObservation(raw) {
  const value = record(raw) ? raw : {};
  const options = (Array.isArray(value.options) ? value.options : [])
    .filter(record).map(option => ({ index: intOrNull(option.index), text: str(option.text, 200) }))
    .filter(option => option.index !== null && option.index >= 1 && option.index <= 9 && option.text).slice(0, 9);
  const confidence = Number(value.confidence);
  return {
    screenType: screenTypes.includes(value.screenType) ? value.screenType : 'world',
    speaker: strOrNull(value.speaker, 80),
    options,
    recommendedOptionIndex: intOrNull(value.recommendedOptionIndex),
    recommendedOptionText: strOrNull(value.recommendedOptionText, 200),
    chatHighlights: strList(value.chatHighlights, 8, 200),
    journalObjective: strOrNull(value.journalObjective, 400),
    detectedStepIndex: intOrNull(value.detectedStepIndex),
    completedUpToIndex: intOrNull(value.completedUpToIndex),
    confidence: Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0,
    reason: str(value.reason, 400),
    questComplete: value.questComplete === true,
  };
}

function pickOption(obs, medThresh) {
  const index = obs.recommendedOptionIndex;
  if (index === null || index < 1 || index > 9 || obs.confidence < medThresh) return null;
  const listed = obs.options.find(option => option.index === index);
  if (obs.options.length && !listed) return null;
  const text = obs.recommendedOptionText || listed?.text || null;
  if (!text) return null;
  return { index, text, speaker: obs.speaker };
}

function runCaptureScript(timeoutMs) {
  if (process.platform !== 'win32') return Promise.resolve({ ok: false, error: 'window capture requires Windows' });
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', captureScript],
      { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
        const text = String(stdout || '').trim();
        try {
          const parsed = JSON.parse(text.slice(text.indexOf('{')), cleanJson);
          if (record(parsed)) return resolve(parsed);
        } catch {}
        resolve({ ok: false, error: error?.killed ? 'capture timed out' : 'capture failed' });
      });
  });
}

export function createVisionBridgeService(options = {}) {
  const {
    fetchImpl = globalThis.fetch,
    captureFn,
    captureTimeoutMs = 5000,
    minIntervalMs = 1000,
    upstreamTimeoutMs = 12000,
    now = Date.now,
  } = options;
  const apiKey = asGetter(options.apiKey, () => process.env.GEMINI_API_KEY);
  const model = asGetter(options.model, () => process.env.GEMINI_VISION_MODEL || DEFAULT_VISION_MODEL);
  const buffers = new Map();
  const recentLog = [];
  const stats = { totalCalls: 0, totalAdvances: 0, latencyTotal: 0, latencyCount: 0, lastError: null, lastObservation: null };
  let inFlight = false;
  let lastUpstreamAt = -Infinity;
  let backoffUntil = 0;
  let rateLimitStreak = 0;

  const questKey = name => name.toLowerCase();
  const isAvailable = () => Boolean(apiKey());
  function log(entry) {
    recentLog.push({ at: now(), ...entry });
    if (recentLog.length > 12) recentLog.splice(0, recentLog.length - 12);
  }

  async function captureFrame() {
    let timer;
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve({ ok: false, error: 'capture timed out' }), captureTimeoutMs); });
    try {
      const task = captureFn ? Promise.resolve().then(() => captureFn()) : runCaptureScript(captureTimeoutMs);
      const frame = await Promise.race([task, timeout]);
      if (!record(frame)) return { ok: false, error: 'capture returned no frame' };
      if (frame.ok === false) return { ok: false, error: str(frame.error, 300) || 'capture failed' };
      if (typeof frame.imageBase64 !== 'string' || !frame.imageBase64) return { ok: false, error: 'capture returned no image' };
      return { ok: true, width: frame.width ?? null, height: frame.height ?? null, dpiScale: frame.dpiScale ?? null,
        mimeType: frame.mimeType || 'image/jpeg', imageBase64: frame.imageBase64 };
    } catch (error) {
      return { ok: false, error: str(error?.message, 300) || 'capture failed' };
    } finally { clearTimeout(timer); }
  }

  async function callGemini(input, key) {
    const modelName = String(model() || DEFAULT_VISION_MODEL);
    const response = await fetchImpl('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(modelName) + ':generateContent', {
      method: 'POST',
      signal: AbortSignal.timeout(upstreamTimeoutMs),
      headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: buildVisionPrompt(input) }, { inlineData: { mimeType: input.mimeType, data: input.imageBase64 } }] }],
        generationConfig: { temperature: 0.1, responseMimeType: 'application/json', responseSchema },
      }),
    });
    if (!response.ok) {
      const retryHeader = response.headers && typeof response.headers.get === 'function' ? response.headers.get('retry-after') : null;
      let retryAfterMs = null;
      if (retryHeader) {
        const trimmed = retryHeader.trim();
        if (/^\d+$/.test(trimmed)) {
          retryAfterMs = Number(trimmed) * 1000;
        } else {
          const parsedDate = Date.parse(trimmed);
          if (Number.isFinite(parsedDate)) retryAfterMs = Math.max(0, parsedDate - now());
        }
      }
      throw Object.assign(Error('upstream HTTP ' + response.status), { status: response.status, retryAfterMs });
    }
    const payload = await response.json();
    const text = payload?.candidates?.[0]?.content?.parts?.find(part => typeof part?.text === 'string' && part.thought !== true)?.text;
    if (!text) throw Error('no structured response returned');
    return { observation: normalizeObservation(JSON.parse(text, cleanJson)), model: modelName };
  }

  // Sole authority on advance policy. Strict mode never takes the single-frame shortcut:
  // it always needs consensusNeeded agreeing frames at >= 0.78, as the Settings copy promises.
  function gate(input, obs) {
    const highThresh = input.strictMode ? null : 0.82;
    const medThresh = input.strictMode ? 0.78 : 0.68;
    const key = questKey(input.questName);
    const visionOption = pickOption(obs, medThresh);
    const base = { visionOption, confidence: obs.confidence, reason: obs.reason,
      thresholds: { high: highThresh, medium: medThresh, framesNeeded: input.strictMode ? consensusNeeded : 1 } };
    const clear = () => buffers.delete(key);

    if (obs.questComplete && obs.confidence >= 0.90) {
      clear();
      return { ...base, action: 'complete_quest', gate: 'quest_complete' };
    }
    const concrete = obs.reason.length >= 3;
    let target = null;
    if (obs.completedUpToIndex !== null && obs.completedUpToIndex + 1 > input.currentIndex) target = obs.completedUpToIndex + 1;
    else if (obs.detectedStepIndex !== null && obs.detectedStepIndex > input.currentIndex && concrete) target = obs.detectedStepIndex;

    if (target === null) {
      clear();
      const backward = [obs.completedUpToIndex, obs.detectedStepIndex].some(i => i !== null && i < input.currentIndex);
      return { ...base, action: 'noop', gate: backward ? 'backward' : 'no_target' };
    }
    const total = input.totalSteps;
    if (total !== null && (target > total
      || (obs.detectedStepIndex !== null && obs.detectedStepIndex >= total)
      || (!obs.questComplete && obs.completedUpToIndex !== null && obs.completedUpToIndex >= total))) {
      clear();
      return { ...base, action: 'noop', gate: 'impossible_index', proposedIndex: target };
    }
    const bigJump = target - input.currentIndex > maxJump;
    if (bigJump && !obs.journalObjective) {
      clear();
      return { ...base, action: 'noop', gate: 'jump_cap', proposedIndex: target };
    }
    // The host must re-derive the target from the journal objective against its real guide steps.
    const journal = bigJump ? { needsJournalMatch: true } : {};
    if (highThresh !== null && obs.confidence >= highThresh && concrete) {
      clear();
      return { ...base, ...journal, action: 'advance', advanceToIndex: target, gate: bigJump ? 'journal_sync' : 'high_confidence' };
    }
    if (obs.confidence < medThresh) {
      clear();
      return { ...base, action: 'noop', gate: 'low_confidence', proposedIndex: target };
    }
    const at = now();
    const previous = buffers.get(key);
    const agrees = previous && previous.target === target && previous.currentIndex === input.currentIndex && at - previous.at <= consensusWindowMs;
    const count = agrees ? previous.count + 1 : 1;
    if (count >= consensusNeeded) {
      clear();
      return { ...base, ...journal, action: 'advance', advanceToIndex: target, gate: 'consensus', consensus: { target, count, needed: consensusNeeded } };
    }
    buffers.delete(key);
    buffers.set(key, { target, currentIndex: input.currentIndex, count, at });
    while (buffers.size > maxQuestBuffers) buffers.delete(buffers.keys().next().value);
    return { ...base, action: 'hold', gate: 'awaiting_consensus', proposedIndex: target, consensus: { target, count, needed: consensusNeeded } };
  }

  async function observe(payload) {
    if (!record(payload)) throw invalid('expected an observation object');
    const key = apiKey();
    if (!key) return { ok: true, mode: 'unavailable', action: 'noop', reason: 'GEMINI_API_KEY not configured' };
    const input = validateObservePayload(payload);
    if (inFlight) return { ok: true, mode: 'busy', action: 'noop', reason: 'vision call already in flight' };
    const tNow = now();
    if (backoffUntil > tNow) {
      return { ok: true, mode: 'throttled', action: 'noop', reason: 'vision rate limited (HTTP 429 backoff)', retryAfterMs: Math.ceil(backoffUntil - tNow) };
    }
    const sinceLast = tNow - lastUpstreamAt;
    if (!input.force && sinceLast < minIntervalMs) {
      return { ok: true, mode: 'throttled', action: 'noop', reason: 'vision rate limited', retryAfterMs: Math.ceil(minIntervalMs - sinceLast) };
    }
    inFlight = true;
    try {
      if (!input.imageBase64) {
        if (!input.capture) throw invalid('imageBase64 is required unless capture is true');
        const frame = await captureFrame();
        if (!frame.ok) return { ok: true, mode: 'capture_failed', action: 'noop', reason: frame.error };
        Object.assign(input, validateObservePayload({ ...payload, imageBase64: frame.imageBase64, mimeType: frame.mimeType }));
      }
      lastUpstreamAt = now();
      stats.totalCalls++;
      const startedAt = now();
      let result;
      try {
        result = await callGemini(input, key);
        rateLimitStreak = 0;
        backoffUntil = 0;
      }
      catch (error) {
        const message = error?.name === 'TimeoutError' ? 'vision upstream timed out' : 'vision upstream failed: ' + str(error?.message, 200);
        let retryAfterMs = null;
        if (error?.status === 429) {
          rateLimitStreak = Math.min(4, rateLimitStreak + 1);
          const localExpMs = Math.min(120000, 15000 * Math.pow(2, rateLimitStreak - 1));
          const headerMs = Number(error?.retryAfterMs) > 0 ? Math.min(900000, Math.ceil(Number(error.retryAfterMs))) : 0;
          retryAfterMs = Math.max(localExpMs, headerMs);
          backoffUntil = now() + retryAfterMs;
        }
        stats.lastError = { at: now(), message };
        log({ questName: input.questName, currentIndex: input.currentIndex, action: 'noop', gate: 'error', error: message });
        return { ok: true, mode: error?.status === 429 ? 'throttled' : 'error', action: 'noop', reason: message, visionOption: null, ...(retryAfterMs ? { retryAfterMs } : {}) };
      }
      const latencyMs = now() - startedAt;
      stats.latencyTotal += latencyMs;
      stats.latencyCount++;
      const decision = gate(input, result.observation);
      if (decision.action === 'advance') stats.totalAdvances++;
      stats.lastObservation = { at: now(), questName: input.questName, currentIndex: input.currentIndex, action: decision.action,
        gate: decision.gate, advanceToIndex: decision.advanceToIndex ?? null, latencyMs, observation: result.observation };
      log({ questName: input.questName, currentIndex: input.currentIndex, action: decision.action, gate: decision.gate,
        target: decision.advanceToIndex ?? decision.proposedIndex ?? null, confidence: result.observation.confidence,
        screenType: result.observation.screenType, latencyMs });
      return { ok: true, mode: 'vision', model: result.model, latencyMs, ...decision, observation: result.observation };
    } finally { inFlight = false; }
  }

  function reset(questName) {
    if (typeof questName === 'string' && questName.trim()) {
      const cleared = buffers.delete(questKey(questName.trim())) ? 1 : 0;
      return { ok: true, cleared };
    }
    const cleared = buffers.size;
    buffers.clear();
    return { ok: true, cleared };
  }

  function getStatus() {
    return {
      available: isAvailable(),
      model: String(model() || ''),
      totalCalls: stats.totalCalls,
      totalAdvances: stats.totalAdvances,
      avgLatencyMs: stats.latencyCount ? Math.round(stats.latencyTotal / stats.latencyCount) : null,
      lastError: stats.lastError,
      lastObservation: stats.lastObservation,
      inFlight,
      pendingConsensus: [...buffers.entries()].map(([quest, entry]) => ({ quest, ...entry })),
      recentLog: recentLog.map(entry => ({ ...entry })),
    };
  }

  return { observe, getStatus, reset, captureFrame, isAvailable };
}
