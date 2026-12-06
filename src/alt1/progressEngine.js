// RuneLite Quest Helper-style progression: decide WHICH guide step the
// evidence on screen belongs to, looking a few steps ahead of the current
// one so travel/walk steps that leave no trace are completed by the next
// step's evidence. Pure functions; the Alt1 tick loop lives in assist.js.
import {
	matchOptions, matchedCandIndex, bestOptionFor, optTextScore, normOpt, normNpcName,
	dialogTitleConflicts, chatMatchesStepTrigger
} from "./assist.js";
import { stepKey } from "../parser/tasks.js";

export const DIALOGUE_WINDOW = 6;
export const NPC_WINDOW = 3;
export const CHAT_WINDOW = 4;
export const JOURNAL_MIN_CONFIDENCE = 0.65;

const PRONOUN = /^(?:him|her|them|it|his|its|himself|herself|themselves|someone|somebody|anyone|anybody|everyone|one|another|again|back|there|here|whoever|each|all|both|either)$/i;
const GENERIC_LEAD = /^(?:any|a|an|one of|some|either|each|every|all)\b/i;
// Anything after these words is what you do with the NPC, not their name.
const NAME_TAIL = /\s+(?:with|without|for|about|again|and|to|who|whom|then|so|if|until|after|before|when|while|regarding|in|on|at|near|next to|by|outside|inside|east|west|north|south|from|using|via|once|or)\b.*$/i;
const NAME_PATTERNS = [
	/\b(?:talk|speak|chat)\s+(?:again\s+)?(?:with|to)\s+(?:the\s+)?((?:(?:Mr|Mrs|Ms|Dr|St)\.\s*)?[^,.;:()!?]+)/gi,
	/\breturn\s+to\s+(?:the\s+)?((?:(?:Mr|Mrs|Ms|Dr|St)\.\s*)?[^,.;:()!?]+)/gi,
	/\b(?:give|hand|show|bring|take)\s+[^,.;:()]+?\s+to\s+(?:the\s+)?((?:(?:Mr|Mrs|Ms|Dr|St)\.\s*)?[^,.;:()!?]+)/gi
];

// One candidate name -> clean NPC name, or "" for a pronoun/generic.
export function cleanNpcName(raw) {
	var name = String(raw || "").replace(/\s+/g, " ").trim()
		.replace(/^(?:the|a|an)\s+/i, "");
	var prev;
	do { prev = name; name = name.replace(NAME_TAIL, "").trim(); } while (name !== prev);
	name = name.replace(/\s+again$/i, "").replace(/['’]s$/i, "").trim();
	if (!name || name.length < 2 || PRONOUN.test(name) || GENERIC_LEAD.test(name)) return "";
	if (name.split(" ").length > 5) return "";
	return name;
}

function uniquePush(list, name) {
	if (name && !list.some(function (n) { return n.toLowerCase() === name.toLowerCase(); })) list.push(name);
}

// Clean NPC names a step's instruction refers to: "Talk to him again for
// the Translation." -> [] (a pronoun cannot identify anyone), "Return to
// Asgarnia Smith with the book." -> ["Asgarnia Smith"]. A link whose label
// IS one of those names adds its page title ("Asgarnia" -> page name).
export function cleanNpcNames(step) {
	var text = String((step && step.text) || "").replace(/\([^)]*\)/g, " ");
	var names = [];
	NAME_PATTERNS.forEach(function (re) {
		re.lastIndex = 0;
		var m;
		while ((m = re.exec(text))) uniquePush(names, cleanNpcName(m[1]));
	});
	((step && step.links) || []).forEach(function (l) {
		var label = String(l.label || l.page || "").toLowerCase().trim();
		if (!label) return;
		if (names.some(function (n) { return n.toLowerCase() === label; })) uniquePush(names, String(l.page || "").trim());
	});
	return names;
}

// Does a dialogue title name one of these NPCs? Role titles ("Archaeologist")
// will not; that is fine, the caller only needs this as positive evidence.
export function titleMatchesNames(title, names) {
	var got = normNpcName(title);
	if (!got || got.length < 3 || /choose|option/.test(got)) return false;
	return (names || []).some(function (name) {
		var want = normNpcName(name);
		if (!want || want.length < 3) return false;
		if (want === got) return true;
		var a = " " + want + " ", b = " " + got + " ";
		return a.indexOf(b) !== -1 || b.indexOf(a) !== -1;
	});
}

function subsOf(step) { return (step && (step.subs || step.sub)) || []; }

// The alternative conversations of one target: each {{Chat options}} block.
export function branchesForTarget(target) {
	if (target && Array.isArray(target.chatBranches) && target.chatBranches.length >= 1) return target.chatBranches.slice();
	return target && target.chat ? [target.chat] : [];
}

// Dialogue targets for a step, one per (sub-step or parent) x branch, sub-
// steps first (a conversation matching a sub belongs to that sub). Option
// keys are namespaced by step so several lookahead steps can keep their own
// candidate pointers in one option tracker.
export function dialogueTargets(step, subDone) {
	var targets = [], sk = stepKey(step);
	var names = cleanNpcNames(step);
	subsOf(step).forEach(function (sub, k) {
		if (!sub.chat || (subDone && subDone(k))) return;
		var subNames = cleanNpcNames(sub);
		var branches = branchesForTarget(sub), offset = 0;
		branches.forEach(function (chat, b) {
			targets.push({ chat: chat, branchIndex: b, branchCount: branches.length, chainOffset: offset,
				subIndex: k, label: sub.text, optionKey: sk + "|sub:" + k + "#" + b,
				npcNames: subNames.length ? subNames : names });
			offset += chat.split(" / ").length;
		});
		targets.forEach(function (t) { if (t.subIndex === k) t.chainTotal = offset; });
	});
	var branches = branchesForTarget(step), offset = 0;
	branches.forEach(function (chat, b) {
		targets.push({ chat: chat, branchIndex: b, branchCount: branches.length, chainOffset: offset,
			subIndex: null, label: step.text, optionKey: sk + "|parent#" + b, npcNames: names });
		offset += chat.split(" / ").length;
	});
	targets.forEach(function (t) { if (t.subIndex === null) t.chainTotal = offset; });
	return targets;
}

export function stepHasChat(step) {
	return !!(step && (step.chat || (step.chatBranches || []).length || subsOf(step).some(function (s) { return s.chat; })));
}

const GENERIC_REPLY = /^(?:yes|no|ok|okay|sure|continue|accept|decline|goodbye|bye|nevermind|never mind|maybe|thanks|thank you|yes please|no thanks|no thank you|go on|alright|fine|agree|hello|hi|hey|nothing|leave|cancel|back)$/;

// How much a matched candidate proves. "strong": real option text (exact or
// a >=4-char substring), "weak": Any, a bare number, a one-word confirm, or
// fuzzy token overlap. Only weak matches can be vetoed by an NPC title.
export function candidateStrength(chat, ci, opts) {
	var cands = String(chat || "").split(" / ").map(function (c) { return c.trim(); });
	if (ci < 0 || ci >= cands.length) return { strong: false, kind: "any", score: 0 };
	var cand = cands[ci];
	if (/^any$/i.test(cand)) return { strong: false, kind: "any", score: 0 };
	var nm = /^(\d)[.)]?\s*(.*)$/.exec(cand);
	var text = normOpt(nm ? nm[2] : cand);
	if (!text) return { strong: false, kind: "number", score: 0 };
	if (GENERIC_REPLY.test(text) || (text.indexOf(" ") === -1 && text.length < 4)) return { strong: false, kind: "generic", score: 0 };
	var opt = bestOptionFor(cand, opts) || bestOptionFor(cand, opts, true);
	var score = opt ? optTextScore(text, normOpt(opt.text || "")) : 0;
	return { strong: score >= 2 && text.length >= 4, kind: "text", score: score };
}

// A strong match is still refused when the speaker is positively another
// NPC this guide names elsewhere (The Fremennik Trials asks every NPC the
// same Merchant's-trial question). Role titles ("Archaeologist") name no
// guide NPC, so they never veto. The matched target's own speakers (a sub-
// step's NPC under a parent that names nobody) are checked first.
function titleNamesOtherNpc(title, step, steps, target) {
	if (!title) return false;
	if (target && titleMatchesNames(title, target.npcNames)) return false;
	if (titleMatchesNames(title, cleanNpcNames(step))) return false;
	return (steps || []).some(function (other) {
		return other !== step && titleMatchesNames(title, cleanNpcNames(other));
	});
}

function notDone(steps, isDone, from, to) {
	var out = [];
	for (var i = from; i < to; i++) if (!isDone(steps[i])) out.push(i);
	return out;
}

// Match one step's dialogue targets against an options screen.
export function matchStepDialogue(step, dlg, ctx) {
	ctx = ctx || {};
	var opts = (dlg && dlg.opts) || [];
	if (!opts.length) return null;
	var subDone = ctx.isSubDone ? function (k) { return ctx.isSubDone(step, k); } : null;
	var candStart = ctx.candStart || function () { return 0; };
	var title = (dlg && dlg.title) || "";
	var hits = [];
	dialogueTargets(step, subDone).forEach(function (t) {
		var start = candStart(t.optionKey) || 0;
		var m = matchOptions(t.chat, opts, ctx.screenIdx, start);
		if (!m.length) return;
		var ci = matchedCandIndex(t.chat, opts, ctx.screenIdx, start);
		var strength = candidateStrength(t.chat, ci, opts);
		if (!strength.strong && dialogTitleConflicts(t, title)) return;
		if (strength.strong && titleNamesOtherNpc(title, step, ctx.allSteps, t)) return;
		var last = lastIdx(t.chat);
		hits.push({ target: t, matches: m, candIndex: ci, strength: strength,
			progress: last > 0 ? Math.max(0, ci) / last : (ci >= 0 ? 1 : 0) });
	});
	if (!hits.length) return null;
	// Sub-steps keep precedence; among a parent's alternative branches the one
	// furthest through its own chain owns the screen.
	var best = hits.find(function (h) { return h.target.subIndex !== null; });
	if (!best) {
		best = hits[0];
		hits.forEach(function (h) { if (h.progress > best.progress) best = h; });
	}
	var all = [];
	best.matches.forEach(function (o) { if (all.indexOf(o) === -1) all.push(o); });
	hits.forEach(function (h) { h.matches.forEach(function (o) { if (all.indexOf(o) === -1) all.push(o); }); });
	return { best: best, hits: hits, matches: all, strong: hits.some(function (h) { return h.strength.strong; }) };
}

function lastIdx(chat) {
	var cands = String(chat || "").split(" / "), last = -1;
	for (var i = 0; i < cands.length; i++) {
		var c = cands[i].trim();
		if (c && !/^any$/i.test(c) && (/^\d/.test(c) || c.split(/\s+/).length >= 2)) last = i;
	}
	return last;
}

// Which step does this dialogue belong to? Scans steps[startIdx ..
// startIdx+6] (done steps skipped). Priority 1: options matching a step's
// chat branches; the first open step accepts any match, later steps only a
// strong text match (so "Any"/"1"/"Yes" never jump ahead). Priority 2: the
// speaker's title naming a chatless "Talk to X" step within startIdx+3.
export function matchDialogueLookahead(steps, startIdx, dlg, ctx) {
	ctx = ctx || {};
	steps = steps || [];
	if (!dlg || startIdx < 0 || startIdx >= steps.length) return null;
	var isDone = ctx.isDone || ctx.isStepDone || function () { return false; };
	var windowSize = ctx.window == null ? DIALOGUE_WINDOW : ctx.window;
	var end = Math.min(steps.length - 1, startIdx + windowSize);
	var mctx = Object.assign({ allSteps: ctx.allSteps || steps }, ctx);
	var first = -1;
	if (dlg.opts && dlg.opts.length) {
		var optionResult = function (i, r) {
			var skipped = notDone(steps, isDone, startIdx, i);
			var bt = r.best.target;
			return { stepIndex: i, skippedIndices: skipped, source: "dialogue-option",
				matchedBranch: bt.branchIndex, target: bt, hits: r.hits, matches: r.matches,
				candIndex: r.best.candIndex, strong: r.strong,
				confidence: i === first ? (r.strong ? 0.95 : 0.8) : 0.9,
				reason: (i === first ? "options matched" : "options for a later step matched (" + (skipped.length) + " skipped)") +
					": \"" + (r.matches[0] && r.matches[0].text || "") + "\"" + (bt.branchCount > 1 ? " [branch " + (bt.branchIndex + 1) + "/" + bt.branchCount + "]" : "") };
		};
		// A weak hit on the current step (bare number, fuzzy overlap) is only a
		// fallback: exactly one later step matching strongly owns the screen
		// (Desert Treasure: "Talk to the bartender again" vs Eblis' menu).
		var weakFallback = null, laterStrong = [];
		for (var i = startIdx; i <= end; i++) {
			if (isDone(steps[i])) continue;
			if (first < 0) first = i;
			var r = matchStepDialogue(steps[i], dlg, mctx);
			if (!r) continue;
			if (i === first) {
				if (r.strong) return optionResult(i, r);
				weakFallback = optionResult(i, r);
				continue;
			}
			if (!r.strong) continue;
			if (!weakFallback) return optionResult(i, r);
			laterStrong.push(optionResult(i, r));
		}
		if (weakFallback) return laterStrong.length === 1 ? laterStrong[0] : weakFallback;
	}
	var title = dlg.title || dlg.speaker || "";
	if (!title || /choose|option/i.test(title)) return null;
	var npcEnd = Math.min(steps.length - 1, startIdx + (ctx.npcWindow == null ? NPC_WINDOW : ctx.npcWindow));
	for (var j = startIdx; j <= npcEnd; j++) {
		var s = steps[j];
		if (isDone(s)) continue;
		var names = cleanNpcNames(s);
		if (!(s.actionType === "talk" || names.length)) continue;
		if (!titleMatchesNames(title, names)) continue;
		// This NPC's conversation is a step with options: wait for them
		// rather than claiming a later chatless step.
		if (stepHasChat(s)) return null;
		var sk = notDone(steps, isDone, startIdx, j);
		return { stepIndex: j, skippedIndices: sk, source: "npc-title", chatless: true,
			matchedBranch: null, target: null, matches: [], candIndex: -1, strong: false,
			confidence: sk.length ? 0.75 : 0.85,
			reason: "talking to " + title + (sk.length ? " (" + sk.length + " skipped)" : "") };
	}
	return null;
}

const TRAVEL_HEAD = /^(?:(?:then|next|now|finally)[, ]+)?(?:walk|run|go|head|travel|climb|enter|return|teleport|cross|move|sail|jump|hop|fly)\b/i;

// The last action of "travel ... and <action>": "Run south to the shed and
// steal a cowbell" -> "steal a cowbell". Null when the step is not that
// shape or the travel part is itself several sentences.
export function finalActionClause(text) {
	text = String(text || "").replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim().replace(/[.!]+$/, "");
	if (!TRAVEL_HEAD.test(text)) return null;
	var m = /^(.*?)\s*(?:,\s*)?\b(?:and(?: then)?|then)\s+(.+)$/i.exec(text);
	if (!m || /[.;]/.test(m[1])) return null;
	var tail = m[2].trim();
	if (TRAVEL_HEAD.test(tail) || /\b(?:and|then)\b/i.test(tail) || /[.;,]/.test(tail)) return null;
	return tail;
}

function chatEligible(step) {
	return step && !stepHasChat(step) && !subsOf(step).length;
}

// Chat-line evidence for one step, with the final-clause rule.
export function chatTriggerForStep(step, line) {
	if (!chatEligible(step)) return null;
	var tail = finalActionClause(step.text);
	if (tail) {
		var hit = chatMatchesStepTrigger({ text: tail }, line);
		if (hit) return { trigger: hit, clause: "final" };
	}
	if (/\b(?:and then|then)\b/i.test(step.text || "")) return null;
	var got = chatMatchesStepTrigger(step, line);
	return got ? { trigger: got, clause: "whole" } : null;
}

// Which step does this chat line complete? steps[startIdx .. startIdx+4].
export function matchChatLookahead(steps, startIdx, line, isStepDone, opts) {
	steps = steps || [];
	var isDone = isStepDone || function () { return false; };
	if (startIdx < 0 || startIdx >= steps.length) return null;
	var end = Math.min(steps.length - 1, startIdx + ((opts && opts.window) == null ? CHAT_WINDOW : opts.window));
	var first = -1;
	for (var i = startIdx; i <= end; i++) {
		if (isDone(steps[i])) continue;
		if (first < 0) first = i;
		var r = chatTriggerForStep(steps[i], line);
		if (!r) continue;
		// A later step only on a specific trigger ("cowbell"), not a 3-letter scrap.
		if (i !== first && r.trigger.length < 4) continue;
		var skipped = notDone(steps, isDone, startIdx, i);
		return { stepIndex: i, skippedIndices: skipped, trigger: r.trigger, clause: r.clause, source: "chat",
			confidence: i === first ? 0.9 : 0.8,
			reason: "chat confirmed " + r.trigger + (skipped.length ? " (" + skipped.length + " skipped)" : "") };
	}
	return null;
}

var JOURNAL_STOP = " the you your are and not for with into what that this will its from his her out back down over near then them a an of to in on at is it as be by i me my we he she they was were has have had been should must can could would need needs now some any all also there here which who whom when where while about after before again just than very more most talk speak return go get make use find bring take ";

function journalTokens(text) {
	return String(text || "").toLowerCase().replace(/['’]s\b/g, "").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/)
		.filter(function (t) { return t.length > 2 && JOURNAL_STOP.indexOf(" " + t + " ") === -1; })
		.map(function (t) { return t.length > 4 ? t.replace(/(?:ies)$/, "y").replace(/(?<![su])s$/, "") : t; });
}

// RS3's Quest Journal / Activity Tracker text -> the step it describes.
// Confidence is mostly the share of the step's meaningful words the journal
// contains (needs >= 2 shared words; 2-word overlaps and steps discounted).
export function matchJournalObjective(steps, startIdx, journalText, opts) {
	steps = steps || [];
	var minConf = (opts && opts.minConfidence) || JOURNAL_MIN_CONFIDENCE;
	var jt = journalTokens(journalText);
	if (jt.length < 2) return null;
	var jset = new Set(jt);
	var best = null;
	for (var i = Math.max(0, startIdx || 0); i < steps.length; i++) {
		var st = Array.from(new Set(journalTokens(steps[i] && steps[i].text)));
		if (st.length < 2) continue;
		var hits = st.filter(function (t) { return jset.has(t); }).length;
		if (hits < 2) continue;
		// Two-word steps ("Bandit Camp") are too vague to sync on by themselves;
		// a bit of weight on how much of the journal the step explains breaks ties.
		var base = (hits / st.length) * (st.length <= 2 ? 0.6 : hits === 2 ? 0.85 : 1);
		var conf = 0.8 * base + 0.2 * (hits / jset.size);
		if (!best || conf > best.confidence + 1e-9) best = { stepIndex: i, confidence: conf, hits: hits };
	}
	if (!best || best.confidence < minConf) return null;
	var isDone = (opts && opts.isDone) || function () { return false; };
	return Object.assign(best, { source: "journal",
		skippedIndices: notDone(steps, isDone, Math.max(0, startIdx || 0), best.stepIndex),
		reason: "quest journal matches step " + (best.stepIndex + 1) + " (" + Math.round(best.confidence * 100) + "%)" });
}

// Bounded ring buffer of auto-progress decisions (newest last).
export class DecisionLog {
	constructor(limit) { this.limit = limit || 20; this.items = []; }
	push(entry) {
		var e = Object.assign({ ts: Date.now(), fromIdx: -1, toIdx: -1, source: "", confidence: 0, reason: "", skippedCount: 0 }, entry || {});
		this.items.push(e);
		while (this.items.length > this.limit) this.items.shift();
		return e;
	}
	entries() { return this.items.slice(); }
	clear() { this.items.length = 0; }
	get size() { return this.items.length; }
}

// Stateful wrapper: locates the current step in the flat list and runs the
// lookahead matchers against it, recording what it decides.
export function createProgressEngine(opts) {
	opts = opts || {};
	var getSteps = opts.getSteps || opts.getFlatSteps || function () { return []; };
	var isDone = opts.isDone || opts.isStepDone || function () { return false; };
	var log = new DecisionLog(opts.logSize || 20);
	function steps() { var s = getSteps(); return Array.isArray(s) ? s : []; }
	function indexOf(step, list) {
		list = list || steps();
		if (!step) return -1;
		var i = list.indexOf(step);
		if (i !== -1) return i;
		var key = stepKey(step);
		for (var j = 0; j < list.length; j++) if (list[j] && stepKey(list[j]) === key) return j;
		return -1;
	}
	// The current step's position, or the first open step.
	function startIndex(current) {
		var list = steps();
		var i = indexOf(current, list);
		if (i !== -1) return i;
		for (var j = 0; j < list.length; j++) if (!isDone(list[j])) return j;
		return -1;
	}
	return {
		steps: steps, indexOf: indexOf, startIndex: startIndex,
		dialogue: function (dlg, current, ctx) {
			var list = steps();
			return matchDialogueLookahead(list, startIndex(current), dlg, Object.assign({ isDone: isDone, allSteps: list }, ctx || {}));
		},
		chat: function (line, current) { return matchChatLookahead(steps(), startIndex(current), line, isDone); },
		journal: function (text, current) {
			return matchJournalObjective(steps(), startIndex(current), text, { isDone: isDone });
		},
		record: function (fromIdx, decision) {
			return log.push({ fromIdx: fromIdx, toIdx: decision.stepIndex, source: decision.source,
				confidence: decision.confidence, reason: decision.reason,
				skippedCount: (decision.skippedIndices || []).length });
		},
		getDecisionLog: function () { return log.entries(); },
		clearLog: function () { log.clear(); }
	};
}
