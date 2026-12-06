// Fast, dependency-free fuzzy quest search & ranking (zero DOM).
// Handles exact/prefix (ignoring leading "The" and punctuation), acronyms
// ("rotm", "wgs", "rfd", "dt", "ttas"), multi-word partials ("temple senn"),
// ordered subsequences, and 1-2 character typos ("sennisten", "plauges end").

function clean(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function stripThe(s) {
  return s.replace(/^the\s+/, '');
}

// Bounded Damerau-Levenshtein (optimal string alignment) returning maxDist+1 when exceeded.
function editDistance(a, b, maxDist) {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (a === b) return 0;
  let prev2 = null;
  let prev = new Array(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    const cur = new Array(lb + 1);
    cur[0] = i;
    let rowMin = cur[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (prev2 && i > 1 && j > 1 && ca === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === b.charCodeAt(j - 1)) {
        v = Math.min(v, prev2[j - 2] + 1);
      }
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > maxDist) return maxDist + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[lb];
}

export function prepareQuest(name) {
  const norm = clean(name);
  const noThe = stripThe(norm);
  const words = norm ? norm.split(' ') : [];
  const wordsNoThe = noThe ? noThe.split(' ') : [];
  const initials = words.map(w => w[0] || '').join('');
  const initialsNoThe = wordsNoThe.map(w => w[0] || '').join('');
  const compact = norm.replace(/ /g, '');
  return { norm, noThe, words, wordsNoThe, initials, initialsNoThe, compact };
}

function subsequenceScore(queryCompact, targetNorm) {
  if (queryCompact.length < 3) return 0;
  let qi = 0;
  let score = 0;
  let prevMatch = -2;
  let firstMatch = -1;
  let lastMatch = -1;
  for (let ti = 0; ti < targetNorm.length && qi < queryCompact.length; ti++) {
    if (targetNorm[ti] === ' ') continue;
    if (targetNorm[ti] === queryCompact[qi]) {
      if (firstMatch < 0) firstMatch = ti;
      lastMatch = ti;
      const atBoundary = ti === 0 || targetNorm[ti - 1] === ' ';
      const consecutive = ti === prevMatch + 1;
      score += atBoundary ? 18 : consecutive ? 14 : 4;
      prevMatch = ti;
      qi++;
    }
  }
  if (qi < queryCompact.length) return 0;
  const span = lastMatch - firstMatch + 1;
  const density = queryCompact.length / Math.max(1, span);
  // Require reasonable density or strong boundary hits so random scattered letters don't match.
  if (density < 0.35 && score < queryCompact.length * 10) return 0;
  return 320 + Math.min(180, Math.round(score + density * 60));
}

export function fuzzyScoreName(query, name) {
  const q = clean(query);
  if (!q) return 0;
  const t = typeof name === 'object' && name && name.norm !== undefined ? name : prepareQuest(name);
  if (!t.norm) return 0;
  const qNoThe = stripThe(q);
  const lenPenalty = Math.min(40, Math.max(0, t.norm.length - q.length) * 0.5);

  // 1. Exact normalized match (ignores punctuation & optional leading "The")
  if (t.norm === q || t.noThe === q || (qNoThe && t.noThe === qNoThe)) {
    return 1000 - (t.norm === q ? 0 : 5);
  }

  // 2. Prefix match (with or without leading "The")
  if (t.norm.startsWith(q) || t.noThe.startsWith(q) || (qNoThe && qNoThe.length >= 2 && t.noThe.startsWith(qNoThe))) {
    return Math.round(920 - lenPenalty);
  }

  // 3. Acronym / initials match ("rotm", "wgs", "rfd", "dt", "ttas", "tas")
  const qTokens = q.split(' ');
  if (qTokens.length === 1 && q.length >= 2 && q.length <= 8) {
    if (t.initials === q || t.initialsNoThe === q) return 860 - Math.min(20, t.words.length);
    if (q.length >= 3 && (t.initials.startsWith(q) || t.initialsNoThe.startsWith(q))) return 740 - Math.min(20, t.words.length);
  }

  // 4. Direct substring match
  const subIdx = t.norm.indexOf(q);
  if (subIdx >= 0) {
    const boundary = subIdx === 0 || t.norm[subIdx - 1] === ' ';
    return Math.round((boundary ? 820 : 760) - lenPenalty);
  }

  // 5. Multi-token / typo-tolerant word match
  let tokenSum = 0;
  let lastWordIdx = -1;
  let inOrder = true;
  let allMatched = true;
  for (const tok of qTokens) {
    let bestTok = 0;
    let bestIdx = -1;
    for (let wi = 0; wi < t.words.length; wi++) {
      const w = t.words[wi];
      let s = 0;
      if (w === tok) s = 100;
      else if (w.startsWith(tok)) s = 88 - Math.min(18, w.length - tok.length);
      else if (tok.length >= 3 && w.includes(tok)) s = 72;
      else if (tok.length >= 4) {
        const maxD = tok.length >= 7 ? 2 : 1;
        const d = editDistance(tok, w, maxD);
        if (d <= maxD) s = 68 - d * 14;
        else if (w.length > tok.length + 1) {
          // Typo inside prefix of a longer word (e.g. "sennist" vs "senntisten")
          const dp = editDistance(tok, w.slice(0, tok.length + 1), 1);
          if (dp <= 1) s = 56;
        }
      }
      if (s > bestTok) { bestTok = s; bestIdx = wi; }
    }
    if (bestTok <= 0) { allMatched = false; break; }
    if (bestIdx < lastWordIdx) inOrder = false;
    lastWordIdx = bestIdx;
    tokenSum += bestTok;
  }
  if (allMatched && qTokens.length > 0) {
    const avg = tokenSum / qTokens.length;
    return Math.round(520 + avg * 2.2 + (inOrder ? 35 : 0) - lenPenalty * 0.6);
  }

  // 6. Whole-query edit distance (catches dropped space or 1-2 char typo on full phrase)
  const qCompact = q.replace(/ /g, '');
  if (qCompact.length >= 5) {
    const maxD = qCompact.length >= 9 ? 2 : 1;
    const dFull = Math.min(editDistance(q, t.norm, maxD), editDistance(q, t.noThe, maxD));
    if (dFull <= maxD) return Math.round(640 - dFull * 45);
    const dComp = editDistance(qCompact, t.compact, maxD);
    if (dComp <= maxD) return Math.round(600 - dComp * 45);
  }

  // 7. Ordered subsequence match (e.g. "sntstn" -> "Senntisten", "tmplat" -> "Temple at")
  return subsequenceScore(qCompact, t.norm);
}

/**
 * Rank a list of quest objects ({ title, name, status?, ... }) against a fuzzy query.
 * Unfinished quests get a small tie-break boost when preferUnfinished is true.
 */
export function fuzzySearchQuests(questList, query, { limit = 8, preferUnfinished = false, statusOf = null } = {}) {
  const q = clean(query);
  if (!q || !Array.isArray(questList) || !questList.length) return [];
  const hits = [];
  for (let i = 0; i < questList.length; i++) {
    const item = questList[i];
    if (!item) continue;
    const label = item.name || String(item.title || '').replace(/\/Quick guide$/i, '');
    const score = fuzzyScoreName(q, label);
    if (score <= 0) continue;
    const st = statusOf ? statusOf(item) : item.status;
    const isDone = st === 'done' || st === 'COMPLETED';
    // Small unfinished preference (never overrides an exact match on a completed quest).
    const adj = preferUnfinished && !isDone && score < 995 ? score + 22 : score;
    hits.push({ quest: item, name: label, score: adj, rawScore: score, index: i });
  }
  hits.sort((a, b) => (b.score - a.score)
    || (b.rawScore - a.rawScore)
    || (a.name.length - b.name.length)
    || a.name.localeCompare(b.name));
  return limit > 0 ? hits.slice(0, limit) : hits;
}

/**
 * Compute [start, end] highlight intervals on the original display string for safe DOM rendering.
 */
export function fuzzyHighlightRanges(display, query) {
  const text = String(display || '');
  const q = clean(query);
  if (!text || !q) return [];
  const lower = text.toLowerCase();

  // Direct substring highlight when present
  const direct = lower.indexOf(q);
  if (direct >= 0) return [[direct, direct + q.length]];

  // Highlight each matching token in the original text
  const ranges = [];
  for (const tok of q.split(' ')) {
    if (!tok) continue;
    const idx = lower.indexOf(tok);
    if (idx >= 0) ranges.push([idx, idx + tok.length]);
  }
  if (!ranges.length) {
    // Subsequence character highlight fallback (skip punctuation in query)
    const qc = q.replace(/ /g, '');
    let qi = 0;
    for (let i = 0; i < lower.length && qi < qc.length; i++) {
      if (lower[i] === qc[qi]) {
        ranges.push([i, i + 1]);
        qi++;
      }
    }
  }
  if (!ranges.length) return [];
  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [ranges[0].slice()];
  for (let i = 1; i < ranges.length; i++) {
    const prev = merged[merged.length - 1];
    if (ranges[i][0] <= prev[1]) prev[1] = Math.max(prev[1], ranges[i][1]);
    else merged.push(ranges[i].slice());
  }
  return merged;
}
