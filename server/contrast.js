import sharp from 'sharp';
import { overlaps } from '../core/scene.js';

/** @typedef {import('../core/scene.js').Scene} Scene */
/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {import('../core/scene.js').Geometry} Geometry */
/** @typedef {import('./layout-check.js').Finding} Finding */
/** @typedef {Awaited<ReturnType<typeof import('./browser.js').startBrowser>>} Browser */

const linear = Array.from({ length: 256 }, (_, n) => {
  const value = n / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
});

/** @param {number[]} rgb */
function luminance([r, g, b]) {
  return 0.2126 * linear[r] + 0.7152 * linear[g] + 0.0722 * linear[b];
}

/** @param {number[]} foreground @param {number} opacity @param {number[]} background */
function contrast(foreground, opacity, background) {
  const a = luminance(background), b = luminance(opacity === 1 ? foreground :
    foreground.map((channel, i) => Math.round(channel * opacity + background[i] * (1 - opacity))));
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** @param {number[]} rgb */
const hex = rgb => '#' + rgb.map(n => Math.round(n).toString(16).padStart(2, '0')).join('').toUpperCase();

/** @param {Map<number,number>} histogram @param {number[]} foreground @param {number} opacity */
function hardestTenth(histogram, foreground, opacity) {
  const ranked = [...histogram].map(([key, count]) => {
    const rgb = [key >>> 16, key >>> 8 & 255, key & 255];
    return { rgb, count, ratio: contrast(foreground, opacity, rgb) };
  }).sort((a, b) => a.ratio - b.ratio);
  const sampleSize = Math.max(1, Math.ceil(ranked.reduce((sum, item) => sum + item.count, 0) / 10));
  let remaining = sampleSize, ratio = 0;
  const channels = [0, 0, 0];
  for (const { rgb, count, ratio: sampleRatio } of ranked) {
    const used = Math.min(remaining, count);
    ratio += used * sampleRatio;
    for (const [i, channel] of rgb.entries()) channels[i] += used * channel;
    remaining -= used;
    if (!remaining) break;
  }
  return { ratio: ratio / sampleSize, background: hex(channels.map(n => n / sampleSize)) };
}

/** @param {Buffer} png */
const pixels = png => sharp(png).flatten({ background: '#fff' }).toColourspace('srgb').raw().toBuffer();

/** @param {Browser} browser @param {Scene} scene @param {string} frame @param {Record<string,Geometry>} geometry */
export async function inspectContrast(browser, scene, frame, geometry) {
  const ids = Object.keys(geometry).filter(id => {
    const node = scene.nodes[id], { visible, ink } = geometry[id];
    return node.type === 'text' && visible && ink?.w && ink.h && !node.layoutIgnore?.includes('low_contrast');
  });
  if (!ids.length) return [];
  const width = Math.round(geometry[frame].box.w), height = Math.round(geometry[frame].box.h);
  const frameBox = { x: 0, y: 0, w: width, h: height };
  const paints = await browser.textPaint(ids);
  const candidates = paints.flatMap(paint => {
    const ink = /** @type {Box} */ (geometry[paint.id].ink);
    const x = Math.max(0, Math.floor(Math.max(ink.x, ...paint.clips.map(clip => clip.left))));
    const y = Math.max(0, Math.floor(Math.max(ink.y, ...paint.clips.map(clip => clip.top))));
    const right = Math.min(width, Math.ceil(Math.min(ink.x + ink.w, ...paint.clips.map(clip => clip.right))));
    const bottom = Math.min(height, Math.ceil(Math.min(ink.y + ink.h, ...paint.clips.map(clip => clip.bottom))));
    return x < right && y < bottom && paint.rgba[3] && paint.opacity ?
      [{ ...paint, ink: { x, y, w: right - x, h: bottom - y } }] : [];
  });
  if (!candidates.length) return [];
  /** @type {Array<typeof candidates>} */
  const groups = [];
  for (const candidate of candidates) {
    // Removing nonoverlapping glyphs together leaves each sampled backdrop intact.
    const group = groups.find(group => group.every(other => !overlaps(other.ink, candidate.ink)));
    if (group) group.push(candidate);
    else groups.push([candidate]);
  }
  const original = await pixels(await browser.capture(frameBox, 1));
  const tokens = Object.entries(scene.document.tokens.colors).map(([name, color]) =>
    ({ name, rgb: [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16)) }));
  /** @type {Finding[]} */
  const findings = [];
  for (const group of groups) {
    const ids = group.map(paint => paint.id);
    await browser.markInk(ids, 'hide');
    const backdrop = await browser.capture(frameBox, 1).finally(() => browser.markInk(ids, null));
    const bare = await pixels(backdrop);
    /** @type {Array<{ink:Box,finding:Finding}>} */
    const occluded = [];
    for (const { id, ink, rgba, opacity } of group) {
      /** @type {Map<number,number>} */
      const histogram = new Map();
      let visible = false;
      for (let y = ink.y; y < ink.y + ink.h; y++) for (let x = ink.x; x < ink.x + ink.w; x++) {
        const index = (y * width + x) * 3;
        const color = bare[index] << 16 | bare[index + 1] << 8 | bare[index + 2];
        histogram.set(color, (histogram.get(color) ?? 0) + 1);
        visible ||= original[index] !== bare[index] || original[index + 1] !== bare[index + 1] || original[index + 2] !== bare[index + 2];
      }
      const node = scene.nodes[id], size = node.size ?? 16;
      const minimum = size >= 24 || size >= 19 && (node.weight ?? 400) >= 700 ? 3 : 4.5;
      const rgb = rgba.slice(0, 3), alpha = rgba[3] / 255 * opacity;
      const result = hardestTenth(histogram, rgb, alpha);
      if (result.ratio >= minimum) continue;
      const closest = [...tokens].sort((a, b) => {
        const distance = (/** @type {number[]} */ channels) => channels.reduce((sum, n, i) => sum + (n - rgb[i]) ** 2, 0);
        return distance(a.rgb) - distance(b.rgb);
      }).find(token => hardestTenth(histogram, token.rgb, opacity).ratio >= minimum);
      /** @type {Finding} */
      const finding = { rule: 'low_contrast', nodes: [id], measured: { ...result, minimum, foreground: hex(rgb) },
        suggestion: closest ? '$' + closest.name : '기준 명암비를 넘는 문서 색상 변수가 없습니다.', edits: [] };
      if (visible) findings.push(finding);
      else occluded.push({ ink, finding });
    }
    if (occluded.length) {
      // A contrasting probe distinguishes perfectly camouflaged ink from a hidden glyph.
      const ids = occluded.map(({ finding }) => finding.nodes[0]);
      await browser.markInk(ids, 'probe');
      const probe = await pixels(await browser.capture(frameBox, 1).finally(() => browser.markInk(ids, null)));
      for (const { ink, finding } of occluded) {
        for (let y = ink.y; y < ink.y + ink.h; y++) {
          const start = (y * width + ink.x) * 3, end = start + ink.w * 3;
          if (probe.subarray(start, end).equals(bare.subarray(start, end))) continue;
          findings.push(finding);
          break;
        }
      }
    }
  }
  return findings;
}
