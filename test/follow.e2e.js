import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { startServer } from '../server/index.js';
import { callJson, connect } from './fixtures.js';

/** @typedef {import('playwright-core').Page} Page */
/** @typedef {{document:{id:string},frame:{id:string}}} Created */
const viewport = { width: 1536, height: 960 };
const stage = '.sg-stage';
const follow = '.sg-follow';
const active = '.sg-frames .is-active';
const pressed = '.sg-frames [aria-pressed="true"]';
const groupSize = 8;
const setup = 2;

/** @param {{frame:string,after:number,drawing:boolean,work:boolean}} target */
function frameInView({ frame, after, drawing, work }) {
  const position = /** @type {HTMLInputElement} */ (document.querySelector('#position'));
  if (Number(position.value) < after) return false;
  const stage = document.querySelector('.sg-stage')?.getBoundingClientRect();
  const board = document.querySelector('.sg-canvas[data-frame="' + frame + '"]')?.getBoundingClientRect();
  if (!stage || !board || board.left < stage.left || board.right > stage.right ||
      board.top < stage.top || board.bottom > stage.bottom) return false;
  if (work && document.querySelector('.sg-frames [aria-pressed="true"]')?.getAttribute('data-frame') !== frame) return false;
  if (!drawing) return true;
  const pointer = document.querySelector('.sg-cursor:not([hidden])')?.getBoundingClientRect();
  return Boolean(pointer && pointer.left >= stage.left && pointer.right <= stage.right &&
    pointer.top >= stage.top && pointer.bottom <= stage.bottom && (!work ||
      document.querySelector('.sg-frames .is-active')?.getAttribute('data-frame') === frame));
}

/** @param {Page} page @param {string} frame @param {number} [after] @param {boolean} [drawing] @param {boolean} [work] */
async function waitFrame(page, frame, after = 0, drawing = false, work = true) {
  await page.waitForFunction(frameInView, { frame, after, drawing, work }, { timeout: 5000 });
}

/** @param {Page} page */
async function dragStage(page) {
  const box = await page.locator(stage).boundingBox();
  assert(box);
  await page.mouse.move(box.x + 25, box.y + 50);
  await page.mouse.down();
  await page.mouse.move(box.x + 120, box.y + 90, { steps: 3 });
  await page.mouse.up();
}

/** @param {Page} page @param {string} speed */
async function chooseSpeed(page, speed) {
  await page.locator('#speed').click();
  await page.getByRole('menuitemradio', { name: speed, exact: true }).click();
}

test('Workspace and live camera follow recorded operations', { timeout: 80_000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'singstalt-follow-'));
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

  /** @param {string} document @param {string} frame @param {string} label @param {number} [row] */
  async function draw(document, frame, label, row = 0) {
    const fill = ['#13495b', '#587468', '#985f3b', '#d0c4a4', '#536873', '#7b523d', '#876f56', '#263f4a'];
    const ops = Array.from({ length: groupSize }, (_, i) => ({ op: 'create', node: {
      type: 'rect', parent: frame, name: label + ' ' + (i + 1), fill: fill[i],
      x: 48 + (i % 4) * 176, y: 84 + row * 168 + Math.floor(i / 4) * 72, w: 152, h: 56
    } }));
    await callJson(client, 'apply_ops', { document, label, ops });
  }

  /** @param {boolean} done */
  async function makeDocument(done) {
    const { document: { id }, frame: { id: a } } = await /** @type {Promise<Created>} */ (callJson(client, 'create_document', {
      name: '프레임 A', width: 800, height: 500
    }));
    const frames = [a];
    for (const name of ['프레임 B', '프레임 C']) {
      const { frame } = await /** @type {Promise<Pick<Created,'frame'>>} */ (callJson(client, 'create_frame', {
        document: id, name, width: 800, height: 500
      }));
      frames.push(frame.id);
    }
    await draw(id, a, 'A · 첫 작업');
    if (done) {
      const sample = join(temp, 'reference.png');
      await sharp({ create: { width: 800, height: 500, channels: 3, background: '#e8e3d9' } }).png().toFile(sample);
      for (const frame of frames) await callJson(client, 'set_sample', { document: id, frame, path: sample });
      await draw(id, frames[1], 'B · 이어서');
      await draw(id, frames[2], 'C · 이어서');
      await draw(id, a, 'A · 마무리', 1);
      await callJson(client, 'set_status', { document: id, state: 'done' });
    }
    return { id, a, b: frames[1], c: frames[2] };
  }

  const done = await makeDocument(true);
  const total = setup + groupSize * 4;
  /** @param {string} [path] @param {string} [id] */
  async function open(path = '?view=side', id = done.id) {
    await page.goto(app.origin + '/d/' + id + path);
    await page.waitForFunction(() => document.querySelectorAll('.sg-canvas').length === 3);
  }
  const play = page.locator('#play');
  const restart = page.locator('#restart');
  const position = page.locator('#position');
  const followButton = page.locator(follow);
  const current = page.locator(active);
  const selected = page.locator(pressed);

  /** @param {string} [speed] */
  async function replay(speed = '4×') {
    await chooseSpeed(page, speed);
    await restart.click();
    assert.equal(await position.inputValue(), '0');
    await play.click();
  }

  await t.test('F-1 · completed workspace follows A → B → C → A before its first pointer in each group', async s => {
    await open();
    await page.evaluate(() => {
      /** @type {{frame:string,index:number,start:number,inside?:number,pointerIndex?:number}[]} */
      const visits = [];
      /** @type {{frame:string,index:number,board:boolean,pointer:boolean}[]} */
      const misses = [];
      const surface = /** @type {HTMLElement} */ (document.querySelector('.sg-stage'));
      const position = /** @type {HTMLInputElement} */ (document.querySelector('#position'));
      const pointer = /** @type {HTMLElement} */ (surface.querySelector('.sg-cursor'));
      function sample() {
        requestAnimationFrame(sample);
        const selected = document.querySelector('.sg-frames [aria-pressed="true"].is-active');
        const frame = selected?.getAttribute('data-frame');
        if (!frame) return;
        const index = Number(position.value);
        const now = performance.now();
        if (visits.at(-1)?.frame !== frame) visits.push({ frame, index, start: now });
        const visit = /** @type {typeof visits[number]} */ (visits.at(-1));
        const stage = surface.getBoundingClientRect();
        /** @param {Element|null} node */
        const inside = node => {
          const bounds = node?.getBoundingClientRect();
          return Boolean(bounds && bounds.left >= stage.left && bounds.right <= stage.right &&
            bounds.top >= stage.top && bounds.bottom <= stage.bottom);
        };
        const board = inside(surface.querySelector('.sg-canvas[data-frame="' + frame + '"]'));
        if (board) visit.inside ??= now - visit.start;
        if (!pointer.hidden) {
          visit.pointerIndex ??= index;
          const pointerInside = inside(pointer);
          if (!board || !pointerInside) misses.push({ frame, index, board, pointer: pointerInside });
        }
      }
      requestAnimationFrame(sample);
      Object.assign(window, { followTrace: { visits, misses } });
    });
    await replay();
    await page.waitForFunction(end => document.querySelector('#position')?.getAttribute('aria-valuetext') === end + ' / ' + end &&
      !document.querySelector('.sg-frames .is-active'), total);
    const trace = await page.evaluate(() => /** @type {{followTrace:{visits:Array<{
      frame:string,index:number,inside?:number,pointerIndex?:number}>,misses:unknown[]}}} */ (/** @type {unknown} */ (window)).followTrace);
    const first = trace.visits.findIndex(visit => visit.frame === done.a && visit.index === setup);
    assert(first >= 0, JSON.stringify(trace.visits));
    const visits = trace.visits.slice(first);
    assert.deepEqual(visits.map(visit => visit.frame), [done.a, done.b, done.c, done.a]);
    assert.deepEqual(trace.misses, []);
    for (const [i, visit] of visits.entries()) {
      assert.equal(visit.index, setup + i * groupSize);
      assert(visit.inside !== undefined && visit.inside <= 400, JSON.stringify(visit));
      assert(visit.pointerIndex !== undefined && visit.pointerIndex <= visit.index + 1, JSON.stringify(visit));
    }
    s.diagnostic('A / B / C / A fully in view after ' + visits.map(visit => visit.inside?.toFixed(1)).join(' / ') + ' ms');
    await followButton.waitFor({ state: 'hidden' });
  });

  await t.test('F-2 · live batches change the workspace frame and leave the dot on the last one', async () => {
    const doc = await makeDocument(false);
    await open('?view=canvas', doc.id);
    for (const [i, frame] of [doc.b, doc.c].entries()) {
      await draw(doc.id, frame, i === 0 ? '둘째 작업' : '셋째 작업');
      await waitFrame(page, frame, setup + (i + 2) * groupSize, true);
      await page.locator('.sg-cursor').waitFor({ state: 'hidden' });
      assert.equal(await current.getAttribute('data-frame'), frame);
    }
    const dot = await current.evaluate(button => {
      const style = getComputedStyle(button, '::before');
      return [style.width, style.height, style.backgroundColor];
    });
    assert.deepEqual(dot, ['6px', '6px', 'rgb(255, 90, 51)']);
    await page.getByRole('button', { name: '전체', exact: true }).click();
    await followButton.waitFor();
    await page.keyboard.press('0');
    await waitFrame(page, doc.c);
    assert(!await followButton.isVisible());
    const box = await page.locator(stage).boundingBox();
    assert(box);
    await page.mouse.move(box.x + 50, box.y + 50);
    await page.mouse.wheel(0, -300);
    await followButton.waitFor();
    const button = await followButton.boundingBox();
    assert(button);
    assert.equal(button.height, 32);
    assert.equal(box.y + box.height - (button.y + button.height), 16);
    assert(Math.abs(button.x + button.width / 2 - (box.x + box.width / 2)) < 1);
    await page.locator('#zoom').click();
    await waitFrame(page, doc.c);
    assert(!await followButton.isVisible());
  });

  await t.test('F-3 · a frame choice holds through another group until Follow is clicked', async () => {
    await open();
    await replay('2×');
    await waitFrame(page, done.a, setup + 1, true);
    await page.locator('.sg-frames [data-frame="' + done.c + '"]').click();
    await followButton.waitFor();
    await page.locator(active + '[data-frame="' + done.b + '"]').waitFor();
    assert.equal(await selected.getAttribute('data-frame'), done.c);
    await followButton.click();
    assert(await page.evaluate(frameInView, { frame: done.b, after: 0, drawing: false, work: true }));
    assert(!await followButton.isVisible());
  });

  await t.test('F-4 · a stage drag holds the camera until playback resumes', async () => {
    await open();
    await replay('2×');
    await waitFrame(page, done.a, setup + 1, true);
    await dragStage(page);
    await followButton.waitFor();
    const transform = await page.locator('.sg-world').evaluate(world => getComputedStyle(world).transform);
    await page.locator(active + '[data-frame="' + done.b + '"]').waitFor();
    assert.equal(await selected.getAttribute('data-frame'), done.a);
    assert.equal(await page.locator('.sg-world').evaluate(world => getComputedStyle(world).transform), transform);
    await play.click();
    assert.equal(await current.count(), 0);
    assert(!await followButton.isVisible());
    await play.click();
    await waitFrame(page, done.b);
    assert(!await followButton.isVisible());
  });

  await t.test('F-5 · a timeline click immediately fits the frame at the new position', async () => {
    await open();
    await page.locator('.sg-segment[title="B · 이어서"] .sg-ticks i').nth(2).click();
    assert.equal(await position.inputValue(), String(setup + groupSize + 3));
    assert(await page.evaluate(frameInView, { frame: done.b, after: 0, drawing: false, work: true }));
    assert.equal(await current.count(), 0);
  });

  await t.test('F-6 · a frame deep link stays pinned until play turns follow back on', async () => {
    await open('?view=side&frame=' + done.c);
    await waitFrame(page, done.c);
    await page.locator('.sg-segment[title="B · 이어서"] .sg-ticks i').nth(2).click();
    assert.equal(await selected.getAttribute('data-frame'), done.c);
    await play.click();
    await waitFrame(page, done.b, setup + groupSize + 3, true);
    assert(!await followButton.isVisible());
  });

  await t.test('F-7 · the large view follows after a drag and replay', async () => {
    await open('/live');
    await dragStage(page);
    assert(!await followButton.isVisible());
    await chooseSpeed(page, '4×');
    await page.locator('.sg-replay').click();
    await waitFrame(page, done.b, setup + groupSize, true, false);
    assert(!await followButton.isVisible());
  });

  await t.test('F-8 · reduced motion and motion=0 fit the next frame without a running camera animation', async () => {
    const doc = await makeDocument(false);
    try {
      for (const mode of ['reduce', 'query']) {
        await page.emulateMedia({ reducedMotion: mode === 'reduce' ? 'reduce' : 'no-preference' });
        await open('?view=canvas' + (mode === 'query' ? '&motion=0' : ''), doc.id);
        const frame = mode === 'reduce' ? doc.b : doc.c;
        await draw(doc.id, frame, '동작 감소');
        await page.locator(active + '[data-frame="' + frame + '"]').waitFor();
        const fit = await page.evaluate(frameInView, { frame, after: 0, drawing: false, work: true });
        assert(fit);
        assert.equal(await page.locator('.sg-world').evaluate(world => world.getAnimations().length), 0);
      }
    } finally { await page.emulateMedia({ reducedMotion: 'no-preference' }); }
  });

  const evidence = process.env.SINGSTALT_FOLLOW_EVIDENCE;
  if (evidence) {
    await open();
    await replay('1×');
    const images = [];
    for (const [i, frame] of [done.a, done.b, done.c, done.a].entries()) {
      await waitFrame(page, frame, setup + i * groupSize + 4, true);
      images.push(await page.screenshot());
    }
    await mkdir(dirname(evidence), { recursive: true });
    await sharp({ create: { width: viewport.width * 2, height: viewport.height * 2, channels: 3, background: '#0d0d0d' } })
      .composite(images.map((input, i) => ({ input, left: i % 2 * viewport.width, top: Math.floor(i / 2) * viewport.height })))
      .png().toFile(evidence);
  }
});
