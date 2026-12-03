import assert from 'node:assert/strict';
import { test } from 'node:test';
import { access, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { startServer } from '../server/index.js';
import { startDemo } from '../examples/demo.js';
import { call, callJson, connect } from './fixtures.js';

/** @typedef {import('../server/library.js').Listing} Listing */
/** @typedef {import('playwright-core').Page} Page */
const desktop = { width: 1440, height: 900 };
const notice = '이 문서는 휴지통으로 옮겨졌습니다';
const wide = 'wide-book';
const phone = 'phone-flow';
const live = 'sample-luma-renewal';
const meta = { request: '제품 소개와 주요 메뉴를 한눈에 볼 수 있도록 구성해 주세요.' };

/** @param {Page} page @param {string} id */
const row = (page, id) => page.locator('[data-id="' + id + '"]');
/** @param {Page} page */
async function previewsReady(page) {
  await page.waitForFunction(() => {
    const previews = [...document.querySelectorAll('.sg-thumbnail')].filter(node => node.getBoundingClientRect().width > 0);
    return previews.length > 0 && previews.every(node => node.children.length > 0 &&
      [...node.querySelectorAll('img')].every(image => image.complete && image.naturalWidth > 0));
  });
}
/** @param {Page} page @param {string} name */
async function capture(page, name) {
  if (!process.env.SINGSTALT_LIST_EVIDENCE) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join('evidence', '14-' + name + '.png'), animations: 'disabled' });
}

/** @param {Awaited<ReturnType<typeof startServer>>} app */
async function seed(app) {
  const featured = [
    [wide, '가게 소개 자료', '신제품·매장·서비스를 소개하는 여섯 장', '#e8e1d3', '#1d382f'],
    [phone, '동네 카셰어링', '차량을 찾고 예약하는 세 화면', '#faf3e9', '#315b49'],
    ['report', '월간 운영 리포트', '매출과 방문 추이를 읽는 표지', '#e4edee', '#143a46'],
    ['trail', '오름 탐방 안내', '지도와 추천 탐방 코스', '#e2e9dd', '#2d493d'],
    ['type-a', 'Form A · 가입', '가입 화면 정리', '#f2e1dc', '#703126'],
    ['type-b', 'form B · 예약', '예약 화면 정리', '#e9e3ef', '#3f3658'],
    ['archive', '나무 공방 아카이브', '작업실의 새로운 소식', '#f0e9d5', '#4f3924']
  ];
  for (let i = 0; i < 10; i++) {
    featured.push(['proof-' + i, '시안 검토 ' + (i + 1), '검토용 작업본', '#e8ebeb', '#374750']);
  }
  for (const [id, name, request, paper, ink] of featured.reverse()) {
    const mobile = id === phone;
    const [width, height] = mobile ? [390, 844] : [1440, 900];
    await app.service.createDocument({ name, width, height, state: 'done' }, { id });
    const entry = app.store.get(id);
    const frames = ['root'];
    for (let i = 1; i < (id === wide ? 6 : mobile ? 3 : 1); i++) {
      const { frame } = await app.service.createFrame(entry, { name: name + ' ' + (i + 1), width, height });
      frames.push(frame.id);
    }
    if (!id.startsWith('proof-')) {
      await app.service.applyOps(entry, frames.flatMap((parent, i) => [
        { op: 'update', id: parent, props: { fill: paper } },
        { op: 'create', node: { type: 'text', parent, x: mobile ? 24 : 72, y: mobile ? 84 : 100, w: mobile ? 340 : 1150,
          text: mobile ? ['차량 찾기', '예약 확인', '이용 시작'][i] : name, size: mobile ? 36 : 100, weight: 700, color: ink } },
        { op: 'create', node: { type: 'rect', parent, x: mobile ? 24 : 72, y: mobile ? 560 : 480,
          w: mobile ? 340 : 1280, h: mobile ? 56 : 280, fill: ink } },
        { op: 'create', node: { type: 'text', parent, x: mobile ? 44 : 128, y: mobile ? 575 : 530, w: mobile ? 295 : 1000,
          text: mobile ? ['가까운 차량 보기', '예약하기', '차량 열기'][i] : request, size: mobile ? 17 : 44, color: paper } }
      ]), '목록 검수 문서');
      await app.service.setRequest(entry, id === wide ? meta.request : request, undefined);
      await app.service.setStatus(entry, undefined, 'done');
    }
  }
  await app.service.setStatus(app.store.get('demo'), undefined, 'done');
  await app.service.setStatus(app.store.get('sample-luma-headphones'), undefined, 'done');
  await app.service.setStatus(app.store.get(live), '홈과 메뉴를 그리는 중', 'live');
}

test('Document list and trash in Chrome', { timeout: 115000 }, async t => {
  await mkdir('evidence', { recursive: true });
  const temp = await mkdtemp(join(resolve('evidence'), 'list-e2e-'));
  const dataDir = join(temp, 'documents');
  const options = { port: 0, dataDir };
  /** @type {Awaited<ReturnType<typeof startServer>>|undefined} */
  let server;
  /** @type {import('playwright-core').Browser|undefined} */
  let browser;
  t.after(async () => {
    try { await browser?.close(); } finally {
      try { await server?.close(); } finally { await rm(temp, { recursive: true, force: true }); }
    }
  });
  for (const [sample, id] of [['luma-renewal', live], ['luma-headphones', 'sample-luma-headphones']]) {
    await cp(join('samples', sample, 'doc'), join(dataDir, id), { recursive: true });
  }
  let app = server = await startDemo(options);
  await seed(app);
  const asset = join(dataDir, wide, 'assets', 'preserved.bin');
  await writeFile(asset, 'document asset');
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: desktop });
  page.setDefaultTimeout(6500);
  /** @type {string[]} */
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  /** @param {string} [path] @returns {Promise<Listing[]>} */
  const api = async (path = '/api/documents') => (await fetch(app.origin + path)).json();
  /** @param {string} path @param {string[]} ids @param {Record<string,string>} [headers] */
  const post = (path, ids, headers = { Origin: app.origin, 'Content-Type': 'application/json' }) =>
    fetch(app.origin + path, { method: 'POST', headers, body: JSON.stringify({ ids }) });
  /** @param {string} id */
  const trashed = id => join(dataDir, '.trash', id);
  const currentIds = () => page.locator('#documents [data-id]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-id')));
  /** @param {string} name */
  const selectView = name => page.getByRole('button', { name, exact: true }).click();
  /** @param {string} id */
  const openMenu = id => row(page, id).getByRole('button', { name: '문서 메뉴' }).click();

  await t.test('T14 · list metadata, cold render and thumbnail reuse for 20 documents', async s => {
    /** @type {string[]} */
    const requests = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname.startsWith('/api/thumbnail/')) requests.push(request.url());
    });
    const metadata = (await api()).find(item => item.id === wide);
    assert.deepEqual([metadata?.frameCount, metadata?.firstFrame, metadata?.request?.text], [6, { w: 1440, h: 900 }, meta.request]);
    const start = performance.now();
    await page.goto(app.origin);
    await page.waitForFunction(() => document.querySelectorAll('.sg-library-card').length === 20);
    await previewsReady(page);
    const elapsed = performance.now() - start;
    assert.equal(await page.getByText(meta.request, { exact: true }).count(), 1);
    const count = requests.length;
    assert(count >= 20);
    let polls = 0;
    /** @param {import('playwright-core').Response} response */
    const countPolls = response => { if (new URL(response.url()).pathname === '/api/documents') polls++; };
    page.on('response', countPolls);
    await page.waitForTimeout(3350);
    assert(polls >= 3);
    assert.equal(requests.length, count, 'unchanged polling does not request thumbnails');
    page.off('response', countPolls);
    const png = requests.find(url => url.includes('/' + wide + '?'));
    assert(png);
    const first = await fetch(png);
    const etag = first.headers.get('etag');
    assert(etag);
    await first.arrayBuffer();
    const later = await fetch(png, { headers: { 'If-None-Match': etag } });
    assert.equal(later.status, 304);
    s.diagnostic(JSON.stringify({ renderMs: elapsed, initialRequests: count, unchangedRequests: requests.length - count, polls, cacheStatus: later.status }));
    await capture(page, 'list-cards-1440');
  });

  await t.test('T1 · three layouts, persisted choices and URL override', async () => {
    assert.equal(await page.locator('#documents').getAttribute('data-view'), 'cards');
    assert.equal(await page.locator('#documents').evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length), 3);
    await selectView('격자');
    assert.equal(await page.locator('#documents').getAttribute('data-view'), 'grid');
    assert.equal(await page.locator('#documents').evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length), 6);
    await previewsReady(page);
    await capture(page, 'list-grid-1440');
    await selectView('줄');
    await page.locator('#document-sort').selectOption('name');
    await page.reload();
    await page.locator('#documents[data-view="rows"] tbody tr').first().waitFor();
    assert.equal(await page.locator('#document-sort').inputValue(), 'name');
    await selectView('격자');
    await page.goto(app.origin + '/?view=rows');
    await page.locator('#documents[data-view="rows"] tbody tr').first().waitFor();
    await page.locator('#document-sort').selectOption('recent');
    await previewsReady(page);
    await capture(page, 'list-rows-1440');
  });

  await t.test('T2 · list API matches the row and numeric right edges', async s => {
    for (const item of await api()) {
      const current = row(page, item.id);
      assert.equal(await current.locator('.sg-frame-col').innerText(), String(item.frameCount));
      assert.equal(await current.locator('.sg-size-col').innerText(), item.firstFrame?.w + '×' + item.firstFrame?.h);
      assert.equal(await current.locator('.sg-operations-col').innerText(), String(item.operations));
      assert.equal(await current.locator('.sg-state-col').innerText(), item.state === 'live' ? 'LIVE' : '끝남');
      assert.equal(await current.locator('time').getAttribute('datetime'), item.updatedAt);
    }
    const deviations = [];
    for (const selector of ['.sg-frame-col', '.sg-operations-col']) {
      const positions = await page.locator('td' + selector).evaluateAll(cells => cells.map(cell => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        assertNumberStyle(cell);
        return range.getBoundingClientRect().right;
        /** @param {Element} node */
        function assertNumberStyle(node) {
          const style = getComputedStyle(node);
          if (style.textAlign !== 'end' || !style.fontVariantNumeric.includes('tabular-nums')) throw new Error('숫자 정렬');
        }
      }));
      deviations.push(Math.max(...positions) - Math.min(...positions));
    }
    assert(deviations.every(value => value <= 1));
    s.diagnostic('right-edge spread px: ' + deviations.join(' / '));
  });

  await t.test('T3 · full-width landscapes and three individually measured portraits', async s => {
    await selectView('카드');
    await previewsReady(page);
    /** @param {string} id */
    const geometry = id => row(page, id).locator('.sg-thumbnail').evaluate(node => {
      const b = node.getBoundingClientRect();
      return { box: { width: b.width, left: b.left, right: b.right, top: b.top, bottom: b.bottom },
        tiles: [...node.querySelectorAll('img')].map(image => image.getBoundingClientRect().toJSON()) };
    });
    const landscape = await geometry(wide);
    const mobile = await geometry(phone);
    assert.equal(landscape.tiles.length, 1);
    const coverage = landscape.tiles[0].width / landscape.box.width * 100;
    assert(coverage >= 95);
    assert.equal(mobile.tiles.length, 3);
    for (const [i, tile] of mobile.tiles.entries()) {
      assert(tile.left >= mobile.box.left && tile.right <= mobile.box.right);
      assert(tile.top >= mobile.box.top && tile.bottom <= mobile.box.bottom + .02);
      if (i) assert(Math.abs(tile.left - mobile.tiles[i - 1].right - 8) < .05);
    }
    s.diagnostic(JSON.stringify({ landscapeCoveragePct: coverage, landscapeWidth: landscape.box.width, portraitBox: mobile.box.width,
      portraitWidths: mobile.tiles.map(tile => tile.width), portraitHeights: mobile.tiles.map(tile => tile.height) }));
    await openMenu(phone);
    await capture(page, 'list-menu-1440');
    await page.keyboard.press('Escape');
  });

  await t.test('T4 · case-insensitive matches, empty query message and Korean sorting', async () => {
    const search = page.getByRole('searchbox', { name: '이름으로 찾기' });
    await search.fill('FoRm');
    assert.deepEqual((await currentIds()).sort(), ['type-a', 'type-b']);
    await search.fill('없는 글');
    await page.getByText("이름에 '없는 글'가 든 문서가 없습니다", { exact: true }).waitFor();
    await search.clear();
    const data = await api();
    await page.locator('#document-sort').selectOption('name');
    assert.deepEqual(await currentIds(), [...data].sort((a, b) => a.name.localeCompare(b.name, 'ko')).map(item => item.id));
    await page.locator('#document-sort').selectOption('recent');
    assert.deepEqual(await currentIds(), data.map(item => item.id));
  });

  await t.test('T5 · menu move, bulk move, undo and disk persistence across restart', async () => {
    const one = 'proof-0';
    await openMenu(one);
    await page.getByRole('menuitem', { name: '휴지통으로 옮기기' }).click();
    await page.getByText('문서 1개를 휴지통으로 옮겼습니다', { exact: true }).waitFor();
    await row(page, one).waitFor({ state: 'detached' });
    await access(trashed(one));
    await assert.rejects(access(join(dataDir, one)));
    await page.getByRole('button', { name: '되돌리기' }).click();
    await row(page, one).waitFor();
    await assert.rejects(access(trashed(one)));

    await selectView('줄');
    const selected = [phone, 'report', 'trail'];
    for (const id of selected) await row(page, id).getByRole('checkbox').check();
    await page.getByRole('heading', { name: '3개 선택' }).waitFor();
    await previewsReady(page);
    await capture(page, 'list-rows-selected-1440');
    await page.getByRole('button', { name: '휴지통으로 옮기기', exact: true }).click();
    await page.getByText('문서 3개를 휴지통으로 옮겼습니다', { exact: true }).waitFor();
    for (const id of selected) {
      await row(page, id).waitFor({ state: 'detached' });
      await access(trashed(id));
      await assert.rejects(access(join(dataDir, id)));
    }
    await capture(page, 'list-rows-selected-toast-1440');
    await page.getByRole('button', { name: '되돌리기' }).click();
    for (const id of selected) {
      await row(page, id).waitFor();
      await assert.rejects(access(trashed(id)));
    }

    assert.equal((await post('/api/documents/trash', ['report', 'trail', 'archive'])).status, 200);
    await app.close();
    app = server = await startServer(options);
    assert.deepEqual((await api('/api/trash')).map(item => item.id).sort(), ['archive', 'report', 'trail']);
    assert(['report', 'trail', 'archive'].every(id => !app.store.entries.has(id)));
    await app.service.setStatus(app.store.get(live), '홈과 메뉴를 그리는 중');
    await page.goto(app.origin + '/?view=cards');
    await row(page, live).waitFor();
    if (process.env.SINGSTALT_LIST_EVIDENCE) await previewsReady(page);
  });

  await t.test('T6 · live menu and checkbox disabled and mixed requests rejected atomically', async () => {
    await openMenu(live);
    assert(await page.getByRole('menuitem', { name: '휴지통으로 옮기기' }).isDisabled());
    assert(await row(page, live).getByRole('checkbox').isDisabled());
    assert(await page.getByText('라이브 중에는 옮길 수 없습니다', { exact: true }).isVisible());
    await capture(page, 'list-menu-live-1440');
    await page.keyboard.press('Escape');
    const response = await post('/api/documents/trash', [wide, live]);
    assert.equal(response.status, 409);
    for (const id of [wide, live]) {
      await access(join(dataDir, id, 'ops.jsonl'));
      await assert.rejects(access(trashed(id)));
    }
  });

  await t.test('T7 · trash restore, individual and bulk two-step confirmation, empty state', async () => {
    await page.goto(app.origin + '/trash');
    await row(page, 'report').waitFor();
    await previewsReady(page);
    await capture(page, 'trash-1440');
    await row(page, 'report').getByRole('button', { name: '되살리기' }).click();
    await row(page, 'report').waitFor({ state: 'detached' });
    await access(join(dataDir, 'report'));
    const item = row(page, 'trail');
    await item.getByRole('button', { name: '완전히 지우기', exact: true }).click();
    await item.getByText('완전히 지울까요? 되돌릴 수 없습니다', { exact: true }).waitFor();
    await access(trashed('trail'));
    await capture(page, 'trash-confirm-1440');
    await item.getByRole('button', { name: '취소', exact: true }).click();
    await access(trashed('trail'));
    await item.getByRole('button', { name: '완전히 지우기', exact: true }).click();
    await item.getByRole('button', { name: '지우기', exact: true }).click();
    await item.waitFor({ state: 'detached' });
    await assert.rejects(access(trashed('trail')));
    assert.equal((await post('/api/documents/trash', ['report'])).status, 200);
    await row(page, 'report').waitFor();
    await page.getByRole('button', { name: '모두 완전히 지우기' }).click();
    await access(trashed('archive'));
    await access(trashed('report'));
    await page.getByRole('button', { name: '지우기', exact: true }).click();
    await page.getByText('휴지통이 비어 있습니다', { exact: true }).waitFor();
    await assert.rejects(access(trashed('archive')));
    await assert.rejects(access(trashed('report')));
    await page.getByRole('link', { name: '문서 목록' }).click();
    assert(await page.getByRole('link', { name: /^휴지통/ }).isHidden());
  });

  await t.test('T8 · MCP hides trashed documents and restoring recovers their data', async s => {
    const client = await connect(app.origin);
    try {
      const before = (await api()).find(item => item.id === wide);
      assert(before);
      const tree = await call(client, 'get_tree', { document: wide });
      const log = await readFile(join(dataDir, wide, 'ops.jsonl'));
      const nodes = Object.keys(app.store.get(wide).scene.nodes).length;
      assert.equal((await post('/api/documents/trash', [wide])).status, 200);
      assert(!app.store.entries.has(wide));
      const result = await call(client, 'get_tree', { document: wide });
      assert.equal(result.isError, true);
      assert.equal(result.structuredContent?.error, '문서가 휴지통에 있습니다. 뷰어의 휴지통에서 되살릴 수 있습니다.');
      const listing = await callJson(client, 'list_documents');
      assert(!(/** @type {Listing[]} */ (listing.documents)).some(item => item.id === wide));
      assert.equal((await client.listTools()).tools.length, 35);
      assert.equal((await post('/api/trash/restore', [wide])).status, 200);
      assert.deepEqual((await api()).find(item => item.id === wide), before);
      assert.deepEqual((await call(client, 'get_tree', { document: wide })).content, tree.content);
      assert.deepEqual(await readFile(join(dataDir, wide, 'ops.jsonl')), log);
      assert.equal(await readFile(asset, 'utf8'), 'document asset');
      assert.equal(Object.keys(app.store.get(wide).scene.nodes).length, nodes);
      s.diagnostic(nodes + ' nodes, ' + before.operations + ' operations, identical log and asset');
    } finally { await client.close(); }
  });

  await t.test('T9 · three open surfaces stop connecting after trash notice', async s => {
    const context = await page.context().browser()?.newContext({ viewport: desktop });
    assert(context);
    await context.addInitScript(() => {
      const hits = /** @type {string[]} */ ([]);
      Object.assign(window, { socketAttempts: hits });
      const NativeSocket = window.WebSocket;
      window.WebSocket = class extends NativeSocket {
        /** @param {string|URL} url @param {string|string[]} [protocols] */
        constructor(url, protocols) { super(url, protocols); hits.push(String(url)); }
      };
    });
    try {
      const pages = await Promise.all(['', '/live', '/play'].map(async suffix => {
        const tab = await context.newPage();
        const ready = suffix === '/play' ? tab.locator('iframe').waitFor() :
          tab.waitForEvent('websocket', { predicate: ws => ws.url().endsWith('/ws/' + wide) });
        await tab.goto(app.origin + '/d/' + wide + suffix);
        await ready;
        return tab;
      }));
      const start = performance.now();
      assert.equal((await post('/api/documents/trash', [wide])).status, 200);
      const times = await Promise.all(pages.map(async tab => {
        await tab.getByRole('heading', { name: notice }).waitFor({ timeout: 3000 });
        assert(await tab.getByRole('link', { name: '문서 목록' }).isVisible());
        return performance.now() - start;
      }));
      assert(times.every(ms => ms <= 3000));
      await capture(pages[0], 'viewer-trashed-1440');
      await pages[0].waitForTimeout(10000);
      const sockets = await Promise.all(pages.map(tab => tab.evaluate(() => (
        /** @type {{socketAttempts:string[]}} */ (/** @type {unknown} */ (window)).socketAttempts.length))));
      assert.deepEqual(sockets, [1, 1, 0]);
      s.diagnostic(JSON.stringify({ noticeMs: times, extraSocketAttemptsOver10s: 0 }));
      for (const suffix of ['', '/live', '/play']) {
        const direct = await fetch(app.origin + '/d/' + wide + suffix);
        assert.equal(direct.status, 410);
        assert((await direct.text()).includes(notice));
      }
    } finally { await context.close(); }
  });

  await t.test('T10 · local same-origin JSON only, strict IDs and confined deletion', async () => {
    const missing = { 'Content-Type': 'application/json' };
    for (const path of ['/api/documents/trash', '/api/trash/restore', '/api/trash/delete']) {
      assert.equal((await post(path, [live], missing)).status, 403);
      assert.equal((await post(path, [live], { ...missing, Origin: 'https://example.test' })).status, 403);
      assert.equal((await post(path, [live], { ...missing, Origin: 'http://localhost:' + new URL(app.origin).port })).status, 403);
      assert.equal((await post(path, [live], { ...missing, Origin: 'http://127.0.0.1:1' })).status, 403);
      assert.equal((await post(path, [live], { Origin: app.origin, 'Content-Type': 'text/plain' })).status, 403);
      for (const invalid of ['a..b', '../' + live, 'child\\' + live, 'child/' + live]) {
        assert.equal((await post(path, [invalid])).status, 400);
      }
    }
    assert.equal((await post('/api/trash/delete', [wide, live])).status, 404);
    await access(join(dataDir, live, 'ops.jsonl'));
    await access(trashed(wide));
  });

  await t.test('T11 · keyboard tab order, visible focus, menu arrows and Esc', async () => {
    await page.goto(app.origin + '/?view=cards');
    await page.locator('.sg-doc').first().waitFor();
    const order = ['#find-name', '#document-sort', '[data-view="cards"]',
      '#trash-link', '.sg-doc', '.sg-document-toggle'];
    for (const selector of order) {
      await page.keyboard.press('Tab');
      assert(await page.locator(selector).first().evaluate(element => element === document.activeElement), selector);
      if (selector === '[data-view="cards"]') {
        await page.keyboard.press('ArrowRight');
        assert.equal(await page.locator('#documents').getAttribute('data-view'), 'grid');
        await page.keyboard.press('ArrowLeft');
        assert.equal(await page.locator('#documents').getAttribute('data-view'), 'cards');
      }
    }
    const button = page.getByRole('button', { name: '문서 메뉴' }).first();
    assert(await button.evaluate(element => element.matches(':focus-visible') && getComputedStyle(element).outlineStyle !== 'none'));
    for (const key of ['Enter', 'Space']) {
      await page.keyboard.press(key);
      assert.equal(await page.locator(':focus').innerText(), '열기');
      await page.keyboard.press('ArrowDown');
      assert.equal(await page.locator(':focus').innerText(), '캔버스만 보기');
      await page.keyboard.press('ArrowUp');
      assert.equal(await page.locator(':focus').innerText(), '열기');
      await page.keyboard.press('Escape');
      assert(await button.evaluate(element => element === document.activeElement));
      assert.equal(await button.getAttribute('aria-expanded'), 'false');
    }
  });

  await t.test('T12 · 360px layouts exactly match the viewport', async s => {
    const mobile = await page.context().browser()?.newPage({ viewport: { width: 360, height: 844 },
      isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
    assert(mobile);
    try {
      for (const view of ['cards', 'grid', 'rows', 'trash']) {
        await mobile.goto(app.origin + (view === 'trash' ? '/trash' : '/?view=' + view));
        await mobile.locator('#documents [data-id]').first().waitFor();
        /** @type {number[]} */
        const size = await mobile.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
        assert.deepEqual(size, [360, 360]);
        if (view !== 'trash' && view !== 'rows') {
          /** @type {number} */
          const columns = await mobile.locator('#documents').evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length);
          assert.equal(columns, view === 'cards' ? 1 : 2);
        }
        if (view === 'rows') {
          assert(await mobile.locator('td.sg-frame-col').first().isHidden());
          const staysOnOneLine = await row(mobile, live).locator('.sg-live-badge').evaluate(badge => {
            const range = document.createRange();
            range.selectNode(/** @type {Node} */ (badge.lastChild));
            const text = range.getBoundingClientRect();
            const cell = badge.closest('td')?.getBoundingClientRect();
            return range.getClientRects().length === 1 && Boolean(cell && text.right <= cell.right);
          });
          assert(staysOnOneLine, 'LIVE fits in the mobile status column');
        }
        s.diagnostic(view + ' ' + size.join(' / ') + ' px');
      }
      await mobile.setViewportSize({ width: 390, height: 844 });
      for (const view of ['cards', 'rows']) {
        await mobile.goto(app.origin + '/?view=' + view);
        await mobile.locator('#documents [data-id]').first().waitFor();
        if (view === 'cards') await previewsReady(mobile);
        await capture(mobile, 'list-' + view + '-390');
      }
    } finally { await mobile.close(); }
  });

  await t.test('T13 · three polling cycles preserve scroll, focus, menu, filter and selection', async s => {
    await page.goto(app.origin + '/?view=rows');
    const search = page.getByRole('searchbox');
    await search.fill('시안');
    await row(page, 'proof-0').getByRole('checkbox').check();
    await page.getByRole('heading', { name: '1개 선택' }).waitFor();
    const selectAll = page.getByRole('checkbox', { name: '보이는 문서 전체 선택' });
    await selectAll.click();
    await page.getByRole('heading', { name: '10개 선택' }).waitFor();
    await selectAll.click();
    assert(!(await row(page, 'proof-0').getByRole('checkbox').isChecked()));
    await search.clear();
    await page.setViewportSize({ width: 1440, height: 530 });
    // Keep a non-empty query with enough rows for a positive scroll offset.
    await search.fill('시안');
    await row(page, 'proof-9').getByRole('checkbox').check();
    await openMenu('proof-9');
    const offset = await page.evaluate(() => scrollY);
    assert(offset > 0);
    await page.keyboard.press('ArrowDown');
    let polls = 0;
    /** @param {import('playwright-core').Response} res */
    const count = res => { if (new URL(res.url()).pathname === '/api/documents') polls++; };
    page.on('response', count);
    await page.waitForTimeout(3350);
    page.off('response', count);
    assert(polls >= 3);
    assert.equal(await page.evaluate(() => scrollY), offset);
    assert.equal(await search.inputValue(), '시안');
    assert(await row(page, 'proof-9').getByRole('checkbox').isChecked());
    assert.equal(await page.locator(':focus').innerText(), '캔버스만 보기');
    assert(await page.getByRole('menu', { name: '문서 메뉴' }).isVisible());
    assert.deepEqual(errors, []);
    s.diagnostic(polls + ' refreshes, scrollY ' + offset + ' px preserved');
  });

  await t.test('Document list still opens against an already running server without the trash API', async () => {
    const legacy = await page.context().browser()?.newPage({ viewport: desktop });
    assert(legacy);
    try {
      await legacy.route('**/api/trash', route => route.fulfill({ status: 404 }));
      await legacy.route('**/api/documents', async route => {
        const response = await route.fetch();
        const documents = /** @type {Listing[]} */ (await response.json());
        await route.fulfill({ response, json: documents.map(({ frames, frameCount, firstFrame, request, ...item }) => item) });
      });
      await legacy.goto(app.origin + '/?view=cards');
      await previewsReady(legacy);
      assert(await row(legacy, phone).locator('img.sg-composite-preview').isVisible());
      assert(await row(legacy, phone).getByRole('checkbox').isHidden());
      await row(legacy, phone).getByRole('button', { name: '문서 메뉴' }).click();
      assert(await legacy.getByRole('menuitem', { name: '열기' }).isVisible());
      assert(await legacy.getByRole('menuitem', { name: '휴지통으로 옮기기' }).isHidden());
    } finally { await legacy.close(); }
  });
});
