// Quest chain / unlock-impact planner over the wiki quest requirement graph
// (mergeQuestRequirements shape: { [normQuest]: { quests, partial, skills: [[skill, lvl]] } })
// and live WikiSync statuses ({ [normQuest]: 'COMPLETED' | 'STARTED' | 'NOT_STARTED' }).

import { normName } from '../parser/wikitext.js';

const hasOwn = Object.prototype.hasOwnProperty;
const RANK_DECAY = 25;

function reqOf(questReqs, nk) {
  const r = questReqs && hasOwn.call(questReqs, nk) ? questReqs[nk] : null;
  return {
    quests: (r && Array.isArray(r.quests)) ? r.quests : [],
    partial: (r && Array.isArray(r.partial)) ? r.partial : [],
    skills: (r && Array.isArray(r.skills)) ? r.skills : [],
  };
}

function statusOf(statuses, nk) {
  return statuses && hasOwn.call(statuses, nk) ? statuses[nk] : null;
}

function questKey(q) {
  if (!q) return '';
  return normName(String(q.name || q.title || '').replace(/\/Quick guide$/i, ''));
}

function lookupLevel(levels, skill) {
  if (!levels || typeof levels !== 'object') return null;
  const lower = String(skill).toLowerCase();
  const titled = lower.charAt(0).toUpperCase() + lower.slice(1);
  for (const k of [lower, titled]) if (typeof levels[k] === 'number') return levels[k];
  if (lower === 'constitution' || lower === 'hitpoints') {
    for (const k of ['constitution', 'Constitution', 'hitpoints', 'Hitpoints']) {
      if (typeof levels[k] === 'number') return levels[k];
    }
  }
  return null;
}

// Reverse graph: prereq -> quests that require it (full or partial).
function buildDependents(questReqs) {
  const deps = new Map();
  const add = (from, to) => {
    if (!from || from === to) return;
    if (!deps.has(from)) deps.set(from, new Set());
    deps.get(from).add(to);
  };
  for (const nk of Object.keys(questReqs || {})) {
    const r = reqOf(questReqs, nk);
    for (const p of r.quests) add(p, nk);
    for (const p of r.partial) add(p, nk);
  }
  return deps;
}

export function computeUnlockImpact(questReqs, statuses) {
  const deps = buildDependents(questReqs);
  const notDone = nk => statusOf(statuses, nk) !== 'COMPLETED';
  const keys = new Set(Object.keys(questReqs || {}));
  for (const [from, tos] of deps) { keys.add(from); for (const t of tos) keys.add(t); }

  const out = Object.create(null);
  for (const nk of keys) {
    const direct = [...(deps.get(nk) || [])].filter(notDone).sort();
    // BFS over the reverse graph; `seen` makes cycles terminate.
    const seen = new Set([nk]);
    const queue = [...(deps.get(nk) || [])];
    let transitive = 0;
    while (queue.length) {
      const cur = queue.shift();
      if (seen.has(cur)) continue;
      seen.add(cur);
      if (notDone(cur)) transitive++;
      for (const next of deps.get(cur) || []) if (!seen.has(next)) queue.push(next);
    }
    out[nk] = { direct: direct.length, transitive, unlocks: direct };
  }
  return out;
}

export function recommendNextQuests({ questIndex, questReqs, statuses, eligible, optimalRank, limit = 5 } = {}) {
  const impact = computeUnlockImpact(questReqs, statuses);
  const seen = new Set();
  const candidates = [];
  for (const q of Array.isArray(questIndex) ? questIndex : []) {
    const nk = questKey(q);
    if (!nk || seen.has(nk)) continue;
    seen.add(nk);
    const st = statusOf(statuses, nk);
    if (st === 'COMPLETED' || st === 'STARTED') continue;
    if (!eligible || eligible[nk] !== true) continue;
    const rank = optimalRank && typeof optimalRank[nk] === 'number' ? optimalRank[nk] : null;
    const imp = impact[nk] || { direct: 0, transitive: 0 };
    candidates.push({ q, nk, rank, direct: imp.direct, transitive: imp.transitive });
  }
  if (!candidates.length) return [];

  // Composite: optimal-order closeness to the best ready rank (0.6, decays e-fold per
  // RANK_DECAY ranks) + log-scaled transitive unlocks (0.4). Big unlock impact can
  // overtake a small optimal-order gap but never a large one; unranked quests get 0.
  const minRank = Math.min(...candidates.map(c => c.rank ?? Infinity));
  const maxT = Math.max(0, ...candidates.map(c => c.transitive));
  for (const c of candidates) {
    const rankScore = c.rank !== null ? Math.exp(-(c.rank - minRank) / RANK_DECAY) : 0;
    const impactScore = maxT > 0 ? Math.log1p(c.transitive) / Math.log1p(maxT) : 0;
    c.score = 0.6 * rankScore + 0.4 * impactScore;
  }
  candidates.sort((a, b) => (b.score - a.score)
    || ((a.rank ?? Infinity) - (b.rank ?? Infinity))
    || (b.transitive - a.transitive)
    || String(a.q.title || a.q.name).localeCompare(String(b.q.title || b.q.name)));

  return candidates.slice(0, Math.max(0, limit | 0)).map(c => {
    const parts = [];
    if (c.transitive > 0) parts.push(`unlocks ${c.transitive} quest${c.transitive === 1 ? '' : 's'}`);
    if (c.rank !== null) parts.push(`#${c.rank + 1} optimal`);
    return {
      title: c.q.title || c.q.name,
      name: c.q.name || String(c.q.title || '').replace(/\/Quick guide$/i, ''),
      optimalRank: c.rank,
      directUnlocks: c.direct,
      transitiveUnlocks: c.transitive,
      reason: parts.length ? parts.join(' · ') : 'ready now',
    };
  });
}

function isReady(nk, questReqs, statuses, levels) {
  const st = statusOf(statuses, nk);
  if (st === 'COMPLETED') return false;
  if (st === 'STARTED') return true;
  const r = reqOf(questReqs, nk);
  if (r.quests.some(p => statusOf(statuses, p) !== 'COMPLETED')) return false;
  if (r.partial.some(p => { const s = statusOf(statuses, p); return s !== 'STARTED' && s !== 'COMPLETED'; })) return false;
  let unknownSkill = false;
  for (const [skill, need] of r.skills) {
    const have = lookupLevel(levels, skill);
    if (typeof have === 'number') {
      if (have < need) return false;
    } else {
      unknownSkill = true;
    }
  }
  return unknownSkill ? null : true;
}

export function buildPrerequisiteChain(targetName, { questIndex, questReqs, statuses, levels } = {}) {
  const norm = normName(String(targetName || '').replace(/\/Quick guide$/i, ''));
  if (!norm || !questReqs || typeof questReqs !== 'object' || !Object.keys(questReqs).length) return null;
  const byKey = new Map();
  for (const q of Array.isArray(questIndex) ? questIndex : []) {
    const k = questKey(q);
    if (k && !byKey.has(k)) byKey.set(k, q);
  }
  if (!byKey.has(norm) && !hasOwn.call(questReqs, norm)) return null;
  const describe = nk => {
    const q = byKey.get(nk);
    const name = q ? (q.name || String(q.title || '').replace(/\/Quick guide$/i, '')) : (nk === norm ? String(targetName || '').replace(/\/Quick guide$/i, '') : nk);
    return { title: q ? (q.title || name) : name, name, norm: nk };
  };

  // DFS post-order = topological order (prereqs first). `state` breaks cycles:
  // 1 = on stack (back edge skipped), 2 = finished.
  const state = new Map();
  const order = [];
  const prereqNodes = new Set();
  const visit = nk => {
    state.set(nk, 1);
    const r = reqOf(questReqs, nk);
    const edges = [...r.quests.map(p => [p, false]), ...r.partial.map(p => [p, true])];
    for (const [p, partial] of edges) {
      if (!p || p === nk) continue;
      // A partial requirement is already satisfied once the quest is started.
      if (partial && statusOf(statuses, p) === 'STARTED') continue;
      prereqNodes.add(p);
      if (!state.has(p)) visit(p);
    }
    state.set(nk, 2);
    order.push(nk);
  };
  if (norm) visit(norm);
  prereqNodes.delete(norm);

  const remainingSet = new Set(order.filter(nk => statusOf(statuses, nk) !== 'COMPLETED'));
  const depth = new Map();
  for (const nk of order) {
    if (!remainingSet.has(nk)) continue;
    const r = reqOf(questReqs, nk);
    let d = 0;
    for (const p of [...r.quests, ...r.partial]) {
      if (remainingSet.has(p) && depth.has(p)) d = Math.max(d, depth.get(p) + 1);
    }
    depth.set(nk, d);
  }
  const position = new Map(order.map((nk, i) => [nk, i]));
  const remainingQuests = [...remainingSet]
    .sort((a, b) => (depth.get(a) - depth.get(b)) || (position.get(a) - position.get(b)))
    .map(nk => ({
      ...describe(nk),
      status: statusOf(statuses, nk) || 'NOT_STARTED',
      eligible: isReady(nk, questReqs, statuses, levels),
      depth: depth.get(nk),
    }));
  // Guarantee the target closes the chain even if a cycle flattened its depth.
  const ti = remainingQuests.findIndex(q => q.norm === norm);
  if (ti >= 0 && ti !== remainingQuests.length - 1) remainingQuests.push(remainingQuests.splice(ti, 1)[0]);

  const needBySkill = new Map();
  for (const q of remainingQuests) {
    for (const [skill, need] of reqOf(questReqs, q.norm).skills) {
      const key = String(skill).toLowerCase();
      if (!(needBySkill.get(key) >= need)) needBySkill.set(key, need);
    }
  }
  const missingSkills = [];
  for (const [skill, need] of needBySkill) {
    const have = lookupLevel(levels, skill);
    if (typeof have === 'number') {
      if (have < need) missingSkills.push({ skill, have, need, delta: need - have });
    } else {
      missingSkills.push({ skill, have: null, need, delta: null });
    }
  }
  missingSkills.sort((a, b) => ((b.delta ?? -1) - (a.delta ?? -1)) || a.skill.localeCompare(b.skill));

  let alreadyDoneCount = 0;
  for (const nk of prereqNodes) if (statusOf(statuses, nk) === 'COMPLETED') alreadyDoneCount++;

  return {
    target: describe(norm),
    remainingQuests,
    missingSkills,
    alreadyDoneCount,
    canStartChain: remainingQuests.length > 0 && remainingQuests[0].eligible === true,
  };
}
