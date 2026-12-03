import { lstat, mkdir, readFile, readdir, realpath, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export const documentId = /^[a-zA-Z0-9_-]{1,80}$/;
export const trashedError = '문서가 휴지통에 있습니다. 뷰어의 휴지통에서 되살릴 수 있습니다.';

export class TrashError extends Error {
  /** @param {number} status @param {string} message */
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** @param {string} file */
export async function pathInfo(file) {
  try {
    return await lstat(file);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error;
    return null;
  }
}

/** @param {string} directory */
export async function openTrash(directory) {
  const root = join(await realpath(directory), '.trash');
  /** @type {Map<string,import('./library.js').TrashedListing & {status:string,activity:number}>} */
  const items = new Map();

  async function ensureRoot() {
    await mkdir(root, { recursive: true });
    if (!(await lstat(root)).isDirectory() || await realpath(root) !== resolve(root)) {
      throw new TrashError(409, '휴지통 폴더를 확인할 수 없습니다.');
    }
  }

  /** @param {string} id */
  async function folder(id) {
    if (!documentId.test(id)) throw new TrashError(400, '문서 ID가 올바르지 않습니다.');
    const path = join(root, id);
    if (!(await pathInfo(path))?.isDirectory() || await realpath(path) !== resolve(path)) {
      throw new TrashError(409, '휴지통 문서 폴더를 확인할 수 없습니다. ' + id);
    }
    return path;
  }

  if (await pathInfo(root)) {
    await ensureRoot();
    for (const item of await readdir(root, { withFileTypes: true })) {
      if (!item.isDirectory() || !documentId.test(item.name)) continue;
      const metadata = join(root, item.name + '.json');
      if (!(await pathInfo(metadata))?.isFile()) continue;
      const record = /** @type {typeof items extends Map<string,infer T> ? T : never} */ (JSON.parse(await readFile(metadata, 'utf8')));
      if (record.id === item.name) items.set(item.name, record);
    }
  }

  return {
    root, items, ensureRoot, folder,
    /** @param {string[]} ids */
    records(ids) {
      return ids.map(id => {
        const item = items.get(id);
        if (!item) throw new TrashError(404, '휴지통에서 문서를 찾을 수 없습니다. ' + id);
        return item;
      });
    },
    /** @param {string} id */
    async removeRecord(id) {
      items.delete(id);
      // A leftover sidecar is ignored when its document directory is absent.
      await rm(join(root, id + '.json'), { force: true }).catch(console.error);
    }
  };
}

/** @param {{from:string,to:string}[]} paths @param {()=>Promise<void>} [verify] */
export async function moveFolders(paths, verify) {
  let moved = 0;
  try {
    for (const { from, to } of paths) {
      await rename(from, to);
      moved++;
    }
    await verify?.();
  } catch (error) {
    const failures = [];
    for (let i = moved - 1; i >= 0; i--) {
      const { from, to } = paths[i];
      try { await rename(to, from); } catch (failure) { failures.push(failure); }
    }
    if (failures.length) throw new AggregateError([error, ...failures], '문서 폴더 이동을 되돌릴 수 없습니다.');
    throw error;
  }
}
