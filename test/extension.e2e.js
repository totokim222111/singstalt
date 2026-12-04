import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { startServer } from '../server/index.js';
import { call, callJson, connect, exactMismatch, makeRects, rectangles } from './fixtures.js';

/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {{document:{id:string},frame:Box & {id:string}}} Created */
/** @typedef {{results:Array<{id:string,box:Box}>,refs:Record<string,string>}} Applied */
/** @typedef {{kind:string,color:string,radius:number} & Box} Shape */
/** @typedef {import('playwright-core').Page} Page */
const phone = { x: 0, y: 0, w: 390, h: 844 };
const sceneNodes = '.sg-scene [data-node-id]:not([data-node-id="root"])';

/** @param {Page} page @param {string} name */
async function speed(page, name) {
  await page.locator('.sg-speed').click();
  await page.getByRole('menuitemradio', { name, exact: true }).click();
}

/** @param {Page} page @param {number} current @param {number} total */
function progress(page, current, total) {
  return page.waitForFunction(text => document.querySelector('#position')?.getAttribute('aria-valuetext') === text,
    current + ' / ' + total);
}

/** @param {Page} page @param {number} index */
async function seek(page, index) {
  await page.locator('#position').evaluate((slider, index) => {
    /** @type {HTMLInputElement} */ (slider).value = String(index);
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  }, index);
}

/** @param {number} actual @param {number} expected @param {number} [tolerance] */
function near(actual, expected, tolerance = 1) {
  assert(Math.abs(actual - expected) <= tolerance, actual + ' vs ' + expected + ' (±' + tolerance + ')');
}

test('Singstalt multi-frame, layout, measurements and live replay', { timeout: 170000 }, async t => {
  const data = resolve('evidence');
  await mkdir(data, { recursive: true });
  const temp = await mkdtemp(join(data, 'e2e-extension-'));
  const app = await startServer({ port: 0, dataDir: join(temp, 'documents') });
  const client = await connect(app.origin);
  const chrome = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(async () => {
    await client.close();
    await chrome.close();
    await app.close();
    await rm(temp, { recursive: true, force: true });
  });
  /** @param {string} name @param {Record<string,unknown>} [input] */
  const create = (name, input = { preset: 'mobile' }) => /** @type {Promise<Created>} */ (
    callJson(client, 'create_document', { name, ...input }));
  /** @param {string} document @param {unknown[]} ops */
  const apply = (document, ops) => /** @type {Promise<Applied>} */ (callJson(client, 'apply_ops', { document, ops }));
  /** @param {string} document @param {Record<string,unknown>} [args] */
  async function shot(document, args) {
    const result = await call(client, 'screenshot', { document, ...args });
    assert(!result.isError, JSON.stringify(result.structuredContent));
    const image = result.content.find(value => value.type === 'image');
    assert(image);
    return Buffer.from(image.data, 'base64');
  }
  /** @param {string} document @param {string} [suffix] */
  async function open(document, suffix = '') {
    const page = await chrome.newPage({ viewport: { width: 1536, height: 1024 } });
    await page.goto(app.origin + '/d/' + document + suffix);
    await page.locator('.sg-scene [data-node-id="root"]').waitFor();
    return page;
  }
  /** @param {string} document */
  async function getTree(document) {
    const result = await call(client, 'get_tree', { document });
    const text = result.content[0];
    assert(text.type === 'text' && !result.isError);
    return text.text;
  }

  const first = await create('모바일 첫째');
  const mobile = first.document.id;
  const frames = [first.frame];
  for (const name of ['모바일 둘째', '모바일 셋째']) {
    const result = /** @type {{frame:Created['frame']}} */ (await callJson(client, 'create_frame', { document: mobile, name, preset: 'mobile' }));
    frames.push(result.frame);
  }
  const combined = join(temp, 'combined.png');
  const colors = ['#ecab73', '#6b977c', '#346db2'];
  await sharp({ create: { width: 1170, height: 844, channels: 3, background: '#fff' } }).composite(
    await Promise.all(colors.map(async (color, i) => ({
      input: await sharp({ create: { width: 390, height: 844, channels: 3, background: color } }).png().toBuffer(), left: i * 390, top: 0
    })))
  ).png().toFile(combined);

  await t.test('F1 · three mobile boards and independent scaled screenshots', async s => {
    for (const [i, frame] of frames.entries()) {
      if (i > 0) assert.equal(frame.x - (frames[i - 1].x + frames[i - 1].w), 80);
      const scale = i === 1 ? 2 : 1;
      const meta = await sharp(await shot(mobile, { frame: frame.id, scale })).metadata();
      assert.deepEqual([meta.width, meta.height], [390 * scale, 844 * scale]);
    }
    const page = await open(mobile);
    try {
      const boards = await page.locator('.sg-canvas').evaluateAll(items => items.map(item => /** @type {HTMLElement} */ (item).style.left));
      assert.deepEqual(boards.map(Number.parseFloat).map((x, _, points) => x - points[0]), [0, 470, 940]);
      const labels = await page.locator('.sg-board-label').evaluateAll(labels => labels.map(label =>
        [label.querySelector('.sg-board-name')?.textContent, label.querySelector('.sg-board-meta')?.textContent]));
      assert.deepEqual(labels, ['시안', '캔버스'].flatMap(board =>
        ['모바일 첫째', '모바일 둘째', '모바일 셋째'].map(name => [board, name + ' · 390 × 844'])));
    } finally { await page.close(); }
    s.diagnostic('x = 0, 470, 940; gaps 80px; PNG 390×844, 780×1688, 390×844');
  });

  await t.test('F2 · distinct regions of the same raster and aspect validation', async s => {
    let error = 0;
    for (const [i, frame] of frames.entries()) {
      await callJson(client, 'set_sample', { document: mobile, frame: frame.id, path: combined, region: { ...phone, x: i * 390 } });
      const sampled = /** @type {{points:Array<{color:string}>}} */ (await callJson(client, 'sample_colors', {
        document: mobile, frame: frame.id, points: [{ x: 90, y: 100 }]
      }));
      for (const offset of [1, 3, 5]) error = Math.max(error, Math.abs(Number.parseInt(sampled.points[0].color.slice(offset, offset + 2), 16) -
        Number.parseInt(colors[i].slice(offset, offset + 2), 16)));
    }
    assert(error <= 2);
    const invalid = await call(client, 'set_sample', { document: mobile, path: combined, region: { ...phone, w: 410 } });
    assert(invalid.isError);
    assert.match(JSON.stringify(invalid.structuredContent), /1%/);
    s.diagnostic('max channel error ' + error + '; wrong aspect rejected');
  });

  const layout = (await create('레이아웃', { width: 640, height: 480, tokens: { unit: 1 } })).document.id;
  await t.test('F3 · flex share and intrinsic frame size', async s => {
    const { results } = await apply(layout, [
      { op: 'create', ref: 'row', node: { type: 'frame', layout: 'stack', w: 400, h: 60, gap: 8, padding: 12 } },
      { op: 'create', node: { type: 'rect', parent: '$row', w: 80, h: 20 } },
      { op: 'create', node: { type: 'rect', parent: '$row', w: 10, h: 20, sizing: { w: 'fill', h: 'fill' } } },
      { op: 'create', node: { type: 'rect', parent: '$row', w: 60, h: 20, sizing: { w: 'fill' } } },
      { op: 'create', ref: 'hug', node: { type: 'frame', y: 80, layout: 'stack', sizing: { w: 'hug', h: 'hug' }, gap: 12, padding: [8, 16] } },
      { op: 'create', node: { type: 'rect', parent: '$hug', w: 55, h: 20 } },
      { op: 'create', node: { type: 'rect', parent: '$hug', w: 75, h: 36 } },
      { op: 'update', id: '$hug', props: {} }
    ]);
    near(results[2].box.w, (400 - 24 - 16 - 80) / 2);
    near(results[3].box.w, results[2].box.w);
    near(results[2].box.h, 36);
    near(results[7].box.w, 55 + 75 + 12 + 32);
    near(results[7].box.h, 36 + 16);
    s.diagnostic('fill ' + results[2].box.w + '/' + results[3].box.w + 'px; hug ' + results[7].box.w + '×' + results[7].box.h);
  });

  await t.test('F4 · horizontal constraints preserve edge insets and center', async s => {
    const { refs } = await apply(layout, [
      { op: 'create', ref: 'free', node: { type: 'frame', x: 12, y: 165, w: 400, h: 220 } },
      { op: 'create', ref: 'right', node: { type: 'rect', parent: '$free', x: 320, y: 12, w: 60, h: 20, constraints: { h: 'right' } } },
      { op: 'create', ref: 'stretch', node: { type: 'rect', parent: '$free', x: 20, y: 42, w: 350, h: 25, constraints: { h: 'stretch' } } },
      { op: 'create', ref: 'center', node: { type: 'rect', parent: '$free', x: 180, y: 80, w: 40, h: 25, constraints: { h: 'center' } } }
    ]);
    const { results } = await apply(layout, [
      { op: 'update', id: refs.free, props: { w: 600 } },
      ...['right', 'stretch', 'center'].map(ref => ({ op: 'update', id: refs[ref], props: {} }))
    ]);
    const [outer, right, stretch, center] = results.map(result => result.box);
    near(outer.x + outer.w - right.x - right.w, 20);
    near(stretch.w, 550);
    near(center.x + center.w / 2, outer.x + outer.w / 2);
    const { path } = /** @type {{path:string}} */ (await callJson(client, 'export_html', { document: layout }));
    const html = await readFile(path, 'utf8');
    assert.match(html, /right: 20px/);
    assert.match(html, /right: 30px/);
    s.diagnostic('right inset 20px; stretch +200px; center error 0px');
  });

  await t.test('F5 · five live token references, batch rejection and export parity', async s => {
    const { document: { id } } = await create('변수', { width: 400, height: 240, tokens: { numbers: { rounding: 4 }, colors: { brand: '#884433' } } });
    await apply(id, Array.from({ length: 5 }, (_, i) => ({
      op: 'create', node: { type: 'rect', x: 12 + 72 * i, y: 36, w: 60, h: 64, fill: '$brand', radius: '$rounding' }
    })));
    await apply(id, [{ op: 'tokens', set: { colors: { brand: '#175789' }, numbers: { rounding: 8 } } }]);
    const before = await getTree(id);
    const invalid = await call(client, 'apply_ops', { document: id, ops: [
      { op: 'tokens', set: { colors: { brand: '#224466' } } },
      { op: 'create', node: { type: 'rect', fill: '$missing' } }
    ] });
    assert(invalid.isError);
    assert.equal(invalid.structuredContent?.index, 1);
    assert.equal(await getTree(id), before);
    const rendering = await shot(id);
    const { data, info } = await sharp(rendering).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    for (let i = 0; i < 5; i++) {
      const offset = (60 * info.width + 40 + 72 * i) * 3;
      assert.deepEqual([...data.subarray(offset, offset + 3)], [23, 87, 137]);
    }
    const { path } = /** @type {{path:string}} */ (await callJson(client, 'export_html', { document: id }));
    assert.match(await readFile(path, 'utf8'), /--brand: #175789/);
    const page = await chrome.newPage({ viewport: { width: 400, height: 240 } });
    try {
      await page.goto(pathToFileURL(path).href);
      const mismatch = await exactMismatch(rendering, await page.screenshot());
      assert(mismatch <= 0.005);
      s.diagnostic('5 updated pixels; rejected at index 1; export mismatch ' + mismatch * 100 + '%');
    } finally { await page.close(); }
  });

  await t.test('F6 · inline path is painted and unsafe SVG is rejected atomically', async s => {
    const { document: { id } } = await create('SVG');
    await apply(id, [{ op: 'create', node: { type: 'svg', x: 32, y: 40, w: 120, h: 80,
      markup: '<svg viewBox="0 0 120 80"><path d="M0 60 L60 20 L120 60" fill="none" stroke="#ff0000" stroke-width="6"/></svg>' } }]);
    const raster = await shot(id);
    const pixel = await sharp(raster).extract({ left: 92, top: 61, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
    assert.deepEqual([...pixel], [255, 0, 0]);
    const exported = /** @type {{path:string}} */ (await callJson(client, 'export_html', { document: id }));
    assert.match(await readFile(exported.path, 'utf8'), /<path d="M0 60 L60 20 L120 60"/);
    const before = await getTree(id);
    for (const markup of ['<svg><script/></svg>', '<svg onclick="test()"/>', '<svg><linearGradient href="https://example.org/a"/></svg>',
      '<svg><foreignObject/></svg>', '<svg style="fill:url(#x)"/>']) {
      const result = await call(client, 'apply_ops', { document: id, ops: [
        { op: 'create', node: { type: 'rect' } }, { op: 'create', node: { type: 'svg', markup } }
      ] });
      assert(result.isError);
      assert.equal(result.structuredContent?.index, 1);
    }
    assert.equal(await getTree(id), before);
    s.diagnostic('path pixel #ff0000; five unsafe batches rejected');
  });

  /** @param {number[]} positions */
  async function wrapFixture(positions) {
    const { document: { id } } = await create('정렬', { width: 520, height: 300 });
    const { results } = await apply(id, positions.map(x => ({ op: 'create', node: { type: 'rect', x, y: 40, w: 64, h: 32, fill: '#4c6a82' } })));
    return { id, ids: results.map(result => result.id), boxes: results.map(result => result.box) };
  }

  await t.test('F7 · infer 24px row and undo one atomic wrap', async s => {
    const { id, ids, boxes } = await wrapFixture([20, 108, 196, 284]);
    const before = await getTree(id);
    const result = await callJson(client, 'wrap_in_stack', { document: id, ids });
    assert.equal(result.wrapped, true);
    assert.equal(result.direction, 'row');
    assert.equal(result.gap, 24);
    assert(Number(result.maxMovement) <= 1);
    const after = await getTree(id);
    for (const [i, node] of ids.entries()) {
      const { x, y, w, h } = boxes[i];
      assert(after.split('\n').some(line => line.startsWith('    ' + node) && line.includes('(' + x + ', ' + y + ', ' + w + ' × ' + h + ')')));
    }
    assert.equal((await callJson(client, 'undo', { document: id })).undone, 1);
    assert.equal(await getTree(id), before);
    s.diagnostic('row, gap 24px, max movement ' + result.maxMovement + 'px, one undo');
  });

  await t.test('F8 · uneven gaps return the measured series without writing', async s => {
    const { id, ids } = await wrapFixture([20, 108, 196, 300]);
    const before = await getTree(id);
    const entry = app.store.get(id);
    const log = await readFile(join(entry.dir, 'ops.jsonl'));
    const result = await callJson(client, 'wrap_in_stack', { document: id, ids });
    assert.equal(result.wrapped, false);
    assert.deepEqual(result.gaps, [24, 24, 40]);
    assert.deepEqual(result.crossPositions, [40, 40, 40, 40]);
    assert.equal(await getTree(id), before);
    assert.deepEqual(await readFile(join(entry.dir, 'ops.jsonl')), log);
    s.diagnostic('gaps 24/24/40px; log unchanged');
  });

  const measured = (await create('도형 측정', { width: 1536, height: 1024, tokens: { unit: 1 } })).document.id;
  const shapes = [...rectangles.map(rect => ({ ...rect, radius: 0, kind: 'rect' })),
    { x: 172, y: 218, w: 100, h: 1, fill: '#c53014', radius: 0, kind: 'hline' },
    { x: 430, y: 260, w: 1, h: 125, fill: '#1388c6', radius: 0, kind: 'vline' },
    { x: 682, y: 178, w: 180, h: 96, fill: '#7145a0', radius: 16, kind: 'rect' }];
  const imagePath = join(temp, 'shapes.png');
  await sharp(Buffer.from('<svg width="1536" height="1024"><rect width="1536" height="1024" fill="white"/>' +
    shapes.map(({ x, y, w, h, fill, radius }) => '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h +
      '" fill="' + fill + '" rx="' + radius + '"/>').join('') + '</svg>')).png().toFile(imagePath);
  await callJson(client, 'set_sample', { document: measured, path: imagePath });

  await t.test('F9 · per-node offset has the sample-minus-render sign', async s => {
    const { results } = await apply(measured, shapes.map(({ kind, ...box }) => ({ op: 'create', node: { type: kind === 'rect' ? 'rect' : 'line', ...box } })));
    const id = results[0].id;
    const before = /** @type {{nodes:Array<{id:string,dx:number,dy:number}>}} */ (await callJson(client, 'compare', { document: measured }));
    assert.equal(before.nodes.find(node => node.id === id)?.dx, 0);
    await apply(measured, [{ op: 'update', id, props: { x: shapes[0].x + 6, y: shapes[0].y - 4 } }]);
    const result = /** @type {{nodes:Array<{id:string,dx:number,dy:number,dw:number,dh:number}>}} */ (
      await callJson(client, 'compare', { document: measured }));
    const node = result.nodes.find(node => node.id === id);
    assert(node);
    near(node.dx, -6);
    near(node.dy, 4);
    near(node.dw, 0);
    near(node.dh, 0);
    s.diagnostic('dx ' + node.dx + ', dy ' + node.dy + ', dw ' + node.dw + ', dh ' + node.dh);
  });

  await t.test('F10 · six rectangles, two 1px lines and a rounded rectangle', async s => {
    const result = /** @type {{shapes:Shape[]}} */ (await callJson(client, 'sample_shapes', {
      document: measured, region: { x: 0, y: 0, w: 1536, h: 1024 }
    }));
    assert.equal(result.shapes.length, 9);
    let positionError = 0, radiusError = 0, colorError = 0;
    for (const expected of shapes) {
      const found = result.shapes.find(shape => shape.kind === expected.kind &&
        Math.abs(shape.x - expected.x) <= 1 && Math.abs(shape.y - expected.y) <= 1);
      assert(found, JSON.stringify({ expected, found: result.shapes }));
      for (const key of /** @type {const} */ (['x', 'y', 'w', 'h'])) positionError = Math.max(positionError, Math.abs(found[key] - expected[key]));
      radiusError = Math.max(radiusError, Math.abs(found.radius - expected.radius));
      for (const offset of [1, 3, 5]) colorError = Math.max(colorError, Math.abs(Number.parseInt(found.color.slice(offset, offset + 2), 16) -
        Number.parseInt(expected.fill.slice(offset, offset + 2), 16)));
    }
    assert(positionError <= 1);
    assert(radiusError <= 2);
    assert(colorError <= 2);
    for (let i = 1; i < result.shapes.length; i++) assert(result.shapes[i].w * result.shapes[i].h <= result.shapes[i - 1].w * result.shapes[i - 1].h);
    s.diagnostic('positions ±' + positionError + 'px; radius ±' + radiusError + 'px; channels ±' + colorError + '; ' + result.shapes.length + ' returned');
  });

  await t.test('F11 · infer 400/700/900 and size from raster ink', async s => {
    const id = (await create('시안 글자', { width: 520, height: 360, tokens: { unit: 1 } })).document.id;
    const text = '이번 달 원두는', size = 48;
    const weights = [400, 700, 900];
    await apply(id, weights.map((weight, i) => ({ op: 'create', node: {
      type: 'text', text, font: 'Pretendard', weight, size, x: 36, y: 18 + i * 100, color: '#171717'
    } })));
    const path = join(temp, 'type.png');
    await writeFile(path, await shot(id));
    await callJson(client, 'set_sample', { document: id, path });
    for (const [i, weight] of weights.entries()) {
      const result = /** @type {{weight:number,size:number,candidates:Array<{weight:number,density:number}>}} */ (await callJson(client, 'fit_text', {
        document: id, text, font: 'Pretendard', region: { x: 20, y: 10 + i * 100, w: 335, h: 88 },
        ...(weight === 700 ? { weights } : {})
      }));
      s.diagnostic(weight + ' → ' + result.weight + ' @ ' + result.size + 'px');
      assert.equal(result.weight, weight, JSON.stringify(result));
      near(result.size, size);
      assert(result.candidates.some(candidate => candidate.weight === weight && candidate.density > 0));
    }
  });

  const motion = (await create('동작')).document.id;
  await callJson(client, 'set_sample', { document: motion, path: combined, region: phone });
  const motionPage = await open(motion);
  /** @type {{handles:number[],dimensions:string[],typed:number[],caret:boolean,placeholder:boolean}} */
  let motionReadings;
  {
    await motionPage.evaluate(() => {
      const metrics = { handles: /** @type {number[]} */ ([]), dimensions: /** @type {string[]} */ ([]),
        typed: /** @type {number[]} */ ([]), caret: false, placeholder: false };
      function read() {
        const active = document.querySelector('.sg-outline:not([hidden])');
        const handles = active?.querySelectorAll('.sg-handle').length ?? 0;
        if (handles && !document.querySelector('.sg-placeholder')) {
          metrics.handles.push(handles);
          metrics.dimensions.push(active?.textContent ?? '');
        }
        const scene = document.querySelector('.sg-scene')?.shadowRoot;
        const text = scene?.querySelector('[data-node-type="text"]');
        if (text && !scene?.querySelector('img')) {
          metrics.typed.push(text.textContent?.length ?? 0);
          metrics.caret ||= Boolean(text.querySelector('.sg-caret'));
        }
        metrics.placeholder ||= Boolean(document.querySelector('.sg-placeholder') && !scene?.querySelector('img'));
        if (!scene?.querySelector('img')) requestAnimationFrame(read);
      }
      requestAnimationFrame(read);
      Object.assign(window, { metrics });
    });
    await apply(motion, [
      { op: 'create', node: { type: 'rect', x: 24, y: 32, w: 300, h: 88, fill: '#e2c19e' } },
      { op: 'create', node: { type: 'text', x: 28, y: 128, text: 'ABCDEFGHIJKL', size: 26 } },
      { op: 'create', node: { type: 'image', x: 24, y: 192, w: 300, h: 200, fromSample: { x: 20, y: 30, w: 300, h: 200 } } }
    ]);
    await progress(motionPage, 3, 3);
    motionReadings = await motionPage.evaluate(() => /** @type {{metrics:typeof motionReadings}} */ (/** @type {unknown} */ (window)).metrics);
  }

  await t.test('F12 · four active handles and changing dimensions', s => {
    assert(motionReadings.handles.length && motionReadings.handles.every(count => count === 4));
    const count = new Set(motionReadings.dimensions).size;
    assert(count >= 3);
    s.diagnostic('4 handles, ' + count + ' dimension states');
  });

  await t.test('F13 · monotone 12-character typing and temporary caret', async s => {
    const { typed, caret } = motionReadings;
    assert(caret);
    assert(typed.every((value, i) => i === 0 || value >= typed[i - 1]));
    const states = new Set(typed);
    assert(states.size >= 6 && states.has(12));
    assert.equal(await motionPage.locator('.sg-caret').count(), 0);
    s.diagnostic(states.size + ' character counts; caret removed');
  });

  await t.test('F14 · image placeholder precedes mounting the photo', async s => {
    assert(motionReadings.placeholder);
    assert.equal(await motionPage.locator('.sg-scene img').count(), 1);
    s.diagnostic('placeholder before image');
  });

  await t.test('F15 · keyboard speed menu, Escape and overlay radio', async s => {
    await motionPage.locator('#position').press('ArrowLeft');
    const button = motionPage.locator('.sg-speed');
    await button.focus();
    await button.press('Enter');
    const menu = motionPage.getByRole('menu', { name: '속도' });
    assert(await menu.isVisible());
    await motionPage.keyboard.press('ArrowDown');
    await motionPage.keyboard.press('ArrowDown');
    await motionPage.keyboard.press('Enter');
    assert.equal(await button.textContent(), '4×');
    await button.press('Enter');
    assert.equal(await motionPage.getByRole('menuitemradio', { name: '4×' }).getAttribute('aria-checked'), 'true');
    assert.equal(await motionPage.getByRole('menuitemradio', { name: '1×' }).getAttribute('aria-checked'), 'false');
    await motionPage.keyboard.press('Escape');
    await motionPage.locator('#speed-menu').waitFor({ state: 'hidden' });
    const toggle = motionPage.getByRole('radio', { name: '겹쳐', exact: true });
    assert.equal(await toggle.getAttribute('aria-checked'), 'false');
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-checked'), 'true');
    await motionPage.locator('#sample-overlay').waitFor();
    s.diagnostic('4× checked; Escape closed; overlay enabled');
  });
  await motionPage.close();

  await t.test('F16 · list has one row per document and marks live documents', async s => {
    const page = await chrome.newPage();
    try {
      await apply(motion, [{ op: 'create', node: { type: 'ellipse', x: 30, y: 424 } }]);
      await page.goto(app.origin);
      await page.locator('.sg-doc').first().waitFor();
      const count = await page.locator('.sg-doc').count();
      assert.equal(count, app.store.entries.size);
      const row = page.locator('.sg-doc[href="/d/' + motion + '"]');
      assert.match(await row.locator('.sg-doc-meta').innerText(), /LIVE\s*1장 · \d+×\d+/);
      assert.equal(await row.locator('.sg-live-badge').getAttribute('data-state'), 'live');
      await page.getByRole('button', { name: '줄', exact: true }).click();
      const operations = page.locator('tr[data-id="' + motion + '"] .sg-operations-col');
      assert.equal(await operations.innerText(), '4');
      await apply(motion, [{ op: 'create', node: { type: 'rect', x: 160, y: 424 } }]);
      await operations.getByText('5', { exact: true }).waitFor();
      s.diagnostic(count + ' documents; live document marked LIVE');
    } finally { await page.close(); }
  });

  const live = (await create('캔버스만 보기', { preset: 'desktop' })).document.id;
  const livePage = await open(live, '/live');
  await t.test('F17 · presentation fits the viewport and plays thirty individual creates', async s => {
    for (const selector of ['.sg-layers', '.sg-props', '.sg-topbar', '.sg-timeline', '.sg-sample']) assert(!(await livePage.locator(selector).first().isVisible()));
    const box = await livePage.locator('.sg-canvas').boundingBox();
    assert(box);
    const covered = Math.max(box.width / 1536, box.height / 1024);
    assert(covered >= 0.8);
    await livePage.evaluate(selector => {
      const counts = /** @type {number[]} */ ([]);
      const pointers = new Set();
      const timer = window.setInterval(() => {
        counts.push(document.querySelector('.sg-scene')?.shadowRoot?.querySelectorAll(selector).length ?? 0);
        const pointer = document.querySelector('.sg-cursor:not([hidden])')?.getBoundingClientRect();
        if (pointer) pointers.add(Math.round(pointer.x) + ',' + Math.round(pointer.y));
      }, 100);
      Object.assign(window, { counts, pointers, timer });
    }, '[data-node-id]:not([data-node-id="root"])');
    const start = performance.now();
    await apply(live, makeRects(30));
    await livePage.waitForFunction(() => document.querySelector('.sg-scene')?.shadowRoot
      ?.querySelectorAll('[data-node-id]:not([data-node-id="root"])').length === 30, null, { timeout: 15000 });
    const ms = performance.now() - start;
    const { counts, distinctPointers } = await livePage.evaluate(() => {
      const { counts, pointers, timer } = /** @type {{counts:number[],pointers:Set<string>,timer:number}} */ (/** @type {unknown} */ (window));
      clearInterval(timer);
      return { counts, distinctPointers: pointers.size };
    });
    assert(ms >= 3000 && ms <= 15000);
    assert(counts.every((count, i) => i === 0 || count >= counts[i - 1]));
    assert(new Set(counts).size >= 10);
    assert(distinctPointers >= 10);
    s.diagnostic(covered * 100 + '% viewport; ' + ms / 1000 + 's; ' + new Set(counts).size + ' counts; ' + distinctPointers + ' pointer positions');
  });

  await t.test('F18 · completed document replays from zero and 4× is at least twice as fast', async s => {
    await callJson(client, 'set_status', { document: live, state: 'done' });
    const page = await open(live, '/live');
    try {
      assert.equal(await page.locator(sceneNodes).count(), 30);
      const times = [];
      for (const preset of ['1×', '4×']) {
        await page.mouse.move(preset === '1×' ? 20 : 21, 20);
        await speed(page, preset);
        const start = performance.now();
        await page.locator('.sg-replay').click();
        assert.equal(await page.locator(sceneNodes).count(), 0);
        await progress(page, 30, 30);
        await page.locator('.sg-cursor').waitFor({ state: 'hidden' });
        times.push(performance.now() - start);
      }
      s.diagnostic('0 → 30; 1× ' + times[0] / 1000 + 's; 4× ' + times[1] / 1000 + 's');
      assert(times[1] <= times[0] / 2);
    } finally { await page.close(); }
  });

  await t.test('F19 · presentation follows the second frame and manual motion suspends it', async s => {
    const page = await open(mobile, '/live');
    const frame = frames[1].id;
    try {
      assert(await page.locator('.sg-canvas[data-frame="root"]').isVisible());
      await apply(mobile, makeRects(8).map(op => ({ ...op, node: { ...op.node, parent: frame } })));
      const selector = '.sg-canvas[data-frame="' + frame + '"]';
      await page.waitForFunction(selector => {
        const box = document.querySelector(selector)?.getBoundingClientRect();
        return Boolean(box && document.querySelector('.sg-cursor:not([hidden])') && box.left >= 0 && box.right <= innerWidth &&
          box.top >= 0 && box.bottom <= innerHeight);
      }, selector);
      await page.mouse.move(768, 512);
      await page.mouse.wheel(6000, -400);
      const follow = page.locator('.sg-follow');
      await follow.waitFor();
      await follow.click();
      assert(!(await follow.isVisible()));
      await page.waitForFunction(selector => {
        const box = document.querySelector(selector)?.getBoundingClientRect();
        const moving = document.querySelector('.sg-world')?.getAnimations().some(animation => animation.playState === 'running');
        return Boolean(box && !moving && box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight);
      }, selector);
      const box = await page.locator(selector).boundingBox();
      s.diagnostic('second frame in view at ' + JSON.stringify(box));
    } finally { await page.close(); }
  });

  await t.test('F20 · workspace holds a historical seek as broadcast returns to the end', async s => {
    const work = await open(live);
    try {
      for (const page of [livePage, work]) {
        await page.mouse.move(50, 50);
        await seek(page, 10);
        assert.equal(await page.locator(sceneNodes).count(), 10);
      }
      await apply(live, makeRects(5, 30));
      await livePage.locator('.sg-live-badge[data-state="live"]').waitFor();
      await progress(livePage, 35, 35);
      assert.equal(await livePage.locator(sceneNodes).count(), 35);
      assert(!(await livePage.locator('.sg-go-live').isVisible()));
      const button = work.locator('.sg-go-live');
      await button.waitFor();
      assert.equal(await work.locator(sceneNodes).count(), 10);
      await button.click();
      await progress(work, 35, 35);
      assert.equal(await work.locator(sceneNodes).count(), 35);
      assert(!(await button.isVisible()));
      await apply(live, makeRects(1, 35));
      for (const page of [livePage, work]) {
        await progress(page, 36, 36);
        assert.equal(await page.locator(sceneNodes).count(), 36);
      }
      s.diagnostic('workspace held at 10; broadcast jumped to 35; both stayed current through 36');
    } finally { await work.close(); }
  });

  await t.test('F21 · replay controls hide while playing and return on pointer movement', async s => {
    await callJson(client, 'set_status', { document: live, state: 'done' });
    const bar = livePage.locator('.sg-live-bar');
    await livePage.locator('.sg-replay').click();
    await livePage.mouse.move(30, 150);
    await bar.waitFor();
    await delay(2800);
    assert(await bar.isVisible());
    await bar.waitFor({ state: 'hidden', timeout: 700 });
    const start = performance.now();
    await livePage.mouse.move(40, 150);
    await bar.waitFor({ timeout: 500 });
    s.diagnostic('hidden around 3s; visible in ' + (performance.now() - start) + 'ms');
  });
  await livePage.close();
});
