import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { startServer } from '../server/index.js';
import { assetSets } from '../server/icons.js';
import { fontList } from '../server/fonts.js';
import { call, callJson, connect, exactMismatch } from './fixtures.js';

/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {import('@modelcontextprotocol/sdk/client/index.js').Client} Client */
/** @typedef {{id:string,box:Box,ink:Box,nodes?:Array<{id:string,box:Box,ink?:Box}>}} Result */
/** @typedef {{refs:Record<string,string>,results:Result[],warnings:Array<{type:string}>}} Applied */
/** @typedef {{document:import('../core/scene.js').DocumentInfo,frame:import('../core/scene.js').SceneNode}} Created */

/** @param {Client} client @param {string} tool @param {Record<string,unknown>} args */
async function picture(client, tool, args) {
  const result = await call(client, tool, args);
  assert(!result.isError, JSON.stringify(result.structuredContent ?? result.content));
  const image = result.content.find(item => item.type === 'image');
  assert(image && image.mimeType === 'image/png');
  return { png: Buffer.from(image.data, 'base64'), meta: result.structuredContent };
}

/** @param {Buffer} png @param {Box} area */
async function crop(png, { x, y, w, h }) {
  return sharp(png).extract({ left: x, top: y, width: w, height: h }).png().toBuffer();
}

/** @param {Buffer} png @param {number} x @param {number} y */
async function pixel(png, x, y) {
  const bytes = await sharp(png).removeAlpha().extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer();
  return '#' + bytes.toString('hex');
}

/** @param {Buffer} png @param {Box} area */
async function inkPixels(png, area) {
  const { data, info } = await sharp(await crop(png, area)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let ink = 0;
  for (let i = 0; i < data.length; i += info.channels) if (Math.min(data[i], data[i + 1], data[i + 2]) < 200) ink++;
  return ink;
}

const phrase = '이번 달 원두는 로스터가 고릅니다 Brewletter 2026';
const samples = ['Espresso', 'Filter', 'Decaf', 'Cold brew'];
const columns = [{ title: '원두', w: 164 }, { title: '산지', w: 122 }, { title: '재고', align: 'right' },
  { title: '판매', align: 'right' }, { title: '단가', align: 'right' }];
const rows = [
  ['La Esperanza', 'Colombia', 14, 32, 18000], ['Kochere', 'Ethiopia', 8, 21, 23000],
  ['Nyeri', 'Kenya', 12, 17, 24500], ['Sítio São José', 'Brazil', 24, 11, 16500], ['Las Flores', 'Guatemala', 16, 25, 19800]
];
const chart = { w: 344, h: 228, values: [10, 20, 30, 40], labels: samples, ticks: [0, 10, 20, 30, 40] };

/** @param {string} part @param {string} ref @param {number} x @param {number} y @param {Record<string,unknown>} props @param {Record<string,unknown>} [extra] */
function makePart(part, ref, x, y, props, extra = {}) {
  return { op: 'create', ref, node: { type: 'part', part, x, y, props, ...extra } };
}

test('Singstalt fonts, assets, parts and kits', { timeout: 100000 }, async t => {
  const local = resolve('evidence');
  await mkdir(local, { recursive: true });
  const temp = await mkdtemp(join(local, 'e2e-library-'));
  const kitsDir = join(temp, 'kits');
  await mkdir(kitsDir);
  await copyFile('kits/neutral.json', join(kitsDir, 'neutral.json'));
  await writeFile(join(kitsDir, 'invalid.json'), JSON.stringify({ id: 'invalid' }));
  const neutral = JSON.parse(await readFile(join(kitsDir, 'neutral.json'), 'utf8'));
  await writeFile(join(kitsDir, 'missing-font.json'), JSON.stringify({ ...neutral, id: 'missing-font',
    fonts: { ...neutral.fonts, body: 'Missing font' } }));
  const start = performance.now();
  const app = await startServer({ port: 0, dataDir: join(temp, 'documents'), kitsDir });
  t.diagnostic('Server start (HTTP and measure ready): ' + (performance.now() - start).toFixed(1) + 'ms');
  const client = await connect(app.origin);
  const chrome = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(async () => {
    await client.close();
    await chrome.close();
    await app.close();
    await rm(temp, { recursive: true, force: true });
  });
  const evidence = process.env.SINGSTALT_EVIDENCE === '1';
  if (evidence) await mkdir('evidence', { recursive: true });
  const available = fontList.filter(font => !font.unavailable);
  /** @param {string} name @param {Record<string,unknown>} [dimensions] */
  const create = async (name, dimensions = { width: 800, height: 500 }) =>
    (await callJson(client, 'create_document', { name, ...dimensions }));
  /** @param {string} document @param {unknown[]} ops @returns {Promise<Applied>} */
  const apply = (document, ops) => callJson(client, 'apply_ops', { document, ops });
  /** @param {string} document */
  const shot = async document => (await picture(client, 'screenshot', { document })).png;
  /** @param {string} document @param {string} [suffix] */
  async function viewer(document, suffix = '') {
    const page = await chrome.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(app.origin + '/d/' + document + suffix);
    await page.locator('.sg-scene [data-node-id="root"]').waitFor();
    return page;
  }
  const { document: { id: typography } } = /** @type {Created} */ (await create('Typography'));

  await t.test('G1 · every listed available face loads and changes advance width', async s => {
    const page = await chrome.newPage();
    try {
      await page.goto(app.origin + '/measure');
      const readings = await page.evaluate(async families => {
        const path = '/viewer/fonts.js';
        const { loadFont } = /** @type {typeof import('../viewer/fonts.js')} */ (await import(path));
        const context = /** @type {CanvasRenderingContext2D} */ (document.createElement('canvas').getContext('2d'));
        const sample = '가나다 Abc 123';
        context.font = '36px monospace';
        const fallback = context.measureText(sample).width;
        return Promise.all(families.map(async family => {
          await loadFont(family, 400, sample);
          const name = ['Pretendard', 'Noto Serif KR', 'JetBrains Mono'].includes(family) ? family + ' Variable' : family;
          const spec = '36px ' + JSON.stringify(name);
          const check = document.fonts.check(spec, sample);
          context.font = spec + ', monospace';
          return { family, check, delta: context.measureText(sample).width - fallback };
        }));
      }, available.map(font => font.family));
      const failed = readings.filter(({ check, delta }) => !check || Math.abs(delta) < 1e-4);
      s.diagnostic(fontList.length + ' catalog, ' + available.length + ' served, ' + readings.filter(row => row.check).length +
        ' check true; min advance difference ' + Math.min(...readings.map(row => Math.abs(row.delta))).toFixed(3) + 'px');
      assert.deepEqual(failed, []);
      assert.equal(fontList.length, 68);
    } finally { await page.close(); }
  });

  await t.test('G2 · viewer downloads only the two scene families and its UI fonts', async s => {
    await apply(typography, ['Inter', 'Fraunces'].map((font, index) => ({ op: 'create',
      node: { type: 'text', text: 'Brewletter 2026', font, y: index * 56, size: 32 } })));
    const page = await chrome.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      const urls = new Set();
      page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (path.endsWith('.woff2')) urls.add(path);
      });
      const start = performance.now();
      await page.goto(app.origin + '/d/' + typography);
      await page.locator('.sg-scene [data-node-type="text"]').last().waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const elapsed = performance.now() - start;
      assert.deepEqual([...new Set([...urls].map(path => path.split('/')[2]))].sort(),
        ['fraunces', 'inter', 'jetbrains-mono', 'noto-serif-kr', 'wanted-sans']);
      s.diagnostic([...urls].join(', ') + '; first ready canvas ' + elapsed.toFixed(1) + 'ms');
    } finally { await page.close(); }
  });

  await t.test('G3 · first-use and repeated ink geometry agree', async s => {
    const node = { type: 'text', font: 'Hahmlet', size: 41, text: '가나다 Abc 123', x: 24, y: 160 };
    const first = await apply(typography, [{ op: 'create', node }]);
    const second = await apply(typography, [{ op: 'create', node: { ...node, y: 220 } }]);
    const a = first.results[0].ink.w, b = second.results[0].ink.w;
    s.diagnostic(a + 'px vs ' + b + 'px');
    assert(Math.abs(a - b) <= 1);
  });

  await t.test('G4 · unknown family gives three alternatives and Korean serifs are searchable', async s => {
    const error = await call(client, 'apply_ops', { document: typography, ops: [{ op: 'create',
      node: { type: 'text', text: 'Sample', font: 'Pretendrd' } }] });
    assert(error.isError);
    const suggestion = String(error.structuredContent?.error).split('가까운 글꼴: ')[1]?.split(', ');
    assert.equal(suggestion?.length, 3);
    assert(suggestion?.includes('Pretendard'));
    const { fonts } = await callJson(client, 'search_fonts', { script: 'korean', class: 'high-contrast-serif' });
    assert(Array.isArray(fonts) && fonts.length > 0);
    s.diagnostic(suggestion.join(', ') + '; ' + fonts.map(font => font.family).join(', '));
  });

  await t.test('G5 · font preview has distinct ink on each row', async s => {
    const fonts = ['Hahmlet', 'Jua', 'Pretendard'].map(font => ({ font }));
    const { png, meta } = await picture(client, 'preview_fonts', { document: typography, text: phrase, fonts, size: 28 });
    const { rows } = /** @type {{rows:Box[]}} */ (meta);
    assert.equal(rows.length, fonts.length);
    const raster = await sharp(png).metadata();
    assert.equal(raster.format, 'png');
    const inks = await Promise.all(rows.map(row => inkPixels(png, row)));
    assert(inks.every(value => value > 0));
    const rasters = await Promise.all(rows.map(async row => {
      const { data } = await sharp(await crop(png, row)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      return data.filter((_, i) => i % 3 === 0).map(value => Number(value < 200));
    }));
    assert.equal(new Set(rasters.map(data => Buffer.from(data).toString('base64'))).size, fonts.length);
    s.diagnostic(raster.width + '×' + raster.height + '; row ink ' + inks.join('/'));
    if (evidence) {
      for (const script of ['korean', 'latin']) {
        const annotated = available.filter(font => (font.scripts.includes('korean') ? 'korean' : 'latin') === script)
          .map(font => ({ font: font.family, label: font.family + ' · ' + font.class }));
        const { png } = await app.service.serial(() => app.service.previewFonts(phrase, annotated, 26));
        await writeFile('evidence/fonts-' + script + '.png', png);
      }
    }
  });

  await t.test('G6 · icon search spans sets, finds Korea, and each preview cell has visible art', async s => {
    const { icons } = await callJson(client, 'search_icons', { query: 'coffee' });
    assert(Array.isArray(icons));
    const sets = [...new Set(icons.map(icon => icon.set))];
    assert(sets.length >= 2);
    const { icons: flags } = await callJson(client, 'search_icons', { query: 'kr', kind: 'flags' });
    assert(Array.isArray(flags) && flags.some(flag => flag.set === 'flag' && /^kr(?:-|$)/.test(flag.name)));
    const { png, meta } = await picture(client, 'preview_icons', { items: icons.map(({ set, name }) => ({ set, name })) });
    const { cells } = /** @type {{cells:Box[]}} */ (meta);
    assert.equal(cells.length, icons.length);
    const inks = await Promise.all(cells.map(cell => inkPixels(png, { x: cell.x + 5, y: cell.y + 5, w: cell.w - 10, h: cell.h - 30 })));
    assert(inks.every(count => count > 0));
    s.diagnostic(sets.join(', ') + '; ' + cells.length + ' painted cells; ' + flags[0].name);
    if (evidence) await writeFile('evidence/icons-coffee.png', png);
  });

  await t.test('G7 · cross-set render and standalone export match, with used licenses', async s => {
    const { document: { id } } = /** @type {Created} */ (await create('Assets'));
    const icons = [
      { set: 'tabler', name: 'coffee' }, { set: 'logos', name: 'javascript' }, { set: 'fluent-emoji-flat', name: 'hot-beverage' }
    ];
    await apply(id, [...icons.map((icon, i) => ({ op: 'create', node: { type: 'icon', ...icon, x: 40 + 100 * i, y: 40,
      w: 64, h: 64, color: '#168448', strokeWidth: 1.5 } })), { op: 'create',
      node: { type: 'text', text: '가나다 Coffee', font: 'Hahmlet', size: 28, x: 40, y: 120 } }]);
    const expected = await shot(id);
    assert((await Promise.all(icons.map((_, i) => inkPixels(expected, { x: 40 + 100 * i, y: 40, w: 64, h: 64 })))).every(n => n > 0));
    const { path, url } = /** @type {{path:string,url:string}} */ (await callJson(client, 'export_html', { document: id }));
    const page = await chrome.newPage({ viewport: { width: 800, height: 500 } });
    try {
      await page.goto(pathToFileURL(path).href);
      await page.evaluate(() => document.fonts.ready.then(() => true));
      assert.equal(await page.locator('svg').count(), 3);
      const mismatch = await exactMismatch(expected, await page.screenshot());
      assert(mismatch <= 0.005);
      const res = await fetch(app.origin + url.replace('index.html', 'LICENSES.txt'));
      assert.equal(res.status, 200);
      const licenses = await res.text();
      for (const word of ['Hahmlet', 'Tabler', 'SVG Logos', 'Fluent Emoji Flat']) assert(licenses.includes(word));
      const fontFolders = await readdir(join(resolve(path, '..'), 'fonts'));
      assert.deepEqual(fontFolders, ['hahmlet']);
      s.diagnostic('pixel mismatch ' + (mismatch * 100).toFixed(5) + '%; ' + licenses.trim().split('\n').length + ' licenses');
    } finally { await page.close(); }
  });

  const { document: { id: parts } } = /** @type {Created} */ (await create('Brewletter parts', { kit: 'neutral', width: 1120, height: 876 }));
  /** @type {Applied} */
  let built;
  await t.test('G8 · ten parts expand, a button hugs its edited label, and each part is one operation', async s => {
    built = await apply(parts, [
      makePart('button', 'button', 40, 88, { label: '원두 확인', icon: 'coffee' }),
      makePart('input', 'input', 216, 68, { label: '원두 검색', placeholder: '산지 또는 로스터', w: 284 }),
      makePart('switch', 'switch', 540, 96, { on: true, label: '재고 있음' }),
      makePart('tabs', 'tabs', 40, 148, { items: ['전체', '필터', '에스프레소'], active: 1 }),
      makePart('table', 'table', 40, 216, { columns, rows, w: 688, numericFont: 'JetBrains Mono' }),
      makePart('bar-chart', 'bars', 40, 524, { ...chart, highlight: 2 }),
      makePart('line-chart', 'line', 384, 524, chart),
      makePart('phone-frame', 'phone', 768, 76, { w: 312, h: 704 })
    ]);
    const screen = built.results[7].nodes?.[1].id;
    assert(screen);
    const other = await apply(parts, [
      makePart('status-bar', 'status', 0, 0, { time: '9:41' }, { parent: screen, w: 296 }),
      makePart('tab-bar', 'tab', 0, 628, { items: [{ icon: 'house', label: '홈' },
        { icon: 'coffee', label: '원두' }, { icon: 'bookmark', label: '저장' }], active: 1 }, { parent: screen, w: 296 })
    ]);
    const tree = await call(client, 'get_tree', { document: parts });
    assert(!tree.isError && tree.content[0].type === 'text');
    for (const op of [...built.results, ...other.results]) {
      assert(op.nodes && op.nodes.length > 1);
      for (const node of op.nodes) assert(tree.content[0].text.includes(node.id));
    }
    const label = built.results[0].nodes?.at(-1)?.id;
    assert(label);
    const edit = await apply(parts, [{ op: 'update', id: label, props: { text: '신규 원두 확인하기' } }]);
    const scene = app.store.get(parts).scene;
    const doc = await viewer(parts);
    try {
      const after = await doc.locator('[data-node-id="' + built.refs.button + '"]').evaluate(el => parseFloat(getComputedStyle(el).width));
      assert(after > built.results[0].box.w);
      assert(!edit.warnings.some(warning => warning.type === 'text_overflow'));
      assert.equal(app.store.get(parts).batches.slice(0, 2).flatMap(batch => batch.ops).length, 10);
      assert.equal(Object.values(scene.nodes).filter(node => node.name === 'Phone frame').length, 1);
      s.diagnostic('10 parts and 10 logged ops; button ' + built.results[0].box.w + ' → ' + after + 'px; 0 text_overflow');
    } finally { await doc.close(); }
    const { document: { id: playback } } = /** @type {Created} */ (await create('Part replay'));
    const live = await viewer(playback, '/live');
    try {
      const observed = live.evaluate(() => new Promise((resolve, reject) => {
        /** @type {Array<{id:string,at:number}>} */
        const appearances = [];
        const started = performance.now();
        const timer = window.setInterval(() => {
          const shadow = document.querySelector('.sg-scene')?.shadowRoot;
          for (const element of shadow?.querySelectorAll('[data-node-type="icon"],[data-node-type="text"]') ?? []) {
            const id = element.getAttribute('data-node-id') ?? '';
            if (!appearances.some(row => row.id === id) && getComputedStyle(element).visibility === 'visible') {
              appearances.push({ id, at: performance.now() });
            }
          }
          if (appearances.length === 2 || performance.now() - started > 3000) {
            clearInterval(timer);
            if (appearances.length === 2) resolve(appearances);
            else reject(new Error('두 부품 자식이 재생 시간 안에 나타나지 않았습니다.'));
          }
        }, 8);
      }));
      const result = await apply(playback, [makePart('button', 'button', 40, 40, { label: '확인', icon: 'coffee' })]);
      const order = /** @type {Array<{id:string,at:number}>} */ (await observed);
      assert.deepEqual(order.map(row => row.id), result.results[0].nodes?.slice(1).map(node => node.id));
      const delta = order[1].at - order[0].at;
      assert(delta >= 40 && delta <= 120, 'part child interval: ' + delta + 'ms');
      s.diagnostic('1× child reveal interval ' + delta.toFixed(1) + 'ms');
    } finally { await live.close(); }
    if (evidence) {
      await apply(parts, [
        { op: 'create', node: { type: 'text', text: 'Brewletter · 원두 재고', font: 'Pretendard', size: 29, weight: 700, color: '$ink', x: 40, y: 20 } },
        { op: 'create', node: { type: 'text', text: '로스팅별 판매량', size: 16, weight: 600, color: '$ink', x: 40, y: 492 } },
        { op: 'create', node: { type: 'text', text: '로스팅별 주문 추이', size: 16, weight: 600, color: '$ink', x: 392, y: 492 } },
        { op: 'create', node: { type: 'text', text: 'Brewletter', size: 30, weight: 700, color: '$ink', parent: screen, x: 20, y: 68 } },
        { op: 'create', node: { type: 'text', text: '이번 달 원두', size: 18, weight: 600, color: '$ink', parent: screen, x: 20, y: 120 } },
        { op: 'create', node: { type: 'text', text: 'La Esperanza\nColombia · 18,000원\n\nKochere\nEthiopia · 23,000원\n\nNyeri\nKenya · 24,500원', size: 16,
          lineHeight: 24, color: '$muted', parent: screen, x: 20, y: 164 } }
      ]);
      await writeFile('evidence/parts.png', await shot(parts));
    }
  });

  await t.test('G9 · five table rows align and bar heights are proportional', async s => {
    const scene = app.store.get(parts).scene;
    const cells = built.results[4].nodes ?? [];
    const measured = [2, 3, 4].map(column => rows.map((row, i) => {
      const container = scene.children[built.refs.table].filter(id => scene.nodes[id].name.startsWith('Row '))[i];
      const id = scene.children[scene.children[container][column]][0];
      const result = cells.find(cell => cell.id === id);
      assert(result?.ink);
      assert.equal(scene.nodes[id].text, String(row[column]));
      assert.equal(scene.nodes[id].align, 'right');
      return { right: result.box.x + result.box.w, inkRight: result.ink.x + result.ink.w, top: result.box.y };
    }));
    const spread = (/** @type {number[]} */ values) => Math.max(...values) - Math.min(...values);
    const boxSpread = Math.max(...measured.map(column => spread(column.map(box => box.right))));
    const inkSpread = Math.max(...measured.map(column => spread(column.map(box => box.inkRight))));
    const spacing = measured.flatMap(column => column.slice(1).map((box, i) => box.top - column[i].top));
    const gapSpread = spread(spacing);
    const bars = (built.results[5].nodes ?? []).filter(node => scene.nodes[node.id].type === 'rect' && scene.nodes[node.id].name.startsWith('Bar '));
    assert.equal(bars.length, chart.values.length);
    const errors = bars.map(({ box }, i) => Math.abs(box.h - bars[3].box.h * chart.values[i] / 40));
    s.diagnostic('box / ink right spread ' + boxSpread + ' / ' + inkSpread + 'px; row spacing ' +
      spacing[0] + 'px; bar error ' + Math.max(...errors) + 'px');
    assert(boxSpread <= 1 && inkSpread <= 1 && gapSpread <= 1);
    assert(Math.max(...errors) <= 1);
  });

  await t.test('G10 · three instances track the source, retain overrides and can detach', async s => {
    const { document: { id } } = /** @type {Created} */ (await create('Components'));
    const source = await apply(id, [
      { op: 'create', ref: 'card', node: { type: 'frame', fill: '#a9bfa9', x: 24, y: 24, w: 140, h: 80 } },
      { op: 'create', ref: 'label', node: { type: 'text', parent: '$card', text: 'Original', x: 16, y: 20 } },
      { op: 'create', ref: 'glyph', node: { type: 'icon', name: 'house', parent: '$card', x: 104, y: 44 } }
    ]);
    await callJson(client, 'define_component', { document: id, node: source.refs.card, name: 'Card',
      props: [{ name: 'label', node: source.refs.label, field: 'text' },
        { name: 'glyph', node: source.refs.glyph, field: 'name' }] });
    const instances = await apply(id, [184, 344, 504].map((x, i) => ({ op: 'create', ref: 'copy' + i,
      node: { type: 'instance', component: 'Card', overrides: { label: 'Custom ' + i, glyph: 'coffee' }, x, y: 24 } })));
    const at = [28, 188, 348, 508];
    async function colors() {
      const png = await shot(id);
      return Promise.all(at.map(x => pixel(png, x, 28)));
    }
    assert.deepEqual(await colors(), at.map(() => '#a9bfa9'));
    await apply(id, [{ op: 'update', id: source.refs.card, props: { fill: '#903020' } },
      { op: 'update', id: source.refs.label, props: { text: 'Updated' } },
      { op: 'update', id: source.refs.glyph, props: { set: 'tabler', name: 'home' } }]);
    assert.deepEqual(await colors(), at.map(() => '#903020'));
    const current = app.store.get(id).scene;
    const variants = Object.values(current.nodes).filter(node => node.type === 'icon' && node.instance?.source === source.refs.glyph);
    assert.equal(variants.length, 3);
    assert(variants.every(node => node.name === 'coffee' && node.set === 'tabler' && node.icon?.body));
    const tree = await call(client, 'get_tree', { document: id });
    assert(tree.content[0].type === 'text');
    assert.equal(tree.content[0].text.match(/instance of Card/g)?.length, 4);
    for (let i = 0; i < 3; i++) assert(tree.content[0].text.includes('Custom ' + i));
    const exported = /** @type {{path:string}} */ (await callJson(client, 'export_html', { document: id }));
    const html = await readFile(exported.path, 'utf8');
    assert.equal(new Set(html.match(/class="sg-component-[^"]+"/g)).size, 1);
    assert.equal(html.match(/class="sg-component-[^"]+"/g)?.length, 4);
    await callJson(client, 'detach_instance', { document: id, node: instances.refs.copy1 });
    await apply(id, [{ op: 'update', id: source.refs.card, props: { fill: '#3480a0' } }]);
    assert.deepEqual(await colors(), ['#3480a0', '#3480a0', '#903020', '#3480a0']);
    s.diagnostic('3 copies updated; 3 labels retained; detached sample stayed #903020');
  });

  await t.test('G11 · neutral seeds variables and mobile grid and malformed kit is skipped', async s => {
    const kit = /** @type {import('../server/kits.js').Kit} */ (await callJson(client, 'get_kit', { kit: 'neutral' }));
    const result = /** @type {Created} */ (await create('Mobile with kit', { kit: 'neutral', preset: 'mobile' }));
    assert.deepEqual(result.document.tokens.colors, kit.colors);
    assert.deepEqual(result.document.tokens.numbers, kit.numbers);
    assert.deepEqual(result.document.fontRoles, kit.fonts);
    assert.equal(result.document.tokens.unit, 2);
    assert.deepEqual(Reflect.get(result, 'adjusted'), [{ field: 'unit', from: kit.numbers.unit, to: 2 }]);
    assert.deepEqual(result.frame.grid, kit.grid.mobile);
    const { kits } = /** @type {{kits:Array<{id:string}>}} */ (await callJson(client, 'list_kits'));
    assert.deepEqual(kits.map(kit => kit.id), ['neutral']);
    s.diagnostic('neutral mobile ' + JSON.stringify(result.frame.grid) + '; invalid file skipped');
  });

  await t.test('G12 · prompt regions are inside the image and share one mobile scale', async s => {
    const kit = /** @type {import('../server/kits.js').Kit} */ (await callJson(client, 'get_kit', { kit: 'neutral' }));
    const { prompt, size, regions } = /** @type {{prompt:string,size:string,regions:Array<Box&{frame:string}>}} */ (
      await callJson(client, 'compose_sample_prompt', { kit: 'neutral', frames: ['Home','Beans','Bag'].map(name => ({ name, preset: 'mobile' })),
        product: 'Brewletter', copy: 'Browse coffee', imagery: 'Roasted beans' }));
    assert.equal(size, '3072x2048');
    assert.equal(regions.length, 3);
    for (const [i, box] of regions.entries()) {
      assert(box.x > 0 && box.y > 0 && box.x + box.w < 3072 && box.y + box.h < 2048);
      assert(Math.abs((box.w / box.h) / (390 / 844) - 1) <= 0.01);
      assert.equal(box.w, regions[0].w);
      assert.equal(box.h, regions[0].h);
      if (i) assert(box.x > regions[i - 1].x + regions[i - 1].w);
    }
    assert(!prompt.includes('{{'));
    for (const family of Object.values(kit.fonts)) {
      const font = fontList.find(entry => entry.family === family);
      assert(font && prompt.includes(font.promptPhrase));
    }
    for (const hex of Object.values(kit.colors)) assert(prompt.includes(hex));
    const { size: portrait } = await callJson(client, 'compose_sample_prompt', { kit: 'neutral',
      frames: [{ name: 'Home', preset: 'mobile' }], product: 'Brewletter', copy: '' });
    assert.equal(portrait, '2048x3072');
    s.diagnostic(size + '; ' + regions[0].w + '×' + regions[0].h + ' per screen at x=' + regions.map(box => box.x).join(','));
  });

  await t.test('G13 · detects actual shifted frame bounds and crops inward to target aspect', async s => {
    const boxes = [{ x: 104, y: 48, w: 300, h: 600 }, { x: 443, y: 72, w: 300, h: 600 }, { x: 821, y: 55, w: 300, h: 600 }];
    const filepath = join(temp, 'shifted.png');
    await sharp({ create: { width: 1280, height: 720, channels: 3, background: '#e9e4dd' } })
      .composite(await Promise.all(boxes.map(async (box, i) => ({ left: box.x, top: box.y,
        input: await sharp({ create: { width: box.w, height: box.h, channels: 3, background: ['#29403b','#ffffff','#467595'][i] } }).png().toBuffer() }))))
      .png().toFile(filepath);
    const { regions } = /** @type {{regions:Box[]}} */ (await callJson(client, 'detect_sample_frames', { path: filepath, count: 3 }));
    const errors = regions.flatMap((box, i) => /** @type {const} */ (['x','y','w','h']).map(key => Math.abs(box[key] - boxes[i][key])));
    assert.equal(regions.length, 3);
    assert(Math.max(...errors) <= 2);
    const aspect = 390 / 844;
    const cropped = /** @type {{regions:Array<Box&{trimmed:{left:number,right:number,top:number,bottom:number}}>}} */ (
      await callJson(client, 'detect_sample_frames', { path: filepath, count: 3, background: '#e9e4dd', aspect })).regions;
    const error = Math.max(...cropped.map(box => Math.abs(box.w / box.h / aspect - 1)));
    assert(error <= 0.01);
    for (const [i, box] of cropped.entries()) assert.deepEqual(
      [box.w + box.trimmed.left + box.trimmed.right, box.h + box.trimmed.top + box.trimmed.bottom], [boxes[i].w, boxes[i].h]);
    s.diagnostic('max edge error ' + Math.max(...errors) + 'px; aspect error ' + (error * 100).toFixed(4) + '%');
  });

  await t.test('G14 · guide returns on-disk topic and names valid topics in errors', async s => {
    const guide = await call(client, 'get_guide', { topic: 'measure' });
    assert(guide.content[0].type === 'text');
    assert.equal(guide.content[0].text, await readFile('server/guide/measure.md', 'utf8'));
    const invalid = await call(client, 'get_guide', { topic: 'unknown' });
    assert(invalid.isError);
    assert.match(String(invalid.structuredContent?.error), /start, measure, structure, kit/);
    s.diagnostic('measure bytes match; all 4 topics listed');
  });

  await t.test('G15 · requests are live-only and tilt changes the stage transform', async s => {
    const live = await viewer(typography, '/live?tilt=1');
    try {
      const text = '원두 선택 화면을 만들어 주세요.';
      const flat = await viewer(typography);
      try {
        await callJson(client, 'set_request', { document: typography, text, author: 'roaster' });
        await live.locator('.sg-request').waitFor({ state: 'visible' });
        assert.equal(await live.locator('.sg-request').textContent(), '@roaster ' + text);
        assert.equal(await flat.locator('.sg-request').count(), 0);
        assert.equal(await live.locator('.sg-stage').getAttribute('data-tilt'), '1');
        const matrix = await live.locator('.sg-stage').evaluate(stage => getComputedStyle(stage).transform);
        assert(matrix.startsWith('matrix3d('));
        assert.equal(await flat.locator('.sg-stage').evaluate(stage => getComputedStyle(stage).transform), 'none');
        await callJson(client, 'set_request', { document: typography, text: '' });
        await live.locator('.sg-request').waitFor({ state: 'hidden' });
        s.diagnostic('live request shown and cleared; 3D matrix with tilt, none by default');
      } finally { await flat.close(); }
    } finally { await live.close(); }
  });

  t.diagnostic(assetSets.map(set => set.id + ':' + set.count).join(' '));
});
