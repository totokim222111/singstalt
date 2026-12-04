import { readFileSync, readdirSync } from 'node:fs';
import { z } from 'zod';
import { grid, hex, id } from './schema.js';
import { requireFont } from './fonts.js';
import { assetSets } from './icons.js';
import { composeMingPrompt } from './ming.js';
import { sampleAspectError, sampleAspectTolerance } from './images.js';
import { effectDetails, planEffects, separablePartsPrompt } from './effects.js';

export const presets = { mobile: [390, 844], tablet: [834, 1194], desktop: [1440, 900], 'desktop-wide': [1536, 1024] };
const schema = z.object({
  id, name: z.string().min(1), description: z.string(),
  fonts: z.object({ display: z.string(), body: z.string(), mono: z.string() }).strict(),
  colors: z.object({ page: hex, ink: hex, muted: hex, line: hex, accent: hex, danger: hex }).catchall(hex),
  numbers: z.object({ unit: z.number().positive().max(256), radiusControl: z.number().min(0),
    radiusCard: z.number().min(0), gap: z.number().min(0) }).catchall(z.number()),
  icons: z.object({ set: z.string(), strokeWidth: z.number().min(0) }).strict(),
  grid: z.object({ mobile: grid, desktop: grid }).strict(),
  prompt: z.object({ style: z.string(), avoid: z.array(z.string()) }).strict()
}).strict();

/** @typedef {z.infer<typeof schema>} Kit */
/** @typedef {{name:string,preset?:keyof typeof presets,width?:number,height?:number}} FrameInput */
const folder = new URL('../kits/', import.meta.url);
const promptFolder = new URL('./prompt-templates/', import.meta.url);

function promptIds() {
  return readdirSync(promptFolder, { withFileTypes: true })
    .filter(file => file.isFile() && file.name.endsWith('.md') && id.safeParse(file.name.slice(0, -3)).success)
    .map(file => file.name.slice(0, -3)).sort();
}

/** @param {string} key */
function readPrompt(key) {
  const content = readFileSync(new URL(key + '.md', promptFolder), 'utf8');
  const first = content.split(/\r?\n/, 1)[0];
  const comment = first.match(/^<!--\s*(.*?)\s*-->$/);
  return { description: comment?.[1] ?? first,
    content: comment ? content.slice(first.length).replace(/^\r?\n/, '') : content };
}

/** @param {string} content @param {string} key */
function withEffectSlots(content, key) {
  if (!['default', 'master', 'plain'].includes(key)) return content;
  // The shared server can still be running the previous code while live-reloading these files.
  // Add the slots in memory so its existing prompts never see placeholders it cannot expand.
  const scope = key === 'master' ? '' : '{{effectScope}}';
  content = content.replace(/(\{\{imagery\}\})(\r?\n)/, '$1{{effects}}$2' + scope);
  if (key === 'default') content = content.replace(/^(BUILDABLE\.[^.]+\.) /m, '$1 {{effectScope}}');
  return content;
}

export function listPromptTemplates() {
  return promptIds().map(id => ({ id, description: readPrompt(id).description }));
}

/** @param {URL} [directory] */
export function readKits(directory = folder) {
  /** @type {Map<string,Kit>} */
  const kits = new Map();
  for (const file of readdirSync(directory).filter(file => file.endsWith('.json'))) {
    try {
      const kit = schema.parse(JSON.parse(readFileSync(new URL(file, directory), 'utf8')));
      if (file !== kit.id + '.json') throw new Error('파일 이름과 키트 id가 일치해야 합니다.');
      for (const font of Object.values(kit.fonts)) requireFont(font);
      if (!assetSets.some(set => set.id === kit.icons.set && set.kind === 'icons')) throw new Error('아이콘 세트를 찾을 수 없습니다. ' + kit.icons.set);
      for (const key of [...Object.keys(kit.colors), ...Object.keys(kit.numbers)]) {
        if (!/^[\p{L}\p{N}_-]{1,80}$/u.test(key) || key === '__proto__') throw new Error('잘못된 변수 이름입니다. ' + key);
      }
      kits.set(kit.id, kit);
    } catch (error) {
      const reason = error instanceof z.ZodError ? error.issues.map(issue => issue.path.join('.') + ' ' + issue.message).join(', ') :
        error instanceof Error ? error.message : String(error);
      console.warn('키트 ' + file + ' 건너뜀 — ' + reason);
    }
  }
  return kits;
}

/** @param {Map<string,Kit>} kits @param {string} id */
export function getKit(kits, id) {
  const kit = kits.get(id);
  if (!kit) throw new Error('키트를 찾을 수 없습니다. ' + id + ' · 사용 가능: ' + [...kits.keys()].join(', '));
  return kit;
}

/** @param {FrameInput} frame */
export function frameDimensions(frame) {
  if (frame.width !== undefined && frame.height !== undefined) return [frame.width, frame.height];
  if (frame.width === undefined && frame.height === undefined && frame.preset) return presets[frame.preset];
  throw new Error('프리셋 또는 너비와 높이를 함께 지정하세요.');
}

/** @param {Pick<Kit,'grid'>} kit @param {FrameInput} frame */
export function kitGrid(kit, frame) {
  const [width] = frameDimensions(frame);
  return (frame.preset === 'mobile' || (!frame.preset && width <= 600)) ? kit.grid.mobile : kit.grid.desktop;
}

/** @typedef {{frames:FrameInput[],product:string,copy?:string,imagery?:string,notes?:string,template?:string,concept?:string,fonts?:Partial<Kit['fonts']>,imageSize?:{width:number,height:number}|string,effects?:import('./effects.js').EffectPlacement[]} & import('./ming.js').MingInput} PromptInput */

/** @param {Kit} kit @param {PromptInput} input */
function promptValues(kit, input) {
  return {
    product: input.product, copy: input.copy ?? '', imagery: input.imagery ?? '', notes: input.notes ?? '', concept: input.concept ?? '',
    fonts: Object.entries({ ...kit.fonts, ...input.fonts }).map(([role, family]) => role + ': ' + requireFont(family).promptPhrase).join('\n'),
    colors: Object.entries(kit.colors).map(([name, value]) => name + ': ' + value).join(', '),
    icons: kit.icons.set + ' icons with ' + kit.icons.strokeWidth + ' px stroke weight.',
    grid: Object.entries(kit.grid).map(([name, grid]) => name + ': ' + grid.columns + ' columns, ' + grid.gutter +
      ' CSS px gutters, ' + grid.margin + ' CSS px margins.').join(' '),
    style: kit.prompt.style, avoid: kit.prompt.avoid.join(', ')
  };
}

/** @param {Kit} kit @param {PromptInput} input @param {Parameters<typeof planEffects>[0]} catalog */
export function composeSamplePrompt(kit, input, catalog) {
  const frames = input.frames.map(frame => {
    const [w, h] = frameDimensions(frame);
    return { name: frame.name, w, h };
  });
  const planned = input.effects?.length ? planEffects(catalog, input.effects, frames) : undefined;
  if (input.template === 'ming') {
    const result = composeMingPrompt(frames, input, readPrompt('ming').content, promptValues(kit, input), kit.colors);
    if (!planned) return result;
    const details = effectDetails(planned, result.prompts.map(({ frame, width: w, height: h }) => ({ frame, w, h })));
    return { ...result, ...details, warnings: [...result.warnings, ...details.warnings, {
      code: 'effects_in_layers',
      message: '연출 조건을 layers의 description에 직접 적으세요.\n' + planned.plan.map(({ mockup }) => '- ' + mockup).join('\n')
    }] };
  }
  if (input.copy === undefined) throw new Error('copy를 지정하세요.');
  const portrait = frames.length === 1 && frames[0].h > frames[0].w;
  const size = typeof input.imageSize === 'string' ? input.imageSize.split(/[x×]/).map(Number) :
    input.imageSize ? [input.imageSize.width, input.imageSize.height] : portrait ? [2048, 3072] : [3072, 2048];
  const [width, height] = size;
  if (size.length !== 2 || !size.every(value => Number.isInteger(value) && value >= 64 && value <= 16384)) {
    throw new Error('이미지 너비와 높이는 64~16384 사이의 픽셀 수여야 합니다.');
  }
  const fullBleed = frames.length === 1 && sampleAspectError(width, height, frames[0]) <= sampleAspectTolerance;
  const gap = Math.max(1, Math.floor(Math.min(height / 32, width / (8 * (frames.length + 1)))));
  const totalWidth = frames.reduce((sum, frame) => sum + frame.w, 0);
  const scale = Math.min((width - (frames.length + 1) * gap) / totalWidth,
    (height - 2 * gap) / Math.max(...frames.map(frame => frame.h)));
  let offset = (width - (totalWidth * scale + (frames.length - 1) * gap)) / 2;
  const regions = frames.map(frame => {
    if (fullBleed) return { frame: frame.name, x: 0, y: 0, w: width, h: height };
    const w = Math.round(frame.w * scale), h = Math.round(frame.h * scale);
    if (!w || !h) throw new Error('프레임을 담기에 이미지가 너무 작습니다.');
    const region = { frame: frame.name, x: Math.round(offset), y: Math.round((height - h) / 2), w, h };
    offset += frame.w * scale + gap;
    return region;
  });
  const frameLines = frames.map(({ name, w, h }, i) => {
    const region = regions[i];
    return 'Place "' + name + '" (' + w + ' × ' + h + ' CSS px) at image pixel (' + region.x + ', ' + region.y +
      ') with width ' + region.w + ' and height ' + region.h + '.';
  });
  const values = {
    ...promptValues(kit, input),
    effects: planned ? separablePartsPrompt(planned.plan) : '',
    effectScope: planned ? 'For everything outside the listed separable parts, the following rules apply. ' : '',
    frames: (fullBleed ? 'Show one screen filling the entire image edge to edge. ' :
      'Show ' + frames.length + (frames.length === 1 ? ' screen' : ' screens') +
      ' in one image with clear outer margins and gaps. Use a solid-color background outside the screens. ') + frameLines.join(' ')
  };
  const key = input.template ?? 'default';
  const ids = promptIds();
  if (!ids.includes(key)) throw new Error('프롬프트 틀을 찾을 수 없습니다. ' + key + ' · 사용 가능: ' + ids.join(', '));
  const content = readPrompt(key).content;
  const prompt = (planned ? withEffectSlots(content, key) : content).replace(/\{\{(\w+)\}\}/g, (placeholder, key) =>
    Object.hasOwn(values, key) ? values[/** @type {keyof typeof values} */ (key)] : placeholder);
  return { prompt, size: width + 'x' + height, regions, ...(planned ? effectDetails(planned, regions) : {}) };
}
