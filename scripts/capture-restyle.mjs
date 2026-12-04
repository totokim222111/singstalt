import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { startServer } from '../server/index.js';
import { callJson, connect } from '../test/fixtures.js';
import { brewDocument, frameDocument } from './restyle-fixture.mjs';

const output = fileURLToPath(new URL('../evidence/restyle/', import.meta.url));
const reference = fileURLToPath(new URL('../design/ui-gestalt/final/shots/1b.png', import.meta.url));
const viewport = { width: 1536, height: 960 };
const temp = await mkdtemp(join(tmpdir(), 'singstalt-restyle-capture-'));
await mkdir(output, { recursive: true });
try {
  const app = await startServer({ port: 0, dataDir: join(temp, 'documents') });
  const client = await connect(app.origin);
  try {
    const browser = await chromium.launch({ channel: 'chrome', headless: true });
    try {
      const errors = /** @type {Error[]} */ ([]);
      const page = await browser.newPage({ viewport });
      page.on('pageerror', error => errors.push(error));
      await page.addInitScript(() => {
        const query = new URLSearchParams(location.search);
        if (!query.has('capture-draw')) return;
        for (const name of ['layers', 'props']) localStorage.setItem('sg-panel-' + name, query.get('panels') === '1' ? 'true' : 'false');
        const native = window.requestAnimationFrame.bind(window);
        // Hold the continuation one frame after the real drag draws its final size.
        // This keeps the real pointer, handles and panel state in place for the screenshot.
        window.requestAnimationFrame = callback => native(time => {
          const dimensions = document.querySelector('.sg-outline:has(.sg-handle) .sg-dimensions');
          if (dimensions?.textContent === '716 × 594') {
            document.documentElement.dataset.captureDraw = 'held';
            return;
          }
          callback(time);
        });
      });

      /** @param {string} url @param {string} ready */
      async function open(url, ready) {
        await page.goto(app.origin + url);
        await page.locator(ready).first().waitFor();
        await page.evaluate(async () => {
          await document.fonts.ready;
          const images = [...document.images, ...[...document.querySelectorAll('.sg-scene')]
            .flatMap(host => [...host.shadowRoot?.querySelectorAll('img') ?? []])];
          await Promise.all(images.filter(image => image.getAttribute('src')).map(image => image.decode()));
        });
      }
      /** @param {string} name */
      async function shot(name) {
        await page.screenshot({ path: join(output, name + '.png') });
        console.log(name + '.png');
      }

      const captures = /** @type {const} */ ([
        ['workspace-side-live', 'side', false],
        ['workspace-overlay-live', 'overlay', false],
        ['workspace-panels', 'side', true]
      ]);
      const brew = await brewDocument(client);
      const work = '/d/' + brew.id;
      for (const [name, mode, panels] of captures) {
        await open(work + '?motion=0&view=' + mode + '&capture-draw&panels=' + Number(panels), '.sg-scene img');
        if (panels) {
          for (const name of ['헤더 안쪽', '소개 문구', '대표 사진 영역', '구독 안내']) {
            await page.getByRole('button', { name: name + ' 하위 구조', exact: true })
              .evaluate(button => /** @type {HTMLElement} */ (button).click());
          }
        }
        await brew.drawPhoto();
        await page.locator('html[data-capture-draw="held"]').waitFor();
        assert.equal(await page.locator('.sg-outline .sg-handle:visible').count(), 4);
        assert(await page.locator('.sg-cursor').isVisible());
        await shot(name);
        await page.goto('about:blank');
        if (!panels) await callJson(client, 'undo', { document: brew.id, batches: 1 });
      }
      await brew.finish();

      const multi = await frameDocument(client);
      await open(work + '?motion=0&view=side', '.sg-scene img');
      for (const name of ['layers', 'props']) {
        const button = page.locator('#toggle-' + name);
        if (await button.getAttribute('aria-expanded') === 'true') await button.evaluate(button => /** @type {HTMLElement} */ (button).click());
      }
      await shot('workspace-done');
      await open('/d/' + multi + '?motion=0&view=side', '.sg-scene img');
      await page.locator('.sg-frames').getByRole('button', { name: '구독 안내', exact: true }).click();
      await shot('workspace-frames');

      const discarded = await brewDocument(client, '브루레터 초기 시안');
      await discarded.finish();
      await app.service.trashDocuments([discarded.id]);
      await brewDocument(client, '브루레터 다음 호');
      await open('/?motion=0', '.sg-doc img');
      await page.getByRole('button', { name: '카드', exact: true }).click();
      await shot('list-cards');
      await page.getByRole('button', { name: '줄', exact: true }).click();
      await page.locator('.sg-library-table img').first().waitFor();
      await shot('list-rows');
      await open('/trash?motion=0', '.sg-trash-table img');
      await shot('trash');
      await open(work + '/play?motion=0', '.sg-prototype-stage iframe');
      await page.frameLocator('iframe').locator('[data-node-id="root"]').waitFor();
      await page.frameLocator('iframe').locator('[data-node-id="root"]').evaluate(async () => {
        await document.fonts.ready;
        await Promise.all([...document.images].map(image => image.decode()));
      });
      await shot('play');
      await open(work + '/live?motion=0', '.sg-scene img');
      await shot('live');
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  } finally {
    await client.close();
    await app.close();
  }
  // 확정안 그림은 공개 저장소에 없는 작업 자료다. 있을 때만 나란히 붙인 비교 시트를 만든다.
  if (existsSync(reference)) {
    const width = 1192, height = 795;
    const inputs = await Promise.all([join(output, 'workspace-side-live.png'), reference].map((file, index) =>
      sharp(file).resize(width, height, { fit: 'contain', background: '#0d0d0d' }).png().toBuffer()
        .then(input => ({ input, top: 0, left: index * (width + 16) }))));
    await sharp({ create: { width: 2400, height, channels: 3, background: '#262626' } })
      .composite(inputs).png().toFile(join(output, 'design-compare.png'));
    console.log('design-compare.png');
  }
} finally { await rm(temp, { recursive: true, force: true }); }
