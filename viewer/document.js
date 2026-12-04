import { applyOperation, makeScene, operationId, rootOf, roots } from '../core/scene.js';
import { motionLabel } from '../core/motion.js';
import { playback } from './playback-config.js';
import { Stage, element, delay, operationFrame } from './stage.js';
import { Workspace } from './workspace.js';
import { loadSceneFonts } from './fonts.js';
import { showLiveBadge } from './live-badge.js';
import { isTrashed, showTrashed } from './document-status.js';
import { Timeline } from './timeline.js';

/** @typedef {import('../core/scene.js').Scene} Scene */
/** @typedef {import('../core/scene.js').Operation} Operation */
/** @typedef {import('../core/scene.js').Batch} Batch */
/** @typedef {import('../server/service.js').Update} Update */

const [, , doc, mode] = location.pathname.split('/');
const live = mode === 'live';
const workUrl = '/d/' + doc;
const status = element('#status');
const list = element('#layers');
const props = element('#props');
const tokens = element('#tokens');
const play = /** @type {HTMLButtonElement} */ (element('#play'));
const speed = /** @type {HTMLButtonElement} */ (element('#speed'));
const menu = element('#speed-menu');
const speedItems = [...menu.querySelectorAll('button')];
const position = /** @type {HTMLInputElement} */ (element('#position'));
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const follow = element('.sg-follow');
const goLive = element('.sg-go-live');
const query = new URLSearchParams(location.search);
const stage = live ? new Stage(doc, true, query.get('sample') === '1', select, syncFollow) :
  new Workspace(doc, select, syncFollow);
if (live && query.get('tilt') === '1') stage.view.dataset.tilt = '1';
const request = live ? element('.sg-request') : null;
if (!live) element('.sg-request').remove();
const icons = /** @type {Record<string,import('../core/scene.js').IconParts>} */ (await (await fetch('/api/viewer-icons')).json());
const namespace = 'http://www.w3.org/2000/svg';

/** @param {string} name */
function icon(name) {
  const svg = document.createElementNS(namespace, 'svg');
  for (const [key, value] of Object.entries({ width: '16', height: '16', viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) {
    svg.setAttribute(key, value);
  }
  for (const [tag, attributes] of icons[name] ?? []) {
    const child = document.createElementNS(namespace, tag);
    for (const [key, value] of Object.entries(attributes)) child.setAttribute(key, value);
    svg.append(child);
  }
  return svg;
}
/** @type {Scene|null} */
let initial = null;
/** @type {Scene|null} */
let scene = null;
/** @type {Scene|null} */
let pending = null;
/** @type {import('../core/scene.js').Box|null} */
let pendingBox = null;
/** @type {Batch[]} */
let batches = [];
/** @type {Operation[]} */
let operations = [];
let cursor = 0;
let seekVersion = 0;
let seeking = false;
let liveFrom = 0;
let playing = true;
let catchingUp = false;
let active = '';
let selected = '';
let inspected = '';
let historical = false;
let newer = false;
let elapsed = [0];
/** @type {AbortController|null} */
let running = null;
/** @type {string|null} */
let liveStatus = null;
/** @type {import('../server/store.js').DocumentState|undefined} */
let documentState;
const broadcasting = () => live && documentState !== 'done';
let barTimer = 0;
let overviewTimer = 0;
let toastTimer = 0;
const bar = element('.sg-timeline');
const timeline = live ? null : new Timeline(element('.sg-track'), position);
const controls = element('.sg-play-controls');
const collapsedLayers = new Set();
const badge = element('.sg-live-badge');
const toast = element('.sg-toast');
const replay = element('.sg-replay');
const restart = element('#restart');
restart.append(icon('skip-back'));
const playbackIcons = { playing: icon('pause'), paused: icon('play') };
const showBar = () => {
  clearTimeout(barTimer);
  bar.inert = broadcasting();
  bar.hidden = bar.inert;
  if (!bar.hidden && bar.dataset.playback === 'playing') {
    barTimer = window.setTimeout(() => {
      if (!bar.querySelector(':focus-visible') && menu.hidden) bar.hidden = true;
    }, playback.liveBarIdle);
  }
};
if (live) {
  const title = element('.sg-live-title');
  title.append(element('#doc-name'), element('.sg-status'));
  title.hidden = false;
  const back = element('.sg-live-back');
  back.hidden = false;
  back.addEventListener('click', () => location.assign(workUrl));
  for (const selector of ['.sg-topbar', '.sg-layers-slot', '.sg-props-slot']) element(selector).hidden = true;
  document.body.classList.add('sg-live');
  bar.classList.replace('sg-timeline', 'sg-live-bar');
  const readouts = element('.sg-readouts');
  readouts.replaceWith(element('.sg-time'));
  restart.hidden = true;
  replay.hidden = false;
  controls.hidden = false;
  element('#elapsed').hidden = true;
  window.addEventListener('pointermove', showBar);
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented) location.assign(workUrl);
    else {
      if (event.key === '0' && !event.defaultPrevented && !event.altKey && !event.ctrlKey && !event.metaKey &&
          !(event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]'))) {
        stage.resumeFollow();
        event.preventDefault();
        void pump();
      }
      showBar();
    }
  });
  // 막대가 스스로 숨으면서 안의 단추가 초점을 잃은 것이면 다시 띄우지 않는다.
  bar.addEventListener('focusout', () => { if (!bar.hidden) showBar(); });
  showBar();
} else bar.hidden = false;

element('.sg-open-live').addEventListener('click', () => location.assign(workUrl + '/live'));
element('.sg-open-play').addEventListener('click', () => location.assign(workUrl + '/play'));
const exportForm = /** @type {HTMLFormElement} */ (element('#export'));
const exportToggle = /** @type {HTMLButtonElement} */ (element('#export-toggle'));
const exportMenu = element('#export-menu');
const exportItems = [...exportMenu.querySelectorAll('button')];
/** @param {boolean} open */
function showExportMenu(open) {
  exportMenu.hidden = !open;
  exportMenu.inert = !open;
  exportToggle.setAttribute('aria-expanded',String(open));
  if (open) exportItems[0].focus();
}
exportToggle.addEventListener('click',() => showExportMenu(Boolean(exportMenu.hidden)));
exportForm.addEventListener('keydown',event => {
  if (exportMenu.hidden) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    showExportMenu(false);
    exportToggle.focus();
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const index = exportItems.findIndex(item => item === document.activeElement);
    exportItems[(index + (event.key === 'ArrowDown' ? 1 : -1) + exportItems.length) % exportItems.length].focus();
  }
});
document.addEventListener('pointerdown',event => {
  if (event.target instanceof Node && !exportForm.contains(event.target)) showExportMenu(false);
});
exportForm.addEventListener('focusout',event => {
  if (event.relatedTarget instanceof Node && !exportForm.contains(event.relatedTarget)) showExportMenu(false);
});
exportForm.action = '/api/export/' + doc;
exportForm.addEventListener('submit', event => {
  const pptx = event.submitter instanceof HTMLButtonElement && event.submitter.value === 'pptx';
  const target = pptx ? '?format=pptx' : scene?.nodes[selected] ? '?frame=' + rootOf(scene, selected).id : '';
  exportForm.action = '/api/export/' + doc + target;
  showExportMenu(false);
  exportToggle.focus();
});
follow.addEventListener('click', () => {
  stage.resumeFollow();
  void pump();
});
play.addEventListener('click', () => {
  if (broadcasting()) return;
  if (cursor === operations.length && !running) {
    playing = true;
    historical = false;
    stage.resumeFollow();
    void seek(0);
    return;
  }
  playing = !playing;
  if (!playing) {
    historical = cursor < operations.length;
    running?.abort();
  } else stage.resumeFollow();
  syncPosition();
  void pump();
});
restart.addEventListener('click', () => {
  playing = false;
  seek(0);
  historical = cursor < operations.length;
  newer = false;
  syncPosition();
});
replay.addEventListener('click', () => {
  if (broadcasting()) return;
  stage.resumeFollow();
  seek(0);
  historical = newer = false;
  playing = true;
  syncPosition();
  void pump();
});
position.addEventListener('input', () => {
  if (broadcasting()) return;
  const index = Number(position.value);
  historical = index < operations.length;
  playing = documentState === 'live' && !historical;
  seek(index);
  historical = cursor < operations.length;
  if (!historical) newer = false;
  syncPosition();
});
goLive.addEventListener('click', () => {
  historical = newer = false;
  playing = true;
  stage.resumeFollow();
  seek(operations.length);
});

/** @param {boolean} open @param {boolean} [focus] */
function showMenu(open, focus = true) {
  menu.hidden = !open;
  menu.inert = !open;
  speed.setAttribute('aria-expanded', String(open));
  if (open) speedItems.find(item => item.dataset.speed === speed.value)?.focus();
  else if (focus) speed.focus();
}

/** @param {string} value */
function chooseSpeed(value) {
  const item = speedItems.find(item => item.dataset.speed === value);
  if (!item) return;
  speed.value = value;
  speed.textContent = item.textContent;
  speed.setAttribute('aria-label', '속도 ' + item.textContent);
  for (const button of speedItems) button.setAttribute('aria-checked', String(button === item));
}

speed.addEventListener('click', () => showMenu(Boolean(menu.hidden)));
speed.addEventListener('keydown', event => {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  event.preventDefault();
  showMenu(true);
});
menu.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    event.preventDefault();
    showMenu(false);
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const index = speedItems.findIndex(item => item === document.activeElement);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    speedItems[(index + step + speedItems.length) % speedItems.length].focus();
  } else if (event.key === 'Tab') showMenu(false);
});
document.addEventListener('pointerdown', event => {
  if (!menu.hidden && event.target instanceof Node && !menu.contains(event.target) && !speed.contains(event.target)) showMenu(false, false);
});
for (const item of speedItems) item.addEventListener('click', () => {
  chooseSpeed(item.dataset.speed ?? '1');
  showMenu(false);
  running?.abort();
  if (speed.value === 'instant') stage.clearMotion();
  void pump();
});
reducedMotion.addEventListener('change', () => {
  running?.abort();
  if (reducedMotion.matches) stage.clearMotion();
  void pump();
});

/** @param {string} id */
function select(id) {
  inspected = selected = id;
  refreshSelection();
}

/** @param {number} value */
function number(value) {
  return String(Number(value.toFixed(2)));
}

/** @param {import('../core/scene.js').Length} value */
function length(value) {
  return typeof value === 'number' ? number(value) + ' px' : value;
}

/** @param {HTMLElement} container @param {Array<[string,string]>} terms */
function fields(container, terms) {
  const dl = document.createElement('dl');
  for (const [label, value] of terms) {
    const term = document.createElement('dt');
    term.textContent = label;
    if (container === tokens) term.title = label;
    const detail = document.createElement('dd');
    detail.textContent = value;
    detail.classList.toggle('sg-numeric', /^(?:[\d.,% /×-]+(?: px)?|#[\da-f]{3,8})$/i.test(value));
    if (/^#[\da-f]{3,8}$/i.test(value)) {
      detail.dataset.color = value;
      detail.style.setProperty('--swatch', value);
    }
    dl.append(term, detail);
  }
  container.append(dl);
}

function refreshSelection() {
  const liveActive = documentState === 'live' && !historical ? active : '';
  stage.setSelection(active === selected ? '' : selected);
  if (live) return;
  const id = active || selected || inspected;
  for (const row of list.querySelectorAll('button')) {
    row.classList.toggle('is-active', row.dataset.id === liveActive);
    if (!row.classList.contains('sg-layer-toggle')) row.setAttribute('aria-current', row.dataset.id === selected ? 'true' : 'false');
  }
  const node = (pending ?? scene)?.nodes[id];
  if (!node) { props.replaceChildren(); return; }
  const name = document.createElement('h3');
  name.textContent = node.name;
  props.replaceChildren(name);
  const box = stage.box(id) ?? (id === active ? pendingBox : null);
  /** @type {Array<[string,string]>} */
  const values = box ? [
    ['위치', Math.round(box.x) + ', ' + Math.round(box.y)],
    ['크기', Math.round(box.w) + ' × ' + Math.round(box.h)]
  ] : [];
  if (node.fromSample) values.push(['원본', '시안에서 크롭'], ['영역', [node.fromSample.x, node.fromSample.y, node.fromSample.w, node.fromSample.h].map(number).join(', ')]);
  else if (node.asset) values.push(['원본', node.asset]);
  if (node.type === 'text') {
    values.push(['내용', node.text ?? ''], ['글꼴', node.font ?? 'Pretendard'],
      ['글자 크기', number(node.size ?? 16) + ' px'], ['굵기', String(node.weight ?? 400)],
      ['정렬', node.align ?? 'left']);
  }
  if (node.type === 'frame') {
    values.push(['배치', node.layout === 'stack' ? '스택' : '자유']);
    if (node.layout === 'stack') values.push(['방향', node.direction === 'column' ? '세로' : '가로'], ['간격', length(node.gap ?? 0)]);
  }
  if (node.fit) values.push(['맞춤', node.fit === 'cover' ? '채우기' : '포함']);
  if (node.fill || node.color) values.push(['색', typeof node.fill === 'object' ?
    (node.fill.type === 'linear' ? '선형 그라데이션' : '방사형 그라데이션') : node.fill ?? node.color ?? '']);
  if (node.stroke) values.push(['선', node.stroke.color + ' · ' + node.stroke.width + ' px']);
  if (node.radius) values.push(['모서리', Array.isArray(node.radius) ? node.radius.map(length).join(' / ') : length(node.radius)]);
  if (node.type === 'icon') values.push(['선 두께', (node.strokeWidth ?? 2) + ' px']);
  if (node.motion) values.push(['움직임', motionLabel(node.motion)]);
  if (node.opacity !== 1 || !node.visible) values.push(['표시', node.visible ? number(node.opacity * 100) + '%' : '숨김']);
  fields(props, values);
}

function renderLayers() {
  if (live) return;
  const snapshot = pending ?? scene;
  if (!snapshot) return;
  const current = snapshot;
  const view = document.createDocumentFragment();
  const focused = document.activeElement instanceof HTMLButtonElement && list.contains(document.activeElement) ?
    document.activeElement.dataset.id : null;
  const focusedToggle = document.activeElement?.classList.contains('sg-layer-toggle');
  /** @param {string} id @param {number} level */
  function add(id, level) {
    const node = current.nodes[id];
    const children = current.children[id];
    const branch = children.length > 0;
    const line = document.createElement('div');
    line.className = 'sg-layer-line';
    line.style.setProperty('--level', String(Math.min(12, level)));
    const row = document.createElement('button');
    row.className = 'sg-layer-name';
    row.dataset.id = id;
    row.textContent = node.name;
    row.addEventListener('click', () => select(id));
    if (branch) {
      line.classList.add('sg-layer-branch');
      const toggle = document.createElement('button');
      toggle.className = 'sg-layer-toggle';
      toggle.dataset.id = id;
      toggle.setAttribute('aria-label', node.name + ' 하위 구조');
      toggle.setAttribute('aria-expanded', String(!collapsedLayers.has(id)));
      toggle.addEventListener('click', () => {
        if (!collapsedLayers.delete(id)) collapsedLayers.add(id);
        renderLayers();
      });
      line.append(toggle);
    }
    line.append(row);
    view.append(line);
    if (!collapsedLayers.has(id)) for (const child of children) add(child, level + 1);
  }
  const scroll = list.scrollTop;
  for (const frame of roots(current)) add(frame.id, 0);
  if (Object.keys(current.nodes).length === roots(current).length) {
    const empty = document.createElement('p');
    empty.className = 'sg-empty';
    empty.textContent = '아직 올라온 객체가 없습니다';
    view.append(empty);
  }
  list.replaceChildren(view);
  if (focused) /** @type {HTMLElement|null} */ (list.querySelector((focusedToggle ? '.sg-layer-toggle' : '.sg-layer-name') +
    '[data-id="' + CSS.escape(focused) + '"]'))?.focus({ preventScroll: true });
  list.scrollTop = scroll;
  refreshSelection();
  if (active && !focused) {
    const row = list.querySelector('.sg-layer-name.is-active');
    const panel = list.getBoundingClientRect();
    const layout = row?.getBoundingClientRect();
    if (layout && layout.top < panel.top) list.scrollTop += layout.top - panel.top;
    else if (layout && layout.bottom > panel.bottom) list.scrollTop += layout.bottom - panel.bottom;
  }
}

function renderTokens() {
  if (!scene || live) return;
  tokens.replaceChildren();
  const { colors, fonts, numbers } = scene.document.tokens;
  const palette = document.createElement('div');
  palette.className = 'sg-token-colors';
  const heading = document.createElement('h3');
  heading.textContent = '토큰';
  const values = document.createElement('div');
  for (const [name, color] of Object.entries(colors)) {
    const swatch = document.createElement('i');
    swatch.style.backgroundColor = color;
    const row = document.createElement('div');
    const value = document.createElement('code');
    value.textContent = color;
    const term = document.createElement('span');
    term.className = 'sg-token-name';
    term.textContent = term.title = name;
    swatch.title = name;
    row.className = 'sg-swatch';
    row.append(term, swatch, value);
    values.append(row);
  }
  if (values.childElementCount) {
    palette.append(heading, values);
    tokens.append(palette);
  }
  const fieldsToShow = /** @type {Array<[string,string]>} */ ([]);
  if (fonts.length) fieldsToShow.push(['글꼴', fonts.join(', ')]);
  for (const [name, value] of Object.entries(numbers ?? {})) fieldsToShow.push([name, value + ' px']);
  if (fieldsToShow.length) fields(tokens, fieldsToShow);
}

function renderTrack() {
  timeline?.render(batches);
  syncPosition();
}

function syncFollow() {
  const liveDocument = documentState === 'live';
  follow.hidden = stage.following || !(liveDocument || (playing && (running || cursor < operations.length)));
  if (stage instanceof Workspace) {
    stage.drawingFrame = playing && (Boolean(running) || (liveDocument && !historical));
    stage.syncFrames();
  }
}

function syncPosition() {
  position.max = String(operations.length);
  position.value = String(cursor);
  element('.sg-track').style.setProperty('--progress', (operations.length ? cursor / operations.length * 100 : 0) + '%');
  position.setAttribute('aria-valuetext', cursor + ' / ' + operations.length);
  const following = documentState === 'live' && !historical;
  element('#count').textContent = !live && following ? String(cursor) : cursor + ' / ' + operations.length;
  if (!live) {
    if (controls.hidden !== following) {
      if (following) {
        if (controls.contains(document.activeElement)) position.focus();
        showMenu(false, false);
      }
      controls.hidden = following;
    }
    document.body.toggleAttribute('data-agent-live', following);
    timeline?.update(cursor, following);
  }
  const playbackState = playing && cursor < operations.length ? 'playing' : 'idle';
  if (bar.dataset.playback !== playbackState) {
    bar.dataset.playback = playbackState;
    if (live) showBar();
  }
  const ms = elapsed[cursor] ?? cursor * (playback.cursorMin + playback.appear + playback.rest);
  const secs = Math.floor(ms / 1000);
  element('#elapsed').textContent = String(Math.floor(secs / 60)) + ':' + String(secs % 60).padStart(2, '0');
  const pausable = playing && (Boolean(running) || cursor < operations.length);
  const label = pausable ? '일시정지' : '재생';
  if (play.getAttribute('aria-label') !== label || !play.firstChild) {
    play.setAttribute('aria-label', label);
    play.replaceChildren(pausable ? playbackIcons.playing : playbackIcons.paused);
  }
  goLive.hidden = live || documentState !== 'live' || !(historical || newer);
  syncFollow();
}

/** @param {number} index @param {boolean} [focus] */
async function seek(index, focus = true) {
  if (!initial) return;
  clearTimeout(overviewTimer);
  running?.abort();
  stage.resetPointer();
  active = '';
  pending = pendingBox = null;
  cursor = Math.min(index, operations.length);
  liveFrom = operations.length;
  catchingUp = false;
  let next = initial;
  let frame = next.document.root;
  for (let i = 0; i < cursor; i++) {
    const op = operations[i];
    const before = next;
    next = applyOperation(before, op);
    frame = operationFrame(op, before, next) || frame;
  }
  if (!next.nodes[frame]) frame = next.document.root;
  const version = ++seekVersion;
  const ready = loadSceneFonts(Object.values(next.nodes), next);
  seeking = Boolean(ready);
  try {
    if (ready) await ready;
  } catch (error) {
    if (version === seekVersion) {
      seeking = false;
      playing = false;
      status.textContent = String(error);
      syncPosition();
    }
    return;
  }
  if (version !== seekVersion) return;
  seeking = false;
  scene = next;
  if (!scene.nodes[selected]) selected = '';
  if (!scene.nodes[inspected]) inspected = scene.document.root;
  stage.render(scene);
  if (focus) stage.follow(frame, stage.arrangement, false, true);
  else stage.followFrame = frame;
  renderLayers();
  renderTokens();
  syncPosition();
  void pump();
}

async function pump() {
  clearTimeout(overviewTimer);
  if (live && !seeking && !running && scene && cursor === operations.length) {
    overviewTimer = window.setTimeout(() => stage.fitAll(), playback.overviewIdle);
  }
  if (seeking || running || !playing || !scene || cursor >= operations.length) return;
  running = new AbortController();
  bar.dataset.drawing = 'true';
  syncFollow();
  const { signal } = running;
  try {
    while (!signal.aborted && playing && scene && cursor < operations.length) {
      const start = performance.now();
      const before = elapsed[cursor] ?? cursor * (playback.cursorMin + playback.appear + playback.rest);
      const op = operations[cursor];
      const next = applyOperation(scene, op);
      const id = operationId(op);
      const selectedSpeed = broadcasting() ? '1' : speed.value;
      const instant = reducedMotion.matches || selectedSpeed === 'instant';
      const arrivedLive = cursor >= liveFrom;
      if (arrivedLive && operations.length - cursor > playback.backlog) catchingUp = true;
      const factor = instant ? 0 : (arrivedLive && catchingUp ? playback.catchUpFactor : 1) / Number(selectedSpeed);
      active = id;
      refreshSelection();
      const commit = () => {
        if (signal.aborted) return;
        scene = next;
        cursor++;
        elapsed[cursor] = before + performance.now() - start;
        inspected = next.nodes[id] ? id : next.document.root;
        if (!next.nodes[selected]) selected = '';
        stage.render(next);
        const alreadyListed = pending === next;
        pending = pendingBox = null;
        if (alreadyListed) refreshSelection();
        else renderLayers();
        if (op.op === 'tokens') renderTokens();
        syncPosition();
      };
      await stage.play(op, next, factor, signal, commit, box => {
        if (op.op !== 'create' && op.op !== 'part' && op.op !== 'instance') return;
        pending = next;
        pendingBox = box;
        renderLayers();
      });
      await delay(playback.rest * factor, signal);
      if (!signal.aborted && elapsed[cursor] !== undefined) {
        elapsed[cursor] = before + performance.now() - start;
        syncPosition();
      }
    }
    if (cursor >= operations.length) catchingUp = false;
    if (cursor >= operations.length && historical) {
      historical = newer = false;
      syncPosition();
    }
  } catch (error) {
    playing = false;
    status.textContent = String(error);
    syncPosition();
  } finally {
    running = null;
    active = '';
    stage.clearMotion();
    if (pending) {
      pending = pendingBox = null;
      renderLayers();
    } else refreshSelection();
    delete bar.dataset.drawing;
    syncPosition();
    void pump();
  }
}

/** @param {NonNullable<typeof documentState>} state */
function updateDocumentState(state) {
  const changed = documentState !== state;
  documentState = state;
  showLiveBadge(badge, state);
  if (!live || !changed) return false;
  historical = newer = false;
  playing = state === 'live';
  showMenu(false, false);
  showBar();
  return true;
}

/** @param {import('../server/store.js').Entry['request']} value */
function showRequest(value) {
  if (!request) return;
  request.textContent = value?.text ? (value.author ? '@' + value.author + ' ' : '') + value.text : '';
  request.hidden = !value?.text;
}

/** @param {Update} event */
function receive(event) {
  if (event.type === 'state') {
    const first = !initial;
    const previous = batches;
    const changed = updateDocumentState(event.state ?? 'done');
    const keepPosition = !changed && historical && !playing && event.batches.length >= previous.length &&
      previous.every((batch, index) => batch.id === event.batches[index].id);
    initial = makeScene(event.initial.document, event.initial.frame);
    selected = '';
    batches = event.batches;
    operations = batches.flatMap(batch => batch.ops);
    element('#doc-name').textContent = initial.document.name;
    document.title = initial.document.name + ' · 싱스탈트';
    liveStatus = event.status;
    showRequest(event.request);
    stage.setSamples(event.samples);
    if (keepPosition) newer ||= event.batches.length > previous.length;
    else historical = newer = false;
    if (first && event.initial.speed) chooseSpeed(String(event.initial.speed));
    elapsed = [0];
    seek(keepPosition ? cursor : first && event.initial.speed && !live ? 0 : operations.length,
      !first || live || documentState === 'live');
    renderTokens();
    renderTrack();
    void pump();
  } else if (event.type === 'batch') {
    batches.push(event.batch);
    operations.push(...event.batch.ops);
    if (historical && !playing) newer = true;
    if (event.state && updateDocumentState(event.state)) void seek(operations.length);
    renderTrack();
    void pump();
  } else if (event.type === 'sample') {
    stage.setSamples({ ...stage.samples, [event.frame]: event.sample });
  } else if (event.type === 'status') {
    liveStatus = event.status;
    if (event.state && updateDocumentState(event.state)) void seek(operations.length);
    else if (stage instanceof Workspace) {
      refreshSelection();
      syncPosition();
    }
  } else if (event.type === 'request') {
    showRequest(event.request);
  } else if (event.type === 'export' && !live) {
    const open = /** @type {HTMLButtonElement} */ (toast.querySelector('button'));
    open.onclick = () => window.open(event.url, '_blank', 'noopener');
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { toast.hidden = true; }, playback.toast);
  }
  status.textContent = liveStatus ?? '';
}

let trashed = false;
function stopConnection() {
  if (trashed) return;
  trashed = true;
  showTrashed();
}

function connect() {
  const socket = new WebSocket('ws://' + location.host + '/ws/' + doc);
  socket.addEventListener('message', message => {
    const event = JSON.parse(message.data);
    if (event.type === 'trashed') { stopConnection(); socket.close(); }
    else receive(event);
  });
  socket.addEventListener('open', () => { status.textContent = liveStatus ?? ''; });
  socket.addEventListener('close', async event => {
    if (event.code === 4004 || await isTrashed(doc)) stopConnection();
    if (trashed) return;
    status.textContent = '연결이 끊겼습니다.';
    setTimeout(connect, 1200);
  });
}
connect();
