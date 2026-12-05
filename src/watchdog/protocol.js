// Non-OCR digital pixel-beacon protocol between RS3's official Watchdog plugin
// (Mod.io 6397965) and Alt1/companion. Watchdog paints three tiny solid RGB
// rectangles on its full-screen clickthrough canvas when a real server event
// (CoordGrid, Inventory, GameMessage, EntitySpawn) fires:
//   Slot A: (MAGIC_A, stepIndex, kindCode)
//   Slot B: (MAGIC_B, 255 - stepIndex, 255 - kindCode)  [complement checksum]
//   Slot C: (MAGIC_C, questHi * 12, questLo * 12)       [quest pack ID: 441 distinct IDs]
// Decoded in <0.1 ms with zero OCR, zero API calls, DPI-scale tolerance (100%..200%),
// and cross-quest isolation.

export const MAGIC_A = 0xD1; // 209
export const MAGIC_B = 0x5A; // 90
export const MAGIC_C = 0x9C; // 156
export const COLOR_TOL = 5;
export const SUM_TOL = 8;
export const QUEST_COMPLETE_STEP = 255;

// Widely spaced kind codes (stride 32 >> 2 * COLOR_TOL) so small gamma/color
// shifts can never flip one kind into another.
export const TRIGGER_KIND = Object.freeze({
  LOCATION: 24,
  ITEM_GAIN: 56,
  ITEM_LOSS: 88,
  CHAT: 120,
  NPC_SPAWN: 152,
  NPC_KILL: 184,
});

export const TRIGGER_KIND_NAMES = Object.freeze({
  24: 'location',
  56: 'item_gain',
  88: 'item_loss',
  120: 'chat',
  152: 'npc_spawn',
  184: 'npc_kill',
});

// Quest pack ID quantization: 21x21 = 441 distinct IDs spaced by 12 (> 2 * COLOR_TOL)
// so ±5 color rounding can never misidentify a quest pack.
export const QUEST_ID_BUCKETS = 21;
export const QUEST_ID_STRIDE = 12;
export const QUEST_ID_MOD = QUEST_ID_BUCKETS * QUEST_ID_BUCKETS; // 441

// Three tiny top-left solid blocks on Watchdog's full-screen canvas.
// thickness=6 on a 10x10 outline produces a solid filled 10x10 square.
export const BEACON_SLOT_A = Object.freeze({ x: 4, y: 4, w: 10, h: 10, thickness: 6 });
export const BEACON_SLOT_B = Object.freeze({ x: 18, y: 4, w: 10, h: 10, thickness: 6 });
export const BEACON_SLOT_C = Object.freeze({ x: 32, y: 4, w: 10, h: 10, thickness: 6 });

// Capture region large enough to contain all 3 slots at 100%..200% Windows DPI scaling.
export const CAPTURE_REGION = Object.freeze({ x: 0, y: 0, w: 96, h: 36 });

const VALID_KINDS = Object.values(TRIGGER_KIND);

export function computeQuestPackId(questName) {
  const norm = String(questName || '')
    .replace(/\/Quick guide$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (!norm) return 0;
  let h = 0x811c9dc5;
  for (let i = 0; i < norm.length; i++) {
    h ^= norm.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % QUEST_ID_MOD;
}

export function encodeBeaconColors(stepIndex, kind, questId = 0) {
  const s = Math.max(0, Math.min(255, stepIndex | 0));
  const k = Math.max(0, Math.min(255, kind | 0));
  const q = ((questId | 0) % QUEST_ID_MOD + QUEST_ID_MOD) % QUEST_ID_MOD;
  const qHi = Math.floor(q / QUEST_ID_BUCKETS);
  const qLo = q % QUEST_ID_BUCKETS;
  return {
    colorA: { r: MAGIC_A, g: s, b: k, a: 255 },
    colorB: { r: MAGIC_B, g: 255 - s, b: 255 - k, a: 255 },
    colorC: { r: MAGIC_C, g: qHi * QUEST_ID_STRIDE, b: qLo * QUEST_ID_STRIDE, a: 255 },
  };
}

function patchColor(rgba, width, height, cx, cy, half) {
  if (cx - half < 0 || cy - half < 0 || cx + half >= width || cy + half >= height) return null;
  let rSum = 0, gSum = 0, bSum = 0, n = 0;
  let rMin = 255, rMax = 0, gMin = 255, gMax = 0, bMin = 255, bMax = 0;
  for (let y = cy - half; y <= cy + half; y++) {
    const row = y * width;
    for (let x = cx - half; x <= cx + half; x++) {
      const p = (row + x) * 4;
      const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
      rSum += r; gSum += g; bSum += b; n++;
      if (r < rMin) rMin = r; if (r > rMax) rMax = r;
      if (g < gMin) gMin = g; if (g > gMax) gMax = g;
      if (b < bMin) bMin = b; if (b > bMax) bMax = b;
    }
  }
  // Reject textured / noisy game pixels: a real Watchdog canvas rectangle is flat.
  if (rMax - rMin > 8 || gMax - gMin > 8 || bMax - bMin > 8) return null;
  return { r: Math.round(rSum / n), g: Math.round(gSum / n), b: Math.round(bSum / n) };
}

function decodeQuestChannel(v) {
  const bucket = Math.round(v / QUEST_ID_STRIDE);
  if (bucket < 0 || bucket >= QUEST_ID_BUCKETS) return null;
  if (Math.abs(v - bucket * QUEST_ID_STRIDE) > COLOR_TOL) return null;
  return bucket;
}

function matchTriple(colA, colB, colC) {
  if (!colA || !colB || !colC) return null;
  if (Math.abs(colA.r - MAGIC_A) > COLOR_TOL) return null;
  if (Math.abs(colB.r - MAGIC_B) > COLOR_TOL) return null;
  if (Math.abs(colC.r - MAGIC_C) > COLOR_TOL) return null;
  if (Math.abs((colA.g + colB.g) - 255) > SUM_TOL) return null;
  if (Math.abs((colA.b + colB.b) - 255) > SUM_TOL) return null;

  // Symmetric average cancels uniform brightness/gamma offsets cleanly.
  const stepIndex = Math.max(0, Math.min(255, Math.round((colA.g + (255 - colB.g)) / 2)));
  const symKind = Math.round((colA.b + (255 - colB.b)) / 2);

  let matchedKind = null;
  let matches = 0;
  for (const kind of VALID_KINDS) {
    if (Math.abs(symKind - kind) <= COLOR_TOL
      && Math.abs(colA.b - kind) <= COLOR_TOL
      && Math.abs(colB.b - (255 - kind)) <= COLOR_TOL) {
      matchedKind = kind;
      matches++;
    }
  }
  if (matches !== 1 || matchedKind === null) return null;

  const qHi = decodeQuestChannel(colC.g);
  const qLo = decodeQuestChannel(colC.b);
  if (qHi === null || qLo === null) return null;
  const questId = qHi * QUEST_ID_BUCKETS + qLo;

  return {
    stepIndex,
    kind: matchedKind,
    kindName: TRIGGER_KIND_NAMES[matchedKind] || 'unknown',
    questId,
    confidence: 1,
  };
}

// Fast DPI-tolerant scanner over the top-left capture patch.
// Checks exact 100% scale centers first, then scans 3x3 flat patches across the
// capture band so 125%/150%/175%/200% Windows DPI scaling works automatically.
export function decodeBeaconFromRgba(rgba, width, height) {
  width = width | 0;
  height = height | 0;
  if (!rgba || width < 40 || height < 12 || rgba.length < width * height * 4) return null;

  // Fast path: 100% scale centers of slots A (9,9), B (23,9), and C (37,9).
  const fastA = patchColor(rgba, width, height, 9, 9, 1);
  if (fastA && Math.abs(fastA.r - MAGIC_A) <= COLOR_TOL) {
    const fastB = patchColor(rgba, width, height, 23, 9, 1);
    const fastC = patchColor(rgba, width, height, 37, 9, 1);
    const hit = matchTriple(fastA, fastB, fastC);
    if (hit) return { ...hit, xA: 9, xB: 23, xC: 37, y: 9 };
  }

  // DPI-scaled scan: locate a flat 3x3 MAGIC_A block, then equally spaced MAGIC_B and MAGIC_C blocks on the same row.
  const maxY = Math.min(height - 2, 34);
  const maxXA = Math.min(width - 20, 36);
  for (let y = 3; y <= maxY; y += 2) {
    for (let xA = 3; xA <= maxXA; xA += 2) {
      const p = (y * width + xA) * 4;
      if (Math.abs(rgba[p] - MAGIC_A) > COLOR_TOL) continue;
      const colA = patchColor(rgba, width, height, xA, y, 1);
      if (!colA || Math.abs(colA.r - MAGIC_A) > COLOR_TOL) continue;
      const maxXB = Math.min(width - 10, xA + 34);
      for (let xB = xA + 8; xB <= maxXB; xB += 2) {
        const pb = (y * width + xB) * 4;
        if (Math.abs(rgba[pb] - MAGIC_B) > COLOR_TOL) continue;
        const colB = patchColor(rgba, width, height, xB, y, 1);
        if (!colB || Math.abs(colB.r - MAGIC_B) > COLOR_TOL) continue;
        const dx = xB - xA;
        // Slot C is spaced by the same dx from Slot B (allow ±2px rounding).
        for (const offset of [0, -1, 1, -2, 2]) {
          const xC = xB + dx + offset;
          if (xC < xB + 6 || xC >= width - 1) continue;
          const pc = (y * width + xC) * 4;
          if (Math.abs(rgba[pc] - MAGIC_C) > COLOR_TOL) continue;
          const colC = patchColor(rgba, width, height, xC, y, 1);
          const hit = matchTriple(colA, colB, colC);
          if (hit) return { ...hit, xA, xB, xC, y };
        }
      }
    }
  }
  return null;
}
