import { getNode, rootOf } from '../core/scene.js';

/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {import('../core/scene.js').Scene} Scene */
/** @typedef {import('../core/scene.js').SceneNode} Node */
/** @typedef {import('../core/scene.js').Geometry} Geometry */
/** @typedef {import('../core/scene.js').LayoutEdit} Edit */
/** @typedef {'left'|'right'|'top'|'bottom'|'centerX'|'centerY'} Edge */
/** @typedef {'x'|'y'} Axis */
/** @typedef {'w'|'h'} Size */
/** @typedef {{ids:string[]} & (
 * {kind:'align',edge:Edge,to?:string,by?:'box'|'ink'} |
 * {kind:'distribute',axis:Axis,gap?:number,by?:'box'|'ink'} |
 * {kind:'match_size',w?:boolean,h?:boolean,to?:string})} Arrangement */

export const epsilon = 0.02;
export const edges = /** @type {const} */ (['left', 'right', 'top', 'bottom', 'centerX', 'centerY']);

/** @param {Axis} axis */
export function dimension(axis) {
  return axis === 'x' ? 'w' : 'h';
}

/** @param {Edge} edge */
export function edgeAxis(edge) {
  return edge === 'left' || edge === 'right' || edge === 'centerX' ? 'x' : 'y';
}

/** @param {Box} box @param {Edge} edge */
export function edgeAt(box, edge) {
  const axis = edgeAxis(edge);
  const fraction = edge === 'left' || edge === 'top' ? 0 : edge === 'right' || edge === 'bottom' ? 1 : 0.5;
  return box[axis] + box[dimension(axis)] * fraction;
}

/** @param {Box[]} boxes */
export function enclose(boxes) {
  const x = Math.min(...boxes.map(box => box.x));
  const y = Math.min(...boxes.map(box => box.y));
  return { x, y, w: Math.max(...boxes.map(box => box.x + box.w)) - x,
    h: Math.max(...boxes.map(box => box.y + box.h)) - y };
}

/** @param {number[]} values */
export function mostCommon(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return values.reduce((best, value) => counts.get(value) > counts.get(best) ? value : best);
}

/** @param {Scene} scene @param {Node} node */
export function canMove(scene, node) {
  return Boolean(node.parent && scene.nodes[node.parent].layout !== 'stack' &&
    (!node.instance || node.instance.root === node.id));
}

/** @param {Scene} scene @param {Node} node @param {Axis} axis @param {number} delta @returns {Edit[]} */
export function moveBy(scene, node, axis, delta) {
  if (Math.abs(delta) <= epsilon) return [];
  if (!canMove(scene, node)) throw new Error('자유 배치 노드만 좌표를 이동할 수 있습니다. ' + node.id);
  let angle = 0;
  for (let parent = node.parent; parent; parent = scene.nodes[parent].parent) angle += scene.nodes[parent].rotation ?? 0;
  const cos = Math.cos(angle * Math.PI / 180), sin = Math.sin(angle * Math.PI / 180);
  const dx = delta * (axis === 'x' ? cos : sin), dy = delta * (axis === 'x' ? -sin : cos);
  return [{ id: node.id, props: {
    ...(Math.abs(dx) > epsilon ? { x: node.x + dx } : {}),
    ...(Math.abs(dy) > epsilon ? { y: node.y + dy } : {})
  } }];
}

/** @param {Node} node @param {Size} size @param {number} value @returns {Edit} */
export function resize(node, size, value) {
  if (!(value > 0)) throw new Error('맞출 크기는 양수여야 합니다.');
  if ((node.type === 'text' && size === 'h') || node.segment ||
      (node.instance && node.instance.root !== node.id)) throw new Error('이 노드의 크기는 직접 변경할 수 없습니다. ' + node.id);
  const props = { [size]: value };
  if (node.sizing?.[size] === 'hug' || node.sizing?.[size] === 'fill' || (size === 'w' && node.w === 'auto')) {
    Object.assign(props, { sizing: { [size]: 'fixed' } });
  }
  return { id: node.id, props };
}

/** @param {Scene} scene @param {Edit[]} edits @returns {Edit[]} */
export function mergeEdits(scene, edits) {
  /** @type {Map<string,Edit>} */
  const result = new Map();
  for (const { id, props } of edits) {
    let edit = result.get(id);
    if (!edit) result.set(id, edit = { id, props: {} });
    const previous = edit.props.sizing ?? scene.nodes[id].sizing;
    Object.assign(edit.props, props);
    if (props.sizing) edit.props.sizing = { ...previous, ...props.sizing };
  }
  return [...result.values()];
}

/** @template {{box:Box}} T @param {T[]} items @param {Axis} axis @param {number} [gap] */
export function spacing(items, axis, gap) {
  const size = dimension(axis);
  const order = [...items].sort((a, b) => a.box[axis] - b.box[axis]);
  const last = order.at(-1) ?? order[0];
  const start = order[0].box[axis];
  const sum = order.reduce((total, { box }) => total + box[size], 0);
  const interval = gap ?? (last.box[axis] + last.box[size] - start - sum) / (order.length - 1);
  let at = start;
  return order.map((item, i) => {
    const target = gap === undefined && i === order.length - 1 ? item.box[axis] : at;
    at += item.box[size] + interval;
    return { item, delta: target - item.box[axis] };
  });
}

/** @param {Scene} scene @param {Record<string,Geometry>} geometry @param {Arrangement} command */
export function arrange(scene, geometry, command) {
  /** @param {string} id */
  const getBox = id => ('by' in command && command.by === 'ink' ? geometry[id].ink : undefined) ?? geometry[id].bounds;
  if (new Set(command.ids).size !== command.ids.length) throw new Error('같은 노드를 두 번 선택할 수 없습니다.');
  const items = command.ids.map(id => ({ node: getNode(scene, id), box: getBox(id) }));
  if (command.kind === 'match_size') {
    if (!command.w && !command.h) throw new Error('맞출 축 w 또는 h를 지정하세요.');
    if (command.to) getNode(scene, command.to);
    return mergeEdits(scene, /** @type {const} */ (['w', 'h']).flatMap(size => {
      if (!command[size]) return [];
      const value = command.to ? geometry[command.to].box[size] : mostCommon(items.map(({ node }) => geometry[node.id].box[size]));
      return items.flatMap(({ node }) => Math.abs(value - geometry[node.id].box[size]) <= epsilon ? [] : [resize(node, size, value)]);
    }));
  }

  const ids = new Set(command.ids);
  const frame = rootOf(scene, items[0].node.id).id;
  for (const { node } of items) {
    if (rootOf(scene, node.id).id !== frame) throw new Error('같은 루트 프레임의 노드를 선택하세요.');
    for (let parent = node.parent; parent; parent = scene.nodes[parent].parent) {
      if (ids.has(parent)) throw new Error('부모와 그 하위 노드를 함께 이동할 수 없습니다.');
    }
  }
  if (command.kind === 'distribute') {
    return spacing(items, command.axis, command.gap).flatMap(({ item, delta }) =>
      moveBy(scene, item.node, command.axis, delta));
  }

  const { edge, to = 'selection' } = command;
  const axis = edgeAxis(edge);
  if (to === 'parent') return items.flatMap(({ node, box }) => {
    if (!node.parent) throw new Error('루트 프레임에는 부모가 없습니다.');
    return moveBy(scene, node, axis, edgeAt(geometry[node.parent].bounds, edge) - edgeAt(box, edge));
  });
  if (to !== 'selection' && rootOf(scene, to).id !== frame) throw new Error('기준 노드는 같은 루트 프레임에 있어야 합니다.');
  const target = edgeAt(to === 'selection' ? enclose(items.map(item => item.box)) : getBox(to), edge);
  return items.flatMap(({ node, box }) => moveBy(scene, node, axis, target - edgeAt(box, edge)));
}
