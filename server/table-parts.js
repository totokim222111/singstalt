/** @typedef {import('./parts.js').PartNode} PartNode */
/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {import('zod').infer<typeof import('./parts.js').partProps.table>} TableProps */
/** @typedef {import('zod').infer<typeof import('./parts.js').partProps.list>} ListProps */
/** @typedef {{body:string,ink:string,line:string}} Palette */

/** @param {number} length @param {TableProps} p */
export function validateRows(length, p) {
  if (Array.isArray(p.rowHeight) && p.rowHeight.length !== length) throw new Error('rowHeight 배열의 길이는 본문 행 수와 같아야 합니다.');
  if (p.highlight && p.highlight.row >= length) throw new Error('강조 행이 본문 범위를 벗어났습니다.');
}

/** @param {TableProps} props @param {number} index */
export function tableRowFill({ rowFill }, index) {
  return (Array.isArray(rowFill) ? rowFill[index] : rowFill) ?? undefined;
}

/** @param {TableProps} p @param {Palette} palette @param {number} [outerWidth] @returns {PartNode} */
export function buildSampledTable(p, palette, outerWidth) {
  const layout = /** @type {NonNullable<TableProps['layout']>} */ (p.layout);
  const { region, columns, cells, lines } = layout;
  const width = outerWidth ?? p.w ?? region.w;
  const space = width / region.w;
  const titles = p.columns?.some(column => column.title !== undefined);
  const values = titles ? [p.columns?.map(column => column.title ?? '') ?? [], ...p.rows] : p.rows;
  if (values.length !== layout.rows.length || cells.length !== values.length ||
      (p.columns && p.columns.length !== columns.length) ||
      values.some((row, i) => row.length !== columns.length || cells[i].length !== columns.length)) {
    throw new Error('표의 문구 행과 열은 layout과 같은 개수여야 합니다.');
  }
  validateRows(values.length - 1, p);
  let adjustment = 0;
  const rows = layout.rows.map(({ top, bottom }, i) => {
    if (bottom <= top || (i > 0 && top < layout.rows[i - 1].bottom)) throw new Error('layout 행의 위아래 경계를 확인하세요.');
    const measured = bottom - top;
    const h = (i === 0 ? p.headerHeight : Array.isArray(p.rowHeight) ? p.rowHeight[i - 1] : p.rowHeight) ?? measured;
    const row = { y: top - region.y + adjustment, h, top, bottom };
    adjustment += h - measured;
    return row;
  });
  /** @param {number} y */
  function localY(y) {
    const row = rows.find(row => y <= row.bottom) ?? rows[rows.length - 1];
    if (y < row.top) return row.y + y - row.top;
    if (y > row.bottom) return row.y + row.h + y - row.bottom;
    return row.y + (y - row.top) / (row.bottom - row.top) * row.h;
  }
  /** @type {PartNode[]} */
  const children = [];
  const mode = p.lines;
  /** @param {number} i */
  function divider(i) {
    const measured = lines.find(line => line.direction === 'horizontal' && Math.abs(line.position - rows[i].bottom) < 0.01);
    const lineWidth = p.lineWidth ?? measured?.thickness ?? 1;
    return { type: /** @type {const} */ ('line'), name: 'Row divider ' + (i + 1), length: (measured?.w ?? region.w) * space,
      x: ((measured?.x ?? region.x) - region.x) * space, y: rows[i].y + rows[i].h - lineWidth / 2,
      stroke: { color: p.lineColor ?? measured?.color ?? palette.line, width: lineWidth } };
  }
  /** @param {typeof lines[number]} line @param {number} i @returns {PartNode} */
  function sampledLine(line, i) {
    const thickness = p.lineWidth ?? line.thickness, horizontal = line.direction === 'horizontal';
    return { type: 'line', name: (horizontal ? 'Row' : 'Column') + ' divider ' + (i + 1),
      direction: line.direction, length: horizontal ? line.w * space : localY(line.y + line.h) - localY(line.y),
      x: horizontal ? (line.x - region.x) * space : (line.position - region.x) * space - thickness / 2,
      y: horizontal ? localY(line.position) - thickness / 2 : localY(line.y),
      stroke: { color: p.lineColor ?? line.color, width: thickness } };
  }
  for (const [i, row] of rows.entries()) {
    const heading = i === 0, bodyIndex = i - 1;
    const highlight = p.highlight?.row === bodyIndex ? p.highlight : undefined;
    /** @type {PartNode[]} */
    const labels = [];
    for (const [j, cell] of cells[i].entries()) {
      const column = columns[j], custom = p.columns?.[j];
      const align = custom?.align === 'start' ? 'left' : custom?.align === 'end' ? 'right' : custom?.align ?? column.align;
      const shift = (custom?.x ?? (column.left - region.x) * space) - (column.left - region.x) * space;
      const box = cell?.ink;
      const text = String(values[i][j]);
      const textWidth = box?.w ?? 0;
      const fraction = align === 'right' ? 1 : align === 'center' ? 0.5 : 0;
      const left = (column.left - region.x) * space + shift;
      const cellWidth = custom?.w ?? (column.right - column.left) * space;
      const fromSample = box && p.padX === undefined && custom?.align === undefined && custom?.w === undefined;
      const x = fromSample ? (box.x - region.x) * space + textWidth * fraction + shift :
        left + (p.padX ?? 0) + (cellWidth - 2 * (p.padX ?? 0)) * fraction;
      labels.push({ type: 'text', name: partName(text, '글자'), text, font: align === 'right' ? p.numericFont ?? palette.body : palette.body,
        ...(align === 'right' ? { fontVariantNumeric: 'tabular-nums' } : {}), size: p.size ?? 14,
        x: Math.max(0, x - textWidth * fraction), y: 0, align,
        color: (heading ? p.headerColor : p.color) ?? cell?.color ?? palette.ink,
        weight: heading ? p.headerWeight ?? 500 : highlight?.weight ?? p.rowWeights?.[bodyIndex] ?? p.weight ?? 400,
        inkTarget: { x, y: box ? localY(box.y) - row.y : row.h / 2, centerY: !box, align,
          ...(box && p.size === undefined ? { w: box.w, h: box.h } : {}) } });
      if (cell?.marker) {
        const { box: mark, color } = cell.marker;
        labels.push({ type: 'rect', name: 'Cell marker', x: (mark.x - region.x) * space + shift,
          y: localY(mark.y) - row.y, w: mark.w, h: mark.h, fill: color, radius: Math.min(mark.w, mark.h) / 5 });
      }
    }
    children.push({ type: 'frame', name: partName(values.join(' · '), heading ? '표 머리글' : '표 행'), x: 0, y: row.y, w: width, h: row.h, row: true,
      fill: highlight?.fill ?? tableRowFill(p, i), children: labels });
    if (mode === undefined) lines.forEach((line, index) => {
      if (line.direction === 'horizontal' && (i === 0 || line.position >= row.top - 0.01) &&
          (i === rows.length - 1 || line.position < row.bottom - 0.01)) {
        children.push(sampledLine(line, index));
      }
    });
    else if (mode !== 'none' && i > 0) children.push(divider(i - 1));
  }
  if (mode === undefined || mode === 'all') {
    const vertical = lines.filter(line => line.direction === 'vertical');
    if (mode === undefined) vertical.forEach((line, i) => children.push(sampledLine(line, i)));
    else columns.slice(1).forEach((column, i) => {
      const found = vertical.find(line => Math.abs(line.position - column.left) <= 1);
      if (found) {
        children.push(sampledLine(found, i));
        return;
      }
      const thickness = p.lineWidth ?? 1;
      children.push({ type: 'line', name: 'Column divider ' + (i + 1), direction: 'vertical',
        x: (column.left - region.x) * space - thickness / 2, y: rows[0].y, length: localY(rows[rows.length - 1].bottom) - rows[0].y,
        stroke: { color: p.lineColor ?? palette.line, width: thickness } });
    });
  }
  return { type: 'frame', name: 'Table', x: region.x, y: region.y, w: width, h: region.h + adjustment, children };
}

/** @param {ListProps} p @param {Palette & {muted:string}} palette @param {number} width @returns {PartNode} */
export function buildList(p, palette, width) {
  const height = p.rowHeight ?? 36, size = p.size ?? 14, padding = p.padX ?? 0;
  if (padding * 2 >= width) throw new Error('목록의 padX 두 배는 너비보다 작아야 합니다.');
  /** @type {PartNode[]} */
  const children = [];
  /** @param {string} text @param {number} y @param {'right'|'left'} align @param {boolean} [sub] @returns {PartNode} */
  function label(text, y, align, sub = false) {
    const fontSize = sub ? size * 0.85 : size;
    return { type: 'text', name: partName(text, '글자'),
      text, font: palette.body, size: fontSize, y: y - fontSize * 0.6, align, color: sub ? palette.muted : palette.ink,
      inkTarget: { x: align === 'left' ? padding : width - padding, align } };
  }
  for (const [i, row] of p.rows.entries()) {
    const labels = [label(row.left, row.sub ? height * 0.33 : height / 2, 'left')];
    if (row.right !== undefined) labels.push(label(row.right, row.sub ? height * 0.33 : height / 2, 'right'));
    if (row.sub) labels.push(label(row.sub, height * 0.73, 'left', true));
    children.push({ type: 'frame', name: partName(row.left, '목록 행'), x: 0, y: i * height, w: width, h: height, children: labels, row: true });
    if (i < p.rows.length - 1 && p.lines !== 'none') children.push({
      type: 'line', name: 'Row divider ' + (i + 1), x: 0, y: (i + 1) * height - 1, length: width,
      stroke: { color: p.lineColor ?? palette.line, width: 1 }
    });
  }
  return { type: 'frame', name: 'List', w: width, h: p.rows.length * height, children };
}

/** @param {string} content @param {string} suffix */
export function partName(content, suffix) {
  return [content.trim().replace(/\s+/gu, ' ').slice(0, 130), suffix].filter(Boolean).join(' ');
}
