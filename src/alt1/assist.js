import { ALT1_COLORS, mixColor } from "../palette.js";
import { detectQuestEventFromLine } from "./autoQuestDetect.js";
import { stepKey } from "../parser/tasks.js";
import { cleanNpcNames, createProgressEngine, matchDialogueLookahead, matchChatLookahead, matchJournalObjective } from "./progressEngine.js";
const HL_BRIGHT = ALT1_COLORS.hlBright ?? mixColor(56,189,248);
const HL_INNER = ALT1_COLORS.hlInner ?? mixColor(245,184,65);
const HL_DIM = mixColor(12,24,38);
export function autoTickBlockedBySubs(step, subDone) {
	return (step.subs || step.sub || []).some(function (sub, k) { return sub.chat && !subDone(k); });
}

// What a step says to get, from its own words: "steal a cowbell from a
// dairy cow" -> ["cowbell"], "pick up the key" -> ["key"].
const GET_VERBS = /\b(?:steal|get|obtain|receive|find|buy|collect|take|grab|pick up|mine|loot|gather|craft|make|smith|smelt|cook|brew|fletch|search [^.,;]+? for)\s+(?:an?\s+|the\s+|some\s+|\d+\s+)?([a-z' -]+?)(?=\s+(?:from|in|at|to|for|by|with|off|on|near|via|and|then|using|until|so)\b|[.,;:(]|$)/gi;
export function stepGetNames(step) {
	var names = [], m, text = String(step && step.text || "").replace(/\([^)]*\)/g, " ");
	GET_VERBS.lastIndex = 0;
	while ((m = GET_VERBS.exec(text))) {
		var name = m[1].trim().toLowerCase().replace(/(?<!s)s$/, "");
		if (name.length >= 3 && name.split(" ").length <= 4 && !/^(?:to|back|there|caught|rid|it|them|up)\b/.test(name)) names.push(name);
	}
	return names;
}

// Did this chat line say you got something the step asks for? "You steal
// a cowbell." on Cold War's cowbell step -> "cowbell". Only lines in the
// player's own voice, and not "You need a cowbell". Returns the item or null.
export function chatGotItem(step, line) {
	return matchTrigger(step, line, "getItems");
}

// Extract the named person from the guide's instruction. This is only a
// safety gate for dialogue matching and Auto mode: a readable, conflicting
// dialogue title must not be accepted as this step's conversation.
// "Talk to him again for the Translation." names nobody (a pronoun), and
// "Return to Asgarnia Smith with the book." names "Asgarnia Smith": the
// trailing clause is what you do there, not part of the name.
export function npcNamesForText(text) {
	return cleanNpcNames({ text: text || "" });
}

export function normNpcName(name) {
	return (name || "").toLowerCase()
		.replace(/^(the\s+)?/, "")
		.replace(/\b(?:king|captain|lieutenant)\s+/g, "")
		.replace(/[^a-z0-9 ]+/g, " ")
		.replace(/\s+/g, " ").trim();
}

export function dialogTitleConflicts(target, title) {
	var names = (target && target.npcNames) || [];
	var got = normNpcName(title);
	// DialogReader returns "choose an option" on some skins; that is not
	// an NPC identity, so preserve Auto's normal behaviour in that case.
	if (!names.length || !got || /choose|option/.test(got)) return false;
	return !names.some(function (name) {
		var want = normNpcName(name);
		return want && (want === got || want.indexOf(got) !== -1 || got.indexOf(want) !== -1);
	});
}

// Dialogue targets for a step, sub-steps FIRST: a conversation that
// matches a sub belongs to that sub. The parent's chat often ends in
// "Any", which would otherwise claim every conversation as parent
// evidence and (via setDone's cascade) sweep unticked subs done.
export function assistTargets(step, subDone) {
	var targets = [];
	(step.subs || step.sub || []).forEach(function (sub, k) {
		if (sub.chat && !subDone(k)) {
			targets.push({ chat: sub.chat, subIndex: k, label: sub.text, optionKey: "sub:" + k,
				npcNames: sub.npcNames || npcNamesForText(sub.text) });
		}
	});
	if (step.chat) targets.push({ chat: step.chat, subIndex: null, label: step.text, optionKey: "parent",
		npcNames: step.npcNames || npcNamesForText(step.text) });
	return targets;
}

export function countMatchedCandidates(chatField, opts) {
	var n = 0;
	chatField.split(" / ").forEach(function (cand) {
		cand = cand.trim();
		if (/^any$/i.test(cand)) return;
		// Only text candidates whose number also agrees with the matched
		// option's position count. Bare numbers never do: "1 / 1 / 1 / 4"
		// is successive screens of ONE conversation, not options to try
		// separately, so they must not raise the conversations-required
		// count — and neither may chain remnants for later screens.
		if (bestOptionFor(cand, opts)) n++;
	});
	return n;
}

// How many SEPARATE conversations a step needs before auto-tick, decided
// from the guide text alone. Almost always 1: a single conversation walks
// through as many option-screens as it likes (Rune Mysteries' Ellaron:
// "2 .../3 .../3 .../3 .../2 ..." is five picks in ONE talk). The only
// exception is a step that enumerates every option of ONE screen and
// wants each tried in its own conversation — Soul Searching's
// "1 Convince / 2 Persuade. / 3 Threaten." Those candidates are numbered
// exactly 1..N with no repeats, which is the signature we key on;
// repeated or offset numbers mean sequential screens of one conversation.
export function requiredConversations(chatField) {
	var nums = [];
	chatField.split(" / ").forEach(function (cand) {
		cand = cand.trim();
		if (!cand || /^any$/i.test(cand)) return;
		var m = /^(\d)[.)]?/.exec(cand);
		nums.push(m ? +m[1] : 0);
	});
	if (nums.length < 2) return 1;
	// Listed in screen order, 1..N. Out of order ("2 Buy a drink / 1 Buy a
	// beer", Desert Treasure's bartender) is two screens of one conversation.
	for (var i = 0; i < nums.length; i++) {
		if (nums[i] !== i + 1) return 1; // not a full 1..N enumeration
	}
	return nums.length;
}
// Normalise option text for comparison: lowercase, no punctuation.
export function normOpt(s) {
	return s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

// Fuzzy option-text comparison, scored: exact text beats a substring
// match beats token overlap (>=60% of the candidate's meaningful words,
// tolerating OCR-dropped characters); 0 means no match. Scoring matters
// because similar options ("Can you go away?" / "Can you help me?") can
// both clear the overlap threshold — the caller must prefer the best.
// Words too common to signal WHICH option is meant — "Ariane says the
// tower is in danger" must not fuzzy-match "Why won't you let Ariane
// into the tower?" off shared filler words.
var OPT_STOPWORDS = " ask about talk the you your are and not for with into what that this will its ";

export function optTextScore(cand, optText) {
	if (!cand || !optText) return 0;
	cand = normOpt(cand); optText = normOpt(optText);
	if (!cand || !optText) return 0;
	if (cand === optText) return 3;
	const negative = /\b(?:no|not|never|don t|can t|won t|cannot)\b/;
	if (negative.test(cand) !== negative.test(optText)) return 0;
	// Substring only counts when both sides are substantial — a 1-2
	// char OCR fragment appearing inside the candidate is noise.
	if (cand.length >= 3 && optText.length >= 3 &&
		(optText.indexOf(cand) !== -1 || cand.indexOf(optText) !== -1)) return 2;
	var ctoks = cand.split(" ").filter(function (t) {
		return t.length > 2 && OPT_STOPWORDS.indexOf(" " + t + " ") === -1;
	});
	if (shortOcrMatch(cand, optText)) return 1;
	if (ctoks.length < 2) return 0;
	var otoks = optText.split(" ");
	var hit = 0;
	ctoks.forEach(function (t) { if (otoks.indexOf(t) !== -1) hit++; });
	var frac = hit / ctoks.length;
	return frac >= 0.6 ? frac : 0;
}

// Best on-screen option for one TEXT chat candidate, or null. A
// candidate that carries a number must also LAND on that number: in
// chains ("3 Ariane says... / 3 What are you going to do? / 4
// Goodbye.") the number is the option's position on its OWN screen, so
// a text match sitting at a different position (Goodbye at 5, not 4)
// belongs to a later screen and must stay silent.
export function bestOptionFor(cand, opts, ignoreNumber) {
	var numMatch = /^(\d)[.)]?\s*(.*)$/.exec(cand);
	var num = numMatch ? +numMatch[1] : null;
	var textPart = normOpt(numMatch ? numMatch[2] : cand);
	// No text at all → a bare option number, handled by the caller's
	// position fallback. Short text ("9", a riddle answer) is kept:
	// optTextScore still only matches it EXACTLY, so it lands on its own
	// screen and stays silent elsewhere (never a stray position match).
	if (!textPart.length) return null;
	var best = null, bestScore = 0, bestIdx = -1;
	opts.forEach(function (o, i) {
		var s = optTextScore(textPart, normOpt(o.text || ""));
		if (s > bestScore) { bestScore = s; best = o; bestIdx = i; }
	});
	if (!best) return null;
	// The number is the option's position on its screen — enforced so a
	// chain's text candidate can't grab the same word at a different
	// position on another screen. ignoreNumber lifts this for a single-pick
	// step, where there's no chain to confuse and the on-screen number can
	// differ from the guide's (Duck Quest lists "1 Yes." for confirms that
	// show Yes second).
	if (!ignoreNumber && num !== null && bestIdx + 1 !== num) return null;
	return best;
}

// Strongest match across the WHOLE chain, ignoring the ordered pointer —
// used only as a fallback when the forward scan finds nothing. The
// candidate pointer can drift ahead of the conversation (a dark room
// briefly hides the options, which reads as an advance), skipping the
// screen's real answer; this re-finds it so a clearly-correct option still
// highlights and the pointer re-syncs. Restricted to candidates whose text
// is UNIQUE in the chain and matches strongly (full word overlap or
// better) with the right option number, so a repeated/returning menu
// (Hunt for Red Raktuber's dance answers) is never matched out of order.
export function bestChainMatch(cands, opts, fromCand) {
	var textCount = {};
	cands.forEach(function (c) {
		var m = /^(\d)[.)]?\s*(.*)$/.exec(c);
		var t = normOpt(m ? m[2] : c);
		if (t.length >= 3) textCount[t] = (textCount[t] || 0) + 1;
	});
	var best = null, bestScore = 0, bestCi = -1;
	// Forward only: never re-box a candidate the pointer has already passed.
	// A returning menu re-offering a chosen option (Shield of Arrav: Reldo
	// and Charlie keep re-showing their menu) would otherwise loop, and
	// that's indistinguishable from a genuine pointer drift, so we don't
	// reach backwards — an unrecovered drift just shows no highlight.
	for (var ci = Math.max(0, fromCand || 0); ci < cands.length; ci++) {
		if (/^any$/i.test(cands[ci])) continue;
		var nm = /^(\d)[.)]?\s*(.*)$/.exec(cands[ci]);
		var text = normOpt(nm ? nm[2] : cands[ci]);
		var num = nm ? +nm[1] : null;
		if (text.length < 3 || textCount[text] !== 1) continue;
		for (var oi = 0; oi < opts.length; oi++) {
			var s = optTextScore(text, normOpt(opts[oi].text || ""));
			if (s >= 1 && (num === null || oi + 1 === num) && s > bestScore) {
				bestScore = s; best = opts[oi]; bestCi = ci;
			}
		}
	}
	return best ? { opt: best, ci: bestCi } : null;
}

// The step's chat field looks like "1 Talk about the quest. / Any" —
// candidates separated by " / ", each either "Any", a bare option
// number, or a number plus the option text. Candidates usually belong
// to DIFFERENT screens of a conversation chain, so a text candidate
// that does not match this screen must stay silent — falling back to
// its number would box the wrong option (numbers only count when the
// guide gives a number alone).
export function matchOptions(chatField, opts, screenIdx, candidateStart) {
	var picked = [];
	var hasAny = false;
	function add(o) { if (picked.indexOf(o) === -1) picked.push(o); }

	// A chain of bare numbers ("1 / 1 / 1 / 4") is one conversation's
	// successive screens, not simultaneous alternatives: when the
	// caller tracks which option-screen of the conversation is shown,
	// highlight only that screen's number.
	var cands = chatField.split(" / ").map(function (c) { return c.trim(); });
	if (screenIdx !== undefined && cands.length > 1 &&
		cands.every(function (c) { return /^\d[.)]?$/.test(c); })) {
		var cur = +cands[Math.min(screenIdx, cands.length - 1)].charAt(0);
		return (cur >= 1 && cur <= opts.length) ? [opts[cur - 1]] : [];
	}

	// Candidates in a chain are picked in ORDER across screens. A step that
	// enumerates one screen's options 1..N (Soul Searching) shows them all.
	// A sequential chain normally highlights just the next pick, BUT a menu
	// you ask several things on before it returns (Death of Chivalry's
	// Dawn: "1 Where are we? / 2 Who's Saint Elspeth? / 3 … / 4 Continue.")
	// lands successive candidates on strictly-later options — highlight
	// that whole run so you can work down it, since an identical returning
	// menu gives no reliable per-pick signal. A candidate that lands on an
	// EARLIER option (Rune Mysteries' coincidental same-screen pair) ends
	// the run, so only the first is boxed there.
	var enumerated = requiredConversations(chatField) > 1;
	// A sequential conversation can return to an earlier menu. Start at
	// the first candidate not already selected on a previous menu, while
	// leaving an explicit 1..N enumeration alone (those are separate
	// conversations and must always show every choice).
	var firstCand = enumerated ? 0 : Math.max(0, candidateStart || 0);
	var lastPos = -1;
	for (var ci = firstCand; ci < cands.length; ci++) {
		var cand = cands[ci];
		if (/^any$/i.test(cand)) { hasAny = true; continue; }
		var opt = bestOptionFor(cand, opts);
		if (!opt) {
			// Position fallback ONLY for a candidate that is purely a
			// number (no text). A number WITH text — even short text like
			// "2 9." (the sphinx riddle answer in Icthlarin's Little
			// Helper) — must match that text or stay silent, so it never
			// boxes whatever happens to sit at that position on another
			// screen (previously "I don't know, I don't want to risk my
			// cat" got boxed instead of "Totally positive").
			var numMatch = /^(\d)[.)]?\s*(.*)$/.exec(cand);
			if (numMatch && !normOpt(numMatch[2]).length) {
				var num = +numMatch[1];
				if (num >= 1 && num <= opts.length) opt = opts[num - 1];
			}
		}
		if (opt) {
			var pos = opts.indexOf(opt);
			if (enumerated || !picked.length || pos > lastPos) {
				add(opt);
				lastPos = pos;
			} else {
				break; // lands earlier: not a run, stop after the first
			}
		} else if (picked.length && !enumerated) {
			break; // the run of consecutive on-screen picks ended
		}
	}
	// Forward scan found nothing. A single-pick step has no chain to
	// disambiguate, so trust a clear text match even when the option's
	// number differs from the guide's — but only until the pick is made:
	// once the pointer has advanced past it, a menu that returns to the
	// same option (Shield of Arrav: Reldo keeps re-offering "Do you know
	// where…") must NOT be highlighted again, so the step can move on.
	// Multi-candidate chains re-sync on a strong unique match instead.
	if (!picked.length) {
		var real = cands.filter(function (c) { return !/^any$/i.test(c); });
		if (real.length === 1) {
			if (!(candidateStart > 0)) {
				var solo = bestOptionFor(real[0], opts, true);
				if (solo) picked = [solo];
			}
		} else {
			var fb = bestChainMatch(cands, opts, candidateStart);
			if (fb) picked = [fb.opt];
		}
	}
	// "Any" only means "every option works" when no specific candidate
	// matched this screen (guides chain "1 Talk about X / Any").
	if (!picked.length && hasAny) picked = opts.slice();
	return picked;
}

// A chain candidate that can actually land on an options screen: a
// numbered pick, or a multi-word text option. "Any" and lone action
// words ("Accept" — a quest-window button, not a chat option) can't, so
// they never define the end of the sequence.
export function isMatchableCand(cand) {
	cand = (cand || "").trim();
	if (!cand || /^any$/i.test(cand)) return false;
	if (/^\d/.test(cand)) return true;
	return cand.split(/\s+/).length >= 2;
}

// Index of the LAST matchable candidate in a chain, or -1. Drives the
// auto-tick sequence gate: a step is only "finished" once this pick has
// been seen. Returns -1 for single-pick chains (nothing to gate).
export function lastMatchableCand(chatField) {
	var cands = chatField.split(" / ");
	var last = -1;
	for (var i = 0; i < cands.length; i++) {
		if (isMatchableCand(cands[i])) last = i;
	}
	return last;
}

// Which chain candidate the current options screen satisfies (its index),
// or -1. Mirrors matchOptions' sequential picking precedence so the gate
// counts the same pick the highlight points at.
export function matchedCandIndex(chatField, opts, screenIdx, candidateStart) {
	var cands = chatField.split(" / ").map(function (c) { return c.trim(); });
	if (screenIdx !== undefined && cands.length > 1 &&
		cands.every(function (c) { return /^\d[.)]?$/.test(c); })) {
		var pos = Math.min(screenIdx, cands.length - 1);
		var cur = +cands[pos].charAt(0);
		return (cur >= 1 && cur <= opts.length) ? pos : -1;
	}
	var enumerated = requiredConversations(chatField) > 1;
	var firstCand = enumerated ? 0 : Math.max(0, candidateStart || 0);
	for (var ci = firstCand; ci < cands.length; ci++) {
		var cand = cands[ci];
		if (/^any$/i.test(cand)) continue;
		var opt = bestOptionFor(cand, opts);
		if (!opt) {
			var nm = /^(\d)[.)]?\s*(.*)$/.exec(cand);
			if (nm && !normOpt(nm[2]).length) {
				var num = +nm[1];
				if (num >= 1 && num <= opts.length) opt = opts[num - 1];
			}
		}
		if (opt) return ci;
	}
	// Mirror matchOptions' fallbacks: single-pick steps trust the text
	// match regardless of number, but only before the pick is made (so a
	// returning menu doesn't re-trigger it); chains re-sync on a strong
	// unique match.
	var real = [];
	cands.forEach(function (c, i) { if (!/^any$/i.test(c)) real.push(i); });
	if (real.length === 1) {
		return (!(candidateStart > 0) && bestOptionFor(cands[real[0]], opts, true)) ? real[0] : -1;
	}
	var fb = bestChainMatch(cands, opts, candidateStart);
	return fb ? fb.ci : -1;
}

// Alt1's readers only match the interface pixel-for-pixel. When neither
// the chatbox nor any dialogue has been recognised for a while, say so
// instead of failing silently — but don't overclaim: on standard setups
// the usual culprit is a fully transparent chat window, and dialogue
// highlighting can still work even when the chatbox is unreadable
// (Reddit report: 1080p, 100% scale, warning blamed the scale). Anything
// that recolours the game also breaks the match — HDR and GPU colour
// filters included (a 100%-scale setup whose dialogue box was on screen
// but never found).
export function scaleHintText(chatMisses, anyChatFound, anyDialogFound) {
	if (anyChatFound || anyDialogFound || chatMisses < 8) return "";
	return " ⚠ Alt1 hasn't recognised your chatbox yet. Alt1 matches the interface " +
		"pixel-for-pixel, so check: chat window not fully transparent, interface " +
		"scale exactly 100%, and no Windows HDR / NVIDIA or AMD colour filters on " +
		"the game. Settings → Diagnostics can test this. The guide and overlay " +
		"always work.";
}
export function allOptionsMatched(matches, opts) {
	return opts.length >= 2 && matches.length === opts.length;
}
export function measureOptionButton(crop) {
	var w = crop.width, h = crop.height, d = crop.data;
	function dark(px, py) {
		var i = (py * w + px) * 4;
		return d[i] + d[i + 1] + d[i + 2] < 250;
	}
	var mid = Math.floor(h / 2);
	var probes = [mid - 4, mid, mid + 4];
	function anyDark(px) {
		for (var r = 0; r < probes.length; r++) if (dark(px, probes[r])) return true;
		return false;
	}
	// Horizontal extent: a >=3px dark run from either side marks the
	// button caps (single dark specks on parchment don't count).
	var left = -1, right = -1, run = 0, px;
	for (px = 0; px < w; px++) {
		run = anyDark(px) ? run + 1 : 0;
		if (run >= 3) { left = px - 2; break; }
	}
	run = 0;
	for (px = w - 1; px >= 0; px--) {
		run = anyDark(px) ? run + 1 : 0;
		if (run >= 3) { right = px + 2; break; }
	}
	if (left < 0 || right - left < 60) return null;
	// Vertical extent: grow from the middle row while rows stay mostly
	// dark, so a neighbouring option at the crop's edge is never
	// swallowed (the parchment gap between buttons stops the growth).
	function rowDark(py) {
		var cnt = 0, tot = 0;
		for (var qx = left; qx <= right; qx += 4) { tot++; if (dark(qx, py)) cnt++; }
		return cnt / tot > 0.45;
	}
	if (!rowDark(mid)) return null;
	var top = mid, bottom = mid;
	while (top > 0 && rowDark(top - 1)) top--;
	while (bottom < h - 1 && rowDark(bottom + 1)) bottom++;
	if (bottom - top < 8) return null;
	return { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}
export function highlightShapes(x, y, w, h, optionIndex) {
	var cy = Math.round(y + h / 2);
	const shapes = [
		{ kind: "rect", color: HL_DIM, x: x - 3, y: y - 3, w: w + 6, h: h + 6, lw: 1 },
		{ kind: "rect", color: HL_BRIGHT, x: x - 1, y: y - 1, w: w + 2, h: h + 2, lw: 2 },
		{ kind: "rect", color: HL_INNER, x: x + 1, y: y + 1, w: w - 2, h: h - 2, lw: 1 },
		{ kind: "line", color: HL_INNER, lw: 3, x1: x + 8, y1: cy - 5, x2: x + 14, y2: cy },
		{ kind: "line", color: HL_INNER, lw: 3, x1: x + 14, y1: cy, x2: x + 8, y2: cy + 5 }
	];
	if (Number.isInteger(optionIndex) && optionIndex >= 0) {
		shapes.push({kind:"keycap", text:"[" + (optionIndex + 1) + "]", color:HL_BRIGHT, x:Math.max(0,x - 28), y:y + 2});
	}
	return shapes;
}
export function createConversationTracker() {
	var convo = { key: null, seen: 0, gone: 0, evidence: null, required: 1, completions: 0,
		maxSeq: -1, lastSeq: -1, holds: 0, seqAtHold: -1, finalSeen: false };
	function convoObserve(key, dialogVisible, matchedTarget, required, seq) {
		if (convo.key !== key) {
			convo.key = key;
			convo.seen = 0;
			convo.gone = 0;
			convo.evidence = null;
			convo.required = 1;
			convo.completions = 0;
			convo.maxSeq = -1;
			convo.lastSeq = -1;
			convo.holds = 0;
			convo.seqAtHold = -1;
			convo.finalSeen = false;
		}
		if (dialogVisible) {
			convo.seen++;
			convo.gone = 0;
			if (matchedTarget) {
				convo.evidence = matchedTarget;
				if (matchedTarget.final) convo.finalSeen = true;
				if (required && (matchedTarget.subIndex === null || matchedTarget.subIndex === undefined) &&
					required > convo.required) {
					convo.required = required;
				}
				// Track how far through a gated chain we've got. The chain
				// simply HAVING a real last pick (seq.last >= 0) arms the gate,
				// even while only "Any" has matched so far — so a step whose
				// final pick comes after a cutscene (Let Them Eat Pie: "Any / 2
				// I think I've had enough") is not ticked early when the
				// cutscene ends the conversation. maxSeq only advances on a
				// positively matched pick; if that last pick never appears, the
				// stall valve completes the step after a couple of holds.
				if (seq && seq.last >= 0) {
					convo.lastSeq = seq.last;
					if (seq.index >= 0 && seq.index > convo.maxSeq) convo.maxSeq = seq.index;
				}
			}
			return null;
		}
		// Two visible samples guard against a 1-frame flicker. A fast click
		// (options shown for a single sample) is enough once that sample
		// positively matched the chain's final pick.
		var confirmed = convo.seen >= 1 && !!convo.evidence && convo.finalSeen &&
			(convo.lastSeq < 0 || convo.maxSeq >= convo.lastSeq);
		if (convo.seen >= 2 || confirmed) {
			convo.gone++;
			if (convo.gone >= 3) {
				var ev = convo.evidence;
				// Sequence gate: for a gated parent chain that hasn't reached
				// its LAST pick, a vanish is an interruption (quest-offer
				// window, cutscene), not the end — hold without ticking so the
				// resumed conversation can finish. Safety valve: if two holds
				// pass with no further progress, the last pick simply isn't
				// matching (OCR/text drift), so stop holding and complete
				// rather than stall forever.
				if (ev && ev.key === key &&
					(ev.subIndex === null || ev.subIndex === undefined) &&
					convo.lastSeq >= 0 && convo.maxSeq < convo.lastSeq) {
					var stalled = convo.holds >= 1 && convo.maxSeq <= convo.seqAtHold;
					if (!stalled) {
						convo.holds++;
						convo.seqAtHold = convo.maxSeq;
						convo.seen = 0;
						convo.gone = 0;
						return { held: true, reached: convo.maxSeq + 1, total: convo.lastSeq + 1 };
					}
				}
				convo.seen = 0;
				convo.gone = 0;
				convo.evidence = null;
				convo.finalSeen = false;
				if (!ev || ev.key !== key) return { none: true };
				// Sub-steps are granular already — tick directly.
				if (ev.subIndex !== null && ev.subIndex !== undefined) return ev;
				convo.completions++;
				if (convo.completions >= convo.required) return ev;
				return { partial: convo.completions, required: convo.required };
			}
		}
		return null;
	}
	return {convoObserve, convo};
}
export const {convoObserve} = createConversationTracker();

function shortOcrMatch(a, b) {
	// Normalize common glyph splits before measuring edit distance.
	const fold = s => s.replace(/rn/g, "m").replace(/[il]/g, "l");
	a = fold(a); b = fold(b);
	const length = Math.max(a.length,b.length);
	if (Math.min(a.length,b.length) < 4 || length > 32 || Math.abs(a.length-b.length)>2) return false;
	const edits = (x,y) => {
		let prev = Array.from({length:y.length+1}, (_,i) => i);
		for (let i=1; i<=x.length; i++) {
			const row=[i];
			for (let j=1; j<=y.length; j++) row.push(Math.min(prev[j]+1,row[j-1]+1,prev[j-1]+Number(x[i-1]!==y[j-1])));
			prev=row;
		}
		return prev[y.length];
	};
	const distance = edits(a,b);
	if (distance > 2 || 1-distance/length < 0.8) return false;
	const words = b.split(" ");
	return a.split(" ").some(t => t.length>=3 && !OPT_STOPWORDS.includes(" "+t+" ") &&
		words.some(w => t===w || (t.length>=5 && t[0]===w[0] && edits(t,w)<=1)));
}

// A single success line cannot establish completion of subsequent instructions
// or of a list of objects sharing the first verb.
function multipleActions(text) {
	const clauses = text.split(/[.;,]/).map(s => s.trim()).filter(Boolean);
	const action = /\b(?:steal|get|obtain|buy|collect|take|grab|pick up|mine|loot|gather|craft|make|smith|smelt|cook|brew|fletch|search|give|hand|use|place|put|add|defeat|kill|slay|fight|attack|teleport|enter|unlock|open|pull|activate|light|repair|talk|speak|return|walk|go|bring|climb|leave|travel|read|turn|push)\b/i;
	return /\b(?:and(?: then)?|then) (?:get|take|give|use|enter|talk|speak|defeat|kill|return|walk|go|place|open|bring|collect)\b/i.test(text) ||
		clauses.filter(c => action.test(c)).length > 1 ||
		clauses.slice(1).some(c => /^(?:an?|the|some|\d+)\s+/i.test(c));
}

export function stepTriggers(step) {
	const text = step.text || "";
	if (multipleActions(text)) return {getItems:[], giveItems:[], killTargets:[], arriveLocations:[]};
	const targets = pattern => Array.from(text.matchAll(pattern), m => m[1].trim().toLowerCase()).filter(Boolean);
	return {
		getItems:stepGetNames(step),
		giveItems:targets(/\b(?:give|hand|use|place|put|add)\s+(?:an? |the |some )?([\w' -]+?)(?=\s+(?:on|to|in|into|onto|and|then)\b|[.,;]|$)/gi),
		killTargets:targets(/\b(?:defeat|kill|slay|fight|attack)\s+(?:an? |the )?([\w' -]+?)(?=\s+(?:in|at|with|near|and|then)\b|[.,;]|$)/gi),
		arriveLocations:targets(/\b(?:teleport(?: to)?|enter)\s+(?:the )?([\w' -]+?)(?=\s+(?:using|via|and|then)\b|[.,;]|$)/gi)
	};
}

const rejected = /\b(?:need(?:s|ed)?|can['’]t|cannot|don['’]t|do not|fail(?:s|ed)?|already|must|should|nothing interesting happens|not enough|too low|unable|try to|could not)\b/i;
const verbs = {
	getItems:"get|receive|take|steal|make|craft|cook|smelt|pick up|find|mine|obtain|collect|brew|fletch|smith|gather|loot|buy|grab",
	giveItems:"give|hand|use|place|put|add",
	killTargets:"defeat|kill|slay"
};
function escaped(s) { return s.replace(/[.*+?^$\{\}()|[\]\\]/g, "\\$&"); }
function matchTrigger(step, line, only) {
	if (!step || step.chat || (step.subs || step.sub || []).some(s=>s.chat)) return null;
	const text = String(line || "").replace(/^(?:\s*\[[^\]]*\])*\s*/, "").toLowerCase().trim();
	if (rejected.test(text)) return null;
	if (multipleActions(step.text || "")) return null;
	const triggers = step.triggers || stepTriggers(step);
	// A delivery to another NPC (or applying an item to a different object)
	// is a real success message, but supplies no evidence for this step.
	const destination = /\b(?:give|hand|use|place|put|add)\b[^.,;]+?\s+(?:to|on|onto|into|in)\s+(?:an? |the )?([\w' -]+?)(?=[.,;]| then | and |$)/i.exec(step.text);
	if (destination && /^you (?:give|hand|use|place|put|add)\b/i.test(text)) {
		const target = new RegExp("\\b(?:to|on|onto|into|in) (?:an? |the )?"+escaped(destination[1].trim())+"(?:[.!?,;]|$)", "i");
		if (!target.test(text)) return null;
	}
	for (const kind of only ? [only] : Object.keys(verbs)) {
		for (const name of triggers[kind] || []) {
			const noun = escaped(name)+"(?:es|s)?";
			if (new RegExp("^you (?:manage to )?(?:"+verbs[kind]+") (?:an? |the |some |your |\\d+ )?"+noun+"(?=[.!?,;]|$| (?:from|to|on|into|in|at|with|onto)\\b)").test(text)) return name;
			if (kind==="killTargets" && new RegExp("^(?:the |an? )?"+noun+" (?:collapses|falls)(?:[.!]|$)").test(text)) return name;
		}
	}
	if (!only) {
		const instruction = /\b(unlock|open|pull|search|activate|light|repair) (?:the |an? )?([\w' -]+?)(?=[.,;]| and | then |$)/i.exec(step.text);
		if (instruction && new RegExp("^you "+instruction[1]+" (?:the |an? )?"+escaped(instruction[2])+"[.!]?$","i").test(text)) return instruction[2];
	}
	return null;
}
export function chatMatchesStepTrigger(step,line) { return matchTrigger(step,line); }

export function createOptionTracker(){
	var optScreen = { key: null, sig: null, idx: 0, gone: 0, optionsGone: 0, nextCand: {}, matchedCand: -1, matchedTarget: null };
	function screenIndexFor(key, opts) {
		var sig = opts.map(function (o) { return o.text || ""; }).join("|");
		if (optScreen.key !== key) {
			optScreen.key = key; optScreen.sig = sig; optScreen.idx = 0;
			optScreen.optionsGone = 0; optScreen.nextCand = {}; optScreen.matchedCand = -1; optScreen.matchedTarget = null;
		} else if (optScreen.sig !== sig) {
			// A matched option on the previous screen was selected. Continue
			// from the following guide candidate, even if this screen is a
			// menu we already saw earlier in the conversation. Birthright of
			// the Dwarves, for example, returns to Veldaban's first menu before
			// its third pick; restarting at candidate 0 boxed "Hello" forever.
			if (optScreen.matchedTarget && optScreen.matchedCand >= 0) {
				optScreen.nextCand[optScreen.matchedTarget] = optScreen.matchedCand + 1;
			}
			optScreen.matchedCand = -1; optScreen.matchedTarget = null;
			optScreen.sig = sig; optScreen.idx++;
		}
		optScreen.gone = 0;
		optScreen.optionsGone = 0;
		return optScreen.idx;
	}
	// A dialogue response between option screens is evidence that the last
	// highlighted option was chosen, even when the next option menu has the
	// exact same text. Hunt for Red Raktuber repeats its dance-answer menu;
	// without this transition the first answer stays highlighted forever.
	function screenIndexNoOptions() {
		if (optScreen.key === null) return;
		optScreen.optionsGone++;
		if (optScreen.optionsGone < 2) return;
		if (optScreen.matchedTarget && optScreen.matchedCand >= 0) {
			optScreen.nextCand[optScreen.matchedTarget] = optScreen.matchedCand + 1;
		}
		optScreen.matchedCand = -1;
		optScreen.matchedTarget = null;
		// Force the returning menu through the normal screen-change path.
		optScreen.sig = null;
	}
	function screenIndexGone() {
		if (optScreen.key === null) return;
		optScreen.gone++;
		if (optScreen.gone >= 3) {
			optScreen.key = null;
			optScreen.sig = null;
			optScreen.idx = 0;
			optScreen.optionsGone = 0;
			optScreen.nextCand = {};
			optScreen.matchedCand = -1;
			optScreen.matchedTarget = null;
		}
	}
	return { optScreen, screenIndexFor, screenIndexGone, screenIndexNoOptions,
	optionScreenState(key,opts,target){return {index:screenIndexFor(key,opts),candidateStart:optScreen.nextCand[target] || 0};},
	recordOptionMatch(key,index){optScreen.matchedTarget=key;optScreen.matchedCand=index;},
	resetOptionScreens(){optScreen.key=null;}, optionScreenNoOptions:screenIndexNoOptions};
}

export function assistAvailable(deps = {}) {
	const alt1 = deps.alt1 || globalThis.alt1;
	return !!(alt1?.permissionPixel && alt1.permissionOverlay && (deps.A1lib || globalThis.A1lib) &&
		(deps.dialogReader || deps.Dialog || globalThis.Dialog));
}

function completesGuide(line, guide) {
	if (!guide || guide.tasks || !(guide.title || guide.name)) return false;
	const system = line.replace(/^\[\d{1,2}:\d{2}(?::\d{2})?\]\s*/, "");
	if (/^congratulations!\s+you have completed(?: (?:the|this) quest)?[.!]?$/i.test(system)) return true;
	const canonical = system.replace(/^(?:quest completed?|completed)(?:\s*:\s*|\s+)/i, "You have completed: ");
	return detectQuestEventFromLine(canonical, [{title:guide.title || guide.name, name:guide.name}])?.kind === "completed";
}

export function createAssistEngine(deps = {}) {
	const alt1 = deps.alt1 || globalThis.alt1, A1lib = deps.A1lib || globalThis.A1lib;
	const inAlt1 = () => !!alt1;
	const ASSIST_INTERVAL_MS = 200, CHAT_EVERY = 7, CONVO_EVERY = 3, FOCUS_EXPIRY_TICKS = 15;
	const {convoObserve,convo} = createConversationTracker();
	const currentStep = deps.currentStep || deps.getCurrentStep || (() => null);
	const isSubDone = deps.isSubDone || (() => false);
	const isDoneFn = step => !!(deps.isDone?.(step) ?? deps.isStepDone?.(step) ?? false);
	const lookaheadAutoSkip = () => deps.getLookaheadAutoSkip?.() ?? true;
	const progress = createProgressEngine({getSteps: () => deps.getFlatSteps?.() || [], isDone: isDoneFn});
	let autoOverride, assistTimer=null, assistTickN=0, chatFound=false, chatScanMisses=0, dialogEverFound=false;
	let reacquireReaders=false, dialogReader, chatReader, baselineRead=false, gatherKey, presence=null, pending=false, generation=0;
	const seen = new Set();
	let stampedBatch = [];
	let evidenceStep, sample=null, nullReads=0, presentReads=0;
	let activeGuide = null;
	// The step the on-screen conversation belongs to (may be ahead of the
	// current step), and every option-key's pick on the last options screen.
	let focus = null, pendingHits = {}, noDialogTicks = 0;
	let lastImg = null, lastImgAt = 0, lastChatLines = [], lastSignalTick = 0;
	const auto = () => autoOverride ?? deps.getAuto?.() ?? deps.auto ?? false;
	const tel={running:false,auto:false,state:"paused",statusText:"PAUSED",matchedOptionIdx:-1,matchedOptionText:"",chainIndex:-1,chainTotal:0,chatFound:false,dialogFound:false,lastAutoTick:null,dialogTitle:"",focusOffset:0,focusSource:""};
	const setDone=(step,value)=>{tel.lastAutoTick=Date.now();deps.setDone?.(step,value);};
	const setSubDone=(step,k,value)=>{tel.lastAutoTick=Date.now();deps.setSubDone?.(step,k,value);};
	function setAssistStatus(msg) {
		Object.assign(tel,{running:assistTimer!==null,auto:auto(),chatFound,
			state:!assistTimer || msg==="PAUSED" ? "paused" : tel.matchedOptionIdx>=0 ? "matched" : "watching",
			conversationActive: assistTimer !== null && (tel.dialogFound || optScreen.key !== null || convo.gone > 0),
			statusText:msg+scaleHintText(chatScanMisses,chatFound,dialogEverFound)});
		deps.onTelemetry?.({...tel});
	}
	function resetEvidence() {
		seen.clear(); stampedBatch=[]; sample=null; presentReads=0; convo.key=null; optScreen.key=null; gatherKey=null; presence=null; generation++; pending=false;
		focus=null; pendingHits={};
	}
	// Flat guide steps and the current step's index in them. Without a flat
	// list (or when the step isn't in it) the lookahead window is just the
	// current step, i.e. the original single-step behaviour.
	function stepWindow(step) {
		const list = progress.steps();
		if (step && list.length) {
			const idx = progress.indexOf(step, list);
			if (idx !== -1) return {list, idx};
		}
		return step ? {list:[step], idx:0} : {list:[], idx:-1};
	}
	// Tick the steps a lookahead decision passed over (and optionally the
	// matched step itself), log it, and tell the host.
	function applyAdvance(list, fromIdx, decision, tickTarget) {
		const target = list[decision.stepIndex];
		const skippedSteps = (decision.skippedIndices || []).map(i => list[i]).filter(Boolean);
		skippedSteps.forEach(s => setDone(s, true));
		if (tickTarget && target) setDone(target, true);
		progress.record(fromIdx, decision);
		deps.onAutoAdvance?.({step: target, skippedSteps, source: decision.source, reason: decision.reason,
			confidence: decision.confidence, ticked: !!tickTarget});
	}
	const gatherEnabled = () => auto() && (deps.getGatherWatch?.() ?? deps.getPrefs?.()?.gatherWatch ?? deps.gatherWatch);
	const gatherIdentity = step => step && stepKey(step) + "|" + step.text;
	async function watchGather(step) {
		const enabled = gatherEnabled() && alt1.permissionPixel && !!deps.itemPresence;
		const key = enabled && step?.actionType === "item" && !step.chat ? gatherIdentity(step) : null;
		if (key !== gatherKey) {
			gatherKey = key;
			presentReads = 0;
			presence = null;
			generation++;
			pending = false;
		}
		if (!key || assistTickN % 20 || pending) return;
		const names = stepGetNames(step);
		if (names.length !== 1) return;
		const item = step.links?.find(link => names[0] === (link.label || link.page).toLowerCase().replace(/(?<!s)s$/, ""));
		if (!item) return;
		const id = generation;
		pending = true;
		try {
			const found = await deps.itemPresence(item.page);
			if (generation !== id || !assistTimer || !gatherEnabled() || !alt1.permissionPixel ||
				alt1.rsLinked === false || gatherIdentity(currentStep()) !== key) return;
			if (found !== true) {
				presentReads = 0;
				if (found === false) presence = false;
				return;
			}
			if (presence !== false || ++presentReads < 2) return;
			presence = true;
			deps.setItemChecked?.(item.page, true);
			const oneItem = new RegExp("^(?:get|obtain|collect|take|grab|steal|pick up|mine|gather|loot) (?:an? |the )?" +
				escaped(item.label || item.page) + "[.!]?$", "i");
			if (!(step.subs || step.sub || []).length && oneItem.test(step.text)) {
				setDone(step, true);
				deps.toast?.("Collected " + item.page);
			}
		} catch {
			if (generation === id) presentReads = 0;
		} finally {
			if (generation === id) pending = false;
		}
	}
	const { optScreen, screenIndexFor, screenIndexGone, screenIndexNoOptions } = createOptionTracker();
	// One option tracker for the whole conversation; option keys are
	// namespaced per step so every lookahead step keeps its own pointer.
	const SCREEN_KEY = "dialogue";
	function advancePendingHits() {
		for (const k of Object.keys(pendingHits)) {
			if (pendingHits[k] >= 0) optScreen.nextCand[k] = Math.max(optScreen.nextCand[k] || 0, pendingHits[k] + 1);
		}
		pendingHits = {};
	}
	function trackScreen(opts) {
		const prevKey = optScreen.key, prevIdx = optScreen.idx;
		const idx = screenIndexFor(SCREEN_KEY, opts);
		if (prevKey !== SCREEN_KEY) pendingHits = {};
		else if (idx !== prevIdx) advancePendingHits();
		return idx;
	}
	function trackNoOptions() {
		const before = optScreen.sig;
		screenIndexNoOptions();
		if (optScreen.key !== null && before !== null && optScreen.sig === null) advancePendingHits();
	}
	let assistOverlayDrawn = false, lastBoxSig = "", lastBoxAt = 0;
	function clearAssistOverlay() {
		if (!assistOverlayDrawn || !inAlt1() || !alt1.permissionOverlay) return;
		assistOverlayDrawn = false;
		lastBoxSig = "";
		lastBoxAt = 0;
		try {
			alt1.overLaySetGroup("rs3qh-assist");
			alt1.overLayFreezeGroup?.("rs3qh-assist");
			alt1.overLayClearGroup("rs3qh-assist");
			alt1.overLayRefreshGroup("rs3qh-assist");
		} catch (e) { /* ignore */ }
	}
	function drawOptionBoxes(matches, dialogPos, img, options) {
		try {
			var ttl = 900;
			var resolved = [];
			matches.forEach(function (o) {
				var box = null;
				if (img && dialogPos && dialogPos.width) {
					try {
						var cx0 = dialogPos.x + 6, cy0 = o.y - 14;
						var mb = measureOptionButton(img.toData(cx0, cy0, dialogPos.width - 12, 28));
						if (mb) box = { x: cx0 + mb.x, y: cy0 + mb.y, w: mb.w, h: mb.h };
					} catch (e3) { /* capture crop failed — fall through */ }
				}
				if (!box) {
					var textw = ((o.text || "").length * 8) + 120;
					var x, w;
					if (dialogPos && dialogPos.width && !dialogPos.legacy) {
						w = Math.min(Math.max(textw, 170), dialogPos.width - 16);
						x = dialogPos.x + Math.round((dialogPos.width - w) / 2);
					} else if (dialogPos && dialogPos.width) {
						w = Math.min(Math.max(textw, 170), dialogPos.width - 16);
						x = Math.max(o.x - 50, dialogPos.x + 8);
					} else {
						x = (o.buttonx || o.x - 4) - 2;
						w = Math.max(textw, 260);
					}
					box = { x: x, y: o.y - 10, w: w, h: 26 };
				}
				resolved.push({ box: box, optionIndex: options.indexOf(o) });
			});
			var sig = resolved.map(function (r) {
				return r.box.x + "," + r.box.y + "," + r.box.w + "," + r.box.h + ":" + r.optionIndex;
			}).join("|");
			var now = Date.now();
			// Skip redundant 5Hz clear+redraw when the exact same box is already live.
			if (assistOverlayDrawn && sig === lastBoxSig && now - lastBoxAt < 450) return;
			alt1.overLaySetGroup("rs3qh-assist");
			alt1.overLayFreezeGroup?.("rs3qh-assist");
			alt1.overLayClearGroup("rs3qh-assist");
			resolved.forEach(function (r) {
				highlightShapes(r.box.x, r.box.y, r.box.w, r.box.h, r.optionIndex).forEach(function (s) {
					if (s.kind === "keycap") {
						alt1.overLayTextEx?.(s.text,s.color,15,s.x,s.y,ttl,"",false,true);
					} else if (s.kind === "rect") {
						alt1.overLayRect(s.color, s.x, s.y, s.w, s.h, ttl, s.lw);
					} else if (typeof alt1.overLayLine === "function") {
						alt1.overLayLine(s.color, s.lw, s.x1, s.y1, s.x2, s.y2, ttl);
					}
				});
			});
			alt1.overLayRefreshGroup("rs3qh-assist");
			assistOverlayDrawn = true;
			lastBoxSig = sig;
			lastBoxAt = now;
		} catch (e) { /* overlay unavailable */ }
	}
	function syncStep(step) {
		const key = step && stepKey(step);
		if (key !== evidenceStep) {
			// A timestamped replay of the preceding OCR batch is still identifiable
			// across steps. Unstamped text can be a genuinely repeated action.
			const previous = stampedBatch;
			resetEvidence();
			for (const line of previous) seen.add(line);
			evidenceStep = key;
		}
	}
	function visionHint() {
		try { return deps.getVisionHint?.() || null; } catch { return null; }
	}
	function assistTick() {
		const guide = deps.getGuide?.() ?? deps.guide;
		const identity = guide?.title ?? guide?.name ?? guide;
		if (activeGuide !== identity) { resetEvidence(); baselineRead=false; activeGuide=identity; }
		syncStep(guide && currentStep());
		const autoAdvance = auto();
		const skipAllowed = autoAdvance && lookaheadAutoSkip();
		Object.assign(tel,{matchedOptionIdx:-1, matchedOptionText:"",chainIndex:-1,chainTotal:0,dialogFound:false,dialogTitle:"",focusOffset:0,focusSource:""});
		if (alt1.rsLinked === false || !alt1.permissionPixel) {
			clearAssistOverlay(); resetEvidence();
			reacquireReaders=true; chatFound=false; dialogEverFound=false; chatScanMisses=0; baselineRead=false; seen.clear();
			setAssistStatus("PAUSED"); return;
		}
		if (!guide && !deps.onChatLines) { clearAssistOverlay(); setAssistStatus("PAUSED"); return; }
		if (reacquireReaders) initReaders();
		assistTickN++;
		var img;
		try {
			img = A1lib.captureHoldFullRs();
			lastImg = img; lastImgAt = Date.now();
		} catch (e) {
			setAssistStatus("Assist: could not capture the game screen.");
			return;
		}

		// Watch the chatbox for quest completion (heavier OCR — every seventh tick).
		try {
			if (chatReader && assistTickN % CHAT_EVERY === 0) {
				if (!chatFound) {
					var boxes = chatReader.find(img);
					chatFound = Boolean(boxes?.mainbox || boxes?.boxes?.length || boxes?.length);
					if (!chatFound) chatScanMisses++;
				}
				if (chatFound) {
					var lines = chatReader.read(img);
					const fresh = baselineRead;
					if (lines == null) {
						if (++nullReads >= 6) { chatFound=false; baselineRead=false; nullReads=0; }
					} else {
						nullReads=0;
						if (lines.some(row => (typeof row === "string" ? row : row?.text)?.trim())) baselineRead=true;
					}
					lines = lines || [];
					// A step with no dialogue ("steal a cowbell", GitHub #3) is
					// done when the game says you got what it asks for — the
					// current step, or one a few steps ahead (travel steps in
					// between leave no chat trace).
					const freshLines = [];
					stampedBatch = [];
					var chatWin = guide && autoAdvance ? stepWindow(currentStep()) : null;
					if (chatWin && chatWin.idx < 0) chatWin = null;
					for (var i = 0; i < lines.length; i++) {
						// "Quest complete" in chat says nothing about an area task tier.
						const line = (typeof lines[i] === "string" ? lines[i] : lines[i]?.text || "").trim();
						if (i >= lines.length - 512 && /^\[\d{1,2}:\d{2}(?::\d{2})?\]/.test(line)) stampedBatch.push(line);
						if (!line || seen.has(line)) continue;
						seen.add(line);
						if (seen.size > 512) seen.delete(seen.values().next().value);
						if (!fresh) continue;
						freshLines.push(lines[i]);
						if (completesGuide(line, guide)) {
							deps.markQuestComplete?.(); chatWin = null;
						}
						var hit = chatWin && matchChatLookahead(chatWin.list, chatWin.idx, line, isDoneFn);
						if (hit && (!hit.skippedIndices.length || skipAllowed)) {
							applyAdvance(chatWin.list, chatWin.idx, hit, true);
							setAssistStatus("Assist: chat confirmed " + hit.trigger + " — step ticked automatically." +
								(hit.skippedIndices.length ? " (" + hit.skippedIndices.length + " earlier step" +
									(hit.skippedIndices.length > 1 ? "s" : "") + " completed)" : ""));
							chatWin = null;
						}
					}
					if (freshLines.length) {
						lastSignalTick = assistTickN;
						lastChatLines = lastChatLines.concat(freshLines.map(l => typeof l === "string" ? l : l?.text || "")).slice(-20);
						deps.onChatLines?.(freshLines);
					}
				}
			}
		} catch (e) { /* chat reading is best-effort */ }

		// Highlight dialogue options for the step the conversation belongs to
		// (the current step or one up to six ahead) and auto-tick it when the
		// conversation finishes. Runs even when the current step has no chat:
		// chatless "Talk to X" steps and lookahead both need the dialogue.
		if (!guide) { clearAssistOverlay(); setAssistStatus("PAUSED"); return; }
		var step = currentStep();
		syncStep(step);
		watchGather(step);
		if (!step) {
			clearAssistOverlay();
			setAssistStatus("Assist: on — current step has no dialogue options" + (chatFound ? "; watching chat." : "."));
			return;
		}
		var win = stepWindow(step);
		var targets = assistTargets(step, function (k) { return isSubDone(step, k); });
		try {
			var pos = dialogReader.find(img);
			tel.dialogFound = !!pos;
			if (pos) dialogEverFound = true;
			var dlg = pos ? dialogReader.read(img) : null;
			tel.dialogTitle = dlg?.title || "";
			const hint = visionHint();
			const title = dlg?.title || hint?.speaker || "";
			const dialogVisible = !!pos || !!hint?.speaker;
			if (dialogVisible) { noDialogTicks = 0; lastSignalTick = assistTickN; } else noDialogTicks++;

			// A remembered focus lasts while its conversation does.
			if (focus) {
				const fi = progress.indexOf(focus.step, win.list);
				if (fi < 0 || fi < win.idx || isDoneFn(focus.step) || noDialogTicks > FOCUS_EXPIRY_TICKS) focus = null;
				else focus.idx = fi;
			}

			var match = null;
			const hasOpts = !!(dlg && dlg.opts && dlg.opts.length);
			var scrIdx;
			if (hasOpts) scrIdx = trackScreen(dlg.opts);
			else if (dlg && dlg.text) {
				// A selected answer normally opens a response screen before
				// returning to its options. Count that transition even if the
				// returning menu is byte-for-byte identical (Red Raktuber).
				trackNoOptions();
			}
			if (dialogVisible && (hasOpts || title)) {
				match = matchDialogueLookahead(win.list, focus ? focus.idx : win.idx,
					{opts: hasOpts ? dlg.opts : [], title, text: dlg?.text || ""},
					{isDone: isDoneFn, isSubDone, screenIdx: scrIdx, allSteps: win.list,
						candStart: k => optScreen.nextCand[k] || 0});
				// Scanning from a remembered focus: what's skipped is still
				// measured from the current step.
				if (match && focus && match.stepIndex > win.idx) {
					const skipped = [];
					for (let i = win.idx; i < match.stepIndex; i++) if (!isDoneFn(win.list[i])) skipped.push(i);
					match.skippedIndices = skipped;
				}
			}
			const outOfOrder = !!(match && match.skippedIndices.length);
			if (match) {
				const fstep = win.list[match.stepIndex];
				const fkey = stepKey(fstep);
				if (!focus || focus.key !== fkey) {
					focus = {step: fstep, key: fkey, idx: match.stepIndex, fromIdx: win.idx, skipped: match.skippedIndices.map(i => win.list[i]),
						decision: match, applied: false};
				} else {
					focus.decision = match;
				}
				tel.focusOffset = match.stepIndex - win.idx;
				tel.focusSource = match.source;
				// Strong options for a later step: the steps in between were
				// done (you walked there), so tick them now and keep going.
				if (outOfOrder && skipAllowed && match.source === "dialogue-option" && !focus.applied) {
					applyAdvance(win.list, win.idx, match, false);
					focus.applied = true;
					focus.skipped = [];
					evidenceStep = fkey;
				}
				if (match.target) {
					optScreen.matchedCand = match.candIndex;
					optScreen.matchedTarget = match.target.optionKey;
					pendingHits = {};
					(match.hits || []).forEach(h => { pendingHits[h.target.optionKey] = h.candIndex; });
					tel.chainIndex = match.candIndex >= 0 ? (match.target.chainOffset || 0) + match.candIndex : -1;
					tel.chainTotal = match.target.chainTotal || match.target.chat.split(" / ").length;
					tel.matchedOptionIdx = dlg.opts.indexOf(match.matches[0]);
					tel.matchedOptionText = match.matches[0]?.text || "";
				}
			}
			var allMatches = match ? match.matches : [];

			// Auto-tick only with evidence: the conversation that just
			// ended must have shown one of this step's expected options (or,
			// for a chatless "Talk to X" step, X's own dialogue). Keep a
			// match until the next 600ms conversation sample, even when the
			// player picks an option before that sample arrives.
			if (autoAdvance && match && (!outOfOrder || skipAllowed)) {
				var reqConv = 1;
				var seq = null;
				const t = match.target;
				if (t && t.subIndex === null) {
					reqConv = requiredConversations(t.chat);
					// Gate only single-conversation, multi-pick parent chains:
					// require the LAST pick (of the branch being followed)
					// before ticking so a mid-chain vanish (Rune Memories'
					// quest-offer window) can't finish the step early.
					if (reqConv === 1 && hasOpts) {
						var lastCand = lastMatchableCand(t.chat);
						if (lastCand >= 1) seq = { index: match.candIndex, last: lastCand };
					}
				}
				// "final": this screen positively matched the chain's last pick,
				// so one sample is enough evidence for a fast click.
				var finalCand = t ? lastMatchableCand(t.chat) : -1;
				var isFinal = finalCand >= 0 && match.candIndex >= finalCand;
				sample = {target:{key:focus.key, subIndex: t ? t.subIndex : null, final: isFinal}, reqConv, seq};
			}
			if (autoAdvance && assistTickN % CONVO_EVERY === 0 && (focus || targets.length)) {
				const convoKey = focus ? focus.key : stepKey(step);
				const fstep = focus ? focus.step : step;
				const evidence = sample?.target.key === convoKey ? sample : null;
				sample = null;
				var res = convoObserve(convoKey, dialogVisible || !!evidence, evidence?.target, evidence?.reqConv, evidence?.seq);
				if (res) {
					const done = focus;
					if (!res.held) focus = null;
					clearAssistOverlay();
					const ahead = done && done.skipped.length && skipAllowed;
					const decision = done ? done.decision : null;
					if (res.held) {
						setAssistStatus("Assist: conversation paused mid-chain (" + res.reached + "/" +
							res.total + " picks) — waiting for it to continue before ticking.");
					} else if (res.none) {
						setAssistStatus("Assist: a conversation ended, but this step's options never appeared — not ticked (tick manually if it was the right one).");
					} else if (res.partial) {
						setAssistStatus("Assist: conversation done — " + res.partial + "/" + res.required +
							" of this step's dialogue options completed. Talk again for the next one.");
					} else if (res.subIndex !== null && res.subIndex !== undefined) {
						if (ahead) applyAdvance(win.list, win.idx, Object.assign({}, decision,
							{skippedIndices: done.skipped.map(s => progress.indexOf(s, win.list)).filter(i => i >= 0)}), false);
						setSubDone(fstep, res.subIndex, true);
						tel.matchedOptionIdx=-1; tel.chainIndex=-1; setAssistStatus("Assist: conversation finished — sub-step ticked automatically.");
						return;
					} else if (autoTickBlockedBySubs(fstep, function (k) { return isSubDone(fstep, k); })) {
						// Hold only for unticked sub-steps that have their OWN
						// dialogue (separate conversations still to do). A
						// chatless sub is an informational note (Rune Mysteries'
						// "the options you pick only dictate the title") — it
						// shouldn't block completion, and setDone's cascade
						// ticks it along with the step.
						setAssistStatus("Assist: conversation finished — but this step has unticked dialogue sub-steps, so it was not completed automatically.");
					} else {
						const skippedIdx = ahead ? done.skipped.map(s => progress.indexOf(s, win.list)).filter(i => i >= 0) : [];
						const fi = progress.indexOf(fstep, win.list);
						const finished = Object.assign({source: "dialogue-option", confidence: 0.9, reason: "conversation finished"},
							decision || {}, {stepIndex: fi, skippedIndices: skippedIdx});
						if (fi >= 0) applyAdvance(win.list, win.idx, finished, true);
						else setDone(fstep, true);
						setAssistStatus("Assist: conversation finished — step ticked automatically." +
							(skippedIdx.length ? " (" + skippedIdx.length + " earlier step" + (skippedIdx.length > 1 ? "s" : "") + " completed)" : ""));
						return;
					}
					return;
				}
			}

			if (!pos) {
				screenIndexGone();
				clearAssistOverlay();
				if (!autoAdvance || !convo.gone) {
					setAssistStatus(targets.length ? "Assist: on — waiting for a dialogue box. Target: " +
						targets.map(function (t) { return t.chat; }).join(" | ") :
						"Assist: on — current step has no dialogue options" + (chatFound ? "; watching chat." : "."));
				}
				return;
			}
			if (!hasOpts) {
				clearAssistOverlay();
				setAssistStatus(match && match.source === "npc-title" ?
					"Assist: talking to " + title + " — the step ticks when the conversation ends." :
					"Assist: dialogue open, no options readable yet.");
				return;
			}
			if (allMatches.length && allOptionsMatched(allMatches, dlg.opts)) {
				tel.matchedOptionIdx = -1; tel.matchedOptionText = "";
				clearAssistOverlay();
				setAssistStatus("Assist: any option works on this screen — pick whichever you like.");
			} else if (allMatches.length) {
				drawOptionBoxes(allMatches, pos, img, dlg.opts);
				setAssistStatus("Assist: highlighted \"" +
					(allMatches[0].text || ("option " + (dlg.opts.indexOf(allMatches[0]) + 1))) + "\"" +
					(match.target && match.target.subIndex !== null ? " (sub-step)" : "") +
					(tel.focusOffset > 0 ? " (step +" + tel.focusOffset + " ahead)" : ""));
			} else if (!targets.length && !focus) {
				clearAssistOverlay();
				setAssistStatus("Assist: on — current step has no dialogue options" + (chatFound ? "; watching chat." : "."));
			} else {
				clearAssistOverlay();
				setAssistStatus("Assist: no option matched — read: " +
					dlg.opts.map(function (o) { return o.text; }).join(" | "));
			}
		} catch (e) {
			clearAssistOverlay();
			setAssistStatus("Assist: dialogue read failed (" + (e && e.message ? e.message : "error") + ")");
		}
	}
	function stop() {
		clearInterval(assistTimer); assistTimer=null;
		resetEvidence(); chatFound=false; dialogEverFound=false; chatScanMisses=0; baselineRead=false; seen.clear();
		Object.assign(tel,{matchedOptionIdx:-1,matchedOptionText:"",chainIndex:-1,chainTotal:0,dialogTitle:"",dialogFound:false,focusOffset:0,focusSource:""});
		clearAssistOverlay(); setAssistStatus("PAUSED");
	}
	function initReaders() {
		const Dialog=deps.Dialog || globalThis.Dialog, Chatbox=deps.Chatbox || globalThis.Chatbox;
		dialogReader=deps.dialogReader || (Dialog && new Dialog.default());
		chatReader=deps.chatReader || (Chatbox && new Chatbox.default());
		reacquireReaders=false; nullReads=0;
	}
	function start() {
		if (assistTimer!==null) return true;
		if (!assistAvailable(deps)) return false;
		initReaders();
		if (!dialogReader) return false;
		assistTickN=0; assistTimer=setInterval(assistTick,ASSIST_INTERVAL_MS); assistTick(); return true;
	}
	// The frame this tick already captured, so the Vision Bridge doesn't grab
	// a second one; captures fresh only when the last is over a second old.
	function captureLastFrame() {
		if (lastImg && Date.now() - lastImgAt < 1000) return lastImg;
		try {
			if (!A1lib?.captureHoldFullRs) return lastImg;
			lastImg = A1lib.captureHoldFullRs(); lastImgAt = Date.now();
		} catch { /* keep the previous frame */ }
		return lastImg;
	}
	function getSignals() {
		return {chatFound, dialogFound: tel.dialogFound, dialogTitle: tel.dialogTitle, lastChatLines: lastChatLines.slice(),
			ticksSinceSignal: assistTickN - lastSignalTick, running: assistTimer !== null, auto: auto()};
	}
	// Quest Journal / Activity Tracker text: jump to the stage it describes.
	function observeJournal(text) {
		const step = currentStep();
		const win = stepWindow(step);
		if (win.idx < 0) return null;
		const r = matchJournalObjective(win.list, win.idx, text, {isDone: isDoneFn});
		if (r && r.skippedIndices.length && auto() && lookaheadAutoSkip()) applyAdvance(win.list, win.idx, r, false);
		return r;
	}
	return {start,stop,tick:assistTick,isRunning:()=>assistTimer!==null,getTelemetry:()=>({...tel}),
		captureLastFrame,getSignals,observeJournal,getDecisionLog:()=>progress.getDecisionLog(),
		setAuto(value){autoOverride=!!value;resetEvidence();setAssistStatus(assistTimer ? "WATCHING" : "PAUSED");}};
}
