import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { box, font, grid, hex, id, layoutRule, number, point, positive, preset, tokens, unit } from './schema.js';
import { OperationError } from './operations.js';
import { searchIcons } from './icons.js';
import { searchFonts } from './fonts.js';
import { detectSampleFrames } from './detect.js';
import { nodesGuide, operationItem } from './node-guide.js';
import { listPromptTemplates } from './kits.js';
import { mingPromptFields } from './ming.js';
import { effectFilters, effectsPromptFields } from './effects.js';
import { preparePart, preparePartFields } from './prepare-part.js';

/** @typedef {Awaited<ReturnType<typeof import('./store.js').openStore>>} Store */
/** @typedef {ReturnType<typeof import('./service.js').makeService>} Service */
/** @typedef {import('@modelcontextprotocol/sdk/types.js').CallToolResult} ToolResult */

const defaultGuide = fileURLToPath(new URL('./guide/', import.meta.url));
const guideOrder = new Map(['start', 'measure', 'structure', 'kit'].map((topic, i) => [topic, i]));
/** @param {{png:Buffer} & Record<string,unknown>} result @returns {ToolResult} */
function image({ png, ...output }) {
  return { structuredContent: output, content: [{ type: 'text', text: JSON.stringify(output) },
    { type: 'image', mimeType: 'image/png', data: png.toString('base64') }] };
}
/** @param {string} value @returns {ToolResult} */
const text = value => ({ content: [{ type: 'text', text: value }] });
/** @param {Record<string,unknown>} output @returns {ToolResult} */
const json = output => ({ ...text(JSON.stringify(output)), structuredContent: output });

/** @param {Store} store @param {Service} service @param {string} guideDir */
function createMcp(store, service, guideDir) {
  const server = new McpServer({ name: '싱스탈트', version: '0.1.0' });
  const document = id.describe('create_document에서 반환한 문서 ID');
  const state = z.enum(['live', 'done']).optional();
  const frame = id.optional().describe('루트 프레임 ID. 생략하면 첫 프레임입니다.');
  const frameInput = { name: z.string().trim().min(1).max(160), preset: preset.optional(),
    width: positive.optional(), height: positive.optional(), grid: grid.optional() };
  /** @template {z.ZodRawShape} Shape
   * @param {string} name @param {string} description @param {Shape} shape
   * @param {(args:z.output<z.ZodObject<Shape>>)=>ToolResult|Promise<ToolResult>} handler */
  function tool(name, description, shape, handler) {
    const inputSchema = z.object(shape).strict();
    server.registerTool(name, { description, inputSchema: /** @type {z.ZodRawShape} */ (shape) }, async raw => {
      try {
        const args = inputSchema.parse(raw);
        return await service.serial(async () => {
          if ('document' in shape && 'document' in args && typeof args.document === 'string') {
            await service.recordToolCall(store.get(args.document));
          }
          return handler(args);
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const index = error instanceof OperationError ? error.index : undefined;
        return { ...json({ error: message, ...(index === undefined ? {} : { index }) }), isError: true };
      }
    });
  }

  tool('get_guide', '작업 가이드를 읽습니다.', { topic: z.string().optional() }, async ({ topic = 'start' }) => {
    const topics = (await readdir(guideDir, { withFileTypes: true }))
      .filter(entry => entry.isFile() && entry.name.endsWith('.md'))
      .map(entry => entry.name.slice(0, -3))
      .sort((a, b) => (guideOrder.get(a) ?? guideOrder.size) - (guideOrder.get(b) ?? guideOrder.size) || a.localeCompare(b));
    if (!topics.includes('nodes')) topics.push('nodes');
    if (!topics.includes(topic)) throw new Error('가이드 주제를 찾을 수 없습니다. ' + topic + ' · 사용 가능: ' + topics.join(', '));
    const guide = topic === 'nodes' ? nodesGuide() : await readFile(join(guideDir, topic + '.md'), 'utf8');
    return { ...text(guide), structuredContent: { topics } };
  });
  tool('create_document', '편집 문서와 루트 프레임을 만듭니다. 문서는 라이브로 시작합니다.', {
    ...frameInput, tokens: tokens.optional(), unit: unit.optional(), kit: id.optional(), state
  }, async args => json(await service.createDocument(args)));
  tool('create_frame', '문서 무대에 루트 프레임을 추가합니다.', {
    document, ...frameInput, x: number.optional(), y: number.optional()
  }, async args => json(await service.createFrame(store.get(args.document), args)));
  tool('list_documents', '로컬 문서 목록을 읽습니다.', {}, async () => json({ documents: await service.listDocuments() }));
  tool('set_sample', 'PNG, JPG 또는 WebP 시안을 등록합니다.', {
    document, frame, path: z.string().min(1), region: box.optional()
  }, async args => json(await service.setSample(store.get(args.document), args.path, args.frame, args.region)));
  tool('sample_colors', '시안 좌표의 5×5 중앙값과 영역의 대표 색을 읽습니다.', {
    document, frame, points: z.array(point).max(200).optional(), regions: z.array(box).max(100).optional()
  }, async args => json(await service.sampleColors(store.get(args.document), args.points ?? [], args.regions ?? [], args.frame)));
  tool('sample_bounds', '시안 영역에서 배경과 다른 잉크 경계와 덩어리를 찾습니다.', {
    document, frame, region: box, background: hex.optional(), tolerance: number.min(0).max(442).optional()
  }, async args => json(await service.sampleBounds(store.get(args.document), args.region, args.background, args.tolerance ?? 12, args.frame)));
  tool('sample_shapes', '시안 영역의 사각형과 선을 잽니다.', {
    document, frame, region: box, minSize: positive.optional().describe('최소 변 길이(px). 선은 길이에 적용합니다. 기본값 6.')
  }, async args => json(await service.sampleShapes(store.get(args.document), args.region, args.minSize ?? 6, args.frame)));
  tool('sample_table', '시안 표의 행 경계, 열 정렬, 칸 잉크, 구분선을 프레임 CSS px로 잽니다. 응답을 table의 layout으로 사용할 수 있습니다.', {
    document, frame, region: box
  }, async args => json(await service.sampleTable(store.get(args.document), args.region, args.frame)));
  tool('fit_text', '목표 잉크 크기에 맞는 글자 크기와 자간을 찾습니다.', {
    document, frame, region: box.optional(), text: z.string().min(1).max(20000), font, weight: z.number().int().min(1).max(1000).optional(),
    weights: z.array(z.number().int().min(1).max(1000)).min(1).max(50).optional(),
    inkHeight: positive.optional(), inkWidth: positive.optional(), letterSpacing: number.optional()
  }, async args => {
    if (!args.region && args.inkHeight === undefined && args.inkWidth === undefined) throw new Error('region, inkHeight 또는 inkWidth가 필요합니다.');
    return json(await service.fitText(store.get(args.document), args, args.frame));
  });
  tool('apply_ops', '최대 40개의 조작을 한 묶음으로 검증하고 적용합니다. 노드에 motion을 지정할 수 있습니다.', {
    document, ops: z.array(operationItem()).min(1).max(40).describe('create, update, delete, move, tokens 조작. 상세 참조는 get_guide({ topic: "nodes" }).'),
    label: z.string().max(160).optional()
  }, async args => json(await service.applyOps(store.get(args.document), args.ops, args.label)));
  const ids = z.array(id).min(1).max(200).describe('함께 조작할 노드 ID.');
  tool('align', '선택, 부모 또는 기준 노드의 정렬선에 맞춥니다.', {
    document, ids, edge: z.enum(['left', 'right', 'top', 'bottom', 'centerX', 'centerY']),
    to: id.optional().describe('selection(기본값), parent 또는 기준 노드 ID.'),
    by: z.enum(['box', 'ink']).optional()
  }, async args => json(await service.arrange(store.get(args.document), { kind: 'align', ...args })));
  tool('distribute', '노드 사이 간격을 고르게 나눕니다.', {
    document, ids: ids.min(2), axis: z.enum(['x', 'y']), gap: number.min(0).optional(),
    by: z.enum(['box', 'ink']).optional()
  }, async args => json(await service.arrange(store.get(args.document), { kind: 'distribute', ...args })));
  tool('match_size', '너비나 높이를 기준 노드 또는 가장 흔한 크기로 맞춥니다.', {
    document, ids, w: z.boolean().optional(), h: z.boolean().optional(), to: id.optional()
  }, async args => json(await service.arrange(store.get(args.document), { kind: 'match_size', ...args })));
  tool('check_layout', '프레임의 정렬, 간격, 크기, 색상과 텍스트 경고를 검사합니다.', {
    document, frame, fix: z.boolean().optional(), rules: z.array(layoutRule).optional()
  }, async args => json(await service.checkLayout(store.get(args.document), args)));
  tool('wrap_in_stack', '현재 위치와 간격을 재고 같은 부모의 노드를 스택으로 묶습니다.', {
    document, ids: z.array(id).min(2).max(200), name: frameInput.name.optional(),
    direction: z.enum(['row', 'column']).optional(), tolerance: number.min(0).optional()
  }, async args => json(await service.wrapInStack(store.get(args.document), args)));
  tool('get_tree', '움직임을 포함한 장면의 속성을 들여쓴 텍스트로 읽습니다.', {
    document, frame: id.optional().describe('하위 트리를 읽을 루트 프레임. 생략하면 모든 프레임을 읽습니다.'),
    node: id.optional(), depth: z.number().int().min(0).optional()
  }, async args => text(await service.getTree(store.get(args.document), args.node, args.depth ?? Infinity, args.frame)));
  tool('screenshot', '측정 기준 렌더러의 PNG를 반환합니다.', {
    document, frame, region: box.optional(), scale: positive.max(8).optional(), overlaySample: z.number().min(0).max(1).optional()
  }, async args => {
    const { png, ...output } = await service.screenshot(store.get(args.document), args.region, args.scale ?? 1, args.overlaySample, args.frame);
    return { structuredContent: output, content: [{ type: 'text', text: JSON.stringify(output) },
      { type: 'image', mimeType: 'image/png', data: png.toString('base64') }] };
  });
  tool('compare', '시안과 렌더의 전체 및 12×8 칸별 픽셀 불일치를 계산합니다.', {
    document, frame, region: box.optional().describe('선택 영역의 불일치를 regionMismatch에 함께 반환합니다.'),
    tolerance: number.min(0).max(442).optional().describe('약하게 흐린 이미지의 RGB 거리 임계값. 기본값 42.')
  }, async args => json(await service.compare(store.get(args.document), args.frame, args.tolerance, args.region)));
  tool('set_status', '뷰어에 80자 이내 상태 글을 표시합니다. text 또는 state 중 하나가 필요합니다. 작업을 마치면 `state: "done"`으로 알립니다. 그때 보는 사람에게 다시 보기가 열립니다.', {
    document, state, text: z.string().refine(value => Array.from(value).length <= 80, '상태는 80자 이내여야 합니다.').optional()
  }, async args => json(await service.setStatus(store.get(args.document), args.text, args.state)));
  tool('undo', '마지막 조작 묶음을 취소합니다.', {
    document, batches: z.number().int().min(1).optional()
  }, async args => json(await service.undo(store.get(args.document), args.batches ?? 1)));
  tool('export_html', '장면을 로컬 에셋과 함께 HTML로 내보냅니다. 노드의 움직임은 브라우저에서 재생됩니다.', {
    document, frame: id.optional().describe('루트 프레임 ID. 생략하면 모든 프레임을 내보냅니다.')
  }, async args => json(await service.exportHtml(store.get(args.document), args.frame)));
  const htmlPath = z.string().trim().min(1);
  tool('export_pptx', '캔버스 프레임 또는 로컬 HTML을 편집 가능한 PowerPoint 슬라이드로 내보냅니다.', {
    document:document.optional(), frames:z.array(id).min(1).optional().describe('슬라이드 순서대로 지정한 루트 프레임 ID'),
    fit:z.enum(['natural','scale']).optional(),
    html:z.union([htmlPath,z.array(htmlPath).min(1)]).optional().describe('로컬 HTML 경로. 여러 장은 배열로 지정합니다.'),
    width:z.number().int().min(1).max(8192).optional(), height:z.number().int().min(1).max(8192).optional(),
    out:htmlPath.optional().describe('HTML 모드의 출력 PPTX 경로')
  }, async args => {
    const { document, frames, fit, html, width, height, out } = args;
    if (document && html === undefined && width === undefined && height === undefined && out === undefined) {
      return json(await service.exportPptx(store.get(document),frames,fit));
    }
    if (!document && html && width && height && frames === undefined && fit === undefined) {
      return json(await service.exportHtmlPptx(html,width,height,out));
    }
    throw new Error('문서 ID 또는 로컬 HTML 경로와 너비·높이를 지정하세요.');
  });
  const queryText = z.string().max(160);
  const iconItem = z.object({ set: id, name: queryText.min(1) });
  tool('search_icons', '아이콘 세트의 이름과 태그를 검색합니다.', {
    query: queryText, sets: z.array(id).min(1).max(7).optional(),
    kind: z.enum(['icons','logos','emoji','flags']).optional(), limit: z.number().int().min(1).max(60).optional()
  }, args => json({ icons: searchIcons(args) }));
  tool('preview_icons', '아이콘을 이름과 함께 PNG 격자로 그립니다.', {
    items: z.array(iconItem).min(1).max(48), size: z.number().int().min(8).max(160).optional(), color: hex.optional()
  }, async args => image(await service.previewIcons(args.items, args.size ?? 40, args.color ?? '#14201b')));
  tool('search_fonts', '로컬 글꼴의 이름, 문자, 분류와 태그를 검색합니다.', {
    query: queryText.optional(), script: queryText.optional(), class: queryText.optional(), tags: z.array(queryText).max(20).optional(),
    installed: z.boolean().optional().describe('true이면 이 PC의 시스템 글꼴만 반환합니다.')
  }, async args => json({ fonts: await searchFonts(args) }));
  tool('preview_fonts', '같은 문구를 후보 글꼴로 그린 PNG와 칸 폭에 따른 측정값을 돌려줍니다.', {
    document: document.optional(), text: z.string().min(1).max(512), fonts: z.array(z.object({
      font, weight: z.number().int().min(1).max(1000).optional()
    })).min(1).max(12), size: positive.max(128).optional(),
    width: positive.optional(), maxLines: z.number().int().positive().optional(),
    lineHeight: positive.optional(), letterSpacing: number.optional()
  }, async ({ document, text, fonts, size = 28, ...options }) =>
    image(await service.previewFonts(text, fonts, size, options, document === undefined ? undefined : store.get(document))));
  tool('define_component', '하위 트리를 재사용할 컴포넌트로 등록합니다.', {
    document, node: id, name: queryText.trim().min(1), props: z.array(z.object({ name: queryText.min(1), node: id,
      field: z.string().min(1).max(40) }).strict()).max(100).optional()
  }, async args => json(await service.defineComponent(store.get(args.document), args.node, args.name, args.props ?? [])));
  tool('detach_instance', '인스턴스를 편집 가능한 일반 노드로 풉니다.', {
    document, node: id
  }, async args => json(await service.detachInstance(store.get(args.document), args.node)));
  tool('list_kits', '설치된 디자인 키트를 나열합니다.', {}, () => json({ kits: service.listKits() }));
  tool('get_kit', '디자인 키트의 변수를 읽습니다.', { kit: id }, args => json(service.getKit(args.kit)));
  tool('list_effects', '화면에 넣을 수 있는 연출(겹쳐 놓기와 움직임)의 목록을 읽습니다.',
    effectFilters, args => json({ effects: service.listEffects(args) }));
  tool('get_effect', '연출의 시안 조건, 필요한 조각과 배치 방법을 읽습니다.',
    { id }, args => json(service.getEffect(args.id)));
  tool('prepare_part', '로컬 조각의 배경과 여백을 다듬고, PNG를 저장한 뒤 다시 만들 부분을 알려 줍니다.',
    preparePartFields, async args => json(await preparePart(args)));
  const promptText = z.string().max(20000);
  const imageSide = z.number().int().min(64).max(16384);
  tool('compose_sample_prompt', '디자인 키트로 시안 요청과 프레임 영역을 만듭니다. effects로 연출과 조각을 설계합니다. ming은 프레임마다 레이어 JSON을 만듭니다.', {
    kit: id, frames: z.array(z.object({ name: frameInput.name, preset: frameInput.preset, width: frameInput.width,
      height: frameInput.height }).strict()).min(1).max(32),
    product: promptText, copy: promptText.optional().describe('화면에 들어갈 내용입니다. ming 이외의 틀에서 필요합니다.'),
    imagery: promptText.optional(), notes: promptText.optional(),
    fonts: z.object({ display: font.optional(), body: font.optional(), mono: font.optional() }).strict().optional()
      .describe('시안 프롬프트에서 키트의 글꼴 역할별 기본값을 덮어씁니다.'),
    template: z.string().max(160).optional().describe('프롬프트 틀 id. 기본값 default. ming에서는 layers로 프레임별 배치를 지정합니다.'),
    concept: promptText.optional().describe('이 화면만의 시각적 아이디어 한두 문장.'),
    imageSize: z.union([z.string().regex(/^\d+[x×]\d+$/), z.object({ width: imageSide, height: imageSide }).strict()]).optional()
      .describe('이미지 크기입니다. ming은 quality와 프레임 비율에 따라 크기를 계산합니다.'),
    ...mingPromptFields,
    ...effectsPromptFields
  }, args => json(service.composeSamplePrompt(args.kit, args)));
  tool('list_prompt_templates', '현재 프롬프트 틀의 id와 첫 줄 설명을 읽습니다.', {}, () => json({ templates: listPromptTemplates() }));
  tool('detect_sample_frames', '이미지에서 배경과 다른 프레임 영역을 찾습니다.', {
    path: z.string().min(1), count: z.number().int().min(1).max(32), background: hex.optional(), aspect: z.number().positive().optional()
  }, async args => json(await detectSampleFrames(args.path, args.count, args.background, args.aspect)));
  tool('set_request', '캔버스만 보기에 160자 이내 요청을 표시합니다.', {
    document, text: z.string().refine(value => Array.from(value).length <= 160, '요청은 160자 이내여야 합니다.'),
    author: z.string().trim().max(80).optional()
  }, async args => json(await service.setRequest(store.get(args.document), args.text, args.author)));
  return server;
}

/** @param {Store} store @param {Service} service @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res
 * @param {string} [guideDir] */
export async function handleMcp(store, service, req, res, guideDir = defaultGuide) {
  if (req.method !== 'POST') {
    res.writeHead(405, { Allow: 'POST', 'Content-Type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null }));
    return;
  }
  const server = createMcp(store, service, guideDir);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  res.once('close', () => { void server.close(); });
  await transport.handleRequest(req, res);
}
