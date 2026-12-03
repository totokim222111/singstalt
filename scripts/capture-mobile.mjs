import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { startMobileDemo } from '../examples/demo-mobile.js';

/** @param {import('playwright-core').Page} page @param {string} value */
async function speed(page, value) {
  await page.locator('.sg-speed').click();
  await page.getByRole('menuitemradio', { name: value, exact: true }).click();
}

/** @param {import('playwright-core').Page} page @param {number} index */
async function at(page, index) {
  await page.waitForFunction(index => Number(/** @type {HTMLInputElement} */ (document.querySelector('#position')).value) === index, index);
}

/** @param {import('playwright-core').Page} page @param {number} index */
async function seek(page, index) {
  await page.locator('#position').evaluate((element, value) => {
    /** @type {HTMLInputElement} */ (element).value = String(value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }, index);
}

export async function captureMobile() {
  const evidence = resolve('evidence');
  const data = resolve('data');
  await Promise.all([mkdir(evidence, { recursive: true }), mkdir(data, { recursive: true })]);
  const temp = await mkdtemp(join(data, 'capture-mobile-'));
  const documents = join(temp, 'documents');
  const oldLog = join(data, 'demo', 'ops.jsonl');
  const log = await readFile(oldLog);
  await cp(join(data, 'demo'), join(documents, 'demo'), { recursive: true });
  const app = await startMobileDemo({ port: 0, dataDir: documents });
  try {
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1536, height: 1024 } });
      /** @type {string[]} */
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => {
        if (!request.url().startsWith(app.origin + '/')) errors.push('외부 요청 ' + request.url());
      });
      const entry = app.store.get('demo-mobile');
      const ops = entry.batches.flatMap(batch => batch.ops);
      const url = app.origin + '/d/demo-mobile';
      await page.goto(url);
      await page.locator('.sg-scene [data-node-id="root"]').waitFor();
      await speed(page, '즉시');
      await at(page, ops.length);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all([...document.images].filter(img => img.getAttribute('src')).map(img => img.decode()));
      });
      await page.screenshot({ path: join(evidence, 'mobile-100.png') });

      await page.goto(url + '/live');
      await page.locator('.sg-scene [data-node-id="root"]').waitFor();
      await at(page, ops.length);
      const middle = Math.round(ops.length * 0.6);
      await page.locator('.sg-replay').click();
      await at(page, middle);
      await page.mouse.move(812, 458);
      await page.locator('#play').click();
      // Pin the exact progress position even if the next operation started during the click.
      await seek(page, middle);
      await page.mouse.move(810, 460);
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await page.screenshot({ path: join(evidence, 'live-60.png') });

      await page.goto(url + '/live?sample=1');
      await page.locator('.sg-scene [data-node-id="root"]').waitFor();
      await at(page, ops.length);
      const photo = ops.findIndex(op => op.op === 'create' && op.node.fromSample);
      assert(photo > 2);
      await speed(page, '1×');
      const cdp = await page.context().newCDPSession(page);
      /** @type {Array<{image:Buffer,at:number,drag:boolean,type:boolean,placeholder:boolean,flight:boolean}>} */
      let strip = [];
      for (let trial = 0; trial < 3; trial++) {
        strip = [];
        await seek(page, photo - 2);
        await page.locator('#play').click();
        await page.locator('.sg-outline .sg-handle').first().waitFor();
        const start = performance.now();
        for (let i = 0; i < 12; i++) {
          await delay(Math.max(0, start + i * 120 - performance.now()));
          const captured = performance.now() - start;
          const [state, { data }] = await Promise.all([
            page.evaluate(() => ({
              drag: document.querySelectorAll('.sg-outline:not([hidden]) .sg-handle').length === 4,
              type: Boolean(document.querySelector('.sg-caret')),
              placeholder: Boolean(document.querySelector('.sg-placeholder')),
              flight: Boolean(document.querySelector('.sg-flight'))
            })),
            cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true })
          ]);
          strip.push({ image: Buffer.from(data, 'base64'), at: captured, ...state });
        }
        await page.mouse.move(805 + trial, 420);
        await page.locator('#play').click();
        if (strip.some(frame => frame.drag) && strip.some(frame => frame.type) &&
            strip.some(frame => frame.placeholder && !frame.flight) && strip.some(frame => frame.flight)) break;
      }
      for (const phase of /** @type {const} */ (['drag', 'type', 'placeholder', 'flight'])) {
        assert(strip.some(frame => frame[phase]), '캡처 구간에서 ' + phase + ' 장면을 찾을 수 없습니다.');
      }
      const thumbnails = await Promise.all(strip.map(async (frame, i) => ({
        input: await sharp(frame.image).resize(600, 400).png().toBuffer(),
        left: i % 4 * 600, top: Math.floor(i / 4) * 400
      })));
      await sharp({ create: { width: 2400, height: 1200, channels: 3, background: '#fff' } })
        .composite(thumbnails).png().toFile(join(evidence, 'playback-strip-2.png'));
      console.log('demo-mobile · ' + ops.length + ' operations; live 60% · ' + middle + '/' + ops.length);
      console.log('playback-strip-2 · times (ms) ' + strip.map(frame => frame.at.toFixed(1)).join(', ') +
        '; phases ' + strip.map(frame => [frame.drag && 'drag', frame.type && 'type', frame.placeholder && 'placeholder', frame.flight && 'flight'].filter(Boolean).join('+') || 'cursor').join(' / '));

      const legacy = app.store.get('demo');
      const length = legacy.batches.reduce((sum, batch) => sum + batch.ops.length, 0);
      await page.goto(app.origin + '/d/demo');
      await page.locator('.sg-scene [data-node-id="root"]').waitFor();
      let observed = Number(await page.locator('#position').inputValue());
      assert(observed < length);
      await at(page, Math.min(observed + 6, length));
      await speed(page, '4×');
      await at(page, length);
      observed = await page.locator('.sg-scene [data-node-id]:not([data-node-id="root"])').count();
      assert.equal(observed, Object.keys(legacy.scene.nodes).length - 1);
      assert.deepEqual(await readFile(oldLog), log);
      assert.deepEqual(await readFile(join(legacy.dir, 'ops.jsonl')), log);
      console.log('data/demo · ' + length + ' replayed operations, ' + observed + ' scene nodes; log bytes identical');

      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(url + '/live');
      await page.locator('.sg-canvas').first().waitFor();
      assert(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth));
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.locator('.sg-replay').click();
      await at(page, ops.length);
      assert.equal(await page.locator('.sg-caret, .sg-placeholder, .sg-flight').count(), 0);
      assert.deepEqual(errors, []);
      console.log('390×844 headless · no horizontal overflow; reduced motion completes without intermediates');
    } finally { await browser.close(); }
  } finally {
    await app.close();
    await rm(temp, { recursive: true, force: true });
  }
}
