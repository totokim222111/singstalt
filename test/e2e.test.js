import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { startServer } from '../server/index.js';
import { loadDemo, resolveEarlierRefs } from '../examples/demo.js';
import { call, callJson, connect, exactMismatch, frame, makeRects, rectangles, syntheticSample } from './fixtures.js';
import './extension.e2e.js';
import './library.e2e.js';
import './preview-fit.e2e.js';
import './first-run.e2e.js';
import './tables-drawing.e2e.js';
import './alignment.e2e.js';
import './pptx.e2e.js';
import './roles.e2e.js';
import './full-run.e2e.js';
import './live.e2e.js';
import './record-live.e2e.js';
import './ming.e2e.js';
import './effects.e2e.js';
import './motion.e2e.js';
import './list.e2e.js';
import './view-modes.e2e.js';
import './restyle.e2e.js';
import './follow.e2e.js';

/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {{document:{id:string},frame:{id:string}}} Created */
/** @typedef {{results:Array<{id:string,box:Box,ink:Box}>,refs:Record<string,string>,
 * adjusted:Array<{index:number,field:string,from:number,to:number}>,warnings:Array<{type:string}>}} Applied */
/** @typedef {{mismatch:number,worst:Array<Box & {mismatch:number}>,cells:unknown[],diffPath:string}} Comparison */
/** @typedef {{path:string}} Saved */

const sceneSelector = '.sg-scene [data-node-id]:not([data-node-id="root"])';
const sceneChildren = '[data-node-id]:not([data-node-id="root"])';
const names = ['get_guide', 'create_document', 'list_documents', 'set_sample', 'sample_colors', 'sample_bounds', 'fit_text',
  'apply_ops', 'get_tree', 'screenshot', 'compare', 'set_status', 'undo', 'export_html', 'export_pptx', 'search_icons',
  'create_frame', 'wrap_in_stack', 'sample_shapes', 'search_fonts', 'preview_fonts', 'preview_icons',
  'define_component', 'detach_instance', 'list_kits', 'get_kit', 'compose_sample_prompt', 'detect_sample_frames', 'set_request',
  'sample_table', 'list_prompt_templates', 'align', 'distribute', 'match_size', 'check_layout',
  'list_effects', 'get_effect', 'prepare_part'];

test('Singstalt over Streamable HTTP and Chrome', { timeout: 100000 }, async t => {
  const localData = resolve('evidence');
  await mkdir(localData, { recursive: true });
  const temp = await mkdtemp(join(localData, 'e2e-'));
  const dataDir = join(temp, 'documents');
  const sample = join(temp, 'synthetic.png');
  await syntheticSample(sample);
  let app = await startServer({ port: 0, dataDir });
  let client = await connect(app.origin);
  const chrome = await chromium.launch({ channel: 'chrome', headless: true });
  /** @type {Record<string, number>} */
  const timings = {};
  t.after(async () => {
    await client.close();
    await chrome.close();
    await app.close();
    await rm(temp, { recursive: true, force: true });
  });

  /** @param {string} name */
  async function create(name) {
    return /** @type {Created} */ (await callJson(client, 'create_document', { name, width: frame.w, height: frame.h })).document.id;
  }
  /** @param {string} document @param {unknown[]} ops @param {string} [label] */
  async function apply(document, ops, label) {
    return /** @type {Applied} */ (await callJson(client, 'apply_ops', { document, ops, label }));
  }
  /** @param {string} document */
  async function tree(document) {
    const result = await call(client, 'get_tree', { document });
    assert.equal(Boolean(result.isError), false, JSON.stringify(result.content));
    assert.equal(result.content[0].type, 'text');
    return /** @type {{text:string}} */ (result.content[0]).text;
  }
  /** @param {string} document @param {string} type */
  async function log(document, type) {
    return (await readFile(join(dataDir, document, type + '.jsonl'), 'utf8')).trimEnd().split('\n');
  }
  /** @param {string} document @param {Record<string,unknown>} [args] */
  async function screenshot(document, args) {
    const start = performance.now();
    const result = await call(client, 'screenshot', { document, ...args });
    timings.screenshot = performance.now() - start;
    assert.equal(Boolean(result.isError), false, JSON.stringify(result.content));
    const image = result.content.find(value => value.type === 'image');
    assert(image && image.mimeType === 'image/png');
    const content = Buffer.from(image.data, 'base64');
    const path = /** @type {{path:string}} */ (result.structuredContent).path;
    assert.deepEqual(await readFile(path), content);
    return content;
  }
  /** @param {string} document */
  async function viewer(document) {
    const page = await chrome.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(app.origin + '/d/' + document);
    await page.locator('.sg-scene [data-node-id="root"]').waitFor();
    return page;
  }

  const art = await create('색상 및 경계');
  await callJson(client, 'set_sample', { document: art, path: sample });
  await t.test('E1 · the SDK lists exactly the 38 documented tools', async s => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name).sort(), [...names].sort());
    s.diagnostic(tools.length + ' tools');
  });

  await t.test('E2 · sample colors and six components at known CSS coordinates', async s => {
    const points = rectangles.map(({ x, y }) => ({ x: x + 5, y: y + 5 }));
    const regions = rectangles.map(({ x, y, w, h }) => ({ x, y, w, h }));
    const colors = /** @type {{points:Array<{color:string}>,regions:Array<{color:string,ratio:number}>}} */ (
      await callJson(client, 'sample_colors', { document: art, points, regions }));
    const result = /** @type {{bounds:Box,components:Box[]}} */ (
      await callJson(client, 'sample_bounds', { document: art, region: frame }));
    let colorError = 0, boxError = 0;
    for (const [i, rectangle] of rectangles.entries()) {
      for (const entry of [colors.points[i], colors.regions[i]]) {
        for (const offset of [1, 3, 5]) colorError = Math.max(colorError, Math.abs(
          parseInt(entry.color.slice(offset, offset + 2), 16) - parseInt(rectangle.fill.slice(offset, offset + 2), 16)));
      }
      assert.equal(colors.regions[i].ratio, 1);
    }
    assert.equal(result.components.length, rectangles.length);
    for (const expected of regions) {
      const component = result.components.find(candidate => Math.abs(candidate.x - expected.x) <= 1 && Math.abs(candidate.y - expected.y) <= 1);
      assert(component);
      for (const key of /** @type {const} */ (['x', 'y', 'w', 'h'])) {
        boxError = Math.max(boxError, Math.abs(component[key] - expected[key]));
      }
    }
    const outer = { x: 24, y: 20, w: 1352, h: 948 };
    for (const key of /** @type {const} */ (['x', 'y', 'w', 'h'])) boxError = Math.max(boxError, Math.abs(result.bounds[key] - outer[key]));
    assert(colorError <= 2);
    assert(boxError <= 1);
    s.diagnostic('max channel error ' + colorError + '; max box error ' + boxError + 'px; components ' + result.components.length);
  });

  const typography = await create('잉크 측정');
  const phrase = '이번 달 원두는';
  let fontSize = 16;
  await t.test('E3 · fit_text returns the size for 60px Korean ink', async s => {
    const fit = /** @type {{size:number,inkHeight:number}} */ (await callJson(client, 'fit_text', {
      document: typography, text: phrase, font: 'Pretendard', weight: 800, inkHeight: 60
    }));
    fontSize = fit.size;
    const applied = await apply(typography, [{ op: 'create', node: { type: 'text', name: 'E3', parent: 'root',
      x: 400, y: 32, text: phrase, font: 'Pretendard', weight: 800, size: fontSize } }]);
    const h = applied.results[0].ink.h;
    s.diagnostic('size ' + fontSize + 'px; ink height ' + h + 'px');
    assert(Math.abs(h - 60) <= 1);
  });

  await t.test('E4 · ink anchoring aligns the visible glyphs to (48, 152)', async s => {
    const applied = await apply(typography, [{ op: 'create', node: { type: 'text', name: 'E4', parent: 'root',
      x: 48, y: 152, text: phrase, font: 'Pretendard', weight: 800, size: fontSize, anchor: 'ink' } }]);
    const ink = applied.results[0].ink;
    assert(Math.abs(ink.x - 48) <= 1 && Math.abs(ink.y - 152) <= 1);
    const region = { x: 0, y: 64, w: 388, h: 200 };
    const pixels = await sharp(await screenshot(typography, { region })).greyscale().raw().toBuffer();
    let left = region.w, top = region.h;
    for (let y = 0; y < region.h; y++) for (let x = 0; x < region.w; x++) {
      if (pixels[y * region.w + x] < 150) { left = Math.min(left, x); top = Math.min(top, y); }
    }
    s.diagnostic('ink origin (' + ink.x + ', ' + ink.y + '); raster (' + left + ', ' + (top + region.y) + ')');
    assert(Math.abs(left - 48) <= 1 && Math.abs(top + region.y - 152) <= 1);
  });

  await t.test('E5 · invalid operation 36 rejects all 40 without changing the tree or log', async s => {
    const before = await tree(typography);
    const rows = await log(typography, 'ops');
    const ops = /** @type {unknown[]} */ (makeRects(40));
    ops[36] = { op: 'update', id: 'missing', props: { x: 0 } };
    const result = await call(client, 'apply_ops', { document: typography, ops });
    assert(result.isError);
    assert.equal(result.structuredContent?.index, 36);
    assert.match(JSON.stringify(result.content), /36/);
    assert.equal(await tree(typography), before);
    assert.deepEqual(await log(typography, 'ops'), rows);
    s.diagnostic('index 36; nodes ' + before.split('\n').length + '; log lines ' + rows.length);
  });

  await t.test('E6 · grid coordinates and round adjustments', async s => {
    const grid = { columns: 12, gutter: 24, margin: 48 };
    const document = /** @type {Created} */ (await callJson(client, 'create_document', {
      name: '격자', width: 1536, height: 1024, grid
    })).document.id;
    const col = 7, span = 6;
    const column = (1536 - grid.margin * 2 + grid.gutter) / grid.columns - grid.gutter;
    const x = grid.margin + (col - 1) * (column + grid.gutter);
    const w = column * span + (span - 1) * grid.gutter;
    const applied = await apply(document, [
      { op: 'create', node: { type: 'rect', parent: 'root', col, span, y: 23, h: 63 } }
    ]);
    assert.deepEqual(applied.results[0].box, { x, w, y: 24, h: 64 });
    assert.deepEqual(applied.adjusted.map(a => [a.field, a.from, a.to]), [['y', 23, 24], ['h', 63, 64]]);
    s.diagnostic('x ' + x + 'px; w ' + w + 'px; y 23→24 and h 63→64');
  });

  await t.test('E7 · scene comparison detects the location of a missing rectangle', async s => {
    const applied = await apply(art, rectangles.map(rect => ({ op: 'create', node: { type: 'rect', parent: 'root', ...rect } })));
    const start = performance.now();
    const before = /** @type {Comparison} */ (await callJson(client, 'compare', { document: art }));
    timings.compare = performance.now() - start;
    assert.equal(before.cells.length, 12 * 8);
    assert(before.mismatch <= 0.01);
    await apply(art, [{ op: 'delete', id: applied.results[1].id }]);
    const after = /** @type {Comparison} */ (await callJson(client, 'compare', { document: art }));
    const x = rectangles[1].x + rectangles[1].w / 2, y = rectangles[1].y + rectangles[1].h / 2;
    const rank = after.worst.findIndex(cell => x >= cell.x && x < cell.x + cell.w && y >= cell.y && y < cell.y + cell.h);
    assert(rank >= 0 && rank < 5);
    assert((await readFile(after.diffPath)).length > 0);
    s.diagnostic('mismatch ' + before.mismatch * 100 + '%; missing rectangle cell ranked ' + (rank + 1));
  });

  await t.test('E8 · fromSample crops native pixels and round-trips the region', async s => {
    const document = await create('사진 크롭');
    await callJson(client, 'set_sample', { document, path: sample });
    const region = { x: 8, y: 8, w: 120, h: 104 };
    const applied = await apply(document, [{ op: 'create', node: { type: 'image', parent: 'root', fromSample: region } }]);
    assert.deepEqual(applied.results[0].box, region);
    const asset = app.store.get(document).scene.nodes[applied.results[0].id].asset;
    assert(asset);
    const source = { left: region.x * 2, top: region.y * 2, width: region.w * 2, height: region.h * 2 };
    const pixels = await sharp(join(dataDir, document, 'assets', asset)).metadata();
    assert.equal(pixels.width, source.width);
    assert.equal(pixels.height, source.height);
    const expected = await sharp(sample).extract(source).resize(region.w, region.h, { kernel: 'nearest' }).png().toBuffer();
    const mismatch = await exactMismatch(await screenshot(document, { region }), expected);
    assert(mismatch <= 0.01);
    s.diagnostic('region mismatch ' + mismatch * 100 + '%; asset ' + pixels.width + ' × ' + pixels.height);
  });

  await t.test('E9 · export of the demo is standalone HTML with matching editable text and images', async s => {
    const demo = await loadDemo();
    const document = /** @type {Created} */ (await callJson(client, 'create_document', demo.document)).document.id;
    await callJson(client, 'set_sample', { document, path: demo.sample });
    const refs = new Map();
    for (const batch of demo.batches) {
      const result = await apply(document, resolveEarlierRefs(batch.ops, refs), batch.label);
      for (const [ref, id] of Object.entries(result.refs)) refs.set('$' + ref, id);
    }
    const screenshotPng = await screenshot(document);
    const exported = /** @type {Saved} */ (await callJson(client, 'export_html', { document }));
    const page = await chrome.newPage({ viewport: { width: 1536, height: 1024 } });
    try {
      await page.goto(pathToFileURL(exported.path).href);
      await page.evaluate(async () => {
        await window.document.fonts.ready;
        await Promise.all(Array.from(window.document.images, image => image.decode()));
      });
      const imageCount = await page.locator('img').count();
      const count = await page.locator('[data-node-id]:not([data-node-id="root"])').count();
      const model = Object.values(app.store.get(document).scene.nodes);
      assert.equal(imageCount, model.filter(node => node.type === 'image').length);
      assert(count >= 60);
      assert.equal(await page.getByText(phrase, { exact: true }).count(), 1);
      const mismatch = await exactMismatch(screenshotPng, await page.screenshot());
      s.diagnostic(count + ' nodes; ' + imageCount + ' img elements; exact pixel mismatch ' + mismatch * 100 + '%');
      assert(mismatch <= 0.005);
    } finally { await page.close(); }
  });

  const live = await create('재생 30개');
  const livePage = await viewer(live);
  t.after(() => livePage.close());

  await t.test('E10 · 30 creates render individually with a moving cursor at 1×', async s => {
    assert.equal(await livePage.locator('#speed').getAttribute('value'), '1');
    await livePage.evaluate(selector => {
      const sample = { counts: /** @type {number[]} */ ([]), cursor: /** @type {string[]} */ ([]), timer: 0 };
      sample.timer = window.setInterval(() => {
        sample.counts.push(document.querySelector('.sg-scene')?.shadowRoot?.querySelectorAll(selector).length ?? 0);
        const cursor = /** @type {HTMLElement} */ (document.querySelector('.sg-cursor'));
        if (!cursor.hidden) {
          const box = cursor.getBoundingClientRect();
          sample.cursor.push(Math.round(box.x) + ',' + Math.round(box.y));
        }
      }, 100);
      Object.assign(window, { sample });
    }, sceneChildren);
    const start = performance.now();
    await apply(live, makeRects(30), '한 묶음');
    await livePage.waitForFunction(selector => document.querySelector('.sg-scene')?.shadowRoot?.querySelectorAll(selector).length === 30,
      sceneChildren, { timeout: 15000 });
    const duration = performance.now() - start;
    const result = await livePage.evaluate(() => {
      const { sample } = /** @type {{sample:{counts:number[],cursor:string[],timer:number}}} */ (/** @type {unknown} */ (window));
      clearInterval(sample.timer);
      return sample;
    });
    const distinct = new Set(result.counts).size, cursorPositions = new Set(result.cursor).size;
    s.diagnostic(duration / 1000 + 's; ' + distinct + ' distinct DOM counts; ' + cursorPositions + ' cursor positions; final ' + await livePage.locator(sceneSelector).count());
    assert(duration >= 3000 && duration <= 15000);
    assert(result.counts.every((value, index) => index === 0 || value >= result.counts[index - 1]));
    assert(distinct >= 10);
    assert(cursorPositions >= 10);
    assert.equal(await livePage.locator(sceneSelector).count(), 30);
  });

  await t.test('E11 · queue of 200 completes inside 25 seconds', async s => {
    const document = await create('재생 200개');
    // A recorded root edit gives the live viewer a history position to pause at.
    await apply(document, [{ op: 'update', id: 'root', props: { fill: '#ededeb' } }], '준비');
    const page = await viewer(document);
    try {
      await page.locator('#position').press('Home');
      for (let batch = 0; batch < 5; batch++) {
        const start = performance.now();
        await apply(document, makeRects(40, batch * 40), '묶음 ' + (batch + 1));
        if (batch === 0) timings.apply_ops_40 = performance.now() - start;
      }
      await page.waitForFunction(() => window.document.querySelector('#count')?.textContent === '0 / 201');
      const start = performance.now();
      await page.locator('#play').click();
      await page.waitForFunction(selector => window.document.querySelector('.sg-scene')?.shadowRoot?.querySelectorAll(selector).length === 200,
        sceneChildren, { timeout: 25000 });
      const duration = performance.now() - start;
      s.diagnostic(duration / 1000 + 's for 200 queued operations');
      assert(duration <= 25000);
    } finally { await page.close(); }
  });

  await t.test('E12 · timeline input seeks to exactly 10 operations and the end', async s => {
    const slider = livePage.locator('#position');
    await slider.focus();
    await slider.press('Home');
    for (let i = 0; i < 10; i++) await slider.press('ArrowRight');
    const count = await livePage.locator(sceneSelector).count();
    assert.equal(count, 10);
    await slider.press('End');
    const end = await livePage.locator(sceneSelector).count();
    assert.equal(end, 30);
    s.diagnostic('seek 10 → ' + count + ' nodes; end → ' + end + ' nodes');
  });

  await t.test('E13 · get_tree is identical after restarting the server and reading the same log', async s => {
    await livePage.close();
    const before = await tree(typography);
    await client.close();
    await app.close();
    app = await startServer({ port: 0, dataDir });
    client = await connect(app.origin);
    assert.equal(await tree(typography), before);
    s.diagnostic(before.split('\n').length + ' identical lines');
  });

  await t.test('E14 · undo restores the first batch in tree, log and live viewer', async s => {
    const document = await create('되돌리기');
    await apply(document, makeRects(3), '첫 묶음');
    const before = await tree(document);
    const rows = await log(document, 'ops');
    const page = await viewer(document);
    try {
      await page.locator('#position').press('Home');
      await page.locator('#speed').click();
      await page.getByRole('menuitemradio', { name: '즉시' }).click();
      await page.getByRole('button', { name: '라이브로 돌아가기' }).click();
      await apply(document, makeRects(5, 3), '다음 묶음');
      await page.waitForFunction(selector => window.document.querySelector('.sg-scene')?.shadowRoot?.querySelectorAll(selector).length === 8, sceneChildren);
      await callJson(client, 'undo', { document, batches: 1 });
      await page.waitForFunction(selector => window.document.querySelector('.sg-scene')?.shadowRoot?.querySelectorAll(selector).length === 3, sceneChildren);
      assert.equal(await tree(document), before);
      assert.deepEqual(await log(document, 'ops'), rows);
      assert.equal((await log(document, 'undone')).length, 5);
      s.diagnostic('DOM 8 → 3; first batch tree identical; 5 archived operation lines');
    } finally { await page.close(); }
  });

  await t.test('E15 · external MCP origins are forbidden and unsupported samples fail', async s => {
    const response = await fetch(app.origin + '/mcp', {
      method: 'POST', headers: { Origin: 'https://outside.example', 'Content-Type': 'application/json' }, body: '{}'
    });
    assert.equal(response.status, 403);
    const bad = await call(client, 'set_sample', { document: art, path: resolve('package.json') });
    assert(bad.isError);
    assert.match(JSON.stringify(bad.content), /PNG/);
    s.diagnostic('external origin ' + response.status + '; .json path rejected');
  });

  await t.test('viewer status, overlay radio and export use the live document', async () => {
    const page = await viewer(art);
    try {
      await callJson(client, 'set_status', { document: art, text: '검수 중' });
      await page.getByText('검수 중', { exact: true }).waitFor();
      await page.getByRole('radio', { name: '겹쳐', exact: true }).click();
      await page.locator('#sample-overlay').waitFor();
      // 내보내기 버튼은 이제 HTML과 PowerPoint를 고르는 메뉴를 연다.
      await page.getByRole('button', { name: '내보내기' }).click();
      const popupEvent = page.waitForEvent('popup');
      await page.getByRole('menu', { name: '내보내기' }).getByRole('menuitem', { name: 'HTML', exact: true }).click();
      const popup = await popupEvent;
      try {
        await popup.locator('[data-node-id="root"]').waitFor();
        assert.match(popup.url(), /\/export\/index\.html$/);
      } finally { await popup.close(); }
      const region = { x: 20, y: 30, w: 20, h: 16 };
      const plain = await call(client, 'screenshot', { document: art, region, scale: 2 });
      const overlay = await call(client, 'screenshot', { document: art, region, scale: 2, overlaySample: 0.5 });
      const normalImage = plain.content.find(value => value.type === 'image');
      const overlayImage = overlay.content.find(value => value.type === 'image');
      assert(normalImage && overlayImage);
      const image = await sharp(Buffer.from(overlayImage.data, 'base64')).metadata();
      assert.deepEqual([image.width, image.height], [40, 32]);
    } finally { await page.close(); }
  });

  t.diagnostic('MCP response milliseconds ' + JSON.stringify(timings));
});
