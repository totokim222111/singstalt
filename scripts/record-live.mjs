import { cp, mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { roots } from '../core/scene.js';
import { startServer } from '../server/index.js';
import { optionalStat, replaceFile } from '../server/store.js';
import { saveStoredRequest } from '../server/stored-batch.js';
import { playback } from '../viewer/playback-config.js';
import { auditOutput, prepareHistory, writeAssets } from './record-source.mjs';
import { encodeCapture, findFfmpeg, startCapture } from './record-video.mjs';

/** @param {import('playwright-core').Page} page */
function readScreen(page) {
  return page.evaluate(() => {
    const position = /** @type {HTMLInputElement} */ (document.querySelector('#position'));
    const bar = /** @type {HTMLElement} */ (document.querySelector('.sg-live-bar'));
    return {
      rendered: Number(position.value),
      received: Number(position.max),
      badge: document.querySelector('.sg-live-badge')?.textContent?.trim() ?? '',
      status: document.querySelector('#status')?.textContent ?? '',
      bar: bar.getClientRects().length > 0 && getComputedStyle(bar).visibility === 'visible',
      drawing: bar.dataset.drawing === 'true'
    };
  });
}

/** @param {import('playwright-core').Page} page @param {number} target */
async function waitDrawn(page, target) {
  await page.waitForFunction(target => {
    const position = /** @type {HTMLInputElement} */ (document.querySelector('#position'));
    return Number(position.max) === target && Number(position.value) === target &&
      !document.querySelector('.sg-live-bar[data-drawing]');
  }, target, { timeout: 90_000 });
}

/** @param {string} value @param {string} name */
function dimension(value, name) {
  const pixels = Number(value);
  if (!Number.isSafeInteger(pixels) || pixels < 2 || pixels % 2) throw new Error(name + '는 양의 짝수여야 합니다.');
  return pixels;
}

/** @param {string[]} argv */
async function main(argv) {
  const { values } = parseArgs({ args: argv, options: {
    source: { type: 'string' }, out: { type: 'string' }, map: { type: 'string' },
    width: { type: 'string', default: '1600' }, height: { type: 'string', default: '900' }, fast: { type: 'boolean' }
  } });
  if (!values.source || !values.out) throw new Error('사용법: node scripts/record-live.mjs --source <문서 폴더> --out <샘플 폴더> [--map <JSON>] [--width 1600] [--height 900] [--fast]');
  const ffmpeg = findFfmpeg();
  if (!ffmpeg) throw new Error('H.264(libx264)를 지원하는 FFmpeg를 설치하고 PATH 또는 FFMPEG_PATH에 지정하세요.');
  const viewport = { width: dimension(values.width, 'width'), height: dimension(values.height, 'height') };
  const out = resolve(values.out);
  const source = resolve(values.source);
  if (out === source || out.startsWith(source + (process.platform === 'win32' ? '\\' : '/')) || await optionalStat(out)) {
    throw new Error('--out은 원본 밖에 있는 새 폴더여야 합니다.');
  }
  const history = await prepareHistory(source, values.map);
  const scratch = await mkdtemp(join(tmpdir(), 'singstalt-record-'));
  const staged = join(scratch, 'sample');
  const captures = join(scratch, 'capture');
  const startWait = values.fast ? 100 : 1500;
  const batchWait = values.fast ? 100 : 500;
  const endWait = values.fast ? 100 : 3000;
  /** @type {Awaited<ReturnType<typeof startServer>>|undefined} */
  let app;
  /** @type {import('playwright-core').Browser|undefined} */
  let browser;
  try {
    await mkdir(captures);
    await mkdir(staged);
    app = await startServer({ port: 0, dataDir: join(scratch, 'data') });
    const entry = await app.store.create(history.initial, 'live');
    await writeAssets(entry, history.assets);
    if (history.request) await saveStoredRequest(entry, history.request);
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const page = await browser.newPage({ viewport, deviceScaleFactor: 1, reducedMotion: 'no-preference' });
    /** @type {string[]} */
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.name));
    const id = entry.initial.document.id;
    await page.goto(app.origin + '/d/' + id + '/live');
    await page.locator('.sg-scene [data-node-id="' + entry.initial.document.root + '"]').waitFor();
    await waitDrawn(page, 0);
    const initial = await readScreen(page);
    if (initial.badge !== 'LIVE' || initial.bar || initial.received !== 0) throw new Error('빈 라이브 캔버스가 준비되지 않았습니다.');
    const capture = await startCapture(page, captures);
    await delay(startWait);
    const batches = history.batches;
    const oversized = [];
    const liveChecks = [];
    let operations = 0;
    let maxBacklog = 0;
    for (const [index, batch] of batches.entries()) {
      const previous = await readScreen(page);
      if (previous.rendered !== operations || previous.received !== operations || previous.drawing) {
        throw new Error('앞 묶음이 끝나기 전에 다음 묶음이 준비되었습니다.');
      }
      if (batch.label !== undefined) await app.service.setStatus(entry, history.statusText(batch.label, index));
      await app.service.appendStoredBatch(entry, batch);
      operations += batch.ops.length;
      if (batch.ops.length > playback.backlog) {
        oversized.push(index + 1);
        console.warn('묶음 ' + (index + 1) + ' · ' + batch.ops.length + '조작 · backlog ' + playback.backlog + ' 초과');
      }
      await page.waitForFunction(({ target, status }) => {
        const position = /** @type {HTMLInputElement} */ (document.querySelector('#position'));
        return Number(position.max) === target &&
          (status === undefined || document.querySelector('#status')?.textContent === status);
      }, { target: operations, status: batch.label === undefined ? undefined : history.statusText(batch.label, index) });
      const screen = await readScreen(page);
      // At receipt all of this batch is queued. The prior DOM reading confirms no carryover.
      maxBacklog = Math.max(maxBacklog, operations - previous.rendered, screen.received - screen.rendered);
      if (screen.badge !== 'LIVE' || screen.bar) throw new Error('그리는 중 라이브 표시 또는 다시 보기 막대가 다릅니다.');
      liveChecks.push({ batch: index + 1, time: capture.seconds(), badge: screen.badge, bar: screen.bar });
      await waitDrawn(page, operations);
      if (index + 1 < batches.length) await delay(batchWait);
    }
    const beforeDone = await readScreen(page);
    if (beforeDone.rendered !== operations || beforeDone.received !== operations || beforeDone.drawing) {
      throw new Error('모든 조작을 그린 뒤에만 녹화를 마칠 수 있습니다.');
    }
    await app.service.setStatus(entry, history.done, 'done');
    await page.locator('.sg-live-badge[data-state="done"]').waitFor();
    await page.locator('.sg-live-bar').waitFor();
    const done = await readScreen(page);
    if (done.badge !== '끝남' || done.status !== history.done || !done.bar) throw new Error('끝남 화면이 예상과 다릅니다.');
    await delay(endWait);
    const recording = await capture.stop();
    if (pageErrors.length) throw new Error('녹화 페이지 오류 ' + pageErrors.length + '건');
    await browser.close();
    browser = undefined;

    const doc = join(staged, 'doc');
    await cp(entry.dir, doc, { recursive: true });
    await app.service.exportHtml(entry);
    await app.service.exportPptx(entry);
    await cp(join(entry.dir, 'export'), join(staged, 'export'), { recursive: true });
    await app.close();
    app = undefined;

    const video = await encodeCapture(ffmpeg, recording, scratch, staged);
    const metadata = {
      id, name: entry.initial.document.name, frames: roots(entry.scene).length, operations, batches: batches.length,
      video: { width: viewport.width, height: viewport.height, fps: 30, duration: recording.duration,
        bytes: video.bytes, frames: recording.frameCount, capturedFrames: recording.capturedFrames, psnr: video.psnr },
      preview: video.preview, posterBytes: (await stat(join(staged, 'poster.png'))).size,
      playback: { maxBacklog, threshold: playback.backlog, oversized, omittedEmptyBatches: history.emptiedBatches,
        initial, liveChecks, beforeDone, done }
    };
    await replaceFile(staged, 'sample.json', JSON.stringify(metadata, null, 2) + '\n');
    await auditOutput(staged, history);
    await mkdir(dirname(out), { recursive: true });
    await mkdir(out);
    for (const file of await readdir(staged)) await cp(join(staged, file), join(out, file), {
      recursive: true, force: false, errorOnExist: true
    });
    console.log(id + ' · ' + metadata.frames + ' 프레임 (원본 ' + history.sourceRoots + ') · ' +
      operations + ' 조작 / ' + batches.length + ' 묶음 · ' + recording.duration + '초 · MP4 ' + video.bytes +
      ' B · PSNR ' + video.psnr + ' dB · GIF ' + JSON.stringify(video.preview) +
      ' · 최대 대기 ' + maxBacklog + '/' + playback.backlog + ' · 금지 문자열·자산 검사 0건');
    if (history.emptiedBatches) console.warn('삭제 대상 조작만 있던 묶음 ' + history.emptiedBatches + '개는 기록에서 빠졌습니다.');
  } finally {
    try { await browser?.close(); } finally {
      try { await app?.close(); } finally { await rm(scratch, { recursive: true, force: true }); }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(process.argv.slice(2)); }
  catch (error) {
    const cause = error instanceof Error ? error.cause : undefined;
    console.error(error instanceof Error ? error.message : String(error), cause instanceof Error ? cause.message : '');
    process.exitCode = 1;
  }
}
