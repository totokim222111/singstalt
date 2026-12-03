import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { z } from 'zod';
import { descendants } from '../core/scene.js';
import { startServer } from '../server/index.js';
import { nodeProps, kind } from '../server/schema.js';
import { partProps } from '../server/parts.js';
import { call, callJson, connect, exactMismatch, frame, rectangles, syntheticSample } from './fixtures.js';

/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {Box & {kind:string,color:string}} Shape */
/** @typedef {{document:{id:string},frame:{id:string}}} Created */
/** @typedef {{results:Array<{id:string,box:Box,ink?:Box}>,adjusted:Array<{id:string,field:string,from:number,to:number}>,warnings:Array<{type:string}>}} Applied */
/** @typedef {{mismatch:number,strict:number,threshold:number,worst:Box[],unmatched:string[],nodes:Array<{id:string,dx:number,dy:number}>,diffPath:string}} Comparison */
/** @typedef {{properties?:Record<string,Field>,type?:string,const?:unknown,description?:string}} Field */

const document = 'd-0a2c2c19-27a8-4802';
const fixture = resolve('test/fixtures/first-run');
const consoleSample = resolve('test/fixtures/console/sample.png');
const mobile = { x: 0, y: 0, w: 390, h: 844 };
const evidence = process.env.SINGSTALT_WRITE_EVIDENCE === '1';

/** @param {Box} a @param {Box} b */
function edgeError(a, b) {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.x + a.w - b.x - b.w), Math.abs(a.y + a.h - b.y - b.h));
}

/** @param {string} tree @param {string} id @returns {Box} */
function treeBox(tree, id) {
  const line = tree.split('\n').find(line => line.trimStart().startsWith(id + ' '));
  const match = line?.match(/\((-?[\d.]+), (-?[\d.]+), ([\d.]+) × ([\d.]+)\)/);
  assert(match, line ?? id);
  const [x, y, w, h] = match.slice(1).map(Number);
  return { x, y, w, h };
}

/** @param {string} filename @param {Box} frame @param {Shape[]} shapes */
async function overlay(filename, frame, shapes) {
  const { width, height } = await sharp(filename).metadata();
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '" viewBox="0 0 ' + frame.w + ' ' + frame.h + '">' +
    shapes.map(({ x, y, w, h, kind }) => '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h +
      '" fill="none" stroke="' + (kind === 'rect' ? '#c62d83' : '#0085b6') + '" stroke-width="1.25"/>').join('') + '</svg>';
  return sharp(filename).flatten({ background: '#ffffff' }).composite([{ input: Buffer.from(svg) }]).png().toBuffer();
}

test('Singstalt first-run fixes against the registered designs', { timeout: 90000 }, async t => {
  await mkdir('evidence', { recursive: true });
  const temp = await mkdtemp(resolve('evidence/e2e-first-run-'));
  const dataDir = join(temp, 'documents');
  const saved = join(dataDir, document);
  const regions = /** @type {Array<Box & {frame:string}>} */ (JSON.parse(await readFile(join(fixture, 'regions.json'), 'utf8')));
  const frames = regions.map(region => region.frame);
  await cp(fixture, saved, { recursive: true, filter: path => !['sample-v1.png', 'regions.json'].includes(basename(path)) });
  const app = await startServer({ port: 0, dataDir });
  t.after(() => app.close());
  const client = await connect(app.origin);
  const chrome = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(async () => {
    await client.close();
    await chrome.close();
    await rm(temp, { recursive: true, force: true });
  });
  /** @param {string} name @param {string} [preset] */
  const create = async (name, preset = 'mobile') => (await /** @type {Promise<Created>} */ (
    callJson(client, 'create_document', { name, preset }))).document.id;
  /** @param {string} id @param {unknown[]} ops */
  const apply = (id, ops) => /** @type {Promise<Applied>} */ (callJson(client, 'apply_ops', { document: id, ops }));
  /** @param {string} id @param {string} [frame] */
  async function screenshot(id, frame) {
    const result = await call(client, 'screenshot', { document: id, frame });
    const image = result.content.find(item => item.type === 'image');
    assert(image?.type === 'image', JSON.stringify(result.content));
    return Buffer.from(image.data, 'base64');
  }
  /** @param {string} id @param {string} [frame] @param {number} [tolerance] */
  const compare = (id, frame, tolerance) => /** @type {Promise<Comparison>} */ (callJson(client, 'compare', { document: id, frame, tolerance }));
  const guide = await call(client, 'get_guide');
  assert(!guide.isError);

  const geometryDoc = await create('첫 시연 크기 회귀');
  await t.test('J1 · three thin rects paint 1, 2 and 3px and explicit zero sizes are invalid', async s => {
    const thicknesses = [1, 2, 3];
    const applied = await apply(geometryDoc, thicknesses.map((h, i) => ({ op: 'create', node: {
      type: 'rect', x: 12, y: 16 + 12 * i, w: 24, h, fill: '#000000'
    } })));
    assert.deepEqual(applied.results.map(result => result.box.h), thicknesses);
    const shot = await screenshot(geometryDoc);
    const { data, info } = await sharp(shot).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const thickness = applied.results.map(({ box }) => Array.from({ length: 8 }, (_, offset) =>
      data[((box.y + offset) * info.width + box.x + 5) * info.channels]).filter(byte => byte === 0).length);
    assert.deepEqual(thickness, thicknesses);
    for (const field of ['w', 'h']) assert((await call(client, 'apply_ops', {
      document: geometryDoc, ops: [{ op: 'create', node: { type: 'rect', w: 16, h: 16, [field]: 0 } }]
    })).isError);
    s.diagnostic('Measured and painted thicknesses ' + thickness.join(', ') + 'px');
  });

  const tab = { type: 'part', part: 'tab-bar', props: { items: [{ icon: 'house', label: '홈' }], active: 0 } };
  await t.test('J2 · exact parent widths and overflow correction', async s => {
    const result = await apply(geometryDoc, [
      { op: 'create', node: { type: 'rect', y: 160, w: 390, h: 10 } },
      { op: 'create', node: { ...tab, w: 390, y: 760 } },
      { op: 'create', node: { type: 'part', part: 'status-bar', w: 390 } },
      { op: 'create', node: { type: 'rect', x: 386, w: 10, h: 10 } }
    ]);
    assert.deepEqual(result.results.slice(0, 3).map(item => item.box.w), [390, 390, 390]);
    const last = result.results[3];
    assert.equal(last.box.x + last.box.w, 390);
    assert(result.adjusted.some(a => a.id === last.id && a.field === 'w' && a.from === 10 && a.to === last.box.w));
    assert(!result.warnings.some(warning => warning.type === 'off_frame'));
    s.diagnostic('Widths 390/390/390px, adjusted x=' + last.box.x + ' w=' + last.box.w);
  });

  await t.test('J3 · right and center ink anchors on create', async s => {
    const { results: [right, center] } = await apply(geometryDoc, ['right', 'center'].map((align, i) => ({ op: 'create', node: {
      type: 'text', text: '정렬 확인', x: 48, y: 224 + 48 * i, w: 200, font: 'Pretendard', align, anchor: 'ink', size: 27
    } })));
    assert(right.ink && center.ink);
    const errors = [Math.abs(right.ink.x + right.ink.w - 248), Math.abs(center.ink.x + center.ink.w / 2 - 148)];
    assert(errors.every(value => value <= 1));
    s.diagnostic('Right/center errors ' + errors.join('/') + 'px');
  });

  await t.test('J4 · tab-bar takes 80px and intrinsic parts report measured height', async s => {
    const result = await apply(geometryDoc, [{ op: 'create', node: { ...tab, w: 390, h: 80, y: 448 } },
      { op: 'create', node: { type: 'part', part: 'switch', props: { on: true }, y: 580, h: 80 } }]);
    assert.equal(result.results[0].box.h, 80);
    const intrinsic = result.results[1];
    assert(result.adjusted.some(item => item.id === intrinsic.id && item.field === 'h' && item.from === 80 && item.to === intrinsic.box.h));
    s.diagnostic('Tab bar 80px, switch 80→' + intrinsic.box.h + 'px');
  });

  await t.test('J5 · registered source frame sizes agree', async s => {
    const { regions: found } = await /** @type {Promise<{regions:Box[]}>} */ (callJson(client, 'detect_sample_frames', {
      path: join(fixture, 'sample-v1.png'), count: 3, aspect: mobile.w / mobile.h
    }));
    assert.equal(found.length, 3);
    assert(found.every((box, i) => !i || box.x > found[i - 1].x));
    for (const axis of /** @type {const} */ (['w', 'h'])) {
      const sizes = found.map(box => box[axis]);
      assert(Math.max(...sizes) - Math.min(...sizes) <= 1);
    }
    const error = Math.max(...found.map((box, i) => edgeError(box, regions[i])));
    assert(error <= 8);
    s.diagnostic(found[0].w + '×' + found[0].h + 'px × 3, max edge error ' + error + 'px');
  });

  await t.test('J6 · previews before document creation and Korean aliases', async s => {
    const result = await /** @type {Promise<{path:string,rows:Array<{font:string,weight:number}>}>} */ (callJson(client, 'preview_fonts', {
      text: '글꼴 미리보기', fonts: [{ font: 'Pretendard' }, { font: 'Wanted Sans', weight: 700 }]
    }));
    assert.deepEqual(result.rows.map(row => [row.font, row.weight]), [['Pretendard', 400], ['Wanted Sans', 700]]);
    assert.equal(result.path, join(dataDir, '_previews', basename(result.path)));
    assert.equal((await sharp(result.path).metadata()).format, 'png');
    const korean = await callJson(client, 'search_fonts', { script: 'korean' });
    for (const script of ['ko', 'kr', 'hangul']) assert.deepEqual(await callJson(client, 'search_fonts', { script }), korean);
    assert.deepEqual(await callJson(client, 'search_fonts', { script: 'en' }), await callJson(client, 'search_fonts', { script: 'latin' }));
    const unknown = await call(client, 'search_fonts', { script: 'unknown' });
    assert(unknown.isError);
    assert.match(String(unknown.structuredContent?.error), /ko, kr, hangul, korean, en, latin/);
    assert(Array.isArray(korean.fonts) && korean.fonts.length > 0);
    s.diagnostic(result.rows.length + ' named previews and ' + korean.fonts.length + ' Korean fonts');
  });

  await t.test('J7 · three standalone pages match each frame screenshot', async s => {
    const { files } = await /** @type {Promise<{files:Array<{name:string,frame:string,path:string}>}>} */ (callJson(client, 'export_html', { document }));
    assert.deepEqual(files.map(file => file.frame), frames);
    assert.deepEqual(files.map(file => file.name), ['index.html', ...frames.slice(1).map(id => id + '.html')]);
    const page = await chrome.newPage({ viewport: { width: mobile.w, height: mobile.h } });
    try {
      const differences = [];
      for (const file of files) {
        await page.goto(pathToFileURL(file.path).href);
        await page.evaluate(() => window.document.fonts.ready.then(() => true));
        differences.push(await exactMismatch(await page.screenshot(), await screenshot(document, file.frame)));
      }
      assert(differences.every(value => value <= 0.005), JSON.stringify(differences));
      s.diagnostic('Pixel differences ' + differences.map(value => value * 100 + '%').join(', '));
    } finally { await page.close(); }
  });

  const homeRaster = join(saved, 'sample.png'), bookingRaster = join(saved, 'sample-' + frames[1] + '.png');
  /** @param {string} id @param {Box} region @param {string} [frame] @param {number} [minSize] */
  const shapes = async (id, region, frame, minSize) => (await /** @type {Promise<{shapes:Shape[]}>} */ (
    callJson(client, 'sample_shapes', { document: id, region, frame, minSize }))).shapes;
  const start = performance.now();
  const home = await shapes(document, mobile, frames[0]);
  const shapeTime = performance.now() - start;
  const booking = await shapes(document, mobile, frames[1]);
  const settlement = await shapes(document, mobile, frames[2]);
  const consoleDoc = await create('운영 콘솔 계측', 'desktop-wide');
  await callJson(client, 'set_sample', { document: consoleDoc, path: consoleSample });
  const consoleShapes = await shapes(consoleDoc, frame);

  if (evidence) {
    await mkdir('evidence', { recursive: true });
    const boards = await Promise.all([overlay(homeRaster, mobile, home), overlay(bookingRaster, mobile, booking)]);
    const { width, height } = await sharp(boards[0]).metadata();
    await sharp({ create: { width: width * 2 + 16, height, channels: 3, background: '#e5e7e5' } })
      .composite(boards.map((input, index) => ({ input, left: index * (width + 16), top: 0 }))).png().toFile('evidence/shapes-first-run.png');
    await sharp(await overlay(consoleSample, frame, consoleShapes)).png().toFile('evidence/shapes-console.png');
  }

  await t.test('J8 · first-run card, buttons, tab rule and three booking blocks', async s => {
    const result = await call(client, 'get_tree', { document });
    const content = result.content[0];
    assert(content.type === 'text');
    const tabBox = treeBox(content.text, 'n-7d027913-54af-4e66');
    const wanted = [
      ...['n-af86519a-140b-4a6a', 'n-b2ab4dc5-0b52-4bf2'].map(id => ({ actual: home, box: treeBox(content.text, id), kind: 'rect' })),
      { actual: home, box: { ...tabBox, h: 1 }, kind: 'hline' },
      ...['n-c707a7f5-34cf-4fa7', 'n-7657987b-f531-465f', 'n-6cfb312d-b426-4d9a']
        .map(id => ({ actual: booking, box: treeBox(content.text, id), kind: 'rect' }))
    ];
    const errors = wanted.map(({ actual, box, kind }) => Math.min(...actual.filter(shape => shape.kind === kind).map(shape => edgeError(shape, box))));
    s.diagnostic('Edge errors ' + errors.join(', ') + 'px; home sample_shapes ' + shapeTime + 'ms');
    assert(errors.every(error => error <= 6), JSON.stringify(errors));
  });

  await t.test('J9 · actual console button, six bars, and four table rules', async s => {
    const page = await chrome.newPage({ viewport: { width: frame.w, height: frame.h } });
    try {
      await page.goto(pathToFileURL(resolve('test/fixtures/console/index.html')).href);
      const wanted = await page.evaluate(() => {
        const box = (/** @type {Element} */ node) => { const { x, y, width: w, height: h } = node.getBoundingClientRect(); return { x, y, w, h }; };
        const button = box(/** @type {Element} */ (window.document.querySelector('.btn')));
        const bars = [...window.document.querySelectorAll('.bar')].map(box).filter(item => item.h > 0);
        const lines = [...window.document.querySelectorAll('table tr')].map(node => { const b = box(node); return { ...b, y: b.y + b.h - 1, h: 1 }; });
        return { button, bars, lines };
      });
      assert.equal(wanted.bars.length, 6);
      const errors = [wanted.button, ...wanted.bars].map(box => Math.min(...consoleShapes.filter(shape => shape.kind === 'rect').map(shape => edgeError(box, shape))));
      const lines = wanted.lines.map(box => Math.min(...consoleShapes.filter(shape => shape.kind === 'hline').map(shape => edgeError(box, shape))));
      s.diagnostic('Button/bars edge errors ' + errors.join(', ') + 'px; table ' + lines.join(', ') + 'px');
      assert(errors.every(error => error <= 4), JSON.stringify(errors));
      assert(lines.filter(error => error <= 4).length >= 4, JSON.stringify(lines));
    } finally { await page.close(); }
  });

  await t.test('J10 · at most 40 detections and minimum size', async s => {
      const lists = [home, booking, settlement, consoleShapes];
      assert(lists.every(list => list.length <= 40));
      const short = lists.map(list => list.filter(shape => Math.min(shape.w, shape.h) < 6));
      assert(short.flat().every(shape => shape.kind !== 'rect' && Math.max(shape.w, shape.h) >= 6));
      s.diagnostic('Counts ' + lists.map(list => list.length).join('/') + '; under 6px ' + short.map(list => list.length).join('/') + ' (all lines)');
      await s.test('Literal minimum of 6px on both sides for every result',
        { todo: 'Conflicts with the measured thin rules required by J8, J9 and F10.' }, () => {
          assert(short.every(list => list.length === 0));
        });
  });

  /** @type {Comparison[]} */
  const comparisons = [];
  const compareStart = performance.now();
  comparisons.push(await compare(document, frames[0]));
  const compareTime = performance.now() - compareStart;
  for (const id of frames.slice(1)) comparisons.push(await compare(document, id));
  if (evidence) await copyFile(comparisons[0].diffPath, 'evidence/compare-first-run.png');

  await t.test('J11 · robust ratios at most half of strict and missing synthetic rect ranks first', async s => {
    s.diagnostic(comparisons.map(value => value.mismatch + '/' + value.strict).join(', ') + '; home compare ' + compareTime + 'ms');
    assert(comparisons.every(value => value.mismatch <= value.strict / 2));
    const strictTolerance = await compare(document, frames[0], 12);
    assert.equal(strictTolerance.strict, comparisons[0].strict);
    assert(strictTolerance.mismatch > comparisons[0].mismatch);
    const id = await create('누락 사각형', 'desktop-wide');
    const path = join(temp, 'synthetic.png');
    await syntheticSample(path);
    await callJson(client, 'set_sample', { document: id, path });
    await apply(id, rectangles.filter((_, i) => i !== 1).map(rect => ({ op: 'create', node: { type: 'rect', ...rect } })));
    const { worst: [cell] } = await compare(id);
    const missing = rectangles[1], x = missing.x + missing.w / 2, y = missing.y + missing.h / 2;
    assert(x >= cell.x && x < cell.x + cell.w && y >= cell.y && y < cell.y + cell.h, JSON.stringify(cell));
    s.diagnostic('Missing rectangle ranks 1; changing tolerance preserves strict');
  });

  await t.test('J12 · unmatched under 30% and actual text movement measured', async s => {
    const scene = app.store.get(document).scene;
    const count = frames.map(id => descendants(scene, id).filter(id => scene.children[id].length === 0).length);
    s.diagnostic(comparisons.map((value, i) => value.unmatched.length + '/' + count[i]).join(', '));
    // The home headline is in a stack. Move the freely positioned header text.
    const id = 'n-a477c4ac-dac0-4009';
    const x = scene.nodes[id].x;
    const update = await apply(document, [{ op: 'update', id, props: { x: x + 8 } }]);
    assert.equal(update.results[0].box.x, x + 8);
    const moved = await compare(document, frames[0]);
    const node = moved.nodes.find(node => node.id === id);
    s.diagnostic('Header text shift dx ' + node?.dx + 'px');
    assert(comparisons.every((value, i) => value.unmatched.length <= count[i] * 0.30));
    assert(node && Math.abs(node.dx + 8) <= 2, JSON.stringify(node));
  });

  await t.test('J13 · tools/list exposes described operation and node fields', async s => {
    const { tools } = await client.listTools();
    const schema = tools.find(tool => tool.name === 'apply_ops')?.inputSchema;
    assert(schema);
    /** @param {unknown} node @param {string} key @returns {boolean} */
    function hasField(node, key) {
      if (!node || typeof node !== 'object') return false;
      return Boolean((/** @type {Field} */ (node)).properties?.[key]?.description) || Object.values(node).some(child => hasField(child, key));
    }
    const fields = ['fromSample', 'anchor', 'sizing', 'constraints', 'part', 'component'];
    assert(fields.every(field => hasField(schema, field)));
    s.diagnostic(fields.length + ' described fields');
  });

  await t.test('J14 · guide coverage and schema mutation', async s => {
    const read = async () => {
      const result = await call(client, 'get_guide', { topic: 'nodes' });
      const content = result.content[0];
      assert(content.type === 'text' && !result.isError);
      const onDisk = (await readdir('server/guide')).filter(name => name.endsWith('.md')).map(name => name.slice(0, -3));
      assert.deepEqual(new Set(/** @type {string[]} */ (result.structuredContent?.topics)), new Set([...onDisk, 'nodes']));
      return content.text;
    };
    const text = await read();
    for (const type of kind.options) {
      const section = text.split('### ' + type + '\n')[1].split('\n### ')[0];
      for (const property of Object.keys(nodeProps[type].shape)) assert(section.includes('`' + property + '`'), type + '/' + property);
    }
    for (const name of ['create', 'update', 'delete', 'move', 'tokens', 'part', 'instance', ...Object.keys(partProps)]) assert(text.includes('### ' + name + '\n'));
    const original = nodeProps.rect;
    try {
      nodeProps.rect = original.extend({ simulatedField: z.string().optional().describe('가상 속성.') });
      assert((await read()).includes('`simulatedField`'));
    } finally { nodeProps.rect = original; }
    s.diagnostic(kind.options.length + ' node types, 2 composite types, ' + Object.keys(partProps).length + ' parts and one dynamic property');
  });

  const thumbDoc = await create('썸네일 재생');
  const thumbFrames = ['root'];
  for (const name of ['가운데', '오른쪽']) {
    const { frame } = await /** @type {Promise<{frame:{id:string}}>} */ (callJson(client, 'create_frame', { document: thumbDoc, name, preset: 'mobile' }));
    thumbFrames.push(frame.id);
  }
  const fills = ['#c13735', '#356f48', '#3358b6'];
  const thumbnailNodes = await apply(thumbDoc, thumbFrames.map((parent, i) => ({ op: 'create', node: {
    type: 'rect', parent, w: 390, h: 420, fill: fills[i]
  } })));

  await t.test('J15 · three portrait thumbnails load in 3s and refresh after edit', async s => {
    const page = await chrome.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const start = performance.now();
      await page.goto(app.origin);
      const images = page.locator('a[href="/d/' + thumbDoc + '"] img');
      const image = images.first();
      await page.waitForFunction(id => {
        const images = [...window.document.querySelectorAll('a[href="/d/' + id + '"] img')];
        return images.length === 3 && images.every(image => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0);
      }, thumbDoc, { timeout: 3000 });
      const time = performance.now() - start;
      assert(time <= 3000);
      const src = await image.getAttribute('src');
      assert(src);
      const bytes = Buffer.from(await (await fetch(app.origin + src)).arrayBuffer());
      for (const [i, fill] of fills.entries()) {
        const frameSrc = await images.nth(i).getAttribute('src');
        const png = Buffer.from(await (await fetch(app.origin + frameSrc)).arrayBuffer());
        const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
        const x = Math.floor(info.width / 2);
        const offset = (Math.floor(info.height * 0.25) * info.width + x) * 3;
        assert.equal('#' + data.subarray(offset, offset + 3).toString('hex'), fill);
      }
      await apply(thumbDoc, [{ op: 'update', id: thumbnailNodes.results[0].id, props: { fill: '#8e31bd' } }]);
      await page.waitForFunction(([id, src]) => {
        const image = window.document.querySelector('a[href="/d/' + id + '"] img');
        return image instanceof HTMLImageElement && image.getAttribute('src') !== src && image.complete && image.naturalWidth > 0;
      }, [thumbDoc, src], { timeout: 3000 });
      const updated = await image.getAttribute('src');
      const next = Buffer.from(await (await fetch(app.origin + updated)).arrayBuffer());
      assert((await exactMismatch(bytes, next)) > 0.05);
      s.diagnostic('Thumbnail loaded in ' + time + 'ms with 3 independent colors; changed after edit');
    } finally { await page.close(); }
  });

  await t.test('J16 · live boards and their labels clear controls at both viewport sizes', async s => {
    await callJson(client, 'set_status', { document: thumbDoc, state: 'done' });
    for (const [width, height] of [[800, 600], [1536, 1024]]) {
      const page = await chrome.newPage({ viewport: { width, height } });
      try {
        await page.goto(app.origin + '/d/' + thumbDoc + '/live');
        await page.locator('.sg-canvas').first().waitFor();
        await page.waitForFunction(() => [...window.document.querySelectorAll('.sg-canvas')].length === 3 &&
          [...window.document.querySelectorAll('.sg-canvas')].every(element => {
            const box = element.getBoundingClientRect();
            return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
          }));
        await page.mouse.move(5, 5);
        const clearance = await page.evaluate(() => {
          const boxes = [...window.document.querySelectorAll('.sg-board, .sg-board-label')].map(element => element.getBoundingClientRect());
          const controls = [...window.document.querySelectorAll('.sg-live-title, .sg-live-back, .sg-live-bar')].map(element => element.getBoundingClientRect());
          if (boxes.length !== 6 || controls.length !== 3 || controls.some(item => !item.height)) return -Infinity;
          return Math.min(...boxes.flatMap(a => controls.map(b => Math.max(a.left - b.right, b.left - a.right, a.top - b.bottom, b.top - a.bottom))));
        });
        assert(clearance >= 0, width + '×' + height + ' clearance ' + clearance);
        s.diagnostic(width + '×' + height + ' minimum clearance ' + clearance + 'px');
      } finally { await page.close(); }
    }
  });

  await t.test('J17 · follow returns to all three frames within three seconds of playback end', async s => {
    const page = await chrome.newPage({ viewport: { width: 800, height: 600 } });
    try {
      await page.goto(app.origin + '/d/' + thumbDoc + '/live');
      await page.locator('.sg-canvas').first().waitFor();
      const count = await page.locator('#count').textContent();
      await page.locator('.sg-replay').click();
      assert.notEqual(await page.locator('#count').textContent(), count);
      await page.waitForFunction(value => window.document.querySelector('#count')?.textContent === value &&
        !window.document.querySelector('.sg-cursor:not([hidden])'), count);
      await page.waitForTimeout(3000);
      const bounds = await Promise.all(thumbFrames.map(id => page.locator('.sg-canvas[data-frame="' + id + '"]').boundingBox()));
      assert(bounds.every(box => box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 800 && box.y + box.height <= 600));
      s.diagnostic('3/3 frames in bounds; horizontal span ' + bounds.map(box => box?.x).join(', ') + 'px');
    } finally { await page.close(); }
  });
});
