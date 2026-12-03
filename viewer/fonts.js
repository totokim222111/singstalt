import { fontFamily, fontKey } from '../core/fonts.js';
import { fieldText, isField } from '../core/interaction.js';

/** @type {Map<string,Promise<CSSStyleSheet>>} */
const styles = new Map();
const numericStyles = new Set();
/** @param {string} family */
function stylesheet(family) {
  const cached = styles.get(family);
  if (cached) return cached;
  const promise = new Promise((/** @type {(sheet:CSSStyleSheet)=>void} */ resolve, reject) => {
    const style = document.createElement('link');
    style.rel = 'stylesheet';
    style.href = '/fonts/' + encodeURIComponent(fontKey(family)) + '/faces.css';
    style.onload = () => resolve(/** @type {CSSStyleSheet} */ (style.sheet));
    style.onerror = () => { style.remove(); reject(new Error('글꼴을 불러올 수 없습니다. ' + family)); };
    document.head.append(style);
  });
  styles.set(family, promise);
  void promise.catch(() => styles.delete(family));
  return promise;
}

/** @param {string} family */
export const numericFamily = family => JSON.stringify('sg-tabular-' + fontKey(family));

/** @param {string} family @param {number} [weight] @param {string} [text] @param {boolean} [numeric] */
export async function loadFont(family, weight = 400, text = '', numeric = false) {
  const sheet = await stylesheet(family);
  const alias = numericFamily(family);
  if (numeric && !numericStyles.has(alias)) {
    // Canvas uses a font-face descriptor because its font shorthand cannot select tabular digits.
    const style = document.createElement('style');
    style.textContent = Array.from(sheet.cssRules).flatMap(rule => {
      if (!(rule instanceof CSSFontFaceRule)) return [];
      const src = rule.style.getPropertyValue('src').replace(/url\("([^"]+)"\)/g,
        (_, url) => 'url(' + JSON.stringify(new URL(url, sheet.href ?? location.href).href) + ')');
      return ['@font-face{font-family:' + alias + ';font-feature-settings:"tnum";src:' + src + ';' +
        ['font-style', 'font-weight', 'unicode-range'].map(name => name + ':' + rule.style.getPropertyValue(name) + ';').join('') + '}'];
    }).join('\n');
    document.head.append(style);
    numericStyles.add(alias);
  }
  await document.fonts.load(weight + ' 32px ' + (numeric ? alias + ', ' : '') + fontFamily(family), text);
}

/** @type {Map<string,Set<string>>} */
const coverage = new Map();

/** @param {Iterable<import('../core/scene.js').SceneNode>} nodes @param {import('../core/scene.js').Scene} [scene]
 * @param {boolean} [measureNumeric] */
export function loadSceneFonts(nodes, scene, measureNumeric = false) {
  /** @type {Map<string,{font:string,numeric:boolean,weights:Map<number,Set<string>>}>} */
  const used = new Map();
  for (const node of nodes) {
    const editable = scene && isField(node);
    const source = editable && scene ? fieldText(scene, node) ?? node : node;
    const content = editable ? node.value || node.placeholder || source.text : node.type === 'text' ? node.text : '';
    if (!content) continue;
    const family = source.font ?? 'Pretendard';
    const weight = source.weight ?? 400;
    const numeric = measureNumeric && source.fontVariantNumeric === 'tabular-nums';
    const key = numeric ? numericFamily(family) : family;
    if (!used.has(key)) used.set(key, { font: family, numeric, weights: new Map() });
    const { weights } = /** @type {NonNullable<ReturnType<typeof used.get>>} */ (used.get(key));
    if (!weights.has(weight)) weights.set(weight, new Set());
    const chars = /** @type {Set<string>} */ (weights.get(weight));
    for (const char of content) chars.add(char);
  }
  const loads = [];
  for (const [family, { font, numeric, weights }] of used) for (const [weight, chars] of weights) {
    const key = family + '/' + weight;
    const loaded = coverage.get(key) ?? new Set();
    coverage.set(key, loaded);
    const missing = [...new Set([...chars, 'M'])].filter(char => !loaded.has(char));
    if (missing.length) loads.push(loadFont(font, weight, missing.join(''), numeric).then(() => {
      for (const char of missing) loaded.add(char);
    }));
  }
  if (loads.length) return Promise.all(loads);
}
