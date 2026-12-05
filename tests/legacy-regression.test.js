import { it, expect, vi } from 'vitest';
import '../test-tasks-fixture.js';
import { createGuideView } from '../src/ui/guideView.js';
import { createSettingsModal } from '../src/ui/settingsModal.js';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { normName, floorPrefForLocale, floorText, parseTimelineOrder, parseQuickGuide, parseFullGuideImages, bestStepForCaption, parsePathwayGuide, guideDisplayName, parseQuestDetails } from "../src/parser/wikitext.js";
import { parseRecipe, parseShopRows, questLockNote, locationLockNote } from "../src/parser/items.js";
import { TASK_AREAS, taskTitle, parseTaskTitle, parseTaskSet, tierCounts, tierGuide, stepKey, subCascadeAllowed, canDoNow, reqState, reqLabel, parseRmPayload, parseRmLevels } from "../src/parser/tasks.js";
import { autoTickBlockedBySubs, stepGetNames, chatGotItem, npcNamesForText, dialogTitleConflicts, assistTargets, countMatchedCandidates, requiredConversations, matchOptions, lastMatchableCand, matchedCandIndex, scaleHintText, allOptionsMatched, measureOptionButton, highlightShapes, createConversationTracker, createOptionTracker } from "../src/alt1/assist.js";
import { currentItemNames } from "../src/alt1/backpack.js";
import { renderOverlayCard, overlaySubRows } from "../src/alt1/overlay.js";
import { createStore, encodeProgress, decodeProgress, mergeProgress, describeProgressKeys } from "../src/storage.js";
import { wikiStatusMessage } from "../src/api.js";
import { mixColor } from "../src/palette.js";

function check(label, condition) {
  expect.soft(condition, label).toBeTruthy();
}

function names(options) {
  return options.map(option => option.text).join(',');
}

it("matches dialogue options with OCR noise", () => {
  var m = matchOptions;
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
});

it("tracks consecutive conversations and interrupted chains", () => {
  // Conversation tracker (evidence-based auto-tick).
  var co = createConversationTracker().convoObserve;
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
  var rc = requiredConversations;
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
  var cmc = countMatchedCandidates("1 Convince / 2 Persuade. / 3 Threaten.", ssOpts);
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
  var lmc = lastMatchableCand;
  var mci = matchedCandIndex;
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

it("parses RuneMetrics status and eligibility", () => {
  // Quest-name normalisation (RuneMetrics <-> wiki title matching).
  var nn = normName;
  check("norm: miniquest suffix", nn("Doric's Task I (miniquest)") === nn("Doric's Task I"));
  check("norm: punctuation", nn("Another Slice of H.A.M.") === nn("Another Slice of HAM"));
  check("norm: ampersand", nn("Heroes & Villains") === nn("Heroes and Villains"));
  check("norm: case/spaces", nn("The  Blood Pact") === nn("the blood pact"));
  check("norm: distinct quests stay distinct", nn("A Fairy Tale I - Growing Pains") !== nn("A Fairy Tale II - Cure a Queen"));
  check("norm: (quest) disambiguator stripped", nn("Tears of Guthix (quest)") === nn("Tears of Guthix"));
  check("norm: (miniquest) disambiguator stripped", nn("Enter the Abyss (miniquest)") === nn("Enter the Abyss"));

  // RuneMetrics payload parsing (fetch and manual import share this).
  var rm = parseRmPayload;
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
  var cdn = canDoNow;
  check("eligible: startable quest passes", cdn("NOT_STARTED", true) === true);
  check("eligible: in-progress quest passes", cdn("STARTED", true) === true);
  check("eligible: completed quest is excluded", cdn("COMPLETED", true) === false);
  check("eligible: requirements not met is excluded", cdn("NOT_STARTED", false) === false);
  check("eligible: unknown eligibility is excluded", cdn("NOT_STARTED", undefined) === false);
});

it("resolves configured and locale floor numbering", () => {
  // Floor numbering: the wiki's {{FloorNumber|n}} parameter is the US
  // convention; UK counts the ground floor separately.
  var fl = floorText;
  check("floors: uk ground", fl(1, "uk") === "ground floor");
  check("floors: uk 1st", fl(2, "uk") === "1st floor");
  check("floors: uk 2nd", fl(3, "uk") === "2nd floor");
  check("floors: us keeps number", fl(2, "us") === "2nd floor" && fl(1, "us") === "1st floor");
  check("floors: basement", fl(0, "uk") === "basement" && fl(0, "us") === "basement");
  check("floors: non-numeric passthrough", fl("?", "uk") === "floor ?");
  var flp = floorPrefForLocale;
  check("floors: en-US locale defaults US", flp("en-US") === "us" && flp("en-ca") === "us");
  check("floors: other locales default UK", flp("en-GB") === "uk" && flp("nl-NL") === "uk" && flp("") === "uk");
  var gFloor = parseQuickGuide("==S==\n{{Checklist|\n* Go to the {{FloorNumber|2}} and look around.\n}}\n", { floorMode: "uk" });
  check("floors: guide renders uk when configured", gFloor.sections[0].steps[0].text === "Go to the 1st floor and look around.");
  var gFloor2 = parseQuickGuide("==S==\n{{Checklist|\n* Go to the {{FloorNumber|2}} and look around.\n}}\n", { floorMode: "us" });
  check("floors: guide renders us when configured", gFloor2.sections[0].steps[0].text === "Go to the 2nd floor and look around.");
});

it("tracks repeated options and speaker identity", () => {
  // Bare-number chains ("1 / 1 / 1 / 4") are successive screens of one
  // conversation: with a screen index, only that screen's number is
  // highlighted; and they never raise the conversations-required count.
  var chainOpts = [{ text: "Alpha" }, { text: "Beta" }, { text: "Gamma" }, { text: "Delta" }];
  var mo = matchOptions;
  check("number chain: screen 0 -> option 1", mo("1 / 1 / 1 / 4", chainOpts, 0).length === 1 && mo("1 / 1 / 1 / 4", chainOpts, 0)[0] === chainOpts[0]);
  check("number chain: screen 2 -> option 1", mo("1 / 1 / 1 / 4", chainOpts, 2)[0] === chainOpts[0]);
  check("number chain: screen 3 -> option 4", mo("1 / 1 / 1 / 4", chainOpts, 3)[0] === chainOpts[3]);
  check("number chain: extra screens clamp to last", mo("1 / 1 / 1 / 4", chainOpts, 9)[0] === chainOpts[3]);
  check("number chain: out-of-range number -> no boxes", mo("1 / 6", [{ text: "A" }, { text: "B" }], 1).length === 0);
  check("number chain: sequential chain shows only the next pick", mo("1 / 1 / 1 / 4", chainOpts).length === 1);
  check("number chain: text candidates unaffected by index",
    mo("1 Convince them. / 2 Persuade. / 3 Threaten.", [{ text: "Convince them." }, { text: "Persuade." }, { text: "Threaten." }], 0).length === 3);
  check("number chain: never counts toward required conversations",
    countMatchedCandidates("1 / 1 / 1 / 4", chainOpts) === 0);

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
  const { optionScreenState: oss, recordOptionMatch: rom, resetOptionScreens, optionScreenNoOptions } = createOptionTracker();

  resetOptionScreens();
  var vs0 = oss("birthright", veldabanMenu, "parent");
  rom("parent", matchedCandIndex(veldabanChat, veldabanMenu, vs0.index, vs0.candidateStart));
  var veldabanSecond = [{ text: "So you're king - what now?" }, { text: "Leave." }];
  var vs1 = oss("birthright", veldabanSecond, "parent");
  rom("parent", matchedCandIndex(veldabanChat, veldabanSecond, vs1.index, vs1.candidateStart));
  var vs2 = oss("birthright", veldabanMenu, "parent");
  check("birthright: returned menu continues to the third candidate",
    vs2.candidateStart === 2 && mo(veldabanChat, veldabanMenu, vs2.index, vs2.candidateStart).length === 1 &&
    mo(veldabanChat, veldabanMenu, vs2.index, vs2.candidateStart)[0] === veldabanMenu[2]);
  check("birthright: returned menu records the later candidate",
    matchedCandIndex(veldabanChat, veldabanMenu, vs2.index, vs2.candidateStart) === 2);

  // Hunt for Red Raktuber returns to the exact same dance-answer menu
  // after each reply. The intervening response screen must move to the
  // next wiki candidate instead of restarting at Chicklings.
  var raktuberChat = "4 Chicklings / 5 Squirrels / 1 Blue / 3 Bears / 4 Kiss / 2 Sharks / 1 Yes, that sounds great!";
  var raktuberMenu = [
    { text: "Blue" }, { text: "Sharks" }, { text: "Bears" },
    { text: "Chicklings" }, { text: "Squirrels" }
  ];
  resetOptionScreens();
  var rs0 = oss("raktuber", raktuberMenu, "parent");
  rom("parent", matchedCandIndex(raktuberChat, raktuberMenu, rs0.index, rs0.candidateStart));
  optionScreenNoOptions();
  optionScreenNoOptions();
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
  var npcNames = npcNamesForText("Talk to the Sailor on the middle dock.");
  check("merchant trial: reads NPC name from guide step", npcNames.length === 1 && npcNames[0] === "Sailor");
  check("merchant trial: rejects wrong recognised NPC", dialogTitleConflicts({ npcNames: npcNames }, "olaf the bard"));
  check("merchant trial: accepts the expected NPC", !dialogTitleConflicts({ npcNames: npcNames }, "sailor"));
  check("merchant trial: generic option title does not block", !dialogTitleConflicts({ npcNames: npcNames }, "choose an option"));
});

it("preserves progress across export, import and merge", () => {
  // Progress export/import (cross-browser sync): round-trips, unions on
  // merge, never un-ticks, rejects junk.
  var enc = encodeProgress, dec = decodeProgress, mrg = mergeProgress;
  var prog = { "Cook's Assistant/Quick guide": { done: { "0:0": true }, items: { "pot of flour": true } } };
  var code = enc(prog);
  check("progress: code has prefix", code.indexOf("RS3QH1:") === 0);
  check("progress: round-trips", JSON.stringify(dec(code)) === JSON.stringify(prog));
  check("progress: rejects non-code", dec("hello world") === null && dec("") === null && dec(null) === null);
  check("progress: rejects corrupt base64", dec("RS3QH1:@@notbase64@@") === null);
  // Merge unions and reports changed quests.
  var target = { "A/Quick guide": { done: { "0:0": true }, items: {} } };
  var incoming = {
    "A/Quick guide": { done: { "1:0": true }, items: { rope: true } },
    "B/Quick guide": { done: { "0:0": true }, items: {} }
  };
  var n = mrg(target, incoming);
  check("progress: merge reports changed quests", n === 2);
  check("progress: merge unions done", target["A/Quick guide"].done["0:0"] && target["A/Quick guide"].done["1:0"]);
  check("progress: merge adds items and new quests", target["A/Quick guide"].items.rope && !!target["B/Quick guide"]);
  // Merge never un-ticks (importing an empty quest changes nothing).
  var before = JSON.stringify(target);
  var n2 = mrg(target, { "A/Quick guide": { done: {}, items: {} } });
  check("progress: merge never un-ticks", n2 === 0 && JSON.stringify(target) === before);
  // Full real round-trip through encode->decode->merge.
  var t2 = {};
  mrg(t2, dec(enc(prog)));
  check("progress: encode->decode->merge restores", t2["Cook's Assistant/Quick guide"].done["0:0"] === true);
});

it("uses substep evidence and item acquisition", () => {
  // Dialogue targets: sub-steps outrank the parent, so a conversation
  // matching a sub ticks the sub — the parent (often ending in "Any")
  // can no longer claim every conversation and sweep subs done.
  var tgtStep = {
    text: "Talk to Gertrude.", chat: "3 Talk about the quest. / Any",
    subs: [{ text: "Hellcat variant", chat: "4 Talk about the quest." }, { text: "no chat sub" }]
  };
  var tgts = assistTargets(tgtStep, function () { return false; });
  check("targets: sub before parent", tgts.length === 2 && tgts[0].subIndex === 0 && tgts[1].subIndex === null);
  check("targets: done subs excluded",
    assistTargets(tgtStep, function () { return true; })[0].subIndex === null);
  check("targets: chatless subs never targeted",
    tgts.every(function (t) { return t.label !== "no chat sub"; }));

  // Auto-tick blocks only on unticked sub-steps that have their own
  // dialogue; a chatless informational note never blocks completion
  // (Rune Mysteries rune-guardian step).
  var atb = autoTickBlockedBySubs;
  var noneDone = function () { return false; };
  check("autotick: chat sub blocks", atb({ subs: [{ text: "x", chat: "4 Yes." }] }, noneDone) === true);
  check("autotick: chatless note does not block",
    atb({ subs: [{ text: "The options you pick only dictate the title." }] }, noneDone) === false);
  check("autotick: mixed, chat sub ticked -> not blocked",
    atb({ subs: [{ text: "x", chat: "4 Yes." }, { text: "note" }] }, function (k) { return k === 0; }) === false);
  check("autotick: no subs -> not blocked", atb({ text: "plain" }, noneDone) === false);

  // Steps with no dialogue tick when chat says you got the item
  // (GitHub #3: Cold War's cowbell step never moved on).
  var cgi = chatGotItem;
  var cowStep = { text: "Go to the west section of the Lumbridge cow field by the gate and steal a cowbell " +
    "from a dairy cow by using the steal-cowbell option for later on in the quest." };
  check("got item: what the step says to get", stepGetNames(cowStep).join("|") === "cowbell");
  check("got item: game message ticks it", cgi(cowStep, "[19:54:59] You steal a cowbell.") === "cowbell");
  check("got item: other wordings too", cgi(cowStep, "You manage to steal a cowbell from the dairy cow.") === "cowbell");
  check("got item: not someone else's message", cgi(cowStep, "Larry: You'll need a cowbell.") === null);
  check("got item: not 'you need'", cgi(cowStep, "You need a cowbell to do that.") === null);
  check("got item: not a different item", cgi(cowStep, "You steal a bucket of milk.") === null);
  check("got item: pick up the key", cgi({ text: "Pick up the key from the table." }, "You pick up a key.") === "key");
  check("got item: not 'get to the top'", stepGetNames({ text: "Get to the top of the tower." }).length === 0);

  // "Every option matched" (the Any fallback) draws no boxes — words in
  // the status line instead of a wall of green (Reddit report).
  var aom = allOptionsMatched;
  var fourOpts = [{ text: "a" }, { text: "b" }, { text: "c" }, { text: "d" }];
  check("any-fallback: all matched -> no boxes", aom(fourOpts.slice(), fourOpts) === true);
  check("any-fallback: partial match -> boxes stay", aom(fourOpts.slice(0, 1), fourOpts) === false);
  check("any-fallback: single-option screens still box", aom([{ text: "only" }], [{ text: "only" }]) === false);
  check("any-fallback: matcher still returns all for evidence",
    matchOptions("1 No such text here / Any", fourOpts, 0).length === 4);
});

it("selects only valid candidates across quest-specific screens", () => {
  // Icthlarin's Little Helper sphinx: "1 I need help. / 1 Okay, that
  // sounds fair. / 2 9. / 1 Totally positive." The numeric riddle-answer
  // candidate "2 9." must NOT position-fallback onto option 2 on the
  // final screen ("I don't know...") — only "Totally positive" is boxed.
  var sphinxChat = "1 I need help. / 1 Okay, that sounds fair. / 2 9. / 1 Totally positive.";
  var sphinxFinal = [{ text: "Totally positive." }, { text: "I don't know, I don't want to risk my cat." }];
  var sf = matchOptions(sphinxChat, sphinxFinal, 3);
  check("sphinx: only Totally positive boxed on final screen", sf.length === 1 && sf[0] === sphinxFinal[0]);
  // On the riddle screen the numeric answer 9 still gets boxed (exact,
  // at its stated position 2).
  var sphinxRiddle = [{ text: "8." }, { text: "9." }, { text: "10." }];
  var sr = matchOptions(sphinxChat, sphinxRiddle, 2);
  check("sphinx: numeric answer 9 boxed on riddle screen", sr.length === 1 && sr[0] === sphinxRiddle[1]);
  // A wrong-position numeric answer stays silent WITHIN its chain (9
  // sitting at slot 1, not the stated 2) — the chain still enforces the
  // number so a stray "9" on another screen isn't boxed.
  check("sphinx: numeric answer at wrong position stays silent in a chain",
    matchOptions(sphinxChat, [{ text: "9." }, { text: "8." }], 2).length === 0);

  // Sequential chain, two candidates on ONE screen: only the earliest
  // (next-to-pick) is highlighted (Rune Mysteries Ariane: pick "We
  // should keep our minds on the job" now, "Yes, it's inspiring" later).
  var arOpts = [{ text: "Yes, it's inspiring." }, { text: "We should keep our minds on the job." }, { text: "Is there anything valuable we can loot?" }];
  var arChat = "2 We should keep our minds on the job. / 1 Yes, it's inspiring. / 2 Okay, what should we do now?";
  var ar = matchOptions(arChat, arOpts, 0);
  check("chain: only the next-to-pick option boxed", ar.length === 1 && ar[0] === arOpts[1]);
  // The later screen (after picking) shows "Yes, it's inspiring" -> it
  // becomes the earliest match and is highlighted then.
  var arOpts2 = [{ text: "Yes, it's inspiring." }, { text: "Something else." }];
  check("chain: later screen highlights the next candidate",
    matchOptions(arChat, arOpts2, 1)[0] === arOpts2[0]);
  // Enumerated 1..N (Soul Searching) still highlights every option.
  check("chain: enumerated step still shows all",
    matchOptions("1 Convince / 2 Persuade. / 3 Threaten.", [{ text: "Convince" }, { text: "Persuade." }, { text: "Threaten." }], 0).length === 3);

  // The Death of Chivalry (Dawn): a "select an option" menu you ask
  // several things on before it returns. Successive candidates land on
  // strictly-later options, so the whole run is boxed (an identical
  // returning menu can't be tracked per-pick). The later "Let's take her
  // with us" pick is a different screen and shows on its own.
  var dawnChat = "1 Where are we? / 2 Who's Saint Elspeth? / 3 How did the Kinshra capture you? / 4 Continue. / 1 Let's take her with us.";
  var dawnMenu = [{ text: "Where are we?" }, { text: "Who's Saint Elspeth?" }, { text: "How did the Kinshra capture you?" }, { text: "Continue." }, { text: "I'll be back soon." }];
  var dawn = matchOptions(dawnChat, dawnMenu, 0, 0);
  check("dawn: multi-ask menu boxes the whole increasing run",
    dawn.length === 4 && dawn[0] === dawnMenu[0] && dawn[3] === dawnMenu[3]);
  check("dawn: run stops before an off-menu candidate", dawn.indexOf(dawnMenu[4]) === -1);
  var takeMenu = [{ text: "Let's take her with us." }, { text: "Leave her." }];
  check("dawn: later screen boxes its own single pick",
    matchOptions(dawnChat, takeMenu, 0, 0).length === 1 &&
    matchOptions(dawnChat, takeMenu, 0, 0)[0] === takeMenu[0]);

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
  var sed = matchOptions(sedChat, sedridorOpts, 1);
  check("chain: only the current screen's option boxed", sed.length === 1 && sed[0] === sedridorOpts[2]);
  // Within a chain the number still gates: "4 Goodbye." must not grab
  // Goodbye sitting at slot 5, but "5 Goodbye." (matching position) does.
  check("chain: number-position agreement required",
    matchOptions("1 Nope, not here. / 4 Goodbye.", sedridorOpts, 0).length === 0 &&
    matchOptions("1 Nope, not here. / 5 Goodbye.", sedridorOpts, 0)[0] === sedridorOpts[4]);

  // Single-pick confirm steps (Duck Quest "1 Yes.") have no chain to
  // disambiguate, so they trust the text even when the on-screen number
  // differs from the guide's — Yes/No get boxed whichever slot they sit in.
  check("duck: single-pick 'Yes' boxes regardless of slot",
    matchOptions("1 Yes.", [{ text: "No." }, { text: "Yes." }], 0)[0].text === "Yes.");
  check("duck: single-pick 'No' boxes regardless of slot",
    matchOptions("1 No.", [{ text: "Yes." }, { text: "No." }], 0)[0].text === "No.");
  check("duck: single-pick still silent when its text isn't present",
    matchOptions("1 Yes.", [{ text: "Maybe." }, { text: "Later." }], 0).length === 0);

  // Shield of Arrav: a single-pick step ("1 Do you know where…") whose
  // NPC returns to the same menu must NOT be re-highlighted after the
  // pick — once the pointer has advanced past it, stay silent so the step
  // can move on.
  var arravChat = "1 Do you know where I can find the Phoenix Gang?";
  var arravMenu = [{ text: "Do you know where I can find the Phoenix Gang?" }, { text: "Goodbye." }];
  check("shield: single-pick highlights before the pick", matchOptions(arravChat, arravMenu, 0, 0)[0] === arravMenu[0]);
  check("shield: returning menu after the pick stays silent", matchOptions(arravChat, arravMenu, 1, 1).length === 0);
  check("shield: matchedCandIndex stops after the pick too", matchedCandIndex(arravChat, arravMenu, 1, 1) === -1);
  check("chain: stopwords don't fuzzy-claim similar options",
    matchOptions("Ariane says the tower is in danger.", sedridorOpts, 0).length === 0);
  check("chain: remnants don't inflate required conversations",
    countMatchedCandidates(sedChat, sedridorOpts) === 1);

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
  var gm = matchOptions("3 Can you help me? / 3 Here, you can have this armour. / 1 Patrolling guards", goblinOpts, 0);
  check("best match: exactly one box on the goblin screen", gm.length === 1);
  check("best match: it is \"Can you help me?\"", gm[0] === goblinOpts[2]);
  check("best match: exact text beats token overlap",
    matchOptions("2 Can you go away?", goblinOpts, 0)[0] === goblinOpts[1]);
});

it("extracts imagemaps, galleries and inline icons", () => {
  // <imagemap> nav maps (The Fremennik Trials): keep the map image,
  // drop the coordinate rects — no filename/number leak into text.
  var gMap = parseQuickGuide(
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
  var gGal = parseQuickGuide(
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
  var gIcon = parseQuickGuide(
    "==S==\n{{Checklist|\n* Head west until you find a {{Iconlink|Transportation map|txt=transportation map icon}} ({{Map|x:103,y:93|mapID=26|type=maplink}}).\n}}\n");
  var iconStep = gIcon.sections[0].steps[0];
  check("iconlink+map: reads cleanly, no empty parens",
    /find a transportation map icon\.$/.test(iconStep.text) && iconStep.text.indexOf("()") === -1);
  check("iconlink+map: x:/y: coords captured",
    iconStep.maps.length === 1 && iconStep.maps[0].x === 103 && iconStep.maps[0].y === 93);

});

it("expands nested templates, tables and tabber paths", () => {
  // Enakhra's Lament: {{Skillreq|Mining|35}} keeps its level in the
  // recommended list ("... (to mine sandstone)").
  var qdSkill = parseQuestDetails(
    "{{Quest details\n|items=\n|recommended=* {{Skillreq|Mining|35}} (to mine [[sandstone]])\n}}");
  check("skillreq: level kept in recommended",
    qdSkill.recommended.length === 1 && /Level 35 Mining/.test(qdSkill.recommended[0].text) && /sandstone/.test(qdSkill.recommended[0].text));

  // Enlightened Journey: {{Achievement|Engage}} shows its name instead of
  // a bare "Medium -".
  var gAch = parseQuickGuide(
    "==Achievements==\n* '''[[Varrock achievements]]'''\n** ''Medium'' - {{Achievement|Engage}}\n");
  check("achievement: name rendered", gAch.sections[0].steps[0].sub.some(function (s) { return /Engage/.test(s.text); }));

  // Enlightened Journey scene table: cell attributes (align/width) and the
  // File icons don't leak; the button counts survive.
  var gScene = parseQuickGuide(
    "==First scene==\n{| class=\"lighttable\" width=\"250\"\n| align=\"center\" width=\"100\" | [[File:icon.png|x26px|link=]]\n| '''1''' Sandbags\n|-\n| align=\"center\" | [[File:relax.png|x18px|link=]]\n| '''9''' Relax\n|}\n");
  var sceneSubs = (gScene.sections[0].steps[0].sub || []).map(function (s) { return s.text; });
  check("scene table: button counts kept", sceneSubs.indexOf("1 Sandbags") !== -1 && sceneSubs.indexOf("9 Relax") !== -1);
  check("scene table: no attr/File leak", sceneSubs.every(function (t) { return !/align=|width=|File:/.test(t); }));

  // Ritual of the Mahjarrat: a "highly recommended…" tip before the first
  // step becomes that step's note, not an Items-needed entry; the real
  // {{Needed|recommended=…}} item is still listed.
  var gTip = parseQuickGuide(
    "==The mighty jungle==\n{{Needed|recommended=Food and armour}}\n:It is highly recommended to have auto-retaliate off.\n{{Checklist|\n* Talk to Sir Tendeth.\n}}\n");
  var tipSec = gTip.sections[0];
  check("prose tip: not dumped into items-needed", tipSec.needed.every(function (n) { return n.indexOf("auto-retaliate") === -1; }));
  check("prose tip: recommended item still listed", tipSec.needed.some(function (n) { return /Food and armour/.test(n); }));
  check("prose tip: attached as the first step's note", /auto-retaliate/.test(tipSec.steps[0].note || ""));

  // Dimension of Disaster: a <tabber> holds alternative gang paths. Each
  // tab becomes its own section; "|-|" and "Label=" don't leak into steps.
  var gTab = parseQuickGuide(
    "==Choose==\n<tabber>\nBlack Arm Gang=\n{{Checklist|\n* Talk to Katrine.\n* Get the documents.\n}}\n|-|\nPhoenix Gang=\n{{Checklist|\n* Talk to Baraek.\n* Get the documents.\n}}\n</tabber>\n==Finishing up==\n{{Checklist|\n* Combine the shield.\n* Talk to Orlando.\n}}\n");
  var tabTitles = gTab.sections.map(function (s) { return s.title; });
  check("tabber: each tab becomes an alternative-path section",
    tabTitles.some(function (t) { return /^Black Arm Gang \(alternative/.test(t); }) &&
    tabTitles.some(function (t) { return /^Phoenix Gang \(alternative/.test(t); }));
  check("tabber: finishing section survives with its steps",
    gTab.sections.some(function (s) { return s.title === "Finishing up" && s.steps.some(function (st) { return /Orlando/.test(st.text); }); }));
  check("tabber: no |-| or Label= leaks into steps",
    gTab.sections.every(function (s) { return s.steps.every(function (st) { return !/\|-\||Gang=/.test(st.text + " " + (st.note || "")); }); }));
});

it("collects scannable items and places NPC maps", () => {
  // Holy Grail: a "None …" needed line and a section-anchor reference link
  // ("[[Entrana#Equipment on Entrana|…]]", a place not an item) must not
  // reach the backpack scanner.
  function scanNames(g) { return currentItemNames(g).map(item => item.name); }
  var gNone = parseQuickGuide(
    "==S==\n{{Needed|None - any [[Entrana#Equipment on Entrana|equipment banned from Entrana]] should be banked.}}\n{{Checklist|\n* Do a thing.\n}}\n");
  check("items: 'None…' + section-anchor link adds no scan items", scanNames(gNone).length === 0);
  var gReal = parseQuickGuide(
    "==S==\n{{Needed|[[Excalibur]], [[Prayer potion#(3)|Prayer potion (3)]]}}\n{{Checklist|\n* Do a thing.\n}}\n");
  var real = scanNames(gReal);
  check("items: real item + potion dose anchor still extracted",
    real.indexOf("Excalibur") !== -1 && real.some(function (n) { return /Prayer potion \(3\)/.test(n); }));

  // Land of the Goblins: {{Fairycode|AJQ}} keeps the fairy-ring code.
  var gFairy = parseQuickGuide(
    "==S==\n{{Checklist|\n* Head south using fairy code {{Fairycode|AJQ}}.\n}}\n");
  check("fairycode: code kept in step text", /using fairy code AJQ\./.test(gFairy.sections[0].steps[0].text));

  // Holy Grail: a {{Map}} at the top of a section (the "map on the right"
  // the step refers to) attaches to that first step as a map chip instead
  // of being dropped, since the overlay has no side panel.
  var gMapLead = parseQuickGuide(
    "==S==\n{{Map|mtype=square|x=2743|y=3236|align=right|caption=The spot}}\n{{Needed|[[Excalibur]]}}\n{{Checklist|\n* Go to Brimhaven and blow the whistle.\n* Next step.\n}}\n");
  var mapStep = gMapLead.sections[0].steps[0];
  check("map: section-lead map attaches to the first step",
    mapStep.maps.length === 1 && mapStep.maps[0].x === 2743 && mapStep.maps[0].y === 3236);

  // The Knight's Sword: the section opens with Thurgo's {{NPC map}}, but
  // its first step is Squire Asrol. The map belongs on the Thurgo step,
  // not the squire's (the chip pointed at Thurgo's hut for step 1).
  var gNpcMap = parseQuickGuide(
    "==Getting started==\n{{NPC map|npcname=Thurgo|npcid=604|x=3001|y=3144|align=right|caption=Thurgo's hut}}\n" +
    "{{Checklist|\n* Talk to [[Squire Asrol]] in Falador.\n* Talk to [[Reldo]].\n* Talk to [[Thurgo]] south of Port Sarim.\n}}\n");
  var npcSteps = gNpcMap.sections[0].steps;
  check("map: NPC map skips steps about other NPCs", npcSteps[0].maps.length === 0 && npcSteps[1].maps.length === 0);
  check("map: NPC map attaches to the step about its NPC",
    npcSteps[2].maps.length === 1 && npcSteps[2].maps[0].x === 3001 && npcSteps[2].maps[0].npc === "Thurgo");
  var gNpcMapMissing = parseQuickGuide(
    "==S==\n{{NPC map|npcname=Nobody|x=3001|y=3144}}\n{{Checklist|\n* First.\n* Second.\n}}\n");
  check("map: NPC map with no matching step falls back to the first step",
    gNpcMapMissing.sections[0].steps[0].maps.length === 1);
});

it("parses the Ironman Pathway", () => {
  // Efficient Ironman Pathway: steps come from static-row-header-step
  // table rows (Activity | Notes | Level); other tables and the
  // Miniguides half are skipped.
  var pw = parsePathwayGuide(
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
});

it("associates full-guide images with the right steps", () => {

  // Full-guide image enrichment: pull captioned step screenshots from a
  // full walkthrough, drop chatheads/portraits, group by section.
  var fg = parseFullGuideImages(
    "==Meeting Saradomin==\n[[File:Sir Owen chathead.png|60px]]\n[[File:Start.png|thumb|Saradomin informs you of your mission.]]\n" +
    "==The crypt==\n[[File:Puzzle icon.png|right]]\n[[File:Tile solution.png|thumb|right|The solution to the puzzle]]\n[[File:Fern.png|Fern using her special attack.]]\n"
  );
  check("fullimg: chathead dropped", !fg.meetingsaradomin || fg.meetingsaradomin.every(function (i) { return i.file.indexOf("chathead") === -1; }));
  check("fullimg: captioned screenshot kept", fg.meetingsaradomin && fg.meetingsaradomin[0].file === "Start.png" && /informs you/.test(fg.meetingsaradomin[0].caption));
  check("fullimg: icon + size-only dropped, real ones kept", fg.thecrypt && fg.thecrypt.length === 2);
  check("fullimg: grouped by normalised heading", !!fg.thecrypt && !!fg.meetingsaradomin);

  // Caption-to-step pinning: only a solid word overlap pins an image to
  // a step; weak matches fall back to section level (-1).
  var bsc = bestStepForCaption;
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
});

it("parses timeline order", () => {

  // Timeline order: tables in document order, first-cell links ranked,
  // header rows and duplicates skipped.
  var tl = parseTimelineOrder(
    '<div><table class="wikitable"><tr><th>Name</th><th>QP</th></tr>' +
    '<tr><td><a href="/w/Cook%27s_Assistant" title="Cook\'s Assistant">Cook\'s Assistant</a></td><td>1</td></tr>' +
    '<tr><td><a href="/w/Demon_Slayer" title="Demon Slayer">Demon Slayer</a></td><td>3</td></tr></table>' +
    '<table class="wikitable"><tr><th>Name</th></tr>' +
    '<tr><td><a href="/w/Ritual_of_the_Mahjarrat" title="Ritual of the Mahjarrat">Ritual of the Mahjarrat</a></td></tr>' +
    '<tr><td><a href="/w/Demon_Slayer" title="Demon Slayer">Demon Slayer</a></td></tr></table></div>'
  );
  check("timeline: ranks across tables in order",
    !!tl && tl[normName("Cook's Assistant")] === 0 && tl[normName("Demon Slayer")] === 1 && tl[normName("Ritual of the Mahjarrat")] === 2);
  check("timeline: duplicate keeps first rank", Object.keys(tl).length === 3);
  check("timeline: no tables -> null", parseTimelineOrder("<p>nothing</p>") === null);
});

it("extracts recipes, shops and quest locks", () => {
  // Item info: recipe and shop-table parsing.
  var rec = parseRecipe(
    "{{Infobox Recipe\n|skill1 = Herblore\n|skill1lvl = 5\n|mat1 = Marrentill potion (unf)\n|mat2 = Unicorn horn dust\n|mat2quantity = 1\n|output1 = Antipoison (3)\n}}"
  );
  check("recipe: materials", !!rec && rec.mats.length === 2 && rec.mats[0] === "1× Marrentill potion (unf)");
  check("recipe: skill+level", rec.skill === "Herblore" && rec.level === "5");
  check("recipe: absent -> null", parseRecipe("nothing here") === null);

  var shops = parseShopRows(
    "<div><table><tr><th>Seller</th><th>Location</th><th>Stock</th><th>Sold at</th><th>Bought at</th><th>Members</th></tr>" +
    "<tr><td><a title=\"Obli's General Store\">Obli</a></td><td>Shilo Village</td><td>10</td><td>45 coins</td><td>20</td><td>Members-only</td></tr>" +
    "<tr><td>Karamja General Store</td><td>Musa Point</td><td>10</td><td>45 coins</td><td>20</td><td>F2P</td></tr></table></div>"
  );
  check("shops: rows parsed", shops.length === 2 && shops[0].text === "Obli — Shilo Village — 45 coins (members)");
  check("shops: shop page captured", shops[0].page === "Obli's General Store" && shops[1].page === null);
  check("shops: f2p has no members suffix", shops[1].text.indexOf("members") === -1);

  var lock = questLockNote(
    "The Spice is Right is a shop in Sophanem. It can only be accessed after starting Icthlarin's Little Helper. It sells spices."
  );
  check("shop lock: quest sentence found", !!lock && lock.indexOf("Icthlarin") !== -1);
  check("shop lock: none for plain shops", questLockNote("A nice shop in Varrock. It sells swords.") === null);
  check("shop lock: build sentence found", /Town Hall/.test(questLockNote("The shop opens once the Town Hall has been built at the camp.") || ""));

  var lln = locationLockNote;
  check("location lock: Anachronia buildable", /constructed/.test(lln("Anachronia") || ""));
  check("location lock: Prifddinas quest", /Plague's End/.test(lln("Prifddinas") || ""));
  check("location lock: Varrock is free", lln("Varrock") === null);

  var shopRows2 = parseShopRows(
    "<div><table><tr><th>Seller</th><th>Location</th><th>Stock</th><th>Sold</th><th>Bought</th><th>Members</th></tr>" +
    "<tr><td><a title=\"Survival Shop\">Assistant</a></td><td>Anachronia</td><td>10</td><td>288 coins</td><td>86</td><td>Members</td></tr></table></div>"
  );
  check("shop rows: location lock attached", /constructed/.test(shopRows2[0].lock || ""));
});

it("windows substeps and preserves chat in overlay rows", () => {
  // Overlay sub-steps keep the next incomplete task visible without
  // trying to fit a long checklist into the game overlay.
  var osr = overlaySubRows;
  var overlayRows = osr([
    { text: "First" }, { text: "Second" }, { text: "Third" },
    { text: "Fourth" }, { text: "Fifth" }
  ], function (k) { return k < 2; }, 3);
  check("overlay subs: keeps context around next incomplete row",
    overlayRows.before === 1 && overlayRows.after === 1 && overlayRows.rows.length === 3 &&
    overlayRows.rows[0].done && overlayRows.rows[1].current && overlayRows.rows[1].text === "Third");
  check("overlay subs: preserves optional chat guidance",
    osr([{ text: "Talk", chat: "1 Hello." }], function () { return false; }, 4).rows[0].chat === "1 Hello.");
});

it("guards cascades and draws outline-only option highlights", () => {
  // Sub-step -> parent cascade: only when the sub-bullets plausibly ARE
  // the step. A lone sub is a side note (item prep), and a parent with
  // its own chat options still has its own conversation to do.
  var casc = subCascadeAllowed;
  check("cascade: single sub never completes parent",
    !casc({ text: "Talk to Mizgog.", chat: "1 Can I help you? / Accept", subs: [{ text: "Make a bowl of hot water." }] }));
  check("cascade: single sub, no parent chat — still no cascade",
    !casc({ text: "Do the thing.", subs: [{ text: "Prepare an item." }] }));
  check("cascade: parent with chat never completes from subs",
    !casc({ text: "Talk to X.", chat: "1 Hi.", subs: [{ text: "a" }, { text: "b" }] }));
  check("cascade: multiple subs, no parent chat — cascade allowed",
    casc({ text: "Do all of the following:", subs: [{ text: "a" }, { text: "b" }] }));
  check("cascade: no subs — nothing to cascade", !casc({ text: "Plain step." }));

  // Assist highlight shapes: outline-only primitives (Alt1 image
  // overlays cannot blend with the game, so nothing may fill the
  // option's interior).
  var shp = highlightShapes(20, 10, 260, 26);
  var rects = shp.filter(function (s) { return s.kind === "rect"; });
  var lines = shp.filter(function (s) { return s.kind === "line"; });
  check("highlight: 3 border rings + 2 chevron lines", rects.length === 3 && lines.length === 2);
  check("highlight: rings are concentric",
    rects[0].x < rects[1].x && rects[1].x < rects[2].x &&
    rects[0].x + rects[0].w > rects[1].x + rects[1].w &&
    rects[1].x + rects[1].w > rects[2].x + rects[2].w);
  check("highlight: electric cyan core and amber-gold inner ring and chevron",
    rects[0].color !== rects[1].color && rects[1].color === mixColor(56, 189, 248) &&
    rects[2].color === mixColor(245, 184, 65) && lines.every(line => line.color === rects[2].color));
  check("highlight: nothing fills the interior — text stays visible",
    shp.every(function (s) { return s.kind !== "rect" || s.lw <= 2; }));
  check("highlight: chevron sits inside the left edge",
    lines.every(function (s) { return s.x1 >= 20 && s.x2 <= 20 + 20; }));
});

it("explains interface scale and wiki HTTP errors", () => {
  // Interface-scale disclaimer: shown only when nothing has EVER been
  // recognised (chatbox never found after enough scans, no dialogue).
  var hint = scaleHintText;
  check("scale hint: appears after sustained misses", /interface\s*scale/.test(hint(8, false, false)));
  check("scale hint: silent while still warming up", hint(3, false, false) === "");
  check("scale hint: silent when chatbox was found", hint(20, true, false) === "");
  check("scale hint: silent when a dialogue was read", hint(20, false, true) === "");
  check("scale hint: names HDR / colour filters", /HDR/.test(hint(8, false, false)));
  check("scale hint: points at diagnostics", /Diagnostics/.test(hint(8, false, false)));

  // Wiki HTTP failures name their cause instead of "Bad response".
  var wsm = wikiStatusMessage;
  check("wiki status: 403 explains a block", /403/.test(wsm(403)) && /refused|VPN|Cloudflare/i.test(wsm(403)));
  check("wiki status: 429 is rate limiting", /rate-limit/.test(wsm(429)));
  check("wiki status: 5xx is the wiki's trouble", /HTTP 503/.test(wsm(503)) && /unavailable|trouble/i.test(wsm(503)));
  check("wiki status: other codes still reported", /HTTP 404/.test(wsm(404)));
});

it("measures option buttons with holes and neighboring rows", () => {
  // Button measurement: the highlight hugs the real dark button bar
  // found in a crop around the OCR'd row, glyph holes and a
  // neighbouring button at the crop edge notwithstanding.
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
  var meas = measureOptionButton;
  var m1 = meas(mockCrop(480, 28, [{ x: 45, y: 4, w: 390, h: 20 }]));
  check("button measure: horizontal extent", m1 && Math.abs(m1.x - 45) <= 3 && Math.abs(m1.w - 390) <= 6);
  check("button measure: vertical extent", m1 && Math.abs(m1.y - 4) <= 2 && Math.abs(m1.h - 20) <= 4);
  check("button measure: plain parchment gives null", meas(mockCrop(480, 28, [])) === null);
  var m2 = meas(mockCrop(480, 28, [{ x: 45, y: 4, w: 390, h: 20 }, { x: 45, y: 27, w: 390, h: 1 }]));
  check("button measure: neighbour at crop edge not swallowed", m2 && m2.y + m2.h <= 25);
});

it("parses links, requirements, quantities and step images", () => {
  // Wiki links preserved through parsing for clickable names.
  var g4 = parseQuickGuide(
    "==S==\n{{Checklist|\n* Talk to [[Dororan]] near [[Barbarian Village|the village]]. {{Chat options|1 Hi.}}\n** Then see [[Gudrun]].\n}}\n"
  );
  var ls = g4.sections[0].steps[0];
  check("links: text stays readable", ls.text === "Talk to Dororan near the village.");
  check("links: pages captured", ls.links.length === 2 && ls.links[0].page === "Dororan" && ls.links[1].page === "Barbarian Village");
  check("links: piped label kept", ls.links[1].label === "the village");
  check("links: chat unaffected", ls.chat === "1 Hi.");
  check("links: sub-step links", ls.sub[0].links.length === 1 && ls.sub[0].links[0].page === "Gudrun");

  // Quest details (main page) requirements extraction.
  var qd = parseQuestDetails(
    "{{Infobox Quest|name=X}}\n{{Quest details\n|start = Talk to [[Bob]]\n|items = \n* 3 [[cadava berries]]\n* [[Rope]] (obtainable during the quest from [[Ned]])\n|recommended = \n* [[Lumbridge lodestone]] activated\n|kills = None\n}}\nRest of page."
  );
  check("details: items extracted", qd.items.length === 2 && qd.items[0].text === "3 cadava berries" && qd.items[0].depth === 0);
  check("details: obtainable annotation kept", qd.items[1].text === "Rope (obtainable during the quest from Ned)");
  check("details: recommended extracted", qd.recommended.length === 1 && qd.recommended[0].text.indexOf("lodestone") !== -1);
  check("details: absent template -> empty", parseQuestDetails("no template here").items.length === 0);
  var nestedDetails = parseQuestDetails(
    "{{Quest details|items = \n* One of the following:\n** Item A\n** Item B\n* Totally different requirement\n* Next item\n}}"
  );
  check("details: nested alternatives retain their bullet depth",
    nestedDetails.items.length === 5 && nestedDetails.items[0].depth === 0 &&
    nestedDetails.items[1].text === "Item A" && nestedDetails.items[1].depth === 1 &&
    nestedDetails.items[2].text === "Item B" && nestedDetails.items[2].depth === 1 &&
    nestedDetails.items[3].depth === 0 && nestedDetails.items[4].depth === 0);

  // Parser smoke test on a synthetic quick guide.
  var g = parseQuickGuide(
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
  var g2 = parseQuickGuide(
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
  var g3 = parseQuickGuide(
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

it("parses Lumbridge and Varrock area tasks, levels and progress", () => {
  // ---------- area tasks ----------
  // test-tasks-fixture.js: a trimmed copy of the real rendered
  // "Lumbridge achievements" page, one members row from Varrock and a
  // malformed row.

  var tset = parseTaskSet(window.TASK_FIXTURE_HTML);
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
  check("tasks: junk in, empty out", parseTaskSet("").tiers.length === 0 && parseTaskSet(null).tiers.length === 0 &&
    parseTaskSet("<h2 id=\"Easy_achievements\">Easy</h2><p>no table</p>").tiers[0].tasks.length === 0);

  var ttl = taskTitle("Seers' Village", "Easy");
  check("tasks: title round trip", ttl === "tasks:Seers' Village:Easy" &&
    parseTaskTitle(ttl).area === "Seers' Village" && parseTaskTitle(ttl).tier === "Easy" &&
    parseTaskTitle("Cook's Assistant/Quick guide") === null);
  check("tasks: display name", guideDisplayName(ttl) === "Seers' Village: Easy");
  check("tasks: 14 areas, Lumbridge without Elite", TASK_AREAS.length === 14 &&
    TASK_AREAS.filter(function (a) { return a.name === "Lumbridge"; })[0].tiers.join(",") === "Beginner,Easy,Medium,Hard");
  tset.area = "Lumbridge";
  var tg = tierGuide(tset, "Easy", taskTitle("Lumbridge", "Easy"));
  check("tasks: tier as a guide", tg.name === "Lumbridge: Easy" && tg.sections.length === 1 &&
    tg.sections[0].steps.length === 3 && tg.sections[0].steps[0].key === "a806" &&
    tg.sections[0].steps[0].text.indexOf("Artisan Crafting: Create a clay ring") === 0 && tg.tasks.claim === easy.claim);
  check("tasks: unknown tier gives no guide", tierGuide(tset, "Elite", "tasks:Lumbridge:Elite") === null);
  check("tasks: steps keyed by achievement id, quests by position",
    stepKey({ key: "a806", sectionIndex: 0, stepIndex: 0 }) === "a806" &&
    stepKey({ sectionIndex: 2, stepIndex: 5 }) === "2:5");
  var tprog = {};
  tprog[taskTitle("Lumbridge", "Easy")] = { done: { a806: true, a815: true, a123456: true } };
  var tc = tierCounts(easy, tprog, "Lumbridge");
  check("tasks: counts only ticks on tasks that exist", tc.done === 2 && tc.total === 3 &&
    tc.doneScore === 10 && tc.score === easy.tasks.reduce(function (s, t) { return s + t.score; }, 0));
  check("tasks: nothing ticked yet", tierCounts(tierBy.Hard, {}, "Lumbridge").done === 0);

  // Task progress rides in the same export code as quests.
  var both = { "Cook's Assistant/Quick guide": { done: { "0:1": true }, items: {} } };
  both[taskTitle("Lumbridge", "Easy")] = { done: { a806: true }, items: {} };
  var round = decodeProgress(encodeProgress(both));
  check("tasks: export code round trip", JSON.stringify(round) === JSON.stringify(both));
  var mergedInto = { "Cook's Assistant/Quick guide": { done: { "0:0": true }, items: {} } };
  var gained = mergeProgress(mergedInto, both);
  check("tasks: merge adds the tier and keeps quest ticks", gained === 2 &&
    mergedInto["tasks:Lumbridge:Easy"].done.a806 === true &&
    mergedInto["Cook's Assistant/Quick guide"].done["0:0"] === true && mergedInto["Cook's Assistant/Quick guide"].done["0:1"] === true);
  check("tasks: export wording counts tiers apart from quests",
    describeProgressKeys(Object.keys(both)) === "1 quest and 1 task tier" &&
    describeProgressKeys(["a/Quick guide", "b/Quick guide"]) === "2 quests" &&
    describeProgressKeys(["tasks:Varrock:Hard"]) === "1 task tier" && describeProgressKeys([]) === "0 quests");

  // Skill levels from the RuneMetrics profile colour the requirements.
  var prof = JSON.stringify({ name: "x", skillvalues: [{ id: 14, level: 44, xp: 1 }, { id: 12, level: 3, xp: 1 }, { id: 3, level: 40, xp: 1 }] });
  var lv = parseRmLevels(prof);
  check("levels: skill ids mapped to names", lv && lv.Mining === 44 && lv.Crafting === 3 && lv.Constitution === 40);
  check("levels: a proxy-wrapped payload still reads",
    (parseRmLevels("Title: x\n\nMarkdown Content:\n" + prof) || {}).Mining === 44);
  check("levels: private profile or junk gives null", parseRmLevels('{"error":"PROFILE_PRIVATE","loggedIn":"false"}') === null &&
    parseRmLevels("<html>blocked</html>") === null && parseRmLevels("") === null);
  var nnTitle = normName("The Restless Ghost");
  var sts = {};
  sts[nnTitle] = "STARTED";
  check("reqs: skill met, unmet, unknown without levels",
    reqState({ skill: "Mining", level: 10 }, lv, null) === "met" &&
    reqState({ skill: "Crafting", level: 4 }, lv, null) === "unmet" &&
    reqState({ skill: "Mining", level: 10 }, null, null) === "unknown" &&
    reqState({ skill: "Necromancy", level: 1 }, lv, null) === "unknown");
  check("reqs: a started quest is enough for '(partial)', not for a full requirement",
    reqState({ quest: "The Restless Ghost", text: "The Restless Ghost (partial)" }, null, sts) === "met" &&
    reqState({ quest: "The Restless Ghost", text: "The Restless Ghost" }, null, sts) === "unmet" &&
    reqState({ quest: "Unknown Quest", text: "Unknown Quest" }, null, sts) === "unknown" &&
    reqState({ text: "Mogre lore activity" }, lv, sts) === "unknown");
  var profCombat = JSON.stringify({ combatlevel: 42, skillvalues: [{ id: 14, level: 44 }] });
  check("levels: combat level from the profile, for '30 combat level'",
    parseRmLevels(profCombat)["combat level"] === 42 &&
    reqState({ skill: "combat level", level: 30 }, parseRmLevels(profCombat), null) === "met");
  var qpPayload = JSON.stringify({ quests: [
    { title: "A", status: "COMPLETED", questPoints: 3, userEligible: true },
    { title: "B", status: "STARTED", questPoints: 5, userEligible: true },
    { title: "C", status: "COMPLETED", questPoints: 2, userEligible: true }] });
  check("levels: quest points summed from completed quests", parseRmPayload(qpPayload).questPoints === 5 &&
    reqState({ skill: "quest points", level: 33 }, { "quest points": 5 }, null) === "unmet");
  check("tasks: coins icons and nested lists read as text", (function () {
    var html = '<h2 id="Easy_achievements">Easy</h2><table class="achievementsdetails"><tbody><tr><th>Items required</th><td><ul>' +
      '<li><span class="coins inventory-image">105</span></li><li>Varrock Teleport runes:<ul><li>3 air runes</li><li>1 law rune</li></ul></li>' +
      '</ul></td></tr></tbody></table>';
    var items = parseTaskSet(html).tiers[0].items;
    return items.join("|") === "105 coins|Varrock Teleport runes: 3 air runes, 1 law rune";
  })());
  check("reqs: labels", reqLabel({ skill: "Mining", level: 10 }) === "10 Mining" &&
    reqLabel({ skill: "Agility", level: 50, boostable: true }) === "50 Agility [B]" &&
    reqLabel({ quest: "X", text: "X (partial)" }) === "X (partial)");
});


it('loads the packaged Alt1 UMD readers and digit font in a browser realm', () => {
  const dom = new JSDOM('', { runScripts: 'outside-only' });
  const w = dom.window;
  try {
    for (const name of ['a1lib', 'ocr', 'dialog', 'chatbox', 'font_digits']) {
      w.eval(readFileSync(resolve('libs', name + '.js'), 'utf8'));
    }
    expect(w.A1lib.captureHoldFullRs).toBeTypeOf('function');
    expect(w.OCR.readLine).toBeTypeOf('function');
    expect(w.Dialog.default).toBeTypeOf('function');
    expect(w.Chatbox.default).toBeTypeOf('function');
    expect(new w.Dialog.default().read).toBeTypeOf('function');
    expect(new w.Chatbox.default().find).toBeTypeOf('function');
    const font = w.Alt1Fonts.pixel_8px_digits;
    expect(font.default || font).toMatchObject({
      basey: expect.any(Number), width: expect.any(Number), chars: expect.anything(),
    });
  } finally {
    w.close();
  }
});

it.each([
  ['overlayScale', 150, 150], ['overlayScale', 50, 100], ['overlayScale', 999, 200],
  ['appScale', 'abc', 100], ['appScale', 10, 80],
])('clamps %s input %s to %s', (key, value, expected) => {
  const container = document.createElement('div');
  const modal = createSettingsModal(container);
  modal.render({ settings: { [key]: value } });
  const label = key === 'overlayScale' ? 'overlay text scale' : 'app text scale';
  expect(container.querySelector('input[aria-label="' + label + '"]').valueAsNumber).toBe(expected);
});

// jsdom has no rasterizer. Inspect the real renderer's drawing commands, including
// panel dimensions and alpha, so an accidentally empty or translucent body fails.
function drawCard(prefs, sub = [], extra = {}, next = null) {
  const fills = [], labels = [], scales = [], corners = [], baselines = [];
  const ctx = {
    measureText: text => ({ width: text.length * 7 }),
    beginPath() { corners.length = 0; },
    arcTo(x, y) { corners.push([x, y]); },
    moveTo() {}, closePath() {}, stroke() {}, fillRect() {},
    scale(x, y) { scales.push([x, y]); },
    fill() { fills.push({ style: this.fillStyle, corners: [...corners] }); },
    fillText(text, x, y) { labels.push(text); baselines.push(y); },
    getImageData: (x, y, width, height) => ({ width, height }),
  };
  const canvas = { getContext: () => ctx };
  const card = renderOverlayCard({ text: 'Talk to Bob.', sub, ...extra }, next, 0, 1, { canvas, prefs });
  return { ...card, fills, labels, scales, baselines };
}

it('scales the overlay, paints a solid or clear body and accommodates substeps', () => {
  const base = drawCard({ overlayBg: 'solid' });
  const big = drawCard({ overlayScale: 150 });
  const clear = drawCard({ overlayBg: 'off' });
  const sub = drawCard({}, [{ text: 'Ask about the key.' }]);
  const summaryLine = 'Varrock Lodestone [V] - NE ~45 tiles';
  const crowded = drawCard({}, Array.from({ length: 10 }, () => ({ text: 'Find Bob.' })), {
    text: 'Follow the path past the bank. '.repeat(20),
    chat: 'One / Two / Three / Four',
    navigation: { summaryLine },
  }, { text: 'Open the gate.' });
  expect(crowded.labels).toContain(summaryLine);
  expect(crowded.labels.at(-1)).toContain('Open the gate.');
  expect(crowded.height).toBeLessThanOrEqual(400);
  expect(Math.max(...crowded.baselines)).toBeLessThan(crowded.height);
  expect([base.width, big.width, sub.width]).toEqual([450, 675, 450]);
  expect(big.scales).toEqual([[1.5, 1.5]]);
  expect(base.height).toBeGreaterThan(60);
  expect(base.height).toBeLessThan(220);
  expect(base.fills[0].style).toBe('rgba(15,20,25,1)');
  expect(base.fills[0].corners).toContainEqual([base.width - 1, base.height - 1]);
  expect(clear.fills[0].style).toBe('transparent');
  expect(base.labels).toContain('Talk to Bob.');
  expect(sub.labels.join(' ')).toContain('Ask about the key.');
  expect(sub.height).toBeGreaterThan(base.height);
  expect(sub.height).toBeLessThan(400);
});

it.each([
  [0, 0, '.sec-head'], [1, 0, '.step[data-state="current"]'], [2, 1, '.sec-head'],
])('scrolls flat step %i to its heading or active row', (currentIndex, section, selector) => {
  const root = document.createElement('div');
  const view = createGuideView(root, { itemPopupEl: document.createElement('div') });
  view.render({ title: 'Quest', currentIndex, sections: [
    { title: 'First', needed: ['A key'], steps: [{ text: 'Speak.' }, { text: 'Climb.' }] },
    { title: 'Second', steps: [{ text: 'Enter.' }] },
  ] });
  const target = root.querySelectorAll('.sec')[section].querySelector(selector);
  const measure = vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ top: 100 });
  const scroll = root.querySelector('.guide-scroll');
  scroll.scrollTo = vi.fn();
  view.scrollToCurrent();
  expect(measure).toHaveBeenCalled();
  expect(scroll.scrollTo).toHaveBeenCalledWith({ top: 92, behavior: 'smooth' });
});

// The app entry point owns hotkey registration and restoring modes on quest open.
// Keep the cases visible in parser-only checkouts that lack that entry point.
const appEntry = import.meta.glob('../src/main.js')['../src/main.js'];
it.skipIf(!appEntry).each([
  { mode: 'disarmed', autoArm: false, assistOn: false, overlayOn: false, autoOn: false, assist: false },
  { mode: 'assist and overlay', autoArm: true, assistOn: true, overlayOn: true, autoOn: false, assist: true },
  { mode: 'auto implies assist', autoArm: true, assistOn: false, overlayOn: false, autoOn: true, assist: true },
  { mode: 'overlay alone', autoArm: true, assistOn: false, overlayOn: true, autoOn: false, assist: false },
])('restores $mode when opening a quest and advances on Alt+1', async ({ mode, assist, ...prefs }) => {
  vi.resetModules();
  vi.useFakeTimers();
  const html = readFileSync(resolve('index.html'), 'utf8');
  document.body.innerHTML = new DOMParser().parseFromString(html, 'text/html').body.innerHTML;
  localStorage.clear();
  createStore().updatePrefs(prefs);
  history.replaceState(null, '', '?quest=Dragon+Slayer');
  const pressed = [];
  vi.stubGlobal('alt1', {
    permissionPixel: true, permissionOverlay: true, rsLinked: true, rsWidth: 800, rsHeight: 600,
    identifyAppUrl() {}, overLaySetGroup() {}, overLayClearGroup() {}, overLayRefreshGroup() {},
    overLayImage() {}, overLayTextEx() {},
  });
  vi.stubGlobal('A1lib', { on(event, cb) { if (event === 'alt1pressed') pressed.push(cb); },
    captureHoldFullRs: () => null });
  vi.stubGlobal('Dialog', { default: class { find() { return null; } } });
  vi.stubGlobal('Chatbox', { default: class { find() { return null; } } });
  vi.stubGlobal('fetch', async raw => {
    const url = new URL(raw, location.href);
    if (!url.pathname.endsWith('api.php')) return Response.json({}, { status: 503 });
    if (url.searchParams.get('list') === 'categorymembers') {
      return Response.json({ query: { categorymembers: [{ title: 'Dragon Slayer/Quick guide' }] } });
    }
    const guide = url.searchParams.get('page') === 'Dragon Slayer/Quick guide';
    return Response.json({ parse: { wikitext: { '*': guide ? '==Begin==\n* First.\n* Second.' : '' }, text: { '*': '' } } });
  });
  try {
    await appEntry();
    const active = () => document.querySelector('.step[data-state="current"]');
    await vi.waitFor(() => expect(active()?.textContent).toContain('First.'));
    function modeEnabled(name) {
      const label = [...document.querySelectorAll('.dock-label')].find(el => el.textContent === name);
      return label?.closest('button')?.getAttribute('aria-pressed') === 'true';
    }
    expect.soft(modeEnabled('assist')).toBe(assist);
    expect.soft(modeEnabled('overlay')).toBe(prefs.overlayOn);
    expect(pressed).toHaveLength(1);
    pressed[0]();
    await vi.waitFor(() => expect(active()?.textContent).toContain('Second.'));
    expect(createStore().getProgress('Dragon Slayer/Quick guide').done['0:0']).toBeTruthy();
  } finally {
    window.dispatchEvent(new Event('unload'));
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
    history.replaceState(null, '', '/');
    document.body.replaceChildren();
  }
});
