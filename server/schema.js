import { z } from 'zod';
import { layoutRules, nodeRoles, nodeStates } from '../core/scene.js';

export const number = z.number().min(-65536).max(65536);
export const positive = number.gt(0);
const dimension = number.min(0);
const short = z.string().trim().min(1).max(160);
export const id = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
export const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const preset = z.enum(['mobile', 'tablet', 'desktop', 'desktop-wide']);
const tokenName = z.string().regex(/^[\p{L}\p{N}_-]{1,80}$/u).refine(name => name !== '__proto__');
const length = z.union([dimension, z.string().regex(/^\$[\p{L}\p{N}_-]{1,80}$/u)]);
export const point = z.object({ x: number, y: number }).strict();
export const box = point.extend({ w: positive, h: positive });
export const grid = z.object({
  columns: z.number().int().min(1).max(96), gutter: dimension, margin: dimension
}).strict();
export const unit = z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(8)]).describe('배치 단위(px). 기본값 4.');
export const layoutRule = z.enum(layoutRules);
const tokenSet = z.object({ colors: z.record(tokenName, hex).optional(), numbers: z.record(tokenName, dimension).optional(),
  unit: unit.optional() }).strict();
export const tokens = tokenSet.extend({ fonts: z.array(short).max(50).optional() });
export const color = z.string().min(1).max(160).describe('CSS 색상 또는 $색상 토큰.');
const fraction = z.number().min(0).max(1);
const stops = z.array(z.object({ at: fraction, color }).strict()).min(2).max(64)
  .refine(items => items.every((stop, i) => i === 0 || stop.at >= items[i - 1].at), '색상 지점은 at 순서로 입력하세요.');
const fill = z.union([color, z.discriminatedUnion('type', [
  z.object({ type: z.literal('linear'), angle: number, stops }).strict(),
  z.object({ type: z.literal('radial'), cx: fraction, cy: fraction, r: fraction, stops }).strict()
])]);
const padding = z.union([
  length, z.tuple([length, length]), z.tuple([length, length, length, length]),
  z.object({ top: length, right: length, bottom: length, left: length }).strict()
]);
export const font = short;
const textAlign = z.enum(['left', 'center', 'right', 'start', 'end']);
const align = z.enum(['start', 'center', 'end', 'stretch']);
const justify = z.enum(['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly']);
const sizing = z.enum(['fixed', 'hug', 'fill']);
export const rotation = number.meta({ description: '상자 가운데를 기준으로 시계 방향 회전(도).', default: 0 });
/** @param {number} max */
const distance = max => z.number().min(-max).max(max);
const boost = z.number().min(0).max(20);
const reverse = z.boolean().default(false);
/** @param {number} max */
const axes = max => ({ x: distance(max).default(0), y: distance(max).default(0) });
/** @param {{x:number,y:number}} value */
const moves = ({ x, y }) => x !== 0 || y !== 0;
const needsDistance = 'x, y 중 하나는 0이 아니어야 합니다.';
export const motion = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('spin'), turn: z.number().min(0.2).max(600).default(8), boost: boost.default(4), reverse }),
  z.strictObject({ type: z.literal('pump'), ...axes(2000), beat: z.number().min(0.1).max(60).default(0.9),
    boost: boost.default(3) }).refine(moves, needsDistance),
  z.strictObject({ type: z.literal('marquee'), speed: z.number().min(1).max(2000).default(60), boost: boost.default(3), reverse }),
  z.strictObject({ type: z.literal('parallax'), ...axes(400) }).refine(moves, needsDistance),
  z.strictObject({ type: z.literal('scrub'), rotate: distance(3600), x: distance(4000), y: distance(4000),
    scale: z.number().min(0.1).max(10) }).partial({ rotate: true, x: true, y: true, scale: true })
    .refine(value => Object.keys(value).length > 1, 'rotate, x, y, scale 중 하나 이상을 입력하세요.'),
  z.strictObject({ type: z.literal('reveal'), from: z.enum(['bottom','top','left','right','center','fade']).default('bottom'),
    duration: z.number().min(0.1).max(5).default(0.7) }),
  z.strictObject({ type: z.literal('pointer'), ...axes(64) }).refine(moves, needsDistance),
  z.strictObject({ type: z.literal('swap'), duration: z.number().min(0.05).max(3).default(0.3) }),
  z.strictObject({ type: z.literal('compare'), value: z.number().min(0).max(100).default(50) })
]).nullable().describe('눌러 보기와 HTML에서 재생할 움직임. null로 지웁니다. 범위와 조건은 get_guide({ topic: "effects" })를 참고하세요.');
export const layoutIgnore = z.array(layoutRule).max(layoutRules.length).describe('이 노드를 제외할 정렬 검사 규칙.');
export const nodeLink = z.union([
  z.object({ frame: id }).strict(), z.object({ url: z.url({ protocol: /^https?$/ }) }).strict()
]).describe('이동할 루트 프레임 {frame} 또는 HTTP(S) 주소 {url}.');
const statePaint = z.object({
  fill, stroke: z.union([color, z.object({ color, width: dimension,
    sides: z.array(z.enum(['top', 'right', 'bottom', 'left'])).optional(),
    dash: z.tuple([positive, positive]).optional() }).strict()]),
  color, opacity: fraction
}).partial().strict();
const stateAppearance = statePaint.catchall(statePaint)
  .refine(value => Object.keys(value).every(key => Object.hasOwn(statePaint.shape, key) || /^child:.+/u.test(key)),
    '상태에는 보이는 속성과 child:<이름>을 입력하세요.');
export const interactionProps = {
  role: z.enum(nodeRoles).nullable().describe('HTML 요소와 조작 방식을 정하는 역할.'),
  link: nodeLink.nullable(),
  states: z.partialRecord(z.enum(nodeStates), stateAppearance).nullable()
    .describe('hover, pressed, focus, disabled, checked, selected의 fill·stroke·color·opacity. child:<이름>으로 직접 자식을 지정.'),
  label: z.string().max(4000).describe('접근성 이름.'),
  placeholder: z.string().max(4000).describe('값을 비웠을 때 표시할 안내 문구.'),
  value: z.string().max(4000).describe('입력 칸의 초기 값.'),
  inputType: z.enum(['text','email','password','search','tel','url','number','date','datetime-local','month','time','week','color','range','file'])
    .describe('입력 칸의 HTML 유형. 기본값 text.'),
  checked: z.boolean().describe('체크박스 또는 스위치의 초기 상태.'),
  selected: z.boolean().describe('탭의 초기 선택 상태.'),
  disabled: z.boolean().describe('조작을 막습니다.'),
  alt: z.string().max(4000).describe('이미지 대체 문구.'),
  level: z.number().int().min(1).max(6).describe('제목의 수준. 기본값 1.')
};
const common = z.object({
  ...interactionProps,
  name: short.describe('레이어 이름. 기본값은 노드 종류.'),
  x: number.meta({ description: '부모 왼쪽 기준 px.', default: 0 }),
  y: number.meta({ description: '부모 위쪽 기준 px.', default: 0 }),
  w: positive.meta({ description: '너비(px).', default: 100 }), h: positive.meta({ description: '높이(px).', default: 100 }),
  opacity: z.number().min(0).max(1).meta({ description: '불투명도.', default: 1 }),
  visible: z.boolean().meta({ description: '레이어 표시 여부.', default: true }),
  rotation,
  motion,
  layoutIgnore,
  col: z.number().int().min(1).describe('루트 격자의 시작 열. span과 함께 지정.'),
  span: z.number().int().min(1).describe('루트 격자에서 차지하는 열 수.'),
  sizing: z.object({ w: sizing.optional(), h: sizing.optional() }).strict()
    .meta({ description: '스택에서 축별 고정, 내용 맞춤, 채움.', default: { w: 'fixed', h: 'fixed' } }),
  constraints: z.object({ h: z.enum(['left', 'right', 'center', 'stretch']).optional(),
    v: z.enum(['top', 'bottom', 'center', 'stretch']).optional() }).strict()
    .meta({ description: '자유 배치에서 부모가 바뀔 때 가로·세로 고정 기준.', default: { h: 'left', v: 'top' } })
});
const shapes = {
  fill: fill.meta({ description: '면 색상, $색상 토큰 또는 그라데이션. linear는 angle, radial은 cx·cy·r(0~1), stops는 [{at, color}].', default: 'transparent' }),
  stroke: z.object({ color, width: dimension }).strict().describe('테두리 색상과 두께(px).'),
  radius: length.meta({ description: '모서리 반경(px) 또는 $숫자 토큰.', default: 0 })
};
const dash = z.tuple([positive, positive]).describe('반복하는 선 길이와 틈 길이(px).');
const borderedShapes = {
  ...shapes,
  stroke: shapes.stroke.extend({ dash: dash.optional(),
    sides: z.array(z.enum(['top', 'right', 'bottom', 'left'])).max(4).optional().describe('테두리를 그릴 변. 기본값은 네 변.') })
    .describe('테두리 color, width, 선택적 sides와 dash.'),
  radius: z.union([length, z.tuple([dimension, dimension, dimension, dimension])])
    .meta({ description: '모서리 반경(px), $숫자 토큰 또는 [왼위, 오른위, 오른아래, 왼아래].', default: 0 })
};
export const nodeProps = {
  frame: common.extend({
    ...borderedShapes, clip: z.boolean().meta({ description: '프레임 밖의 내용 자르기.', default: false }),
    layout: z.enum(['free', 'stack']).meta({ description: '자유 배치 또는 플렉스 스택.', default: 'free' }),
    direction: z.enum(['row', 'column']).meta({ description: '스택 주축 방향.', default: 'row' }),
    gap: length.meta({ description: '스택 자식 사이의 간격.', default: 0 }),
    padding: padding.meta({ description: '스택 안쪽 여백. 한 값, 두 값, 네 값 또는 방향별 객체.', default: 0 }),
    align: align.meta({ description: '스택의 교차축 정렬.', default: 'start' }),
    justify: justify.meta({ description: '스택의 주축 정렬.', default: 'start' }),
    grid: grid.describe('루트 프레임의 열 격자.')
  }).partial().strict(),
  rect: common.extend(borderedShapes).partial().strict(),
  ellipse: common.extend(shapes).partial().strict(),
  line: common.extend({ ...shapes, h: positive.describe('기존 w, h 방식의 선 높이(px).'),
    stroke: shapes.stroke.extend({ width: positive, dash: dash.optional() }).describe('선의 color, width(px), 선택적 dash.'),
    x1: number.describe('시작점 x(px).'), y1: number.describe('시작점 y(px).'),
    x2: number.describe('끝점 x(px).'), y2: number.describe('끝점 y(px).'),
    length: positive.describe('x, y에서 방향을 따라 잰 길이(px).'),
    direction: z.enum(['horizontal', 'vertical']).describe('length 방식의 방향. 기본값 horizontal.'),
    fill: fill.meta({ description: '선 색상, $색상 토큰 또는 그라데이션.', default: '#171717' }) }).partial().strict(),
  image: common.extend({ asset: z.string().regex(/^[\w.-]{1,160}\.(png|jpe?g|webp)$/i).describe('문서 에셋 파일명.'),
    fit: z.enum(['cover', 'contain']).meta({ description: '이미지 비율을 유지하며 채우거나 맞춤.', default: 'cover' }), radius: shapes.radius,
    fromSample: box.describe('시안에서 자를 영역. 루트 프레임의 CSS px 좌표.') }).partial().strict(),
  icon: common.extend({ w: common.shape.w.meta({ default: 24 }), h: common.shape.h.meta({ default: 24 }),
    name: short.describe('아이콘 세트 안의 아이콘 이름.'), color,
    strokeWidth: dimension.describe('지원하는 아이콘의 선 두께.'), set: id.meta({ description: '아이콘 세트 ID.', default: 'lucide' }) }).partial().strict(),
  svg: common.extend({ color, markup: z.string().min(1).max(250000).describe('인라인 SVG 마크업.') }).partial().strict(),
  text: common.omit({ h: true }).extend({
    w: z.union([positive, z.literal('auto')]).meta({ description: '너비(px) 또는 내용에 맞추는 auto.', default: 'auto' }),
    sizing: common.shape.sizing.meta({ default: { w: 'hug', h: 'hug' } }),
    text: z.string().max(20000).meta({ description: '렌더할 문자열.', default: '' }),
    font: font.meta({ description: '로컬 글꼴 이름.', default: 'Pretendard' }),
    size: positive.max(2048).meta({ description: '글꼴 크기(px).', default: 16 }),
    weight: z.number().int().min(1).max(1000).meta({ description: '글꼴 굵기.', default: 400 }),
    lineHeight: positive.describe('줄 높이(px). 기본값은 글꼴 크기의 1.2배.'),
    letterSpacing: number.meta({ description: '글자 사이 간격(px).', default: 0 }), color,
    wordBreak: z.enum(['keep-all', 'normal']).describe('줄바꿈 방식. 새 문서는 keep-all, 기존 문서는 normal이 기본입니다.'),
    fontVariantNumeric: z.literal('tabular-nums').describe('글꼴을 유지하면서 숫자의 자릿수 폭을 맞춥니다.'),
    decoration: z.enum(['none', 'underline', 'line-through']).meta({ description: '글자의 밑줄 또는 취소선.', default: 'none' }),
    decorationColor: color.describe('밑줄 또는 취소선의 색. 생략하면 글자색.'),
    underlineOffset: number.describe('기본 글자 밑줄 위치의 간격(px).'),
    align: textAlign.meta({ description: '고정 너비 상자 안에서 글자 정렬.', default: 'left' }),
    anchor: z.enum(['box', 'ink']).meta({ description: '상자 또는 실제 글자 잉크를 위치 기준으로 사용.', default: 'box' })
  }).partial().strict()
};
export const kind = z.enum(['frame', 'text', 'rect', 'ellipse', 'line', 'image', 'icon', 'svg']);
export const reference = z.string().regex(/^\$?[a-zA-Z0-9_-]{1,80}$/).describe('노드 ID 또는 같은 묶음에서 만든 $ref.');
export const imagePath = z.string().min(1).describe('가져올 로컬 PNG, JPG 또는 WebP 파일 경로.');
export const instanceInput = z.object({
  ...z.object(interactionProps).partial().shape,
  component: short.describe('복제할 컴포넌트 이름 또는 ID.'),
  overrides: z.record(z.string(), z.unknown()).optional().describe('컴포넌트에 등록된 속성의 재정의 값.'),
  name: common.shape.name.optional(), x: common.shape.x.optional(), y: common.shape.y.optional(),
  rotation: rotation.optional(), layoutIgnore: layoutIgnore.optional(), motion: motion.optional(),
  w: positive.optional().describe('인스턴스 너비(px).'), h: positive.optional().describe('인스턴스 높이(px).')
}).strict();
export const operation = z.discriminatedUnion('op', [
  z.object({ op: z.literal('create').describe('노드를 추가합니다.'), ref: id.optional().describe('이 묶음에서 $ref로 가리킬 임시 이름.'),
    node: z.object({ type: z.union([kind, z.enum(['part', 'instance'])]), parent: reference.optional() }).passthrough().describe('생성할 노드와 속성.') }).strict(),
  z.object({ op: z.literal('update').describe('지정한 노드의 속성을 고칩니다.'), id: reference,
    props: z.record(z.string(), z.unknown()).describe('바꿀 속성. 대상 노드 종류의 스키마를 따릅니다.') }).strict(),
  z.object({ op: z.literal('delete').describe('지정한 노드와 그 자식을 삭제합니다.'), id: reference }).strict(),
  z.object({ op: z.literal('move').describe('부모나 형제 사이 순서를 바꿉니다.'), id: reference, parent: reference.optional(),
    index: z.number().int().min(0).describe('새 부모의 자식 배열 인덱스. 0부터 시작.') }).strict(),
  z.object({ op: z.literal('tokens').describe('문서 토큰을 추가하거나 갱신합니다.'), set: tokenSet.describe('colors와 numbers의 이름별 값, 이후 조작에 적용할 unit.') }).strict()
]);
