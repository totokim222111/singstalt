import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { id } from './schema.js';

const label = z.string().min(1);
const kind = z.enum(['layer', 'motion']);
const driver = z.enum(['none', 'time', 'view', 'scroll', 'pointer', 'hover', 'drag']);
const partSize = z.enum(['square', 'same', 'fit', 'bleed']);
const partFields = { role: id, name: label,
  check: z.array(z.enum(['alpha', 'margin', 'circle', 'centered', 'no-shadow', 'halo', 'seamless', 'turn-visible'])) };
const part = z.discriminatedUnion('get', [
  z.object({ ...partFields, get: z.literal('text'), prompt: z.literal(''), size: partSize.optional() }).strict(),
  z.object({ ...partFields, get: z.enum(['crop', 'circle', 'cutout', 'plate', 'image']), prompt: label, size: partSize }).strict()
]);
const seconds = z.number().positive();
const boost = z.number().nonnegative();
const offset = { x: z.number().optional(), y: z.number().optional() };
const motion = z.discriminatedUnion('type', [
  z.object({ type: z.literal('spin'), turn: seconds, boost, reverse: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('pump'), ...offset, beat: seconds, boost }).strict(),
  z.object({ type: z.literal('marquee'), speed: seconds, boost, reverse: z.boolean().optional() }).strict(),
  z.object({ type: z.literal('parallax'), ...offset }).strict(),
  z.object({ type: z.literal('scrub'), ...offset, rotate: z.number().optional(), scale: seconds.optional() }).strict(),
  z.object({ type: z.literal('reveal'), from: z.enum(['bottom', 'top', 'left', 'right', 'center', 'fade']), duration: seconds }).strict(),
  z.object({ type: z.literal('pointer'), ...offset }).strict(),
  z.object({ type: z.literal('swap'), duration: seconds }).strict(),
  z.object({ type: z.literal('compare'), value: z.number().min(0).max(100) }).strict()
]);
const fields = { id, name: label, summary: label, fits: label, avoid: label,
  mockup: label.includes('{target}'), parts: z.array(part), build: label, still: label };
const effect = z.discriminatedUnion('kind', [
  z.object({ ...fields, kind: z.literal('layer'), driver: z.literal('none'), boost: z.literal(false), motion: z.null() }).strict(),
  z.object({ ...fields, kind: z.literal('motion'), driver: driver.exclude(['none']), boost: z.boolean(), motion }).strict()
]);
const library = z.object({ checked: z.iso.date(), effects: z.array(effect) }).strict();
const defaultFile = new URL('../library/effects.json', import.meta.url);

export const effectFilters = { kind: kind.optional(), driver: driver.optional(), query: z.string().optional() };
export const effectPlacement = z.object({
  id: id.describe('get_effect에서 읽은 연출 ID.'),
  target: z.string().trim().min(1).max(300).describe('연출을 적용할 대상을 영어로 적습니다.'),
  note: z.string().max(600).optional().describe('시안과 조각에 추가할 구체적인 조건.'),
  frame: z.string().trim().min(1).max(160).optional().describe('프레임 이름. 생략하면 첫 프레임입니다.')
}).strict();
export const effectsPromptFields = {
  effects: z.array(effectPlacement).max(4).optional().describe('시안에서 따로 떼어 낼 연출과 대상. 최대 4개입니다. ming에서는 조건을 layers의 description에 직접 적으세요.')
};

/** @typedef {z.infer<typeof effect>} Effect */
/** @typedef {z.infer<typeof effectPlacement>} EffectPlacement */
/** @typedef {{name:string,w:number,h:number}} Frame */
/** @typedef {{code:string,message:string}} EffectWarning */

/** @param {string | URL} [file] */
export function readEffects(file = defaultFile) {
  const { effects } = library.parse(JSON.parse(readFileSync(file, 'utf8')));
  const entries = new Map(effects.map(item => [item.id, item]));
  if (entries.size !== effects.length) throw new Error('연출 목록에 같은 ID가 두 번 있습니다.');
  return entries;
}

/** @param {Map<string,Effect>} effects @param {z.infer<z.ZodObject<typeof effectFilters>>} filters */
export function listEffects(effects, { kind, driver, query }) {
  const needle = query?.toLowerCase();
  return [...effects.values()].filter(item =>
    (!kind || item.kind === kind) && (!driver || item.driver === driver) &&
    (!needle || [item.id, item.name, item.summary, item.fits].some(value => value.toLowerCase().includes(needle))))
    .map(({ id, name, kind, driver, boost, summary, fits }) => ({ id, name, kind, driver, boost, summary, fits }));
}

/** @param {Map<string,Effect>} effects @param {string} id */
export function getEffect(effects, id) {
  const item = effects.get(id);
  if (!item) throw new Error('연출을 찾을 수 없습니다. ' + id + ' · 사용 가능: ' + [...effects.keys()].join(', '));
  return item;
}

/** @param {Map<string,Effect>} catalog @param {EffectPlacement[]} placements @param {Frame[]} frames */
export function planEffects(catalog, placements, frames) {
  const seen = new Set();
  /** @type {EffectWarning[]} */
  const warnings = [];
  if (placements.length >= 3) {
    warnings.push({ code: 'too_many_effects', message: '한 화면에 대표 하나, 보조 하나까지 넣으세요.' });
  }
  const plan = placements.map(({ id, target, note, frame }) => {
    const effect = getEffect(catalog, id);
    const selected = frame === undefined ? frames[0] : frames.find(item => item.name === frame);
    if (!selected) throw new Error('연출 프레임을 찾을 수 없습니다. ' + frame + ' · 사용 가능: ' + frames.map(item => item.name).join(', '));
    const location = selected.name + ' · ' + effect.name + ': ';
    if (seen.has(id)) warnings.push({ code: 'duplicate_effect', message: location + '같은 연출을 한 번만 쓰세요.' });
    seen.add(id);
    if ((effect.driver === 'pointer' || effect.driver === 'hover') && selected.w <= 480) {
      warnings.push({ code: 'pointer_on_touch', message: location + '터치 화면에서도 멈춘 상태만으로 내용이 통해야 합니다.' });
    }
    if ((effect.driver === 'scroll' || effect.driver === 'view' || effect.boost) && selected.h < selected.w * 1.2) {
      warnings.push({ code: 'no_scroll_room', message: location + '스크롤할 수 있도록 프레임을 더 길게 만드세요.' });
    }
    const mockup = effect.mockup.replaceAll('{target}', () => target) + (note ? ' Details: ' + note : '');
    return { effect, target, note, frame: selected, mockup: frames.length > 1 ? 'On ' + JSON.stringify(selected.name) + ': ' + mockup : mockup };
  });
  return { plan, warnings };
}

/** @param {Pick<Frame,'w'|'h'>} region */
function framePartSize({ w, h }) {
  const scale = 2048 / Math.max(w, h);
  const round = (/** @type {number} */ dimension) => Math.max(16, Math.round(dimension * scale / 16) * 16);
  return { width: round(w), height: round(h) };
}

/** @param {ReturnType<typeof planEffects>} planned @param {Array<{frame:string,w:number,h:number}>} regions */
export function effectDetails({ plan, warnings }, regions) {
  return {
    effects: plan.map(({ effect: { id, name }, target, frame }) => ({ id, name, target, frame: frame.name })),
    parts: plan.flatMap(({ effect, target, note, frame }) => {
      const region = regions.find(region => region.frame === frame.name) ?? frame;
      // 글자 조각은 그림이 아니다. 만들 그림이 없으니 프롬프트, 배경, 크기를 붙이지 않는다.
      return effect.parts.map(({ role, name, get, prompt, size, check }) => get === 'text'
        ? { effect: effect.id, role, name, get, target }
        : {
          effect: effect.id, role, name, get, target,
          prompt: prompt.replaceAll('{target}', () => target) + (note ? ' Details: ' + note : ''),
          background: get === 'cutout' || check.includes('alpha') ? 'transparent' : 'opaque',
          size: size === 'same' || size === 'bleed' ? framePartSize(region) : { width: 1024, height: 1024 },
          check
        });
    }),
    warnings
  };
}

/** @param {ReturnType<typeof planEffects>['plan']} plan */
export function separablePartsPrompt(plan) {
  return '\n\nPARTS THAT MUST STAY SEPARABLE. The finished page will layer and move these elements, so draw them exactly as described. ' +
    'This overrides any rule above about pictures sitting in clean rectangles with nothing overlapping.\n' +
    plan.map(({ mockup }) => '- ' + mockup).join('\n') + '\nEverything else follows the rules above.';
}
