/**
 * main.js — orchestrates companion API, persistent state, parsers, Alt1 engines,
 * navigation/teleport intelligence, global hotkeys, TTS, and deutan-safe UI views.
 */
import { createApiClient, wikiStatusMessage } from './api.js';
import {
  createStore,
  decodeProgress,
  describeProgressKeys,
  encodeProgress,
  mergeProgress,
} from './storage.js';
import {
  PATHWAY_TITLE,
  bestStepForCaption,
  enrichStep,
  floorPrefForLocale,
  floorText,
  guideDisplayName,
  normHeading,
  normName,
  parseFullGuideImages,
  parseOptimalOrder,
  parsePathwayGuide,
  parseQuestDetails,
  parseQuickGuide,
  parseTimelineOrder,
} from './parser/wikitext.js';
import {
  TASK_AREAS,
  canDoNow,
  computeQuestEligibility,
  parseRmLevels,
  parseRmPayload,
  parseTaskSet,
  parseTaskTitle,
  reqLabel,
  reqState,
  stepKey,
  subCascadeAllowed,
  subKey,
  taskAreaPage,
  taskTitle,
  tierCounts,
  tierGuide,
} from './parser/tasks.js';
import {
  NON_ITEMS,
  groupQuestItems,
  locationLockNote,
  parseRecipe,
  parseShopRows,
  questLockNote,
} from './parser/items.js';
import {
  allOptionsMatched,
  assistAvailable,
  assistTargets,
  autoTickBlockedBySubs,
  bestChainMatch,
  bestOptionFor,
  chatGotItem,
  chatMatchesStepTrigger,
  convoObserve,
  countMatchedCandidates,
  createAssistEngine,
  dialogTitleConflicts,
  highlightShapes,
  lastMatchableCand,
  matchOptions,
  matchedCandIndex,
  measureOptionButton,
  npcNamesForText,
  optTextScore,
  requiredConversations,
  scaleHintText,
  stepGetNames,
} from './alt1/assist.js';
import {
  createOverlayController,
  overlayCardPos,
  overlaySubRows,
  renderOverlayCard,
} from './alt1/overlay.js';
import { createBackpackScanner, currentItemNames } from './alt1/backpack.js';
import { runDiagnostics, saveCapture } from './alt1/diagnostics.js';
import { computeStepNavigation } from './alt1/directionHelper.js';
import { createQuestEventWatcher, detectQuestEventFromLine } from './alt1/autoQuestDetect.js';
import { matchJournalObjective } from './alt1/progressEngine.js';
import { createWatchdogBridge } from './alt1/watchdogBridge.js';
import { compileWatchdogEnvelope, resolveStepCoords } from './watchdog/compiler.js';
import { buildPrerequisiteChain, recommendNextQuests } from './quest/planner.js';
import { buildRuneQlQuery, buildShoppingList, extractPrepItems } from './prep/bankPrep.js';
import { createVisionBridge } from './bridge/visionBridge.js';
import { createHomeView } from './ui/homeView.js';
import { createGuideView } from './ui/guideView.js';
import { createMapPanel } from './ui/mapPanel.js';
import { createSettingsModal } from './ui/settingsModal.js';

const INDEX_TTL_MS = 7 * 24 * 3600 * 1000;
const GUIDE_TTL_MS = 7 * 24 * 3600 * 1000;
const ORDER_TTL_MS = 7 * 24 * 3600 * 1000;
const RM_TTL_MS = 30 * 60 * 1000;
const FULLIMG_TTL_MS = 7 * 24 * 3600 * 1000;
const WIKI_BASE = 'https://runescape.wiki/w/';
const hasOwn = Object.prototype.hasOwnProperty;

function inAlt1() {
  return typeof globalThis.alt1 !== 'undefined';
}

function isTypingTarget(el) {
  if (!el) return false;
  const tag = (el.tagName || '').toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || !!el.isContentEditable;
}

function reqStateBool(state) {
  if (state === 'met' || state === true) return true;
  if (state === 'unmet' || state === false) return false;
  return undefined;
}

export async function bootApp(options = {}) {
  const api = options.api || createApiClient(options.baseUrl || '');
  const store = options.store || createStore(api);

  // Live session state
  let activeView = 'home'; // 'home' | 'guide'
  let activeTab = 'quests'; // 'quests' | 'tasks'
  let questIndex = [];
  let optimalRank = null;
  let timelineRank = null;
  let questReqs = null;
  let rmStatuses = null;
  let rmEligible = null;
  let rmLevels = null;
  let rmQuestPoints = null;
  let syncState = { state: 'idle', message: '' };
  let indexStatus = 'loading quest list from the wiki…';
  let companionHealth = null;
  let closeHotkeys = null;

  // Area task sets cache in memory
  const taskSets = Object.create(null);
  const taskLoading = Object.create(null);
  const taskErrors = Object.create(null);

  // Active quest/task guide state
  let guide = null;
  let flatSteps = [];
  let isLoadingGuide = false;
  let guideStatus = '';
  let scanStatus = '';
  let scanning = false;
  let lastScanResults = null;
  let lastTelemetry = null;
  let lastAutoDecision = null;
  let visionOption = null;
  let bridgeStatus = null;
  let watchdogStatus = null;
  let wikiSyncTimer = null;
  let activeCoords = Object.create(null);
  let watchdogSummary = null;
  let geShopping = null;
  let activeGePrices = null;
  let geReqGen = 0;
  let activeGoalPlan = null;
  let goalPlanGen = 0;
  const prefetchedTitles = new Set();
  let lastSpokenKey = null;
  let openQuestToken = 0;
  let scanGen = 0;
  let itemPopupGen = 0;
  let questWatcher = null;

  // DOM roots
  const homeEl = document.getElementById('view-home');
  const guideEl = document.getElementById('view-guide');
  const mapEl = document.getElementById('map-drawer');
  const settingsEl = document.getElementById('settings-modal');
  const itemPopupEl = document.getElementById('item-popup');
  const alt1BannerEl = document.getElementById('alt1-banner');
  const addToAlt1El = document.getElementById('addtoalt1');
  const companionBarEl = document.getElementById('companion-bar');
  const companionLabelEl = document.getElementById('companion-label');
  const companionDetailEl = document.getElementById('companion-detail');

  // --- helpers ---

  function applyAppearance(prefs) {
    const p = prefs || store.getPrefs();
    document.documentElement.setAttribute('data-theme', p.theme || 'dark');
    const scale = Math.max(80, Math.min(160, Number(p.appScale) || 100));
    document.documentElement.style.setProperty('--app-font-scale', String(scale / 100));
  }

  function updateCompanionBar() {
    if (!companionBarEl) return;
    if (companionHealth && companionHealth.ok) {
      companionBarEl.setAttribute('data-state', 'connected');
      if (companionLabelEl) companionLabelEl.textContent = 'companion · live';
      if (companionDetailEl) {
        const bits = [];
        if (companionHealth.visionAvailable) bits.push('vision');
        if (companionHealth.hotkeysConnected) bits.push('hotkeys');
        if (companionHealth.ttsAvailable) bits.push('gemini tts');
        else bits.push('speech');
        companionDetailEl.textContent = bits.join(' · ') || '127.0.0.1';
      }
    } else {
      companionBarEl.setAttribute('data-state', 'offline');
      if (companionLabelEl) companionLabelEl.textContent = 'standalone · browser only';
      if (companionDetailEl) companionDetailEl.textContent = 'run start-bespoke.ps1 for sync + hotkeys';
    }
  }

  function isStepDone(step) {
    if (!guide || !step) return false;
    return !!store.getProgress(guide.title).done[stepKey(step)];
  }

  function isSubDone(step, subIdx) {
    if (!guide || !step) return false;
    return !!store.getProgress(guide.title).done[subKey(step, subIdx)];
  }

  function currentStep() {
    for (let i = 0; i < flatSteps.length; i++) {
      if (!isStepDone(flatSteps[i])) return flatSteps[i];
    }
    return null;
  }

  function currentStepIndex() {
    for (let i = 0; i < flatSteps.length; i++) {
      if (!isStepDone(flatSteps[i])) return i;
    }
    return flatSteps.length ? -1 : 0;
  }

  function nextUnfinishedStep(afterStep) {
    if (!afterStep) return null;
    const idx = flatSteps.indexOf(afterStep);
    if (idx < 0) return null;
    for (let i = idx + 1; i < flatSteps.length; i++) {
      if (!isStepDone(flatSteps[i])) return flatSteps[i];
    }
    return null;
  }

  function allStepsDone() {
    return flatSteps.length > 0 && flatSteps.every(isStepDone);
  }

  function questDoneCounts(title) {
    const p = store.getState().progress[title];
    if (!p || !p.done) return { done: 0, total: 0 };
    const cached = store.getCache('guides', title, Infinity);
    const total = cached && cached.sections
      ? cached.sections.reduce((acc, s) => acc + (s.steps ? s.steps.length : 0), 0)
      : 0;
    const done = Object.keys(p.done).filter((k) => p.done[k] && k.split(':').length <= 2).length;
    return { done: total ? Math.min(done, total) : done, total };
  }

  function isQuestCompletedAnywhere(title, name) {
    const nk = normName(name || guideDisplayName(title));
    if (rmStatuses && rmStatuses[nk] === 'COMPLETED') return true;
    const counts = questDoneCounts(title);
    return counts.total > 0 && counts.done >= counts.total;
  }

  function findNextQuestSuggestion() {
    const queue = store.getQueue();
    for (const qTitle of queue) {
      if (guide && qTitle === guide.title) continue;
      const item = questIndex.find((q) => q.title === qTitle);
      const qName = item ? item.name : guideDisplayName(qTitle);
      if (!isQuestCompletedAnywhere(qTitle, qName)) {
        return { title: qTitle, name: qName };
      }
    }
    if (optimalRank && questIndex.length) {
      const candidates = questIndex
        .filter((q) => (!guide || q.title !== guide.title))
        .filter((q) => {
          if (isQuestCompletedAnywhere(q.title, q.name)) return false;
          const nk = normName(q.name);
          const st = rmStatuses ? rmStatuses[nk] : null;
          if (rmEligible && hasOwn.call(rmEligible, nk) && !canDoNow(st, rmEligible[nk])) return false;
          return hasOwn.call(optimalRank, nk);
        })
        .sort((a, b) => (optimalRank[normName(a.name)] ?? 99999) - (optimalRank[normName(b.name)] ?? 99999));
      if (candidates.length) return { title: candidates[0].title, name: candidates[0].name };
    }
    return null;
  }

  function hydrateFlatSteps(parsed) {
    const steps = [];
    let prevStep = null;
    (parsed.sections || []).forEach((sec, si) => {
      sec.steps = (sec.steps || []).map((rawStep, sti) => {
        const s = rawStep.actionType ? { ...rawStep } : enrichStep(rawStep);
        s.sectionIndex = si;
        s.stepIndex = sti;
        s.key = stepKey(s);
        const subs = s.subs || s.sub || [];
        s.subs = subs;
        s.sub = subs;
        s.navigation = computeStepNavigation(s, prevStep);
        if (s.navigation && s.navigation.summaryLine && !s.navSummary) {
          s.navSummary = s.navigation.summaryLine;
        }
        steps.push(s);
        prevStep = s;
        return s;
      });
    });
    return steps;
  }

  function buildHomeModel() {
    const prefs = store.getPrefs();
    const queue = store.getQueue();
    const queueSet = new Set(queue);
    const rawLast = store.getLastQuest();
    const lastTitle = typeof rawLast === 'string' && rawLast.trim() ? rawLast : null;

    const quests = questIndex.map((q) => {
      const nk = normName(q.name);
      const rm = rmStatuses && hasOwn.call(rmStatuses, nk) ? rmStatuses[nk] : null;
      const hasElig = !!(rmEligible && hasOwn.call(rmEligible, nk));
      const elig = hasElig ? !!rmEligible[nk] : null;
      const counts = questDoneCounts(q.title);
      let status = null;
      if (rm === 'COMPLETED' || (counts.total > 0 && counts.done >= counts.total)) status = 'done';
      else if (rm === 'STARTED' || counts.done > 0) status = 'started';
      else if (elig === true) status = 'ready';
      else if (rmStatuses && hasElig && elig === false) status = 'locked';
      return {
        title: q.title,
        name: q.name,
        status,
        done: counts.done,
        total: counts.total,
        queued: queueSet.has(q.title),
        canDo: rmStatuses && hasElig ? canDoNow(rm, elig) : undefined,
        optimalRank: optimalRank && hasOwn.call(optimalRank, nk) ? optimalRank[nk] : undefined,
        timelineRank: timelineRank && hasOwn.call(timelineRank, nk) ? timelineRank[nk] : undefined,
      };
    });

    // Include Efficient Ironman Pathway at top when not already present
    if (!quests.some((q) => q.title === PATHWAY_TITLE)) {
      const pwCounts = questDoneCounts(PATHWAY_TITLE);
      quests.unshift({
        title: PATHWAY_TITLE,
        name: 'Efficient Ironman Pathway',
        status: pwCounts.done > 0 ? 'started' : null,
        done: pwCounts.done,
        total: pwCounts.total,
        queued: queueSet.has(PATHWAY_TITLE),
        canDo: undefined,
        meta: 'special guide',
      });
    }

    let lastQuest = null;
    if (lastTitle) {
      const counts = questDoneCounts(lastTitle);
      lastQuest = {
        title: lastTitle,
        name: guideDisplayName(lastTitle),
        done: counts.done,
        total: counts.total,
      };
    }

    const prog = store.getState().progress;
    const areas = TASK_AREAS.map((area) => {
      const set = taskSets[area.name];
      const tiers = area.tiers.map((tName) => {
        const tData = set && set.tiers ? set.tiers.find((t) => t.name === tName) : null;
        if (!tData) return { name: tName, done: 0, total: 0 };
        const counts = tierCounts(tData, prog, area.name);
        const tKey = taskTitle(area.name, tName);
        const doneMap = (prog[tKey] && prog[tKey].done) || {};
        return {
          name: tName,
          done: counts.done,
          total: counts.total,
          tasks: (tData.tasks || []).map((tk) => ({
            name: tk.name,
            description: tk.description,
            done: !!(doneMap['a' + tk.id] || doneMap[tk.id]),
          })),
        };
      });
      const done = tiers.reduce((acc, t) => acc + t.done, 0);
      const total = tiers.reduce((acc, t) => acc + t.total, 0);
      return {
        name: area.name,
        loaded: !!set,
        loading: !!taskLoading[area.name],
        error: taskErrors[area.name] || '',
        done,
        total,
        tiers,
      };
    });

    const inProgressCards = quests
      .filter((q) => q.status === 'started' && q.title !== PATHWAY_TITLE && q.title !== lastTitle)
      .slice(0, 3)
      .map((q) => ({ title: q.title, name: q.name, done: q.done, total: q.total }));

    const recommendations = (rmStatuses && rmEligible && questIndex.length)
      ? recommendNextQuests({
          questIndex,
          questReqs: questReqs || {},
          statuses: rmStatuses,
          eligible: rmEligible,
          optimalRank: optimalRank || {},
          limit: 3,
        }).filter((r) => r.title !== lastTitle)
      : [];

    return {
      tab: activeTab,
      rsn: prefs.rsn || '',
      sync: syncState,
      companion: { connected: !!(companionHealth && companionHealth.ok) },
      filters: prefs,
      lastQuest,
      inProgressCards,
      recommendations,
      goalPlan: activeGoalPlan,
      queue: queue.map((title) => {
        const counts = questDoneCounts(title);
        return { title, name: guideDisplayName(title), done: counts.done, total: counts.total };
      }),
      quests,
      areas,
      status: indexStatus,
    };
  }

  function buildGuideModel() {
    if (!guide) return null;
    const prefs = store.getPrefs();
    const prog = store.getProgress(guide.title);
    const taskMeta = guide.tasks && typeof guide.tasks === 'object' ? guide.tasks : null;

    // Clone sections with live done flags for clean UI rendering
    const sections = (guide.sections || []).map((sec) => ({
      ...sec,
      images: (sec.images || []).map((im) => ({
        ...im,
        src: im.src || (im.file ? api.wikiFileUrl(im.file) : ''),
      })),
      steps: (sec.steps || []).map((st) => {
        const subs = (st.subs || st.sub || []).map((sb, k) => ({
          ...sb,
          done: isSubDone(st, k),
        }));
        const taskReqs = st.task && st.task.reqs
          ? st.task.reqs.map((r) => ({
              text: reqLabel(r),
              met: reqStateBool(reqState(r, rmLevels, rmStatuses, rmQuestPoints)),
            }))
          : null;
        return {
          ...st,
          done: isStepDone(st),
          subs,
          sub: subs,
          images: (st.images || []).map((im) => ({
            ...im,
            src: im.src || (im.file ? api.wikiFileUrl(im.file) : ''),
          })),
          task: st.task ? { ...st.task, reqs: taskReqs || st.task.reqs } : undefined,
        };
      }),
    }));

    const itemGroups = guide.tasks ? null : groupQuestItems(guide);
    const taskItems = taskMeta && Array.isArray(taskMeta.items) && taskMeta.items.length
      ? taskMeta.items.map((it) => {
          const text = typeof it === 'string' ? it : (it.text || it.name || '');
          return { name: text, group: 'required', plain: true };
        }).filter((it) => it.name)
      : undefined;

    const rawReqs = (taskMeta && taskMeta.requirements) || guide.requirements || null;
    const requirements = rawReqs && rawReqs.length
      ? rawReqs.map((r) => ({
          text: reqLabel(r),
          met: reqStateBool(reqState(r, rmLevels, rmStatuses, rmQuestPoints)),
        }))
      : null;

    const wikiPage = guide.tasks
      ? taskAreaPage(parseTaskTitle(guide.title)?.area || '')
      : guide.title.replace(/\/Quick guide$/, '');

    const prepExtracted = guide.tasks ? null : extractPrepItems(guide, prog.items || {});
    return {
      title: guide.title,
      name: guide.name || guideDisplayName(guide.title),
      wikiUrl: WIKI_BASE + encodeURIComponent(wikiPage.replace(/ /g, '_')),
      isTasks: !!guide.tasks,
      loading: isLoadingGuide,
      sections,
      currentIndex: currentStepIndex(),
      compactMode: !!prefs.compactMode,
      overlayOn: overlay.isRunning(),
      assistOn: assist.isRunning(),
      autoOn: assist.isRunning() && !!prefs.autoOn,
      visionOn: visionBridge.isRunning(),
      visionAvailable: Boolean(companionHealth && companionHealth.visionAvailable),
      visionOption,
      lastAutoDecision,
      bridgeStatus: mergedBridgeStatus(),
      watchdogSummary,
      prepMissingCount: prepExtracted ? prepExtracted.missing.length : undefined,
      geShopping,
      overlayPos: prefs.overlayPos || 'tc',
      overlayFree: {
        fx: prefs.overlayFreeX !== undefined ? prefs.overlayFreeX : 0.5,
        fy: prefs.overlayFreeY !== undefined ? prefs.overlayFreeY : 0.05,
      },
      items: taskItems,
      itemGroups,
      checkedItems: prog.items || {},
      requirements,
      rewards: (taskMeta && taskMeta.rewards) || guide.rewards || null,
      claim: (taskMeta && taskMeta.claim) || guide.claim || '',
      canScan: inAlt1() && !!globalThis.alt1?.permissionPixel && !guide.tasks,
      scanning,
      scanStatus,
      note: store.getNote(guide.title),
      nextQuest: allStepsDone() ? findNextQuestSuggestion() : null,
      ttsAvailable: true,
      status: guideStatus,
    };
  }

  function renderActiveView() {
    if (activeView === 'home') {
      homeView.render(buildHomeModel());
    } else if (guide) {
      guideView.render(buildGuideModel());
      if (lastTelemetry) guideView.updateAssistTelemetry(lastTelemetry);
      if (lastScanResults) guideView.updateScanResults(lastScanResults, scanStatus);
    }
  }

  function paintSettingsOverlayPreview() {
    const canvas = settingsModal.getOverlayPreviewCanvas();
    if (!canvas) return;
    const prefs = store.getPrefs();
    const hasOpenGuide = !!(guide && flatSteps.length);
    const sampleStep = (hasOpenGuide && currentStep()) || enrichStep({
      text: 'Talk to Duke Horacio on the 1st floor of Lumbridge Castle to begin.',
      chat: '1 Have you any quests for me? / 2 Yes, I accept.',
      maps: [{ x: 3210, y: 3220, plane: 1, mapId: -1 }],
      sub: [
        { text: 'Ask about the mysterious talisman.' },
        { text: 'Receive the air talisman from the Duke.' },
      ],
    });
    const sampleNext = (hasOpenGuide && nextUnfinishedStep(sampleStep)) || enrichStep({
      text: 'Teleport to Wizards\' Tower using Draynor Lodestone and speak with Sedridor.',
    });
    const doneCount = hasOpenGuide ? flatSteps.filter(isStepDone).length : 3;
    const totalCount = hasOpenGuide ? flatSteps.length : 12;
    const scalePct = Math.max(100, Math.min(200, Number(prefs.overlayScale) || 100));
    try {
      const card = renderOverlayCard(sampleStep, sampleNext, doneCount, totalCount, {
        prefs,
        guide: (hasOpenGuide && guide) || { name: 'Rune Mysteries', sections: [{ needed: ['Air talisman'] }] },
        canvas,
        telemetry: lastTelemetry || { running: true, auto: true, state: 'matched', chainIndex: 0 },
        isSubDone: hasOpenGuide ? isSubDone : (_, idx) => idx === 0,
      });
      // Give the preview canvas a visible CSS width proportional to overlayScale
      const baseCssW = 280;
      canvas.style.width = Math.round(baseCssW * (scalePct / 100)) + 'px';
      if (card && card.width && card.height) {
        canvas.style.height = 'auto';
      }
    } catch { /* canvas unavailable in headless jsdom */ }
  }

  function speakCurrentStep(force = false) {
    const prefs = store.getPrefs();
    if (!force && !prefs.voiceEnabled) return;
    const step = currentStep();
    if (!step || !step.text) return;
    const key = stepKey(step);
    if (!force && key === lastSpokenKey) return;
    lastSpokenKey = key;
    const spoken = step.chat
      ? `${step.shortHeadline || step.text}. Chat options: ${step.chat.replace(/\s*\/\s*/g, ', then ')}`
      : (step.shortHeadline || step.text);
    api.speakText(spoken, { rate: prefs.voiceRate || 1.1 }).catch(() => {});
  }

  function showView(view) {
    if (activeView === 'guide' && view !== 'guide') {
      if (typeof guideView.flushPendingNote === 'function') guideView.flushPendingNote();
    }
    activeView = view;
    if (homeEl) homeEl.classList.toggle('hidden', view !== 'home');
    if (guideEl) guideEl.classList.toggle('hidden', view !== 'guide');
    if (view === 'home') {
      openQuestToken++;
      scanGen++;
      itemPopupGen++;
      scanning = false;
      isLoadingGuide = false;
      mapPanel.close();
      guideView.hideItemPopup();
      overlay.stop();
      assist.stop();
      watchdogBridge.stop();
      visionBridge.stop();
      stopWikiSyncPoll();
      visionOption = null;
      lastAutoDecision = null;
    }
    renderActiveView();
  }

  // --- Alt1 engines & Vision Bridge ---

  function mergedBridgeStatus() {
    const st = visionBridge ? visionBridge.getState() : null;
    const wd = watchdogBridge ? watchdogBridge.getState() : watchdogStatus;
    const sig = assist && typeof assist.getSignals === 'function' ? assist.getSignals() : null;
    const dlog = assist && typeof assist.getDecisionLog === 'function' ? assist.getDecisionLog() : [];
    const base = st || bridgeStatus || { running: false, busy: false, calls: 0, advances: 0, avgLatencyMs: 0, lastReason: '', lastScreenType: '', recentLog: [] };
    const wdLog = Array.isArray(wd && wd.recentLog) ? wd.recentLog.map((e) => ({
      ts: e.at,
      source: 'watchdog',
      confidence: 1,
      reason: e.reason,
      advanced: !!e.advanced,
    })) : [];
    const mergedLog = [
      ...(Array.isArray(base.recentLog) ? base.recentLog : []),
      ...wdLog,
      ...dlog.map((d) => ({
        ts: d.ts,
        source: d.source,
        confidence: d.confidence,
        reason: d.reason,
        skippedCount: d.skippedCount || 0,
      })),
    ].sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, 12);
    return {
      ...base,
      watchdog: wd || { running: false, active: false, packets: 0, advances: 0 },
      alt1: sig ? { dialog: !!sig.dialogFound, chat: !!sig.chatFound } : undefined,
      recentLog: mergedLog,
    };
  }

  function pushBridgeUiUpdate() {
    if (activeView === 'guide' && typeof guideView.updateBridgeState === 'function') {
      guideView.updateBridgeState({
        visionOn: visionBridge.isRunning(),
        visionAvailable: Boolean(companionHealth && companionHealth.visionAvailable),
        visionOption,
        lastAutoDecision,
        bridgeStatus: mergedBridgeStatus(),
      });
    }
  }

  const backpack = createBackpackScanner({
    itemIconUrl: (name) => api.itemIconUrl(name),
    getPrefs: () => store.getPrefs(),
  });

  const overlay = createOverlayController({
    getGuide: () => guide,
    getFlatSteps: () => flatSteps,
    currentStep,
    getNextStep: () => nextUnfinishedStep(currentStep()),
    isDone: isStepDone,
    isSubDone,
    getPrefs: () => store.getPrefs(),
    getTelemetry: () => {
      const vState = visionBridge ? visionBridge.getState() : null;
      const wState = watchdogBridge ? watchdogBridge.getState() : watchdogStatus;
      return {
        ...(lastTelemetry || { running: false, auto: false, state: 'paused' }),
        visionActive: !!(vState && vState.active),
        watchdogRunning: !!(wState && wState.running),
        watchdogActive: !!(wState && wState.active),
        visionOption,
      };
    },
  });

  function setStepDoneInternal(step, done, fromAuto = false) {
    if (!guide || !step) return;
    const sk = stepKey(step);
    const keys = [sk];
    (step.subs || []).forEach((_, k) => keys.push(subKey(step, k)));
    store.setStepsDoneBulk(guide.title, keys, done);
    const finishedNow = done && allStepsDone();
    const hasSubs = Array.isArray(step.subs) && step.subs.length > 0;
    if (!finishedNow && !hasSubs && activeView === 'guide' && typeof guideView.patchSteps === 'function') {
      guideView.patchSteps({ steps: [{ key: sk, done }], currentIndex: currentStepIndex() });
    } else {
      renderActiveView();
    }
    if (overlay.isRunning()) overlay.paint();
    if (done) {
      if (fromAuto) overlay.flash(finishedNow ? '✓ Quest complete!' : '✓ Auto-ticked', 'ok');
      if (finishedNow) onQuestFinished();
      else speakCurrentStep(false);
    }
  }

  function setSubDoneInternal(step, subIdx, done) {
    if (!guide || !step) return;
    store.setStepDone(guide.title, subKey(step, subIdx), done);
    const subs = step.subs || [];
    const allSubs = subs.length > 0 && subs.every((_, k) => isSubDone(step, k));
    if (allSubs && subCascadeAllowed(step)) {
      store.setStepDone(guide.title, stepKey(step), true);
    } else if (!done) {
      store.setStepDone(guide.title, stepKey(step), false);
    }
    renderActiveView();
    if (overlay.isRunning()) overlay.paint();
    if (done && allStepsDone()) onQuestFinished();
  }

  function onQuestFinished() {
    if (!guide) return;
    const prefs = store.getPrefs();
    const next = findNextQuestSuggestion();
    guideStatus = next
      ? `✓ ${guide.name} complete! next up: ${next.name}`
      : `✓ ${guide.name} complete!`;
    renderActiveView();
    if (prefs.rsn && !guide.tasks) {
      syncRuneMetrics(prefs.rsn, true).catch(() => {});
    }
  }

  function markQuestComplete(decisionMeta = null) {
    if (!guide) return;
    const progDone = store.getProgress(guide.title).done || {};
    const changedKeys = [];
    flatSteps.forEach((s) => {
      const sk = stepKey(s);
      if (!progDone[sk]) changedKeys.push(sk);
      (s.subs || []).forEach((_, k) => {
        const subk = subKey(s, k);
        if (!progDone[subk]) changedKeys.push(subk);
      });
    });
    if (decisionMeta && changedKeys.length) {
      lastAutoDecision = {
        questTitle: guide.title,
        changedKeys,
        fromIdx: Math.max(0, currentStepIndex()),
        toIdx: flatSteps.length,
        source: decisionMeta.source || 'auto',
        confidence: typeof decisionMeta.confidence === 'number' ? decisionMeta.confidence : 1,
        reason: decisionMeta.reason || 'quest completed',
        skippedCount: 0,
        ts: Date.now(),
      };
    }
    if (changedKeys.length) store.setStepsDoneBulk(guide.title, changedKeys, true);
    renderActiveView();
    if (overlay.isRunning()) overlay.paint();
    onQuestFinished();
  }

  function handleCompletionChatLine(line) {
    if (!guide || guide.tasks) return;
    const ev = detectQuestEventFromLine(line, questIndex);
    if (ev && ev.kind === 'completed' && ev.questTitle) {
      if (ev.questTitle === guide.title || normName(ev.questName || '') === normName(guide.name || '')) {
        markQuestComplete();
      } else {
        guideStatus = `chat noticed "${ev.questName || ev.questTitle}" complete (active guide unchanged).`;
        renderActiveView();
      }
      return;
    }
    // Check direct active quest name mention when questIndex wasn't populated
    const activeNorm = normName(guide.name || guideDisplayName(guide.title));
    if (activeNorm && normName(line).includes(activeNorm)) {
      markQuestComplete();
    }
  }

  const assist = createAssistEngine({
    getGuide: () => guide,
    getQuestIndex: () => questIndex,
    getFlatSteps: () => flatSteps,
    isDone: isStepDone,
    currentStep,
    isSubDone,
    getAuto: () => !!store.getPrefs().autoOn,
    getGatherWatch: () => !!store.getPrefs().gatherWatch,
    getLookaheadAutoSkip: () => store.getPrefs().lookaheadAutoSkip !== false,
    getVisionHint: () => visionOption,
    getPrefs: () => store.getPrefs(),
    itemPresence: (name) => backpack.itemPresence(name),
    setItemChecked: (name, checked) => {
      if (guide) {
        store.setItemChecked(guide.title, name, checked);
        refreshGeShoppingFromPrices();
        renderActiveView();
      }
    },
    setDone: (step, done) => setStepDoneInternal(step, done, true),
    setSubDone: (step, k, done) => setSubDoneInternal(step, k, done),
    onAutoAdvance: (decision) => {
      if (!guide || !decision) return;
      const skipped = Array.isArray(decision.skippedSteps) ? decision.skippedSteps : [];
      const touched = skipped.slice();
      if (decision.ticked && decision.step) touched.push(decision.step);
      const changedKeys = [];
      touched.forEach((s) => {
        changedKeys.push(stepKey(s));
        (s.subs || []).forEach((_, k) => changedKeys.push(subKey(s, k)));
      });
      const firstTouched = touched.length ? touched[0] : decision.step;
      const fromIdx = firstTouched ? flatSteps.indexOf(firstTouched) : Math.max(0, currentStepIndex() - 1);
      const rawCur = currentStepIndex();
      const toIdx = rawCur >= 0 ? rawCur : flatSteps.length;
      lastAutoDecision = {
        questTitle: guide.title,
        changedKeys,
        fromIdx: fromIdx >= 0 ? fromIdx : 0,
        toIdx,
        source: decision.source || 'alt1-auto',
        confidence: typeof decision.confidence === 'number' ? decision.confidence : 0.95,
        reason: decision.reason || 'auto-progressed',
        skippedCount: skipped.length,
        ts: Date.now(),
      };
      if (visionBridge) visionBridge.reset(guide.name || guide.title);
      overlay.flash('⚡ ' + String(lastAutoDecision.reason).slice(0, 48), 'ok');
      pushBridgeUiUpdate();
    },
    markQuestComplete: (line) => {
      if (typeof line === 'string' && line.trim()) handleCompletionChatLine(line);
      else markQuestComplete();
    },
    onChatLines: (lines) => {
      if (!questWatcher || !Array.isArray(lines) || !lines.length) return;
      const events = questWatcher.read(lines);
      for (const ev of events) {
        if (ev.kind === 'started' && ev.questTitle) {
          if (guide && guide.title === ev.questTitle) continue;
          const view = activeView === 'guide' ? guideView : homeView;
          if (view && typeof view.showQuestSwitchBanner === 'function') {
            view.showQuestSwitchBanner(ev, (chosen) => {
              if (chosen && chosen.questTitle) openQuest(chosen.questTitle);
            });
          }
        }
      }
    },
    toast: (msg) => {
      guideStatus = msg;
      overlay.flash(msg, 'ok');
      renderActiveView();
    },
    onTelemetry: (tel) => {
      const prevMatched = lastTelemetry ? lastTelemetry.matchedOptionIdx : -1;
      const prevChain = lastTelemetry ? lastTelemetry.chainIndex : -1;
      lastTelemetry = tel;
      if (activeView === 'guide') guideView.updateAssistTelemetry(tel);
      if (overlay.isRunning() && (prevMatched !== tel.matchedOptionIdx || prevChain !== tel.chainIndex)) {
        overlay.paint();
      }
    },
  });

  function applyExternalAdvance(decision, flashPrefix = '⚡ Auto') {
    if (activeView !== 'guide' || !guide || guide.tasks || !decision) return;
    const curIdx = currentStepIndex();
    if (curIdx < 0) return;
    let targetIdx = Number(decision.targetIndex);
    if (!Number.isInteger(targetIdx)) return;
    // Validate large jumps against actual guide steps when journalObjective is provided
    if (targetIdx > curIdx + 6) {
      if (decision.journalObjective) {
        const jMatch = matchJournalObjective(flatSteps, curIdx, decision.journalObjective);
        if (jMatch && Number.isInteger(jMatch.stepIndex) && jMatch.stepIndex > curIdx) {
          targetIdx = jMatch.stepIndex;
        } else if (targetIdx >= flatSteps.length) {
          return; // refuse unverified out-of-range jump
        }
      } else {
        return;
      }
    }
    if (targetIdx <= curIdx || targetIdx > flatSteps.length) return;
    const toTick = flatSteps.slice(curIdx, targetIdx).filter((s) => !isStepDone(s));
    if (!toTick.length) return;
    const progDone = store.getProgress(guide.title).done || {};
    const changedKeys = [];
    toTick.forEach((s) => {
      const sk = stepKey(s);
      if (!progDone[sk]) changedKeys.push(sk);
      (s.subs || []).forEach((_, k) => {
        const subk = subKey(s, k);
        if (!progDone[subk]) changedKeys.push(subk);
      });
    });
    if (!changedKeys.length) return;
    store.setStepsDoneBulk(guide.title, changedKeys, true);
    const rawAfter = currentStepIndex();
    lastAutoDecision = {
      questTitle: guide.title,
      changedKeys,
      fromIdx: curIdx,
      toIdx: rawAfter >= 0 ? rawAfter : flatSteps.length,
      source: decision.source || 'vision-bridge',
      confidence: typeof decision.confidence === 'number' ? decision.confidence : 0.85,
      reason: decision.reason || 'screen state advanced',
      skippedCount: Math.max(0, toTick.length - 1),
      ts: Date.now(),
    };
    visionOption = null;
    renderActiveView();
    if (overlay.isRunning()) overlay.paint();
    overlay.flash(flashPrefix + ': ' + String(lastAutoDecision.reason).slice(0, 44), 'ok');
    if (allStepsDone()) onQuestFinished();
    else speakCurrentStep(false);
  }

  const watchdogBridge = createWatchdogBridge({
    getGuide: () => (guide && !guide.tasks ? guide : null),
    getFlatSteps: () => flatSteps,
    getCurrentIndex: currentStepIndex,
    isDone: isStepDone,
    getPrefs: () => store.getPrefs(),
    onAdvance(decision) {
      if (!store.getPrefs().autoOn) return;
      applyExternalAdvance(decision, '⚡ Watchdog');
    },
    onQuestComplete(reason) {
      if (activeView !== 'guide' || !guide || guide.tasks || !store.getPrefs().autoOn) return;
      markQuestComplete({
        source: 'watchdog',
        confidence: 1,
        reason: reason || 'Watchdog detected quest completion',
      });
    },
    onStatusChange(st) {
      watchdogStatus = st;
      pushBridgeUiUpdate();
    },
  });

  async function copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try { await navigator.clipboard.writeText(text); return true; } catch { /* fallback below */ }
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch { return false; }
  }

  function collectCoordLookupNames(steps) {
    const out = [];
    const seen = new Set();
    const push = (raw) => {
      const clean = String(raw || '').trim();
      if (clean.length < 3 || seen.has(clean.toLowerCase())) return;
      seen.add(clean.toLowerCase());
      out.push(clean);
    };
    for (const s of steps || []) {
      if (!s || (Array.isArray(s.maps) && s.maps.length)) continue;
      for (const n of s.npcNames || []) {
        push(n);
        if (out.length >= 30) return out;
      }
    }
    // Second pass: resolve linked NPC/location pages on steps that still lack maps (e.g. "kill [[Sir Leye]]", "[[White Knights' Castle]]").
    for (const s of steps || []) {
      if (!s || (Array.isArray(s.maps) && s.maps.length)) continue;
      for (const l of s.links || []) {
        const page = String((l && l.page) || '').trim();
        if (!page || /^[a-z]/.test(page)) continue;
        push(page);
        if (out.length >= 30) return out;
      }
    }
    return out;
  }

  function refreshWatchdogSummary() {
    if (!guide || guide.tasks || !flatSteps.length) {
      watchdogSummary = null;
      return;
    }
    const c = compileWatchdogEnvelope(guide.name || guide.title, flatSteps, {
      resolvedCoords: activeCoords,
      includeToasts: true,
      includeObjectMarkers: true,
      includeArmedAlert: true,
      includeShortestPath: false,
      currentStepIndex: Math.max(0, currentStepIndex()),
      toastAscii: true,
    });
    watchdogSummary = {
      triggers: c.counts.total,
      coords: c.counts.location,
      inv: c.counts.itemGain + c.counts.itemLoss,
      tiles: c.counts.objectMarker,
    };
  }

  async function hydrateQuestCoords(targetGuide, steps, token) {
    if (!targetGuide || targetGuide.tasks || !api.isCompanionAvailable()) return;
    const names = collectCoordLookupNames(steps);
    if (!names.length) return;
    const res = await api.resolveCoords(names);
    if (token !== openQuestToken || activeView !== 'guide' || !guide || guide.title !== targetGuide.title) return;
    if (!res || !res.ok || !res.coords) return;
    activeCoords = res.coords;
    const hits = resolveStepCoords(flatSteps, activeCoords);
    let updatedSteps = 0;
    let prevStep = null;
    for (let i = 0; i < flatSteps.length; i++) {
      const s = flatSteps[i];
      const hit = hits[i];
      if (s && (!s.maps || !s.maps.length) && hit && hit.coord) {
        s.maps = [{ x: hit.coord.x, y: hit.coord.z, plane: hit.coord.level, caption: hit.place, resolved: true }];
        s.navigation = computeStepNavigation(s, prevStep);
        if (s.navigation && s.navigation.summaryLine) s.navSummary = s.navigation.summaryLine;
        updatedSteps++;
      }
      prevStep = s;
    }
    refreshWatchdogSummary();
    if (updatedSteps > 0) renderActiveView();
    else pushBridgeUiUpdate();
  }

  async function copyWatchdogPack() {
    if (activeView !== 'guide' || !guide || guide.tasks || !flatSteps.length) return false;
    const myToken = openQuestToken;
    const targetTitle = guide.title;
    const isStale = () => myToken !== openQuestToken || activeView !== 'guide' || !guide || guide.title !== targetTitle;
    const WATCHDOG_MAX_BYTES = 9999;
    // If background coord resolution hasn't landed yet, give it a brief window so resolved NPC coords are included.
    if (api.isCompanionAvailable() && Object.keys(activeCoords).length === 0) {
      const names = collectCoordLookupNames(flatSteps);
      if (names.length) {
        try {
          const res = await Promise.race([
            api.resolveCoords(names),
            new Promise((r) => setTimeout(() => r(null), 1200)),
          ]);
          if (isStale()) return false;
          if (res && res.ok && res.coords) activeCoords = res.coords;
        } catch { /* proceed with native maps */ }
      }
    }
    if (isStale()) return false;
    const compiled = compileWatchdogEnvelope(guide.name || guide.title, flatSteps, {
      resolvedCoords: activeCoords,
      includeToasts: true,
      includeObjectMarkers: true,
      includeArmedAlert: true,
      includeShortestPath: false,
      currentStepIndex: Math.max(0, currentStepIndex()),
      toastAscii: true,
    });
    if (!compiled.triggers.length) {
      guideStatus = 'no Watchdog triggers found for this guide.';
      renderActiveView();
      return false;
    }
    let token = JSON.stringify(compiled.envelope);
    let byteLen = new TextEncoder().encode(token).length;
    let format = 'json';
    let emittedCount = compiled.counts.total;
    if (api.isCompanionAvailable()) {
      const packed = await api.packWatchdog(compiled.envelope);
      if (isStale()) return false;
      if (packed && packed.ok && packed.token) {
        token = packed.token;
        byteLen = new TextEncoder().encode(token).length;
        format = packed.format || 'wd1';
        if (typeof packed.emittedCount === 'number') emittedCount = packed.emittedCount;
      } else {
        guideStatus = 'companion failed to compress Watchdog pack: ' + ((packed && packed.error) || 'unknown error');
        overlay.flash('Watchdog pack error', 'warn');
        renderActiveView();
        return false;
      }
    }
    if (byteLen > WATCHDOG_MAX_BYTES) {
      guideStatus = `Watchdog pack is ${(byteLen / 1024).toFixed(1)} KB uncompressed (limit 9.9 KB) — start the localhost companion for WD1 compression.`;
      overlay.flash('Companion needed for WD1 pack', 'warn');
      renderActiveView();
      return false;
    }
    const copied = await copyTextToClipboard(token);
    if (isStale()) return false;
    const kb = (byteLen / 1024).toFixed(1);
    const coordCount = compiled.counts.location;
    const tileCount = compiled.counts.objectMarker || 0;
    const summary = `${emittedCount} alerts (${coordCount} coords · ${tileCount} 3d tiles · ${compiled.counts.toast || 0} toasts) · ${kb} KB ${format.toUpperCase()}`;
    guideStatus = copied
      ? `Watchdog 3D pack copied (${summary}) — in RS3: Watchdog → Import → Ctrl+V → Import.`
      : `Watchdog pack built (${summary}), but clipboard copy failed.`;
    const prefs = store.getPrefs();
    if (copied && inAlt1() && prefs.autoOn && prefs.watchdogBridge !== false && !watchdogBridge.isRunning()) {
      watchdogBridge.start();
    }
    overlay.flash(copied ? `⚡ Watchdog 3D copied (${tileCount} tiles)` : 'Watchdog copy failed', copied ? 'ok' : 'warn');
    renderActiveView();
    return copied;
  }

  async function copyBankQuery() {
    if (activeView !== 'guide' || !guide || guide.tasks) return false;
    const myToken = openQuestToken;
    const targetTitle = guide.title;
    const prog = store.getProgress(targetTitle);
    const extracted = extractPrepItems(guide, prog.items || {});
    const targetItems = extracted.missing.length ? extracted.missing : extracted.all;
    if (!targetItems.length) {
      guideStatus = 'no prep items listed for this quest.';
      renderActiveView();
      return false;
    }
    const query = buildRuneQlQuery(targetItems);
    if (!query) return false;
    const copied = await copyTextToClipboard(query);
    if (myToken !== openQuestToken || activeView !== 'guide' || !guide || guide.title !== targetTitle) return false;
    guideStatus = copied
      ? `bank search copied (${targetItems.length} items) — paste into RS3 Bank Search / RuneQL (Ctrl+V).`
      : 'bank search clipboard copy failed.';
    overlay.flash(copied ? `🏦 Bank query copied (${targetItems.length})` : 'Bank copy failed', copied ? 'ok' : 'warn');
    renderActiveView();
    return copied;
  }

  function refreshGeShoppingFromPrices() {
    if (!guide || guide.tasks || !activeGePrices) return;
    const prog = store.getProgress(guide.title);
    const extracted = extractPrepItems(guide, prog.items || {});
    geShopping = buildShoppingList(extracted.all, activeGePrices);
    if (activeView === 'guide' && typeof guideView.updateGeShopping === 'function') {
      guideView.updateGeShopping(geShopping);
    }
  }

  async function loadGePricesForGuide() {
    if (activeView !== 'guide' || !guide || guide.tasks) return null;
    const myToken = openQuestToken;
    const myGen = ++geReqGen;
    const targetTitle = guide.title;
    const prog = store.getProgress(targetTitle);
    const extracted = extractPrepItems(guide, prog.items || {});
    const items = extracted.all;
    if (!items.length) {
      activeGePrices = {};
      const empty = { rows: [], totalGp: 0, totalFormatted: '0 gp', tradeableCount: 0, untradeableCount: 0 };
      geShopping = empty;
      return empty;
    }
    const names = [...new Set(items.map((it) => it.dose || it.name).filter(Boolean))];
    const res = await api.fetchGePrices(names);
    if (myGen !== geReqGen || myToken !== openQuestToken || activeView !== 'guide' || !guide || guide.title !== targetTitle) return null;
    if (!res || !res.ok) {
      const errState = { error: (res && res.error) || 'could not load live GE prices (check companion)' };
      geShopping = errState;
      return errState;
    }
    activeGePrices = res.prices || {};
    const latestItems = extractPrepItems(guide, store.getProgress(targetTitle).items || {}).all;
    const list = buildShoppingList(latestItems, activeGePrices);
    geShopping = list;
    return list;
  }

  function prefetchTitleSilent(title) {
    if (!title || !api.isCompanionAvailable() || prefetchedTitles.has(title)) return;
    if (title === PATHWAY_TITLE || parseTaskTitle(title)) return;
    if (store.getCache('guides', title, GUIDE_TTL_MS)) {
      prefetchedTitles.add(title);
      return;
    }
    prefetchedTitles.add(title);
    api.prefetchGuides([title]);
  }

  async function planGoalQuest(name, title) {
    const queryName = String(name || (title ? guideDisplayName(title) : '') || '').trim();
    if (!queryName) return null;
    const myGen = ++goalPlanGen;
    await ensureQuestReqs(false);
    if (myGen !== goalPlanGen) return null;
    const chain = buildPrerequisiteChain(queryName, {
      questIndex,
      questReqs: questReqs || {},
      statuses: rmStatuses || {},
      levels: rmLevels || {},
    });
    if (!chain) {
      activeGoalPlan = { goal: queryName, error: 'could not find requirement data for ' + queryName };
      return activeGoalPlan;
    }
    activeGoalPlan = {
      goal: chain.target.name,
      alreadyDoneCount: chain.alreadyDoneCount,
      chain: chain.remainingQuests.map((q) => ({
        title: q.title,
        name: q.name,
        status: q.status === 'STARTED' ? 'started' : q.eligible === true ? 'ready' : q.eligible === null ? 'unknown' : 'locked',
        ready: q.eligible === true,
      })),
      skills: chain.missingSkills.map((s) => ({
        skill: s.skill,
        have: s.have,
        need: s.need,
      })),
    };
    return activeGoalPlan;
  }

  const visionBridge = createVisionBridge({
    api,
    getGuide: () => (guide && !guide.tasks ? guide : null),
    getFlatSteps: () => flatSteps,
    getCurrentIndex: currentStepIndex,
    isDone: isStepDone,
    getPrefs: () => store.getPrefs(),
    getAlt1Signals: () => (assist && typeof assist.getSignals === 'function' ? assist.getSignals() : {}),
    captureFrame: () => (assist && typeof assist.captureLastFrame === 'function' ? assist.captureLastFrame() : null),
    onAdvance(decision) {
      applyExternalAdvance(decision, '⚡ Vision');
    },
    onQuestComplete(reason) {
      if (activeView !== 'guide' || !guide || guide.tasks) return;
      markQuestComplete({
        source: 'vision-bridge',
        confidence: 0.95,
        reason: reason || 'quest completion banner detected',
      });
    },
    onVisionOption(opt) {
      const prevKey = visionOption ? `${visionOption.index}|${visionOption.text}` : '';
      const nextKey = opt ? `${opt.index}|${opt.text}` : '';
      visionOption = opt || null;
      if (prevKey !== nextKey) {
        pushBridgeUiUpdate();
        if (overlay.isRunning()) overlay.paint();
      }
    },
    onStatusChange(st) {
      const prevActive = bridgeStatus ? !!bridgeStatus.active : false;
      bridgeStatus = st;
      pushBridgeUiUpdate();
      if (overlay.isRunning() && prevActive !== !!(st && st.active)) {
        overlay.paint();
      }
    },
  });

  function toggleVision(explicit) {
    if (activeView !== 'guide' || !guide || guide.tasks) return false;
    const next = typeof explicit === 'boolean' ? explicit : !visionBridge.isRunning();
    if (next) {
      if (!companionHealth || !companionHealth.visionAvailable) {
        guideStatus = 'vision bridge needs localhost companion with GEMINI_API_KEY.';
        renderActiveView();
        return false;
      }
      store.updatePrefs({ visionBridge: true });
      visionBridge.start();
    } else {
      visionBridge.stop();
      visionOption = null;
      store.updatePrefs({ visionBridge: false });
    }
    renderActiveView();
    if (overlay.isRunning()) overlay.paint();
    return visionBridge.isRunning();
  }

  function undoAutoAdvance(decision) {
    if (activeView !== 'guide' || !guide) return false;
    const d = decision || lastAutoDecision;
    if (!d) return undoStep(false);
    if (d.questTitle && d.questTitle !== guide.title) return false;
    if (Array.isArray(d.changedKeys) && d.changedKeys.length) {
      store.setStepsDoneBulk(guide.title, d.changedKeys, false);
    } else if (typeof d.fromIdx === 'number' && d.fromIdx >= 0 && d.fromIdx < flatSteps.length) {
      const endIdx = typeof d.toIdx === 'number' && d.toIdx > d.fromIdx
        ? Math.min(flatSteps.length, d.toIdx)
        : d.fromIdx + 1;
      const keys = [];
      for (let i = d.fromIdx; i < endIdx; i++) {
        const s = flatSteps[i];
        if (!s) continue;
        keys.push(stepKey(s));
        (s.subs || []).forEach((_, k) => keys.push(subKey(s, k)));
      }
      store.setStepsDoneBulk(guide.title, keys, false);
    } else {
      return undoStep(false);
    }
    lastAutoDecision = null;
    visionOption = null;
    // Do NOT clear watchdogBridge's dedupe map here: the 4s marker may still be visible on screen.
    visionBridge.reset(guide.name || guide.title);
    renderActiveView();
    if (overlay.isRunning()) overlay.paint();
    overlay.flash('◀ Auto-advance undone', 'warn');
    return true;
  }

  // --- Step & hotkey actions ---

  function advanceStep(fromHotkey = false) {
    if (activeView !== 'guide' || !guide) return false;
    const cur = currentStep();
    if (!cur) return false;
    setStepDoneInternal(cur, true, false);
    if (fromHotkey) {
      overlay.flash(allStepsDone() ? '✓ Quest complete!' : '✓ Step done', 'ok');
    }
    return true;
  }

  function undoStep(fromHotkey = false) {
    if (activeView !== 'guide' || !guide) return false;
    for (let i = flatSteps.length - 1; i >= 0; i--) {
      if (isStepDone(flatSteps[i])) {
        setStepDoneInternal(flatSteps[i], false, false);
        if (fromHotkey) overlay.flash('◀ Step undone', 'warn');
        return true;
      }
    }
    return false;
  }

  function toggleOverlay(explicit) {
    if (activeView !== 'guide' || !guide) return false;
    const next = typeof explicit === 'boolean' ? explicit : !overlay.isRunning();
    if (next) {
      if (!inAlt1() || !globalThis.alt1?.permissionOverlay) {
        guideStatus = 'overlay needs alt1 with overlay permission.';
        renderActiveView();
        return false;
      }
      overlay.start();
    } else {
      overlay.stop();
    }
    store.updatePrefs({ overlayOn: overlay.isRunning() });
    renderActiveView();
    return overlay.isRunning();
  }

  function toggleAssist(explicit) {
    if (activeView !== 'guide' || !guide || guide.tasks) return false;
    const next = typeof explicit === 'boolean' ? explicit : !assist.isRunning();
    if (next) {
      if (!assistAvailable()) {
        guideStatus = 'assist needs alt1 with pixel and overlay permissions.';
        renderActiveView();
        return false;
      }
      assist.start();
    } else {
      assist.stop();
      if (store.getPrefs().autoOn) {
        assist.setAuto(false);
        store.updatePrefs({ autoOn: false });
      }
    }
    store.updatePrefs({ assistOn: assist.isRunning() });
    renderActiveView();
    return assist.isRunning();
  }

  function toggleAuto(explicit) {
    if (activeView !== 'guide' || !guide || guide.tasks) return false;
    const next = typeof explicit === 'boolean' ? explicit : !store.getPrefs().autoOn;
    if (next && !assist.isRunning()) {
      if (!toggleAssist(true)) return false;
    }
    assist.setAuto(next);
    if (next && inAlt1() && !guide.tasks) watchdogBridge.start();
    else watchdogBridge.stop();
    store.updatePrefs({ autoOn: next });
    renderActiveView();
    return next;
  }

  async function runBackpackScan() {
    if (activeView !== 'guide' || !guide || guide.tasks || scanning) return;
    const scanTitle = guide.title;
    const myScanGen = ++scanGen;
    const items = currentItemNames(guide);
    if (!items.length) {
      scanStatus = 'this guide lists no linked items to scan.';
      renderActiveView();
      return;
    }
    if (!inAlt1() || !globalThis.alt1?.permissionPixel) {
      scanStatus = 'backpack scanning needs alt1 with pixel permission.';
      renderActiveView();
      return;
    }
    scanning = true;
    scanStatus = 'scanning backpack…';
    renderActiveView();
    try {
      const results = await backpack.scan(items, false);
      if (myScanGen !== scanGen || activeView !== 'guide' || !guide || guide.title !== scanTitle) return;
      lastScanResults = results;
      let okCount = 0;
      results.forEach((r) => {
        if (r.state === 'ok') {
          okCount++;
          store.setItemChecked(scanTitle, r.name, true);
        }
      });
      refreshGeShoppingFromPrices();
      scanStatus = `${okCount}/${items.length} spotted on screen`;
      guideView.updateScanResults(results, scanStatus);
      overlay.flash(`Backpack: ${okCount}/${items.length} ready`, okCount === items.length ? 'ok' : 'warn');
    } catch (err) {
      if (myScanGen !== scanGen || activeView !== 'guide' || !guide || guide.title !== scanTitle) return;
      scanStatus = err && err.message ? err.message : 'backpack scan failed.';
    } finally {
      if (myScanGen === scanGen) {
        scanning = false;
        if (activeView === 'guide' && guide && guide.title === scanTitle) renderActiveView();
      }
    }
  }

  function handleGlobalHotkey(action) {
    if (activeView !== 'guide' || !guide) return;
    switch (action) {
      case 'next':
        advanceStep(true);
        break;
      case 'back':
        undoStep(true);
        break;
      case 'toggle_overlay':
        toggleOverlay();
        break;
      case 'toggle_assist':
        toggleAssist();
        break;
      case 'toggle_auto':
        toggleAuto();
        break;
      case 'toggle_map': {
        if (mapPanel.isOpen()) {
          const cur = currentStep();
          if (cur && cur.maps && cur.maps.length > 1) mapPanel.nextPin();
          else mapPanel.close();
        } else {
          const cur = currentStep();
          if (cur && cur.maps && cur.maps.length) {
            mapPanel.open(cur.maps, 0, cur.shortHeadline || cur.text);
          }
        }
        break;
      }
      case 'speak_step':
        speakCurrentStep(true);
        break;
      case 'scan_backpack':
        runBackpackScan();
        break;
      default:
        break;
    }
  }

  function applyWikiSyncData(ws, allowAutoComplete = false, requestedRsn = null) {
    if (!ws || !ws.ok || !ws.quests) return false;
    // Drop stale in-flight responses if the user switched characters.
    const activeRsn = String(store.getPrefs().rsn || '').trim().toLowerCase();
    if (requestedRsn && activeRsn && activeRsn !== String(requestedRsn).trim().toLowerCase()) {
      return false;
    }
    let changed = false;
    let activeCompletedInPayload = false;
    const activeNk = guide && !guide.tasks ? normName(guide.name || guideDisplayName(guide.title)) : null;
    if (!rmStatuses) rmStatuses = Object.create(null);
    for (const [qName, state] of Object.entries(ws.quests)) {
      const nk = normName(qName);
      if (!nk) continue;
      const mapped = state === 2 ? 'COMPLETED' : state === 1 ? 'STARTED' : 'NOT_STARTED';
      if (activeNk && nk === activeNk && state === 2) activeCompletedInPayload = true;
      if (rmStatuses[nk] !== mapped) {
        rmStatuses[nk] = mapped;
        changed = true;
      }
    }
    if (ws.levels && typeof ws.levels === 'object') {
      if (!rmLevels) rmLevels = Object.create(null);
      for (const [skill, lvl] of Object.entries(ws.levels)) {
        const n = Number(lvl);
        if (Number.isFinite(n) && n > 0) rmLevels[skill.toLowerCase()] = n;
      }
    }
    if (allowAutoComplete && activeCompletedInPayload && activeView === 'guide' && guide && !guide.tasks && !allStepsDone()) {
      markQuestComplete({
        source: 'wikisync',
        confidence: 1,
        reason: `WikiSync confirmed ${guide.name || guide.title} completed`,
      });
      return true;
    }
    return changed;
  }

  function stopWikiSyncPoll() {
    if (wikiSyncTimer) {
      clearInterval(wikiSyncTimer);
      wikiSyncTimer = null;
    }
  }

  function startWikiSyncPoll() {
    stopWikiSyncPoll();
    const rsn = String(store.getPrefs().rsn || '').trim();
    if (!rsn) return;
    wikiSyncTimer = setInterval(() => {
      if (activeView !== 'guide' || !guide || guide.tasks) return;
      const name = String(store.getPrefs().rsn || '').trim();
      if (!name) return;
      api.syncWikiSync(name, { force: false }).then((ws) => {
        if (applyWikiSyncData(ws, true, name) && activeView === 'guide') renderActiveView();
      }).catch(() => {});
    }, 30000);
  }

  async function ensureQuestReqs(force = false) {
    if (!force && questReqs) return questReqs;
    if (!force) {
      const cached = store.getCache('orders', 'quest-reqs', ORDER_TTL_MS);
      if (cached && Object.keys(cached).length) {
        questReqs = cached;
        return questReqs;
      }
    }
    try {
      const res = await api.fetchQuestReqs({ force });
      if (res && res.ok && res.reqs && Object.keys(res.reqs).length) {
        questReqs = res.reqs;
        store.setCache('orders', 'quest-reqs', questReqs);
        return questReqs;
      }
    } catch { /* ignore */ }
    return questReqs;
  }

  function recomputeEligibilityFromWikiSync() {
    if (!rmStatuses || !questReqs) return false;
    const computed = computeQuestEligibility(questReqs, rmStatuses, rmLevels, questIndex.map((q) => q.name));
    if (!computed) return false;
    rmEligible = computed;
    return true;
  }

  // --- Data loaders ---

  async function syncRuneMetrics(rsn, force = false) {
    const name = String(rsn || '').trim();
    if (!name) return;
    store.updatePrefs({ rsn: name });

    if (!force) {
      const cached = store.getCache('runemetrics', name.toLowerCase(), RM_TTL_MS);
      if (cached && cached.statuses) {
        rmStatuses = cached.statuses;
        rmEligible = cached.eligible || null;
        rmQuestPoints = cached.questPoints ?? null;
        rmLevels = cached.levels || null;
        syncState = { state: 'ok', message: `synced ${name} (cached)` };
        renderActiveView();
        // Refresh live WikiSync quietly and fill eligibility from wiki quest requirements if missing.
        api.syncWikiSync(name, { force: false }).then(async (ws) => {
          const updated = applyWikiSyncData(ws, false, name);
          let eligUpdated = false;
          if (!rmEligible && ws && ws.ok && ws.quests && Object.keys(ws.quests).length) {
            await ensureQuestReqs(false);
            eligUpdated = recomputeEligibilityFromWikiSync();
            if (eligUpdated) {
              store.setCache('runemetrics', name.toLowerCase(), {
                statuses: rmStatuses, eligible: rmEligible, questPoints: rmQuestPoints, levels: rmLevels,
              });
            }
          }
          if (updated || eligUpdated) renderActiveView();
        }).catch(() => {});
        return;
      }
    }

    syncState = { state: 'syncing', message: `syncing ${name}…` };
    renderActiveView();
    // WikiSync-first: live official plugin (sync.runescape.wiki) works reliably while RuneMetrics is often down/private.
    // Only fall back to RuneMetrics when WikiSync has no quest data for this character.
    let ws = null;
    try { ws = await api.syncWikiSync(name, { force }); } catch { ws = null; }
    const wsHasQuests = !!(ws && ws.ok && ws.quests && Object.keys(ws.quests).length > 0);
    if (wsHasQuests) {
      rmStatuses = Object.create(null);
      rmEligible = null;
      rmQuestPoints = null;
      rmLevels = Object.create(null);
      applyWikiSyncData(ws, false, name);
      await ensureQuestReqs(false);
      recomputeEligibilityFromWikiSync();
      store.setCache('runemetrics', name.toLowerCase(), {
        statuses: rmStatuses,
        eligible: rmEligible,
        questPoints: rmQuestPoints,
        levels: rmLevels,
      });
      const doneCount = Object.values(rmStatuses).filter((s) => s === 'COMPLETED').length;
      const readyCount = rmEligible ? Object.keys(rmEligible).filter((k) => rmEligible[k] && rmStatuses[k] !== 'COMPLETED' && rmStatuses[k] !== 'STARTED').length : 0;
      const activeCount = Array.isArray(ws.inProgress) ? ws.inProgress.length : 0;
      syncState = { state: 'ok', message: `${name} · wikisync (${doneCount} done · ${activeCount} active${readyCount ? ` · ${readyCount} ready` : ''})` };
      homeView.showManualRmImport(false, name);
      renderActiveView();
      return;
    }

    try {
      const res = await api.syncRuneMetrics(name, { force });
      if (!res || !res.ok) {
        throw new Error((res && res.error) || 'WikiSync & RuneMetrics unavailable for this character');
      }
      const parsedQuests = parseRmPayload(
        typeof res.questsRaw === 'string' ? res.questsRaw : JSON.stringify(res.questsRaw || {})
      );
      if (!parsedQuests) {
        throw new Error('no quest data returned from WikiSync or RuneMetrics');
      }
      const levels = parseRmLevels(
        typeof res.profileRaw === 'string' ? res.profileRaw : JSON.stringify(res.profileRaw || {})
      );
      rmStatuses = parsedQuests.statuses;
      rmEligible = parsedQuests.eligible;
      rmQuestPoints = parsedQuests.questPoints;
      rmLevels = levels;
      applyWikiSyncData(ws, false, name);
      store.setCache('runemetrics', name.toLowerCase(), {
        statuses: rmStatuses,
        eligible: rmEligible,
        questPoints: rmQuestPoints,
        levels: rmLevels,
      });
      const doneCount = Object.values(rmStatuses).filter((s) => s === 'COMPLETED').length;
      syncState = { state: 'ok', message: `${name} · ${doneCount} quests · ${rmQuestPoints || 0} qp` };
      homeView.showManualRmImport(false, name);
    } catch (err) {
      syncState = { state: 'error', message: err && err.message ? err.message : 'sync failed' };
      if (!api.isCompanionAvailable()) {
        homeView.showManualRmImport(true, name);
      }
    }
    renderActiveView();
  }

  async function loadSortOrders() {
    const cachedOpt = store.getCache('orders', 'optimal', ORDER_TTL_MS);
    if (cachedOpt) optimalRank = cachedOpt;
    else {
      api.fetchTaskPageHtml('Quests/Strategy').then((html) => {
        const parsed = parseOptimalOrder(html);
        if (parsed) {
          optimalRank = parsed;
          store.setCache('orders', 'optimal', parsed);
          if (activeView === 'home') renderActiveView();
        }
      }).catch(() => {});
    }

    const cachedTl = store.getCache('orders', 'timeline', ORDER_TTL_MS);
    if (cachedTl) timelineRank = cachedTl;
    else {
      api.fetchTaskPageHtml('List of quests by timeline').then((html) => {
        const parsed = parseTimelineOrder(html);
        if (parsed) {
          timelineRank = parsed;
          store.setCache('orders', 'timeline', parsed);
          if (activeView === 'home') renderActiveView();
        }
      }).catch(() => {});
    }
  }

  async function loadTaskArea(areaName, force = false) {
    if (!force && taskSets[areaName]) return taskSets[areaName];
    if (!force) {
      const cached = store.getCache('tasks', areaName, INDEX_TTL_MS);
      if (cached) {
        if (!cached.area) cached.area = areaName;
        taskSets[areaName] = cached;
        if (activeView === 'home') renderActiveView();
        return cached;
      }
    }
    taskLoading[areaName] = true;
    taskErrors[areaName] = '';
    if (activeView === 'home') renderActiveView();
    try {
      const html = await api.fetchTaskPageHtml(taskAreaPage(areaName), { force });
      const parsed = parseTaskSet(html);
      parsed.area = areaName;
      taskSets[areaName] = parsed;
      store.setCache('tasks', areaName, parsed);
      return parsed;
    } catch (err) {
      taskErrors[areaName] = err && err.message ? err.message : 'failed to load area tasks';
      return null;
    } finally {
      taskLoading[areaName] = false;
      if (activeView === 'home') renderActiveView();
    }
  }

  async function enrichGuideExtras(targetGuide, token) {
    if (targetGuide.tasks || targetGuide.title === PATHWAY_TITLE) return;
    const baseName = targetGuide.title.replace(/\/Quick guide$/, '');

    // Quest details (authoritative required/recommended items)
    if (!targetGuide.details) {
      api.fetchGuideRaw(baseName).then((wt) => {
        if (token !== openQuestToken || activeView !== 'guide' || !guide || guide.title !== targetGuide.title) return;
        const details = parseQuestDetails(wt);
        guide.details = details;
        store.setCache('guides', guide.title, guide);
        renderActiveView();
      }).catch(() => {});
    }

    // Full guide images
    const cachedImg = store.getCache('fullimg', baseName, FULLIMG_TTL_MS);
    const applyImages = (imgMap) => {
      if (!imgMap || token !== openQuestToken || activeView !== 'guide' || !guide || guide.title !== targetGuide.title) return;
      let changed = false;
      guide.sections.forEach((sec) => {
        const key = normHeading(sec.title);
        const imgs = imgMap[key];
        if (!imgs || !imgs.length) return;
        const existing = new Set((sec.images || []).map((i) => i.file));
        sec.steps.forEach((st) => (st.images || []).forEach((i) => existing.add(i.file)));
        imgs.forEach((im) => {
          if (existing.has(im.file)) return;
          existing.add(im.file);
          const idx = im.caption ? bestStepForCaption(im.caption, sec.steps) : -1;
          if (idx >= 0) {
            sec.steps[idx].images = (sec.steps[idx].images || []).concat(im);
          } else {
            sec.images = (sec.images || []).concat(im);
          }
          changed = true;
        });
      });
      if (changed) renderActiveView();
    };

    if (cachedImg) {
      applyImages(cachedImg);
    } else {
      api.fetchGuideRaw(baseName).then((wt) => {
        const imgMap = parseFullGuideImages(wt);
        store.setCache('fullimg', baseName, imgMap);
        applyImages(imgMap);
      }).catch(() => {});
    }
  }

  async function openQuest(title, force = false) {
    if (activeView === 'guide' && typeof guideView.flushPendingNote === 'function') {
      guideView.flushPendingNote();
    }
    const token = ++openQuestToken;
    scanGen++;
    itemPopupGen++;
    scanning = false;
    isLoadingGuide = true;
    guideStatus = 'loading guide…';
    scanStatus = '';
    lastScanResults = null;
    lastAutoDecision = null;
    visionOption = null;
    activeCoords = Object.create(null);
    watchdogSummary = null;
    geShopping = null;
    activeGePrices = null;
    geReqGen++;
    lastSpokenKey = null;
    watchdogBridge.stop();
    watchdogBridge.reset();
    stopWikiSyncPoll();
    visionBridge.stop();
    visionBridge.reset(guideDisplayName(title));
    mapPanel.close();
    guideView.hideItemPopup();

    // Handle area task tier titles
    const tt = parseTaskTitle(title);
    if (tt) {
      assist.stop();
      visionBridge.stop();
      showView('guide');
      guide = { title, name: guideDisplayName(title), tasks: true, sections: [] };
      flatSteps = [];
      renderActiveView();
      const set = await loadTaskArea(tt.area, force);
      if (token !== openQuestToken || activeView !== 'guide') return;
      const g = set ? tierGuide(set, tt.tier, title) : null;
      isLoadingGuide = false;
      if (!g) {
        guideStatus = `could not load ${tt.area} ${tt.tier} tasks.`;
        renderActiveView();
        return;
      }
      guide = g;
      flatSteps = hydrateFlatSteps(guide);
      guideStatus = '';
      store.setLastQuest(title);
      renderActiveView();
      guideView.scrollToCurrent();
      if (store.getPrefs().autoArm && store.getPrefs().overlayOn && inAlt1() && globalThis.alt1?.permissionOverlay) {
        overlay.start();
        renderActiveView();
      }
      return;
    }

    showView('guide');
    guide = { title, name: guideDisplayName(title), sections: [] };
    flatSteps = [];
    renderActiveView();

    const prefs = store.getPrefs();
    const desiredFloorMode = prefs.floors || floorPrefForLocale();
    let parsed = !force ? store.getCache('guides', title, GUIDE_TTL_MS) : null;
    if (parsed && parsed.floorMode && parsed.floorMode !== desiredFloorMode) {
      parsed = null;
    }
    if (!parsed) {
      try {
        const wt = await api.fetchGuideRaw(title, { force });
        if (token !== openQuestToken || activeView !== 'guide') return;
        parsed = title === PATHWAY_TITLE
          ? parsePathwayGuide(wt)
          : parseQuickGuide(wt, { floorMode: desiredFloorMode });
        parsed.title = title;
        parsed.name = guideDisplayName(title);
        parsed.floorMode = desiredFloorMode;
        store.setCache('guides', title, parsed);
      } catch (err) {
        if (token !== openQuestToken || activeView !== 'guide') return;
        const stale = store.getCache('guides', title, Infinity);
        if (stale) {
          parsed = stale;
          guideStatus = 'wiki unreachable — showing cached copy.';
        } else {
          isLoadingGuide = false;
          guideStatus = (err && err.message) || 'failed to load guide from wiki.';
          renderActiveView();
          return;
        }
      }
    }

    isLoadingGuide = false;
    guide = parsed;
    flatSteps = hydrateFlatSteps(guide);
    refreshWatchdogSummary();
    if (guideStatus === 'loading guide…') guideStatus = '';
    store.setLastQuest(title);
    renderActiveView();
    guideView.scrollToCurrent();
    hydrateQuestCoords(guide, flatSteps, token).catch(() => {});

    // Auto-arm leaned-back modes inside Alt1 + Watchdog beacon listener + WikiSync poll
    let armed = false;
    if (prefs.autoArm && inAlt1()) {
      if (prefs.overlayOn && globalThis.alt1?.permissionOverlay) { overlay.start(); armed = true; }
      if ((prefs.assistOn || prefs.autoOn) && assistAvailable()) {
        assist.setAuto(!!prefs.autoOn);
        assist.start();
        armed = true;
      }
      if (prefs.autoOn && prefs.watchdogBridge !== false && !guide.tasks && globalThis.alt1?.permissionPixel) {
        watchdogBridge.start();
        armed = true;
      }
    }
    if (!guide.tasks) startWikiSyncPoll();
    if (prefs.autoArm && prefs.visionBridge && companionHealth && companionHealth.visionAvailable && !guide.tasks) {
      visionBridge.start();
      armed = true;
    }
    if (armed) renderActiveView();

    enrichGuideExtras(guide, token);
  }

  async function openItemInfo(pageName) {
    if (!pageName) return;
    const myPopupGen = ++itemPopupGen;
    const url = WIKI_BASE + encodeURIComponent(pageName.replace(/ /g, '_'));
    guideView.showItemPopup({ title: pageName, page: pageName, url, loading: true });
    try {
      const [extractData, wtData] = await Promise.all([
        api.wikiGet({ action: 'query', titles: pageName, prop: 'extracts|pageimages', exintro: '1', explaintext: '1', pithumbsize: '96', redirects: '1' }).catch(() => null),
        api.fetchGuideRaw(pageName).catch(() => ''),
      ]);
      if (myPopupGen !== itemPopupGen) return;
      const pages = extractData && extractData.query && extractData.query.pages ? Object.values(extractData.query.pages) : [];
      const page = pages[0] || {};
      const intro = page.extract ? page.extract.split('\n').filter(Boolean).slice(0, 2).join(' ') : '';
      const recipe = wtData ? parseRecipe(wtData) : null;
      const lock = intro ? questLockNote(intro) : null;
      const paragraphs = [];
      if (lock) paragraphs.push(lock);
      guideView.showItemPopup({
        title: page.title || pageName,
        page: pageName,
        url,
        image: (page.thumbnail && page.thumbnail.source) || api.itemIconUrl(pageName),
        intro: intro || 'Open the full RuneScape Wiki page for detailed obtain/buy steps.',
        paragraphs,
        recipe,
      });
    } catch (err) {
      if (myPopupGen !== itemPopupGen) return;
      guideView.showItemPopup({
        title: pageName,
        page: pageName,
        url,
        error: (err && err.message) || 'could not fetch item info from wiki.',
      });
    }
  }

  // --- UI component instances ---

  const mapPanel = createMapPanel(mapEl, {
    getFloorMode: () => store.getPrefs().floors || 'us',
  });

  const settingsModal = createSettingsModal(settingsEl, {
    applyAppearance: true,
    onChange(patch) {
      const prevFloors = store.getPrefs().floors;
      store.updatePrefs(patch);
      applyAppearance(store.getPrefs());
      if ('overlayOn' in patch && activeView === 'guide') toggleOverlay(patch.overlayOn);
      if ('assistOn' in patch && activeView === 'guide') toggleAssist(patch.assistOn);
      if ('autoOn' in patch || 'watchdogBridge' in patch) {
        const pNow = store.getPrefs();
        assist.setAuto(!!pNow.autoOn);
        if (activeView === 'guide' && guide && !guide.tasks && inAlt1() && globalThis.alt1?.permissionPixel && pNow.autoOn && pNow.watchdogBridge !== false) {
          watchdogBridge.start();
        } else {
          watchdogBridge.stop();
        }
      }
      if ('visionBridge' in patch && activeView === 'guide' && guide && !guide.tasks) {
        toggleVision(patch.visionBridge);
      }
      if ('visionIntervalMs' in patch && visionBridge.isRunning()) {
        visionBridge.stop();
        visionBridge.start();
      }
      if ('overlayScale' in patch || 'overlayBg' in patch) {
        if (overlay.isRunning()) overlay.paint();
        paintSettingsOverlayPreview();
      }
      if ('floors' in patch && patch.floors !== prevFloors && activeView === 'guide' && guide && !guide.tasks) {
        openQuest(guide.title, true);
      }
      renderActiveView();
    },
    onTestVoice() {
      const prefs = store.getPrefs();
      api.speakText('Talk to Duke Horacio on the first floor of Lumbridge Castle. Choose option 1.', {
        rate: prefs.voiceRate || 1.1,
      });
    },
    async onRetryCompanion() {
      companionHealth = await api.checkHealth();
      updateCompanionBar();
      if (companionHealth && companionHealth.ok) {
        if (typeof store.reconnect === 'function') await store.reconnect();
        if (!closeHotkeys) closeHotkeys = api.connectHotkeys(handleGlobalHotkey);
      }
      settingsModal.render({ companion: companionHealth, settings: store.getPrefs() });
      renderActiveView();
    },
    async onClearCache() {
      store.clearCaches();
      if (api.isCompanionAvailable()) await api.clearServerCache().catch(() => {});
      settingsModal.setStatus('cache cleared — reloading quest index…', 'ok');
      await loadQuestIndex(true);
    },
    onExportState() {
      return store.exportStateJson();
    },
    onImportState(text) {
      const trimmed = String(text || '').trim();
      if (!trimmed) {
        settingsModal.setStatus('paste a backup json or RS3QH1 code first.', 'warn');
        return;
      }
      if (trimmed.startsWith('RS3QH1:')) {
        const decoded = decodeProgress(trimmed);
        if (!decoded) {
          settingsModal.setStatus('invalid progress code.', 'error');
          return;
        }
        const changed = mergeProgress(store.getState().progress, decoded);
        store.updatePrefs({});
        settingsModal.setStatus(`imported progress for ${changed} quest(s).`, 'ok');
        renderActiveView();
        return;
      }
      let ok = false;
      try {
        ok = !!store.importStateJson(trimmed);
      } catch {
        ok = false;
      }
      settingsModal.setStatus(ok ? 'state backup imported.' : 'invalid json backup.', ok ? 'ok' : 'error');
      if (ok) {
        applyAppearance(store.getPrefs());
        renderActiveView();
      }
    },
    async onRunDiag() {
      settingsModal.setDiagReport('running diagnostics…');
      const report = await runDiagnostics({
        wikiGet: (params) => api.wikiGet(params),
        lastWikiError: api.getLastWikiError(),
        index: { list: questIndex, ts: Date.now() },
      });
      settingsModal.setDiagReport(report);
    },
    onSaveCapture() {
      saveCapture((msg) => settingsModal.setStatus(msg, 'ok'));
    },
  });

  function openSettings() {
    settingsModal.open({
      companion: companionHealth || { connected: false },
      settings: store.getPrefs(),
      bridgeStatus: mergedBridgeStatus(),
    });
    paintSettingsOverlayPreview();
  }

  const homeView = createHomeView(homeEl, {
    onOpenQuest: (title) => openQuest(title),
    onOpenTask: (area, tier) => openQuest(taskTitle(area, tier)),
    onHoverQuest: (title) => prefetchTitleSilent(title),
    onPlanGoal: (name, title) => planGoalQuest(name, title),
    onQueueChain(titles) {
      if (!Array.isArray(titles) || !titles.length) return;
      const chain = [...new Set(titles.filter(Boolean))];
      if (!chain.length) return;
      const chainSet = new Set(chain);
      const cur = store.getQueue();
      let insertAt = cur.length;
      for (let i = 0; i < cur.length; i++) {
        if (chainSet.has(cur[i])) {
          insertAt = i;
          break;
        }
      }
      const prefix = cur.slice(0, insertAt).filter((t) => !chainSet.has(t));
      const suffix = cur.slice(insertAt).filter((t) => !chainSet.has(t));
      store.setQueue([...prefix, ...chain, ...suffix]);
      renderActiveView();
    },
    onSyncRsn: (rsn, force) => syncRuneMetrics(rsn, force),
    onManualRmImport(jsonText) {
      const parsed = parseRmPayload(jsonText);
      if (!parsed) {
        syncState = { state: 'error', message: 'could not parse RuneMetrics JSON.' };
        renderActiveView();
        return;
      }
      rmStatuses = parsed.statuses;
      rmEligible = parsed.eligible;
      rmQuestPoints = parsed.questPoints;
      const rsn = store.getPrefs().rsn || 'manual';
      store.setCache('runemetrics', rsn.toLowerCase(), {
        statuses: rmStatuses,
        eligible: rmEligible,
        questPoints: rmQuestPoints,
        levels: rmLevels,
      });
      syncState = { state: 'ok', message: `imported ${Object.keys(rmStatuses).length} quests` };
      homeView.showManualRmImport(false, rsn);
      renderActiveView();
    },
    onToggleQueue(title) {
      store.toggleQueue(title);
      renderActiveView();
    },
    onMoveQueue(title, dir) {
      store.moveQueue(title, dir);
      renderActiveView();
    },
    onFilterChange(patch) {
      store.updatePrefs(patch);
      renderActiveView();
    },
    onOpenSettings: openSettings,
    async onLoadAllTasks() {
      for (const area of TASK_AREAS) {
        await loadTaskArea(area.name, false);
      }
    },
    onReloadArea: (areaName) => loadTaskArea(areaName, true),
    onSelectTab(tab) {
      activeTab = tab;
      if (tab === 'tasks') {
        const anyLoaded = TASK_AREAS.some((a) => !!taskSets[a.name]);
        if (!anyLoaded && TASK_AREAS.length) loadTaskArea(TASK_AREAS[0].name, false);
      }
      renderActiveView();
    },
  });

  const guideView = createGuideView(guideEl, {
    itemPopupEl,
    onBackHome() {
      showView('home');
    },
    onToggleStep(step, done) {
      setStepDoneInternal(step, done, false);
    },
    onToggleSub(step, subIdx, done) {
      setSubDoneInternal(step, subIdx, done);
    },
    onCompleteUpTo(targetStep, info) {
      if (!guide || !targetStep) return;
      const earlier = info && Array.isArray(info.steps)
        ? info.steps
        : flatSteps.slice(0, Math.max(0, flatSteps.indexOf(targetStep))).filter((s) => !isStepDone(s));
      if (!earlier.length) return;
      const keys = [];
      earlier.forEach((s) => {
        keys.push(stepKey(s));
        (s.subs || []).forEach((_, k) => keys.push(subKey(s, k)));
      });
      store.setStepsDoneBulk(guide.title, keys, true);
      renderActiveView();
      if (overlay.isRunning()) overlay.paint();
      overlay.flash(`✓ Ticked ${earlier.length} earlier steps`, 'ok');
      if (allStepsDone()) onQuestFinished();
      else speakCurrentStep(false);
    },
    onAdvance() {
      advanceStep(false);
    },
    onUndo() {
      undoStep(false);
    },
    onCompleteAll() {
      markQuestComplete();
    },
    onResetQuest() {
      if (!guide) return;
      store.clearQuestProgress(guide.title);
      guideStatus = '';
      lastScanResults = null;
      refreshGeShoppingFromPrices();
      renderActiveView();
      if (overlay.isRunning()) overlay.paint();
    },
    onToggleOverlay: () => toggleOverlay(),
    onToggleAssist: () => toggleAssist(),
    onToggleAuto: () => toggleAuto(),
    onToggleVision: () => toggleVision(),
    onCopyWatchdogPack: () => copyWatchdogPack(),
    onCopyBankQuery: () => copyBankQuery(),
    onLoadGePrices: () => loadGePricesForGuide(),
    onQueueNextQuest(title) {
      if (!title) return;
      if (!store.getQueue().includes(title)) store.toggleQueue(title);
      renderActiveView();
    },
    onScanVisionNow: () => {
      if (activeView === 'guide' && guide && !guide.tasks) {
        visionBridge.triggerNow(true);
      }
    },
    onUndoAutoAdvance: (decision) => undoAutoAdvance(decision),
    onToggleCompact() {
      store.updatePrefs({ compactMode: !store.getPrefs().compactMode });
      renderActiveView();
    },
    onSpeakCurrent: () => speakCurrentStep(true),
    onScanBackpack: () => runBackpackScan(),
    onToggleItem(name, checked) {
      if (!guide) return;
      store.setItemChecked(guide.title, name, checked);
      refreshGeShoppingFromPrices();
      renderActiveView();
    },
    onOpenMap(pins, activeIdx, title) {
      mapPanel.open(pins, activeIdx || 0, title || (guide && guide.name) || 'Map');
    },
    onOpenItemInfo: (pageName) => openItemInfo(pageName),
    onSaveNote(text, forTitle) {
      const target = forTitle || (guide && guide.title);
      if (!target) return;
      store.setNote(target, text);
    },
    onOpenSettings: openSettings,
    onOpenNextQueued(title) {
      if (title) openQuest(title);
    },
    onOverlayPosChange(pos) {
      store.updatePrefs({ overlayPos: pos });
      if (overlay.isRunning()) overlay.paint();
      renderActiveView();
    },
    onOverlayFreePos(fx, fy) {
      store.updatePrefs({ overlayPos: 'free', overlayFreeX: fx, overlayFreeY: fy });
      if (overlay.isRunning()) overlay.paint();
    },
  });

  // Invalidate pending item popup fetch when user closes popup via button/backdrop
  if (itemPopupEl) {
    itemPopupEl.addEventListener('click', (e) => {
      if (e.target === itemPopupEl || e.target.closest('.modal-close')) {
        itemPopupGen++;
      }
    });
  }

  // --- Quest Index loader ---

  async function loadQuestIndex(force = false) {
    if (!force) {
      const cached = store.getCache('index', 'quests', INDEX_TTL_MS);
      if (cached && cached.length) {
        questIndex = cached;
        indexStatus = '';
        questWatcher = createQuestEventWatcher(questIndex);
        renderActiveView();
        return questIndex;
      }
    }
    indexStatus = 'loading quest list from the wiki…';
    renderActiveView();
    try {
      const list = await api.fetchQuestIndex({ force });
      questIndex = list;
      indexStatus = '';
      store.setCache('index', 'quests', list);
      questWatcher = createQuestEventWatcher(questIndex);
    } catch (err) {
      const stale = store.getCache('index', 'quests', Infinity);
      if (stale && stale.length) {
        questIndex = stale;
        indexStatus = 'wiki unreachable — using cached quest list.';
      } else {
        indexStatus = ((err && err.message) || 'failed to load quest list.') + ' check connection & retry.';
      }
    }
    renderActiveView();
    return questIndex;
  }

  // --- Keyboard, teardown & Alt1 event wiring ---

  function isModalOpen() {
    const popupVisible = !!(itemPopupEl && !itemPopupEl.classList.contains('hidden'));
    const settingsOpen = !!(settingsModal.isOpen && settingsModal.isOpen());
    return popupVisible || settingsOpen;
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      if (itemPopupEl && !itemPopupEl.classList.contains('hidden')) {
        e.preventDefault();
        e.stopImmediatePropagation();
        itemPopupGen++;
        guideView.hideItemPopup();
        return;
      }
      if (settingsModal.isOpen && settingsModal.isOpen()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        settingsModal.close();
        return;
      }
      if (mapPanel.isOpen()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        mapPanel.close();
        return;
      }
      return;
    }
    // Never fire background home/guide shortcuts while a modal owns focus
    if (isModalOpen()) return;
    if (isTypingTarget(e.target)) return;
    if (e.key === '/' && activeView === 'home') {
      e.preventDefault();
      homeView.focusSearch();
    } else if (activeView === 'guide') {
      if ((e.altKey && e.key === 'ArrowRight') || e.key === ']') {
        e.preventDefault();
        advanceStep(false);
      } else if ((e.altKey && e.key === 'ArrowLeft') || e.key === '[') {
        e.preventDefault();
        undoStep(false);
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        handleGlobalHotkey('toggle_map');
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        speakCurrentStep(true);
      } else if (e.key === 'w' || e.key === 'W') {
        e.preventDefault();
        copyWatchdogPack();
      } else if (e.key === 'b' || e.key === 'B') {
        e.preventDefault();
        copyBankQuery();
      }
    }
  }
  // Capture phase ensures topmost modal owns Escape before child document listeners run
  document.addEventListener('keydown', onKeyDown, true);

  function flushAndTeardown(stopAll = false) {
    if (typeof guideView.flushPendingNote === 'function') guideView.flushPendingNote();
    if (typeof store.flush === 'function') store.flush().catch(() => {});
    if (stopAll) {
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pagehide', onPageHide);
      if (inAlt1()) window.removeEventListener('unload', onAlt1Unload);
      if (typeof closeHotkeys === 'function') { closeHotkeys(); closeHotkeys = null; }
      overlay.stop();
      assist.stop();
      watchdogBridge.stop();
      stopWikiSyncPoll();
      visionBridge.stop();
      if (typeof homeView.destroy === 'function') homeView.destroy();
      if (typeof guideView.destroy === 'function') guideView.destroy();
      if (typeof mapPanel.destroy === 'function') mapPanel.destroy();
      if (typeof settingsModal.destroy === 'function') settingsModal.destroy();
    }
  }

  function onPageHide() {
    flushAndTeardown(false);
  }
  function onAlt1Unload() {
    flushAndTeardown(true);
  }

  window.addEventListener('pagehide', onPageHide);

  if (inAlt1()) {
    try { globalThis.alt1.identifyAppUrl('./appconfig.json'); } catch { /* ignore */ }
    if (typeof globalThis.A1lib !== 'undefined' && typeof globalThis.A1lib.on === 'function') {
      globalThis.A1lib.on('alt1pressed', () => {
        if (activeView === 'guide') advanceStep(true);
      });
    }
    window.addEventListener('unload', onAlt1Unload);
  } else if (alt1BannerEl) {
    alt1BannerEl.classList.remove('hidden');
    if (addToAlt1El) {
      addToAlt1El.href = 'alt1://addapp/' + new URL('appconfig.json', window.location.href).href;
    }
  }

  // --- Boot sequence ---

  companionHealth = await api.checkHealth().catch(() => null);
  updateCompanionBar();
  await store.init();
  applyAppearance(store.getPrefs());

  if (companionHealth && companionHealth.ok) {
    closeHotkeys = api.connectHotkeys(handleGlobalHotkey);
  }

  // Deep link handling
  const params = new URLSearchParams(window.location.search);
  const tasksParam = params.get('tasks');
  const questParam = params.get('quest');

  renderActiveView();
  loadSortOrders();

  const prefs = store.getPrefs();
  if (prefs.rsn) {
    syncRuneMetrics(prefs.rsn, false).catch(() => {});
  }

  if (tasksParam) {
    const parts = tasksParam.split('/');
    const areaMatch = TASK_AREAS.find((a) => a.name.toLowerCase() === parts[0].trim().toLowerCase());
    activeTab = 'tasks';
    homeView.setTab('tasks');
    if (areaMatch && parts[1]) {
      const tierMatch = areaMatch.tiers.find((t) => t.toLowerCase() === parts[1].trim().toLowerCase());
      if (tierMatch) openQuest(taskTitle(areaMatch.name, tierMatch));
    }
  }

  await loadQuestIndex(false);

  if (questParam) {
    const lower = questParam.toLowerCase();
    const match = questIndex.find(
      (q) => q.name.toLowerCase() === lower || q.title.toLowerCase() === lower
    );
    if (match) await openQuest(match.title);
    else if (lower === PATHWAY_TITLE.toLowerCase() || /^pathway$/i.test(lower)) {
      await openQuest(PATHWAY_TITLE);
    }
  }

  // Expose rich debug & backwards-compatible test hook
  const apiSurface = {
    store,
    api,
    overlay,
    assist,
    watchdogBridge,
    copyWatchdogPack,
    compileWatchdogEnvelope,
    visionBridge,
    backpack,
    homeView,
    guideView,
    mapPanel,
    settingsModal,
    openQuest,
    advanceStep,
    undoStep,
    handleGlobalHotkey,
    getGuide: () => guide,
    getFlatSteps: () => flatSteps,
    getCurrentStep: currentStep,
    getQuestWatcher: () => questWatcher,
    destroy() {
      flushAndTeardown(true);
    },
    // Backwards-compatible pure exports for devtools / legacy checks
    matchOptions,
    parseQuickGuide,
    convoObserve,
    countMatchedCandidates,
    requiredConversations,
    lastMatchableCand,
    matchedCandIndex,
    encodeProgress,
    decodeProgress,
    mergeProgress,
    describeProgressKeys,
    assistTargets,
    npcNamesForText,
    dialogTitleConflicts,
    autoTickBlockedBySubs,
    stepGetNames,
    chatGotItem,
    chatMatchesStepTrigger,
    normName,
    normHeading,
    parseRmPayload,
    parseRmLevels,
    TASK_AREAS,
    taskTitle,
    parseTaskTitle,
    parseTaskSet,
    tierCounts,
    tierGuide,
    stepKey,
    guideDisplayName,
    reqState,
    reqLabel,
    canDoNow,
    parseQuestDetails,
    parseRecipe,
    parseShopRows,
    questLockNote,
    locationLockNote,
    parsePathwayGuide,
    parseFullGuideImages,
    bestStepForCaption,
    floorText,
    floorPrefForLocale,
    parseTimelineOrder,
    parseOptimalOrder,
    overlaySubRows,
    overlayCardPos,
    renderOverlayCard,
    highlightShapes,
    allOptionsMatched,
    measureOptionButton,
    scaleHintText,
    wikiStatusMessage,
    runDiagnostics,
    subCascadeAllowed,
    optTextScore,
    bestOptionFor,
    bestChainMatch,
    groupQuestItems,
    NON_ITEMS,
    enrichStep,
    computeStepNavigation,
  };
  globalThis.__rs3qh = apiSurface;
  return apiSurface;
}

// Auto-boot in real browser documents (skipped when imported in unit tests with __RS3QH_NO_AUTOBOOT__)
if (typeof document !== 'undefined' && !globalThis.__RS3QH_NO_AUTOBOOT__) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { bootApp(); });
  } else {
    bootApp();
  }
}
