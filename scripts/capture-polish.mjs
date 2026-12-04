import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { loadDemo } from '../examples/demo.js';
import { startServer } from '../server/index.js';
import { callJson, connect, makeTimelineDocument } from '../test/fixtures.js';
import { uiMotion } from '../viewer/playback-config.js';
import { brewDocument } from './restyle-fixture.mjs';

const output = fileURLToPath(new URL('../evidence/polish/', import.meta.url));
const viewport = { width: 1536, height: 960 };
const temp = await mkdtemp(join(tmpdir(), 'singstalt-polish-'));
await mkdir(output, { recursive: true });
try {
  const app = await startServer({ port: 0, dataDir: join(temp, 'documents') });
  try {
    const client = await connect(app.origin);
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    try {
      const page = await browser.newPage({ viewport });
      const errors = /** @type {string[]} */ ([]);
      page.on('pageerror', error => errors.push(error.message));
      const dense = await makeTimelineDocument(client, '과정 기록 462개', 462, 70);
      await page.goto(app.origin + '/d/' + dense + '?motion=0');
      await page.locator('#marks[data-mode="lines"] .sg-ticks').first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.locator('#position').evaluate(input => {
        /** @type {HTMLInputElement} */ (input).value = '267';
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await page.waitForFunction(() => document.querySelector('#count')?.textContent === '267 / 462');
      const footer = await page.locator('.sg-timeline').screenshot();
      const { width, height } = await sharp(footer).metadata();
      await sharp(footer).resize(width * 2, height * 2, { kernel: 'nearest' })
        .png().toFile(join(output, 'record-dense.png'));

      const brew = await brewDocument(client);
      await brew.finish();
      await page.addInitScript(() => {
        for (const panel of ['layers', 'props']) localStorage.setItem('sg-panel-' + panel, 'false');
      });
      await page.goto(app.origin + '/d/' + brew.id + '?view=side');
      await page.locator('.sg-board-meta').first().waitFor();
      await page.evaluate(async () => {
        await document.fonts.ready;
        const images = [...document.images, ...[...document.querySelectorAll('.sg-scene')]
          .flatMap(scene => [...scene.shadowRoot?.querySelectorAll('img') ?? []])];
        await Promise.all(images.filter(image => image.getAttribute('src')).map(image => image.decode()));
      });
      const percentages = [0, 20, 40, 60, 80, 100];
      const frames = [];
      for (const percent of percentages) {
        await page.evaluate(async ({ percent, move, wipe }) => {
          const time = (move + wipe) * percent / 100;
          if (percent === 0) document.querySelector('button[data-mode="overlay"]')?.dispatchEvent(new MouseEvent('click'));
          for (let phase = 0; phase < 3; phase++) {
            let advanced = false;
            for (const animation of document.getAnimations()) {
              if (!animation.id.startsWith('workspace-') || animation.playState === 'finished') continue;
              const startsAfterMove = ['workspace-wipe', 'workspace-labels-in'].includes(animation.id);
              const elapsed = time - (startsAfterMove ? move : 0);
              if (elapsed >= Number(animation.effect?.getComputedTiming().endTime)) {
                animation.finish();
                advanced = true;
              } else {
                animation.pause();
                animation.currentTime = Math.max(0, elapsed);
              }
            }
            await new Promise(requestAnimationFrame);
            if (!advanced) break;
          }
        }, { percent, move: uiMotion.move, wipe: uiMotion.wipe });
        frames.push(await page.screenshot());
      }
      await sheet('labels-transition.png', frames, percentages.map(percent => percent + '%'), 3);

      const { document: { id: sampleOnly } } = /** @type {{document:{id:string}}} */ (await callJson(client, 'create_document', {
        name: '시안만 있는 화면', width: 1536, height: 1024
      }));
      await callJson(client, 'set_sample', { document: sampleOnly, path: (await loadDemo()).sample });
      await callJson(client, 'set_status', { document: sampleOnly, state: 'done' });
      const gate = Promise.withResolvers();
      await page.route('**/api/thumbnail/**', async route => { await gate.promise; await route.continue(); });
      try {
        await page.goto(app.origin + '/', { waitUntil: 'domcontentloaded' });
        await page.getByRole('button', { name: '카드', exact: true }).click();
        await page.waitForFunction(() => document.querySelectorAll('.sg-thumbnail img').length === 3);
        await page.evaluate(() => document.fonts.ready);
        const clip = { x: 0, y: 0, width: viewport.width, height: 510 };
        const before = await page.screenshot({ clip });
        gate.resolve(undefined);
        await page.waitForFunction(() => document.querySelectorAll('.sg-thumbnail img[data-loaded]').length === 3 &&
          !document.getAnimations().some(animation => animation.playState === 'running'));
        await sheet('list-loading.png', [before, await page.screenshot({ clip })], ['그림 오기 전', '그림이 온 뒤'], 2);
      } finally { gate.resolve(undefined); }
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
      await client.close();
    }
  } finally { await app.close(); }
} finally { await rm(temp, { recursive: true, force: true }); }

/** @param {string} name @param {Buffer[]} frames @param {string[]} labels @param {number} columns */
async function sheet(name, frames, labels, columns) {
  const { width, height } = await sharp(frames[0]).metadata();
  const gutter = 8;
  const caption = 32;
  const tiles = frames.flatMap((frame, index) => {
    const left = gutter + index % columns * (width + gutter);
    const top = gutter + Math.floor(index / columns) * (height + caption + gutter);
    const label = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${caption}">
      <text x="8" y="22" font-family="Malgun Gothic, sans-serif" font-size="18" fill="#ededeb">${labels[index]}</text></svg>`);
    return [{ input: label, left, top }, { input: frame, left, top: top + caption }];
  });
  const rows = Math.ceil(frames.length / columns);
  await sharp({ create: { width: columns * (width + gutter) + gutter, height: rows * (height + caption + gutter) + gutter,
    channels: 3, background: '#262626' } }).composite(tiles).png().toFile(join(output, name));
}
