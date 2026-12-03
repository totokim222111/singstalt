import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { copyFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join } from 'node:path';
import { fontFamily, fontKey } from '../core/fonts.js';
import { installedFaces, matchingFaces } from './pptx-fonts.js';

/** @typedef {{family:string,scripts:string[],class:string,tags:string[],weights:string,package:string,packageVersion:string,
 * license:string,licenseSource:string,use:string,promptPhrase:string,unavailable?:boolean,reason?:string}} Font */
/** @typedef {{file:string,start:number,end:number,ranges:Array<[number,number]>,css:string}} Face */
/** @typedef {{weight?:number,text?:string,editable?:boolean}} Use */

const catalog = /** @type {{fonts:Font[]}} */ (JSON.parse(readFileSync(new URL('../library/fonts.json', import.meta.url), 'utf8')));
export const fontList = catalog.fonts;
/** @type {Map<string, {faces:Face[], files:Map<string,string>, license:string}>} */
const bundles = new Map();

/** @param {Font} font */
function readBundle(font) {
  const folder = fileURLToPath(new URL('../node_modules/' + font.package + '/', import.meta.url));
  const stylesheets = font.package === 'pretendard' ? ['dist/web/variable/pretendardvariable-dynamic-subset.css'] :
    font.package === 'wanted-sans' ? ['fonts/webfonts/variable/split/WantedSansVariable.css'] :
    font.package.startsWith('@fontsource-variable/') ? ['index.css'] :
    readdirSync(folder).filter(file => /^\d+\.css$/.test(file));
  const files = new Map();
  /** @type {Face[]} */
  const faces = [];
  for (const stylesheet of stylesheets) {
    const path = join(folder, stylesheet);
    for (const [, rule] of readFileSync(path, 'utf8').matchAll(/@font-face\s*\{([^}]+)\}/g)) {
      if (/font-style:\s*italic/.test(rule)) continue;
      const source = rule.match(/url\(\s*['"]?([^'"()\s]+\.woff2)['"]?\s*\)/i)?.[1];
      if (!source) continue;
      const file = basename(source);
      const asset = join(dirname(path), source);
      if (!existsSync(asset)) throw new Error('누락된 woff2 ' + file);
      const [, min = '400', max = min] = rule.match(/font-weight:\s*(\d+)(?:\s+(\d+))?/) ?? [];
      const unicode = rule.match(/unicode-range:\s*([^;]+)/i)?.[1];
      const ranges = [...(unicode ?? '').matchAll(/U\+([a-f0-9?]+)(?:-([a-f0-9]+))?/gi)].map(([, a, b]) =>
        /** @type {[number,number]} */ ([parseInt(a.replaceAll('?', '0'), 16), parseInt(b ?? a.replaceAll('?', 'f'), 16)]));
      const family = fontFamily(font.family).split(',')[0];
      const css = '@font-face{font-family:' + family + ';font-style:normal;font-display:block;font-weight:' + min +
        (min !== max ? ' ' + max : '') + ';src:url("__FILE__") format("woff2");' + (unicode ? 'unicode-range:' + unicode + ';' : '') + '}';
      if (!files.has(file)) faces.push({ file, start: Number(min), end: Number(max), ranges, css });
      files.set(file, asset);
    }
  }
  if (!faces.length) throw new Error('패키지에서 woff2 스타일시트를 찾을 수 없습니다.');
  const license = join(folder, font.package === 'pretendard' ? 'dist/LICENSE.txt' :
    font.package === 'wanted-sans' ? 'fonts/OFL.txt' : 'LICENSE');
  return { faces, files, license };
}
for (const font of fontList) {
  if (font.unavailable) continue;
  const key = fontKey(font.family);
  try { bundles.set(key, readBundle(font)); }
  catch (error) {
    font.unavailable = true;
    font.reason = error instanceof Error ? error.message : String(error);
    console.warn('글꼴 ' + font.family + ': ' + font.reason);
  }
}

export const legacyFontPaths = {
  pretendard: fileURLToPath(new URL('../node_modules/pretendard/dist/web/variable/', import.meta.url)),
  noto: fileURLToPath(new URL('../node_modules/@fontsource-variable/noto-serif-kr/', import.meta.url)),
  jetbrains: fileURLToPath(new URL('../node_modules/@fontsource-variable/jetbrains-mono/', import.meta.url))
};

/** @param {string} key @param {string} file */
export function fontFile(key, file) {
  return bundles.get(key)?.files.get(file);
}

/** @param {string} key */
export function fontCss(key) {
  return bundles.get(key)?.faces.map(face => face.css.replace('__FILE__', './' + face.file)).join('\n');
}

/** @param {string} a @param {string} b */
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (const [i, char] of [...a].entries()) {
    const prev = row;
    row = [i + 1];
    for (const [j, match] of [...b].entries()) row.push(Math.min(row[j] + 1, prev[j + 1] + 1, prev[j] + Number(char !== match)));
  }
  return row.at(-1) ?? 0;
}

/** @param {string} name */
export function requireFont(name) {
  const font = fontList.find(item => item.family === name);
  if (font?.unavailable) throw new Error('사용할 수 없는 글꼴 ' + name + ' — ' + font.reason);
  if (font) return font;
  const normalized = name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const nearest = fontList.filter(item => !item.unavailable).map(item => ({ item, d: distance(normalized, fontKey(item.family).replaceAll('-', '')) }))
    .sort((a, b) => a.d - b.d).slice(0, 3).map(({ item }) => item.family);
  throw new Error('글꼴을 찾을 수 없습니다. ' + name + ' · 가까운 글꼴: ' + nearest.join(', '));
}

/** @param {{query?:string,script?:string,class?:string,tags?:string[],installed?:boolean}} query */
export async function searchFonts(query) {
  const q = query.query?.trim().toLowerCase();
  const aliases = new Map(Object.entries({ ko: 'korean', kr: 'korean', hangul: 'korean', korean: 'korean', en: 'latin', latin: 'latin' }));
  const script = query.script === undefined ? undefined : aliases.get(query.script.trim().toLowerCase());
  if (query.script !== undefined && !script) throw new Error('지원하는 문자: ' + [...aliases.keys()].join(', '));
  const faces = await installedFaces();
  return fontList.filter(item => (!q || [item.family, item.class, item.use, item.promptPhrase, ...item.tags].some(word => word.toLowerCase().includes(q))) &&
    (!script || item.scripts.includes(script)) && (!query.class || item.class === query.class.toLowerCase()) &&
    (query.tags ?? []).every(tag => item.tags.includes(tag.toLowerCase())))
    .map(({ family, class: category, weights, use, promptPhrase, unavailable, reason }) =>
      ({ family, class: category, weights, use, promptPhrase, installed: matchingFaces(faces, family).length > 0,
        ...(unavailable ? { unavailable, reason } : {}) }))
    .filter(font => query.installed !== true || font.installed);
}

/** @param {string} name */
export function fontWeights(name) {
  const font = requireFont(name);
  const { faces } = /** @type {NonNullable<ReturnType<typeof bundles.get>>} */ (bundles.get(fontKey(font.family)));
  const range = font.weights.match(/^(\d+)-(\d+)/);
  const low = range ? Number(range[1]) : 1, high = range ? Number(range[2]) : 1000;
  return [...new Set(faces.flatMap(({ start, end }) => {
    const min = Math.max(start, low), max = Math.min(end, high);
    return min > max ? [] : [min, ...[100,200,300,400,500,600,700,800,900].filter(w => w > min && w < max), max];
  }))].sort((a, b) => a - b);
}

/** CSS Fonts weight matching order. @param {Face} face @param {number} weight */
function weightOrder(face, weight) {
  if (face.start <= weight && face.end >= weight) return 0;
  if (weight >= 400 && weight <= 500) {
    if (face.start > weight && face.start <= 500) return face.start - weight;
    if (face.end < weight) return 1000 + weight - face.end;
    return 2000 + face.start - weight;
  }
  return weight < 400 ? (face.end < weight ? weight - face.end : 1000 + face.start - weight) :
    (face.start > weight ? face.start - weight : 1000 + weight - face.end);
}

/** @param {string} output @param {Map<string,Use[]>} used */
export async function exportFonts(output, used) {
  const css = [];
  for (const [family, nodes] of used) {
    const key = fontKey(family);
    const bundle = bundles.get(key);
    if (!bundle) continue;
    const files = new Set();
    for (const node of nodes) {
      const points = new Set(Array.from(node.text ?? '', char => char.codePointAt(0) ?? 0));
      const weight = node.weight ?? 400;
      if (node.editable) {
        const best = Math.min(...bundle.faces.map(face => weightOrder(face, weight)));
        for (const face of bundle.faces) if (weightOrder(face, weight) === best) files.add(face.file);
      }
      for (const point of points) {
        const candidates = bundle.faces.filter(face => !face.ranges.length || face.ranges.some(([a,b]) => point >= a && point <= b));
        const best = Math.min(...candidates.map(face => weightOrder(face, weight)));
        for (const face of candidates) if (weightOrder(face, weight) === best) files.add(face.file);
      }
    }
    if (!files.size) continue;
    const dest = join(output, 'fonts', key);
    await mkdir(dest, { recursive: true });
    await Promise.all([copyFile(bundle.license, join(dest, 'LICENSE.txt')),
      ...[...files].map(file => copyFile(/** @type {string} */ (bundle.files.get(file)), join(dest, file)))]);
    for (const face of bundle.faces) if (files.has(face.file)) css.push(face.css.replace('__FILE__', './fonts/' + key + '/' + face.file));
  }
  return css.length ? '<style>\n' + css.join('\n') + '\n</style>' : '';
}
