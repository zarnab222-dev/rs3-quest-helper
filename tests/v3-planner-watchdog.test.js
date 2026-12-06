import { describe, it, expect } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import * as fs from 'node:fs';
import path from 'node:path';
import { MAGIC_A, MAGIC_B, MAGIC_C, QUEST_COMPLETE_STEP, TRIGGER_KIND } from '../src/watchdog/protocol.js';
import {
  HUD_CYAN,
  compileWatchdogEnvelope,
  extractWatchdogTriggers,
  resolveStepCoords,
} from '../src/watchdog/compiler.js';
import { buildPrerequisiteChain, computeUnlockImpact, recommendNextQuests } from '../src/quest/planner.js';
import { renderOverlayCard } from '../src/alt1/overlay.js';
import { normName, parseQuickGuide } from '../src/parser/wikitext.js';

// Exact pin sets from Watchdog 6397965 src/nodes/{actions,triggers}/*.lua.
const PINS = {
  'action.screen_marker': { in: ['show'] },
  'action.toast': { in: ['show', 'dismiss'] },
  'action.object_marker': { in: ['show', 'dismiss'] },
  'action.shortest_path': { in: ['setpath', 'clearpath'] },
  'trigger.location': { out: ['Enter', 'Leave'] },
  'trigger.game_message': { out: ['out'] },
  'trigger.entity_spawn': { out: ['Spawned', 'Despawned'] },
  'trigger.server_logic': { out: ['out'] },
  'std.doonce': { in: ['in', 'reset'], out: ['out'] },
  'std.branch': { out: ['true', 'false'] },
};

function wd1Bytes(envelope) {
  const b64 = deflateRawSync(Buffer.from(JSON.stringify(envelope), 'utf8'), { level: 9 }).toString('base64');
  return ('WD1' + b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')).length;
}

function assertValidGraph(alert) {
  const { graph, layout } = alert;
  expect(graph.version).toBe(1);
  const byId = new Map(graph.nodes.map(n => [n.id, n]));
  expect(byId.size).toBe(graph.nodes.length);
  expect(new Set(layout.map(l => l.id))).toEqual(new Set(byId.keys()));
  for (const c of graph.connections) {
    const from = byId.get(c.fromNode), to = byId.get(c.toNode);
    expect(from && to).toBeTruthy();
    if (PINS[to.type]?.in) expect(PINS[to.type].in).toContain(c.toPin);
    if (PINS[from.type]?.out) expect(PINS[from.type].out).toContain(c.fromPin);
  }
}

const step = (text, extra = {}) => ({ text, maps: [], links: [], npcNames: [], triggers: { getItems: [], giveItems: [], killTargets: [], arriveLocations: [] }, ...extra });

describe('v3 Watchdog compiler: resolved coords, toasts, shortest path', () => {
  const steps = [
    step('Talk to Eblis south of the Bandit Camp.', { npcNames: ['Eblis'], links: [{ page: 'Eblis', label: 'Eblis' }], shortHeadline: 'Talk to Eblis', chat: '1 Hello' }),
    step('Open the burnt chest in the middle of the dungeon to receive a Warm key.', { links: [{ page: 'Warm key', label: 'Warm key' }], shortHeadline: 'Get Warm key' }),
    step('Talk to Ruantun in the Draynor Sewers.', { npcNames: ['Ruantun'], shortHeadline: 'Talk to Ruantun' }),
    step('Walk to the Smoke Dungeon entrance.', { maps: [{ x: 3310, y: 2961, plane: 0, caption: 'Smoke Dungeon' }], shortHeadline: 'Walk to Smoke Dungeon' }),
  ];
  const resolvedCoords = { EBLIS: [{ x: 3184, y: 2963, plane: 0 }], 'ruantun': [{ x: 3113, y: 9690, plane: 0 }] };

  it('synthesizes LOCATION triggers from case-insensitive resolvedCoords only where no {{Map}} exists', () => {
    const coords = resolveStepCoords(steps, resolvedCoords);
    expect(coords[0]).toMatchObject({ source: 'resolved', coord: { x: 3184, z: 2963, level: 0 } });
    expect(coords[1]).toBeNull();
    expect(coords[3]).toMatchObject({ source: 'map', coord: { x: 3310, z: 2961, level: 0 } });

    const triggers = extractWatchdogTriggers(steps, 'Desert Treasure', { resolvedCoords });
    const locs = triggers.filter(t => t.kind === TRIGGER_KIND.LOCATION);
    expect(locs.map(t => t.stepIndex)).toEqual([0, 2, 3]);
    expect(locs.find(t => t.stepIndex === 0)).toMatchObject({ radius: 12, coord: { x: 3184, z: 2963, level: 0 }, resolved: true });
    expect(locs.find(t => t.stepIndex === 3).radius).toBe(10);
    expect(extractWatchdogTriggers(steps, 'Desert Treasure').filter(t => t.kind === TRIGGER_KIND.LOCATION)).toHaveLength(1);
  });

  it('defaults includeShortestPath OFF for live Watchdog 6397965, emits factual toasts, and wires shortest_path when opted in', () => {
    const def = compileWatchdogEnvelope('Desert Treasure', steps, { resolvedCoords });
    expect(def.counts.shortestPath).toBe(0);
    for (const a of def.envelope.entries[0].children) {
      expect(a.graph.nodes.some(n => n.type === 'action.shortest_path')).toBe(false);
    }

    const { envelope, triggers, counts } = compileWatchdogEnvelope('Desert Treasure', steps, { resolvedCoords, includeShortestPath: true });
    const alerts = envelope.entries[0].children;
    for (const alert of alerts) {
      assertValidGraph(alert);
      const markers = alert.graph.nodes.filter(n => n.type === 'action.screen_marker');
      expect(markers.map(m => m.controls.color.r)).toEqual([MAGIC_A, MAGIC_B, MAGIC_C]);
      const toast = alert.graph.nodes.find(n => n.type === 'action.toast');
      expect(toast.controls).toMatchObject({ color: HUD_CYAN, hold: 3.5, sticky: false });
      const exec = alert.graph.connections.find(c => c.toNode === markers[0].id);
      expect(alert.graph.connections).toContainEqual({ fromNode: exec.fromNode, fromPin: exec.fromPin, toNode: toast.id, toPin: 'show' });
    }

    // Warm key (step 1) completes -> path to Ruantun's resolved coord (step 2) when opted in.
    const warm = triggers.find(t => t.kind === TRIGGER_KIND.ITEM_GAIN && t.item === 'Warm key');
    const warmAlert = alerts.find(a => a.name === warm.name);
    const pathNode = warmAlert.graph.nodes.find(n => n.type === 'action.shortest_path');
    expect(pathNode.controls).toEqual({ useCurrentLocation: true, end: { x: 3113, z: 9690, level: 0 }, color: HUD_CYAN });
    const conn = warmAlert.graph.connections.find(c => c.toNode === pathNode.id);
    expect(conn).toMatchObject({ fromPin: 'true', toPin: 'setpath' });
    // Toast describes only the observed event, never asserting an unverified step advance.
    expect(warmAlert.graph.nodes.find(n => n.type === 'action.toast').controls.text).toBe('Watchdog: received Warm key');

    // Arrival at Eblis (step 0) paths onward to the next different coordinate.
    const eblisLoc = alerts.find(a => a.name === 'S1 @Eblis');
    expect(eblisLoc.graph.nodes.find(n => n.type === 'action.shortest_path').controls.end).toEqual({ x: 3113, z: 9690, level: 0 });
    // Last coordinate step has no later coordinate; NPC spawn proximity never draws a path.
    expect(alerts.find(a => a.name === 'S4 @Smoke Dungeon').graph.nodes.some(n => n.type === 'action.shortest_path')).toBe(false);
    for (const a of alerts.filter(a => /near /.test(a.name))) {
      expect(a.graph.nodes.some(n => n.type === 'action.shortest_path')).toBe(false);
    }
    const complete = alerts.find(a => /^Complete:/.test(a.name));
    expect(complete.graph.nodes.find(n => n.type === 'action.toast').controls.text).toBe('✓ Watchdog: Quest complete!');
    expect(triggers.find(t => t.stepIndex === QUEST_COMPLETE_STEP).nextCoord).toBeUndefined();
    expect(counts.toast).toBe(alerts.length);
    expect(counts.resolvedLocation).toBe(2);

    // Hydrated step.maps with resolved: true keep resolved radius (12) and priority (2.5).
    const hydrated = [step('Talk to Eblis.', { maps: [{ x: 3184, y: 2963, plane: 0, caption: 'Eblis', resolved: true }] })];
    const hCoords = resolveStepCoords(hydrated, {});
    expect(hCoords[0]).toMatchObject({ source: 'resolved', coord: { x: 3184, z: 2963, level: 0 } });
    const hLoc = extractWatchdogTriggers(hydrated, 'Desert Treasure').find(t => t.kind === TRIGGER_KIND.LOCATION);
    expect(hLoc).toMatchObject({ radius: 12, priority: 2.5, resolved: true });
  });

  it('opts out of toast/tile/path nodes and caps alerts at the default 42', () => {
    const { envelope } = compileWatchdogEnvelope('Desert Treasure', steps, { resolvedCoords, includeToasts: false, includeObjectMarkers: false, includeShortestPath: false });
    for (const a of envelope.entries[0].children) {
      expect(a.graph.nodes.some(n => n.type === 'action.toast' || n.type === 'action.object_marker' || n.type === 'action.shortest_path')).toBe(false);
    }
    const word = i => String.fromCharCode(97 + Math.floor(i / 26) % 26, 97 + (i % 26));
    const many = Array.from({ length: 120 }, (_, i) => step(`Open the chest to receive a Glyph ${word(i)}.`));
    expect(compileWatchdogEnvelope('Big Quest', many).envelope.entries[0].children).toHaveLength(42);
  });

  it('emits live 3D cyan object_marker tiles and a 1-shot Armed startup alert (server_logic -> std.doonce)', () => {
    const { envelope, counts } = compileWatchdogEnvelope('Desert Treasure', steps, {
      resolvedCoords,
      includeArmedAlert: true,
      currentStepIndex: 2,
      toastAscii: true,
    });
    const alerts = envelope.entries[0].children;
    const armed = alerts[0];
    expect(armed.name).toBe('Armed: Desert Treasure');
    assertValidGraph(armed);
    expect(armed.graph.nodes.map(n => n.type)).toEqual(['trigger.server_logic', 'std.doonce', 'action.toast', 'action.object_marker']);
    const startTile = armed.graph.nodes.find(n => n.type === 'action.object_marker');
    // Respects currentStepIndex=2 -> highlights Ruantun (step 3) immediately on import!
    expect(startTile.controls).toMatchObject({
      object: { name: 'S3: Ruantun', coordGrid: { x: 3113, z: 9690, level: 0 } },
      mode: { tile: true },
      color: HUD_CYAN,
      showLabel: true,
      sticky: false,
    });
    expect(counts.objectMarker).toBeGreaterThanOrEqual(4);
    expect(counts.shortestPath).toBe(0);
  });

  it('parses {{plink}} item templates and honorific / without-clause NPC names cleanly', () => {
    const wt = [
      '==Getting started==',
      '* Talk to [[Sir Tiffy Cashien]] without any items equipped.',
      '* Pick up the {{plink|metal spade}} on the table.',
      '* Use the {{plink|Metal spade (head)|txt=metal spade}} on the door.',
      '* Talk to Ms. Hynn Terprett.',
    ].join('\n');
    const parsed = parseQuickGuide(wt).sections.flatMap(s => s.steps);
    expect(parsed[0].npcNames).toContain('Sir Tiffy Cashien');
    expect(parsed[1].text).toBe('Pick up the metal spade on the table.');
    expect(parsed[1].links).toContainEqual({ page: 'metal spade', label: 'metal spade' });
    expect(parsed[2].text).toBe('Use the metal spade on the door.');
    expect(parsed[3].npcNames).toContain('Ms. Hynn Terprett');
  });

  it('keeps the real 74-step Desert Treasure WD1 pack well under 9,999 bytes with 5x+ coord coverage', () => {
    const cacheDir = path.resolve(process.cwd(), 'data/cache/wiki');
    const dtFile = fs.existsSync(cacheDir) && fs.readdirSync(cacheDir).find(f => {
      const txt = fs.readFileSync(path.join(cacheDir, f), 'utf8');
      return txt.includes('Desert Treasure/Quick guide') && txt.includes('wikitext');
    });
    if (!dtFile) return;
    const wt = JSON.parse(fs.readFileSync(path.join(cacheDir, dtFile), 'utf8'))?.value?.parse?.wikitext?.['*'];
    if (!wt) return;
    const flat = parseQuickGuide(wt).sections.flatMap(s => s.steps);
    const npcs = [...new Set(flat.flatMap(s => s.npcNames || []))];
    // Synthetic coordinates (not real NPC locations): exercises size and coverage only.
    const coords = Object.fromEntries(npcs.map((n, i) => [n.toUpperCase(), [{ x: 3000 + i * 7, y: 3000 + i * 5, plane: 0 }]]));
    const base = compileWatchdogEnvelope('Desert Treasure', flat);
    const v3 = compileWatchdogEnvelope('Desert Treasure', flat, { resolvedCoords: coords });
    const v3Opt = compileWatchdogEnvelope('Desert Treasure', flat, { resolvedCoords: coords, includeShortestPath: true });
    const locSteps = c => new Set(c.triggers.filter(t => t.kind === TRIGGER_KIND.LOCATION).map(t => t.stepIndex)).size;
    expect(locSteps(v3)).toBeGreaterThanOrEqual(5 * locSteps(base));
    expect(v3.counts.total).toBeLessThanOrEqual(42);
    expect(v3.counts.shortestPath).toBe(0);
    expect(v3Opt.counts.shortestPath).toBeGreaterThan(0);
    expect(wd1Bytes(v3.envelope)).toBeLessThan(7000);
    expect(wd1Bytes(compileWatchdogEnvelope('Desert Treasure', flat, { resolvedCoords: coords, maxAlerts: 80 }).envelope)).toBeLessThan(9999);
  });
});

describe('v3 quest planner', () => {
  const N = s => normName(s);
  // A -> B -> D, A -> C -> D, D -> E; F partial-requires B; X <-> Y cycle.
  const questReqs = {
    [N('B')]: { quests: [N('A')], partial: [], skills: [['magic', 40]] },
    [N('C')]: { quests: [N('A')], partial: [], skills: [['agility', 30]] },
    [N('D')]: { quests: [N('B'), N('C')], partial: [], skills: [['magic', 60], ['firemaking', 50]] },
    [N('E')]: { quests: [N('D')], partial: [], skills: [['magic', 55], ['agility', 70]] },
    [N('F')]: { quests: [], partial: [N('B')], skills: [] },
    [N('X')]: { quests: [N('Y')], partial: [], skills: [] },
    [N('Y')]: { quests: [N('X')], partial: [], skills: [] },
  };
  const questIndex = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'X', 'Y'].map(n => ({ title: `${n}/Quick guide`, name: n }));

  it('computes direct + transitive unlock impact and survives cycles', () => {
    const impact = computeUnlockImpact(questReqs, {});
    expect(impact[N('A')]).toEqual({ direct: 2, transitive: 5, unlocks: [N('B'), N('C')] });
    expect(impact[N('B')]).toMatchObject({ direct: 2, transitive: 3 });
    expect(impact[N('E')]).toMatchObject({ direct: 0, transitive: 0 });
    expect(impact[N('X')]).toMatchObject({ direct: 1, transitive: 1 });
    const done = computeUnlockImpact(questReqs, { [N('B')]: 'COMPLETED', [N('D')]: 'COMPLETED' });
    expect(done[N('A')]).toMatchObject({ direct: 1, transitive: 3 }); // C, E, F still open
  });

  it('recommends ready quests by optimal order + unlock impact', () => {
    const statuses = { [N('A')]: 'COMPLETED', [N('C')]: 'STARTED' };
    const eligible = { [N('B')]: true, [N('C')]: true, [N('G')]: true, [N('F')]: false, [N('A')]: false };
    const optimalRank = { [N('G')]: 0, [N('B')]: 13 };
    const recs = recommendNextQuests({ questIndex, questReqs, statuses, eligible, optimalRank });
    expect(recs.map(r => r.name)).toEqual(['B', 'G']); // C started, A done, F locked
    expect(recs[0]).toMatchObject({ title: 'B/Quick guide', optimalRank: 13, directUnlocks: 2, transitiveUnlocks: 3, reason: 'unlocks 3 quests · #14 optimal' });
    expect(recs[1].reason).toBe('#1 optimal');
    expect(recommendNextQuests({ questIndex, questReqs, statuses, eligible, optimalRank, limit: 1 })).toHaveLength(1);
    // A large optimal-order gap is not overturned by unlock impact.
    const far = recommendNextQuests({ questIndex, questReqs, statuses, eligible, optimalRank: { [N('G')]: 0, [N('B')]: 200 } });
    expect(far.map(r => r.name)).toEqual(['G', 'B']);
    expect(recommendNextQuests({ questIndex, questReqs, statuses, eligible: null })).toEqual([]);
  });

  it('builds a topological chain for a locked target, skipping completed prereqs and aggregating max skills', () => {
    const statuses = { [N('A')]: 'COMPLETED', [N('C')]: 'COMPLETED' };
    const levels = { Magic: 45, agility: 72, firemaking: 30 };
    const chain = buildPrerequisiteChain('E/Quick guide', { questIndex, questReqs, statuses, levels });
    expect(chain.target).toEqual({ title: 'E/Quick guide', name: 'E', norm: N('E') });
    expect(chain.remainingQuests.map(q => q.name)).toEqual(['B', 'D', 'E']);
    expect(chain.remainingQuests.map(q => q.depth)).toEqual([0, 1, 2]);
    expect(chain.remainingQuests[0]).toMatchObject({ status: 'NOT_STARTED', eligible: true });
    expect(chain.remainingQuests[1].eligible).toBe(false);
    expect(chain.alreadyDoneCount).toBe(2);
    expect(chain.canStartChain).toBe(true);
    expect(chain.missingSkills).toEqual([
      { skill: 'firemaking', have: 30, need: 50, delta: 20 },
      { skill: 'magic', have: 45, need: 60, delta: 15 },
    ]);

    const fresh = buildPrerequisiteChain('E', { questIndex, questReqs, statuses: {}, levels: { magic: 10 } });
    const names = fresh.remainingQuests.map(q => q.name);
    expect(names[0]).toBe('A');
    expect(names.at(-1)).toBe('E');
    for (const [pre, post] of [['A', 'B'], ['A', 'C'], ['B', 'D'], ['C', 'D'], ['D', 'E']]) {
      expect(names.indexOf(pre)).toBeLessThan(names.indexOf(post));
    }
    expect(fresh.canStartChain).toBe(true);
    expect(fresh.missingSkills.find(s => s.skill === 'agility')).toEqual({ skill: 'agility', have: null, need: 70, delta: null });

    const cyc = buildPrerequisiteChain('X', { questIndex, questReqs, statuses: {} });
    expect(cyc.remainingQuests.map(q => q.name)).toEqual(['Y', 'X']);
    expect(cyc.canStartChain).toBe(false);

    const done = buildPrerequisiteChain('B', { questIndex, questReqs, statuses: { [N('A')]: 'COMPLETED', [N('B')]: 'COMPLETED' } });
    expect(done.remainingQuests).toEqual([]);
    expect(done.canStartChain).toBe(false);

    // Rejects unknown typos or missing questReqs instead of inventing a fake ready quest.
    expect(buildPrerequisiteChain('Plagues End Typo', { questIndex, questReqs, statuses: {} })).toBeNull();
    expect(buildPrerequisiteChain('E', { questIndex, questReqs: {}, statuses: {} })).toBeNull();

    // Unknown skill level on step 0 yields eligible: null and canStartChain: false.
    const unverified = buildPrerequisiteChain('B', { questIndex, questReqs, statuses: { [N('A')]: 'COMPLETED' }, levels: {} });
    expect(unverified.remainingQuests[0]).toMatchObject({ name: 'B', eligible: null });
    expect(unverified.canStartChain).toBe(false);
  });
});

describe('v3 overlay HUD', () => {
  function draw(telemetry, done = 3, total = 10, stepObj = { text: 'Talk to Eblis.' }, next = null) {
    const labels = [], rects = [];
    const ctx = {
      measureText: text => ({ width: text.length * 7 }), beginPath() {}, arcTo() {}, moveTo() {}, closePath() {}, stroke() {}, fill() {}, scale() {},
      fillRect(x, y, w, h) { rects.push({ x, y, w, h, style: this.fillStyle }); },
      fillText(text, x, y) { labels.push({ text, y, style: this.fillStyle }); },
      getImageData: (_x, _y, width, height) => ({ width, height }),
    };
    const card = renderOverlayCard(stepObj, next, done, total, { canvas: { getContext: () => ctx }, telemetry, questName: 'Desert Treasure' });
    return { ...card, labels, rects };
  }

  it('draws a 3px top progress bar with zero height change', () => {
    const card = draw({ running: true, auto: true }, 3, 10);
    const track = card.rects.find(r => r.style === '#1e293b');
    const fill = card.rects.find(r => r.style === '#38BDF8');
    expect(track).toMatchObject({ y: 2, h: 3, w: 434 });
    expect(fill.h).toBe(3);
    expect(fill.w).toBeCloseTo(434 * 0.3);
    expect(draw({ running: true }, 0, 10).rects.some(r => r.style === '#38BDF8')).toBe(false);
  });

  it('renders WD LIVE / WD pills alongside AUTO without growing the card', () => {
    const plain = draw({ running: true, auto: true });
    const live = draw({ running: true, auto: true, watchdogRunning: true, watchdogActive: true });
    const armed = draw({ running: true, auto: true, watchdogRunning: true, watchdogActive: false });
    expect(live.labels).toContainEqual(expect.objectContaining({ text: 'WD LIVE', style: '#0f1419' }));
    expect(armed.labels).toContainEqual(expect.objectContaining({ text: 'WD', style: '#38BDF8' }));
    expect(live.labels.map(l => l.text)).toContain('AUTO • WATCHING');
    expect(plain.labels.some(l => /^WD/.test(l.text))).toBe(false);
    expect(live.height).toBe(plain.height);
    const vision = draw({ running: true, visionActive: true, watchdogActive: true });
    expect(vision.labels).toContainEqual(expect.objectContaining({ text: 'AUTO+VISION' }));
    expect(draw({ running: false, watchdogRunning: true }).labels.map(l => l.text)).toContain('PAUSED');
  });

  it('stays within MAXH on a crowded card with watchdog live', () => {
    const card = draw({ running: true, watchdogRunning: true, visionActive: true, visionOption: { index: 2, text: 'Ask' } }, 5, 74,
      { text: 'Follow the path past the bank. '.repeat(20), chat: 'One / Two / Three / Four', sub: Array.from({ length: 10 }, () => ({ text: 'Find Bob.' })) },
      { text: 'Open the gate.' });
    expect(card.height).toBeLessThanOrEqual(400);
    expect(Math.max(...card.labels.map(l => l.y))).toBeLessThan(card.height);
    expect(card.labels.at(-1).text).toContain('Open the gate.');
  });
});
