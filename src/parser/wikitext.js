import { parseTaskTitle } from "./tasks.js";
import { npcNamesForText, stepTriggers } from "../alt1/assist.js";

export function normName(s) {
	// Wiki page names carry disambiguators RuneMetrics doesn't use —
	// "Tears of Guthix (quest)" vs "Tears of Guthix".
	return s.toLowerCase()
		.replace(/\((mini)?quest\)|\(saga\)|\(minigame\)/g, "")
		.replace(/&/g, "and")
		.replace(/[^a-z0-9]+/g, "");
}

function ordinal(n) {
	var v = n % 100;
	if (v >= 11 && v <= 13) return n + "th";
	return n + (["th", "st", "nd", "rd"][n % 10] || "th");
}

export function floorPrefForLocale(lang) {
	lang = (lang || "").toLowerCase();
	return (lang === "en-us" || lang === "en-ca") ? "us" : "uk";
}

export function floorText(usNum, conv) {
	var n = parseInt(usNum, 10);
	if (isNaN(n)) return "floor " + (usNum || "");
	if (conv === "us") return n <= 0 ? "basement" : ordinal(n) + " floor";
	var uk = n - 1;
	if (uk < 0) return "basement";
	if (uk === 0) return "ground floor";
	return ordinal(uk) + " floor";
}

export function parseTimelineOrder(html) {
	var doc = new DOMParser().parseFromString(html, "text/html");
	var tables = doc.querySelectorAll("table.wikitable");
	var rank = {}, n = 0;
	for (var t = 0; t < tables.length; t++) {
		var rows = tables[t].querySelectorAll("tr");
		for (var r = 0; r < rows.length; r++) {
			var cell = rows[r].querySelector("td");
			if (!cell) continue; // header row
			var a = cell.querySelector("a[title]");
			if (!a) continue;
			var key = normName(a.getAttribute("title"));
			if (key && !(key in rank)) rank[key] = n++;
		}
	}
	return n ? rank : null;
}
var CHAT_OPEN = "@@C[";
var CHAT_CLOSE = "]C@@";
var MAP_OPEN = "@@M[";
var MAP_CLOSE = "]M@@";
var ITEM_OPEN = "@@I[";
var ITEM_CLOSE = "]I@@";
var IMG_OPEN = "@@P[";
var IMG_CLOSE = "]P@@";
var LINK_OPEN = "@@L[";
var LINK_CLOSE = "]L@@";
var NEEDED_MARK = "@@NEEDED@@";

// Split template params on top-level pipes (ignoring pipes nested in
// {{...}} or [[...]]).
export function splitParams(body) {
	var parts = [], depth = 0, cur = "";
	for (var i = 0; i < body.length; i++) {
		var two = body.substr(i, 2);
		if (two === "{{" || two === "[[") { depth++; cur += two; i++; }
		else if (two === "}}" || two === "]]") { depth--; cur += two; i++; }
		else if (body[i] === "|" && depth === 0) { parts.push(cur); cur = ""; }
		else cur += body[i];
	}
	parts.push(cur);
	return parts;
}

function unnamedParams(parts) {
	return parts.filter(function (p) {
		return !/^\s*[a-z0-9_ -]+\s*=/i.test(p);
	}).map(function (p) { return p.trim(); }).filter(Boolean);
}

export function namedParam(parts, key) {
	for (var i = 0; i < parts.length; i++) {
		var m = /^\s*([a-z0-9_ -]+)\s*=([\s\S]*)$/i.exec(parts[i]);
		if (m && m[1].trim().toLowerCase() === key) return m[2].trim();
	}
	return null;
}

// Map templates carry "x, y" coords plus optional plane/mapID params. The
// coords come either as a bare "103,93" arg or an "x:103,y:93" one.
// {{NPC map}} also names its NPC (npcname=), kept so a section-lead map
// can find the step about that NPC.
function mapSentinel(parts, args, npc) {
	var coords = null;
	args.forEach(function (a) {
		var c = /^(\d{1,5})\s*,\s*(\d{1,5})$/.exec(a) ||
			/^x:\s*(\d{1,5})\s*,\s*y:\s*(\d{1,5})$/i.exec(a);
		if (c) coords = { x: +c[1], y: +c[2] };
	});
	if (!coords) {
		var nx = namedParam(parts, "x"), ny = namedParam(parts, "y");
		if (nx && ny && /^\d{1,5}$/.test(nx) && /^\d{1,5}$/.test(ny)) coords = { x: +nx, y: +ny };
	}
	if (!coords) return "";
	var plane = namedParam(parts, "plane") || "0";
	var mapId = namedParam(parts, "mapid") || "-1";
	return MAP_OPEN + coords.x + "," + coords.y + "," + plane + "," + mapId + "," +
		encodeURIComponent(npc || "") + MAP_CLOSE;
}

function neededLine(src, recommended) {
	var out = NEEDED_MARK + (recommended ? "Recommended: " : "") + src;
	// Item links inside Needed lines are exact wiki page names —
	// keep them (with the required amount, when the guide gives one)
	// so the backpack scanner knows what to look for. But a "None …"
	// line lists no items, and a link with a SECTION anchor
	// ("[[Entrana#Equipment on Entrana|…]]") is a reference to a
	// place, not an item — only a potion DOSE anchor "(3)" belongs to
	// a real item — so neither should reach the scanner.
	if (!/^\s*none\b/i.test(src)) {
		var lm, lre = /\[\[([^\]|#]+)(?:#([^\]|]*))?(?:\|([^\]]*))?\]\]/g;
		while ((lm = lre.exec(src)) !== null) {
			var iname = lm[1].trim();
			var anchor = (lm[2] || "").trim();
			if (anchor && !/^\(\d+\)$/.test(anchor)) continue; // reference, not an item
			if (/^\(\d+\)$/.test(anchor)) iname += " " + anchor;
			var qty = 1;
			var before = /(\d+)\s*(?:x\s*)?$/i.exec(src.slice(Math.max(0, lm.index - 10), lm.index));
			var labelNum = /^(\d+)\s/.exec((lm[3] || "").trim());
			if (before) qty = +before[1];
			else if (labelNum) qty = +labelNum[1];
			out += ITEM_OPEN + iname + "|" + qty + ITEM_CLOSE;
		}
	}
	return out;
}

// Replace one innermost {{template}} at a time until none remain.
export function resolveTemplates(text, floorMode = "us") {
	for (var guard = 0; guard < 2000; guard++) {
		var m = /\{\{([^{}]*)\}\}/.exec(text);
		if (!m) break;
		var parts = splitParams(m[1]);
		var name = parts.shift().trim().toLowerCase().replace(/_/g, " ");
		var args = unnamedParams(parts);
		var out = "";
		if (name === "chat options" || name === "chat") {
			out = CHAT_OPEN + args.join(" / ") + CHAT_CLOSE;
		} else if (name === "needed" || name === "recommended") {
			var required = args.join(", ");
			var recommended = namedParam(parts, "recommended");
			out = [
				required && neededLine(required, name === "recommended"),
				recommended && neededLine(recommended, true)
			].filter(Boolean).join("\n");
		} else if (name === "checklist") {
			out = "\n" + args.join("\n") + "\n";
		} else if (name === "members") {
			out = args[0] && /^no$/i.test(args[0]) ? "F2P" : "Members";
		} else if (name === "sic") {
			out = args[0] || "";
		} else if (name === "coins") {
			out = (args[0] || "") + " coins";
		} else if (name === "fairycode" || name === "fairy code" || name === "fairyring") {
			// {{Fairycode|AJQ}} is a fairy-ring destination code — keep the
			// letters so "using fairy code AJQ" survives.
			out = "@@F[" + (args[0] || "").toUpperCase() + "]F@@";
		} else if (name === "floornumber") {
			out = floorText(args[0], floorMode);
		} else if (name === "questicon" || name === "questlink" || name === "questreq") {
			// {{QuestIcon|X}} names a quest (Ironman pathway tables) —
			// keep it as a clickable link, not dropped text.
			out = args[0] ? LINK_OPEN + args[0] + "|" + (namedParam(parts, "txt") || args[1] || args[0]) + LINK_CLOSE : "";
		} else if (name === "plink" || name === "plinkt" || name === "plinkp" || name === "ilink") {
			// {{plink|Metal spade (head)|txt=metal spade}} — RS3 Wiki picture+link item template.
			var pPage = args[0] || "";
			var pLabel = namedParam(parts, "txt") || namedParam(parts, "text") || namedParam(parts, "alt") || args[1] || pPage;
			out = pPage ? LINK_OPEN + pPage + "|" + pLabel + LINK_CLOSE : "";
		} else if (name === "main" || name === "see also" || name === "further") {
			var prefix = { main: "Main guide", "see also": "See also", further: "Further reading" }[name];
			if (args.length) out = prefix + ": " + args.map(function (page) {
				return LINK_OPEN + page + "|" + page + LINK_CLOSE;
			}).join(", ");
		} else if (name === "sc" || name === "scp") {
			// {{sc|Prayer}} / {{scp|Prayer|3}} skill icons -> plain text.
			out = (args[0] || "") + (args[1] ? " " + args[1] : "");
		} else if (name === "skillreq" || name === "skill req") {
			// {{Skillreq|Mining|35}} -> "Level 35 Mining". Recommended lists
			// chain a note after it: "... (to mine sandstone)".
			out = args[0] ? (args[1] ? "Level " + args[1] + " " + args[0] : args[0]) : "";
		} else if (name === "achievement") {
			// {{Achievement|Engage}} names an achievement — keep it as a
			// readable link instead of dropping it to a bare "Medium -".
			out = args[0] ? LINK_OPEN + args[0] + "|" +
				args[0].replace(/\s*\(achievement\)$/i, "") + LINK_CLOSE : "";
		} else if (name === "iconlink") {
			// Decorative icon + link ("transportation map icon"); keep its
			// label so the sentence still reads ("find a …"), then the map
			// link beside it carries the coordinates.
			out = namedParam(parts, "txt") || args[0] || "";
		} else if (name === "sq" || name === "!") {
			out = "|";
		} else if (name === "npc map" || name === "object map" || name === "map" || name === "maplink") {
			out = mapSentinel(parts, args, name === "npc map" ? namedParam(parts, "npcname") : null);
		}
		// Anything else (maps, refs, nav templates, {{QG}} ...) is dropped.
		text = text.slice(0, m.index) + out + text.slice(m.index + m[0].length);
	}
	return text;
}

export function cleanMarkup(text) {
	return text
		.replace(/<!--[\s\S]*?-->/g, "")
		.replace(/<ref[^>]*\/>/gi, "")
		.replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, "")
		.replace(/<br\s*\/?>/gi, " ")
		// <tabber> holds ALTERNATIVE paths (Dimension of Disaster's Black
		// Arm Gang vs Phoenix Gang). Each tab is "Label=" then content,
		// separated by "|-|". Turn each label into a heading (flagged as an
		// alternative so it's clear you only do one) and drop the separators,
		// so both paths parse as their own sections instead of leaking
		// "|-| Phoenix Gang=" into a step.
		.replace(/<tabber>([\s\S]*?)<\/tabber>/gi, function (_, inner) {
			return "\n" + inner
				.replace(/^\s*\|-\|\s*$/gm, "")
				.replace(/^\s*([^=|\n][^=\n]*?)\s*=\s*$/gm, "\n=== $1 (alternative path) ===\n") + "\n";
		})
		// <gallery> blocks list one image per line ("Name.png|caption")
		// with no [[File:]] brackets; convert each line to an image
		// sentinel BEFORE the generic tag strip removes the wrapper and
		// leaks the file names into the step text.
		.replace(/<gallery[^>]*>([\s\S]*?)<\/gallery>/gi, function (_, inner) {
			return inner.split("\n").map(function (line) {
				line = line.trim();
				if (!line) return "";
				var sep = line.indexOf("|");
				var name = (sep === -1 ? line : line.slice(0, sep)).replace(/^(File|Image):/i, "").trim();
				if (!/\.(png|jpe?g|gif|webp)$/i.test(name)) return "";
				var caption = sep === -1 ? "" : line.slice(sep + 1).trim();
				return IMG_OPEN + name + "|" + caption + IMG_CLOSE;
			}).join(" ");
		})
		// <imagemap> is a clickable navigation map (The Fremennik Trials):
		// a "File:X.png" line plus coordinate "rect …" links. Keep the
		// map image, drop the coordinate lines — otherwise the generic
		// tag strip leaks the filename and numbers into the step text.
		.replace(/<imagemap[^>]*>([\s\S]*?)<\/imagemap>/gi, function (_, inner) {
			var m = /(?:File|Image):\s*([^|\n\]]+?\.(?:png|jpe?g|gif|webp))/i.exec(inner);
			return m ? IMG_OPEN + m[1].trim() + "|" + IMG_CLOSE : "";
		})
		.replace(/<[^>]+>/g, "")
		.replace(/\[\[(?:File|Image):([^\[\]]*(?:\[\[[^\]]*\]\][^\[\]]*)*)\]\]/gi, function (_, inner) {
			// Keep guide images (puzzle solutions etc.) as sentinels; the
			// last non-formatting parameter is the caption.
			var parts = splitParams(inner);
			var name = parts.shift().trim();
			if (!/\.(png|jpe?g|gif|webp)$/i.test(name)) return "";
			var caption = "";
			parts.forEach(function (p) {
				p = p.trim();
				if (!p) return;
				if (/^(thumb|thumbnail|frame|frameless|border|right|left|center|none|baseline|sub|super|top|text-top|middle|bottom|text-bottom|upright[\s\S]*|x?\d+(x\d+)?px|link=[\s\S]*|alt=[\s\S]*|page=[\s\S]*|class=[\s\S]*|lang=[\s\S]*)$/i.test(p)) return;
				caption = p;
			});
			return IMG_OPEN + name + "|" + caption + IMG_CLOSE;
		})
		.replace(/\[\[Category:[^\]]*\]\]/gi, "")
		.replace(/\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?\|([^\]\n]*)\]\]/g, function (_, page, label) {
			return LINK_OPEN + page.trim() + "|" + label + LINK_CLOSE;
		})
		.replace(/\[\[([^\]#|\n]+)(?:#[^\]\n]*)?\]\]/g, function (_, page) {
			var p = page.trim();
			return LINK_OPEN + p + "|" + p + LINK_CLOSE;
		})
		.replace(/\[\[([^\]]*)\]\]/g, "$1")
		.replace(/\[https?:\/\/[^\s\]]+ ([^\]]*)\]/g, "$1")
		.replace(/'''''|'''|''/g, "")
		.replace(/&nbsp;/g, " ")
		.replace(/[ \t]+/g, " ");
}

// Pull chat-option and map sentinels out of a line -> { text, chat, maps }.
export function extractChat(line) {
	var chat = [];
	var maps = [];
	var links = [];
	const fairyCodes = [];
	var text = line.replace(/@@F\[([A-D][I-L][P-S])\]F@@/g, (_, code) => { fairyCodes.push(code); return code; }).replace(/@@F\[|\]F@@/g, "");
	var start;
	// Links first: replace each sentinel with its label so every other
	// extraction (chat, needed, notes) sees plain text; remember the
	// page for clickable names in steps.
	while ((start = text.indexOf(LINK_OPEN)) !== -1) {
		var lend = text.indexOf(LINK_CLOSE, start);
		if (lend === -1) { text = text.replace(LINK_OPEN, ""); continue; }
		var lbody = text.slice(start + LINK_OPEN.length, lend);
		var lsep = lbody.indexOf("|");
		var lpage = (lsep === -1 ? lbody : lbody.slice(0, lsep)).trim();
		var llabel = (lsep === -1 ? lbody : lbody.slice(lsep + 1)).trim();
		if (lpage && llabel) links.push({ page: lpage, label: llabel });
		text = text.slice(0, start) + llabel + text.slice(lend + LINK_CLOSE.length);
	}
	while ((start = text.indexOf(CHAT_OPEN)) !== -1) {
		var end = text.indexOf(CHAT_CLOSE, start);
		if (end === -1) { text = text.replace(CHAT_OPEN, ""); continue; }
		var inner = text.slice(start + CHAT_OPEN.length, end).trim();
		if (inner) chat.push(inner);
		text = text.slice(0, start) + text.slice(end + CHAT_CLOSE.length);
	}
	while ((start = text.indexOf(MAP_OPEN)) !== -1) {
		var mend = text.indexOf(MAP_CLOSE, start);
		if (mend === -1) { text = text.replace(MAP_OPEN, ""); continue; }
		var raw = text.slice(start + MAP_OPEN.length, mend).split(",");
		if (raw.length === 5) {
			var map = { x: +raw[0], y: +raw[1], plane: +raw[2], mapId: +raw[3] };
			if (raw[4]) map.npc = decodeURIComponent(raw[4]);
			maps.push(map);
		}
		text = text.slice(0, start) + text.slice(mend + MAP_CLOSE.length);
	}
	var items = [];
	while ((start = text.indexOf(ITEM_OPEN)) !== -1) {
		var iend = text.indexOf(ITEM_CLOSE, start);
		if (iend === -1) { text = text.replace(ITEM_OPEN, ""); continue; }
		var ibody = text.slice(start + ITEM_OPEN.length, iend);
		var isep = ibody.lastIndexOf("|");
		var iname = (isep === -1 ? ibody : ibody.slice(0, isep)).trim();
		var iqty = isep === -1 ? 1 : Math.max(1, parseInt(ibody.slice(isep + 1), 10) || 1);
		if (iname) items.push({ name: iname, qty: iqty });
		text = text.slice(0, start) + text.slice(iend + ITEM_CLOSE.length);
	}
	var images = [];
	while ((start = text.indexOf(IMG_OPEN)) !== -1) {
		var pend = text.indexOf(IMG_CLOSE, start);
		if (pend === -1) { text = text.replace(IMG_OPEN, ""); continue; }
		var body = text.slice(start + IMG_OPEN.length, pend);
		var sep = body.indexOf("|");
		var file = (sep === -1 ? body : body.slice(0, sep)).trim();
		var caption = sep === -1 ? "" : body.slice(sep + 1).replace(/\s+/g, " ").trim();
		if (file) images.push({ file: file, caption: caption });
		text = text.slice(0, start) + text.slice(pend + IMG_CLOSE.length);
	}
	// Scrub any leftover sentinel fragments (e.g. from wiki markup that
	// splits a sentinel across lines) so they never reach the UI.
	text = text.replace(/@@[CMIPL]\[|\][CMIPL]@@|@@NEEDED@@/g, "");
	// A dropped icon or an extracted map inside parentheses ("find a icon
	// (map).") leaves empty brackets behind — remove them, then tidy any
	// stray space before punctuation the removal exposes.
	text = text.replace(/\(\s*\)/g, " ").replace(/\s+([.,!?;:])/g, "$1");
	return {
		text: text.replace(/\s+/g, " ").trim(),
		fairyCodes,
		chat: chat.join(" / ") || null,
		// Each {{Chat options}} block separately: a line can hold ALTERNATIVE
		// conversations (Desert Treasure's Eblis), not one longer chain.
		chatBranches: chat.slice(),
		maps: maps,
		items: items,
		images: images,
		links: links
	};
}

// A wikitable cell may lead with HTML attributes separated from its
// content by a single top-level pipe: `align="center" width="100" |
// [[File:…]]`. Drop the attribute half so it doesn't leak into the row.
function stripCellAttrs(cell) {
	var depth = 0;
	for (var i = 0; i < cell.length; i++) {
		var two = cell.substr(i, 2);
		if (two === "[[" || two === "{{") { depth++; i++; }
		else if (two === "]]" || two === "}}") { depth--; i++; }
		else if (cell[i] === "|" && depth === 0) {
			var left = cell.slice(0, i);
			return (/=/.test(left) && !/\[\[|\{\{/.test(left)) ? cell.slice(i + 1) : cell;
		}
	}
	return cell;
}

// Parse a wikitable block (array of raw lines) into display rows.
function parseTable(lines, floorMode) {
	var rows = [], cells = [];
	function flush() {
		var texts = [], maps = [], links = [];
		cells.forEach(function (c) {
			var parsed = extractChat(cleanMarkup(resolveTemplates(stripCellAttrs(c), floorMode)));
			if (parsed.text) texts.push(parsed.text);
			maps = maps.concat(parsed.maps);
			links = links.concat(parsed.links);
		});
		if (texts.length) rows.push({ text: texts.join(" — "), maps: maps, links: links });
		cells = [];
	}
	lines.forEach(function (line) {
		line = line.trim();
		if (/^\{\|/.test(line) || /^\|\}/.test(line) || /^\|\+/.test(line) || /^!/.test(line)) return;
		if (/^\|-/.test(line)) { flush(); return; }
		if (/^\|/.test(line)) {
			line.slice(1).split("||").forEach(function (c) { cells.push(c); });
		} else if (cells.length) {
			cells[cells.length - 1] += " " + line;
		}
	});
	flush();
	return rows;
}

export function parseQuickGuide(wikitext, opts = {}) {
	var sections = [];
	var current = null;
	// Prose that appears in a section BEFORE its first step (a "highly
	// recommended…" tip under a {{Needed}}). Held here and attached to the
	// first step as a note, instead of leaking into the Items-needed list.
	var pendingNote = "";
	var pendingLinks = [];
	// A {{Map}} placed at the top of a section (Holy Grail's "The location
	// to blow the whistle", which the step refers to as "the map on the
	// right") — buffered and attached to that first step, since we have no
	// side panel to show it in.
	var pendingMaps = [];
	var lines = wikitext.split("\n");
	var i;

	// Pre-pass: pull out wikitable blocks so template resolution does not
	// mangle them; leave a placeholder line referencing the parsed rows.
	var tables = [];
	var kept = [];
	for (i = 0; i < lines.length; i++) {
		if (/^\s*\{\|/.test(lines[i])) {
			var tbl = [];
			while (i < lines.length && !/^\s*\|\}/.test(lines[i])) tbl.push(lines[i++]);
			if (i < lines.length) tbl.push(lines[i]);
			tables.push(parseTable(tbl, opts.floorMode));
			kept.push("%%TABLE:" + (tables.length - 1) + "%%");
		} else {
			kept.push(lines[i]);
		}
	}

	function newSection(title) {
		current = { title: title, needed: [], steps: [], images: [] };
		sections.push(current);
		pendingNote = "";
		pendingLinks = [];
		pendingMaps = [];
	}

	function lastStep() {
		return current && current.steps.length ? current.steps[current.steps.length - 1] : null;
	}

	// A section that never got a step keeps its buffered tip as info (so a
	// note-only section isn't lost); otherwise the first step already took
	// it. An NPC map whose NPC no step mentioned falls back to the first
	// step. Called when a section ends.
	function flushPending() {
		if (pendingNote && current && !current.steps.length) {
			current.steps.push({ text: pendingNote, chat: null, links: pendingLinks, maps: [], sub: [] });
		}
		if (pendingMaps.length && current && current.steps.length) {
			current.steps[0].maps = pendingMaps.concat(current.steps[0].maps);
		}
		pendingNote = "";
		pendingLinks = [];
		pendingMaps = [];
	}

	// Does this step talk about `npc` (a link to it, or its name in the text)?
	function stepMentions(step, npc) {
		var want = npc.toLowerCase();
		return step.links.some(function (l) { return l.page.toLowerCase() === want; }) ||
			step.text.toLowerCase().indexOf(want) !== -1;
	}

	// Section-lead maps for a new step: unnamed maps belong to the first
	// step (the one they're "on the right" of); an {{NPC map}} waits for
	// the step about its NPC (Knight's Sword opens with Thurgo's hut, but
	// its first step is Squire Asrol).
	function takePendingMaps(step) {
		var first = !current.steps.length;
		var take = [], keep = [];
		pendingMaps.forEach(function (m) {
			if (m.npc ? stepMentions(step, m.npc) : first) take.push(m);
			else keep.push(m);
		});
		pendingMaps = keep;
		if (take.length) step.maps = take.concat(step.maps);
	}

	function startStep(step) {
		if (pendingNote) {
			step.note = pendingNote;
			step.links = step.links.concat(pendingLinks);
			pendingNote = "";
			pendingLinks = [];
		}
		takePendingMaps(step);
		current.steps.push(step);
	}

	// Templates like {{Checklist|...}} span multiple lines, so resolve
	// them over the whole document, then walk the resulting lines.
	var resolved = cleanMarkup(resolveTemplates(kept.join("\n"), opts.floorMode));

	resolved.split("\n").forEach(function (ln) {
		var trimmed = ln.trim();
		if (!trimmed) return;

		var h = /^==+\s*(.*?)\s*=+=$/.exec(trimmed);
		if (h) {
			flushPending();
			var title = extractChat(h[1]).text;
			if (/^(overview|rewards?|required items|credits)$/i.test(title)) current = null;
			else newSection(title);
			return;
		}
		if (!current) return;

		var tm = /^%%TABLE:(\d+)%%$/.exec(trimmed);
		if (tm) {
			var rows = tables[+tm[1]];
			if (rows.length) {
				var host = lastStep();
				if (!host) {
					var heading = rows.some(row => row.maps.length) ? "Locations" : current.title || "Checklist";
					host = { text: heading + ":", chat: null, links: [], maps: [], sub: [] };
					startStep(host);
				}
				host.sub = host.sub.concat(rows);
			}
			return;
		}

		if (trimmed.indexOf(NEEDED_MARK) !== -1) {
			var neededLine = extractChat(trimmed.split(NEEDED_MARK).join(""));
			if (neededLine.text) current.needed.push(neededLine.text);
			if (neededLine.items.length) {
				current.items = (current.items || []).concat(neededLine.items);
			}
			if (neededLine.images.length) current.images = current.images.concat(neededLine.images);
			return;
		}

		var b = /^(\*+|#+)\s*(.*)$/.exec(trimmed);
		if (b) {
			var depth = b[1].length;
			var parsedLine = extractChat(b[2]);
			if (!parsedLine.text && !parsedLine.chat && !parsedLine.images.length) return;
			if (depth === 1 || !lastStep()) {
				var step = { text: parsedLine.text, chat: parsedLine.chat, chatBranches: parsedLine.chatBranches, fairyCodes: parsedLine.fairyCodes, maps: parsedLine.maps, images: parsedLine.images, links: parsedLine.links, sub: [] };
				startStep(step);
			} else {
				lastStep().sub.push({ text: parsedLine.text, chat: parsedLine.chat, chatBranches: parsedLine.chatBranches, fairyCodes: parsedLine.fairyCodes, maps: parsedLine.maps, links: parsedLine.links });
				if (parsedLine.images.length) {
					lastStep().images = (lastStep().images || []).concat(parsedLine.images);
				}
			}
			return;
		}

		// Loose prose inside a section: attach as a note to the last step.
		// A leading ":"/";" is definition-list indentation (a tip), not
		// content. Images on their own line belong to the latest step, or
		// the section when no step exists yet. Prose that arrives BEFORE the
		// first step is buffered (pendingNote) for that step rather than
		// dumped into the Items-needed list.
		var prose = extractChat(trimmed.replace(/^[:;]+\s*/, ""));
		if (!prose.text && !prose.images.length && !prose.maps.length) return;
		var stepHost = lastStep();
		if (stepHost) {
			if (prose.text) stepHost.note = (stepHost.note ? stepHost.note + " " : "") + prose.text;
			if (prose.links.length) stepHost.links = stepHost.links.concat(prose.links);
			if (prose.maps.length) stepHost.maps = (stepHost.maps || []).concat(prose.maps);
			if (prose.images.length) stepHost.images = (stepHost.images || []).concat(prose.images);
		} else {
			if (prose.text) pendingNote = (pendingNote ? pendingNote + " " : "") + prose.text;
			if (prose.links.length) pendingLinks = pendingLinks.concat(prose.links);
			if (prose.maps.length) pendingMaps = pendingMaps.concat(prose.maps);
			if (prose.images.length) current.images = current.images.concat(prose.images);
		}
	});
	flushPending();

	// A picture placed before a section's steps (Heartstealer's "Making the
	// smoke bombs" sits under the heading) renders at the top, ahead of the
	// step it illustrates. Pin each such section image to the step its
	// caption clearly names, so it appears inline instead of too early.
	sections.forEach(function (s) {
		if (!s.images.length || !s.steps.length) return;
		s.images = s.images.filter(function (im) {
			var idx = im.caption ? bestStepForCaption(im.caption, s.steps) : -1;
			if (idx < 0) return true; // no clear step → keep as a section image
			var host = s.steps[idx];
			host.images = (host.images || []).concat(im);
			return false;
		});
	});

	// Drop sections that ended up with no steps and no info.
	sections = sections.filter(function (s) { return s.steps.length || s.needed.length || s.images.length; });
	for (const section of sections) section.steps = section.steps.map(enrichStep);
	return { sections: sections };
}

// ---------- full-guide image enrichment ----------
// Quick guides carry almost no pictures; the full walkthrough pages do
// (puzzle solutions, step screenshots). Both are organised under the
// same section headings, so we pull the full guide's images and slot
// them into the matching quick-guide section — pinned to a specific
// step when a caption clearly names it, otherwise shown for the section.

export function normHeading(s) {
	return (s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

// { normalised section heading -> [{file, caption}] } for the useful
// images on a full quest page. Chatheads, icons and un-captioned
// portraits (caption is just a "60px" size) are dropped.
export function parseFullGuideImages(wikitext) {
	var parts = wikitext.split(/^==\s*([^=].*?)\s*==\s*$/m); // [pre, h1, b1, h2, b2, …]
	var out = {};
	for (var i = 1; i < parts.length; i += 2) {
		var head = normHeading(parts[i]);
		var body = parts[i + 1] || "";
		var re = /\[\[File:([^\]]+?)\]\]/gi, m;
		var imgs = [];
		while ((m = re.exec(body)) !== null) {
			var seg = m[1].split("|");
			var file = seg[0].trim();
			if (/chathead|\bicon\b|\.gif$/i.test(file)) continue;
			var caption = "";
			for (var s = 1; s < seg.length; s++) {
				var p = seg[s].trim();
				if (/^(thumb|thumbnail|frame|frameless|border|right|left|center|centre|none|baseline|middle|top|bottom|upright[\s\S]*|x?\d+(x\d+)?px|link=[\s\S]*|alt=[\s\S]*|page=[\s\S]*|class=[\s\S]*)$/i.test(p)) continue;
				caption = p;
			}
			if (!caption) continue; // portrait / decorative
			caption = extractChat(cleanMarkup(resolveTemplates(caption))).text.replace(/\s+/g, " ").trim();
			if (caption) imgs.push({ file: file, caption: caption });
		}
		if (imgs.length) out[head] = (out[head] || []).concat(imgs);
	}
	return out;
}

var CAP_STOPWORDS = " the you your are and not for with into what that this will its from his her out back down over near then them into a an of to in on at is it as be by " +
	"again there their where which while would could should about after before around through still every other these those being going doing have has had just than then here when who whom also onto upon very much some more most ";

function capWords(s) {
	return (s || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/)
		.filter(function (t) { return t.length > 2 && CAP_STOPWORDS.indexOf(" " + t + " ") === -1; });
}

// Which step in a section a captioned image belongs to, or -1 for none.
// Normally needs two shared words so descriptive captions don't land on
// the wrong step. But a SINGLE shared word is trusted when it's specific
// to this quest — at least five letters and appearing in no more than
// three steps of the guide slice ("organ" in Rune Mysteries, which shows
// up in the play/press/take-key steps) — which reliably pins puzzle/UI
// screenshots whose captions are short (Rune Mysteries' "organ" shows up
// in four steps). A weak match returns -1 and the image falls back to
// section-level display.
export function bestStepForCaption(caption, steps) {
	var cw = capWords(caption);
	if (!cw.length) return -1;
	// How many steps each caption word appears in (whole guide slice).
	var freq = {};
	cw.forEach(function (t) { freq[t] = 0; });
	var stepWords = steps.map(function (st) { return capWords(st.text); });
	stepWords.forEach(function (sw) {
		cw.forEach(function (t) { if (sw.indexOf(t) !== -1) freq[t]++; });
	});
	var bestIdx = -1, bestHits = 0, bestDistinct = false;
	steps.forEach(function (st, i) {
		var sw = stepWords[i];
		var hits = 0, distinct = false;
		cw.forEach(function (t) {
			if (sw.indexOf(t) === -1) return;
			hits++;
			if (t.length >= 5 && freq[t] <= 4) distinct = true;
		});
		if (hits > bestHits) { bestHits = hits; bestIdx = i; bestDistinct = distinct; }
	});
	if (bestHits >= 2) return bestIdx;
	if (bestHits === 1 && bestDistinct) return bestIdx;
	return -1;
}

// ---------- Efficient Ironman Pathway (special guide) ----------
// The pathway page is not a quick guide: its steps are rows of
// "static-row-header-step" wikitables (Activity | Notes | Level) under
// the Part 1..6 headings. Parse those rows into checkable steps; the
// Miniguides half of the page and non-step tables are skipped.

export const PATHWAY_TITLE = "Ironman Mode/Guide/Efficient Ironman Pathway Guide";

export function parsePathwayGuide(wikitext) {
	var main = wikitext.split(/\n=\s*Miniguides\s*=/)[0];
	var sections = [];
	var current = null;

	function cellParse(raw) {
		// MediaWiki cell attributes: "| style=... | content".
		var idx = raw.indexOf("|");
		if (idx !== -1) {
			var pre = raw.slice(0, idx);
			if (/=\s*"/.test(pre) && pre.indexOf("[[") === -1) raw = raw.slice(idx + 1);
		}
		// Bullet lists inside a cell read as "•"-separated sentences.
		raw = raw.replace(/^[ \t]*[*#;:]+[ \t]*/gm, "• ");
		var r = extractChat(cleanMarkup(resolveTemplates(raw)));
		r.text = (r.text || "").replace(/\s+/g, " ").replace(/^•\s*/, "").trim();
		return r;
	}

	var lines = main.split("\n");
	for (var i = 0; i < lines.length; i++) {
		var trimmed = lines[i].trim();
		var h = /^==\s*(.*?)\s*==$/.exec(trimmed);
		if (h && h[1].charAt(0) !== "=") {
			current = { title: extractChat(cleanMarkup(h[1])).text, needed: [], steps: [], images: [] };
			sections.push(current);
			continue;
		}
		if (!current || !/^\{\|.*static-row-header-step/.test(trimmed)) continue;

		// Collect this step table and split it into rows.
		var tl = [];
		for (i++; i < lines.length && !/^\|\}/.test(lines[i].trim()); i++) tl.push(lines[i]);
		var rows = [], cur = null;
		tl.forEach(function (l) {
			if (/^\|-/.test(l.trim())) { if (cur) rows.push(cur); cur = []; }
			else if (cur) cur.push(l);
		});
		if (cur) rows.push(cur);

		rows.forEach(function (r) {
			var cells = [];
			r.forEach(function (l) {
				var t = l.trim();
				if (/^!/.test(t)) return;
				if (/^\|/.test(t)) {
					t.slice(1).split("||").forEach(function (c) { cells.push(c); });
				} else if (cells.length) {
					cells[cells.length - 1] += "\n" + l;
				}
			});
			if (!cells.length) return;
			var act = cellParse(cells[0] || "");
			if (!act.text && !act.links.length) return;
			var note = cellParse(cells[1] || "");
			var lvl = cellParse(cells[2] || "").text;
			var noteText = note.text && !/^(n\/?a|-|none)$/i.test(note.text) ? note.text : "";
			if (lvl && !/^(n\/?a|-|none)$/i.test(lvl)) {
				noteText = (noteText ? noteText + " " : "") + "[Level: " + lvl + "]";
			}
			current.steps.push({
				text: act.text,
				chat: act.chat || null,
				chatBranches: act.chatBranches,
				maps: act.maps.concat(note.maps),
				images: act.images.concat(note.images),
				links: act.links.concat(note.links),
				note: noteText || undefined,
				sub: []
			});
		});
	}
	for (const section of sections) section.steps = section.steps.map(enrichStep);
	return { sections: sections.filter(function (s) { return s.steps.length; }) };
}

export function guideDisplayName(title) {
	var tt = parseTaskTitle(title);
	if (tt) return tt.area + ": " + tt.tier;
	return title === PATHWAY_TITLE ? "Efficient Ironman Pathway" : title.replace(/\/Quick guide$/, "");
}
export function parseQuestDetails(wikitext) {
	var idx = wikitext.search(/\{\{Quest details/i);
	if (idx === -1) return { items: [], recommended: [] };
	var depth = 0, end = -1;
	for (var i = idx; i < wikitext.length - 1; i++) {
		var two = wikitext.substr(i, 2);
		if (two === "{{") { depth++; i++; }
		else if (two === "}}") { depth--; i++; if (!depth) { end = i + 1; break; } }
	}
	if (end === -1) return { items: [], recommended: [] };
	var parts = splitParams(wikitext.slice(idx + 2, end - 2));
	function listOf(key) {
		var v = namedParam(parts, key);
		if (!v || /^(none|no)\.?$/i.test(v.trim())) return [];
		return cleanMarkup(resolveTemplates(v)).split("\n").map(function (l) {
			var marker = /^\s*([*#]+)\s*/.exec(l);
			var text = extractChat(l.replace(/^\s*[*#:]+\s*/, "")).text;
			return text ? { text: text, depth: marker ? marker[1].length - 1 : 0 } : null;
		}).filter(Boolean);
	}
	return { items: listOf("items"), recommended: listOf("recommended") };
}

export function parseOptimalOrder(wikitext) {
	const rank = {};
	let count = 0;
	for (const match of wikitext.matchAll(/data-rowid="([^"]+)"/g)) {
		const key = normName(match[1]);
		if (!(key in rank)) rank[key] = count++;
	}
	return count ? rank : null;
}

const actions = [
	["talk", "TALK", /\b(?:talk|speak|return) to\b/i],
	["combat", "COMBAT", /\b(?:fight|kill|defeat|attack|slay|combat|protect from)\b/i],
	["puzzle", "PUZZLE", /\b(?:puzzle|lever|tile|dial|code|combination|rotate|solve)\b/i],
	["teleport", "TELEPORT", /\b(?:teleport|lodestone|fairy ring|spirit tree|gnome glider)\b/i],
	["item", "ITEM", /\b(?:use|make|craft|smith|smelt|cook|brew|fletch|steal|pick up|take|buy|give|get|collect|mine|obtain|gather|loot)\b/i],
	["travel", "GO TO", /\b(?:walk|run|go|enter|climb|head|travel|cross)\b/i],
];

export function enrichStep(step) {
	const text = String(step.text || "").trim();
	const links = step.links || [];
	const chatSteps = (step.chat || "").split(/\s*\/\s*/).filter(Boolean).map(raw => {
		const [,number,label] = /^(\d+)?[.)]?\s*(.*)$/.exec(raw);
		return {raw, num: number ? +number : null, text: label, isAny: /^any$/i.test(label), isAccept: /^accept\b/i.test(label)};
	});
	const fairyCodes = new Set(step.fairyCodes || []);
	for (const m of text.matchAll(/\b[A-D][I-L][P-S]\b/g)) {
		if (m[0] === "AIR" && /^\s+(?:runes?|staff|orb|talisman|tiara)\b/i.test(text.slice(m.index+3))) continue;
		if (/fairy/i.test(text.slice(Math.max(0,m.index-50), m.index+50))) fairyCodes.add(m[0]);
	}
	const transport = /\b(?:lodestone|teleport(?:ation)?|spirit tree|gnome glider|games necklace|ring of (?:duelling|wealth|kinship|slaying)|amulet of glory|skills necklace|combat bracelet|digsite pendant|fairy ring|teleport tablet)\b/i;
	const teleports = new Set(links.filter(l => transport.test(l.page)).map(l => l.page));
	for (const m of text.matchAll(/\b(?:[A-Z][a-z'-]+(?: [A-Z][a-z'-]+)? [Ll]odestone|(?!Then\b|Next\b|Now\b|Finally\b|Also\b|Just\b)[A-Z][a-z'-]+ [Tt]eleport(?: tablet)?|[Ss]pirit tree|[Gg]nome glider|[Ff]airy ring|[Gg]ames necklace|[Aa]mulet of glory|[Rr]ing of (?:duelling|wealth|kinship|slaying)|[Tt]eleport tablet)\b/g)) teleports.add(m[0]);
	for (const m of text.matchAll(/\bteleport to (?:the )?([^.,;()]+?)(?=\s+(?:with|using|via|and|then|from)\b|[.,;()]|$)/gi)) {
		teleports.add(m[1].trim() + " teleport");
	}
	for (const m of text.matchAll(/\b(?:ring of (?:duelling|wealth|kinship|slaying)|amulet of glory|skills necklace|combat bracelet|digsite pendant)\b/gi)) teleports.add(m[0]);
	const npcNames = new Set(npcNamesForText(text));
	for (const {label, page} of links) {
		const mention = (label || page).toLowerCase();
		if ([...npcNames].some(n => (" " + n.toLowerCase() + " ").includes(" " + mention + " "))) {
			npcNames.add(page);
		}
	}
	const actionText = text.replace(/\b(?:Combat Instructor|Fight Arena)\b/gi, "");
	const combatWarning = /\b(?:fight|kill|defeat|boss|attack|slay|combat|protect from)\b/i.test(actionText);
	const primary = actionText.replace(/^(?:then|next|now|finally)[, ]+/i, "");
	const direct = actions.find(([, ,pattern]) => primary.search(pattern) === 0);
	const viaTransport = /^(?:use|take|travel via|dial)\b/i.test(primary) && (teleports.size || fairyCodes.size);
	const action = chatSteps.length ? actions[0] : viaTransport ? actions[3] : direct || actions.find(([, ,pattern]) => pattern.test(actionText));
	const triggers = stepTriggers(step);
	const [actionType, actionLabel] = action || (triggers.getItems.length ? actions[4] : ["generic","STEP"]);
	const chatBranches = step.chatBranches && step.chatBranches.length ? step.chatBranches.slice() : (step.chat ? [step.chat] : []);
	const result = {...step, chatBranches, chatSteps, npcNames:[...npcNames], fairyCodes:[...fairyCodes], teleports:[...new Map([...teleports].map(name => [name.toLowerCase(),name])).values()], combatWarning,
		combatLabel: combatWarning ? "Combat" : "", actionType, actionLabel, triggers,
		shortHeadline:text.length > 90 ? text.slice(0,89).replace(/\s+\S*$/, "")+"…" : text};
	if (step.sub) result.sub = step.sub.map(enrichStep);
	return result;
}








