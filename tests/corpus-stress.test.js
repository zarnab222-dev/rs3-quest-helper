// @vitest-environment node
// RuneScape Wiki contributors, CC BY-NC-SA 3.0 (https://creativecommons.org/licenses/by-nc-sa/3.0/).
// Cached MediaWiki action=parse snapshots. Each entry links to the exact revision.
import { describe, expect, it } from 'vitest';
import corpus from './fixtures/quests-corpus.json';
import { parseQuickGuide } from '../src/parser/wikitext.js';
import { groupQuestItems } from '../src/parser/items.js';
import { overlaySubRows } from '../src/alt1/overlay.js';

const labels = { generic: 'STEP', talk: 'TALK', combat: 'COMBAT', puzzle: 'PUZZLE',
  teleport: 'TELEPORT', item: 'ITEM', travel: 'GO TO' };
const markup = /@@[CMIPLF]\[|\][CMIPLF]@@|@@NEEDED@@|%%TABLE:|\{\{|\}\}|\[\[|\]\]/;

describe.each(corpus)('$quest (wiki revision $revid)', ({ wikitext }) => {
  it('produces usable sections, steps, items and overlay rows', () => {
    const guide = parseQuickGuide(wikitext);
    expect(guide.sections.length).toBeGreaterThan(0);
    expect(guide.sections.flatMap(section => section.steps).length).toBeGreaterThan(0);
    expect(() => groupQuestItems(guide)).not.toThrow();

    const problems = [];
    const triggerKeys = ['getItems', 'giveItems', 'killTargets', 'arriveLocations'];
    function checkText(path, text) {
      if (text && markup.test(text)) problems.push({ path, text });
    }
    function visit(step, path) {
      for (const key of ['text', 'note', 'chat', 'shortHeadline']) checkText(path + '.' + key, step[key]);
      if (!Object.hasOwn(labels, step.actionType) || labels[step.actionType] !== step.actionLabel ||
          (step.text?.trim() && !step.shortHeadline?.trim()) || !Array.isArray(step.chatSteps) ||
          triggerKeys.some(key => !Array.isArray(step.triggers?.[key]))) {
        problems.push({ path, invalidMetadata: step.text });
      }
      const subs = step.sub || step.subs || [];
      // Exercise every possible current substep, including windows past the first four.
      for (let index = 0; index <= subs.length; index++) {
        const { rows } = overlaySubRows(subs, k => k < index, 4);
        for (const row of rows) checkText(path + '.overlay', row.chat);
      }
      subs.forEach((sub, i) => visit(sub, path + '.sub[' + i + ']'));
    }
    guide.sections.forEach(section => {
      section.needed.forEach((line, i) => checkText(section.title + '.needed[' + i + ']', line));
      section.steps.forEach((step, i) => visit(step, section.title + '.steps[' + i + ']'));
    });
    expect(problems).toEqual([]);
  });
});

// These assertions intentionally expose content loss even when the parsed text
// has no visible markup. Revisions and complete inputs are in quests-corpus.json.
function guideFor(quest) {
  return parseQuickGuide(corpus.find(entry => entry.quest === quest).wikitext);
}

it('keeps the Dragon Slayer maze key and its accompanying recommended equipment', () => {
  const { needed } = guideFor('Dragon Slayer').sections.find(s => s.needed.some(line => line.includes('Maze key')));
  expect(needed.join(' ')).toContain('2 backpack spaces');
});

it('renders Recipe for Disaster QuestIcon display text and retains the destination', () => {
  const subs = guideFor('Recipe for Disaster').sections.flatMap(s => s.steps.flatMap(step => step.sub));
  const sub = subs.find(s => s.links?.some(l => l.page.endsWith('Goblin Generals/Quick guide')));
  expect(sub?.text).toBe('Goblin Generals');
});

it('keeps the final Recipe for Disaster instruction out of the item checklist', () => {
  const guide = guideFor('Recipe for Disaster');
  expect(Object.values(groupQuestItems(guide)).flat().join(' ')).not.toContain('Start the last subquest');
});

it('retains the Shield of Arrav quick-guide destination in the Dimension of Disaster table', () => {
  const { steps } = guideFor('Dimension of Disaster').sections.find(s => s.title === 'Subquests');
  const row = steps.flatMap(s => s.sub).find(s => s.text.startsWith('Shield of Arrav'));
  expect(row?.links?.map(link => link.page) || []).toContain('Dimension of Disaster: Shield of Arrav/Quick guide');
});

it('retains the Dimension of Disaster replay-guide pointer from its Main template', () => {
  const guide = guideFor('Dimension of Disaster');
  const replay = guide.sections.find(section => section.title === 'Replay guide');
  expect(JSON.stringify(replay || {})).toContain('Dimension of Disaster/Replay guide');
});
