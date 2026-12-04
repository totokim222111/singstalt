import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import sharp from 'sharp';

/** @typedef {import('../core/scene.js').Box} Box */
export const frame = { x: 0, y: 0, w: 1536, h: 1024 };
/** @type {Array<Box & {fill:string}>} */
export const rectangles = [
  { x: 24, y: 20, w: 72, h: 68, fill: '#d26327' },
  { x: 272, y: 156, w: 96, h: 80, fill: '#317ad5' },
  { x: 528, y: 156, w: 88, h: 92, fill: '#57a37f' },
  { x: 824, y: 352, w: 148, h: 88, fill: '#4c2782' },
  { x: 288, y: 612, w: 212, h: 156, fill: '#cf4366' },
  { x: 1136, y: 832, w: 240, h: 136, fill: '#c98a3d' }
];

/** @param {string} filename */
export async function syntheticSample(filename) {
  const parts = await Promise.all(rectangles.map(async ({ x, y, w, h, fill }) => ({
    input: await sharp({ create: { width: w * 2, height: h * 2, channels: 3, background: fill } }).png().toBuffer(),
    left: x * 2, top: y * 2
  })));
  await sharp({ create: { width: 3072, height: 2048, channels: 3, background: '#ffffff' } })
    .composite(parts).png().toFile(filename);
}

/** @param {string} origin */
export async function connect(origin) {
  const client = new Client({ name: 'singstalt-e2e', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(origin + '/mcp')));
  return client;
}

/** @param {Client} client @param {string} name @param {Record<string,unknown>} [args] */
export async function call(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  return /** @type {import('@modelcontextprotocol/sdk/types.js').CallToolResult} */ (result);
}

/** @template [T=Record<string,unknown>] @param {Client} client @param {string} name @param {Record<string,unknown>} [args] @returns {Promise<T>} */
export async function callJson(client, name, args) {
  const result = await call(client, name, args);
  if (result.isError) throw new Error(JSON.stringify(result.structuredContent ?? result.content));
  return /** @type {T} */ (result.structuredContent);
}

/** @param {number} count @param {number} [start] */
export function makeRects(count, start = 0) {
  return Array.from({ length: count }, (_, i) => ({
    op: 'create',
    node: { type: 'rect', name: '사각형 ' + (i + start + 1), parent: 'root',
      x: 36 + ((i + start) % 20) * 44, y: 40 + Math.floor((i + start) / 20) * 44,
      w: 28, h: 24, fill: i % 2 ? '#16618b' : '#d36641' }
  }));
}

/** @param {Client} client @param {string} name @param {number} count @param {number} groups */
export async function makeTimelineDocument(client, name, count, groups) {
  const { document: { id } } = /** @type {{document:{id:string}}} */ (await callJson(client, 'create_document', {
    name, width: 1536, height: 1024
  }));
  for (let group = 0; group < groups; group++) {
    const start = Math.floor(count * group / groups);
    const end = Math.floor(count * (group + 1) / groups);
    await callJson(client, 'apply_ops', { document: id, ops: makeRects(end - start, start), label: '묶음 ' + (group + 1) });
  }
  await callJson(client, 'set_status', { document: id, state: 'done' });
  return id;
}

/** @param {Buffer} left @param {Buffer} right */
export async function exactMismatch(left, right) {
  const [a, b] = await Promise.all([left, right].map(image =>
    sharp(image).flatten({ background: '#ffffff' }).toColourspace('srgb').removeAlpha().raw().toBuffer()));
  if (a.length !== b.length) throw new Error('이미지 크기가 일치하지 않습니다.');
  let count = 0;
  for (let i = 0; i < a.length; i += 3) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) count++;
  }
  return count / (a.length / 3);
}

/**
 * 저장해 둔 기준 그림과 견줄 때 쓴다. 채널 차이가 `smoothingTolerance`를 넘는 픽셀의 비율과 가장 큰 차이를 돌려준다.
 *
 * 같은 코드, 같은 크롬이라도 Windows의 글자 다듬기 값(모니터마다 따로 저장되는 ClearType 대비와 세기)에 따라
 * 글자 가장자리의 농도가 조금 달라진다. 주 화면이 바뀌면(원격 접속 등) 값이 바뀌어, 한 픽셀도 다르지 않기를
 * 요구하는 비교는 코드가 그대로여도 통과와 실패를 오간다. 그 차이는 글자 가장자리에만 있었고, 2026-12-04에 잰
 * 가장 큰 값이 채널당 31이었다. 글자가 1px 옮겨지거나 색·배치가 바뀌면 차이가 훨씬 커서 그대로 걸린다.
 * @param {Buffer} left @param {Buffer} right
 */
export async function smoothingMismatch(left, right) {
  const [a, b] = await Promise.all([left, right].map(image =>
    sharp(image).flatten({ background: '#ffffff' }).toColourspace('srgb').removeAlpha().raw().toBuffer()));
  if (a.length !== b.length) throw new Error('이미지 크기가 일치하지 않습니다.');
  let beyond = 0, max = 0;
  for (let i = 0; i < a.length; i += 3) {
    const delta = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
    if (delta > max) max = delta;
    if (delta > smoothingTolerance) beyond++;
  }
  return { beyond: beyond / (a.length / 3), max };
}
export const smoothingTolerance = 48;

export const liveViewport = { width: 1440, height: 900 };

/** @param {import('playwright-core').Page} page */
export async function captureLiveBoards(page) {
  await page.waitForFunction(() => {
    const boards = [...document.querySelectorAll('.sg-canvas')];
    return boards.length === 3 && boards.every(node => {
      const box = node.getBoundingClientRect();
      return box.x >= 0 && box.right <= innerWidth && box.y >= 0 && box.bottom <= innerHeight;
    });
  });
  const board = page.locator('.sg-canvas .sg-scene');
  if (await board.count() !== 3) throw new Error('Expected three legacy live artboards');
  const shots = [];
  for (const element of await board.all()) shots.push(await element.screenshot());
  return shots;
}
