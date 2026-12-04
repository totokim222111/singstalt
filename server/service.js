import { copyFile, mkdir, readFile, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { defaultGrid, defaultTokens, gridBox, snap, contains, roots, descendants, applyOperation, getNode, layoutRules } from '../core/scene.js';
import { motionLabel } from '../core/motion.js';
import { readSample, normalizeSample, sampleColors, sampleBounds, compareImages } from './images.js';
import { liveSession, replaceFile, sampleName, saveSession } from './store.js';
import { applyOps, assetBase, frameBox, getFrame, checkTokenNames, checkMotion, collectWarnings } from './operations.js';
import { exportFonts, fontList, fontWeights, requireFont } from './fonts.js';
import { fontKey } from '../core/fonts.js';
import { assetSets, getIcon } from './icons.js';
import { frameDimensions, kitGrid, getKit, composeSamplePrompt } from './kits.js';
import { getEffect, listEffects } from './effects.js';
import { nodeProps } from './schema.js';
import { compareNodes, inkSample, sampleShapes } from './measurement.js';
import { sampleTable } from './table-sample.js';
import { wrapInStack } from './wrap.js';
import { arrange, mergeEdits } from './arrange.js';
import { authoredColors, compatibleEdits, inspectLayout, shrinksPastContent } from './layout-check.js';
import { htmlPptxPath, pptxFilename, writePptx } from './pptx.js';
import { fieldText, isField, roleOf } from '../core/interaction.js';
import { inspectContrast } from './contrast.js';
import { foldStoredBatch } from './stored-batch.js';
import { makeLibrary } from './library.js';
import { documentId, TrashError, trashedError } from './trash.js';

/** @typedef {import('./store.js').Entry} Entry */
/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {import('../core/scene.js').Batch} Batch */
/** @typedef {import('./store.js').DocumentState} DocumentState */
/** @typedef {{type:'state',state:DocumentState,initial:Entry['initial'],batches:Batch[],status:string,activity:number,samples:Entry['samples'],request?:Entry['request']}|
  {type:'batch',batch:Batch,state:DocumentState}|{type:'sample',frame:string,sample:number}|{type:'status',state:DocumentState,status:string,activity:number}|
  {type:'export',url:string}|{type:'request',request:Entry['request']}|{type:'trashed'}} Update */
/** @typedef {Awaited<ReturnType<typeof import('./store.js').openStore>>} Store */
/** @typedef {Awaited<ReturnType<typeof import('./browser.js').startBrowser>>} Browser */


/** @param {string} output */
async function refreshExportLicenses(output) {
  const listings = await readdir(output, { withFileTypes: true });
  const pages = await Promise.all(listings.filter(file => file.isFile() && file.name.endsWith('.html'))
    .map(file => readFile(join(output, file.name), 'utf8')));
  const familyKeys = new Set(), iconKeys = new Set(), fontFiles = new Set();
  for (const page of pages) {
    for (const [, key, filename] of page.matchAll(/\.\/fonts\/([\w-]+)\/([\w.-]+\.woff2)/g)) {
      familyKeys.add(key);
      fontFiles.add(key + '/' + filename);
    }
    for (const [, key] of page.matchAll(/ data-font="([\w-]+)"/g)) familyKeys.add(key);
    for (const [, set] of page.matchAll(/ data-icon-set="([\w-]+)"/g)) iconKeys.add(set);
  }
  if (listings.some(entry => entry.name === 'fonts' && entry.isDirectory())) {
    const dir = join(output, 'fonts');
    for (const key of await readdir(dir, { withFileTypes: true })) {
      if (!key.isDirectory() || !/^[\w-]+$/.test(key.name)) continue;
      const files = await readdir(join(dir, key.name), { withFileTypes: true });
      const used = files.some(file => file.isFile() && fontFiles.has(key.name + '/' + file.name));
      for (const file of files) {
        if (file.isFile() && ((file.name.endsWith('.woff2') && !fontFiles.has(key.name + '/' + file.name)) ||
          (!used && file.name === 'LICENSE.txt'))) await unlink(join(dir, key.name, file.name));
      }
    }
  }
  const lines = [
    ...fontList.filter(font => familyKeys.has(fontKey(font.family))).map(font => [font.family, font.license, font.licenseSource].join(' | ')),
    ...assetSets.filter(set => iconKeys.has(set.id)).map(set => [set.name, set.license, set.source].join(' | '))
  ];
  await replaceFile(output, 'LICENSES.txt', lines.length ? lines.join('\n') + '\n' : '');
}

/** @param {string} value */
function htmlText(value) {
  return value.replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] ?? char);
}

/** @param {string} title @param {string} fonts @param {string} body @param {boolean} [play] */
function htmlPage(title, fonts, body, play) {
  return '<!doctype html>\n<html lang="ko"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><title>' + title + '</title>\n' + fonts +
    '<style>html,body{margin:0}' + (play ? 'html{scrollbar-width:thin}' : '') + '</style></head><body>\n' + body + '\n</body></html>\n';
}

/** @param {Entry['scene']} scene @param {import('../core/scene.js').SceneNode[]} nodes */
function frameFonts(scene, nodes) {
  /** @type {Map<string,Array<{weight?:number,text?:string,editable?:boolean}>>} */
  const used = new Map();
  for (const node of nodes) {
    const field = isField(node);
    if (!field && (node.type !== 'text' || !node.text)) continue;
    const source = field ? fieldText(scene, node) ?? node : node;
    const family = source.font ?? 'Pretendard';
    const list = used.get(family) ?? [];
    list.push(field ? { weight: source.weight, text: node.value, editable: true } : node);
    used.set(family, list);
  }
  return used;
}

/** @typedef {Parameters<typeof frameDimensions>[0] & {grid?:import('../core/scene.js').Grid}} FrameInput */

/** @param {FrameInput} input @param {number} unit */
function dimensions(input, unit) {
  const [width, height] = frameDimensions(input);
  const w = Math.round(width);
  const h = input.height === undefined ? height : snap(height, unit);
  if (w <= 0 || h <= 0) throw new Error('프레임 너비와 높이에 양수가 필요합니다.');
  const grid = input.grid ?? defaultGrid;
  if (input.grid) gridBox(w, grid, 1, 1);
  const adjusted = [
    ...(w === width ? [] : [{ field: 'w', from: width, to: w }]),
    ...(input.height === undefined || h === input.height ? [] : [{ field: 'h', from: input.height, to: h }])
  ];
  return { w, h, grid: !input.grid && w <= 2 * grid.margin + (grid.columns - 1) * grid.gutter ?
    { columns: 12, gutter: 0, margin: 0 } : grid, adjusted };
}

/** @param {number} unit @param {number[]} widths */
function fittingUnit(unit, widths) {
  if (widths.every(width => width % unit === 0)) return unit;
  return [4, 2, 1].find(value => value < unit && widths.every(width => width % value === 0)) ?? unit;
}

/** @param {Entry} entry @param {string} frame */
function samplePath(entry, frame) {
  if (!entry.samples[frame]) throw new Error('등록된 시안이 없습니다.');
  return join(entry.dir, sampleName(entry.scene.document.root, frame));
}

/** @param {Entry} entry @returns {Update} */
export function viewerState(entry) {
  return { type: 'state', state: entry.session.state, initial: entry.initial, batches: entry.batches, status: entry.status,
    samples: entry.samples, activity: entry.activity, request: entry.request };
}

/** @param {Store} store @param {Browser} browser @param {(doc:string,message:Update)=>void} broadcast
 * @param {ReturnType<typeof import('./kits.js').readKits>} kits
 * @param {ReturnType<typeof import('./effects.js').readEffects>} effects @param {string} origin @param {number} liveTimeout */
export function makeService(store, browser, broadcast, kits, effects, origin, liveTimeout) {
  const library = makeLibrary(browser);
  /** @type {Promise<unknown>} */
  let tail = Promise.resolve();
  /** @template T @param {()=>Promise<T>} fn */
  function serial(fn) {
    const result = tail.then(fn);
    tail = result.catch(() => {});
    return result;
  }

  /** @type {Map<Entry,NodeJS.Timeout>} */
  const deadlines = new Map();
  let stopped = false;

  /** @param {Entry} entry */
  function broadcastStatus(entry) {
    broadcast(entry.scene.document.id, { type: 'status', state: entry.session.state, status: entry.status, activity: entry.activity });
  }

  /** @param {Entry} entry @param {number} [minimumDelay] */
  function scheduleTimeout(entry, minimumDelay = 1) {
    clearTimeout(deadlines.get(entry));
    deadlines.delete(entry);
    if (stopped || entry.session.state !== 'live') return;
    const remaining = (entry.session.lastCalledAt ?? 0) + liveTimeout - Date.now();
    const timer = setTimeout(() => {
      void serial(async () => {
        if (deadlines.get(entry) !== timer) return;
        await expireSession(entry);
        scheduleTimeout(entry);
      }).catch(error => {
        console.error(error);
        if (deadlines.get(entry) === timer) scheduleTimeout(entry, 1000);
      });
    }, Math.min(2_147_483_647, Math.max(minimumDelay, remaining)));
    timer.unref();
    deadlines.set(entry, timer);
  }

  /** @param {Entry} entry */
  async function expireSession(entry) {
    const { session } = entry;
    const now = Date.now();
    if (session.state !== 'live' || now - (session.lastCalledAt ?? 0) < liveTimeout) return;
    await saveSession(entry, { ...session, state: 'done', endedAt: now, endReason: 'timeout' });
    entry.status = '';
    broadcastStatus(entry);
  }

  /** @param {Entry} entry @param {Batch} batch @param {Entry['scene']} scene */
  async function appendBatch(entry, batch, scene) {
    await store.append(entry, batch, scene);
    scheduleTimeout(entry);
    broadcast(entry.scene.document.id, { type: 'batch', batch, state: entry.session.state });
  }

  /** @param {Entry} entry @param {string} [id] */
  async function frameInfo(entry, id) {
    const { scene } = entry;
    const frame = getFrame(scene, id).id;
    const base = assetBase(scene.document.id);
    const root = scene.nodes[frame];
    const size = root.sizing?.w === 'hug' || root.sizing?.h === 'hug' ?
      (await browser.draw(scene, base, null, frame))[frame].box : frameBox(scene, frame);
    return { scene, frame, base, size };
  }

  /** @param {string} id */
  function documentLinks(id) {
    const viewer = origin + '/d/' + id;
    return { viewer, live: viewer + '/live', play: viewer + '/play' };
  }

  /** @param {Entry} entry @param {import('../core/scene.js').LayoutEdit[]} edits @param {string} label
   * @param {import('../core/scene.js').Operation[]} [extra] */
  async function commitLayout(entry, edits, label, extra = []) {
    const initial = entry.scene;
    if (!edits.length && !extra.length) return null;
    /** @type {import('../core/scene.js').Operation[]} */
    const ops = edits.length ? [{ op: 'layout', edits }, ...extra] : extra;
    const measurement = await browser.measureOps(initial, ops.map(op => ({ op })), assetBase(initial.document.id));
    if (!measurement.committed) throw new Error(measurement.invalid.reason);
    const batch = { id: randomUUID(), label, time: Date.now(), ops: measurement.committed.map(result => result.op) };
    await appendBatch(entry, batch, batch.ops.reduce(applyOperation, initial));
    return { batch: batch.id, geometry: measurement.measured };
  }

  return {
    serial,
    /** @param {Entry} entry @param {Batch} batch */
    appendStoredBatch(entry, batch) {
      return serial(async () => {
        const scene = await foldStoredBatch(entry, batch, browser);
        await appendBatch(entry, batch, scene);
      });
    },
    async restoreSessions() {
      for (const entry of store.entries.values()) await expireSession(entry);
      for (const entry of store.entries.values()) scheduleTimeout(entry);
    },
    stopTimers() {
      stopped = true;
      for (const timer of deadlines.values()) clearTimeout(timer);
      deadlines.clear();
    },
    /** @param {Entry} entry */
    async recordToolCall(entry) {
      if (entry.session.state !== 'live') return;
      await saveSession(entry, { ...entry.session, lastCalledAt: Date.now() });
      scheduleTimeout(entry);
    },
    listKits: () => [...kits.values()].map(({ id, name, description }) => ({ id, name, description })),
    /** @param {string} id */
    getKit: id => getKit(kits, id),
    /** @param {string} kit @param {Parameters<typeof composeSamplePrompt>[1]} input */
    composeSamplePrompt: (kit, input) => composeSamplePrompt(getKit(kits, kit), input, effects),
    /** @param {Parameters<typeof listEffects>[1]} filters */
    listEffects: filters => listEffects(effects, filters),
    /** @param {string} id */
    getEffect: id => getEffect(effects, id),
    /** @param {FrameInput & {state?:DocumentState,kit?:string,unit?:number,tokens?:Partial<import('../core/scene.js').Tokens>}} input
     * @param {{id:string,speed?:number}} [demo] */
    async createDocument(input, demo) {
      const id = demo?.id ?? 'd-' + randomUUID().slice(0, 18);
      const kit = input.kit ? getKit(kits, input.kit) : undefined;
      const tokens = kit ? { colors: { ...kit.colors, ...input.tokens?.colors },
        numbers: { ...kit.numbers, ...input.tokens?.numbers }, fonts: input.tokens?.fonts ?? [...new Set(Object.values(kit.fonts))],
        unit: input.tokens?.unit ?? kit.numbers.unit } : { ...defaultTokens, ...input.tokens };
      tokens.unit = input.unit ?? tokens.unit;
      checkTokenNames(tokens);
      const originalUnit = tokens.unit;
      tokens.unit = fittingUnit(originalUnit, [Math.round(frameDimensions(input)[0])]);
      const { w, h, grid, adjusted } = dimensions({ ...input, grid: input.grid ?? (kit && kitGrid(kit, input)) }, tokens.unit);
      if (tokens.unit !== originalUnit) adjusted.unshift({ field: 'unit', from: originalUnit, to: tokens.unit });
      const document = { id, name: input.name, tokens, root: 'root', wordBreak: /** @type {const} */ ('keep-all'),
        ...(kit ? { kit: kit.id, kitGrid: kit.grid, fontRoles: kit.fonts, icons: kit.icons } : {}) };
      /** @type {import('../core/scene.js').SceneNode} */
      const frame = { id: document.root, name: input.name, type: 'frame', parent: null, x: 0, y: 0, w, h,
        opacity: 1, visible: true, fill: kit ? '$page' : '#ffffff', clip: true, layout: 'free', grid };
      const state = input.state ?? 'live';
      const entry = await store.create({ document, frame, time: Date.now(), speed: demo?.speed }, state);
      scheduleTimeout(entry);
      return { document, frame, state, ...documentLinks(id), ...(adjusted.length ? { adjusted } : {}) };
    },
    /** @param {Entry} entry @param {FrameInput & {x?:number,y?:number}} input */
    async createFrame(entry, input) {
      const { scene } = entry;
      const savedGrid = scene.document.kitGrid;
      const originalUnit = scene.document.tokens.unit;
      const width = Math.round(frameDimensions(input)[0]);
      const boards = roots(scene);
      const occupied = boards.some(board => scene.children[board.id].length > 0);
      const unit = occupied || width % originalUnit === 0 ? originalUnit :
        fittingUnit(originalUnit, [width, ...boards.map(board => Number(board.w))]);
      const { w, h, grid, adjusted } = dimensions({ ...input,
        grid: input.grid ?? (savedGrid && kitGrid({ grid: savedGrid }, input)) }, unit);
      const previous = boards[boards.length - 1];
      const prior = input.x === undefined ? await frameInfo(entry, previous.id) : null;
      if (unit !== originalUnit) adjusted.unshift({ field: 'unit', from: originalUnit, to: unit });
      const x = input.x === undefined ? previous.x + (prior?.size.w ?? 0) + 80 : snap(input.x, unit);
      const y = input.y === undefined ? previous.y : snap(input.y, unit);
      if (input.x !== undefined && input.x !== x) adjusted.push({ field: 'x', from: input.x, to: x });
      if (input.y !== undefined && input.y !== y) adjusted.push({ field: 'y', from: input.y, to: y });
      /** @type {import('../core/scene.js').SceneNode} */
      const frame = { id: 'f-' + randomUUID().slice(0, 18), type: 'frame', name: input.name, parent: null,
        x, y, w, h, grid,
        opacity: 1, visible: true, clip: true, fill: savedGrid ? '$page' : '#ffffff', layout: 'free' };
      /** @type {Batch} */
      const batch = { id: randomUUID(), time: Date.now(), ops: [{ op: 'create', node: frame },
        ...(unit !== originalUnit ? [{ op: /** @type {const} */ ('tokens'), set: { unit } }] : [])] };
      await appendBatch(entry, batch, batch.ops.reduce(applyOperation, scene));
      return { frame, ...(adjusted.length ? { adjusted } : {}), ...(width % unit ? {
        warnings: [{ type: 'unit_mismatch', field: 'unit', unit, width, suggested: fittingUnit(unit, [width]) }]
      } : {}) };
    },
    async listDocuments() {
      const rows = [];
      for (const entry of store.entries.values()) {
        rows.push({ ...await library.describe(entry), ...documentLinks(entry.scene.document.id) });
      }
      return rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    },
    listTrash() {
      return [...store.trash.items.values()].map(({ status, activity, ...item }) => ({
        ...item, thumbnail: item.thumbnail.replace('/api/thumbnail/', '/api/trash/thumbnail/')
      })).sort((a, b) => b.trashedAt.localeCompare(a.trashedAt));
    },
    /** @param {string[]} ids */
    async trashDocuments(ids) {
      const entries = ids.map(id => {
        const entry = store.entries.get(id);
        if (!entry) throw new TrashError(store.trash.items.has(id) ? 409 : 404,
          store.trash.items.has(id) ? trashedError : '문서를 찾을 수 없습니다. ' + id);
        if (entry.session.state === 'live') throw new TrashError(409, '라이브 중에는 옮길 수 없습니다.');
        return entry;
      });
      const documents = [];
      for (const entry of entries) {
        const summary = await library.describe(entry);
        await library.prepareTrashPreview(entry, summary.frames);
        documents.push({ entry, summary });
      }
      await store.moveToTrash(documents);
      for (const id of ids) broadcast(id, { type: 'trashed' });
    },
    /** @param {string} id @param {string|null} frame @param {string|null} version */
    async thumbnail(id, frame, version) {
      const entry = store.entries.get(id);
      return entry ? library.thumbnail(entry, frame, version) : null;
    },
    /** @param {string} id @param {string|null} frame @param {string|null} version */
    async trashThumbnail(id, frame, version) {
      const item = store.trash.items.get(id);
      if (!item || !version || !/^[a-f0-9]{24}$/.test(version) || !item.thumbnail.endsWith('?v=' + version) ||
          !frame || !documentId.test(frame) || !item.frames.some(board => board.id === frame)) return null;
      await store.trash.ensureRoot();
      return library.thumbnailPath(await store.trash.folder(id), version, frame);
    },
    /** @param {Entry} entry @param {string} path @param {string} [id] @param {Box} [region] */
    async setSample(entry, path, id, region) {
      const { frame, size, scene } = await frameInfo(entry, id);
      const { data, width, height, ...feedback } = await normalizeSample(path, size, region);
      await replaceFile(entry.dir, sampleName(scene.document.root, frame), data);
      entry.stamp = entry.samples[frame] = Date.now();
      broadcast(scene.document.id, { type: 'sample', frame, sample: entry.samples[frame] });
      return { path: samplePath(entry, frame), width, height, scale: { x: width / size.w, y: width / size.w }, ...feedback };
    },
    /** @param {Entry} entry @param {Array<{x:number,y:number}>} points @param {Box[]} regions @param {string} [id] */
    async sampleColors(entry, points, regions, id) {
      const { frame, size } = await frameInfo(entry, id);
      return sampleColors(await readSample(samplePath(entry, frame), size), points, regions);
    },
    /** @param {Entry} entry @param {Box} region @param {string|undefined} background @param {number} tolerance @param {string} [id] */
    async sampleBounds(entry, region, background, tolerance, id) {
      const { frame, size } = await frameInfo(entry, id);
      return sampleBounds(await readSample(samplePath(entry, frame), size), region, background, tolerance);
    },
    /** @param {Entry} entry @param {Box} region @param {string} [id] */
    async sampleTable(entry, region, id) {
      const { frame, size } = await frameInfo(entry, id);
      return sampleTable(await readSample(samplePath(entry, frame), size), region);
    },
    /** @param {Entry} entry @param {Box} region @param {number} minSize @param {string} [id] */
    async sampleShapes(entry, region, minSize, id) {
      const { frame, size } = await frameInfo(entry, id);
      return { shapes: await sampleShapes(await readSample(samplePath(entry, frame), size), region, minSize) };
    },
    /** @param {Entry} entry @param {Parameters<Browser['fitText']>[0] & {region?:Box}} input @param {string} [id] */
    async fitText(entry, input, id) {
      const frame = getFrame(entry.scene, id).id;
      requireFont(input.font);
      if (!input.region) return browser.fitText(input);
      const weights = input.weights ?? fontWeights(input.font);
      const { size } = await frameInfo(entry, frame);
      const measured = inkSample(await readSample(samplePath(entry, frame), size), input.region);
      return browser.fitText({ ...input, ...measured, weights });
    },
    /** @param {Entry} entry @param {unknown[]} ops @param {string|undefined} label */
    async applyOps(entry, ops, label) {
      const { batch, updated, output } = await applyOps(browser, entry, ops, label);
      await appendBatch(entry, batch, updated);
      return { ...output, state: entry.session.state };
    },
    /** @param {Entry} entry @param {import('./arrange.js').Arrangement} command */
    async arrange(entry, command) {
      const { scene } = entry;
      const before = await browser.draw(scene, assetBase(scene.document.id));
      const edits = arrange(scene, before, command);
      const committed = await commitLayout(entry, edits, command.kind);
      return { batch: committed?.batch ?? null, results: command.ids.map(id => {
        const current = committed?.geometry[id] ?? before[id], old = before[id];
        const { box, bounds, ink } = current;
        return { id, box, bounds, ...(ink && { ink }), dx: bounds.x - old.bounds.x, dy: bounds.y - old.bounds.y,
          dw: box.w - old.box.w, dh: box.h - old.box.h };
      }) };
    },
    /** @param {Entry} entry @param {{frame?:string,fix?:boolean,rules?:import('../core/scene.js').LayoutRule[]}} input */
    async checkLayout(entry, { frame: id, fix, rules = [...layoutRules] }) {
      let { scene, frame, base } = await frameInfo(entry, id);
      let geometry = await browser.draw(scene, base, null, frame);
      const colors = rules.includes('off_token') ? await browser.resolveColors(authoredColors(scene)) : {};
      const initial = inspectLayout(scene, frame, geometry, colors, rules);
      if (rules.includes('low_contrast')) initial.push(...await inspectContrast(browser, scene, frame, geometry));
      /** @type {import('../core/scene.js').LayoutEdit[]} */
      const pending = [];
      // Establish dimensions and grid lines before aligning, spacing and centering content.
      const order = /** @type {const} */ (['size_mismatch', 'off_grid', 'near_edge', 'uneven_gap', 'unequal_padding', 'off_token']);
      if (fix && initial.some(finding => finding.edits.length)) for (let pass = 0; pass < order.length; pass++) {
        const previous = pending.length;
        for (const rule of order) {
          if (!rules.includes(rule)) continue;
          const issues = inspectLayout(scene, frame, geometry, colors, [rule]);
          const edits = compatibleEdits(scene, issues);
          if (!edits.length) continue;
          const oldWarnings = new Set(collectWarnings(scene, geometry).map(value => [value.type, value.id, value.other].join('/')));
          const options = [edits, ...issues.filter(issue => issue.edits.length && issue.edits.length < edits.length).map(issue => issue.edits)];
          for (const option of options) {
            const next = applyOperation(scene, { op: 'layout', edits: option });
            const measured = await browser.draw(next, base, null, frame);
            if (shrinksPastContent(next, geometry, measured) ||
                collectWarnings(next, measured).some(value => !oldWarnings.has([value.type, value.id, value.other].join('/'))) ||
                inspectLayout(next, frame, measured, colors, [rule]).length >= issues.length) continue;
            scene = next;
            geometry = measured;
            pending.push(...option);
            break;
          }
        }
        if (pending.length === previous) break;
      }
      /** @type {import('../core/scene.js').Operation[]} */
      const wraps = [];
      if (fix && rules.includes('unstacked')) {
        let candidates = inspectLayout(scene, frame, geometry, colors, ['unstacked']);
        if (candidates.length) {
          const box = geometry[frame].box;
          await browser.draw(scene, base, null, frame);
          const before = await browser.capture(box, 1);
          while (candidates.length) {
            const previous = wraps.length;
            for (const { nodes, direction } of candidates) {
              if (nodes.some(id => scene.nodes[scene.nodes[id].parent ?? frame].layout === 'stack')) continue;
              const result = await wrapInStack(browser, scene, { ids: nodes, direction });
              if (!result.op || !result.next) continue;
              const measured = await browser.draw(result.next, base, null, frame);
              if (shrinksPastContent(result.next, geometry, measured)) continue;
              const after = await browser.capture(box, 1);
              if (!before.equals(after)) continue;
              wraps.push(result.op);
              scene = result.next;
              geometry = measured;
            }
            if (wraps.length === previous) break;
            candidates = inspectLayout(scene, frame, geometry, colors, ['unstacked']);
          }
        }
      }
      const committed = await commitLayout(entry, mergeEdits(entry.scene, pending), 'check_layout', wraps);
      let remaining = initial;
      if (committed) {
        const after = await browser.draw(entry.scene, base, null, frame);
        remaining = inspectLayout(entry.scene, frame, after, colors, rules);
        if (rules.includes('low_contrast')) remaining.push(...await inspectContrast(browser, entry.scene, frame, after));
      }
      /** @param {typeof initial[number]} finding */
      const signature = ({ rule, nodes, measured }) => JSON.stringify([rule, [...nodes].sort(),
        ...Object.entries(measured).filter(([key]) => ['axis', 'edge', 'field', 'size'].includes(key))]);
      const unresolved = new Set(remaining.map(signature));
      const findings = remaining.map(({ edits, direction, ...finding }) => finding);
      const fixed = initial.filter(finding => !['low_contrast','small_text'].includes(finding.rule) &&
        !unresolved.has(signature(finding))).map(({ edits, direction, ...finding }) => finding);
      const counts = Object.fromEntries(rules.map(rule => [rule, findings.filter(finding => finding.rule === rule).length]));
      return { findings, fixed, summary: { frame, findings: findings.length, fixed: fixed.length, counts }, batch: committed?.batch ?? null };
    },
    /** @param {Entry} entry @param {string} node @param {string} name @param {Array<{name:string,node:string,field:string}>} fields */
    async defineComponent(entry, node, name, fields) {
      const scene = entry.scene;
      const source = getNode(scene, node);
      const ids = [node, ...descendants(scene, node)];
      for (let parent = source.parent ?? ''; parent; parent = scene.nodes[parent].parent ?? '') {
        if (scene.nodes[parent].instance) throw new Error('컴포넌트의 하위는 별도의 정의로 등록할 수 없습니다.');
      }
      if (Object.hasOwn(scene.components ?? {}, name) || ids.some(id => scene.nodes[id].instance)) {
        throw new Error('이미 등록된 컴포넌트 또는 인스턴스입니다.');
      }
      const keys = new Set();
      const props = fields.map(field => {
        const target = scene.nodes[field.node];
        if (!ids.includes(field.node) || keys.has(field.name) ||
          !Object.hasOwn(nodeProps[target.type].shape, field.field) ||
          ['anchor', 'col', 'span', 'grid', 'fromSample'].includes(field.field)) {
          throw new Error('컴포넌트 속성을 확인하세요. ' + field.name);
        }
        keys.add(field.name);
        return { ...field, field: /** @type {keyof import('../core/scene.js').Props} */ (field.field) };
      });
      /** @type {Batch} */
      const batch = { id: randomUUID(), time: Date.now(), ops: [{ op: 'define', id: node, name, props }] };
      await appendBatch(entry, batch, applyOperation(scene, batch.ops[0]));
      return { component: name, node, props };
    },
    /** @param {Entry} entry @param {string} node */
    async detachInstance(entry, node) {
      const { scene } = entry;
      if (getNode(scene, node).instance?.root !== node) throw new Error('인스턴스 루트를 지정하세요.');
      /** @type {Batch} */
      const batch = { id: randomUUID(), time: Date.now(), ops: [{ op: 'detach', id: node }] };
      await appendBatch(entry, batch, applyOperation(scene, batch.ops[0]));
      return { node };
    },
    /** @param {string} text @param {Parameters<Browser['previewFonts']>[1]} fonts @param {number} size
     * @param {Parameters<Browser['previewFonts']>[3]} [options] @param {Entry} [entry] */
    async previewFonts(text, fonts, size, options, entry) {
      for (const { font } of fonts) requireFont(font);
      const sample = options?.width === undefined ? text.replace(/[\r\n\t]/g, ' ') : text;
      const wordBreak = entry ? entry.scene.document.wordBreak ?? 'normal' : 'keep-all';
      const layout = await browser.previewFonts(sample, fonts, size, { ...options, wordBreak });
      const png = await browser.capture({ x: 0, y: 0, w: layout.width, h: layout.height }, 1);
      const dir = entry ? join(entry.dir, 'previews') : join(store.directory, '_previews');
      const filename = 'fonts-' + randomUUID() + '.png';
      await mkdir(dir, { recursive: true });
      await replaceFile(dir, filename, png);
      return { ...layout, png, path: join(dir, filename) };
    },
    /** @param {Array<{set:string,name:string}>} items @param {number} size @param {string} color */
    async previewIcons(items, size, color) {
      /** @type {import('../core/scene.js').SceneNode[]} */
      const icons = items.map(({ set, name }, i) => ({ id: 'preview-' + i, parent: null,
        type: 'icon', x: 0, y: 0, w: size, h: size, opacity: 1, visible: true, name, set, color, icon: getIcon(set, name) }));
      const layout = await browser.previewIcons(icons, size);
      const png = await browser.capture({ x: 0, y: 0, w: layout.width, h: layout.height }, 1);
      return { ...layout, png };
    },
    /** @param {Entry} entry @param {Parameters<typeof wrapInStack>[2]} input */
    async wrapInStack(entry, input) {
      const result = await wrapInStack(browser, entry.scene, input);
      if (result.op && result.next) {
        checkMotion(result.next);
        const batch = { id: randomUUID(), label: result.op.node.name, time: Date.now(), ops: [result.op] };
        await appendBatch(entry, batch, result.next);
      }
      return result.output;
    },
    /** @param {Entry} entry @param {string|undefined} node @param {number} depth @param {string} [frame] */
    async getTree(entry, node, depth, frame) {
      const { scene } = entry;
      if (frame) getFrame(scene, frame);
      if (node && !Object.hasOwn(scene.nodes, node)) throw new Error('노드를 찾을 수 없습니다. ' + node);
      if (node && frame && node !== frame && !descendants(scene, frame).includes(node)) {
        throw new Error('지정한 프레임의 하위 노드를 선택하세요.');
      }
      const geometry = await browser.draw(scene, assetBase(scene.document.id), null, frame);
      /** @type {string[]} */
      const lines = [];
      /** @param {string} id @param {number} level */
      function walk(id, level) {
        const item = scene.nodes[id];
        const { x, y, w, h } = item.parent ? geometry[id].box : { ...geometry[id].box, x: item.x, y: item.y };
        const fill = typeof item.fill === 'object' ? JSON.stringify(item.fill) : item.fill;
        const props = [
          ...(item.instance?.root === id ? ['instance of ' + item.instance.component] : []),
          ...(item.stroke || item.type === 'line' ? ['stroke=' + (item.stroke?.color ?? fill ?? '#171717') + ' ' + (item.stroke?.width ?? item.h)] : []),
          ...(fill && item.type !== 'line' ? ['fill=' + fill] : []),
          ...(item.type === 'frame' ? ['layout=' + item.layout] : []),
          ...(item.type === 'text' ? [item.font ?? 'Pretendard', String(item.size ?? 16), JSON.stringify(item.text ?? '')] : []),
          ...(item.type === 'icon' ? ['set=' + (item.set ?? 'lucide')] : []),
          ...(roleOf(item) ? ['role=' + roleOf(item)] : []),
          ...(item.link ? ['link=' + JSON.stringify(item.link)] : []),
          ...(item.motion ? ['움직임: ' + motionLabel(item.motion)] : []),
          ...(item.asset ? ['asset=' + item.asset] : []),
          ...(!item.visible ? ['hidden'] : [])
        ];
        lines.push('  '.repeat(level) + [id, item.type, JSON.stringify(item.name), '(' + x + ', ' + y + ', ' + w + ' × ' + h + ')', ...props].join(' '));
        if (level < depth) for (const child of scene.children[id]) walk(child, level + 1);
      }
      for (const id of node || frame ? [node ?? /** @type {string} */ (frame)] : roots(scene).map(root => root.id)) walk(id, 0);
      return lines.join('\n');
    },
    /** @param {Entry} entry @param {Box|undefined} region @param {number} scale @param {number|undefined} overlaySample @param {string} [id] */
    async screenshot(entry, region, scale, overlaySample, id) {
      const { scene, frame, base, size: root } = await frameInfo(entry, id);
      const box = region ?? root;
      if (!contains(root, box, 0)) throw new Error('스크린샷 영역이 루트 프레임 밖에 있습니다.');
      if (box.w * scale * box.h * scale > 80_000_000) throw new Error('스크린샷이 8천만 픽셀을 넘습니다.');
      const overlay = overlaySample === undefined ? null : {
        url: '/files/' + scene.document.id + '/' + sampleName(scene.document.root, frame) + '?v=' + entry.samples[frame], opacity: overlaySample
      };
      if (overlay) samplePath(entry, frame);
      await browser.draw(scene, base, overlay, frame);
      const png = await browser.capture(box, scale);
      const path = 'shot-' + randomUUID().slice(0, 18) + '.png';
      await replaceFile(entry.dir, path, png);
      await replaceFile(entry.dir, 'latest.png', png);
      return { png, path: join(entry.dir, path), region: box, scale };
    },
    /** @param {Entry} entry @param {string} [id] @param {number} [tolerance] @param {Box} [region] */
    async compare(entry, id, tolerance, region) {
      const { scene, frame, base, size } = await frameInfo(entry, id);
      if (region && !contains(size, region, 0)) throw new Error('비교 영역이 루트 프레임 밖에 있습니다.');
      const sample = samplePath(entry, frame);
      const geometry = await browser.draw(scene, base, null, frame);
      const png = await browser.capture(geometry[frame].box, 1);
      const { diff, actual, expected, width, height, ...result } = await compareImages(png, sample, tolerance, region);
      const leaves = descendants(scene, frame).filter(id => !scene.children[id].length)
        .map(id => ({ id, name: scene.nodes[id].name, type: scene.nodes[id].type, visible: geometry[id].visible,
          box: geometry[id].ink ?? geometry[id].bounds }));
      const comparison = await compareNodes(actual, expected, width, height, leaves);
      const filename = 'diff-' + randomUUID().slice(0, 18) + '.png';
      await replaceFile(entry.dir, filename, diff);
      return { ...result, ...comparison, diffPath: join(entry.dir, filename) };
    },
    /** @param {Entry} entry @param {string|undefined} text @param {DocumentState} [state] */
    async setStatus(entry, text, state) {
      if (text === undefined && state === undefined) throw new Error('text 또는 state가 필요합니다.');
      const now = Date.now();
      if (state !== undefined && (state !== entry.session.state || entry.session.endedAt === null && state === 'done')) {
        await saveSession(entry, state === 'live' ? liveSession(now) :
          { ...entry.session, state, endedAt: now, endReason: 'agent' });
        scheduleTimeout(entry);
      }
      // 끝났다고만 알리면 "지금 하는 일" 문구는 더는 사실이 아니므로 지운다.
      if (text !== undefined) entry.status = text;
      else if (state === 'done') entry.status = '';
      entry.activity = entry.stamp = now;
      broadcastStatus(entry);
      return { text: entry.status, state: entry.session.state };
    },
    /** @param {Entry} entry @param {string} text @param {string} [author] */
    async setRequest(entry, text, author) {
      const request = { text, ...(author ? { author } : {}) };
      await replaceFile(entry.dir, 'request.json', JSON.stringify(request));
      entry.request = request;
      broadcast(entry.scene.document.id, { type: 'request', request });
      return request;
    },
    /** @param {Entry} entry @param {number} count */
    async undo(entry, count) {
      const undone = await store.undo(entry, count);
      if (undone) broadcast(entry.scene.document.id, viewerState(entry));
      return { undone };
    },
    /** @param {Entry} entry @param {string[]} [frames] @param {'natural'|'scale'} [fit] */
    async exportPptx(entry, frames, fit = 'natural') {
      const scene = entry.scene;
      const selected = frames ? frames.map(id => getFrame(scene,id)) : roots(scene);
      const slides = [];
      for (const frame of selected) {
        await browser.draw(scene,assetBase(scene.document.id),null,frame.id);
        slides.push(await browser.slide(scene,frame.id));
      }
      return writePptx(slides,join(entry.dir,'export',pptxFilename(scene.document.name)),fit,origin);
    },
    /** @param {string|string[]} html @param {number} width @param {number} height @param {string} [out] */
    async exportHtmlPptx(html, width, height, out) {
      const files = Array.isArray(html) ? html : [html];
      const file = htmlPptxPath(files,out);
      const slides = [];
      for (const source of files) slides.push(await browser.htmlSlide(source,width,height));
      return writePptx(slides,file,'natural');
    },
    /** @param {Entry} entry @param {string} [id] */
    async exportHtml(entry, id) {
      const { scene } = entry;
      const output = join(entry.dir, 'export');
      const assets = join(output, 'assets');
      await mkdir(assets, { recursive: true });
      // Preserve the existing HTML byte format for titles, including literal quotes.
      const title = htmlText(scene.document.name).replaceAll('&quot;', '"');
      const files = [];
      const frames = new Set(id === undefined ? roots(scene).map(node => node.id) : [getFrame(scene, id).id]);
      const base = assetBase(scene.document.id);
      for (const frame of frames) {
        const nodes = descendants(scene, frame).map(id => scene.nodes[id]);
        for (const node of nodes) if (node.link?.frame) frames.add(node.link.frame);
        const names = new Set(nodes.flatMap(node => node.asset ?? []));
        const [fonts, body] = await Promise.all([
          exportFonts(output, frameFonts(scene, nodes)), browser.exportMarkup(scene, frame, base),
          ...Array.from(names, name => copyFile(join(entry.dir, 'assets', name), join(assets, name)))
        ]);
        const filename = frame === scene.document.root ? 'index.html' : frame + '.html';
        await replaceFile(output, filename, htmlPage(title, fonts, body));
        files.push({ frame, name: filename, path: join(output, filename) });
      }
      await refreshExportLicenses(output);
      const url = '/files/' + scene.document.id + '/export/' + files[0].name;
      broadcast(scene.document.id, { type: 'export', url });
      return { path: files[0].path, url, files };
    },
    /** @param {Entry} entry @param {string} [id] @param {boolean} [content] @param {boolean} [motionOff] */
    async playPage(entry, id, content, motionOff) {
      const { scene, frame, base, size } = await frameInfo(entry, id);
      const work = '/d/' + scene.document.id;
      const play = work + '/play' + (motionOff ? '?motion=0' : '');
      const name = htmlText(scene.nodes[frame].name);
      if (content) {
        const nodes = descendants(scene, frame).map(id => scene.nodes[id]);
        const fonts = [...frameFonts(scene, nodes).keys()].map(family =>
          '<link rel="stylesheet" href="/fonts/' + fontKey(family) + '/faces.css">').join('\n');
        return htmlPage(name, fonts, await browser.exportMarkup(scene, frame, base, play), true);
      }
      return '<!doctype html>\n<html lang="ko"><head><meta charset="utf-8">' +
        '<meta name="viewport" content="width=device-width,initial-scale=1"><title>' + name + ' · 싱스탈트</title>' +
        '<link rel="stylesheet" href="/viewer/styles.css">' +
        '<link rel="stylesheet" href="/fonts/noto-serif-kr/faces.css?display=swap">' +
        '<link rel="stylesheet" href="/fonts/wanted-sans/faces.css?display=swap">' +
        '<link rel="stylesheet" href="/fonts/jetbrains-mono/faces.css?display=swap">' +
        '<script type="module" src="/viewer/play.js"></script></head><body class="sg-prototype">' +
        '<header class="sg-prototype-bar"><a class="sg-home" href="/" aria-label="문서 목록"><span class="sg-mark" aria-hidden="true"></span></a>' +
        '<h1>' + name + '</h1><a class="sg-play-action" href="' + work + '">작업 화면</a>' +
        '<a class="sg-play-action" href="' + play + '">처음 화면으로</a></header>' +
        '<main class="sg-prototype-stage"><iframe title="' + name + '" width="' + size.w + '" height="' + size.h +
        '" src="' + play + (motionOff ? '&amp;' : '?') + 'frame=' + frame + '&amp;view=frame"></iframe></main></body></html>';
    }
  };
}
