import sharp from 'sharp';
import { extname } from 'node:path';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {[number,number,number]} RGB */
/** @typedef {{data:Buffer,width:number,height:number,sx:number,sy:number,frameHeight?:number}} Sample */
/** @typedef {{x:number,y:number}} Point */

const extensions = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const formats = new Set(['png', 'jpeg', 'webp']);
const mismatchThreshold = 12;
export const sampleAspectTolerance = 0.010000001;

/** @param {number} width @param {number} height @param {Pick<Box,'w'|'h'>} frame */
export function sampleAspectError(width, height, frame) {
  return Math.abs((width / height) / (frame.w / frame.h) - 1);
}

/** @param {{data:Buffer,extension:string}} image */
export function imageAssetName({ data, extension }) {
  return 'image-' + createHash('sha256').update(data).digest('hex').slice(0, 24) + extension;
}

/** @param {string} path */
export async function readImageAsset(path) {
  const extension = extname(path).toLowerCase();
  if (!extensions.has(extension)) throw new Error('이미지 경로는 PNG, JPG 또는 WebP여야 합니다.');
  const data = await readFile(path);
  const expected = extension === '.jpg' ? 'jpeg' : extension.slice(1);
  const { format } = await sharp(data, { failOn: 'error' }).metadata();
  if (format !== expected) throw new Error('이미지 파일 형식과 확장자가 일치해야 합니다.');
  return { data, extension };
}

/** @param {string} path @param {Box} frame @param {Box} [region] */
export async function normalizeSample(path, frame, region) {
  if (!extensions.has(extname(path).toLowerCase())) throw new Error('시안 경로는 PNG, JPG 또는 WebP여야 합니다.');
  const source = sharp(path, { failOn: 'error' });
  const { format } = await source.metadata();
  if (!format || !formats.has(format)) throw new Error('시안 파일이 PNG, JPG 또는 WebP 이미지가 아닙니다.');
  const { data, info } = await source.rotate().toColourspace('srgb').png().toBuffer({ resolveWithObject: true });
  const { x, y, w, h } = region ?? { x: 0, y: 0, w: info.width, h: info.height };
  if (![x, y, w, h].every(Number.isInteger) || x < 0 || y < 0 || w < 1 || h < 1 || x + w > info.width || y + h > info.height) {
    throw new Error('시안의 영역은 이미지 안의 정수 픽셀 좌표여야 합니다.');
  }
  if (sampleAspectError(w, h, frame) > sampleAspectTolerance) throw new Error('시안과 프레임의 가로세로 비율 차이가 1%를 넘습니다. ' +
    'detect_sample_frames에 aspect: ' + (frame.w / frame.h) + '를 주고, 반환된 영역의 x, y, w, h를 region으로 지정하세요.');
  const cropped = region ? await sharp(data).extract({ left: x, top: y, width: w, height: h }).png().toBuffer() : data;
  const partial = region && w * h < info.width * info.height * 0.6 &&
    sampleAspectError(info.width, info.height, frame) <= sampleAspectTolerance;
  return { data: cropped, width: w, height: h, ...(partial ?
    { warning: 'region_is_partial', suggestion: '이미지 전체를 쓰려면 region을 생략하고 set_sample을 호출하세요.' } : {}) };
}

/** @param {string} file @param {Box} frame @returns {Promise<Sample>} */
export async function readSample(file, frame) {
  const { data, info } = await sharp(file).flatten({ background: '#ffffff' }).toColourspace('srgb')
    .removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const scale = info.width / frame.w;
  return { data, width: info.width, height: info.height, sx: scale, sy: scale, frameHeight: frame.h };
}

/** @param {Sample} sample @param {Box} region */
export function rasterBox(sample, region) {
  const { x, y, w, h } = region;
  const left = Math.round(x * sample.sx);
  const top = Math.round(y * sample.sy);
  const width = Math.round((x + w) * sample.sx) - left;
  const atFrameBottom = sample.frameHeight !== undefined && Math.abs(y + h - sample.frameHeight) < 1e-8;
  const bottom = atFrameBottom ? sample.height : Math.round((y + h) * sample.sy);
  const height = bottom - top;
  if (x < 0 || y < 0 || (x + w) * sample.sx > sample.width + 1e-8 ||
      (!atFrameBottom && (y + h) * sample.sy > sample.height + 1e-8) || width <= 0 || height <= 0) {
    throw new Error('영역이 시안 범위를 벗어나거나 한 픽셀보다 작습니다.');
  }
  return { left, top, width, height };
}

/** @param {string} file @param {Sample} sample @param {Box} region */
export function cropSample(file, sample, region) {
  return sharp(file).extract(rasterBox(sample, region)).png().toBuffer();
}

/** @param {Sample} sample @param {number} x @param {number} y @returns {RGB} */
function pixel(sample, x, y) {
  const index = (y * sample.width + x) * 3;
  return [sample.data[index], sample.data[index + 1], sample.data[index + 2]];
}

/** @param {RGB} rgb */
function hex(rgb) {
  return '#' + rgb.map(value => value.toString(16).padStart(2, '0')).join('');
}

/** @param {number[]} values */
function median(values) {
  values.sort((a, b) => a - b);
  const half = Math.floor(values.length / 2);
  return values.length % 2 ? values[half] : Math.round((values[half - 1] + values[half]) / 2);
}

/** @param {Sample} sample @param {Point[]} points @param {Box[]} regions */
export function sampleColors(sample, points, regions) {
  return {
    points: points.map(point => {
      if (point.x < 0 || point.y < 0 || point.x * sample.sx >= sample.width || point.y * sample.sy >= sample.height) {
        throw new Error('점이 시안 범위를 벗어납니다.');
      }
      const x = Math.floor(point.x * sample.sx), y = Math.floor(point.y * sample.sy);
      /** @type {[number[],number[],number[]]} */
      const channels = [[], [], []];
      for (let py = Math.max(0, y - 2); py <= Math.min(sample.height - 1, y + 2); py++) {
        for (let px = Math.max(0, x - 2); px <= Math.min(sample.width - 1, x + 2); px++) {
          pixel(sample, px, py).forEach((value, channel) => channels[channel].push(value));
        }
      }
      return { ...point, color: hex([median(channels[0]), median(channels[1]), median(channels[2])]) };
    }),
    regions: regions.map(region => {
      const { left, top, width, height } = rasterBox(sample, region);
      /** @type {Map<number,number>} */
      const counts = new Map();
      let dominant = 0, maximum = 0;
      for (let y = top; y < top + height; y++) {
        for (let x = left; x < left + width; x++) {
          const [r, g, b] = pixel(sample, x, y);
          const color = (r << 16) | (g << 8) | b;
          const count = (counts.get(color) ?? 0) + 1;
          counts.set(color, count);
          if (count > maximum) [dominant, maximum] = [color, count];
        }
      }
      return { ...region, color: '#' + dominant.toString(16).padStart(6, '0'), ratio: maximum / (width * height) };
    })
  };
}

/** @param {Sample} sample @param {Box} region @param {string|undefined} background @param {number} tolerance */
export function sampleBounds(sample, region, background, tolerance) {
  const { left, top, width, height } = rasterBox(sample, region);
  const corners = [pixel(sample, left, top), pixel(sample, left + width - 1, top),
    pixel(sample, left, top + height - 1), pixel(sample, left + width - 1, top + height - 1)];
  /** @type {RGB} */
  const bg = background ? [parseInt(background.slice(1, 3), 16), parseInt(background.slice(3, 5), 16), parseInt(background.slice(5, 7), 16)] :
    [median(corners.map(c => c[0])), median(corners.map(c => c[1])), median(corners.map(c => c[2]))];
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    let index = ((top + y) * sample.width + left) * 3;
    for (let x = 0; x < width; x++, index += 3) {
      const d = (sample.data[index] - bg[0]) ** 2 + (sample.data[index + 1] - bg[1]) ** 2 + (sample.data[index + 2] - bg[2]) ** 2;
      mask[y * width + x] = Number(d > tolerance ** 2);
    }
  }
  /** @param {Box} box */
  function cssBox(box) {
    return { x: (left + box.x) / sample.sx, y: (top + box.y) / sample.sy, w: box.w / sample.sx, h: box.h / sample.sy };
  }
  /** @param {Box} area */
  function project(area) {
    const rows = new Uint8Array(area.h), columns = new Uint8Array(area.w);
    for (let y = 0; y < area.h; y++) for (let x = 0; x < area.w; x++) {
      if (mask[(area.y + y) * width + area.x + x]) rows[y] = columns[x] = 1;
    }
    const y0 = rows.indexOf(1), x0 = columns.indexOf(1);
    if (y0 < 0 || x0 < 0) return null;
    return { box: { x: area.x + x0, y: area.y + y0, w: columns.lastIndexOf(1) - x0 + 1, h: rows.lastIndexOf(1) - y0 + 1 },
      rows: rows.subarray(y0, rows.lastIndexOf(1) + 1), columns: columns.subarray(x0, columns.lastIndexOf(1) + 1) };
  }
  /** @param {Uint8Array} projection */
  function split(projection) {
    const start = projection.indexOf(0), end = projection.indexOf(1, start + 1);
    return start > 0 && end > start ? { start, end } : null;
  }
  const outer = project({ x: 0, y: 0, w: width, h: height });
  /** @type {Box[]} */
  const components = [];
  if (outer) {
    /** @type {Box[]} */
    const pending = [outer.box];
    while (pending.length && components.length < 20) {
      const part = project(/** @type {Box} */ (pending.pop()));
      if (!part) continue;
      const { box, rows, columns } = part;
      const horizontal = split(rows), vertical = split(columns);
      if (horizontal) {
        pending.push({ ...box, y: box.y + horizontal.end, h: box.h - horizontal.end }, { ...box, h: horizontal.start });
      } else if (vertical) {
        pending.push({ ...box, x: box.x + vertical.end, w: box.w - vertical.end }, { ...box, w: vertical.start });
      } else components.push(cssBox(box));
    }
  }
  return { background: hex(bg), bounds: outer ? cssBox(outer.box) : null, components };
}

/** @param {Buffer} render @param {string} sampleFile @param {number} [tolerance] @param {Box} [region] */
export async function compareImages(render, sampleFile, tolerance = 42, region) {
  const { data: actual, info: { width, height } } = await sharp(render).flatten({ background: '#ffffff' })
    .toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const expected = await sharp(sampleFile).flatten({ background: '#ffffff' }).resize(width, height, { fit: 'fill' })
    .toColourspace('srgb').removeAlpha().raw().toBuffer();
  const raw = { width, height, channels: /** @type {const} */ (3) };
  const [softActual, softExpected] = await Promise.all([actual, expected].map(data => sharp(data, { raw }).blur(0.9).raw().toBuffer()));
  const limit = tolerance ** 2;
  /** @param {Buffer} a @param {number} i @param {Buffer} b @param {number} j */
  const rgbDistance = (a, i, b, j) => (a[i] - b[j]) ** 2 + (a[i + 1] - b[j + 1]) ** 2 + (a[i + 2] - b[j + 2]) ** 2;
  const neighbors = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1], [-2, 0], [2, 0], [0, -2], [0, 2]];
  const diff = Buffer.alloc(actual.length);
  const cells = Array.from({ length: 96 }, (_, index) => {
    const column = index % 12, row = Math.floor(index / 12);
    const x = Math.ceil(column * width / 12), y = Math.ceil(row * height / 8);
    return { column: column + 1, row: row + 1, x, y, w: Math.ceil((column + 1) * width / 12) - x,
      h: Math.ceil((row + 1) * height / 8) - y, mismatched: 0, mismatch: 0 };
  });
  let mismatched = 0, strict = 0, regionPixels = 0, regionMismatched = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const inside = region && x + 0.5 >= region.x && x + 0.5 < region.x + region.w &&
        y + 0.5 >= region.y && y + 0.5 < region.y + region.h;
      if (inside) regionPixels++;
      if (rgbDistance(actual, i, expected, i) > mismatchThreshold ** 2) strict++;
      let missing = rgbDistance(softActual, i, softExpected, i) > limit;
      let extra = missing;
      if (missing) for (const [dx, dy] of neighbors) {
        if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
        const j = i + (dy * width + dx) * 3;
        if (missing && rgbDistance(softExpected, i, softActual, j) <= limit) missing = false;
        if (extra && rgbDistance(softActual, i, softExpected, j) <= limit) extra = false;
        if (!missing && !extra) break;
      }
      if (missing || extra) {
        mismatched++;
        if (inside) regionMismatched++;
        cells[Math.floor(y * 8 / height) * 12 + Math.floor(x * 12 / width)].mismatched++;
        diff[i] = 220;
        diff[i + 1] = 31;
        diff[i + 2] = 68;
      } else {
        const grey = Math.round((expected[i] + expected[i + 1] + expected[i + 2]) / 15) + 195;
        diff[i] = diff[i + 1] = diff[i + 2] = grey;
      }
    }
  }
  for (const cell of cells) cell.mismatch = cell.w && cell.h ? cell.mismatched / (cell.w * cell.h) : 0;
  const worst = [...cells].sort((a, b) => b.mismatch - a.mismatch || b.mismatched - a.mismatched).slice(0, 5);
  return { mismatch: mismatched / (width * height), strict: strict / (width * height), cells, worst, threshold: tolerance, actual, expected, width, height,
    ...(region ? { region, regionMismatch: regionPixels ? regionMismatched / regionPixels : null } : {}),
    diff: await sharp(diff, { raw: { width, height, channels: 3 } }).png().toBuffer() };
}
