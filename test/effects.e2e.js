import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { startServer } from '../server/index.js';
import { call, callJson, connect } from './fixtures.js';

/** @typedef {Awaited<ReturnType<typeof import('../server/prepare-part.js').preparePart>>} Part */
/** @typedef {{prompt:string,regions:Array<{frame:string,w:number,h:number}>} & ReturnType<typeof import('../server/effects.js').effectDetails>} Prompt */
const record = 'the vinyl record in the hero';
const spin = { id: 'spin', target: record };
const fixture = new URL('./fixtures/effects/prompts.json', import.meta.url);
const artWidth = 160, artHeight = 140;
const subject = '#d94666';
const pink = [217, 70, 102];

/** @param {string} content @param {number} [width] @param {number} [height] */
const svg = (content, width = artWidth, height = artHeight) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${content}</svg>`);

/** @param {number} [x] @param {number} [ry] */
const ellipse = (x = 80, ry = 50) => `<ellipse cx="${x}" cy="70" rx="50" ry="${ry}" fill="${subject}"/>`;
const green = '<rect width="160" height="140" fill="#00ff00"/>';
// 원반 한쪽에만 있는 표식. 이것이 있어야 돌 때 보인다.
const mark = '<rect x="100" y="62" width="18" height="16" fill="#222222"/>';

/** @param {string | Buffer} input @param {number} left @param {number} top */
async function pixel(input, left, top) {
  return [...await sharp(input).extract({ left, top, width: 1, height: 1 }).removeAlpha().raw().toBuffer()];
}

/** @param {Part} result @param {string} id @param {boolean} [ok] */
function check(result, id, ok = true) {
  const item = result.checks.find(item => item.id === id);
  assert.equal(item?.ok, ok, id + ' · ' + JSON.stringify(result));
  assert(item?.message, id);
  return item;
}

/** @param {Array<{input:string,result:Part,label:string}>} pairs */
async function writeEvidence(pairs) {
  const output = resolve('evidence/effects/prepare-part.png');
  const width = 448, height = 758;
  const columns = [112, 276];
  const sheet = await sharp(svg(
    `<rect width="${width}" height="${height}" fill="#f6f5f0"/>
    <g fill="#24221f" font-family="sans-serif">
      <text x="24" y="32" font-size="20" font-weight="bold">Prepare part</text>
      <text x="${columns[0]}" y="62" font-size="13">Input</text>
      <text x="${columns[1]}" y="62" font-size="13">Output</text>
      ${pairs.map(({ label, result }, i) => `<text x="24" y="${109 + i * 166}" font-size="12" font-weight="bold">${label}</text>
        <text x="24" y="${128 + i * 166}" font-size="11">${result.verdict}</text>`).join('')}
    </g>
    <defs><pattern id="check" width="16" height="16" patternUnits="userSpaceOnUse">
      <rect width="16" height="16" fill="#e8e7e3"/><path d="M0 0h8v8H0zM8 8h8v8H8z" fill="#c8c6be"/>
    </pattern></defs>
    ${pairs.flatMap((_, i) => columns.map(x => `<rect x="${x}" y="${72 + i * 166}" width="148" height="148" fill="url(#check)"/>`)).join('')}`,
    width, height)).png().toBuffer();
  const contents = await Promise.all(pairs.flatMap(({ input, result }, index) =>
    [input, result.path].map(async (path, column) => {
      const imageWidth = column === 0 ? artWidth : result.width;
      const { data, info } = await sharp(path).resize(Math.round(imageWidth * 140 / artWidth))
        .png().toBuffer({ resolveWithObject: true });
      return { input: data, left: columns[column] + Math.floor((148 - info.width) / 2),
        top: 72 + index * 166 + Math.floor((148 - info.height) / 2) };
    })));
  await mkdir(resolve('evidence/effects'), { recursive: true });
  await sharp(sheet).composite(contents).png().toFile(output);
}

test('Effects at the MCP entry point', { timeout: 45_000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'singstalt-effects-'));
  const app = await startServer({ port: 0, dataDir: join(temp, 'docs') });
  const client = await connect(app.origin);
  t.after(async () => {
    try { await client.close(); }
    finally { try { await app.close(); } finally { await rm(temp, { recursive: true, force: true }); } }
  });
  const { input, outputs } = JSON.parse(await readFile(fixture, 'utf8'));
  /** @param {Record<string,unknown>} args */
  const compose = args => /** @type {Promise<Prompt>} */ (callJson(client, 'compose_sample_prompt', { ...input, ...args }));
  /** @param {Record<string,unknown>} [filters] */
  const list = async (filters = {}) => (await /** @type {Promise<{effects:Array<{id:string,name:string,kind:string,driver:string,summary:string,fits:string}>}>} */
    (callJson(client, 'list_effects', filters))).effects;

  await t.test('X1 · catalog listing, filters, full record and unknown ID', async () => {
    const entries = await list();
    assert.equal(entries.length, 11);
    assert.deepEqual(Object.keys(entries[0]).sort(), ['boost', 'driver', 'fits', 'id', 'kind', 'name', 'summary']);
    assert.deepEqual(await list({ kind: 'layer' }), entries.filter(entry => entry.kind === 'layer'));
    assert.deepEqual(await list({ driver: 'time' }), entries.filter(entry => entry.driver === 'time'));
    for (const [field, value] of /** @type {const} */ ([['id', 'SPIN'], ['name', '원반'], ['summary', '천천히 돈다'], ['fits', '요리']])) {
      const expected = entries.filter(entry => entry[field].toLowerCase().includes(value.toLowerCase()));
      assert(expected.length > 0);
      assert.deepEqual(await list({ query: value }), expected);
    }
    assert.deepEqual((await list({ kind: 'motion', driver: 'time', query: 'spin' })).map(entry => entry.id), ['spin']);
    const catalog = JSON.parse(await readFile(new URL('../library/effects.json', import.meta.url), 'utf8'));
    assert.deepEqual(await callJson(client, 'get_effect', { id: spin.id }),
      catalog.effects.find((/** @type {{id:string}} */ entry) => entry.id === spin.id));
    const error = await call(client, 'get_effect', { id: 'missing' });
    assert(error.isError);
    assert(String(error.structuredContent?.error).includes('사용 가능: ' + entries.map(entry => entry.id).join(', ')));
  });

  await t.test('X2 · all three text templates return the untouched pre-change response', async () => {
    for (const [template, old] of Object.entries(outputs)) {
      assert.deepEqual(await compose({ template }), old, template);
      assert.deepEqual(await compose({ template, effects: [] }), old, template);
    }
  });

  await t.test('X3 · template inserts frame-specific separability and image instructions', async () => {
    for (const template of Object.keys(outputs)) {
      const result = await compose({ template, effects: [spin] });
      assert.match(result.prompt, /PARTS THAT MUST STAY SEPARABLE/);
      assert.match(result.prompt, /Use warm lighting\.\n\nPARTS THAT MUST STAY SEPARABLE/);
      if (template !== 'master') assert.match(result.prompt,
        /Everything else follows the rules above\.\r?\nFor everything outside the listed separable parts, the following rules apply\./);
      assert.match(result.prompt, /- On "Desktop": the vinyl record in the hero is drawn exactly from above/);
      assert(!result.prompt.includes('{target}'));
      assert.deepEqual(result.effects, [{ id: 'spin', name: '도는 원반', target: record, frame: 'Desktop' }]);
      const [disc] = result.parts;
      assert.equal(disc.role, 'disc');
      assert.equal(disc.get, 'circle');
      assert.equal(disc.background, 'transparent');
      assert.deepEqual(disc.size, { width: 1024, height: 1024 });
      assert.match(disc.prompt ?? '', /Only the vinyl record in the hero/);
    }
    const result = await compose({ effects: [{ id: 'text-behind', target: 'the hero', note: 'The artist wears blue.', frame: 'Mobile' },
      { id: 'pump', target: 'the press' }] });
    assert.match(result.prompt, /- On "Mobile": the hero: .* Details: The artist wears blue\./);
    const [plate, title, cutout, body] = result.parts;
    const mobile = result.regions[1];
    assert.equal(plate.background, 'opaque');
    assert.equal(plate.size.height, 2048);
    assert.equal(plate.size.width, Math.round(mobile.w / mobile.h * 128) * 16);
    assert(!Object.hasOwn(title, 'prompt'));
    assert.match(cutout.prompt ?? '', / Details: The artist wears blue\.$/);
    assert.equal(body.background, 'transparent');
    for (const [effect, expected] of [
      [{ id: 'missing', target: 'unknown' }, /사용 가능: .*spin/],
      [{ ...spin, frame: 'Unknown' }, /사용 가능: Desktop, Mobile/]
    ]) {
      const error = await call(client, 'compose_sample_prompt', { ...input, effects: [effect] });
      assert(error.isError);
      assert.match(String(error.structuredContent?.error), /** @type {RegExp} */ (expected));
    }
  });

  await t.test('X4 · warnings are advisory; Ming keeps its layer JSON byte for byte', async () => {
    /** @param {unknown[]} effects @param {unknown[]} frames */
    const codes = async (effects, frames) => (await compose({ effects, frames })).warnings.map(warning => warning.code);
    const tall = [{ name: 'Tall', width: 600, height: 720 }];
    assert.deepEqual(await codes([spin, { id: 'reveal', target: 'the headline' }, { id: 'breakout', target: 'the sleeve' }], tall),
      ['too_many_effects']);
    assert.deepEqual(await codes([spin, spin], tall), ['duplicate_effect']);
    assert.deepEqual(await codes([{ id: 'pointer', target: 'the cover' }], [{ name: 'Touch', width: 480, height: 576 }]),
      ['pointer_on_touch']);
    for (const id of ['spin', 'scrub', 'parallax']) {
      assert.deepEqual(await codes([{ id, target: 'the cover' }], [{ name: 'Short', width: 600, height: 719 }]),
        ['no_scroll_room']);
    }
    const args = { ...input, template: 'ming', frames: tall,
      layers: { Tall: [{ name: 'Hero', box: { x: 0, y: 0, w: 600, h: 720 }, description: 'A record fills the screen.', colors: ['#242424'] }] } };
    const previous = await callJson(client, 'compose_sample_prompt', args);
    const result = await callJson(client, 'compose_sample_prompt', { ...args, effects: [spin] });
    assert.deepEqual(result.prompts, previous.prompts);
    assert.deepEqual(result.settings, previous.settings);
    const { warnings, parts } = /** @type {Prompt} */ (result);
    assert.equal(parts[0].role, 'disc');
    assert.deepEqual(warnings.map(item => item.code), ['effects_in_layers']);
    assert.match(warnings[0].message, /layers의 description.*\n- the vinyl record in the hero is drawn exactly from above/);
  });

  await t.test('X5 · keyed, clipped, shadowed, patterned and tiled inputs', async s => {
    /** @param {string} name @param {Buffer} design @param {'circle'|'free'|'strip'} shape @param {string} [key] */
    async function prepare(name, design, shape, key) {
      const path = join(temp, name + '.png');
      const input = await sharp(design).png().toBuffer();
      await sharp(input).toFile(path);
      const original = await readFile(path);
      const result = /** @type {Part} */ (await callJson(client, 'prepare_part', { path, shape, key }));
      assert.equal(result.path, join(temp, name + '.part.png'));
      assert.deepEqual(await readFile(path), original, 'original preserved: ' + name);
      return { input: path, result };
    }
    const a = await prepare('circle', svg(green + ellipse() + mark), 'circle');
    assert.equal(a.result.removedBackground, '#00FF00');
    assert.equal(a.result.width, a.result.height);
    for (const id of ['alpha', 'circle', 'centered', 'halo', 'turn-visible']) check(a.result, id);
    assert.equal(a.result.verdict, 'ready');
    // 어느 방향에서 봐도 같은 원반은 돌아도 보이지 않으므로 다시 만들게 한다.
    const plain = await prepare('plain-circle', svg(green + ellipse()), 'circle');
    check(plain.result, 'circle');
    check(plain.result, 'turn-visible', false);
    assert.equal(plain.result.verdict, 'regenerate');
    assert.deepEqual(await pixel(a.result.path, 54, 54), pink);
    const { data } = await sharp(a.result.path).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let greenest = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 0) greenest = Math.max(greenest, data[i + 1]);
    assert(greenest <= pink[1] + 2, 'despilled green channel max: ' + greenest);
    const b = await prepare('ellipse', svg(green + ellipse(80, 40)), 'circle');
    check(b.result, 'circle', false);
    assert.equal(b.result.verdict, 'regenerate');
    const c = await prepare('clipped', svg(green + ellipse(35)), 'free', '#00FF00');
    assert.equal(c.result.removedBackground, '#00FF00');
    check(c.result, 'margin', false);
    const d = await prepare('shadow', svg('<ellipse cx="102" cy="77" rx="46" ry="49" fill="#111" opacity="0.45"/>' + ellipse()), 'free');
    check(d.result, 'no-shadow', false);
    if (process.env.SINGSTALT_WRITE_EVIDENCE === '1') await writeEvidence([
      { ...a, label: 'Circle' }, { ...b, label: 'Ellipse' }, { ...c, label: 'Clipped' }, { ...d, label: 'Shadow' }
    ]);
    const e = await prepare('pattern', svg(green + '<path d="M0 0h80v140H0z" fill="#2244cc"/>' + ellipse()), 'free');
    check(e.result, 'no_flat_background', false);
    assert.equal(e.result.removedBackground, null);
    const strip = '<rect width="160" height="140" fill="#b5aaa3"/><rect x="20" width="120" height="140" fill="#b9afa9"/>';
    const f = await prepare('seamless', svg(strip), 'strip');
    check(f.result, 'seamless');
    assert.deepEqual([f.result.width, f.result.height, f.result.removedBackground], [artWidth, artHeight, null]);
    assert(!f.result.checks.some(item => item.id === 'alpha' || item.id === 'margin'));
    assert.equal(f.result.verdict, 'ready');
    const g = await prepare('broken-seam', svg(strip + '<rect width="10" height="140" fill="#114488"/>'), 'strip');
    check(g.result, 'seamless', false);
    const saveOverInput = await call(client, 'prepare_part', { path: a.input, out: a.input });
    assert(saveOverInput.isError);
    s.diagnostic('ellipse ' + JSON.stringify(check(b.result, 'circle', false).value)
      + ' · clipped ' + check(c.result, 'margin', false).value + ' · shadow ' + check(d.result, 'no-shadow', false).value);
  });

  await t.test('X6 · transparent PNG, rounded sample crop and unclipped child render through normal entry points', async () => {
    const width = 240, height = 160;
    const background = [24, 55, 87], sample = [240, 192, 31], child = [153, 223, 174];
    const path = join(temp, 'transparent.png'), samplePath = join(temp, 'sample.png');
    await sharp(svg(`<circle cx="30" cy="30" r="25" fill="${subject}"/>`, 60, 60)).png().toFile(path);
    await sharp({ create: { width, height, channels: 3, background: '#f0c01f' } }).png().toFile(samplePath);
    const { document: { id: documentId } } = /** @type {{document:{id:string}}} */ (await callJson(client, 'create_document',
      { name: '연출 조각', width, height, state: 'done' }));
    await callJson(client, 'set_sample', { document: documentId, path: samplePath });
    await callJson(client, 'apply_ops', { document: documentId, ops: [
      { op: 'update', id: 'root', props: { fill: '#183757' } },
      { op: 'create', node: { type: 'image', x: 16, y: 16, w: 60, h: 60, path } },
      { op: 'create', node: { type: 'image', x: 96, y: 16, w: 60, h: 60, radius: 30,
        fromSample: { x: 0, y: 0, w: 60, h: 60 } } },
      { op: 'create', ref: 'frame', node: { type: 'frame', x: 16, y: 96, w: 60, h: 32, fill: '#314254', clip: false } },
      { op: 'create', node: { type: 'rect', parent: '$frame', x: 46, y: 8, w: 36, h: 16, fill: '#99dfae' } }
    ] });
    const shot = await call(client, 'screenshot', { document: documentId });
    const png = shot.content.find(item => item.type === 'image');
    assert(png, JSON.stringify(shot.content));
    const { path: html } = /** @type {{path:string}} */ (await callJson(client, 'export_html', { document: documentId }));
    /** @param {Buffer} render */
    async function verify(render) {
      assert.deepEqual(await pixel(render, 18, 18), background, 'PNG transparent corner');
      assert.deepEqual(await pixel(render, 46, 46), pink, 'PNG opaque centre');
      assert.deepEqual(await pixel(render, 98, 18), background, 'radius clips fromSample corner');
      assert.deepEqual(await pixel(render, 126, 46), sample, 'fromSample still visible');
      assert.deepEqual(await pixel(render, 88, 110), child, 'child extends outside clip:false frame');
    }
    await verify(Buffer.from(png.data, 'base64'));
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    try {
      const page = await browser.newPage({ viewport: { width, height } });
      await page.goto(pathToFileURL(html).href);
      await page.evaluate(() => Promise.all(Array.from(document.images, image => image.decode())));
      await verify(await page.screenshot());
      await page.setViewportSize({ width: 1140, height: 760 });
      await page.goto(app.origin + '/d/' + documentId + '/live?motion=0');
      const root = page.locator('.sg-scene [data-node-id="root"]');
      await root.waitFor();
      await page.evaluate(() => Promise.all(Array.from(document.images, image => image.decode())));
      const viewer = await sharp(await root.screenshot()).resize(width, height).png().toBuffer();
      await verify(viewer);
    } finally { await browser.close(); }
  });

  await t.test('X7 · the effects guide and generated schema descriptions are available', async () => {
    const guide = await call(client, 'get_guide', { topic: 'effects' });
    assert.equal(guide.isError, undefined);
    assert.deepEqual(guide.content, [{ type: 'text', text: await readFile(new URL('../server/guide/effects.md', import.meta.url), 'utf8') }]);
    const nodes = await call(client, 'get_guide', { topic: 'nodes' });
    assert(nodes.content[0].type === 'text');
    assert.match(nodes.content[0].text, /### effects의 항목\n- `id`[^\n]*\n- `target`[^\n]*\n- `note`[^\n]*\n- `frame`/);
    assert.match(nodes.content[0].text, /## prepare_part/);
    const { tools } = await client.listTools();
    assert.match(tools.find(tool => tool.name === 'compose_sample_prompt')?.description ?? '', /effects/);
  });
});
