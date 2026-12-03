/** @typedef {import('./scene.js').Scene} Scene */
/** @typedef {import('./scene.js').SceneNode} Node */
/** @typedef {import('./scene.js').Appearance} Appearance */

/** @param {Node} node */
export const roleOf = node => node.role ?? (node.link ? 'link' : undefined);

/** @param {Node} node */
export const isField = node => node.role === 'input' || node.role === 'textarea';

/** @param {Node} node */
export const isControl = node => Boolean(node.link) ||
  ['button', 'link', 'input', 'textarea', 'switch', 'checkbox', 'tab'].includes(roleOf(node) ?? '');

/** @param {Scene} scene @param {Node} node @returns {string} */
export function visibleName(scene, node) {
  if (!node.visible || node.opacity === 0) return '';
  return [node.text, node.type === 'image' ? node.alt : undefined,
    ...(scene.children[node.id] ?? []).map(id => visibleName(scene, scene.nodes[id]))]
    .filter(text => text?.trim()).join(' ');
}

/** @param {Scene} scene @param {Node} node @returns {Node[]} */
function fieldTextNodes(scene, node) {
  if (node.type === 'text') return [node];
  return (scene.children[node.id] ?? []).flatMap(id => {
    const child = scene.nodes[id];
    return child.visible && child.opacity && !roleOf(child) ? fieldTextNodes(scene, child) : [];
  });
}

/** @param {Scene} scene @param {Node} node */
export function fieldText(scene, node) {
  const texts = fieldTextNodes(scene, node);
  return texts.find(text => text.text === (node.value || node.placeholder)) ?? texts[0];
}

/** @param {Node} field @param {Node} [text] */
export function fieldValue(field, text) {
  return field.value ?? (field.placeholder === undefined ? text?.text ?? '' : '');
}

/** @param {Node} node @param {Appearance} appearance @returns {Node} */
export function withAppearance(node, { fill, stroke, color, opacity }) {
  return { ...node, fill: fill ?? node.fill, color: color ?? node.color, opacity: opacity ?? node.opacity,
    stroke: typeof stroke === 'string' ? { width: node.stroke?.width ?? 1, ...node.stroke, color: stroke } : stroke ?? node.stroke };
}
