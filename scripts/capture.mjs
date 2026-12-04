import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { startDemo } from '../examples/demo.js';

import { captureMobile } from './capture-mobile.mjs';

if (process.argv.includes('--mobile')) await captureMobile();
else await captureDemo();

async function captureDemo() {
  const workspace = resolve(fileURLToPath(new URL('../', import.meta.url)));
  const evidence = join(workspace, 'evidence');
  const data = join(workspace, 'data');
  await Promise.all([mkdir(evidence, { recursive: true }), mkdir(data, { recursive: true })]);
  const temp = await mkdtemp(join(data, 'capture-'));
  const app = await startDemo({ port: 0, dataDir: join(temp, 'documents') });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1536, height: 1024 } });
  /** @type {string[]} */
  const pageErrors = [];
  /** @type {string[]} */
  const outsideRequests = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => { if (!request.url().startsWith(app.origin + '/')) outsideRequests.push(request.url()); });

  try {
    const entry = app.store.get('demo');
    const operations = entry.batches.flatMap(batch => batch.ops);
    const url = app.origin + '/d/demo';
    await page.goto(url);
    await page.locator('.sg-scene [data-node-id="root"]').waitFor();
    assert.equal(await page.locator('#speed').getAttribute('value'), '2');

    for (const percent of [30, 60, 100]) {
      const index = Math.round(operations.length * percent / 100);
      await page.waitForFunction(index =>
        Number(/** @type {HTMLInputElement} */ (document.querySelector('#position')).value) === index, index);
      if (percent === 100) await page.locator('.sg-cursor').waitFor({ state: 'hidden' });
      await page.screenshot({ path: join(evidence, 'demo-' + percent + '.png') });
      console.log('demo-' + percent + '.png · ' + index + ' / ' + operations.length);
    }

    await app.service.setStatus(entry, '브루레터 시안 재생', 'done');
    await page.locator('#restart').click();
    await page.locator('#speed').click();
    await page.getByRole('menuitemradio', { name: '1×', exact: true }).click();
    const firstFlight = operations.findIndex(op => op.op === 'create' && op.node.fromSample);
    assert(firstFlight > 2);
    await page.locator('#play').click();
    await page.waitForFunction(index =>
      Number(/** @type {HTMLInputElement} */ (document.querySelector('#position')).value) === index, firstFlight - 1);

    const start = performance.now();
    const interval = 150;
    let flights = 0;
    const cursorPositions = new Set();
    /** @type {{png:Buffer,left:number,top:number}[]} */
    const frames = [];
    /** @type {number[]} */
    const offsets = [];
    for (let index = 0; index < 12; index++) {
      await delay(Math.max(0, start + index * interval - performance.now()));
      const motion = await page.evaluate(() => {
        const cursor = document.querySelector('.sg-cursor')?.getBoundingClientRect();
        return { flight: Boolean(document.querySelector('.sg-flight')), cursor: cursor && [cursor.x, cursor.y].join(',') };
      });
      if (motion.flight) flights++;
      if (motion.cursor) cursorPositions.add(motion.cursor);
      offsets.push(performance.now() - start);
      frames.push({ png: await page.screenshot(), left: index % 4 * 512, top: Math.floor(index / 4) * 342 });
    }
    assert(flights > 0, '캡처 구간에 사진 이동이 있어야 합니다.');
    assert(cursorPositions.size >= 3, '캡처 구간에 커서 이동이 있어야 합니다.');
    const resized = await Promise.all(frames.map(async ({ png, left, top }) => ({
      input: await sharp(png).resize(512, 342, { fit: 'fill' }).png().toBuffer(), left, top
    })));
    await sharp({ create: { width: 2048, height: 1026, channels: 3, background: '#fff' } })
      .composite(resized).png().toFile(join(evidence, 'playback-strip.png'));
    console.log('playback-strip.png · ' + flights + ' flight frames, ' + cursorPositions.size + ' cursor positions, offsets ' +
      offsets.map(offset => offset.toFixed(1)).join('/'));

    await page.getByRole('radio', { name: '겹쳐', exact: true }).click();
    await page.locator('#sample-overlay').waitFor();
    await page.getByRole('radio', { name: '나란히', exact: true }).click();
    await page.locator('#sample-overlay').waitFor({ state: 'hidden' });
    const before = await page.locator('.sg-world').evaluate(element => getComputedStyle(element).transform);
    await page.locator('.sg-stage').dispatchEvent('wheel', { clientX: 700, clientY: 600, deltaY: -200 });
    assert.notEqual(await page.locator('.sg-world').evaluate(element => getComputedStyle(element).transform), before);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(length =>
      Number(/** @type {HTMLInputElement} */ (document.querySelector('#position')).value) === length, operations.length);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    assert(!await page.locator('.sg-cursor').isVisible());
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(outsideRequests, []);
  } finally {
    await browser.close();
    await app.close();
    await rm(temp, { recursive: true, force: true });
  }
}
