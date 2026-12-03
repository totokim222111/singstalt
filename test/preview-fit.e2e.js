import assert from 'node:assert/strict';
import { exec, spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { JSONRPCMessageSchema, LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { startServer } from '../server/index.js';
import { call, callJson, connect } from './fixtures.js';

const text = '이번 달 원두는 로스터가 직접 고릅니다';
const fonts = ['Pretendard', 'Noto Serif KR', 'Nanum Pen Script', 'East Sea Dokdo', 'IBM Plex Sans KR', 'Gaegu']
  .map(font => ({ font }));
const candidates = fonts.slice(0, 4);
const run = promisify(exec);
/** @typedef {{document:{id:string,tokens:{colors:Record<string,string>,numbers:Record<string,number>}},viewer:string,live:string}} Created */
/** @typedef {{x:number,y:number,w:number,h:number,lines:number,inkWidth:number,fill:number|null,overflow:boolean}} PreviewRow */
/** @typedef {{width:number,height:number,path:string,rows:PreviewRow[]}} Preview */
/** @typedef {{results:Array<{id:string,box:{h:number}}>}} Applied */

/** @param {import('@modelcontextprotocol/sdk/types.js').CallToolResult} result */
function png(result) {
  assert(!result.isError, JSON.stringify(result.structuredContent ?? result.content));
  const image = result.content.find(item => item.type === 'image');
  assert(image && image.mimeType === 'image/png');
  return Buffer.from(image.data, 'base64');
}

/** @param {Buffer} image @param {number} x @param {number} y */
function pixel(image, x, y) {
  return sharp(image).removeAlpha().extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer();
}

test('Singstalt font fit, local images, guides and kit prompts', { timeout: 60000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'singstalt-fit-'));
  const dataDir = join(temp, 'data'), guideDir = join(temp, 'guide'), kitsDir = join(temp, 'kits');
  /** @type {Awaited<ReturnType<typeof startServer>>|undefined} */
  let app;
  /** @type {Client|undefined} */
  let client;
  t.after(async () => {
    try { await client?.close(); }
    finally {
      try { await app?.close(); }
      finally { await rm(temp, { recursive: true, force: true }); }
    }
  });
  await cp('server/guide', guideDir, { recursive: true });
  await mkdir(kitsDir);
  const neutral = JSON.parse(await readFile('kits/neutral.json', 'utf8'));
  await writeFile(join(kitsDir, 'neutral.json'), JSON.stringify(neutral));
  await writeFile(join(kitsDir, 'extra.json'), JSON.stringify({
    ...neutral, id: 'extra', colors: { ...neutral.colors, surface: '#237659' },
    numbers: { ...neutral.numbers, radiusTag: 20 }
  }));
  async function start() {
    const server = await startServer({ port: 0, dataDir, guideDir, kitsDir });
    app = server;
    client = await connect(server.origin);
    return client;
  }
  const http = await start();
  const { document: { id: document }, viewer } = /** @type {Created} */ (await callJson(http, 'create_document', {
    name: '글꼴 칸', width: 800, height: 1000
  }));
  const base = { document, text, size: 64, fonts: candidates };
  /** @param {Record<string,unknown>} [options] */
  async function preview(options = {}) {
    const result = await call(http, 'preview_fonts', { ...base, ...options });
    return { image: png(result), meta: /** @type {Preview} */ (result.structuredContent) };
  }
  const wrapped = await preview({ width: 600, maxLines: 1 });

  await t.test('H1 · candidate lines agree with fixed-width text node heights', async s => {
    /** @param {{width:number,lineHeight?:number,letterSpacing?:number,text?:string}} options @param {Preview} meta */
    async function verify({ width, lineHeight, letterSpacing, text: sample = text }, meta) {
      const { results } = /** @type {Applied} */ (await callJson(http, 'apply_ops', {
        document, ops: candidates.map(({ font }, i) => ({
          op: 'create', node: { type: 'text', text: sample, x: 0, y: i * 220, w: width, font, size: 64, lineHeight, letterSpacing }
        }))
      }));
      const counts = results.map(({ box }) => Math.round(box.h / (lineHeight ?? 64 * 1.2)));
      assert.deepEqual(meta.rows.map(row => row.lines), counts);
      assert.equal(counts.length, 4);
      return counts;
    }
    const counts = await verify({ width: 600 }, wrapped.meta);
    assert(new Set(wrapped.meta.rows.map(row => row.inkWidth)).size > 1);
    s.diagnostic(candidates.map(({ font }, i) => font + ' ' + counts[i] + ' lines').join(', '));
    const options = { width: 600, lineHeight: 90, letterSpacing: 3, text: text + '\n\n한 줄 더' };
    const multiline = await preview(options);
    await verify(options, multiline.meta);
  });

  await t.test('H2 · line limit, ink fill and oversized words', async s => {
    assert.equal(wrapped.meta.rows.length, candidates.length);
    for (const row of wrapped.meta.rows) {
      assert.equal(row.overflow, row.lines > 1);
      assert.equal(row.fill, Math.round(row.inkWidth / 600 * 100) / 100);
      assert(row.fill !== null && row.fill > 0);
      if (!row.overflow) assert(row.fill <= 1);
    }
    const fitting = await preview({ width: 600, text: '이번 달 원두', maxLines: 1 });
    assert(fitting.meta.rows.every(row => row.lines === 1 && !row.overflow && row.fill !== null && row.fill <= 1));
    const longWord = await preview({ width: 200, text: 'Uncharacteristically' });
    assert(longWord.meta.rows.every(row => row.lines > 1 && row.overflow));
    s.diagnostic(JSON.stringify(wrapped.meta.rows.map(({ inkWidth, fill, overflow }) => [inkWidth, fill, overflow])));
  });

  await t.test('H3 · unconstrained preview uses the original single-line layout', async s => {
    const plain = await preview();
    const normalized = await preview({ text: text.replace(' 달 ', '\n달\t') });
    const info = await sharp(plain.image).metadata();
    const rowHeight = Math.ceil(64 * 1.65 + 8);
    assert.equal(info.height, rowHeight * candidates.length);
    assert.deepEqual(plain.meta.rows.map(({ x, y, w, h, lines, fill }) => ({ x, y, w, h, lines, fill })),
      candidates.map((_, i) => ({ x: 306, y: i * rowHeight, w: plain.meta.width - 306, h: rowHeight, lines: 1, fill: null })));
    assert.deepEqual(normalized.image, plain.image);
    s.diagnostic(info.width + '×' + info.height + ', four single lines');
  });

  await t.test('H4 · PNG is stored and both column rules are visible', async s => {
    assert.equal(dirname(wrapped.meta.path), join(dataDir, document, 'previews'));
    assert.deepEqual(await readFile(wrapped.meta.path), wrapped.image);
    for (const row of wrapped.meta.rows) {
      for (const y of [row.y + 2, row.y + row.h - 3]) {
        assert.notDeepEqual(await pixel(wrapped.image, row.x, y), await pixel(wrapped.image, row.x - 1, y));
        assert.notDeepEqual(await pixel(wrapped.image, row.x + row.w, y), await pixel(wrapped.image, row.x + row.w + 1, y));
      }
    }
    s.diagnostic('vertical rules at x=306 and x=906');
    if (process.env.SINGSTALT_FIT_EVIDENCE === '1') {
      const evidence = await preview({ width: 600, fonts });
      await mkdir('evidence', { recursive: true });
      await writeFile('evidence/fonts-fit.png', evidence.image);
      s.diagnostic('evidence/fonts-fit.png ' + evidence.meta.width + '×' + evidence.meta.height +
        ' ' + JSON.stringify(evidence.meta.rows.map(({ lines, inkWidth, fill }) => [lines, inkWidth, fill])));
    }
  });

  await t.test('H12 · newly added guides resolve immediately and appear in errors', async s => {
    const added = 'Test fixture for a new guide topic.\n';
    await writeFile(join(guideDir, 'test-topic.md'), added);
    const matching = await call(http, 'get_guide', { topic: 'test-topic' });
    assert.deepEqual(matching.content, [{ type: 'text', text: added }]);
    const missing = await call(http, 'get_guide', { topic: '../test-topic' });
    assert(missing.isError);
    assert.match(String(missing.structuredContent?.error), /사용 가능: .*\btest-topic\b/);
    s.diagnostic('test-topic registered with no restart');
  });

  await t.test('H13 · additional kit keys drive color and corner radius', async s => {
    const { document: added } = /** @type {Created} */ (await callJson(http, 'create_document', {
      name: '추가 토큰', width: 800, height: 480, kit: 'extra'
    }));
    assert.equal(added.tokens.colors.surface, '#237659');
    assert.equal(added.tokens.numbers.radiusTag, 20);
    await callJson(http, 'apply_ops', { document: added.id, ops: [
      { op: 'create', node: { type: 'rect', x: 32, y: 32, w: 96, h: 96, fill: '$surface', radius: '$radiusTag' } }
    ] });
    const image = png(await call(http, 'screenshot', { document: added.id }));
    assert.equal((await pixel(image, 80, 80)).toString('hex'), '237659');
    assert.equal((await pixel(image, 33, 33)).toString('hex'), neutral.colors.page.slice(1).toLowerCase());
    assert.equal((await pixel(image, 55, 33)).toString('hex'), '237659');
    s.diagnostic('surface #237659 and radiusTag 20px visible on the node');
  });

  await t.test('H14 · matching single frame is full bleed and portrait keeps its aspect', async s => {
    /** @param {number} width @param {number} height */
    const compose = (width, height) => callJson(http, 'compose_sample_prompt', {
      kit: 'neutral', frames: [{ name: 'Screen', width, height }], product: 'Coffee', copy: text,
      imageSize: { width: 3072, height: 2048 }
    });
    const full = await compose(1536, 1024);
    assert.deepEqual(full.regions, [{ frame: 'Screen', x: 0, y: 0, w: 3072, h: 2048 }]);
    assert.match(String(full.prompt), /edge to edge/);
    const portrait = await compose(390, 844);
    const [region] = /** @type {Array<{x:number,y:number,w:number,h:number}>} */ (portrait.regions);
    assert(region.x > 0 && region.y > 0 && region.x + region.w < 3072 && region.y + region.h < 2048);
    const aspectError = Math.abs((region.w / region.h) / (390 / 844) - 1);
    assert(aspectError <= 0.01);
    assert.match(String(portrait.prompt), /solid-color background outside the screens/);
    s.diagnostic('3072×2048 and ' + JSON.stringify(region) + ', aspect error ' + (aspectError * 100) + '%');
  });

  await t.test('H11 · imported raster plays in place, persists and exports', async s => {
    const path = join(temp, 'source.png');
    await sharp({ create: { width: 32, height: 24, channels: 3, background: '#bb471d' } }).png().toFile(path);
    const source = await readFile(path);
    const node = { type: 'image', path, x: 28, y: 28, w: 32, h: 24 };
    const bad = await call(http, 'apply_ops', { document, ops: [{ op: 'create',
      node: { ...node, fromSample: { x: 0, y: 0, w: 32, h: 24 } }
    }] });
    assert(bad.isError);
    assert.match(String(bad.structuredContent?.error), /path와 fromSample/);
    const chrome = await chromium.launch({ channel: 'chrome', headless: true });
    let asset;
    try {
      const page = await chrome.newPage();
      await page.goto(viewer);
      await page.locator('.sg-scene [data-node-id="root"]').waitFor();
      await page.evaluate(() => {
        const { document } = window;
        document.documentElement.dataset.imagePlayback = '';
        const shadow = document.querySelector('.sg-scene')?.shadowRoot;
        const observer = new MutationObserver(() => {
          const state = document.documentElement.dataset;
          if (document.querySelector('.sg-placeholder') && !state.imagePlayback) state.imagePlayback = 'placeholder';
          if (shadow?.querySelector('img[data-node-type="image"]')) state.imagePlayback += ':image';
        });
        observer.observe(document.body, { childList: true, subtree: true });
        if (shadow) observer.observe(shadow, { childList: true, subtree: true });
      });
      const { results: [{ id }] } = /** @type {Applied} */ (await callJson(http, 'apply_ops', { document,
        ops: [{ op: 'create', node }] }));
      const image = page.locator('.sg-scene img[data-node-id="' + id + '"]');
      await image.waitFor();
      assert.match(await page.locator('html').getAttribute('data-image-playback') ?? '', /^placeholder:image/);
      asset = new URL(await image.getAttribute('src') ?? '', viewer).pathname.split('/').at(-1);
    } finally {
      await chrome.close();
    }
    assert(asset);
    assert.deepEqual(await readFile(join(dataDir, document, 'assets', asset)), source);
    const region = { x: 28, y: 28, w: 32, h: 24 };
    /** @param {Client} current */
    async function verify(current) {
      const shot = png(await call(current, 'screenshot', { document, region }));
      assert.deepEqual(await sharp(shot).removeAlpha().raw().toBuffer(), await sharp(source).raw().toBuffer());
    }
    await verify(http);
    await rm(path);
    await http.close();
    await app?.close();
    const restarted = await start();
    await verify(restarted);
    const exported = /** @type {{path:string}} */ (await callJson(restarted, 'export_html', { document }));
    const html = await readFile(exported.path, 'utf8');
    assert(html.includes('src="./assets/' + asset + '"'));
    assert.deepEqual(await readFile(join(dirname(exported.path), 'assets', asset)), source);
    s.diagnostic('32×24 RGB pixel match after restart; byte-identical document and export copies');
  });
});

async function ephemeralPort() {
  const listener = createServer();
  await new Promise((ready, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', () => ready(null));
  });
  const address = listener.address();
  await new Promise(done => listener.close(done));
  assert(address && typeof address === 'object' && address.port !== 4610);
  return address.port;
}

test('Singstalt stdio automatic server startup', { timeout: 80000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'singstalt-stdio-'));
  const port = await ephemeralPort(), origin = 'http://127.0.0.1:' + port;
  const dataDir = join(temp, 'data');
  const env = /** @type {Record<string,string>} */ ({ ...process.env, SINGSTALT_PORT: String(port), SINGSTALT_DATA: dataDir });
  const relay = resolve('bin/singstalt-mcp.mjs');
  const stop = () => run('npm run stop', { env, windowsHide: true, timeout: 15000 });
  /** @type {Set<Client>} */
  const clients = new Set();
  t.after(async () => {
    try { await Promise.allSettled([...clients].map(client => client.close())); }
    finally {
      await stop();
      await rm(temp, { recursive: true, force: true });
    }
  });
  /** @param {string} cwd */
  async function stdio(cwd) {
    const client = new Client({ name: 'singstalt-stdio-e2e', version: '1.0.0' });
    const transport = new StdioClientTransport({ command: process.execPath, args: [relay], env, cwd, stderr: 'pipe' });
    let stderr = '';
    transport.stderr?.on('data', chunk => { stderr += chunk.toString(); });
    clients.add(client);
    try { await client.connect(transport); }
    catch (error) { throw new Error('stdio connect: ' + stderr, { cause: error }); }
    return client;
  }
  async function direct() {
    const client = await connect(origin);
    clients.add(client);
    return client;
  }
  /** @param {Client} client */
  async function close(client) {
    await client.close();
    clients.delete(client);
  }
  const pid = async () => Number((await readFile(join(dataDir, 'server.pid'), 'utf8')).trim());
  const log = () => readFile(join(dataDir, 'server.log'), 'utf8');
  const unavailable = () => assert.rejects(fetch(origin + '/api/server'), error =>
    error instanceof Error && /** @type {NodeJS.ErrnoException} */ (error.cause).code === 'ECONNREFUSED');

  const project = resolve('.');
  await unavailable();
  let created = /** @type {Created|undefined} */ (undefined);
  let serverPid = 0;
  await t.test('H5 · SDK launches the server and advertises exactly the HTTP tools', async s => {
    const relayClient = await stdio(project);
    const http = await direct();
    const tools = await http.listTools();
    assert.deepEqual(await relayClient.listTools(), tools);
    serverPid = await pid();
    assert(serverPid > 0);
    assert.equal((await (await fetch(origin + '/api/server')).json()).pid, serverPid);
    created = await callJson(relayClient, 'create_document', { name: 'Shared document', width: 160, height: 120 });
    await close(relayClient);
    await close(http);
    s.diagnostic(tools.tools.length + ' identical tool definitions, PID ' + serverPid);
  });

  await t.test('H6 · relays reuse server and cold simultaneous startup launches it once', async s => {
    assert(created);
    assert.equal(await pid(), serverPid);
    const firstLog = await log();
    const reused = await stdio(project);
    const { documents } = /** @type {{documents:Array<{id:string,viewer:string,live:string}>}} */ (
      await callJson(reused, 'list_documents'));
    assert.equal(await pid(), serverPid);
    const listed = documents.find(({ id }) => id === created?.document.id);
    assert(listed);
    assert.deepEqual([listed.viewer, listed.live], [created.viewer, created.live]);
    await close(reused);
    await stop();
    await unavailable();

    const [one, two] = await Promise.all([stdio(project), stdio(project)]);
    const simultaneousPid = await pid();
    assert(simultaneousPid > 0 && simultaneousPid !== serverPid);
    assert.deepEqual(await callJson(one, 'list_documents'), await callJson(two, 'list_documents'));
    const appended = await log();
    assert(appended.startsWith(firstLog));
    const latest = appended.slice(firstLog.length);
    assert.equal(latest.match(/싱스탈트 http:\/\/127\.0\.0\.1:/g)?.length, 1);
    assert.doesNotMatch(latest, /EADDRINUSE/);
    await close(one);
    await close(two);
    s.diagnostic('reused PID ' + serverPid + '; concurrent startup PID ' + simultaneousPid + ' and one new startup log');
  });

  await t.test('H7 · image and rejected batch pass through identically', async s => {
    assert(created);
    const http = await direct();
    const relayed = await stdio(project);
    const document = created.document.id;
    const a = png(await call(relayed, 'screenshot', { document }));
    const b = png(await call(http, 'screenshot', { document }));
    const dimensions = await sharp(a).metadata();
    assert.deepEqual(a, b);
    assert.deepEqual([dimensions.width, dimensions.height], [160, 120]);
    const args = { document, ops: [{ op: 'delete', id: 'missing' }] };
    const expected = await call(http, 'apply_ops', args);
    assert(expected.isError);
    assert.deepEqual(await call(relayed, 'apply_ops', args), expected);
    s.diagnostic('160×120 byte-identical PNG and ' + String(expected.structuredContent?.error));
    await close(relayed);
    await close(http);
  });

  await t.test('H10 · both document links open and npm stop releases the port', async s => {
    assert(created);
    assert.deepEqual(await Promise.all([created.viewer, created.live].map(async url => {
      const response = await fetch(url);
      await response.body?.cancel();
      return response.status;
    })), [200, 200]);
    assert.match((await stop()).stdout, /종료했습니다/);
    await unavailable();
    assert.match((await stop()).stdout, /실행 중인 싱스탈트 서버가 없습니다/);
    s.diagnostic('viewer 200, live 200, stopped port ECONNREFUSED, repeat stop exit 0');
  });

  await t.test('H8 · a cold SDK startup works from an unrelated working folder', async s => {
    await unavailable();
    const relayed = await stdio(temp);
    const http = await direct();
    const tools = await http.listTools();
    assert.deepEqual(await relayed.listTools(), tools);
    await close(relayed);
    await close(http);
    s.diagnostic(tools.tools.length + ' identical definitions from temporary cwd, PID ' + await pid());
  });

  await t.test('H9 · every complete stdout line is a JSON-RPC message', async s => {
    const child = spawn(process.execPath, [relay], { cwd: temp, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let output = '', stderr = '';
    const exited = new Promise((done, reject) => {
      child.once('error', reject);
      child.once('close', done);
    });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.stdout.setEncoding('utf8').on('data', chunk => {
      output += chunk;
      if (output.split('\n').length >= 3 && !child.stdin.writableEnded) child.stdin.end();
    });
    const send = setTimeout(() => child.kill(), 10000);
    try {
      child.stdin.write([
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: LATEST_PROTOCOL_VERSION,
          capabilities: {}, clientInfo: { name: 'wire-check', version: '1' } } },
        { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }
      ].map(message => JSON.stringify(message)).join('\n') + '\n');
      assert.equal(await exited, 0, stderr);
      assert(output.endsWith('\n'));
      const messages = output.slice(0, -1).split('\n').map(line => JSONRPCMessageSchema.parse(JSON.parse(line)));
      assert.deepEqual(messages.map(message => 'id' in message ? message.id : null).sort(), [1, 2]);
      assert(messages.every(message => 'result' in message));
      s.diagnostic(messages.length + ' JSON-RPC lines and no other stdout');
    } finally {
      clearTimeout(send);
    }
  });
});
