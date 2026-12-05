// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server/index.mjs';
import { buildVisionPrompt, createVisionBridgeService, validateObservePayload } from '../server/bridge.mjs';

const image = Buffer.from('fake-jpeg-bytes').toString('base64');
const steps = Array.from({ length: 8 }, (_, i) => ({ index: i, text: 'Step ' + i, chat: ['1'], actionType: 'talk', npcNames: ['Duke Horacio'], items: [], teleports: [], done: false }));
const frame = (overrides = {}) => ({ imageBase64: image, mimeType: 'image/jpeg', questName: 'Rune Mysteries', currentIndex: 2, windowSteps: steps, force: true, ...overrides });
const observation = (overrides = {}) => ({
  screenType: 'dialogue', speaker: 'Duke Horacio', options: [], recommendedOptionIndex: null, recommendedOptionText: null,
  chatHighlights: [], journalObjective: null, detectedStepIndex: null, completedUpToIndex: null,
  confidence: 0.5, reason: 'Dialogue with Duke Horacio is open', questComplete: false, ...overrides,
});
const gemini = obs => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(obs) }] } }] });

const servers = [];
const dirs = [];
async function start(options = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-test-'));
  dirs.push(dir);
  const server = createServer({ dataDir: dir, distDir: path.join(dir, 'dist'), fetchImpl: vi.fn(() => { throw Error('unexpected upstream'); }), ...options });
  servers.push(server);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port;
  const post = (route, value, init = {}) => fetch(url + route, { method: 'POST', body: typeof value === 'string' ? value : JSON.stringify(value), ...init });
  const observe = async value => { const r = await post('/api/bridge/observe', value); return { status: r.status, body: await r.json() }; };
  return { url, post, observe };
}
function withVision(...responses) {
  const fetchImpl = vi.fn();
  for (const obs of responses) fetchImpl.mockImplementationOnce(async () => gemini(obs));
  return { fetchImpl, options: { bridgeFetchImpl: fetchImpl, bridgeApiKey: () => 'test-key' } };
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(servers.splice(0).map(server => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); })));
  await Promise.all(dirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

describe('vision bridge endpoints', () => {
  it('returns unavailable without an API key and never calls upstream', async () => {
    const fetchImpl = vi.fn();
    const { observe, url } = await start({ bridgeFetchImpl: fetchImpl, bridgeApiKey: () => '' });
    const { status, body } = await observe(frame());
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, mode: 'unavailable', action: 'noop', reason: 'GEMINI_API_KEY not configured' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await (await fetch(url + '/api/bridge/status')).json()).toMatchObject({ ok: true, available: false, totalCalls: 0 });
  });

  it('advances immediately on high confidence and counts telemetry', async () => {
    const { fetchImpl, options } = withVision(observation({ completedUpToIndex: 3, confidence: 0.88, reason: 'Chatbox: "You hand over the talisman"' }));
    const { observe, url } = await start(options);
    const { body } = await observe(frame());
    expect(body).toMatchObject({ ok: true, mode: 'vision', action: 'advance', advanceToIndex: 4, gate: 'high_confidence' });
    const [endpoint, init] = fetchImpl.mock.calls[0];
    expect(endpoint).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent');
    expect(init.headers['x-goog-api-key']).toBe('test-key');
    const sent = JSON.parse(init.body);
    expect(sent.generationConfig).toMatchObject({ temperature: 0.1, responseMimeType: 'application/json' });
    expect(sent.generationConfig.responseSchema.properties.screenType.enum).toContain('quest_journal');
    expect(sent.contents[0].parts[1].inlineData).toEqual({ mimeType: 'image/jpeg', data: image });
    expect(sent.contents[0].parts[0].text).toContain('Rune Mysteries');
    const status = await (await fetch(url + '/api/bridge/status')).json();
    expect(status).toMatchObject({ available: true, model: 'gemini-3.5-flash', totalCalls: 1, totalAdvances: 1, lastError: null });
    expect(status.lastObservation).toMatchObject({ action: 'advance', advanceToIndex: 4 });
    expect(status.recentLog).toHaveLength(1);
    expect(typeof status.avgLatencyMs).toBe('number');
  });

  it('holds a medium-confidence frame until a second agreeing frame, then resets consensus', async () => {
    const medium = observation({ completedUpToIndex: 2, confidence: 0.74 });
    const { observe } = await start(withVision(medium, medium, medium).options);
    const first = (await observe(frame())).body;
    expect(first).toMatchObject({ action: 'hold', gate: 'awaiting_consensus', proposedIndex: 3, consensus: { count: 1, needed: 2 } });
    expect((await observe(frame())).body).toMatchObject({ action: 'advance', advanceToIndex: 3, gate: 'consensus' });
    expect((await observe(frame())).body).toMatchObject({ action: 'hold', consensus: { count: 1 } });
  });

  it('applies strict thresholds', async () => {
    const { observe } = await start(withVision(observation({ completedUpToIndex: 2, confidence: 0.88 }), observation({ completedUpToIndex: 2, confidence: 0.74 })).options);
    expect((await observe(frame({ strictMode: true }))).body).toMatchObject({ action: 'hold', thresholds: { high: null, medium: 0.78, framesNeeded: 2 } });
    expect((await observe(frame({ strictMode: true }))).body).toMatchObject({ action: 'noop', gate: 'low_confidence' });
  });

  it('strict mode never advances on a single frame and advances on 2 agreeing frames >= 0.78', async () => {
    const lone = observation({ completedUpToIndex: 2, confidence: 0.92, reason: 'Chatbox: "You hand over the talisman"' });
    const agree = observation({ completedUpToIndex: 2, confidence: 0.80 });
    const { observe } = await start(withVision(lone, observation({ confidence: 0.2 }), agree, agree).options);
    expect((await observe(frame({ strict: true }))).body).toMatchObject({ action: 'hold', gate: 'awaiting_consensus', consensus: { count: 1, needed: 2 } });
    expect((await observe(frame({ strict: true }))).body).toMatchObject({ action: 'noop' });
    expect((await observe(frame({ strict: true }))).body).toMatchObject({ action: 'hold', gate: 'awaiting_consensus' });
    expect((await observe(frame({ strict: true }))).body).toMatchObject({ action: 'advance', advanceToIndex: 3, gate: 'consensus' });
  });

  it('rejects impossible indices against totalSteps and flags big journal jumps for host matching', async () => {
    const { observe } = await start(withVision(
      observation({ completedUpToIndex: 9, confidence: 0.95, journalObjective: 'Talk to Aubury' }),
      observation({ detectedStepIndex: 8, confidence: 0.95 }),
      observation({ completedUpToIndex: 7, confidence: 0.95 }),
      observation({ completedUpToIndex: 11, confidence: 0.95, journalObjective: 'Take the notes to Aubury' }),
    ).options);
    expect((await observe(frame({ totalSteps: 8 }))).body).toMatchObject({ action: 'noop', gate: 'impossible_index', proposedIndex: 10 });
    expect((await observe(frame({ totalSteps: 8 }))).body).toMatchObject({ action: 'noop', gate: 'impossible_index' });
    expect((await observe(frame({ totalSteps: 8, currentIndex: 4 }))).body).toMatchObject({ action: 'advance', advanceToIndex: 8, gate: 'high_confidence' });
    const sync = (await observe(frame())).body;
    expect(sync).toMatchObject({ action: 'advance', advanceToIndex: 12, gate: 'journal_sync', needsJournalMatch: true });
    expect((await observe(frame({ totalSteps: 1.5 }))).status).toBe(400);
    expect((await observe(frame({ totalSteps: 1 }))).status).toBe(400);
  });

  it('caps forward jumps unless a quest journal objective confirms them', async () => {
    const { observe } = await start(withVision(
      observation({ completedUpToIndex: 11, confidence: 0.95 }),
      observation({ completedUpToIndex: 11, confidence: 0.95, screenType: 'quest_journal', journalObjective: 'Take the research notes to Aubury' }),
    ).options);
    expect((await observe(frame())).body).toMatchObject({ action: 'noop', gate: 'jump_cap', proposedIndex: 12 });
    expect((await observe(frame())).body).toMatchObject({ action: 'advance', advanceToIndex: 12, gate: 'journal_sync' });
  });

  it('never moves backwards', async () => {
    const { observe } = await start(withVision(observation({ completedUpToIndex: 0, detectedStepIndex: 1, confidence: 0.99 })).options);
    expect((await observe(frame({ currentIndex: 4 }))).body).toMatchObject({ action: 'noop', gate: 'backward' });
  });

  it('passes the visible dialogue option through even when not advancing', async () => {
    const { observe } = await start(withVision(observation({
      screenType: 'options', confidence: 0.74, options: [{ index: 1, text: 'Nothing.' }, { index: 2, text: 'Ask about the talisman' }],
      recommendedOptionIndex: 2, recommendedOptionText: null,
    }), observation({ confidence: 0.95, options: [{ index: 1, text: 'Nothing.' }], recommendedOptionIndex: 3, recommendedOptionText: 'Invented' })).options);
    const { body } = await observe(frame());
    expect(body.action).toBe('noop');
    expect(body.visionOption).toEqual({ index: 2, text: 'Ask about the talisman', speaker: 'Duke Horacio' });
    expect((await observe(frame())).body.visionOption).toBeNull();
  });

  it('completes the quest only at high confidence', async () => {
    const { observe } = await start(withVision(observation({ questComplete: true, confidence: 0.85 }), observation({ questComplete: true, confidence: 0.93, screenType: 'quest_complete' })).options);
    expect((await observe(frame())).body.action).not.toBe('complete_quest');
    expect((await observe(frame())).body).toMatchObject({ action: 'complete_quest' });
  });

  it('reset clears pending consensus', async () => {
    const medium = observation({ completedUpToIndex: 2, confidence: 0.74 });
    const { observe, post, url } = await start(withVision(medium, medium, medium).options);
    expect((await observe(frame())).body.action).toBe('hold');
    expect((await (await fetch(url + '/api/bridge/status')).json()).pendingConsensus).toHaveLength(1);
    expect(await (await post('/api/bridge/reset', { questName: 'Rune Mysteries' })).json()).toEqual({ ok: true, cleared: 1 });
    expect((await observe(frame())).body.action).toBe('hold');
    expect(await (await post('/api/bridge/reset', '')).json()).toEqual({ ok: true, cleared: 1 });
    expect((await observe(frame())).body.action).toBe('hold');
  });

  it('answers busy while a call is in flight and throttles bursts', async () => {
    let release;
    const fetchImpl = vi.fn(() => new Promise(resolve => { release = () => resolve(gemini(observation())); }));
    const { observe } = await start({ bridgeFetchImpl: fetchImpl, bridgeApiKey: () => 'k' });
    const first = observe(frame());
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    expect((await observe(frame())).body).toEqual({ ok: true, mode: 'busy', action: 'noop', reason: 'vision call already in flight' });
    release();
    expect((await first).body).toMatchObject({ mode: 'vision', action: 'noop' });
    expect((await observe(frame({ force: false }))).body).toMatchObject({ mode: 'throttled', action: 'noop' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('degrades upstream HTTP, network and malformed responses to noop without a 500', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(Response.json({ candidates: [{ content: { parts: [{ text: 'not json' }] } }] }));
    const { observe, url } = await start({ bridgeFetchImpl: fetchImpl, bridgeApiKey: () => 'secret-test-key' });
    for (let i = 0; i < 3; i++) {
      const { status, body } = await observe(frame());
      expect(status).toBe(200);
      expect(body).toMatchObject({ ok: true, mode: 'error', action: 'noop' });
    }
    const status = await (await fetch(url + '/api/bridge/status')).json();
    expect(status.totalCalls).toBe(3);
    expect(status.lastError.message).toContain('vision upstream failed');
    expect(JSON.stringify(status)).not.toContain('secret-test-key');
  });

  it('reports visionAvailable in health from the configured key', async () => {
    const off = await start({ bridgeApiKey: () => undefined });
    expect(await (await fetch(off.url + '/api/health')).json()).toMatchObject({ ok: true, visionAvailable: false, version: '2.2.0', bridgeProtocol: 1, watchdogPackAvailable: true, wikiSyncAvailable: true, companion: true });
    const on = await start({ bridgeApiKey: () => 'k' });
    expect(await (await fetch(on.url + '/api/health')).json()).toMatchObject({ ok: true, visionAvailable: true });
    vi.stubEnv('GEMINI_API_KEY', 'env-key');
    const env = await start();
    expect(await (await fetch(env.url + '/api/health')).json()).toMatchObject({ visionAvailable: true });
  });

  it('validates observations and enforces body and image caps', async () => {
    const { observe, post } = await start(withVision().options);
    expect((await observe(frame({ currentIndex: -1 }))).status).toBe(400);
    expect((await observe(frame({ imageBase64: '***' }))).status).toBe(400);
    expect((await observe(frame({ imageBase64: '' }))).status).toBe(400);
    expect((await observe(frame({ imageBase64: 'A'.repeat(2.9 * 1024 * 1024) }))).status).toBe(413);
    expect((await post('/api/bridge/observe', { pad: 'a'.repeat(3 * 1024 * 1024) })).status).toBe(413);
  });

  it('keeps the loopback host and origin guard on bridge routes', async () => {
    const { url, post } = await start(withVision().options);
    expect((await fetch(url + '/api/bridge/status', { headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    for (const origin of ['null', 'http://127.0.0.1', 'https://127.0.0.1:4190']) {
      expect((await fetch(url + '/api/bridge/frame', { headers: { Origin: origin } })).status).toBe(403);
      expect((await post('/api/bridge/observe', frame(), { headers: { Origin: origin } })).status).toBe(403);
      expect((await post('/api/bridge/reset', {}, { headers: { Origin: origin } })).status).toBe(403);
      expect((await fetch(url + '/api/bridge/status', { method: 'OPTIONS', headers: { Origin: origin } })).status).toBe(403);
    }
    const ok = await fetch(url + '/api/bridge/status', { headers: { Origin: url } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('access-control-allow-origin')).toBe(url);
    expect((await fetch(url + '/api/health', { headers: { Origin: 'null' } })).status).toBe(200);
    const { request } = await import('node:http');
    const status = await new Promise((resolve, reject) => {
      request(url + '/api/bridge/status', { headers: { Host: 'evil.example' } }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject).end();
    });
    expect(status).toBe(403);
  });

  it('serves frames from the capture function and degrades capture failures', async () => {
    const good = await start({ bridgeCaptureFn: async () => ({ ok: true, width: 960, height: 540, dpiScale: 1.5, mimeType: 'image/jpeg', imageBase64: image }) });
    expect(await (await fetch(good.url + '/api/bridge/frame')).json()).toEqual({ ok: true, width: 960, height: 540, dpiScale: 1.5, mimeType: 'image/jpeg', imageBase64: image });
    const bad = await start({ bridgeCaptureFn: async () => { throw Error('RuneScape window not found'); } });
    expect(await (await fetch(bad.url + '/api/bridge/frame')).json()).toEqual({ ok: false, error: 'RuneScape window not found' });
  });
});

describe('vision bridge service', () => {
  it('times out a hung capture function', async () => {
    const bridge = createVisionBridgeService({ apiKey: '', captureFn: () => new Promise(() => {}), captureTimeoutMs: 30 });
    expect(await bridge.captureFrame()).toEqual({ ok: false, error: 'capture timed out' });
  });

  it('captures a frame for observe when asked and uses the configured model', async () => {
    const fetchImpl = vi.fn(async () => gemini(observation({ completedUpToIndex: 2, confidence: 0.9 })));
    const captureFn = vi.fn(async () => ({ ok: true, mimeType: 'image/jpeg', imageBase64: image }));
    const bridge = createVisionBridgeService({ fetchImpl, apiKey: 'k', model: 'gemini-test', captureFn });
    const result = await bridge.observe(frame({ imageBase64: undefined, capture: true }));
    expect(result).toMatchObject({ action: 'advance', advanceToIndex: 3, model: 'gemini-test' });
    expect(captureFn).toHaveBeenCalledOnce();
    expect(fetchImpl.mock.calls[0][0]).toContain('/models/gemini-test:generateContent');
  });

  it('expires stale consensus and requires a concrete reason for high-confidence detected steps', async () => {
    let clock = 0;
    const responses = [
      observation({ completedUpToIndex: 2, confidence: 0.7 }),
      observation({ completedUpToIndex: 2, confidence: 0.7 }),
      observation({ detectedStepIndex: 4, confidence: 0.99, reason: '' }),
    ];
    const bridge = createVisionBridgeService({ fetchImpl: vi.fn(async () => gemini(responses.shift())), apiKey: 'k', now: () => clock });
    expect((await bridge.observe(frame())).action).toBe('hold');
    clock += 60000;
    expect((await bridge.observe(frame())).action).toBe('hold');
    expect((await bridge.observe(frame())).action).toBe('noop');
  });

  it('strips prototype keys, truncates the step window and sanitizes signals', () => {
    const input = validateObservePayload(JSON.parse(JSON.stringify(frame({ windowSteps: [...steps, ...steps], alt1Signals: { dialogue: 'Duke', nested: { a: 1 } } }))));
    expect(input.windowSteps).toHaveLength(8);
    expect(input.alt1Signals).toEqual({ dialogue: 'Duke' });
    const prompt = buildVisionPrompt(input);
    expect(prompt).toMatch(/Activity Tracker[\s\S]*dialogue box[\s\S]*Chatbox[\s\S]*gameplay state/);
    expect(prompt).toContain('NEVER guess');
  });
});
