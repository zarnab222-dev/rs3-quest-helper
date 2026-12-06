// Compiles any parsed RS3 Wiki Quick Guide into an official Watchdog (Mod.io 6397965)
// ExportEnvelope v1 containing non-OCR server-event triggers (Location CoordGrid,
// Inventory Item Count Changed, Entity Spawn/Despawn, Game Message) wired to three
// 72-bit checksummed + quest-scoped RGB pixel beacons.

import {
  BEACON_SLOT_A,
  BEACON_SLOT_B,
  BEACON_SLOT_C,
  QUEST_COMPLETE_STEP,
  TRIGGER_KIND,
  computeQuestPackId,
  encodeBeaconColors,
} from './protocol.js';

export const WATCHDOG_SCHEMA_VERSION = 1;
export const WATCHDOG_PLUGIN_VERSION = '1.0.0';
export const DEFAULT_MAX_ALERTS = 42;
export const DEFAULT_HOLD_SECONDS = 4;
export const DEFAULT_LOCATION_RADIUS = 10;
export const RESOLVED_LOCATION_RADIUS = 12;
export const TOAST_HOLD_SECONDS = 3.5;
export const OBJECT_MARKER_HOLD_SECONDS = 90;
export const ARMED_MARKER_HOLD_SECONDS = 120;
// Electric cyan: high luminance against RS3's dark terrain, distinct for deutan vision.
export const HUD_CYAN = Object.freeze({ r: 56, g: 189, b: 248, a: 255 });

// Non-item wiki link pages we never want as inventory item triggers.
const NON_ITEM_LINK = /\b(?:lodestone|teleport|fairy ring|spirit tree|glider|dungeon|cave|camp|city|town|village|island|desert|mountain|pyramid|castle|tower|temple|guild|bank|altar|shrine|river|forest|swamp|mine|stronghold|fortress|ruins|gate|door|chest|ladder|stairs|obelisk|prayer|protect from|magic|melee|ranged|necromancy|agility|thieving|slayer|firemaking|mining|smithing|cooking|crafting|herblore|farming|runecrafting|summoning|constitution|combat|quest|miniquest|achievement|relic|aura|curse|spellbook|ancient magicks|surge|dive|freedom|anticipation|devotion|resonance|escape|path|canifis|entrana|varrock|lumbridge|falador|ardougne|yanille|al kharid|pollnivneach|sophanam|burthorpe|taverley|catherby|seers|camelot|draynor|edgeville|rellekka|prifddinas)\b/i;

const GENERIC_ITEM = /^(?:item|items|object|objects|thing|things|one|some|more|food|potions?|runes?|coins?|gold|gp|gear|armour|armor|weapon|weapons|equipment|supplies|energy potions?|super energy potions?|prayer potions?|super restore potions?|restore potions?|waterskins?|antipoison|stamina|teleport|teleports|combat gear|melee|magic|ranged|lockpicks?|pot|book|key|ring|boots|gloves|bar|cross|diamonds?)$/i;

const BAD_ITEM_LEAD = /^(?:for|with|to|of|from|in|on|at|by|into|onto|about|you|your|him|her|them|it|his|their|our|if|or|and|then|when|while|before|after|back|there|here|north|south|east|west|up|down|out|all|both|each|any|more|some|plenty|few|several|enough)\b/i;

const BAD_ITEM_CLAUSE = /\b(?:or|if|when|while|that|which|who|already|not|before|after|until|once|again|near|squares?|area)\b/i;

const KILL_TAIL = /\s+(?:when|while|for|to|once|again|before|after|with|using|who|in|at|and|then)\b.*$/i;
const NPC_TAIL = /\s+(?:a few|few|squares?|west|east|north|south|near|in|at|outside|inside|who|for|to|with|again|once)\b.*$/i;

// Final-objective item receipt patterns ("talk to X for a Silver pot", "to receive a Warm key", "defeat Fareed for the Smoke diamond").
const FINAL_OBJECTIVE_ITEM = /\b(?:to\s+(?:receive|obtain|get|claim|find)|(?:talk|speak|return|defeat|kill)\b[^.;!?]{1,70}?\bfor)\s+(?:an?\s+|the\s+|some\s+|\d+\s+)?([A-Za-z][A-Za-z' -]{2,36}?)(?=\s+(?:from|in|at|to|for|by|with|off|on|near|via|and|then|using|until|so|who|which|that|if|or)\b|[.,;:()!?]|$)/gi;

// General item gain verbs (excluding "take <input> to/and talk" prerequisites).
const ITEM_GAIN_VERBS = /\b(?:receive|obtain|get|find|steal|pick up|buy|collect|grab|mine|loot|gather|craft|make|smith|smelt|cook|brew|fletch)\s+(?:an?\s+|the\s+|some\s+|\d+\s+)?([A-Za-z][A-Za-z' -]{2,36}?)(?=\s+(?:from|in|at|to|for|by|with|off|on|near|via|and|then|using|until|so|who|which|that|if|or)\b|[.,;:()!?]|$)/gi;

const ITEM_LOSS_VERBS = /\b(?:give|hand|return|use|place|put|insert|offer|pour|drop|burn|feed|fill|empty)\s+(?:an?\s+|the\s+|your\s+|\d+\s+)?([A-Za-z][A-Za-z' -]{2,36}?)(?=\s+(?:to|on|onto|in|into|at|with|for|and|then|before|after|if|or)\b|[.,;:()!?]|$)/gi;

const KILL_VERBS = /\b(?:kill|defeat|slay)\s+(?:the\s+)?([A-Z][A-Za-z' -]{2,30}?)(?=\s+(?:to|for|when|while|once|again|who|with|using|and|then|in|at|before|after)\b|[.,;:()!?]|$)/g;

const PURE_TRAVEL_RE = /^\s*(?:walk|run|head|go|travel|enter|climb|teleport|return|make your way|cross|use the .*?(?:lodestone|fairy ring|teleport))\b/i;

function cleanName(raw) {
  return String(raw || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isUsableItemName(name, npcSet) {
  const n = cleanName(name).replace(/^(?:a|an|the|some|your)\s+/i, '').trim();
  if (n.length < 3 || n.length > 36) return false;
  if (n.split(' ').length > 4) return false;
  if (GENERIC_ITEM.test(n) || NON_ITEM_LINK.test(n)) return false;
  if (BAD_ITEM_LEAD.test(n) || BAD_ITEM_CLAUSE.test(n)) return false;
  if (npcSet && npcSet.has(n.toLowerCase())) return false;
  return true;
}

function cleanNpcTarget(raw) {
  let n = cleanName(raw).replace(/^(?:the|a|an)\s+/i, '').trim();
  let prev;
  do { prev = n; n = n.replace(NPC_TAIL, '').trim(); } while (n !== prev);
  if (n.length < 3 || n.length > 30 || n.split(' ').length > 3) return '';
  if (NON_ITEM_LINK.test(n) || BAD_ITEM_LEAD.test(n)) return '';
  if (/\b(?:area|help|him|her|them|it|path|tunnel|room|floor)\b/i.test(n)) return '';
  if (/^(?:snow|desert|ice|smoke|blood|shadow|boss|enemy|enemies|monster|monsters|guards?|skeletons?|trolls?)$/i.test(n)) return '';
  return n;
}

function linkItemsForStep(step, npcSet) {
  const out = [];
  const seen = new Set();
  for (const link of (step && step.links) || []) {
    const label = cleanName(link.label || link.page || '');
    const page = cleanName(link.page || link.label || '');
    const pick = label.length >= 3 ? label : page;
    if (!isUsableItemName(pick, npcSet)) continue;
    const key = pick.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(pick);
    }
  }
  return out;
}

function extractVerbItems(text, regex, linkItems, npcSet) {
  const found = [];
  const seen = new Set();
  const linkByLower = new Map(linkItems.map(n => [n.toLowerCase(), n]));
  const add = raw => {
    const cleaned = cleanName(raw).replace(/^(?:a|an|the|some|your)\s+/i, '').trim();
    if (!isUsableItemName(cleaned, npcSet)) return;
    let best = linkByLower.get(cleaned.toLowerCase()) || cleaned;
    if (best === cleaned) {
      for (const [lk, canon] of linkByLower.entries()) {
        if (cleaned.toLowerCase().includes(lk) && lk.length >= 4) {
          best = canon;
          break;
        }
      }
    }
    const key = best.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      found.push(best);
    }
  };
  regex.lastIndex = 0;
  let m;
  while ((m = regex.exec(text))) add(m[1]);
  return found;
}

function extractKillTargets(step) {
  const targets = [];
  const seen = new Set();
  const add = raw => {
    let name = cleanName(raw).replace(/^(?:the|a|an)\s+/i, '').trim();
    name = name.replace(KILL_TAIL, '').trim();
    if (name.length < 3 || name.length > 30 || name.split(' ').length > 3) return;
    if (/^(?:him|her|them|it|boss|enemy|enemies|monster|monsters|guards?|skeletons?|trolls?)$/i.test(name)) return;
    const key = name.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      targets.push(name);
    }
  };
  for (const k of (step && step.triggers && step.triggers.killTargets) || []) add(k);
  const text = String((step && step.text) || '');
  KILL_VERBS.lastIndex = 0;
  let m;
  while ((m = KILL_VERBS.exec(text))) add(m[1]);
  return targets;
}

function extractQuotedChat(text) {
  const quotes = [];
  for (const m of String(text || '').matchAll(/"([^"]{8,90})"/g)) {
    const q = m[1].trim();
    if (/\b(?:you|the|your|has|have|found|receive|unlock|open|kill|defeat|complete)\b/i.test(q)) {
      quotes.push(q);
    }
  }
  return quotes;
}

function coordKey(name) {
  return cleanName(String(name || '').replace(/_/g, ' ')).toLowerCase();
}

function toCoord(raw) {
  const x = Number(raw && raw.x);
  const y = Number(raw && (raw.y ?? raw.z));
  const level = Number(raw && (raw.plane ?? raw.level ?? 0)) || 0;
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 100 || y < 100) return null;
  return { x: Math.round(x), z: Math.round(y), level: Math.max(0, Math.min(3, Math.round(level))) };
}

function normalizeResolvedCoords(resolvedCoords) {
  const out = new Map();
  if (!resolvedCoords || typeof resolvedCoords !== 'object') return out;
  for (const [page, list] of Object.entries(resolvedCoords)) {
    const arr = Array.isArray(list) ? list : [list];
    const coord = arr.map(toCoord).find(Boolean);
    const key = coordKey(page);
    if (coord && key && !out.has(key)) out.set(key, { coord });
  }
  return out;
}

// Per-step known coordinate: wiki {{Map}} first, else a resolved NPC/link page coordinate.
export function resolveStepCoords(flatSteps, resolvedCoords) {
  const steps = Array.isArray(flatSteps) ? flatSteps : [];
  const lookup = normalizeResolvedCoords(resolvedCoords);
  return steps.map(step => {
    if (!step) return null;
    for (const map of step.maps || []) {
      const coord = toCoord(map);
      if (coord) {
        return {
          coord,
          source: map.resolved ? 'resolved' : 'map',
          place: cleanName(map.caption || map.name || `${coord.x},${coord.z}`).slice(0, 32),
        };
      }
    }
    if (!lookup.size) return null;
    const names = [
      ...(Array.isArray(step.npcNames) ? step.npcNames : []),
      ...((step.links || []).flatMap(l => [l && l.page, l && l.label])),
    ];
    for (const name of names) {
      const hit = lookup.get(coordKey(name));
      if (hit) return { coord: hit.coord, source: 'resolved', place: cleanName(name).slice(0, 32) };
    }
    return null;
  });
}

const COMPLETION_KINDS = new Set([TRIGGER_KIND.ITEM_GAIN, TRIGGER_KIND.ITEM_LOSS, TRIGGER_KIND.CHAT]);

// Native Watchdog toasts describe only the observed server event (never claim step
// advancement before watchdogBridge verifies step order and quest state).
function toastText(tr, _steps, ascii) {
  const ok = ascii ? '' : '✓ ';
  if (tr.stepIndex === QUEST_COMPLETE_STEP) return `${ok}Watchdog: Quest complete!`;
  const detail = cleanName(tr.label || tr.name || 'event');
  const text = `Watchdog: ${detail}`;
  return text.length > 56 ? text.slice(0, 55).trimEnd() + (ascii ? '...' : '…') : text;
}

export function extractWatchdogTriggers(flatSteps, questName = '', opts = {}) {
  const triggers = [];
  const steps = Array.isArray(flatSteps) ? flatSteps : [];
  const seenKey = new Set();
  const questId = computeQuestPackId(questName);
  const stepCoords = resolveStepCoords(steps, opts && opts.resolvedCoords);
  const ascii = !!(opts && opts.toastAscii);

  function pushTrigger(tr) {
    if (tr.stepIndex < 0 || tr.stepIndex >= QUEST_COMPLETE_STEP) return;
    const key = `${tr.kind}|${tr.dedupeKey}`;
    if (seenKey.has(key)) return;
    seenKey.add(key);
    triggers.push({ ...tr, questId });
  }

  for (let i = 0; i < steps.length && i < QUEST_COMPLETE_STEP; i++) {
    const step = steps[i];
    if (!step) continue;
    const text = String(step.text || '');
    const npcNames = Array.isArray(step.npcNames) ? step.npcNames.filter(Boolean) : [];
    const npcSet = new Set(npcNames.map(n => n.toLowerCase()));
    const linkItems = linkItemsForStep(step, npcSet);

    // 1. Item gains — prefer explicit final-objective item ("... for a Silver pot",
    // "... to receive a Warm key") so prerequisite inputs ("Take a silver bar and talk...")
    // never prematurely complete the whole step.
    const finalItems = extractVerbItems(text, FINAL_OBJECTIVE_ITEM, linkItems, npcSet);
    const gained = finalItems.length
      ? finalItems
      : [
          ...extractVerbItems(text, ITEM_GAIN_VERBS, linkItems, npcSet),
          // Only fall back to step.triggers.getItems when the step is not a "Take X and talk/bring" prerequisite.
          ...(!/^\s*(?:take|bring|carry)\b/i.test(text) ? ((step.triggers && step.triggers.getItems) || []) : []),
        ];
    const seenGain = new Set();
    for (const rawItem of gained) {
      const item = cleanName(rawItem);
      if (!isUsableItemName(item, npcSet)) continue;
      const k = item.toLowerCase();
      if (seenGain.has(k)) continue;
      seenGain.add(k);
      pushTrigger({
        stepIndex: i,
        kind: TRIGGER_KIND.ITEM_GAIN,
        priority: 1,
        name: `S${i + 1} +${item}`,
        label: `received ${item}`,
        item,
        dedupeKey: `gain:${k}`,
      });
    }

    // 2. Map coordinates (exact server CoordGrid arrival; hydrated resolved maps keep radius 12 & priority 2.5)
    for (const map of step.maps || []) {
      const x = Number(map && map.x);
      const y = Number(map && map.y);
      const level = Number(map && (map.plane ?? map.level ?? 0)) || 0;
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 100 || y < 100) continue;
      const rx = Math.round(x), rz = Math.round(y), rl = Math.max(0, Math.min(3, Math.round(level)));
      const place = cleanName(map.caption || map.name || `${rx},${rz}`).slice(0, 32);
      const isResolved = !!map.resolved;
      pushTrigger({
        stepIndex: i,
        kind: TRIGGER_KIND.LOCATION,
        priority: isResolved ? 2.5 : 2,
        name: `S${i + 1} @${place}`,
        label: `arrived at ${place}`,
        coord: { x: rx, z: rz, level: rl },
        radius: isResolved ? RESOLVED_LOCATION_RADIUS : DEFAULT_LOCATION_RADIUS,
        isTravelStep: PURE_TRAVEL_RE.test(text) && !step.chat,
        resolved: isResolved,
        dedupeKey: `loc:${rx},${rz},${rl}`,
      });
    }

    // 2b. Resolved NPC/link page coordinate for steps without a wiki {{Map}}.
    const resolved = stepCoords[i];
    if (resolved && resolved.source === 'resolved' && !(step.maps && step.maps.length)) {
      const { x, z, level } = resolved.coord;
      pushTrigger({
        stepIndex: i,
        kind: TRIGGER_KIND.LOCATION,
        priority: 2.5,
        name: `S${i + 1} @${resolved.place}`,
        label: `arrived at ${resolved.place}`,
        coord: { x, z, level },
        radius: RESOLVED_LOCATION_RADIUS,
        isTravelStep: PURE_TRAVEL_RE.test(text) && !step.chat,
        resolved: true,
        dedupeKey: `loc:${x},${z},${level}`,
      });
    }

    // 3. Boss encounter / despawn (informational note — NPCEntityRemoved also fires on walk-away)
    const kills = extractKillTargets(step);
    for (const boss of kills) {
      pushTrigger({
        stepIndex: i,
        kind: TRIGGER_KIND.NPC_KILL,
        priority: 3,
        name: `S${i + 1} boss ${boss}`,
        label: `boss ${boss} despawned`,
        npc: boss,
        dedupeKey: `kill:${boss.toLowerCase()}`,
      });
    }

    // 4. Item consumed / given / placed (exact server inventory delta < 0)
    // Skip when the step also rewards a final item (wait for the reward item instead).
    if (!finalItems.length) {
      const lost = [
        ...((step.triggers && step.triggers.giveItems) || []),
        ...extractVerbItems(text, ITEM_LOSS_VERBS, linkItems, npcSet),
      ];
      for (const rawItem of lost) {
        const item = cleanName(rawItem);
        if (!isUsableItemName(item, npcSet) || seenGain.has(item.toLowerCase())) continue;
        pushTrigger({
          stepIndex: i,
          kind: TRIGGER_KIND.ITEM_LOSS,
          priority: 4,
          name: `S${i + 1} -${item}`,
          label: `used/gave ${item}`,
          item,
          dedupeKey: `loss:${item.toLowerCase()}`,
        });
      }
    }

    // 5. Explicit quoted server chat messages
    for (const phrase of extractQuotedChat(text)) {
      pushTrigger({
        stepIndex: i,
        kind: TRIGGER_KIND.CHAT,
        priority: 5,
        name: `S${i + 1} chat`,
        label: `chat "${phrase.slice(0, 36)}"`,
        needle: phrase,
        dedupeKey: `chat:${phrase.toLowerCase()}`,
      });
    }

    // 6. Named NPC spawn proximity (great for skipping prior travel steps cleanly)
    for (const npc of npcNames) {
      const clean = cleanNpcTarget(npc);
      if (!clean) continue;
      if (kills.some(k => k.toLowerCase() === clean.toLowerCase())) continue;
      pushTrigger({
        stepIndex: i,
        kind: TRIGGER_KIND.NPC_SPAWN,
        priority: 6,
        name: `S${i + 1} near ${clean}`,
        label: `near ${clean}`,
        npc: clean,
        dedupeKey: `npc:${clean.toLowerCase()}`,
      });
    }
  }

  // Always include a quest-completion server chat detector (slot stepIndex = 255, scoped to questId).
  const cleanQuest = cleanName(questName).replace(/\/Quick guide$/i, '');
  if (cleanQuest) {
    triggers.push({
      stepIndex: QUEST_COMPLETE_STEP,
      kind: TRIGGER_KIND.CHAT,
      questId,
      priority: 0,
      name: `Complete: ${cleanQuest.slice(0, 28)}`,
      label: `completed ${cleanQuest}`,
      needle: `completed ${cleanQuest}`,
      dedupeKey: `complete:${cleanQuest.toLowerCase()}`,
    });
  }

  // Annotate HUD hints: toast text + the next known objective coordinate for 3D ground tiles.
  for (const tr of triggers) {
    tr.toastText = toastText(tr, steps, ascii);
    if (tr.stepIndex === QUEST_COMPLETE_STEP) continue;
    const carriesNextTile = COMPLETION_KINDS.has(tr.kind)
      || tr.kind === TRIGGER_KIND.LOCATION
      || tr.kind === TRIGGER_KIND.NPC_SPAWN;
    if (!carriesNextTile) continue;
    const own = tr.coord ? `${tr.coord.x},${tr.coord.z},${tr.coord.level}` : '';
    for (let j = tr.stepIndex + 1; j < stepCoords.length && j < QUEST_COMPLETE_STEP; j++) {
      const hit = stepCoords[j];
      const c = hit && hit.coord;
      if (c && `${c.x},${c.z},${c.level}` !== own) {
        tr.nextCoord = { ...c };
        tr.nextStepIndex = j;
        tr.nextPlace = hit.place || `Step ${j + 1}`;
        break;
      }
    }
  }

  return triggers;
}

// Build a Watchdog LibNodeGraph v1 SerializedGraph for one trigger -> triple RGB beacon (A, B, C).
export function buildAlertGraph(trigger, opts = {}) {
  const hold = Number(opts.holdSeconds) || DEFAULT_HOLD_SECONDS;
  const { colorA, colorB, colorC } = encodeBeaconColors(trigger.stepIndex, trigger.kind, trigger.questId || 0);
  const nodes = [];
  const connections = [];
  const layout = [];
  let nextId = 1;

  const addNode = (type, controls, x, y, name) => {
    const id = nextId++;
    const node = { id, type, controls };
    if (name) node.name = name;
    nodes.push(node);
    layout.push({ id, x, y });
    return id;
  };
  const connect = (fromNode, fromPin, toNode, toPin) => {
    connections.push({ fromNode, fromPin, toNode, toPin });
  };

  let execNodeId, execPin;

  if (trigger.kind === TRIGGER_KIND.LOCATION) {
    execNodeId = addNode('trigger.location', {
      target: trigger.coord,
      radius: trigger.radius ?? DEFAULT_LOCATION_RADIUS,
    }, 80, 120);
    execPin = 'Enter';
  } else if (trigger.kind === TRIGGER_KIND.ITEM_GAIN || trigger.kind === TRIGGER_KIND.ITEM_LOSS) {
    const invId = addNode('trigger.inventory', { container: 93 }, 40, 120);
    const diffId = addNode('inventory.item_count_changed', {
      nameMatch: { needle: trigger.item, mode: 'substring' },
      noteFilter: 'both',
    }, 260, 180);
    const cmpId = addNode('std.compare', {
      operation: trigger.kind === TRIGGER_KIND.ITEM_GAIN ? '>' : '<',
      b: 0,
    }, 480, 200);
    const brId = addNode('std.branch', {}, 660, 120);
    connect(invId, 'snapshot', diffId, 'snapshot');
    connect(invId, 'prevSnapshot', diffId, 'prevSnapshot');
    connect(diffId, 'delta', cmpId, 'a');
    connect(invId, 'out', brId, 'in');
    connect(cmpId, 'result', brId, 'condition');
    execNodeId = brId;
    execPin = 'true';
  } else if (trigger.kind === TRIGGER_KIND.CHAT) {
    execNodeId = addNode('trigger.game_message', {
      type: 'any',
      contains: { needle: trigger.needle, mode: 'substring' },
    }, 80, 120);
    execPin = 'out';
  } else if (trigger.kind === TRIGGER_KIND.NPC_SPAWN || trigger.kind === TRIGGER_KIND.NPC_KILL) {
    // Watchdog entity_spawn.lua reads `nameMatch` (not `name`)!
    execNodeId = addNode('trigger.entity_spawn', {
      kind: 'npc',
      nameMatch: { needle: trigger.npc, mode: 'substring' },
      mineOnly: false,
    }, 80, 120);
    execPin = trigger.kind === TRIGGER_KIND.NPC_KILL ? 'Despawned' : 'Spawned';
  } else {
    throw new Error('unsupported watchdog trigger kind: ' + trigger.kind);
  }

  const beaconX = execNodeId > 1 ? 880 : 360;
  const beaconA = addNode('action.screen_marker', {
    rect: { x: BEACON_SLOT_A.x, y: BEACON_SLOT_A.y, w: BEACON_SLOT_A.w, h: BEACON_SLOT_A.h },
    thickness: BEACON_SLOT_A.thickness,
    color: colorA,
    sticky: false,
    hold,
  }, beaconX, 40, 'QH Beacon A');
  const beaconB = addNode('action.screen_marker', {
    rect: { x: BEACON_SLOT_B.x, y: BEACON_SLOT_B.y, w: BEACON_SLOT_B.w, h: BEACON_SLOT_B.h },
    thickness: BEACON_SLOT_B.thickness,
    color: colorB,
    sticky: false,
    hold,
  }, beaconX, 180, 'QH Beacon B');
  const beaconC = addNode('action.screen_marker', {
    rect: { x: BEACON_SLOT_C.x, y: BEACON_SLOT_C.y, w: BEACON_SLOT_C.w, h: BEACON_SLOT_C.h },
    thickness: BEACON_SLOT_C.thickness,
    color: colorC,
    sticky: false,
    hold,
  }, beaconX, 320, 'QH Beacon C');

  connect(execNodeId, execPin, beaconA, 'show');
  connect(execNodeId, execPin, beaconB, 'show');
  connect(execNodeId, execPin, beaconC, 'show');

  if (opts.includeToasts !== false && trigger.toastText) {
    const toast = addNode('action.toast', {
      text: trigger.toastText,
      color: { ...HUD_CYAN },
      sticky: false,
      hold: TOAST_HOLD_SECONDS,
    }, beaconX + 240, 40, 'QH Toast');
    connect(execNodeId, execPin, toast, 'show');
  }

  if (opts.includeObjectMarkers !== false && trigger.nextCoord) {
    // Live Watchdog 6397965 registers action.object_marker (main.lua:109), projecting a
    // glowing 3D cyan ground tile + floating label onto the next step's target tile.
    const label = `S${(trigger.nextStepIndex ?? trigger.stepIndex) + 1}: ${cleanName(trigger.nextPlace || 'Next')}`.slice(0, 34);
    const tile = addNode('action.object_marker', {
      object: {
        name: label,
        coordGrid: { ...trigger.nextCoord },
      },
      mode: { tile: true },
      color: { ...HUD_CYAN },
      width: 3,
      showLabel: true,
      sticky: false,
      hold: Number(opts.objectMarkerHoldSeconds) || OBJECT_MARKER_HOLD_SECONDS,
    }, beaconX + 240, 180, 'QH 3D Tile');
    connect(execNodeId, execPin, tile, 'show');
  }

  if (opts.includeShortestPath === true && trigger.nextCoord && trigger.kind !== TRIGGER_KIND.NPC_SPAWN) {
    // Opt-in only: live Mod.io Watchdog 6397965 ships shortest_path.lua commented out
    // in main.lua:113, so emitting it on that build fails strict Export.Import.
    const path = addNode('action.shortest_path', {
      useCurrentLocation: true,
      end: { ...trigger.nextCoord },
      color: { ...HUD_CYAN },
    }, beaconX + 240, 320, 'QH Path');
    connect(execNodeId, execPin, path, 'setpath');
  }

  return {
    graph: { version: 1, nodes, connections },
    layout,
  };
}

// One-shot startup alert fired 0.6s after Watchdog Import via trigger.server_logic -> std.doonce.
// Confirms the pack is live with a cyan toast and immediately lights up the current/first 3D tile.
function buildArmedAlert(cleanQuest, triggerCount, tileCount, firstTarget, opts = {}) {
  const nodes = [];
  const connections = [];
  const layout = [];
  let nextId = 1;
  const addNode = (type, controls, x, y, name) => {
    const id = nextId++;
    const node = { id, type, controls };
    if (name) node.name = name;
    nodes.push(node);
    layout.push({ id, x, y });
    return id;
  };
  const connect = (fromNode, fromPin, toNode, toPin) => {
    connections.push({ fromNode, fromPin, toNode, toPin });
  };

  const tickId = addNode('trigger.server_logic', { interval: 1 }, 60, 120, 'QH Boot Tick');
  const onceId = addNode('std.doonce', { startClosed: false }, 280, 120, 'QH Once');
  connect(tickId, 'out', onceId, 'in');

  const tileBit = tileCount > 0 ? ` (${tileCount} 3D tiles)` : '';
  const toastId = addNode('action.toast', {
    text: `Watchdog: ${cleanQuest} armed - ${triggerCount} triggers${tileBit}`.slice(0, 64),
    color: { ...HUD_CYAN },
    sticky: false,
    hold: 4.5,
  }, 520, 40, 'QH Armed Toast');
  connect(onceId, 'out', toastId, 'show');

  if (opts.includeObjectMarkers !== false && firstTarget && firstTarget.coord) {
    const label = `S${firstTarget.stepIndex + 1}: ${cleanName(firstTarget.place || 'Start')}`.slice(0, 34);
    const tileId = addNode('action.object_marker', {
      object: {
        name: label,
        coordGrid: { ...firstTarget.coord },
      },
      mode: { tile: true },
      color: { ...HUD_CYAN },
      width: 3,
      showLabel: true,
      sticky: false,
      hold: ARMED_MARKER_HOLD_SECONDS,
    }, 520, 200, 'QH Start 3D Tile');
    connect(onceId, 'out', tileId, 'show');
  }

  return {
    kind: 'alert',
    name: `Armed: ${cleanQuest.slice(0, 26)}`,
    enabled: true,
    graph: { version: 1, nodes, connections },
    layout,
  };
}

export function compileWatchdogEnvelope(questName, flatSteps, opts = {}) {
  const maxAlerts = Math.max(1, Math.min(80, Number(opts.maxAlerts) || DEFAULT_MAX_ALERTS));
  const includeArmed = opts.includeArmedAlert === true;
  const triggerBudget = includeArmed && maxAlerts > 1 ? maxAlerts - 1 : maxAlerts;
  const questId = computeQuestPackId(questName);
  const allTriggers = extractWatchdogTriggers(flatSteps, questName, opts);

  // Prioritize highest-signal triggers first (completion is priority 0 so it's always kept).
  const selected = allTriggers
    .slice()
    .sort((a, b) => (a.priority - b.priority) || (a.stepIndex - b.stepIndex))
    .slice(0, triggerBudget)
    .sort((a, b) => a.stepIndex - b.stepIndex);

  const children = selected.map(tr => {
    const { graph, layout } = buildAlertGraph(tr, opts);
    return {
      kind: 'alert',
      name: tr.name,
      enabled: true,
      graph,
      layout,
    };
  });

  const cleanQuest = cleanName(questName || 'Quest').replace(/\/Quick guide$/i, '');
  if (includeArmed && children.length > 0) {
    const steps = Array.isArray(flatSteps) ? flatSteps : [];
    const stepCoords = resolveStepCoords(steps, opts && opts.resolvedCoords);
    const startIdx = Math.max(0, Number(opts.currentStepIndex) || 0);
    let firstTarget = null;
    for (let i = startIdx; i < stepCoords.length; i++) {
      if (stepCoords[i] && stepCoords[i].coord) {
        firstTarget = { stepIndex: i, coord: stepCoords[i].coord, place: stepCoords[i].place };
        break;
      }
    }
    if (!firstTarget) {
      for (let i = 0; i < stepCoords.length; i++) {
        if (stepCoords[i] && stepCoords[i].coord) {
          firstTarget = { stepIndex: i, coord: stepCoords[i].coord, place: stepCoords[i].place };
          break;
        }
      }
    }
    const existingTiles = children.reduce((acc, c) => acc + c.graph.nodes.filter(n => n.type === 'action.object_marker').length, 0);
    const totalTiles = existingTiles + (opts.includeObjectMarkers !== false && firstTarget ? 1 : 0);
    children.unshift(buildArmedAlert(cleanQuest || 'Quest', selected.length, totalTiles, firstTarget, opts));
  }

  const envelope = {
    schemaVersion: WATCHDOG_SCHEMA_VERSION,
    pluginVersion: WATCHDOG_PLUGIN_VERSION,
    entries: [
      {
        kind: 'group',
        name: 'QH: ' + cleanQuest,
        enabled: true,
        children,
      },
    ],
  };

  const counts = { total: selected.length, alerts: children.length, location: 0, itemGain: 0, itemLoss: 0, npcKill: 0, npcSpawn: 0, chat: 0, resolvedLocation: 0, toast: 0, objectMarker: 0, shortestPath: 0 };
  for (const tr of selected) {
    if (tr.kind === TRIGGER_KIND.LOCATION) counts.location++;
    else if (tr.kind === TRIGGER_KIND.ITEM_GAIN) counts.itemGain++;
    else if (tr.kind === TRIGGER_KIND.ITEM_LOSS) counts.itemLoss++;
    else if (tr.kind === TRIGGER_KIND.NPC_KILL) counts.npcKill++;
    else if (tr.kind === TRIGGER_KIND.NPC_SPAWN) counts.npcSpawn++;
    else if (tr.kind === TRIGGER_KIND.CHAT) counts.chat++;
    if (tr.resolved) counts.resolvedLocation++;
  }
  for (const child of children) {
    for (const n of child.graph.nodes) {
      if (n.type === 'action.toast') counts.toast++;
      else if (n.type === 'action.object_marker') counts.objectMarker++;
      else if (n.type === 'action.shortest_path') counts.shortestPath++;
    }
  }

  return { envelope, questId, triggers: selected, totalExtracted: allTriggers.length, counts };
}
