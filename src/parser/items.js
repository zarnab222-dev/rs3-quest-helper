import {splitParams, namedParam, cleanMarkup, extractChat, resolveTemplates} from "./wikitext.js";

export function parseRecipe(wt) {
	var idx = wt.search(/\{\{Infobox Recipe/i);
	if (idx === -1) return null;
	var depth = 0, end = -1;
	for (var i = idx; i < wt.length - 1; i++) {
		var two = wt.substr(i, 2);
		if (two === "{{") { depth++; i++; }
		else if (two === "}}") { depth--; i++; if (!depth) { end = i + 1; break; } }
	}
	if (end === -1) return null;
	var parts = splitParams(wt.slice(idx + 2, end - 2));
	function clean(v) { return v ? extractChat(cleanMarkup(resolveTemplates(v))).text : ""; }
	var mats = [];
	for (var m = 1; m <= 12; m++) {
		var mat = namedParam(parts, "mat" + m);
		if (!mat) break;
		var q = namedParam(parts, "mat" + m + "quantity") || namedParam(parts, "mat" + m + "qty") || "1";
		mats.push(clean(q) + "× " + clean(mat));
	}
	if (!mats.length) return null;
	var skill = clean(namedParam(parts, "skill1") || namedParam(parts, "skill") || "");
	var lvl = clean(namedParam(parts, "skill1lvl") || namedParam(parts, "level") || "");
	return { mats: mats, skill: skill, level: lvl };
}

// Turn a rendered shop-locations section into rows of
// { text: "Seller — Location — price", page: "Shop article title" }.
export function parseShopRows(html) {
	var rows = [];
	try {
		var doc = new DOMParser().parseFromString(html, "text/html");
		var table = doc.querySelector("table");
		if (!table) return rows;
		var trs = table.querySelectorAll("tr");
		for (var i = 1; i < trs.length && rows.length < 5; i++) {
			var cells = trs[i].querySelectorAll("td");
			if (!cells.length) continue;
			var texts = [];
			for (var c = 0; c < Math.min(cells.length, 2); c++) {
				var t = cells[c].textContent.replace(/\s+/g, " ").trim();
				if (t) texts.push(t);
			}
			// Sell price column (position 3) when the table has one.
			if (cells.length > 3) {
				var price = cells[3].textContent.replace(/\s+/g, " ").trim();
				if (price) texts.push(price);
			}
			if (!texts.length) continue;
			var row = { text: texts.join(" — "), page: null };
			var a = cells[0].querySelector("a[title]");
			if (a) row.page = a.getAttribute("title");
			if (cells.length > 5 && /member/i.test(cells[5].textContent)) row.text += " (members)";
			// Location-implied unlocks (buildable camps, gated cities).
			if (cells.length > 1) row.lock = locationLockNote(cells[1].textContent);
			rows.push(row);
		}
	} catch (e) { /* tolerate table changes */ }
	return rows;
}

// First sentence of a shop's intro that hints at an unlock requirement.
export function questLockNote(extract) {
	if (!extract) return null;
	var sentences = extract.split(". ");
	for (var i = 0; i < sentences.length; i++) {
		if (/quest|requir|unlock|only (be )?(accessed|used|entered)|after (complet|start|build)|must (have|be)|(be )?built|constructed/i.test(sentences[i])) {
			var s = sentences[i].trim();
			if (s && !/\.$/.test(s)) s += ".";
			return s.length > 160 ? s.slice(0, 157) + "…" : s;
		}
	}
	return null;
}

// Some shop locations imply an unlock by themselves (buildable camps,
// quest-gated cities) even when the shop's own page never says so.
var GATED_LOCATIONS = [
	[/anachronia|base camp/i, "Anachronia base camp — the shop's building must be constructed at your camp first."],
	[/fort forinthry/i, "Fort Forinthry — the relevant building must be constructed (New Foundations)."],
	[/prifddinas/i, "Prifddinas — requires completing Plague's End."],
	[/zanaris/i, "Zanaris — requires Lost City."],
	[/sophanem/i, "Sophanem — requires starting Icthlarin's Little Helper."],
	[/menaphos/i, "Menaphos — requires The Jack of Spades."],
	[/keldagrim/i, "Keldagrim — requires starting The Giant Dwarf."],
	[/dorgesh-kaan/i, "Dorgesh-Kaan — requires Death to the Dorgeshuun."],
	[/lletya/i, "Lletya — requires starting Mourning's End Part I."],
	[/miscellania|etceteria/i, "Miscellania — requires The Fremennik Trials."],
	[/mos le'harmless/i, "Mos Le'Harmless — requires Cabin Fever."],
	[/ape atoll|marim/i, "Ape Atoll — requires Monkey Madness."],
	[/oo'glog/i, "Oo'glog — requires As a First Resort."],
	[/city of um/i, "City of Um — requires the Necromancy! questline."]
];

export function locationLockNote(location) {
	if (!location) return null;
	for (var i = 0; i < GATED_LOCATIONS.length; i++) {
		if (GATED_LOCATIONS[i][0].test(location)) return GATED_LOCATIONS[i][1];
	}
	return null;
}
export const NON_ITEMS = ["backpack", "bank", "tool belt", "lodestone", "grand exchange", "combat", "quick guide"];

export function groupQuestItems(guide = {}) {
	const buckets = {required: [], teleports: [], combat: [], recommended: [], obtainedDuring: []};
	const seen = new Set();
	const details = guide.details || {};
	const linked = new Map();
	for (const section of guide.sections || []) {
		for (const it of section.items || []) {
			const key = it.name.toLowerCase();
			if (NON_ITEMS.includes(key)) continue;
			const prior = linked.get(key);
			linked.set(key,{name:it.name,page:it.page || prior?.page,qty:Math.max(prior?.qty || 1,it.qty || 1),
				recommended:(prior?.recommended ?? true) && (section.needed || []).some(line =>
					/^recommended:/i.test(line) && line.toLowerCase().includes(key))});
		}
	}
	function add(entry, fallback, explicitRecommendation = false) {
		const text = (typeof entry === "string" ? entry : entry.text || entry.name || "").trim();
		const counted = /^(\d+)(?:\s*[\u00d7x]\s*|\s+)(.+)$/i.exec(text);
		const name = entry.name || counted?.[2] || text;
		const key = name.toLowerCase();
		const item = linked.get(key);
		const qty = Math.max(entry.qty || 1, Number(counted?.[1]) || 1, item?.qty || 1);
		const page = entry.page || item?.page;
		if (!key || seen.has(key) || NON_ITEMS.includes(key) || /^none\b/i.test(text)) return;
		seen.add(key);
		let bucket = fallback;
		if (explicitRecommendation) bucket = "recommended";
		else if (/obtain(?:ed|able) during|during the quest|found during/i.test(text)) bucket = "obtainedDuring";
		else if (fallback !== "obtainedDuring" && /teleport|lodestone|fairy ring|games necklace|amulet of glory|ring of duelling/i.test(text)) bucket = "teleports";
		else if (fallback !== "obtainedDuring" && /\b(food|armour|armor|weapon|combat|prayer potion|shield)\b/i.test(text)) bucket = "combat";
		buckets[bucket].push(qty > 1 || counted || page ? {
			name, page:page || name, qty, label:qty > 1 ? qty + "\u00d7 " + name : name
		} : text);
	}
	for (const entry of details.items || []) add(entry,"required");
	for (const entry of details.recommended || []) add(entry,"recommended");
	const references = [...seen];
	for (const section of guide.sections || []) {
		for (const line of section.needed || []) {
			// Older parsed guides stored standalone walkthrough instructions here.
			if (/^(?:start|complete|finish) (?:the |a |this |your )?(?:(?:last|next|final|first) )?(?:subquest|quest|step)\b|^(?:talk|speak|travel|return|go|head) to\b/i.test(line)) continue;
			if (!(section.items || []).some(it => line.toLowerCase().includes(it.name.toLowerCase()))) {
				const recommended = /^Recommended:/i.test(line);
				add(line.replace(/^Recommended:\s*/i, ""), recommended ? "recommended" : "required", recommended);
			}
		}
	}
	for (const [key,it] of linked) {
		const tokens = value => " " + value.replace(/[^a-z0-9]+/g," ").trim() + " ";
		if (references.some(ref => tokens(ref).includes(tokens(key)))) continue;
		add(it,
			it.recommended ? "recommended" : details.items?.length ? "obtainedDuring" : "required", it.recommended);
	}
	return buckets;
}
