import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { startServer } from '../server/index.js';
import { callJson, connect, exactMismatch } from './fixtures.js';

/** @typedef {import('playwright-core').Page} Page */
/** @typedef {{document:{id:string},frame:{id:string}}} Created */
const viewport = { width: 1536, height: 1024 };
const work = '.sg-stage';
const board = '.sg-canvas[data-frame="root"]';
const slider = board + ' .sg-wipe';

/** @param {Page} page */
async function settled(page) {
  await page.waitForFunction(() => !document.querySelector('[data-view-moving]') &&
    !document.getAnimations().some(animation => animation.effect?.getComputedTiming().endTime !== Infinity &&
      (animation.pending || animation.playState === 'running')));
}

/** @param {Page} page */
function camera(page) {
  return page.locator('.sg-world').evaluate(world => getComputedStyle(world).transform);
}

/** @param {Page} page */
async function allInside(page) {
  assert(await page.locator(work).evaluate(stage => {
    const area = stage.getBoundingClientRect();
    return [...stage.querySelectorAll('.sg-board:not([hidden])')].every(board => {
      const box = board.getBoundingClientRect();
      return box.x >= area.x && box.y >= area.y && box.right <= area.right && box.bottom <= area.bottom;
    });
  }));
}

/** @param {Page} page */
async function pixels(page) {
  await settled(page);
  return page.locator(board).screenshot();
}

/** @param {number} actual @param {number} wanted @param {number} tolerance */
function near(actual, wanted, tolerance) {
  assert(Math.abs(actual - wanted) <= tolerance, actual + ' vs ' + wanted + ' (±' + tolerance + ')');
}

test('Singstalt workspace views and transitions', { timeout: 65_000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'singstalt-views-'));
  const app = await startServer({ port: 0, dataDir: join(temp, 'documents') });
  const client = await connect(app.origin);
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(async () => {
    await browser.close();
    await client.close();
    await app.close();
    await rm(temp, { recursive: true, force: true });
  });
  /** @param {string} name */
  const create = name => /** @type {Promise<Created>} */ (callJson(client, 'create_document', { name, preset: 'mobile' }));
  const samplePath = join(temp, 'sample.png');
  await sharp({ create: { width: 390, height: 844, channels: 3, background: '#ae9276' } }).png().toFile(samplePath);
  const { document: { id }, frame } = await create('세 가지 보기');
  const frames = [frame];
  for (const name of ['둘째', '셋째']) {
    const created = await /** @type {Promise<Pick<Created,'frame'>>} */ (
      callJson(client, 'create_frame', { document: id, name, preset: 'mobile' }));
    frames.push(created.frame);
  }
  for (const frame of frames.slice(0, 2)) {
    await callJson(client, 'set_sample', { document: id, frame: frame.id, path: samplePath });
  }
  await callJson(client, 'apply_ops', { document: id, ops: [
    { op: 'create', node: { type: 'rect', name: '색 견본', x: 100, y: 160, w: 240, h: 300, fill: '#49657b' } }
  ] });
  await callJson(client, 'set_status', { document: id, text: '완료', state: 'done' });

  /** @param {string} [query] @param {import('playwright-core').BrowserContextOptions} [options] @param {string} [doc] */
  async function open(query = '', options = {}, doc = id) {
    const page = await browser.newPage({ viewport, ...options });
    await page.goto(app.origin + '/d/' + doc + query);
    await page.locator(board + ' .sg-scene [data-node-id="root"]').waitFor();
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].filter(img => img.getAttribute('src')).map(img => img.decode()));
    });
    return page;
  }

  await t.test('V1 · three views, roving radios, artboard positions and stored preference', async () => {
    const page = await open('?motion=0');
    try {
      const stage = page.locator(work);
      const radios = page.getByRole('radiogroup', { name: '보기' }).getByRole('radio');
      const visible = page.locator('.sg-board:visible');
      assert.equal(await stage.getAttribute('data-view'), 'side');
      assert.equal(await visible.count(), 6);
      assert.deepEqual(await visible.evaluateAll(boards => boards.map(node => parseFloat(/** @type {HTMLElement} */ (node).style.left))),
        [0, 948, 1896, 462, 1410, 2358]);
      await radios.first().press('ArrowRight');
      assert.equal(await stage.getAttribute('data-view'), 'overlay');
      assert.equal(await visible.count(), 3);
      assert.equal(await page.locator('.sg-wipe:visible').count(), 2);
      assert.deepEqual(await radios.evaluateAll(nodes => nodes.map(node => [
        node.getAttribute('aria-checked'), /** @type {HTMLElement} */ (node).tabIndex, document.activeElement === node
      ])), [['false', -1, false], ['true', 0, true], ['false', -1, false]]);
      await page.locator('#position').focus();
      await page.keyboard.press('3');
      assert.equal(await stage.getAttribute('data-view'), 'overlay');
      await page.keyboard.press('Tab');
      await page.keyboard.press('3');
      assert.equal(await stage.getAttribute('data-view'), 'canvas');
      assert.equal(await visible.count(), 3);
      assert.equal(await page.locator('.sg-wipe:visible, .sg-sample-overlay:visible').count(), 0);
      assert.equal(await radios.nth(2).getAttribute('aria-checked'), 'true');
      await page.reload();
      await page.locator(work + '[data-view="canvas"] ' + board).waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem('sg-view-mode')), 'canvas');
      await page.goto(app.origin + '/d/' + id + '?motion=0&view=side');
      await page.locator(work + '[data-view="side"] ' + board).waitFor();
    } finally { await page.close(); }
  });

  await t.test('V2 · the fully opaque sample aligns within 0.5px and the divider is centered', async s => {
    const page = await open();
    try {
      await page.keyboard.press('2');
      await settled(page);
      const canvas = await page.locator(board).boundingBox();
      const image = await page.locator('#sample-overlay').boundingBox();
      const line = await page.locator(slider).boundingBox();
      assert(canvas && image && line);
      const errors = /** @type {const} */ (['x', 'y', 'width', 'height']).map(key => Math.abs(image[key] - canvas[key]));
      const centerError = Math.abs(line.x + line.width / 2 - canvas.x - canvas.width / 2);
      assert(Math.max(...errors) <= 0.5);
      near(centerError, 0, 1);
      near(line.width, 3, 0.07);
      assert.equal(await page.locator('#sample-overlay').evaluate(image => getComputedStyle(image).opacity), '1');
      assert.equal(await page.locator('.sg-world').evaluate(world => getComputedStyle(world).getPropertyValue('--wipe')), '50%');
      s.diagnostic('sample rectangle error ' + Math.max(...errors) + 'px, divider center error ' + centerError + 'px');
    } finally { await page.close(); }
  });

  await t.test('V3 · drag and slider keys update every frame without panning and persist', async () => {
    const page = await open('?view=overlay');
    try {
      const line = page.locator(slider);
      const handle = await line.locator('i').boundingBox();
      const canvas = await page.locator(board).boundingBox();
      assert(handle && canvas);
      near(handle.width, 8, 0.07);
      near(handle.height, 36, 0.07);
      const before = await camera(page);
      await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
      await page.mouse.down();
      await page.mouse.move(canvas.x + canvas.width * 0.7, handle.y + handle.height / 2, { steps: 4 });
      assert.equal(await camera(page), before);
      await page.mouse.up();
      assert.equal(await line.getAttribute('aria-valuenow'), '70');
      for (const [key, value] of [['ArrowLeft', '68'], ['ArrowRight', '70'], ['Shift+ArrowRight', '80'],
        ['Shift+ArrowLeft', '70'], ['Home', '0'], ['End', '100'], ['ArrowLeft', '98']]) {
        await line.press(key);
        assert.deepEqual(await page.locator('.sg-wipe:visible').evaluateAll(lines => lines.map(line => line.getAttribute('aria-valuenow'))),
          [value, value]);
      }
      await page.reload();
      await line.waitFor();
      assert.equal(await line.getAttribute('aria-valuenow'), '98');
    } finally { await page.close(); }
  });

  await t.test('V4 · a transitioned board has the same pixels as a direct view', async () => {
    const page = await open();
    try {
      for (const [key, mode] of [['2', 'overlay'], ['3', 'canvas'], ['1', 'side']]) {
        await page.keyboard.press(key);
        const animated = await pixels(page);
        const direct = await open('?motion=0&view=' + mode);
        try { assert.equal(await exactMismatch(animated, await pixels(direct)), 0, mode); }
        finally { await direct.close(); }
      }
    } finally { await page.close(); }
  });

  await t.test('V5 · after 120ms, switching view holds the current pose and reaches the direct layout', async () => {
    const page = await open();
    const direct = await open('?motion=0&view=canvas');
    try {
      const delta = await page.evaluate(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: '2' }));
        const animations = document.getAnimations().filter(animation => animation.id.startsWith('workspace-'));
        if (!animations.some(animation => animation.id === 'workspace-boards')) throw new Error('No board movement');
        for (const animation of animations) { animation.pause(); animation.currentTime = 120; }
        const canvas = /** @type {HTMLElement} */ (document.querySelector('.sg-canvas'));
        const before = canvas.getBoundingClientRect();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: '3' }));
        const after = canvas.getBoundingClientRect();
        return Math.max(Math.abs(after.x - before.x), Math.abs(after.y - before.y), Math.abs(after.width - before.width));
      });
      near(delta, 0, 0.5);
      assert.equal(await exactMismatch(await pixels(page), await pixels(direct)), 0);
      assert.equal(await camera(page), await camera(direct));
    } finally { await direct.close(); await page.close(); }
  });

  await t.test('V6 · fixed-width panel content, inert closing and manual camera preservation', async () => {
    const page = await open();
    try {
      const toggle = page.locator('#toggle-layers');
      const panel = page.locator('#layers-panel');
      await page.getByRole('button', { name: '전체', exact: true }).click();
      await settled(page);
      const width = await page.locator(work).evaluate(stage => stage.clientWidth);
      const panelWidth = await panel.evaluate(panel => panel.getBoundingClientRect().width);
      const margin = await page.evaluate(() => {
        const style = getComputedStyle(document.body);
        return parseFloat(style.getPropertyValue('--panel-gap')) + parseFloat(style.getPropertyValue('--edge'));
      });
      await page.keyboard.press('[');
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
      assert.equal(await panel.getAttribute('inert'), '');
      assert.equal(await panel.evaluate(panel => panel.getBoundingClientRect().width), panelWidth);
      await settled(page);
      assert.equal(await page.locator(work).evaluate(stage => stage.clientWidth), width + panelWidth + margin);
      await allInside(page);
      await page.locator(work).dispatchEvent('wheel', { clientX: 700, clientY: 600, deltaY: -150 });
      const moved = await camera(page);
      await page.keyboard.press('[');
      await page.keyboard.press(']');
      await settled(page);
      assert.equal(await camera(page), moved);
      await page.reload();
      await page.locator(board).waitFor();
      assert.equal(await page.locator('#toggle-props').getAttribute('aria-expanded'), 'false');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForFunction(() => !document.querySelector('#props-panel')?.hasAttribute('inert'));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
      for (const width of [390, 651]) {
        await page.setViewportSize({ width, height: 844 });
        const exportButton = await page.locator('#export-toggle').boundingBox();
        assert(exportButton && exportButton.x + exportButton.width <= width);
      }
    } finally { await page.close(); }
  });

  await t.test('V7 · the zoom readout tracks wheel movement and zero fits the last drawn frame', async () => {
    const page = await open();
    try {
      const zoom = page.locator('#zoom');
      await settled(page);
      const fitted = await camera(page);
      await page.getByRole('button', { name: '전체', exact: true }).click();
      await settled(page);
      await allInside(page);
      const start = await camera(page);
      await page.locator(work).dispatchEvent('wheel', { clientX: 750, clientY: 600, deltaY: -240 });
      const moved = await camera(page);
      assert.notEqual(moved, start);
      const scale = await page.evaluate(() => new DOMMatrixReadOnly(getComputedStyle(/** @type {Element} */
        (document.querySelector('.sg-world'))).transform).a);
      near(parseFloat(await zoom.innerText()), scale * 100, 1);
      await page.keyboard.press('0');
      await settled(page);
      assert.equal(await camera(page), fitted);
      assert.equal(await page.locator('.sg-frames [aria-pressed="true"]').getAttribute('data-frame'), frame.id);
    } finally { await page.close(); }
  });

  await t.test('V8 · reduced motion and motion=0 resolve views and panels in the click task', async () => {
    for (const [query, options] of /** @type {const} */ ([['', { reducedMotion: 'reduce' }], ['?motion=0', {}]])) {
      const page = await open(query, options);
      try {
        const result = await page.evaluate(() => {
          /** @type {HTMLButtonElement} */ (document.querySelector('button[data-mode="overlay"]')).click();
          /** @type {HTMLButtonElement} */ (document.querySelector('#toggle-layers')).click();
          return {
            animations: document.getAnimations().filter(animation => animation.playState === 'running' || animation.pending).length,
            view: document.querySelector('.sg-stage')?.getAttribute('data-view'),
            layers: document.querySelector('#toggle-layers')?.getAttribute('aria-expanded'),
            overlay: document.querySelector('#sample-overlay')?.hasAttribute('hidden')
          };
        });
        assert.deepEqual(result, { animations: 0, view: 'overlay', layers: 'false', overlay: false });
      } finally { await page.close(); }
    }
  });

  await t.test('V9 · sample-free documents fall back to canvas, then restore the preference on registration', async () => {
    const { document: { id } } = await create('시안 없는 문서');
    const page = await open('', {}, id);
    try {
      const stage = page.locator(work);
      assert.equal(await stage.getAttribute('data-view'), 'canvas');
      for (const name of ['나란히', '겹쳐']) {
        assert(await page.getByRole('radio', { name, exact: true }).isDisabled());
      }
      await page.evaluate(() => localStorage.setItem('sg-view-mode', 'overlay'));
      await page.reload();
      await page.locator(board).waitFor();
      await callJson(client, 'set_sample', { document: id, path: samplePath });
      await page.locator(work + '[data-view="overlay"]').waitFor();
      await settled(page);
      assert(await page.locator('#sample-overlay').isVisible());
    } finally { await page.close(); }
  });

  await t.test('V10 · hidden export menu remains painted during its 100ms exit', async () => {
    const page = await open();
    try {
      const menu = page.locator('#export-menu');
      await page.locator('#export-toggle').click();
      await settled(page);
      const exit = await menu.evaluate(menu => {
        /** @type {HTMLButtonElement} */ (document.querySelector('#export-toggle')).click();
        const fade = /** @type {CSSTransition|undefined} */ (menu.getAnimations().find(animation =>
          animation instanceof CSSTransition && animation.transitionProperty === 'opacity'));
        if (!fade) return null;
        for (const animation of menu.getAnimations()) { animation.pause(); animation.currentTime = 50; }
        const style = getComputedStyle(menu);
        const result = { display: style.display, opacity: Number(style.opacity), duration: fade.effect?.getTiming().duration };
        for (const animation of menu.getAnimations()) animation.finish();
        return result;
      });
      assert(exit);
      assert.notEqual(exit.display, 'none');
      assert(exit.opacity > 0 && exit.opacity < 1);
      assert.equal(exit.duration, 100);
      await menu.waitFor({ state: 'hidden' });
    } finally { await page.close(); }
  });
});
