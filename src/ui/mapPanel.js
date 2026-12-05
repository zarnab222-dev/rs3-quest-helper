/**
 * mapPanel.js — slide-up world map drawer (mejrs RS3 map in an iframe).
 *
 *   const map = createMapPanel(document.getElementById('map-drawer'), handlers);
 *   map.open(step.maps, 0, 'talk to the duke');
 *
 * handlers (all optional):
 *   onClose()
 *   onPinChange(index, pin)
 *   getFloorMode()        returns 'us' | 'uk' (default 'uk'); read on every open
 *
 * pins: [{ x, y, plane?, mapId?, label? }]   plane 0 = ground level, mapId -1 = surface
 *
 * returns { open(pins, activeIdx, label), close(), nextPin(), isOpen(), destroy() }
 *
 * destroy() closes the drawer without calling onClose, blanks the map frame and drops
 * the document escape listener and the pending blank timer.
 */

// the /rs3 path is the dedicated RuneScape 3 map (the bare domain is a landing map)
const MAP_BASE = 'https://mejrs.github.io/rs3';
const MAP_ZOOM = 3;

const ORDINALS = ['ground floor', '1st floor', '2nd floor', '3rd floor', '4th floor', '5th floor'];

function h(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null && text !== '') n.textContent = String(text);
  return n;
}

function clear(n) {
  while (n.firstChild) n.removeChild(n.firstChild);
}

function int(v, fallback) {
  const n = Math.round(Number(v));
  return isFinite(n) ? n : fallback;
}

function normPin(p) {
  const src = p || {};
  return {
    x: int(src.x, 0),
    y: int(src.y, 0),
    plane: Math.max(0, int(src.plane, 0)),
    mapId: int(src.mapId, -1),
    label: src.label ? String(src.label) : '',
  };
}

export function mapUrl(pin) {
  const p = normPin(pin);
  return MAP_BASE + '?m=' + p.mapId + '&z=' + MAP_ZOOM + '&p=' + p.plane + '&x=' + p.x + '&y=' + p.y;
}

export function floorLabel(plane, mode) {
  const p = Math.max(0, int(plane, 0));
  // uk: plane 0 is the ground floor; us: plane 0 is the 1st floor
  const idx = mode === 'us' ? p + 1 : p;
  return ORDINALS[idx] || (idx + 'th floor');
}

export function createMapPanel(containerEl, handlers) {
  const on = handlers || {};
  function call(name) {
    const fn = on[name];
    if (typeof fn !== 'function') return undefined;
    return fn.apply(null, Array.prototype.slice.call(arguments, 1));
  }

  let pins = [];
  let active = 0;
  let open = false;
  let blankTimer = null;

  clear(containerEl);
  containerEl.classList.add('map-drawer');
  containerEl.setAttribute('aria-hidden', 'true');

  const bar = h('div', 'map-bar');
  const title = h('div', 'map-title');
  const glyph = h('span', 'map-title-glyph', '⌖');
  const label = h('span', 'map-label');
  title.appendChild(glyph);
  title.appendChild(label);
  const floor = h('span', 'badge is-cur map-floor');
  const nextBtn = h('button', 'btn btn-small map-next', 'next pin ▶');
  nextBtn.type = 'button';
  nextBtn.title = 'jump to the next pin for this step';
  const external = h('a', 'link map-external', 'open external ↗');
  external.target = '_blank';
  external.rel = 'noopener';
  external.title = 'open this spot in your browser';
  const closeBtn = h('button', 'icon-btn map-close', '✕');
  closeBtn.type = 'button';
  closeBtn.title = 'close the map (esc)';
  closeBtn.setAttribute('aria-label', 'close the map');
  bar.appendChild(title);
  bar.appendChild(floor);
  bar.appendChild(closeBtn);

  const pinRow = h('div', 'map-pins');
  const pinList = h('div', 'map-pin-list');
  const pinTools = h('div', 'map-pin-tools');
  pinTools.appendChild(nextBtn);
  pinTools.appendChild(external);
  pinRow.appendChild(pinList);
  pinRow.appendChild(pinTools);

  const frame = h('iframe', 'map-frame');
  frame.title = 'world map';
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.src = 'about:blank';

  containerEl.appendChild(bar);
  containerEl.appendChild(pinRow);
  containerEl.appendChild(frame);

  function floorMode() {
    const m = call('getFloorMode');
    return m === 'us' ? 'us' : 'uk';
  }

  function renderPins() {
    clear(pinList);
    pins.forEach(function (p, i) {
      const chip = h('button', 'chip map-pin mono' + (i === active ? ' active' : ''));
      chip.type = 'button';
      chip.setAttribute('aria-pressed', String(i === active));
      chip.title = (p.label ? p.label + ' — ' : '') + floorLabel(p.plane, floorMode());
      chip.appendChild(h('span', 'map-pin-mark', i === active ? '▶' : '○'));
      chip.appendChild(h('span', null, 'pin ' + (i + 1) + ': (' + p.x + ', ' + p.y + ') F' + p.plane));
      chip.addEventListener('click', function () { show(i); });
      pinList.appendChild(chip);
    });
    nextBtn.classList.toggle('hidden', pins.length < 2);
  }

  function show(idx) {
    if (!pins.length) return;
    active = ((idx % pins.length) + pins.length) % pins.length;
    const p = pins[active];
    const url = mapUrl(p);
    if (frame.getAttribute('src') !== url) frame.src = url;
    external.href = url;
    floor.textContent = '▤ ' + floorLabel(p.plane, floorMode());
    floor.title = 'plane ' + p.plane + (p.mapId !== -1 ? ' · map ' + p.mapId : '');
    renderPins();
    call('onPinChange', active, p);
  }

  function openPanel(nextPins, activeIdx, text) {
    const list = (Array.isArray(nextPins) ? nextPins : nextPins ? [nextPins] : []).map(normPin);
    if (!list.length) return;
    if (blankTimer) { clearTimeout(blankTimer); blankTimer = null; }
    pins = list;
    label.textContent = text || 'world map';
    label.title = text || '';
    open = true;
    containerEl.classList.add('open');
    containerEl.setAttribute('aria-hidden', 'false');
    show(int(activeIdx, 0));
  }

  function closePanel() {
    if (!open) return;
    open = false;
    containerEl.classList.remove('open');
    containerEl.setAttribute('aria-hidden', 'true');
    // free the map's tiles once the slide-out has finished
    blankTimer = setTimeout(function () {
      blankTimer = null;
      if (!open) frame.src = 'about:blank';
    }, 220);
    call('onClose');
  }

  nextBtn.addEventListener('click', function () { show(active + 1); });
  closeBtn.addEventListener('click', closePanel);
  function onEscapeKey(e) {
    if (e.key !== 'Escape' || !open) return;
    // an open modal or popup gets escape first
    if (document.querySelector('.modal:not(.hidden)')) return;
    closePanel();
  }
  document.addEventListener('keydown', onEscapeKey);

  function destroy() {
    document.removeEventListener('keydown', onEscapeKey);
    if (blankTimer) { clearTimeout(blankTimer); blankTimer = null; }
    open = false;
    containerEl.classList.remove('open');
    containerEl.setAttribute('aria-hidden', 'true');
    frame.src = 'about:blank';
  }

  return {
    destroy: destroy,
    open: openPanel,
    close: closePanel,
    nextPin: function () { if (open) show(active + 1); },
    isOpen: function () { return open; },
  };
}
