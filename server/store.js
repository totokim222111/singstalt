import { readFile, writeFile, readdir, mkdir, stat, truncate, open, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { makeScene, replay, roots } from '../core/scene.js';
import { documentId, moveFolders, openTrash, pathInfo, trashedError, TrashError } from './trash.js';

/** @typedef {import('../core/scene.js').Scene} Scene */
/** @typedef {import('../core/scene.js').DocumentInfo} DocumentInfo */
/** @typedef {import('../core/scene.js').SceneNode} SceneNode */
/** @typedef {import('../core/scene.js').Batch} Batch */
/** @typedef {import('../core/scene.js').Operation} Operation */
/** @typedef {{document:DocumentInfo,frame:SceneNode,time:number,speed?:number}} Initial */
/** @typedef {{initial:Initial,batch?:never}|{initial?:never,batch:string,index:number,total:number,time:number,label?:string,operation:Operation}} Row */
/** @typedef {'live'|'done'} DocumentState */
/** @typedef {{state:DocumentState,startedAt:number|null,lastCalledAt:number|null,endedAt:number|null,endReason:'agent'|'timeout'|null}} LiveSession */
/** @typedef {{initial:Initial,base:Scene,scene:Scene,batches:Batch[],offsets:number[],length:number,stamp:number,activity:number,status:string,session:LiveSession,request?:{text:string,author?:string},samples:Record<string,number>,dir:string}} Entry */

/** @param {number} time @returns {LiveSession} */
export function liveSession(time) {
  return { state: 'live', startedAt: time, lastCalledAt: time, endedAt: null, endReason: null };
}

/** @param {Entry} entry @param {LiveSession} session */
export async function saveSession(entry, session) {
  await replaceFile(entry.dir, 'state.json', JSON.stringify(session));
  entry.session = session;
}

/** @param {string} root @param {string} frame */
export function sampleName(root, frame) {
  return frame === root ? 'sample.png' : 'sample-' + frame + '.png';
}

/** @param {string} dir @param {string} file @param {string|Buffer} content */
export async function replaceFile(dir, file, content) {
  const temporary = join(dir, '.' + randomUUID() + '.tmp');
  try {
    await writeFile(temporary, content, { flush: true });
    await rename(temporary, join(dir, file));
  } finally {
    await rm(temporary, { force: true });
  }
}

/** @param {string} path @param {string} content */
async function appendDurable(path, content) {
  const file = await open(path, 'a');
  try {
    await file.writeFile(content);
    await file.sync();
  } finally {
    await file.close();
  }
}

/** @param {string} path */
export async function optionalStat(path) {
  try {
    return await stat(path);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error;
    return null;
  }
}

/** @param {string} dir */
async function completeUndo(dir) {
  const receipt = join(dir, '.undo.json');
  if (!await optionalStat(receipt)) return;
  /** @type {{offset:number, archiveOffset:number, removed:string}} */
  const { offset, archiveOffset, removed } = JSON.parse(await readFile(receipt, 'utf8'));
  const archive = join(dir, 'undone.jsonl');
  const existing = await optionalStat(archive);
  if ((existing?.size ?? 0) !== archiveOffset + Buffer.byteLength(removed)) {
    if (existing) await truncate(archive, archiveOffset);
    await appendDurable(archive, removed);
  }
  await truncate(join(dir, 'ops.jsonl'), offset);
  await rm(receipt);
}

/** @param {string} dir @param {Initial} initial @param {Batch[]} batches @param {number[]} offsets @param {number} length @returns {Promise<Entry>} */
async function hydrate(dir, initial, batches, offsets, length) {
  const base = makeScene(initial.document, initial.frame);
  const scene = replay(base, batches);
  const [samples, log] = await Promise.all([
    Promise.all(roots(scene).map(async node => [node.id, (await optionalStat(join(dir, sampleName(initial.document.root, node.id))))?.mtimeMs ?? 0])),
    optionalStat(join(dir, 'ops.jsonl'))
  ]);
  const requestFile = join(dir, 'request.json');
  const request = await optionalStat(requestFile) ? JSON.parse(await readFile(requestFile, 'utf8')) : undefined;
  const stateFile = join(dir, 'state.json');
  /** @type {LiveSession} */
  const session = await optionalStat(stateFile) ? JSON.parse(await readFile(stateFile, 'utf8')) :
    { state: 'done', startedAt: null, lastCalledAt: null, endedAt: null, endReason: null };
  const activity = batches.at(-1)?.time ?? 0;
  return { initial, base, scene, batches, offsets, length, dir, status: '', session, request, activity,
    stamp: Math.max(activity, initial.time, ...samples.map(([, time]) => Number(time)), log?.mtimeMs ?? 0),
    samples: Object.fromEntries(samples) };
}

/** @param {string} dir */
async function loadEntry(dir) {
  await completeUndo(dir);
  const path = join(dir, 'ops.jsonl');
  const bytes = await readFile(path);
  let cursor = 0;
  /** @returns {Row|null} */
  function next() {
    const end = bytes.indexOf(10, cursor);
    if (end < 0) return null;
    const row = JSON.parse(bytes.toString('utf8', cursor, end));
    cursor = end + 1;
    return row;
  }
  const first = next();
  if (!first?.initial) throw new Error('문서 초기화 기록을 읽을 수 없습니다. ' + dir);
  const batches = [], offsets = [];
  let length = cursor;
  while (cursor < bytes.length) {
    const row = next();
    if (!row) break;
    if (!row.batch || row.index !== 0 || row.total < 1) throw new Error('묶음 기록의 시작이 잘못되었습니다. ' + dir);
    const ops = [row.operation];
    for (let index = 1; index < row.total; index++) {
      const item = next();
      if (!item) break;
      if (item.batch !== row.batch || item.index !== index) throw new Error('묶음 기록 순서가 잘못되었습니다. ' + dir);
      ops.push(item.operation);
    }
    if (ops.length !== row.total) break;
    offsets.push(length);
    batches.push({ id: row.batch, label: row.label, time: row.time, ops });
    length = cursor;
  }
  // A process interruption can leave the uncommitted tail of an append.
  if (length < bytes.length) await truncate(path, length);
  return hydrate(dir, first.initial, batches, offsets, length);
}

/** @param {string} directory */
export async function openStore(directory) {
  await mkdir(directory, { recursive: true });
  const trash = await openTrash(directory);
  /** @type {Map<string,Entry>} */
  const entries = new Map();
  for (const dir of await readdir(directory, { withFileTypes: true })) {
    if (!dir.isDirectory() || !documentId.test(dir.name)) continue;
    const path = join(directory, dir.name);
    if (!await optionalStat(join(path, 'ops.jsonl'))) continue;
    const entry = await loadEntry(path);
    if (entry.initial.document.id !== dir.name) throw new Error('문서 식별자와 폴더가 일치하지 않습니다.');
    entries.set(dir.name, entry);
  }

  return {
    directory,
    entries,
    trash,
    /** @param {string} id */
    get(id) {
      const entry = entries.get(id);
      if (!entry) throw new Error(trash.items.has(id) ? trashedError : '문서를 찾을 수 없습니다. ' + id);
      return entry;
    },
    /** @param {Array<{entry:Entry,summary:import('./library.js').Listing}>} documents */
    async moveToTrash(documents) {
      await trash.ensureRoot();
      const records = documents.map(({ entry, summary }) => ({
        ...summary, status: entry.status, activity: entry.activity, trashedAt: new Date().toISOString()
      }));
      const paths = documents.map(({ entry, summary }) => ({ from: entry.dir, to: join(trash.root, summary.id) }));
      for (const { from, to } of paths) {
        if (!(await pathInfo(from))?.isDirectory() || await pathInfo(to)) {
          throw new TrashError(409, '문서 폴더를 휴지통으로 옮길 수 없습니다.');
        }
      }
      for (const record of records) await replaceFile(trash.root, record.id + '.json', JSON.stringify(record));
      await moveFolders(paths);
      for (const record of records) {
        entries.delete(record.id);
        trash.items.set(record.id, record);
      }
    },
    /** @param {string[]} ids */
    async restoreTrash(ids) {
      const records = trash.records(ids);
      await trash.ensureRoot();
      const paths = await Promise.all(ids.map(async id => {
        const to = join(directory, id);
        if (await pathInfo(to)) throw new TrashError(409, '이미 존재하는 문서입니다. ' + id);
        return { from: await trash.folder(id), to };
      }));
      /** @type {Entry[]} */
      const restored = [];
      await moveFolders(paths, async () => {
        for (const [index, path] of paths.entries()) {
          const record = records[index];
          const entry = await loadEntry(path.to);
          if (entry.initial.document.id !== record.id) throw new Error('문서 식별자와 폴더가 일치하지 않습니다.');
          Object.assign(entry, { status: record.status, activity: record.activity, stamp: Date.parse(record.updatedAt) });
          restored.push(entry);
        }
      });
      for (const entry of restored) {
        const id = entry.initial.document.id;
        entries.set(id, entry);
        await trash.removeRecord(id);
      }
    },
    /** @param {string[]} ids */
    async deleteTrash(ids) {
      trash.records(ids);
      await trash.ensureRoot();
      const paths = await Promise.all(ids.map(id => trash.folder(id)));
      for (const [index, path] of paths.entries()) {
        await rm(path, { recursive: true });
        await trash.removeRecord(ids[index]);
      }
    },
    /** @param {Initial} initial @param {DocumentState} state */
    async create(initial, state) {
      const dir = join(directory, initial.document.id);
      if (entries.has(initial.document.id) || trash.items.has(initial.document.id)) throw new Error('이미 존재하는 문서입니다. ' + initial.document.id);
      await mkdir(join(dir, 'assets'), { recursive: true });
      const contents = JSON.stringify({ initial }) + '\n';
      const session = state === 'live' ? liveSession(initial.time) :
        { ...liveSession(initial.time), state, startedAt: null, endedAt: initial.time, endReason: 'agent' };
      await replaceFile(dir, 'state.json', JSON.stringify(session));
      await replaceFile(dir, 'ops.jsonl', contents);
      const entry = await hydrate(dir, initial, [], [], Buffer.byteLength(contents));
      entries.set(initial.document.id, entry);
      return entry;
    },
    /** @param {Entry} entry @param {Batch} batch @param {Scene} scene */
    async append(entry, batch, scene) {
      const contents = batch.ops.map((operation, index) => JSON.stringify({
        batch: batch.id, time: batch.time, index, total: batch.ops.length, label: index === 0 ? batch.label : undefined, operation
      })).join('\n') + '\n';
      const path = join(entry.dir, 'ops.jsonl');
      try {
        await appendDurable(path, contents);
        if (entry.session.state === 'done') await saveSession(entry, liveSession(batch.time));
      } catch (error) {
        await truncate(path, entry.length);
        throw error;
      }
      entry.offsets.push(entry.length);
      entry.length += Buffer.byteLength(contents);
      entry.batches.push(batch);
      entry.scene = scene;
      entry.activity = entry.stamp = batch.time;
    },
    /** @param {Entry} entry @param {number} count */
    async undo(entry, count) {
      const keep = Math.max(0, entry.batches.length - count);
      if (keep === entry.batches.length) return 0;
      const path = join(entry.dir, 'ops.jsonl');
      const offset = entry.offsets[keep];
      const removed = (await readFile(path)).toString('utf8', offset);
      const archiveOffset = (await optionalStat(join(entry.dir, 'undone.jsonl')))?.size ?? 0;
      await replaceFile(entry.dir, '.undo.json', JSON.stringify({ offset, archiveOffset, removed }));
      await completeUndo(entry.dir);
      const undone = entry.batches.length - keep;
      entry.batches.length = entry.offsets.length = keep;
      entry.length = offset;
      entry.scene = replay(entry.base, entry.batches);
      entry.activity = entry.stamp = Date.now();
      return undone;
    }
  };
}
