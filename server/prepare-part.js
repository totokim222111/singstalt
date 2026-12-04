import sharp from 'sharp';
import { z } from 'zod';
import { realpath } from 'node:fs/promises';
import { basename, dirname, extname, resolve } from 'node:path';
import { readImageAsset } from './images.js';
import { replaceFile } from './store.js';

export const preparePartFields = {
  path: z.string().min(1).describe('로컬 PNG, JPG 또는 WebP 경로.'),
  shape: z.enum(['free', 'circle', 'strip']).default('free').describe('자유 형태, 정사각형에 맞출 원, 또는 좌우가 이어지는 띠.'),
  key: z.union([z.enum(['auto', 'none']), z.string().regex(/^#[0-9a-f]{6}$/i)]).default('auto')
    .describe('단색 배경을 자동으로 찾거나, 지우지 않거나, #RRGGBB로 지정합니다.'),
  out: z.string().min(1).optional().describe('저장할 PNG 경로. 생략하면 원본 옆에 .part.png로 저장합니다.')
};

/** @typedef {ReturnType<z.ZodObject<typeof preparePartFields>['parse']>} PartInput */
/** @typedef {{data:Buffer,width:number,height:number}} Pixels */
/** @typedef {{id:string,ok:boolean,value:unknown,limit:unknown,message:string}} Check */

const rgb = [0, 1, 2];
const edgeTolerance = 24;
const haloLimit = 40;
const spillLimit = 12;

/** @param {Pixels} image */
function edgePixels({ width, height }) {
  // Visit only the two-pixel border, once per pixel even on small images.
  const indices = [];
  for (let y = 0; y < height; y++) {
    if (y < 2 || y >= height - 2) {
      for (let x = 0; x < width; x++) indices.push((y * width + x) * 4);
      continue;
    }
    for (let x = 0; x < Math.min(2, width); x++) indices.push((y * width + x) * 4);
    for (let x = Math.max(2, width - 2); x < width; x++) indices.push((y * width + x) * 4);
  }
  return indices;
}

/** @param {Buffer} data @param {number} index @param {number[]} colour */
function distance(data, index, colour) {
  return Math.max(Math.abs(data[index] - colour[0]), Math.abs(data[index + 1] - colour[1]), Math.abs(data[index + 2] - colour[2]));
}

/** @param {Pixels} image */
function backgroundColour(image) {
  const { data, width, height } = image;
  const border = edgePixels(image);
  const colour = rgb.map(channel => {
    const histogram = new Uint32Array(256);
    for (const index of border) histogram[data[index + channel]]++;
    let total = 0;
    return histogram.findIndex(count => (total += count) > border.length / 2);
  });
  const corners = [0, width - 1, (height - 1) * width, width * height - 1];
  const share = border.filter(index => distance(data, index, colour) <= edgeTolerance).length / border.length;
  return { colour, share, cornersMatch: corners.every(index => distance(data, index * 4, colour) <= edgeTolerance) };
}

/** @param {Pixels} image */
function edgeDistances({ data, width, height }) {
  // Two sweeps give Chebyshev distance to the clear pixels, capped just past the bands we measure.
  const depth = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (data[i * 4 + 3] === 0) continue;
      depth[i] = x === 0 || y === 0 || x === width - 1 || y === height - 1 ? 1 :
        Math.min(7, 1 + Math.min(depth[i - 1], depth[i - width - 1], depth[i - width], depth[i - width + 1]));
    }
  }
  for (let y = height - 2; y > 0; y--) {
    for (let x = width - 2; x > 0; x--) {
      const i = y * width + x;
      depth[i] = Math.min(depth[i], 1 + Math.min(depth[i + 1], depth[i + width - 1], depth[i + width], depth[i + width + 1]));
    }
  }
  return depth;
}

/** @param {Pixels} image @param {Uint8Array} depth @param {number} x @param {number} y */
function innerPixel({ data, width, height }, depth, x, y) {
  let closest = -1, best = Infinity;
  for (let row = Math.max(0, y - 3); row <= Math.min(height - 1, y + 3); row++) {
    for (let column = Math.max(0, x - 3); column <= Math.min(width - 1, x + 3); column++) {
      const i = row * width + column;
      const separation = (row - y) ** 2 + (column - x) ** 2;
      if (depth[i] >= 3 && data[i * 4 + 3] >= 250 && separation < best) {
        closest = i * 4;
        best = separation;
      }
    }
  }
  return closest;
}

/** @param {number[]} vector @param {number[]} direction */
const dot = (vector, direction) => vector.reduce((total, value, channel) => total + value * direction[channel], 0);

/** @param {Pixels} image @param {number[]} key */
function removeBackground(image, key) {
  const { data, width } = image;
  for (let i = 0; i < data.length; i += 4) {
    // Keep colour differences up to 24 clear. The next 32 levels form the soft matte.
    data[i + 3] = Math.round(Math.max(0, Math.min(1, (distance(data, i, key) - edgeTolerance) / 32)) * 255);
  }
  const depth = edgeDistances(image);
  for (const [pixel, band] of depth.entries()) {
    if (band === 0 || band > 2) continue;
    const index = pixel * 4;
    const inner = innerPixel(image, depth, pixel % width, Math.floor(pixel / width));
    if (inner < 0) continue;
    // Estimate the amount of key colour mixed with the nearest solid foreground colour.
    const direction = rgb.map(channel => key[channel] - data[inner + channel]);
    const delta = rgb.map(channel => data[index + channel] - data[inner + channel]);
    const spill = dot(delta, direction) / dot(direction, direction);
    if (!(spill > 0 && spill < 1) || delta.some((value, channel) => Math.abs(value - spill * direction[channel]) > edgeTolerance)) continue;
    for (const channel of rgb) data[index + channel] = Math.min(255, Math.max(0, Math.round(data[index + channel] - spill * direction[channel])));
    data[index + 3] = Math.round((1 - spill) * 255);
  }
}

/** @param {Pixels} image */
function measurePart({ data, width, height }) {
  let left = width, right = -1, top = height, bottom = -1;
  let solidLeft = width, solidRight = -1, solidTop = height, solidBottom = -1;
  let opaque = 0, clear = 0, shadow = 0, sumX = 0, sumY = 0;
  const touches = [0, 0, 0, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const alpha = data[i + 3];
      if (alpha === 0) {
        clear++;
        continue;
      }
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, y); bottom = Math.max(bottom, y);
      if (alpha >= 10 && alpha <= 200 && (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) < 255 * 0.3) shadow++;
      if (alpha <= 200) continue;
      opaque++;
      solidLeft = Math.min(solidLeft, x); solidRight = Math.max(solidRight, x);
      solidTop = Math.min(solidTop, y); solidBottom = Math.max(solidBottom, y);
      sumX += x + 0.5; sumY += y + 0.5;
      if (x === 0) touches[0]++;
      if (x === width - 1) touches[1]++;
      if (y === 0) touches[2]++;
      if (y === height - 1) touches[3]++;
    }
  }
  return { left, top, w: right - left + 1, h: bottom - top + 1, opaque, clear, shadow, sumX, sumY,
    solidW: solidRight - solidLeft + 1, solidH: solidBottom - solidTop + 1,
    margin: Math.max(touches[0] / height, touches[1] / height, touches[2] / width, touches[3] / width) };
}

/**
 * 원반이 돌 때 보이는지를 잰다. 중심을 도는 원을 따라가며 3도 떨어진 두 점의 밝기가 뚜렷이 다른 자리의 비율이다.
 * 어느 방향에서 봐도 같은 원반은 원을 따라 밝기가 거의 변하지 않아 돌아도 보이지 않는다. 라벨의 글자나 표식은
 * 원을 따라 뚜렷한 경계를 만든다. 홈의 은은한 광택은 경계가 부드러워 세지 않는다.
 * (실제 레코드판 그림으로 잰 값: 표식 없는 것 0.004%와 0.04%, 라벨에 글자가 있는 것 0.69%.)
 * @param {Pixels} image @param {number} left @param {number} top @param {number} w @param {number} h
 */
function turnDifference({ data, width, height }, left, top, w, h) {
  const cx = left + w / 2, cy = top + h / 2, radius = Math.min(w, h) / 2 * 0.96;
  /** 주변 3×3의 평균 밝기. 투명한 곳이 섞이면 null. @param {number} x @param {number} y */
  const luminance = (x, y) => {
    const px = Math.round(x), py = Math.round(y);
    if (px < 1 || py < 1 || px >= width - 1 || py >= height - 1) return null;
    let sum = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const i = ((py + dy) * width + px + dx) * 4;
        if (data[i + 3] <= 200) return null;
        sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      }
    }
    return sum / 9;
  };
  const steps = 720, apart = 6;
  let seen = 0, edges = 0;
  for (let ring = 6; ring < 45; ring++) {
    const r = radius * ring / 50;
    /** @type {Array<number|null>} */
    const values = [];
    for (let step = 0; step < steps; step++) {
      const angle = step / steps * Math.PI * 2;
      values.push(luminance(cx + r * Math.cos(angle), cy + r * Math.sin(angle)));
    }
    for (let step = 0; step < steps; step++) {
      const here = values[step], next = values[(step + apart) % steps];
      if (here === null || next === null) continue;
      seen++;
      if (Math.abs(here - next) > 30) edges++;
    }
  }
  return seen ? edges / seen : 0;
}

/** @param {number[][]} totals @param {number[]} weights */
function compareColours(totals, weights) {
  const [outer, inner] = totals.map((row, band) => row.map(sum => sum / weights[band]));
  const delta = outer.map((value, channel) => value - inner[channel]);
  return { difference: Math.max(...delta.map(Math.abs)), inner, delta };
}

/** @param {Pixels} image @param {number[]|null} key */
function halo({ data, width, height }, key) {
  const depth = edgeDistances({ data, width, height });
  const totals = [[0, 0, 0], [0, 0, 0]];
  const weights = [0, 0];
  for (const [pixel, depthAtPixel] of depth.entries()) {
    if (depthAtPixel === 0 || depthAtPixel > 6) continue;
    const band = depthAtPixel <= 2 ? 0 : 1;
    const i = pixel * 4, weight = data[i + 3] / 255;
    weights[band] += weight;
    for (const channel of rgb) totals[band][channel] += data[i + channel] * weight;
  }
  if (weights.some(weight => weight === 0)) return { difference: null, towardKey: null };
  const { difference, inner, delta } = compareColours(totals, weights);
  const direction = key?.map((value, channel) => value - inner[channel]);
  const length = direction ? Math.hypot(...direction) : 0;
  return { difference, towardKey: direction && length > 0 ? Math.max(0, dot(delta, direction) / length) : null };
}

/** @param {Pixels} image */
function seam({ data, width, height }) {
  const totals = [[0, 0, 0, 0], [0, 0, 0, 0]];
  for (let y = 0; y < height; y++) {
    const first = y * width * 4, last = first + (width - 1) * 4;
    for (let channel = 0; channel < 4; channel++) {
      totals[0][channel] += data[first + channel];
      totals[1][channel] += data[last + channel];
    }
  }
  return compareColours(totals, [height, height]).difference;
}

/** @param {string} path @param {string} out */
async function outputPath(path, out) {
  const source = await realpath(path);
  // Resolving the parent also protects the source when the caller uses a directory alias.
  const target = resolve(await realpath(dirname(out)), basename(out));
  const existing = await realpath(target).catch(() => target);
  const comparable = (/** @type {string} */ filename) => process.platform === 'win32' ? filename.toLowerCase() : filename;
  if (comparable(existing) === comparable(source)) throw new Error('원본과 다른 PNG 경로를 지정하세요.');
  return target;
}

/** @param {PartInput} input */
export async function preparePart({ path, shape, key, out }) {
  const target = await outputPath(path, resolve(out ?? path.slice(0, -extname(path).length) + '.part.png'));
  const source = await readImageAsset(path);
  const { data, info: { width, height } } = await sharp(source.data).rotate().toColourspace('srgb')
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const image = { data, width, height };
  /** @type {Check[]} */
  const checks = [];
  /** @type {number[]|null} */
  let removed = null;
  const hasAlpha = data.some((value, i) => i % 4 === 3 && value < 255);
  if (shape !== 'strip' && key !== 'none' && !hasAlpha) {
    if (key === 'auto') {
      const { colour, share, cornersMatch } = backgroundColour(image);
      if (share >= 0.9 && cornersMatch) removed = colour;
      else checks.push({ id: 'no_flat_background', ok: false, value: { share, cornersMatch }, limit: { share: 0.9, cornersMatch: true },
        message: '가장자리와 네 모서리가 같은 단색이 되도록 다시 요청하거나 투명 배경으로 만들어 주세요.' });
    } else removed = rgb.map(channel => parseInt(key.slice(1 + 2 * channel, 3 + 2 * channel), 16));
    if (removed) removeBackground(image, removed);
  }
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] >= 250) data[i] = 255;
    if (data[i] <= 5) data[i] = 0;
  }
  const { left, top, w, h, opaque, clear, shadow, margin, solidW, solidH, sumX, sumY } = measurePart(image);
  const raw = sharp(data, { raw: { width, height, channels: 4 } });
  const canCrop = shape !== 'strip' && w > 0 && h > 0;
  const padding = canCrop ? Math.ceil(Math.max(w, h) * 0.04) : 0;
  const side = Math.max(w, h) + padding * 2;
  const outputW = canCrop ? shape === 'circle' ? side : w + padding * 2 : width;
  const outputH = canCrop ? shape === 'circle' ? side : h + padding * 2 : height;
  const padLeft = canCrop ? Math.floor((outputW - w) / 2) : 0;
  const padTop = canCrop ? Math.floor((outputH - h) / 2) : 0;
  if (canCrop) raw.extract({ left, top, width: w, height: h }).extend({
    left: padLeft, right: outputW - w - padLeft, top: padTop, bottom: outputH - h - padTop,
    background: { r: 0, g: 0, b: 0, alpha: 0 }
  });

  /** @param {string} id @param {boolean} ok @param {unknown} value @param {unknown} limit @param {string} retry */
  const check = (id, ok, value, limit, retry) => checks.push({ id, ok, value, limit, message: ok ? '통과했습니다.' : retry });
  const alpha = clear / (width * height);
  if (shape !== 'strip') check('alpha', alpha >= 0.02 && clear < width * height, alpha, 0.02,
    '피사체를 온전히 남기고 배경이 투명한 PNG로 다시 요청하세요.');
  // 띠는 처음부터 가장자리까지 이어지는 그림이라 닿아 있는 것이 정상이다.
  if (shape !== 'strip') check('margin', margin < 0.02, margin, 0.02, '피사체가 잘리지 않도록 가장자리 네 곳에 여백을 두고 다시 요청하세요.');
  if (shape === 'circle') {
    const inRange = (/** @type {number|null} */ value) => value !== null && value >= 0.97 && value <= 1.03;
    const aspect = opaque ? solidW / solidH : null;
    const area = opaque ? opaque / (Math.PI * ((solidW + solidH) / 4) ** 2) : null;
    check('circle', inRange(aspect) && inRange(area), { aspect, area }, [0.97, 1.03],
      '기울기 없이 바로 위에서 본 온전한 원으로 다시 요청하세요.');
    const centre = opaque ? Math.hypot(sumX / opaque - left + padLeft - outputW / 2,
      sumY / opaque - top + padTop - outputH / 2) / outputW : null;
    check('centered', centre !== null && centre <= 0.01, centre, 0.01,
      '원의 양쪽 무게가 고르게 보이고 중심이 정사각형 가운데에 오도록 다시 요청하세요.');
    const turn = turnDifference(image, left, top, w, h);
    check('turn-visible', turn >= 0.002, turn, 0.002,
      '어느 방향에서 봐도 같은 원이라 돌아도 보이지 않습니다. 라벨의 글자나 표식처럼 한쪽에만 있는 것을 넣어 다시 요청하세요.');
  }
  const shadowShare = opaque ? shadow / opaque : shadow ? null : 0;
  check('no-shadow', shadowShare !== null && shadowShare <= 0.03, shadowShare, 0.03,
    '피사체에 붙은 어두운 그림자와 바닥 그림자를 빼고 다시 요청하세요.');
  const edge = halo(image, removed);
  check('halo', (edge.difference === null || edge.difference < haloLimit) && (edge.towardKey ?? 0) < spillLimit,
    edge, { difference: haloLimit, towardKey: spillLimit }, '피사체 가장자리에 배경색 테두리가 남지 않도록 다시 요청하세요.');
  if (shape === 'strip') {
    const difference = seam(image);
    check('seamless', difference < 12, difference, 12, '띠를 가로로 반복했을 때 왼쪽과 오른쪽 색이 이어지도록 다시 요청하세요.');
  }
  await replaceFile(dirname(target), basename(target), await raw.png().toBuffer());
  return {
    path: target, width: outputW, height: outputH,
    removedBackground: removed ? '#' + removed.map(channel => channel.toString(16).padStart(2, '0')).join('').toUpperCase() : null,
    checks, verdict: checks.every(({ ok }) => ok) ? 'ready' : 'regenerate'
  };
}
