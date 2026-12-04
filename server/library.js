import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { mkdir, readdir, rm } from 'node:fs/promises';
import sharp from 'sharp';
import { roots } from '../core/scene.js';
import { fitPreview } from '../viewer/preview-layout.js';
import { assetBase, frameBox } from './operations.js';
import { optionalStat, replaceFile, sampleName } from './store.js';

/** @typedef {import('./store.js').Entry} Entry */
/** @typedef {import('../core/scene.js').Scene} Scene */
/** @typedef {import('../viewer/preview-layout.js').PreviewFrame} PreviewFrame */
/** @typedef {{id:string,name:string,frameCount:number,firstFrame:{w:number,h:number}|null,frames:PreviewFrame[],
 * thumbnail:string,updatedAt:string,operations:number,state:Entry['session']['state'],request?:Entry['request']}} Listing */
/** @typedef {Listing & {trashedAt:string}} TrashedListing */
/** @typedef {{version:string,frames:PreviewFrame[],frameCount:number,firstFrame:Listing['firstFrame'],
 * sampleStamp:number|undefined,sampleFrame:string|undefined}} Preview */

/** @param {Awaited<ReturnType<typeof import('./browser.js').startBrowser>>} browser */
export function makeLibrary(browser) {
  /** @type {WeakMap<Scene,Preview>} */
  const previews = new WeakMap();

  /** @param {Entry} entry */
  async function preview(entry) {
    const { scene } = entry;
    const sampleStamp = entry.samples[scene.document.root];
    const saved = previews.get(scene);
    if (saved && saved.sampleStamp === sampleStamp) return saved;
    const boards = roots(scene);
    const sampleFrame = sampleStamp && boards.every(board => !scene.children[board.id]?.length) ? scene.document.root : undefined;
    const frames = [];
    let firstFrame = null;
    for (const [index, node] of boards.entries()) {
      if (index && (!node.visible || node.opacity <= 0)) continue;
      const box = node.sizing?.w === 'hug' || node.sizing?.h === 'hug' ?
        (await browser.draw(scene, assetBase(scene.document.id), null, node.id))[node.id].box : frameBox(scene, node.id);
      const { w, h } = box;
      if (!index) firstFrame = { w, h };
      if (node.visible && node.opacity > 0 && w > 0 && h > 0) frames.push({ id: node.id, w, h });
    }
    const hash = createHash('sha256').update(JSON.stringify(scene));
    if (sampleFrame) hash.update(':sample:' + sampleStamp);
    const version = hash.digest('hex').slice(0, 24);
    const value = { version, frames, firstFrame, frameCount: boards.length, sampleStamp, sampleFrame };
    previews.set(scene, value);
    return value;
  }

  const cacheName = '.thumbnails';
  /** @param {string} dir @param {string} version @param {string} frame */
  function thumbnailPath(dir, version, frame) {
    return join(dir, cacheName, version, frame + '.png');
  }

  /** @param {Entry} entry @param {string|null} id @param {string|null} [version] */
  async function thumbnail(entry, id, version) {
    const metadata = await preview(entry);
    const frame = id === null ? metadata.frames[0] : metadata.frames.find(frame => frame.id === id);
    if (!frame || version && version !== metadata.version) return null;
    const file = thumbnailPath(entry.dir, metadata.version, frame.id);
    if (await optionalStat(file)) return file;
    const { scene } = entry;
    const { w, h } = frame;
    const scale = Math.min(1, 720 / w, 450 / h);
    let png;
    if (frame.id === metadata.sampleFrame) {
      const source = join(entry.dir, sampleName(scene.document.root, frame.id));
      png = await sharp(source).resize(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)), { fit: 'fill' }).png().toBuffer();
    } else {
      const geometry = await browser.draw(scene, assetBase(scene.document.id), null, frame.id);
      const box = geometry[frame.id].box;
      png = await browser.capture(box, Math.min(1, 720 / box.w, 450 / box.h));
    }
    const cache = join(entry.dir, cacheName);
    const dir = join(cache, metadata.version);
    await mkdir(dir, { recursive: true });
    await replaceFile(dir, frame.id + '.png', png);
    for (const item of await readdir(cache, { withFileTypes: true })) {
      if (item.isDirectory() && item.name !== metadata.version && /^[a-f0-9]{24}$/.test(item.name)) {
        await rm(join(cache, item.name), { recursive: true, force: true });
      }
    }
    return file;
  }

  return {
    thumbnail, thumbnailPath,
    /** @param {Entry} entry */
    async describe(entry) {
      const { version, frames, frameCount, firstFrame } = await preview(entry);
      const { id } = entry.scene.document;
      return {
        ...entry.scene.document,
        updatedAt: new Date(entry.stamp).toISOString(),
        activity: entry.activity,
        state: entry.session.state,
        working: entry.session.state === 'live',
        operations: entry.batches.reduce((sum, batch) => sum + batch.ops.length, 0),
        frames, frameCount, firstFrame,
        request: entry.request,
        thumbnail: '/api/thumbnail/' + id + '?v=' + version
      };
    },
    /** @param {Entry} entry @param {PreviewFrame[]} frames */
    async prepareTrashPreview(entry, frames) {
      for (const frame of fitPreview(frames, 64, 40)) await thumbnail(entry, frame.id);
    }
  };
}
