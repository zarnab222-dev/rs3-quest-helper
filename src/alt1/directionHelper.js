import { ALL_TELEPORTS, lookupFairyRing } from "../data/rs3Teleports.js";

const directions = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const arrows = ["↑", "↗", "→", "↘", "↓", "↙", "←", "↖"];

export function tileDistance(a, b) {
  return Math.round(Math.hypot(b.x - a.x, b.y - a.y));
}

export function compassBearing(from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 0 && dy === 0) return { dir: "HERE", arrow: "●", degrees: 0, tiles: 0 };
  const degrees = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
  const index = Math.round(degrees / 45) % 8;
  return { dir: directions[index], arrow: arrows[index], degrees, tiles: tileDistance(from, to) };
}

function validPin(pin) {
  return Number.isInteger(pin?.x) && Number.isInteger(pin.y);
}

function surface(pin) {
  return validPin(pin) && Number.isInteger(pin.plane ?? 0) && (pin.plane ?? 0) >= 0 &&
    [-1, 0, 28].includes(pin.mapId ?? -1) && pin.y <= 4200;
}

const surfaceTeleports = ALL_TELEPORTS.filter(surface);

export function formatLabel(t) {
  if (t.kind === "hub") return t.name;
  if (t.kind === "fairy_ring") return `Fairy Ring ${t.code}`;
  if (t.kind === "spirit_tree") return `${t.name} Spirit Tree`;
  return `${t.name} Lodestone [${t.hotkey}]`;
}

// Ranks straight-line distances. Bearings describe travel FROM the arrival tile to the pin.
// opts.kinds can restrict results to networks the player can use.
export function findNearestTeleports(coord, { limit = 2, kinds } = {}) {
  if (!surface(coord) || !Number.isInteger(limit) || limit < 1) return [];
  return surfaceTeleports.filter(t => !kinds || kinds.includes(t.kind))
    .map(t => ({ t, distance: (t.x - coord.x) ** 2 + (t.y - coord.y) ** 2 }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, limit)
    .map(({ t }) => {
      const bearing = compassBearing(t, coord);
      const label = formatLabel(t);
      const summary = `${label} (${bearing.tiles}t ${bearing.dir})`;
      return { ...t, tiles: bearing.tiles, bearing, label, summary };
    });
}

function primary(step) {
  const pin = step?.maps?.find(validPin);
  return pin ? { x: pin.x, y: pin.y, plane: pin.plane ?? 0, mapId: pin.mapId ?? -1, npc: pin.npc ?? null } : null;
}

export function computeStepNavigation(step, prevStep) {
  const primaryPin = primary(step);
  const previous = primary(prevStep);
  let fromPrev = null;
  // World-map coordinates also pack unrelated underground areas onto one canvas.
  const sameLocalMap = primaryPin?.mapId > 0 && primaryPin.mapId !== 28 && primaryPin.mapId === previous?.mapId &&
    primaryPin.plane === previous.plane;
  if (sameLocalMap || (surface(previous) && surface(primaryPin) && previous.plane === primaryPin.plane)) {
    const b = compassBearing(previous, primaryPin);
    fromPrev = { ...b, summary: b.tiles ? `${b.arrow} ${b.dir} ~${b.tiles} tiles` : "● HERE" };
  }

  const nearestTeleports = findNearestTeleports(primaryPin);
  const codes = (step?.fairyCodes || []).map(code => lookupFairyRing(code)).filter(Boolean);
  const fairyRingInfo = [...new Map(codes.map(ring => [ring.code, ring])).values()];
  const guideTeleports = (step?.teleports || []).map(t => typeof t === "string" ? t : t?.label).filter(Boolean);
  const explicitRoute = fairyRingInfo[0] ? `Fairy Ring ${fairyRingInfo[0].code} — ${fairyRingInfo[0].name}` : guideTeleports[0];
  const routes = explicitRoute ? [explicitRoute] : nearestTeleports.slice(0, fromPrev ? 1 : 2).map(t => t.summary);
  const summaryLine = [...routes.map(route => `✦ ${route}`), fromPrev?.summary].filter(Boolean).join(" • ");
  return { primaryPin, fromPrev, nearestTeleports, fairyRingInfo, guideTeleports, summaryLine };
}
