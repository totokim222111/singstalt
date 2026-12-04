import { renderScene } from '../core/render.js';
import { loadSceneFonts } from './fonts.js';
import { operationId, rootOf, roots } from '../core/scene.js';
import { playback } from './playback-config.js';

/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {import('../core/scene.js').Scene} Scene */
/** @typedef {import('../core/scene.js').Operation} Operation */
/** @typedef {import('../core/scene.js').SceneNode} SceneNode */
const gutter = 96;

/** @param {string} selector */
export function element(selector) {
  return /** @type {HTMLElement} */ (document.querySelector(selector));
}

/** @param {Operation} op @param {Scene|null} before @param {Scene} after */
export function operationFrame(op, before, after) {
  const source = op.op === 'delete' ? before : after;
  const id = operationId(op);
  return source?.nodes[id] ? rootOf(source, id).id : '';
}

/** @param {HTMLElement} node @param {Keyframe[]} keyframes @param {number} duration @param {AbortSignal} signal */
async function animate(node, keyframes, duration, signal) {
  if (!duration || signal.aborted) return;
  const animation = node.animate(keyframes, { duration, easing: 'ease-out', fill: 'both' });
  const cancel = () => animation.cancel();
  const finish = duration < playback.cursorMin ? window.setTimeout(() => {
    if (!signal.aborted) animation.finish();
  }, duration) : 0;
  signal.addEventListener('abort', cancel, { once: true });
  try { await animation.finished; } catch (error) { if (!signal.aborted) throw error; }
  finally {
    clearTimeout(finish);
    signal.removeEventListener('abort', cancel);
    animation.cancel();
  }
}

/** @param {number} duration @param {AbortSignal} signal */
export function delay(duration, signal) {
  if (signal.aborted || !duration) return Promise.resolve();
  return new Promise(resolve => {
    const stop = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      resolve(null);
    };
    const timer = setTimeout(stop, duration);
    signal.addEventListener('abort', stop, { once: true });
  });
}

/** @param {Box} box */
function position(box) {
  return { left: box.x + 'px', top: box.y + 'px', width: box.w + 'px', height: box.h + 'px' };
}

/** @param {Box} from @param {Box} to */
function offset(from, to) {
  return 'translate(' + (from.x - to.x) + 'px,' + (from.y - to.y) + 'px) scale(' +
    (to.w ? from.w / to.w : 1) + ',' + (to.h ? from.h / to.h : 1) + ')';
}

/** @param {number} size */
function metric(size) {
  return String(Math.round(size));
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** @param {number} duration @param {AbortSignal} signal @param {(progress:number)=>void} draw */
function animateProgress(duration, signal, draw) {
  if (signal.aborted) return Promise.resolve();
  draw(0);
  return new Promise(resolve => {
    const start = performance.now();
    let frame = requestAnimationFrame(step);
    const quick = duration < playback.cursorMin;
    const finish = quick ? window.setTimeout(() => { draw(1); stop(); }, duration) : 0;
    function stop() {
      clearTimeout(finish);
      cancelAnimationFrame(frame);
      signal.removeEventListener('abort', stop);
      resolve(null);
    }
    /** @param {number} now */
    function step(now) {
      const progress = Math.max(0, Math.min(1, (now - start) / duration));
      draw(progress);
      if (progress === 1 && !quick) frame = requestAnimationFrame(stop);
      else if (progress === 1) stop();
      else frame = requestAnimationFrame(step);
    }
    signal.addEventListener('abort', stop, { once: true });
  });
}

/** @param {HTMLElement} target */
function handles(target) {
  for (const corner of ['nw', 'ne', 'sw', 'se']) {
    const handle = document.createElement('i');
    handle.className = 'sg-handle';
    handle.dataset.corner = corner;
    handle.setAttribute('aria-hidden', 'true');
    target.append(handle);
  }
}

/** @param {string} name @param {string} label @param {string} frame */
function artboard(name, label, frame) {
  const board = document.createElement('section');
  board.className = 'sg-board ' + name;
  board.dataset.frame = frame;
  board.setAttribute('aria-label', label);
  const title = document.createElement('span');
  title.className = 'sg-board-label';
  title.textContent = label;
  board.append(title);
  return board;
}

/** @param {HTMLElement} host */
function sceneMount(host) {
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  // Shadow selectors stop at the boundary. The host reset also cuts off inheritance.
  style.textContent = ':host { all: initial !important; display: block !important; direction: ltr !important; unicode-bidi: normal !important; }' +
    '.sg-caret { display: inline-block; width: 0; height: 1em; border-left: 1px solid currentColor; vertical-align: -.12em; }';
  const contents = document.createElement('div');
  shadow.append(style, contents);
  return contents;
}

/** @typedef {{canvases:Map<string,Box>, samples:Map<string,Box>, width:number,height:number}} Arrangement */

export class Stage {
  view = element('.sg-stage');
  world = element('.sg-world');
  boards = element('.sg-artboards');
  cursor = element('.sg-cursor');
  outline = element('.sg-outline');
  selection = element('.sg-select');
  dimensions = element('.sg-dimensions');
  preview = document.createElement('div');
  previewContents = sceneMount(this.preview.appendChild(document.createElement('div')));
  /** @type {ReturnType<typeof renderScene>|null} */
  rendered = null;
  /** @type {{scene:Scene, layout:ReturnType<typeof renderScene>, arrangement:Arrangement}|null} */
  preparedLayout = null;
  /** @type {Scene|null} */
  scene = null;
  /** @type {Arrangement} */
  arrangement = { canvases: new Map(), samples: new Map(), width: 0, height: 0 };
  /** @type {Record<string,number>} */
  samples = {};
  /** @type {Map<string,{canvas:HTMLElement,sample:HTMLElement|null,mount:HTMLElement,grid:HTMLElement}>} */
  mounted = new Map();
  zoom = 1;
  x = 0;
  y = 0;
  fitted = false;
  cameraMoved = false;
  /** @type {{x:number,y:number}|null} */
  pointer = null;
  /** @type {{id:number,startX:number,startY:number,x:number,y:number}|null} */
  drag = null;
  suppressClick = false;
  followFrame = '';
  overview = false;
  selected = '';
  frameQuery = new URLSearchParams(location.search).get('frame');
  following = this.frameQuery === null;
  viewWidth = 0;

  /** @param {string} doc @param {boolean} live @param {boolean} showSample
   * @param {(id:string)=>void} select @param {()=>void} followChanged */
  constructor(doc, live, showSample, select, followChanged) {
    this.doc = doc;
    this.live = live;
    this.showSample = showSample;
    this.sideBySide = showSample;
    this.followChanged = followChanged;
    this.preview.className = 'sg-stage-preview';
    document.body.append(this.preview);
    this.view.addEventListener('wheel', event => {
      event.preventDefault();
      this.interruptCamera();
      const surface = this.view.getBoundingClientRect();
      const x = event.clientX - surface.x, y = event.clientY - surface.y;
      const zoom = Math.max(0.02, Math.min(8, this.zoom * Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.0015))));
      this.x = x - (x - this.x) * zoom / this.zoom;
      this.y = y - (y - this.y) * zoom / this.zoom;
      this.zoom = zoom;
      this.cameraMoved = true;
      this.suspendFollow();
      this.transform();
    }, { passive: false });
    this.view.addEventListener('pointerdown', event => {
      if ((event.button !== 0 && event.button !== 1) ||
          (event.target instanceof Element && event.target.closest('.sg-wipe, .sg-follow'))) return;
      this.suppressClick = false;
      this.drag = { id: event.pointerId, startX: event.clientX, startY: event.clientY, x: this.x, y: this.y };
    });
    this.view.addEventListener('pointermove', event => {
      if (!this.drag || this.drag.id !== event.pointerId) return;
      const dx = event.clientX - this.drag.startX, dy = event.clientY - this.drag.startY;
      if (!this.suppressClick && Math.hypot(dx, dy) < 4) return;
      if (!this.suppressClick) {
        this.interruptCamera();
        this.drag.x = this.x;
        this.drag.y = this.y;
        this.view.setPointerCapture(event.pointerId);
        this.suspendFollow();
      }
      this.suppressClick = true;
      this.cameraMoved = true;
      this.view.classList.add('is-panning');
      this.x = this.drag.x + dx;
      this.y = this.drag.y + dy;
      this.transform();
    });
    const release = () => {
      this.drag = null;
      this.view.classList.remove('is-panning');
    };
    window.addEventListener('pointerup', release);
    this.view.addEventListener('pointercancel', release);
    this.boards.addEventListener('click', event => {
      if (this.live || this.suppressClick) return;
      const node = event.composedPath().find(item => item instanceof HTMLElement && item.dataset.nodeId);
      if (!(node instanceof HTMLElement)) return;
      if (node?.dataset.nodeId) select(node.dataset.nodeId);
    });
    new ResizeObserver(() => {
      this.viewWidth = this.view.clientWidth;
      if (this.live && (!this.cameraMoved || this.following)) this.fit();
    }).observe(this.view);
  }

  interruptCamera() {
    const transform = new DOMMatrixReadOnly(getComputedStyle(this.world).transform);
    this.x = transform.e;
    this.y = transform.f;
    this.zoom = transform.a;
    this.world.style.transition = 'none';
  }

  /** @param {boolean} [smooth] */
  transform(smooth = false) {
    this.world.style.transition = smooth ? 'transform ' + playback.follow + 'ms ease-out' : 'none';
    this.world.style.transform = 'translate(' + this.x + 'px,' + this.y + 'px) scale(' + this.zoom + ')';
    this.world.style.setProperty('--inverse-zoom', String(1 / this.zoom));
  }

  fit() {
    const { width, height } = this.arrangement;
    if (!width || !height || !this.view.clientWidth || !this.view.clientHeight) return;
    if (this.live) {
      const frame = this.frameQuery ?? (this.overview || (this.showSample && !this.followFrame) ? 'all' : this.followFrame);
      if (frame === 'all') this.fitBox({ x: 0, y: 0, w: width, h: height });
      else {
        const box = this.frameBox(frame, this.arrangement) ?? this.arrangement.canvases.values().next().value;
        if (box) this.fitBox(box);
      }
      return;
    }
    this.fitBox({ x: 0, y: 0, w: width, h: height });
  }

  /** @param {Box} box @param {boolean} [smooth] */
  fitBox(box, smooth = false) {
    const availableW = Math.max(24, this.view.clientWidth - 48);
    const height = this.view.clientHeight;
    const viewTop = this.view.getBoundingClientRect().top;
    const top = this.live ? Math.max(...['.sg-live-title', '.sg-live-back'].map(selector =>
      element(selector).getBoundingClientRect().bottom - viewTop)) + 12 : 0;
    const bar = this.live ? element('.sg-live-bar') : null;
    // Reserve the bar's layout box even while its entry animation is running.
    const bottom = bar ? height - (bar.offsetTop - viewTop) + 8 : 0;
    const label = this.live ? Math.max(0, ...[...this.boards.querySelectorAll('.sg-board-label')]
      .map(el => /** @type {HTMLElement} */ (el).offsetHeight)) : 0;
    const labelGap = label ? 9 : 0;
    const availableH = Math.max(24, height - (this.live ? top + bottom : 72));
    this.zoom = Math.min(availableW / box.w, (availableH - labelGap) / (box.h + label), this.live ? Infinity : 2);
    this.x = (this.view.clientWidth - box.w * this.zoom) / 2 - box.x * this.zoom;
    this.y = (height - box.h * this.zoom) / 2 - box.y * this.zoom + (this.live ? (top - bottom + labelGap + label * this.zoom) / 2 : 12);
    this.fitted = true;
    this.transform(smooth);
  }

  /** @param {string} frame @param {Arrangement} arrangement */
  frameBox(frame, arrangement) {
    const box = arrangement.canvases.get(frame);
    const sample = this.showSample && arrangement.samples.get(frame);
    return box && sample ? { ...box, x: sample.x, w: box.x + box.w - sample.x } : box;
  }

  /** @param {string} frame @param {Arrangement} [arrangement] @param {boolean} [smooth] @param {boolean} [force] */
  follow(frame, arrangement = this.arrangement, smooth = true, force = false) {
    if (!this.live || !frame) return;
    const box = arrangement.canvases.get(frame);
    const previous = this.arrangement.canvases.get(frame);
    const moved = box && previous && (box.x !== previous.x || box.y !== previous.y || box.w !== previous.w || box.h !== previous.h);
    const changed = this.overview || frame !== this.followFrame || moved;
    this.overview = false;
    this.trackFrame(frame);
    if (!box || !this.following || (!force && !changed)) return;
    if (changed) this.resetPointer();
    const animate = smooth && document.documentElement.dataset.motion !== '0' &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.fitBox(this.frameBox(frame, arrangement) ?? box, animate);
    if (animate) {
      const transition = this.world.getAnimations().find(animation =>
        animation instanceof CSSTransition && animation.transitionProperty === 'transform');
      return transition?.finished.then(() => {}, () => {});
    }
  }

  /** @param {string} frame */
  trackFrame(frame) {
    if (frame !== this.followFrame) this.resetPointer();
    this.followFrame = frame;
  }

  suspendFollow() {
    this.frameQuery = null;
    if (!this.following) return;
    this.following = false;
    this.followChanged();
  }

  resumeFollow() {
    this.following = true;
    this.frameQuery = null;
    this.cameraMoved = false;
    const frame = this.arrangement.canvases.has(this.followFrame) ? this.followFrame : this.arrangement.canvases.keys().next().value;
    if (frame) this.follow(frame, this.arrangement, false, true);
    this.followChanged();
  }

  fitAll() {
    this.overview = true;
    if (this.following) this.fit();
  }

  /** @param {string} file */
  asset(file) { return '/files/' + this.doc + '/assets/' + encodeURIComponent(file); }

  /** @param {string} frame */
  sampleUrl(frame) {
    if (!this.samples[frame]) return '';
    const file = frame === this.scene?.document.root ? 'sample.png' : 'sample-' + frame + '.png';
    return '/files/' + this.doc + '/' + file + '?v=' + this.samples[frame];
  }

  /** @param {Record<string,number>} samples */
  setSamples(samples) {
    this.samples = samples;
    this.updateSamples();
  }

  updateSamples() {
    for (const [id, { canvas, sample }] of this.mounted) {
      const url = this.sampleUrl(id);
      for (const image of [sample?.querySelector('img'), canvas.querySelector('.sg-sample-overlay')]) {
        if (!(image instanceof HTMLImageElement)) continue;
        if (url && image.getAttribute('src') !== url) image.src = url;
        else if (!url) image.removeAttribute('src');
        image.hidden = !url || image.classList.contains('sg-sample-overlay');
      }
    }
  }

  /** @param {Scene} scene @param {ReturnType<typeof renderScene>} rendered @param {boolean} [sideBySide] @returns {Arrangement} */
  arrange(scene, rendered, sideBySide = this.sideBySide) {
    const frames = roots(scene);
    const sizes = frames.map(frame => {
      if (frame.sizing?.w !== 'hug' && frame.sizing?.h !== 'hug') return { ...frame, w: Number(frame.w) };
      const element = /** @type {HTMLElement} */ (rendered.boards.get(frame.id));
      const style = getComputedStyle(element);
      return { ...frame, w: parseFloat(style.width), h: parseFloat(style.height) };
    });
    const minX = Math.min(...sizes.map(box => box.x)), minY = Math.min(...sizes.map(box => box.y));
    const width = Math.max(...sizes.map(box => box.x + box.w)) - minX;
    const height = Math.max(...sizes.map(box => box.y + box.h)) - minY;
    const samples = new Map();
    const canvases = new Map();
    for (const box of sizes) {
      const origin = { x: box.x - minX, y: box.y - minY, w: box.w, h: box.h };
      if (sideBySide) samples.set(box.id, origin);
      canvases.set(box.id, { ...origin, x: origin.x + (sideBySide ? width + gutter : 0) });
    }
    return { canvases, samples, width: sideBySide ? width * 2 + gutter : width, height };
  }

  /** @param {Scene} scene */
  render(scene) {
    const prepared = this.preparedLayout?.scene === scene ? this.preparedLayout : null;
    this.preparedLayout = null;
    const layout = prepared?.layout ?? renderScene(scene, asset => this.asset(asset));
    const frames = roots(scene);
    if (!prepared && frames.some(frame => frame.sizing?.w === 'hug' || frame.sizing?.h === 'hug')) {
      this.previewContents.replaceChildren(...layout.boards.values());
    }
    const arrangement = prepared?.arrangement ?? this.arrange(scene, layout);
    const changed = this.arrangement.width !== arrangement.width || this.arrangement.height !== arrangement.height;
    this.arrangement = arrangement;
    this.scene = scene;
    this.rendered = layout;
    const existing = new Set(frames.map(frame => frame.id));
    for (const [key, board] of this.mounted) {
      if (existing.has(key)) continue;
      board.canvas.remove();
      board.sample?.remove();
      this.mounted.delete(key);
    }
    for (const frame of frames) {
      const id = frame.id;
      let board = this.mounted.get(id);
      if (!board) {
        const canvas = artboard('sg-canvas', '캔버스', id);
        const host = document.createElement('div');
        host.className = 'sg-scene';
        const mount = sceneMount(host);
        const grid = document.createElement('div');
        grid.className = 'sg-grid';
        grid.setAttribute('aria-hidden', 'true');
        const overlay = document.createElement('img');
        overlay.className = 'sg-sample-overlay';
        if (id === scene.document.root) overlay.id = 'sample-overlay';
        overlay.alt = '';
        overlay.draggable = false;
        canvas.append(host, grid, overlay);
        const sample = this.showSample ? artboard('sg-sample', '시안', id) : null;
        if (sample) {
          const image = document.createElement('img');
          if (id === scene.document.root) image.id = 'sample';
          image.alt = '';
          image.draggable = false;
          sample.append(image);
          this.boards.insertBefore(sample, this.boards.querySelector('.sg-canvas'));
        }
        this.boards.append(canvas);
        board = { canvas, sample, mount, grid };
        this.mounted.set(id, board);
      }
      for (const [element, base] of /** @type {const} */ ([[board.canvas, '캔버스'], [board.sample, '시안']])) {
        if (!(element instanceof HTMLElement)) continue;
        const label = frames.length > 1 ? base + ' · ' + frame.name : base;
        element.setAttribute('aria-label', label);
        const title = /** @type {HTMLElement} */ (element.firstElementChild);
        if (this.live || !title.firstChild) title.textContent = label;
      }
      board.mount.replaceChildren(/** @type {HTMLElement} */ (layout.boards.get(id)));
      if (board.grid.dataset.spec !== JSON.stringify(frame.grid)) this.renderGrid(board.grid, frame);
    }
    this.positionBoards();
    this.previewContents.replaceChildren();
    this.updateSamples();
    if (!this.fitted || (changed && !this.cameraMoved && !this.live)) this.fit();
    this.setSelection(this.selected);
  }

  positionBoards() {
    for (const [id, board] of this.mounted) {
      const box = this.arrangement.canvases.get(id);
      if (!box) continue;
      Object.assign(board.canvas.style, position(box));
      if (board.sample) Object.assign(board.sample.style, position(this.arrangement.samples.get(id) ?? box));
    }
  }

  /** @param {HTMLElement} grid @param {SceneNode} root */
  renderGrid(grid, root) {
    grid.dataset.spec = JSON.stringify(root.grid);
    if (!root.grid) { grid.replaceChildren(); return; }
    const { columns, gutter: gap, margin } = root.grid;
    grid.replaceChildren(...Array.from({ length: columns }, () => document.createElement('i')));
    grid.style.insetInline = margin + 'px';
    grid.style.gridTemplateColumns = 'repeat(' + columns + ', minmax(0, 1fr))';
    grid.style.gap = gap + 'px';
  }

  /** @param {string} id @param {Scene|null} [scene] @param {ReturnType<typeof renderScene>|null} [rendered] @returns {Box|null} */
  box(id, scene = this.scene, rendered = this.rendered) {
    const node = rendered?.elements.get(id);
    if (!node || !rendered || !scene) return null;
    const root = rendered.boards.get(rootOf(scene, id).id);
    if (!root) return null;
    const box = node.getBoundingClientRect(), origin = root.getBoundingClientRect();
    const scale = rendered === this.rendered ? new DOMMatrixReadOnly(getComputedStyle(this.world).transform).a : 1;
    return { x: (box.left - origin.left) / scale, y: (box.top - origin.top) / scale, w: box.width / scale, h: box.height / scale };
  }

  /** @param {Scene} scene @param {string} id */
  plan(scene, id) {
    const layout = renderScene(scene, asset => this.asset(asset));
    this.previewContents.replaceChildren(...layout.boards.values());
    const box = this.box(id, scene, layout);
    const arrangement = this.arrange(scene, layout);
    this.previewContents.replaceChildren();
    this.preparedLayout = { scene, layout, arrangement };
    return { box, arrangement };
  }

  /** @param {string} id */
  setSelection(id) {
    this.selected = id;
    const frame = this.scene?.nodes[id] ? rootOf(this.scene, id).id : '';
    const box = frame ? this.worldBox(this.box(id), frame) : null;
    this.selection.dataset.frame = frame;
    this.selection.hidden = !box;
    this.selection.replaceChildren();
    if (!box) return;
    Object.assign(this.selection.style, position(box));
    handles(this.selection);
    const size = document.createElement('span');
    size.className = 'sg-select-size';
    size.textContent = metric(box.w) + ' × ' + metric(box.h);
    this.selection.append(size);
  }

  /** @param {Box|null} box @param {string} frame @param {Arrangement} [arrangement] */
  worldBox(box, frame, arrangement = this.arrangement) {
    const board = arrangement.canvases.get(frame);
    return box && board ? { ...box, x: box.x + board.x, y: box.y + board.y } : null;
  }

  /** @param {Box} box */
  outlineBox(box) {
    Object.assign(this.outline.style, position(box));
    this.outline.classList.toggle('is-compact', box.w * this.zoom < 180 || box.h * this.zoom < 72);
    this.dimensions.textContent = metric(box.w) + ' × ' + metric(box.h);
    this.outline.hidden = false;
  }

  clearMotion() {
    this.cursor.hidden = true;
    this.outline.hidden = true;
    this.outline.querySelectorAll('.sg-handle').forEach(handle => handle.remove());
  }

  resetPointer() {
    this.clearMotion();
    this.pointer = null;
  }

  /** @param {{x:number,y:number}} to */
  movePointer(to) {
    this.cursor.classList.toggle('is-flipped', to.x * this.zoom + this.x > this.viewWidth - 120);
    this.cursor.style.left = to.x + 'px';
    this.cursor.style.top = to.y + 'px';
    this.pointer = to;
  }

  /** @param {Box} box @param {number} factor @param {AbortSignal} signal */
  async visit(box, factor, signal) {
    const to = { x: box.x, y: box.y };
    const from = this.pointer ?? to;
    const distance = Math.hypot(to.x - from.x, to.y - from.y) * this.zoom;
    const duration = playback.cursorMin + Math.min(1, distance / playback.cursorDistance) * (playback.cursorMax - playback.cursorMin);
    this.cursor.hidden = false;
    this.movePointer(to);
    await animate(this.cursor, [{ transform: 'translate(' + (from.x - to.x) + 'px,' + (from.y - to.y) + 'px)' },
      { transform: 'translate(0,0)' }], duration * factor, signal);
  }

  /** @param {Box} source @param {Box} target @param {string} asset @param {number} factor @param {AbortSignal} signal */
  async fly(source, target, asset, factor, signal) {
    const ghost = document.createElement('div');
    ghost.className = 'sg-flight';
    Object.assign(ghost.style, position(source), {
      backgroundImage: 'url("' + this.asset(asset) + '")', backgroundSize: '100% 100%'
    });
    this.outline.before(ghost);
    try {
      await animate(ghost, [{ opacity: 0.66, transform: 'none' },
        { opacity: 0.92, transform: offset(target, source) }], playback.flight * factor, signal);
    } finally { ghost.remove(); }
  }

  /** @param {HTMLElement} target @param {SceneNode} node @param {number} factor @param {AbortSignal} signal */
  async type(target, node, factor, signal) {
    const glyphs = [...graphemes.segment(node.text ?? '')].map(({ segment }) => segment);
    if (!glyphs.length) return;
    const text = document.createTextNode('');
    const caret = document.createElement('span');
    caret.className = 'sg-caret';
    caret.setAttribute('aria-hidden', 'true');
    const { width, height } = target.style;
    const { width: measuredWidth, height: measuredHeight } = getComputedStyle(target);
    target.style.width = measuredWidth;
    target.style.height = measuredHeight;
    target.replaceChildren(text, caret);
    try {
      await animateProgress(Math.min(playback.typeMax, glyphs.length * playback.typePerGrapheme) * factor, signal, progress => {
        text.data = glyphs.slice(0, Math.floor(progress * glyphs.length)).join('');
      });
    } finally {
      target.textContent = node.text ?? '';
      target.style.width = width;
      target.style.height = height;
    }
  }

  /** @param {Operation} op @param {Scene} next @param {number} factor @param {AbortSignal} signal @param {()=>void} commit @param {(box:Box)=>void} planned */
  async play(op, next, factor, signal, commit, planned) {
    const id = operationId(op);
    const source = op.op === 'delete' ? this.scene : next;
    const frame = operationFrame(op, this.scene, next) || this.followFrame;
    // Start moving before font preparation when the destination board already exists.
    const entering = (this.overview || frame !== this.followFrame) && this.arrangement.canvases.has(frame);
    const camera = entering ? this.follow(frame, this.arrangement, Boolean(factor)) : undefined;
    if (op.op !== 'delete') {
      const ready = loadSceneFonts(Object.values(next.nodes), next);
      if (ready) await ready;
    }
    if (!factor || !source || !id) {
      if (!signal.aborted) { commit(); this.follow(frame, this.arrangement, false); }
      return;
    }
    const node = source.nodes[id];
    if (signal.aborted) return;
    if (op.op === 'layout') {
      const from = op.edits.map(({ id, props }) => {
        const old = this.scene?.nodes[id], element = this.rendered?.elements.get(id);
        if (!old || !element) return null;
        const style = getComputedStyle(element);
        return { id, dx: old.x - (props.x ?? old.x), dy: old.y - (props.y ?? old.y),
          width: props.w === undefined ? undefined : style.width, height: props.h === undefined ? undefined : style.height };
      });
      commit();
      await (camera ?? this.follow(frame, this.arrangement));
      await Promise.all(from.map(move => {
        const current = move && this.rendered?.elements.get(move.id);
        if (!move || !current || !(move.dx || move.dy || move.width || move.height)) return;
        const style = getComputedStyle(current);
        return animate(current, [
          { translate: move.dx + 'px ' + move.dy + 'px', width: move.width, height: move.height },
          { translate: '0px 0px', width: move.width && style.width, height: move.height && style.height }
        ], playback.appear * factor, signal);
      }));
      return;
    }
    const oldFrame = this.scene?.nodes[id] ? rootOf(this.scene, id).id : frame;
    const previous = this.worldBox(this.box(id), oldFrame);
    const { box, arrangement } = op.op === 'delete' ? { box: this.box(id), arrangement: this.arrangement } : this.plan(next, id);
    const target = this.worldBox(box, frame, arrangement);
    if (!target || !box) { commit(); return; }
    await (camera ?? this.follow(frame, arrangement));
    if (signal.aborted) return;
    const newBoard = !this.mounted.has(frame) && arrangement.canvases.has(frame);
    if (newBoard) commit();
    const preload = node.type === 'image' && node.asset ? new Image() : null;
    if (preload && node.asset) preload.src = this.asset(node.asset);
    const decoded = preload?.decode().catch(() => {});
    planned(box);
    const previousElement = this.rendered?.elements.get(id);
    /** @type {HTMLElement|null} */
    let placeholder = null;
    try {
      await this.visit(target, factor, signal);
      if (signal.aborted) return;
      const creating = op.op === 'create' || op.op === 'instance' || op.op === 'part';
      if (creating && (node.type === 'line' || (node.type === 'rect' && Math.min(box.w, box.h) <= 3))) {
        commit();
        const current = this.rendered?.elements.get(id);
        if (current) {
          const { dx, dy } = node.segment ?? { dx: box.w, dy: box.h };
          const horizontal = Math.abs(dx) >= Math.abs(dy);
          const side = horizontal ? (dx < 0 ? 3 : 1) : (dy < 0 ? 0 : 2);
          const clip = [0, 0, 0, 0].map((_, i) => i === side ? '100%' : '0');
          this.outlineBox(target);
          await animate(current, [{ clipPath: 'inset(' + clip.join(' ') + ')' }, { clipPath: 'inset(0)' }],
            playback.appear * factor, signal);
        }
        return;
      }
      const drawn = creating && ['frame', 'rect', 'ellipse', 'image'].includes(node.type);
      if (drawn) {
        if (node.type === 'image' || !node.parent || op.op === 'part' || op.op === 'instance') {
          placeholder = document.createElement('div');
          placeholder.className = 'sg-placeholder';
          this.outline.before(placeholder);
        } else {
          commit();
        }
        const current = this.rendered?.elements.get(id);
        const origin = current?.style.transformOrigin ?? '';
        if (current) current.style.transformOrigin = '0 0';
        handles(this.outline);
        await animateProgress(playback.drag * factor, signal, progress => {
          const bounds = { ...target, w: target.w * progress, h: target.h * progress };
          this.outlineBox(bounds);
          this.movePointer({ x: bounds.x + bounds.w, y: bounds.y + bounds.h });
          if (placeholder) Object.assign(placeholder.style, position(bounds));
          else if (current) current.style.transform = 'scale(' + progress + ')';
        });
        if (current) {
          current.style.transform = '';
          current.style.transformOrigin = origin;
        }
        this.outline.querySelectorAll('.sg-handle').forEach(handle => handle.remove());
        if (signal.aborted) return;
        if (node.type === 'image' && node.asset) {
          await decoded;
          if (signal.aborted) return;
          const sample = arrangement.samples.get(frame);
          if (sample && node.fromSample && this.sampleUrl(frame)) {
            await this.fly({ ...node.fromSample, x: sample.x + node.fromSample.x, y: sample.y + node.fromSample.y },
              target, node.asset, factor, signal);
          }
          if (signal.aborted) return;
          commit();
          const image = this.rendered?.elements.get(id);
          placeholder?.remove();
          if (image && !(sample && node.fromSample && this.sampleUrl(frame))) {
            await animate(image, [{ opacity: 0 }, { opacity: node.opacity }], playback.appear * factor, signal);
          }
        } else if (op.op === 'part') {
          commit();
          placeholder?.remove();
          const contents = op.children.filter(child => !op.revealRows || child.parent === id).flatMap(child => {
            const element = this.rendered?.elements.get(child.id);
            if (!element) return [];
            const visibility = element.style.visibility;
            element.style.visibility = 'hidden';
            return [{ element, visibility, row: op.revealRows?.includes(child.id) }];
          });
          /** @type {Array<typeof contents>} */
          const groups = [];
          for (const item of contents) {
            if (!op.revealRows || item.row || !groups.length) groups.push([item]);
            else groups[groups.length - 1].push(item);
          }
          try {
            for (const group of groups) {
              await delay(playback.partReveal * factor, signal);
              if (signal.aborted) break;
              for (const { element, visibility } of group) element.style.visibility = visibility;
            }
          } finally {
            for (const { element, visibility } of contents) element.style.visibility = visibility;
          }
        } else if ((!node.parent || op.op === 'instance') && !newBoard) commit();
        return;
      }
      this.outlineBox(previous ?? target);
      if (op.op === 'delete' && previousElement) {
        await animate(previousElement, [{ opacity: node.opacity }, { opacity: 0 }], playback.appear * factor, signal);
        if (!signal.aborted) commit();
        return;
      }
      if (!creating) await delay(playback.rest * factor, signal);
      if (signal.aborted) return;
      commit();
      const current = this.rendered?.elements.get(id);
      if (!current) return;
      this.outlineBox(target);
      if (creating && node.type === 'text') await this.type(current, node, factor, signal);
      else if (creating) await animate(current, [{ opacity: 0 }, { opacity: node.opacity }], playback.appear * factor, signal);
      else if (previous) {
        await Promise.all([
          animate(current, [{ transform: offset(previous, target), transformOrigin: '0 0' },
            { transform: 'none', transformOrigin: '0 0' }], playback.appear * factor, signal),
          animate(this.outline, [position(previous), position(target)], playback.appear * factor, signal)
        ]);
      }
    } finally {
      placeholder?.remove();
      this.outline.hidden = true;
      this.outline.querySelectorAll('.sg-handle').forEach(handle => handle.remove());
    }
  }
}
