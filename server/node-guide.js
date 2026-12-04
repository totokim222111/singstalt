import { z } from 'zod';
import { imagePath, instanceInput, nodeProps, operation, reference } from './schema.js';
import { partCreate, partDimensions, partProps } from './parts.js';
import { mingLayer, mingPromptFields } from './ming.js';
import { effectsPromptFields, effectPlacement } from './effects.js';
import { preparePartFields } from './prepare-part.js';

/** @param {z.ZodType} schema */
function jsonSchema(schema) {
  const { $schema, ...output } = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });
  return output;
}

function propsByType() {
  return Object.fromEntries(Object.entries(nodeProps).map(([type, props]) => [type,
    type === 'image' ? nodeProps.image.extend({ path: imagePath.optional() }) : props]));
}

export function operationItem() {
  const [create, update, ...others] = operation.options;
  const parent = reference.optional();
  const kinds = propsByType();
  const regular = Object.entries(kinds).map(([type, props]) => props.extend({ type: z.literal(type), parent }));
  const part = Object.entries(partProps).map(([key, props]) => partCreate.extend({ type: z.literal('part'), parent,
    part: z.literal(key).describe('확장할 부품 종류.'), props: props.strict().optional().describe('이 부품의 입력값.') }));
  const instance = instanceInput.extend({ type: z.literal('instance'), parent });
  const createSchema = { ...jsonSchema(create), properties: { ...jsonSchema(create).properties,
    node: { anyOf: [...regular, ...part, instance].map(jsonSchema) } } };
  const updateSchema = { ...jsonSchema(update), properties: { ...jsonSchema(update).properties,
    props: { description: '대상 노드 종류에 해당하는 속성만 지정.', anyOf: Object.entries(kinds)
      .map(([type, props]) => ({ title: type, ...jsonSchema(props) })) } } };
  // Validate each operation inside applyOps so failures carry the batch index.
  return z.unknown().meta({ anyOf: [createSchema, updateSchema, ...others.map(jsonSchema)] });
}

/** @typedef {{type?:string,enum?:unknown[],const?:unknown,anyOf?:Field[],oneOf?:Field[],default?:unknown,description?:string,properties?:Record<string,Field>,items?:Field}} Field */
/** @param {Field} field @returns {string} */
function fieldType(field) {
  if (field.enum) return field.enum.map(value => JSON.stringify(value)).join(' / ');
  if (field.const !== undefined) return JSON.stringify(field.const);
  if (field.anyOf || field.oneOf) return (field.anyOf ?? field.oneOf ?? []).map(fieldType).join(' / ');
  return field.type === 'array' && field.items ? 'array<' + fieldType(field.items) + '>' : field.type ?? '값';
}

/** @param {z.ZodType} schema */
function describeFields(schema) {
  const { properties } = /** @type {Field} */ (jsonSchema(schema));
  return Object.entries(properties ?? {}).map(([key, field]) => '- `' + key + '` · ' + fieldType(field) + ' · ' +
    (field.default === undefined ? '기본값 없음' : JSON.stringify(field.default)) + ' · ' + (field.description ?? '입력값.'));
}

export function nodesGuide() {
  const examples = {
    create: { op: 'create', ref: 'shape', node: { type: 'rect', x: 20, y: 40, w: 96, h: 1 } },
    update: { op: 'update', id: '$shape', props: { fill: '#2F6F4F' } },
    delete: { op: 'delete', id: '$shape' }, move: { op: 'move', id: '$shape', parent: 'root', index: 0 },
    tokens: { op: 'tokens', set: { colors: { accent: '#2F6F4F' }, unit: 4 } }
  };
  const nodeExamples = { frame: { layout: 'stack' }, text: { text: '제목' }, rect: { fill: '#2F6F4F' },
    ellipse: { fill: '#2F6F4F' }, line: { length: 96, direction: 'horizontal', stroke: { color: '#2F6F4F', width: 1 } },
    image: { fromSample: { x: 0, y: 0, w: 80, h: 80 } },
    icon: { name: 'home' }, svg: { markup: '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>' },
    part: { part: 'status-bar' }, instance: { component: 'Card' } };
  const partExamples = { button: { label: '저장' }, input: { placeholder: '이름' }, switch: { on: true },
    tabs: { items: ['홈', '예약'], active: 0 }, table: { columns: [{ title: '이름' }], rows: [['우유']] },
    list: { rows: [{ left: '주유', right: '98,000원' }], w: 320 },
    'bar-chart': { values: [2], labels: ['월'], ticks: [0, 2] }, 'line-chart': { values: [2], labels: ['월'], ticks: [0, 2] },
    'status-bar': {}, 'tab-bar': { items: [{ icon: 'home', label: '홈' }], active: 0 }, 'phone-frame': {} };
  return ['# 노드와 조작', '같은 묶음에서 먼저 만든 노드는 `$ref`로 가리킵니다. `create.node.parent`를 생략하면 첫 프레임에 붙습니다.',
    '## 조작', ...operation.options.map(schema => {
      const op = schema.shape.op.value;
      return ['### ' + op, ...describeFields(schema), '`' + JSON.stringify(examples[op]) + '`'].join('\n');
    }), ['## 움직임', '노드와 컴포넌트 인스턴스에 `motion`을 하나씩 줍니다. `null`로 지웁니다.',
      '눌러 보기와 HTML에서만 재생됩니다. `marquee`는 프레임에, `swap`과 `compare`는 바로 앞 형제가 있는 노드에 줍니다.',
      '아홉 종류와 값의 범위는 `get_guide({ topic: "effects" })`에서 읽으세요.',
      '`' + JSON.stringify({ op: 'update', id: '$shape', props: { motion: { type: 'spin', turn: 8, boost: 4 } } }) + '`'].join('\n'),
    '## 노드', ...Object.entries({ ...propsByType(), part: partCreate, instance: instanceInput }).map(([type, props]) =>
      ['### ' + type, ...describeFields(props), '`' + JSON.stringify({ op: 'create', node: {
        type, ...nodeExamples[/** @type {keyof typeof nodeExamples} */ (type)] } }) + '`'].join('\n')),
    '## 부품', ...Object.entries(partProps).map(([key, props]) => {
      const part = /** @type {keyof typeof partProps} */ (key);
      return ['### ' + part, '기본 너비 × 높이 · ' + partDimensions[part].join(' × '), ...describeFields(props),
        '`' + JSON.stringify({ op: 'create', node: { type: 'part', part, props: partExamples[part] } }) + '`'].join('\n');
    }), ['## compose_sample_prompt', '`template: "ming"`은 프레임마다 이미지 크기와 레이어 JSON 프롬프트를 돌려줍니다.',
      ...describeFields(z.object({ ...mingPromptFields, ...effectsPromptFields })),
      '### layers의 항목', ...describeFields(mingLayer),
      '자세한 예시는 `get_guide({ topic: "ming" })`에서 읽으세요.',
      '### effects의 항목', ...describeFields(effectPlacement),
      '연출 목록은 `list_effects`, 필요한 조각과 배치 방법은 `get_effect`로 읽으세요.',
      '자세한 순서는 `get_guide({ topic: "effects" })`에서 읽으세요.',
      '## prepare_part', ...describeFields(z.object(preparePartFields))].join('\n')].join('\n\n') + '\n';
}
