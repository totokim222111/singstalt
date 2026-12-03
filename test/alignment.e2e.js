import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { contains, layoutRules } from '../core/scene.js';
import { startServer } from '../server/index.js';
import { call, callJson, connect, exactMismatch, syntheticSample } from './fixtures.js';

/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {{document:{id:string},frame:{id:string},viewer:string}} Created */
/** @typedef {import('../core/scene.js').Geometry & {id:string}} Measured */
/** @typedef {{results:Measured[],refs:Record<string,string>,adjusted:Array<{field:string,from:number,to:number}>}} Applied */
/** @typedef {{rule:string,nodes:string[],measured:object}} Finding */
/** @typedef {{findings:Finding[],fixed:Finding[],summary:{counts:Record<string,number>},batch:string|null}} Layout */

const firstRun = 'd-0a2c2c19-27a8-4802';
const evidence = process.env.SINGSTALT_ALIGNMENT_EVIDENCE === '1';
const geometryRules = ['near_edge', 'uneven_gap', 'unequal_padding', 'size_mismatch'];
const photo = resolve('test/fixtures/coffee/photo-main.png');

/** @param {string} ref @param {Record<string,unknown>} props */
const createNode = (ref, props) => ({ op: 'create', ref, node: { name: ref, ...props } });
/** @param {string} ref @param {number} x @param {number} y @param {number} w @param {number} h @param {Record<string,unknown>} [props] */
const rect = (ref, x, y, w, h, props) => createNode(ref, { type: 'rect', x, y, w, h, ...props });
/** @param {string} ref @param {number} x @param {number} y @param {string} text @param {number} size @param {Record<string,unknown>} [props] */
const textNode = (ref, x, y, text, size, props) => createNode(ref, { type: 'text', x, y, text, size, ...props });
/** @param {string} id @param {Record<string,unknown>} props */
const update = (id, props) => ({ op: 'update', id, props });
/** @param {number[]} values */
const range = values => Math.max(...values) - Math.min(...values);

/** @param {Buffer} png */
async function rgb(png) {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, ...info,
    at: (/** @type {number} */ x, /** @type {number} */ y) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)] };
}

/** @param {Buffer} before @param {Buffer} after @param {Box[]} marked */
async function layoutEvidence(before, after, marked) {
  const { width, height } = await sharp(before).metadata();
  const guides = marked.map(({ x, y, w, h }) =>
    '<rect x="' + (x - 3) + '" y="' + (y - 3) + '" width="' + (w + 6) + '" height="' + (h + 6) +
    '" fill="none" stroke="#ba3d2d" stroke-width="2" stroke-dasharray="5 3"/>').join('');
  const overlay = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '">' + guides + '</svg>');
  const left = await sharp(before).composite([{ input: overlay }]).png().toBuffer();
  const total = width * 2 + 12;
  const headings = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="' + total + '" height="38">' +
    '<text x="16" y="25" fill="#222a24" font-family="Arial" font-size="16">Before</text>' +
    '<text x="' + (width + 28) + '" y="25" fill="#222a24" font-family="Arial" font-size="16">After</text></svg>');
  await sharp({ create: { width: total, height: height + 38, channels: 3, background: '#e9ede7' } })
    .composite([{ input: left, left: 0, top: 38 }, { input: after, left: width + 12, top: 38 }, { input: headings, left: 0, top: 0 }])
    .png().toFile(resolve('evidence/check-layout.png'));
}

test('Singstalt alignment, layout checks and paint', { timeout: 110000 }, async t => {
  const localData = resolve('evidence');
  await mkdir(localData, { recursive: true });
  const temp = await mkdtemp(join(localData, 'e2e-alignment-'));
  const dataDir = join(temp, 'documents');
  await cp(resolve('test/fixtures/first-run'), join(dataDir, firstRun), { recursive: true });
  const app = await startServer({ port: 0, dataDir });
  t.after(async () => {
    await app.close();
    assert(resolve(temp).startsWith(localData + sep));
    await rm(temp, { recursive: true, force: true });
  });
  const client = await connect(app.origin);
  t.after(() => client.close());
  const chrome = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(() => chrome.close());

  /** @param {string} name @param {Record<string,unknown>} [props] */
  const create = async (name, props) => /** @type {Created} */ (await callJson(client, 'create_document',
    { name, width: 640, height: 420, unit: 1, ...props }));
  /** @param {string} document @param {unknown[]} ops */
  const apply = async (document, ops) => /** @type {Applied} */ (await callJson(client, 'apply_ops', { document, ops }));
  /** @param {string} document @param {'align'|'distribute'|'match_size'} tool @param {string[]} ids @param {Record<string,unknown>} args */
  const arrange = async (document, tool, ids, args) => /** @type {{results:Measured[]}} */ (
    await callJson(client, tool, { document, ids, ...args })).results;
  /** @param {string} document @param {Record<string,unknown>} [args] */
  const check = async (document, args) => /** @type {Layout} */ (await callJson(client, 'check_layout', { document, ...args }));
  /** @param {string} document @param {Box} [region] */
  async function shot(document, region) {
    const reply = await call(client, 'screenshot', { document, region });
    const image = reply.content.find(item => item.type === 'image');
    assert(!reply.isError && image && image.mimeType === 'image/png', JSON.stringify(reply.structuredContent));
    return Buffer.from(image.data, 'base64');
  }
  /** @param {string} id @param {number} w @param {number} h */
  async function exported(id, w, h) {
    const { path } = /** @type {{path:string}} */ (await callJson(client, 'export_html', { document: id }));
    // Match the measurement viewport and capture clip so Chromium dithers both gradients on the same pixel grid.
    const page = await chrome.newPage({ viewport: { width: 1200, height: 800 } });
    try {
      await page.goto(pathToFileURL(path).href);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(Array.from(document.images, image => image.decode()));
      });
      const cdp = await page.context().newCDPSession(page);
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true,
        fromSurface: true, clip: { x: 0, y: 0, width: w, height: h, scale: 1 } });
      return Buffer.from(data, 'base64');
    } finally { await page.close(); }
  }

  await t.test('L1 · selection edge, parent center and one undo', async s => {
    const { document: { id } } = await create('선택 정렬');
    const built = await apply(id, [createNode('parent', { type: 'frame', x: 48, y: 48, w: 321, h: 256 }),
      ...[100, 102, 99].map((x, i) => rect('r' + i, x, 24 + i * 50, 41 + i * 4, 20, { parent: '$parent' }))]);
    const ids = built.results.slice(1).map(node => node.id);
    const original = built.results.slice(1).map(node => node.box.x);
    const aligned = await arrange(id, 'align', ids, { edge: 'left' });
    assert.deepEqual(aligned.map(({ box }) => box.x), [147, 147, 147]);
    await callJson(client, 'undo', { document: id });
    const restored = ids.map(node => app.store.get(id).scene.nodes[node].x + 48);
    assert.deepEqual(restored, original);
    const centered = await arrange(id, 'align', ids, { edge: 'centerX', to: 'parent' });
    const error = Math.max(...centered.map(({ box }) => Math.abs(box.x + box.w / 2 - 208.5)));
    assert(error <= 0.5);
    s.diagnostic(JSON.stringify({ left: aligned.map(({ box }) => box.x), undo: restored, centerError: error }));
  });

  await t.test('L2 · retain both ends or set an explicit 24px gap', async s => {
    const { document: { id } } = await create('간격 분배');
    const baseline = [40, 90, 147, 199];
    const made = await apply(id, baseline.map((x, i) => rect('r' + i, x, 60, 30, 30)));
    const ids = made.results.map(node => node.id);
    const even = await arrange(id, 'distribute', ids, { axis: 'x' });
    const fixed = await arrange(id, 'distribute', ids, { axis: 'x', gap: 24 });
    /** @param {Measured[]} nodes */
    const gaps = nodes => nodes.slice(1).map(({ box }, i) => box.x - nodes[i].box.x - nodes[i].box.w);
    assert.equal(even[0].box.x, baseline[0]);
    assert.equal(even.at(-1)?.box.x, baseline.at(-1));
    assert(range(gaps(even)) <= 1);
    assert.deepEqual(gaps(fixed), [24, 24, 24]);
    s.diagnostic(JSON.stringify({ ends: [even[0].box.x, even.at(-1)?.box.x], even: gaps(even), explicit: gaps(fixed) }));
  });

  await t.test('L3 · the modal button height is 44px', async s => {
    const { document: { id } } = await create('높이 맞춤');
    const built = await apply(id, [44, 46, 44, 45].map((h, i) => rect('button' + i, 40 + 100 * i, 60, 80, h)));
    const heights = (await arrange(id, 'match_size', built.results.map(node => node.id), { h: true })).map(({ box }) => box.h);
    assert.deepEqual(heights, [44, 44, 44, 44]);
    s.diagnostic(JSON.stringify({ heights }));
  });

  await t.test('L4 · align text by visible ink to text and a button face', async s => {
    const { document: { id } } = await create('잉크 정렬');
    const built = await apply(id, [textNode('small', 49, 48, 'Alpha', 16), textNode('medium', 62, 90, 'Boreal', 29),
      textNode('large', 55, 146, 'Tide', 46), rect('button', 260, 210, 170, 52, { fill: '#e6ede7' }),
      textNode('label', 280, 220, 'View details', 16)]);
    const aligned = await arrange(id, 'align', built.results.slice(0, 3).map(node => node.id), { edge: 'left', by: 'ink' });
    const left = aligned.map(node => node.ink?.x ?? Infinity);
    assert(range(left) <= 1);
    const { button, label } = built.refs;
    await arrange(id, 'align', [label], { edge: 'centerX', to: button, by: 'ink' });
    const [centered] = await arrange(id, 'align', [label], { edge: 'centerY', to: button, by: 'ink' });
    const ink = centered.ink;
    assert(ink);
    const x = Math.abs((ink.x - 260) - (430 - ink.x - ink.w));
    const y = Math.abs((ink.y - 210) - (262 - ink.y - ink.h));
    assert(x <= 1 && y <= 1);
    s.diagnostic(JSON.stringify({ left, xPaddingDifference: x, yPaddingDifference: y }));
  });

  const { document: { id: cards } } = await create('Field notes', { width: 796, height: 394,
    grid: { columns: 3, margin: 32, gutter: 24 }, tokens: { colors: {
      page: '#f4f6f1', paper: '#ffffff', ink: '#182921', muted: '#4c5c53', accent: '#285746'
    } } });
  const cardOps = [
    update('root', { fill: '$page' }),
    ...['Field notes', 'Routes', 'About'].map((text, i) => textNode('nav' + i, 32 + i * 96, 34, text, 14,
      { w: 72, color: '$ink', weight: 600 })),
    rect('divider', 32, 72, 732, 1, { fill: '$muted' })
  ];
  for (const [i, [title, ...lines]] of [
    ['Pine Ridge', 'Loop through tall pines', '5.8 km ridge loop', 'Moderate terrain'],
    ['Salt Marsh', 'Follow the tidal flats', '3.2 km coastal trail', 'Easy terrain'],
    ['Stone Creek', 'Walk beside the river', '7.4 km river route', 'Steep climbs']
  ].entries()) {
    const x = 32 + i * 252;
    cardOps.push(rect('card' + i, x, 100, 228, 260, { fill: '$paper', radius: 4 }),
      textNode('title' + i, x + 24, 126, title, 28, { color: '$ink', weight: 650 }),
      ...lines.map((line, j) => textNode('body' + i + j, x + 24, 180 + j * 26, line, 16, { w: 180, color: '$muted' })),
      createNode('button' + i, { type: 'frame', x: x + 24, y: 292, w: 144, h: 44, fill: '$accent', radius: 3 }),
      textNode('label' + i, 36, 12, 'View route', 14, { parent: '$button' + i, color: '$paper', weight: 650 }));
  }
  const { refs } = await apply(cards, cardOps);
  await arrange(cards, 'align', [refs.label0, refs.label1, refs.label2], { edge: 'centerX', to: 'parent', by: 'ink' });
  await arrange(cards, 'align', [refs.label0, refs.label1, refs.label2], { edge: 'centerY', to: 'parent', by: 'ink' });
  const pristine = await shot(cards);
  const cleanCards = await check(cards);
  /** @type {Buffer} */
  let skewed;
  /** @type {Finding[]} */
  let found = [];
  /** @type {Box[]} */
  let marked = [];

  await t.test('L5 · six planted defects are attributed to their nodes', async s => {
    const nodes = app.store.get(cards).scene.nodes;
    const built = await apply(cards, [
      update(refs.body01, { x: nodes[refs.body01].x + 2 }),
      update(refs.nav2, { x: nodes[refs.nav2].x + 3 }),
      update(refs.button1, { h: 46 }),
      update(refs.label0, { y: nodes[refs.label0].y + 3 }),
      update(refs.card1, { x: nodes[refs.card1].x + 2 }),
      update(refs.button2, { fill: '#2b5746' })
    ]);
    marked = built.results.map(item => item.ink ?? item.box);
    skewed = await shot(cards);
    found = (await check(cards)).findings;
    const expected = { near_edge: 'body01', uneven_gap: 'nav2', size_mismatch: 'button1',
      unequal_padding: 'label0', off_grid: 'card1', off_token: 'button2' };
    s.diagnostic(JSON.stringify(found.map(({ rule, nodes, measured }) => ({
      rule, refs: nodes.map(id => Object.keys(refs).find(key => refs[key] === id)), measured }))));
    for (const [rule, ref] of Object.entries(expected)) {
      assert(found.some(finding => finding.rule === rule && finding.nodes.includes(refs[ref])), rule + ': ' + ref);
    }
    assert.equal(found.filter(finding => Object.hasOwn(expected, finding.rule)).length >= 6, true);
  });

  await t.test('L6 · one repair batch, a clean rerun and at most 0.5% pixel mismatch', async s => {
    const before = app.store.get(cards).batches.length;
    const fixed = await check(cards, { fix: true });
    const after = await check(cards);
    const repaired = await shot(cards);
    const mismatch = await exactMismatch(pristine, repaired);
    s.diagnostic(JSON.stringify({ fixed: fixed.fixed.length, remaining: after.findings, mismatch }));
    assert.equal(app.store.get(cards).batches.length, before + 1);
    assert.equal(after.findings.filter(finding => finding.rule !== 'too_many_sizes').length, 0);
    assert.equal(fixed.findings.filter(finding => finding.rule !== 'too_many_sizes').length, 0);
    assert(mismatch <= 0.005);
    if (evidence) await layoutEvidence(skewed, repaired, marked);
    await callJson(client, 'undo', { document: cards });
    assert.equal(await exactMismatch(skewed, await shot(cards)), 0);
  });

  await t.test('L7 · clean cards, ten parts and deliberate 16px/32px gaps', async s => {
    const { document: { id } } = await create('부품 10종', { kit: 'neutral', width: 1120, height: 876 });
    /** @param {string} part @param {number} x @param {number} y @param {object} props @param {object} [extra] */
    const part = (part, x, y, props, extra) => createNode(part, { type: 'part', part, x, y, props, ...extra });
    const chart = { values: [12, 24, 18, 32], labels: ['Jan', 'Feb', 'Mar', 'Apr'], ticks: [0, 20, 40], w: 312 };
    const built = await apply(id, [
      part('button', 40, 88, { label: '원두 확인', icon: 'coffee' }),
      part('input', 216, 68, { label: '원두 검색', placeholder: '산지 또는 로스터', w: 284 }),
      part('switch', 540, 96, { on: true, label: '재고 있음' }),
      part('tabs', 40, 148, { items: ['전체', '필터', '에스프레소'], active: 1 }),
      part('table', 40, 216, { columns: [{ title: '로스터' }, { title: '원두' }, { title: '가격', align: 'right' }],
        rows: [['가을', '콜롬비아', '12,000'], ['새벽', '케냐', '14,000'], ['계절', '에티오피아', '18,000']], w: 688 }),
      part('bar-chart', 40, 524, { ...chart, highlight: 2 }),
      part('line-chart', 384, 524, chart),
      part('phone-frame', 768, 76, { w: 312, h: 704 })
    ]);
    const screen = app.store.get(id).scene.children[built.refs['phone-frame']][0];
    await apply(id, [part('status-bar', 0, 0, { time: '9:41' }, { parent: screen, w: 296 }),
      part('tab-bar', 0, 628, { items: [{ icon: 'house', label: '홈' }, { icon: 'coffee', label: '원두' },
        { icon: 'bookmark', label: '저장' }], active: 1 }, { parent: screen, w: 296 })]);
    const deliberate = (await create('의도한 간격')).document.id;
    await apply(deliberate, [40, 96, 168].map((x, i) => rect('r' + i, x, 80, 40, 40)));
    const results = [cleanCards.findings.filter(finding => geometryRules.includes(finding.rule)),
      (await check(id, { rules: geometryRules })).findings, (await check(deliberate, { rules: geometryRules })).findings];
    s.diagnostic(JSON.stringify(results.map((findings, i) => findings.map(finding => ({ ...finding,
      names: i === 1 ? finding.nodes.map(node => app.store.get(id).scene.nodes[node].name) : [] })))));
    assert.deepEqual(results.map(items => items.length), [0, 0, 0]);
  });

  await t.test('L8 · a rule-specific opt-out and five vs. six type sizes', async s => {
    const { document: { id } } = await create('검사 제외와 글자 크기');
    const built = await apply(id, [
      rect('one', 40, 30, 80, 32), rect('two', 40, 79, 80, 32), rect('ignored', 42, 128, 80, 32,
        { layoutIgnore: ['near_edge'] }), ...[12, 16, 20, 24, 30].map((size, i) => textNode('t' + i, 250, 30 + 45 * i, 'Journal', size))
    ]);
    const rules = ['near_edge', 'too_many_sizes'];
    const five = (await check(id, { rules })).findings;
    assert.equal(five.length, 0);
    await apply(id, [textNode('six', 250, 255, 'Journal', 36)]);
    const six = (await check(id, { rules })).findings;
    assert.deepEqual(six.map(finding => finding.rule), ['too_many_sizes']);
    await apply(id, [update(built.refs.ignored, { layoutIgnore: [] })]);
    assert((await check(id, { rules })).findings.some(finding => finding.rule === 'near_edge' && finding.nodes.includes(built.refs.ignored)));
    await apply(id, [update(built.refs.t4, { size: 25 })]);
    const close = (await check(id, { rules: ['too_many_sizes'] })).findings;
    assert(close.length === 1 && 'close' in close[0].measured && Array.isArray(close[0].measured.close));
    assert.deepEqual(close[0].measured.close, [24, 25]);
    s.diagnostic(JSON.stringify({ five: five.length, six: six.length, ignoredNearEdge: 0, close: close[0].measured.close }));
  });

  await t.test('L9 · unit 1 keeps x=101, unit 8 snaps to 104, and tokens change only later placement', async s => {
    const one = (await create('1px unit')).document.id, eight = (await create('8px unit', { unit: 8 })).document.id;
    const small = await apply(one, [rect('r', 101, 40, 80, 40)]);
    const large = await apply(eight, [rect('r', 101, 40, 80, 40)]);
    assert.equal(small.results[0].box.x, 101);
    assert.equal(large.results[0].box.x, 104);
    assert(large.adjusted.some(item => item.field === 'x' && item.from === 101 && item.to === 104));
    const changed = await apply(one, [{ op: 'tokens', set: { unit: 8 } }, rect('next', 101, 120, 80, 40)]);
    assert.equal(changed.results[1].box.x, 104);
    assert.equal(app.store.get(one).scene.nodes[small.refs.r].x, 101);
    const gridDoc = (await create('Fractional grid', { preset: 'mobile', width: 392, unit: 4,
      grid: { columns: 4, margin: 20, gutter: 15 } })).document.id;
    await apply(gridDoc, [createNode('grid-item', { type: 'rect', col: 2, span: 2, h: 48 })]);
    assert.equal((await check(gridDoc, { rules: ['off_grid'] })).findings.length, 0);
    const guide = await call(client, 'get_guide', { topic: 'nodes' });
    assert(guide.content[0]?.type === 'text');
    for (const field of ['rotation', 'layoutIgnore', 'unit', 'linear', 'radial']) assert(guide.content[0].text.includes(field));
    s.diagnostic(JSON.stringify({ one: 101, eight: 104, updatedUnit: 8, adjusted: large.adjusted }));
  });

  const paint = (await create('Roaster notes', { width: 640, height: 400 })).document.id;
  await t.test('L10 · rotated text ink stands vertically inside bounds and exports', async s => {
    const output = await apply(paint, [update('root', { fill: '#f4f6f1' }),
      textNode('vertical', 16, 176, 'ROASTER NOTES', 26, { rotation: -90, weight: 700, color: '#152c23' })]);
    const { box, bounds } = output.results[1];
    const image = await rgb(await shot(paint));
    const points = [];
    for (let y = 0; y < image.height; y++) for (let x = 0; x < 140; x++) {
      if (image.data[(y * image.width + x) * 3] < 160) points.push({ x, y });
    }
    assert(points.length);
    const xs = points.map(point => point.x), ys = points.map(point => point.y);
    const ink = { x: Math.min(...xs), y: Math.min(...ys), w: range(xs) + 1, h: range(ys) + 1 };
    const mismatch = await exactMismatch(await shot(paint), await exported(paint, 640, 400));
    assert(ink.h > ink.w && box.w > box.h);
    assert(contains(bounds, ink));
    assert(mismatch <= 0.005);
    s.diagnostic(JSON.stringify({ box, bounds, pixels: ink, mismatch }));
  });

  await t.test('L11 · gradient endpoints, midpoint, radial falloff and HTML parity', async s => {
    const linear = { type: 'linear', angle: 180, stops: [{ at: 0, color: '#b6d1b8' }, { at: 1, color: '#16201a' }] };
    const radial = { type: 'radial', cx: 0.5, cy: 0.5, r: 0.5, stops: [{ at: 0, color: '#dce7b5' }, { at: 1, color: '#283e30' }] };
    const gradient = await apply(paint, [
      createNode('woodland', { type: 'image', x: 154, y: 34, w: 438, h: 204, path: photo }),
      rect('shade', 154, 34, 438, 204, { fill: { type: 'linear', angle: 180,
        stops: [{ at: 0, color: 'rgba(0,0,0,0)' }, { at: 1, color: '#16201a' }] } }),
      textNode('caption', 174, 189, 'Coffee in the shade', 24, { color: '#ffffff', weight: 650 }),
      rect('linear', 154, 260, 204, 106, { fill: linear }),
      rect('radial', 384, 260, 208, 106, { fill: radial })
    ]);
    const png = await shot(paint);
    const pixels = await rgb(png);
    const expected = [[182, 209, 184], [22, 32, 26], [220, 231, 181], [40, 62, 48]];
    const actual = [pixels.at(250, 260), pixels.at(250, 365), pixels.at(487, 312), pixels.at(487, 365)];
    const errors = actual.map((value, i) => Math.max(...value.map((channel, j) => Math.abs(channel - expected[i][j]))));
    const mid = pixels.at(250, 313);
    assert(errors.every(error => error <= 3));
    assert(mid.every((value, i) => value > actual[1][i] && value < actual[0][i]));
    assert(gradient.results.every(result => result.bounds));
    assert.deepEqual(pixels.at(300, 20), [244, 246, 241]);
    assert.deepEqual(pixels.at(300, 249), [244, 246, 241]);
    const mismatch = await exactMismatch(png, await exported(paint, 640, 400));
    if (evidence) await writeFile(resolve('evidence/rotation-gradient.png'), png);
    s.diagnostic(JSON.stringify({ actual, maxChannelErrors: errors, midpoint: mid, mismatch }));
    assert(mismatch <= 0.005);
  });

  await t.test('L12 · update inherits an ink anchor and can override it', async s => {
    const { document: { id } } = await create('잉크 기준 이동', { unit: 4 });
    const [initial] = (await apply(id, [textNode('text', 104, 60, 'Tidal notes', 34, { anchor: 'ink' })])).results;
    const [moved] = (await apply(id, [update(initial.id, { x: 112 })])).results;
    const dx = (moved.ink?.x ?? 0) - (initial.ink?.x ?? 0);
    assert(Math.abs(dx - 8) <= 1);
    const [boxAnchored] = (await apply(id, [update(initial.id, { x: 120, anchor: 'box' })])).results;
    assert.equal(boxAnchored.box.x, 120);
    s.diagnostic(JSON.stringify({ dx, explicitBox: boxAnchored.box.x }));
  });

  await t.test('L13 · partial same-aspect sample warns and full registration does not', async s => {
    const { document: { id } } = await create('시안 영역', { width: 1536, height: 1024 });
    const path = join(temp, 'sample.png');
    await syntheticSample(path);
    const partial = await callJson(client, 'set_sample', { document: id, path, region: { x: 0, y: 0, w: 1536, h: 1024 } });
    assert.equal(partial.warning, 'region_is_partial');
    assert.match(String(partial.suggestion), /region/);
    assert.deepEqual([partial.width, partial.height], [1536, 1024]);
    const complete = await callJson(client, 'set_sample', { document: id, path });
    assert.equal(complete.warning, undefined);
    assert.deepEqual([complete.width, complete.height], [3072, 2048]);
    s.diagnostic(JSON.stringify({ area: 0.25, partial: partial.warning, complete: Boolean(complete.warning) }));
  });

  await t.test('L14 · alignment animates through intermediate screen positions', async s => {
    const made = await create('정렬 재생');
    const id = made.document.id;
    const { refs } = await apply(id, [rect('stationary', 48, 64, 56, 32, { fill: '#192c24' }),
      rect('moving', 320, 132, 56, 32, { fill: '#2a5a47' })]);
    const page = await chrome.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference' });
    try {
      await page.goto(made.viewer);
      await page.locator('.sg-scene [data-node-id="' + refs.moving + '"]').waitFor();
      await page.waitForFunction(() => !document.querySelector('.sg-outline:not([hidden])'));
      const positions = page.evaluate(({ moving, stationary }) => new Promise((resolve, reject) => {
        /** @type {number[]} */
        const seen = [];
        const start = performance.now();
        function sample() {
          const scene = document.querySelector('.sg-scene')?.shadowRoot;
          const first = scene?.querySelector('[data-node-id="' + stationary + '"]');
          const second = scene?.querySelector('[data-node-id="' + moving + '"]');
          if (first && second) {
            const x = second.getBoundingClientRect().left - first.getBoundingClientRect().left;
            if (!seen.length || Math.abs(x - seen[seen.length - 1]) > 0.1) seen.push(x);
            if (seen.length > 1 && Math.abs(x) < 0.1) { resolve(seen); return; }
          }
          if (performance.now() - start > 5000) reject(new Error('Animation samples: ' + seen.join(', ')));
          else requestAnimationFrame(sample);
        }
        requestAnimationFrame(sample);
      }), refs);
      await arrange(id, 'align', [refs.stationary, refs.moving], { edge: 'left' });
      const samples = /** @type {number[]} */ (await positions);
      assert(samples.length >= 3 && samples.slice(1, -1).some(value => value > 0 && value < samples[0]));
      s.diagnostic(JSON.stringify({ positions: samples }));
    } finally { await page.close(); }
  });

  await t.test('compare reports a clear image perimeter and leaves continuous imagery unmatched', async s => {
    const { document: { id } } = await create('사진 경계', { width: 320, height: 200 });
    const asset = join(temp, 'photo.png');
    await sharp({ create: { width: 100, height: 64, channels: 3, background: '#264730' } }).png().toFile(asset);
    const { refs } = await apply(id, [
      createNode('boxed', { type: 'image', x: 32, y: 56, w: 100, h: 64, path: asset }),
      createNode('unbounded', { type: 'image', x: 172, y: 52, w: 100, h: 64, path: asset })
    ]);
    const sample = join(temp, 'perimeters.png');
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200">' +
      '<defs><linearGradient id="g"><stop stop-color="#75937b"/><stop offset="1" stop-color="#a1a66f"/></linearGradient></defs>' +
      '<rect width="320" height="200" fill="url(#g)"/><rect x="35" y="54" width="100" height="64" fill="#264730"/></svg>');
    await sharp(svg).png().toFile(sample);
    await callJson(client, 'set_sample', { document: id, path: sample });
    const result = /** @type {{nodes:Array<{id:string,dx:number,dy:number,dw:number,dh:number}>,unmatched:string[]}} */ (
      await callJson(client, 'compare', { document: id }));
    const positioned = result.nodes.find(node => node.id === refs.boxed);
    assert(positioned);
    assert.deepEqual([positioned.dx, positioned.dy, positioned.dw, positioned.dh], [3, -2, 0, 0]);
    assert(result.unmatched.includes(refs.unbounded) && !result.nodes.some(node => node.id === refs.unbounded));
    s.diagnostic(JSON.stringify({ dx: positioned.dx, dy: positioned.dy, unmatched: result.unmatched.length }));
  });

  await t.test('first-run fixture reports each rule for each saved frame', async s => {
    const saved = app.store.get(firstRun);
    const raw = await readFile(join(saved.dir, 'ops.jsonl'));
    const total = Object.fromEntries(layoutRules.map(rule => [rule, 0]));
    for (const frame of Object.values(saved.scene.nodes).filter(node => node.parent === null)) {
      const result = await check(firstRun, { frame: frame.id });
      for (const rule of layoutRules) total[rule] += result.summary.counts[rule];
      s.diagnostic(JSON.stringify({ frame: frame.name, counts: result.summary.counts }));
    }
    s.diagnostic(JSON.stringify({ firstRun: total }));
    assert.deepEqual(await readFile(join(saved.dir, 'ops.jsonl')), raw);
  });
});
