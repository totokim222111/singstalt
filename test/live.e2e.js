import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cp, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { startServer } from '../server/index.js';
import { playback } from '../viewer/playback-config.js';
import { call, callJson, connect, exactMismatch, makeRects } from './fixtures.js';
import { firstRun } from './pptx-fixtures.js';

/** @typedef {import('../server/store.js').DocumentState} DocumentState */
/** @typedef {import('../server/store.js').LiveSession} LiveSession */
/** @typedef {{document:{id:string},live:string,state:DocumentState}} Created */
/** @typedef {{id:string,state:DocumentState}} Listed */
/** @typedef {import('playwright-core').Page} Page */

const root = '.sg-scene [data-node-id="root"]';
const nodes = '.sg-scene [data-node-id]:not([data-node-id="root"])';
const bar = '.sg-live-bar';
const badge = '.sg-live-badge';
const replay = '.sg-replay';
const fixture = resolve('test/fixtures/first-run');

/** @param {string} dataDir @param {number} timeout */
async function testServer(dataDir, timeout) {
  const previous = process.env.SINGSTALT_LIVE_TIMEOUT;
  process.env.SINGSTALT_LIVE_TIMEOUT = String(timeout);
  try { return await startServer({ port: 0, dataDir }); }
  finally {
    if (previous === undefined) delete process.env.SINGSTALT_LIVE_TIMEOUT;
    else process.env.SINGSTALT_LIVE_TIMEOUT = previous;
  }
}

/** @param {Page} page @param {number} count */
async function drawn(page, count) {
  await page.waitForFunction(({ count }) => {
    const scene = document.querySelector('.sg-scene');
    return scene?.shadowRoot?.querySelectorAll('[data-node-id]:not([data-node-id="root"])').length === count &&
      !document.querySelector('.sg-cursor:not([hidden])');
  }, { count }, { timeout: 22_000 });
}

/** @param {Page} page @param {DocumentState} state */
async function waitState(page, state) {
  const label = page.locator(badge + '[data-state="' + state + '"]');
  await label.waitFor({ timeout: 1000 });
  assert.equal(await label.textContent(), state === 'live' ? 'LIVE' : '끝남');
}

/** @param {Page} page */
async function assertNoControls(page) {
  const controls = page.locator(bar + ' :is(button, input, output)');
  assert((await controls.count()) > 0);
  for (const control of await controls.all()) {
    assert(!await control.isVisible());
  }
  assert(!await page.evaluate(() => Boolean(document.activeElement?.closest('.sg-live-bar'))));
}

test('Singstalt persisted live sessions and read-only broadcast playback', { timeout: 95_000 }, async t => {
  const temp = await mkdtemp(resolve('test/live-e2e-'));
  const data = join(temp, 'documents');
  await cp(fixture, join(data, firstRun), { recursive: true });
  /** @type {Awaited<ReturnType<typeof testServer>>|undefined} */
  let running;
  /** @type {Awaited<ReturnType<typeof connect>>|undefined} */
  let connected;
  /** @type {Awaited<ReturnType<typeof chromium.launch>>|undefined} */
  let browser;
  t.after(async () => {
    await connected?.close();
    await browser?.close();
    await running?.close();
    if (!resolve(temp).startsWith(resolve('test') + sep)) throw Error('Unexpected temporary directory');
    await rm(temp, { recursive: true, force: true });
  });
  let app = running = await testServer(data, 45_000);
  let client = connected = await connect(app.origin);
  const chrome = browser = await chromium.launch({ channel: 'chrome', headless: true });
  const viewport = { width: 1440, height: 900 };

  /** @param {string} name @param {DocumentState} [state] */
  const create = (name, state) => /** @type {Promise<Created>} */ (callJson(client, 'create_document', { name, preset: 'desktop', state }));
  /** @param {string} id @param {unknown[]} ops */
  const apply = (id, ops) => callJson(client, 'apply_ops', { document: id, ops });
  /** @param {string} id @param {DocumentState} state */
  const setState = (id, state) => callJson(client, 'set_status', { document: id, state });
  const listings = async () => (await /** @type {Promise<{documents:Listed[]}>} */ (callJson(client, 'list_documents'))).documents;
  /** @param {string} id @param {string} [mode] @param {import('playwright-core').BrowserContextOptions} [options] */
  async function open(id, mode = '/live', options = {}) {
    const page = await chrome.newPage({ viewport, ...options });
    try {
      await page.goto(app.origin + '/d/' + id + mode);
      await page.locator(root).waitFor();
      return page;
    } catch (error) {
      await page.close();
      throw error;
    }
  }
  /** @param {string} id @returns {Promise<LiveSession>} */
  const session = async id => JSON.parse(await readFile(join(data, id, 'state.json'), 'utf8'));

  await t.test('L1 · live and done survive restart; expired and legacy documents open done', async () => {
    const live = await create('기본 방송');
    const done = await create('완료 문서', 'done');
    const expired = await create('기한 지난 방송');
    assert.equal(live.state, 'live');
    assert.equal(live.live, app.origin + '/d/' + live.document.id + '/live');
    assert.equal(done.state, 'done');
    const original = await session(live.document.id);
    assert(original.startedAt && original.lastCalledAt);
    assert.equal(original.endedAt, null);
    const completed = await session(done.document.id);
    assert(completed.endedAt);
    assert.equal(completed.endReason, 'agent');
    await client.close();
    await app.close();
    const old = await session(expired.document.id);
    await writeFile(join(data, expired.document.id, 'state.json'), JSON.stringify({ ...old, lastCalledAt: Date.now() - 45_001 }));
    app = running = await testServer(data, 45_000);
    client = connected = await connect(app.origin);
    const states = Object.fromEntries((await listings()).map(item => [item.id, item.state]));
    assert.equal(states[live.document.id], 'live');
    assert.equal(states[done.document.id], 'done');
    assert.equal(states[expired.document.id], 'done');
    assert.equal(states[firstRun], 'done');
    assert.deepEqual(await session(live.document.id), original);
    assert.deepEqual(await session(done.document.id), completed);
    assert.equal((await session(expired.document.id)).endReason, 'timeout');
    await assert.rejects(stat(join(data, firstRun, 'state.json')), { code: 'ENOENT' });
  });

  await t.test('L2 · pointer and keyboard cannot reveal or focus broadcast playback controls', async () => {
    const { document: { id } } = await create('조작 없는 방송');
    await apply(id, makeRects(3));
    const page = await open(id);
    try {
      await assertNoControls(page);
      await page.mouse.move(250, 690);
      await delay(3100);
      await assertNoControls(page);
      for (const key of ['Space', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home']) {
        await page.keyboard.press(key);
        await assertNoControls(page);
      }
      for (let i = 0; i < 20; i++) {
        await page.keyboard.press('Tab');
        await assertNoControls(page);
      }
      assert.equal(await page.locator(nodes).count(), 3);
      assert.equal(await page.locator('#position').inputValue(), '3');
    } finally { await page.close(); }
  });

  await t.test('L3 · LIVE blinks every 1200ms and stays opaque with reduced motion', async () => {
    const { document: { id } } = await create('상태 표시');
    await callJson(client, 'set_status', { document: id, text: '레이아웃 구성 중' });
    for (const reducedMotion of /** @type {const} */ (['no-preference', 'reduce'])) {
      const page = await open(id, '/live', { reducedMotion });
      try {
        await waitState(page, 'live');
        assert.equal(await page.locator(badge).getAttribute('aria-label'), '라이브 중');
        assert.equal(await page.locator('#status').textContent(), '레이아웃 구성 중');
        const dot = page.locator(badge + ' > i');
        assert.equal(await dot.getAttribute('aria-hidden'), 'true');
        const metrics = await dot.evaluate(node => {
          const animations = node.getAnimations();
          const style = getComputedStyle(node);
          return { width: style.width, height: style.height, opacity: style.opacity,
            periods: animations.map(animation => animation.effect?.getTiming().duration),
            opacities: animations.flatMap(animation => animation.effect instanceof KeyframeEffect ?
              animation.effect.getKeyframes().map(frame => frame.opacity) : []) };
        });
        assert.equal(metrics.width, '8px');
        assert.equal(metrics.height, '8px');
        if (reducedMotion === 'reduce') {
          assert.deepEqual(metrics.periods, []);
          assert.equal(metrics.opacity, '1');
        } else {
          assert.deepEqual(metrics.periods, [1200]);
          assert.deepEqual(metrics.opacities, ['1', '0.2', '1']);
        }
      } finally { await page.close(); }
    }
  });

  await t.test('L4 · three live batches, retained 4× versus 1×, and a burst of 120 operations', async s => {
    const { document: { id } } = await app.service.createDocument(
      { name: '배속 검증', preset: 'desktop', state: 'done' }, { id: 'live-speed', speed: 4 });
    const fast = await open(id);
    const normal = await open(id);
    try {
      await normal.locator('#speed').click();
      await normal.getByRole('menuitemradio', { name: '1×', exact: true }).click();
      assert.equal(await fast.locator('#speed').getAttribute('value'), '4');
      await setState(id, 'live');
      await Promise.all([normal, fast].map(page => waitState(page, 'live')));
      const start = performance.now();
      for (let index = 0; index < 3; index++) await apply(id, makeRects(10, index * 10));
      const timings = await Promise.all([normal, fast].map(async page => {
        await drawn(page, 30);
        return performance.now() - start;
      }));
      assert.equal(Object.keys(app.store.get(id).scene.nodes).length - 1, 30);
      assert(timings[0] >= 30 * (playback.cursorMin + playback.drag + playback.rest));
      assert(Math.abs(timings[0] - timings[1]) <= timings[0] * 0.15, timings.join(' / '));
      s.diagnostic('1× / retained 4× on a live document: ' + timings.join(' / ') + ' ms');
    } finally {
      await fast.close();
      await normal.close();
    }

    const { document: { id: burst } } = await create('120개 조작');
    const page = await open(burst);
    try {
      const start = performance.now();
      await Promise.all(Array.from({ length: 3 }, (_, i) => apply(burst, makeRects(40, i * 40))));
      await drawn(page, 120);
      const ms = performance.now() - start;
      const expected = 120 * (playback.cursorMin + playback.drag + playback.rest);
      s.diagnostic('120 operations: ' + ms + ' ms; 1× minimum ' + expected + ' ms; half ' + expected / 2 + ' ms');
      assert(ms <= expected / 2);
      assert.equal(Object.keys(app.store.get(burst).scene.nodes).length - 1, 120);
    } finally { await page.close(); }
  });

  await t.test('L5 · explicit completion jumps to the end and leaves the replay bar accessible', async s => {
    const { document: { id } } = await create('방송 종료');
    await apply(id, makeRects(3));
    const page = await open(id);
    try {
      await apply(id, makeRects(12, 3));
      const start = performance.now();
      await setState(id, 'done');
      await waitState(page, 'done');
      await page.locator(replay).waitFor({ timeout: 1000 });
      await drawn(page, 15);
      const ms = performance.now() - start;
      s.diagnostic('completion, bar and final scene in ' + ms + ' ms');
      assert(ms <= 1000);
      assert.equal(await page.locator(badge).evaluate(node => node.getAnimations({ subtree: true }).length), 0);
      assert.equal(await page.locator(badge + ' i').count(), 0);
      assert.equal(await page.locator(badge).getAttribute('aria-label'), '끝남');
      assert(await page.locator(badge).evaluate(node => {
        const style = getComputedStyle(node);
        const probe = document.createElement('span');
        probe.style.color = 'var(--muted)';
        node.append(probe);
        const matches = style.color === getComputedStyle(probe).color;
        probe.remove();
        return matches;
      }));
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      assert.equal(await page.locator(replay).evaluate(node => node === document.activeElement), true);
      await delay(5000);
      assert(await page.locator(bar).isVisible());
      await page.keyboard.press('Space');
      assert.equal(await page.locator('#position').inputValue(), '0');
      await drawn(page, 15);
      assert.equal(await page.locator('#position').inputValue(), '15');
      assert(await page.locator(bar).isVisible());
    } finally { await page.close(); }
  });

  await t.test('L6 · appending during replay and explicit live from a scrubbed position resume at the end', async () => {
    const { document: { id } } = await create('방송 재개');
    await apply(id, makeRects(12));
    await setState(id, 'done');
    const page = await open(id);
    try {
      await page.locator(replay).click();
      await page.waitForFunction(() => {
        const index = Number(document.querySelector('input#position')?.getAttribute('aria-valuetext')?.split(' / ')[0]);
        return index > 0 && index < 12;
      });
      const result = await apply(id, makeRects(1, 12));
      assert.equal(result.state, 'live');
      await waitState(page, 'live');
      await assertNoControls(page);
      await drawn(page, Object.keys(app.store.get(id).scene.nodes).length - 1);
      await setState(id, 'done');
      await page.locator('#position').press('Home');
      assert.equal(await page.locator('#position').inputValue(), '0');
      await setState(id, 'live');
      await waitState(page, 'live');
      await drawn(page, 13);
      await assertNoControls(page);
    } finally { await page.close(); }
  });

  await t.test('L7 · 1500ms timeout broadcasts done; get_tree calls renew it for four seconds', async s => {
    const shortData = join(temp, 'short');
    const short = await testServer(shortData, 1500);
    const sdk = await connect(short.origin);
    const page = await chrome.newPage({ viewport });
    try {
      const start = performance.now();
      const idle = await /** @type {Promise<Created>} */ (callJson(sdk, 'create_document', { name: '시간 제한', preset: 'desktop' }));
      await page.goto(idle.live);
      await waitState(page, 'live');
      await page.locator(badge + '[data-state="done"]').waitFor({ timeout: 3000 });
      const ms = performance.now() - start;
      s.diagnostic('1500ms timeout visible in ' + ms + ' ms');
      assert(ms <= 3000);
      const expired = /** @type {LiveSession} */ (JSON.parse(await readFile(join(shortData, idle.document.id, 'state.json'), 'utf8')));
      assert.equal(expired.state, 'done');
      assert.equal(expired.endReason, 'timeout');
      assert(expired.endedAt && expired.lastCalledAt && expired.endedAt - expired.lastCalledAt >= 1500);

      const kept = await /** @type {Promise<Created>} */ (callJson(sdk, 'create_document', { name: '조회 중', preset: 'desktop' }));
      await page.goto(kept.live);
      const renewing = performance.now();
      for (let i = 0; i < 4; i++) {
        await delay(Math.max(0, renewing + (i + 1) * 1000 - performance.now()));
        assert(!Boolean((await call(sdk, 'get_tree', { document: kept.document.id })).isError));
        assert.equal(short.store.get(kept.document.id).session.state, 'live');
      }
      assert(performance.now() - renewing >= 4000);
      await waitState(page, 'live');
    } finally {
      await page.close();
      await sdk.close();
      await short.close();
    }
  });

  await t.test('L8 · status validates inputs and supports text-only and state-only updates', async () => {
    const { document: { id } } = await create('상태 입력');
    assert((await call(client, 'set_status', {})).isError);
    assert((await call(client, 'set_status', { document: id })).isError);
    assert((await call(client, 'set_status', { document: id, text: '가'.repeat(81) })).isError);
    assert.deepEqual(await callJson(client, 'set_status', { document: id, text: '그리는 중' }), { text: '그리는 중', state: 'live' });
    // 끝났다고만 알리면 "지금 하는 일" 문구는 지워진다. 끝내면서 준 문구는 남는다.
    assert.deepEqual(await setState(id, 'done'), { text: '', state: 'done' });
    assert.deepEqual(await callJson(client, 'set_status', { document: id, text: '3장 완성' }), { text: '3장 완성', state: 'done' });
    assert.equal((await session(id)).endReason, 'agent');
    const { tools } = await client.listTools();
    assert.match(tools.find(tool => tool.name === 'create_document')?.description ?? '', /라이브로 시작/);
    assert.match(tools.find(tool => tool.name === 'set_status')?.description ?? '', /state: "done".+다시 보기가 열립니다/);
  });

  await t.test('L9 · two viewers receive a transition and both listings expose state', async s => {
    const { document: { id } } = await create('시청자 둘');
    const first = await open(id), second = await open(id);
    try {
      const start = performance.now();
      await setState(id, 'done');
      const observed = await Promise.all([first, second].map(async page => {
        await waitState(page, 'done');
        return performance.now() - start;
      }));
      assert(observed.every(time => time <= 1000));
      s.diagnostic('both viewers: ' + observed.join(' / ') + ' ms');
      const http = /** @type {Listed[]} */ (await (await fetch(app.origin + '/api/documents')).json());
      const mcp = await listings();
      for (const rows of [http, mcp]) {
        assert(rows.every(item => item.state === 'live' || item.state === 'done'));
        assert.equal(rows.find(item => item.id === id)?.state, 'done');
      }
      assert.deepEqual(http, mcp);
    } finally {
      await second.close();
      await first.close();
    }
  });

  await t.test('L10 · workspace retains pausing, scrubbing and catching up while live', async () => {
    const { document: { id } } = await create('작업 화면');
    await apply(id, makeRects(12));
    const page = await open(id, '');
    try {
      await waitState(page, 'live');
      const workBar = page.locator('.sg-timeline');
      await workBar.waitFor();
      await workBar.getByRole('button', { name: '일시정지' }).click();
      await workBar.getByRole('slider').press('Home');
      await workBar.getByRole('button', { name: '재생', exact: true }).click();
      await workBar.getByRole('button', { name: '일시정지' }).click();
      await apply(id, makeRects(1, 12));
      await page.getByRole('button', { name: '라이브로 돌아가기' }).click();
      await drawn(page, 13);
    } finally { await page.close(); }
  });

  await t.test('L11 · only live cards show LIVE and completed cards show the time', async () => {
    const { document: { id: live } } = await create('라이브 카드');
    const { document: { id: done } } = await create('완료 카드', 'done');
    const page = await chrome.newPage({ viewport });
    try {
      await page.goto(app.origin);
      const current = page.locator('.sg-doc[href="/d/' + live + '"]');
      const finished = page.locator('.sg-doc[href="/d/' + done + '"]');
      await current.locator(badge + '[data-state="live"]').waitFor();
      assert.equal(await finished.locator(badge).count(), 0);
      assert(await finished.locator('time').isVisible());
      await page.waitForFunction(async () => {
        const listed = /** @type {Listed[]} */ (await (await fetch('/api/documents')).json());
        const marked = [...document.querySelectorAll('.sg-doc:has(.sg-live-badge)')]
          .map(link => link.getAttribute('href')?.split('/').at(-1)).sort();
        return JSON.stringify(marked) === JSON.stringify(
          listed.filter(row => row.state === 'live').map(row => row.id).sort());
      }, null, { timeout: 2500, polling: 200 });
    } finally { await page.close(); }
  });

  await t.test('L12 · all three legacy live-view artboards are pixel identical', async s => {
    const page = await open(firstRun, '/live', { reducedMotion: 'reduce' });
    try {
      await waitState(page, 'done');
      const boards = page.locator('.sg-canvas .sg-scene');
      await page.waitForFunction(() => {
        const boards = [...document.querySelectorAll('.sg-canvas')];
        return boards.length === 3 && boards.every(node => {
          const box = node.getBoundingClientRect();
          return box.x >= 0 && box.right <= innerWidth && box.y >= 0 && box.bottom <= innerHeight;
        });
      });
      assert.equal(await boards.count(), 3);
      for (const [index, board] of (await boards.all()).entries()) {
        const mismatch = await exactMismatch(await board.screenshot(), await readFile(join(fixture, 'live-stage-before-' + index + '.png')));
        assert.equal(mismatch, 0, 'artboard ' + index);
      }
      s.diagnostic('0 differing pixels across 3 artboards');
    } finally { await page.close(); }
  });
});
