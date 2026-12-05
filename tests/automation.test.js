import { describe, it, expect } from "vitest";
import { ALL_TELEPORTS, RS3_FAIRY_RINGS, RS3_LODESTONES, RS3_SPIRIT_TREES, lookupFairyRing } from "../src/data/rs3Teleports.js";
import { formatLabel, compassBearing, tileDistance, findNearestTeleports, computeStepNavigation } from "../src/alt1/directionHelper.js";
import { createQuestEventWatcher, detectQuestEventFromLine } from "../src/alt1/autoQuestDetect.js";

const origin = { x: 3200, y: 3200 };
describe("world bearings", () => {
  it.each([
    [0, 1, "N", "↑", 0], [1, 1, "NE", "↗", 45], [1, 0, "E", "→", 90],
    [1, -1, "SE", "↘", 135], [0, -1, "S", "↓", 180], [-1, -1, "SW", "↙", 225],
    [-1, 0, "W", "←", 270], [-1, 1, "NW", "↖", 315], [0, 0, "HERE", "●", 0],
  ])("offset %i,%i points %s", (dx, dy, dir, arrow, degrees) => {
    expect(compassBearing(origin, { x: origin.x + dx, y: origin.y + dy }))
      .toEqual({ dir, arrow, degrees, tiles: dx || dy ? 1 : 0 });
  });
  it("rounds Euclidean tiles", () => {
    expect(tileDistance({ x: 3222, y: 3218 }, { x: 3250, y: 3260 })).toBe(50);
  });
});

describe("RS3 travel networks", () => {
  it("includes every current permanent lodestone, spirit trees and the retreat hub", () => {
    expect(new Set(RS3_LODESTONES.map(t => t.hotkey)).size).toBe(29);
    expect(RS3_SPIRIT_TREES.map(t => t.name)).toEqual(expect.arrayContaining(["Port Sarim", "South Feldip Hills", "Grand Exchange"]));
    expect(ALL_TELEPORTS).toContainEqual(expect.objectContaining({ name: "War's Retreat", kind: "hub", mapId: 10003 }));
    expect(new Set(RS3_FAIRY_RINGS.map(t => t.code)).size).toBe(56);
  });
  it("resolves dungeon and case-insensitive surface codes", () => {
    expect(lookupFairyRing("AJQ")).toEqual({ code: "AJQ", name: "Dorgesh-Kaan south dungeon", x: 2735, y: 5221 });
    expect(lookupFairyRing(" cks ")).toEqual({ code: "CKS", name: "Canifis", x: 3447, y: 3470 });
    expect(lookupFairyRing("AKP")).toMatchObject({ name: "Player-owned house", x: null, y: null });
  });
  it.each(["ZZZ", "DISplease", "", null])("rejects unknown code %s", code => {
    expect(lookupFairyRing(code)).toBeNull();
  });
  it("ranks the Lumbridge landing tile first at the castle", () => {
    const options = findNearestTeleports({ x: 3222, y: 3218 });
    expect(options).toHaveLength(2);
    expect(options[0]).toMatchObject({ kind: "lodestone", name: "Lumbridge", hotkey: "L", tiles: 12, bearing: { dir: "W" } });
  });
  it("gives the bearing from DIS to the Wizards' Tower pin", () => {
    expect(findNearestTeleports({ x: 3112, y: 3162 })[0]).toMatchObject({ code: "DIS", tiles: 32, bearing: { dir: "NE" } });
  });
  it("finds the closest lodestone to Varrock Palace", () => {
    const options = findNearestTeleports({ x: 3212, y: 3476, mapId: 0 }, { kinds: ["lodestone"], limit: 1 });
    expect(options.map(t => t.name)).toEqual(["Varrock"]);
  });
  it.each([{ y: 9600 }, { y: 4201 }, { mapId: 12 }, { plane: -1 }, { x: NaN }, { x: null }])("suppresses invalid or non-surface pin %o", changes => {
    expect(findNearestTeleports({ ...origin, ...changes })).toEqual([]);
  });
  it("excludes dungeon, house and off-plane destinations even with nearby x/y", () => {
    const options = findNearestTeleports({ x: 2468, y: 4189 }, { limit: 200 });
    expect(options.map(t => t.code)).not.toEqual(expect.arrayContaining(["ALP"]));
    expect(options.some(t => t.code === "AKP" || t.name === "City of Um" || t.name === "War's Retreat")).toBe(false);
  });
});

describe("step navigation", () => {
  const previous = { maps: [{ x: 3222, y: 3218, mapId: -1 }] };
  it("combines comparable pins, ring information and authored travel instructions", () => {
    const step = { maps: [null, { x: 3250, y: 3260, mapId: 0, npc: "guide" }], fairyCodes: ["AJQ", "ajq", "xxx"], teleports: ["Fairy ring"] };
    const nav = computeStepNavigation(step, previous);
    expect(nav.primaryPin).toEqual({ ...step.maps[1], plane: 0 });
    expect(nav.fromPrev.summary).toBe("↗ NE ~50 tiles");
    expect(nav.fairyRingInfo).toEqual([lookupFairyRing("AJQ")]);
    expect(nav.guideTeleports).toEqual(["Fairy ring"]);
    expect(nav.nearestTeleports).toHaveLength(2);
    expect(nav.summaryLine).toBe("✦ Fairy Ring AJQ — Dorgesh-Kaan south dungeon • ↗ NE ~50 tiles");
  });
  it("retains unpinned guide travel and handles empty steps", () => {
    expect(computeStepNavigation({ teleports: [{ label: "Games necklace" }] }).summaryLine).toBe("✦ Games necklace");
    expect(computeStepNavigation().summaryLine).toBe("");
    expect(computeStepNavigation().primaryPin).toBeNull();
  });
  it("does not draw arrows across stacked maps or floors", () => {
    for (const changes of [{ y: 9600 }, { plane: 1 }, { mapId: 742 }]) {
      expect(computeStepNavigation({ maps: [{ ...origin, ...changes }] }, previous).fromPrev).toBeNull();
    }
  });
  it("uses the same tile marker on repeated pins", () => {
    expect(computeStepNavigation(previous, previous).fromPrev.summary).toBe("● HERE");
  });
});

const quest = { name: "Cook's Assistant", title: "Cook's Assistant/Quick guide" };
const index = [quest, { title: "Wanted!/Quick guide", name: "Wanted!" }];
describe("quest chat", () => {
  it.each([
    ["Congratulations! You have completed: Cook's Assistant!", "completed"],
    ["[12:30:45] You have completed COOKS ASSISTANT!", "completed"],
    ["You have started the quest 'Cook’s Assistant'", "started"],
    ["Quest started: Cook's Assistant", "started"], ["You begin ‘Cook’s Assistant’", "started"],
  ])("resolves %s to the wiki page", (line, kind) => {
    expect(detectQuestEventFromLine(line, index)).toEqual({ kind, questTitle: quest.title, questName: quest.name });
  });
  it.each(["Player: Quest started: Wanted!", "You have completed Cook!", "You begin cooking", "Quest started: Unknown"])("ignores %s", line => {
    expect(detectQuestEventFromLine(line, index)).toBeNull();
  });
  it("suppresses ambiguous normalized titles", () => {
    expect(detectQuestEventFromLine("Quest started: Wanted!", [...index, { name: "Wanted", title: "Wanted (other)" }])).toBeNull();
  });
  it("deduplicates overlapping OCR batches and keeps completions distinct", () => {
    const watcher = createQuestEventWatcher(index);
    const start = { text: "Quest started: Wanted!" };
    expect(watcher.read([start]).map(e => e.kind)).toEqual(["started"]);
    expect(watcher.read([start, "[12:31] Quest started: Wanted!", "You have completed Wanted!!"]).map(e => e.kind)).toEqual(["completed"]);
  });
  it("evicts the oldest recognized event at capacity", () => {
    const watcher = createQuestEventWatcher(index, { capacity: 2 });
    const start = "Quest started: Wanted!";
    expect(watcher.push(start)).toBeTruthy();
    expect(watcher.push("Quest started: Cook's Assistant")).toBeTruthy();
    expect(watcher.push(start)).toBeNull();
    expect(watcher.push("You have completed Wanted!")).toBeTruthy();
    expect(watcher.push(start)).toBeTruthy();
  });
});

it.each([["Fort Forinthry",3298,3528],["Anachronia",5430,2338]])("routes to %s at its arrival tile", (name,x,y) => {
  expect(findNearestTeleports({x,y})[0]).toMatchObject({name,tiles:0});
});

it.each([-1,0,28])("routes upstairs surface pins on map %i", mapId => {
  expect(findNearestTeleports({x:3222,y:3218,plane:1,mapId})[0].name).toBe("Lumbridge");
});

it("labels the retreat hub by name", () => {
  expect(formatLabel(ALL_TELEPORTS.find(t=>t.kind==="hub"))).toBe("War's Retreat");
});
