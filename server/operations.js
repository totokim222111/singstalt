import { z } from 'zod';
import { iconVariantKey } from '../core/components.js';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { applyOperation, contains, getNode, gridBox, overlaps, snap, rootOf, descendants, lineInsets } from '../core/scene.js';
import { operation, nodeProps, kind, imagePath as imagePathSchema, instanceInput, interactionProps } from './schema.js';
import { getIcon, searchIcons as searchAssetIcons } from './icons.js';
import { isControl, roleOf, visibleName } from '../core/interaction.js';

/** @param {string} query */
export function searchIcons(query) {
  return searchAssetIcons({ query, sets: ['lucide'] });
}
import { requireFont } from './fonts.js';
import { buildPart, partCreate } from './parts.js';
import { cropSample, imageAssetName, readImageAsset, readSample } from './images.js';
import { optionalStat, replaceFile, sampleName } from './store.js';

/** @typedef {import('../core/scene.js').Operation} Operation */
/** @typedef {import('../core/scene.js').SceneNode} SceneNode */
/** @typedef {import('../core/scene.js').Scene} Scene */
/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {import('../core/scene.js').Geometry} Geometry */
/** @typedef {import('./store.js').Entry} Entry */
/** @typedef {Awaited<ReturnType<typeof import('./browser.js').startBrowser>>} Browser */
/** @typedef {import('../viewer/measure.js').Prepared} Prepared */

export class OperationError extends Error {
  /** @param {number} index @param {unknown} cause */
  constructor(index, cause) {
    const issue = cause instanceof z.ZodError && cause.issues.find(item => item.path[0] === 'motion');
    const reason = issue ? motionError(issue) : cause instanceof Error ? cause.message : String(cause);
    super('조작 인덱스 ' + index + ' — ' + reason, { cause });
    this.index = index;
  }
}

/** @param {z.core.$ZodIssue} issue */
function motionError(issue) {
  const field = issue.path.join('.');
  switch (issue.code) {
    case 'unrecognized_keys': return field + '에 허용되지 않는 키가 있습니다. ' + issue.keys.join(', ');
    case 'too_small': return field + '은(는) ' + issue.minimum + ' 이상이어야 합니다.';
    case 'too_big': return field + '은(는) ' + issue.maximum + ' 이하여야 합니다.';
    case 'custom': return field + ' — ' + issue.message;
    default: return field + '의 값이 올바르지 않습니다. effects 지침에서 종류와 입력값을 확인하세요.';
  }
}

/** @param {Scene} scene */
export function checkMotion(scene) {
  for (const node of Object.values(scene.nodes)) {
    const type = node.motion?.type;
    if (type === 'marquee' && node.type !== 'frame') throw new Error('marquee는 프레임에만 줄 수 있습니다.');
    if ((type === 'swap' || type === 'compare') && (!node.parent || scene.children[node.parent].indexOf(node.id) < 1)) {
      throw new Error(type + '에는 같은 부모 안의 바로 앞 형제가 필요합니다. ' + node.name);
    }
  }
}

/** @param {Scene} scene @param {string} [frame] @returns {SceneNode} */
export function getFrame(scene, frame = scene.document.root) {
  const root = getNode(scene, frame);
  if (root.parent !== null) throw new Error('루트 프레임을 지정하세요.');
  return root;
}

/** @param {Scene} scene @param {string} [frame] @returns {Box} */
export function frameBox(scene, frame) {
  const root = getFrame(scene, frame);
  return { x: 0, y: 0, w: /** @type {number} */ (root.w), h: root.h };
}

/** @param {string} document */
export function assetBase(document) {
  return '/files/' + document + '/assets/';
}

/** @param {string} value @param {Scene} scene */
function resolveColor(value, scene) {
  const name = value.replace(/^[$@]/, '');
  const palette = scene.document.tokens.colors;
  if (value.startsWith('$')) {
    if (Object.hasOwn(palette, name)) return value;
    throw new Error('색상 토큰을 찾을 수 없습니다. ' + value);
  }
  if (Object.hasOwn(palette, name)) return palette[name];
  if (/^#[0-9a-f]{3,8}$/i.test(value) && [4, 5, 7, 9].includes(value.length)) return value;
  if (/^(?:[a-z]+|rgba?\([\d.% ,/+-]+\)|hsla?\([\d.% ,/+-]+\))$/i.test(value)) return value;
  throw new Error('색상 값이나 토큰을 확인하세요. ' + value);
}

/** @param {Box} parent @param {Box} ink */
function inkOverflows(parent, ink) {
  return Math.max(parent.x - ink.x, parent.y - ink.y,
    ink.x + ink.w - (parent.x + parent.w), ink.y + ink.h - (parent.y + parent.h)) >= 1;
}

/** @param {Scene} scene @param {Record<string,Geometry>} geometry @param {Set<string>} [scope] */
export function collectWarnings(scene, geometry, scope) {
  const warnings = [];
  /** @type {Array<[string,Box,string]>} */
  const texts = [];
  for (const [id, value] of Object.entries(geometry)) {
    const { id: frame } = rootOf(scene, id);
    const root = geometry[frame].box;
    const { bounds, ink, visible } = value;
    const node = scene.nodes[id];
    const relevant = !scope || scope.has(id);
    if (relevant && visible && isControl(node)) {
      if (['button', 'link', 'input'].includes(roleOf(node) ?? '') &&
          !node.label?.trim() && !visibleName(scene, node) && !node.placeholder?.trim() && !node.value?.trim()) {
        warnings.push({ type: 'no_label', id });
      }
      if (root.w <= 500 && (value.box.w < 44 || value.box.h < 44)) {
        warnings.push({ type: 'small_target', id, box: value.box });
      }
    }
    if (id === frame) continue;
    if (relevant && !node.layoutIgnore?.includes('off_frame') && !contains(root, bounds)) {
      warnings.push({ type: 'off_frame', id, box: bounds });
    }
    if (visible && ink?.w && ink?.h) {
      const { parent } = node;
      if (relevant && !node.layoutIgnore?.includes('text_overflow') &&
          (inkOverflows(root, ink) || (parent && inkOverflows(geometry[parent].bounds, ink)))) {
        warnings.push({ type: 'text_overflow', id, ink });
      }
      if (!node.layoutIgnore?.includes('text_overlap')) texts.push([id, ink, frame]);
    }
  }
  for (let i = 0; i < texts.length; i++) {
    for (let j = i + 1; j < texts.length; j++) {
      const [id, ink, frame] = texts[i], [other, otherInk, otherFrame] = texts[j];
      if ((!scope || scope.has(id) || scope.has(other)) && frame === otherFrame && overlaps(ink, otherInk)) {
        warnings.push({ type: 'text_overlap', id, other });
      }
    }
  }
  return warnings;
}

/** @param {Box} a @param {Box} b */
function touches(a, b) {
  return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
}

/** @param {Scene} initial @param {Scene} updated @param {Record<string,Geometry>} before
 * @param {Record<string,Geometry>} after @param {string[]} operated */
function warningScope(initial, updated, before, after, operated) {
  const changed = new Set(operated.filter(Boolean));
  for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const old = initial.nodes[id], next = updated.nodes[id];
    if ((old !== next && JSON.stringify(old) !== JSON.stringify(next)) || JSON.stringify(before[id]) !== JSON.stringify(after[id])) {
      changed.add(id);
    }
  }
  const scope = new Set(changed);
  for (const [scene, geometry] of /** @type {const} */ ([[initial, before], [updated, after]])) {
    const targets = [...changed].filter(id => geometry[id]?.visible).map(id => ({ ...geometry[id], frame: rootOf(scene, id).id }));
    for (const [id, { bounds, ink, visible }] of Object.entries(geometry)) {
      if (!visible || scope.has(id)) continue;
      const frame = rootOf(scene, id).id;
      if (targets.some(target => target.frame === frame && (touches(bounds, target.bounds) ||
        (ink && touches(ink, target.bounds)) || (target.ink && touches(bounds, target.ink)) ||
        (ink && target.ink && touches(ink, target.ink))))) scope.add(id);
    }
  }
  return scope;
}

/** @param {number} value @param {number} unit */
function snapSize(value, unit) {
  return value > 0 && value < Math.max(4, unit) ? Math.max(1, Math.round(value)) : snap(value, unit) || value;
}

/** @param {z.infer<typeof nodeProps.line>} input @param {import('../core/scene.js').Props} props @param {SceneNode|null} previous */
function normalizeLine(input, props, previous) {
  const { x1, y1, x2, y2, length, direction } = input;
  const endpoints = [x1, y1, x2, y2].some(value => value !== undefined);
  if (!endpoints && length === undefined && direction === undefined && !previous?.segment) return false;
  if (input.w !== undefined || input.h !== undefined || input.col !== undefined || input.span !== undefined ||
      (endpoints && (length !== undefined || direction !== undefined || input.x !== undefined || input.y !== undefined))) {
    throw new Error('선의 끝점 또는 x, y, length, direction으로 위치와 길이를 지정하세요.');
  }
  const old = previous?.segment;
  const oldWidth = previous?.stroke?.width ?? 1;
  const oldInset = old?.byEndpoints ? lineInsets(old.dx, old.dy, oldWidth) : { x: 0, y: 0 };
  const oldX = (previous?.x ?? 0) + oldInset.x, oldY = (previous?.y ?? 0) + oldInset.y;
  const width = props.stroke?.width ?? oldWidth;
  const resizing = length !== undefined || direction !== undefined;
  const byEndpoints = endpoints || (!resizing && old?.byEndpoints);
  let dx, dy;
  if (endpoints) {
    const ax = x1 ?? (old && oldX + Math.max(0, -old.dx));
    const ay = y1 ?? (old && oldY + Math.max(0, -old.dy));
    const bx = x2 ?? (old && oldX + Math.max(0, old.dx));
    const by = y2 ?? (old && oldY + Math.max(0, old.dy));
    if (ax === undefined || ay === undefined || bx === undefined || by === undefined) throw new Error('선의 시작점과 끝점을 입력하세요.');
    dx = bx - ax;
    dy = by - ay;
    props.x = Math.min(ax, bx);
    props.y = Math.min(ay, by);
  } else if (resizing) {
    const span = length ?? (old && Math.hypot(old.dx, old.dy));
    if (!span) throw new Error('선의 length를 입력하세요.');
    const vertical = (direction ?? (old?.dx === 0 ? 'vertical' : 'horizontal')) === 'vertical';
    dx = vertical ? 0 : span;
    dy = vertical ? span : 0;
  } else {
    ({ dx, dy } = /** @type {NonNullable<SceneNode['segment']>} */ (old));
  }
  const span = Math.hypot(dx, dy);
  if (!span) throw new Error('선의 시작점과 끝점은 달라야 합니다.');
  const inset = lineInsets(dx, dy, width);
  if (byEndpoints) {
    if (endpoints || (props.x === undefined && width !== oldWidth)) props.x = (props.x ?? oldX) - inset.x;
    if (endpoints || (props.y === undefined && width !== oldWidth)) props.y = (props.y ?? oldY) - inset.y;
  }
  Object.assign(props, { segment: { dx, dy, ...(byEndpoints ? { byEndpoints } : {}) }, w: Math.abs(dx) + 2 * inset.x,
    h: Math.abs(dy) + 2 * inset.y });
  for (const key of ['x1', 'y1', 'x2', 'y2', 'length', 'direction']) delete /** @type {Record<string,unknown>} */ (props)[key];
  return true;
}

/** @param {Browser} browser @param {Entry} entry @param {unknown[]} ops @param {string} [label] */
export async function applyOps(browser, entry, ops, label) {
  let scene = entry.scene;
  /** @type {Map<string,string>} */
  const refs = new Map();
  /** @type {Prepared[]} */
  const prepared = [];
  /** @type {Array<{index:number,id:string,field:string,from:number,to:number}>} */
  const adjusted = [];
  /** @type {Array<{index:number,id:string,field:'w'|'h',from:number}>} */
  const partSizes = [];
  /** @type {Map<string,Buffer>} */
  const assets = new Map();
  /** @type {Map<string,Awaited<ReturnType<typeof readSample>>>} */
  const samples = new Map();
  const batchId = randomUUID();

  /** @param {string} key */
  function resolve(key) {
    if (!key.startsWith('$')) return key;
    const id = refs.get(key.slice(1));
    if (!id) throw new Error('임시 이름을 찾을 수 없습니다. ' + key);
    return id;
  }

  /** @param {z.infer<typeof operation>} raw @param {number} index @param {boolean} [generated] @returns {Promise<Prepared>} */
  async function prepare(raw, index, generated = false) {
    if (raw.op === 'tokens') {
      scene = applyOperation(scene, raw);
      checkTokenNames(scene.document.tokens);
      return { op: raw };
    }
    if (raw.op === 'move' || raw.op === 'delete') {
      const op = raw.op === 'move' ? { ...raw, id: resolve(raw.id), parent: raw.parent && resolve(raw.parent) } :
        { ...raw, id: resolve(raw.id) };
      const node = getNode(scene, op.id);
      if (node.instance && node.id !== node.instance.root) throw new Error('인스턴스의 자식을 바꾸려면 먼저 연결을 해제하세요.');
      if (op.op === 'move' && op.parent) {
        checkParent(scene, op.parent, [node.id, ...descendants(scene, node.id)].some(id => scene.nodes[id].instance));
      }
      scene = applyOperation(scene, op);
      return { op };
    }

    const id = raw.op === 'update' ? resolve(raw.id) : 'n-' + randomUUID().slice(0, 18);
    const previous = raw.op === 'update' ? getNode(scene, id) : null;
    const type = raw.op === 'create' ? kind.parse(raw.node.type) : /** @type {SceneNode} */ (previous).type;
    const parent = raw.op === 'create' ? resolve(raw.node.parent ?? scene.document.root) : /** @type {SceneNode} */ (previous).parent;
    /** @type {Record<string,unknown>} */
    const input = { ...(raw.op === 'create' ? raw.node : raw.props) };
    if (raw.op === 'create') {
      delete input.type;
      delete input.parent;
      if (raw.ref && refs.has(raw.ref)) throw new Error('중복된 임시 이름입니다. ' + raw.ref);
    }
    if (previous?.instance && previous.id !== previous.instance.source &&
        (previous.id !== previous.instance.root || Object.keys(input).some(key =>
          !['name', 'x', 'y', 'w', 'h', 'opacity', 'visible', 'constraints', 'sizing', 'rotation', 'layoutIgnore', 'motion'].includes(key) &&
          !Object.hasOwn(interactionProps, key)))) {
      throw new Error('인스턴스의 속성을 고치려면 정의를 편집하거나 연결을 해제하세요.');
    }
    if (raw.op === 'create' && parent) checkParent(scene, parent, false);
    const imagePath = type === 'image' ? imagePathSchema.optional().parse(input.path) : undefined;
    if (imagePath !== undefined) delete input.path;
    // Parts can generate zero-width flex placeholders and zero-valued bars.
    const placeholder = generated && type !== 'text' ? { ...(input.w === 0 ? { w: 0 } : {}), ...(input.h === 0 ? { h: 0 } : {}) } : {};
    for (const field of Object.keys(placeholder)) delete input[field];
    const { col, span, ...checked } = nodeProps[type].parse(input);
    /** @type {import('../core/scene.js').Props & {anchor?:'box'|'ink',grid?:import('../core/scene.js').Grid}} */
    const props = { ...checked, ...placeholder };
    if (props.sizing && previous?.sizing) props.sizing = { ...previous.sizing, ...props.sizing };
    const preciseLine = type === 'line' && normalizeLine(/** @type {z.infer<typeof nodeProps.line>} */ (checked), props, previous);
    if (type === 'text' && props.font !== undefined) requireFont(props.font);
    const inkAnchor = (props.anchor ?? previous?.anchor) === 'ink';
    /** @type {Partial<Record<'w'|'h',number>>} */
    const requestedSize = {};
    if (col !== undefined || span !== undefined) {
      if (!parent || getNode(scene, parent).parent !== null || col === undefined || span === undefined) {
        throw new Error('루트 프레임의 자식에 col과 span을 함께 입력하세요.');
      }
      if (props.x !== undefined || props.w !== undefined) throw new Error('col과 span은 x, w와 함께 사용할 수 없습니다.');
      const root = getFrame(scene, parent);
      Object.assign(props, gridBox(Number(root.w), /** @type {NonNullable<SceneNode['grid']>} */ (root.grid), col, span));
    }
    if (props.grid && parent !== null) throw new Error('루트 프레임에만 격자를 설정할 수 있습니다.');
    if (type === 'svg') {
      if (!props.markup && !previous) throw new Error('SVG 마크업이 필요합니다.');
      if (props.markup) props.markup = await browser.validateSvg(props.markup);
    }
    if (type === 'image') {
      if (imagePath !== undefined && props.fromSample) throw new Error('path와 fromSample은 함께 사용할 수 없습니다.');
      if (props.fromSample) {
        const root = rootOf(scene, /** @type {string} */ (parent));
        if (!entry.samples[root.id]) throw new Error('먼저 시안을 등록하세요.');
        const sampleFile = join(entry.dir, sampleName(scene.document.root, root.id));
        const sample = samples.get(root.id) ?? await readSample(sampleFile, frameBox(scene, root.id));
        samples.set(root.id, sample);
        const buffer = await cropSample(sampleFile, sample, props.fromSample);
        const name = 'crop-' + createHash('sha256').update(buffer).digest('hex').slice(0, 24) + '.png';
        assets.set(name, buffer);
        props.asset = name;
        for (const key of /** @type {const} */ (['x', 'y', 'w', 'h'])) props[key] ??= props.fromSample[key];
      } else if (imagePath !== undefined) {
        const { data, extension } = await readImageAsset(imagePath);
        const name = imageAssetName({ data, extension });
        assets.set(name, data);
        props.asset = name;
        if (previous?.fromSample) props.fromSample = null;
      } else if (props.asset || !previous) {
        if (!props.asset || (!assets.has(props.asset) && !(await optionalStat(join(entry.dir, 'assets', props.asset)))?.isFile())) {
          throw new Error('문서 에셋 파일을 찾을 수 없습니다.');
        }
        if (previous?.fromSample) props.fromSample = null;
      }
    }

    for (const field of /** @type {const} */ (['x', 'y', 'w', 'h'])) {
      const value = props[field];
      if (typeof value !== 'number' || generated || preciseLine) continue;
      const size = field === 'w' || field === 'h';
      const to = size ? snapSize(value, scene.document.tokens.unit) : snap(value, scene.document.tokens.unit);
      if (size) requestedSize[field] = value;
      else if (value !== to) adjusted.push({ index, id, field, from: value, to });
      props[field] = to;
    }
    if (parent === null || props.grid) {
      const root = getFrame(scene, id);
      const w = typeof props.w === 'number' ? props.w : Number(root.w);
      const h = props.h ?? root.h;
      if (w <= 0 || h <= 0) throw new Error('루트 프레임의 너비와 높이는 양수여야 합니다.');
      const grid = /** @type {NonNullable<SceneNode['grid']>} */ (props.grid ?? root.grid);
      if (props.grid || props.w !== undefined) gridBox(w, grid, 1, 1);
      if (props.w !== undefined || props.h !== undefined) samples.delete(root.id);
    }
    resolveTokens(props, scene);
    if (props.link?.frame) getFrame(scene, props.link.frame);

    /** @type {Operation} */
    let op;
    if (raw.op === 'create') {
      const defaults = type === 'text' ? { w: /** @type {const} */ ('auto'), h: 0 } :
        { w: snapSize(type === 'icon' ? 24 : 100, scene.document.tokens.unit),
          h: snapSize(type === 'line' ? scene.document.tokens.unit : type === 'icon' ? 24 : 100, scene.document.tokens.unit) };
      op = { op: 'create', node: { id, type, name: type, parent, x: 0, y: 0,
        opacity: 1, visible: true, ...defaults,
        ...(type === 'frame' ? { layout: /** @type {const} */ ('free') } : {}),
        ...(type === 'line' ? { fill: '#171717' } : {}), ...props } };
      if (raw.ref) refs.set(raw.ref, id);
    } else {
      op = { op: 'update', id, props };
    }
    if (type === 'icon' && (props.name !== undefined || props.set !== undefined || !previous)) {
      const name = props.name ?? previous?.name;
      if (!name) throw new Error('아이콘 이름이 필요합니다.');
      props.set = props.set ?? previous?.set ?? 'lucide';
      props.icon = getIcon(props.set, name);
      if (op.op === 'create') Object.assign(op.node, { set: props.set, icon: props.icon });
    }
    scene = type === 'icon' && raw.op === 'update' ? applyIconVariants(scene, op) : applyOperation(scene, op);
    const anchor = inkAnchor ? { x: props.x ?? (previous ? undefined : 0), y: props.y ?? (previous ? undefined : 0) } : undefined;
    return { op, anchor, requestedSize };
  }

  /** @param {import('./parts.js').PartNode} part @param {string} parent @param {number} index @param {SceneNode[]} nodes
   * @param {NonNullable<Prepared['partInk']>} partInk @param {string[]} rows */
  async function expand(part, parent, index, nodes, partInk, rows) {
    const { children, inkTarget, row, partDetail, ...props } = part;
    const { op } = await prepare({ op: 'create', node: { ...props, parent } }, index, true);
    if (op.op !== 'create') throw new Error('부품 생성 기록이 잘못되었습니다.');
    if (partDetail) op.node.partDetail = partDetail;
    nodes.push(op.node);
    if (inkTarget) partInk[op.node.id] = inkTarget;
    if (row) rows.push(op.node.id);
    for (const child of children ?? []) await expand(child, op.node.id, index, nodes, partInk, rows);
  }

  for (const [index, incoming] of ops.entries()) {
    try {
      const raw = operation.parse(incoming);
      if (raw.op !== 'create' || (raw.node.type !== 'part' && raw.node.type !== 'instance')) {
        prepared.push(await prepare(raw, index));
        checkMotion(scene);
        continue;
      }
      if (raw.ref && refs.has(raw.ref)) throw new Error('중복된 임시 이름입니다. ' + raw.ref);
      const { type, parent: parentRef, ...input } = raw.node;
      const parent = resolve(parentRef ?? scene.document.root);
      checkParent(scene, parent, type === 'instance');

      if (type === 'part') {
        const spec = partCreate.parse(input);
        const unit = scene.document.tokens.unit;
        /** @type {Array<{field:string,from:number,to:number}>} */
        const rounded = [];
        const part = buildPart(scene.document, spec, Number(getNode(scene, parent).w) || 390);
        const control = spec.part === 'input' ? part.children?.find(child => child.role === 'input') ?? part : part;
        for (const key of Object.keys(interactionProps)) {
          const value = spec[/** @type {keyof typeof interactionProps} */ (key)];
          if (value !== undefined) Object.assign(control, { [key]: value });
        }
        const sampled = part.x !== undefined && part.y !== undefined;
        const parentNode = getNode(scene, parent);
        const partOrigin = sampled && parentNode.parent && parentNode.layout !== 'stack' ?
          { x: spec.x === undefined ? part.x : undefined, y: spec.y === undefined ? part.y : undefined } : undefined;
        for (const field of /** @type {const} */ (['x', 'y'])) {
          const from = spec[field];
          if (typeof from !== 'number' || sampled) continue;
          const to = snap(from, unit);
          if (from !== to) rounded.push({ field, from, to });
          spec[field] = to;
        }
        /** @type {SceneNode[]} */
        const nodes = [];
        /** @type {NonNullable<Prepared['partInk']>} */
        const partInk = {};
        /** @type {string[]} */
        const revealRows = [];
        await expand({ ...part, name: spec.name ?? part.name, x: spec.x ?? part.x, y: spec.y ?? part.y,
          rotation: spec.rotation, layoutIgnore: spec.layoutIgnore,
          ...(spec.motion === undefined ? {} : { motion: spec.motion }) }, parent, index, nodes, partInk, revealRows);
        const [node, ...children] = nodes;
        adjusted.push(...rounded.map(item => ({ index, id: node.id, ...item })));
        for (const field of /** @type {const} */ (['w', 'h'])) {
          const from = spec[field];
          if (from !== undefined) partSizes.push({ index, id: node.id, field, from });
        }
        prepared.push({ op: { op: 'part', node, children, ...(revealRows.length ? { revealRows } : {}) },
          ...(Object.keys(partInk).length ? { partInk } : {}), ...(partOrigin ? { partOrigin } : {}) });
        if (raw.ref) refs.set(raw.ref, node.id);
      } else {
        const spec = instanceInput.parse(input);
        const definition = scene.components?.[spec.component];
        if (!definition || !Object.hasOwn(scene.components ?? {}, spec.component)) throw new Error('컴포넌트를 찾을 수 없습니다. ' + spec.component);
        const id = 'n-' + randomUUID().slice(0, 18);
        /** @type {Record<string,unknown>} */
        const overrides = Object.create(null);
        for (const [name, value] of Object.entries(spec.overrides ?? {})) {
          const field = definition.props.find(prop => prop.name === name);
          const source = field && definition.nodes[field.node];
          if (!field || !source) throw new Error('컴포넌트 속성을 찾을 수 없습니다. ' + name);
          const props = nodeProps[source.type].parse({ [field.field]: value });
          if ('font' in props && props.font) requireFont(props.font);
          if ('markup' in props && props.markup) props.markup = await browser.validateSvg(props.markup);
          if ('asset' in props && props.asset && !assets.has(props.asset) && !await optionalStat(join(entry.dir, 'assets', props.asset))) {
            throw new Error('문서 에셋 파일을 찾을 수 없습니다.');
          }
          resolveTokens(props, scene);
          if ('link' in props && props.link && 'frame' in props.link) getFrame(scene, props.link.frame);
          overrides[name] = /** @type {Record<string,unknown>} */ (props)[field.field];
        }
        /** @type {import('../core/scene.js').Props} */
        const placement = { ...(spec.name ? { name: spec.name } : {}), x: spec.x ?? 0, y: spec.y ?? 0,
          ...(spec.rotation === undefined ? {} : { rotation: spec.rotation }),
          ...(spec.layoutIgnore === undefined ? {} : { layoutIgnore: spec.layoutIgnore }),
          ...(spec.motion === undefined ? {} : { motion: spec.motion }),
          ...(spec.w === undefined ? {} : { w: spec.w }), ...(spec.h === undefined ? {} : { h: spec.h }) };
        for (const key of Object.keys(interactionProps)) {
          const value = spec[/** @type {keyof typeof interactionProps} */ (key)];
          if (value !== undefined) Object.assign(placement, { [key]: value });
        }
        resolveTokens(placement, scene);
        if (placement.link?.frame) getFrame(scene, placement.link.frame);
        for (const field of /** @type {const} */ (['x','y','w','h'])) {
          const from = placement[field];
          if (typeof from !== 'number') continue;
          const to = field === 'w' || field === 'h' ? snapSize(from, scene.document.tokens.unit) : snap(from, scene.document.tokens.unit);
          if (from !== to) adjusted.push({ index, id, field, from, to });
          placement[field] = to;
        }
        /** @type {Operation} */
        const op = { op: 'instance', id, parent, component: spec.component, placement, overrides };
        scene = applyIconVariants(scene, op);
        prepared.push({ op });
        if (raw.ref) refs.set(raw.ref, id);
      }
      checkMotion(scene);
    } catch (error) {
      throw new OperationError(index, error);
    }
  }

  const measurement = await browser.measureOps(entry.scene, prepared, assetBase(entry.scene.document.id));
  if (measurement.invalid) throw new OperationError(measurement.invalid.index, measurement.invalid.reason);
  const { committed, measured, initialGeometry } = measurement;
  for (const [index, { op, id }] of committed.entries()) {
    if (op.op !== 'create' && op.op !== 'update') continue;
    const props = op.op === 'create' ? op.node : op.props;
    for (const field of /** @type {const} */ (['w', 'h'])) {
      const from = prepared[index].requestedSize?.[field];
      const to = props[field];
      if (from !== undefined && typeof to === 'number' && from !== to) adjusted.push({ index, id, field, from, to });
    }
  }
  for (const item of partSizes) {
    const to = committed[item.index].box?.[item.field];
    if (to !== undefined && to !== item.from) adjusted.push({ ...item, to });
  }
  adjusted.sort((a, b) => a.index - b.index || 'xywh'.indexOf(a.field) - 'xywh'.indexOf(b.field));
  const normalized = committed.map(result => result.op);
  const updated = normalized.reduce(applyOperation, entry.scene);
  const scope = warningScope(entry.scene, updated, initialGeometry, measured, committed.map(result => result.id));
  const batch = { id: batchId, label, time: Date.now(), ops: normalized };
  const assetDir = join(entry.dir, 'assets');
  for (const [file, content] of assets) {
    if (!await optionalStat(join(assetDir, file))) await replaceFile(assetDir, file, content);
  }
  return { batch, updated, output: { batch: batchId, refs: Object.fromEntries(refs),
    results: committed.map(result => {
      const { id, op } = result;
      const { box, bounds, ink, lines } = measured[id] ?? result;
      const expanded = op.op === 'part' ? [op.node, ...op.children].map(node => ({
        id: node.id, ...(measured[node.id] ?? result.expanded?.[node.id])
      })) : undefined;
      return { id, box, bounds, ...(ink ? { ink, lines } : {}), ...(expanded ? { nodes: expanded } : {}) };
    }),
    adjusted, warnings: collectWarnings(updated, measured, scope) } };
}



/** @param {Scene} scene @param {Operation} op */
function applyIconVariants(scene, op) {
  const next = applyOperation(scene, op);
  if (!next.components) return next;
  /** @type {Record<string,NonNullable<SceneNode['icon']>>} */
  const variants = {};
  for (const node of Object.values(next.nodes)) {
    if (node.type !== 'icon' || !node.instance || node.id === node.instance.source) continue;
    const original = next.components[node.instance.component].nodes[node.instance.source];
    const key = iconVariantKey(node);
    if (key !== iconVariantKey(original) && !next.iconVariants?.[key] && !Object.hasOwn(variants, key)) {
      variants[key] = getIcon(node.set ?? 'lucide', node.name);
    }
  }
  if (!Object.keys(variants).length) return next;
  op.iconVariants = variants;
  return applyOperation(scene, op);
}

/** @param {Scene} scene @param {string} parent @param {boolean} instance */
export function checkParent(scene, parent, instance) {
  let node = getNode(scene, parent);
  while (true) {
    if (node.instance && (node.id !== node.instance.source || instance)) {
      throw new Error('컴포넌트의 하위에 인스턴스를 중첩할 수 없습니다.');
    }
    if (!node.parent) break;
    node = getNode(scene, node.parent);
  }
}

/** @param {import('../core/scene.js').Props} props @param {Scene} scene */
function resolveTokens(props, scene) {
  for (const state of Object.values(props.states ?? {})) if (state) {
    for (const target of [state, ...Object.entries(state).filter(([key]) => key.startsWith('child:')).map(([, value]) =>
      /** @type {import('../core/scene.js').Appearance} */ (value))]) {
      const { stroke, ...appearance } = target;
      if (Object.keys(appearance).length) {
        resolveTokens(appearance, scene);
        for (const key of /** @type {const} */ (['fill','color'])) if (appearance[key] !== undefined) {
          Object.assign(target, { [key]: appearance[key] });
        }
      }
      if (stroke) target.stroke = typeof stroke === 'string' ? resolveColor(stroke, scene) :
        { ...stroke, color: resolveColor(stroke.color, scene) };
    }
  }
  if (typeof props.fill === 'string') props.fill = resolveColor(props.fill, scene);
  else if (props.fill) props.fill = { ...props.fill,
    stops: props.fill.stops.map(stop => ({ ...stop, color: resolveColor(stop.color, scene) })) };
  for (const field of /** @type {const} */ (['color', 'decorationColor'])) {
    if (props[field] !== undefined) props[field] = resolveColor(props[field], scene);
  }
  if (props.stroke) props.stroke = { ...props.stroke, color: resolveColor(props.stroke.color, scene) };
  const padding = typeof props.padding === 'object' ? Object.values(props.padding) : [props.padding];
  for (const value of [props.radius, props.gap, ...padding]) {
    if (typeof value === 'string' && !Object.hasOwn(scene.document.tokens.numbers ?? {}, value.slice(1))) {
      throw new Error('숫자 토큰을 찾을 수 없습니다. ' + value);
    }
  }
}

/** @param {import('../core/scene.js').Tokens} tokens */
export function checkTokenNames(tokens) {
  for (const name of Object.keys(tokens.numbers ?? {})) {
    if (Object.hasOwn(tokens.colors, name)) throw new Error('색과 숫자 토큰의 이름이 겹칩니다. ' + name);
  }
}
