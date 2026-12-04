import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { startServer } from '../server/index.js';
import { callJson, connect, exactMismatch, makeRects, makeTimelineDocument } from './fixtures.js';

/** @typedef {{document:{id:string},frame:{id:string}}} Created */
const viewport = { width: 1536, height: 960 };

test('Singstalt workspace styling and frame focus', { timeout: 60_000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'singstalt-restyle-'));
  const app = await startServer({ port: 0, dataDir: join(temp, 'documents') });
  const client = await connect(app.origin);
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport });
  t.after(async () => {
    await browser.close();
    await client.close();
    await app.close();
    await rm(temp, { recursive: true, force: true });
  });

  /** @param {string} name */
  const create = name => callJson(client, 'create_document', { name, width: 1536, height: 1024 });
  const { document: { id } } = /** @type {Created} */ (await create('브루레터 랜딩'));
  const { document: { id: multi }, frame: { id: first } } = /** @type {Created} */ (await create('브루레터 세 화면'));
  const sample = join(temp, 'sample.png');
  await sharp({ create: { width: 1536, height: 1024, channels: 3, background: '#f3f4f0' } }).png().toFile(sample);
  const ids = [first];
  for (const name of ['구독 안내', '이달의 원두']) {
    const { frame } = await callJson(client, 'create_frame', { document: multi, width: 1536, height: 1024, name });
    ids.push(/** @type {Created['frame']} */ (frame).id);
  }
  for (const frame of ids) await callJson(client, 'set_sample', { document: multi, frame, path: sample });
  await callJson(client, 'set_sample', { document: id, path: sample });
  for (const [label, count, offset] of /** @type {const} */ ([['내비게이션', 12, 0], ['히어로', 16, 12], ['이달의 원두', 20, 28]])) {
    await callJson(client, 'apply_ops', { document: id, label, ops: makeRects(count, offset) });
  }
  await callJson(client, 'set_status', { document: multi, state: 'done' });
  await callJson(client, 'set_status', { document: id, state: 'done' });

  /** @param {string} doc @param {string} [query] */
  async function open(doc, query = '?motion=0&view=side') {
    await page.goto(app.origin + '/d/' + doc + query);
    await page.locator('.sg-canvas[data-frame="root"] .sg-scene [data-node-id="root"]').waitFor();
    await page.evaluate(() => document.fonts.ready);
  }
  await open(id);

  await t.test('S1 · header, footer and open panels have no surface or border', async () => {
    const result = await page.locator('.sg-topbar, .sg-timeline, .sg-layers, .sg-props').evaluateAll(elements =>
      elements.map(element => {
        const style = getComputedStyle(element);
        return [style.backgroundColor, style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth];
      }));
    assert.equal(result.length, 4);
    assert(result.every(([color, ...widths]) => ['rgba(0, 0, 0, 0)', 'rgb(13, 13, 13)'].includes(color) &&
      widths.every(width => width === '0px')));
  });

  await t.test('S2 · UI font stacks start with the three named and loaded faces', async () => {
    const result = await page.evaluate(async () => {
      const tuples = [['#doc-name', 'Noto Serif KR Variable', '600 22px', '브루레터 랜딩'],
        ['.sg-operation-count', 'Wanted Sans', '500 13px', '조작'], ['#count', 'JetBrains Mono Variable', '400 13px', '48 / 48']];
      return Promise.all(tuples.map(async ([selector, family, descriptor, sample]) => {
        const spec = descriptor + ' "' + family + '"';
        const faces = await document.fonts.load(spec, sample);
        const first = getComputedStyle(/** @type {Element} */ (document.querySelector(selector))).fontFamily.split(',')[0].replaceAll('"', '');
        return { family, first, loaded: faces.length > 0 && document.fonts.check(spec) && document.fonts.check(spec, sample) };
      }));
    });
    for (const { family, first, loaded } of result) { assert.equal(first, family); assert(loaded, family); }
  });

  await t.test('S3 · a finished document has zero agent-colored UI elements', async () => {
    const modes = page.getByRole('radiogroup', { name: '보기' });
    assert.equal(await modes.locator('[aria-checked="true"]').evaluate(button => getComputedStyle(button).color), 'rgb(237, 237, 235)');
    await page.locator('.sg-layer-name').nth(1).click();
    await page.locator('#export-toggle').click();
    const marked = await page.locator('body *').evaluateAll(elements => elements.flatMap(element => {
      const style = getComputedStyle(element);
      const colors = ['color', 'background-color', 'border-top-color', 'border-right-color', 'border-bottom-color',
        'border-left-color', 'outline-color', 'fill'].map(property => style.getPropertyValue(property));
      return colors.includes('rgb(255, 90, 51)') ? [element.tagName + '.' + element.className] : [];
    }));
    assert.deepEqual(marked, []);
  });

  await t.test('S4 · frame focus fits both boards with stable coordinates and supports keyboard and URL selection', async () => {
    assert.equal(await page.getByRole('navigation', { name: '프레임' }).count(), 0);
    await open(multi);
    const nav = page.getByRole('navigation', { name: '프레임' });
    const all = nav.getByRole('button', { name: '전체' });
    const second = nav.getByRole('button', { name: '구독 안내' });
    const positions = () => page.locator('.sg-board').evaluateAll(boards => boards.map(board => [board.getAttribute('data-frame'),
      /** @type {HTMLElement} */ (board).style.left, /** @type {HTMLElement} */ (board).style.top]));
    assert.equal(await nav.getByRole('button').nth(1).getAttribute('aria-pressed'), 'true');
    await all.click();
    const before = await positions();
    await second.click();
    assert.deepEqual(await positions(), before);
    const fit = await page.locator('.sg-stage').evaluate((stage, id) => {
      const bounds = stage.getBoundingClientRect();
      const boards = [...stage.querySelectorAll('.sg-board[data-frame="' + id + '"]')].map(board => board.getBoundingClientRect());
      const left = Math.min(...boards.map(box => box.left));
      const right = Math.max(...boards.map(box => box.right));
      return { count: boards.length, inside: left >= bounds.left && right <= bounds.right &&
        boards.every(box => box.top >= bounds.top && box.bottom <= bounds.bottom), width: (right - left) / bounds.width };
    }, ids[1]);
    assert.equal(fit.count, 2);
    assert(fit.inside && fit.width >= 0.7, JSON.stringify(fit));
    await page.keyboard.press('.');
    assert.equal(await nav.getByRole('button', { name: '이달의 원두' }).getAttribute('aria-pressed'), 'true');
    await page.keyboard.press(',');
    assert.equal(await second.getAttribute('aria-pressed'), 'true');
    await open(multi, '?motion=0&frame=' + ids[2]);
    assert.equal(await nav.getByRole('button', { name: '이달의 원두' }).getAttribute('aria-pressed'), 'true');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await callJson(client, 'set_status', { document: multi, state: 'live' });
    await open(multi);
    await callJson(client, 'apply_ops', { document: multi, ops: [{ op: 'create',
      node: { type: 'rect', parent: ids[1], name: '둘째 조작', x: 4, y: 4, w: 40, h: 40 } }] });
    await nav.locator('button[data-frame="' + ids[1] + '"][aria-pressed="true"].is-active').waitFor();
    await nav.getByRole('button', { name: '이달의 원두' }).click();
    await callJson(client, 'apply_ops', { document: multi, ops: [{ op: 'create',
      node: { type: 'rect', parent: first, name: '첫째 조작', x: 4, y: 4, w: 40, h: 40 } }] });
    await nav.locator('button[data-frame="' + first + '"][aria-pressed="false"].is-active').waitFor();
    await page.locator('#position').press('ArrowLeft');
    await page.getByRole('button', { name: '라이브로 돌아가기' }).click();
    await nav.locator('button[data-frame="' + first + '"][aria-pressed="true"].is-active').waitFor();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
  });

  await t.test('S5 · grouped pointer and keyboard seeking reveal transport while reviewing live history', async () => {
    await callJson(client, 'set_status', { document: id, state: 'live', text: '대표 사진을 시안에서 잘라 옮기는 중' });
    await open(id);
    const controls = page.locator('.sg-play-controls');
    const groups = page.locator('.sg-segment');
    await controls.waitFor({ state: 'hidden' });
    assert.equal(await groups.count(), 3);
    assert.equal(await page.locator('#count').textContent(), '48');
    const target = await groups.nth(1).locator('.sg-ticks i').nth(4).boundingBox();
    assert(target);
    await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2);
    await controls.waitFor();
    assert.equal(await page.locator('#count').textContent(), '17 / 48');
    await page.locator('#position').press('ArrowRight');
    assert.equal(await page.locator('#count').textContent(), '18 / 48');
    await page.getByRole('button', { name: '라이브로 돌아가기' }).click();
    await controls.waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#count').textContent(), '48');
  });

  await t.test('S6 · desktop header controls share one line and the 360px page has no horizontal overflow', async () => {
    for (const size of [viewport, { width: 1280, height: 800 }]) {
      await page.setViewportSize(size);
      const boxes = await page.locator('.sg-topbar :is(h1, #status, .sg-live-badge, button:not([role="menuitem"]))')
        .evaluateAll(elements => elements.map(element => element.getBoundingClientRect().toJSON()));
      assert(boxes.every(box => box.height > 0 && box.left >= 0 && box.right <= size.width &&
        Math.abs(box.y + box.height / 2 - 40) < 1), JSON.stringify(boxes));
      assert(!boxes.some((a, i) => boxes.slice(i + 1).some(b => a.left < b.right && b.left < a.right &&
        a.top < b.bottom && b.top < a.bottom)));
    }
    await page.setViewportSize({ width: 360, height: 800 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 360);
    const exportButton = await page.locator('#export-toggle').boundingBox();
    assert(exportButton && exportButton.x + exportButton.width <= 360);
  });

  await t.test('S7 · dense records use proportional lines with 4px gaps and keep operation-level seeking', async () => {
    await page.setViewportSize(viewport);
    const dense = await makeTimelineDocument(client, '조작 300개', 300, 40);
    await open(dense);
    await page.locator('#marks[data-mode="lines"]').waitFor();
    const lines = page.locator('.sg-segment .sg-ticks');
    const boxes = await lines.evaluateAll(elements => elements.map(element => element.getBoundingClientRect().toJSON()));
    assert.equal(boxes.length, 40);
    assert(boxes.every(box => box.height === 2));
    for (const [index, box] of boxes.slice(1).entries()) assert(Math.abs(box.left - boxes[index].right - 4) <= .5);
    assert.equal(await lines.first().locator('i:visible').count(), 0);

    const first = boxes[0];
    const y = first.top + first.height / 2;
    await page.mouse.move(first.left + first.width * 2.5 / 7, y);
    await page.mouse.down();
    assert.equal(await page.locator('#count').textContent(), '3 / 300');
    const ratio = await lines.first().evaluate(element => parseFloat(getComputedStyle(element).getPropertyValue('--segment-progress')));
    assert(Math.abs(ratio - 300 / 7) < .001);
    await page.mouse.move(first.left + first.width * 3.5 / 7, y);
    await page.mouse.up();
    assert.equal(await page.locator('#count').textContent(), '4 / 300');
    await page.locator('#position').press('ArrowRight');
    assert.equal(await page.locator('#count').textContent(), '5 / 300');

    const sparse = await makeTimelineDocument(client, '조작 20개', 20, 2);
    await open(sparse);
    await page.locator('#marks[data-mode="ticks"]').waitFor();
    assert.equal(await page.locator('.sg-ticks i:visible').count(), 20);
  });

  await t.test('S8 · changing view updates labels after the boards settle and wipe edits remain immediate', async () => {
    await open(id, '?view=side');
    const meta = page.locator('.sg-canvas .sg-board-meta');
    const previous = await meta.textContent();
    const at60 = await page.evaluate(async () => {
      document.querySelector('button[data-mode="overlay"]')?.dispatchEvent(new MouseEvent('click'));
      const animations = document.getAnimations().filter(animation => animation.id.startsWith('workspace-'));
      for (const animation of animations) { animation.pause(); animation.currentTime = 60; }
      try {
        await new Promise(requestAnimationFrame);
        const sampleLabel = /** @type {Element} */ (document.querySelector('.sg-sample .sg-board-label'));
        return {
          text: document.querySelector('.sg-canvas .sg-board-meta')?.textContent,
          opacity: Number(getComputedStyle(sampleLabel).opacity),
          moving: animations.some(animation => animation.id === 'workspace-boards')
        };
      } finally {
        for (const animation of animations) animation.play();
      }
    });
    assert(at60.moving);
    assert.equal(at60.text, previous);
    assert(at60.opacity > 0 && at60.opacity < 1);
    await page.waitForFunction(() => !document.querySelector('[data-view-moving]'));
    assert.equal(await meta.textContent(), '시안과 겹쳐 보기 · 경계 50%');
    await page.getByRole('slider', { name: '시안과 캔버스의 경계' }).press('ArrowRight');
    assert.equal(await meta.textContent(), '시안과 겹쳐 보기 · 경계 52%');
    for (const query of ['?motion=0&view=side', '?view=side']) {
      if (!query.includes('motion')) await page.emulateMedia({ reducedMotion: 'reduce' });
      await open(id, query);
      const state = await page.locator('button[data-mode="overlay"]').evaluate(button => {
        /** @type {HTMLButtonElement} */ (button).click();
        return [document.querySelector('.sg-canvas .sg-board-meta')?.textContent,
          document.querySelector('[data-view-moving]') === null];
      });
      assert.deepEqual(state, ['시안과 겹쳐 보기 · 경계 52%', true]);
    }
    await page.emulateMedia({ reducedMotion: 'no-preference' });
  });

  await t.test('S9 · pending previews show the surface and a sample-only document shows its first sample', async () => {
    const { document: { id: sampleOnly } } = /** @type {Created} */ (await create('시안만 있는 화면'));
    const pattern = join(temp, 'pattern.png');
    await sharp(Buffer.from('<svg width="1536" height="1024" xmlns="http://www.w3.org/2000/svg">' +
      '<rect width="1536" height="1024" fill="#f3f4f0"/><rect x="768" width="768" height="1024" fill="#246478"/>' +
      '</svg>')).png().toFile(pattern);
    const { path: savedSample } = /** @type {{path:string}} */ (
      await callJson(client, 'set_sample', { document: sampleOnly, path: pattern }));
    await callJson(client, 'set_status', { document: sampleOnly, state: 'done' });
    const gate = Promise.withResolvers();
    const target = '**/api/thumbnail/' + sampleOnly + '?*';
    await page.route(target, async route => { await gate.promise; await route.continue(); });
    try {
      await page.goto(app.origin + '/', { waitUntil: 'domcontentloaded' });
      const image = page.locator('.sg-document-link[href="/d/' + sampleOnly + '"] .sg-thumbnail img');
      const preview = image.locator('..');
      const response = page.waitForResponse(response => response.url().includes('/api/thumbnail/' + sampleOnly));
      await image.waitFor();
      assert.equal(await preview.evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(22, 22, 22)');
      assert.equal(await image.evaluate(element => getComputedStyle(element).opacity), '0');
      gate.resolve(undefined);
      const png = await (await response).body();
      await page.waitForFunction(src => document.querySelector('img[data-loaded][src="' + src + '"]'), await image.getAttribute('src'));
      const { width, height } = await sharp(png).metadata();
      const expected = await sharp(savedSample).resize(width, height, { fit: 'fill' }).png().toBuffer();
      assert.equal(await exactMismatch(png, expected), 0);
    } finally {
      gate.resolve(undefined);
      await page.unroute(target);
    }
  });
});
