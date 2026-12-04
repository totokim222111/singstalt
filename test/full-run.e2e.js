import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { contains } from '../core/scene.js';
import { call, callJson, smoothingMismatch } from './fixtures.js';
import { firstRun, inspectPptx, legacyDemo, objectName, objects, pptxFixture } from './pptx-fixtures.js';
import { openStore } from '../server/store.js';

/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {import('../core/scene.js').Scene} Scene */
/** @typedef {{id:string,box:Box,ink?:Box,nodes?:Array<{id:string,box:Box,ink?:Box}>}} Result */
/** @typedef {{refs:Record<string,string>,results:Result[],warnings:Array<{type:string,id:string,other?:string}>,
 * adjusted:Array<{field:string,from:number,to:number}>}} Applied */
/** @typedef {{rule:string,nodes:string[],measured:{field?:string,candidates?:string[]}}} Finding */
/** @typedef {{document:{id:string,tokens:{unit:number},fontRoles?:{body:string}},frame:{id:string,w:number},
 * adjusted?:Applied['adjusted'],warnings?:Array<{type:string,unit:number,suggested:number}>}} Created */
/** @typedef {{family:string,installed:boolean,promptPhrase:string}} Font */
/** @typedef {Box & {trimmed:{left:number,right:number,top:number,bottom:number},warning?:string,original?:Box}} Region */

const baseline = resolve('test/fixtures/full-run-baseline');
const originalSample = resolve('test/fixtures/first-run/sample-v1.png');
/** @param {string} type @param {Record<string,unknown>} options @param {string} [ref] */
const node = (type, options, ref) => ({ op: 'create', ref, node: { type, ...options } });
/** @param {string} type @param {object} props @param {Record<string,unknown>} options @param {string} [ref] */
const part = (type, props, options, ref) => node('part', { part: type, props, ...options }, ref);
/** @param {string} id */
const selector = id => '[data-node-id="' + id + '"]';
/** @param {Box} ink @param {Box} bounds */
const protrusion = (ink, bounds) => Math.max(bounds.x - ink.x, bounds.y - ink.y,
  (ink.x + ink.w) - (bounds.x + bounds.w), (ink.y + ink.h) - (bounds.y + bounds.h));

/** @param {import('playwright-core').Locator} element */
async function lines(element) {
  return element.evaluate(element => {
    const text = element.firstChild;
    if (!(text instanceof Text)) throw new Error('Text node missing');
    const range = document.createRange();
    const rows = new Map();
    for (let index = 0; index < text.length; index++) {
      range.setStart(text, index);
      range.setEnd(text, index + 1);
      const { top } = range.getBoundingClientRect();
      rows.set(top, (rows.get(top) ?? '') + text.data[index]);
    }
    return /** @type {string[]} */ ([...rows.values()]).map(row => row.trim());
  });
}

/** @param {Buffer} bytes @param {Box} box */
async function inkOrigin(bytes, box) {
  const { data, info } = await sharp(bytes).extract({ left: box.x, top: box.y, width: box.w, height: box.h })
    .removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let x = Infinity, y = Infinity;
  for (let row = 0; row < info.height; row++) for (let col = 0; col < info.width; col++) {
    const at = (row * info.width + col) * info.channels;
    if (Math.max(data[at], data[at + 1], data[at + 2]) >= 100) continue;
    x = Math.min(x, col + box.x);
    y = Math.min(y, row + box.y);
  }
  assert(Number.isFinite(x) && Number.isFinite(y));
  return { x, y };
}

test('Singstalt full workflow regressions M1–M15', { timeout: 120000 }, async t => {
  const { app, client, frames, exportPptx, screenshot, temp } = await pptxFixture(t);
  const chrome = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => chrome.close());
  const page = await chrome.newPage({ viewport: { width: 460, height: 880 } });
  const measurePage = await chrome.newPage();
  await measurePage.goto(app.origin + '/measure');
  /** @param {Scene} scene @param {string} frame */
  const measure = (scene, frame) => measurePage.evaluate(({ scene, frame }) => {
    const api = /** @type {typeof import('../viewer/measure.js').measurement} */ (Reflect.get(window, 'measurement'));
    return api.draw(scene, '/files/' + scene.document.id + '/assets/', null, frame);
  }, { scene, frame });
  /** @param {string} name @param {Record<string,unknown>} [extra] */
  const create = (name, extra) => callJson(client, 'create_document', { name, preset: 'mobile', ...extra });
  /** @param {string} document @param {unknown[]} ops @returns {Promise<Applied>} */
  const apply = (document, ops) => callJson(client, 'apply_ops', { document, ops });
  /** @param {string} document @param {string[]|undefined} rules @param {Record<string,unknown>} [extra]
   * @returns {Promise<{findings:Finding[],fixed:Finding[],batch:string|null}>} */
  const check = (document, rules, extra) => callJson(client, 'check_layout', { document, rules, ...extra });
  /** @param {string} document @param {Record<string,unknown>} [extra] */
  const tree = async (document, extra) => {
    const reply = await call(client, 'get_tree', { document, ...extra });
    assert(!reply.isError && reply.content[0].type === 'text', JSON.stringify(reply.content));
    return reply.content[0].text;
  };
  /** @param {string} document @param {string} [frame] */
  async function openExport(document, frame) {
    const { path } = await /** @type {Promise<{path:string}>} */ (callJson(client, 'export_html', { document, frame }));
    await page.goto(pathToFileURL(path).href);
    await page.evaluate(() => window.document.fonts.ready.then(() => true));
    return path;
  }

  await t.test('M1/N1 · mobile soft keeps 20px side margins and adjusts only empty documents', async s => {
    const { document, frame, adjusted } = /** @type {Created} */ (await create('모바일 여백', { kit: 'soft' }));
    assert.deepEqual(adjusted, [{ field: 'unit', from: 4, to: 2 }]);
    const rect = (await apply(document.id, [node('rect', { x: 20, w: 350, h: 40 })])).results[0].box;
    assert.equal(document.tokens.unit, 2);
    assert.equal(rect.x, 20);
    assert.equal(frame.w - (rect.x + rect.w), 20);

    const empty = /** @type {Created} */ (await create('빈 데스크톱', { preset: 'desktop', unit: 8 }));
    const second = await /** @type {Promise<Created>} */ (callJson(client, 'create_frame', {
      document: empty.document.id, name: '모바일', preset: 'mobile'
    }));
    assert.equal(second.frame.w, 390);
    assert.deepEqual(second.adjusted, [{ field: 'unit', from: 8, to: 2 }]);
    const third = await /** @type {Promise<Created>} */ (callJson(client, 'create_frame', {
      document: empty.document.id, name: '홀수 폭', width: 391, height: 844
    }));
    assert.equal(third.frame.w, 391);
    assert.deepEqual(third.adjusted, [{ field: 'unit', from: 2, to: 1 }]);
    const persisted = await openStore(app.store.directory);
    assert.equal(persisted.get(empty.document.id).scene.document.tokens.unit, 1);
    await callJson(client, 'undo', { document: empty.document.id });
    assert.equal(app.store.get(empty.document.id).scene.document.tokens.unit, 2);

    const occupied = /** @type {Created} */ (await create('작업 중 데스크톱', { preset: 'desktop' }));
    await apply(occupied.document.id, [node('rect', { x: 20, w: 350, h: 40 })]);
    const blocked = await /** @type {Promise<Created>} */ (callJson(client, 'create_frame', {
      document: occupied.document.id, name: '모바일', preset: 'mobile'
    }));
    assert.equal(blocked.adjusted, undefined);
    assert.equal(blocked.frame.w, 390);
    assert.deepEqual(blocked.warnings, [{ type: 'unit_mismatch', field: 'unit', unit: 4, width: 390, suggested: 2 }]);
    assert.equal(app.store.get(occupied.document.id).scene.document.tokens.unit, 4);
    s.diagnostic('390 − (20 + 350) = 20px. Empty 8→2→1, undo 1→2. Occupied 4 with warning.');
  });

  await t.test('M2 · prompt uses customized font phrases and three spelling suggestions', async s => {
    const args = { kit: 'soft', frames: [{ name: '홈', preset: 'mobile' }], product: '차량 예약', copy: '예약하기' };
    const { prompt: base } = await /** @type {Promise<{prompt:string}>} */ (callJson(client, 'compose_sample_prompt', args));
    const roles = { display: 'Bricolage Grotesque', body: 'Gowun Dodum', mono: 'Space Mono' };
    const { fonts } = await /** @type {Promise<{fonts:Font[]}>} */ (callJson(client, 'search_fonts'));
    const { prompt } = await /** @type {Promise<{prompt:string}>} */ (callJson(client, 'compose_sample_prompt', { ...args, fonts: roles }));
    for (const [role, family] of Object.entries(roles)) {
      const font = fonts.find(item => item.family === family);
      assert(font && !base.includes(role + ': ' + font.promptPhrase));
      assert(prompt.includes(role + ': ' + font.promptPhrase));
    }
    const { prompt: partial } = await /** @type {Promise<{prompt:string}>} */ (callJson(client, 'compose_sample_prompt', { ...args, fonts: { body: roles.body } }));
    for (const role of ['display', 'mono']) assert.equal(partial.split('\n').find(line => line.includes(role + ':')),
      base.split('\n').find(line => line.includes(role + ':')));
    const typo = await call(client, 'compose_sample_prompt', { ...args, fonts: { body: 'Pretendar' } });
    assert(typo.isError);
    const suggestions = String(typo.structuredContent?.error).split('가까운 글꼴: ')[1].split(', ');
    assert.equal(suggestions.length, 3);
    assert.equal(suggestions[0], 'Pretendard');
    s.diagnostic('3 roles replaced, 2 preserved in partial override, 3 typo suggestions.');
  });

  await t.test('M3 · system font flags and installed-only filtering match Office inventory', async s => {
    const { fonts } = await /** @type {Promise<{fonts:Font[]}>} */ (callJson(client, 'search_fonts'));
    const { fonts: subset } = await /** @type {Promise<{fonts:Font[]}>} */ (callJson(client, 'search_fonts', { installed: true }));
    const { installedFaces, matchingFaces } = await import('../server/pptx-fonts.js');
    const faces = await installedFaces();
    for (const item of fonts) assert.equal(item.installed, matchingFaces(faces, item.family).length > 0);
    if (process.platform === 'win32') assert(faces.length > 0);
    assert.deepEqual(subset, fonts.filter(font => font.installed));
    s.diagnostic(subset.length + '/' + fonts.length + ' catalog families installed.');
  });

  const partsDoc = /** @type {Created} */ (await create('부품 10종', { kit: 'soft', preset: 'desktop', unit: 1 })).document.id;
  const chart = { values: [2, 1], labels: ['하나', '둘'], ticks: [0, 1, 2], w: 250, h: 150 };
  const parts = await apply(partsDoc, [
    part('button', { label: '예약 확인' }, { x: 24, y: 24 }, 'button'),
    part('input', { placeholder: '목적지', w: 220 }, { x: 192, y: 24 }, 'input'),
    part('switch', { label: '알림', on: true }, { x: 440, y: 24 }, 'switch'),
    part('tabs', { items: ['오전', '오후'], active: 0 }, { x: 560, y: 24 }, 'tabs'),
    part('list', { rows: [{ left: '주유', right: '98,000원' }, { left: 'Parking', right: '1' }], lineColor: '#176321' },
      { x: 24, y: 100, w: 350 }, 'list'),
    part('table', { columns: [{ title: '항목' }, { title: '금액', align: 'right' }], rows: [['주유', 111], ['보험', 888]],
      lineColor: '#273691', rowHeight: 40 }, { x: 24, y: 220, w: 350 }, 'table'),
    part('bar-chart', chart, { x: 24, y: 400 }, 'bars'),
    part('line-chart', chart, { x: 300, y: 400 }, 'trend'),
    part('status-bar', {}, { x: 780, y: 24, w: 390 }, 'status'),
    part('tab-bar', { items: [{ icon: 'house', label: '홈' }], active: 0 }, { x: 780, y: 110, w: 390 }, 'tabbar')
  ]);

  await t.test('M4 · actual line strokes and list/table divider colors in the tree', async s => {
    const result = await apply(partsDoc, [node('line', { x: 24, y: 610, length: 120, stroke: { color: '#ca181b', width: 2 } }, 'line')]);
    const output = await tree(partsDoc, { node: result.refs.line });
    assert.match(output, /stroke=#ca181b 2(?: |$)/);
    assert.doesNotMatch(output, /fill=/);
    assert.match(await tree(partsDoc, { node: parts.refs.list }), /stroke=#176321 1/);
    assert.match(await tree(partsDoc, { node: parts.refs.table }), /stroke=#273691 1/);
    s.diagnostic('Independent strokes #ca181b 2px, #176321 1px and #273691 1px.');
  });

  await t.test('M5 · default zero padding, explicit padding, one baseline per row', async s => {
    const padded = await apply(partsDoc, [part('list', { padX: 12, size: 19, rows: [{ left: '주유', right: '98,000원', sub: '정산' }] },
      { x: 430, y: 100, w: 350 }, 'padded')]);
    const scene = app.store.get(partsDoc).scene;
    const geometry = await measure(scene, 'root');
    const results = [];
    for (const [list, inset] of /** @type {const} */ ([[parts.refs.list, 0], [padded.refs.padded, 12]])) {
      const row = scene.children[list][0];
      const [left, right] = scene.children[row].map(id => geometry[id]);
      const bounds = geometry[row].box;
      assert(left.ink && right.ink);
      const margins = [left.ink.x - bounds.x, bounds.x + bounds.w - right.ink.x - right.ink.w];
      assert(margins.every(margin => Math.abs(margin - inset) <= 0.04), JSON.stringify(margins));
      assert.equal(left.box.y, right.box.y);
      results.push({ margins, baselineDelta: left.box.y - right.box.y });
    }
    s.diagnostic(JSON.stringify(results));
  });

  await t.test('M6 · tabular digits use body font and fills are explicit', async s => {
    const colored = await apply(partsDoc, [part('table', {
      columns: [{ title: '항목' }, { title: '값', align: 'right' }], rows: [['하나', 111]],
      rowFill: '#dceef7', numericFont: 'JetBrains Mono', rowHeight: 32
    }, { x: 430, y: 220, w: 350 }, 'colored')]);
    await openExport(partsDoc);
    const scene = app.store.get(partsDoc).scene;
    const regular = parts.results.find(result => result.id === parts.refs.table)?.nodes ?? [];
    const explicit = colored.results[0].nodes ?? [];
    const body = scene.document.fontRoles?.body;
    assert(body && body !== 'JetBrains Mono');
    const digits = regular.filter(({ id }) => /^\d+$/.test(scene.nodes[id].text ?? ''));
    assert.equal(digits.length, 2);
    assert(digits.every(({ id }) => scene.nodes[id].font === body && scene.nodes[id].fontVariantNumeric === 'tabular-nums'));
    const advances = [];
    for (const { id } of digits) {
      const width = await page.locator(selector(id)).evaluate(element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return { advance: range.getBoundingClientRect().width, variant: getComputedStyle(element).fontVariantNumeric };
      });
      assert.equal(width.variant, 'tabular-nums');
      advances.push(width.advance);
    }
    assert.equal(advances[0], advances[1]);
    const normalRow = regular.find(({ id }) => scene.nodes[id].name.startsWith('Row 1 ·'));
    const coloredRow = explicit.find(({ id }) => scene.nodes[id].name.startsWith('Row 1 ·'));
    assert(normalRow && coloredRow);
    assert.equal(await page.locator(selector(normalRow.id)).evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
    assert.equal(await page.locator(selector(coloredRow.id)).evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(220, 238, 247)');
    assert(explicit.some(({ id }) => scene.nodes[id].text === '111' && scene.nodes[id].font === 'JetBrains Mono'));
    s.diagnostic(body + ', digit advances ' + advances.join('/') + 'px, transparent and #dceef7 rows.');
  });

  await t.test('M7 · minimum height, equal widths and two kinds of tab-bar links', async s => {
    const { document } = /** @type {Created} */ (await create('이동'));
    const { frame } = await /** @type {Promise<Created>} */ (callJson(client, 'create_frame', { document: document.id, name: '예약', preset: 'mobile' }));
    const url = 'https://example.com/booking';
    const result = await apply(document.id, [part('tab-bar', { active: 0, items: [
      { icon: 'house', label: '홈' }, { icon: 'calendar', label: '예약', link: { frame: frame.id } }, { icon: 'wallet', label: '안내', link: { url } }
    ] }, { y: 740, h: 40, w: 390 })]);
    const links = result.results[0].nodes?.filter(({ id }) => app.store.get(document.id).scene.nodes[id].role === 'link');
    assert(links && links.length === 3);
    assert(links.every(({ box }) => box.w === 130 && box.h === 48));
    assert(!result.warnings.some(warning => warning.type === 'small_target'));
    await openExport(document.id);
    assert.equal(await page.getByRole('link', { name: '안내' }).getAttribute('href'), url);
    await page.getByRole('link', { name: '예약' }).click({ position: { x: 4, y: 4 } });
    assert(page.url().endsWith('/' + frame.id + '.html'));
    s.diagnostic('3 × 130×48px, frame navigation at (4, 4), URL preserved.');
  });

  await t.test('H2/H3 · size repair leaves a filled stack intact and still matches empty rectangles', async s => {
    const { document, frame } = /** @type {Created} */ (await create('크기 자동 고침'));
    const { refs } = await apply(document.id, [
      ...[48, 44, 44].map((h, i) => node('frame', { x: 20 + 120 * i, y: 40, w: 100, h, layout: 'stack', align: 'center' }, 'stack' + i)),
      part('button', { label: '확인', size: 'lg' }, { parent: '$stack0' }, 'button'),
      ...[48, 48, 44].map((h, i) => node('rect', { x: 20 + 120 * i, y: 144, w: 100, h }, 'rect' + i))
    ]);
    const result = await check(document.id, undefined, { fix: true });
    const boxes = await measure(app.store.get(document.id).scene, frame.id);
    const first = boxes[refs.stack0].box, button = boxes[refs.button].box;
    assert(first.h >= 48 && button.h === 48 && contains(first, button));
    assert(result.findings.some(({ rule, nodes }) => rule === 'size_mismatch' && nodes.includes(refs.stack0)));
    assert(!result.findings.some(({ rule }) => rule === 'off_frame'));
    assert.deepEqual([refs.rect0, refs.rect1, refs.rect2].map(id => boxes[id].box.h), [48, 48, 48]);
    assert(result.fixed.some(({ rule, nodes }) => rule === 'size_mismatch' && nodes.includes(refs.rect2)));
    s.diagnostic(`Stack ${first.h}px, button ${button.h}px contained, empty rectangles 48/48/48px.`);
  });

  await t.test('F2 · the repair response reports new overflow within a nested frame', async () => {
    const { document } = /** @type {Created} */ (await create('부모 경계 자동 검사'));
    const { refs } = await apply(document.id, [
      node('frame', { x: 30, y: 20, w: 120, h: 60, layoutIgnore: ['near_edge'] }, 'first'),
      node('frame', { x: 32, y: 100, w: 120, h: 60, layoutIgnore: ['near_edge'] }, 'second'),
      node('rect', { parent: '$first', w: 40, h: 40 }, 'reference'),
      node('rect', { parent: '$second', w: 40, h: 40 }, 'moved')
    ]);
    const rules = ['near_edge', 'off_frame'];
    assert(!(await check(document.id, rules)).findings.some(({ rule }) => rule === 'off_frame'));
    const result = await check(document.id, rules, { fix: true });
    assert(result.fixed.some(({ rule, nodes }) => rule === 'near_edge' && nodes.includes(refs.moved)));
    assert(result.findings.some(({ rule, nodes }) => rule === 'off_frame' && nodes.includes(refs.moved) && nodes.includes(refs.second)));
  });

  await t.test('H4 · a default tab-bar paints only the top edge and has 12px labels', async s => {
    const { document } = /** @type {Created} */ (await create('탭 막대 기본 모양', { width: 640, height: 420 }));
    const { results, refs } = await apply(document.id, [part('tab-bar', { active: 0, items: [
      { icon: 'house', label: '홈' }, { icon: 'bookmark', label: '저장' }
    ] }, { x: 24, y: 320, w: 390 }, 'tabBar')]);
    const { box, nodes } = results[0];
    const scene = app.store.get(document.id).scene;
    const children = nodes?.map(({ id, box }) => ({ node: scene.nodes[id], box })) ?? [];
    const labels = children.filter(({ node }) => node.type === 'text').map(({ node }) => node.size);
    const heights = children.filter(({ node }) => node.role === 'link').map(({ box }) => box.h);
    assert.equal(labels.length, 2);
    assert(labels.every(size => size !== undefined && size >= 12));
    assert.equal(heights.length, 2);
    assert(heights.every(height => height >= 48));
    const { findings } = await /** @type {Promise<{findings:Finding[]}>} */ (callJson(client, 'check_layout', { document: document.id }));
    assert(!findings.some(({ rule }) => rule === 'small_text'));
    const stroke = scene.nodes[refs.tabBar].stroke;
    assert(stroke && stroke.width === 1);
    assert.deepEqual(stroke.sides, ['top']);
    const color = stroke.color.startsWith('$') ? scene.document.tokens.colors[stroke.color.slice(1)] : stroke.color;
    const line = Buffer.from(color.slice(1), 'hex');
    const white = Buffer.from([255, 255, 255]);
    const { x, y, w, h } = box;
    const pixels = await sharp(await screenshot(document.id)).extract({ left: x, top: y, width: w, height: h }).removeAlpha().raw().toBuffer();
    const pixel = (/** @type {number} */ x, /** @type {number} */ y) => pixels.subarray(3 * (y * w + x), 3 * (y * w + x + 1));
    for (let x = 0; x < w; x++) {
      assert.deepEqual(pixel(x, 0), line);
      assert.deepEqual(pixel(x, 1), white);
      assert.deepEqual(pixel(x, h - 1), white);
    }
    for (let y = 1; y < h; y++) {
      assert.deepEqual(pixel(0, y), white);
      assert.deepEqual(pixel(w - 1, y), white);
    }
    s.diagnostic(`Top 1px ${color}, remaining edges white, labels ${labels.join('/')}px, targets ${heights.join('/')}px.`);
  });

  await t.test('M8 · freezing a hug button retains its latest measured height', async s => {
    const id = parts.refs.button;
    const label = app.store.get(partsDoc).scene.children[id][0];
    const updated = await apply(partsDoc, [
      { op: 'update', id: label, props: { text: '예약\n확인' } },
      { op: 'update', id, props: { sizing: { h: 'fixed' } } }
    ]);
    const h = updated.results[1].box.h;
    assert.equal(h, updated.results[0].box.h + 22);
    assert.equal(h, 58);
    assert.equal(app.store.get(partsDoc).scene.nodes[id].h, h);
    s.diagnostic('40px → 58px on label edit → ' + h + 'px fixed within the same batch.');
  });

  await t.test('M9 · true overflow still warns, fractional ink and ignored text do not', async s => {
    const { document } = /** @type {Created} */ (await create('미세 돌출', { unit: 1 }));
    const { refs, warnings, results } = await apply(document.id, [
      node('frame', { x: 20, y: 24, w: 140, h: 70 }, 'parent'),
      node('text', { parent: '$parent', x: 0, y: 5, w: 140, text: 'f', align: 'right', size: 24, letterSpacing: -0.2 }, 'fraction'),
      node('text', { parent: '$parent', x: 123, y: 29, text: '넘침', size: 20 }, 'real'),
      node('text', { parent: '$parent', x: 123, y: 53, text: '의도한 돌출', size: 20, layoutIgnore: ['text_overflow'] }, 'ignored')
    ]);
    const ink = results[1].ink;
    assert(ink);
    const fractional = protrusion(ink, results[0].box);
    s.diagnostic('Subpixel protrusion ' + fractional + 'px.');
    assert(fractional >= 0.02 && fractional <= 0.17);
    assert.deepEqual(warnings.filter(value => value.type === 'text_overflow').map(value => value.id), [refs.real]);
    const { findings } = await check(document.id, ['text_overflow']);
    assert.deepEqual(findings.map(finding => finding.nodes[0]), [refs.real]);
  });

  await t.test('M10/N4 · distant insertion ignores five warnings but touching an affected node reports it', async s => {
    const { document } = /** @type {Created} */ (await create('묶음별 경고', { unit: 1 }));
    const original = await apply(document.id, [node('frame', { x: 20, y: 40, w: 120, h: 240 }, 'parent'),
      ...Array.from({ length: 5 }, (_, i) => node('text', { parent: '$parent', text: '상자 밖', x: -8, y: i * 40 }, 'line' + i))
    ]);
    const originalWarnings = original.warnings.filter(warning => warning.type === 'text_overflow');
    assert.equal(original.warnings.length, 5);
    assert.equal(originalWarnings.length, 5);
    const added = await apply(document.id, [node('rect', { x: 300, y: 500, w: 20, h: 20 })]);
    assert.equal(added.warnings.length, 0);
    assert.equal((await check(document.id, ['text_overflow'])).findings.length, 5);
    const edge = original.results[1].box;
    const touching = await apply(document.id, [node('rect', { x: 10, y: edge.y - 4, w: 8, h: 4 })]);
    assert.deepEqual(touching.warnings.map(warning => warning.id), [original.refs.line0]);
    s.diagnostic('5 initial, 0 after distant insert, 1 when touching, full check 5.');
  });

  await t.test('M11 · frame tree excludes the other two frames and their children', async s => {
    const boards = frames(firstRun);
    const selected = boards[1];
    const scoped = await tree(firstRun, { frame: selected.id });
    assert(scoped.startsWith(selected.id + ' '));
    for (const other of boards.filter(board => board !== selected)) {
      for (const id of [other.id, ...app.store.get(firstRun).scene.children[other.id]]) assert(!scoped.includes(id + ' '));
    }
    assert.equal((await tree(firstRun, { frame: selected.id, depth: 0 })).split('\n').length, 1);
    assert((await call(client, 'get_tree', { document: firstRun, frame: selected.id, node: 'root' })).isError);
    s.diagnostic(scoped.split('\n').length + ' lines in selected frame.');
  });

  await t.test('M12 · duplicate white tokens stay candidates while a unique near color still fixes', async s => {
    const { document } = /** @type {Created} */ (await create('동일한 색상 변수', { tokens: {
      colors: { accentInk: '#ffffff', surface: '#FFFFFF', ink: '#101620' }
    } }));
    const { refs } = await apply(document.id, [
      { op: 'update', id: 'root', props: { fill: '$surface' } },
      node('text', { text: '화이트', x: 24, y: 40, color: '#ffffff' }, 'white'),
      node('text', { text: '본문', x: 24, y: 80, color: '#121622' }, 'ink')
    ]);
    const report = await check(document.id, ['off_token'], { fix: true });
    const scene = app.store.get(document.id).scene;
    assert.equal(scene.nodes[refs.white].color, '#ffffff');
    assert.equal(scene.nodes[refs.ink].color, '$ink');
    assert.equal(report.fixed.length, 1);
    assert.deepEqual(report.findings.map(value => [value.nodes, value.measured.candidates]), [[[refs.white], ['$accentInk', '$surface']]]);
    assert.equal((await check(document.id, ['off_token'], { fix: true })).batch, null);
    s.diagnostic('1 unique fix, 1 remaining finding with $accentInk and $surface.');
  });

  await t.test('M13/N2 · new wrapping across canvas, preview, HTML and PowerPoint, legacy pixels identical', async s => {
    const legacy = await legacyDemo(temp, app.store.get('demo'));
    // 저장해 둔 그림과는 글자 다듬기 차이만 허용하고 견준다(fixtures.js의 smoothingMismatch 설명).
    /** @param {Buffer} png @param {string} file @param {string} label */
    const matchesStored = async (png, file, label) => {
      const { beyond, max } = await smoothingMismatch(png, await readFile(join(baseline, file)));
      assert.equal(beyond, 0, label + ' · largest channel difference ' + max);
    };
    await app.service.serial(async () => {
      const legacyShot = await app.service.screenshot(legacy, undefined, 1, undefined);
      await matchesStored(legacyShot.png, 'demo-root.png', 'legacy demo');
    });
    for (const { id } of frames(firstRun)) {
      await matchesStored(await readFile(await screenshot(firstRun, id)), 'first-run-' + id + '.png', id);
    }
    await matchesStored(await readFile(await screenshot('demo')), 'demo-root.png', 'demo');

    const { document } = /** @type {Created} */ (await create('한글 줄바꿈', { unit: 1 }));
    const phrase = '지금 차를 쓸 수 있어요', width = 162, size = 20;
    const { refs } = await apply(document.id, [
      node('text', { name: '낱말 단위', x: 24, y: 40, w: width, text: phrase, size }, 'words'),
      node('text', { name: '기존 줄바꿈', x: 24, y: 120, w: width, text: phrase, size, wordBreak: 'normal' }, 'normal'),
      node('text', { name: '긴 낱말', x: 24, y: 200, w: 42, text: '있어요', size }, 'long')
    ]);
    await measure(app.store.get(document.id).scene, 'root');
    const expected = ['지금 차를 쓸 수', '있어요'];
    assert.deepEqual(await lines(measurePage.locator(selector(refs.words))), expected);
    const normal = await lines(measurePage.locator(selector(refs.normal)));
    assert.notDeepEqual(normal, expected);
    assert((await lines(measurePage.locator(selector(refs.long)))).length > 1);
    const previewArgs = { text: phrase, width, size, fonts: [{ font: 'Pretendard' }] };
    /** @typedef {{rows:Array<{lines:number,overflow:boolean,inkWidth:number}>,path:string}} Preview */
    const preview = await /** @type {Promise<Preview>} */ (callJson(client, 'preview_fonts', previewArgs));
    const legacyPreview = await /** @type {Promise<Preview>} */ (callJson(client, 'preview_fonts', { ...previewArgs, document: firstRun }));
    assert.equal(preview.rows[0].lines, expected.length);
    assert.equal(preview.rows[0].overflow, false);
    assert(legacyPreview.rows[0].inkWidth > preview.rows[0].inkWidth);
    const previewPng = await sharp(preview.path).extract({ left: 306, top: 0, width, height: preview.rows[0].lines * 24 + 24 })
      .png().toBuffer();
    const ink = await inkOrigin(previewPng, { x: 1, y: 36, w: width - 2, h: 21 });
    const canvasPng = await readFile(await screenshot(document.id));
    const canvasInk = await inkOrigin(canvasPng, { x: 25, y: 64, w: width - 2, h: 24 });
    assert.equal(ink.x, canvasInk.x - 24);

    await openExport(document.id);
    assert.deepEqual(await lines(page.locator(selector(refs.words))), expected);
    const deck = await inspectPptx((await exportPptx({ document: document.id })).path);
    const shape = objects(deck.slides[0]).find(shape => objectName(shape) === '낱말 단위');
    assert(shape && shape.includes('wrap="none"'));
    assert.deepEqual([...shape.matchAll(/<a:t[^>]*>([^<]+)<\/a:t>/g)].map(match => match[1].trim()), expected);
    const guide = (await call(client, 'get_guide', { topic: 'nodes' })).content[0];
    assert(guide.type === 'text');
    for (const field of ['wordBreak', 'fontVariantNumeric', 'padX', 'numericFont', 'rowFill', 'link']) assert(guide.text.includes('`' + field + '`'));
    s.diagnostic('0 differing pixels on 4 legacy frames and rebuilt demo. New ' + JSON.stringify(expected) + ', normal ' + JSON.stringify(normal) + '.');
  });

  await t.test('M14/N3 · full control boxes, edge hit, and original ink position', async s => {
    const { document } = /** @type {Created} */ (await create('입력 요소 상자', { unit: 1 }));
    const value = '양평 두물머리';
    const { refs, results } = await apply(document.id, [
      node('frame', { role: 'input', label: '목적지', placeholder: '입력', value, x: 24, y: 32, w: 280, h: 49,
        fill: '#f5f5f5', stroke: { color: '#bbb', width: 2, sides: ['bottom', 'right'] } }, 'input'),
      node('text', { parent: '$input', x: 12, y: 14, w: 244, size: 14, lineHeight: 17, color: '#111111', text: value }, 'inputText'),
      node('frame', { role: 'textarea', label: '메모', value, x: 24, y: 108, w: 280, h: 74, fill: '#f5f5f5' }, 'area'),
      node('text', { parent: '$area', x: 10, y: 8, w: 254, size: 14, lineHeight: 17, color: '#111111', text: value }, 'areaText'),
      part('button', { label: '확인' }, { x: 24, y: 220, w: 110 }, 'button'),
      node('frame', { role: 'link', link: { url: 'https://example.com' }, label: '안내', x: 24, y: 280, w: 128, h: 48 }, 'link')
    ]);
    await openExport(document.id);
    const controls = [
      [page.locator(selector(refs.inputText)), results[0].box],
      [page.locator(selector(refs.areaText)), results[2].box],
      [page.locator(selector(refs.button)), results[4].box],
      [page.locator(selector(refs.link)), results[5].box]
    ];
    let error = 0;
    for (const [locator, box] of /** @type {Array<[import('playwright-core').Locator,Box]>} */ (controls)) {
      const current = await locator.boundingBox();
      assert(current);
      error = Math.max(error, Math.abs(current.x - box.x), Math.abs(current.y - box.y),
        Math.abs(current.width - box.w), Math.abs(current.height - box.h));
    }
    assert(error <= 1, String(error));
    const input = page.getByRole('textbox', { name: '목적지' });
    const hit = await input.evaluate(element => {
      const { right, bottom } = element.getBoundingClientRect();
      return element.ownerDocument.elementFromPoint(right - 4, bottom - 4) === element;
    });
    assert(hit);
    await page.mouse.click(24 + 280 - 4, 32 + 49 - 4);
    assert(await input.evaluate(element => element === element.ownerDocument.activeElement));
    await input.fill('');
    await input.pressSequentially(value);
    assert.equal(await input.inputValue(), value);
    const area = page.getByRole('textbox', { name: '메모' });
    await area.fill(value);
    await area.blur();
    const view = await page.screenshot();
    const canvas = await readFile(await screenshot(document.id));
    const errors = [];
    for (const box of [{ x: 29, y: 36, w: 244, h: 35 }, { x: 29, y: 112, w: 244, h: 36 }]) {
      const a = await inkOrigin(view, box), b = await inkOrigin(canvas, box);
      errors.push([Math.abs(a.x - b.x), Math.abs(a.y - b.y)]);
    }
    assert(errors.flat().every(delta => delta <= 2), JSON.stringify(errors));
    s.diagnostic('Max box error ' + error + 'px, edge focused, input/textarea ink deltas ' + JSON.stringify(errors) + 'px.');
  });

  await t.test('M15 · oversized real sample crops give a recovery aspect and heavy crop source', async s => {
    const widened = join(temp, 'wide-sample.png');
    const { width, height } = await sharp(originalSample).metadata();
    await sharp(originalSample).resize(Math.round(width * 1.25), height, { fit: 'fill' }).png().toFile(widened);
    const { document } = /** @type {Created} */ (await create('넓게 나온 시안'));
    /** @param {string} path @param {number} [aspect] */
    const detect = (path, aspect) => /** @type {Promise<{regions:Region[]}>} */ (callJson(client, 'detect_sample_frames', { path, count: 3, aspect }));
    const uncropped = await detect(widened);
    const wrong = await call(client, 'set_sample', { document: document.id, path: widened, region: uncropped.regions[0] });
    assert(wrong.isError);
    const message = String(wrong.structuredContent?.error);
    assert.match(message, /detect_sample_frames/);
    const aspect = Number(message.match(/aspect: ([\d.]+)/)?.[1]);
    assert.equal(aspect, 390 / 844);
    const fixed = await detect(widened, aspect);
    const amounts = fixed.regions.map((region, index) => {
      const original = uncropped.regions[index];
      assert.equal(region.warning, 'heavy_crop');
      assert.deepEqual(region.original, original);
      assert.equal(region.w + region.trimmed.left + region.trimmed.right, original.w);
      return Math.max(region.trimmed.left, region.trimmed.right) / original.w;
    });
    assert(amounts.every(amount => amount > 0.06));
    const { x, y, w, h } = fixed.regions[0];
    await callJson(client, 'set_sample', { document: document.id, path: widened, region: { x, y, w, h } });
    assert((await detect(originalSample, aspect)).regions.every(region => !region.warning));
    s.diagnostic('Aspect ' + aspect + '; larger edge cuts ' + amounts.map(amount => (amount * 100).toFixed(3) + '%').join(', ') + '.');
  });

  await t.test('N5 · independently compare parent/frame and ink extents across all reference documents', async s => {
    for (const document of [firstRun, 'demo', partsDoc]) {
      const scene = app.store.get(document).scene;
      const counts = [];
      for (const { id: frame } of frames(document)) {
        const geometry = await measure(scene, frame);
        const texts = Object.entries(geometry).filter(([id, value]) =>
          scene.nodes[id].type === 'text' && value.visible && value.ink?.w && value.ink?.h);
        const exceeded = texts.flatMap(([id, value]) => {
          const parent = scene.nodes[id].parent ?? frame;
          const ink = /** @type {Box} */ (value.ink);
          const amount = Math.max(protrusion(ink, geometry[parent].bounds), protrusion(ink, geometry[frame].box));
          return amount >= 1 ? [id] : [];
        });
        const { findings } = await check(document, ['text_overflow'], { frame });
        assert.deepEqual(findings.map(finding => finding.nodes[0]).sort(), exceeded.sort(), frame);
        counts.push(exceeded.length + '/' + texts.length);
      }
      s.diagnostic(scene.document.name + ': ' + counts.join(', ') + ' overflowing text nodes.');
    }
  });
});
