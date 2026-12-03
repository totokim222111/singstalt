import { rasterBox } from './images.js';

/** @typedef {import('./images.js').Sample} Sample */
/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {[number,number,number]} RGB */
/** @typedef {{start:number,end:number}} Run */
/** @typedef {'left'|'center'|'right'} Align */

/** @param {number[]} values @param {number} [fraction] */
function quantile(values, fraction = 0.5) {
  return values.sort((a, b) => a - b)[Math.floor((values.length - 1) * fraction)];
}

/** @param {RGB} rgb */
function hex(rgb) {
  return '#' + rgb.map(value => value.toString(16).padStart(2, '0')).join('');
}

/** @param {ArrayLike<number|boolean>} flags @param {number} [gap] @returns {Run[]} */
function runs(flags, gap = 0) {
  const spans = [];
  let start = -1, last = -1;
  for (let i = 0; i < flags.length; i++) {
    if (!flags[i]) continue;
    if (start < 0) start = i;
    else if (i - last > gap + 1) {
      spans.push({ start, end: last + 1 });
      start = i;
    }
    last = i;
  }
  if (start >= 0) spans.push({ start, end: last + 1 });
  return spans;
}

/** @param {Sample} sample @param {Box} requested */
export function sampleTable(sample, requested) {
  const { left, top, width, height } = rasterBox(sample, requested);
  /** @param {number} x @param {number} y @returns {RGB} */
  function pixel(x, y) {
    const index = ((top + y) * sample.width + left + x) * 3;
    return [sample.data[index], sample.data[index + 1], sample.data[index + 2]];
  }
  /** @param {RGB} rgb */
  const light = rgb => (rgb[0] + 2 * rgb[1] + rgb[2]) / 4;
  /** @param {RGB[]} pixels @returns {RGB} */
  function medianColor(pixels) {
    return [quantile(pixels.map(rgb => rgb[0])), quantile(pixels.map(rgb => rgb[1])), quantile(pixels.map(rgb => rgb[2]))];
  }
  /** @param {number} x @param {number} y @param {number} w @param {number} h */
  const cssBox = (x, y, w, h) => ({ x: (left + x) / sample.sx, y: (top + y) / sample.sy, w: w / sample.sx, h: h / sample.sy });
  /** @param {'horizontal'|'vertical'} direction */
  function rules(direction) {
    const horizontal = direction === 'horizontal';
    const breadth = horizontal ? width : height, depth = horizontal ? height : width;
    const offset = Math.max(1, Math.round(2.5 * (horizontal ? sample.sy : sample.sx)));
    const count = Math.min(96, breadth);
    const coordinates = Array.from({ length: count }, (_, i) => Math.floor((i + 0.5) * breadth / count));
    /** @param {number} position @param {number} across */
    const colorAt = (position, across) => horizontal
      ? pixel(across, Math.max(-top, Math.min(sample.height - top - 1, position)))
      : pixel(Math.max(-left, Math.min(sample.width - left - 1, position)), across);
    /** @param {number} position @param {number} across */
    function prominence(position, across) {
      const center = light(colorAt(position, across));
      const a = light(colorAt(position - offset, across)) - center;
      const b = light(colorAt(position + offset, across)) - center;
      return a * b > 0 ? Math.min(Math.abs(a), Math.abs(b)) : 0;
    }
    const strength = Array.from({ length: depth }, (_, y) =>
      quantile(coordinates.map(x => prominence(y, x)), 0.34));
    return runs(strength.map(value => value >= 8), Math.round(offset / 2)).flatMap(({ start, end }) => {
      const peak = Math.max(...strength.slice(start, end));
      if (end - start > offset * 2 || peak < 10) return [];
      const middle = strength.indexOf(peak, start);
      const across = runs(Array.from({ length: breadth }, (_, x) => prominence(middle, x) >= Math.max(5, peak * 0.36)),
        Math.round(breadth * 0.02)).sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
      if (!across || across.end - across.start < breadth * 0.6) return [];
      const core = runs(strength.slice(start, end).map(value => value >= peak * 0.5)).find(run =>
        run.start + start <= middle && run.end + start > middle);
      if (!core) return [];
      const from = start + core.start, to = start + core.end;
      const box = horizontal ? cssBox(across.start, from, across.end - across.start, to - from)
        : cssBox(from, across.start, to - from, across.end - across.start);
      return [{ direction, ...box, position: horizontal ? box.y + box.h / 2 : box.x + box.w / 2,
        thickness: horizontal ? box.h : box.w, color: hex(medianColor(coordinates.filter(x => x >= across.start && x < across.end)
          .map(x => colorAt(middle, x)))), from, to }];
    });
  }

  const horizontal = rules('horizontal'), vertical = rules('vertical');
  const region = cssBox(0, 0, width, height);
  const count = Math.min(96, width);
  const coordinates = Array.from({ length: count }, (_, i) => Math.floor((i + 0.5) * width / count));
  const mask = new Uint8Array(width * height);
  const amounts = new Uint32Array(height);
  /** @type {RGB[]} */
  const backgrounds = [];
  const ruledY = new Uint8Array(height), ruledX = new Uint8Array(width);
  for (const { from, to } of horizontal) ruledY.fill(1, from, to);
  for (const { from, to } of vertical) ruledX.fill(1, from, to);
  for (let y = 0; y < height; y++) {
    const samples = coordinates.map(x => pixel(x, y)).sort((a, b) => light(a) - light(b));
    const bg = medianColor(samples.slice(Math.floor(samples.length * 0.55), Math.ceil(samples.length * 0.9)));
    backgrounds.push(bg);
    if (ruledY[y]) continue;
    for (let x = 0; x < width; x++) {
      if (ruledX[x]) continue;
      const i = ((top + y) * sample.width + left + x) * 3;
      const contrast = Math.hypot(sample.data[i] - bg[0], sample.data[i + 1] - bg[1], sample.data[i + 2] - bg[2]);
      if (contrast < 83) continue;
      mask[y * width + x] = 1;
      amounts[y]++;
    }
  }
  const bands = runs(Array.from(amounts, n => n >= Math.max(2, 1.5 * sample.sx)), Math.round(3 * sample.sy))
    .filter(({ start, end }) => end - start >= 4 * sample.sy);
  if (!bands.length) throw new Error('표 영역에서 글자 행을 찾을 수 없습니다.');
  const occupied = new Uint8Array(width);
  for (const band of bands) for (let y = band.start; y < band.end; y++) {
    for (let x = 0; x < width; x++) if (mask[y * width + x]) occupied[x] = 1;
  }
  const typicalHeight = quantile(bands.map(band => (band.end - band.start) / sample.sy));
  const gutters = runs(occupied.map(value => 1 - value))
    .filter(run => run.start > 0 && run.end < width && run.end - run.start >= Math.max(5, typicalHeight * 0.76) * sample.sx)
    .map(run => (run.start + run.end) / 2);
  const interiorRules = vertical.map(rule => (rule.from + rule.to) / 2)
    .filter(x => x > 3 * sample.sx && x < width - 3 * sample.sx);
  const cuts = [0, ...interiorRules, ...gutters.filter(x => !interiorRules.some(rule => Math.abs(rule - x) < typicalHeight * sample.sx)), width]
    .sort((a, b) => a - b).map(Math.round);

  /** @param {Run} band @param {number} a @param {number} b */
  function ink(band, a, b) {
    let x0 = b, y0 = band.end, x1 = a, y1 = band.start;
    /** @type {RGB[]} */
    const pixels = [];
    for (let y = band.start; y < band.end; y++) for (let x = a; x < b; x++) {
      if (!mask[y * width + x]) continue;
      x0 = Math.min(x0, x); y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1);
      pixels.push(pixel(x, y));
    }
    if (!pixels.length) return null;
    pixels.sort((a, b) => Math.abs(light(b) - light(backgrounds[band.start])) - Math.abs(light(a) - light(backgrounds[band.start])));
    return { box: cssBox(x0, y0, x1 - x0, y1 - y0), color: hex(medianColor(pixels.slice(0, Math.ceil(pixels.length / 4)))),
      density: pixels.length / ((x1 - x0) * (y1 - y0)) };
  }
  const rows = bands.map((band, row) => {
    /** @param {number} a @param {number} b @param {number} edge */
    const boundary = (a, b, edge) => horizontal.filter(rule => rule.from >= a && rule.to <= b)
      .sort((left, right) => Math.abs(left.position - edge) - Math.abs(right.position - edge))[0]?.position ?? edge;
    const before = bands[row - 1]?.end ?? 0, after = bands[row + 1]?.start ?? height;
    const top = boundary(before, band.start, row ? (region.y + (before + band.start) / 2 / sample.sy) : region.y);
    const bottom = boundary(band.end, after, row + 1 < bands.length ? region.y + (band.end + after) / 2 / sample.sy : region.y + region.h);
    return { top, bottom, fill: hex(medianColor(backgrounds.slice(band.start, band.end))) };
  });
  const cells = bands.map(band => cuts.slice(1).map((end, column) => {
    const start = cuts[column];
    const whole = ink(band, start, end);
    if (!whole) return null;
    const projection = new Uint8Array(end - start);
    for (let y = band.start; y < band.end; y++) for (let x = start; x < end; x++) {
      if (mask[y * width + x]) projection[x - start] = 1;
    }
    const spans = runs(projection, Math.round(typicalHeight * sample.sx * 0.4));
    const first = spans.length > 1 && ink(band, start + spans[0].start, start + spans[0].end);
    // A compact solid leading mark is kept as a separate editable shape.
    if (first && first.density >= 0.67 && first.box.h < whole.box.h * 0.8 && first.box.h >= 3 &&
        first.box.w / first.box.h >= 0.8 && first.box.w / first.box.h <= 1.25) {
      const text = ink(band, start + spans[1].start, end);
      if (text) return { ink: text.box, color: text.color, marker: { box: first.box, color: first.color } };
    }
    return { ink: whole.box, color: whole.color };
  }));
  const columns = cuts.slice(1).map((end, i) => {
    const column = cells.map(row => row[i]);
    const body = column.slice(1).filter(cell => cell !== null);
    const populated = body.length >= 2 ? body : column.filter(cell => cell !== null);
    const headings = column[0]?.ink;
    const all = /** @type {Align[]} */ (['left', 'right', 'center']).map(align => {
      const offset = align === 'left' ? 0 : align === 'right' ? 1 : 0.5;
      const edges = populated.map(({ ink, marker }) => {
        const x = marker?.box.x ?? ink.x;
        return x + (ink.x + ink.w - x) * offset;
      });
      const x = quantile(edges.slice()) ?? (left + cuts[i]) / sample.sx;
      const spread = edges.reduce((sum, edge) => sum + Math.abs(edge - x), 0) / (edges.length || 1);
      const headerDelta = headings ? Math.abs(headings.x + headings.w * offset - x) : 0;
      return { align, x, score: spread + Math.min(headerDelta, typicalHeight) * 0.2 };
    }).sort((a, b) => a.score - b.score);
    return { align: all[0].align, x: all[0].x, left: (left + cuts[i]) / sample.sx, right: (left + end) / sample.sx };
  });
  const lines = [...horizontal, ...vertical].map(({ from, to, ...line }) => line);
  return { region, rows, columns, cells, lines };
}
