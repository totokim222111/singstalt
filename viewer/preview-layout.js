/** @typedef {{id:string,w:number,h:number}} PreviewFrame */

/** @param {PreviewFrame[]} frames @param {number} width @param {number} height */
export function fitPreview(frames, width, height, gap = 8) {
  let used = 0;
  const tiles = [];
  for (const frame of frames) {
    const tileWidth = height * frame.w / frame.h;
    const next = used + (tiles.length ? gap : 0) + tileWidth;
    if (next > width + 0.01) {
      // 첫 프레임이 상자보다 가로로 길면 상자 높이에 맞추고 양옆을 잘라 낸다. 아래에 빈 띠가 남지 않는다.
      if (!tiles.length) tiles.push({ id: frame.id, w: tileWidth, h: height });
      break;
    }
    tiles.push({ id: frame.id, w: tileWidth, h: height });
    used = next;
  }
  return tiles;
}
