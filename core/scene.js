import { addInstance, snapshotComponent, syncComponents } from './components.js';

/** @typedef {{x:number, y:number, w:number, h:number}} Box */
/** @typedef {{columns:number, gutter:number, margin:number}} Grid */
/** @typedef {{colors:Record<string,string>, numbers?:Record<string,number>, fonts:string[], unit:number}} Tokens */
/** @typedef {'frame'|'text'|'rect'|'ellipse'|'line'|'image'|'icon'|'svg'} Kind */
/** @typedef {'start'|'center'|'end'|'stretch'|'space-between'|'space-around'|'space-evenly'} Alignment */
/** @typedef {number|string} Length */
/** @typedef {'top'|'right'|'bottom'|'left'} BorderSide */
/** @typedef {{color:string,width:number,dash?:[number,number],sides?:BorderSide[]}} Stroke */
/** @typedef {{at:number,color:string}} GradientStop */
/** @typedef {string | ({stops:GradientStop[]} & ({type:'linear',angle:number}|{type:'radial',cx:number,cy:number,r:number}))} Fill */
export const layoutRules = /** @type {const} */ (['near_edge','uneven_gap','unequal_padding','size_mismatch',
  'off_grid','too_many_sizes','off_token','text_overflow','off_frame','text_overlap','low_contrast','small_text','unstacked']);
export const nodeRoles = /** @type {const} */ (['button','link','input','textarea','checkbox','switch',
  'tablist','tab','nav','heading','list','listitem','img']);
export const nodeStates = /** @type {const} */ (['hover','pressed','focus','disabled','checked','selected']);
/** @typedef {typeof nodeRoles[number]} NodeRole */
/** @typedef {typeof nodeStates[number]} NodeState */
/** @typedef {{frame:string,url?:never}|{url:string,frame?:never}} NodeLink */
/** @typedef {{fill?:Fill,stroke?:Stroke|string,color?:string,opacity?:number}} Appearance */
/** @typedef {Appearance & Partial<Record<`child:${string}`,Appearance>>} StateAppearance */
/** @typedef {typeof layoutRules[number]} LayoutRule */
/** @typedef {Length | [Length, Length] | [Length, Length, Length, Length] | {top:Length,right:Length,bottom:Length,left:Length}} Padding */
/** @typedef {'fixed'|'hug'|'fill'} Sizing */
/** @typedef {Array<[string, Record<string,string>]>} IconParts */
/** @typedef {{body:string,viewBox:string,colored:boolean,legacyStroke?:boolean}} IconData */
/**
 * @typedef {object} SceneNode
 * @property {string} id
 * @property {Kind} type
 * @property {string} name
 * @property {string|null} parent
 * @property {number} x
 * @property {number} y
 * @property {number|'auto'} w
 * @property {number} h
 * @property {number} opacity
 * @property {boolean} visible
 * @property {Fill} [fill]
 * @property {number} [rotation]
 * @property {import('./motion.js').Motion|null} [motion]
 * @property {LayoutRule[]} [layoutIgnore]
 * @property {NodeRole|null} [role]
 * @property {NodeLink|null} [link]
 * @property {Partial<Record<NodeState, StateAppearance>>|null} [states]
 * @property {string} [label]
 * @property {string} [placeholder]
 * @property {string} [value]
 * @property {string} [inputType]
 * @property {boolean} [checked]
 * @property {boolean} [selected]
 * @property {boolean} [disabled]
 * @property {string} [alt]
 * @property {number} [level]
 * @property {'switch-track'} [partDetail]
 * @property {'box'|'ink'} [anchor]
 * @property {Stroke} [stroke]
 * @property {Length | [number,number,number,number]} [radius]
 * @property {{dx:number,dy:number,byEndpoints?:boolean}} [segment]
 * @property {boolean} [clip]
 * @property {'free'|'stack'} [layout]
 * @property {'row'|'column'} [direction]
 * @property {Length} [gap]
 * @property {Padding} [padding]
 * @property {Alignment|'left'|'right'} [align]
 * @property {Alignment} [justify]
 * @property {Grid} [grid]
 * @property {string} [text]
 * @property {string} [font]
 * @property {number} [size]
 * @property {number} [weight]
 * @property {number} [lineHeight]
 * @property {number} [letterSpacing]
 * @property {'keep-all'|'normal'} [wordBreak]
 * @property {'tabular-nums'} [fontVariantNumeric]
 * @property {'none'|'underline'|'line-through'} [decoration]
 * @property {string} [decorationColor]
 * @property {number} [underlineOffset]
 * @property {string} [color]
 * @property {string} [asset]
 * @property {'cover'|'contain'} [fit]
 * @property {Box|null} [fromSample]
 * @property {number} [strokeWidth]
 * @property {IconParts} [parts]
 * @property {string} [set]
 * @property {IconData} [icon]
 * @property {import('./components.js').Instance} [instance]
 * @property {string} [markup]
 * @property {{w?:Sizing,h?:Sizing}} [sizing]
 * @property {{h?:'left'|'right'|'center'|'stretch',v?:'top'|'bottom'|'center'|'stretch'}} [constraints]
 * @property {{w?:number,h?:number,childW?:number,childH?:number}} [constraintBasis]
 */
/** @typedef {{id:string,name:string,tokens:Tokens,root:string,wordBreak?:SceneNode['wordBreak'],kit?:string,kitGrid?:{mobile:Grid,desktop:Grid},fontRoles?:{display:string,body:string,mono:string},icons?:{set:string,strokeWidth:number}}} DocumentInfo */
/** @typedef {{document:DocumentInfo,nodes:Record<string,SceneNode>,children:Record<string,string[]>,components?:Record<string,import('./components.js').Component>,iconVariants?:Record<string,IconData>}} Scene */
/** @typedef {Partial<Omit<SceneNode,'id'|'type'|'parent'>>} Props */
/** @typedef {{colors?:Tokens['colors'],numbers?:Tokens['numbers'],unit?:number}} TokenSet */
/** @typedef {{id:string,props:Props}} LayoutEdit */
/** @typedef {{op:'part',node:SceneNode,children:SceneNode[],revealRows?:string[]}|{op:'define',id:string,name:string,props:import('./components.js').ComponentProp[]}|{op:'instance',id:string,parent:string,component:string,placement:Props,overrides:Record<string,unknown>}|{op:'detach',id:string}} Expansion */
/** @typedef {(Expansion|{op:'create',node:SceneNode}|{op:'update',id:string,props:Props}|{op:'delete',id:string}|{op:'move',id:string,parent?:string,index:number}|{op:'tokens',set:TokenSet}|{op:'layout',edits:LayoutEdit[]}|{op:'wrap',node:SceneNode,index:number,items:Array<{id:string,props:Props}>}) & {textHeights?:Record<string,number>, iconVariants?:Record<string,IconData>, constraintBases?:Record<string,NonNullable<SceneNode['constraintBasis']>>}} Operation */
/** @typedef {{box:Box,bounds:Box,ink?:Box,visible:boolean,lines?:number}} Geometry */
/** @typedef {{id:string,label?:string,time:number,ops:Operation[]}} Batch */

/** @type {Grid} */
export const defaultGrid = { columns: 12, gutter: 24, margin: 48 };
/** @type {Tokens} */
export const defaultTokens = { colors: {}, fonts: ['Pretendard', 'Noto Serif KR', 'JetBrains Mono'], unit: 4 };

/** @param {number} dx @param {number} dy @param {number} width */
export function lineInsets(dx, dy, width) {
  const span = Math.hypot(dx, dy);
  return { x: width * Math.abs(dy) / span / 2, y: width * Math.abs(dx) / span / 2 };
}

/** @param {DocumentInfo} document @param {SceneNode} root @returns {Scene} */
export function makeScene(document, root) {
  return { document, nodes: { [root.id]: root }, children: { [root.id]: [] } };
}

/** @param {Scene} scene @param {string} id */
export function getNode(scene, id) {
  if (!Object.hasOwn(scene.nodes, id)) throw new Error('노드를 찾을 수 없습니다. ' + id);
  return scene.nodes[id];
}

/** @param {Scene} scene */
export function roots(scene) {
  return Object.values(scene.nodes).filter(node => node.parent === null);
}

/** @param {Scene} scene @param {string} id @returns {SceneNode} */
export function rootOf(scene, id) {
  const node = getNode(scene, id);
  return node.parent === null ? node : rootOf(scene, node.parent);
}

/** @param {Operation} op */
export function operationId(op) {
  if (op.op === 'tokens') return '';
  if (op.op === 'layout') return op.edits[0]?.id ?? '';
  return op.op === 'create' || op.op === 'wrap' || op.op === 'part' ? op.node.id : op.id;
}

/** @param {Scene} scene @param {string} id @returns {string[]} */
export function descendants(scene, id) {
  const children = scene.children[id] ?? [];
  return children.flatMap(child => [child, ...descendants(scene, child)]);
}

/** @param {Scene} scene @param {Operation} operation @returns {Scene} */
export function applyOperation(scene, operation) {
  if (operation.iconVariants) scene = { ...scene, iconVariants: { ...scene.iconVariants, ...operation.iconVariants } };
  if (operation.op === 'tokens') {
    const { document } = scene;
    const { tokens } = document;
    return { ...scene, nodes: { ...scene.nodes, ...Object.fromEntries(
      Object.entries(operation.textHeights ?? {}).map(([id, h]) => [id, { ...scene.nodes[id], h }])
    ) }, document: { ...document, tokens: { ...tokens,
      colors: { ...tokens.colors, ...operation.set.colors },
      numbers: { ...tokens.numbers, ...operation.set.numbers },
      unit: operation.set.unit ?? tokens.unit
    } } };
  }
  if (operation.op === 'instance') return withHeights(addInstance(scene, operation.id, operation.parent,
    operation.component, operation.placement, operation.overrides), operation.textHeights);
  const nodes = { ...scene.nodes };
  const children = { ...scene.children };
  if (operation.op === 'part') {
    for (const node of [operation.node, ...operation.children]) {
      const parent = /** @type {string} */ (node.parent);
      nodes[node.id] = withoutNullMotion(node);
      children[node.id] = [];
      children[parent] = [...children[parent], node.id];
    }
  } else if (operation.op === 'layout') {
    for (const { id, props } of operation.edits) nodes[id] = mergeProps(getNode(scene, id), props);
  } else if (operation.op === 'define') {
    const { id, name, props } = operation;
    const node = nodes[id];
    nodes[id] = { ...node, instance: { component: name, source: id, root: id } };
    const next = { ...scene, nodes, children };
    return withHeights({ ...next, components: { ...scene.components, [name]: snapshotComponent(next, name, id, props) } }, operation.textHeights);
  } else if (operation.op === 'detach') {
    for (const id of [operation.id, ...descendants(scene, operation.id)]) {
      const { instance, ...node } = nodes[id];
      nodes[id] = node;
    }
    const detached = scene.nodes[operation.id].instance;
    if (detached?.source === operation.id) {
      const definitions = { ...scene.components };
      definitions[detached.component] = { ...definitions[detached.component], frozen: true };
      return withHeights({ ...scene, nodes, children, components: definitions }, operation.textHeights);
    }
  } else if (operation.op === 'wrap') {
    const { node, index, items } = operation;
    const parent = /** @type {string} */ (node.parent);
    const ids = items.map(item => item.id);
    const siblings = children[parent].filter(id => !ids.includes(id));
    siblings.splice(index, 0, node.id);
    children[parent] = siblings;
    children[node.id] = ids;
    nodes[node.id] = node;
    for (const { id, props } of items) nodes[id] = { ...mergeProps(nodes[id], props), parent: node.id };
  } else if (operation.op === 'create') {
    const node = operation.node;
    if (Object.hasOwn(nodes, node.id)) throw new Error('이미 존재하는 노드입니다. ' + node.id);
    if (node.parent ? getNode(scene, node.parent).type !== 'frame' : node.type !== 'frame') throw new Error('부모는 프레임이어야 합니다.');
    nodes[node.id] = withoutNullMotion(node);
    if (node.parent) children[node.parent] = [...children[node.parent], node.id];
    children[node.id] = [];
  } else {
    const node = getNode(scene, operation.id);
    const siblings = node.parent ? children[node.parent] : [];
    if (operation.op === 'update') {
      nodes[node.id] = mergeProps(node, operation.props);
    } else {
      if (!node.parent) throw new Error('루트 프레임은 이동하거나 삭제할 수 없습니다.');
      children[node.parent] = siblings.filter(id => id !== node.id);
      if (operation.op === 'delete') {
        for (const id of [node.id, ...descendants(scene, node.id)]) {
          delete nodes[id];
          delete children[id];
        }
      } else {
        const parent = operation.parent ?? node.parent;
        if (getNode(scene, parent).type !== 'frame') throw new Error('부모는 프레임이어야 합니다.');
        if (parent === node.id || descendants(scene, node.id).includes(parent)) throw new Error('노드를 자신의 하위로 이동할 수 없습니다.');
        const target = [...children[parent]];
        if (!Number.isInteger(operation.index) || operation.index < 0 || operation.index > target.length) {
          throw new Error('이동 인덱스가 형제 배열 범위를 벗어났습니다.');
        }
        target.splice(operation.index, 0, node.id);
        children[parent] = target;
        nodes[node.id] = { ...node, parent };
      }
    }
  }
  for (const [id, constraintBasis] of Object.entries(operation.constraintBases ?? {})) {
    nodes[id] = { ...nodes[id], constraintBasis };
  }
  return withHeights(syncComponents({ ...scene, nodes, children }), operation.textHeights);
}

/** @param {SceneNode} node @param {Props} props @returns {SceneNode} */
function mergeProps(node, props) {
  const instance = node.instance;
  return withoutNullMotion({ ...node, ...props, ...(instance && node.id === instance.root && node.id !== instance.source ?
    { instance: { ...instance, placement: { ...instance.placement, ...props } } } : {}) });
}

/** @param {SceneNode} node */
export function withoutNullMotion(node) {
  if (node.motion !== null) return node;
  const { motion, ...rest } = node;
  return rest;
}

/** @param {Scene} scene @param {Record<string,number>} [heights] */
function withHeights(scene, heights) {
  if (!heights) return scene;
  for (const [id, h] of Object.entries(heights)) if (scene.nodes[id]) scene.nodes[id] = { ...scene.nodes[id], h };
  return scene;
}

/** @param {Scene} initial @param {Batch[]} batches */
export function replay(initial, batches) {
  return batches.reduce((scene, batch) => batch.ops.reduce(applyOperation, scene), initial);
}

/** @param {number} width @param {Grid} grid @param {number} col @param {number} span */
export function gridBox(width, grid, col, span) {
  const { columns, gutter, margin } = grid;
  if (col < 1 || span < 1 || col + span - 1 > columns) throw new Error('col과 span이 격자 범위를 벗어났습니다.');
  const column = (width - 2 * margin - (columns - 1) * gutter) / columns;
  if (column <= 0) throw new Error('프레임에 격자 열을 배치할 공간이 없습니다.');
  return { x: margin + (col - 1) * (column + gutter), w: span * column + (span - 1) * gutter };
}

/** @param {number} value @param {number} unit */
export function snap(value, unit) {
  return Math.round(value / unit) * unit || 0;
}

/** @param {Box} a @param {Box} b @param {number} [epsilon] */
export function contains(a, b, epsilon = 0.01) {
  return b.x >= a.x - epsilon && b.y >= a.y - epsilon &&
    b.x + b.w <= a.x + a.w + epsilon && b.y + b.h <= a.y + a.h + epsilon;
}

/** @param {Box} a @param {Box} b */
export function overlaps(a, b) {
  return Math.min(a.x + a.w, b.x + b.w) > Math.max(a.x, b.x) &&
    Math.min(a.y + a.h, b.y + b.h) > Math.max(a.y, b.y);
}
