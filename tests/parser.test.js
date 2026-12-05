import {expect,test} from "vitest";
import * as wiki from "../src/parser/wikitext.js";
import * as tasks from "../src/parser/tasks.js";
import * as items from "../src/parser/items.js";
import "../test-tasks-fixture.js";
const api={...wiki,...tasks,...items};
const check=(name,value)=>expect(value,name).toBeTruthy();
test("RuneMetrics status and floor conventions",()=>{
	var nn = api.normName;
	check("norm: miniquest suffix", nn("Doric's Task I (miniquest)") === nn("Doric's Task I"));
	check("norm: punctuation", nn("Another Slice of H.A.M.") === nn("Another Slice of HAM"));
	check("norm: ampersand", nn("Heroes & Villains") === nn("Heroes and Villains"));
	check("norm: case/spaces", nn("The  Blood Pact") === nn("the blood pact"));
	check("norm: distinct quests stay distinct", nn("A Fairy Tale I - Growing Pains") !== nn("A Fairy Tale II - Cure a Queen"));
	check("norm: (quest) disambiguator stripped", nn("Tears of Guthix (quest)") === nn("Tears of Guthix"));
	check("norm: (miniquest) disambiguator stripped", nn("Enter the Abyss (miniquest)") === nn("Enter the Abyss"));

	// RuneMetrics payload parsing (fetch and manual import share this).
	var rm = api.parseRmPayload;
	var st = rm('{"quests":[{"title":"Cook\'s Assistant","status":"COMPLETED","userEligible":true},{"title":"Dragon Slayer","status":"STARTED","userEligible":true}]}');
	check("rm: parses statuses", !!st && st.statuses[nn("Cook's Assistant")] === "COMPLETED" && st.statuses[nn("Dragon Slayer")] === "STARTED");
	check("rm: rejects html", rm("<html>error page</html>") === null);
	check("rm: rejects empty quests", rm('{"quests":[]}') === null);
	check("rm: rejects other json", rm('{"error":"NO_PROFILE"}') === null);
	var wrapped = rm('Title: quests\nURL: x\n\n{"quests":[{"title":"Demon Slayer","status":"COMPLETED"}]} trailing');
	check("rm: unwraps proxy-wrapped payload", !!wrapped && wrapped.statuses[nn("Demon Slayer")] === "COMPLETED");

	// Eligibility comes straight from Jagex's userEligible flag.
	var elig = rm('{"quests":[{"title":"Cook\'s Assistant","status":"COMPLETED","userEligible":true},{"title":"Dragon Slayer","status":"NOT_STARTED","userEligible":true},{"title":"Nomad\'s Requiem","status":"NOT_STARTED","userEligible":false}]}');
	check("rm: captures userEligible", elig.eligible[nn("Dragon Slayer")] === true && elig.eligible[nn("Nomad's Requiem")] === false);
	check("rm: missing userEligible is not eligible", wrapped.eligible[nn("Demon Slayer")] === false);

	// "Can do now" = requirements met AND not already finished; a quest
	// already in progress still counts.
	var cdn = api.canDoNow;
	check("eligible: startable quest passes", cdn("NOT_STARTED", true) === true);
	check("eligible: in-progress quest passes", cdn("STARTED", true) === true);
	check("eligible: completed quest is excluded", cdn("COMPLETED", true) === false);
	check("eligible: requirements not met is excluded", cdn("NOT_STARTED", false) === false);
	check("eligible: unknown eligibility is excluded", cdn("NOT_STARTED", undefined) === false);

	// Floor numbering: the wiki's {{FloorNumber|n}} parameter is the US
	// convention; UK counts the ground floor separately.
	var fl = api.floorText;
	check("floors: uk ground", fl(1, "uk") === "ground floor");
	check("floors: uk 1st", fl(2, "uk") === "1st floor");
	check("floors: uk 2nd", fl(3, "uk") === "2nd floor");
	check("floors: us keeps number", fl(2, "us") === "2nd floor" && fl(1, "us") === "1st floor");
	check("floors: basement", fl(0, "uk") === "basement" && fl(0, "us") === "basement");
	check("floors: non-numeric passthrough", fl("?", "uk") === "floor ?");
	var flp = api.floorPrefForLocale;
	check("floors: en-US locale defaults US", flp("en-US") === "us" && flp("en-ca") === "us");
	check("floors: other locales default UK", flp("en-GB") === "uk" && flp("nl-NL") === "uk" && flp("") === "uk");
});
test("quick guides, map placement, alternate routes and full walkthroughs",()=>{
	const nn=api.normName;
	// drop the coordinate rects — no filename/number leak into text.
	var gMap = api.parseQuickGuide(
		"==S==\n<imagemap>\nFile:The Fremennik Trials map.png|centre\ndesc none\nrect 122 19 263 37 [[The Fremennik Isles]]\nrect 6 385 165 402 [[Brundt]]\n</imagemap>\n{{Checklist|\n* Talk to Brundt.\n}}\n"
	);
	var mapImgs = [];
	gMap.sections[0].steps.forEach(function (s) { (s.images || []).forEach(function (im) { mapImgs.push(im); }); });
	gMap.sections[0].images.forEach(function (im) { mapImgs.push(im); });
	check("imagemap: map image extracted", mapImgs.some(function (im) { return im.file === "The Fremennik Trials map.png"; }));
	check("imagemap: no filename/coords leak into text",
		gMap.sections[0].steps.every(function (s) { return !/\.png|rect |\d\d\d/.test(s.text + " " + (s.note || "")); }));

	// <gallery> images (Heart of Stone) become step images instead of
	// leaking "file.png|caption" text into the step.
	var gGal = api.parseQuickGuide(
		"==S==\n{{Checklist|\n* Talk to Kipple and note the location he tells you. {{Chat option|1 Yes.}}\n}}\n" +
		"<gallery mode=\"packed\" heights=\"250\">\nHeart of Stone - Wizards' Tower solution.png|Wizards' Tower solution\n</gallery>\n"
	);
	var galImgs = [];
	gGal.sections[0].steps.forEach(function (s) { (s.images || []).forEach(function (im) { galImgs.push(im); }); });
	check("gallery: image extracted", galImgs.length === 1 && galImgs[0].file === "Heart of Stone - Wizards' Tower solution.png");
	check("gallery: caption kept", galImgs[0].caption === "Wizards' Tower solution");
	check("gallery: no filename leaks into text/notes",
		gGal.sections[0].steps.every(function (s) {
			return (s.text + " " + (s.note || "")).indexOf(".png") === -1;
		}));

	// Another Slice of H.A.M.: {{Iconlink}} keeps its label, {{Map|x:..,y:..}}
	// becomes a map chip, and no empty "()" is left behind.
	var gIcon = api.parseQuickGuide(
		"==S==\n{{Checklist|\n* Head west until you find a {{Iconlink|Transportation map|txt=transportation map icon}} ({{Map|x:103,y:93|mapID=26|type=maplink}}).\n}}\n");
	var iconStep = gIcon.sections[0].steps[0];
	check("iconlink+map: reads cleanly, no empty parens",
		/find a transportation map icon\.$/.test(iconStep.text) && iconStep.text.indexOf("()") === -1);
	check("iconlink+map: x:/y: coords captured",
		iconStep.maps.length === 1 && iconStep.maps[0].x === 103 && iconStep.maps[0].y === 93);

	// Enakhra's Lament: {{Skillreq|Mining|35}} keeps its level in the
	// recommended list ("... (to mine sandstone)").
	var qdSkill = api.parseQuestDetails(
		"{{Quest details\n|items=\n|recommended=* {{Skillreq|Mining|35}} (to mine [[sandstone]])\n}}");
	check("skillreq: level kept in recommended",
		qdSkill.recommended.length === 1 && /Level 35 Mining/.test(qdSkill.recommended[0].text) && /sandstone/.test(qdSkill.recommended[0].text));

	// Enlightened Journey: {{Achievement|Engage}} shows its name instead of
	// a bare "Medium -".
	var gAch = api.parseQuickGuide(
		"==Achievements==\n* '''[[Varrock achievements]]'''\n** ''Medium'' - {{Achievement|Engage}}\n");
	check("achievement: name rendered", gAch.sections[0].steps[0].sub.some(function (s) { return /Engage/.test(s.text); }));

	// Enlightened Journey scene table: cell attributes (align/width) and the
	// File icons don't leak; the button counts survive.
	var gScene = api.parseQuickGuide(
		"==First scene==\n{| class=\"lighttable\" width=\"250\"\n| align=\"center\" width=\"100\" | [[File:icon.png|x26px|link=]]\n| '''1''' Sandbags\n|-\n| align=\"center\" | [[File:relax.png|x18px|link=]]\n| '''9''' Relax\n|}\n");
	var sceneSubs = (gScene.sections[0].steps[0].sub || []).map(function (s) { return s.text; });
	check("scene table: button counts kept", sceneSubs.indexOf("1 Sandbags") !== -1 && sceneSubs.indexOf("9 Relax") !== -1);
	check("scene table: no attr/File leak", sceneSubs.every(function (t) { return !/align=|width=|File:/.test(t); }));

	// Ritual of the Mahjarrat: a "highly recommended…" tip before the first
	// step becomes that step's note, not an Items-needed entry; the real
	// {{Needed|recommended=…}} item is still listed.
	var gTip = api.parseQuickGuide(
		"==The mighty jungle==\n{{Needed|recommended=Food and armour}}\n:It is highly recommended to have auto-retaliate off.\n{{Checklist|\n* Talk to Sir Tendeth.\n}}\n");
	var tipSec = gTip.sections[0];
	check("prose tip: not dumped into items-needed", tipSec.needed.every(function (n) { return n.indexOf("auto-retaliate") === -1; }));
	check("prose tip: recommended item still listed", tipSec.needed.some(function (n) { return /Food and armour/.test(n); }));
	check("prose tip: attached as the first step's note", /auto-retaliate/.test(tipSec.steps[0].note || ""));

	// Dimension of Disaster: a <tabber> holds alternative gang paths. Each
	// tab becomes its own section; "|-|" and "Label=" don't leak into steps.
	var gTab = api.parseQuickGuide(
		"==Choose==\n<tabber>\nBlack Arm Gang=\n{{Checklist|\n* Talk to Katrine.\n* Get the documents.\n}}\n|-|\nPhoenix Gang=\n{{Checklist|\n* Talk to Baraek.\n* Get the documents.\n}}\n</tabber>\n==Finishing up==\n{{Checklist|\n* Combine the shield.\n* Talk to Orlando.\n}}\n");
	var tabTitles = gTab.sections.map(function (s) { return s.title; });
	check("tabber: each tab becomes an alternative-path section",
		tabTitles.some(function (t) { return /^Black Arm Gang \(alternative/.test(t); }) &&
		tabTitles.some(function (t) { return /^Phoenix Gang \(alternative/.test(t); }));
	check("tabber: finishing section survives with its steps",
		gTab.sections.some(function (s) { return s.title === "Finishing up" && s.steps.some(function (st) { return /Orlando/.test(st.text); }); }));
	check("tabber: no |-| or Label= leaks into steps",
		gTab.sections.every(function (s) { return s.steps.every(function (st) { return !/\|-\||Gang=/.test(st.text + " " + (st.note || "")); }); }));

	// Holy Grail: a "None …" needed line and a section-anchor reference link
	// ("[[Entrana#Equipment on Entrana|…]]", a place not an item) must not
	// reach the backpack scanner.
	function scanNames(g) { var n = []; g.sections.forEach(function (s) { (s.items || []).forEach(function (it) { n.push(it.name); }); }); return n; }
	var gNone = api.parseQuickGuide(
		"==S==\n{{Needed|None - any [[Entrana#Equipment on Entrana|equipment banned from Entrana]] should be banked.}}\n{{Checklist|\n* Do a thing.\n}}\n");
	check("items: 'None…' + section-anchor link adds no scan items", scanNames(gNone).length === 0);
	var gReal = api.parseQuickGuide(
		"==S==\n{{Needed|[[Excalibur]], [[Prayer potion#(3)|Prayer potion (3)]]}}\n{{Checklist|\n* Do a thing.\n}}\n");
	var real = scanNames(gReal);
	check("items: real item + potion dose anchor still extracted",
		real.indexOf("Excalibur") !== -1 && real.some(function (n) { return /Prayer potion \(3\)/.test(n); }));

	// Land of the Goblins: {{Fairycode|AJQ}} keeps the fairy-ring code.
	var gFairy = api.parseQuickGuide(
		"==S==\n{{Checklist|\n* Head south using fairy code {{Fairycode|AJQ}}.\n}}\n");
	check("fairycode: code kept in step text", /using fairy code AJQ\./.test(gFairy.sections[0].steps[0].text));

	// Holy Grail: a {{Map}} at the top of a section (the "map on the right"
	// the step refers to) attaches to that first step as a map chip instead
	// of being dropped, since the overlay has no side panel.
	var gMapLead = api.parseQuickGuide(
		"==S==\n{{Map|mtype=square|x=2743|y=3236|align=right|caption=The spot}}\n{{Needed|[[Excalibur]]}}\n{{Checklist|\n* Go to Brimhaven and blow the whistle.\n* Next step.\n}}\n");
	var mapStep = gMapLead.sections[0].steps[0];
	check("map: section-lead map attaches to the first step",
		mapStep.maps.length === 1 && mapStep.maps[0].x === 2743 && mapStep.maps[0].y === 3236);

	// The Knight's Sword: the section opens with Thurgo's {{NPC map}}, but
	// its first step is Squire Asrol. The map belongs on the Thurgo step,
	// not the squire's (the chip pointed at Thurgo's hut for step 1).
	var gNpcMap = api.parseQuickGuide(
		"==Getting started==\n{{NPC map|npcname=Thurgo|npcid=604|x=3001|y=3144|align=right|caption=Thurgo's hut}}\n" +
		"{{Checklist|\n* Talk to [[Squire Asrol]] in Falador.\n* Talk to [[Reldo]].\n* Talk to [[Thurgo]] south of Port Sarim.\n}}\n");
	var npcSteps = gNpcMap.sections[0].steps;
	check("map: NPC map skips steps about other NPCs", npcSteps[0].maps.length === 0 && npcSteps[1].maps.length === 0);
	check("map: NPC map attaches to the step about its NPC",
		npcSteps[2].maps.length === 1 && npcSteps[2].maps[0].x === 3001 && npcSteps[2].maps[0].npc === "Thurgo");
	var gNpcMapMissing = api.parseQuickGuide(
		"==S==\n{{NPC map|npcname=Nobody|x=3001|y=3144}}\n{{Checklist|\n* First.\n* Second.\n}}\n");
	check("map: NPC map with no matching step falls back to the first step",
		gNpcMapMissing.sections[0].steps[0].maps.length === 1);

	// Efficient Ironman Pathway: steps come from static-row-header-step
	// table rows (Activity | Notes | Level); other tables and the
	// Miniguides half are skipped.
	var pw = api.parsePathwayGuide(
		"=Main guide=\n==Part 1: Starting off==\nIntro prose here.\n" +
		"{| class=\"wikitable lighttable\"\n! Order !! Task\n|-\n|1\n|[[Nemi Forest]]\n|}\n" +
		"{|class=\"wikitable static-row-numbers static-row-header-step \" data-tableid=\"EIP1\"\n" +
		"! style=\"width:45%;\" | Activity !! Notes !! Level\n" +
		"|- data-rowid = \"Tutorial Island\"\n| Skip Tutorial Island \n| {{NA}}\n| {{NA}}\n" +
		"|-\n| Complete [[Cook's Assistant]] {{Chat options|1 Yes.}}\n| Save an [[unfired bowl]]\n| 10 [[Cooking]]\n|}\n" +
		"{|class=\"wikitable static-row-header-step\"\n! Activity !! Notes !! Level\n" +
		"|- data-rowid = \"The Blood Pact\"\n| {{QuestIcon|The Blood Pact}} <sup>([[The Blood Pact/Quick guide|Quick Guide]])</sup>\n| Keep [[Caitlin's staff]].\n|\n* {{sc|Prayer}} 3\n|}\n" +
		"==Part 2: Combat==\n{|class=\"wikitable static-row-header-step\"\n! A !! N !! L\n|-\n| Another step\n|\n|\n|}\n" +
		"\n= Miniguides =\n==Dailies==\n{|class=\"wikitable static-row-header-step\"\n|-\n| Should not appear\n|\n|\n|}\n"
	);
	check("pathway: two sections, miniguides cut", pw.sections.length === 2 && pw.sections[1].steps.length === 1);
	check("pathway: non-step table skipped", pw.sections[0].steps.length === 3);
	check("pathway: plain row", pw.sections[0].steps[0].text === "Skip Tutorial Island" && !pw.sections[0].steps[0].note);
	var pws = pw.sections[0].steps[1];
	check("pathway: activity text + chat", pws.text === "Complete Cook's Assistant" && pws.chat === "1 Yes.");
	check("pathway: links from activity and notes",
		pws.links.some(function (l) { return l.page === "Cook's Assistant"; }) &&
		pws.links.some(function (l) { return l.page === "unfired bowl"; }));
	check("pathway: note keeps notes + level", pws.note === "Save an unfired bowl [Level: 10 Cooking]");
	var pwq = pw.sections[0].steps[2];
	check("pathway: QuestIcon row keeps the quest name", pwq.text === "The Blood Pact (Quick Guide)");
	check("pathway: quest name is a clickable link",
		pwq.links.some(function (l) { return l.page === "The Blood Pact"; }));
	check("pathway: sc skill template renders in level", pwq.note === "Keep Caitlin's staff. [Level: Prayer 3]");

	// Full-guide image enrichment: pull captioned step screenshots from a
	// full walkthrough, drop chatheads/portraits, group by section.
	var fg = api.parseFullGuideImages(
		"==Meeting Saradomin==\n[[File:Sir Owen chathead.png|60px]]\n[[File:Start.png|thumb|Saradomin informs you of your mission.]]\n" +
		"==The crypt==\n[[File:Puzzle icon.png|right]]\n[[File:Tile solution.png|thumb|right|The solution to the puzzle]]\n[[File:Fern.png|Fern using her special attack.]]\n"
	);
	check("fullimg: chathead dropped", !fg.meetingsaradomin || fg.meetingsaradomin.every(function (i) { return i.file.indexOf("chathead") === -1; }));
	check("fullimg: captioned screenshot kept", fg.meetingsaradomin && fg.meetingsaradomin[0].file === "Start.png" && /informs you/.test(fg.meetingsaradomin[0].caption));
	check("fullimg: icon + size-only dropped, real ones kept", fg.thecrypt && fg.thecrypt.length === 2);
	check("fullimg: grouped by normalised heading", !!fg.thecrypt && !!fg.meetingsaradomin);

	// Caption-to-step pinning: only a solid word overlap pins an image to
	// a step; weak matches fall back to section level (-1).
	var bsc = api.bestStepForCaption;
	var capSteps = [{ text: "Talk to Sir Owen in the courtyard." }, { text: "Solve the tile puzzle on the floor." }, { text: "Fight Fern near the altar." }];
	check("caption pin: strong match pins to step", bsc("The solution to the tile puzzle", capSteps) === 1);
	check("caption pin: weak/one-word match -> section (-1)", bsc("A dramatic cutscene plays", capSteps) === -1);
	check("caption pin: short caption -> section (-1)", bsc("Overview", capSteps) === -1);
	// A single DISTINCTIVE word (long, in <=2 steps) pins — the Rune
	// Mysteries organ interface image, caption shares only "organ".
	var organSteps = [
		{ text: "Play the organ at the southern end of the ground floor." },
		{ text: "Press the organ keys in the following order." },
		{ text: "Take the organ key." }
	];
	check("caption pin: single distinctive word pins (organ x3)", bsc("The organ interface", organSteps) >= 0);
	// Real Rune Mysteries has "organ" in four steps — still pins.
	var organ4 = organSteps.concat([{ text: "Head back to the organ and play any note." }]);
	check("caption pin: distinctive word in four steps still pins", bsc("The organ interface", organ4) >= 0);
	// A common SHORT single word (talk, 4 letters) must NOT pin.
	var talkSteps = [{ text: "Talk to the wizard." }, { text: "Talk to the guard." }, { text: "Talk to the mage." }];
	check("caption pin: common short word stays section", bsc("Talk about the weather", talkSteps) === -1);
	// "organ" in >4 steps is no longer distinctive -> section.
	var manyOrgan = organ4.concat([{ text: "Repair the organ bellows." }]);
	check("caption pin: word in >4 steps not distinctive", bsc("The organ interface", manyOrgan) === -1);
	// A common 5+ letter filler ("around") must never pin on its own.
	check("caption pin: long filler word does not pin",
		bsc("Look around carefully", [{ text: "Walk around the tower." }, { text: "Look around here." }]) === -1);

	// Timeline order: tables in document order, first-cell links ranked,
	// header rows and duplicates skipped.
	var tl = api.parseTimelineOrder(
		'<div><table class="wikitable"><tr><th>Name</th><th>QP</th></tr>' +
		'<tr><td><a href="/w/Cook%27s_Assistant" title="Cook\'s Assistant">Cook\'s Assistant</a></td><td>1</td></tr>' +
		'<tr><td><a href="/w/Demon_Slayer" title="Demon Slayer">Demon Slayer</a></td><td>3</td></tr></table>' +
		'<table class="wikitable"><tr><th>Name</th></tr>' +
		'<tr><td><a href="/w/Ritual_of_the_Mahjarrat" title="Ritual of the Mahjarrat">Ritual of the Mahjarrat</a></td></tr>' +
		'<tr><td><a href="/w/Demon_Slayer" title="Demon Slayer">Demon Slayer</a></td></tr></table></div>'
	);
	check("timeline: ranks across tables in order",
		!!tl && tl[nn("Cook's Assistant")] === 0 && tl[nn("Demon Slayer")] === 1 && tl[nn("Ritual of the Mahjarrat")] === 2);
	check("timeline: duplicate keeps first rank", Object.keys(tl).length === 3);
	check("timeline: no tables -> null", api.parseTimelineOrder("<p>nothing</p>") === null);
});
test("wiki recipes and shop unlocks",()=>{
	// Item info: recipe and shop-table parsing.
	var rec = api.parseRecipe(
		"{{Infobox Recipe\n|skill1 = Herblore\n|skill1lvl = 5\n|mat1 = Marrentill potion (unf)\n|mat2 = Unicorn horn dust\n|mat2quantity = 1\n|output1 = Antipoison (3)\n}}"
	);
	check("recipe: materials", !!rec && rec.mats.length === 2 && rec.mats[0] === "1× Marrentill potion (unf)");
	check("recipe: skill+level", rec.skill === "Herblore" && rec.level === "5");
	check("recipe: absent -> null", api.parseRecipe("nothing here") === null);

	var shops = api.parseShopRows(
		"<div><table><tr><th>Seller</th><th>Location</th><th>Stock</th><th>Sold at</th><th>Bought at</th><th>Members</th></tr>" +
		"<tr><td><a title=\"Obli's General Store\">Obli</a></td><td>Shilo Village</td><td>10</td><td>45 coins</td><td>20</td><td>Members-only</td></tr>" +
		"<tr><td>Karamja General Store</td><td>Musa Point</td><td>10</td><td>45 coins</td><td>20</td><td>F2P</td></tr></table></div>"
	);
	check("shops: rows parsed", shops.length === 2 && shops[0].text === "Obli — Shilo Village — 45 coins (members)");
	check("shops: shop page captured", shops[0].page === "Obli's General Store" && shops[1].page === null);
	check("shops: f2p has no members suffix", shops[1].text.indexOf("members") === -1);

	var lock = api.questLockNote(
		"The Spice is Right is a shop in Sophanem. It can only be accessed after starting Icthlarin's Little Helper. It sells spices."
	);
	check("shop lock: quest sentence found", !!lock && lock.indexOf("Icthlarin") !== -1);
	check("shop lock: none for plain shops", api.questLockNote("A nice shop in Varrock. It sells swords.") === null);
	check("shop lock: build sentence found", /Town Hall/.test(api.questLockNote("The shop opens once the Town Hall has been built at the camp.") || ""));

	var lln = api.locationLockNote;
	check("location lock: Anachronia buildable", /constructed/.test(lln("Anachronia") || ""));
	check("location lock: Prifddinas quest", /Plague's End/.test(lln("Prifddinas") || ""));
	check("location lock: Varrock is free", lln("Varrock") === null);

	var shopRows2 = api.parseShopRows(
		"<div><table><tr><th>Seller</th><th>Location</th><th>Stock</th><th>Sold</th><th>Bought</th><th>Members</th></tr>" +
		"<tr><td><a title=\"Survival Shop\">Assistant</a></td><td>Anachronia</td><td>10</td><td>288 coins</td><td>86</td><td>Members</td></tr></table></div>"
	);
	check("shop rows: location lock attached", /constructed/.test(shopRows2[0].lock || ""));
});
test("quest details, sections and linked inventory items",()=>{
	// Wiki links preserved through parsing for clickable names.
	var g4 = api.parseQuickGuide(
		"==S==\n{{Checklist|\n* Talk to [[Dororan]] near [[Barbarian Village|the village]]. {{Chat options|1 Hi.}}\n** Then see [[Gudrun]].\n}}\n"
	);
	var ls = g4.sections[0].steps[0];
	check("links: text stays readable", ls.text === "Talk to Dororan near the village.");
	check("links: pages captured", ls.links.length === 2 && ls.links[0].page === "Dororan" && ls.links[1].page === "Barbarian Village");
	check("links: piped label kept", ls.links[1].label === "the village");
	check("links: chat unaffected", ls.chat === "1 Hi.");
	check("links: sub-step links", ls.sub[0].links.length === 1 && ls.sub[0].links[0].page === "Gudrun");

	// Quest details (main page) requirements extraction.
	var qd = api.parseQuestDetails(
		"{{Infobox Quest|name=X}}\n{{Quest details\n|start = Talk to [[Bob]]\n|items = \n* 3 [[cadava berries]]\n* [[Rope]] (obtainable during the quest from [[Ned]])\n|recommended = \n* [[Lumbridge lodestone]] activated\n|kills = None\n}}\nRest of page."
	);
	check("details: items extracted", qd.items.length === 2 && qd.items[0].text === "3 cadava berries" && qd.items[0].depth === 0);
	check("details: obtainable annotation kept", qd.items[1].text === "Rope (obtainable during the quest from Ned)");
	check("details: recommended extracted", qd.recommended.length === 1 && qd.recommended[0].text.indexOf("lodestone") !== -1);
	check("details: absent template -> empty", api.parseQuestDetails("no template here").items.length === 0);
	var nestedDetails = api.parseQuestDetails(
		"{{Quest details|items = \n* One of the following:\n** Item A\n** Item B\n* Totally different requirement\n* Next item\n}}"
	);
	check("details: nested alternatives retain their bullet depth",
		nestedDetails.items.length === 5 && nestedDetails.items[0].depth === 0 &&
		nestedDetails.items[1].text === "Item A" && nestedDetails.items[1].depth === 1 &&
		nestedDetails.items[2].text === "Item B" && nestedDetails.items[2].depth === 1 &&
		nestedDetails.items[3].depth === 0 && nestedDetails.items[4].depth === 0);

	// Parser smoke test on a synthetic quick guide.
	var g = api.parseQuickGuide(
		"==Overview==\n{{Quest details page|X}}\n" +
		"==Doing things==\n{{Needed|a [[hammer]], 2 [[nail]]s}}\n" +
		"{{Checklist|\n* Talk to [[Bob]]. {{Chat options|1 Hello.|Any}}\n* Go north.\n** Climb the ladder.\n}}\n" +
		"==Rewards==\n{{Quest rewards page|X}}\n"
	);
	check("parser: one section", g.sections.length === 1);
	check("parser: needed items", g.sections[0].needed[0] === "a hammer, 2 nails");
	check("parser: two steps", g.sections[0].steps.length === 2);
	check("parser: chat extracted", g.sections[0].steps[0].chat === "1 Hello. / Any");
	check("parser: sub step", g.sections[0].steps[1].sub.length === 1);
	check("parser: item names from Needed links",
		g.sections[0].items && g.sections[0].items.length === 2 &&
		g.sections[0].items[0].name === "hammer" && g.sections[0].items[1].name === "nail");
	check("parser: quantity before link", g.sections[0].items[1].qty === 2);
	check("parser: no quantity defaults to 1", g.sections[0].items[0].qty === 1);

	// Piped/anchored links, quantities in labels, dose notation.
	var g2 = api.parseQuickGuide(
		"==S==\n{{Needed|3 [[Cadava berries]], 10 [[fishing bait]], [[antipoison#(3)|antipoison (3)]], [[Bolt of cloth|6 bolts of cloth]], [[Red dye]]}}\n{{Checklist|\n* Do it.\n}}\n"
	);
	var byName = {};
	g2.sections[0].items.forEach(function (it) { byName[it.name] = it.qty; });
	check("parser: qty 3 cadava", byName["Cadava berries"] === 3);
	check("parser: qty 10 bait", byName["fishing bait"] === 10);
	check("parser: dose anchor becomes dosed name, qty 1", byName["antipoison (3)"] === 1);
	check("parser: qty from piped label", byName["Bolt of cloth"] === 6);
	check("parser: needed text readable",
		g2.sections[0].needed[0].indexOf("6 bolts of cloth") !== -1);

	// Guide images: section-level (before steps) and step-level.
	var g3 = api.parseQuickGuide(
		"==Aggie==\n" +
		"[[File:Pattern triangles.png|thumb|right|One possible solution for [[Aggie]]'s puzzle]]\n" +
		"{{Checklist|\n* Talk to [[Aggie]] in Draynor Village.\n* Solve it. [[File:Other.png|thumb|120px|Step pic]]\n}}\n"
	);
	var s3 = g3.sections[0];
	// Since 2b90fb2 a section-lead image pins to the step its caption names
	// ("Aggie's puzzle" -> "Talk to Aggie"), not the section.
	var pinned = s3.steps[0].images || [];
	check("parser: section-lead image pinned to the step its caption names",
		s3.images.length === 0 && pinned.length === 1 && pinned[0].file === "Pattern triangles.png");
	check("parser: image caption cleaned", pinned.length === 1 && pinned[0].caption === "One possible solution for Aggie's puzzle");
	check("parser: step image captured", s3.steps[1].images.length === 1 && s3.steps[1].images[0].file === "Other.png");
	check("parser: size param not caption", s3.steps[1].images[0].caption === "Step pic");
	check("parser: image steps unaffected", s3.steps.length === 2 && s3.steps[0].text.indexOf("Talk to Aggie") === 0);

});
test("achievement tiers, requirements and persistent task keys",()=>{
	var R = api;
	var tset = R.parseTaskSet(window.TASK_FIXTURE_HTML);
	var tnames = tset.tiers.map(function (t) { return t.name; }).join(",");
	check("tasks: tiers in page order, page-top set table and later sections ignored",
		tnames === "Beginner,Easy,Medium,Hard");
	var tierBy = {};
	tset.tiers.forEach(function (t) { tierBy[t.name] = t; });
	var easy = tierBy.Easy, medium = tierBy.Medium;
	check("tasks: rows read, malformed row skipped",
		tierBy.Beginner.tasks.length === 2 && easy.tasks.length === 3 && medium.tasks.length === 3 &&
		tierBy.Hard.tasks.length === 1);
	var artisan = easy.tasks[0];
	check("tasks: id, name, wiki page and description",
		artisan.id === 806 && artisan.name === "Artisan Crafting" && artisan.page === "Artisan Crafting" &&
		artisan.description === "Create a clay ring using the Draynor village pottery oven.");
	check("tasks: skill requirement with level",
		artisan.reqs.length === 1 && artisan.reqs[0].skill === "Crafting" && artisan.reqs[0].level === 4);
	check("tasks: free-to-play and score", artisan.members === false && artisan.score === 5);
	check("tasks: notes as plain text", /pottery oven in the potter's house/.test(artisan.notes) &&
		artisan.notes.indexOf("<") === -1);
	check("tasks: 'None' means no requirements", easy.tasks[1].name === "Camping Trip" && easy.tasks[1].reqs.length === 0);
	check("tasks: quest requirement keeps its state", easy.tasks[2].name === "I Can't Hear Dead People" &&
		easy.tasks[2].reqs.some(function (r) { return r.quest === "The Restless Ghost" && /\(partial\)/.test(r.text); }));
	var duke = medium.tasks[1];
	check("tasks: ironman-only requirements in the nested table left out",
		duke.name === "A Meal Fit For a Duke" &&
		duke.reqs.map(function (r) { return r.skill ? r.skill + " " + r.level : r.quest; }).join("|") === "Cooking 40|Cook's Assistant");
	var lies = medium.tasks[2];
	check("tasks: members row", lies.id === 956 && lies.members === true &&
		lies.page === "What Lies Below? (Medium Varrock achievement)");
	check("tasks: tier requirements, skills and quest",
		easy.requirements.map(function (r) { return r.skill ? r.skill + " " + r.level : r.quest; }).join("|") ===
		"Mining 10|Fishing 25|Smithing 20|Runecrafting 5|Crafting 4|The Restless Ghost");
	check("tasks: tier items", easy.items.length >= 5 && /^Clay \(or soft clay\)$/.test(easy.items[0]));
	check("tasks: rewards and where to claim them",
		easy.rewards[0].indexOf("antique lamp granting 1,000 experience") !== -1 && easy.rewards[1] === "Explorer's ring 2" &&
		/Bob the smith/.test(easy.claim));
	check("tasks: junk in, empty out", R.parseTaskSet("").tiers.length === 0 && R.parseTaskSet(null).tiers.length === 0 &&
		R.parseTaskSet("<h2 id=\"Easy_achievements\">Easy</h2><p>no table</p>").tiers[0].tasks.length === 0);

	var ttl = R.taskTitle("Seers' Village", "Easy");
	check("tasks: title round trip", ttl === "tasks:Seers' Village:Easy" &&
		R.parseTaskTitle(ttl).area === "Seers' Village" && R.parseTaskTitle(ttl).tier === "Easy" &&
		R.parseTaskTitle("Cook's Assistant/Quick guide") === null);
	check("tasks: display name", R.guideDisplayName(ttl) === "Seers' Village: Easy");
	check("tasks: 14 areas, Lumbridge without Elite", R.TASK_AREAS.length === 14 &&
		R.TASK_AREAS.filter(function (a) { return a.name === "Lumbridge"; })[0].tiers.join(",") === "Beginner,Easy,Medium,Hard");
	tset.area = "Lumbridge";
	var tg = R.tierGuide(tset, "Easy", R.taskTitle("Lumbridge", "Easy"));
	check("tasks: tier as a guide", tg.name === "Lumbridge: Easy" && tg.sections.length === 1 &&
		tg.sections[0].steps.length === 3 && tg.sections[0].steps[0].key === "a806" &&
		tg.sections[0].steps[0].text.indexOf("Artisan Crafting: Create a clay ring") === 0 && tg.tasks.claim === easy.claim);
	check("tasks: unknown tier gives no guide", R.tierGuide(tset, "Elite", "tasks:Lumbridge:Elite") === null);
	check("tasks: steps keyed by achievement id, quests by position",
		R.stepKey({ key: "a806", sectionIndex: 0, stepIndex: 0 }) === "a806" &&
		R.stepKey({ sectionIndex: 2, stepIndex: 5 }) === "2:5");
	var tprog = {};
	tprog[R.taskTitle("Lumbridge", "Easy")] = { done: { a806: true, a815: true, a123456: true } };
	var tc = R.tierCounts(easy, tprog, "Lumbridge");
	check("tasks: counts only ticks on tasks that exist", tc.done === 2 && tc.total === 3 &&
		tc.doneScore === 10 && tc.score === easy.tasks.reduce(function (s, t) { return s + t.score; }, 0));
	check("tasks: nothing ticked yet", R.tierCounts(tierBy.Hard, {}, "Lumbridge").done === 0);

	// Skill levels from the RuneMetrics profile colour the requirements.
	var prof = JSON.stringify({ name: "x", skillvalues: [{ id: 14, level: 44, xp: 1 }, { id: 12, level: 3, xp: 1 }, { id: 3, level: 40, xp: 1 }] });
	var lv = R.parseRmLevels(prof);
	check("levels: skill ids mapped to names", lv && lv.Mining === 44 && lv.Crafting === 3 && lv.Constitution === 40);
	check("levels: a proxy-wrapped payload still reads",
		(R.parseRmLevels("Title: x\n\nMarkdown Content:\n" + prof) || {}).Mining === 44);
	check("levels: private profile or junk gives null", R.parseRmLevels('{"error":"PROFILE_PRIVATE","loggedIn":"false"}') === null &&
		R.parseRmLevels("<html>blocked</html>") === null && R.parseRmLevels("") === null);
	var nnTitle = api.normName("The Restless Ghost");
	var sts = {};
	sts[nnTitle] = "STARTED";
	check("reqs: skill met, unmet, unknown without levels",
		R.reqState({ skill: "Mining", level: 10 }, lv, null) === "met" &&
		R.reqState({ skill: "Crafting", level: 4 }, lv, null) === "unmet" &&
		R.reqState({ skill: "Mining", level: 10 }, null, null) === "unknown" &&
		R.reqState({ skill: "Necromancy", level: 1 }, lv, null) === "unknown");
	check("reqs: a started quest is enough for '(partial)', not for a full requirement",
		R.reqState({ quest: "The Restless Ghost", text: "The Restless Ghost (partial)" }, null, sts) === "met" &&
		R.reqState({ quest: "The Restless Ghost", text: "The Restless Ghost" }, null, sts) === "unmet" &&
		R.reqState({ quest: "Unknown Quest", text: "Unknown Quest" }, null, sts) === "unknown" &&
		R.reqState({ text: "Mogre lore activity" }, lv, sts) === "unknown");
	var profCombat = JSON.stringify({ combatlevel: 42, skillvalues: [{ id: 14, level: 44 }] });
	check("levels: combat level from the profile, for '30 combat level'",
		R.parseRmLevels(profCombat)["combat level"] === 42 &&
		R.reqState({ skill: "combat level", level: 30 }, R.parseRmLevels(profCombat), null) === "met");
	var qpPayload = JSON.stringify({ quests: [
		{ title: "A", status: "COMPLETED", questPoints: 3, userEligible: true },
		{ title: "B", status: "STARTED", questPoints: 5, userEligible: true },
		{ title: "C", status: "COMPLETED", questPoints: 2, userEligible: true }] });
	check("levels: quest points summed from completed quests", api.parseRmPayload(qpPayload).questPoints === 5 &&
		R.reqState({ skill: "quest points", level: 33 }, { "quest points": 5 }, null) === "unmet");
	check("tasks: coins icons and nested lists read as text", (function () {
		var html = '<h2 id="Easy_achievements">Easy</h2><table class="achievementsdetails"><tbody><tr><th>Items required</th><td><ul>' +
			'<li><span class="coins inventory-image">105</span></li><li>Varrock Teleport runes:<ul><li>3 air runes</li><li>1 law rune</li></ul></li>' +
			'</ul></td></tr></tbody></table>';
		var items = R.parseTaskSet(html).tiers[0].items;
		return items.join("|") === "105 coins|Varrock Teleport runes: 3 air runes, 1 law rune";
	})());
	check("reqs: labels", R.reqLabel({ skill: "Mining", level: 10 }) === "10 Mining" &&
		R.reqLabel({ skill: "Agility", level: 50, boostable: true }) === "50 Agility [B]" &&
		R.reqLabel({ quest: "X", text: "X (partial)" }) === "X (partial)");
});


test("floor convention flows into checklist and wikitable cells independently", () => {
	const raw="== Tower ==\n{{Checklist|\n* Go to {{Floornumber|2}}.\n}}\n{| class=\"wikitable\"\n|-\n| {{Floornumber|2}}\n|}";
	for (const [floorMode,word] of [["uk","1st floor"],["us","2nd floor"],["uk","1st floor"]]) {
		const step=wiki.parseQuickGuide(raw,{floorMode}).sections[0].steps[0];
		expect(step.text).toContain(word);
		expect(step.sub[0].text).toContain(word);
	}
});

test("enriches nested dialogue, fairy templates and linked travel", () => {
	const raw="== Route ==\n* Take the fairy ring {{Fairycode|AJQ}} near [[Lumbridge Lodestone]].\n** Talk to [[Thurgo]]. {{Chat options|1 Ask about X|2 Accept|Any}}\n* Dial {{Fairycode|CKR}}.\n* The letters AIR are written here.";
	const [first,second,third]=wiki.parseQuickGuide(raw).sections[0].steps;
	expect(first).toMatchObject({actionType:"teleport",fairyCodes:["AJQ"]});
	expect(first.teleports).toContain("Lumbridge Lodestone");
	expect(second.fairyCodes).toEqual(["CKR"]);
	expect(third.fairyCodes).toEqual([]);
	expect(first.sub[0]).toMatchObject({actionType:"talk",npcNames:["Thurgo"],chatSteps:[
		{raw:"1 Ask about X",num:1,text:"Ask about X",isAny:false,isAccept:false},
		{raw:"2 Accept",num:2,text:"Accept",isAny:false,isAccept:true},
		{raw:"Any",num:null,text:"Any",isAny:true,isAccept:false}]});
});

test.each([
	["Defeat the ice giant.","combat","killTargets","ice giant"],
	["Use the crystal key on the chest.","item","giveItems","crystal key"],
	["Enter the ruined temple.","travel","arriveLocations","ruined temple"],
	["Search the desk for a bronze key.","item","getItems","bronze key"],
	["Craft a clay ring.","item","getItems","clay ring"],
])("classifies %s and extracts its target", (text,actionType,field,name)=>{
	const step=wiki.enrichStep({text});
	expect(step.actionType).toBe(actionType);
	expect(step.triggers[field]).toContain(name);
	expect(step.combatWarning).toBe(actionType==="combat");
});

test("puzzles and long headlines",()=>{
	const step=wiki.enrichStep({text:"Rotate the dial. "+"Read the inscription. ".repeat(8)});
	expect(step.actionLabel).toBe("PUZZLE");
	expect(step.shortHeadline.length).toBeLessThanOrEqual(90);
});

test("bank preparation includes recommendations and items obtained en route",()=>{
	const guide={details:{items:[{text:"Rope"},{text:"Magic whistle (obtained during the quest)"}],
		recommended:["Varrock teleport","Food","Weight-reducing clothing"]},sections:[{items:[{name:"Rope",qty:1},{name:"Iron key",qty:1}]}]};
	expect(items.groupQuestItems(guide)).toEqual({required:["Rope"],teleports:["Varrock teleport"],combat:["Food"],
		recommended:["Weight-reducing clothing"],obtainedDuring:["Magic whistle (obtained during the quest)","Iron key"]});
	expect(tasks.reqState({skill:"quest points",level:33},{rmQuestPoints:34})).toBe("met");
	expect(wiki.parseOptimalOrder('data-rowid="A" data-rowid="B" data-rowid="A"')).toEqual({a:0,b:1});
});



test.each(["Then","Next","Now","Finally","Also","Just"])("%s before a teleport is not a destination", word => {
  expect(wiki.enrichStep({text:word+" teleport to Varrock."}).teleports).toEqual(["Varrock teleport"]);
});

test.each(["rune","runes","staff","orb","talisman","tiara"])("AIR %s is not a fairy code", item => {
  expect(wiki.enrichStep({text:"Take an AIR "+item+" to fairy ring DIS."}).fairyCodes).toEqual(["DIS"]);
  expect(wiki.enrichStep({text:"Use fairy ring AIR."}).fairyCodes).toEqual(["AIR"]);
});

test.each(["Talk to the Combat Instructor.", "Travel to the Fight Arena."])("checks combat outside the name in %s", text=>{
  expect(wiki.enrichStep({text}).combatWarning).toBe(false);
  expect(wiki.enrichStep({text:text+" Fight the monster."}).combatWarning).toBe(true);
});

test("quantities remain separate from item names and wiki lookup titles", ()=>{
  const rope={name:"Rope",page:"Rope",qty:3,label:"3× Rope"};
  expect(items.groupQuestItems({sections:[{items:[{name:"Rope",qty:3}]}]}).required).toEqual([rope]);
  expect(items.groupQuestItems({details:{items:["Rope"]},sections:[{items:[{name:"Rope",qty:3}]}]}).required).toEqual([rope]);
  expect(items.groupQuestItems({details:{items:[{text:"3× Rope"}]}}).required).toEqual([rope]);
});

test("a cached tier missing its area uses the title or omits the area", ()=>{
  const set={tiers:[{name:"Easy",tasks:[]}]};
  expect(tasks.tierGuide(set,"Easy","tasks:Varrock:Easy")).toMatchObject({
    tasks:{area:"Varrock"},sections:[{title:"Easy Varrock tasks"}]});
  expect(tasks.tierGuide(set,"Easy","Other").sections[0].title).toBe("Easy tasks");
});
