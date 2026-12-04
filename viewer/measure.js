import { applyOperation, descendants, operationId, rootOf } from '../core/scene.js';
import { renderScene, renderIcon, styleText, cssColor } from '../core/render.js';
import { fontFamily } from '../core/fonts.js';
import { loadFont, loadSceneFonts, numericFamily } from './fonts.js';
import { validateSvg } from './svg.js';
import { addInteractions } from './prototype.js';
import { enableMotion } from './motion.js';
import { isField } from '../core/interaction.js';

/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {import('../core/scene.js').Scene} Scene */
/** @typedef {import('../core/scene.js').SceneNode} SceneNode */
/** @typedef {import('../core/scene.js').Operation} Operation */
/** @typedef {import('../core/scene.js').Geometry} Geometry */
/** @typedef {{op:Operation,anchor?:{x?:number,y?:number},partOrigin?:{x?:number,y?:number},requestedSize?:{w?:number,h?:number},
  partInk?:Record<string,import('../server/parts.js').InkTarget>}} Prepared */
/** @typedef {{text:string,font:string,weight?:number,weights?:number[],inkHeight?:number,inkWidth?:number,letterSpacing?:number,density?:number,scale?:number,numeric?:boolean}} Fit */

const host = /** @type {HTMLElement} */ (document.querySelector('#measure'));
const context = /** @type {CanvasRenderingContext2D} */ (document.createElement('canvas').getContext('2d'));
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
/** @type {Map<string,number>} */
const baselines = new Map();

/** @param {string} font @param {number} size @param {number} weight @param {boolean} [numeric] */
function fontSpec(font, size, weight, numeric = false) {
  return weight + ' ' + size + 'px ' + (numeric ? numericFamily(font) + ', ' : '') + fontFamily(font);
}

/** @param {Scene} scene @param {string} base @param {string} [frame] */
function paint(scene, base, frame) {
  const rendered = renderScene(scene, asset => base + encodeURIComponent(asset), frame);
  host.replaceChildren(...rendered.boards.values());
  return rendered;
}

/** @param {DOMRect} rect @param {DOMRect} origin @returns {Box} */
function relativeBox(rect, origin) {
  return { x: rect.left - origin.left, y: rect.top - origin.top, w: rect.width, h: rect.height };
}

/** @param {SceneNode} node */
function baselineOffset(node) {
  const key = [node.font, node.size, node.weight, node.lineHeight].join('/');
  if (baselines.has(key)) return /** @type {number} */ (baselines.get(key));
  const probe = document.createElement('div');
  styleText(probe, { ...node, text: 'M' });
  Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', left: '0', top: '0' });
  const marker = document.createElement('span');
  marker.style.display = 'inline-block';
  probe.append(marker);
  document.body.append(probe);
  const range = document.createRange();
  range.selectNodeContents(/** @type {Text} */ (probe.firstChild));
  const offset = marker.getBoundingClientRect().top - range.getBoundingClientRect().top;
  probe.remove();
  if (baselines.size >= 2048) baselines.clear();
  baselines.set(key, offset);
  return offset;
}

/** @param {string} string */
function inkMetric(string) {
  const m = context.measureText(string);
  return { x: -m.actualBoundingBoxLeft, y: -m.actualBoundingBoxAscent,
    w: m.actualBoundingBoxRight + m.actualBoundingBoxLeft,
    h: m.actualBoundingBoxAscent + m.actualBoundingBoxDescent };
}

/** @param {Text} textNode @param {(line:string,rect:DOMRect)=>void} addLine */
function eachTextLine(textNode, addLine) {
  const text = textNode.data;
  const range = document.createRange();
  range.selectNodeContents(textNode);
  const rects = range.getClientRects();

  if (rects.length === 1 && !text.includes('\n')) {
    addLine(text, rects[0]);
  } else {
    let start = 0, end = 0, lastTop = NaN;
    /** @param {number} a @param {number} b */
    function addRange(a, b) {
      if (a === b) return;
      range.setStart(textNode, a);
      range.setEnd(textNode, b);
      addLine(text.slice(a, b), range.getBoundingClientRect());
    }
    for (const { index, segment } of segmenter.segment(text)) {
      if (segment.includes('\n')) {
        addRange(start, end);
        start = end = index + segment.length;
        lastTop = NaN;
        continue;
      }
      range.setStart(textNode, index);
      range.setEnd(textNode, index + segment.length);
      const y = range.getBoundingClientRect().top;
      if (start < end && y !== lastTop) {
        addRange(start, end);
        start = index;
      }
      lastTop = y;
      end = index + segment.length;
    }
    addRange(start, end);
  }
}

/** @param {HTMLElement} element @param {SceneNode} node @param {Box} box @param {DOMRect} origin @returns {Box} */
function textInk(element, node, box, origin) {
  const textNode = element.firstChild;
  const empty = { x: box.x, y: box.y, w: 0, h: 0 };
  if (!(textNode instanceof Text) || !textNode.data.trim()) return empty;

  const style = getComputedStyle(element);
  context.font = fontSpec(node.font ?? 'Pretendard', node.size ?? 16, node.weight ?? 400, node.fontVariantNumeric === 'tabular-nums');
  context.letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing;
  const baseline = baselineOffset(node);
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  eachTextLine(textNode, (line, rect) => {
    if (!line.trim()) return;
    const ink = inkMetric(line);
    if (ink.w <= 0 || ink.h <= 0) return;
    const x = rect.left - origin.left + ink.x;
    const y = rect.top - origin.top + baseline + ink.y;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + ink.w);
    bottom = Math.max(bottom, y + ink.h);
  });
  return Number.isFinite(left) ? { x: left, y: top, w: right - left, h: bottom - top } : empty;
}

/** @param {Scene} scene @param {ReturnType<typeof renderScene>} rendered @returns {Record<string,Geometry>} */
function geometry(scene, rendered) {
  const rotations = [...rendered.elements].filter(([id]) => scene.nodes[id].rotation);
  const angles = rotations.map(([, element]) => element.style.rotate);
  for (const [, element] of rotations) element.style.rotate = 'none';
  const origins = new Map([...rendered.boards].map(([id, element]) => [id, element.getBoundingClientRect()]));
  /** @type {Record<string,Geometry>} */
  const measured = Object.fromEntries(Array.from(rendered.elements, ([id, element]) => {
    const node = scene.nodes[id];
    const origin = /** @type {DOMRect} */ (origins.get(rootOf(scene, id).id));
    const box = relativeBox(element.getBoundingClientRect(), origin);
    const visible = node.visible && node.opacity > 0 && (!node.parent || ancestorVisible(scene, node.parent));
    if (node.type !== 'text') return [id, { box, bounds: box, visible }];
    const step = Math.floor((node.lineHeight ?? (node.size ?? 16) * 1.2) * 64) / 64;
    return [id, { box, bounds: box, visible, ink: textInk(element, node, box, origin), lines: step ? Math.round(box.h / step) : 0 }];
  }));
  for (const [i, [, element]] of rotations.entries()) element.style.rotate = angles[i];
  if (!rotations.length) return measured;

  /** @type {Map<string,DOMMatrix>} */
  const transforms = new Map();
  for (const [id, element] of rendered.elements) {
    const node = scene.nodes[id], value = measured[id];
    let matrix = node.parent ? transforms.get(node.parent) : undefined;
    if (node.rotation) matrix = rotateAround(matrix ?? new DOMMatrix(), value.box, node.rotation);
    if (!matrix) continue;
    transforms.set(id, matrix);
    value.bounds = relativeBox(element.getBoundingClientRect(), /** @type {DOMRect} */ (origins.get(rootOf(scene, id).id)));
    if (value.ink) value.ink = transformBox(value.ink, matrix);
  }
  return measured;
}

/** @param {DOMMatrix} matrix @param {Box} box @param {number} degrees */
function rotateAround(matrix, box, degrees) {
  const x = box.x + box.w / 2, y = box.y + box.h / 2;
  return matrix.translate(x, y).rotate(degrees).translate(-x, -y);
}

/** @param {Box} box @param {DOMMatrix} matrix */
function transformBox(box, matrix) {
  const corners = [box.x, box.x + box.w].flatMap(x => [box.y, box.y + box.h].map(y => matrix.transformPoint({ x, y })));
  const xs = corners.map(point => point.x), ys = corners.map(point => point.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** @param {import('../core/scene.js').Fill|undefined} fill */
function fillColors(fill) {
  return typeof fill === 'object' ? fill.stops.map(stop => stop.color) : [fill];
}

/** @param {import('../core/scene.js').Appearance} appearance */
function appearanceColors(appearance) {
  return [...fillColors(appearance.fill), appearance.color,
    typeof appearance.stroke === 'string' ? appearance.stroke : appearance.stroke?.color];
}

/** @param {Scene} scene @param {string} id @returns {boolean} */
function ancestorVisible(scene, id) {
  const node = scene.nodes[id];
  return node.visible && node.opacity > 0 && (!node.parent || ancestorVisible(scene, node.parent));
}

/** @param {Scene} initial @param {Prepared[]} prepared @param {string} base */
async function measureOps(initial, prepared, base) {
  for (const [index, { op }] of prepared.entries()) {
    const props = op.op === 'create' ? op.node : op.op === 'update' ? op.props : null;
    const added = op.op === 'part' ? [op.node, ...op.children] : props ? [props] : [];
    const colors = added.flatMap(node => [...appearanceColors(node), node.decorationColor,
      ...Object.values(node.states ?? {}).flatMap(state => state ? [...appearanceColors(state),
        ...Object.entries(state).flatMap(([key, value]) => key.startsWith('child:') ?
          appearanceColors(/** @type {import('../core/scene.js').Appearance} */ (value)) : [])] : [])]);
    for (const color of [...colors, ...(op.op === 'instance' ? Object.entries(op.overrides).filter(([name]) =>
      initial.components?.[op.component]?.props.some(prop => prop.name === name && (prop.field === 'fill' || prop.field === 'color')))
      .flatMap(([, value]) => fillColors(/** @type {import('../core/scene.js').Fill} */ (value))) : [])]) {
      if (color && !CSS.supports('color', cssColor(color))) return { invalid: { index, reason: '유효한 CSS 색상 값이 아닙니다. ' + color } };
    }
  }
  let scene = initial;
  let fontScene = initial;
  const fonts = Object.values(fontScene.nodes);
  for (const { op } of prepared) {
    fontScene = applyOperation(fontScene, op);
    if (fontScene.components) fonts.push(...Object.values(fontScene.nodes));
    else if (op.op === 'part') fonts.push(...op.children);
    else if (op.op === 'create' || op.op === 'update') fonts.push(fontScene.nodes[operationId(op)]);
  }
  await loadSceneFonts(fonts, undefined, true);
  await loadSceneFonts(fonts.filter(isField), fontScene);
  const committed = [];
  let measured = geometry(scene, paint(scene, base));
  const initialGeometry = measured;

  for (const { op, anchor, requestedSize, partInk, partOrigin } of prepared) {
    const id = operationId(op);
    const before = measured[id];
    if (op.op === 'update' && before && op.props.sizing) {
      const node = scene.nodes[id];
      for (const axis of /** @type {const} */ (['w', 'h'])) {
        if (op.props.sizing[axis] === 'fixed' && op.props[axis] === undefined &&
          (node.sizing?.[axis] === 'hug' || node.sizing?.[axis] === 'fill' || (axis === 'w' && node.w === 'auto'))) {
          op.props[axis] = before.box[axis];
        }
      }
    }
    if (requestedSize && (op.op === 'create' || op.op === 'update')) {
      const props = op.op === 'create' ? op.node : op.props;
      const node = op.op === 'create' ? op.node : scene.nodes[id];
      const parent = node.parent && scene.nodes[node.parent];
      if (parent && parent.layout !== 'stack') for (const [axis, origin] of /** @type {const} */ ([['w', 'x'], ['h', 'y']])) {
        const size = props[axis], requested = requestedSize[axis], limit = measured[parent.id].box[axis];
        const start = props[origin] ?? node[origin];
        if (typeof size === 'number' && requested !== undefined && start >= 0 && start < limit) {
          const dimension = requested === limit ? requested : size;
          props[axis] = parent.clip === false ? dimension : Math.min(dimension, limit - start);
        }
      }
    }
    if (op.op === 'part' && partInk) {
      for (const child of op.children) {
        const target = partInk[child.id];
        if (!target || !child.text?.trim()) continue;
        const { text, font = 'Pretendard', weight = 400 } = child;
        if (target.h && target.w) {
          const fit = await fitSize({ text, font, weight, inkWidth: target.w, inkHeight: target.h,
            numeric: child.fontVariantNumeric === 'tabular-nums' });
          child.size = fit.size;
          if ('suggestedLetterSpacing' in fit) child.letterSpacing = fit.suggestedLetterSpacing ?? 0;
        }
      }
    }
    scene = applyOperation(scene, op);
    let rendered = paint(scene, base);
    let node = scene.nodes[id];
    if (op.op === 'part' && partOrigin) {
      const { box } = geometry(scene, rendered)[id];
      if (partOrigin.x !== undefined) op.node.x += partOrigin.x - box.x;
      if (partOrigin.y !== undefined) op.node.y += partOrigin.y - box.y;
      rendered = paint(scene, base);
    }
    if (op.op === 'part' && partInk) {
      for (const child of op.children) {
        if (!partInk[child.id] || !child.text?.trim()) continue;
        const element = /** @type {HTMLElement} */ (rendered.elements.get(child.id));
        // Measure the same digit features and spacing that the browser paints.
        element.style.width = 'max-content';
        child.w = Math.max(1, Math.ceil(parseFloat(getComputedStyle(element).width)) + 2);
        element.style.width = child.w + 'px';
      }
      const measured = geometry(scene, rendered);
      for (const child of op.children) {
        const target = partInk[child.id], ink = measured[child.id].ink;
        if (!target || !ink?.w || !child.parent) continue;
        const parent = measured[child.parent].box;
        const dx = target.align === 'right' ? ink.w : target.align === 'center' ? ink.w / 2 : 0;
        child.x += parent.x + target.x - (ink.x + dx);
        if (target.y !== undefined) child.y += parent.y + target.y - (ink.y + (target.centerY ? ink.h / 2 : 0));
      }
      rendered = paint(scene, base);
    }
    if (node?.parent && node.constraints && scene.nodes[node.parent].layout !== 'stack' &&
        (op.op === 'create' || op.op === 'move' || op.op === 'update')) {
      const parent = geometry(scene, rendered)[node.parent].box;
      const previous = node.constraintBasis ?? {};
      const props = op.op === 'update' ? op.props : null;
      const resetWidth = !props || props.constraints || props.w !== undefined || props.x !== undefined || previous.w === undefined;
      const resetHeight = !props || props.constraints || props.h !== undefined || props.y !== undefined || previous.h === undefined;
      const intrinsicWidth = node.w === 'auto' || node.sizing?.w === 'hug';
      const intrinsicHeight = node.type === 'text' || node.sizing?.h === 'hug';
      let natural;
      if ((resetWidth && intrinsicWidth) || (resetHeight && intrinsicHeight)) {
        const free = paint({ ...scene, nodes: { ...scene.nodes, [id]: { ...node, constraints: undefined } } }, base);
        natural = geometry(scene, free)[id].box;
      }
      const basis = {
        w: resetWidth ? parent.w : previous.w,
        h: resetHeight ? parent.h : previous.h,
        childW: resetWidth ? (intrinsicWidth ? natural?.w : undefined) : previous.childW,
        childH: resetHeight ? (intrinsicHeight ? natural?.h : undefined) : previous.childH
      };
      op.constraintBases = { [id]: basis };
      scene.nodes[id] = node = { ...node, constraintBasis: basis };
      rendered = paint(scene, base);
    }
    if (anchor && node?.parent && scene.nodes[node.parent].layout !== 'stack' && (op.op === 'create' || op.op === 'update')) {
      /** @type {Array<[HTMLElement,string]>} */
      const rotations = [];
      for (let target = /** @type {SceneNode | undefined} */ (node); target; target = target.parent ? scene.nodes[target.parent] : undefined) {
        if (!target.rotation) continue;
        const item = /** @type {HTMLElement} */ (rendered.elements.get(target.id));
        rotations.push([item, item.style.rotate]);
        item.style.rotate = 'none';
      }
      const origin = /** @type {HTMLElement} */ (rendered.boards.get(rootOf(scene, id).id)).getBoundingClientRect();
      const element = /** @type {HTMLElement} */ (rendered.elements.get(id));
      const box = relativeBox(element.getBoundingClientRect(), origin);
      let ink = textInk(element, node, box, origin);
      for (const [item, angle] of rotations) item.style.rotate = angle;
      if (node.rotation) ink = transformBox(ink, rotateAround(new DOMMatrix(), box, node.rotation));
      const align = typeof node.w === 'number' ? node.align : undefined;
      const fraction = align === 'right' || align === 'end' ? 1 : align === 'center' ? 0.5 : 0;
      const x = anchor.x === undefined ? node.x : anchor.x + (box.w - ink.w) * fraction - (ink.x - box.x);
      const y = anchor.y === undefined ? node.y : anchor.y - (ink.y - box.y);
      if (op.op === 'create') op.node = { ...op.node, x, y };
      else op.props = { ...op.props, x, y };
      node = { ...node, x, y };
      scene.nodes[id] = node;
      rendered = paint(scene, base);
    }
    measured = geometry(scene, rendered);
    /** @type {Record<string,number>} */
    const heights = {};
    for (const [nodeId, value] of Object.entries(measured)) {
      const text = scene.nodes[nodeId];
      if (text.type !== 'text' || text.h === value.box.h) continue;
      if (op.op === 'create' && nodeId === id) op.node = { ...op.node, h: value.box.h };
      else if (op.op === 'update' && nodeId === id) op.props = { ...op.props, h: value.box.h };
      else heights[nodeId] = value.box.h;
      scene.nodes[nodeId] = { ...text, h: value.box.h };
    }
    if (Object.keys(heights).length) op.textHeights = heights;
    const expanded = op.op === 'part' ? Object.fromEntries([op.node, ...op.children].map(node => [node.id, measured[node.id]])) : undefined;
    committed.push({ op, id, expanded, ...(measured[id] ?? before) });
  }
  return { committed, measured, initialGeometry };
}

/** @param {Fit & {weight:number}} input */
async function fitSize(input) {
  const { font, weight, text, inkHeight, inkWidth, letterSpacing = 0, numeric } = input;
  await loadFont(font, weight, text, numeric);
  /** @param {number} size @param {number} spacing */
  function measure(size, spacing) {
    context.font = fontSpec(font, size, weight, numeric);
    context.letterSpacing = spacing + 'px';
    const lines = text.split('\n').map(inkMetric);
    const visible = lines.map((ink, index) => ({ ...ink, y: ink.y + index * size * 1.2 })).filter(ink => ink.w && ink.h);
    if (!visible.length) return { width: 0, height: 0 };
    return {
      width: Math.max(...visible.map(ink => ink.x + ink.w)) - Math.min(...visible.map(ink => ink.x)),
      height: Math.max(...visible.map(ink => ink.y + ink.h)) - Math.min(...visible.map(ink => ink.y))
    };
  }
  const target = inkHeight ?? /** @type {number} */ (inkWidth);
  /** @param {ReturnType<typeof measure>} ink */
  const dimension = ink => inkHeight === undefined ? ink.width : ink.height;
  let low = 1, high = 2048;
  for (let i = 0; i < 22; i++) {
    const middle = (low + high) / 2;
    if (dimension(measure(middle, letterSpacing)) < target) low = middle;
    else high = middle;
  }
  const candidates = [low, high, (low + high) / 2].map(value => Math.round(value * 64) / 64);
  const size = candidates.reduce((best, candidate) =>
    Math.abs(dimension(measure(candidate, letterSpacing)) - target) <
    Math.abs(dimension(measure(best, letterSpacing)) - target) ? candidate : best);
  const ink = measure(size, letterSpacing);
  if (!dimension(ink) || Math.abs(dimension(ink) - target) > 1) {
    throw new Error('이 텍스트와 글자 크기 범위로 목표 잉크 치수를 맞출 수 없습니다.');
  }
  const result = { size, inkWidth: ink.width, inkHeight: ink.height };
  if (inkHeight === undefined || inkWidth === undefined) return result;
  let min = -size, max = 4096;
  for (let i = 0; i < 22; i++) {
    const middle = (min + max) / 2;
    if (measure(size, middle).width < inkWidth) min = middle;
    else max = middle;
  }
  const suggested = Math.round(((min + max) / 2) * 64) / 64;
  return { ...result, widthDifference: ink.width - inkWidth,
    suggestedLetterSpacing: Math.abs(measure(size, suggested).width - inkWidth) <= 1 ? suggested : null };
}

/** @param {string} text @param {string} font @param {number} weight @param {number} size @param {number} spacing @param {number} scale */
function rasterInk(text, font, weight, size, spacing, scale) {
  const lines = text.split('\n');
  context.font = fontSpec(font, size * scale, weight);
  context.letterSpacing = spacing * scale + 'px';
  const boxes = lines.map(inkMetric);
  const left = Math.min(...boxes.map(box => box.x));
  const top = Math.min(...boxes.map((box, i) => box.y + size * scale * 1.2 * i));
  const width = Math.ceil(Math.max(...boxes.map(box => box.x + box.w)) - left) + 4;
  const height = Math.ceil(Math.max(...boxes.map((box, i) => box.y + box.h + size * scale * 1.2 * i)) - top) + 4;
  if (width * height > 8_000_000 || width > 32767 || height > 32767) throw new Error('글자 잉크 영역이 너무 큽니다.');
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const raster = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d', { willReadFrequently: true }));
  raster.font = context.font;
  raster.letterSpacing = context.letterSpacing;
  lines.forEach((line, i) => raster.fillText(line, 2 - left, 2 - top + size * scale * 1.2 * i));
  const pixels = raster.getImageData(0, 0, width, height).data;
  let x0 = width, y0 = height, x1 = -1, y1 = -1, count = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (pixels[(y * width + x) * 4 + 3] < 128) continue;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); count++;
  }
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  return { width: w / scale, height: h / scale, density: count ? count / (w * h) : 0 };
}

/** @param {Fit} input */
async function fitText(input) {
  if (input.density === undefined) return fitSize({ ...input, weight: input.weight ?? 400 });
  const { text, font, inkWidth = 0, inkHeight = 0, density, scale = 1, letterSpacing = 0 } = input;
  const weights = [...new Set(input.weights ?? [input.weight ?? 400])];
  const letters = Math.max(...text.split('\n').map(line => [...segmenter.segment(line)].length));
  const candidates = [];
  for (const weight of weights) {
    const fit = await fitSize({ ...input, weight });
    const widthFit = await fitSize({ ...input, inkHeight: undefined, weight });
    // Prefer raster dimensions close to the sample before comparing densities across weights.
    const sizes = [...new Set([fit.size, widthFit.size].flatMap(estimate =>
      Array.from({ length: 13 }, (_, i) => Math.max(1, Math.round(estimate * 4 + i - 6) / 4))))];
    const measurements = sizes.map(size => {
      const ink = rasterInk(text, font, weight, size, letterSpacing, scale);
      const error = Math.abs(ink.height - inkHeight) / Math.max(1, inkHeight) +
        Math.abs(ink.width - inkWidth) / Math.max(1, inkWidth);
      return { size, ink, error };
    }).sort((a, b) => a.error - b.error || Math.abs(a.ink.density - density) - Math.abs(b.ink.density - density));
    const { size, ink } = measurements[0];
    const spacing = letterSpacing + (inkWidth - ink.width) / Math.max(1, letters - 1);
    const adjusted = rasterInk(text, font, weight, size, spacing, scale);
    candidates.push({ weight, size, density: adjusted.density, inkWidth: ink.width, inkHeight: ink.height,
      widthDifference: ink.width - inkWidth, suggestedLetterSpacing: spacing });
  }
  const best = candidates.reduce((a, b) => Math.abs(a.density - density) <= Math.abs(b.density - density) ? a : b);
  return { ...best, sampleDensity: density, candidates };
}

/** @param {Scene} scene @param {string} base @param {{url:string,opacity:number}|null} overlay @param {string} [frame] */
async function draw(scene, base, overlay, frame) {
  const nodes = frame ? descendants(scene, frame).map(id => scene.nodes[id]) : Object.values(scene.nodes);
  await loadSceneFonts(nodes, scene, true);
  host.style.width = '';
  host.style.height = '';
  const rendered = paint(scene, base, frame);
  if (overlay) {
    const image = document.createElement('img');
    image.src = overlay.url;
    Object.assign(image.style, { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', opacity: String(overlay.opacity) });
    rendered.root.after(image);
    const box = rendered.root.getBoundingClientRect();
    host.style.width = box.width + 'px';
    host.style.height = box.height + 'px';
  }
  await Promise.all(Array.from(host.querySelectorAll('img'), image => image.decode()));
  return geometry(scene, rendered);
}

/** @param {Scene} scene @param {string} frame @param {string} base @param {string} [playUrl] */
async function exportMarkup(scene, frame, base, playUrl) {
  const nodes = descendants(scene, frame).map(id => scene.nodes[id]);
  const board = scene.nodes[frame];
  const interactive = (board.motion ? [board, ...nodes] : nodes).some(node => node.role || node.link || node.states);
  const measured = interactive ? await draw(scene, base, null, frame) : {};
  const rendered = renderScene(scene, asset => (playUrl ? base : './assets/') + encodeURIComponent(asset), frame, interactive);
  const interactions = interactive ? addInteractions(scene, rendered, measured, link => link.url ??
    (playUrl ? playUrl + (playUrl.includes('?') ? '&' : '?') + 'frame=' + encodeURIComponent(link.frame ?? '') :
      './' + (link.frame === scene.document.root ? 'index.html' : link.frame + '.html')), Boolean(playUrl)) :
    { css: '', forms: '', script: '' };
  const { root, elements } = rendered;
  const motion = root.matches('[data-motion]') || root.querySelector('[data-motion]') ?
    '<script>(' + enableMotion.toString() + ')();</script>' : '';
  /** @type {Map<string,HTMLElement[]>} */
  const groups = new Map();
  for (const element of elements.values()) {
    if (!element.className) continue;
    const group = groups.get(element.className) ?? [];
    group.push(element);
    groups.set(element.className, group);
  }
  const rules = [];
  for (const [name, group] of groups) {
    const shared = [...group[0].style].filter(property => group.every(node =>
      node.style.getPropertyValue(property) === group[0].style.getPropertyValue(property) &&
      !node.style.getPropertyPriority(property)));
    if (shared.length) rules.push('.' + name + '{' + shared.map(property =>
      property + ':' + group[0].style.getPropertyValue(property)).join(';') + '}');
    for (const node of group) for (const property of shared) node.style.removeProperty(property);
  }
  return interactions.css + (rules.length ? '<style>' + rules.join('\n') + '</style>\n' : '') +
    root.outerHTML + interactions.forms + interactions.script + motion;
}

/** @typedef {{font:string,weight?:number,label?:string}} FontPreview */
/** @typedef {{width?:number,maxLines?:number,lineHeight?:number,letterSpacing?:number,wordBreak?:SceneNode['wordBreak']}} PreviewOptions */
/** @param {string} sample @param {FontPreview[]} fonts @param {number} size @param {PreviewOptions} [options] */
async function previewFonts(sample, fonts, size, options = {}) {
  const { width: column, maxLines, lineHeight, letterSpacing = 0, wordBreak = 'keep-all' } = options;
  await Promise.all(fonts.map(({ font, weight }) => loadFont(font, weight, sample)));
  const rowHeight = Math.ceil(size * 1.65 + 8), labelWidth = 290, x = labelWidth + 16;
  let widest = column ?? 0;
  let height = 0;
  host.replaceChildren();
  const elements = fonts.map(({ font, weight = 400, label }, index) => {
    const row = document.createElement('div');
    Object.assign(row.style, { display: 'flex', alignItems: 'center', padding: '0 16px', boxSizing: 'border-box',
      background: index % 2 ? '#f3f4f0' : '#fff', color: '#14201b' });
    const name = document.createElement('span');
    name.style.cssText = 'font: 14px system-ui, sans-serif; flex: 0 0 ' + labelWidth + 'px';
    name.textContent = label ?? font;
    const line = document.createElement('span');
    const spec = fontSpec(font, size, weight);
    if (column === undefined) {
      line.style.cssText = 'white-space:pre; font:' + spec;
      if (lineHeight !== undefined) line.style.lineHeight = lineHeight + 'px';
      if (letterSpacing) line.style.letterSpacing = letterSpacing + 'px';
      line.textContent = sample;
    } else {
      styleText(line, /** @type {SceneNode} */ ({ text: sample, font, weight, size, lineHeight, letterSpacing,
        wordBreak, color: '#14201b' }));
      Object.assign(line.style, { flex: 'none', width: column + 'px' });
      row.style.backgroundImage = 'linear-gradient(#d6dad6, #d6dad6), linear-gradient(#d6dad6, #d6dad6)';
      row.style.backgroundSize = '1px 100%';
      row.style.backgroundRepeat = 'no-repeat';
      row.style.backgroundPosition = x + 'px 0, ' + (x + column) + 'px 0';
    }
    row.append(name, line);
    host.append(row);
    return { row, line, spec, font, weight };
  });
  const rows = elements.map(({ row, line, spec, font, weight }) => {
    context.font = spec;
    context.letterSpacing = letterSpacing + 'px';
    let lines = 1, overflow = false, inkWidth = 0, h = rowHeight;
    if (column === undefined) {
      widest = Math.max(widest, context.measureText(sample).width);
      inkWidth = inkMetric(sample).w;
      if (lineHeight !== undefined) h = Math.max(h, Math.ceil(lineHeight));
    } else {
      const bounds = line.getBoundingClientRect();
      const lineStep = Math.floor((lineHeight ?? size * 1.2) * 64) / 64; // CSS layout units in Chromium.
      lines = lineStep > 0 ? Math.max(1, Math.round(bounds.height / lineStep)) : 1;
      h = Math.max(h, Math.ceil(bounds.height + 24));
      let inkRight = 0;
      if (line.firstChild instanceof Text) eachTextLine(line.firstChild, (text, rect) => {
        const ink = inkMetric(text);
        inkWidth = Math.max(inkWidth, ink.w);
        inkRight = Math.max(inkRight, rect.left - bounds.left + ink.x + ink.w);
      });
      widest = Math.max(widest, inkRight, line.scrollWidth);
      // Find words that need emergency CSS breaks even if the rendered text fits after breaking.
      line.style.overflowWrap = 'normal';
      line.style.width = 'min-content';
      const wordWidth = line.getBoundingClientRect().width;
      line.style.width = column + 'px';
      line.style.overflowWrap = 'anywhere';
      overflow = wordWidth > bounds.width || inkWidth > column;
    }
    const y = height;
    height += h;
    row.style.height = h + 'px';
    return { font, weight, x, y, w: column ?? 0, h, lines, inkWidth,
      fill: column === undefined ? null : Number((inkWidth / column).toFixed(2)),
      overflow: overflow || (maxLines !== undefined && lines > maxLines) };
  });
  const width = Math.max(560, Math.ceil(widest) + labelWidth + 40);
  if (width > 8192 || width * height > 20_000_000) throw new Error('글꼴 미리보기 이미지가 너무 큽니다.');
  for (const [index, { row }] of elements.entries()) {
    row.style.width = width + 'px';
    if (column === undefined) rows[index].w = width - x;
  }
  return { width, height, rows };
}

/** @param {SceneNode[]} icons @param {number} size */
function previewIcons(icons, size) {
  host.replaceChildren();
  const columns = Math.min(6, icons.length), w = Math.max(156, size + 28), h = size + 50;
  const width = columns * w, height = Math.ceil(icons.length / columns) * h;
  const grid = document.createElement('div');
  grid.style.cssText = 'display:grid;grid-template-columns:repeat(' + columns + ',' + w + 'px);width:' + width + 'px;background:#f3f4f0';
  const cells = icons.map((node, i) => {
    const cell = document.createElement('div');
    cell.style.cssText = 'display:grid;justify-items:center;align-content:center;gap:8px;color:#14201b;box-sizing:border-box;height:' + h + 'px;border:1px solid #e3e6ea';
    const glyph = document.createElement('div');
    glyph.style.cssText = 'width:' + size + 'px;height:' + size + 'px';
    renderIcon(node, glyph);
    const label = document.createElement('div');
    label.style.cssText = 'font:11px/12px system-ui,sans-serif;text-align:center;overflow-wrap:anywhere';
    label.textContent = node.set + ':' + node.name;
    cell.append(glyph, label);
    grid.append(cell);
    return { x: i % columns * w, y: Math.floor(i / columns) * h, w, h };
  });
  host.append(grid);
  return { width, height, cells };
}

/** @param {string[]} ids */
function textPaint(ids) {
  return ids.map(id => {
    const element = /** @type {HTMLElement} */ (host.querySelector('[data-node-id="' + CSS.escape(id) + '"]'));
    const color = getComputedStyle(element).color;
    let opacity = 1;
    const clips = [];
    for (let at = element; at && at !== host; at = /** @type {HTMLElement} */ (at.parentElement)) {
      const css = getComputedStyle(at);
      opacity *= Number(css.opacity);
      if (at !== element && css.overflow !== 'visible') clips.push(at.getBoundingClientRect().toJSON());
    }
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    return { id, rgba: [...context.getImageData(0, 0, 1, 1).data], opacity, clips };
  });
}

const noInk = document.createElement('style');
noInk.textContent = '[data-sg-ink="hide"]{-webkit-text-fill-color:transparent!important;text-decoration-color:transparent!important}' +
  '[data-sg-ink="probe"]{-webkit-text-fill-color:#ff00ff!important;text-decoration-color:#ff00ff!important}';
document.head.append(noInk);
/** @param {string[]} ids @param {'hide'|'probe'|null} mode */
function markInk(ids, mode) {
  for (const id of ids) {
    const el = host.querySelector('[data-node-id="' + CSS.escape(id) + '"]');
    if (mode) el?.setAttribute('data-sg-ink', mode);
    else el?.removeAttribute('data-sg-ink');
  }
}

export const measurement = { measureOps, fitText, draw, exportMarkup, validateSvg, previewFonts, previewIcons, textPaint, markInk };
Object.assign(window, { measurement });
