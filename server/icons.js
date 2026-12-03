import { readFileSync } from 'node:fs';

/** @typedef {'icons'|'logos'|'emoji'|'flags'} IconKind */
/** @typedef {{id:string,name:string,kind:IconKind,package:string,version:string,license:string,source:string,count:number}} AssetSet */
/** @typedef {{width?:number,height?:number,left?:number,top?:number,rotate?:number,hFlip?:boolean,vFlip?:boolean}} IconBox */
/** @typedef {{body:string} & IconBox} Icon */
/** @typedef {{icons:Record<string,Icon>,aliases?:Record<string,{parent:string}&IconBox>} & IconBox} Collection */
/** @typedef {{set:string,name:string,kind:IconKind,tags:string[]}} SearchIcon */

export const assetSets = /** @type {{sets:AssetSet[]}} */ (JSON.parse(readFileSync(new URL('../library/assets.json', import.meta.url), 'utf8'))).sets;
export const viewerIcons = /** @type {Record<string,import('../core/scene.js').IconParts>} */ (
  JSON.parse(readFileSync(new URL('../node_modules/lucide-static/icon-nodes.json', import.meta.url), 'utf8')));
const tags = /** @type {Record<string,string[]>} */ (
  JSON.parse(readFileSync(new URL('../node_modules/lucide-static/tags.json', import.meta.url), 'utf8')));
const collections = new Map(assetSets.map(set => [set.id, /** @type {Collection} */ (
  JSON.parse(readFileSync(new URL('../node_modules/' + set.package + '/icons.json', import.meta.url), 'utf8'))
)]));
const indexed = assetSets.flatMap(set => {
  const collection = /** @type {Collection} */ (collections.get(set.id));
  return [...Object.keys(collection.icons), ...Object.keys(collection.aliases ?? {})].map(name =>
    ({ name, set: set.id, kind: set.kind, tags: set.id === 'lucide' ? tags[name] ?? [] : [] }));
});

/** @param {{query:string,sets?:string[],kind?:IconKind,limit?:number}} input */
export function searchIcons({ query, sets, kind, limit = 20 }) {
  const q = query.toLowerCase().trim();
  for (const set of sets ?? []) if (!collections.has(set)) throw new Error('아이콘 세트를 찾을 수 없습니다. ' + set);
  return indexed.filter(icon => (!sets || sets.includes(icon.set)) && (!kind || kind === icon.kind) &&
    (icon.name.includes(q) || icon.tags.some(tag => tag.toLowerCase().includes(q))))
    .sort((a, b) => Number(b.name === q) - Number(a.name === q) || Number(b.name.includes(q)) - Number(a.name.includes(q)) ||
      a.name.length - b.name.length || a.name.localeCompare(b.name)).slice(0, limit);
}

/** @param {Collection} collection @param {string} name @returns {Icon|undefined} */
function resolveIcon(collection, name) {
  if (Object.hasOwn(collection.icons, name)) return collection.icons[name];
  const alias = collection.aliases && Object.hasOwn(collection.aliases, name) ? collection.aliases[name] : undefined;
  if (!alias) return undefined;
  const icon = resolveIcon(collection, alias.parent);
  if (!icon) return undefined;
  return { ...icon, ...alias, rotate: ((icon.rotate ?? 0) + (alias.rotate ?? 0)) % 4,
    hFlip: Boolean(icon.hFlip) !== Boolean(alias.hFlip), vFlip: Boolean(icon.vFlip) !== Boolean(alias.vFlip) };
}

/** @param {string} set @param {string} name @returns {NonNullable<import('../core/scene.js').SceneNode['icon']>} */
export function getIcon(set, name) {
  const collection = collections.get(set);
  if (!collection) throw new Error('아이콘 세트를 찾을 수 없습니다. ' + set);
  const info = resolveIcon(collection, name);
  if (!info) {
    if (set === 'lucide' && Object.hasOwn(viewerIcons, name)) {
      return { body: viewerIcons[name].map(([tag, attrs]) => '<' + tag + ' ' + Object.entries(attrs)
        .map(([key, value]) => key + '="' + value + '"').join(' ') + '/>').join(''),
        viewBox: '0 0 24 24', colored: false, legacyStroke: true };
    }
    throw new Error('아이콘을 찾을 수 없습니다. ' + set + ':' + name);
  }
  let { width = collection.width ?? 16, height = collection.height ?? 16 } = info;
  const { left = collection.left ?? 0, top = collection.top ?? 0, hFlip, vFlip, rotate = 0 } = info;
  let body = info.body;
  if (hFlip || vFlip) {
    const tx = hFlip ? left * 2 + width : 0, ty = vFlip ? top * 2 + height : 0;
    body = '<g transform="translate(' + tx + ' ' + ty + ') scale(' + (hFlip ? -1 : 1) + ' ' + (vFlip ? -1 : 1) + ')">' + body + '</g>';
  }
  if (rotate) {
    const tx = [0, left + top + height, left * 2 + width, left - top][rotate];
    const ty = [0, top - left, top * 2 + height, top + left + width][rotate];
    body = '<g transform="translate(' + tx + ' ' + ty + ') rotate(' + rotate * 90 + ')">' + body + '</g>';
    if (rotate % 2) [width, height] = [height, width];
  }
  return { body, viewBox: [left, top, width, height].join(' '),
    colored: assetSets.find(entry => entry.id === set)?.kind !== 'icons' };
}
