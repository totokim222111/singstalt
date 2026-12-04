import { fileURLToPath } from 'node:url';
import { loadDemo, resolveEarlierRefs } from '../examples/demo.js';
import { callJson, connect } from '../test/fixtures.js';

export const sample = fileURLToPath(new URL('../test/fixtures/restyle/brew-sian.jpg', import.meta.url));
const fixture = await loadDemo();
/** @typedef {Awaited<ReturnType<typeof connect>>} Client */
/** @typedef {{document:{id:string},frame:{id:string}}} Created */

/** @param {Client} client @param {string} [name] */
export async function brewDocument(client, name = '브루레터 랜딩') {
  const { document: { id } } = /** @type {Created} */ (
    await callJson(client, 'create_document', { ...fixture.document, unit: 1, name }));
  await callJson(client, 'set_sample', { document: id, path: sample });
  const refs = new Map();
  /** @param {string} label @param {typeof fixture.batches[number]['ops']} ops */
  async function apply(label, ops) {
    const stored = await callJson(client, 'apply_ops', { document: id, label, ops: resolveEarlierRefs(ops, refs) });
    for (const [name, value] of Object.entries(/** @type {Record<string,string>} */ (stored.refs))) refs.set('$' + name, value);
  }
  // Use the same editable coffee landing page as the existing demo, in the reference's grouping.
  const [first, second, third] = fixture.batches;
  await apply('내비게이션', first.ops.slice(0, 14));
  await apply('히어로', [...first.ops.slice(14), ...second.ops, ...third.ops.slice(0, 3)]);
  await callJson(client, 'set_status', { document: id, state: 'live', text: '대표 사진을 시안에서 잘라 옮기는 중' });
  return {
    id,
    drawPhoto: () => apply('히어로', [{ op: 'create', node: { type: 'image', name: '대표 사진',
      x: 774, y: 104, w: 716, h: 594, fromSample: { x: 774, y: 104, w: 716, h: 594 } } }]),
    async finish() {
      await apply('이달의 원두', third.ops.slice(3));
      await callJson(client, 'set_status', { document: id, state: 'done', text: '랜딩 1장 완성' });
    }
  };
}

/** @param {Client} client */
export async function frameDocument(client) {
  const { document: { id }, frame: { id: first } } = /** @type {Created} */ (await callJson(client, 'create_document',
    { name: '브루레터 구독', width: 1536, height: 1024 }));
  const frames = [first];
  for (const name of ['구독 안내', '이달의 원두']) {
    const { frame } = await callJson(client, 'create_frame', { document: id, name, width: 1536, height: 1024 });
    frames.push(/** @type {Created['frame']} */ (frame).id);
  }
  for (const [index, frame] of frames.entries()) {
    await callJson(client, 'set_sample', { document: id, frame, path: sample });
    const name = ['브루레터', '구독 안내', '이달의 원두'][index];
    await callJson(client, 'apply_ops', { document: id, label: name, ops: [
      { op: 'update', id: frame, props: { fill: '#f3f4f0' } },
      { op: 'create', node: { type: 'text', parent: frame, name, text: name, x: 48, y: 40, size: 32, weight: 800 } },
      { op: 'create', node: { type: 'text', parent: frame, text: '이달의 새로운 원두를 만나보세요', x: 48, y: 144, w: 680, size: 70, weight: 800 } },
      { op: 'create', node: { type: 'image', parent: frame, name: '대표 사진', x: 774, y: 104, w: 716, h: 594,
        fromSample: { x: 774, y: 104, w: 716, h: 594 } } }
    ] });
  }
  await callJson(client, 'set_status', { document: id, state: 'done', text: '화면 3장 완성' });
  return id;
}
