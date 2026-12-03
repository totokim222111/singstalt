import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { chromium } from 'playwright-core';
import { startDemo } from '../examples/demo.js';
import { callJson, connect } from './fixtures.js';
import { firstRun } from './pptx-fixtures.js';

const temp = await mkdtemp(resolve('test/live-capture-'));
const dataDir = join(temp, 'documents');
const viewport = { width: 1440, height: 900 };
let app, client, browser;
const errors = [];
try {
  await mkdir('evidence', { recursive: true });
  await cp(resolve('test/fixtures/first-run'), join(dataDir, firstRun), { recursive: true });
  app = await startDemo({ port: 0, dataDir });
  client = await connect(app.origin);
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  await callJson(client, 'set_status', { document: 'demo', text: '메뉴 구성' });

  async function open(path, size = viewport) {
    const page = await browser.newPage({ viewport: size });
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(app.origin + path);
    return page;
  }

  async function capture(page, name) {
    await page.evaluate(() => document.fonts.ready.then(() => true));
    if (await page.locator('.sg-live-badge i').count()) {
      await page.waitForFunction(() => {
        const dot = document.querySelector('.sg-live-badge i');
        return dot && Number(getComputedStyle(dot).opacity) >= 0.85;
      });
    }
    await page.screenshot({ path: resolve('evidence', '11-' + name + '.png') });
  }

  async function waitForScene(page) {
    await page.locator('.sg-scene [data-node-id="root"]').waitFor();
    await page.locator('.sg-cursor').waitFor({ state: 'hidden' });
    await page.evaluate(() => document.fonts.ready.then(() => true));
  }

  const live = await open('/d/demo/live');
  await waitForScene(live);
  await live.locator('.sg-live-badge[data-state="live"]').waitFor();
  await capture(live, 'live-on-1440');

  const mobile = await open('/d/demo/live', { width: 390, height: 844 });
  await waitForScene(mobile);
  await mobile.locator('.sg-live-badge[data-state="live"]').waitFor();
  assert(await mobile.locator('.sg-live-title :is(h1, #status)').evaluateAll(
    elements => elements.every(element => element.scrollWidth <= element.clientWidth)));
  await capture(mobile, 'live-on-390');
  await mobile.close();

  const work = await open('/d/demo', viewport);
  await work.locator('.sg-live-badge[data-state="live"]').waitFor();
  const count = app.store.get('demo').batches.flatMap(batch => batch.ops).length;
  await work.waitForFunction(count => document.querySelector('#position')?.getAttribute('aria-valuetext') === count + ' / ' + count, count);
  await waitForScene(work);
  await capture(work, 'workspace-live-1440');
  await work.close();

  const list = await open('/');
  await list.locator('.sg-doc[href="/d/demo"] .sg-live-badge[data-state="live"]').waitFor();
  const old = list.locator('.sg-doc[href="/d/' + firstRun + '"]');
  await old.locator('time').waitFor();
  await list.locator('.sg-thumbnail img').evaluateAll(images => Promise.all(images.map(image => image.decode())));
  await capture(list, 'list-1440');
  await list.close();

  await callJson(client, 'set_status', { document: 'demo', state: 'done' });
  await live.locator('.sg-live-badge[data-state="done"]').waitFor();
  await live.locator('.sg-replay').waitFor();
  await waitForScene(live);
  await capture(live, 'live-done-1440');
  assert.deepEqual(errors, []);
} finally {
  await client?.close();
  await browser?.close();
  await app?.close();
  if (!resolve(temp).startsWith(resolve('test') + sep)) throw Error('Unexpected temporary directory');
  await rm(temp, { recursive: true, force: true });
}
