import { rasterBox, sampleBounds } from './images.js';
import sharp from 'sharp';
import { edgedShapes } from './shape-edges.js';

/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {import('./images.js').Sample} Sample */
/** @typedef {{kind:'rect'|'hline'|'vline',color:string,radius:number} & Box} Shape */

/** @param {Buffer} data @param {number} i */
const packed = (data, i) => (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
/** @param {number} a @param {number} b */
const distance = (a, b) => ((a >> 16) - (b >> 16)) ** 2 +
  (((a >> 8) & 255) - ((b >> 8) & 255)) ** 2 + ((a & 255) - (b & 255)) ** 2;

/** @param {Sample} sample @param {Box} region @param {number} minSize */
function flatShapes(sample, region, minSize) {
  const { left, top, width, height } = rasterBox(sample, region);
  const colors = new Uint32Array(width * height);
  const seen = new Uint8Array(colors.length);
  const queue = new Int32Array(colors.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    colors[y * width + x] = packed(sample.data, ((top + y) * sample.width + left + x) * 3);
  }
  /** @type {Shape[]} */
  const shapes = [];
  for (let i = 0; i < colors.length; i++) {
    if (seen[i]) continue;
    const color = colors[i];
    let head = 0, tail = 1, x0 = i % width, x1 = x0, y0 = Math.floor(i / width), y1 = y0;
    queue[0] = i;
    seen[i] = 1;
    /** @param {number} next */
    function enqueue(next) {
      if (!seen[next] && colors[next] === color) {
        seen[next] = 1;
        queue[tail++] = next;
      }
    }
    while (head < tail) {
      const current = queue[head++];
      const x = current % width, y = Math.floor(current / width);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      if (x > 0) enqueue(current - 1);
      if (x + 1 < width) enqueue(current + 1);
      if (y > 0) enqueue(current - width);
      if (y + 1 < height) enqueue(current + width);
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    const kind = h / sample.sy <= 2 && w / sample.sx >= h / sample.sy * 4 ? 'hline' :
      w / sample.sx <= 2 && h / sample.sy >= w / sample.sx * 4 ? 'vline' : 'rect';
    if ((kind !== 'hline' && h / sample.sy < minSize) || (kind !== 'vline' && w / sample.sx < minSize)) continue;
    if (tail < 3 || (w === width && h === height)) continue;
    const area = w * h, missing = area - tail, limit = Math.min(w, h) / 2;
    if (missing > (4 - Math.PI) * (limit + 1.5) ** 2 || colors[(y0 + Math.floor(h / 2)) * width + x0 + Math.floor(w / 2)] !== color) continue;
    // A rounded rectangle only loses pixels near its four corners.
    let radius = missing ? Math.min(limit, Math.sqrt(missing / (4 - Math.PI))) : 0;
    const corner = Math.ceil(radius + 1);
    let interior = 0;
    if (missing) {
      for (const at of queue.subarray(0, tail)) {
        const x = at % width, y = Math.floor(at / width);
        if (Math.min(x - x0, x1 - x) >= corner || Math.min(y - y0, y1 - y) >= corner) interior++;
      }
      if (interior !== area - Math.min(2 * corner, w) * Math.min(2 * corner, h)) continue;
      const corners = [colors[y0 * width + x0], colors[y0 * width + x1], colors[y1 * width + x0], colors[y1 * width + x1]];
      const background = corners.find(value => value !== color && corners.filter(candidate => candidate === value).length >= 3);
      if (background !== undefined) {
        const contrast = distance(color, background);
        let coverage = tail;
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
          if (Math.min(x - x0, x1 - x) >= corner || Math.min(y - y0, y1 - y) >= corner) continue;
          const value = colors[y * width + x];
          if (value === color || value === background) continue;
          const alpha = (distance(value, background) + contrast - distance(value, color)) / (2 * contrast);
          if (alpha > 0 && alpha < 1) coverage += alpha;
        }
        radius = Math.min(limit, Math.sqrt(Math.max(0, area - coverage) / (4 - Math.PI)));
      }
    }
    shapes.push({ kind,
      x: (left + x0) / sample.sx, y: (top + y0) / sample.sy, w: w / sample.sx, h: h / sample.sy,
      color: '#' + color.toString(16).padStart(6, '0'), radius: radius / sample.sx });
  }
  return shapes.sort((a, b) => b.w * b.h - a.w * a.h);
}

/** @param {Sample} sample @param {Box} region @param {number} [minSize] */
async function findShapes(sample, region, minSize = 6) {
  const { left, top, width, height } = rasterBox(sample, region);
  const palette = new Set();
  const stride = Math.max(1, Math.floor(Math.sqrt(width * height / 4096)));
  for (let y = 0; y < height && palette.size <= 48; y += stride) for (let x = 0; x < width; x += stride) {
    palette.add(packed(sample.data, ((top + y) * sample.width + left + x) * 3));
  }
  if (palette.size <= 48) return flatShapes(sample, region, minSize);
  const w = Math.max(1, Math.round(width / sample.sx)), h = Math.max(1, Math.round(height / sample.sy));
  const raster = await sharp(sample.data, { raw: { width: sample.width, height: sample.height, channels: 3 } })
    .extract({ left, top, width, height }).resize(w, h, { fit: 'fill', kernel: 'linear' }).raw().toBuffer();
  return edgedShapes(raster, w, h, minSize).map(shape => ({ ...shape, x: shape.x + left / sample.sx, y: shape.y + top / sample.sy }));
}

/** @param {Sample} sample @param {Box} region @param {number} minSize */
export async function sampleShapes(sample, region, minSize) {
  return (await findShapes(sample, region, minSize)).slice(0, 40).sort((a, b) => b.w * b.h - a.w * a.h);
}

/** @param {Sample} sample @param {Box} region */
export function inkSample(sample, region) {
  const { left, top, width, height } = rasterBox(sample, region);
  const { background, bounds } = sampleBounds(sample, region, undefined, 12);
  if (!bounds) throw new Error('영역에서 글자 잉크를 찾을 수 없습니다.');
  const bg = parseInt(background.slice(1), 16);
  /** @type {Map<number,number>} */
  const counts = new Map();
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const color = packed(sample.data, ((top + y) * sample.width + left + x) * 3);
    if (distance(color, bg) > 144) counts.set(color, (counts.get(color) ?? 0) + 1);
  }
  let contrast = 0;
  for (const color of counts.keys()) contrast = Math.max(contrast, distance(color, bg));
  let x0 = width, x1 = -1, y0 = height, y1 = -1, pixels = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const color = packed(sample.data, ((top + y) * sample.width + left + x) * 3);
    if (distance(color, bg) / contrast < 0.25) continue;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x);
    y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    pixels++;
  }
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  return { inkWidth: w / sample.sx, inkHeight: h / sample.sy, density: pixels / (w * h), scale: sample.sx };
}

/** @typedef {{id:string,name:string,type:string,visible:boolean,box:Box}} Leaf */
/** @param {Buffer} rgb */
function luminance(rgb) {
  const gray = new Uint8Array(rgb.length / 3);
  for (let i = 0; i < gray.length; i++) gray[i] = (rgb[i * 3] + 2 * rgb[i * 3 + 1] + rgb[i * 3 + 2]) / 4;
  return gray;
}

/** @param {Uint8Array} actual @param {Uint8Array} expected @param {number} width @param {number} height @param {Box} box @param {boolean} text */
function matchInk(actual, expected, width, height, box, text) {
  const x0 = Math.max(0, Math.floor(box.x)), y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(width, Math.ceil(box.x + box.w)), y1 = Math.min(height, Math.ceil(box.y + box.h));
  const reachX = Math.min(20, Math.max(9, Math.ceil(box.w * 0.14)));
  const reachY = Math.min(13, Math.max(5, Math.ceil(box.h * 0.4)));
  const left = Math.max(0, x0 - reachX), right = Math.min(width, x1 + reachX);
  const top = Math.max(0, y0 - reachY), bottom = Math.min(height, y1 + reachY);
  const patchW = right - left, patchH = bottom - top;
  /** @type {number[]} */
  const source = [];
  /** @type {number[]} */
  const ring = [];
  const target = [];
  for (let y = Math.max(0, y0 - 2); y < Math.min(height, y1 + 2); y++) {
    for (let x = Math.max(0, x0 - 2); x < Math.min(width, x1 + 2); x++) {
      (x < x0 || x >= x1 || y < y0 || y >= y1 ? ring : source).push(actual[y * width + x]);
    }
  }
  /** @param {number[]} values @param {number} fraction */
  const quantile = (values, fraction) => values[Math.floor((values.length - 1) * fraction)];
  if (!source.length || !ring.length) return null;
  source.sort((a, b) => a - b);
  ring.sort((a, b) => a - b);
  const background = quantile(ring, 0.5);
  const dark = background - quantile(source, 0.04), light = quantile(source, 0.96) - background;
  const sign = dark > light ? 1 : -1, contrast = Math.max(dark, light);
  if (contrast < 16) return null;
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) target.push(expected[y * width + x]);
  target.sort((a, b) => a - b);
  const sampleBackground = quantile(target, sign === 1 ? 0.75 : 0.25);
  const mask = new Float32Array(patchW * patchH);
  const cut = Math.max(14, contrast * 0.22);
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    const strength = (sampleBackground - expected[y * width + x]) * sign;
    mask[(y - top) * patchW + x - left] = Math.max(0, Math.min(1, (strength - cut) / (contrast * 0.48)));
  }
  const soft = new Float32Array(mask.length);
  for (let y = 0; y < patchH; y++) for (let x = 0; x < patchW; x++) {
    let value = 0;
    for (let yy = Math.max(0, y - 1); yy <= Math.min(patchH - 1, y + 1); yy++) {
      for (let xx = Math.max(0, x - 1); xx <= Math.min(patchW - 1, x + 1); xx++) {
        value = Math.max(value, mask[yy * patchW + xx] * (xx === x && yy === y ? 1 : 0.68));
      }
    }
    soft[y * patchW + x] = value;
  }
  const points = [];
  const step = Math.max(1, Math.floor(Math.sqrt(box.w * box.h / 1600)));
  let weight = 0;
  for (let y = y0; y < y1; y += step) for (let x = x0; x < x1; x += step) {
    if ((background - actual[y * width + x]) * sign < cut) continue;
    points.push({ offset: (y - top) * patchW + x - left });
    weight++;
  }
  if (weight < 3) return null;
  let best = 0, dx = 0, dy = 0;
  for (let y = top - y0; y <= bottom - y1; y++) for (let x = left - x0; x <= right - x1; x++) {
    const shift = y * patchW + x;
    const score = points.reduce((sum, point) => sum + soft[point.offset + shift], 0) / weight -
      Math.abs(x) * 0.002 - Math.abs(y) * 0.006;
    if (score > best) { best = score; dx = x; dy = y; }
  }
  if (best < (text ? 0.33 : 0.26)) return null;

  // Measure the sample marks themselves. Projections disregard lone speckles
  // and keep the search near the alignment found by the rendered ink.
  const tx = x0 + dx, ty = y0 + dy;
  const pad = text ? 4 : 2;
  const xb = Math.max(left, tx - pad), xe = Math.min(right, x1 + dx + pad);
  const yb = Math.max(top, ty - pad), ye = Math.min(bottom, y1 + dy + pad);
  const columns = new Uint16Array(xe - xb), rows = new Uint16Array(ye - yb);
  for (let y = yb; y < ye; y++) for (let x = xb; x < xe; x++) {
    if (mask[(y - top) * patchW + x - left] < 0.44) continue;
    columns[x - xb]++;
    rows[y - yb]++;
  }
  const rowMin = Math.max(1, Math.floor(box.w * 0.022));
  const colMin = Math.max(1, Math.floor(box.h * 0.06));
  const xx = columns.findIndex(v => v >= colMin), xr = columns.findLastIndex(v => v >= colMin);
  const yy = rows.findIndex(v => v >= rowMin), yr = rows.findLastIndex(v => v >= rowMin);
  if (xx < 0 || yy < 0) return null;
  return text ? { x: xb + xx, y: yb + yy, w: xr - xx + 1, h: yr - yy + 1 } : { ...box, x: box.x + dx, y: box.y + dy };
}

/** @param {Buffer} sample @param {number} width @param {number} height @param {Box} box */
function imageBounds(sample, width, height, box) {
  /** @param {boolean} vertical @param {number} edge @param {number} start @param {number} length */
  function findEdge(vertical, edge, start, length) {
    const limit = vertical ? width : height, along = vertical ? height : width;
    const reach = Math.max(4, Math.min(16, Math.round((vertical ? box.w : box.h) * 0.1)));
    const pad = Math.max(2, Math.ceil(length * 0.15));
    const first = Math.max(0, Math.ceil(start + pad)), last = Math.min(along, Math.floor(start + length - pad));
    if (last - first < 6) return undefined;
    /** @param {number} a @param {number} p */
    const pixel = (a, p) => packed(sample, (vertical ? p * width + a : a * width + p) * 3);
    const candidates = [];
    for (let a = Math.max(2, Math.round(edge) - reach); a <= Math.min(limit - 2, Math.round(edge) + reach); a++) {
      let hits = 0, contrast = 0;
      for (let p = first; p < last; p++) {
        const step = distance(pixel(a - 1, p), pixel(a, p));
        const surroundings = Math.max(distance(pixel(a - 2, p), pixel(a - 1, p)), distance(pixel(a, p), pixel(a + 1, p)));
        if (step >= 20 && step >= surroundings * 1.6 + 8) {
          hits++;
          contrast += Math.min(80, step);
        }
      }
      if (hits >= (last - first) * 0.7) candidates.push({ a, score: contrast / (last - first) });
    }
    candidates.sort((a, b) => b.score - a.score || Math.abs(a.a - edge) - Math.abs(b.a - edge));
    const [best, next] = candidates;
    if (next && Math.abs(next.a - best.a) > 1 && next.score >= best.score * 0.9) return undefined;
    return best?.a;
  }
  const x = findEdge(true, box.x, box.y, box.h), right = findEdge(true, box.x + box.w, box.y, box.h);
  const y = findEdge(false, box.y, box.x, box.w), bottom = findEdge(false, box.y + box.h, box.x, box.w);
  if (x === undefined || y === undefined || right === undefined || bottom === undefined || x >= right || y >= bottom) return null;
  return { x, y, w: right - x, h: bottom - y };
}

/** @param {Buffer} actual @param {Buffer} expected @param {number} width @param {number} height @param {Leaf[]} leaves */
export async function compareNodes(actual, expected, width, height, leaves) {
  const sample = { data: expected, width, height, sx: 1, sy: 1 };
  const render = { ...sample, data: actual };
  const renderGray = luminance(actual), sampleGray = luminance(expected);
  const flat = new Set(['rect', 'line', 'frame', 'ellipse']);
  const shapes = leaves.some(leaf => flat.has(leaf.type)) ?
    await findShapes(sample, { x: 0, y: 0, w: width, h: height }) : [];
  const nodes = [], unmatched = [];
  /** @param {Box} a @param {Box} b */
  function delta(a, b) {
    return { dx: a.x - b.x, dy: a.y - b.y, dw: a.w - b.w, dh: a.h - b.h };
  }
  /** @param {Box} box @param {number} pad */
  function vicinity(box, pad) {
    const x = Math.max(0, Math.floor(box.x) - pad), y = Math.max(0, Math.floor(box.y) - pad);
    return { x, y, w: Math.min(width, Math.ceil(box.x + box.w) + pad) - x,
      h: Math.min(height, Math.ceil(box.y + box.h) + pad) - y };
  }
  /** @param {Box} a @param {Box} b */
  function overlap(a, b) {
    return Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
      Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  }
  for (const { id, name, type, visible, box } of leaves) {
    const { x, y, w, h } = box;
    if (!visible || (w <= 0 && h <= 0) || x >= width || y >= height || x + w < 0 || y + h < 0) { unmatched.push(id); continue; }
    if (type === 'image') {
      const target = imageBounds(expected, width, height, box);
      if (target) nodes.push({ id, name, ...delta(target, box) });
      else unmatched.push(id);
      continue;
    }
    const at = (Math.floor(y + h / 2) * width + Math.floor(x + w / 2)) * 3;
    const color = packed(actual, at);
    const reach = Math.ceil(Math.max(12, Math.min(40, Math.max(w, h) * 0.25)));
    if (flat.has(type)) {
      const options = shapes.filter(shape => (distance(parseInt(shape.color.slice(1), 16), color) <= 144 ||
        overlap(box, shape) >= Math.max(w * h, shape.w * shape.h) * 0.82) &&
        Math.abs(shape.x - x) <= reach && Math.abs(shape.y - y) <= reach &&
        Math.abs(shape.w - w) <= Math.max(4, w * 0.5) && Math.abs(shape.h - h) <= Math.max(4, h * 0.5));
      const best = options.map(shape => ({ shape, error: Object.values(delta(shape, box)).reduce((a, b) => a + Math.abs(b), 0) +
        (distance(parseInt(shape.color.slice(1), 16), color) <= 144 ? 0 : 2) }))
        .sort((a, b) => a.error - b.error)[0];
      if (best) { nodes.push({ id, name, ...delta(best.shape, box) }); continue; }
    }
    if (type === 'text' || type === 'icon' || type === 'svg') {
      const target = matchInk(renderGray, sampleGray, width, height, box, type === 'text');
      if (target) nodes.push({ id, name, ...delta(target, box) });
      else unmatched.push(id);
      continue;
    }
    if (w <= 0 || h <= 0 || x < 0 || y < 0 || x + w > width || y + h > height) { unmatched.push(id); continue; }
    const { background, bounds } = sampleBounds(render, vicinity(box, 3), undefined, 36);
    const bg = parseInt(background.slice(1), 16);
    // Weight marks by their contrast against the surrounding render. Thin paths and
    // lettering should not match a blank patch even when most of their boxes are empty.
    const step = Math.max(1, Math.ceil(Math.sqrt(w * h / 120)));
    const points = [];
    for (let py = Math.floor(y); py < y + h && py < height; py += step) {
      for (let px = Math.floor(x); px < x + w && px < width; px += step) {
        const color = packed(actual, (py * width + px) * 3);
        if (distance(color, bg) > 576) points.push({ px, py, color });
      }
    }
    if (!points.length || (flat.has(type) && points.every(point => point.color === color))) { unmatched.push(id); continue; }
    let best = Infinity, dx = 0, dy = 0;
    for (let sy = -reach; sy <= reach; sy++) for (let sx = -reach; sx <= reach; sx++) {
      if (x + sx < 0 || y + sy < 0 || x + w + sx > width || y + h + sy > height) continue;
      let score = (Math.abs(sx) + Math.abs(sy)) * 0.002;
      for (const { px, py, color } of points) {
        score += Math.min(1, distance(color, packed(expected, ((py + sy) * width + px + sx) * 3)) / 1600);
        if (score >= best) break;
      }
      if (score < best) { best = score; dx = sx; dy = sy; }
    }
    if (best / points.length > 0.35) { unmatched.push(id); continue; }
    let target = { ...box, x: x + dx, y: y + dy };
    const pad = Math.ceil(Math.min(16, Math.max(3, Math.max(w, h) * 0.12)));
    const match = sampleBounds(sample, vicinity(target, pad), undefined, 24);
    if (bounds && bounds.w > 0 && bounds.h > 0) {
      const shifted = { ...bounds, x: bounds.x + dx, y: bounds.y + dy };
      const candidates = (match.bounds ? [...match.components, match.bounds] : match.components)
        .map(bounds => ({ bounds, score: overlap(bounds, shifted) / (bounds.w * bounds.h + shifted.w * shifted.h - overlap(bounds, shifted)) }))
        .sort((a, b) => b.score - a.score);
      const bestBox = candidates[0];
      if (bestBox && bestBox.score > 0.55) {
        const sx = bestBox.bounds.w / bounds.w, sy = bestBox.bounds.h / bounds.h;
        target = { x: bestBox.bounds.x - (bounds.x - x) * sx, y: bestBox.bounds.y - (bounds.y - y) * sy, w: w * sx, h: h * sy };
      }
    }
    nodes.push({ id, name, ...delta(target, box) });
  }
  const severity = (/** @type {{dx:number,dy:number,dw:number,dh:number}} */ d) => Math.hypot(d.dx, d.dy, d.dw, d.dh);
  return { nodes: nodes.sort((a, b) => severity(b) - severity(a)).slice(0, 20), unmatched };
}
