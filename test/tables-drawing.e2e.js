import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { loadDemo, resolveEarlierRefs } from '../examples/demo.js';
import { startServer } from '../server/index.js';
import { call, callJson, connect, exactMismatch } from './fixtures.js';

/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {import('../core/scene.js').Geometry & {id:string}} Measured */
/** @typedef {{document:{id:string},frame:{id:string},viewer:string,live:string}} Created */
/** @typedef {{results:Array<Measured & {nodes?:Measured[]}>,refs:Record<string,string>}} Applied */
/** @typedef {ReturnType<typeof import('../server/table-sample.js').sampleTable>} TableLayout */

const fixture = resolve('test/fixtures/first-run');
const firstRun = 'd-0a2c2c19-27a8-4802';
const settlement = 'f-59abb877-bd9f-4f7a';
const consoleSource = resolve('test/fixtures/console/sample.png');
const consoleRegion = { x: 244, y: 725, w: 928, h: 267 };
const tableRows = [
  ['로스터리', '원두', '수량', '상태', '도착 예정'],
  ['볕 로스터스', '에티오피아 구지 함벨라', '412', '로스팅 완료', '12.10'],
  ['서촌 커피공방', '콜롬비아 우일라', '286', '포장 중', '12.11'],
  ['온수동 로스터리', '케냐 니에리 AA', '254', '로스팅 중', '12.12'],
  ['파도 커피', '과테말라 안티구아', '198', '로스팅 완료', '12.10'],
  ['묵호 로스팅랩', '브라질 세하도', '134', '지연 위험', '12.14']
];
const evidence = process.env.SINGSTALT_TABLE_EVIDENCE === '1' || process.env.SINGSTALT_WRITE_EVIDENCE === '1';

/** @param {Box} actual @param {Box} expected */
function edgeError(actual, expected) {
  return Math.max(Math.abs(actual.x - expected.x), Math.abs(actual.y - expected.y),
    Math.abs(actual.x + actual.w - expected.x - expected.w), Math.abs(actual.y + actual.h - expected.y - expected.h));
}

/** @param {Buffer} png */
async function pixels(png) {
  const { data, info } = await sharp(png).flatten({ background: '#fff' }).toColourspace('srgb').removeAlpha()
    .raw().toBuffer({ resolveWithObject: true });
  return (/** @type {number} */ x, /** @type {number} */ y) =>
    '#' + data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3).toString('hex');
}

/** @param {string} name @param {Buffer} a @param {Buffer} b */
async function pair(name, a, b) {
  const [left, right] = await Promise.all([a, b].map(png => sharp(png).metadata()));
  await sharp({ create: { width: left.width + right.width + 12, height: Math.max(left.height, right.height), channels: 3,
    background: '#e3e3e3' } }).composite([{ input: a, top: 0, left: 0 }, { input: b, top: 0, left: left.width + 12 }])
    .png().toFile(join('evidence', name));
}

/** @param {string} part @param {Record<string,unknown>} props @param {number} [x] @param {number} [y] @param {string} [ref] */
function makePart(part, props, x, y, ref = part) {
  return { op: 'create', ref, node: { type: 'part', part, props, x, y } };
}

test('Singstalt table, drawing and isolated viewer', { timeout: 180000 }, async t => {
  await mkdir('evidence', { recursive: true });
  const temp = await mkdtemp(resolve('evidence/e2e-tables-'));
  const dataDir = join(temp, 'documents');
  /** @type {Awaited<ReturnType<typeof startServer>> | undefined} */
  let server;
  /** @type {Awaited<ReturnType<typeof connect>> | undefined} */
  let connection;
  /** @type {import('playwright-core').Browser | undefined} */
  let browser;
  t.after(async () => {
    await browser?.close();
    await connection?.close();
    await server?.close();
    await rm(temp, { recursive: true, force: true });
  });
  if (evidence) await mkdir('evidence', { recursive: true });
  await cp(fixture, join(dataDir, firstRun), { recursive: true,
    filter: path => !['sample-v1.png', 'regions.json'].includes(basename(path)) });
  const app = server = await startServer({ port: 0, dataDir });
  const client = connection = await connect(app.origin);
  const chrome = browser = await chromium.launch({ channel: 'chrome', headless: true });

  /** @param {string} name @param {number} [width] @param {number} [height] */
  const create = (name, width = 480, height = 400) => /** @type {Promise<Created>} */ (
    callJson(client, 'create_document', { name, width, height, kit: 'neutral' }));
  /** @param {string} document @param {unknown[]} ops */
  const apply = (document, ops) => /** @type {Promise<Applied>} */ (callJson(client, 'apply_ops', { document, ops }));
  /** @param {string} document @param {Record<string,unknown>} [args] */
  async function shot(document, args = {}) {
    const result = await call(client, 'screenshot', { document, ...args });
    const image = result.content.find(item => item.type === 'image');
    assert(image?.type === 'image', JSON.stringify(result.content));
    return Buffer.from(image.data, 'base64');
  }
  /** @param {string} document @param {Box} region @param {string} [frame] */
  const sampleTable = (document, region, frame) => /** @type {Promise<TableLayout>} */ (
    callJson(client, 'sample_table', { document, frame, region }));

  const demo = await loadDemo();
  const { document: { id: demoDoc } } = await app.service.createDocument(demo.document, { id: 'demo', speed: 2 });
  await callJson(client, 'set_sample', { document: demoDoc, path: demo.sample });
  const refs = new Map();
  for (const batch of demo.batches) {
    const result = await apply(demoDoc, resolveEarlierRefs(batch.ops, refs));
    for (const [ref, id] of Object.entries(result.refs)) refs.set('$' + ref, id);
  }
  const { document: { id: partsDoc } } = await create('10 parts', 1120, 880);
  const chart = { values: [2, 3, 4], labels: ['월', '화', '수'], ticks: [0, 2, 4], w: 240, h: 132 };
  await apply(partsDoc, [
    makePart('button', { label: '원두 확인', icon: 'coffee' }, 24, 24),
    makePart('input', { label: '원두 검색', placeholder: '산지 또는 로스터', w: 284 }, 200, 24),
    makePart('switch', { on: true, label: '재고 있음' }, 520, 24),
    makePart('tabs', { items: ['전체', '필터', '에스프레소'], active: 1 }, 24, 100),
    makePart('table', { columns: [{ title: '이름' }, { title: '가격' }], rows: [['원두', 11500], ['주문', 4950]], w: 360 }, 24, 172),
    makePart('bar-chart', chart, 24, 320), makePart('line-chart', chart, 300, 320),
    makePart('status-bar', { time: '9:41' }, 24, 516),
    makePart('tab-bar', { items: [{ icon: 'home', label: '홈' }, { icon: 'coffee', label: '원두' }], active: 0 }, 24, 568),
    makePart('phone-frame', { w: 280, h: 696 }, 812, 24)
  ]);

  /** @type {Array<{id:string,canonical:Measured[]}>} */
  const cases = [];
  for (const id of [firstRun, demoDoc, partsDoc]) {
    const scene = app.store.get(id).scene;
    const ids = Object.keys(scene.nodes);
    /** @type {Measured[]} */
    const canonical = [];
    for (let i = 0; i < ids.length; i += 40) {
      const { results } = await apply(id, ids.slice(i, i + 40).map(id => ({ op: 'update', id, props: {} })));
      canonical.push(...results);
    }
    assert.equal(canonical.length, ids.length);
    cases.push({ id, canonical });
  }
  const badCSS = 'body, body * { font-variant-numeric: tabular-nums; letter-spacing: 1px; word-spacing: 4px; ' +
    'text-transform: uppercase; line-height: 3; } div { padding: 3px; border: 2px solid red; }';

  for (const inject of [false, true]) {
    await t.test(inject ? 'K2 · even broad app CSS cannot affect boxes or text line counts' :
      'K1 · canonical boxes and line counts across both viewer modes and three device scales', async s => {
      let checked = 0, maxError = 0, maxLineError = 0;
      const errors = [];
      for (const dpr of [1, 1.5, 2]) {
        const page = await chrome.newPage({ viewport: { width: 1450, height: 1000 }, deviceScaleFactor: dpr });
        try {
          for (const { id, canonical } of cases) for (const mode of ['', '/live']) {
            await page.goto(app.origin + '/d/' + id + mode);
            await page.waitForFunction(count => [...document.querySelectorAll('.sg-scene')].reduce((sum, host) =>
              sum + (host.shadowRoot?.querySelectorAll('[data-node-id]').length ?? 0), 0) === count, canonical.length);
            if (inject) await page.addStyleTag({ content: badCSS });
            const { nodes, scale } = await page.evaluate(async () => {
              await document.fonts.ready;
              const world = /** @type {Element} */ (document.querySelector('.sg-world'));
              const zoom = new DOMMatrixReadOnly(getComputedStyle(world).transform).a;
              const nodes = [...document.querySelectorAll('.sg-scene')].flatMap(host => {
                const root = host.shadowRoot?.querySelector('[data-node-id]')?.getBoundingClientRect();
                if (!root) return [];
                return Array.from(host.shadowRoot?.querySelectorAll('[data-node-id]') ?? [], element => {
                  const r = element.getBoundingClientRect();
                  const box = { x: (r.x - root.x) / zoom, y: (r.y - root.y) / zoom, w: r.width / zoom, h: r.height / zoom };
                  const step = Math.floor(parseFloat(getComputedStyle(element).lineHeight) * 64) / 64;
                  const lines = element.getAttribute('data-node-type') === 'text' ? Math.round(box.h / step) : undefined;
                  return { id: element.getAttribute('data-node-id'), box, lines };
                });
              });
              return { nodes, scale: devicePixelRatio };
            });
            assert.equal(scale, dpr);
            const wanted = new Map(canonical.map(item => [item.id, item]));
            assert.equal(nodes.length, wanted.size);
            for (const node of nodes) {
              const expected = wanted.get(node.id ?? '');
              assert(expected);
              const error = edgeError(node.box, expected.box);
              const lines = Math.abs((node.lines ?? 0) - (expected.lines ?? 0));
              checked++;
              maxError = Math.max(maxError, error);
              maxLineError = Math.max(maxLineError, lines);
              if (error > 0.5 || lines) errors.push({ id, mode, dpr, node: node.id, error, lines });
              if (node.id === 'n-7dad1b26-090b-43ee') assert.equal(node.lines, 1);
            }
          }
        } finally { await page.close(); }
      }
      s.diagnostic(checked + ' node readings; max edge error ' + maxError + 'px; max line difference ' + maxLineError);
      assert.deepEqual(errors.slice(0, 5), []);
    });
  }
  if (evidence) {
    const page = await chrome.newPage({ viewport: { width: 1090, height: 1100 } });
    try {
      await page.goto(app.origin + '/d/' + firstRun + '/live');
      const artboard = page.locator('.sg-canvas [data-node-id="' + settlement + '"]');
      await artboard.waitFor();
      await artboard.evaluate(async el => {
        await document.fonts.ready;
        const board = /** @type {HTMLElement} */ (el.getRootNode() instanceof ShadowRoot ?
          /** @type {ShadowRoot} */ (el.getRootNode()).host.parentElement : null);
        const world = /** @type {HTMLElement} */ (board.closest('.sg-world'));
        world.style.transition = 'none';
        world.style.transform = 'translate(' + (100 - board.offsetLeft) + 'px,' + (110 - board.offsetTop) + 'px) scale(1)';
        world.style.setProperty('--inverse-zoom', '1');
      });
      await pair('viewer-match.png', await artboard.screenshot({ animations: 'disabled' }),
        await shot(firstRun, { frame: settlement }));
    } finally { await page.close(); }
  }

  const { document: { id: consoleDoc } } = await create('Console', 1536, 1024);
  await callJson(client, 'set_sample', { document: consoleDoc, path: consoleSource });
  const layout = await sampleTable(consoleDoc, consoleRegion);
  await t.test('K3 · console rows, columns, alignments and measured rule centers', async s => {
    const page = await chrome.newPage({ viewport: { width: 1536, height: 1024 } });
    try {
      await page.goto(pathToFileURL(resolve('test/fixtures/console/index.html')).href);
      const target = await page.locator('table tr').evaluateAll(rows => rows.map(row => row.getBoundingClientRect().bottom - 0.5));
      const rules = layout.lines.filter(line => line.direction === 'horizontal').map(line => line.position);
      assert.equal(layout.rows.length, 6);
      assert.deepEqual(layout.columns.map(column => column.align), ['left', 'left', 'right', 'left', 'right']);
      assert.equal(rules.length, target.length);
      const errors = rules.map((y, i) => Math.abs(y - target[i]));
      s.diagnostic('5 columns, 6 rows, horizontal rule centers ' + rules.join(', ') + '; max recon error ' + Math.max(...errors));
      assert(Math.max(...errors) <= 3);
    } finally { await page.close(); }
  });
  await t.test('K4 · settlement sample rows and right-aligned distance and price', async s => {
    const layout = await sampleTable(firstRun, { x: 16, y: 255, w: 360, h: 230 }, settlement);
    assert.equal(layout.rows.length, 6);
    assert.deepEqual(layout.columns.map(column => column.align), ['left', 'right', 'right']);
    s.diagnostic('3 columns × 6 rows, ' + layout.columns.map(column => column.align).join('/'));
  });
  await t.test('K5 · passing through the sample layout fits editable ink and reduces regional mismatch', async s => {
    const compare = () => /** @type {Promise<{regionMismatch:number}>} */ (
      callJson(client, 'compare', { document: consoleDoc, region: consoleRegion }));
    const before = await compare();
    const made = await apply(consoleDoc, [makePart('table', { layout, rows: tableRows, rowFill: layout.rows.map(row => row.fill) })]);
    const scene = app.store.get(consoleDoc).scene;
    const texts = made.results[0].nodes?.filter(node => scene.nodes[node.id].type === 'text') ?? [];
    const lines = made.results[0].nodes?.filter(node => scene.nodes[node.id].type === 'line') ?? [];
    const measured = layout.cells.flat().map(cell => { assert(cell); return cell.ink; });
    const crop = await shot(consoleDoc, { region: consoleRegion });
    if (evidence) await pair('table-console.png',
      await sharp(consoleSource).extract({ left: consoleRegion.x * 2, top: consoleRegion.y * 2,
        width: consoleRegion.w * 2, height: consoleRegion.h * 2 }).resize(consoleRegion.w, consoleRegion.h).png().toBuffer(), crop);
    const after = await compare();
    assert.equal(texts.length, measured.length);
    assert.equal(lines.length, layout.lines.length);
    const inkError = Math.max(...texts.map(({ ink }, i) => { assert(ink); return edgeError(ink, measured[i]); }));
    const lineError = Math.max(...lines.map(({ box }, i) => edgeError(box, layout.lines[i])));
    const sampleFile = join(temp, 'drawn-console.png');
    await writeFile(sampleFile, await shot(consoleDoc));
    await callJson(client, 'set_sample', { document: consoleDoc, path: sampleFile });
    const rendered = await sampleTable(consoleDoc, consoleRegion);
    const raster = rendered.cells.flat();
    assert.equal(raster.length, measured.length);
    assert.equal(rendered.lines.length, layout.lines.length);
    const rasterError = Math.max(...raster.map((cell, i) => { assert(cell); return edgeError(cell.ink, measured[i]); }));
    const rasterLineError = Math.max(...rendered.lines.map((line, i) => Math.abs(line.position - layout.lines[i].position)));
    s.diagnostic('max DOM ink / raster ink / DOM rule / raster rule error ' + [inkError, rasterError, lineError, rasterLineError].join(' / ') +
      'px; compare ' + before.regionMismatch + ' → ' + after.regionMismatch);
    assert(inkError <= 4 && rasterError <= 4);
    assert(lineError <= 2 && rasterLineError <= 2);
    assert(after.regionMismatch < before.regionMismatch);
  });

  const specs = await create('Editable separator rows');
  const specDoc = specs.document.id;
  await t.test('K6 · each inter-row line is removable and a highlighted row paints its fill', async s => {
    const { results: [result] } = await apply(specDoc, [makePart('table', {
      columns: [{ title: 'Name', x: 12, w: 120 }, { title: 'Units', x: 148, w: 120, align: 'right' }],
      rows: [['Brewletter', 1], ['Singstalt', 12], ['Total', 13]], w: 320, lines: 'rows', lineColor: '#324252',
      rowHeight: [40, 36, 32], headerHeight: 28, highlight: { row: 1, fill: '#a2d9b3', weight: 650 }, rowWeights: [null, null, 700]
    }, 20, 24)]);
    const scene = app.store.get(specDoc).scene;
    const lines = result.nodes?.filter(node => scene.nodes[node.id].type === 'line') ?? [];
    assert.equal(lines.length, 3);
    const tree = (await call(client, 'get_tree', { document: specDoc })).content[0];
    assert(tree.type === 'text' && lines.every(line => tree.text.includes(line.id + ' line')));
    const before = await shot(specDoc);
    const pixel = await pixels(before);
    const row = result.nodes?.find(node => scene.nodes[node.id].fill === '#a2d9b3');
    assert(row);
    assert.equal(pixel(row.box.x + 4, row.box.y + 5), '#a2d9b3');
    const [removed, ...kept] = lines;
    await apply(specDoc, [{ op: 'delete', id: removed.id }]);
    const after = await shot(specDoc);
    const read = await pixels(after);
    assert(kept.every(({ box }) => read(box.x + 6, box.y) === '#324252'));
    assert.equal(pixel(removed.box.x + 6, removed.box.y), '#324252');
    assert.notEqual(read(removed.box.x + 6, removed.box.y), '#324252');
    assert.equal(await exactMismatch(before, after), removed.box.w * removed.box.h / (480 * 400));
    const all = await apply(specDoc, [makePart('table', { columns: [{ title: 'Name' }, { title: 'Units' }],
      rows: [['Brewletter', 1]], w: 320, lines: 'all', lineColor: '#324252' }, 20, 240)]);
    const grid = await pixels(await shot(specDoc));
    const { box } = all.results[0];
    for (let y = box.y; y < box.y + box.h; y++) assert.equal(grid(box.x + box.w / 2 - 1, y), '#324252');
    s.diagnostic('3 line nodes including header rule, 320 removed pixels, highlight #a2d9b3');
  });

  const drawing = await create('Drawing primitives', 540, 416);
  const drawingDoc = drawing.document.id;
  const drawn = await apply(drawingDoc, [
    { op: 'create', ref: 'solid', node: { type: 'line', x: 24, y: 20, length: 300, direction: 'horizontal',
      stroke: { color: '#163658', width: 1 } } },
    { op: 'create', ref: 'dashed', node: { type: 'line', x: 24, y: 34, length: 300, direction: 'horizontal',
      stroke: { color: '#163658', width: 1, dash: [4, 4] } } },
    { op: 'create', node: { type: 'line', x1: 336, y1: 18, x2: 360, y2: 44, stroke: { color: '#163658', width: 2 } } },
    { op: 'create', node: { type: 'line', x: 380, y: 20, length: 24, direction: 'vertical', stroke: { color: '#163658', width: 3 } } },
    { op: 'create', ref: 'border', node: { type: 'frame', x: 24, y: 64, w: 160, h: 60, fill: '#dceaf6',
      stroke: { color: '#26435b', width: 2, sides: ['bottom'] }, radius: [16, 16, 0, 0] } },
    { op: 'create', node: { type: 'frame', x: 208, y: 64, w: 132, h: 60, fill: '#f5f8fb', clip: true,
      stroke: { color: '#26435b', width: 1, sides: ['top'], dash: [6, 4] }, radius: [0, 0, 12, 12] } },
    { op: 'create', ref: 'underlined', node: { type: 'text', x: 24, y: 148, text: '정산 내역 보기', size: 30, color: '#182f44',
      decoration: 'underline', decorationColor: '#1848ab', underlineOffset: 6 } },
    makePart('list', { w: 336, size: 19, rowHeight: 52, lines: 'rows', lineColor: '#b3bfca', rows: [
      { left: '주유', right: '98,000원' }, { left: '보험·자동차세 월할', right: '120,500원' }, { left: '주차', right: '5,000원', sub: '11월 정산' }
    ] }, 24, 212)
  ]);
  const png = await shot(drawingDoc);
  const pixel = await pixels(png);
  if (evidence) await writeFile(join('evidence', 'drawing.png'), png);
  await t.test('K7 · list right values align and have two independent separators', s => {
    const scene = app.store.get(drawingDoc).scene;
    const children = drawn.results.at(-1)?.nodes ?? [];
    const right = children.filter(({ id }) => scene.nodes[id].type === 'text' && scene.nodes[id].align === 'right').map(({ ink }) => {
      assert(ink);
      return ink.x + ink.w;
    });
    const lines = children.filter(node => scene.nodes[node.id].type === 'line');
    assert.equal(right.length, 3);
    const spread = Math.max(...right) - Math.min(...right);
    assert(spread <= 1);
    assert.equal(lines.length, 2);
    assert(lines.every(({ box }) => pixel(box.x + 12, box.y) === '#b3bfca'));
    s.diagnostic('ink right-edge spread ' + spread + 'px and 2 drawn lines');
  });
  await t.test('K8 · 300×1px raster, exact 4-on/4-off run and 120ms directional playback', async s => {
    const solid = drawn.results[0].box, dash = drawn.results[1].box;
    assert.deepEqual([solid.w, solid.h], [300, 1]);
    for (let x = solid.x - 1; x <= solid.x + solid.w; x++) {
      const within = x >= solid.x && x < solid.x + solid.w;
      assert.equal(pixel(x, solid.y), within ? '#163658' : '#ffffff');
      assert.equal(pixel(x, solid.y - 1), '#ffffff');
      assert.equal(pixel(x, solid.y + 1), '#ffffff');
      assert.equal(pixel(x, dash.y), within && (x - dash.x) % 8 < 4 ? '#163658' : '#ffffff');
    }
    assert.equal(pixel(348, 31), '#163658');
    assert.deepEqual([379, 380, 381, 382, 383].map(x => pixel(x, 28)),
      ['#ffffff', '#163658', '#163658', '#163658', '#ffffff']);
    const replay = await create('Thin shape replay');
    const page = await chrome.newPage();
    try {
      await page.goto(replay.live);
      await page.locator('.sg-scene [data-node-id="root"]').waitFor();
      for (const node of [
        { type: 'line', x: 24, y: 24, length: 300, stroke: { color: '#163658', width: 1 } },
        { type: 'rect', x: 36, y: 36, w: 3, h: 120, fill: '#163658' }
      ]) {
        const animation = page.waitForFunction(type => {
          const shadow = document.querySelector('.sg-scene')?.shadowRoot;
          const element = shadow?.querySelector('[data-node-type="' + type + '"]');
          const effect = element?.getAnimations().find(animation => animation.effect instanceof KeyframeEffect &&
            animation.effect.getKeyframes()[0]?.clipPath)?.effect;
          if (!(effect instanceof KeyframeEffect)) return false;
          return { duration: effect.getTiming().duration, start: effect.getKeyframes()[0].clipPath };
        }, node.type, { timeout: 3500 });
        await apply(replay.document.id, [{ op: 'create', node }]);
        const timing = await (await animation).jsonValue();
        assert(timing && typeof timing.start === 'string');
        const sides = timing.start.match(/\d+(?:px|%)/g);
        assert(sides);
        const [top, right = top, bottom = top, left = right] = sides;
        assert.equal(timing.duration, 120);
        assert.deepEqual([top, right, bottom, left], node.type === 'line' ? ['0px', '100%', '0px', '0px'] : ['0px', '0px', '100%', '0px']);
      }
    } finally { await page.close(); }
    s.diagnostic('300 contiguous pixels × 1, 4/4 dash, 3px vertical stroke; line and thin rect reveal over 120ms');
  });
  await t.test('K9 · bottom-only stroke, top-only round corners and explicit frame dashes', s => {
    const { x, y, w, h } = drawn.results[4].box;
    assert.equal(pixel(x + w / 2, y + h - 1), '#26435b');
    for (const p of [[x + w / 2, y], [x, y + h / 2], [x + w - 1, y + h / 2]]) assert.equal(pixel(p[0], p[1]), '#dceaf6');
    assert.equal(pixel(x, y), '#ffffff');
    assert.equal(pixel(x + w - 1, y), '#ffffff');
    assert.equal(pixel(x, y + h - 1), '#26435b');
    assert.equal(pixel(x + w - 1, y + h - 1), '#26435b');
    const dashed = drawn.results[5].box;
    for (let i = 10; i < 110; i++) assert.equal(pixel(dashed.x + i, dashed.y), i % 10 < 6 ? '#26435b' : '#f5f8fb');
    s.diagnostic('bottom edge only, both top corners cleared, both bottom corners painted, rect dash 6/4');
  });
  /** @type {string} */
  let exportPath;
  await t.test('K10 · underline paints under the ink and is represented in exported HTML', async s => {
    const { ink } = drawn.results[6];
    assert(ink);
    const x = Math.floor(ink.x), y = Math.ceil(ink.y + ink.h);
    const bands = Array.from({ length: 16 }, (_, dy) =>
      Array.from({ length: Math.floor(ink.w) }, (_, dx) => pixel(x + dx, y + dy)).filter(color => color === '#1848ab').length);
    assert(Math.max(...bands) > ink.w / 2);
    const exported = await /** @type {Promise<{path:string}>} */ (callJson(client, 'export_html', { document: drawingDoc }));
    exportPath = exported.path;
    const html = await readFile(exportPath, 'utf8');
    assert.match(html, /text-decoration(?:-line)?:\s*underline/);
    assert.match(html, /border-bottom:/);
    s.diagnostic('underline pixels below ink ' + Math.max(...bands));
  });
  await t.test('K11 · drawing screenshot and exported HTML pixels match', async s => {
    const page = await chrome.newPage({ viewport: { width: 540, height: 416 } });
    try {
      await page.goto(pathToFileURL(exportPath).href);
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const mismatch = await exactMismatch(png, await page.screenshot());
      s.diagnostic('pixel mismatch ' + mismatch * 100 + '%');
      assert(mismatch <= 0.005);
    } finally { await page.close(); }
  });

  const viewerDoc = await create('Viewer labels');
  const wideName = '아트보드'.repeat(10);
  assert.equal(wideName.length, 40);
  for (const name of [wideName, '세 번째']) {
    await callJson(client, 'create_frame', { document: viewerDoc.document.id, name, width: 480, height: 400 });
  }
  const token = 'radiusForControlsAtLarge';
  assert.equal(token.length, 24);
  await apply(viewerDoc.document.id, [{ op: 'tokens', set: { numbers: { [token]: 6 } } }]);
  const desktop = await chrome.newPage({ viewport: { width: 800, height: 600 } });
  await desktop.goto(viewerDoc.viewer);
  await desktop.locator('.sg-canvas .sg-board-label').last().waitFor();
  await t.test('K12 · three narrow artboard labels stay inside their own widths', async s => {
    await desktop.getByRole('button', { name: '전체', exact: true }).click();
    await desktop.waitForFunction(() => !document.getAnimations().some(animation => animation.id === 'workspace-camera'));
    const boxes = await desktop.locator('.sg-board-label').evaluateAll(labels => labels.map(label => {
      const el = /** @type {HTMLElement} */ (label);
      const meta = /** @type {HTMLElement} */ (el.querySelector('.sg-board-meta'));
      const { x, y, width: w, height: h } = el.getBoundingClientRect();
      return { x, y, w, h, boardWidth: el.parentElement?.getBoundingClientRect().width ?? 0,
        clipped: meta.scrollWidth > meta.clientWidth, ellipsis: getComputedStyle(meta).textOverflow, text: meta.textContent };
    }));
    assert.equal(boxes.length, 6);
    assert(boxes.every(box => box.w <= box.boardWidth + 0.05));
    assert(boxes.some(box => box.text?.includes(wideName) && box.clipped && box.ellipsis === 'ellipsis'));
    const overlaps = boxes.flatMap((a, i) => boxes.slice(i + 1).filter(b =>
      a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h));
    assert.equal(overlaps.length, 0);
    s.diagnostic('6 labels, 0 overlaps; 40-character label ellipsized');
  });
  await t.test('K13 · 24-character token remains a single line and its value is right-aligned', async s => {
    const tokenLabel = desktop.locator('#tokens dt').filter({ hasText: token });
    const result = await tokenLabel.evaluate(element => {
      const style = getComputedStyle(element);
      const height = element.getBoundingClientRect().height - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) -
        parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth);
      return { height, line: parseFloat(style.lineHeight), ellipsis: style.textOverflow,
        valueAlign: getComputedStyle(/** @type {Element} */ (element.nextElementSibling)).textAlign };
    });
    assert.equal(result.height, result.line);
    assert.equal(result.ellipsis, 'ellipsis');
    assert.equal(result.valueAlign, 'right');
    s.diagnostic(result.height + 'px content / ' + result.line + 'px line-height');
  });
  await desktop.close();
  await t.test('K14 · table replay reveals complete rows in order', async s => {
    const replay = await create('Table replay');
    const page = await chrome.newPage();
    try {
      await page.goto(replay.live);
      await page.locator('.sg-scene [data-node-id="root"]').waitFor();
      const counts = page.evaluate(() => new Promise((resolve, reject) => {
        const stage = document.querySelector('.sg-scene')?.shadowRoot;
        const seen = /** @type {number[]} */ ([]);
        const start = performance.now();
        function frame() {
          const rows = stage?.querySelectorAll('[data-node-id="root"] > [data-node-type="frame"] > [data-node-type="frame"]:has([data-node-type="text"])');
          const shown = Array.from(rows ?? []).filter(row => getComputedStyle(row).visibility === 'visible');
          seen.push(shown.length);
          if (shown.length === 6) resolve(seen);
          else if (performance.now() - start > 3500) reject(new Error(JSON.stringify(seen)));
          else requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
      }));
      await apply(replay.document.id, [makePart('table', { columns: [{ title: 'Label' }, { title: 'Total' }], rows: [
        ['a', 1], ['b', 2], ['c', 3], ['d', 4], ['e', 5]
      ], lines: 'rows' }, 24, 24)]);
      const seen = /** @type {number[]} */ (await counts);
      const distinct = [...new Set(seen)];
      s.diagnostic('visible row counts ' + distinct.join(' → '));
      assert(distinct.filter(count => count > 0).length >= 3);
      assert(seen.every((count, i) => !i || count >= seen[i - 1]));
    } finally { await page.close(); }
  });
  await t.test('K15 · live template discovery, metadata removal, concept and original default', async s => {
    const key = 'e2e-' + randomUUID();
    const pathname = join('server', 'prompt-templates', key + '.md');
    const base = { kit: 'neutral', frames: [{ name: 'Screen', width: 1536, height: 1024 }], product: 'Operations', copy: 'Orders' };
    const concept = 'Emphasize the shipment deadlines beside the counts.';
    try {
      const initial = await /** @type {Promise<{prompt:string}>} */ (callJson(client, 'compose_sample_prompt', base));
      // 기본 틀의 문구는 바뀔 수 있다. 내용을 고정하지 않고 동작만 확인한다.
      assert(initial.prompt.length > 200 && !initial.prompt.includes('{{'));
      assert.deepEqual(await callJson(client, 'compose_sample_prompt', { ...base, template: 'default' }), initial);
      await writeFile(pathname, '<!-- 시험 -->\n{{product}}\n{{concept}}');
      const listing = await /** @type {Promise<{templates:Array<{id:string,description:string}>}>} */ (callJson(client, 'list_prompt_templates'));
      assert.deepEqual(listing.templates.find(item => item.id === key), { id: key, description: '시험' });
      const request = { ...base, template: key };
      const full = await callJson(client, 'compose_sample_prompt', { ...request, concept });
      assert.equal(full.prompt, 'Operations\n' + concept);
      const empty = await callJson(client, 'compose_sample_prompt', request);
      assert.equal(empty.prompt, 'Operations\n');
      const missing = await call(client, 'compose_sample_prompt', { ...request, template: 'missing' });
      assert(missing.isError && JSON.stringify(missing.structuredContent).includes(key));
      await writeFile(pathname, '<!-- 시험 -->\nReloaded {{concept}}');
      const updated = await callJson(client, 'compose_sample_prompt', { ...request, concept });
      assert.equal(updated.prompt, 'Reloaded ' + concept);
      assert.deepEqual(await callJson(client, 'compose_sample_prompt', base), initial);
      s.diagnostic('live file load and edit; default template unaffected by other templates');
    } finally { await rm(pathname, { force: true }); }
  });
});
