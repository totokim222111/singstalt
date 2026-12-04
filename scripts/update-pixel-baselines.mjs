// 브라우저가 바뀌어 픽셀 기준 그림이 어긋났을 때 다시 만든다. 기준 커밋과 지금 코드를 같은 브라우저로 찍어
// 둘이 픽셀까지 같을 때만 쓴다. --check는 비교만 하고 쓰지 않는다.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { roots } from '../core/scene.js';
import { callJson, captureLiveBoards, connect, exactMismatch, liveViewport } from '../test/fixtures.js';
import { firstRun } from '../test/pptx-fixtures.js';

const reference = '98e1508';
const project = fileURLToPath(new URL('../', import.meta.url));
process.chdir(project);

const fixture = 'test/fixtures/first-run';
const livePaths = [0, 1, 2].map(index => join(fixture, 'live-stage-before-' + index + '.png'));
const demoPath = join('test/fixtures/full-run-baseline', 'demo-root.png');
const temp = await mkdtemp(join(tmpdir(), 'singstalt-baselines-'));
const checkout = join(temp, 'reference');
const modules = join(checkout, 'node_modules');
let hasCheckout = false;
let linked = false;
try {
  git('worktree', 'add', '--detach', checkout, reference);
  hasCheckout = true;
  await symlink(join(project, 'node_modules'), modules, process.platform === 'win32' ? 'junction' : 'dir');
  linked = true;
  const before = await capture(checkout, join(temp, 'before'));
  const current = await capture(project, join(temp, 'current'));
  assert.equal(current.chrome, before.chrome, 'Use the same Chrome for both revisions');
  console.log('Chrome ' + current.chrome);

  const differences = [];
  for (const [index, path] of livePaths.entries()) {
    const old = await readFile(path);
    const a = before.live[index], b = current.live[index];
    const [sizeA, sizeB] = await Promise.all([a, b].map(png => sharp(png).metadata()));
    assert.deepEqual([sizeA.width, sizeA.height], [sizeB.width, sizeB.height], 'L12 artboard ' + index + ' dimensions');
    const [innerA, innerB] = await Promise.all([interior(a), interior(b)]);
    const inside = await exactMismatch(innerA, innerB);
    differences.push(inside);
    console.log(`L12 ${index}: interior ${inside * 100}%, full ${100 * await exactMismatch(a, b)}%, ` +
      `${reference} vs fixture ${100 * await exactMismatch(a, old)}%`);
  }
  const demo = await exactMismatch(before.demo, current.demo);
  const legacyBefore = await exactMismatch(before.legacy, before.demo);
  const legacyCurrent = await exactMismatch(current.legacy, current.demo);
  console.log(`M13/N2: full ${demo * 100}%, rebuilt vs legacy before/current ${legacyBefore * 100}% / ${legacyCurrent * 100}%, ` +
    `${reference} vs fixture ${100 * await exactMismatch(before.legacy, await readFile(demoPath))}%`);
  for (const [id, png] of current.frames) {
    const old = before.frames.get(id);
    assert(old, id);
    const difference = await exactMismatch(old, png);
    differences.push(difference);
    const existing = await readFile(join('test/fixtures/full-run-baseline', 'first-run-' + id + '.png'));
    console.log(`M13/N2 first-run ${id}: full ${difference * 100}%, ${reference} vs untouched fixture ${100 * await exactMismatch(old, existing)}%`);
  }
  assert([...differences, demo, legacyBefore, legacyCurrent].every(value => value === 0), 'Pixel comparison failed. Baselines were left intact.');

  if (!process.argv.includes('--check')) {
    for (const [index, path] of livePaths.entries()) await writeFile(path, current.live[index]);
    await writeFile(demoPath, current.demo);
    const framePaths = [];
    for (const [id, png] of current.frames) {
      const path = join('test/fixtures/full-run-baseline', 'first-run-' + id + '.png');
      await writeFile(path, png);
      framePaths.push(path);
    }
    for (const path of [...livePaths, demoPath, ...framePaths]) console.log('Updated ' + path);
  }
} finally {
  if (linked) await unlink(modules);
  if (hasCheckout) git('worktree', 'remove', checkout);
  await rm(temp, { recursive: true, force: true });
}

/** @param {string[]} args */
function git(...args) {
  execFileSync('git', args, { cwd: project, stdio: 'inherit' });
}

/** @param {Buffer} png */
async function interior(png) {
  const { width, height } = await sharp(png).metadata();
  return sharp(png).extract({ left: 1, top: 1, width: width - 2, height: height - 2 }).png().toBuffer();
}

/** @param {string} source @param {string} directory */
async function capture(source, directory) {
  const { startDemo } = /** @type {typeof import('../examples/demo.js')} */ (await import(pathToFileURL(join(source, 'examples/demo.js')).href));
  const { legacyDemo } = /** @type {typeof import('../test/pptx-fixtures.js')} */ (await import(pathToFileURL(join(source, 'test/pptx-fixtures.js')).href));
  const dataDir = join(directory, 'documents');
  await mkdir(dataDir, { recursive: true });
  await cp(fixture, join(dataDir, firstRun), { recursive: true });
  const app = await startDemo({ port: 0, dataDir });
  try {
    const client = await connect(app.origin);
    try {
      const old = await legacyDemo(directory, app.store.get('demo'));
      const legacy = (await app.service.serial(() => app.service.screenshot(old, undefined, 1, undefined))).png;
      /** @param {string} document @param {string} [frame] */
      const screenshot = async (document, frame) => {
        const { path } = /** @type {{path:string}} */ (await callJson(client, 'screenshot', { document, frame }));
        return readFile(path);
      };
      const frames = new Map();
      for (const { id } of roots(app.store.get(firstRun).scene)) frames.set(id, await screenshot(firstRun, id));
      const demo = await screenshot('demo');
      const browser = await chromium.launch({ channel: 'chrome', headless: true });
      try {
        assert.equal(browser.version(), app.chrome);
        const page = await browser.newPage({ viewport: liveViewport, reducedMotion: 'reduce' });
        await page.goto(app.origin + '/d/' + firstRun + '/live');
        await page.locator('.sg-scene [data-node-id="root"]').waitFor();
        const badge = page.locator('.sg-live-badge[data-state="done"]');
        await badge.waitFor({ timeout: 1000 });
        assert.equal(await badge.textContent(), '끝남');
        return { chrome: browser.version(), live: await captureLiveBoards(page), demo, legacy, frames };
      } finally { await browser.close(); }
    } finally { await client.close(); }
  } finally { await app.close(); }
}
