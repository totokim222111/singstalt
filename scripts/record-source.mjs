import { readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { unzipSync, strFromU8 } from 'fflate';
import { applyOperation, descendants, makeScene, roots } from '../core/scene.js';
import { imageAssetName, readImageAsset } from '../server/images.js';
import { assetNamePattern, documentIdPattern } from '../server/stored-batch.js';

/** @typedef {import('../core/scene.js').Batch} Batch */
/** @typedef {import('../core/scene.js').Operation} Operation */
/** @typedef {import('../core/scene.js').Scene} Scene */
/** @typedef {import('../core/scene.js').SceneNode} SceneNode */
/** @typedef {import('../core/scene.js').Props} Props */
/** @typedef {import('../server/store.js').Entry} Entry */
/** @typedef {{id?:string,replace?:Array<{from?:string,regex?:string,flags?:string,to:string}>,assets?:Record<string,string>,
 * nodes?:Record<string,Props>,dropNodes?:string[],status?:Record<string,string>,done?:string,forbidden?:string[]}} Rebrand */

/** @param {string} directory */
export async function readHistory(directory) {
  const rows = (await readFile(join(directory, 'ops.jsonl'), 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line));
  const { initial } = rows[0];
  if (!initial?.document || !initial.frame || initial.frame.id !== initial.document.root ||
      initial.frame.type !== 'frame' || initial.frame.parent !== null || !documentIdPattern.test(initial.document.id)) {
    throw new Error('문서 초기화 기록이 잘못되었습니다.');
  }
  /** @type {Batch[]} */
  const batches = [];
  for (let index = 1; index < rows.length;) {
    const { batch, label, time, total } = rows[index];
    if (typeof batch !== 'string' || !Number.isSafeInteger(total) || total < 1 || index + total > rows.length) {
      throw new Error('저장된 묶음의 길이가 잘못되었습니다.');
    }
    const ops = rows.slice(index, index + total).map((row, offset) => {
      if (row.batch !== batch || row.index !== offset || row.total !== total || !row.operation) {
        throw new Error('저장된 묶음의 조작 순서가 잘못되었습니다.');
      }
      return row.operation;
    });
    batches.push({ id: batch, label, time, ops });
    index += total;
  }
  /** @type {Entry['request']} */
  let request;
  try {
    request = JSON.parse(await readFile(join(directory, 'request.json'), 'utf8'));
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error;
  }
  return { initial: /** @type {Entry['initial']} */ (initial), batches, request };
}

/** @param {Rebrand['replace']} rules */
function replacements(rules = []) {
  const patterns = rules.map(({ from, regex, flags, to }) => {
    if ((typeof from === 'string') === (typeof regex === 'string') || from === '' || typeof to !== 'string') {
      throw new Error('바꿈표의 replace 규칙 형식이 잘못되었습니다.');
    }
    return { pattern: regex === undefined ? /** @type {string} */ (from) : new RegExp(regex, flags), to };
  });
  /** @param {string} value */
  return value => patterns.reduce((result, { pattern, to }) => typeof pattern === 'string' ?
    result.replaceAll(pattern, () => to) : result.replace(pattern, to), value);
}

/** @template T @param {T} value @param {(value:string)=>string} replace @returns {T} */
function replaceValues(value, replace) {
  // Round-trip JSON allows changing string values while preserving every property key.
  return JSON.parse(JSON.stringify(value), (_key, item) => typeof item === 'string' ? replace(item) : item);
}

/** @param {Scene} base @param {Batch[]} batches @param {Set<string>} dropped */
function discoverDrops(base, batches, dropped) {
  let scene = base;
  const snapshots = [scene];
  for (const batch of batches) for (const op of batch.ops) {
    scene = applyOperation(scene, op);
    snapshots.push(scene);
  }
  // A node can become a descendant in a later reparenting operation.
  for (const id of dropped) for (const snapshot of snapshots) {
    for (const child of descendants(snapshot, id)) dropped.add(child);
  }
  return scene;
}

/** @param {Operation} op @param {Scene} scene @param {Set<string>} dropped */
function omitDropped(op, scene, dropped) {
  if ('node' in op && (dropped.has(op.node.id) || (op.node.parent && dropped.has(op.node.parent)))) return null;
  if ('id' in op && dropped.has(op.id)) return null;
  if (op.op === 'layout') {
    op.edits = op.edits.filter(edit => !dropped.has(edit.id));
    if (!op.edits.length) return null;
  }
  if (op.op === 'part') {
    op.children = op.children.filter(node => !dropped.has(node.id));
    op.revealRows = op.revealRows?.filter(id => !dropped.has(id));
  }
  if (op.op === 'wrap' || op.op === 'move') {
    const parent = op.op === 'wrap' ? op.node.parent : op.parent ?? scene.nodes[op.id].parent;
    const moving = new Set(op.op === 'wrap' ? op.items.map(item => item.id) : [op.id]);
    const siblings = scene.children[parent ?? ''].filter(id => !moving.has(id));
    op.index -= siblings.slice(0, op.index).filter(id => dropped.has(id)).length;
    if (op.op === 'wrap') {
      op.items = op.items.filter(item => !dropped.has(item.id));
      if (!op.items.length) return null;
    }
  }
  if (op.op === 'instance' && dropped.has(op.parent)) return null;
  for (const lookup of [op.textHeights, op.constraintBases]) if (lookup) {
    for (const id of dropped) delete lookup[id];
  }
  return op;
}

/** @param {Buffer} buffer */
const sha256 = buffer => createHash('sha256').update(buffer).digest('hex');

/** @param {string} source @param {string|undefined} mapFile */
export async function prepareHistory(source, mapFile) {
  const original = await readHistory(source);
  /** @type {Rebrand} */
  const map = mapFile ? JSON.parse(await readFile(mapFile, 'utf8')) : {};
  if (mapFile && (typeof map.id !== 'string' || !documentIdPattern.test(map.id))) {
    throw new Error('바꿈표의 문서 ID가 잘못되었습니다.');
  }
  if (map.forbidden?.some(value => typeof value !== 'string' || !value)) throw new Error('빈 금지 문자열은 사용할 수 없습니다.');
  const replace = replacements(map.replace);
  const initial = replaceValues(original.initial, replace);
  initial.document.id = map.id ?? original.initial.document.id;
  initial.time = Date.now();
  initial.frame.id = original.initial.frame.id;
  initial.document.root = original.initial.document.root;
  const request = original.request && replaceValues(original.request, replace);
  const base = makeScene(original.initial.document, original.initial.frame);
  const dropped = new Set(map.dropNodes);
  const originalScene = discoverDrops(base, original.batches, dropped);
  if (dropped.has(base.document.root)) throw new Error('문서의 첫 루트 프레임은 뺄 수 없습니다.');

  /** @type {Map<string,Buffer>} */
  const assets = new Map();
  /** @type {Map<string,string>} */
  const assetNames = new Map();
  const replacedHashes = new Set();
  for (const [name, path] of Object.entries(map.assets ?? {})) {
    if (!assetNamePattern.test(name) || !mapFile) throw new Error('바꿈표의 자산 파일명이 잘못되었습니다.');
    const image = await readImageAsset(resolve(dirname(mapFile), path));
    const filename = imageAssetName(image);
    assetNames.set(name, filename);
    assets.set(filename, image.data);
    replacedHashes.add(sha256(await readFile(join(source, 'assets', name))));
  }

  /** @param {Props & {type?:SceneNode['type']}} props @param {Props} old */
  async function fixProperties(props, old) {
    delete props.fromSample;
    if (props.link?.frame && dropped.has(props.link.frame)) props.link = null;
    if (!props.asset) return;
    const name = old.asset && props.asset === replace(old.asset) ? old.asset : props.asset;
    if (!assetNamePattern.test(name)) throw new Error('기록의 자산 파일명이 잘못되었습니다.');
    props.asset = assetNames.get(name) ?? name;
    if (!assets.has(props.asset)) assets.set(props.asset, await readFile(join(source, 'assets', name)));
  }

  /** @param {SceneNode} node @param {SceneNode} old */
  async function fixNode(node, old) {
    const override = map.nodes && Object.hasOwn(map.nodes, old.id) ? map.nodes[old.id] : undefined;
    Object.assign(node, override, { id: old.id, parent: old.parent, type: old.type });
    await fixProperties(node, old);
  }

  /** @type {Batch[]} */
  const batches = [];
  let from = base;
  let scene = makeScene(initial.document, initial.frame);
  for (const batch of original.batches) {
    /** @type {Operation[]} */
    const ops = [];
    for (const raw of batch.ops) {
      const retained = omitDropped(structuredClone(raw), from, dropped);
      from = applyOperation(from, raw);
      if (!retained) continue;
      const op = replaceValues(retained, replace);
      op.op = retained.op;
      if ('id' in op && 'id' in retained) op.id = retained.id;
      if ('parent' in op && 'parent' in retained) op.parent = retained.parent;
      if ('node' in op && 'node' in retained) await fixNode(op.node, retained.node);
      if (op.op === 'part' && retained.op === 'part') {
        for (let i = 0; i < op.children.length; i++) await fixNode(op.children[i], retained.children[i]);
        op.revealRows = retained.revealRows;
      }
      if (op.op === 'update' && retained.op === 'update') await fixProperties(op.props, retained.props);
      if (op.op === 'instance' && retained.op === 'instance') await fixProperties(op.placement, retained.placement);
      const edits = op.op === 'layout' ? op.edits : op.op === 'wrap' ? op.items : [];
      const originals = retained.op === 'layout' ? retained.edits : retained.op === 'wrap' ? retained.items : [];
      for (let i = 0; i < edits.length; i++) {
        edits[i].id = originals[i].id;
        await fixProperties(edits[i].props, originals[i].props);
      }
      scene = applyOperation(scene, op);
      ops.push(op);
    }
    if (ops.length) batches.push({ ...batch, label: batch.label === undefined ? undefined : replace(batch.label), ops });
  }
  // Only ship assets still named by at least one historical operation.
  const history = JSON.stringify({ initial, batches });
  for (const [name, content] of assets) {
    if (!history.includes(JSON.stringify(name))) assets.delete(name);
    else if (assetNames.has(name) || replacedHashes.has(sha256(content))) {
      throw new Error('바뀐 원본 자산과 파일명 또는 내용이 같은 자산이 기록에 남았습니다.');
    }
  }
  const expected = Object.keys(originalScene.nodes).filter(id => !dropped.has(id)).sort();
  const expectedRoots = roots(originalScene).filter(node => !dropped.has(node.id)).length;
  if (expected.join('\n') !== Object.keys(scene.nodes).sort().join('\n') || roots(scene).length !== expectedRoots) {
    throw new Error('사본의 최종 노드 또는 루트 프레임 구성이 원본과 다릅니다.');
  }
  for (const node of Object.values(scene.nodes)) {
    if (node.type === 'image' && (!node.asset || !assets.has(node.asset) || Object.hasOwn(node, 'fromSample'))) {
      throw new Error('사본의 최종 이미지 자산 또는 시안 참조가 잘못되었습니다.');
    }
  }
  const statusText = (/** @type {string} */ label, /** @type {number} */ index) => {
    const originalLabel = original.batches.find(batch => batch.id === batches[index].id)?.label;
    return map.status?.[label] ?? (originalLabel === undefined ? undefined : map.status?.[originalLabel]) ?? label;
  };
  const done = map.done ?? '그리기를 마쳤습니다.';
  const forbidden = map.forbidden ?? [];
  const check = makeAudit(forbidden);
  check.text('doc/ops.jsonl', history);
  if (request) check.text('doc/request.json', JSON.stringify(request));
  check.text('status', [done, ...batches.flatMap((batch, i) => batch.label === undefined ? [] : [statusText(batch.label, i)])].join('\n'));
  check.finish();
  return { initial, request, batches, scene, assets, statusText, done, forbidden, replacedHashes,
    replacedNames: new Set(assetNames.keys()), emptiedBatches: original.batches.length - batches.length,
    sourceRoots: roots(originalScene).length };
}

/** @param {string[]} forbidden */
function makeAudit(forbidden) {
  const needles = forbidden.map(value => value.toLowerCase());
  /** @type {string[]} */
  const issues = [];
  return {
    /** @param {string} path @param {string} raw */
    text(path, raw) {
      const value = raw.toLowerCase();
      needles.forEach((needle, index) => {
        const count = value.split(needle).length - 1;
        if (count) {
          const safePath = needles.reduce((label, word) => label.replaceAll(word, '[가림]'), path.toLowerCase());
          issues.push(safePath + ' · forbidden[' + index + '] · ' + count + '건');
        }
      });
    },
    /** @param {string} message */
    issue(message) { issues.push(message); },
    finish() {
      if (issues.length) throw new Error('공개 검사 실패 (' + issues.length + '개 위치·규칙)\n' + issues.join('\n'));
    }
  };
}

/** @param {string} folder @param {Awaited<ReturnType<typeof prepareHistory>>} history */
export async function auditOutput(folder, history) {
  const audit = makeAudit(history.forbidden);
  /** @param {string} name @param {Buffer|Uint8Array} bytes */
  function inspectAsset(name, bytes) {
    if (history.replacedNames.has(name.split('/').at(-1) ?? '') || history.replacedHashes.has(sha256(Buffer.from(bytes)))) {
      audit.issue('바뀐 원본 자산 이름 또는 해시가 결과에 있습니다.');
    }
  }
  /** @param {string} relative */
  async function walk(relative) {
    for (const file of await readdir(join(folder, relative), { withFileTypes: true })) {
      const name = relative ? relative + '/' + file.name : file.name;
      audit.text('파일 이름 ' + name, file.name);
      if (file.isDirectory()) { await walk(name); continue; }
      const path = join(folder, name);
      if (/\.(jsonl?|html?|css|svg|txt)$/i.test(file.name)) audit.text(name, await readFile(path, 'utf8'));
      if (/\.(png|jpe?g|webp)$/i.test(file.name)) inspectAsset(name, await readFile(path));
      if (/\.pptx$/i.test(file.name)) for (const [member, bytes] of Object.entries(unzipSync(await readFile(path)))) {
        audit.text('파일 이름 ' + name + '/' + member, member);
        if (/\.(xml|rels|svg)$/i.test(member)) audit.text(name + '/' + member, strFromU8(bytes));
        else if (member.startsWith('ppt/media/')) inspectAsset(member, bytes);
      }
    }
  }
  await walk('');
  audit.finish();
}

/** @param {Entry} entry @param {Awaited<ReturnType<typeof prepareHistory>>['assets']} assets */
export async function writeAssets(entry, assets) {
  for (const [name, bytes] of assets) await writeFile(join(entry.dir, 'assets', name), bytes);
}
