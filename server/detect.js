import sharp from 'sharp';

/** @typedef {import('../core/scene.js').Box} Box */
/** @param {string} path @param {number} count @param {string} [background] @param {number} [aspect] */
export async function detectSampleFrames(path, count, background, aspect) {
  const image = sharp(path, { limitInputPixels: 32_000_000 });
  const { format, hasAlpha } = await image.metadata();
  if (!format || !['png', 'jpeg', 'webp'].includes(format)) throw new Error('PNG, JPG 또는 WebP 이미지를 지정하세요.');
  const { data, info: { width, height } } = await image.rotate().ensureAlpha()
    .toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const corners = [0, width - 1, (height - 1) * width, width * height - 1];
  const transparent = !background && hasAlpha && corners.filter(i => data[i * 4 + 3] < 32).length >= 3;
  /** @param {number} i @param {number} c @param {number} background */
  function channel(i, c, background) {
    const alpha = data[i * 4 + 3] / 255;
    return data[i * 4 + c] * alpha + background * (1 - alpha);
  }
  const rgb = background ? [1, 3, 5].map(i => parseInt(background.slice(i, i + 2), 16)) :
    [0, 1, 2].map(c => {
      const samples = corners.map(i => channel(i, c, 255)).sort((a, b) => a - b);
      return (samples[1] + samples[2]) / 2;
    });
  const mask = Uint8Array.from({ length: width * height }, (_, i) =>
    Number(transparent ? data[i * 4 + 3] >= 128 :
      (channel(i, 0, rgb[0]) - rgb[0]) ** 2 + (channel(i, 1, rgb[1]) - rgb[1]) ** 2 + (channel(i, 2, rgb[2]) - rgb[2]) ** 2 > 12 ** 2));
  const queue = new Uint32Array(mask.length);
  /** @type {Array<Box & {score:number}>} */
  const candidates = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    let head = 0, tail = 0, x0 = width, y0 = height, x1 = 0, y1 = 0;
    /** @param {number} at */
    function enqueue(at) {
      if (mask[at]) { mask[at] = 0; queue[tail++] = at; }
    }
    enqueue(i);
    while (head < tail) {
      const at = queue[head++];
      const x = at % width, y = Math.floor(at / width);
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      if (x > 0) enqueue(at - 1);
      if (x + 1 < width) enqueue(at + 1);
      if (y > 0) enqueue(at - width);
      if (y + 1 < height) enqueue(at + width);
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    if (w >= 8 && h >= 8 && tail >= Math.max(32, w * h / 10)) candidates.push({ x: x0, y: y0, w, h, score: tail });
  }
  /** @type {Box[]} */
  const chosen = [];
  for (const { score, ...box } of candidates.sort((a, b) => b.score - a.score)) {
    if (chosen.some(area => Math.min(area.x + area.w, box.x + box.w) > Math.max(area.x, box.x) &&
      Math.min(area.y + area.h, box.y + box.h) > Math.max(area.y, box.y))) continue;
    chosen.push(box);
    if (chosen.length === count) break;
  }
  if (chosen.length !== count) throw new Error('시안에서 큰 사각 영역 ' + count + '개 중 ' + chosen.length + '개를 찾았습니다.');
  chosen.sort((a, b) => a.x - b.x || a.y - b.y);
  if (!aspect) return { regions: chosen };
  const commonW = Math.min(...chosen.map(box => box.w)), commonH = Math.min(...chosen.map(box => box.h));
  const h = Math.min(commonH, Math.max(1, Math.round(commonW / aspect)));
  const w = Math.min(commonW, Math.max(1, Math.round(h * aspect)));
  return { regions: chosen.map(box => {
    if (Math.abs(w / h / aspect - 1) > 0.01) throw new Error('영역을 지정 비율의 정수 픽셀 상자로 자를 수 없습니다.');
    const left = Math.floor((box.w - w) / 2), top = Math.floor((box.h - h) / 2);
    const trimmed = { left, top, right: box.w - w - left, bottom: box.h - h - top };
    const heavy = Math.max(trimmed.left, trimmed.right) > box.w * 0.06 ||
      Math.max(trimmed.top, trimmed.bottom) > box.h * 0.06;
    return { x: box.x + left, y: box.y + top, w, h, trimmed,
      ...(heavy ? { warning: 'heavy_crop', original: box } : {}) };
  }) };
}
