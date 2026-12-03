import { contains, descendants, gridBox, layoutRules, snap } from '../core/scene.js';
import { collectWarnings } from './operations.js';
import { canMove, dimension, edgeAt, edgeAxis, edges, enclose, epsilon, mergeEdits, mostCommon, moveBy, resize, spacing } from './arrange.js';

/** @typedef {import('../core/scene.js').Scene} Scene */
/** @typedef {import('../core/scene.js').SceneNode} Node */
/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {import('../core/scene.js').Geometry} Geometry */
/** @typedef {import('../core/scene.js').LayoutRule} Rule */
/** @typedef {import('../core/scene.js').LayoutEdit} Edit */
/** @typedef {import('./arrange.js').Axis} Axis */
/** @typedef {{node:Node,box:Box,ink?:Box}} Item */
/** @typedef {{rule:Rule,nodes:string[],measured:object,suggestion:string,edits:Edit[],direction?:'row'|'column'}} Finding */

/** @template T @param {T[]} items @param {(item:T)=>string} key */
function groups(items, key) {
  /** @type {Map<string,T[]>} */
  const buckets = new Map();
  for (const item of items) {
    const name = key(item);
    const group = buckets.get(name);
    if (group) group.push(item);
    else buckets.set(name, [item]);
  }
  return [...buckets.values()];
}

/** @param {Item[]} items @param {(item:Item)=>number} value @param {number} limit */
function bands(items, value, limit) {
  const sorted = [...items].sort((a, b) => value(a) - value(b));
  /** @type {Item[][]} */
  const result = [];
  for (const item of sorted) {
    const group = result.at(-1);
    if (group && Math.abs(value(item) - value(group[0])) <= limit + epsilon) group.push(item);
    else result.push([item]);
  }
  return result;
}

/** @param {number[]} values */
const spread = values => Math.max(...values) - Math.min(...values);
/** @param {Axis} axis */
const otherAxis = axis => axis === 'x' ? 'y' : 'x';
/** @param {Item} item */
const role = ({ node }) => node.type === 'text' ? [node.type, node.font ?? 'Pretendard', node.size ?? 16, node.weight ?? 400].join('/') : node.type;
/** @param {Box} a @param {Box} b @param {Axis} axis */
const gapBetween = (a, b, axis) => b[axis] - (a[axis] + a[dimension(axis)]);

/** @param {Item[]} items @param {Axis} axis */
function lanes(items, axis) {
  const sorted = [...items].sort((a, b) => a.box[axis] - b.box[axis]);
  return sorted.slice(1).map(({ box }, i) => gapBetween(sorted[i].box, box, axis));
}

/** @param {Node} node */
function colorFields(node) {
  return [typeof node.fill === 'string' ? node.fill : undefined, node.color, node.decorationColor, node.stroke?.color,
    ...(typeof node.fill === 'object' ? node.fill.stops.map(stop => stop.color) : [])];
}

/** @param {Scene} scene */
export function authoredColors(scene) {
  return [...new Set(Object.values(scene.nodes).flatMap(colorFields).filter(
    (/** @type {string|undefined} */ color) => typeof color === 'string').filter(color => !color.startsWith('$')))];
}

/** @param {Scene} scene @param {Record<string,Geometry>} geometry */
function* contentOverflows(scene, geometry) {
  for (const [id, { box, visible }] of Object.entries(geometry)) {
    if (!visible || box.w <= 0 || box.h <= 0) continue;
    // Use layout boxes so a rotation shared by a container and its contents does not skew the check.
    for (let parent = scene.nodes[id].parent; parent; parent = scene.nodes[parent].parent) {
      const container = geometry[parent].box;
      const sizes = /** @type {const} */ (['x', 'y']).filter(axis => {
        const size = dimension(axis);
        return box[axis] < container[axis] - epsilon ||
          box[axis] + box[size] > container[axis] + container[size] + epsilon;
      }).map(dimension);
      if (sizes.length) yield { id, parent, box, container, sizes };
    }
  }
}

/** @param {Scene} scene @param {Record<string,Geometry>} before @param {Record<string,Geometry>} after */
export function shrinksPastContent(scene, before, after) {
  for (const { parent, container, sizes } of contentOverflows(scene, after)) {
    const previous = before[parent]?.box;
    if (previous && sizes.some(size => container[size] < previous[size] - epsilon)) return true;
  }
  return false;
}

/** @param {Scene} scene @param {string} frame @param {Record<string,Geometry>} geometry
 * @param {Record<string,string>} colors @param {Rule[]} [rules] @returns {Finding[]} */
export function inspectLayout(scene, frame, geometry, colors, rules = [...layoutRules]) {
  const ruleSet = new Set(rules);
  const unit = scene.document.tokens.unit;
  const root = scene.nodes[frame];
  /** @type {Item[]} */
  const items = descendants(scene, frame).flatMap(id => {
    const value = geometry[id];
    return value?.visible && value.box.w > 0 && value.box.h > 0 ? [{ node: scene.nodes[id], box: value.box, ink: value.ink }] : [];
  });
  const siblings = groups(items, item => item.node.parent ?? frame);
  /** @type {Finding[]} */
  const findings = [];
  /** @param {Rule} rule @param {string[]} nodes @param {object} measured @param {string} suggestion @param {Edit[]} [edits] */
  function add(rule, nodes, measured, suggestion, edits = []) {
    findings.push({ rule, nodes, measured, suggestion, edits });
  }
  /** @param {Item} item @param {Rule} rule */
  const included = ({ node }, rule) => !node.layoutIgnore?.includes(rule);
  /** @param {Item} item */
  function unrotated({ node }) {
    for (let at = /** @type {Node|undefined} */ (node); at; at = at.parent ? scene.nodes[at.parent] : undefined) {
      if (at.rotation && at.rotation % 360 !== 0) return false;
    }
    return true;
  }
  /** @param {Item[]} members @param {Rule} rule */
  const eligible = (members, rule) => members.filter(item => included(item, rule) && unrotated(item) && canMove(scene, item.node));

  if (ruleSet.has('small_text')) {
    const minimum = geometry[frame].box.w <= 500 ? 11 : 12;
    for (const item of items) {
      const { node, ink } = item, size = node.size ?? 16;
      if (node.type === 'text' && ink?.w && size < minimum && included(item, 'small_text')) {
        add('small_text', [node.id], { size, minimum }, minimum + 'px 이상으로 글자 크기를 확인합니다.');
      }
    }
  }

  if (ruleSet.has('unstacked')) {
    const seen = new Set();
    for (const members of siblings) {
      const group = eligible(members, 'unstacked');
      if (group.length < 3) continue;
      for (const axis of /** @type {const} */ (['x', 'y'])) {
        const cross = otherAxis(axis);
        for (const offset of [0, 0.5, 1]) {
          for (const run of bands(group, item => item.box[cross] + offset * item.box[dimension(cross)], 1)) {
            if (run.length < 3) continue;
            const ordered = [...run].sort((a, b) => a.box[axis] - b.box[axis]);
            const gaps = lanes(ordered, axis);
            if (Math.min(...gaps) < -epsilon || spread(gaps) > 1 + epsilon) continue;
            const nodes = ordered.map(item => item.node.id);
            const key = axis + ':' + [...nodes].sort().join('/');
            if (seen.has(key)) continue;
            seen.add(key);
            findings.push({ rule: 'unstacked', nodes, measured: { axis, gaps },
              direction: axis === 'x' ? 'row' : 'column', suggestion: '같은 간격의 형제를 스택으로 묶습니다.', edits: [] });
          }
        }
      }
    }
  }

  if (ruleSet.has('near_edge')) {
    // Repeated free-layout sections can share an alignment line even across parents.
    const peers = groups(items.filter(({ node }) => node.parent !== frame && !scene.children[node.id].length), ({ node }) => {
      const path = [];
      let at = node;
      while (at.parent && at.parent !== frame) {
        const parent = scene.nodes[at.parent];
        const children = scene.children[parent.id];
        path.push(parent.type, children.map(id => scene.nodes[id].type).join(','), children.indexOf(at.id));
        at = parent;
      }
      return [at.type, ...path].join('/');
    });
    const seen = new Set();
    for (const members of [...siblings, ...peers]) for (const group of alignmentPeers(eligible(members, 'near_edge'))) {
      if (group.length < 2) continue;
      for (const axis of /** @type {const} */ (['x', 'y'])) {
        const sameAxis = edges.filter(edge => edgeAxis(edge) === axis);
        const candidates = [];
        for (const edge of sameAxis) for (const aligned of bands(group, item => edgeAt(item.box, edge), 3)) {
          if (aligned.length < 2 || aligned.some(item => item.box.w < 8 || item.box.h < 8) ||
              lanes(aligned, otherAxis(axis)).some(gap => gap < -epsilon)) continue;
          const values = aligned.map(item => edgeAt(item.box, edge));
          if (spread(values) < 1 - epsilon ||
              sameAxis.some(other => spread(aligned.map(item => edgeAt(item.box, other))) <= epsilon)) continue;
          const target = mostCommon(values);
          const votes = values.filter(value => value === target).length;
          // A shared edge between different text styles needs a repeated reference.
          if (aligned.some(item => role(item) !== role(aligned[0])) && (votes < 2 || edge.startsWith('center'))) continue;
          candidates.push({ edge, aligned, values, target, votes });
        }
        candidates.sort((a, b) => b.votes - a.votes || b.aligned.length - a.aligned.length ||
          Math.abs(a.target - snap(a.target, unit)) - Math.abs(b.target - snap(b.target, unit)));
        const used = new Set();
        for (const { edge, aligned, values, target } of candidates) {
          const nodes = aligned.map(item => item.node.id);
          const movement = aligned.flatMap(({ node }, i) => Math.abs(target - values[i]) <= epsilon ? [] :
            [node.id + ':' + Math.round((target - values[i]) * 64)]);
          const key = axis + ':' + movement.sort().join(',');
          if (seen.has(key) || nodes.some(id => used.has(id))) continue;
          seen.add(key);
          nodes.forEach(id => used.add(id));
          add('near_edge', nodes, { edge, values, target }, '가장 많이 쓰인 정렬선에 맞춥니다.',
            aligned.flatMap(({ node }, i) => moveBy(scene, node, axis, target - values[i])));
        }
      }
    }
  }

  if (ruleSet.has('uneven_gap')) for (const members of siblings) {
    for (const group of groups(eligible(members, 'uneven_gap'), role)) for (const axis of /** @type {const} */ (['x', 'y'])) {
      const cross = otherAxis(axis);
      for (const run of bands(group, item => edgeAt(item.box, cross === 'x' ? 'centerX' : 'centerY'), 2)) {
        if (run.length < 3) continue;
        const ordered = [...run].sort((a, b) => a.box[axis] - b.box[axis]);
        const gaps = lanes(ordered, axis);
        if (Math.min(...gaps) < -epsilon || spread(gaps) < 1 - epsilon || spread(gaps) > 4 + epsilon) continue;
        // Equal pitches can represent a grid of intentionally different-width items.
        const pitches = ordered.slice(1).map(({ box }, i) => box[axis] - ordered[i].box[axis]);
        if (spread(pitches) <= epsilon) continue;
        const target = snap(gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length, unit);
        const edits = spacing(ordered, axis, target).flatMap(({ item, delta }) => moveBy(scene, item.node, axis, delta));
        add('uneven_gap', ordered.map(item => item.node.id), { axis, gaps, target }, '평균 간격을 배치 단위에 맞춰 고르게 나눕니다.', edits);
      }
    }
  }

  if (ruleSet.has('unequal_padding')) {
    const faces = items.filter(item => included(item, 'unequal_padding') && unrotated(item) &&
      ['frame', 'rect'].includes(item.node.type) && item.node.fill && item.node.fill !== 'transparent');
    for (const face of faces) {
      const inside = items.filter(item => item.node.id !== face.node.id && unrotated(item) &&
        (item.node.parent === face.node.id || (face.node.type === 'rect' && item.node.parent === face.node.parent &&
          item.node.type === 'text' && !faces.some(other => other !== face && other.box.w * other.box.h < face.box.w * face.box.h &&
            contains(face.box, other.box) && contains(other.box, item.ink ?? item.box)))) &&
        contains(face.box, item.ink ?? item.box));
      // An ignored child should not turn the remaining children into a new group.
      if (!inside.length || inside.some(item => !included(item, 'unequal_padding') || !canMove(scene, item.node))) continue;
      const content = enclose(inside.map(item => item.ink ?? item.box));
      const buttonLabel = inside.length === 1 && Boolean(inside[0].ink?.w) && face.box.h <= 64;
      for (const axis of /** @type {const} */ (['x', 'y'])) {
        const size = dimension(axis);
        const leading = content[axis] - face.box[axis];
        const trailing = face.box[axis] + face.box[size] - content[axis] - content[size];
        const delta = (trailing - leading) / 2;
        const maximum = buttonLabel ? 3 + epsilon : (4 + epsilon) / 2;
        if (Math.min(leading, trailing) < 3 || Math.abs(delta) < (1 - epsilon) / 2 || Math.abs(delta) > maximum) continue;
        add('unequal_padding', [face.node.id, ...inside.map(item => item.node.id)], { axis, leading, trailing },
          '내용의 양쪽 여백을 같게 맞춥니다.', inside.flatMap(({ node }) => moveBy(scene, node, axis, delta)));
      }
    }
  }

  if (ruleSet.has('size_mismatch')) for (const members of siblings) {
    const candidates = members.filter(item => included(item, 'size_mismatch') && unrotated(item) && !item.node.segment &&
      (!item.node.instance || item.node.instance.root === item.node.id) &&
      Object.values(item.node.sizing ?? {}).every(value => value === 'fixed') &&
      (item.node.type !== 'text' || item.node.w !== 'auto'));
    for (const group of groups(candidates, item => item.node.type === 'icon' ?
      [role(item), item.node.set, item.node.name].join('/') : role(item))) {
      for (const widths of bands(group, item => item.box.w, 4)) for (const same of bands(widths, item => item.box.h, 4)) {
        if (same.length < 2 || !/** @type {const} */ (['x', 'y']).some(axis =>
          lanes(same, axis).every(gap => gap >= -epsilon) &&
          edges.filter(edge => edgeAxis(edge) === otherAxis(axis)).some(edge => spread(same.map(item => edgeAt(item.box, edge))) <= 4 + epsilon))) continue;
        for (const size of /** @type {const} */ (['w', 'h'])) {
          if (size === 'h' && same[0].node.type === 'text') continue;
          const ordered = [...same].sort((a, b) => members.indexOf(a) - members.indexOf(b));
          const values = ordered.map(item => item.box[size]);
          if (spread(values) < 1 - epsilon) continue;
          const target = mostCommon(values);
          add('size_mismatch', ordered.map(item => item.node.id), { size, values, target }, '가장 많이 쓰인 크기로 맞춥니다.',
            ordered.flatMap(({ node }, i) => Math.abs(values[i] - target) <= epsilon ? [] : [resize(node, size, target)]));
        }
      }
    }
  }

  if (ruleSet.has('off_grid') && root.grid) {
    const width = geometry[frame].box.w;
    const grid = root.grid;
    if (width > grid.margin * 2 + grid.gutter * (grid.columns - 1)) {
      const boundaries = Array.from({ length: grid.columns }, (_, i) => gridBox(width, grid, i + 1, 1))
        .flatMap(({ x, w }) => [x, x + w]);
      boundaries.push(0, width);
      const snappedStarts = Array.from({ length: grid.columns }, (_, i) => snap(gridBox(width, grid, i + 1, 1).x, unit));
      const snappedEnds = snappedStarts.flatMap((x, i) => Array.from({ length: grid.columns - i }, (_, span) => {
        const { w } = gridBox(width, grid, i + 1, span + 1);
        return Math.min(width, x + (w < unit ? Math.max(1, Math.round(w)) : snap(w, unit)));
      }));
      for (const { node, box } of eligible(items.filter(item => item.node.parent === frame), 'off_grid')) {
        // col/span placement rounds both the start and the width. Recognize its rendered edges too.
        if (snappedStarts.some(x => Math.abs(x - box.x) <= epsilon) ||
            snappedEnds.some(x => Math.abs(x - box.x - box.w) <= epsilon)) continue;
        const ends = [box.x, box.x + box.w].map((value, i) => {
          const target = boundaries.reduce((best, at) => Math.abs(at - value) < Math.abs(best - value) ? at : best);
          return { edge: i === 0 ? 'left' : 'right', value, target, delta: target - value };
        });
        // Exact attachment on either side already establishes the node's grid line.
        if (ends.some(({ delta }) => Math.abs(delta) < 1 - epsilon)) continue;
        const best = ends.sort((a, b) => Math.abs(a.delta) - Math.abs(b.delta))[0];
        if (Math.abs(best.delta) > 4 + epsilon || box.x + best.delta < 0 || box.x + box.w + best.delta > width) continue;
        add('off_grid', [node.id], best, '가까운 열 경계로 옮깁니다.', moveBy(scene, node, 'x', best.delta));
      }
    }
  }

  if (ruleSet.has('too_many_sizes')) {
    const textGroups = groups(items.filter(item => item.node.type === 'text' && item.ink?.w && included(item, 'too_many_sizes')),
      item => String(item.node.size ?? 16));
    const sizes = textGroups.map(group => group[0].node.size ?? 16);
    const close = sizes.filter(a => sizes.some(b => Math.abs(a - b) === 1));
    if (sizes.length >= 6 || close.length) {
      const nodes = textGroups.flat().filter(item => sizes.length >= 6 || close.includes(item.node.size ?? 16));
      add('too_many_sizes', nodes.map(item => item.node.id), { sizes: sizes.sort((a, b) => a - b), close },
        '글자 역할을 확인하고 크기 종류를 줄입니다.');
    }
  }

  if (ruleSet.has('off_token')) {
    const tokens = Object.entries(scene.document.tokens.colors);
    for (const node of [root, ...items.map(item => item.node)]) {
      if (node.layoutIgnore?.includes('off_token')) continue;
      /** @param {string|undefined} color @param {string} field */
      function replacement(color, field) {
        const hex = color && colors[color];
        if (!hex) return color;
        const matches = tokens.map(([name, value]) => ({ name, value, delta: colorDistance(hex, value) }))
          .filter(({ delta }) => Math.max(...delta) <= 6)
          .sort((a, b) => a.delta.reduce((s, n) => s + n, 0) - b.delta.reduce((s, n) => s + n, 0));
        const best = matches[0];
        if (!best) return color;
        const candidates = matches.filter(({ value }) => value.toLowerCase() === best.value.toLowerCase())
          .map(({ name }) => '$' + name);
        if (candidates.length > 1) {
          add('off_token', [node.id], { field, color, candidates, delta: best.delta }, '용도에 맞는 색상 토큰을 선택합니다.');
          return color;
        }
        const token = '$' + best.name;
        add('off_token', [node.id], { field, color, token, delta: best.delta }, '가까운 문서 색상 토큰을 사용합니다.');
        return token;
      }
      /** @type {Edit['props']} */
      const props = {};
      const first = findings.length;
      for (const field of /** @type {const} */ (['color', 'decorationColor'])) {
        const value = replacement(node[field], field);
        if (value !== node[field]) props[field] = value;
      }
      const stroke = node.stroke;
      if (stroke) {
        const value = replacement(stroke.color, 'stroke.color');
        if (value && value !== stroke.color) props.stroke = { ...stroke, color: value };
      }
      const fill = node.fill;
      if (typeof fill === 'string') {
        const value = replacement(fill, 'fill');
        if (value !== fill) props.fill = value;
      } else if (fill) {
        const stops = fill.stops.map((stop, i) => ({ ...stop, color: replacement(stop.color, 'fill.stops.' + i) ?? stop.color }));
        if (stops.some((stop, i) => stop.color !== fill.stops[i].color)) props.fill = { ...fill, stops };
      }
      for (const finding of findings.slice(first)) {
        if ('token' in finding.measured && (!node.instance || node.instance.root === node.id)) {
          finding.edits = [{ id: node.id, props }];
        }
      }
    }
  }

  const warnings = ['text_overflow', 'off_frame', 'text_overlap'].some(rule => ruleSet.has(/** @type {Rule} */ (rule))) ?
    collectWarnings(scene, geometry) : [];
  for (const warning of warnings) {
    const { type, id, ...measured } = warning;
    const rule = /** @type {Rule} */ (type);
    const nodes = [id, ...('other' in measured && measured.other ? [measured.other] : [])];
    if (!ruleSet.has(rule) || nodes.some(id => scene.nodes[id].layoutIgnore?.includes(rule))) continue;
    add(rule, nodes, measured, '위치와 상자 크기를 확인하세요.');
  }
  if (ruleSet.has('off_frame')) for (const { id, parent, ...measured } of contentOverflows(scene, geometry)) {
    if (scene.nodes[parent].parent && !scene.nodes[id].layoutIgnore?.includes('off_frame')) {
      add('off_frame', [id, parent], measured, '내용이 상위 프레임 안에 들어오는지 확인하세요.');
    }
  }
  return findings;
}

/** @param {Item[]} items */
function alignmentPeers(items) {
  const byRole = groups(items, role);
  const texts = items.filter(item => item.node.type === 'text');
  if (texts.length > 2 && texts.some(item => role(item) !== role(texts[0]))) byRole.push(texts);
  return byRole;
}

/** @param {string} from @param {string} to */
function colorDistance(from, to) {
  return [1, 3, 5].map(i => Math.abs(parseInt(from.slice(i, i + 2), 16) - parseInt(to.slice(i, i + 2), 16)));
}

/** @param {Scene} scene @param {Finding[]} findings */
export function compatibleEdits(scene, findings) {
  /** @type {Map<string,Edit['props']>} */
  const claimed = new Map();
  return mergeEdits(scene, findings.flatMap(({ edits }) => {
    if (edits.some(({ id, props }) => Object.entries(props).some(([key, value]) => {
      const previous = claimed.get(id)?.[/** @type {keyof Edit['props']} */ (key)];
      return previous !== undefined && JSON.stringify(previous) !== JSON.stringify(value);
    }))) return [];
    for (const { id, props } of edits) claimed.set(id, { ...claimed.get(id), ...props });
    return edits;
  }));
}
