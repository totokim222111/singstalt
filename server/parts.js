import { z } from 'zod';
import { box, color, hex, interactionProps, layoutIgnore, motion, nodeLink, number, positive, rotation } from './schema.js';
import { buildSampledTable, buildList, partName, tableRowFill, validateRows } from './table-parts.js';
import { requireFont } from './fonts.js';

/** @typedef {import('../core/scene.js').SceneNode} SceneNode */
/** @typedef {{x:number,y?:number,w?:number,h?:number,align?:'left'|'right'|'center',centerY?:boolean}} InkTarget */
/** @typedef {Omit<Partial<SceneNode>,'direction'> & { type:SceneNode['type'], children?:PartNode[], inkTarget?:InkTarget,
  length?:number, direction?:SceneNode['direction']|'horizontal'|'vertical', row?:boolean }} PartNode */
/** @typedef {import('../core/scene.js').DocumentInfo} DocumentInfo */

const label = z.string().max(200).describe('부품에 표시하는 문구.');
const w = positive.max(4096).describe('부품 너비(px). 바깥 w를 우선합니다.');
const h = positive.max(4096).describe('부품 높이(px). 바깥 h를 우선합니다.');
const itemIndex = z.number().int().min(0).describe('선택된 항목의 0부터 시작하는 인덱스.');
const icon = z.union([z.string().min(1).max(100), z.object({ set: z.string().optional(), name: z.string().min(1).max(100) }).strict()])
  .describe('아이콘 이름 또는 { set, name }.');
const values = z.array(number).min(1).max(50);
const chartProps = z.object({ values: values.describe('항목마다 그릴 값.'), labels: z.array(label).max(50).describe('값과 같은 순서의 가로축 라벨.'),
  ticks: values.describe('세로축 눈금 값.'), w: w.optional(), h: h.optional() });
const alignment = z.enum(['left', 'center', 'right']);
const lineMode = z.enum(['rows', 'all', 'none'])
  .describe('rows는 표시되는 행 사이에 한 개씩(머리글 아래 포함), all은 열 사이도, none은 선을 그리지 않습니다.');
const weight = z.number().int().min(1).max(1000);
const tableLayout = z.object({
  region: box, rows: z.array(z.object({ top: number, bottom: number, fill: hex }).strict()).min(1).max(101),
  columns: z.array(z.object({ align: alignment, x: number, left: number, right: number }).strict()).min(1).max(30),
  cells: z.array(z.array(z.object({ ink: box, color: hex, marker: z.object({ box, color: hex }).strict().optional() })
    .strict().nullable()).max(30)).max(101),
  lines: z.array(box.extend({ direction: z.enum(['horizontal', 'vertical']), position: number, thickness: positive, color: hex })).max(240)
}).strict();
export const partProps = {
  button: z.object({ label, variant: z.enum(['primary', 'secondary', 'ghost']).default('primary').describe('버튼의 강조 방식.'),
    size: z.enum(['sm', 'md', 'lg']).default('md').describe('버튼 크기 단계.'), icon: icon.optional(), w: w.optional() }),
  input: z.object({ label: label.optional(), placeholder: label.optional().describe('값이 없을 때 표시할 안내 문구.'),
    value: label.optional().describe('입력 칸에 표시할 값.'), w: w.optional() }),
  switch: z.object({ on: z.boolean().describe('스위치의 켜짐 상태.'), label: label.optional() }),
  tabs: z.object({ items: z.array(label).min(1).max(30).describe('탭의 순서와 문구.'), active: itemIndex }),
  table: z.object({
    layout: tableLayout.optional().describe('sample_table 응답 전체. 프레임 좌표를 기본 배치로 사용하며, lines를 생략하면 감지한 구분선을 사용합니다.'),
    columns: z.array(z.object({ title: label.optional(), align: z.enum(['left','center','right','start','end']).optional(),
      x: number.min(0).optional().describe('표의 왼쪽 기준 열 시작 위치(px).'),
      w: w.optional().describe('표 열의 너비(px).') }).strict()).min(1).max(30).optional().describe('제목, 정렬, 시작 위치, 너비. layout이 없으면 필수.'),
    rows: z.array(z.array(z.union([label, number])).max(30)).max(101)
      .describe('행마다 열 수와 같은 개수의 값. 제목이 없는 layout 표는 첫 행에 머리글을 넣으세요.'),
    w: w.optional(),
    rowHeight: z.union([positive, z.array(positive).max(101)]).optional().describe('본문 행 높이(px). 배열은 본문 행 순서.'),
    headerHeight: positive.optional().describe('머리글 행 높이(px).'),
    padX: number.min(0).optional().describe('열의 좌우 안쪽 여백(px). 일반 표의 기본값 10.'),
    lines: lineMode.optional(), lineColor: color.optional().describe('구분선 색상.'), lineWidth: positive.optional().describe('구분선 두께(px).'),
    size: positive.max(2048).optional().describe('글자 크기(px). 일반 표의 기본값 14.'), weight: weight.optional().describe('본문 굵기.'),
    headerWeight: weight.optional().describe('머리글 굵기.'), color: color.optional().describe('본문 글자색.'),
    headerColor: color.optional().describe('머리글 글자색.'),
    rowFill: z.union([color, z.array(color.nullable()).max(102)]).optional()
      .describe('행 배경색 또는 머리글부터 표시 순서대로 나열한 배경색. 생략한 값과 null은 투명합니다.'),
    numericFont: z.string().min(1).max(160).optional().describe('오른쪽 정렬 열에 사용할 글꼴 이름. 생략하면 본문 글꼴을 사용합니다.'),
    highlight: z.object({ row: itemIndex, fill: color, weight: weight.optional() }).strict().optional()
      .describe('강조할 본문 행의 0부터 시작하는 인덱스와 배경색, 선택적 굵기.'),
    rowWeights: z.array(weight.nullable()).max(101).optional().describe('본문 행의 순서에 따른 굵기. null은 기본값.')
  }),
  list: z.object({
    rows: z.array(z.object({ left: label, right: label.optional(), sub: label.optional() }).strict()).min(1).max(100)
      .describe('행의 왼쪽 문구, 선택적 오른쪽 값과 아래 설명.'),
    rowHeight: positive.optional().describe('행 높이(px). 기본값 36.'), lines: lineMode.optional(),
    padX: number.min(0).optional().describe('행의 좌우 안쪽 여백(px). 기본값 0.'),
    lineColor: color.optional().describe('구분선 색상.'), size: positive.optional().describe('글자 크기(px). 기본값 14.'), w: w.optional()
  }),
  'bar-chart': chartProps.extend({ highlight: itemIndex.optional().describe('강조할 막대의 0부터 시작하는 인덱스.') }),
  'line-chart': chartProps,
  'status-bar': z.object({ time: label.default('9:41').describe('상태 막대에 표시할 시각.') }),
  'tab-bar': z.object({ items: z.array(z.object({ icon, label, link: nodeLink.optional() }).strict()).min(1).max(10)
    .describe('탭마다 icon, label, 선택적 link({ frame } 또는 { url }). 막대를 같은 너비로 나누며 최소 높이는 48px입니다.'), active: itemIndex }),
  'phone-frame': z.object({ w: w.optional(), h: h.optional() })
};
const defaultChartHeight = 240, statusBarHeight = 36, tabBarHeight = 60;
const phoneWidth = 390, phoneHeight = 844;
export const partDimensions = {
  button: ['내용', '32 / 40 / 48'], input: ['부모 너비', '내용'], switch: ['내용 (트랙 40)', '내용 (트랙 24)'],
  tabs: ['내용', '내용'], table: ['부모 너비', '행 수와 내용'], list: ['부모 너비', '36 × 행 수'], 'bar-chart': ['부모 너비', defaultChartHeight],
  'line-chart': ['부모 너비', defaultChartHeight], 'status-bar': ['부모 너비', statusBarHeight], 'tab-bar': ['부모 너비', tabBarHeight],
  'phone-frame': [phoneWidth, phoneHeight]
};
const parts = partProps;
export const partCreate = z.object({ ...z.object(interactionProps).partial().shape,
  name: z.string().min(1).max(160).optional().describe('부품 레이어 이름.'),
  x: number.optional().meta({ description: '부모 왼쪽 기준 px.', default: 0 }), y: number.optional().meta({ description: '부모 위쪽 기준 px.', default: 0 }),
  w: w.optional().describe('부품 너비(px).'), h: h.optional().describe('부품 높이(px). 내용에 맞추는 부품은 실제 높이를 반환합니다.'),
  rotation: rotation.optional(), layoutIgnore: layoutIgnore.optional(), motion: motion.optional(),
  part: z.enum(Object.keys(parts)).describe('확장할 부품 종류.'), props: z.unknown().optional().describe('부품별 입력값.') }).strict();

/** @param {string} name @param {PartNode[]} children @param {Partial<SceneNode>} [props] @returns {PartNode} */
function stack(name, children, props = {}) {
  return { type: 'frame', name, children, layout: 'stack', direction: 'row',
    sizing: { w: 'hug', h: 'hug' }, align: 'center', ...props };
}

/** @param {string} name @param {number} w @param {number} h @param {string} fill @param {Partial<SceneNode>} [props] @returns {PartNode} */
function rect(name, w, h, fill, props = {}) {
  return { type: 'rect', name, w, h, fill, ...props };
}

/** @param {DocumentInfo} doc @param {z.infer<typeof partCreate>} input @param {number} parentWidth @returns {PartNode} */
export function buildPart(doc, input, parentWidth) {
  const key = /** @type {keyof typeof parts} */ (input.part);
  const data = input.props ?? {};
  const palette = { page: '#F3F4F0', ink: '#14201B', muted: '#5B6470', line: '#E3E6EA', accent: '#1F4FD8', danger: '#C2410C' };
  /** @param {keyof typeof palette} key */
  const color = key => Object.hasOwn(doc.tokens.colors, key) ? '$' + key : palette[key];
  /** @param {string} key @param {number} fallback */
  const token = (key, fallback) => Object.hasOwn(doc.tokens.numbers ?? {}, key) ? '$' + key : fallback;
  const ink = color('ink'), muted = color('muted'), line = color('line'), accent = color('accent'), page = color('page');
  const radius = token('radiusControl', 6);
  const body = doc.fontRoles?.body ?? 'Pretendard';
  /** @param {string} content @param {Partial<SceneNode>} [props] @returns {PartNode} */
  const text = (content, props = {}) => ({ type: 'text', name: partName(content, '글자'), text: content, font: body, color: ink, size: 14, ...props });
  /** @param {z.infer<typeof icon>} value @param {string} fill @param {number} [w] @returns {PartNode} */
  const glyph = (value, fill, w = 20) => ({ type: 'icon', name: typeof value === 'string' ? value : value.name,
    set: (typeof value === 'string' ? undefined : value.set) ?? doc.icons?.set ?? 'lucide', w, h: w, color: fill, strokeWidth: doc.icons?.strokeWidth ?? 1.5 });

  switch (key) {
    case 'button': {
      const p = parts.button.strict().parse(data);
      const metrics = { sm: [32, 12, 13, 16], md: [40, 16, 14, 18], lg: [48, 20, 16, 20] };
      const [h, pad, size, lineHeight] = metrics[p.size];
      const fill = p.variant === 'primary' ? accent : 'transparent';
      const labelColor = p.variant === 'primary' ? '#ffffff' : ink;
      const w = input.w ?? p.w;
      return stack(partName(p.label, '버튼'), [...(p.icon ? [glyph(p.icon, labelColor, 16)] : []), text(p.label, {
        color: labelColor, weight: 600, size, lineHeight, ...(w ? { sizing: { w: 'fill' }, align: 'center' } : {})
      })], { role: 'button', fill, radius, padding: [(h - lineHeight) / 2, pad], gap: 8, w, justify: 'center',
        sizing: { w: w ? 'fixed' : 'hug', h: 'hug' }, ...(p.variant === 'secondary' ? { stroke: { color: line, width: 1 } } : {}) });
    }
    case 'input': {
      const p = parts.input.strict().parse(data);
      const name = p.label || p.placeholder || '입력';
      const field = stack(partName(name, '입력칸'), [text(p.value || p.placeholder || '', { color: p.value ? ink : muted,
        sizing: { w: 'fill' } })], { fill: '#ffffff', stroke: { color: line, width: 1 }, radius,
        role: 'input', label: p.label, value: p.value ?? '', placeholder: p.placeholder,
        padding: [10, 12], sizing: { w: 'fill', h: 'hug' } });
      return stack(partName(name, '입력 부품'), [...(p.label ? [text(p.label, { weight: 600, sizing: { w: 'fill' } })] : []), field],
        { direction: 'column', w: input.w ?? p.w ?? parentWidth, gap: 6, sizing: { w: 'fixed', h: 'hug' } });
    }
    case 'switch': {
      const p = parts.switch.strict().parse(data);
      const trackName = partName(p.label ?? '', '스위치 트랙');
      const track = stack(trackName, [rect(partName(p.label ?? '', '스위치 손잡이'), 16, 16, '#ffffff', { radius: 8 })], { w: 40, h: 24,
        partDetail: 'switch-track', padding: [0, 4], fill: muted, radius: 12,
        sizing: { w: 'fixed', h: 'fixed' } });
      return stack(partName(p.label ?? '', '스위치'), [track, ...(p.label ? [text(p.label)] : [])], {
        role: 'switch', checked: p.on, states: { checked: { ['child:' + trackName]: { fill: accent } } }, gap: 8,
        ...(input.w === undefined ? {} : { w: input.w, sizing: { w: 'fixed', h: 'hug' } }) });
    }
    case 'tabs': {
      const p = parts.tabs.strict().parse(data);
      if (p.active >= p.items.length) throw new Error('active가 탭 범위를 벗어났습니다.');
      return stack('탭 목록', p.items.map((item, i) => stack(partName(item, '탭'), [
        text(item, { weight: i === p.active ? 600 : 400, color: muted, align: 'center' }),
        rect(partName(item, '선택 표시'), 0, 2, line, { sizing: { w: 'fill' } })
      ], { role: 'tab', selected: i === p.active, states: { selected: {
        ['child:' + partName(item, '글자')]: { color: accent }, ['child:' + partName(item, '선택 표시')]: { fill: accent }
      } }, direction: 'column', padding: [8, 0, 0, 0], gap: 8, sizing: { w: 'hug', h: 'hug' } })), { role: 'tablist', gap: token('gap', 16),
        ...(input.w === undefined ? {} : { w: input.w, sizing: { w: 'fixed', h: 'hug' } }) });
    }
    case 'table': {
      const p = parts.table.strict().parse(data);
      if (p.numericFont) requireFont(p.numericFont);
      if (p.layout) return buildSampledTable(p, { body, ink, line }, input.w);
      const columns = p.columns;
      if (!columns?.length || p.rows.some(row => row.length !== columns.length)) throw new Error('표의 각 행에 맞는 열을 지정하세요.');
      const width = input.w ?? p.w ?? parentWidth;
      const header = columns.some(column => column.title !== undefined);
      validateRows(p.rows.length, p);
      const assigned = columns.reduce((sum, column) => sum + (column.w ?? 0), 0);
      const autos = columns.filter(column => column.w === undefined).length;
      const pad = p.padX ?? 10, size = p.size ?? 14, lineHeight = p.size ? size * 1.2 : 16;
      const lineWidth = p.lineWidth ?? 1, lineColor = p.lineColor ?? line;
      let right = 0;
      const cells = columns.map((column, i) => {
        const x = column.x ?? right;
        const advance = Math.min(width, ...(columns.slice(i + 1).filter(item => item.x !== undefined).map(item => Number(item.x)))) - x;
        const w = column.w ?? Math.min((width - assigned) / autos, advance);
        const ruled = p.lines === 'all' && i < columns.length - 1;
        if (x < right || x + w > width + 1e-7 || w <= 2 * pad + (ruled ? lineWidth : 0)) {
          throw new Error('표 열의 위치와 너비를 확인하세요.');
        }
        const gap = x - right;
        right = x + w;
        return { ...column, w, gap };
      });
      const rows = header ? [columns.map(column => column.title ?? ''), ...p.rows] : p.rows;
      /** @type {PartNode[]} */
      const children = [];
      for (const [index, values] of rows.entries()) {
        const heading = header && index === 0, bodyIndex = index - Number(header);
        const selected = p.highlight?.row === bodyIndex ? p.highlight : undefined;
        const h = heading ? p.headerHeight : Array.isArray(p.rowHeight) ? p.rowHeight[bodyIndex] : p.rowHeight;
        const padY = h ? 0 : 10;
        children.push(stack(heading ? partName(values.join(' · '), '표 머리글') :
          'Row ' + (bodyIndex + 1) + ' · ' + partName(values.join(' · '), '표 행'), values.flatMap((value, i) => {
          const column = cells[i];
          const align = column.align ?? (p.rows.length && p.rows.every(row => typeof row[i] === 'number') ? 'right' : 'left');
          const label = text(String(value), { size, lineHeight, align,
            color: heading ? p.headerColor ?? ink : p.color ?? ink, sizing: { w: 'fill' },
            weight: heading ? p.headerWeight ?? 600 : selected?.weight ?? p.rowWeights?.[bodyIndex] ?? p.weight ?? 400,
            ...(align === 'right' || align === 'end' ? { font: p.numericFont ?? body, fontVariantNumeric: 'tabular-nums' } : {}) });
          const ruled = p.lines === 'all' && i < cells.length - 1;
          const box = stack(column.title || 'Cell', [label], { w: column.w - (ruled ? lineWidth : 0), padding: [0, pad],
            sizing: { w: 'fixed', h: 'hug' } });
          const gap = column.gap;
          return [...(gap ? [rect('Column gap', gap, 0, 'transparent')] : []), box,
            ...(ruled ? [{ type: /** @type {const} */ ('frame'), name: 'Divider space', w: lineWidth, h: 0, sizing: { h: /** @type {const} */ ('fill') },
              children: [rect('Column divider ' + (i + 1), lineWidth, 2 * padY, lineColor,
                { y: -padY, constraints: { v: 'stretch' } })] }] : [])];
        }), { w: width, h, padding: [padY, 0], fill: selected?.fill ?? tableRowFill(p, index),
          sizing: { w: 'fixed', h: h ? 'fixed' : 'hug' } }));
        children[children.length - 1].row = true;
        if (index < rows.length - 1 && p.lines !== 'none') children.push({
          type: 'frame', name: 'Divider space', w: width, h: lineWidth, children: [
            { type: 'line', name: 'Row divider ' + (index + 1), length: width, stroke: { color: lineColor, width: lineWidth } }
          ]
        });
      }
      return stack('Table', children, { direction: 'column', sizing: { w: 'fixed', h: 'hug' }, w: width, radius: token('radiusCard', 0) });
    }
    case 'list': {
      const p = parts.list.strict().parse(data);
      return buildList(p, { body, ink, muted, line }, input.w ?? p.w ?? parentWidth);
    }
    case 'bar-chart':
    case 'line-chart': {
      const chart = key === 'bar-chart' ? parts['bar-chart'] : parts['line-chart'];
      const parsed = chart.strict().parse(data);
      const p = { ...parsed, w: input.w ?? parsed.w ?? parentWidth, h: input.h ?? parsed.h ?? defaultChartHeight };
      const highlight = 'highlight' in p ? p.highlight : undefined;
      if (p.labels.length !== p.values.length || (typeof highlight === 'number' && highlight >= p.values.length)) throw new Error('차트 값, 라벨, 강조 인덱스를 확인하세요.');
      if (p.w < 100 || p.h < 72) throw new Error('차트 너비는 100px 이상, 높이는 72px 이상이어야 합니다.');
      const min = Math.min(0, ...p.values, ...p.ticks), max = Math.max(0, ...p.values, ...p.ticks);
      const left = 48, top = 12, w = p.w - left - 12, h = p.h - top - 29;
      const step = w / p.values.length;
      const y = (/** @type {number} */ value) => top + (max - value) / (max - min || 1) * h;
      /** @type {PartNode[]} */
      const children = p.ticks.flatMap(tick => [rect('Grid line', w, 1, line, { x: left, y: y(tick) }),
        text(String(tick), { x: 0, y: y(tick) - 7, w: left - 8, size: 11, color: muted, align: 'right' })]);
      if (key === 'bar-chart') {
        const barWidth = Math.min(step * 0.62, 48);
        p.values.forEach((value, i) => children.push(rect('Bar ' + p.labels[i], barWidth, Math.abs(y(value) - y(0)),
          highlight === undefined || highlight === i ? accent : muted, { x: left + step * (i + 0.5) - barWidth / 2, y: Math.min(y(value), y(0)) })));
      } else {
        const points = p.values.map((value, i) => (step * (i + 0.5)) + ',' + (y(value) - top)).join(' ');
        children.push({ type: 'svg', name: 'Trend', x: left, y: top, w, h, color: accent,
          markup: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' ' + h +
            '"><polyline points="' + points + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>' });
        p.values.forEach((value, i) => children.push(rect('Point ' + p.labels[i], 5, 5, accent,
          { x: left + step * (i + 0.5) - 2.5, y: y(value) - 2.5, radius: 2.5 })));
      }
      p.labels.forEach((label, i) => children.push(text(label, { x: left + step * i,
        y: top + h + 8, w: step, size: 11, color: muted, align: 'center' })));
      return stack(key === 'bar-chart' ? 'Bar chart' : 'Line chart', [
        { type: 'frame', name: 'Plot', layout: 'free', w: p.w, h: p.h, children }
      ], { w: p.w, h: p.h, sizing: { w: 'fixed', h: 'fixed' } });
    }
    case 'status-bar': {
      const p = parts['status-bar'].strict().parse(data);
      const [signal, wifi, battery] = doc.icons?.set === 'tabler' ? ['antenna-bars-5', 'wifi', 'battery-4'] :
        doc.icons?.set === 'ph' ? ['cell-signal-full', 'wifi-high', 'battery-full'] : ['signal', 'wifi', 'battery-full'];
      return stack('Status bar', [text(p.time, { weight: 600 }), stack('Indicators', [
        glyph(signal, ink, 16), glyph(wifi, ink, 16), glyph(battery, ink, 20)
      ], { gap: 5 })], { w: input.w ?? parentWidth, h: input.h ?? statusBarHeight, padding: [0, 16], justify: 'space-between',
        sizing: { w: 'fixed', h: 'fixed' } });
    }
    case 'tab-bar': {
      const p = parts['tab-bar'].strict().parse(data);
      if (p.active >= p.items.length) throw new Error('active가 탭 범위를 벗어났습니다.');
      /** @type {NonNullable<SceneNode['stroke']>} */
      const stroke = { color: line, width: 1, sides: ['top'] };
      return stack('하단 탐색', p.items.map((item, i) => {
        const fill = i === p.active ? accent : muted;
        return stack(partName(item.label, '탐색 링크'), [glyph(item.icon, fill), text(item.label, { size: 12, color: fill, align: 'center', sizing: { w: 'fill' } })],
          { role: 'link', link: item.link, selected: i === p.active, direction: 'column', gap: 4, justify: 'center', sizing: { w: 'fill', h: 'fill' } });
      }), { w: input.w ?? parentWidth, h: Math.max(48 + stroke.width, input.h ?? tabBarHeight), fill: '#ffffff', stroke,
        role: 'nav', sizing: { w: 'fixed', h: 'fixed' } });
    }
    case 'phone-frame': {
      const p = parts['phone-frame'].strict().parse(data);
      return stack('Phone frame', [{ type: 'frame', name: 'Screen', layout: 'free', clip: true, radius: 17,
        sizing: { w: 'fill', h: 'fill' } }], { fill: page, stroke: { color: ink, width: 3 }, radius: 24, padding: 8, clip: true,
        w: input.w ?? p.w ?? phoneWidth, h: input.h ?? p.h ?? phoneHeight, sizing: { w: 'fixed', h: 'fixed' } });
    }
  }
}
