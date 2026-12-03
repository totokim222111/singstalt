import { join } from 'node:path';
import { applyOperation, getNode } from '../core/scene.js';
import { replaceFile, optionalStat } from './store.js';

/** @typedef {import('./store.js').Entry} Entry */
/** @typedef {import('../core/scene.js').Batch} Batch */
/** @typedef {import('../core/scene.js').SceneNode} SceneNode */
/** @typedef {Awaited<ReturnType<typeof import('./browser.js').startBrowser>>} Browser */

export const documentIdPattern = /^[a-zA-Z0-9_-]{1,80}$/;
export const assetNamePattern = /^[\w.-]{1,160}\.(png|jpe?g|webp)$/i;

/** @param {Entry} entry @param {NonNullable<Entry['request']>} request */
export async function saveStoredRequest(entry, request) {
  if (typeof request.text !== 'string' || (request.author !== undefined && typeof request.author !== 'string')) {
    throw new Error('저장된 요청 형식이 잘못되었습니다.');
  }
  await replaceFile(entry.dir, 'request.json', JSON.stringify(request));
  entry.request = request;
}

/** Validate a stored batch against the current scene without remeasuring or rewriting it.
 * @param {Entry} entry @param {Batch} batch @param {Browser} browser */
export async function foldStoredBatch(entry, batch, browser) {
  if (typeof batch.id !== 'string' || !batch.id || !Number.isFinite(batch.time) ||
      (batch.label !== undefined && typeof batch.label !== 'string') || !Array.isArray(batch.ops) ||
      !batch.ops.length || entry.batches.some(saved => saved.id === batch.id)) {
    throw new Error('저장된 묶음 형식이 잘못되었습니다.');
  }
  let scene = entry.scene;
  for (const [index, op] of batch.ops.entries()) {
    try {
      /** @param {SceneNode} node */
      const checkNew = node => {
        if (!documentIdPattern.test(node.id) || Object.hasOwn(scene.nodes, node.id) ||
            typeof node.name !== 'string' || !['frame', 'text', 'rect', 'ellipse', 'line', 'image', 'icon', 'svg'].includes(node.type)) {
          throw new Error('저장된 새 노드 형식이 잘못되었습니다.');
        }
      };
      switch (op.op) {
        case 'create': checkNew(op.node); break;
        case 'part': {
          const parents = new Set(Object.values(scene.nodes).filter(node => node.type === 'frame').map(node => node.id));
          const ids = new Set();
          for (const node of [op.node, ...op.children]) {
            checkNew(node);
            if (!node.parent || !parents.has(node.parent) || ids.has(node.id)) throw new Error('부품의 계층이 잘못되었습니다.');
            ids.add(node.id);
            if (node.type === 'frame') parents.add(node.id);
          }
          break;
        }
        case 'wrap': {
          checkNew(op.node);
          const parent = getNode(scene, op.node.parent ?? '');
          if (op.node.type !== 'frame' || parent.type !== 'frame' || !op.items.length ||
              !Number.isInteger(op.index) || op.index < 0 || op.index > scene.children[parent.id].length - op.items.length ||
              new Set(op.items.map(item => item.id)).size !== op.items.length ||
              op.items.some(item => getNode(scene, item.id).parent !== parent.id)) throw new Error('묶인 노드의 계층이 잘못되었습니다.');
          break;
        }
        case 'layout': if (!op.edits.length) throw new Error('빈 배치 수정입니다.'); break;
        case 'instance': if (Object.hasOwn(scene.nodes, op.id)) throw new Error('이미 존재하는 인스턴스입니다.'); break;
        case 'update': case 'define': case 'detach': case 'delete': case 'move': getNode(scene, op.id); break;
        case 'tokens': if (!op.set || typeof op.set !== 'object') throw new Error('토큰 형식이 잘못되었습니다.'); break;
        default: throw new Error('지원하지 않는 저장된 조작입니다.');
      }
      const next = applyOperation(scene, op);
      for (const [id, node] of Object.entries(next.nodes)) {
        const previous = scene.nodes[id];
        if (node.asset && node.asset !== previous?.asset &&
            (!assetNamePattern.test(node.asset) || !(await optionalStat(join(entry.dir, 'assets', node.asset)))?.isFile())) {
          throw new Error('노드가 가리키는 자산 파일이 없습니다.');
        }
        if (node.markup && node.markup !== previous?.markup) await browser.validateSvg(node.markup);
      }
      scene = next;
    } catch (cause) {
      throw new Error('저장된 묶음의 조작 ' + index + ' 검증 실패', { cause });
    }
  }
  return scene;
}
