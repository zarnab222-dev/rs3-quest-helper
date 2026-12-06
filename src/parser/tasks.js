import { guideDisplayName, normName } from "./wikitext.js";

var TASK_PREFIX = "tasks:";
var TASK_TIERS = ["Beginner", "Easy", "Medium", "Hard", "Elite"];
var STANDARD_TIERS = ["Easy", "Medium", "Hard", "Elite"];
// New Varrock is the Dimension of Disaster version of the Varrock set:
// same layout, its own page, listed last.
export const TASK_AREAS = [
	{ name: "Ardougne", tiers: STANDARD_TIERS },
	{ name: "Daemonheim", tiers: STANDARD_TIERS },
	{ name: "Desert", tiers: STANDARD_TIERS },
	{ name: "Falador", tiers: STANDARD_TIERS },
	{ name: "Fremennik", tiers: STANDARD_TIERS },
	{ name: "Karamja", tiers: STANDARD_TIERS },
	{ name: "Lumbridge", tiers: ["Beginner", "Easy", "Medium", "Hard"] },
	{ name: "Morytania", tiers: STANDARD_TIERS },
	{ name: "Seers' Village", tiers: STANDARD_TIERS },
	{ name: "Tirannwn", tiers: STANDARD_TIERS },
	{ name: "Underworld", tiers: STANDARD_TIERS },
	{ name: "Varrock", tiers: STANDARD_TIERS },
	{ name: "Wilderness", tiers: STANDARD_TIERS },
	{ name: "New Varrock", tiers: STANDARD_TIERS }
];

export function taskTitle(area, tier) {
	return TASK_PREFIX + area + ":" + tier;
}

// "tasks:Seers' Village:Easy" -> { area: "Seers' Village", tier: "Easy" }.
export function parseTaskTitle(title) {
	var m = /^tasks:(.+):([^:]+)$/.exec(String(title || ""));
	return m ? { area: m[1], tier: m[2] } : null;
}

export function taskAreaPage(area) {
	return area + " achievements";
}

function cleanText(s) {
	return String(s || "").replace(/ /g, " ").replace(/\s+/g, " ").trim();
}

// Text of a page node as read aloud: a coins icon with "105" is "105
// coins", and a nested list folds into its line ("Varrock Teleport
// runes: 3 air runes, 1 fire rune, 1 law rune").
function nodeText(node) {
	var copy = node.cloneNode(true);
	Array.prototype.forEach.call(copy.querySelectorAll(".coins"), function (c) {
		var n = cleanText(c.textContent);
		if (/^[\d,]+$/.test(n)) c.textContent = n + " coins";
	});
	var nested = [];
	Array.prototype.forEach.call(copy.querySelectorAll(":scope > ul, :scope > ol"), function (list) {
		Array.prototype.forEach.call(list.children, function (li) {
			var t = cleanText(li.textContent);
			if (t) nested.push(t);
		});
		list.remove();
	});
	var own = cleanText(copy.textContent);
	if (!nested.length) return own;
	return own ? own.replace(/:$/, "") + ": " + nested.join(", ") : nested.join(", ");
}

// One requirement <li>: a skill ({ skill, level }), a quest ({ quest,
// text: "The Restless Ghost (partial)" }) or anything else ({ text }).
// "None" yields null.
function parseTaskReq(li) {
	var text = nodeText(li);
	if (!text || /^none$/i.test(text)) return null;
	var sk = li.querySelector(".skillreq");
	if (sk && sk.getAttribute("data-skill")) {
		var req = { skill: sk.getAttribute("data-skill"), level: parseInt(sk.getAttribute("data-level"), 10) || 0 };
		if (/\[B\]/.test(text)) req.boostable = true;
		return req;
	}
	var q = li.querySelector(".achievement-req-quest");
	if (q && q.getAttribute("data-quest")) return { quest: q.getAttribute("data-quest"), text: text };
	// The tier's own list links a quest as a plain link with its state
	// after it: "The Restless Ghost (partial)".
	var a = li.querySelector(":scope > a[title]");
	if (a && /\((partial|started|complete|completed)\)\s*$/i.test(text)) {
		return { quest: a.getAttribute("title"), text: text };
	}
	return { text: text };
}

// The <li>s of a cell's own lists, not of tables nested in it (the
// ironman-only requirements sit in a collapsed table inside the cell).
function ownListItems(node) {
	var out = [];
	Array.prototype.forEach.call(node.children, function (child) {
		if (child.tagName === "UL") {
			Array.prototype.forEach.call(child.children, function (li) {
				if (li.tagName === "LI") out.push(li);
			});
		} else if (child.tagName === "DIV") {
			out = out.concat(ownListItems(child));
		}
	});
	return out;
}

function parseTaskRow(row) {
	var cells = row.cells;
	if (!cells || cells.length < 7) return null;
	var id = parseInt(row.getAttribute("data-rowid"), 10);
	var link = cells[1].querySelector("a");
	var name = cleanText(cells[1].textContent);
	if (!id || !name) return null;
	var reqs = [];
	ownListItems(cells[4]).forEach(function (li) {
		var r = parseTaskReq(li);
		if (r) reqs.push(r);
	});
	// Members tasks link "Members" with a P2P icon; free ones "Free-to-play".
	var membersLink = cells[3].querySelector("a");
	var membersRef = membersLink ? (membersLink.getAttribute("href") || "") + " " + (membersLink.getAttribute("title") || "") : "";
	return {
		id: id,
		name: name,
		page: link ? (link.getAttribute("title") || name) : name,
		description: nodeText(cells[2]),
		members: /\bmembers\b/i.test(membersRef) || /P2P_icon/i.test(cells[3].innerHTML),
		reqs: reqs,
		notes: nodeText(cells[5]),
		score: parseInt(cleanText(cells[6].textContent), 10) || 0
	};
}

// Elements after a tier's heading, up to the next <h2>.
function tierSegment(h2) {
	var start = h2.parentNode && h2.parentNode.classList && h2.parentNode.classList.contains("mw-heading")
		? h2.parentNode : h2;
	var nodes = [];
	for (var n = start.nextElementSibling; n; n = n.nextElementSibling) {
		if (n.tagName === "H2" || (n.classList && n.classList.contains("mw-heading2")) ||
			(n.querySelector && n.querySelector(":scope > h2"))) break;
		nodes.push(n);
	}
	return nodes;
}

function findIn(nodes, selector) {
	for (var i = 0; i < nodes.length; i++) {
		if (nodes[i].matches && nodes[i].matches(selector)) return nodes[i];
		var inner = nodes[i].querySelector && nodes[i].querySelector(selector);
		if (inner) return inner;
	}
	return null;
}

// Pure: rendered set-page HTML -> { tiers: [{ name, tasks, requirements,
// items, rewards, claim }] }. Never throws; an odd page gives fewer tiers.
export function parseTaskSet(html) {
	var out = { tiers: [] };
	var doc;
	try {
		doc = new DOMParser().parseFromString(String(html || ""), "text/html");
	} catch (e) {
		return out;
	}
	Array.prototype.forEach.call(doc.querySelectorAll("h2[id]"), function (h2) {
		var m = /^(Beginner|Easy|Medium|Hard|Elite)_achievements$/.exec(h2.id);
		if (!m) return;
		var tier = { name: m[1], tasks: [], requirements: [], items: [], rewards: [], claim: "" };
		try {
			var nodes = tierSegment(h2);
			var details = findIn(nodes, "table.achievementsdetails");
			if (details) {
				Array.prototype.forEach.call(details.rows, function (tr) {
					var th = tr.querySelector("th"), td = tr.querySelector("td");
					if (!th || !td) return;
					var label = cleanText(th.textContent).toLowerCase();
					var lis = Array.prototype.slice.call(td.querySelectorAll("li"));
					if (label.indexOf("requirement") === 0) {
						lis.forEach(function (li) {
							var r = parseTaskReq(li);
							if (r) tier.requirements.push(r);
						});
					} else if (label.indexOf("item") === 0) {
						// Top-level lines; sub-lists fold into them.
						lis.forEach(function (li) {
							if (li.parentNode && li.parentNode.closest && li.parentNode.closest("li")) return;
							var t = nodeText(li);
							if (t) tier.items.push(t);
						});
					}
				});
			}
			var table = findIn(nodes, 'table[data-tableid="Achievements list"]');
			if (table && table.tBodies[0]) {
				Array.prototype.forEach.call(table.tBodies[0].rows, function (row) {
					if (!row.hasAttribute("data-rowid")) return;
					var task = parseTaskRow(row);
					// "New Varrock Set Tasks - Easy" is awarded for the other
					// rows, not done on its own.
					if (task && !/\bSet Tasks\s*-\s*\w+$/i.test(task.name)) tier.tasks.push(task);
				});
			}
			// Rewards: the first paragraph and list after the "Rewards" heading.
			var afterRewards = false;
			for (var i = 0; i < nodes.length; i++) {
				var n = nodes[i];
				var heading = n.matches("h3") ? n : n.querySelector(":scope > h3");
				if (heading) {
					if (afterRewards) break;
					afterRewards = /^Rewards/.test(heading.id || "");
					continue;
				}
				if (!afterRewards) continue;
				if (n.tagName === "P" && !tier.claim) tier.claim = cleanText(n.textContent);
				if (n.tagName === "UL" && !tier.rewards.length) {
					Array.prototype.forEach.call(n.children, function (li) {
						// "Explorer's ring 2, which ... grants the following
						// bonuses:" introduces a table this view doesn't show.
						var t = cleanText(li.textContent).replace(/,\s*which\b.*:$/, "").replace(/:$/, "");
						if (t) tier.rewards.push(t);
					});
				}
			}
		} catch (e) { /* keep what was read */ }
		out.tiers.push(tier);
	});
	return out;
}

// Done / total for one tier, counting only ticks on tasks that exist.
export function tierCounts(tier, progressObj, area) {
	var p = (progressObj || {})[taskTitle(area, tier.name)];
	var done = 0, score = 0, doneScore = 0;
	tier.tasks.forEach(function (t) {
		score += t.score;
		if (p && p.done && p.done["a" + t.id]) { done++; doneScore += t.score; }
	});
	return { done: done, total: tier.tasks.length, score: score, doneScore: doneScore };
}

export function tierGuide(set, tierName, title) {
	var tier = null;
	(set.tiers || []).forEach(function (t) { if (t.name === tierName) tier = t; });
	if (!tier) return null;
	const area = set.area || parseTaskTitle(title)?.area || "";
	return {
		title: title,
		name: guideDisplayName(title),
		tasks: {
			area,
			tier: tier.name,
			requirements: tier.requirements,
			items: tier.items,
			rewards: tier.rewards,
			claim: tier.claim
		},
		sections: [{
			title: [tier.name, area, "tasks"].filter(Boolean).join(" "),
			needed: [],
			images: [],
			steps: tier.tasks.map(function (t) {
				return {
					key: "a" + t.id,
					text: t.name + ": " + t.description,
					chat: null,
					maps: [],
					images: [],
					links: [],
					sub: [],
					task: t
				};
			})
		}]
	};
}

export function stepKey(step) {
	return step.key || (step.sectionIndex + ":" + step.stepIndex);
}

export function subKey(step, k) {
	return stepKey(step) + ":" + k;
}

export function subCascadeAllowed(step) {
	return (step.subs || step.sub || []).length >= 2 && !step.chat;
}

export function canDoNow(status, eligible) {
	return eligible === true && status !== "COMPLETED";
}

export function reqState(req, levels, statuses, rmQuestPoints) {
	if (levels && ("rmLevels" in levels || "rmStatuses" in levels || "rmQuestPoints" in levels)) {
		({rmLevels: levels, rmStatuses: statuses, rmQuestPoints} = levels);
	}
	if (req.skill === "quest points" && typeof rmQuestPoints === "number") return rmQuestPoints >= req.level ? "met" : "unmet";
	if (req.skill) {
		if (!levels) return "unknown";
		var lvl = typeof levels[req.skill] === "number" ? levels[req.skill]
			: typeof levels[req.skill.toLowerCase()] === "number" ? levels[req.skill.toLowerCase()]
			: typeof levels[req.skill.charAt(0).toUpperCase() + req.skill.slice(1).toLowerCase()] === "number"
				? levels[req.skill.charAt(0).toUpperCase() + req.skill.slice(1).toLowerCase()] : undefined;
		if (typeof lvl !== "number") return "unknown";
		return lvl >= req.level ? "met" : "unmet";
	}
	if (req.quest) {
		if (!statuses) return "unknown";
		var st = statuses[normName(req.quest)];
		if (!st) return "unknown";
		if (st === "COMPLETED") return "met";
		// "(partial)" / "(started)": being part-way through is enough.
		if (st === "STARTED" && /\((partial|started)\)/i.test(req.text || "")) return "met";
		return "unmet";
	}
	return "unknown";
}

export function reqLabel(req) {
	if (req.skill) return req.level + " " + req.skill + (req.boostable ? " [B]" : "");
	return req.text || req.quest || "";
}

export function parseRmPayload(text) {
	var data;
	try {
		data = JSON.parse(text);
	} catch (e) {
		// Some proxies wrap the payload in metadata — dig the quests
		// object out of the body.
		var s = text.indexOf('{"quests"');
		if (s === -1) return null;
		var depth = 0, e2 = -1;
		for (var i = s; i < text.length; i++) {
			if (text[i] === "{") depth++;
			else if (text[i] === "}" && --depth === 0) { e2 = i + 1; break; }
		}
		if (e2 === -1) return null;
		try {
			data = JSON.parse(text.slice(s, e2));
		} catch (e3) {
			return null;
		}
	}
	if (!data || !data.quests || !data.quests.length) return null;
	var statuses = {}, eligible = {}, questPoints = 0;
	data.quests.forEach(function (q) {
		var key = normName(q.title);
		statuses[key] = q.status;
		// userEligible is Jagex's own "meets the requirements" flag, so
		// eligibility never has to be guessed from skill/quest reqs.
		eligible[key] = q.userEligible === true;
		// Quest points, for "33 quest points" on area tasks.
		if (q.status === "COMPLETED" && typeof q.questPoints === "number") questPoints += q.questPoints;
	});
	return { statuses: statuses, eligible: eligible, questPoints: questPoints };
}
var RM_SKILL_NAMES = ["Attack", "Defence", "Strength", "Constitution", "Ranged", "Prayer", "Magic", "Cooking",
	"Woodcutting", "Fletching", "Fishing", "Firemaking", "Crafting", "Smithing", "Mining", "Herblore", "Agility",
	"Thieving", "Slayer", "Farming", "Runecrafting", "Hunter", "Construction", "Summoning", "Dungeoneering",
	"Divination", "Invention", "Archaeology", "Necromancy"];
export function parseRmLevels(text) {
	var data = null;
	try {
		data = JSON.parse(text);
	} catch (e) {
		var s = String(text || "").indexOf('"skillvalues"');
		if (s === -1) return null;
		var a = text.indexOf("[", s), depth = 0, end = -1;
		for (var i = a; a !== -1 && i < text.length; i++) {
			if (text[i] === "[") depth++;
			else if (text[i] === "]" && --depth === 0) { end = i + 1; break; }
		}
		if (end === -1) return null;
		try {
			data = { skillvalues: JSON.parse(text.slice(a, end)) };
		} catch (e2) {
			return null;
		}
	}
	if (!data || !Array.isArray(data.skillvalues)) return null;
	var levels = {}, any = false;
	data.skillvalues.forEach(function (sv) {
		var skill = sv && RM_SKILL_NAMES[sv.id];
		if (skill && typeof sv.level === "number") { levels[skill] = sv.level; any = true; }
	});
	// The wiki lists "30 combat level" with the skills.
	var combat = typeof data.combatlevel === "number" ? data.combatlevel
		: +((/"combatlevel"\s*:\s*(\d+)/.exec(String(text)) || [])[1] || 0);
	if (any && combat) levels["combat level"] = combat;
	return any ? levels : null;
}

// Parse RuneScape Wiki's Module:Questreq/data Lua table into { [normQuest]: { quests: string[], partial: string[] } }.
export function parseQuestReqModule(luaText) {
	var out = Object.create(null);
	var lines = String(luaText || "").split(/\r?\n/);
	for (var i = 0; i < lines.length; i++) {
		var m = /^\s*\["((?:\\.|[^"\\])+)"\]\s*=\s*\{(.*)\}\s*,?\s*$/.exec(lines[i]);
		if (!m) continue;
		var rawKey = m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\');
		if (/^Follows:/i.test(rawKey)) continue;
		var key = normName(rawKey);
		if (!key) continue;
		var quests = [], partial = [];
		var body = m[2];
		var itemRe = /"((?:\\.|[^"\\])*)"/g, im;
		while ((im = itemRe.exec(body))) {
			var raw = im[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim();
			if (!raw || /^Misc:/i.test(raw) || /^Follows:/i.test(raw)) continue;
			if (/^Partial:/i.test(raw)) {
				var pn = normName(raw.slice(8));
				if (pn) partial.push(pn);
			} else if (/^Full:/i.test(raw)) {
				var fn = normName(raw.slice(5));
				if (fn) quests.push(fn);
			} else {
				var qn = normName(raw);
				if (qn) quests.push(qn);
			}
		}
		out[key] = { quests: quests, partial: partial };
	}
	return out;
}

// Merge Module:Questreq/data prerequisite quests with Bucket:Quest skill requirements.
export function mergeQuestRequirements(reqMap, bucketRows) {
	var merged = Object.create(null);
	var ensure = function (key) {
		if (!merged[key]) merged[key] = { quests: [], partial: [], skills: [] };
		return merged[key];
	};
	for (var k in (reqMap || {})) {
		if (!Object.prototype.hasOwnProperty.call(reqMap, k)) continue;
		var entry = ensure(k);
		entry.quests = (reqMap[k].quests || []).slice();
		entry.partial = (reqMap[k].partial || []).slice();
	}
	(Array.isArray(bucketRows) ? bucketRows : []).forEach(function (row) {
		var key = normName(row && row.page_name);
		if (!key) return;
		var entry = ensure(key);
		var skills = [];
		(Array.isArray(row.requirement_skill_level) ? row.requirement_skill_level : []).forEach(function (pair) {
			var parts = String(pair || "").split(":");
			if (parts.length < 2) return;
			var skill = parts[0].trim().toLowerCase();
			var lvl = parseInt(parts[1], 10);
			if (skill && Number.isFinite(lvl) && lvl > 1) skills.push([skill, lvl]);
		});
		entry.skills = skills;
	});
	return merged;
}

function lookupSkillLevel(levels, skillLower) {
	if (!levels || typeof levels !== "object") return null;
	if (typeof levels[skillLower] === "number") return levels[skillLower];
	var titled = skillLower.charAt(0).toUpperCase() + skillLower.slice(1);
	if (typeof levels[titled] === "number") return levels[titled];
	if (skillLower === "constitution" || skillLower === "hitpoints") {
		if (typeof levels.constitution === "number") return levels.constitution;
		if (typeof levels.Constitution === "number") return levels.Constitution;
		if (typeof levels.hitpoints === "number") return levels.hitpoints;
		if (typeof levels.Hitpoints === "number") return levels.Hitpoints;
	}
	return null;
}

// Compute RuneMetrics-equivalent per-quest eligibility { [normName]: boolean } from
// live WikiSync quest states + skill levels + wiki quest requirement graph.
export function computeQuestEligibility(questReqs, statuses, levels, questNames) {
	if (!statuses || typeof statuses !== "object") return null;
	var reqs = questReqs && typeof questReqs === "object" ? questReqs : {};
	var eligible = Object.create(null);
	var keys = new Set(Object.keys(reqs));
	Object.keys(statuses).forEach(function (k) { keys.add(k); });
	(Array.isArray(questNames) ? questNames : []).forEach(function (name) {
		var nk = normName(name);
		if (nk) keys.add(nk);
	});
	var hasLevels = !!(levels && Object.keys(levels).length > 0);
	var hasReqs = Object.keys(reqs).length > 0;
	if (!hasReqs) return null;

	keys.forEach(function (nk) {
		var st = statuses[nk];
		if (st === "COMPLETED") { eligible[nk] = false; return; }
		if (st === "STARTED") { eligible[nk] = true; return; }
		var r = reqs[nk];
		if (!r) { eligible[nk] = true; return; }
		// Check required quests (must be COMPLETED)
		for (var i = 0; i < (r.quests || []).length; i++) {
			if (statuses[r.quests[i]] !== "COMPLETED") { eligible[nk] = false; return; }
		}
		// Check partial quests (STARTED or COMPLETED)
		for (var j = 0; j < (r.partial || []).length; j++) {
			var pst = statuses[r.partial[j]];
			if (pst !== "STARTED" && pst !== "COMPLETED") { eligible[nk] = false; return; }
		}
		// Check skill levels
		if (hasLevels) {
			for (var s = 0; s < (r.skills || []).length; s++) {
				var pair = r.skills[s];
				var have = lookupSkillLevel(levels, pair[0]);
				if (typeof have === "number" && have < pair[1]) { eligible[nk] = false; return; }
			}
		}
		eligible[nk] = true;
	});
	return eligible;
}
