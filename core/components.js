import { descendants, getNode, withoutNullMotion } from './scene.js';

/** @typedef {import('./scene.js').Scene} Scene */
/** @typedef {import('./scene.js').SceneNode} SceneNode */
/** @typedef {import('./scene.js').Props} Props */
/** @typedef {{name:string,node:string,field:keyof Props}} ComponentProp */
/** @typedef {{name:string,source:string,frozen?:boolean,props:ComponentProp[],nodes:Record<string,SceneNode>,children:Record<string,string[]>}} Component */
/** @typedef {{component:string,source:string,root:string,placement?:Props,overrides?:Record<string,unknown>}} Instance */

/** @param {Scene} scene @param {string} name @param {string} source @param {ComponentProp[]} props @returns {Component} */
export function snapshotComponent(scene, name, source, props) {
  const ids = [source, ...descendants(scene, source)];
  return { name, source, props, nodes: Object.fromEntries(ids.map(id => [id, getNode(scene, id)])),
    children: Object.fromEntries(ids.map(id => [id, scene.children[id]])) };
}

/** @param {Pick<SceneNode,'set'|'name'>} node */
export function iconVariantKey(node) {
  return (node.set ?? 'lucide') + ':' + node.name;
}

/** @param {Scene} scene @param {SceneNode} root @param {Component} definition */
function materialize(scene, root, definition) {
  const marker = /** @type {Instance} */ (root.instance);
  const { nodes, children } = scene;
  /** @param {string} source */
  const mapped = source => source === definition.source ? root.id : root.id + '-' + source;
  for (const id of descendants(scene, root.id)) {
    delete nodes[id];
    delete children[id];
  }
  /** @param {string} source @param {string|null} parent */
  function copy(source, parent) {
    const node = definition.nodes[source];
    const id = mapped(source);
    const rootNode = source === definition.source;
    const overrides = Object.fromEntries(definition.props.filter(prop => prop.node === source &&
      Object.hasOwn(marker.overrides ?? {}, prop.name)).map(prop => [prop.field, marker.overrides?.[prop.name]]));
    const copyNode = { ...node, ...overrides, ...(rootNode ? marker.placement : {}), id, parent,
      instance: { component: definition.name, source, root: root.id,
        ...(rootNode ? { placement: marker.placement, overrides: marker.overrides } : {}) } };
    if (copyNode.type === 'icon' && iconVariantKey(copyNode) !== iconVariantKey(node)) {
      copyNode.icon = scene.iconVariants?.[iconVariantKey(copyNode)];
    }
    nodes[id] = withoutNullMotion(copyNode);
    children[id] = definition.children[source].map(mapped);
    for (const child of definition.children[source]) copy(child, id);
  }
  copy(definition.source, root.parent);
}

/** @param {Scene} scene @returns {Scene} */
export function syncComponents(scene) {
  if (!scene.components || !Object.keys(scene.components).length) return scene;
  const components = { ...scene.components };
  for (const definition of Object.values(components)) {
    if (!definition.frozen && Object.hasOwn(scene.nodes, definition.source)) components[definition.name] =
      snapshotComponent(scene, definition.name, definition.source, definition.props);
  }
  const next = { ...scene, components };
  for (const node of Object.values(scene.nodes)) {
    if (!node.instance || node.id !== node.instance.root || node.id === node.instance.source) continue;
    materialize(next, node, components[node.instance.component]);
  }
  return next;
}

/** @param {Scene} scene @param {string} id @param {string} parent @param {string} component
 * @param {Props} placement @param {Record<string,unknown>} overrides */
export function addInstance(scene, id, parent, component, placement, overrides) {
  const definition = scene.components?.[component];
  if (!definition || !Object.hasOwn(scene.components ?? {}, component)) throw new Error('컴포넌트를 찾을 수 없습니다. ' + component);
  if (getNode(scene, parent).type !== 'frame') throw new Error('부모는 프레임이어야 합니다.');
  const next = { ...scene, nodes: { ...scene.nodes }, children: { ...scene.children, [parent]: [...scene.children[parent], id], [id]: [] } };
  materialize(next, { ...definition.nodes[definition.source], id, parent,
    instance: { component, source: definition.source, root: id, placement, overrides } }, definition);
  return next;
}

/** @param {SceneNode} node */
export function componentClass(node) {
  return node.instance && node.instance.root === node.id ? 'sg-component-' +
    Array.from(node.instance.component, char => char.codePointAt(0)?.toString(16)).join('-') : undefined;
}
