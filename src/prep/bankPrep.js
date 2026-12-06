// 1-click bank prep: quest item list -> RuneQL query, Advanced Bank Search
// share code, and a live GE shopping list. Pure, no DOM.
//
// Syntax sources (verified against the live Bolt plugins):
//   RuneQL 6464301 resources/lib/query/lexer.lua + compiler.lua (Lucene classic):
//     `"..."` phrases take `\` escapes; `name:"x"` matches the word sequence x
//     (case-insensitive, letters/digits only); `name:["x" TO "x"]` is an exact
//     whole-name match; OR joins clauses.
//   Advanced Bank Search 6464299 resources/search/query_builder.lua quote() and
//     the "has phrase" rule (`name:"x"`, groups joined by " OR " for match=any),
//     and resources/search/query_code.lua (format/version, 40-byte names,
//     9,999-byte expressions and import box, max 6 visual builder rules).
import { groupQuestItems } from "../parser/items.js";

export const ABS_FORMAT = "advancedbanksearch-queries";
export const ABS_VERSION = 1;
export const ABS_NAME_MAX_BYTES = 40;
export const ABS_INPUT_LIMIT = 9999;
export const ABS_MAX_BUILDER_RULES = 6;
export const BUILDER_TEXT_MAX = 100;

const GROUPS = ["required", "teleports", "combat", "recommended"];
const RANK = { required: 0, teleports: 1, combat: 2, recommended: 3 };

const SKILLS = new Set(("attack strength defence defense constitution hitpoints ranged prayer magic cooking woodcutting " +
  "fletching fishing firemaking crafting smithing mining herblore agility thieving slayer farming runecrafting " +
  "hunter construction summoning dungeoneering divination invention archaeology necromancy combat quest points").split(" "));

// Category words and prose that are not a specific item you can withdraw.
const PROSE = [
  /^none\b/,
  /^(?:good |some |any |high[- ]healing |plenty of )?food\b/,
  /^(?:melee |ranged |magic |necromancy |good |decent |some |any |your best )?(?:combat )?(?:gear|equipment|armou?r|weapons?|shield)s?$/,
  /^combat (?:gear|equipment|stats?|supplies|items)$/,
  /^(?:some |a few |any )?(?:prayer |stat[- ]?boosting |restore |combat )?potions$/,
  /^runes?(?: for\b|$)/,
  /^teleports?(?: to\b|$)|^teleportation\b|^(?:any |a )?(?:means of )?teleport(?:ation)? methods?$/,
  /^(?:stat |stat-)?boosts?$/,
  /^(?:the )?(?:ability|access|completion|completed|started|partial completion) (?:of|to)\b/,
  /^level \d+/,
  /^(?:an? )?(?:empty )?inventory (?:space|slots?)\b|^\d+ (?:free )?(?:inventory )?(?:spaces?|slots?)$/,
  /^items? (?:obtained|needed|from)\b/,
];

const NAME_LIMITS = /[\u0000-\u001f\u007f]/g;
const bytes = s => new TextEncoder().encode(s).length;
const lower = s => String(s ?? "").trim().toLowerCase();

function checkedSet(checked) {
  const out = new Set();
  if (!checked) return out;
  if (typeof checked === "string") out.add(lower(checked));
  else if (Array.isArray(checked) || checked instanceof Set) for (const k of checked) out.add(lower(k));
  else if (typeof checked === "object") for (const [k, v] of Object.entries(checked)) if (v) out.add(lower(k));
  return out;
}

function toNumber(s) { return Number(String(s).replace(/,/g, "")); }

// "6 Clay" | "2x Rope" | "3-5 Super restore" | "Rope x2" | "Coins (x500)" -> { name, qty, dose }
export function parseItemText(text) {
  let s = String(text ?? "").replace(NAME_LIMITS, " ").replace(/\s+/g, " ").trim();
  let qty = 0;
  const lead = /^(\d[\d,]*)(?:\s*[-–—]\s*(\d[\d,]*))?/.exec(s);
  if (lead) {
    // "2x Rope", "2 x Rope", "2×Rope", "6 Clay" — but "1 Xeric's talisman" keeps its X.
    const sep = /^(?:[x×*]\s*|\s*×\s*|\s+[x*]\s+|\s+)(?=\S)/i.exec(s.slice(lead[0].length));
    if (sep) {
      qty = Math.max(toNumber(lead[1]), toNumber(lead[2] || 0));
      s = s.slice(lead[0].length + sep[0].length);
    }
  }
  const trail = /^(.+?)(?:\s*\(\s*[x×]\s*(\d[\d,]*)\s*\)|\s+x\s*(\d[\d,]*)|\s*×\s*(\d[\d,]*))$/i.exec(s);
  if (trail) { qty = Math.max(qty, toNumber(trail[2] || trail[3] || trail[4])); s = trail[1]; }
  // "(4)" right after the name is a potion dose — kept only for GE lookups.
  const doseMatch = /^([^()]+?)\s*\((\d)\)/.exec(s);
  const dose = doseMatch ? doseMatch[1].trim() + " (" + doseMatch[2] + ")" : null;
  const name = s.replace(/\([^)]*\)|\[[^\]]*\]/g, " ").replace(/\s+/g, " ").replace(/^[\s,;:.\-–]+|[\s,;:.\-–]+$/g, "").trim();
  return { name, qty: Number.isFinite(qty) && qty > 0 ? qty : 1, dose };
}

export function isProse(name) {
  const key = lower(name);
  if (!key || !/[a-z0-9]/i.test(key)) return true;
  if (SKILLS.has(key)) return true;
  if (key.split(/\s+/).length > 6) return true;
  return PROSE.some(re => re.test(key));
}

function bucketsOf(guide) {
  if (Array.isArray(guide)) return { required: guide };
  if (!guide || typeof guide !== "object") return {};
  if (guide.sections || guide.details) return groupQuestItems(guide);
  return guide; // already grouped buckets
}

/**
 * Bank-prep items from a parsed guide, grouped buckets, or a plain list.
 * Items "obtained during" the quest are excluded — you cannot bank-prep them.
 */
export function extractPrepItems(guide, checkedItems = {}) {
  const buckets = bucketsOf(guide);
  const ticks = checkedSet(checkedItems);
  const byKey = new Map();
  for (const group of GROUPS) {
    for (const entry of Array.isArray(buckets[group]) ? buckets[group] : []) {
      if (!entry) continue;
      const rawText = String(typeof entry === "string" ? entry : entry.label || entry.text || entry.name || "").trim();
      const parsed = parseItemText(typeof entry === "string" ? entry : entry.name || rawText);
      const fromLabel = typeof entry === "string" ? null : parseItemText(rawText);
      const qty = Math.max(parsed.qty, Number(entry.qty) || 1, fromLabel?.qty || 1);
      const name = parsed.name;
      if (isProse(name)) continue;
      const dose = parsed.dose || fromLabel?.dose || null;
      const key = (dose || name).toLowerCase();
      const checked = [rawText, name, dose, entry.name, entry.label, entry.page].some(k => k && ticks.has(lower(k)));
      const prior = byKey.get(key);
      if (prior) {
        prior.qty = Math.max(prior.qty, qty);
        if (RANK[group] < RANK[prior.group]) prior.group = group;
        prior.checked = prior.checked || checked;
        prior.dose ||= dose;
        continue;
      }
      byKey.set(key, { name, rawText, qty, group, checked, dose, page: typeof entry === "object" ? entry.page || null : null });
    }
  }
  const all = [...byKey.values()].sort((a, b) => RANK[a.group] - RANK[b.group]);
  const missing = all.filter(it => !it.checked);
  return { all, missing, checkedCount: all.length - missing.length, totalCount: all.length };
}

const itemsOf = items => Array.isArray(items) ? items : Array.isArray(items?.missing) ? items.missing : [];

// query_builder.lua quote(): escape backslash and double quote, wrap in quotes.
export function quoteRuneQl(text) {
  return '"' + String(text).replace(/[\\"]/g, "\\$&") + '"';
}

/**
 * Plan a RuneQL OR-query over item names, dropping items that would push it
 * past maxBytes. mode "phrase" (default, ABS "has phrase": also matches doses
 * and variants) or "exact" (whole-name range match).
 */
export function planRuneQlQuery(items, { maxBytes = ABS_INPUT_LIMIT, mode = "phrase" } = {}) {
  const seen = new Set();
  const clauses = [], included = [], omitted = [];
  let size = 0;
  for (const it of itemsOf(items)) {
    const name = String(typeof it === "string" ? it : it?.name ?? "").replace(NAME_LIMITS, " ").replace(/\s+/g, " ").trim();
    const key = name.toLowerCase();
    // RuneQL only indexes letters and digits; a phrase without either never matches.
    if (!name || !/[\p{L}\p{N}]/u.test(name) || seen.has(key)) continue;
    seen.add(key);
    const quoted = quoteRuneQl(name);
    const clause = mode === "exact" ? "name:[" + quoted + " TO " + quoted + "]" : "name:" + quoted;
    const add = bytes(clause) + (clauses.length ? 4 : 0);
    if (size + add > maxBytes) { omitted.push(name); continue; }
    size += add;
    clauses.push(clause);
    included.push(name);
  }
  return { query: clauses.join(" OR "), included, omitted };
}

export function buildRuneQlQuery(items, options) {
  return planRuneQlQuery(items, options).query;
}

// Trim to at most maxBytes of UTF-8 without splitting a code point.
function clipBytes(text, maxBytes) {
  let out = "";
  for (const ch of text) {
    if (bytes(out + ch) > maxBytes) break;
    out += ch;
  }
  return out.trim();
}

export function absQueryName(questName) {
  const base = String(questName ?? "").replace(/\/Quick guide$/i, "").replace(NAME_LIMITS, " ").replace(/\s+/g, " ").trim() || "Quest";
  const suffix = " prep";
  return bytes(base + suffix) <= ABS_NAME_MAX_BYTES ? base + suffix : clipBytes(base, ABS_NAME_MAX_BYTES);
}

function absCode(name, query, names) {
  const record = { name, query };
  // Visual builder metadata only when query_builder.Build() would regenerate
  // this exact text (≤6 "has phrase" rules), so it opens in the visual editor.
  if (names && names.length <= ABS_MAX_BUILDER_RULES && names.every(n => n.length <= BUILDER_TEXT_MAX)) {
    record.builder = { match: "any", rules: names.map(value => ({ field: "name", operator: "phrase", value })) };
  }
  return JSON.stringify({ format: ABS_FORMAT, version: ABS_VERSION, queries: [record], folders: [], order: [{ kind: "query", name }] });
}

/**
 * Advanced Bank Search v1 share code (paste into Advanced Bank Search -> Import).
 * The whole code stays within the 9,999-byte import box; items that do not fit
 * are dropped from the end. Returns "" when no item can be searched.
 */
export function planAdvancedBankSearchCode(questName, items, { mode = "phrase" } = {}) {
  const name = absQueryName(questName);
  const overhead = bytes(absCode(name, "", null));
  // JSON escaping can double quotes/backslashes; plan, then shrink until it fits.
  let budget = ABS_INPUT_LIMIT - overhead;
  for (;;) {
    const plan = planRuneQlQuery(items, { maxBytes: Math.max(0, budget), mode });
    if (!plan.query) return { code: "", name, included: [], omitted: plan.omitted };
    const code = absCode(name, plan.query, mode === "phrase" ? plan.included : null);
    if (bytes(code) <= ABS_INPUT_LIMIT) return { code, name, included: plan.included, omitted: plan.omitted };
    budget -= bytes(code) - ABS_INPUT_LIMIT;
  }
}

export function buildAdvancedBankSearchCode(questName, items, options) {
  return planAdvancedBankSearchCode(questName, items, options).code;
}

export function formatGp(n) {
  let v = Math.round(Number(n) || 0);
  const sign = v < 0 ? "-" : "";
  v = Math.abs(v);
  if (v < 1000) return sign + v + " gp";
  const units = [[1e3, "k"], [1e6, "M"], [1e9, "B"]];
  for (let i = 0; i < units.length; i++) {
    const [size, unit] = units[i];
    const x = v / size;
    const shown = Number(x.toFixed(x >= 100 ? 0 : x >= 10 ? 1 : 2));
    // 999,999 would round to "1000k": promote to the next unit instead.
    if (shown >= 1000 && i < units.length - 1) continue;
    return sign + shown + unit + " gp";
  }
}

// Weird Gloop maps look like { "Clay": { price: 110, ... } } or { "Clay": 110 }.
function priceOf(entry) {
  const p = typeof entry === "number" ? entry : entry && typeof entry === "object" ? entry.price ?? entry.value : null;
  if (p == null || p === "") return null;
  const v = Number(p);
  return Number.isFinite(v) && v >= 0 ? v : null;
}

export function buildShoppingList(items, gePrices = {}) {
  const prices = gePrices && typeof gePrices === "object" ? gePrices : {};
  const folded = new Map();
  for (const [k, v] of Object.entries(prices)) folded.set(k.toLowerCase(), v);
  const lookup = name => {
    if (!name) return null;
    if (Object.prototype.hasOwnProperty.call(prices, name)) { const p = priceOf(prices[name]); if (p != null) return p; }
    const hit = folded.get(name.toLowerCase());
    return hit === undefined ? null : priceOf(hit);
  };
  let totalGp = 0, tradeableCount = 0, untradeableCount = 0;
  const rows = itemsOf(items).map(it => {
    const name = typeof it === "string" ? parseItemText(it).name : it.name;
    const qty = Math.max(1, Number(it.qty) || 1);
    let unitPrice = lookup(it.dose) ?? lookup(name);
    if (unitPrice == null && /^coins?$/i.test(name)) unitPrice = 1;
    const tradeable = unitPrice != null;
    const lineTotal = tradeable ? unitPrice * qty : 0;
    const checked = !!it.checked;
    if (tradeable) { tradeableCount++; if (!checked) totalGp += lineTotal; } else untradeableCount++;
    return { name, dose: it.dose || null, rawText: it.rawText ?? (typeof it === "string" ? it : name), qty, group: it.group || "required", checked, unitPrice, lineTotal, tradeable };
  });
  return { rows, totalGp, totalFormatted: formatGp(totalGp), tradeableCount, untradeableCount };
}
