import { randomUUID } from 'node:crypto';
import { applyOperation, descendants, getNode, overlaps } from '../core/scene.js';
import { assetBase, checkParent } from './operations.js';

/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {import('../core/scene.js').SceneNode} SceneNode */
/** @typedef {import('../core/scene.js').Operation} Operation */
/** @typedef {{ids:string[],name?:string,direction?:'row'|'column',tolerance?:number}} Wrap */
/** @param {Awaited<ReturnType<typeof import('./browser.js').startBrowser>>} browser
 * @param {import('../core/scene.js').Scene} scene @param {Wrap} input */
export async function wrapInStack(browser, scene, { ids, name = '스택', direction, tolerance = 1 }) {
  const nodes = ids.map(id => getNode(scene, id));
  const parent = nodes[0]?.parent;
  if (!parent || new Set(ids).size !== ids.length || ids.length < 2 || nodes.some(node => node.parent !== parent)) {
    return { output: { wrapped: false, reason: '같은 부모를 가진 서로 다른 자식 두 개 이상을 지정하세요.', gaps: [], crossPositions: [] } };
  }
  try {
    checkParent(scene, parent, nodes.some(node => [node.id, ...descendants(scene, node.id)].some(id =>
      scene.nodes[id].instance && scene.nodes[id].instance?.root !== parent)));
  } catch (error) {
    return { output: { wrapped: false, reason: String(error), gaps: [], crossPositions: [] } };
  }
  const base = assetBase(scene.document.id);
  const before = await browser.draw(scene, base);
  const siblings = scene.children[parent];
  const boxes = ids.map(id => before[id].box);
  const left = Math.min(...boxes.map(box => box.x)), top = Math.min(...boxes.map(box => box.y));
  const right = Math.max(...boxes.map(box => box.x + box.w)), bottom = Math.max(...boxes.map(box => box.y + box.h));
  const centersX = boxes.map(box => box.x + box.w / 2), centersY = boxes.map(box => box.y + box.h / 2);
  const arranged = direction ?? (Math.max(...centersX) - Math.min(...centersX) >= Math.max(...centersY) - Math.min(...centersY) ? 'row' : 'column');

  /** @param {'row'|'column'} dir */
  function inspect(dir) {
    const main = dir === 'row' ? 'x' : 'y', cross = dir === 'row' ? 'y' : 'x';
    const size = dir === 'row' ? 'w' : 'h', crossSize = dir === 'row' ? 'h' : 'w';
    const ordered = ids.map(id => ({ id, box: before[id].box }))
      .sort((a, b) => a.box[main] - b.box[main] || siblings.indexOf(a.id) - siblings.indexOf(b.id));
    const gaps = ordered.slice(1).map(({ box }, index) => box[main] - ordered[index].box[main] - ordered[index].box[size]);
    const gap = Math.max(0, gaps.reduce((sum, value) => sum + value, 0) / gaps.length);
    const candidates = /** @type {const} */ (['start', 'center', 'end']).map((align, index) => {
      const crossPositions = ordered.map(({ box }) => box[cross] + index / 2 * box[crossSize]);
      return { align, crossPositions, error: Math.max(...crossPositions) - Math.min(...crossPositions) };
    }).sort((a, b) => a.error - b.error);
    const { align, crossPositions, error } = candidates[0];
    const valid = error <= tolerance && Math.min(...gaps) >= -tolerance &&
      Math.max(...gaps) - Math.min(...gaps) <= tolerance;
    return { dir, ordered, gaps, gap, align, crossPositions, valid };
  }
  const preferred = inspect(arranged);
  const alternate = !direction && !preferred.valid ? inspect(arranged === 'row' ? 'column' : 'row') : null;
  const { dir, ordered, gaps, gap, align, crossPositions, valid } = alternate?.valid ? alternate : preferred;
  const extents = ids.flatMap(id => before[id].ink ?? []);
  const x = Math.min(left, ...extents.map(ink => ink.x)), y = Math.min(top, ...extents.map(ink => ink.y));
  const endX = Math.max(right, ...extents.map(ink => ink.x + ink.w)), endY = Math.max(bottom, ...extents.map(ink => ink.y + ink.h));
  const w = endX - x, h = endY - y;
  const outer = { x, y, w, h };
  const insets = /** @type {[number,number,number,number]} */ ([top - y, endX - right, endY - bottom, left - x]);
  const padding = insets.some(Boolean) ? insets : 0;
  const measurements = { direction: dir, gaps, gap, align, crossPositions, padding };
  /** @param {string} reason */
  const reject = reason => ({ op: undefined, next: undefined, output: { ...measurements, wrapped: false, reason } });
  if (!valid) return reject('간격 또는 교차축 정렬이 허용 오차를 벗어났습니다.');
  const order = new Map(siblings.map((id, index) => [id, index]));
  const remaining = siblings.filter(id => !ids.includes(id));
  const first = Math.min(...ids.map(id => order.get(id) ?? 0));
  let earliest = 0, latest = remaining.length;
  for (const [index, other] of remaining.entries()) {
    for (const id of ids) {
      if (!overlaps(before[id].ink ?? before[id].bounds, before[other].ink ?? before[other].bounds)) continue;
      if ((order.get(id) ?? 0) < (order.get(other) ?? 0)) latest = Math.min(latest, index);
      else earliest = Math.max(earliest, index + 1);
    }
  }
  if (earliest > latest) {
    return reject('겹친 형제의 쌓임 순서가 달라집니다.');
  }
  const parentBox = before[parent].box;
  /** @type {SceneNode} */
  const node = { id: 'n-' + randomUUID().slice(0, 18), type: 'frame', name, parent, x: x - parentBox.x, y: y - parentBox.y,
    w, h, opacity: 1, visible: true, layout: 'stack', direction: dir, gap, padding, align };
  /** @type {Operation} */
  const op = { op: 'wrap', node, index: Math.min(latest, Math.max(earliest, first)), items: ordered.map(({ id, box }) => ({
    id, props: { x: box.x - outer.x, y: box.y - outer.y, w: box.w, h: box.h,
      sizing: { w: 'fixed', h: 'fixed' } }
  })) };
  const next = applyOperation(scene, op);
  const after = await browser.draw(next, base);
  /** @param {Box} a @param {Box} b */
  const delta = (a, b) => Math.max(.../** @type {const} */ (['x', 'y', 'w', 'h']).map(key => Math.abs(a[key] - b[key])));
  const movements = Object.fromEntries(ordered.map(({ id }) => [id, delta(before[id].box, after[id].box)]));
  const maxMovement = Math.max(...Object.values(movements));
  if (delta(outer, after[node.id].box) > tolerance ||
      [parent, ...descendants(scene, parent)].some(id => delta(before[id].box, after[id].box) > tolerance)) {
    const rejected = reject('묶은 뒤 상자가 허용 오차보다 많이 움직입니다.');
    return { ...rejected, output: { ...rejected.output, movements, maxMovement } };
  }
  return { op, next, output: { ...measurements, wrapped: true, frame: node.id, movements, maxMovement } };
}
