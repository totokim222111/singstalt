import { execFile, execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';

const exec = promisify(execFile);
const fps = 30;
const gifLimit = 10_000_000;

export function findFfmpeg() {
  for (const executable of ['ffmpeg', process.env.FFMPEG_PATH].filter(Boolean)) {
    try {
      execFileSync(/** @type {string} */ (executable), ['-version'], { stdio: 'ignore', windowsHide: true });
      return executable;
    } catch { /* Try the configured executable if PATH doesn't provide FFmpeg. */ }
  }
  return undefined;
}

/** @param {string} ffmpeg @param {string[]} args */
export function runFfmpeg(ffmpeg, args) {
  return exec(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-filter_threads', '2',
    '-filter_complex_threads', '2', ...args], { windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
}

/** Chrome pushes changed compositor frames. Keep their real timestamps for the CFR encode.
 * @param {import('playwright-core').Page} page @param {string} directory */
export async function startCapture(page, directory) {
  const cdp = await page.context().newCDPSession(page);
  /** @type {Array<{file:string,tick:number}>} */
  const frames = [];
  /** @type {unknown} */
  let failure;
  let startedAt = 0;
  const now = () => performance.timeOrigin + performance.now();
  /** @param {Buffer} buffer @param {number} time */
  function save(buffer, time) {
    startedAt ||= time;
    const tick = Math.max(0, Math.round((time - startedAt) * fps / 1000));
    if (frames.at(-1)?.tick === tick) {
      writeFileSync(join(directory, /** @type {{file:string}} */ (frames.at(-1)).file), buffer);
      return;
    }
    if (tick < (frames.at(-1)?.tick ?? 0)) return;
    const file = frames.length + '.png';
    writeFileSync(join(directory, file), buffer);
    frames.push({ file, tick });
  }
  /** @type {()=>void} */
  let firstFrame = () => {};
  const ready = new Promise(resolve => { firstFrame = () => resolve(null); });
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    try {
      save(Buffer.from(data, 'base64'), metadata.timestamp === undefined ? now() : metadata.timestamp * 1000);
      firstFrame();
    } catch (error) {
      failure ??= error;
    } finally {
      void cdp.send('Page.screencastFrameAck', { sessionId }).catch(error => { failure ??= error; });
    }
  });
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  const timeout = setTimeout(() => {
    failure ??= new Error('Chrome 스크린캐스트 첫 프레임을 받지 못했습니다.');
    firstFrame();
  }, 10_000);
  await ready;
  clearTimeout(timeout);
  if (failure) throw failure;
  return {
    seconds: () => (now() - startedAt) / 1000,
    async stop() {
      await cdp.send('Page.stopScreencast');
      await cdp.detach();
      if (failure) throw failure;
      // Capture an exact reference for the same idle state used on the final video tick.
      const final = await page.screenshot({ type: 'png' });
      save(final, now());
      const frameCount = /** @type {{tick:number}} */ (frames.at(-1)).tick + 1;
      const list = frames.flatMap(({ file, tick }, index) => [
        'file ' + file,
        'option framerate ' + fps,
        'duration ' + (((frames[index + 1]?.tick ?? frameCount) - tick) / fps).toFixed(9)
      ]);
      const input = join(directory, 'capture.ffconcat');
      await writeFile(input, ['ffconcat version 1.0', ...list, ''].join('\n'));
      return { input, final, frameCount, duration: frameCount / fps, capturedFrames: frames.length };
    }
  };
}

/** @param {Buffer} expected @param {string} actual */
async function psnr(expected, actual) {
  const [reference, video] = await Promise.all([expected, actual].map(image =>
    sharp(image).removeAlpha().toColourspace('srgb').raw().toBuffer()));
  if (reference.length !== video.length) throw new Error('영상의 마지막 프레임과 화면 캡처의 크기가 다릅니다.');
  let squares = 0;
  for (let i = 0; i < reference.length; i++) squares += (reference[i] - video[i]) ** 2;
  return squares === 0 ? 'Infinity' : 10 * Math.log10(255 ** 2 / (squares / reference.length));
}

/** @param {string} ffmpeg @param {Awaited<ReturnType<Awaited<ReturnType<typeof startCapture>>['stop']>>} capture
 * @param {string} scratch @param {string} output */
export async function encodeCapture(ffmpeg, capture, scratch, output) {
  const mp4 = join(output, 'live.mp4');
  const gif = join(output, 'preview.gif');
  const poster = join(output, 'poster.png');
  // Leave room for the MP4 container and the encoder's rate-control buffer.
  const maxRate = Math.floor(13_000_000 * 8 / capture.duration);
  await runFfmpeg(ffmpeg, ['-f', 'concat', '-safe', '0', '-i', capture.input, '-vf', 'fps=30,format=yuv420p',
    '-frames:v', String(capture.frameCount), '-c:v', 'libx264', '-threads', '4', '-preset', 'fast', '-crf', '15',
    '-maxrate', String(maxRate), '-bufsize', String(maxRate), '-movflags', '+faststart', mp4]);
  await runFfmpeg(ffmpeg, ['-i', mp4, '-vf', 'select=eq(n\\,' + (capture.frameCount - 1) + ')', '-frames:v', '1', '-update', '1', poster]);
  const palette = join(scratch, 'palette.png');
  let preview;
  for (const [width, rate] of [[960, 12], [800, 10]]) {
    const filter = 'setpts=0.5*PTS,fps=' + rate + ',scale=' + width + ':-1:flags=lanczos';
    await runFfmpeg(ffmpeg, ['-i', mp4, '-vf', filter + ',palettegen=stats_mode=diff',
      '-frames:v', '1', '-update', '1', palette]);
    await runFfmpeg(ffmpeg, ['-i', mp4, '-i', palette, '-lavfi', filter + '[v];[v][1:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
      '-loop', '0', gif]);
    const metadata = await sharp(gif).metadata();
    preview = { bytes: (await stat(gif)).size, width, fps: rate,
      duration: (metadata.delay ?? []).reduce((sum, ms) => sum + ms, 0) / 1000 };
    if (preview.bytes <= gifLimit) break;
  }
  return { bytes: (await stat(mp4)).size, preview, psnr: await psnr(capture.final, poster) };
}
