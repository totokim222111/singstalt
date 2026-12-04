import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { startServer } from '../server/index.js';
import { call, callJson, connect } from './fixtures.js';

/** @typedef {{name:string,box:{x:number,y:number,w:number,h:number},description:string,colors:string[],relation?:string}} Layer */
/** @typedef {{template:string,prompts:Array<{frame:string,width:number,height:number,prompt:string,layers:number}>,settings:{steps:number,cfg:number},warnings:Array<{code:string, frame:string,layers:string[],text?:string}>}} MingResult */
/** @typedef {{document:{id:string},frame:{id:string}}} Created */

const screens = [{ name: '데스크톱', width: 1440, height: 900 }, { name: '홈', width: 390, height: 844 },
  { name: '와이드', width: 1280, height: 720 }];
/** @param {typeof screens[number]} frame @returns {Layer} */
const background = ({ width: w, height: h }) => ({ name: '배경', box: { x: 0, y: 0, w, h }, description: 'Solid background.', colors: ['$page'] });
/** @type {Layer} */
const headline = { name: '제목', box: { x: 48, y: 120, w: 648, h: 240 }, description: 'Bold headline "이번 달 원두는"', colors: ['$accent', '#abc'] };
const base = { kit: 'neutral', template: 'ming', product: 'Coffee subscription' };

test('Ming prompt at the MCP entry point', { timeout: 30_000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'singstalt-ming-'));
  /** @type {Awaited<ReturnType<typeof startServer>>|undefined} */
  let app;
  /** @type {Awaited<ReturnType<typeof connect>>|undefined} */
  let connection;
  t.after(async () => {
    try { await connection?.close(); }
    finally { try { await app?.close(); } finally { await rm(temp, { recursive: true, force: true }); } }
  });
  app = await startServer({ port: 0, dataDir: join(temp, 'data') });
  const client = connection = await connect(app.origin);
  /** @param {Record<string,unknown>} args */
  const compose = args => /** @type {Promise<MingResult>} */ (callJson(client, 'compose_sample_prompt', { ...base, ...args }));

  await t.test('G1, G3, G4, G6 · exact keys, coordinates, color and back-to-front order', async () => {
    const frames = screens.slice(0, 2);
    const result = await compose({ frames, layers: { [frames[0].name]: [background(frames[0]), headline], 1: [background(frames[1])] },
      concept: 'One strong headline.', notes: 'Extra   breathing room.', imagery: 'Use soft light.' });
    assert.equal(result.template, 'ming');
    assert.deepEqual(result.settings, { steps: 12, cfg: 1 });
    assert.deepEqual(result.warnings, []);
    assert.deepEqual(result.prompts.map(({ frame, layers }) => [frame, layers]), [[frames[0].name, 2], [frames[1].name, 1]]);
    const [desktop, mobile] = result.prompts.map(({ prompt }) => {
      const model = JSON.parse(prompt);
      assert.deepEqual(Object.keys(model).sort(), ['canvas_settings', 'layers']);
      assert.deepEqual(Object.keys(model.canvas_settings).sort(), ['ambient_lighting', 'aspect_ratio', 'image_style']);
      for (const layer of model.layers) assert.deepEqual(Object.keys(layer).sort(), ['color_specs', 'coordinates', 'description', 'hierarchy_and_relation']);
      return model;
    });
    assert.deepEqual(desktop.layers.map((/** @type {{description:string}} */ layer) => layer.description), ['Solid background.', headline.description]);
    assert.equal(desktop.layers[0].coordinates, 'cx: 0.500, cy: 0.500, w: 1.000, h: 1.000');
    assert.equal(desktop.layers[1].coordinates, 'cx: 0.258, cy: 0.267, w: 0.450, h: 0.267');
    assert.equal(desktop.layers[1].hierarchy_and_relation, 'Sits in the upper left of the canvas.');
    const kit = await /** @type {Promise<{colors:{accent:string}}>} */ (callJson(client, 'get_kit', { kit: base.kit }));
    assert.deepEqual(desktop.layers[1].color_specs, [kit.colors.accent.toUpperCase(), '#AABBCC']);
    assert.match(desktop.canvas_settings.image_style, /a desktop web page/);
    assert.match(desktop.canvas_settings.image_style, /One strong headline\..*Extra breathing room\./);
    assert.match(desktop.canvas_settings.ambient_lighting, /Use soft light\./);
    assert.match(mobile.canvas_settings.image_style, /one mobile app screen/);
    const custom = await compose({ frames: [frames[0]], layers: { 0: [background(frames[0])] }, screen: 'one checkout step' });
    assert.match(JSON.parse(custom.prompts[0].prompt).canvas_settings.image_style, /one checkout step/);
  });

  await t.test('G2 · both quality levels produce whole-frame sample PNG sizes', async s => {
    const layers = Object.fromEntries(screens.map(frame => [frame.name, [background(frame)]]));
    for (const quality of ['standard', 'high']) {
      const { prompts } = await compose({ frames: screens, layers, quality });
      const target = quality === 'standard' ? 1_600_000 : 4_000_000;
      const [minArea, maxArea] = quality === 'standard' ? [1_300_000, 1_900_000] : [3_400_000, 4_600_000];
      for (const [i, { frame: name, width, height, prompt }] of prompts.entries()) {
        const frame = screens[i], area = width * height;
        const aspect = frame.width / frame.height;
        const error = Math.abs((width / height) / aspect - 1);
        assert.equal(name, frame.name);
        assert(width % 16 === 0 && height % 16 === 0 && area >= minArea && area <= maxArea && error <= 0.010000001);
        const aspectText = JSON.parse(prompt).canvas_settings.aspect_ratio;
        const match = /^(\d+):(\d+), (\d+) × (\d+) px$/.exec(aspectText);
        assert(match);
        const [a, b, imageW, imageH] = match.slice(1).map(Number);
        assert.deepEqual([imageW, imageH, a / b], [width, height, width / height]);
        for (let factor = 2; factor <= Math.min(a, b); factor++) assert(a % factor || b % factor);
        // 크기 규칙: 넓이가 목표의 ±15% 안인 16의 배수 크기 가운데 비율 오차가 가장 작은 것, 같으면 넓이가 목표에 가까운 것.
        // 등록한 시안이 프레임에 밀려 보이지 않도록 넓이보다 비율을 먼저 본다. 그 범위의 모든 크기와 견준다.
        assert(area >= target * 0.85 && area <= target * 1.15 && error <= 0.003);
        const maxHeight = Math.sqrt(target * 1.15 / (aspect * 0.989));
        for (let h = 16; h <= maxHeight; h += 16) {
          for (let w = 16; w <= h * aspect * 1.011; w += 16) {
            const otherArea = w * h;
            if (otherArea < target * 0.85 || otherArea > target * 1.15) continue;
            const otherError = Math.abs((w / h) / aspect - 1);
            const closer = Math.abs(otherArea - target) < Math.abs(area - target);
            assert(otherError > error + 1e-9 || (Math.abs(otherError - error) <= 1e-9 && !closer), `${w}×${h} beats ${width}×${height}`);
          }
        }
        const path = join(temp, quality + '-' + i + '.png');
        await sharp({ create: { width, height, channels: 3, background: '#ffffff' } }).png().toFile(path);
        const created = await /** @type {Promise<Created>} */ (callJson(client, 'create_document', { ...frame, state: 'done' }));
        const accepted = await callJson(client, 'set_sample', { document: created.document.id, path });
        assert.deepEqual([accepted.width, accepted.height], [width, height]);
        s.diagnostic(`${quality} ${frame.width}×${frame.height} → ${width}×${height}, ${area} px², ${error * 100}%`);
      }
    }
  });

  await t.test('G5 · rejects the four invalid layer conditions and reports three warnings independently', async () => {
    const frames = [screens[0]], bg = background(screens[0]);
    const missing = await call(client, 'compose_sample_prompt', { ...base, frames });
    assert(missing.isError);
    assert.match(String(missing.structuredContent?.error), /데스크톱.*layers.*"box".*"description"/);
    /** @type {Array<[Partial<Layer>, RegExp]>} */
    const failures = [
      [{ box: { ...headline.box, x: -1.01 } }, /프레임 밖으로 1px/],
      [{ box: { ...headline.box, w: 0 } }, /0보다 커야/],
      [{ box: { ...headline.box, h: -1 } }, /0보다 커야/],
      [{ description: '   ' }, /description이 비어/],
      [{ relation: 'Above "the heading".' }, /문구는 description에만/],
      [{ colors: ['$missing'] }, /#RRGGBB/],
      [{ colors: ['#123\n'] }, /#RRGGBB/]
    ];
    for (const [change, error] of failures) {
      const result = await call(client, 'compose_sample_prompt', { ...base, frames, layers: { 0: [bg, { ...headline, ...change }] } });
      assert(result.isError);
      const message = String(result.structuredContent?.error);
      assert.match(message, /데스크톱.*2번째.*제목/);
      assert.match(message, error);
    }
    const warnings = async (/** @type {Layer[]} */ layers) => (await compose({ frames, layers: { 0: layers } })).warnings;
    const valid = { ...headline, box: { ...headline.box, x: -1 }, relation: "Aligned with the screen's edge.",
      description: 'A headline containing "' + '글'.repeat(80) + '"' };
    assert.deepEqual(await warnings([bg, valid]), []);
    const quote = '상세 보기';
    const repeated = { ...headline, description: `Title "${quote}" and "${quote}".` };
    assert.deepEqual(await warnings([bg, repeated]), []);
    assert.deepEqual(await warnings([bg, repeated, { ...repeated, name: '버튼' }]),
      [{ code: 'duplicate_text', frame: frames[0].name, text: quote, layers: ['제목', '버튼'] }]);
    assert.deepEqual(await warnings([headline, bg]), [{ code: 'no_background', frame: frames[0].name, layers: ['제목'] }]);
    const text = '글'.repeat(81);
    assert.deepEqual(await warnings([bg, { ...headline, description: 'Paragraph "' + text + '"' }]),
      [{ code: 'long_text', frame: frames[0].name, layers: ['제목'], text }]);
  });

  await t.test('G9 · tool metadata, generated guide and template listing', async () => {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 38);
    const schema = tools.find(tool => tool.name === 'compose_sample_prompt')?.inputSchema.properties;
    const guide = await call(client, 'get_guide', { topic: 'nodes' });
    assert(!guide.isError && guide.content[0].type === 'text');
    for (const key of ['layers', 'quality', 'screen']) {
      assert.match(JSON.stringify(schema?.[key]), /description/);
      assert(guide.content[0].text.includes('`' + key + '`'));
    }
    const { templates } = await /** @type {Promise<{templates:Array<{id:string,description:string}>}>} */ (callJson(client, 'list_prompt_templates'));
    const firstLine = (await readFile('server/prompt-templates/ming.md', 'utf8')).split(/\r?\n/, 1)[0];
    assert.equal(templates.find(template => template.id === 'ming')?.description, firstLine.slice(4, -3).trim());
  });
});

test('G8 · Ming CLI submits once, saves a PNG, resumes and reports ComfyUI failures', { timeout: 15_000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'singstalt-ming-cli-'));
  const image = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer();
  const requests = /** @type {string[]} */ ([]);
  const submitted = /** @type {Array<Record<string,any>>} */ ([]);
  let failHistory = false;
  const stub = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    requests.push(req.method + ' ' + url.pathname);
    if (url.pathname === '/queue') return res.end('{"queue_running":[],"queue_pending":[]}');
    if (url.pathname === '/prompt' && req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      submitted.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      return res.end(JSON.stringify({ prompt_id: 'ming-stub' }));
    }
    if (url.pathname === '/history/ming-stub') {
      if (failHistory) return res.end(JSON.stringify({ 'ming-stub': { status: { status_str: 'error', completed: false,
        messages: [['execution_error', { exception_message: 'GPU failed in stub' }]] } } }));
      if (requests.filter(route => route === 'GET /history/ming-stub').length === 1) return res.end('{}');
      return res.end(JSON.stringify({ 'ming-stub': { status: { status_str: 'success', completed: true }, outputs: {
        '14': { images: [{ filename: 'finished.png', subfolder: 'singstalt/stub', type: 'output' }] }
      } } }));
    }
    if (url.pathname === '/view' && url.searchParams.get('filename') === 'finished.png' &&
      url.searchParams.get('subfolder') === 'singstalt/stub' && url.searchParams.get('type') === 'output') return res.end(image);
    res.writeHead(404).end();
  });
  t.after(async () => {
    await new Promise(resolve => stub.close(resolve));
    await rm(temp, { recursive: true, force: true });
  });
  stub.listen(0, '127.0.0.1');
  await once(stub, 'listening');
  const address = stub.address();
  assert(address && typeof address !== 'string');
  const server = 'http://127.0.0.1:' + address.port;
  const path = join(temp, 'prompt.json'), out = join(temp, 'sample.png');
  await writeFile(path, '{\n  "title": "시안"\n}');
  const execute = promisify(execFile);
  /** @param {...string} args */
  const cli = (...args) => execute(process.execPath, ['scripts/ming-comfy.mjs', '--server', server, ...args], { timeout: 6000, windowsHide: true });
  const args = ['--prompt', path, '--out', out, '--width', '864', '--height', '1856', '--seed', '177', '--steps', '15'];
  const { stdout } = await cli(...args);
  assert.match(stdout, /sample\.png.*초/);
  assert.equal(submitted.length, 1);
  const [body] = submitted;
  assert.deepEqual(Object.keys(body), ['prompt']);
  const inputs = (/** @type {string} */ node) => Object.values(body.prompt).find(value => /** @type {{class_type:string}} */ (value).class_type === node);
  assert.deepEqual(inputs('CLIPTextEncode'), { class_type: 'CLIPTextEncode', inputs: { clip: ['3', 0], text: '{"title":"시안"}' } });
  assert.deepEqual(body.prompt['2'].inputs, { model: ['1', 0], max_shift: 1.15, base_shift: 0.5, width: 864, height: 1856 });
  assert.deepEqual(body.prompt['10'].inputs, { width: 864, height: 1856, batch_size: 1 });
  assert.equal(body.prompt['7'].inputs.noise_seed, 177);
  assert.equal(body.prompt['9'].inputs.steps, 15);
  assert.match(body.prompt['14'].inputs.filename_prefix, /^singstalt\/sample-/);
  const receipt = JSON.parse(await readFile(out + '.comfy.json', 'utf8'));
  assert.equal(receipt.prompt_id, 'ming-stub');
  assert.deepEqual([receipt.settings.width, receipt.settings.height, receipt.settings.seed, receipt.settings.steps], [864, 1856, 177, 15]);
  assert.deepEqual(await readFile(out), image);
  await rm(out);
  await cli('--out', out);
  assert.deepEqual(await readFile(out), image);
  assert.equal(submitted.length, 1);
  failHistory = true;
  await assert.rejects(cli('--out', out), { code: 1, stderr: /GPU failed in stub/ });
  assert.deepEqual([...new Set(requests)].sort(), ['GET /history/ming-stub', 'GET /view', 'POST /prompt']);
});
