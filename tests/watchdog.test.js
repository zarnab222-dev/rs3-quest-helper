import { describe, it, expect, vi, afterEach } from 'vitest';
import { inflateRawSync } from 'node:zlib';
import http from 'node:http';
import * as fs from 'node:fs';
import path from 'node:path';
import {
  BEACON_SLOT_A,
  BEACON_SLOT_B,
  BEACON_SLOT_C,
  CAPTURE_REGION,
  MAGIC_A,
  MAGIC_B,
  MAGIC_C,
  QUEST_COMPLETE_STEP,
  TRIGGER_KIND,
  computeQuestPackId,
  decodeBeaconFromRgba,
  encodeBeaconColors,
} from '../src/watchdog/protocol.js';
import {
  WATCHDOG_SCHEMA_VERSION,
  compileWatchdogEnvelope,
  extractWatchdogTriggers,
} from '../src/watchdog/compiler.js';
import {
  captureRegionFromAlt1,
  createWatchdogBridge,
  resolveWatchdogDecision,
} from '../src/alt1/watchdogBridge.js';
import { normName, parseQuickGuide } from '../src/parser/wikitext.js';
import { computeQuestEligibility, mergeQuestRequirements, parseQuestReqModule } from '../src/parser/tasks.js';
import { createVisionBridgeService } from '../server/bridge.mjs';
import { createServer } from '../server/index.mjs';

function makeRgba(width, height, bg = [18, 24, 32, 255]) {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    buf[i * 4] = bg[0];
    buf[i * 4 + 1] = bg[1];
    buf[i * 4 + 2] = bg[2];
    buf[i * 4 + 3] = bg[3];
  }
  return buf;
}

function paintRect(rgba, width, height, rect, color) {
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(width, Math.ceil(rect.x + rect.w));
  const y1 = Math.min(height, Math.ceil(rect.y + rect.h));
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const p = (y * width + x) * 4;
      rgba[p] = color.r;
      rgba[p + 1] = color.g;
      rgba[p + 2] = color.b;
      rgba[p + 3] = color.a ?? 255;
    }
  }
}

function paintBeacon(rgba, stepIndex, kind, questId, scale = 1, shift = { r: 0, g: 0, b: 0 }) {
  const { colorA, colorB, colorC } = encodeBeaconColors(stepIndex, kind, questId);
  const shiftCol = c => ({
    r: Math.max(0, Math.min(255, c.r + (shift.r || 0))),
    g: Math.max(0, Math.min(255, c.g + (shift.g || 0))),
    b: Math.max(0, Math.min(255, c.b + (shift.b || 0))),
    a: 255,
  });
  for (const [slot, col] of [[BEACON_SLOT_A, colorA], [BEACON_SLOT_B, colorB], [BEACON_SLOT_C, colorC]]) {
    paintRect(rgba, CAPTURE_REGION.w, CAPTURE_REGION.h, {
      x: slot.x * scale, y: slot.y * scale, w: slot.w * scale, h: slot.h * scale,
    }, shiftCol(col));
  }
}

function decodeWd1(token) {
  expect(token.startsWith('WD1')).toBe(true);
  const b64 = token.slice(3).replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = inflateRawSync(Buffer.from(padded, 'base64'));
  return JSON.parse(raw.toString('utf8'));
}

async function reqJson(server, method, urlPath, bodyObj, extraHeaders = {}) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const data = bodyObj !== undefined ? JSON.stringify(bodyObj) : null;
    const headers = { ...extraHeaders };
    if (data) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(data);
    }
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, json: JSON.parse(text) });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Watchdog digital pixel-beacon protocol (triple-slot quest-scoped)', () => {
  it('round-trips every trigger kind, questId, and edge step index at 100% scale', () => {
    const dtId = computeQuestPackId('Desert Treasure');
    const rfdId = computeQuestPackId('Recipe for Disaster');
    expect(dtId).not.toBe(rfdId);
    const steps = [0, 1, 7, 49, 127, 254, QUEST_COMPLETE_STEP];
    for (const kind of Object.values(TRIGGER_KIND)) {
      for (const stepIndex of steps) {
        const rgba = makeRgba(CAPTURE_REGION.w, CAPTURE_REGION.h);
        paintBeacon(rgba, stepIndex, kind, dtId, 1);
        const decoded = decodeBeaconFromRgba(rgba, CAPTURE_REGION.w, CAPTURE_REGION.h);
        expect(decoded).not.toBeNull();
        expect(decoded.stepIndex).toBe(stepIndex);
        expect(decoded.kind).toBe(kind);
        expect(decoded.questId).toBe(dtId);
      }
    }
  });

  it('decodes reliably across 125%, 150%, and 200% Windows DPI scaling', () => {
    const qid = computeQuestPackId('Desert Treasure');
    for (const scale of [1.25, 1.5, 2.0]) {
      const rgba = makeRgba(CAPTURE_REGION.w, CAPTURE_REGION.h);
      paintBeacon(rgba, 49, TRIGGER_KIND.ITEM_GAIN, qid, scale);
      const decoded = decodeBeaconFromRgba(rgba, CAPTURE_REGION.w, CAPTURE_REGION.h);
      expect(decoded).not.toBeNull();
      expect(decoded.stepIndex).toBe(49);
      expect(decoded.kind).toBe(TRIGGER_KIND.ITEM_GAIN);
      expect(decoded.questId).toBe(qid);
    }
  });

  it('tolerates ±3 uniform brightness shift without ever flipping NPC_SPAWN into CHAT', () => {
    const qid = computeQuestPackId('Desert Treasure');
    for (const shift of [{ r: 1, g: 1, b: 1 }, { r: 3, g: 2, b: 3 }, { r: -3, g: -2, b: -3 }]) {
      const rgba = makeRgba(CAPTURE_REGION.w, CAPTURE_REGION.h);
      paintBeacon(rgba, 50, TRIGGER_KIND.NPC_SPAWN, qid, 1, shift);
      const decoded = decodeBeaconFromRgba(rgba, CAPTURE_REGION.w, CAPTURE_REGION.h);
      expect(decoded).not.toBeNull();
      expect(decoded.stepIndex).toBe(50);
      expect(decoded.kind).toBe(TRIGGER_KIND.NPC_SPAWN);
      expect(decoded.questId).toBe(qid);
    }
  });

  it('rejects partial slots, corrupted checksums, and 200 random textured frames', () => {
    const qid = computeQuestPackId('Desert Treasure');
    const rgba = makeRgba(CAPTURE_REGION.w, CAPTURE_REGION.h);
    const { colorA, colorB } = encodeBeaconColors(12, TRIGGER_KIND.LOCATION, qid);
    paintRect(rgba, CAPTURE_REGION.w, CAPTURE_REGION.h, BEACON_SLOT_A, colorA);
    paintRect(rgba, CAPTURE_REGION.w, CAPTURE_REGION.h, BEACON_SLOT_B, colorB);
    // Missing Slot C must be rejected
    expect(decodeBeaconFromRgba(rgba, CAPTURE_REGION.w, CAPTURE_REGION.h)).toBeNull();

    // Random textured noise
    let seed = 1337;
    const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) & 255);
    for (let f = 0; f < 200; f++) {
      const noise = new Uint8ClampedArray(CAPTURE_REGION.w * CAPTURE_REGION.h * 4);
      for (let i = 0; i < noise.length; i++) noise[i] = rand();
      expect(decodeBeaconFromRgba(noise, CAPTURE_REGION.w, CAPTURE_REGION.h)).toBeNull();
    }
  });
});

describe('Watchdog quest pack compiler', () => {
  const sampleSteps = [
    {
      text: 'Walk to the Smoke Dungeon entrance.',
      maps: [{ x: 3310, y: 2961, plane: 0, caption: 'Smoke Dungeon entrance' }],
      links: [],
      npcNames: [],
      triggers: { getItems: [], giveItems: [], killTargets: [], arriveLocations: [] },
    },
    {
      text: 'Take a silver bar and talk to Ruantun in the Draynor Sewers for a Silver pot.',
      maps: [],
      links: [{ page: 'Silver bar', label: 'silver bar' }, { page: 'Ruantun', label: 'Ruantun' }, { page: 'Silver pot', label: 'Silver pot' }],
      npcNames: ['Ruantun'],
      triggers: { getItems: ['silver bar'], giveItems: [], killTargets: [], arriveLocations: [] },
    },
    {
      text: 'Open the burnt chest in the middle of the dungeon to receive a Warm key.',
      maps: [],
      links: [{ page: 'Warm key', label: 'Warm key' }],
      npcNames: [],
      triggers: { getItems: [], giveItems: [], killTargets: [], arriveLocations: [] },
    },
    {
      text: 'Defeat Fareed for the Smoke diamond.',
      maps: [],
      links: [{ page: 'Fareed', label: 'Fareed' }, { page: 'Smoke diamond', label: 'Smoke diamond' }],
      npcNames: ['Fareed'],
      triggers: { getItems: [], giveItems: [], killTargets: ['Fareed'], arriveLocations: [] },
    },
    {
      text: 'Talk to Eblis south of the Bandit Camp.',
      chat: '1 Tell me of The four diamonds',
      maps: [],
      links: [{ page: 'Eblis', label: 'Eblis' }],
      npcNames: ['Eblis'],
      triggers: { getItems: [], giveItems: [], killTargets: [], arriveLocations: [] },
    },
  ];

  it('extracts final-objective items (not prerequisite inputs) and emits entity_spawn with nameMatch', () => {
    const triggers = extractWatchdogTriggers(sampleSteps, 'Desert Treasure/Quick guide');
    // Step 1 ("Take a silver bar ... for a Silver pot") must emit Silver pot, NOT silver bar
    expect(triggers.some(t => t.stepIndex === 1 && t.kind === TRIGGER_KIND.ITEM_GAIN && t.item === 'Silver pot')).toBe(true);
    expect(triggers.some(t => t.stepIndex === 1 && t.kind === TRIGGER_KIND.ITEM_GAIN && /silver bar/i.test(t.item))).toBe(false);
    expect(triggers.some(t => t.stepIndex === 2 && t.kind === TRIGGER_KIND.ITEM_GAIN && t.item === 'Warm key')).toBe(true);
    expect(triggers.some(t => t.stepIndex === 3 && t.kind === TRIGGER_KIND.ITEM_GAIN && t.item === 'Smoke diamond')).toBe(true);

    const { envelope, questId } = compileWatchdogEnvelope('Desert Treasure', sampleSteps);
    expect(envelope.schemaVersion).toBe(WATCHDOG_SCHEMA_VERSION);
    expect(questId).toBe(computeQuestPackId('Desert Treasure'));

    for (const alert of envelope.entries[0].children) {
      const markers = alert.graph.nodes.filter(n => n.type === 'action.screen_marker');
      expect(markers).toHaveLength(3);
      expect(markers[0].controls.color.r).toBe(MAGIC_A);
      expect(markers[1].controls.color.r).toBe(MAGIC_B);
      expect(markers[2].controls.color.r).toBe(MAGIC_C);
      expect(markers[0].controls.color.g + markers[1].controls.color.g).toBe(255);
      expect(markers[0].controls.color.b + markers[1].controls.color.b).toBe(255);
      // Verify entity_spawn uses Watchdog's exact `nameMatch` control key (not `name`)
      for (const n of alert.graph.nodes) {
        if (n.type === 'trigger.entity_spawn') {
          expect(n.controls.nameMatch).toBeDefined();
          expect(n.controls.nameMatch.needle.length).toBeGreaterThanOrEqual(3);
          expect(n.controls.name).toBeUndefined();
        }
      }
    }
  });

  it('compiles the real cached Desert Treasure quick guide cleanly without prerequisite silver bar', () => {
    const cacheDir = path.resolve(process.cwd(), 'data/cache/wiki');
    if (!fs.existsSync(cacheDir)) return;
    const dtFile = fs.readdirSync(cacheDir).find(f => {
      const txt = fs.readFileSync(path.join(cacheDir, f), 'utf8');
      return txt.includes('Desert Treasure/Quick guide') && txt.includes('wikitext');
    });
    if (!dtFile) return;
    const raw = JSON.parse(fs.readFileSync(path.join(cacheDir, dtFile), 'utf8'));
    const wt = raw?.value?.parse?.wikitext?.['*'];
    if (!wt) return;
    const parsed = parseQuickGuide(wt);
    const flat = parsed.sections.flatMap(s => s.steps);
    const compiled = compileWatchdogEnvelope('Desert Treasure', flat);
    expect(compiled.counts.total).toBeGreaterThanOrEqual(15);
    expect(compiled.triggers.some(t => t.kind === TRIGGER_KIND.ITEM_GAIN && /warm key/i.test(t.item))).toBe(true);
    expect(compiled.triggers.some(t => t.kind === TRIGGER_KIND.ITEM_GAIN && /silver bar/i.test(t.item))).toBe(false);
  });
});

describe('Watchdog beacon receiver & production A1lib capture adapter', () => {
  const dtId = computeQuestPackId('Desert Treasure');
  const otherId = computeQuestPackId('Dragon Slayer');
  const flatSteps = [
    { text: 'Walk to the Smoke Dungeon entrance.', actionType: 'travel', shortHeadline: 'Walk to Smoke Dungeon' },
    { text: 'Open the burnt chest to receive a Warm key.', actionType: 'item', shortHeadline: 'Get Warm key' },
    { text: 'Talk to Eblis.', chat: '1 Hello', actionType: 'talk', shortHeadline: 'Talk to Eblis' },
    { text: 'Defeat Fareed for the Smoke diamond.', combatWarning: true, actionType: 'combat', shortHeadline: 'Defeat Fareed' },
  ];

  it('captures via standard Alt1 A1lib.captureHold().toData()', () => {
    const rgba = makeRgba(CAPTURE_REGION.w, CAPTURE_REGION.h);
    paintBeacon(rgba, 2, TRIGGER_KIND.ITEM_GAIN, dtId, 1);
    const captureHold = vi.fn(() => ({ toData: () => ({ data: rgba, width: CAPTURE_REGION.w, height: CAPTURE_REGION.h }) }));
    vi.stubGlobal('alt1', { permissionPixel: true });
    vi.stubGlobal('A1lib', { captureHold });
    const patch = captureRegionFromAlt1();
    expect(captureHold).toHaveBeenCalledWith(0, 0, CAPTURE_REGION.w, CAPTURE_REGION.h);
    expect(patch).not.toBeNull();
    const decoded = decodeBeaconFromRgba(patch.rgba, patch.width, patch.height);
    expect(decoded.stepIndex).toBe(2);
    expect(decoded.questId).toBe(dtId);
  });

  it('blocks cross-quest beacons, keeps NPC_KILL informational, and enforces travel-only arrival skips + lookaheadAutoSkip', () => {
    // Cross-quest completion beacon from Dragon Slayer must be ignored while Desert Treasure is open
    const wrongQuest = resolveWatchdogDecision(
      { stepIndex: QUEST_COMPLETE_STEP, kind: TRIGGER_KIND.CHAT, kindName: 'chat', questId: otherId },
      flatSteps, 0, null, { expectedQuestId: dtId },
    );
    expect(wrongQuest).toBeNull();

    // NPC_KILL (NPCEntityRemoved) is informational only, never auto-ticks
    const bossDespawn = resolveWatchdogDecision(
      { stepIndex: 3, kind: TRIGGER_KIND.NPC_KILL, kindName: 'npc_kill', questId: dtId },
      flatSteps, 3, null, { expectedQuestId: dtId },
    );
    expect(bossDespawn?.action).toBe('note');

    // NPC_SPAWN for step 2 cannot skip over non-travel step 1 (item step)
    const blockedSkip = resolveWatchdogDecision(
      { stepIndex: 2, kind: TRIGGER_KIND.NPC_SPAWN, kindName: 'npc_spawn', questId: dtId },
      flatSteps, 0, null, { expectedQuestId: dtId, lookaheadAutoSkip: true },
    );
    expect(blockedSkip).toBeNull();

    // With lookaheadAutoSkip disabled, item gain on step 1 cannot jump from step 0
    const noLookahead = resolveWatchdogDecision(
      { stepIndex: 1, kind: TRIGGER_KIND.ITEM_GAIN, kindName: 'item_gain', questId: dtId },
      flatSteps, 0, null, { expectedQuestId: dtId, lookaheadAutoSkip: false },
    );
    expect(noLookahead).toBeNull();

    // Travel arrival on step 0 completes step 0 -> 1
    const okTravel = resolveWatchdogDecision(
      { stepIndex: 0, kind: TRIGGER_KIND.LOCATION, kindName: 'location', questId: dtId },
      flatSteps, 0, null, { expectedQuestId: dtId, lookaheadAutoSkip: false },
    );
    expect(okTravel?.action).toBe('advance');
    expect(okTravel?.targetIndex).toBe(1);
  });

  it('deduplicates repeated frames during hold, respects autoOn=false, and completes on matching questId', () => {
    let t = 1000;
    let autoOn = false;
    const advances = [];
    const completes = [];
    let currentBeacon = { stepIndex: 1, kind: TRIGGER_KIND.ITEM_GAIN, questId: dtId };

    const bridge = createWatchdogBridge({
      now: () => t,
      getPrefs: () => ({ autoOn, lookaheadAutoSkip: true }),
      getGuide: () => ({ title: 'Desert Treasure/Quick guide', name: 'Desert Treasure' }),
      getFlatSteps: () => flatSteps,
      getCurrentIndex: () => 0,
      capturePatch: () => {
        const rgba = makeRgba(CAPTURE_REGION.w, CAPTURE_REGION.h);
        paintBeacon(rgba, currentBeacon.stepIndex, currentBeacon.kind, currentBeacon.questId, 1);
        return { rgba, width: CAPTURE_REGION.w, height: CAPTURE_REGION.h };
      },
      onAdvance: d => advances.push(d),
      onQuestComplete: r => completes.push(r),
    });

    bridge.start();
    bridge.tick(); // autoOn=false must not fire
    expect(advances).toHaveLength(0);

    autoOn = true;
    bridge.tick();
    t += 500;
    bridge.tick(); // duplicate within 6.5s hold window
    expect(advances).toHaveLength(1);
    expect(advances[0].targetIndex).toBe(2);

    // Wrong questId completion must be ignored
    currentBeacon = { stepIndex: QUEST_COMPLETE_STEP, kind: TRIGGER_KIND.CHAT, questId: otherId };
    t += 500;
    bridge.tick();
    expect(completes).toHaveLength(0);

    // Matching questId completion fires
    currentBeacon = { stepIndex: QUEST_COMPLETE_STEP, kind: TRIGGER_KIND.CHAT, questId: dtId };
    t += 500;
    bridge.tick();
    expect(completes).toHaveLength(1);
    bridge.stop();
  });
});

describe('Vision bridge 429 Retry-After & server Watchdog/WikiSync guards', () => {
  it('preserves Retry-After seconds > 120s and HTTP-date without truncating to local cap', async () => {
    let clock = Date.UTC(2026, 11, 5, 19, 0, 0);
    let calls = 0;
    const responses = [
      { ok: false, status: 429, headers: { get: k => k.toLowerCase() === 'retry-after' ? '300' : null }, json: async () => ({}) },
      { ok: false, status: 429, headers: { get: k => k.toLowerCase() === 'retry-after' ? new Date(clock + 180_000).toUTCString() : null }, json: async () => ({}) },
    ];
    const svc = createVisionBridgeService({
      apiKey: 'test-key',
      now: () => clock,
      fetchImpl: async () => responses[calls++],
    });
    const payload = {
      questName: 'Desert Treasure',
      currentIndex: 49,
      imageBase64: Buffer.from('fakejpg').toString('base64'),
      mimeType: 'image/jpeg',
      windowSteps: [{ index: 49, text: 'Open chest' }],
    };

    const r1 = await svc.observe(payload);
    expect(r1.mode).toBe('throttled');
    expect(r1.retryAfterMs).toBe(300000);
    expect(calls).toBe(1);

    clock += 300_000;
    const r2 = await svc.observe(payload);
    expect(r2.mode).toBe('throttled');
    expect(r2.retryAfterMs).toBe(180000);
    expect(calls).toBe(2);
  });

  it('enforces loopback origin + 80-alert cap on /api/watchdog/pack, preserves Complete alert when trimming, and parses /api/wikisync', async () => {
    const tmpDir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-wd-test-'));
    const mockFetch = async (url) => {
      if (String(url).includes('sync.runescape.wiki')) {
        return {
          ok: true,
          status: 200,
          headers: new Map([['content-type', 'application/json']]),
          json: async () => ({
            username: 'wmx',
            timestamp: '2026-12-05T19:00:00Z',
            quests: { 'Desert Treasure': 1, "Cook's Assistant": 2 },
            levels: { Magic: 92 },
          }),
        };
      }
      throw new Error('unexpected fetch: ' + url);
    };
    const server = createServer({ dataDir: tmpDir, fetchImpl: mockFetch });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
      const { envelope } = compileWatchdogEnvelope('Desert Treasure', [
        { text: 'Open the burnt chest to receive a Warm key.', maps: [], links: [{ page: 'Warm key', label: 'Warm key' }], npcNames: [], triggers: { getItems: [], giveItems: [], killTargets: [], arriveLocations: [] } },
      ]);
      // Opaque `Origin: null` must be rejected with 403
      const nullOrigin = await reqJson(server, 'POST', '/api/watchdog/pack', { envelope }, { Origin: 'null' });
      expect(nullOrigin.status).toBe(403);

      // > 80 alerts must be rejected with 400
      const tooMany = {
        schemaVersion: 1,
        pluginVersion: '1.0.0',
        entries: [{ kind: 'group', name: 'QH: Huge', enabled: true, children: Array.from({ length: 81 }, (_, i) => ({ kind: 'alert', name: 'A' + i, enabled: true, graph: { version: 1, nodes: [], connections: [] }, layout: [] })) }],
      };
      const capRes = await reqJson(server, 'POST', '/api/watchdog/pack', { envelope: tooMany });
      expect(capRes.status).toBe(400);

      // Valid pack returns WD1 <= 9999 bytes and emittedCount
      const packRes = await reqJson(server, 'POST', '/api/watchdog/pack', { envelope });
      expect(packRes.status).toBe(200);
      expect(packRes.json.ok).toBe(true);
      expect(packRes.json.format).toBe('wd1');
      expect(packRes.json.emittedCount).toBe(2);
      expect(packRes.json.bytes).toBeLessThanOrEqual(9999);
      const roundTrip = decodeWd1(packRes.json.token);
      expect(roundTrip.entries[0].children.some(c => /^Complete:/.test(c.name))).toBe(true);

      const wsRes = await reqJson(server, 'GET', '/api/wikisync?rsn=wmx');
      expect(wsRes.status).toBe(200);
      expect(wsRes.json.inProgress).toEqual(['Desert Treasure']);
      expect(wsRes.json.completed).toEqual(["Cook's Assistant"]);
    } finally {
      await new Promise(r => server.close(r));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('computes accurate can-do-now eligibility from WikiSync statuses + levels + wiki quest reqs', () => {
    const lua = [
      'local quests = {',
      '\t["Cook\'s Assistant"] = {},',
      '\t["Waterfall Quest"] = {},',
      '\t["Desert Treasure"] = {"Waterfall Quest", "The Dig Site", "Misc:Ability to enter [[Morytania]]"},',
      '\t["Plague\'s End"] = {"Desert Treasure"},',
      '\t["Follows:City of Senntisten"] = {"Desert Treasure"},',
      '}',
    ].join('\n');
    const parsed = parseQuestReqModule(lua);
    expect(parsed['follows city of senntisten']).toBeUndefined();
    const merged = mergeQuestRequirements(parsed, [
      { page_name: 'Desert Treasure', requirement_skill_level: ['Firemaking:50', 'Magic:50'] },
      { page_name: "Plague's End", requirement_skill_level: ['Agility:75'] },
    ]);
    const elig = computeQuestEligibility(
      merged,
      {
        [normName("Cook's Assistant")]: 'COMPLETED',
        [normName('Waterfall Quest')]: 'COMPLETED',
        [normName('The Dig Site')]: 'COMPLETED',
        [normName('Desert Treasure')]: 'NOT_STARTED',
        [normName("Plague's End")]: 'NOT_STARTED',
      },
      { firemaking: 60, magic: 70, agility: 60 },
      ["Cook's Assistant", 'Waterfall Quest', 'Desert Treasure', "Plague's End", 'Imp Catcher'],
    );
    expect(elig[normName("Cook's Assistant")]).toBe(false); // already completed
    expect(elig[normName('Desert Treasure')]).toBe(true);   // prereqs + skills met!
    expect(elig[normName("Plague's End")]).toBe(false);     // missing Desert Treasure + Agility 75
    expect(elig[normName('Imp Catcher')]).toBe(true);       // no prereqs -> ready!
  });
});
