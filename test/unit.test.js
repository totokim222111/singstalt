import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyOperation, makeScene, replay, gridBox, snap, contains, overlaps, defaultTokens } from '../core/scene.js';
import { searchIcons } from '../server/operations.js';

/** @typedef {import('../core/scene.js').SceneNode} SceneNode */
/** @param {string} id @param {string|null} parent @param {SceneNode['type']} [type] @returns {SceneNode} */
function node(id, parent, type = 'frame') {
  return { id, parent, type, x: 0, y: 0, w: 400, h: 300, name: id, opacity: 1, visible: true };
}
const base = makeScene({ id: 'doc', name: '문서', root: 'root', tokens: defaultTokens }, node('root', null));

test('pure scene transforms preserve the initial tree and sibling z-order', () => {
  const first = applyOperation(base, { op: 'create', node: node('a', 'root') });
  const second = applyOperation(first, { op: 'create', node: node('b', 'root', 'rect') });
  const moved = applyOperation(second, { op: 'move', id: 'b', parent: 'a', index: 0 });
  const updated = applyOperation(moved, { op: 'update', id: 'b', props: { fill: '#ffcc22' } });
  assert.deepEqual(base.children.root, []);
  assert.deepEqual(second.children.root, ['a', 'b']);
  assert.deepEqual(updated.children.root, ['a']);
  assert.deepEqual(updated.children.a, ['b']);
  assert.equal(updated.nodes.b.fill, '#ffcc22');
  assert.equal(moved.nodes.b.fill, undefined);
  const deleted = applyOperation(updated, { op: 'delete', id: 'a' });
  assert.deepEqual(deleted, base);
});

test('move rejects cycles, invalid positions and non-frames, and root cannot be removed', () => {
  const scene = replay(base, [{ id: 'batch', time: 1, ops: [
    { op: 'create', node: node('a', 'root') }, { op: 'create', node: node('b', 'a') },
    { op: 'create', node: node('c', 'root', 'rect') }
  ] }]);
  assert.throws(() => applyOperation(scene, { op: 'move', id: 'a', parent: 'b', index: 0 }));
  assert.throws(() => applyOperation(scene, { op: 'move', id: 'a', parent: 'c', index: 0 }));
  assert.throws(() => applyOperation(scene, { op: 'move', id: 'a', index: 4 }));
  assert.throws(() => applyOperation(scene, { op: 'delete', id: 'root' }));
  assert.throws(() => applyOperation(scene, { op: 'update', id: 'constructor', props: {} }));
});

test('grid and edge geometry use one-based columns and positive intersection area', () => {
  assert.deepEqual(gridBox(1536, { columns: 12, gutter: 24, margin: 48 }, 7, 6), { x: 780, w: 708 });
  assert.throws(() => gridBox(1536, { columns: 12, gutter: 24, margin: 48 }, 7, 7));
  assert.equal(snap(47, 4), 48);
  assert.equal(snap(-5, 4), -4);
  const a = { x: 0, y: 0, w: 20, h: 15 }, b = { x: 20, y: 0, w: 3, h: 15 };
  assert.equal(contains(a, a), true);
  assert.equal(contains(a, b), false);
  assert.equal(overlaps(a, b), false);
  assert.equal(overlaps(a, { ...b, x: 19 }), true);
});

test('Lucide search accepts name and tag fragments and caps the result count', () => {
  assert(searchIcons('coffee').some(icon => icon.name === 'coffee'));
  assert(searchIcons('breakfast').some(icon => icon.tags.includes('breakfast')));
  assert.equal(searchIcons('').length, 20);
});
