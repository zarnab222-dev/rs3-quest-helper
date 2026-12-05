// @vitest-environment node
// RuneScape Wiki contributors, CC BY-NC-SA 3.0 (https://creativecommons.org/licenses/by-nc-sa/3.0/).
// Desert Treasure/Quick guide comes from the cached corpus fixture; the
// dialogue frames below are synthetic RS3 screens (titles as the game shows them).
import { describe, expect, test, vi, beforeEach, afterEach } from "vitest";
import corpus from "./fixtures/quests-corpus.json";
import { parseQuickGuide, extractChat } from "../src/parser/wikitext.js";
import { createAssistEngine, createConversationTracker, npcNamesForText, lastMatchableCand } from "../src/alt1/assist.js";
import {
	cleanNpcNames, branchesForTarget, matchDialogueLookahead, matchChatLookahead, matchJournalObjective,
	finalActionClause, candidateStrength, DecisionLog, createProgressEngine
} from "../src/alt1/progressEngine.js";

function guideSteps(title, prefix) {
	const { wikitext } = corpus.find(q => q.title === title);
	const steps = parseQuickGuide(wikitext).sections.flatMap(s => s.steps);
	steps.forEach((s, i) => { s.key = prefix + i; });
	return steps;
}
const desertTreasure = () => guideSteps("Desert Treasure/Quick guide", "dt");
const dragonSlayer = () => guideSteps("Dragon Slayer/Quick guide", "ds");
const opts = (...texts) => texts.map((text, i) => ({ text, x: 120, y: 300 + 30 * i }));

function rig(steps, extra = {}) {
	steps.forEach((s, i) => { if (!s.key) s.key = "s" + i; });
	const done = new Set(), advances = [], tels = [], chat = [];
	let screen = null;
	const alt1 = { permissionPixel: true, permissionOverlay: true, rsLinked: true, overLaySetGroup() {}, overLayClearGroup() {},
		overLayRefreshGroup() {}, overLayFreezeGroup() {}, overLayRect() {}, overLayLine() {}, overLayTextEx() {} };
	const engine = createAssistEngine({ alt1, A1lib: { captureHoldFullRs: () => ({ frame: true }) }, auto: true,
		getGuide: () => ({ title: "Desert Treasure/Quick guide" }), getFlatSteps: () => steps,
		isDone: s => done.has(s.key), currentStep: () => steps.find(s => !done.has(s.key)) || null,
		setDone: (s, v) => { if (v) done.add(s.key); else done.delete(s.key); },
		isSubDone: () => false, setSubDone() {},
		dialogReader: { find: () => (screen ? { x: 10, y: 250, width: 500 } : null), read: () => screen },
		chatReader: { find: () => [{}], read: () => chat },
		onAutoAdvance: d => advances.push(d), onTelemetry: t => tels.push(t), ...extra });
	const ticks = n => vi.advanceTimersByTime(n * 200);
	const show = (frame, n = 3) => { screen = frame; ticks(n); };
	const close = () => { screen = null; ticks(15); };
	const frame = (title, f) => typeof f === "string" ? { title, text: f, opts: [] } : { title, text: "", opts: opts(...f) };
	const talk = (title, frames) => { frames.forEach(f => show(frame(title, f))); close(); };
	return { engine, done, advances, tels, chat, ticks, show, close, frame, talk, isDone: i => done.has(steps[i].key) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("parser keeps alternative {{Chat options}} blocks apart", () => {
	test("extractChat returns chatBranches beside the joined chat", () => {
		const r = extractChat("Talk to Eblis. @@C[2 Ask / 1 Yes]C@@ (or @@C[4 Tell me / 1 Yes]C@@)");
		expect(r.chat).toBe("2 Ask / 1 Yes / 4 Tell me / 1 Yes");
		expect(r.chatBranches).toEqual(["2 Ask / 1 Yes", "4 Tell me / 1 Yes"]);
		expect(extractChat("Run south.").chatBranches).toEqual([]);
	});
	test("Desert Treasure's Eblis step has two branches, each with its own last pick", () => {
		const eblis = desertTreasure().find(s => /^Talk to Eblis, by or in/.test(s.text));
		expect(eblis.chatBranches).toEqual([
			"2 Ask about Desert Treasure / 4 Tell me of The four diamonds of Azzanadra / 1 Yes / 1 Yes, I will go get those for you.",
			"4 Tell me of The four diamonds of Azzanadra / 1 Yes / 1 Yes, I will go get those for you."]);
		// The joined chain's last pick (7th) can never be reached in one talk.
		expect(lastMatchableCand(eblis.chat)).toBe(6);
		expect(eblis.chatBranches.map(lastMatchableCand)).toEqual([3, 2]);
		expect(branchesForTarget(eblis)).toHaveLength(2);
		expect(branchesForTarget({ chat: "1 Yes" })).toEqual(["1 Yes"]);
	});
	test("sub-steps carry chatBranches too", () => {
		const [step] = parseQuickGuide("== A ==\n* Go.\n** Talk to [[Bob]]. {{Chat options|1 Hi}}").sections[0].steps;
		expect(step.sub[0].chatBranches).toEqual(["1 Hi"]);
	});
});

describe("clean NPC names", () => {
	test.each([
		["Talk to him again for the Translation.", []],
		["Return to Asgarnia Smith with the book.", ["Asgarnia Smith"]],
		["Talk to Asgarnia again and offer to help him.", ["Asgarnia"]],
		["Talk to Asgarnia Smith for some etchings. He is in the Bedabin Camp.", ["Asgarnia Smith"]],
		["Talk to the bartender again.", ["bartender"]],
		["Talk to the Sailor on the middle dock.", ["Sailor"]],
		["Speak to someone about the quest.", []],
		["Talk to her about the key.", []],
		["Talk to Eblis, by or in the eastern-most building.", ["Eblis"]],
	])("%s -> %o", (text, names) => {
		expect(cleanNpcNames({ text })).toEqual(names);
		expect(npcNamesForText(text)).toEqual(names);
	});
	test("a pronoun step does not pick up an item link as its NPC", () => {
		const dt = desertTreasure();
		expect(dt[0].npcNames).toEqual(["Asgarnia Smith"]);
		expect(dt[2].npcNames).toEqual([]);
		expect(dt[3].npcNames).toEqual(["Asgarnia Smith"]);
	});
});

describe("Desert Treasure Auto Mode walkthrough", () => {
	test("progresses step by step through role titles, a pronoun, a travel step and Eblis' second branch", () => {
		const steps = desertTreasure();
		const r = rig(steps);
		r.engine.start();
		// 1: Asgarnia Smith; RS3 titles his dialogue "Archaeologist".
		r.talk("Archaeologist", ["Hello there, adventurer.", ["Ask about Archaeology", "Do you have any quests?", "Goodbye"], "I need some etchings."]);
		expect(r.isDone(0)).toBe(true);
		// 2: Terry Balando shows as "Archaeological expert".
		r.talk("Archaeological expert", ["Yes?", ["Ask about the Desert Treasure quest.", "Ask about the Exam Centre.", "Goodbye"], "Hmm."]);
		expect(r.isDone(1)).toBe(true);
		// 3: "Talk to him again for the Translation." — the pronoun names nobody, so nothing vetoes.
		r.talk("Archaeological expert", ["Back again?", ["Ask about the Desert Treasure quest.", "Goodbye"], "Here it is."]);
		expect(r.isDone(2)).toBe(true);
		// 4 and 5: back to Asgarnia Smith ("Archaeologist").
		r.talk("Archaeologist", ["Ah, the book.", ["Read book", "Don't read book"], "Good."]);
		expect(r.isDone(3)).toBe(true);
		r.talk("Archaeologist", ["Will you help?", ["Help him", "Don't help him"], "Splendid."]);
		expect(r.isDone(4)).toBe(true);
		// 6: "Run south to the Bandit Camp." leaves no trace; the bartender's
		// first options for step 7 complete it on the spot.
		expect(r.isDone(5)).toBe(false);
		r.show(r.frame("Bartender", "What'll it be?"));
		expect(r.isDone(5)).toBe(false);
		r.show(r.frame("Bartender", ["Ask about the Bandit Camp", "Buy a drink", "Goodbye"]));
		expect(r.isDone(5)).toBe(true);
		expect(r.isDone(6)).toBe(false);
		expect(r.engine.getTelemetry().matchedOptionText).toBe("Buy a drink");
		expect(r.advances.at(-1)).toMatchObject({ step: steps[6], skippedSteps: [steps[5]], source: "dialogue-option", ticked: false });
		r.show(r.frame("Bartender", ["Buy a beer", "Buy a cocktail"]));
		r.show(r.frame("Bartender", "Here's your brew."));
		r.close();
		expect(r.isDone(6)).toBe(true);
		r.talk("Bartender", [["Buy a drink", "I heard about four diamonds...", "Goodbye"], "Diamonds, eh?"]);
		expect(r.isDone(7)).toBe(true);
		// 9: Eblis via the alternative (second) branch only.
		r.talk("Eblis", ["What do you want?",
			["Who are you?", "What is this place?", "Goodbye", "Tell me of The four diamonds of Azzanadra"],
			"Will you help me?", ["Yes", "No"], ["Yes, I will go get those for you.", "No, I'm too busy."], "Go then."]);
		expect(r.isDone(8)).toBe(true);
		expect(r.tels.some(t => /paused mid-chain/.test(t.statusText))).toBe(false);
		expect(r.isDone(9)).toBe(false);
		const log = r.engine.getDecisionLog();
		expect(log.find(d => d.skippedCount === 1)).toMatchObject({ fromIdx: 5, toIdx: 6, source: "dialogue-option" });
		expect(log.length).toBeLessThanOrEqual(20);
		r.engine.stop();
	});

	test("with lookahead auto-skip off the later step is highlighted but nothing ticks out of order", () => {
		const steps = desertTreasure();
		const r = rig(steps, { getLookaheadAutoSkip: () => false });
		for (let i = 0; i < 5; i++) r.done.add(steps[i].key);
		r.engine.start();
		r.show(r.frame("Bartender", ["Ask about the Bandit Camp", "Buy a drink", "Goodbye"]));
		expect(r.engine.getTelemetry()).toMatchObject({ matchedOptionText: "Buy a drink", focusOffset: 1 });
		r.show(r.frame("Bartender", ["Buy a beer", "Buy a cocktail"]));
		r.close();
		expect(r.isDone(5)).toBe(false);
		expect(r.isDone(6)).toBe(false);
		r.engine.stop();
	});

	test("exposes the captured frame, reader signals and the decision log for the Vision Bridge", () => {
		const r = rig(desertTreasure());
		r.engine.start();
		r.show(r.frame("Archaeologist", "Hello."));
		expect(r.engine.captureLastFrame()).toEqual({ frame: true });
		expect(r.engine.getSignals()).toMatchObject({ dialogFound: true, dialogTitle: "Archaeologist", running: true, auto: true, ticksSinceSignal: 0 });
		expect(Array.isArray(r.engine.getDecisionLog())).toBe(true);
		r.engine.stop();
	});
});

describe("chatless talk steps", () => {
	test("Talk to X with no options ticks when X's dialogue finishes, completing the travel before it", () => {
		const steps = [{ text: "Teleport to Lumbridge." , actionType: "teleport" }, { text: "Speak to Duke Horacio.", actionType: "talk" }, { text: "Climb the stairs." }];
		const r = rig(steps);
		r.engine.start();
		r.talk("Duke Horacio", ["Greetings.", "Player: Hello.", "Farewell."]);
		expect([r.isDone(0), r.isDone(1), r.isDone(2)]).toEqual([true, true, false]);
		expect(r.advances.at(-1)).toMatchObject({ step: steps[1], skippedSteps: [steps[0]], source: "npc-title", ticked: true });
		r.engine.stop();
	});
	test("a random NPC's dialogue ticks nothing", () => {
		const steps = [{ text: "Talk to Eblis.", actionType: "talk" }];
		const r = rig(steps);
		r.engine.start();
		r.talk("Bandit", ["Get lost.", "Leave."]);
		expect(r.isDone(0)).toBe(false);
		r.talk("Eblis", ["Hello.", "Goodbye."]);
		expect(r.isDone(0)).toBe(true);
		r.engine.stop();
	});
	test("an NPC whose step has options is not claimed by a later chatless step", () => {
		const steps = [{ text: "Talk to Bob.", chat: "2 Ask about the key" }, { text: "Talk to Bob again." }];
		expect(matchDialogueLookahead(steps, 0, { title: "Bob", opts: [] })).toBeNull();
	});
});

describe("lookahead safety", () => {
	const travel = { text: "Run south to the Bandit Camp.", actionType: "travel" };
	const yesNo = { title: "", opts: opts("Yes", "No") };
	test.each(["1 Yes", "Any", "1", "2", "Yes"])("never jumps ahead on weak %s", chat => {
		expect(matchDialogueLookahead([travel, { text: "Talk to Bob.", chat }], 0, yesNo)).toBeNull();
	});
	test("jumps on strong text and reports skipped steps", () => {
		const r = matchDialogueLookahead([travel, travel, { text: "Talk to Bob.", chat: "2 Tell me about the ship" }], 0,
			{ title: "Bob", opts: opts("Goodbye", "Tell me about the ship") });
		expect(r).toMatchObject({ stepIndex: 2, skippedIndices: [0, 1], candIndex: 0, matchedBranch: 0, source: "dialogue-option" });
	});
	test("stops at six steps ahead and skips steps already done", () => {
		const later = { text: "Talk to Bob.", chat: "2 Tell me about the ship" };
		const scr = { title: "", opts: opts("Goodbye", "Tell me about the ship") };
		const far = Array.from({ length: 7 }, () => ({ ...travel })).concat(later);
		expect(matchDialogueLookahead(far, 0, scr)).toBeNull();
		expect(matchDialogueLookahead(far, 1, scr)).toMatchObject({ stepIndex: 7 });
		const done = new Set([far[1], far[2]]);
		expect(matchDialogueLookahead(far, 1, scr, { isDone: s => done.has(s) }).skippedIndices).toEqual([3, 4, 5, 6]);
	});
	test("the current step accepts weak matches; a conflicting title still vetoes them", () => {
		const step = { text: "Talk to Bob.", chat: "1 Yes" };
		expect(matchDialogueLookahead([step], 0, { title: "Bob", opts: opts("Yes", "No") })).toMatchObject({ stepIndex: 0 });
		expect(matchDialogueLookahead([step], 0, { title: "Olaf the Bard", opts: opts("Yes", "No") })).toBeNull();
	});
	test("a role title never vetoes a strong option match", () => {
		const step = { text: "Talk to Terry Balando in the Exam Centre.", chat: "1 Ask about the Desert Treasure quest." };
		expect(matchDialogueLookahead([step], 0, { title: "Archaeological expert",
			opts: opts("Ask about the Desert Treasure quest.", "Goodbye") })).toMatchObject({ stepIndex: 0, strong: true });
	});
	test("a strong match is still refused when the speaker is another NPC the guide names", () => {
		const trial = "1 Can you help me with the Merchant's trial?";
		const steps = [{ text: "Talk to the Sailor on the middle dock.", chat: trial }, { text: "Talk to Olaf the Bard.", chat: "1 Sing a song" }];
		const scr = { title: "Olaf the Bard", opts: opts("Can you help me with the Merchant's trial?", "Goodbye") };
		expect(matchDialogueLookahead(steps, 0, scr)).toBeNull();
		expect(matchDialogueLookahead(steps, 0, { ...scr, title: "Sailor" })).toMatchObject({ stepIndex: 0 });
	});
	test("candidate strength classes", () => {
		const o = opts("Yes", "Ask about the quest", "9");
		expect(candidateStrength("1 Yes", 0, o).strong).toBe(false);
		expect(candidateStrength("2", 0, o).kind).toBe("number");
		expect(candidateStrength("Any", 0, o).kind).toBe("any");
		expect(candidateStrength("2 Ask about the quest", 0, o).strong).toBe(true);
		expect(candidateStrength("3 9", 0, o).strong).toBe(false);
	});
	test("engine: a weak screen while on a travel step ticks nothing", () => {
		const steps = [{ ...travel }, { text: "Talk to Bob.", chat: "1 Yes" }];
		const r = rig(steps);
		r.engine.start();
		r.talk("Bob", [["Yes", "No"], "Ok."]);
		expect([r.isDone(0), r.isDone(1)]).toEqual([false, false]);
		r.engine.stop();
	});
});

describe("chat-line lookahead", () => {
	test.each([
		["Walk to the shed and steal a cowbell.", "steal a cowbell"],
		["Go to the shed and take the bucket.", "take the bucket"],
		["Run south to the farm, then pick up the egg.", "pick up the egg"],
		["Open the door. Pull the lever. Search the crate.", null],
		["Go to the shed and take the bucket, then give it to Bob.", null],
		["Steal a cowbell.", null],
	])("final clause of %s", (text, clause) => expect(finalActionClause(text)).toBe(clause));

	test("the final action of a travel step completes it", () => {
		expect(matchChatLookahead([{ text: "Walk to the shed and steal a cowbell." }], 0, "You steal a cowbell.")).toMatchObject({ stepIndex: 0, trigger: "cowbell" });
		expect(matchChatLookahead([{ text: "Go to the shed and take the bucket." }], 0, "You take the bucket.")).toMatchObject({ stepIndex: 0, clause: "final" });
	});
	test("a multi-action step never ticks on its first clause", () => {
		expect(matchChatLookahead([{ text: "Open the door. Pull the lever. Search the crate." }], 0, "You open the door.")).toBeNull();
		expect(matchChatLookahead([{ text: "Go to the shed and take the bucket, then give it to Bob." }], 0, "You take the bucket.")).toBeNull();
	});
	test("a later step's trigger completes the steps before it, within four steps", () => {
		const steps = [{ text: "Run south to the farm." }, { text: "Walk to the shed and steal a cowbell." }];
		expect(matchChatLookahead(steps, 0, "You steal a cowbell.")).toMatchObject({ stepIndex: 1, skippedIndices: [0] });
		const far = Array.from({ length: 5 }, () => ({ text: "Run south." })).concat({ text: "Steal a cowbell." });
		expect(matchChatLookahead(far, 0, "You steal a cowbell.")).toBeNull();
		expect(matchChatLookahead([{ text: "Talk to Bob.", chat: "1 Yes" }], 0, "You steal a cowbell.")).toBeNull();
	});
	test("engine ticks the travel step and the cowbell step from one chat line", () => {
		const steps = [{ text: "Run south to the farm." }, { text: "Walk to the shed and steal a cowbell." }, { text: "Talk to Larry." }];
		const r = rig(steps);
		r.chat.push("scrollback");
		r.engine.start(); r.ticks(7);
		r.chat.splice(0, 1, "You steal a cowbell."); r.ticks(14);
		expect([r.isDone(0), r.isDone(1), r.isDone(2)]).toEqual([true, true, false]);
		expect(r.advances.at(-1)).toMatchObject({ source: "chat", skippedSteps: [steps[0]], ticked: true });
		r.engine.stop();
	});
});

describe("quest journal sync", () => {
	test("matches the stage the journal describes", () => {
		const steps = desertTreasure();
		const r = matchJournalObjective(steps, 0, "I should talk to the bartender at the Bandit Camp pub and get a Bandit's brew.");
		expect(r).toMatchObject({ stepIndex: 6, source: "journal" });
		expect(r.confidence).toBeGreaterThanOrEqual(0.65);
		expect(r.skippedIndices).toEqual([0, 1, 2, 3, 4, 5]);
		expect(matchJournalObjective(steps, 0, "I have absolutely no idea what is going on.")).toBeNull();
		expect(matchJournalObjective(steps, 7, "I should talk to the bartender at the Bandit Camp pub and get a Bandit's brew.")).toBeNull();
	});
	test("engine.observeJournal completes the steps before that stage", () => {
		const steps = desertTreasure();
		const r = rig(steps);
		const res = r.engine.observeJournal("Terry Balando in the Exam Centre can translate the etchings.");
		expect(res).toMatchObject({ stepIndex: 1 });
		expect([r.isDone(0), r.isDone(1)]).toEqual([true, false]);
	});
});

describe("decision log and progress engine", () => {
	test("keeps only the last 20 decisions", () => {
		const log = new DecisionLog(20);
		for (let i = 0; i < 25; i++) log.push({ fromIdx: i, toIdx: i + 1, source: "chat" });
		expect(log.size).toBe(20);
		expect(log.entries()[0].fromIdx).toBe(5);
		expect(log.entries()[19]).toMatchObject({ fromIdx: 24, toIdx: 25, source: "chat", skippedCount: 0 });
	});
	test("createProgressEngine locates the current step and records decisions", () => {
		const steps = desertTreasure();
		const done = new Set(steps.slice(0, 5));
		const pe = createProgressEngine({ getSteps: () => steps, isDone: s => done.has(s) });
		expect(pe.startIndex(steps[5])).toBe(5);
		expect(pe.startIndex({ key: "dt5" })).toBe(5);
		const d = pe.dialogue({ title: "Bartender", opts: opts("Ask about the Bandit Camp", "Buy a drink") }, steps[5]);
		expect(d).toMatchObject({ stepIndex: 6, skippedIndices: [5] });
		pe.record(5, d);
		expect(pe.getDecisionLog()[0]).toMatchObject({ fromIdx: 5, toIdx: 6, skippedCount: 1, source: "dialogue-option" });
		expect(pe.chat("You steal a cowbell.", steps[5])).toBeNull();
	});
});

describe("audit regressions", () => {
	test("Desert Treasure: a weak bartender hit on step 7 does not preempt Eblis' unique strong match", () => {
		const steps = desertTreasure();
		expect(steps[7].text).toBe("Talk to the bartender again.");
		expect(steps[8].text).toMatch(/^Talk to Eblis/);
		const menu = opts("Who are you?", "What is this place?", "Goodbye", "Tell me of The four diamonds of Azzanadra");
		// RS3 options screens are often untitled, so nothing vetoes the bartender's fuzzy hit.
		for (const title of ["", "Select an Option", "Eblis"]) {
			expect(matchDialogueLookahead(steps, 7, { title, opts: menu }))
				.toMatchObject({ stepIndex: 8, skippedIndices: [7], strong: true, matchedBranch: 0 });
		}
		// The weak hit is still the fallback when no later step matches strongly.
		expect(matchDialogueLookahead(steps, 7, { title: "", opts: opts("Who are you?", "Tell me of four diamonds") }))
			.toMatchObject({ stepIndex: 7, strong: false });
	});
	test("a weak current-step hit is kept when two later steps match strongly", () => {
		const steps = [{ text: "Talk to Bob.", chat: "1" }, { text: "Talk to Ann.", chat: "1 Tell me about the ship" },
			{ text: "Talk to Cid.", chat: "1 Tell me about the ship" }];
		expect(matchDialogueLookahead(steps, 0, { title: "", opts: opts("Tell me about the ship", "Goodbye") }))
			.toMatchObject({ stepIndex: 0, strong: false });
	});
	test("Dragon Slayer: Wormbrain's own title does not veto his payment sub-step", () => {
		const steps = dragonSlayer();
		const parent = steps.findIndex(s => /two ways to obtain the third map part/.test(s.text));
		expect(cleanNpcNames(steps[parent])).toEqual([]);
		const r = matchDialogueLookahead(steps, parent, { title: "Wormbrain",
			opts: opts("I believe you've got a piece of map that I need.", "Goodbye") }, { allSteps: steps });
		expect(r).toMatchObject({ stepIndex: parent, strong: true });
		expect(r.target).toMatchObject({ subIndex: 0, npcNames: ["Wormbrain"] });
		// Another guide NPC asking the same question still vetoes.
		expect(matchDialogueLookahead(steps, parent, { title: "Oziach",
			opts: opts("I believe you've got a piece of map that I need.", "Goodbye") }, { allSteps: steps })).toBeNull();
	});
	test("tracker: one confirmed visible sample then a clean close completes; an unconfirmed flicker does not", () => {
		const fast = createConversationTracker();
		const ev = { key: "s1", subIndex: null, final: true };
		expect(fast.convoObserve("s1", true, ev, 1, null)).toBeNull();
		expect(fast.convoObserve("s1", false)).toBeNull();
		expect(fast.convoObserve("s1", false)).toBeNull();
		expect(fast.convoObserve("s1", false)).toBe(ev);
		// No evidence, or evidence short of the final pick: a lone sample is a flicker.
		for (const target of [null, { key: "s1", subIndex: null }]) {
			const flicker = createConversationTracker();
			flicker.convoObserve("s1", true, target);
			for (let i = 0; i < 6; i++) expect(flicker.convoObserve("s1", false)).toBeNull();
		}
		// A gated chain whose last pick was not reached keeps needing two samples.
		const gated = createConversationTracker();
		gated.convoObserve("s1", true, ev, 1, { index: 0, last: 2 });
		for (let i = 0; i < 6; i++) expect(gated.convoObserve("s1", false)).toBeNull();
	});
	test("engine: a single 200ms options read of the final pick followed by the dialogue closing ticks after the closure debounce", () => {
		const steps = [{ text: "Talk to Bob.", chat: "2 Tell me about the ship" }, { text: "Climb the stairs." }];
		const r = rig(steps);
		r.engine.start();
		r.show(r.frame("Bob", ["Goodbye", "Tell me about the ship"]), 1);
		r.close();
		expect([r.isDone(0), r.isDone(1)]).toEqual([true, false]);
		r.engine.stop();
	});
	test("engine: a single 200ms read of a non-final pick does not tick", () => {
		const steps = [{ text: "Talk to Bob.", chat: "2 Tell me about the ship / 1 Can I sail on it?" }];
		const r = rig(steps);
		r.engine.start();
		r.show(r.frame("Bob", ["Goodbye", "Tell me about the ship"]), 1);
		r.close();
		expect(r.isDone(0)).toBe(false);
		r.engine.stop();
	});
});
