import { Stage, element } from './stage.js';
import { uiMotion } from './playback-config.js';
import { roots } from '../core/scene.js';

/** @typedef {import('../core/scene.js').Scene} Scene */
/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {ReturnType<Stage['arrange']>} Arrangement */

const modes = /** @type {const} */ (['side', 'overlay', 'canvas']);
/** @typedef {typeof modes[number]} ViewMode */
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const narrow = matchMedia('(max-width: 650px)');
const motionOff = () => reduced.matches || document.documentElement.dataset.motion === '0';
const movement = { duration: uiMotion.move, easing: uiMotion.easeInOut, fill: /** @type {const} */ ('both') };
const clampWipe = (/** @type {number} */ value) => Math.max(0, Math.min(100, Math.round(value)));

/** @param {string|null} value */
const viewMode = value => modes.find(mode => mode === value);

export class Workspace extends Stage {
  group = element('.sg-view-modes');
  modeButtons = [...this.group.querySelectorAll('button')];
  frameNav = element('.sg-frames');
  focusFrame = this.frameQuery === 'all' ? '' : this.frameQuery ?? '';
  drawingFrame = false;
  frameKey = '';
  /** @type {HTMLButtonElement[]} */
  frameButtons = [];
  zoomButton = element('#zoom');
  panels = ['layers', 'props'].map(name => ({
    name,
    button: element('#toggle-' + name),
    panel: element('#' + name + '-panel'),
    open: localStorage.getItem('sg-panel-' + name) !== 'false'
  }));
  preferred = viewMode(new URLSearchParams(location.search).get('view')) ??
    viewMode(localStorage.getItem('sg-view-mode')) ?? 'side';
  mode = /** @type {ViewMode} */ ('canvas');
  hasSamples = false;
  wipe = clampWipe(Number(localStorage.getItem('sg-wipe') ?? 50) || 0);
  samplesVisible = false;
  wipeVisible = false;
  /** @type {Animation|null} */
  sceneMotion = null;
  /** @type {Animation|null} */
  cameraMotion = null;
  /** @type {Animation[]} */
  labelMotions = [];
  version = 0;

  /** @param {string} doc @param {(id:string)=>void} select @param {()=>void} followChanged */
  constructor(doc, select, followChanged) {
    super(doc, false, true, select, followChanged);
    this.sideBySide = false;
    this.view.dataset.view = this.view.dataset.labelView = this.mode;
    for (const [index, button] of this.modeButtons.entries()) {
      button.addEventListener('click', () => this.choose(modes[index]));
    }
    this.group.addEventListener('keydown', event => {
      const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[
        /** @type {'ArrowLeft'|'ArrowUp'|'ArrowRight'|'ArrowDown'} */ (event.key)];
      if (!step) return;
      event.preventDefault();
      const available = this.modeButtons.filter(button => !button.disabled);
      const index = available.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement));
      const button = available[(index + step + available.length) % available.length];
      button?.focus();
      button?.click();
    });
    new ResizeObserver(() => this.underline()).observe(this.group);
    for (const panel of this.panels) panel.button.addEventListener('click', () => this.togglePanel(panel));
    this.syncPanels();
    document.body.dataset.panelsReady = '';
    this.zoomButton.addEventListener('click', () => this.resetCamera());
    window.addEventListener('keydown', event => {
      const target = event.target;
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey ||
          (target instanceof Element && target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'))) return;
      const mode = /^[1-3]$/.test(event.key) ? modes[Number(event.key) - 1] : null;
      const panel = event.key === '[' ? this.panels[0] : event.key === ']' ? this.panels[1] : null;
      if (mode) this.choose(mode);
      else if (panel && !narrow.matches) this.togglePanel(panel);
      else if (event.key === '0') this.resetCamera();
      else if ((event.key === ',' || event.key === '.') && !this.frameNav.hidden) {
        const index = this.frameButtons.findIndex(button => button.dataset.frame === this.focusFrame);
        this.frameButtons[Math.max(1, Math.min(this.frameButtons.length - 1, index + (event.key === '.' ? 1 : -1)))].click();
      }
      else return;
      event.preventDefault();
    });
    window.addEventListener('resize', () => {
      this.syncPanels();
      if (!this.cameraMoved) this.resetCameraLayout();
    });
    reduced.addEventListener('change', () => {
      if (!reduced.matches) return;
      this.setView(this.mode, false);
      if (!this.cameraMoved) this.fit();
    });
  }

  /** @param {ViewMode} mode */
  choose(mode) {
    if (!this.hasSamples && mode !== 'canvas') return;
    if (this.hasSamples) {
      this.preferred = mode;
      localStorage.setItem('sg-view-mode', mode);
    }
    if (mode !== this.mode) {
      const focused = this.group.contains(document.activeElement);
      this.setView(mode);
      if (focused) this.modeButtons[modes.indexOf(mode)].focus();
    }
  }

  /** @param {Record<string,number>} samples */
  setSamples(samples) {
    const first = !this.scene;
    const available = Object.values(samples).some(Boolean);
    super.setSamples(samples);
    if (first || available !== this.hasSamples) {
      this.hasSamples = available;
      this.setView(available ? this.preferred : 'canvas', !first);
    }
    if (!this.group.hasAttribute('data-ready')) {
      // Establish the first selection before enabling the underline's transitions.
      getComputedStyle(this.group, '::after').transform;
      this.group.dataset.ready = '';
    }
  }

  underline() {
    const button = this.modeButtons[modes.indexOf(this.mode)];
    this.group.style.setProperty('--underline-x', button.offsetLeft + 'px');
    this.group.style.setProperty('--underline-width', button.getBoundingClientRect().width + 'px');
  }

  /** @param {Scene} scene */
  frameButtonsFor(scene) {
    const frames = roots(scene);
    const key = JSON.stringify(frames.map(({ id, name }) => [id, name]));
    if (key === this.frameKey) return;
    this.frameKey = key;
    this.frameNav.hidden = frames.length < 2;
    this.view.parentElement?.toggleAttribute('data-frames', !this.frameNav.hidden);
    if (this.frameQuery && frames.some(frame => frame.id === this.frameQuery)) {
      this.focusFrame = this.frameQuery;
    } else if ((!this.focusFrame && this.following) || (this.focusFrame && !frames.some(frame => frame.id === this.focusFrame))) {
      this.focusFrame = frames[0].id;
    }
    this.frameButtons = this.frameNav.hidden ? [] : [{ id: '', name: '전체' }, ...frames].map(({ id, name }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.frame = id;
      button.textContent = name;
      button.title = name + ' · 이전 (,), 다음 (.)';
      button.addEventListener('click', () => this.chooseFrame(id));
      return button;
    });
    this.frameNav.replaceChildren(...this.frameButtons);
    this.syncFrames();
  }

  syncFrames() {
    for (const button of this.frameButtons) {
      button.setAttribute('aria-pressed', String(button.dataset.frame === this.focusFrame));
      button.classList.toggle('is-active', this.drawingFrame && Boolean(this.followFrame) && button.dataset.frame === this.followFrame);
    }
    for (const [id, { canvas }] of this.mounted) {
      const wipe = /** @type {HTMLElement|null} */ (canvas.querySelector('.sg-wipe'));
      if (wipe) wipe.tabIndex = !this.focusFrame || id === this.focusFrame ? 0 : -1;
    }
  }

  /** @param {string} id */
  chooseFrame(id) {
    const focus = this.frameNav.contains(document.activeElement);
    this.suspendFollow();
    this.focusFrame = id;
    this.cameraMoved = false;
    this.syncFrames();
    const button = this.frameButtons.find(button => button.dataset.frame === id);
    button?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (focus) button?.focus({ preventScroll: true });
    this.fit(true);
  }

  /** @param {string} frame @param {Arrangement} [arrangement] @param {boolean} [smooth] @param {boolean} [force] */
  follow(frame, arrangement = this.arrangement, smooth = true, force = false) {
    if (!frame || !arrangement.canvases.has(frame)) return;
    this.trackFrame(frame);
    const move = this.following && (force || this.focusFrame !== frame);
    if (move) {
      this.focusFrame = frame;
      this.cameraMoved = false;
    }
    this.syncFrames();
    if (move) {
      this.fit(smooth, arrangement);
      this.frameButtons.find(button => button.dataset.frame === frame)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    return this.cameraMotion?.finished.then(() => {}, () => {});
  }

  /** @param {Scene} scene @param {Parameters<Stage['arrange']>[1]} rendered @param {boolean} [side] */
  arrange(scene, rendered, side = this.sideBySide) {
    const arrangement = super.arrange(scene, rendered, false);
    if (!side) return arrangement;
    let x = 0;
    const space = this.horizontalSpace();
    const screenGap = space.open ? 24 : 32;
    const singleZoom = Math.min(Math.max(24, space.width - screenGap) / (2 * arrangement.width),
      Math.max(24, this.view.clientHeight - 104) / arrangement.height, 2);
    const gap = arrangement.canvases.size === 1 ? screenGap / singleZoom : 72;
    const frameGap = 96;
    for (const [id, box] of arrangement.canvases) {
      arrangement.samples.set(id, { ...box, x });
      arrangement.canvases.set(id, { ...box, x: x + box.w + gap });
      x += box.w * 2 + gap + frameGap;
    }
    arrangement.width = x - frameGap;
    return arrangement;
  }

  /** @param {Scene} scene */
  render(scene) {
    const previous = this.focusFrame;
    const frameCount = this.frameButtons.length;
    this.frameButtonsFor(scene);
    super.render(scene);
    if (!this.cameraMoved && (previous !== this.focusFrame || frameCount !== this.frameButtons.length)) this.fit();
  }

  updateSamples() {
    super.updateSamples();
    const scene = this.scene;
    if (!scene) return;
    const multi = this.mounted.size > 1;
    const count = multi ? 0 : Object.keys(scene.nodes).length;
    for (const [id, { canvas, sample }] of this.mounted) {
      const overlay = elementIn(canvas, '.sg-sample-overlay');
      const slider = canvas.querySelector('.sg-wipe');
      const hasSample = Boolean(this.sampleUrl(id));
      overlay.hidden = !hasSample || !this.wipeVisible;
      if (hasSample) {
        const handle = /** @type {HTMLElement|null} */ (slider) ?? this.makeSlider(canvas);
        handle.hidden = overlay.hidden;
      } else slider?.remove();
      if (sample) sample.hidden = !this.samplesVisible;
      const box = this.arrangement.canvases.get(id);
      if (!box) continue;
      for (const [board, name, detail] of /** @type {const} */ ([
        [canvas, '캔버스', '객체 ' + count + '개'], [sample, '시안', '참고 이미지']
      ])) {
        if (!board) continue;
        const label = elementIn(board, '.sg-board-label');
        let title = label.querySelector('.sg-board-name');
        let meta = label.querySelector('.sg-board-meta');
        if (!title || !meta) {
          title = document.createElement('span');
          title.className = 'sg-board-name';
          meta = document.createElement('span');
          meta.className = 'sg-board-meta';
          label.replaceChildren(title, meta);
        }
        const text = board === canvas && hasSample && this.view.dataset.labelView === 'overlay' ? this.wipeText(this.wipe) :
          (multi ? scene.nodes[id].name : detail) + ' · ' + Math.round(box.w) + ' × ' + Math.round(box.h);
        if (title.textContent !== name) title.textContent = name;
        if (meta.textContent !== text) meta.textContent = text;
      }
    }
    this.syncFrames();
  }

  /** @param {HTMLElement} canvas */
  makeSlider(canvas) {
    const slider = document.createElement('div');
    slider.className = 'sg-wipe';
    slider.tabIndex = 0;
    slider.setAttribute('role', 'slider');
    slider.setAttribute('aria-label', '시안과 캔버스의 경계');
    slider.setAttribute('aria-valuemin', '0');
    slider.setAttribute('aria-valuemax', '100');
    slider.setAttribute('aria-valuenow', String(this.wipe));
    const handle = document.createElement('i');
    const labels = ['시안', '캔버스'].map(name => {
      const label = document.createElement('span');
      label.textContent = name;
      label.setAttribute('aria-hidden', 'true');
      return label;
    });
    slider.append(handle, ...labels);
    canvas.append(slider);
    slider.addEventListener('keydown', event => {
      const step = event.shiftKey ? 10 : 2;
      const start = this.visibleWipe();
      const value = { ArrowLeft: start - step, ArrowRight: start + step, Home: 0, End: 100 }[
        /** @type {'ArrowLeft'|'ArrowRight'|'Home'|'End'} */ (event.key)];
      if (value === undefined || this.mode !== 'overlay') return;
      event.preventDefault();
      this.setWipe(value);
    });
    /** @param {PointerEvent} event */
    const drag = event => {
      const box = canvas.getBoundingClientRect();
      this.setWipe(100 * (event.clientX - box.left) / box.width);
    };
    slider.addEventListener('pointerdown', event => {
      if (event.button !== 0 || this.mode !== 'overlay') return;
      event.stopPropagation();
      slider.setPointerCapture(event.pointerId);
      drag(event);
    });
    slider.addEventListener('pointermove', event => {
      if (slider.hasPointerCapture(event.pointerId) && this.mode === 'overlay') drag(event);
    });
    return slider;
  }

  /** @param {number} value */
  setWipe(value) {
    // A drag takes over the wipe, including an entry sweep still in progress.
    if (this.sceneMotion?.id === 'workspace-wipe') this.sceneMotion.cancel();
    this.wipe = clampWipe(value);
    localStorage.setItem('sg-wipe', String(this.wipe));
    this.drawWipe(this.wipe);
  }

  visibleWipe() {
    return parseFloat(getComputedStyle(this.world).getPropertyValue('--wipe'));
  }

  /** @param {number} value */
  drawWipe(value) {
    this.world.style.setProperty('--wipe', value + '%');
    for (const slider of this.boards.querySelectorAll('.sg-wipe')) {
      slider.setAttribute('aria-valuenow', String(Math.round(value)));
      const meta = slider.parentElement?.querySelector('.sg-board-meta');
      if (meta && this.view.dataset.labelView === 'overlay') meta.textContent = this.wipeText(this.wipe);
    }
  }

  /** @param {number} value */
  wipeText(value) { return '시안과 겹쳐 보기 · 경계 ' + value + '%'; }

  /** @param {string|undefined} from @param {ViewMode} to @param {boolean} entering */
  fadeLabels(from, to, entering) {
    const visible = entering ? to : from;
    const selectors = [];
    if (from !== to && visible === 'side') selectors.push('.sg-sample:has(img[src]) .sg-board-label');
    if ((from === 'overlay') !== (to === 'overlay')) {
      selectors.push('.sg-canvas:has(.sg-wipe) .sg-board-meta');
      if (visible === 'overlay') selectors.push('.sg-wipe span');
    }
    if (!selectors.length) return;
    this.labelMotions = [...this.boards.querySelectorAll(selectors.join(', '))].map(label =>
      label.animate({ opacity: entering ? [0, 1] : [1, 0] }, {
        duration: uiMotion.fast, fill: entering ? 'none' : 'forwards',
        id: entering ? 'workspace-labels-in' : 'workspace-labels-out'
      }));
  }

  clearLabelMotions() {
    for (const animation of this.labelMotions) animation.cancel();
    this.labelMotions = [];
  }

  /** @param {ViewMode} mode @param {boolean} [animate] */
  async setView(mode, animate = true) {
    const version = ++this.version;
    const hasWipe = this.wipeVisible;
    const startWipe = hasWipe ? this.visibleWipe() : 0;
    const worldStyle = getComputedStyle(this.world);
    const startZoom = parseFloat(worldStyle.getPropertyValue('--view-zoom'));
    const displayed = new Map([...this.mounted].map(([id, { canvas, sample }]) => {
      const canvasX = (this.arrangement.canvases.get(id)?.x ?? 0) + parseFloat(getComputedStyle(canvas).marginLeft);
      const sampleX = sample && this.samplesVisible ?
        (this.arrangement.samples.get(id)?.x ?? this.arrangement.canvases.get(id)?.x ?? 0) + parseFloat(getComputedStyle(sample).marginLeft) : canvasX;
      return [id, { canvasX, sampleX }];
    }));
    this.sceneMotion?.cancel();
    this.sceneMotion = null;
    this.clearLabelMotions();
    const labelView = this.view.dataset.labelView;
    this.mode = mode;
    this.view.dataset.view = this.group.dataset.mode = mode;
    for (const [index, button] of this.modeButtons.entries()) {
      const checked = mode === modes[index];
      button.disabled = !this.hasSamples && modes[index] !== 'canvas';
      button.setAttribute('aria-checked', String(checked));
      button.tabIndex = checked ? 0 : -1;
    }
    this.underline();

    const side = mode === 'side';
    if (!animate || !this.scene || motionOff()) {
      this.view.dataset.labelView = mode;
      this.layout(side);
      this.presentation(side, mode === 'overlay');
      this.drawWipe(mode === 'overlay' ? this.wipe : 0);
      delete this.view.dataset.sampleFront;
      delete this.view.dataset.viewMoving;
      if (!this.cameraMoved) this.fit();
      return;
    }

    this.view.dataset.viewMoving = '';
    this.fadeLabels(labelView, mode, false);
    if (side && hasWipe) {
      if (!await this.sweep(startWipe, 100) || version !== this.version) return;
      this.view.dataset.sampleFront = '';
    }

    const move = side !== this.sideBySide || this.samplesVisible;
    let wipeFrom = startWipe;
    if (move) {
      this.layout(side);
      if (!this.samplesVisible && !hasWipe) delete this.view.dataset.sampleFront;
      this.presentation(true, false);
      // Each pair starts at its displayed position, including during an interrupted move.
      // Use screen-space offsets so camera zoom does not amplify the slide.
      let shifted = false;
      for (const [id, { canvas, sample }] of this.mounted) {
        const before = displayed.get(id);
        const box = this.arrangement.canvases.get(id);
        if (!before || !box) continue;
        const canvasFrom = (before.canvasX - box.x) * startZoom;
        const sampleFrom = (before.sampleX - (this.arrangement.samples.get(id)?.x ?? box.x)) * startZoom;
        canvas.style.setProperty('--board-shift', canvasFrom + 'px');
        sample?.style.setProperty('--board-shift', sampleFrom + 'px');
        if (this.selection.dataset.frame === id) this.selection.style.setProperty('--board-shift', canvasFrom + 'px');
        shifted ||= Boolean(canvasFrom || sampleFrom);
      }
      if (!this.cameraMoved) this.fit(true);
      if (shifted) {
        if (!await this.animateScene([
          { '--board-slide': '1' }, { '--board-slide': '0' }
        ], uiMotion.move, 'workspace-boards') || version !== this.version) return;
      } else if (this.cameraMotion) {
        await this.cameraMotion.finished.catch(() => {});
        if (version !== this.version) return;
      }
      wipeFrom = this.view.hasAttribute('data-sample-front') ? 100 : 0;
    }

    this.view.dataset.labelView = mode;
    this.updateSamples();
    this.clearLabelMotions();
    this.fadeLabels(labelView, mode, true);
    if (!side && (mode === 'overlay' || wipeFrom > 0)) {
      this.drawWipe(wipeFrom);
      this.presentation(false, true);
      if (!await this.sweep(wipeFrom, mode === 'overlay' ? this.wipe : 0) || version !== this.version) {
        if (version === this.version) delete this.view.dataset.viewMoving;
        return;
      }
    }
    delete this.view.dataset.sampleFront;
    delete this.view.dataset.viewMoving;
    this.presentation(side, mode === 'overlay');
  }

  /** @param {boolean} side */
  layout(side) {
    this.sideBySide = side;
    if (!this.scene || !this.rendered) return;
    this.preparedLayout = null;
    this.arrangement = this.arrange(this.scene, this.rendered);
    this.positionBoards();
    this.setSelection(this.selected);
  }

  /** @param {boolean} samples @param {boolean} wipe */
  presentation(samples, wipe) {
    this.samplesVisible = samples;
    this.wipeVisible = wipe;
    this.updateSamples();
  }

  /** @param {number} from @param {number} to */
  async sweep(from, to) {
    this.drawWipe(to);
    if (from === to) return true;
    return this.animateScene([{ '--wipe': from + '%' }, { '--wipe': to + '%' }], uiMotion.wipe, 'workspace-wipe');
  }

  /** @param {Keyframe[]} frames @param {number} duration @param {string} id */
  async animateScene(frames, duration, id) {
    const animation = this.world.animate(frames, { ...movement, duration, id });
    this.sceneMotion = animation;
    const finished = await animation.finished.then(() => true, () => false);
    if (this.sceneMotion === animation) this.sceneMotion = null;
    animation.cancel();
    return finished;
  }

  syncPanels() {
    for (const { name, button, panel, open } of this.panels) {
      const expanded = open || narrow.matches;
      if (!expanded && panel.contains(document.activeElement)) button.focus();
      panel.inert = !expanded;
      button.setAttribute('aria-expanded', String(expanded));
      document.body.dataset[name] = expanded ? 'open' : 'closed';
    }
  }

  /** @param {Workspace['panels'][number]} panel */
  togglePanel(panel) {
    if (narrow.matches) return;
    panel.open = !panel.open;
    localStorage.setItem('sg-panel-' + panel.name, String(panel.open));
    this.syncPanels();
    if (!this.cameraMoved) this.resetCameraLayout(true);
  }

  resetCamera() {
    if (this.sideBySide && this.arrangement.canvases.size === 1) this.layout(true);
    this.resumeFollow();
  }

  /** @param {boolean} [animate] */
  resetCameraLayout(animate = false) {
    if (this.sideBySide && this.arrangement.canvases.size === 1) this.layout(true);
    this.fit(animate);
  }

  interruptCamera() {
    if (!this.cameraMotion) return;
    super.interruptCamera();
    this.cameraMotion.cancel();
    this.cameraMotion = null;
    this.transform();
  }

  transform() {
    for (const [name, value] of Object.entries(this.cameraFrame())) this.world.style.setProperty(name, value);
    this.readZoom(this.zoom);
  }

  cameraFrame() {
    return { '--camera-x': this.x + 'px', '--camera-y': this.y + 'px', '--view-zoom': String(this.zoom) };
  }

  /** @param {number} zoom */
  readZoom(zoom) {
    const label = Math.round(zoom * 100) + '%';
    if (label === this.zoomButton.textContent) return;
    this.zoomButton.textContent = label;
    this.zoomButton.setAttribute('aria-label', '배율 ' + label + ', 화면에 맞추기');
  }

  horizontalSpace() {
    const style = getComputedStyle(document.body);
    const edge = parseFloat(style.getPropertyValue('--edge'));
    const gap = parseFloat(style.getPropertyValue('--panel-gap'));
    const layers = !narrow.matches && document.body.dataset.layers === 'open';
    const props = !narrow.matches && document.body.dataset.props === 'open';
    // A fractional inset keeps composited coordinates within the stage at a panel edge.
    const left = layers ? .125 : edge, right = props ? .125 : edge;
    const width = document.body.clientWidth - left - right -
      (layers ? parseFloat(style.getPropertyValue('--panel')) + gap + edge : 0) -
      (props ? parseFloat(style.getPropertyValue('--property-panel')) + gap + edge : 0);
    return { left, width, open: layers || props };
  }

  /** @param {boolean} [animate] @param {Arrangement} [arrangement] */
  fit(animate = false, arrangement = this.arrangement) {
    const canvas = arrangement.canvases.get(this.focusFrame);
    const sample = this.sideBySide && arrangement.samples.get(this.focusFrame);
    const target = canvas && arrangement.canvases.size > 1 ? {
      x: sample ? Math.min(canvas.x, sample.x) : canvas.x,
      y: canvas.y,
      w: sample ? Math.max(canvas.x + canvas.w, sample.x + sample.w) - Math.min(canvas.x, sample.x) : canvas.w,
      h: canvas.h
    } : null;
    const { x, y, w: width, h: height } = target ?? { x: 0, y: 0, w: arrangement.width, h: arrangement.height };
    const viewHeight = this.view.clientHeight;
    if (!width || !height || !viewHeight) return;
    const space = this.horizontalSpace();
    const { layers, props } = document.body.dataset;
    this.interruptCamera();
    const from = this.cameraFrame();
    const wasFitted = Boolean(this.world.style.getPropertyValue('--view-zoom'));
    const fullSide = this.sideBySide && !narrow.matches &&
      document.body.dataset.layers === 'closed' && document.body.dataset.props === 'closed';
    const reserve = this.sideBySide ? 104 : 160;
    this.zoom = Math.min(Math.max(24, space.width) / width, Math.max(24, viewHeight - reserve) / height, 2);
    this.x = space.left + (space.width - width * this.zoom) / 2 - x * this.zoom;
    this.y = (viewHeight - height * this.zoom - 62) / 2 - y * this.zoom - (fullSide ? 24 : 0);
    this.fitted = true;
    this.transform();
    const to = this.cameraFrame();
    const changed = Object.entries(from).some(([key, value]) => value !== to[/** @type {keyof typeof to} */ (key)]);
    if (!animate || motionOff() || !wasFitted || !changed) {
      this.frameWindow(target);
      return;
    }
    this.frameWindow(null);
    const animation = this.world.animate([from, to], { ...movement, id: 'workspace-camera' });
    this.cameraMotion = animation;
    const read = () => {
      if (this.cameraMotion !== animation) return;
      this.readZoom(parseFloat(getComputedStyle(this.world).getPropertyValue('--view-zoom')));
      requestAnimationFrame(read);
    };
    this.readZoom(Number(from['--view-zoom']));
    requestAnimationFrame(read);
    void animation.finished.then(() => {
      if (this.cameraMotion !== animation) return;
      this.cameraMotion = null;
      animation.cancel();
      this.readZoom(this.zoom);
      this.frameWindow(target);
    }, () => {});
  }

  /** @param {Box|null} target */
  frameWindow(target) {
    this.boards.toggleAttribute('data-frame-window', Boolean(target));
    if (!target) {
      this.boards.style.removeProperty('--frame-window');
      return;
    }
    // Limit the camera aperture to the chosen artboard or pair. The other boards
    // stay mounted at their world coordinates throughout the camera move.
    const { x, y, w, h } = target;
    const left = x - 2, right = x + w + 2, top = y - 24 / this.zoom, bottom = y + h + 64 / this.zoom;
    this.boards.style.setProperty('--frame-window',
      'polygon(' + left + 'px ' + top + 'px,' + right + 'px ' + top + 'px,' +
      right + 'px ' + bottom + 'px,' + left + 'px ' + bottom + 'px)');
  }

  /** @param {{x:number,y:number}} to */
  movePointer(to) {
    if (this.following) {
      // A drag can finish at an artboard edge that is flush with the stage.
      to = {
        x: Math.max((1 - this.x) / this.zoom, Math.min(to.x, (this.view.clientWidth - 17 - this.x) / this.zoom)),
        y: Math.max((1 - this.y) / this.zoom, Math.min(to.y, (this.view.clientHeight - 21 - this.y) / this.zoom))
      };
    }
    super.movePointer(to);
    const nearBoardEdge = [...this.arrangement.canvases.values()].some(box =>
      to.x >= box.x && to.x <= box.x + box.w && to.y >= box.y && to.y <= box.y + box.h &&
      (box.x + box.w - to.x) * this.zoom < 48);
    if (nearBoardEdge) this.cursor.classList.add('is-flipped');
  }
}

/** @param {HTMLElement} container @param {string} selector */
function elementIn(container, selector) {
  return /** @type {HTMLElement} */ (container.querySelector(selector));
}
