const wiki = 'https://runescape.wiki/api.php';
const files = 'https://runescape.wiki/w/Special:FilePath/';

export function wikiStatusMessage(status) {
  if (status === 403) return 'runescape.wiki refused the request (HTTP 403). open the wiki in a browser to check network access.';
  if (status === 429) return 'runescape.wiki is rate-limiting requests (HTTP 429). retry in a minute.';
  if (status >= 500) return 'the wiki service is unavailable (HTTP ' + status + '). try again shortly.';
  return 'runescape.wiki answered with HTTP ' + status + '.';
}
async function fetchWithTimeout(url, opts = {}, timeoutMs = 30000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...opts, signal: controller.signal });
    if (!response.ok) {
      const detail = await response.json().catch(() => null);
      throw Object.assign(Error(detail?.error || 'HTTP ' + response.status), { status: response.status });
    }
    return await response.json();
  } finally { clearTimeout(timeout); }
}
function send(method, obj) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) };
}
export function createApiClient(baseUrl = '') {
  const endpoint = name => baseUrl.replace(/\/$/,'') + '/api/' + name;
  let health = null, lastWikiError = null, audio = null, context = null, speechId = 0;
  async function checkHealth() {
    try {
      const value = await fetchWithTimeout(endpoint('health'), {}, 2500);
      health = value?.ok && value?.companion ? value : null;
    } catch { health = null; }
    return health;
  }
  // Companion-only bridge routes never throw: callers poll them on timers.
  async function bridgeCall(name, opts, timeoutMs) {
    if (!health) return { ok: false, mode: 'offline' };
    try {
      const value = await fetchWithTimeout(endpoint(name), opts, timeoutMs);
      return value && typeof value === 'object' ? value : { ok: false, mode: 'error', error: 'empty response' };
    } catch (err) {
      return { ok: false, mode: err.status ? 'error' : 'offline', status: err.status || null, error: err.message };
    }
  }
  async function wikiGet(params, opts = {}) {
    const query = new URLSearchParams({ ...params, format: 'json' });
    try {
      let value;
      if (health) {
        if (opts.force) query.set('force','1');
        try { value = await fetchWithTimeout(endpoint('wiki?') + query); }
        catch (err) { if (err.status) throw err; await checkHealth(); }
      }
      if (!value) {
        query.delete('force');
        query.set('origin','*');
        value = await fetchWithTimeout(wiki + '?' + query);
      }
      if (value.error) throw Error(value.error.info || 'wiki error');
      lastWikiError = null;
      return value;
    } catch (err) {
      const msg = err.status ? wikiStatusMessage(err.status) : err.message;
      lastWikiError = { msg, at: Date.now() };
      throw Error(msg);
    }
  }
  async function lookup(route, field, names, opts) {
    const fallback = { ok: false, [field]: {} };
    if (!health || !Array.isArray(names) || !names.length) return fallback;
    try {
      const params = new URLSearchParams({ names: names.join('|') });
      if (opts?.force) params.set('force', '1');
      const value = await fetchWithTimeout(endpoint(route) + '?' + params, {}, 15000);
      return value?.ok && value[field] && typeof value[field] === 'object' ? value : fallback;
    } catch { return fallback; }
  }
  async function fetchQuestIndex(opts) {
    const list = [];
    let cmcontinue;
    do {
      const params = { action: 'query', list: 'categorymembers', cmtitle: 'Category:Quick guides', cmtype: 'page', cmlimit: '500' };
      if (cmcontinue) params.cmcontinue = cmcontinue;
      const data = await wikiGet(params,opts);
      for (const { title } of data.query.categorymembers) {
        if (title.endsWith('/Quick guide')) list.push({ title, name: title.slice(0,-12) });
      }
      cmcontinue = data.continue?.cmcontinue;
    } while (cmcontinue);
    return list.sort((a,b) => a.name.localeCompare(b.name));
  }
  async function parsePage(page, prop, opts) {
    const result = await wikiGet({ action:'parse', page, prop, redirects:'1' },opts);
    const content = result.parse?.[prop];
    if (typeof content === 'string') return content;
    if (typeof content?.['*'] === 'string') return content['*'];
    throw Error('the wiki returned no ' + prop + ' for ' + page);
  }
  function wikiFileUrl(file) {
    const encoded = encodeURIComponent(file.replace(/ /g,'_'));
    if (!health) return files + encoded;
    const src = endpoint('wiki-image?file=') + encoded;
    return /^https?:$/.test(globalThis.location?.protocol) ? new URL(src, globalThis.location.href).href : src;
  }
  function stopSpeaking() {
    speechId++;
    if (audio) { audio.pause(); audio = null; }
    if (context) { context.close().catch(() => {}); context = null; }
    globalThis.speechSynthesis?.cancel();
  }
  async function speakText(text, opts = {}) {
    stopSpeaking();
    const id = speechId;
    if (health?.ttsAvailable) {
      try {
        const result = await fetchWithTimeout(endpoint('tts'),send('POST',{ text, voice: opts.voice }));
        if (id !== speechId) return;
        if (result.mode === 'audio') {
          if (/audio\/(?:L16|pcm)/i.test(result.mimeType)) {
            context = new AudioContext();
            const ctx = context;
            const bytes = Uint8Array.from(atob(result.audioBase64), c => c.charCodeAt(0));
            const rate = Number(/rate=(\d+)/i.exec(result.mimeType)?.[1] || 24000);
            const buffer = ctx.createBuffer(1, Math.floor(bytes.length / 2), rate);
            const view = new DataView(bytes.buffer);
            const samples = buffer.getChannelData(0);
            for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i*2,true) / 32768;
            const source = ctx.createBufferSource();
            source.buffer = buffer;
            source.playbackRate.value = opts.rate ?? 1.1;
            source.connect(ctx.destination);
            await ctx.resume();
            if (id !== speechId) return;
            source.onended = () => { if (context === ctx) { context = null; ctx.close().catch(() => {}); } };
            source.start();
          } else {
            audio = new Audio('data:' + result.mimeType + ';base64,' + result.audioBase64);
            audio.playbackRate = opts.rate ?? 1.1;
            await audio.play();
          }
          return 'audio';
        }
      } catch { /* use platform speech */ }
    }
    if (id === speechId && globalThis.speechSynthesis && globalThis.SpeechSynthesisUtterance) {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = opts.rate ?? 1.1;
      speechSynthesis.speak(utterance);
      return 'browser_speech';
    }
    return null;
  }
  return {
    checkHealth, isCompanionAvailable: () => !!health, getHealth: () => health, wikiGet, fetchQuestIndex,
    fetchGuideRaw: (title,opts) => parsePage(title,'wikitext',opts),
    fetchTaskPageHtml: (page,opts) => parsePage(page,'text',opts),
    async syncRuneMetrics(rsn, opts = {}) {
      rsn = String(rsn ?? '').trim();
      if (!rsn) return { ok: false, error: 'enter a RuneScape character name.' };
      try {
        let result;
        if (health) {
          result = await fetchWithTimeout(endpoint('runemetrics?') + new URLSearchParams({ rsn, force: opts.force ? '1' : '0' }));
        } else {
          const base = 'https://apps.runescape.com/runemetrics/';
          const [questsRaw, profileRaw] = await Promise.all(['quests?user=', 'profile/profile?activities=0&user=']
            .map(path => fetchWithTimeout(base + path + encodeURIComponent(rsn))));
          result = { ok: true, rsn, questsRaw, profileRaw, fetchedAt: Date.now(), cached: false };
        }
        const error = result.questsRaw?.error || result.profileRaw?.error || (!result.ok && result.error);
        if (error) throw Error(error);
        if (!result.questsRaw?.quests?.length) throw Error('no quest data returned. check the character name and profile visibility.');
        return result;
      } catch (err) {
        const detail = /private|not.public/i.test(err.message) ? 'profile is private. enable public RuneMetrics access.' : err.message;
        return { ok: false, rsn, error: 'RuneMetrics for ' + rsn + ': ' + detail };
      }
    },
    wikiFileUrl, itemIconUrl: name => wikiFileUrl(name + '.png'), speakText, stopSpeaking,
    connectHotkeys(onAction) {
      if (!health || !globalThis.EventSource) return () => {};
      const source = new EventSource(endpoint('events'));
      // EventSource retries a dropped connection until close() is called.
      const handle = event => {
        let detail;
        try { detail = JSON.parse(event.data); } catch { return; }
        if (typeof detail?.action === 'string') onAction(detail.action, detail);
      };
      source.addEventListener('hotkey', handle);
      return () => { source.removeEventListener('hotkey', handle); source.close(); };
    },
    loadState: () => fetchWithTimeout(endpoint('state')),
    saveState: ({ caches, ...state }) => fetchWithTimeout(endpoint('state'),send('PUT',state)),
    clearServerCache: () => fetchWithTimeout(endpoint('cache/clear'), { method:'POST' }),
    wikiStatusMessage, getLastWikiError: () => lastWikiError,
    observeBridge: payload => bridgeCall('bridge/observe', send('POST', payload || {}), 14000),
    getBridgeStatus: () => bridgeCall('bridge/status', {}, 4000),
    resetBridge: questName => bridgeCall('bridge/reset', send('POST', { questName: questName || null }), 4000),
    captureWindowFrame: () => bridgeCall('bridge/frame', {}, 6000),
    packWatchdog: envelope => bridgeCall('watchdog/pack', send('POST', { envelope }), 6000),
    fetchQuestReqs: (opts = {}) => bridgeCall('quest-reqs' + (opts.force ? '?force=1' : ''), {}, 15000),
    resolveCoords: (names, opts) => lookup('coords', 'coords', names, opts),
    fetchGePrices: (names, opts) => lookup('ge-prices', 'prices', names, opts),
    prefetchGuides(titles) {
      if (!health || !Array.isArray(titles)) return;
      const guides = titles.filter(title => typeof title === 'string').slice(0, 5);
      if (guides.length) void bridgeCall('prefetch', send('POST', { titles: guides }), 4000);
    },
    async syncWikiSync(rsn, opts = {}) {
      rsn = String(rsn ?? '').trim();
      if (!rsn) return { ok: false, error: 'enter a RuneScape character name.' };
      try {
        if (health) {
          return await fetchWithTimeout(endpoint('wikisync?') + new URLSearchParams({ rsn, force: opts.force ? '1' : '0' }), {}, 8000);
        }
        const url = 'https://sync.runescape.wiki/runescape/player/' + encodeURIComponent(rsn) + '/STANDARD';
        const data = await fetchWithTimeout(url, {}, 8000);
        const quests = data?.quests || {};
        const inProgress = [], completed = [];
        for (const [name, state] of Object.entries(quests)) {
          if (state === 1) inProgress.push(name);
          else if (state === 2) completed.push(name);
        }
        return { ok: true, rsn, username: data?.username || rsn, timestamp: data?.timestamp || null, quests, inProgress: inProgress.sort(), completed: completed.sort(), levels: data?.levels || {} };
      } catch (err) {
        return { ok: false, rsn, error: err.message };
      }
    },
  };
}
