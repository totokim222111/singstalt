/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {{kind:'rect'|'hline'|'vline', color:string, radius:number} & Box} Shape */
/** @typedef {{at:number, start:number, end:number, sign:number, strength:number}} Edge */

/** @param {Uint8Array} pixels @param {number} width @param {number} height @param {boolean} vertical @returns {Edge[]} */
function scanEdges(pixels, width, height, vertical) {
  const cross = vertical ? width : height, along = vertical ? height : width;
  const stride = vertical ? 1 : width, step = vertical ? width : 1;
  const signal = new Float32Array(along);
  /** @type {Edge[]} */
  const edges = [];
  for (let at = 2; at + 1 < cross; at++) {
    const offset = at * stride;
    for (let i = 0; i < along; i++) {
      const index = offset + i * step;
      signal[i] = (pixels[index] + pixels[index + stride] - pixels[index - stride] - pixels[index - 2 * stride]) / 2;
    }
    for (const threshold of [3, 8, 20]) for (const sign of [-1, 1]) {
      let start = -1, end = 0, hits = 0, total = 0;
      for (let i = 0; i <= along + 5; i++) {
        const value = i < along ? (signal[Math.max(0, i - 1)] + 2 * signal[i] + signal[Math.min(along - 1, i + 1)]) * sign / 4 : 0;
        if (value >= threshold) {
          if (start < 0) start = i;
          end = i + 1;
          hits++;
          total += value;
        } else if (start >= 0 && i - end >= 4) {
          const length = end - start;
          if (length >= (threshold === 3 ? 24 : 12) && hits >= length * 0.75) {
            edges.push({ at, start, end, sign, strength: total / length });
          }
          start = -1;
          hits = total = 0;
        }
      }
    }
  }
  // Merge duplicate runs from the same gradient peak and contrast levels.
  const groups = Array.from({ length: cross }, () => /** @type {Edge[]} */ ([]));
  const strength = (/** @type {Edge} */ edge) => Math.sqrt(edge.end - edge.start) * edge.strength;
  for (const edge of edges.sort((a, b) => strength(b) - strength(a))) {
    let duplicate = false;
    for (let at = Math.max(0, edge.at - 2); at <= Math.min(cross - 1, edge.at + 2); at++) {
      if (groups[at].some(other => other.sign === edge.sign &&
        Math.min(edge.end, other.end) - Math.max(edge.start, other.start) >= Math.max(edge.end - edge.start, other.end - other.start) * 0.88)) {
        duplicate = true;
        break;
      }
    }
    if (!duplicate) groups[edge.at].push(edge);
  }
  return groups.flat();
}

/** @param {Buffer} rgb @param {number} width @param {number} height @param {number} minSize @returns {Shape[]} */
export function edgedShapes(rgb, width, height, minSize) {
  const pixels = new Uint8Array(width * height);
  for (let i = 0; i < pixels.length; i++) pixels[i] = (rgb[i * 3] + rgb[i * 3 + 1] * 2 + rgb[i * 3 + 2]) / 4;
  const horizontal = scanEdges(pixels, width, height, false), vertical = scanEdges(pixels, width, height, true);
  /** @type {Array<Shape & {score:number}>} */
  const candidates = [];
  /** @param {Shape['kind']} kind @param {Box} box @param {number} radius @param {number} score */
  function add(kind, box, radius, score) {
    const colors = [];
    for (let i = 1; i <= 5; i++) {
      const x = Math.min(width - 1, Math.floor(box.x + box.w * i / 6));
      const y = Math.min(height - 1, Math.floor(box.y + box.h * i / 6));
      const index = (y * width + x) * 3;
      colors.push((rgb[index] << 16) | (rgb[index + 1] << 8) | rgb[index + 2]);
    }
    const color = '#' + colors.sort((a, b) => a - b)[2].toString(16).padStart(6, '0');
    candidates.push({ kind, ...box, color, radius, score });
  }

  // The broad side can end slightly early at rounded corners, or continue
  // along a shared grid line. Both short sides still have to meet it.
  /** @param {Edge[]} edges @param {number} at @param {number} start @param {number} end @param {number} corner */
  function meeting(edges, at, start, end, corner) {
    const length = end - start;
    let best;
    let score = -Infinity;
    for (const edge of edges) {
      const offset = Math.abs(edge.at - at);
      if (offset > corner || edge.start > start + corner || edge.end < end - corner) continue;
      const overlap = Math.min(edge.end, end) - Math.max(edge.start, start);
      if (overlap < length * 0.65) continue;
      const quality = 3 * overlap / length + Math.min(2, edge.strength / 10) - offset / (corner + 1) -
        0.6 * Math.min(2, (edge.end - edge.start - overlap) / length);
      if (quality <= score) continue;
      best = edge;
      score = quality;
    }
    return best;
  }

  /** @param {Edge[]} primary @param {Edge[]} cross @param {boolean} transpose */
  function rectangles(primary, cross, transpose) {
    for (let i = 0; i < primary.length; i++) for (let j = i + 1; j < primary.length; j++) {
      const a = primary[i], b = primary[j], span = b.at - a.at;
      if (span < minSize || a.sign === b.sign) continue;
      const start = (a.start + b.start) / 2, end = (a.end + b.end) / 2;
      const corner = Math.min(24, Math.max(3, Math.min(span, end - start) * 0.28));
      if (Math.abs(a.start - b.start) > corner || Math.abs(a.end - b.end) > corner) continue;
      const first = meeting(cross, start, a.at, b.at, corner);
      const last = meeting(cross, end, a.at, b.at, corner);
      if (!first || !last || last.at - first.at < minSize) continue;
      const box = transpose ? { x: first.at, y: a.at, w: last.at - first.at, h: span } :
        { x: a.at, y: first.at, w: span, h: last.at - first.at };
      if (box.x < 3 || box.y < 3 || box.x + box.w > width - 3 || box.y + box.h > height - 3) continue;
      const wideEdges = [first, last].filter(edge => edge.start >= a.at - corner && edge.end <= b.at + corner).length;
      if (wideEdges === 0) continue;
      // Filled faces have stable contrast several pixels away from their
      // perimeter. A table divider alone does not bound another filled face.
      const reach = Math.max(2, Math.min(5, Math.floor(Math.min(box.w, box.h) / 5)));
      /** @type {number[][]} */
      const contrast = [[], [], [], []];
      /** @type {number[]} */
      const interior = [];
      const outside = Math.min(box.w, box.h) < 27 ? reach + 4 : reach;
      for (let k = 1; k < 10; k++) {
        const x = Math.floor(box.x + box.w * k / 10), y = Math.floor(box.y + box.h * k / 10);
        const right = box.x + box.w, bottom = box.y + box.h;
        contrast[0].push(pixels[y * width + box.x + reach] - pixels[y * width + Math.max(0, box.x - outside)]);
        contrast[1].push(pixels[y * width + right - reach] - pixels[y * width + Math.min(width - 1, right + outside - 1)]);
        contrast[2].push(pixels[(box.y + reach) * width + x] - pixels[Math.max(0, box.y - outside) * width + x]);
        contrast[3].push(pixels[(bottom - reach) * width + x] - pixels[Math.min(height - 1, bottom + outside - 1) * width + x]);
        for (const t of [0.25, 0.5, 0.75]) interior.push(pixels[y * width + Math.floor(box.x + box.w * t)]);
      }
      const values = contrast.map(row => row.sort((a, b) => a - b)[4]);
      const sign = Math.sign(values.sort((a, b) => Math.abs(b) - Math.abs(a))[0]);
      const supported = values.filter(value => value * sign >= 3).length;
      interior.sort((a, b) => a - b);
      // Text can cover part of a button or card without breaking its face.
      const variation = Math.min(...interior.slice(0, 10).map((value, i) => interior[i + 17] - value));
      if (supported < (outside > reach ? 4 : 3) || variation > 28) continue;
      const offset = (Math.max(0, start - first.at) + Math.max(0, last.at - end) +
        Math.max(0, first.start - a.at) + Math.max(0, b.at - first.end)) / 4;
      const score = Math.log1p(box.w * box.h) + supported * 0.5 + Math.min(2, (a.strength + b.strength + first.strength + last.strength) / 32) -
        variation / 20 - (2 - wideEdges) * 0.7;
      add('rect', box, offset, score);
    }
  }
  rectangles(vertical, horizontal, false);
  rectangles(horizontal, vertical, true);

  /** @param {Edge[]} edges @param {boolean} transpose */
  function lines(edges, transpose) {
    for (let i = 0; i < edges.length; i++) for (let j = i + 1; j < edges.length; j++) {
      const a = edges[i], b = edges[j], thickness = b.at - a.at;
      if (thickness > 5) break;
      if (!thickness || a.sign === b.sign) continue;
      const start = Math.min(a.start, b.start), end = Math.max(a.end, b.end), length = end - start;
      if (length < Math.max(minSize, 36, thickness * 8) || Math.min(a.end, b.end) - Math.max(a.start, b.start) < length * 0.8) continue;
      if (length < 100) {
        const stride = transpose ? 1 : width, step = transpose ? width : 1;
        const center = Math.floor((a.at + b.at - 1) / 2) * stride;
        let continuous = 0;
        for (let k = start + 2; k < end - 2; k++) {
          const inner = pixels[center + k * step];
          const outerA = pixels[(a.at - 2) * stride + k * step], outerB = pixels[(b.at + 1) * stride + k * step];
          if ((inner - outerA) * a.sign >= 3 && (inner - outerB) * a.sign >= 3) continuous++;
        }
        if (continuous < (length - 4) * 0.85) continue;
      }
      const box = transpose ? { x: a.at, y: start, w: thickness, h: length } : { x: start, y: a.at, w: length, h: thickness };
      add(transpose ? 'vline' : 'hline', box, 0, Math.log1p(length * 16) + Math.min(2, (a.strength + b.strength) / 16));
    }
  }
  lines(horizontal, false);
  lines(vertical, true);

  /** @type {Shape[]} */
  const selected = [];
  for (const { score, ...box } of candidates.sort((a, b) => b.score - a.score)) {
    if (selected.some(other => other.kind === box.kind && Math.abs(other.x - box.x) <= 4 && Math.abs(other.y - box.y) <= 4 &&
      Math.abs(other.x + other.w - box.x - box.w) <= 6 && Math.abs(other.y + other.h - box.y - box.h) <= 6)) continue;
    selected.push(box);
  }
  return selected;
}
