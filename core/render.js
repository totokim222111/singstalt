import { lineInsets, roots } from './scene.js';
import { fontFamily, fontKey } from './fonts.js';
import { componentClass } from './components.js';
import { fieldText, fieldValue, isField, withAppearance } from './interaction.js';

/** @typedef {import('./scene.js').Scene} Scene */
/** @typedef {import('./scene.js').SceneNode} SceneNode */
/** @typedef {import('./scene.js').Padding} Padding */
const svgNamespace = 'http://www.w3.org/2000/svg';

/** @param {string} value */
export function cssColor(value) {
  return value.startsWith('$') ? 'var(--' + value.slice(1) + ')' : value;
}

/** @param {CSSStyleDeclaration} style @param {import('./scene.js').Fill} fill */
export function paintFill(style, fill) {
  if (typeof fill === 'string') {
    style.backgroundColor = cssColor(fill);
    return;
  }
  const direction = fill.type === 'linear' ? fill.angle + 'deg' :
    'ellipse ' + (fill.r * 100) + '% ' + (fill.r * 100) + '% at ' + (fill.cx * 100) + '% ' + (fill.cy * 100) + '%';
  const stops = fill.stops.map(({ at, color }) => cssColor(color) + ' ' + (at * 100) + '%');
  style.backgroundImage = fill.type + '-gradient(' + direction + ', ' + stops.join(', ') + ')';
}

/** @param {import('./scene.js').Length} value */
function cssLength(value) {
  return typeof value === 'number' ? value + 'px' : 'var(--' + value.slice(1) + ')';
}

/** @param {Padding|undefined} padding */
function cssPadding(padding) {
  if (typeof padding !== 'object') return cssLength(padding ?? 0);
  const sides = Array.isArray(padding) ? padding : [padding.top, padding.right, padding.bottom, padding.left];
  return sides.map(cssLength).join(' ');
}

/** @param {string|undefined} value */
function flexAlignment(value) {
  if (value === 'start' || value == null) return 'flex-start';
  if (value === 'end') return 'flex-end';
  return value;
}

/** @param {HTMLElement} element @param {SceneNode} node */
export function styleText(element, node) {
  Object.assign(element.style, {
    fontFamily: fontFamily(node.font),
    fontSize: (node.size ?? 16) + 'px',
    fontWeight: String(node.weight ?? 400),
    lineHeight: (node.lineHeight ?? (node.size ?? 16) * 1.2) + 'px',
    letterSpacing: (node.letterSpacing ?? 0) + 'px',
    color: cssColor(node.color ?? '#171717'),
    textAlign: node.align ?? 'left',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    wordBreak: node.wordBreak ?? 'normal',
    fontVariantNumeric: node.fontVariantNumeric ?? '',
    textDecorationLine: node.decoration ?? '',
    textDecorationColor: node.decorationColor ? cssColor(node.decorationColor) : '',
    textUnderlineOffset: node.underlineOffset === undefined ? '' : node.underlineOffset + 'px'
  });
  element.textContent = node.text ?? '';
}

/** @param {HTMLElement} element @param {SceneNode} node */
function paintBorder(element, node) {
  const stroke = node.stroke;
  if (!stroke?.width) return;
  const color = cssColor(stroke.color);
  if (!stroke.sides && !stroke.dash) {
    element.style.boxShadow = 'inset 0 0 0 ' + stroke.width + 'px ' + color;
    return;
  }
  const sides = /** @type {const} */ (['top', 'right', 'bottom', 'left']);
  const active = new Set(stroke.sides ?? sides);
  const border = stroke.width + 'px solid ';
  if (!stroke.dash) {
    for (const side of active) element.style.setProperty('border-' + side, border + color);
    return;
  }

  // Paint the actual rounded border, masking each side with the requested dash period.
  const corners = ['0 0', '100% 0', '100% 100%', '0 100%'];
  const [dash, gap] = stroke.dash;
  for (const [i, side] of sides.entries()) {
    if (!active.has(side)) continue;
    const layer = document.createElement('span');
    layer.setAttribute('aria-hidden', 'true');
    Object.assign(layer.style, {
      position: 'absolute', pointerEvents: 'none', boxSizing: 'border-box', borderRadius: 'inherit',
      inset: '0',
      border: border + color, clipPath: 'polygon(' + corners[i] + ',' + corners[(i + 1) % 4] + ',50% 50%)',
      maskImage: 'repeating-linear-gradient(' + (i % 2 ? 'to bottom' : 'to right') + ', #000 0 ' +
        dash + 'px, transparent ' + dash + 'px ' + (dash + gap) + 'px)'
    });
    element.append(layer);
  }
}

/** @param {HTMLElement} element @param {SceneNode} node */
function paintLine(element, node) {
  const { dx, dy } = /** @type {NonNullable<SceneNode['segment']>} */ (node.segment);
  const width = node.stroke?.width ?? 1;
  const { x: insetX, y: insetY } = lineInsets(dx, dy, width);
  const svg = document.createElementNS(svgNamespace, 'svg');
  const line = document.createElementNS(svgNamespace, 'line');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');
  svg.style.display = 'block';
  for (const [key, value] of Object.entries({
    x1: insetX + Math.max(0, -dx), y1: insetY + Math.max(0, -dy),
    x2: insetX + Math.max(0, dx), y2: insetY + Math.max(0, dy),
    'stroke-width': width
  })) line.setAttribute(key, String(value));
  if (node.segment?.byEndpoints && Number.isInteger(width) && (!dx || !dy)) line.setAttribute('shape-rendering', 'crispEdges');
  const fill = node.stroke?.color ?? node.fill ?? '#171717';
  if (typeof fill === 'string') line.style.stroke = cssColor(fill);
  else {
    const gradient = document.createElementNS(svgNamespace, fill.type + 'Gradient');
    gradient.id = node.id + '-stroke';
    const w = Number(node.w) || 1, h = node.h || 1;
    // Horizontal and vertical SVG lines have a degenerate object bounding box.
    gradient.setAttribute('gradientUnits', 'userSpaceOnUse');
    if (fill.type === 'linear') {
      const angle = fill.angle * Math.PI / 180;
      const x = Math.sin(angle), y = -Math.cos(angle);
      const length = (Math.abs(x * w) + Math.abs(y * h)) / 2;
      for (const [key, value] of Object.entries({ x1: w / 2 - x * length, y1: h / 2 - y * length,
        x2: w / 2 + x * length, y2: h / 2 + y * length })) {
        gradient.setAttribute(key, String(value));
      }
    } else {
      gradient.setAttribute('gradientTransform', 'scale(' + w + ' ' + h + ')');
      for (const key of /** @type {const} */ (['cx', 'cy', 'r'])) gradient.setAttribute(key, String(fill[key]));
    }
    for (const { at, color } of fill.stops) {
      const stop = document.createElementNS(svgNamespace, 'stop');
      stop.setAttribute('offset', String(at));
      stop.style.stopColor = cssColor(color);
      gradient.append(stop);
    }
    const defs = document.createElementNS(svgNamespace, 'defs');
    defs.append(gradient);
    svg.append(defs);
    line.style.stroke = 'url(#' + gradient.id + ')';
  }
  if (node.stroke?.dash) line.setAttribute('stroke-dasharray', node.stroke.dash.join(' '));
  svg.append(line);
  element.append(svg);
}

/** @param {SceneNode} node @param {HTMLElement} element */
export function renderIcon(node, element) {
  if (node.icon) {
    const template = document.createElement('template');
    template.innerHTML = '<svg xmlns="' + svgNamespace + '" viewBox="' + node.icon.viewBox + '">' + node.icon.body + '</svg>';
    const svg = /** @type {SVGSVGElement} */ (template.content.firstElementChild);
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', '100%');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.display = 'block';
    svg.style.color = node.icon.colored ? '#171717' : cssColor(node.color ?? '#171717');
    if (node.icon.legacyStroke) {
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      svg.setAttribute('stroke-width', String(node.strokeWidth ?? 2));
    }
    if (node.strokeWidth !== undefined && !node.icon.colored) {
      for (const part of svg.querySelectorAll('[stroke-width]')) part.setAttribute('stroke-width', String(node.strokeWidth));
    }
    prefixSvgIds(svg, node.id + '-');
    element.append(svg);
    return;
  }
  const svg = document.createElementNS(svgNamespace, 'svg');
  const attributes = {
    xmlns: svgNamespace, width: '100%', height: '100%', viewBox: '0 0 24 24', fill: 'none',
    'stroke-width': String(node.strokeWidth ?? 2),
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true'
  };
  for (const [key, value] of Object.entries(attributes)) svg.setAttribute(key, value);
  svg.style.display = 'block';
  svg.style.stroke = cssColor(node.color ?? '#171717');
  for (const [tag, attrs] of node.parts ?? []) {
    const child = document.createElementNS(svgNamespace, tag);
    for (const [key, value] of Object.entries(attrs)) child.setAttribute(key, value);
    svg.append(child);
  }
  element.append(svg);
}

/** @param {Element} svg @param {string} prefix */
function prefixSvgIds(svg, prefix) {
  for (const child of [svg, ...svg.querySelectorAll('*')]) {
    for (const { name, value } of [...child.attributes]) {
      if (name === 'id') child.setAttribute(name, prefix + value);
      else if ((name === 'href' || name === 'xlink:href') && value.startsWith('#')) child.setAttribute(name, '#' + prefix + value.slice(1));
      else if (value.includes('url(')) child.setAttribute(name, value.replace(/url\(#([\w.-]+)\)/g, 'url(#' + prefix + '$1)'));
    }
  }
}

/** @param {HTMLElement} element @param {SceneNode} node @param {SceneNode} parent */
function constrain(element, node, parent) {
  for (const axis of /** @type {const} */ (['w', 'h'])) {
    const horizontal = axis === 'w';
    const rule = horizontal ? node.constraints?.h : node.constraints?.v;
    if (!rule || rule === 'left' || rule === 'top') continue;
    const start = horizontal ? 'left' : 'top', end = horizontal ? 'right' : 'bottom';
    const size = horizontal ? 'width' : 'height';
    const coordinate = horizontal ? node.x : node.y;
    const basis = node.constraintBasis?.[axis] ?? Number(parent[axis]);
    if (!Number.isFinite(basis)) continue;
    if (rule === 'center') {
      const offset = coordinate - basis / 2;
      element.style[start] = 'calc(50% ' + (offset < 0 ? '- ' : '+ ') + Math.abs(offset) + 'px)';
      continue;
    }
    const dimension = horizontal ? node.constraintBasis?.childW ?? Number(node[axis]) : node.constraintBasis?.childH ?? node.h;
    const trailing = basis - coordinate - (Number.isFinite(dimension) ? dimension : 0);
    element.style[end] = trailing + 'px';
    if (rule === 'stretch') element.style[size] = 'auto';
    else element.style[start] = 'auto';
  }
}

/** @param {Scene} scene @param {(asset:string)=>string} assetUrl @param {string} [frame] @param {boolean} [liveStates] */
export function renderScene(scene, assetUrl, frame, liveStates = false) {
  /** @type {Map<string, HTMLElement>} */
  const elements = new Map();
  /** @type {Map<string, string>} */
  const fieldContents = new Map();

  /** @param {SceneNode} original @param {import('./scene.js').Appearance} [inherited] */
  function renderNode(original, inherited) {
    let node = inherited ? withAppearance(original, inherited) : original;
    /** @type {Map<string,import('./scene.js').Appearance>} */
    const childStyles = new Map();
    const states = node.states;
    if (!liveStates && states) {
      for (const state of /** @type {const} */ (['checked', 'selected', 'disabled'])) {
        const appearance = node[state] && states[state];
        if (!appearance) continue;
        node = withAppearance(node, appearance);
        for (const id of scene.children[node.id] ?? []) {
          const child = scene.nodes[id];
          const change = appearance[`child:${child.name}`];
          if (change) childStyles.set(id, { ...childStyles.get(id), ...change });
        }
      }
    }
    if (node.partDetail === 'switch-track' && !liveStates && node.parent && scene.nodes[node.parent].checked) {
      node = { ...node, justify: 'end' };
    }
    const textSource = isField(node) ? fieldText(scene, node) : undefined;
    if (isField(node)) fieldContents.set(textSource?.id ?? node.id, fieldValue(node, textSource) || node.placeholder || '');
    const element = node.type === 'image' ? document.createElement('img') : document.createElement('div');
    const root = node.parent === null;
    const parent = node.parent ? scene.nodes[node.parent] : null;
    const stack = parent?.layout === 'stack';
    const sizing = { w: node.sizing?.w ?? (node.w === 'auto' ? 'hug' : 'fixed'),
      h: node.sizing?.h ?? (node.type === 'text' ? 'hug' : 'fixed') };
    const { style } = element;
    element.dataset.nodeId = node.id;
    element.dataset.nodeType = node.type;
    const cssClass = componentClass(node);
    if (cssClass) element.classList.add(cssClass);
    elements.set(node.id, element);
    Object.assign(style, {
      boxSizing: 'border-box', position: stack || root ? 'relative' : 'absolute',
      verticalAlign: root ? 'top' : '',
      left: stack || root ? '' : node.x + 'px', top: stack || root ? '' : node.y + 'px',
      width: sizing.w === 'hug' || node.w === 'auto' ? 'auto' : node.w + 'px',
      height: node.type === 'text' || sizing.h === 'hug' ? 'auto' : node.h + 'px',
      minWidth: '0', minHeight: '0', flex: 'none',
      rotate: node.rotation ? node.rotation + 'deg' : '',
      opacity: String(node.opacity), visibility: node.visible ? 'inherit' : 'hidden',
      display: node.type === 'frame' && node.layout === 'stack' ? (root && sizing.w === 'hug' ? 'inline-flex' : 'flex') : 'block',
      borderRadius: node.type === 'ellipse' ? '50%' : Array.isArray(node.radius) ? node.radius.map(cssLength).join(' ') : cssLength(node.radius ?? 0),
      overflow: node.clip ? 'hidden' : 'visible'
    });
    if (node.motion) {
      element.dataset.motion = JSON.stringify(node.motion);
      if (node.motion.type === 'swap') style.setProperty('opacity', '0', 'important');
      if (node.motion.type === 'compare') style.clipPath = 'inset(0 0 0 ' + node.motion.value + '%)';
    }
    if (stack) {
      const column = parent.direction === 'column';
      const cross = column ? 'w' : 'h';
      if (sizing[column ? 'h' : 'w'] === 'fill') style.flex = '1 1 0';
      if (sizing[cross] === 'fill') {
        style.alignSelf = 'stretch';
        style[column ? 'width' : 'height'] = 'auto';
      } else if (sizing[cross] === 'hug' && (node.sizing?.[cross] === 'hug' || (cross === 'w' && node.w === 'auto')) &&
          (!parent.align || parent.align === 'stretch')) {
        style.alignSelf = 'flex-start';
      }
    } else if (parent) {
      constrain(element, node, parent);
    }
    if (node.type === 'line' && node.segment) {
      paintLine(element, node);
    } else if (node.type === 'frame' || node.type === 'rect' || node.type === 'ellipse' || node.type === 'line') {
      paintFill(style, node.fill ?? 'transparent');
      paintBorder(element, node);
    }
    if (node.type === 'frame' && node.layout === 'stack') {
      Object.assign(style, {
        flexDirection: node.direction ?? 'row', gap: cssLength(node.gap ?? 0),
        padding: cssPadding(node.padding), alignItems: flexAlignment(node.align),
        justifyContent: flexAlignment(node.justify)
      });
    }
    if (node.type === 'text' || fieldContents.has(node.id)) {
      const text = fieldContents.get(node.id) ?? node.text;
      if (text) element.dataset.font = fontKey(node.font ?? 'Pretendard');
      styleText(element, { ...node, text, wordBreak: node.wordBreak ?? scene.document.wordBreak });
    }
    if (element instanceof HTMLImageElement) {
      element.src = assetUrl(node.asset ?? '');
      element.alt = node.alt ?? node.name;
      element.draggable = false;
      style.objectFit = node.fit ?? 'cover';
      style.overflow = 'hidden';
    }
    if (node.type === 'icon') {
      element.dataset.iconSet = node.set ?? 'lucide';
      renderIcon(node, element);
    }
    if (node.type === 'svg') {
      const svg = new DOMParser().parseFromString(node.markup ?? '', 'image/svg+xml').documentElement;
      prefixSvgIds(svg, node.id + '-');
      if (node.color) style.color = cssColor(node.color);
      svg.setAttribute('width', '100%');
      svg.setAttribute('height', '100%');
      element.append(svg);
    }
    if (root) {
      for (const [name, value] of Object.entries(scene.document.tokens.colors)) style.setProperty('--' + name, value);
      for (const [name, value] of Object.entries(scene.document.tokens.numbers ?? {})) style.setProperty('--' + name, cssLength(value));
    }
    for (const id of scene.children[node.id] ?? []) {
      element.append(renderNode(scene.nodes[id], childStyles.get(id)));
    }
    return element;
  }

  const boards = new Map((frame ? [scene.nodes[frame]] : roots(scene)).map(node => [node.id, renderNode(node)]));
  return { root: /** @type {HTMLElement} */ (boards.get(frame ?? scene.document.root)), boards, elements };
}
