import { z } from 'zod';
import { sampleAspectError, sampleAspectTolerance } from './images.js';

export const mingLayer = z.object({
  name: z.string().describe('오류와 경고에 표시할 레이어 이름.'),
  box: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).strict()
    .describe('프레임 기준 CSS px 상자 { x, y, w, h }.'),
  description: z.string().describe('보이는 내용. 화면 문구는 큰따옴표 안에 적습니다.'),
  relation: z.string().optional().describe('레이어 관계. 생략하면 상자 위치로 한 문장을 만듭니다.'),
  colors: z.array(z.string()).describe('#RGB, #RRGGBB 또는 키트 색 변수($accent 등).')
}).strict();

export const mingPromptFields = {
  layers: z.record(z.string(), z.array(mingLayer)).optional()
    .describe('ming 전용. 프레임 이름 또는 0부터 시작하는 frames 순서 번호를 키로, 뒤에서 앞으로 적은 레이어 배열을 값으로 지정합니다. 프레임마다 필요합니다.'),
  quality: z.enum(['standard', 'high']).optional().meta({
    default: 'standard', description: 'ming 이미지 목표 넓이. standard는 1.6MP, high는 4.0MP입니다.'
  }),
  screen: z.string().max(20000).optional()
    .describe('ming 화면 종류를 직접 지정합니다. 생략하면 프레임 너비 480px 이하에서 one mobile app screen, 그 외에는 a desktop web page입니다.')
};

/** @typedef {z.infer<typeof mingLayer>} Layer */
/** @typedef {z.infer<z.ZodObject<typeof mingPromptFields>>} MingInput */
/** @typedef {{name:string,w:number,h:number}} Frame */
/** @typedef {{code:'duplicate_text'|'no_background'|'long_text',frame:string,layers:string[],text?:string}} Warning */

/**
 * 시안의 크기를 고른다. 두 변이 16의 배수이고 넓이가 목표의 ±15% 안인 크기 가운데 프레임과 비율이 가장 가까운 것.
 * 비율이 어긋나면 등록한 시안이 프레임에 몇 px씩 밀려 보이므로 넓이보다 비율을 먼저 본다.
 * @param {Frame} frame @param {number} target
 */
function imageDimensions(frame, target) {
  const step = 16;
  const aspect = frame.w / frame.h;
  const low = target * 0.85, high = target * 1.15;
  /** @type {{width:number,height:number,error:number,difference:number}|null} */
  let best = null;
  for (let width = step; width * step <= high; width += step) {
    const exact = width / aspect;
    for (const height of new Set([Math.floor(exact / step) * step, Math.ceil(exact / step) * step])) {
      const area = width * height;
      if (height < step || area < low || area > high) continue;
      const error = sampleAspectError(width, height, frame);
      if (error > sampleAspectTolerance) continue;
      const difference = Math.abs(area - target);
      if (!best || error < best.error - 1e-9 || (Math.abs(error - best.error) <= 1e-9 && difference < best.difference)) {
        best = { width, height, error, difference };
      }
    }
  }
  if (best) return { width: best.width, height: best.height };
  return closestAreaDimensions(frame, target);
}

/** 위 범위에 맞는 크기가 없을 때(비율이 극단적인 프레임) 넓이가 목표에 가장 가까운 크기를 고른다.
 * @param {Frame} frame @param {number} target */
function closestAreaDimensions(frame, target) {
  const step = 16;
  const aspect = frame.w / frame.h;
  const portrait = aspect < 1;
  const lower = 1 - sampleAspectTolerance, upper = 1 + sampleAspectTolerance;
  const minRatio = portrait ? 1 / (aspect * upper) : aspect * lower;
  const maxRatio = portrait ? 1 / (aspect * lower) : aspect * upper;
  // Sharp's default input pixel limit also applies when set_sample decodes the PNG.
  const pixelLimit = 16383 ** 2;
  let limit = pixelLimit, bestError = Infinity, bestDifference = Infinity;
  let width = 0, height = 0;
  for (let short = step; short * Math.max(step, Math.floor(short * minRatio / step) * step) <= limit; short += step) {
    const minimum = Math.max(step, Math.floor(short * minRatio / step) * step);
    const maximum = Math.min(Math.ceil(short * maxRatio / step) * step, Math.floor(limit / short / step) * step);
    const nearest = target / short / step;
    // Include the two outside grid points in the bounds, then use set_sample's exact ratio check.
    const clamp = (/** @type {number} */ value) => Math.min(maximum, Math.max(minimum, value));
    const candidates = new Set([minimum, minimum + step, maximum - step, maximum,
      clamp(Math.floor(nearest) * step), clamp(Math.ceil(nearest) * step)]);
    for (const long of candidates) {
      if (long < minimum || long > maximum) continue;
      const [w, h] = portrait ? [short, long] : [long, short];
      const error = sampleAspectError(w, h, frame);
      if (error > sampleAspectTolerance) continue;
      const difference = Math.abs(w * h - target);
      if (difference < bestDifference || (difference === bestDifference && error < bestError)) {
        width = w; height = h; bestDifference = difference; bestError = error;
        limit = Math.min(pixelLimit, target + bestDifference);
      }
    }
  }
  if (!width) throw new Error('프레임 ' + JSON.stringify(frame.name) + '의 비율에 맞는 Ming 이미지 크기를 찾을 수 없습니다.');
  return { width, height };
}

/** @param {number} a @param {number} b */
function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}

/** @param {string} value @param {Record<string,string>} palette @param {string} label */
function layerColor(value, palette, label) {
  const key = value.slice(1);
  const color = value.startsWith('$') && Object.hasOwn(palette, key) ? palette[key] : value;
  if (color.length === 7 && /^#[0-9a-f]{6}$/i.test(color)) return color.toUpperCase();
  if (color.length === 4 && /^#[0-9a-f]{3}$/i.test(color)) {
    return ('#' + Array.from(color.slice(1), digit => digit + digit).join('')).toUpperCase();
  }
  throw new Error(label + '의 색 ' + JSON.stringify(value) + '을 #RRGGBB로 바꿀 수 없습니다.');
}

/** @param {string} text */
function quotedText(text) {
  return Array.from(text.matchAll(/"([^"]*)"|“([^”]*)”/g), match => match[1] ?? match[2]);
}

/** @param {Layer[]} layers @param {Frame} frame @param {Record<string,string>} palette @param {Warning[]} warnings */
function composeLayers(layers, frame, palette, warnings) {
  /** @type {Map<string, string[]>} */
  const textLayers = new Map();
  const result = layers.map(({ name, description, box: { x, y, w, h }, relation, colors }, index) => {
    const label = '프레임 ' + JSON.stringify(frame.name) + '의 ' + (index + 1) + '번째 레이어 ' + JSON.stringify(name);
    const right = x + w, bottom = y + h;
    if (w <= 0 || h <= 0) throw new Error(label + '의 상자 너비와 높이는 0보다 커야 합니다.');
    if (x < -1 || y < -1 || right > frame.w + 1 || bottom > frame.h + 1) {
      throw new Error(label + '의 상자가 프레임 밖으로 1px 넘게 나갑니다.');
    }
    if (!description.trim()) throw new Error(label + '의 description이 비어 있습니다.');
    if (relation !== undefined && quotedText(relation).length) {
      throw new Error(label + '의 relation에 큰따옴표로 감싼 문구가 있습니다. 문구는 description에만 적습니다.');
    }
    const colorSpecs = colors.map(value => layerColor(value, palette, label));
    const coversCanvas = x <= 0 && y <= 0 && right >= frame.w && bottom >= frame.h;
    if (index === 0 && !coversCanvas) warnings.push({ code: 'no_background', frame: frame.name, layers: [name] });
    for (const text of new Set(quotedText(description))) {
      const names = textLayers.get(text) ?? [];
      names.push(name);
      textLayers.set(text, names);
      if (Array.from(text).length > 80) warnings.push({ code: 'long_text', frame: frame.name, layers: [name], text });
    }
    const clip = (/** @type {number} */ value, /** @type {number} */ size) => Math.max(0, Math.min(size, value));
    const x0 = clip(x, frame.w), x1 = clip(right, frame.w);
    const y0 = clip(y, frame.h), y1 = clip(bottom, frame.h);
    const cx = (x0 + x1) / (2 * frame.w), cy = (y0 + y1) / (2 * frame.h);
    const coordinates = Object.entries({ cx, cy, w: (x1 - x0) / frame.w, h: (y1 - y0) / frame.h })
      .map(([key, value]) => key + ': ' + value.toFixed(3)).join(', ');
    const horizontal = cx < 1 / 3 ? 'left' : cx > 2 / 3 ? 'right' : 'center';
    const vertical = cy < 1 / 3 ? 'upper ' : cy > 2 / 3 ? 'lower ' : '';
    return { description, coordinates, hierarchy_and_relation: relation ?? (coversCanvas ? 'Fills the entire canvas.' :
      'Sits in the ' + vertical + horizontal + ' of the canvas.'), color_specs: colorSpecs };
  });
  for (const [text, names] of textLayers) {
    if (names.length > 1) warnings.push({ code: 'duplicate_text', frame: frame.name, layers: names, text });
  }
  return result;
}

/** @param {Frame[]} frames @param {MingInput} input @param {string} template
 * @param {Record<string,string>} values @param {Record<string,string>} palette */
export function composeMingPrompt(frames, input, template, values, palette) {
  const sections = template.match(/^## image_style\s*\n([\s\S]*?)^## ambient_lighting\s*\n([\s\S]*)$/m);
  if (!sections) throw new Error('ming 틀에 image_style과 ambient_lighting 구획이 필요합니다.');
  /** @type {Warning[]} */
  const warnings = [];
  const target = input.quality === 'high' ? 4_000_000 : 1_600_000;
  const prompts = frames.map((frame, index) => {
    const provided = input.layers ?? {};
    const layers = Object.hasOwn(provided, frame.name) ? provided[frame.name] : provided[index];
    if (!layers?.length) {
      const example = JSON.stringify({ layers: { [frame.name]: [{ name: '배경', box: { x: 0, y: 0, w: frame.w, h: frame.h },
        description: 'Solid page background.', colors: ['$page'] }] } });
      throw new Error('프레임 ' + JSON.stringify(frame.name) + '의 layers를 지정하세요. 예: ' + example);
    }
    const composed = composeLayers(layers, frame, palette, warnings);
    const { width, height } = imageDimensions(frame, target);
    const divisor = gcd(width, height);
    const fields = { ...values, screen: input.screen ?? (frame.w <= 480 ? 'one mobile app screen' : 'a desktop web page') };
    const fill = (/** @type {string} */ section) => section.replace(/\{\{(\w+)\}\}/g, (_, key) =>
      Object.hasOwn(fields, key) ? fields[/** @type {keyof typeof fields} */ (key)] : '').replace(/\s+/g, ' ').trim();
    const prompt = JSON.stringify({ canvas_settings: {
      aspect_ratio: `${width / divisor}:${height / divisor}, ${width} × ${height} px`,
      ambient_lighting: fill(sections[2]), image_style: fill(sections[1])
    }, layers: composed });
    return { frame: frame.name, width, height, prompt, layers: composed.length };
  });
  return { template: 'ming', prompts, settings: { steps: 12, cfg: 1 }, warnings };
}
