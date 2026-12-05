import {expect,test,vi} from "vitest";
import * as assist from "../src/alt1/assist.js";
import {overlaySubRows} from "../src/alt1/overlay.js";
import {mixColor} from "../src/palette.js";
const api={...assist,overlaySubRows,...assist.createOptionTracker()};
const check=(name,value)=>expect(value,name).toBeTruthy();
test("option matches and conversation evidence across successive screens",()=>{
	const names=arr=>arr.map(o=>o.text).join(",");
	var m = api.matchOptions;
	var opts = [
		{ text: "Talk about A Christmas Reunion." },
		{ text: "Can you sell me a rune platebody?" },
		{ text: "Nevermind." }
	];
	var r;

	r = m("1 Talk about 'A Christmas Reunion'.", opts);
	check("text match beats numbering", r.length === 1 && r[0] === opts[0]);

	r = m("2", opts);
	check("bare number picks 2nd option", r.length === 1 && r[0] === opts[1]);

	r = m("Any", opts);
	check("Any picks all", r.length === 3);

	r = m("1 Talk about 'A Christmas Reunion'. / Any", opts);
	check("specific match wins over Any", r.length === 1 && r[0] === opts[0]);

	// Text candidates that don't match this screen must stay silent —
	// they belong to another screen in the conversation chain.
	r = m("1 Buy some swords.", [{ text: "Completely different" }, { text: "Other" }]);
	check("no number fallback for text candidates (" + names(r) + ")", r.length === 0);

	r = m("1 Buy some swords. / Any", [{ text: "Completely different" }, { text: "Other" }]);
	check("Any still applies when nothing matches", r.length === 2);

	r = m("1 No, she liked the ring. / 2 What are we going to do?",
		[{ text: "It's come out perfectly." }, { text: "How does this look?" }, { text: "It's a complete disaster." }]);
	check("chained candidates on wrong screen -> no boxes (" + names(r) + ")", r.length === 0);

	r = m("Accept", [{ text: "Accept the quest." }, { text: "Decline." }]);
	check("substring match", r.length === 1 && r[0].text === "Accept the quest.");

	r = m("9 Nope", [{ text: "One" }]);
	check("out-of-range number, no text match -> empty (" + names(r) + ")", r.length === 0);

	// OCR dropped a word: 4 of 5 meaningful words still present.
	r = m("1 Your daughter seeks permission to court an outlander.",
		[{ text: "Your daughter seeks permission to court an outlandr" }, { text: "No." }]);
	check("fuzzy word-overlap survives OCR errors", r.length === 1 && r[0].text.indexOf("daughter") !== -1);

	r = m("1 I'm sure that's not true.", [{ text: "I'm sure thats not true." }, { text: "Other." }]);
	check("punctuation-insensitive match", r.length === 1);

	// OCR text normalisation is case/punct insensitive.
	r = m("1 TALK ABOUT a christmas reunion", opts);
	check("case insensitive", r.length === 1 && r[0] === opts[0]);

	// Conversation tracker (evidence-based auto-tick).
	var co = api.convoObserve;
	function ev(k, sub) { return { key: k, subIndex: sub === undefined ? null : sub }; }
	var advanced, res;
	// no dialog ever -> nothing happens
	advanced = false;
	for (var i = 0; i < 10; i++) { if (co("s1", false, null)) advanced = true; }
	check("convo: no dialog, nothing", !advanced);

	// THE EAVESDROP BUG: a conversation runs and ends but the step's
	// options never matched -> must NOT tick (returns none marker).
	co("s2", true, null); co("s2", true, null); co("s2", true, null);
	co("s2", false, null); co("s2", false, null);
	res = co("s2", false, null);
	check("convo: unmatched conversation does not tick", !!res && res.none === true);

	// Matched conversation ticks the step on the 3rd gone tick.
	co("s3", true, null); co("s3", true, ev("s3")); co("s3", true, null);
	co("s3", false, null); co("s3", false, null);
	res = co("s3", false, null);
	check("convo: matched conversation ticks step", !!res && !res.none && res.subIndex === null);
	check("convo: does not re-tick", co("s3", false, null) === null);

	// Sub-step evidence ticks the sub-step.
	co("s4", true, ev("s4", 2)); co("s4", true, ev("s4", 2));
	co("s4", false, null); co("s4", false, null);
	res = co("s4", false, null);
	check("convo: sub-step evidence", !!res && res.subIndex === 2);

	// Evidence from a previous step never leaks into the next.
	co("s5", true, ev("s5")); co("s5", true, ev("s5"));
	co("s6", true, null); co("s6", true, null);
	co("s6", false, null); co("s6", false, null);
	res = co("s6", false, null);
	check("convo: evidence does not leak across steps", !!res && res.none === true);

	// requiredConversations: needs multiple talks ONLY when a step
	// enumerates one screen's options 1..N (Soul Searching). Sequential
	// or repeated numbers are one conversation (Ellaron / Sedridor).
	var rc = api.requiredConversations;
	check("reqconv: Soul Searching 1..3 -> 3", rc("1 Convince / 2 Persuade. / 3 Threaten.") === 3);
	check("reqconv: Ellaron 2/3/3/3/2 -> 1 (one conversation)",
		rc("2 How can I get into the old tower? / 3 You do know, though? / 3 You mean the rumour about Water Surge? / 3 What do you mean, the key lies in understanding Water Surge? / 2 It's such a pity you couldn't help me, Maybe I'll visit the library.") === 1);
	check("reqconv: Sedridor 3/3/4 -> 1", rc("3 Ariane says the tower is in danger. / 3 What are you going to do? / 4 Goodbye.") === 1);
	check("reqconv: single candidate -> 1", rc("1 Yes.") === 1);
	check("reqconv: with Any -> 1", rc("1 Talk about the quest. / Any") === 1);
	check("reqconv: offset numbers 2/3 -> 1", rc("2 Ask about X. / 3 Ask about Y.") === 1);

	// SOUL SEARCHING PATTERN: three separate conversations required
	// before the step ticks (required=3 from requiredConversations).
	var ssOpts = [{ text: "Convince" }, { text: "Persuade." }, { text: "Threaten." }];
	var cmc = api.countMatchedCandidates("1 Convince / 2 Persuade. / 3 Threaten.", ssOpts);
	check("multi: three candidates on one screen", cmc === 3);
	function convoCycle(k, count) {
		co(k, true, ev(k), count); co(k, true, ev(k), count);
		co(k, false, null, 0); co(k, false, null, 0);
		return co(k, false, null, 0);
	}
	res = convoCycle("m1", 3);
	check("multi: first conversation is partial 1/3", !!res && res.partial === 1 && res.required === 3);
	res = convoCycle("m1", 3);
	check("multi: second is partial 2/3", !!res && res.partial === 2);
	res = convoCycle("m1", 3);
	check("multi: third ticks the step", !!res && !res.partial && !res.none && res.subIndex === null);

	// Ordinary chained candidates (different screens) still tick after
	// one conversation: only one candidate matches at a time.
	res = convoCycle("m2", 1);
	check("multi: single-match steps tick on first conversation", !!res && !res.partial && !res.none);

	// ELLARON REGRESSION: a single long conversation walks several
	// option-screens (one of them a topic menu that shows two guide
	// options at once). With required computed from the guide text (=1),
	// it must tick when that ONE conversation ends — not stay partial.
	var ellChat = "2 How can I get into the old tower? / 3 You do know, though? / 3 You mean the rumour about Water Surge? / 3 What do you mean, the key lies in understanding Water Surge? / 2 It's such a pity you couldn't help me, Maybe I'll visit the library.";
	var ellReq = rc(ellChat); // = 1
	// dialog stays open across many screens (seen keeps rising),
	// then the conversation ends (>=3 gone).
	for (var s = 0; s < 8; s++) co("ell", true, ev("ell"), ellReq);
	co("ell", false, null, ellReq); co("ell", false, null, ellReq);
	res = co("ell", false, null, ellReq);
	check("ellaron: one conversation ticks the step", !!res && !res.partial && !res.none && res.subIndex === null);

	// Single-tick blip -> no end signal at all.
	co("s7", true, ev("s7"));
	advanced = false;
	for (var i = 0; i < 5; i++) { if (co("s7", false, null)) advanced = true; }
	check("convo: single blip, nothing", !advanced);

	// Dialog reappearing resets the gone counter.
	co("s8", true, ev("s8")); co("s8", true, null);
	co("s8", false, null); co("s8", false, null);
	co("s8", true, null);
	check("convo: reappear resets gone", co("s8", false, null) === null && co("s8", false, null) === null);

	// RUNE MEMORIES BUG: a step's chat lists several picks in ONE
	// conversation ("2 .../2 .../Accept/3 .../3 ..."). Accepting the quest
	// pops a window that hides the chatbox mid-chain. That vanish must NOT
	// complete the step early — only the LAST pick does.
	var lmc = api.lastMatchableCand;
	var mci = api.matchedCandIndex;
	var rmChat = "2 What do you need help with? / 2 I'd be happy to help. / Accept / 3 How can I get you out? / 3 Okay, what do you want me to do?";
	check("seqgate: lastMatchableCand skips 'Accept', lands on final pick", lmc(rmChat) === 4);
	// A single-pick chain lands on index 0; the tick loop only gates when
	// the last pick is index >= 1 (i.e. two or more picks), so 0 = ungated.
	check("seqgate: single-pick chain -> index 0 (ungated)", lmc("1 Yes.") === 0);
	check("seqgate: no matchable candidate -> -1", lmc("Any") === -1);
	check("seqgate: trailing 'Any' is not a pick", lmc("1 Talk about the quest. / Any") === 0);
	check("seqgate: matchedCandIndex resolves the final screen",
		mci(rmChat, [{ text: "I'll manage." }, { text: "Never mind." }, { text: "Okay, what do you want me to do?" }]) === 4);

	function seqO(idx, last) { return { index: idx, last: last }; }
	var rmLast = lmc(rmChat); // 4
	// screens 0 and 1: pick option 2 twice
	co("rm", true, ev("rm"), 1, seqO(0, rmLast));
	co("rm", true, ev("rm"), 1, seqO(0, rmLast));
	co("rm", true, ev("rm"), 1, seqO(1, rmLast));
	// quest-offer window: chatbox hidden for several ticks
	co("rm", false, null, 1, null); co("rm", false, null, 1, null);
	res = co("rm", false, null, 1, null);
	check("rm: mid-chain vanish holds instead of ticking", !!res && res.held === true);
	check("rm: hold reports progress so far (2/5)", res.reached === 2 && res.total === 5);
	// conversation resumes after Accept: pick option 3 twice
	co("rm", true, ev("rm"), 1, seqO(3, rmLast));
	co("rm", true, ev("rm"), 1, seqO(3, rmLast));
	co("rm", true, ev("rm"), 1, seqO(4, rmLast));
	co("rm", false, null, 1, null); co("rm", false, null, 1, null);
	res = co("rm", false, null, 1, null);
	check("rm: ticks only after the final pick is seen", !!res && !res.held && !res.none && !res.partial && res.subIndex === null);

	// SAFETY VALVE: if the last pick never matches (OCR/text drift) the
	// step must not stall forever — a hold with no further progress
	// completes on the next end.
	co("rmv", true, ev("rmv"), 1, seqO(0, 3));
	co("rmv", true, ev("rmv"), 1, seqO(1, 3));
	co("rmv", false, null, 1, null); co("rmv", false, null, 1, null);
	res = co("rmv", false, null, 1, null);
	check("valve: first mid-chain vanish holds", !!res && res.held === true);
	co("rmv", true, ev("rmv"), 1, seqO(1, 3));
	co("rmv", true, ev("rmv"), 1, seqO(1, 3));
	co("rmv", false, null, 1, null); co("rmv", false, null, 1, null);
	res = co("rmv", false, null, 1, null);
	check("valve: second vanish with no progress completes", !!res && !res.held && res.subIndex === null);

	// A GATED chain that runs straight through (no interruption) still
	// ticks normally the first time it ends.
	co("rms", true, ev("rms"), 1, seqO(0, 2));
	co("rms", true, ev("rms"), 1, seqO(1, 2));
	co("rms", true, ev("rms"), 1, seqO(2, 2));
	co("rms", false, null, 1, null); co("rms", false, null, 1, null);
	res = co("rms", false, null, 1, null);
	check("seqgate: uninterrupted chain ticks on first end", !!res && !res.held && !res.none && res.subIndex === null);

	// LET THEM EAT PIE: chat is "Any / 2 I think I've had enough" — the
	// final pick comes AFTER a cutscene. The "Any" screens match no
	// specific pick (index -1), but the chain still has a real last pick,
	// so a cutscene that ends the conversation must HOLD, not tick, until
	// that pick is seen. (Previously the gate only armed on a matched pick,
	// so the cutscene ticked the step early.)
	check("seqgate: 'Any' prefix still exposes a final pick", lmc("Any / 2 I think I've had enough, thanks.") === 1);
	// pre-cutscene: only "Any" matches (index -1), chain last = 1
	co("pie", true, ev("pie"), 1, { index: -1, last: 1 });
	co("pie", true, ev("pie"), 1, { index: -1, last: 1 });
	co("pie", false, null, 1, null); co("pie", false, null, 1, null);
	res = co("pie", false, null, 1, null);
	check("pie: cutscene mid-'Any'-chain holds instead of ticking", !!res && res.held === true);
	// after the cutscene the numbered pick shows and is chosen
	co("pie", true, ev("pie"), 1, { index: 1, last: 1 });
	co("pie", true, ev("pie"), 1, { index: 1, last: 1 });
	co("pie", false, null, 1, null); co("pie", false, null, 1, null);
	res = co("pie", false, null, 1, null);
	check("pie: ticks only after the post-cutscene pick", !!res && !res.held && !res.none && res.subIndex === null);

	// SAFETY VALVE for the 'Any' case: if the final pick never appears,
	// the step still completes after a stalled hold rather than sticking.
	co("pie2", true, ev("pie2"), 1, { index: -1, last: 1 });
	co("pie2", true, ev("pie2"), 1, { index: -1, last: 1 });
	co("pie2", false, null, 1, null); co("pie2", false, null, 1, null);
	res = co("pie2", false, null, 1, null);
	check("pie2: first vanish holds", !!res && res.held === true);
	co("pie2", true, ev("pie2"), 1, { index: -1, last: 1 });
	co("pie2", true, ev("pie2"), 1, { index: -1, last: 1 });
	co("pie2", false, null, 1, null); co("pie2", false, null, 1, null);
	res = co("pie2", false, null, 1, null);
	check("pie2: no-progress second vanish completes", !!res && !res.held && res.subIndex === null);
});
test("returning menus, repeated options and named NPCs",()=>{
	var chainOpts = [{ text: "Alpha" }, { text: "Beta" }, { text: "Gamma" }, { text: "Delta" }];
	var mo = api.matchOptions;
	check("number chain: screen 0 -> option 1", mo("1 / 1 / 1 / 4", chainOpts, 0).length === 1 && mo("1 / 1 / 1 / 4", chainOpts, 0)[0] === chainOpts[0]);
	check("number chain: screen 2 -> option 1", mo("1 / 1 / 1 / 4", chainOpts, 2)[0] === chainOpts[0]);
	check("number chain: screen 3 -> option 4", mo("1 / 1 / 1 / 4", chainOpts, 3)[0] === chainOpts[3]);
	check("number chain: extra screens clamp to last", mo("1 / 1 / 1 / 4", chainOpts, 9)[0] === chainOpts[3]);
	check("number chain: out-of-range number -> no boxes", mo("1 / 6", [{ text: "A" }, { text: "B" }], 1).length === 0);
	check("number chain: sequential chain shows only the next pick", mo("1 / 1 / 1 / 4", chainOpts).length === 1);
	check("number chain: text candidates unaffected by index",
		mo("1 Convince them. / 2 Persuade. / 3 Threaten.", [{ text: "Convince them." }, { text: "Persuade." }, { text: "Threaten." }], 0).length === 3);
	check("number chain: never counts toward required conversations",
		api.countMatchedCandidates("1 / 1 / 1 / 4", chainOpts) === 0);

	// Birthright of the Dwarves: Veldaban's conversation returns to its
	// original menu after earlier picks. The next guide candidate must be
	// selected instead of highlighting the opening "Hello" option again.
	var veldabanChat = "1 Hello, Veldaban. / 1 So you're king - what now? / 3 So what are you going to do? / Accept / 2 Okay, bye.";
	var veldabanMenu = [
		{ text: "Hello, Veldaban." }, { text: "Something else." },
		{ text: "So what are you going to do?" }, { text: "Leave." }
	];
	check("birthright: first Veldaban menu starts at opening candidate",
		mo(veldabanChat, veldabanMenu, 0, 0).length === 1 && mo(veldabanChat, veldabanMenu, 0, 0)[0] === veldabanMenu[0]);
	var oss = api.optionScreenState;
	var rom = api.recordOptionMatch;
	api.resetOptionScreens();
	var vs0 = oss("birthright", veldabanMenu, "parent");
	rom("parent", api.matchedCandIndex(veldabanChat, veldabanMenu, vs0.index, vs0.candidateStart));
	var veldabanSecond = [{ text: "So you're king - what now?" }, { text: "Leave." }];
	var vs1 = oss("birthright", veldabanSecond, "parent");
	rom("parent", api.matchedCandIndex(veldabanChat, veldabanSecond, vs1.index, vs1.candidateStart));
	var vs2 = oss("birthright", veldabanMenu, "parent");
	check("birthright: returned menu continues to the third candidate",
		vs2.candidateStart === 2 && mo(veldabanChat, veldabanMenu, vs2.index, vs2.candidateStart).length === 1 &&
		mo(veldabanChat, veldabanMenu, vs2.index, vs2.candidateStart)[0] === veldabanMenu[2]);
	check("birthright: returned menu records the later candidate",
		api.matchedCandIndex(veldabanChat, veldabanMenu, vs2.index, vs2.candidateStart) === 2);

	// Hunt for Red Raktuber returns to the exact same dance-answer menu
	// after each reply. The intervening response screen must move to the
	// next wiki candidate instead of restarting at Chicklings.
	var raktuberChat = "4 Chicklings / 5 Squirrels / 1 Blue / 3 Bears / 4 Kiss / 2 Sharks / 1 Yes, that sounds great!";
	var raktuberMenu = [
		{ text: "Blue" }, { text: "Sharks" }, { text: "Bears" },
		{ text: "Chicklings" }, { text: "Squirrels" }
	];
	api.resetOptionScreens();
	var rs0 = oss("raktuber", raktuberMenu, "parent");
	rom("parent", api.matchedCandIndex(raktuberChat, raktuberMenu, rs0.index, rs0.candidateStart));
	api.optionScreenNoOptions();
	api.optionScreenNoOptions();
	var rs1 = oss("raktuber", raktuberMenu, "parent");
	check("raktuber: identical returning menu moves to next dance answer",
		rs1.candidateStart === 1 && mo(raktuberChat, raktuberMenu, rs1.index, rs1.candidateStart)[0] === raktuberMenu[4]);

	// Demon Slayer's Spirit of the Mind: the unique-text fallback still
	// finds the answer forward of the pointer (guide says "the Silverlight",
	// the game drops "the"). It is FORWARD-ONLY, though: it never reaches
	// back to re-box a candidate the pointer has already passed, because a
	// returning menu that re-offers a chosen option (Shield of Arrav) is
	// indistinguishable from a drift and would otherwise loop. An
	// unrecovered backward drift degrades to no highlight, never a loop.
	var mindChat = "1 Yes. / 1 I seek the Silverlight. / 3 A sword that slays demons. / 2 A powerful demon threatens Varrock. / 1 Delrith. / 3 Gideon Bede.";
	var mindMenu = [{ text: "I seek Silverlight." }, { text: "Graverobbing." }, { text: "I like hanging out in crypts." }];
	check("demon slayer: in-order start highlights the answer", mo(mindChat, mindMenu, 0, 0)[0] === mindMenu[0]);
	check("demon slayer: forward drift still finds the answer", mo(mindChat, mindMenu, 0, 1)[0] === mindMenu[0]);
	check("demon slayer: backward-passed pointer stays silent (no loop)", mo(mindChat, mindMenu, 0, 2).length === 0);
	check("demon slayer: fallback stays silent on an unrelated screen",
		mo(mindChat, [{ text: "Goodbye." }, { text: "Tell me more." }], 0, 0).length === 0);

	// Shield of Arrav (Charlie): a two-pick step "3 Do you know… / 1 That
	// sounds fair." Charlie returns to the same menu after the first pick.
	// Before the pick the answer is boxed; once the pointer has passed it,
	// the returning menu (which lacks the second pick) is NOT re-boxed.
	var charlieChat = "3 Do you know where I can find the Black Arm Gang hideout? / 1 That sounds fair. (Pay 10 gold.)";
	var charlieMenu = [{ text: "Who are you?" }, { text: "What's in it for me?" },
		{ text: "Do you know where I can find the Black Arm Gang hideout?" },
		{ text: "I'm looking for the Phoenix Gang." }, { text: "Get a job!" }];
	check("shield charlie: first pick boxed before it's chosen", mo(charlieChat, charlieMenu, 0, 0)[0] === charlieMenu[2]);
	check("shield charlie: returning menu after the pick stays silent", mo(charlieChat, charlieMenu, 1, 1).length === 0);
	check("shield charlie: second pick boxed on its own screen",
		mo(charlieChat, [{ text: "That sounds fair. (Pay 10 gold.)" }, { text: "No thanks." }], 1, 1)[0].text === "That sounds fair. (Pay 10 gold.)");

	// The Fremennik Trials repeats the same Merchant-trial prompt with
	// many NPCs. A recognised different speaker must not count as evidence.
	var npcNames = api.npcNamesForText("Talk to the Sailor on the middle dock.");
	check("merchant trial: reads NPC name from guide step", npcNames.length === 1 && npcNames[0] === "Sailor");
	check("merchant trial: rejects wrong recognised NPC", api.dialogTitleConflicts({ npcNames: npcNames }, "olaf the bard"));
	check("merchant trial: accepts the expected NPC", !api.dialogTitleConflicts({ npcNames: npcNames }, "sailor"));
	check("merchant trial: generic option title does not block", !api.dialogTitleConflicts({ npcNames: npcNames }, "choose an option"));
});
test("sub-step targeting, item evidence and chain ordering",()=>{
	var tgtStep = {
		text: "Talk to Gertrude.", chat: "3 Talk about the quest. / Any",
		subs: [{ text: "Hellcat variant", chat: "4 Talk about the quest." }, { text: "no chat sub" }]
	};
	var tgts = api.assistTargets(tgtStep, function () { return false; });
	check("targets: sub before parent", tgts.length === 2 && tgts[0].subIndex === 0 && tgts[1].subIndex === null);
	check("targets: done subs excluded",
		api.assistTargets(tgtStep, function () { return true; })[0].subIndex === null);
	check("targets: chatless subs never targeted",
		tgts.every(function (t) { return t.label !== "no chat sub"; }));

	// Auto-tick blocks only on unticked sub-steps that have their own
	// dialogue; a chatless informational note never blocks completion
	// (Rune Mysteries rune-guardian step).
	var atb = api.autoTickBlockedBySubs;
	var noneDone = function () { return false; };
	check("autotick: chat sub blocks", atb({ subs: [{ text: "x", chat: "4 Yes." }] }, noneDone) === true);
	check("autotick: chatless note does not block",
		atb({ subs: [{ text: "The options you pick only dictate the title." }] }, noneDone) === false);
	check("autotick: mixed, chat sub ticked -> not blocked",
		atb({ subs: [{ text: "x", chat: "4 Yes." }, { text: "note" }] }, function (k) { return k === 0; }) === false);
	check("autotick: no subs -> not blocked", atb({ text: "plain" }, noneDone) === false);

	// Steps with no dialogue tick when chat says you got the item
	// (GitHub #3: Cold War's cowbell step never moved on).
	var cgi = api.chatGotItem;
	var cowStep = { text: "Go to the west section of the Lumbridge cow field by the gate and steal a cowbell " +
		"from a dairy cow by using the steal-cowbell option for later on in the quest." };
	check("got item: what the step says to get", api.stepGetNames(cowStep).join("|") === "cowbell");
	check("got item: game message ticks it", cgi(cowStep, "[19:54:59] You steal a cowbell.") === "cowbell");
	check("got item: other wordings too", cgi(cowStep, "You manage to steal a cowbell from the dairy cow.") === "cowbell");
	check("got item: not someone else's message", cgi(cowStep, "Larry: You'll need a cowbell.") === null);
	check("got item: not 'you need'", cgi(cowStep, "You need a cowbell to do that.") === null);
	check("got item: not a different item", cgi(cowStep, "You steal a bucket of milk.") === null);
	check("got item: pick up the key", cgi({ text: "Pick up the key from the table." }, "You pick up a key.") === "key");
	check("got item: not 'get to the top'", api.stepGetNames({ text: "Get to the top of the tower." }).length === 0);

	// "Every option matched" (the Any fallback) draws no boxes — words in
	// the status line instead of a wall of green (Reddit report).
	var aom = api.allOptionsMatched;
	var fourOpts = [{ text: "a" }, { text: "b" }, { text: "c" }, { text: "d" }];
	check("any-fallback: all matched -> no boxes", aom(fourOpts.slice(), fourOpts) === true);
	check("any-fallback: partial match -> boxes stay", aom(fourOpts.slice(0, 1), fourOpts) === false);
	check("any-fallback: single-option screens still box", aom([{ text: "only" }], [{ text: "only" }]) === false);
	check("any-fallback: matcher still returns all for evidence",
		api.matchOptions("1 No such text here / Any", fourOpts, 0).length === 4);

	// Icthlarin's Little Helper sphinx: "1 I need help. / 1 Okay, that
	// sounds fair. / 2 9. / 1 Totally positive." The numeric riddle-answer
	// candidate "2 9." must NOT position-fallback onto option 2 on the
	// final screen ("I don't know...") — only "Totally positive" is boxed.
	var sphinxChat = "1 I need help. / 1 Okay, that sounds fair. / 2 9. / 1 Totally positive.";
	var sphinxFinal = [{ text: "Totally positive." }, { text: "I don't know, I don't want to risk my cat." }];
	var sf = api.matchOptions(sphinxChat, sphinxFinal, 3);
	check("sphinx: only Totally positive boxed on final screen", sf.length === 1 && sf[0] === sphinxFinal[0]);
	// On the riddle screen the numeric answer 9 still gets boxed (exact,
	// at its stated position 2).
	var sphinxRiddle = [{ text: "8." }, { text: "9." }, { text: "10." }];
	var sr = api.matchOptions(sphinxChat, sphinxRiddle, 2);
	check("sphinx: numeric answer 9 boxed on riddle screen", sr.length === 1 && sr[0] === sphinxRiddle[1]);
	// A wrong-position numeric answer stays silent WITHIN its chain (9
	// sitting at slot 1, not the stated 2) — the chain still enforces the
	// number so a stray "9" on another screen isn't boxed.
	check("sphinx: numeric answer at wrong position stays silent in a chain",
		api.matchOptions(sphinxChat, [{ text: "9." }, { text: "8." }], 2).length === 0);

	// Sequential chain, two candidates on ONE screen: only the earliest
	// (next-to-pick) is highlighted (Rune Mysteries Ariane: pick "We
	// should keep our minds on the job" now, "Yes, it's inspiring" later).
	var arOpts = [{ text: "Yes, it's inspiring." }, { text: "We should keep our minds on the job." }, { text: "Is there anything valuable we can loot?" }];
	var arChat = "2 We should keep our minds on the job. / 1 Yes, it's inspiring. / 2 Okay, what should we do now?";
	var ar = api.matchOptions(arChat, arOpts, 0);
	check("chain: only the next-to-pick option boxed", ar.length === 1 && ar[0] === arOpts[1]);
	// The later screen (after picking) shows "Yes, it's inspiring" -> it
	// becomes the earliest match and is highlighted then.
	var arOpts2 = [{ text: "Yes, it's inspiring." }, { text: "Something else." }];
	check("chain: later screen highlights the next candidate",
		api.matchOptions(arChat, arOpts2, 1)[0] === arOpts2[0]);
	// Enumerated 1..N (Soul Searching) still highlights every option.
	check("chain: enumerated step still shows all",
		api.matchOptions("1 Convince / 2 Persuade. / 3 Threaten.", [{ text: "Convince" }, { text: "Persuade." }, { text: "Threaten." }], 0).length === 3);

	// The Death of Chivalry (Dawn): a "select an option" menu you ask
	// several things on before it returns. Successive candidates land on
	// strictly-later options, so the whole run is boxed (an identical
	// returning menu can't be tracked per-pick). The later "Let's take her
	// with us" pick is a different screen and shows on its own.
	var dawnChat = "1 Where are we? / 2 Who's Saint Elspeth? / 3 How did the Kinshra capture you? / 4 Continue. / 1 Let's take her with us.";
	var dawnMenu = [{ text: "Where are we?" }, { text: "Who's Saint Elspeth?" }, { text: "How did the Kinshra capture you?" }, { text: "Continue." }, { text: "I'll be back soon." }];
	var dawn = api.matchOptions(dawnChat, dawnMenu, 0, 0);
	check("dawn: multi-ask menu boxes the whole increasing run",
		dawn.length === 4 && dawn[0] === dawnMenu[0] && dawn[3] === dawnMenu[3]);
	check("dawn: run stops before an off-menu candidate", dawn.indexOf(dawnMenu[4]) === -1);
	var takeMenu = [{ text: "Let's take her with us." }, { text: "Leave her." }];
	check("dawn: later screen boxes its own single pick",
		api.matchOptions(dawnChat, takeMenu, 0, 0).length === 1 &&
		api.matchOptions(dawnChat, takeMenu, 0, 0)[0] === takeMenu[0]);

	// Chain candidates carry their own screen's option number: a text
	// match at a different position belongs to a later screen and stays
	// silent (Rune Mysteries: "4 Goodbye." must not box Goodbye at #5,
	// and "3 Ariane says..." must not fuzzy-claim option 2 off filler
	// words like "the"/"ariane"/"tower").
	var sedridorOpts = [
		{ text: "Don't you believe her?" },
		{ text: "Why won't you let Ariane into the tower?" },
		{ text: "What are you going to do?" },
		{ text: "Other questions…" },
		{ text: "Goodbye." }
	];
	var sedChat = "3 Ariane says the tower is in danger. / 3 What are you going to do? / 4 Goodbye.";
	var sed = api.matchOptions(sedChat, sedridorOpts, 1);
	check("chain: only the current screen's option boxed", sed.length === 1 && sed[0] === sedridorOpts[2]);
	// Within a chain the number still gates: "4 Goodbye." must not grab
	// Goodbye sitting at slot 5, but "5 Goodbye." (matching position) does.
	check("chain: number-position agreement required",
		api.matchOptions("1 Nope, not here. / 4 Goodbye.", sedridorOpts, 0).length === 0 &&
		api.matchOptions("1 Nope, not here. / 5 Goodbye.", sedridorOpts, 0)[0] === sedridorOpts[4]);

	// Single-pick confirm steps (Duck Quest "1 Yes.") have no chain to
	// disambiguate, so they trust the text even when the on-screen number
	// differs from the guide's — Yes/No get boxed whichever slot they sit in.
	check("duck: single-pick 'Yes' boxes regardless of slot",
		api.matchOptions("1 Yes.", [{ text: "No." }, { text: "Yes." }], 0)[0].text === "Yes.");
	check("duck: single-pick 'No' boxes regardless of slot",
		api.matchOptions("1 No.", [{ text: "Yes." }, { text: "No." }], 0)[0].text === "No.");
	check("duck: single-pick still silent when its text isn't present",
		api.matchOptions("1 Yes.", [{ text: "Maybe." }, { text: "Later." }], 0).length === 0);

	// Shield of Arrav: a single-pick step ("1 Do you know where…") whose
	// NPC returns to the same menu must NOT be re-highlighted after the
	// pick — once the pointer has advanced past it, stay silent so the step
	// can move on.
	var arravChat = "1 Do you know where I can find the Phoenix Gang?";
	var arravMenu = [{ text: "Do you know where I can find the Phoenix Gang?" }, { text: "Goodbye." }];
	check("shield: single-pick highlights before the pick", api.matchOptions(arravChat, arravMenu, 0, 0)[0] === arravMenu[0]);
	check("shield: returning menu after the pick stays silent", api.matchOptions(arravChat, arravMenu, 1, 1).length === 0);
	check("shield: matchedCandIndex stops after the pick too", api.matchedCandIndex(arravChat, arravMenu, 1, 1) === -1);
	check("chain: stopwords don't fuzzy-claim similar options",
		api.matchOptions("Ariane says the tower is in danger.", sedridorOpts, 0).length === 0);
	check("chain: remnants don't inflate required conversations",
		api.countMatchedCandidates(sedChat, sedridorOpts) === 1);

	// A text candidate names ONE option: only the best-scoring match is
	// boxed, so near-misses sharing common words don't light up too
	// (Carnillean Rising: "Can you help me?" must not also box
	// "Can you go away?").
	var goblinOpts = [
		{ text: "Tell me about the old woman who came in earlier." },
		{ text: "Can you go away?" },
		{ text: "Can you help me?" },
		{ text: "Excuse me now." }
	];
	var gm = api.matchOptions("3 Can you help me? / 3 Here, you can have this armour. / 1 Patrolling guards", goblinOpts, 0);
	check("best match: exactly one box on the goblin screen", gm.length === 1);
	check("best match: it is \"Can you help me?\"", gm[0] === goblinOpts[2]);
	check("best match: exact text beats token overlap",
		api.matchOptions("2 Can you go away?", goblinOpts, 0)[0] === goblinOpts[1]);
});
test("compact overlay and readable option outlines",()=>{
	var osr = api.overlaySubRows;
	var overlayRows = osr([
		{ text: "First" }, { text: "Second" }, { text: "Third" },
		{ text: "Fourth" }, { text: "Fifth" }
	], function (k) { return k < 2; }, 3);
	check("overlay subs: keeps context around next incomplete row",
		overlayRows.before === 1 && overlayRows.after === 1 && overlayRows.rows.length === 3 &&
		overlayRows.rows[0].done && overlayRows.rows[1].current && overlayRows.rows[1].text === "Third");
	check("overlay subs: preserves optional chat guidance",
		osr([{ text: "Talk", chat: "1 Hello." }], function () { return false; }, 4).rows[0].chat === "1 Hello.");
	var shp = api.highlightShapes(20, 10, 260, 26);
	var rects = shp.filter(function (s) { return s.kind === "rect"; });
	var lines = shp.filter(function (s) { return s.kind === "line"; });
	check("highlight: 3 border rings + 2 chevron lines", rects.length === 3 && lines.length === 2);
	check("highlight: rings are concentric",
		rects[0].x < rects[1].x && rects[1].x < rects[2].x &&
		rects[0].x + rects[0].w > rects[1].x + rects[1].w &&
		rects[1].x + rects[1].w > rects[2].x + rects[2].w);
	check("highlight: bright core between dim rings",
		rects[1].color !== rects[0].color && rects[0].color !== rects[2].color);
	check("highlight: nothing fills the interior — text stays visible",
		shp.every(function (s) { return s.kind !== "rect" || s.lw <= 2; }));
	check("highlight: chevron sits inside the left edge",
		lines.every(function (s) { return s.x1 >= 20 && s.x2 <= 20 + 20; }));
	// Interface-scale disclaimer: shown only when nothing has EVER been
	// recognised (chatbox never found after enough scans, no dialogue).
	var hint = api.scaleHintText;
	check("scale hint: appears after sustained misses", /interface\s*scale/.test(hint(8, false, false)));
	check("scale hint: silent while still warming up", hint(3, false, false) === "");
	check("scale hint: silent when chatbox was found", hint(20, true, false) === "");
	check("scale hint: silent when a dialogue was read", hint(20, false, true) === "");
	check("scale hint: names HDR / colour filters", /HDR/.test(hint(8, false, false)));
	check("scale hint: points at diagnostics", /Diagnostics/.test(hint(8, false, false)));
	function mockCrop(w, h, bars) {
		var d = new Uint8ClampedArray(w * h * 4);
		for (var i = 0; i < w * h; i++) { d[i * 4] = 200; d[i * 4 + 1] = 190; d[i * 4 + 2] = 170; d[i * 4 + 3] = 255; }
		(bars || []).forEach(function (b) {
			for (var y = b.y; y < b.y + b.h; y++) {
				for (var x = b.x; x < b.x + b.w; x++) {
					var j = (y * w + x) * 4;
					// Light "glyph" pixels poke holes mid-button.
					var glyph = y > b.y + 5 && y < b.y + b.h - 5 && ((x - b.x) % 9) < 2 && x > b.x + 30 && x < b.x + b.w - 30;
					d[j] = glyph ? 235 : 40; d[j + 1] = glyph ? 230 : 38; d[j + 2] = glyph ? 215 : 35;
				}
			}
		});
		return { width: w, height: h, data: d };
	}
	var meas = api.measureOptionButton;
	var m1 = meas(mockCrop(480, 28, [{ x: 45, y: 4, w: 390, h: 20 }]));
	check("button measure: horizontal extent", m1 && Math.abs(m1.x - 45) <= 3 && Math.abs(m1.w - 390) <= 6);
	check("button measure: vertical extent", m1 && Math.abs(m1.y - 4) <= 2 && Math.abs(m1.h - 20) <= 4);
	check("button measure: plain parchment gives null", meas(mockCrop(480, 28, [])) === null);
	var m2 = meas(mockCrop(480, 28, [{ x: 45, y: 4, w: 390, h: 20 }, { x: 45, y: 27, w: 390, h: 1 }]));
	check("button measure: neighbour at crop edge not swallowed", m2 && m2.y + m2.h <= 25);
});


test.each([
	["yes please","yes pIease",true],["karamja","kararnja",true],["karamja","karamj",true],
	["Karamja","Keldagrim",false],["ask about the key","ask about a pie",false],["yes","no",false]
])("OCR comparison %s vs %s", (cand,ocr,match)=>{
	expect(assist.optTextScore(cand,ocr)>0).toBe(match);
});

test.each([
	["Craft a clay ring.","[11:05] You make a clay ring.","clay ring"],
	["Give the ring to Bob.","You hand the ring to Bob.","ring"],
	["Use the key on the chest.","You use the key on the chest.","key"],
	["Defeat the ice giant.","The ice giant collapses.","ice giant"],
	["Slay the ice giant.","You kill the ice giant.","ice giant"],
	["Open the gate.","You open the gate.","gate"],
	["Search the chest for a key.","You find a key.","key"],
	["Get the key.","You give the key to Bob.",null],
	["Get the key.","You get the key fragment.",null],
	["Get the key.","Bob: You get the key.",null],
	["Get the key.","You need a key.",null],
	["Get the key.","You get the key, but nothing interesting happens.",null],
	["Open the gate.","You can't open the gate.",null],
	["Cook a trout.","You cook a trout, but your level is too low.",null],
])("chat evidence for %s from %s", (text,line,expected)=>{
	expect(assist.chatMatchesStepTrigger({text},line)).toBe(expected);
});

test("option outline uses cyan, gold and a dark outer halo",()=>{
	const shapes=assist.highlightShapes(40,50,150,20);
	expect(shapes.map(s=>s.color)).toEqual([mixColor(12,24,38),mixColor(56,189,248),mixColor(245,184,65),mixColor(245,184,65),mixColor(245,184,65)]);
});

function engineFixture(initial,extra={}) {
	let step=initial;
	const guide={title:"fixture"}, chat=[],events=[];
	const alt1={permissionPixel:true,permissionOverlay:true,rsLinked:true,
		overLaySetGroup(){},overLayClearGroup(){},overLayRefreshGroup(){}};
	const done=vi.fn();
	const engine=assist.createAssistEngine({alt1,A1lib:{captureHoldFullRs:()=>({})},auto:true,
		getGuide:()=>guide,currentStep:()=>step,onTelemetry:t=>events.push(t),setDone:done,
		dialogReader:{find:()=>null},chatReader:{find:()=>[{}],read:()=>chat},...extra});
	return {engine,events,chat,done,change:s=>step=s};
}

test("scrollback seeds the watcher and cannot tick two successive steps",async()=>{
	vi.useFakeTimers();
	const step={key:"a",text:"Take the key.",actionType:"item"};
	const f=engineFixture(step);
	try {
		f.chat.push({text:"[11:00] You take the key."});
		f.engine.start();await vi.advanceTimersByTimeAsync(1500);
		expect(f.done).not.toHaveBeenCalled();
		f.chat.push({text:"[11:01] You take the key."});
		await vi.advanceTimersByTimeAsync(1500);
		expect(f.done).toHaveBeenCalledTimes(1);
		f.change({...step,key:"b"});
		await vi.advanceTimersByTimeAsync(3000);
		expect(f.done).toHaveBeenCalledTimes(1);
		expect(f.events.at(-1)).toMatchObject({running:true,auto:true,state:"watching",matchedOptionIdx:-1,chainIndex:-1,chatFound:true,dialogFound:false});
	} finally {f.engine.stop();vi.useRealTimers();}
});

test("gather watcher requires absence then presence on the same single-item step",async()=>{
	vi.useFakeTimers();
	const itemPresence=vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockResolvedValueOnce(true).mockResolvedValueOnce(null).mockResolvedValue(true);
	const setItemChecked=vi.fn(), step={key:"a",text:"Take the key.",actionType:"item",links:[{page:"Key",label:"key"}]};
	const f=engineFixture(step,{gatherWatch:true,itemPresence,setItemChecked});
	try {
		f.engine.start();await vi.advanceTimersByTimeAsync(8100);
		expect(itemPresence).toHaveBeenCalledTimes(2);
		expect(f.done).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(12000);
		expect(setItemChecked).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(4000);
		expect(setItemChecked).toHaveBeenCalledWith("Key",true);
		expect(f.done).toHaveBeenCalledWith(step,true);
		f.change({key:"b",text:"Talk to Bob.",chat:"Any"});
		await vi.advanceTimersByTimeAsync(4000);
		expect(itemPresence).toHaveBeenCalledTimes(6);
	} finally {f.engine.stop();vi.useRealTimers();}
});

test("a matching item used on the wrong object or given to another NPC stays pending",()=>{
	expect(assist.chatMatchesStepTrigger({text:"Use the key on the chest."},"You use the key on the door.")).toBeNull();
	expect(assist.chatMatchesStepTrigger({text:"Give the ring to Bob."},"You give the ring to Tom.")).toBeNull();
});

test("preview card draws active and previous picks, visible sub-steps and next action",async()=>{
	const {renderOverlayCard}=await import("../src/alt1/overlay.js");
	const labels=[];
	const ctx={font:"",measureText:t=>({width:t.length*6}),beginPath(){},moveTo(){},arcTo(){},closePath(){},fill(){},stroke(){},scale(){},fillRect(){},
		fillText(t){labels.push([t,this.fillStyle]);},getImageData:(_x,_y,width,height)=>({width,height})};
	const canvas={getContext:()=>ctx};
	const card=renderOverlayCard({text:"Talk to Bob.",actionLabel:"TALK",actionType:"talk",sub:[{text:"Find Bob."},{text:"Ask about a key."}],
		chatSteps:[{raw:"1 Hi",num:1,text:"Hi"},{raw:"3 Ask",num:3,text:"Ask"}]},
		{shortHeadline:"Enter the mine."},14,28,{canvas,questName:"A quest",telemetry:{running:true,chainIndex:1,matchedOptionIdx:1},subDone:k=>k===0});
	expect(card.width).toBe(450);
	expect(labels).toEqual(expect.arrayContaining([["A quest","#f5b841"],["MATCHED [2]","#38bdf8"],["✓ [1] Hi","#94a3b8"],
		["▶ [2] Ask","#38bdf8"],["[✓] Find Bob.","#94a3b8"],["▶ Ask about a key.","#f5b841"],["NEXT ▶ Enter the mine.","#94a3b8"]]));
});

test("backpack presence uses the configured image proxy and narrows the scan when bounds exist",async()=>{
	const {createBackpackScanner}=await import("../src/alt1/backpack.js");
	const findSubimage=vi.fn().mockReturnValue([{x:140,y:200}]);
	let bounds=null;
	const capture={width:800,height:600,findSubimage};
	const fetchIcon=vi.fn(async()=>({width:32,height:32,data:new Uint8ClampedArray(32*32*4).fill(255)}));
	const scanner=createBackpackScanner({alt1:{permissionPixel:true},itemIconUrl:n=>"/cached/"+n,
		getBackpackBounds:()=>bounds,A1lib:{captureHoldFullRs:()=>capture,ImageDetect:{imageDataFromUrl:fetchIcon}}});
	expect(await scanner.itemPresence("Bucket")).toBe(true);
	expect(findSubimage).toHaveBeenCalledWith(expect.any(Object));
	bounds={x:100,y:180,width:240,height:360};
	expect(await scanner.itemPresence("Bucket")).toBe(true);
	expect(fetchIcon).toHaveBeenCalledExactlyOnceWith("/cached/Bucket");
	expect(findSubimage).toHaveBeenCalledWith(expect.any(Object),100,180,240,360);
	findSubimage.mockReturnValueOnce([]);
	expect(await scanner.itemPresence("Bucket")).toBe(false);
});



test("keycap carries the one-based number of the option on screen",()=>{
	expect(assist.highlightShapes(40,50,150,20,2).at(-1)).toMatchObject({kind:"keycap",text:"[3]",color:mixColor(56,189,248)});
});

test("emits only fresh chat, including while no guide is open, and evicts the oldest of 512 lines", () => {
  vi.useFakeTimers();
  const onChatLines = vi.fn();
  const f = engineFixture(null, {getGuide: () => null, onChatLines});
  try {
    f.chat.push({text:"scrollback"});
    f.engine.start();
    vi.advanceTimersByTime(1400);
    expect(onChatLines).not.toHaveBeenCalled();
    const batch = Array.from({length:512}, (_,i) => ({text:"line "+i}));
    f.chat.splice(0,1,...batch,batch[511]);
    vi.advanceTimersByTime(1400);
    expect(onChatLines).toHaveBeenCalledExactlyOnceWith(batch);
    f.chat.splice(0,f.chat.length,batch[511],{text:"scrollback"});
    vi.advanceTimersByTime(1400);
    expect(onChatLines.mock.calls[1]).toEqual([[{text:"scrollback"}]]);
  } finally { f.engine.stop(); vi.useRealTimers(); }
});

test("reacquires chat and baselines scrollback when the game relinks", () => {
  vi.useFakeTimers();
  const alt1={permissionPixel:true,permissionOverlay:true,rsLinked:true};
  const box={};
  const find = vi.fn(() => ({mainbox:box,boxes:[box]})), onChatLines=vi.fn();
  const f=engineFixture(null,{alt1,onChatLines,chatReader:{find,read:()=>f.chat}});
  try {
    f.engine.start();
    vi.advanceTimersByTime(1400);
    alt1.rsLinked=false;
    vi.advanceTimersByTime(200);
    expect(f.engine.getTelemetry().chatFound).toBe(false);
    alt1.rsLinked=true;
    f.chat.push({text:"old"});
    vi.advanceTimersByTime(1400);
    expect(find).toHaveBeenCalledTimes(2);
    expect(onChatLines).not.toHaveBeenCalled();
    f.chat.push({text:"new"});
    vi.advanceTimersByTime(1400);
    expect(onChatLines).toHaveBeenCalledExactlyOnceWith([{text:"new"}]);
  } finally { f.engine.stop(); vi.useRealTimers(); }
});

test("ignores a pending gather scan after stop and restart", async () => {
  vi.useFakeTimers();
  let finish;
  const itemPresence=vi.fn().mockResolvedValueOnce(false).mockImplementationOnce(() => new Promise(resolve => {finish=resolve;}));
  const setItemChecked=vi.fn();
  const f=engineFixture({key:"a",text:"Take the key.",actionType:"item",links:[{page:"Key"}]},
    {gatherWatch:true,itemPresence,setItemChecked});
  try {
    f.engine.start();
    await vi.advanceTimersByTimeAsync(8100);
    f.engine.stop();
    f.engine.start();
    finish(true);
    await Promise.resolve();
    expect(setItemChecked).not.toHaveBeenCalled();
    expect(f.done).not.toHaveBeenCalled();
  } finally { f.engine.stop(); vi.useRealTimers(); }
});

test("an empty read leaves scrollback unarmed; only the open quest can complete", () => {
  vi.useFakeTimers();
  const markQuestComplete = vi.fn(), onChatLines = vi.fn();
  const guide = {name:"Cook's Assistant", title:"Cook's Assistant/Quick guide"};
  const f = engineFixture(null, {getGuide:()=>guide, markQuestComplete, onChatLines});
  const read = (...lines) => { f.chat.splice(0, f.chat.length, ...lines); vi.advanceTimersByTime(1400); };
  try {
    f.engine.start();
    read();
    read("Congratulations! You have completed Cook's Assistant.");
    expect(onChatLines).not.toHaveBeenCalled();
    const unrelated = ["Quest complete!", "Quest complete! lol", "Quest completed: Wanted!",
      "Congratulations! You have completed Wanted!", "Congratulations! You have completed the Daily Challenge.",
      "Player: Congratulations! You have completed Cook's Assistant."];
    read(...unrelated);
    expect(onChatLines).toHaveBeenCalledExactlyOnceWith(unrelated);
    expect(markQuestComplete).not.toHaveBeenCalled();
    read("[11:00] You have completed COOKS ASSISTANT!");
    read("Quest completed: Cook's Assistant");
    read("Congratulations! You have completed the quest!");
    expect(markQuestComplete).toHaveBeenCalledTimes(3);
  } finally { f.engine.stop(); vi.useRealTimers(); }
});

test("an identical untimestamped message can confirm another step", () => {
  vi.useFakeTimers();
  const step = {key:"first",text:"Steal a cowbell."}, onChatLines = vi.fn();
  const f = engineFixture(step, {onChatLines});
  try {
    f.chat.push("scrollback");
    f.engine.start(); vi.advanceTimersByTime(1400);
    f.chat.splice(0,1,"You steal a cowbell."); vi.advanceTimersByTime(2800);
    expect(f.done).toHaveBeenCalledTimes(1);
    f.change({...step,key:"second"}); vi.advanceTimersByTime(1400);
    expect(f.done).toHaveBeenCalledTimes(2);
    expect(onChatLines).toHaveBeenCalledTimes(2);
  } finally { f.engine.stop(); vi.useRealTimers(); }
});

test.each([
  ["Open the door. Pull the lever.", "You open the door."],
  ["Steal a cowbell from a cow, a rope from the shed, a bucket from the shelf.", "You steal a cowbell."],
  ["Kill the guard, loot the key.", "You kill the guard."],
  ["Light the candle; enter the cave.", "You light the candle."],
])("a single chat action cannot finish %s", (text, line) => {
  expect(assist.chatMatchesStepTrigger({text}, line)).toBeNull();
  expect(Object.values(assist.stepTriggers({text})).flat()).toEqual([]);
});

test("six consecutive unreadable captures force chat reacquisition and a new baseline", () => {
  vi.useFakeTimers();
  const find = vi.fn(() => ({boxes:[{}]})), onChatLines = vi.fn();
  let batch = ["baseline"];
  const f = engineFixture(null, {onChatLines, chatReader:{find, read:()=>batch}});
  try {
    f.engine.start(); vi.advanceTimersByTime(1400);
    batch=null; vi.advanceTimersByTime(5*1400);
    batch=[]; vi.advanceTimersByTime(1400);
    batch=null; vi.advanceTimersByTime(6*1400);
    expect(find).toHaveBeenCalledTimes(1);
    expect(f.engine.getTelemetry().chatFound).toBe(false);
    batch=["reopened scrollback"]; vi.advanceTimersByTime(1400);
    expect(find).toHaveBeenCalledTimes(2);
    expect(onChatLines).not.toHaveBeenCalled();
    batch=["fresh"]; vi.advanceTimersByTime(1400);
    expect(onChatLines).toHaveBeenCalledExactlyOnceWith(["fresh"]);
  } finally { f.engine.stop(); vi.useRealTimers(); }
});

test.each([
  ["1 Yes", "Yes", "step ticked automatically"],
  ["1 Yes / 1 Later", "Yes", "paused mid-chain"],
  ["1 Yes / 2 No", "Yes", "1/2"],
  ["1 Yes", "Different", "never appeared"],
])("samples brief options for %s and preserves the resulting status (%s)", (chat, option, status) => {
  vi.useFakeTimers();
  let tick=0;
  const dialogReader={
    find(){ return ++tick <= (option === "Different" ? 6 : 5) ? {} : null; },
    read(){ return tick === 4 ? {opts:[{text:option}]} : {text:"response"}; },
  };
  const f=engineFixture({key:"talk", text:"Talk to Bob.", chat}, {dialogReader});
  try {
    f.engine.start(); vi.advanceTimersByTime((15-1)*200);
    expect(f.engine.getTelemetry().statusText).toContain(status);
    expect(f.done).toHaveBeenCalledTimes(status === "step ticked automatically" ? 1 : 0);
  } finally { f.engine.stop(); vi.useRealTimers(); }
});

test.each([["150K",150000],["2M",2000000],["1.5k",1500],["2,125",2125]])("reads stack count %s", async (text,count) => {
  const {readStackNumber}=await import("../src/alt1/backpack.js");
  vi.stubGlobal("Alt1Fonts",{pixel_8px_digits:{}});
  vi.stubGlobal("OCR",{findChar:()=>({x:0,y:0}),readLine:()=>({text})});
  try { expect(readStackNumber({toData:()=>({width:84,height:30})},{x:42,y:55})).toBe(count); }
  finally { vi.unstubAllGlobals(); }
});

test.each([[{mainbox:{},boxes:[]},1],[{boxes:[{},{}]},2],[[{}],1],[{},0]])("diagnoses chat finder result %o", async (boxes,count) => {
  const {diagReaderLines}=await import("../src/alt1/diagnostics.js");
  vi.stubGlobal("alt1",{permissionPixel:true});
  vi.stubGlobal("A1lib",{captureHoldFullRs:()=>({width:80,height:60})});
  vi.stubGlobal("Chatbox",{default:class {find(){return boxes;}}});
  try { expect(diagReaderLines()).toContain("Chatbox: "+(count ? count+" found" : "not found")); }
  finally { vi.unstubAllGlobals(); }
});

test("overlay preserves prior picks between screens and positions flashes outside the card", async () => {
  const {createOverlayController}=await import("../src/alt1/overlay.js");
  const labels=[], flash=vi.fn(), prefs={};
  const ctx={measureText:t=>({width:t.length*6}),beginPath(){},moveTo(){},arcTo(){},closePath(){},fill(){},
    stroke(){},scale(){},fillRect(){},fillText(t){labels.push(t);},getImageData:(_x,_y,width,height)=>({width,height})};
  const steps=["a","b"].map(key=>({key,text:"Talk",chat:"Hi / Ask"}));
  let step=steps[0];
  const tel={running:true,chainIndex:1,matchedOptionIdx:0,conversationActive:true};
  const overlay=createOverlayController({guide:{sections:[{steps}]},currentStep:()=>step,getTelemetry:()=>tel,
    prefs,canvas:{getContext:()=>ctx},A1lib:{encodeImageString:()=>""},alt1:{permissionOverlay:true,rsWidth:800,
      rsHeight:600,overLayTextEx:flash,overLaySetGroup(){},overLayClearGroup(){},overLayRefreshGroup(){},overLayImage(){}}});
  const card=overlay.paint();
  tel.chainIndex=-1; tel.matchedOptionIdx=-1; labels.length=0; overlay.paint();
  expect(labels).toContain("✓ Hi");
  step=steps[1]; labels.length=0; overlay.paint();
  expect(labels).not.toContain("✓ Hi");
  overlay.flash("tick"); expect(flash.mock.lastCall[4]).toBeGreaterThan(card.height+18);
  prefs.overlayPos="bc"; overlay.flash("tick"); expect(flash.mock.lastCall[4]).toBe(70);
});
