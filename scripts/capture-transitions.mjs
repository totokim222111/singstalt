import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { startServer } from '../server/index.js';
import { connect } from '../test/fixtures.js';
import { uiMotion } from '../viewer/playback-config.js';
import { brewDocument } from './restyle-fixture.mjs';

/** @typedef {import('playwright-core').Page} Page */
const output = fileURLToPath(new URL('../evidence/transitions/', import.meta.url));
const viewport = { width: 1536, height: 960 };
const percents = [0, 20, 40, 60, 80, 100];
const { move, wipe, fast, base } = uiMotion;
const temp = await mkdtemp(join(tmpdir(), 'singstalt-transitions-'));
const documents = join(temp, 'documents');
await mkdir(output, { recursive: true });
try {
  const app = await startServer({ port: 0, dataDir: documents });
  try {
    const client = await connect(app.origin);
    let work;
    try {
      const brew = await brewDocument(client);
      await brew.finish();
      work = '/d/' + brew.id;
    } finally { await client.close(); }

    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    try {
      const errors = /** @type {Error[]} */ ([]);
      const page = await browser.newPage({ viewport });
      page.on('pageerror', error => errors.push(error));
      for (const [name, start, controls, duration] of /** @type {const} */ ([
        ['side-to-overlay', 'side', ['button[data-mode="overlay"]'], move + wipe],
        ['overlay-to-canvas', 'overlay', ['button[data-mode="canvas"]'], wipe],
        ['canvas-to-side', 'canvas', ['button[data-mode="side"]'], move],
        ['side-to-canvas', 'side', ['button[data-mode="canvas"]'], move],
        ['layers-close', 'side', ['#toggle-layers'], move],
        ['both-panels-close', 'side', ['#toggle-layers', '#toggle-props'], move],
        ['export-menu-open', 'side', ['#export-toggle'], fast]
      ])) {
        await page.goto(app.origin + work + '?view=' + start);
        if (!name.includes('close')) {
          for (const panel of ['layers', 'props']) {
            const button = page.locator('#toggle-' + panel);
            if (await button.getAttribute('aria-expanded') === 'true') await button.evaluate(button => /** @type {HTMLElement} */ (button).click());
          }
          await page.waitForFunction(() => !document.getAnimations().some(animation =>
            animation.playState === 'running' && animation.id === 'workspace-camera'));
        }
        await ready(page);
        /** @type {Buffer[]} */
        const shots = [];
        for (const percent of percents) {
          const count = await seek(page, duration * percent / 100, percent === 0 ? [...controls] : [], name === 'side-to-overlay');
          if (percent === 0) assert(count > 0, name + ' did not animate');
          shots.push(await page.screenshot());
        }
        await sheet(name, shots);
        await page.evaluate(() => localStorage.clear());
      }

      await page.addInitScript(() => {
        window.addEventListener('pagereveal', event => {
          if (!event.viewTransition) return;
          void event.viewTransition.ready.then(() => {
            const animations = document.getAnimations();
            for (const animation of animations) { animation.pause(); animation.currentTime = 0; }
            document.documentElement.dataset.captureNavigation = String(animations.length);
          }, () => {});
        });
      });
      // Enter the list with animations enabled, but opt out on the outgoing workspace.
      await page.goto(app.origin + work + '?motion=0');
      await page.goto(app.origin + '/');
      const card = page.locator('.sg-doc[href="' + work + '"]');
      await card.locator('img').first().waitFor();
      await card.evaluate(async card => {
        await document.fonts.ready;
        await Promise.all([...card.querySelectorAll('img')].map(image => image.decode()));
      });
      const shots = [await page.screenshot()];
      await card.click();
      await page.waitForURL(app.origin + work);
      await page.waitForFunction(() => Number(document.documentElement.dataset.captureNavigation) > 0);
      for (const percent of percents.slice(1)) {
        await seek(page, base * percent / 100, [], false);
        if (percent === 100) await ready(page);
        shots.push(await page.screenshot());
      }
      await sheet('list-to-document', shots);
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  } finally { await app.close(); }
} finally { await rm(temp, { recursive: true, force: true }); }

/** @param {Page} page */
async function ready(page) {
  await page.locator('.sg-canvas .sg-scene [data-node-id="root"]').waitFor();
  await page.evaluate(async () => {
    await document.fonts.ready;
    const images = [...document.images, ...[...document.querySelectorAll('.sg-scene')]
      .flatMap(host => [...host.shadowRoot?.querySelectorAll('img') ?? []])];
    await Promise.all(images.filter(image => image.getAttribute('src')).map(image => image.decode()));
    await new Promise(requestAnimationFrame);
  });
}

/** @param {Page} page @param {number} time @param {string[]} controls @param {boolean} sequentialWipe */
function seek(page, time, controls, sequentialWipe) {
  return page.evaluate(async ({ time, controls, sequentialWipe, move }) => {
    for (const selector of controls) /** @type {HTMLElement} */ (document.querySelector(selector)).click();
    let count = 0;
    // Finishing the slide can create a new sweep. Seek both phases on the same elapsed timeline.
    for (let phase = 0; phase < 4; phase++) {
      let finished = false;
      const animations = document.getAnimations().filter(animation => animation.playState !== 'finished');
      count += animations.length;
      for (const animation of animations) {
        const duration = Number(animation.effect?.getComputedTiming().endTime);
        if (!Number.isFinite(duration)) continue;
        const elapsed = time - (sequentialWipe && animation.id === 'workspace-wipe' ? move : 0);
        if (elapsed >= duration) { animation.finish(); finished = true; }
        else { animation.pause(); animation.currentTime = Math.max(0, elapsed); }
      }
      await new Promise(requestAnimationFrame);
      if (!finished) return count;
    }
    return count;
  }, { time, controls, sequentialWipe, move });
}

/** @param {string} name @param {Buffer[]} shots */
async function sheet(name, shots) {
  const width = 768, height = 480, caption = 24, gutter = 8;
  const tiles = await Promise.all(shots.map(async (shot, index) => {
    const left = gutter + index % 3 * (width + gutter);
    const top = gutter + Math.floor(index / 3) * (height + caption + gutter);
    const label = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + caption + '">' +
      '<text x="8" y="16" font-family="monospace" font-size="13" fill="#ededeb">' + percents[index] + '%</text></svg>');
    return [{ input: label, left, top }, {
      input: await sharp(shot).resize(width, height).png().toBuffer(), left, top: top + caption
    }];
  }));
  await sharp({ create: { width: 3 * width + 4 * gutter, height: 2 * (height + caption) + 3 * gutter,
    channels: 3, background: '#0d0d0d' } }).composite(tiles.flat()).png().toFile(join(output, name + '.png'));
  console.log(name + '.png');
}
