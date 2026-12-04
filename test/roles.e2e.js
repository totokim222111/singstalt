import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { strFromU8, unzipSync } from 'fflate';
import sharp from 'sharp';
import { startDemo } from '../examples/demo.js';
import { descendants } from '../core/scene.js';
import { call, callJson, connect, exactMismatch } from './fixtures.js';
import { legacyDemo } from './pptx-fixtures.js';

/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {import('../core/scene.js').SceneNode} Node */
/** @typedef {import('playwright-core').Locator} Locator */
/** @typedef {{refs:Record<string,string>,results:Array<{id:string,box:Box,ink?:Box,nodes?:Array<{id:string}>}>,warnings:Array<{type:string,id:string}>}} Applied */
/** @typedef {{rule:string,nodes:string[],measured:{ratio:number,minimum:number,background:string,foreground:string},suggestion:string}} Finding */
const first = 'd-0a2c2c19-27a8-4802';
const baseline = {
  'demo/index.html': 'e07b93c16b7db3b4c6c140713d0227d437ad055ee00f9e712d0b788999aa622c',
  [first + '/index.html']: '3e15171ac44c6ab089f3eba52401d144fe650f7f02711cd6f65f4df2303d6a1f',
  [first + '/f-0143325f-d514-4636.html']: '5795ca1fce90a56125cb296d3fe5ab04a7e29eccb08ad7e08ede5f60288430c8',
  [first + '/f-59abb877-bd9f-4f7a.html']: 'c3c919b457e4999fc24a615102b61ea87c1d4109e16d422231fb6e57d3af31c8'
};

/** @param {string} ref @param {string} type @param {Record<string,unknown>} fields */
const node = (ref, type, fields) => ({ op: 'create', ref, node: { type, ...fields } });
/** @param {string} id @param {Record<string,unknown>} props */
const update = (id, props) => ({ op: 'update', id, props });
/** @param {string} ref @param {string} kind @param {number} x @param {number} y @param {Record<string,unknown>} props @param {Record<string,unknown>} [fields] */
const part = (ref, kind, x, y, props, fields = {}) => node(ref, 'part', { part: kind, x, y, props, ...fields });
/** @param {Locator} locator @param {string} property */
const css = (locator, property) => locator.evaluate((el, key) => getComputedStyle(el).getPropertyValue(key), property);
/** @param {string} id */
const layer = id => '[data-node-id="' + id + '"]';

/** @param {Buffer} png @param {Box} box */
async function firstInk(png, box) {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let x = box.x; x < box.x + box.w; x++) for (let y = box.y; y < box.y + box.h; y++) {
    const p = (y * info.width + x) * info.channels;
    if (data[p] < 145 && data[p + 1] < 145 && data[p + 2] < 145) return x;
  }
  return -1;
}

/** @param {Buffer} png @param {Box} box @param {string} foreground */
async function actualContrast(png, box, foreground) {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  /** @param {number[]} rgb */
  const luma = rgb => rgb.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [.2126,.7152,.0722][i], 0);
  const fg = luma([1,3,5].map(i => parseInt(foreground.slice(i,i+2), 16)));
  const ratios = [];
  for (let y = Math.max(0, Math.floor(box.y)); y < Math.min(info.height, Math.ceil(box.y + box.h)); y++) {
    for (let x = Math.max(0, Math.floor(box.x)); x < Math.min(info.width, Math.ceil(box.x + box.w)); x++) {
      const p = (y * info.width + x) * info.channels;
      const bg = luma([data[p],data[p+1],data[p+2]]);
      ratios.push((Math.max(fg,bg) + .05) / (Math.min(fg,bg) + .05));
    }
  }
  const worst = ratios.sort((a,b) => a-b).slice(0, Math.ceil(ratios.length / 10));
  return worst.reduce((sum, n) => sum + n, 0) / worst.length;
}

test('Roles, states, navigation and pixel-based layout checks', { timeout: 90000 }, async t => {
  await mkdir('evidence', { recursive: true });
  const dir = await mkdtemp(resolve('evidence/e2e-roles-'));
  await cp('test/fixtures/first-run', join(dir, first), { recursive: true });
  const app = await startDemo({ port: 0, dataDir: dir });
  t.after(() => app.close());
  const client = await connect(app.origin);
  t.after(() => client.close());
  const chrome = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(async () => { await chrome.close(); await rm(dir, { recursive:true, force:true }); });
  /** @param {string} name @param {Record<string,unknown>} [args] */
  const create = async (name, args = {}) => (await /** @type {Promise<{document:{id:string}}>} */ (
    callJson(client, 'create_document', { name, preset: 'mobile', ...args }))).document.id;
  /** @param {string} document @param {string} name */
  const addFrame = async (document, name) => (await /** @type {Promise<{frame:{id:string}}>} */ (
    callJson(client, 'create_frame', { document, name, preset: 'mobile' }))).frame.id;
  /** @param {string} document @param {unknown[]} ops */
  const apply = (document, ops) => /** @type {Promise<Applied>} */ (callJson(client, 'apply_ops', { document, ops }));
  /** @param {string} document @param {string} [frame] */
  const screenshot = (document, frame) => app.service.serial(async () => (await app.service.screenshot(app.store.get(document), undefined, 1, undefined, frame)).png);
  /** @param {string} document @param {string} [frame] */
  const exportPages = (document, frame) => /** @type {Promise<{path:string,files:Array<{name:string,path:string}>}>} */ (
    callJson(client, 'export_html', { document, frame }));
  /** @param {string} document @param {string[]} rules @param {boolean} [fix] @param {string} [frame] */
  const layout = async (document, rules, fix = false, frame) => (await /** @type {Promise<{findings:Finding[],fixed:Finding[]}>} */ (
    callJson(client, 'check_layout', { document, rules, fix, frame })));

  const doc = await create('홈');
  const booking = await addFrame(doc, '예약');
  const bill = await addFrame(doc, '정산');
  const asset = resolve('test/fixtures/first-run/sample.png');
  const { refs } = await apply(doc, [
    node('last', 'rect', { role:'button', label:'마지막', x:252, y:424, w:64, h:48 }),
    node('url', 'text', { link:{url:'https://example.com/?a=1&b=2'}, text:'공식 안내', x:40, y:320, size:20 }),
    node('button', 'frame', { role:'button', x:24, y:76, w:160, h:48, fill:'#305230',
      states:{ hover:{ fill:'#497349', 'child:안내 글자':{color:'#eeeeff'} }, pressed:{fill:'#223522'}, focus:{fill:'#000955'} } }),
    node('buttonText','text',{ parent:'$button', name:'안내 글자', text:'안내 열기', x:16, y:12, color:'#ffffff', size:20 }),
    node('heading','text',{ role:'heading', level:2, text:'동네 예약', x:24, y:20, size:28, weight:750 }),
    node('photo','image',{ role:'img', alt:'첫 시연 홈', path:asset, x:248, y:24, w:112, h:112 }),
    node('field','frame',{ role:'input', label:'목적지', placeholder:'어디 가세요', value:'양평 두물머리', x:24, y:144, w:324, h:52, fill:'#ffffff',
      stroke:{color:'#777777',width:1} }),
    node('fieldText','text',{ parent:'$field', text:'양평 두물머리', x:16, y:12, size:22, color:'#16201a', font:'Gowun Dodum', w:296 }),
    node('nav', 'frame', { role:'nav', x:24, y:232, w:340, h:56 }),
    node('route','text',{ role:'link', link:{frame:booking}, parent:'$nav', x:0, y:0, text:'예약 화면', size:24 }),
    node('area','frame',{ role:'textarea', placeholder:'전할 말', x:24, y:360, w:168, h:48, fill:'#f0f0f0' })
  ]);
  const slots = [{ icon:'house', label:'홈', link:{frame:'root'} }, { icon:'calendar', label:'예약', link:{frame:booking} },
    { icon:'wallet', label:'정산', link:{frame:bill} }];
  const { refs: partIds } = await apply(doc, [
    part('navigation','tab-bar',0,784,{items:slots,active:0}),
    part('navigation2','tab-bar',0,784,{items:slots,active:1},{parent:booking}),
    part('navigation3','tab-bar',0,784,{items:slots,active:2},{parent:bill}),
    part('switch','switch',24,220,{on:false,label:'알림'},{parent:booking,states:{checked:{fill:'#228844'}}}),
    part('tabs','tabs',24,276,{items:['오전','오후','저녁'],active:0},{parent:booking}),
    part('partField','input',24,340,{label:'원하는 장소',placeholder:'목적지를 입력하세요',w:280},{parent:booking}),
    part('partButton','button',24,420,{label:'확인',size:'lg'},{parent:booking}),
    node('linkedButton','rect',{role:'button',link:{frame:bill},label:'정산으로',x:24,y:584,w:92,h:48,parent:booking}),
    node('linkedInput','rect',{role:'input',link:{frame:'root'},label:'홈으로 이동',x:24,y:144,w:168,h:48,parent:bill}),
    node('box','rect',{role:'checkbox',label:'일정 확인',checked:false,x:24,y:500,w:48,h:48,fill:'#dddddd',parent:booking})
  ]);
  const { files } = await exportPages(doc, 'root');
  assert.equal(files.length, 3);
  const url = (/** @type {string} */ name) => pathToFileURL(/** @type {{path:string}} */ (files.find(file => file.name === name)).path).href;
  const page = await chrome.newPage({ viewport:{width:390,height:844} });
  const home = url('index.html');
  await page.goto(home);
  await page.evaluate(() => document.fonts.ready.then(() => true));

  await t.test('R1 · six semantic tags and screenshot parity', async s => {
    const tags = await Promise.all(['button','route','fieldText','heading','nav','photo'].map(ref =>
      page.locator(layer(refs[ref])).evaluate(element => element.localName)));
    assert.deepEqual(tags, ['button','a','input','h2','nav','img']);
    assert.equal(await page.locator(layer(refs.photo)).getAttribute('alt'), '첫 시연 홈');
    const mismatch = await exactMismatch(await screenshot(doc), await page.screenshot());
    s.diagnostic('pixel mismatch ' + mismatch * 100 + '%');
    assert(mismatch <= .005);
  });

  /** @param {Locator} button @param {Locator} child */
  async function stateExercise(button, child) {
    assert.equal(await css(button, 'background-color'), 'rgb(48, 82, 48)');
    await button.hover();
    assert.equal(await css(button, 'background-color'), 'rgb(73, 115, 73)');
    assert.equal(await css(child, 'color'), 'rgb(238, 238, 255)');
    await page.mouse.down();
    try { assert.equal(await css(button, 'background-color'), 'rgb(34, 53, 34)'); }
    finally { await page.mouse.up(); }
  }
  await t.test('R2 · hover, pressed, keyboard focus and fallback outline', async s => {
    const button = page.locator(layer(refs.button));
    await stateExercise(button, page.locator(layer(refs.buttonText)));
    await page.mouse.move(1,1);
    await page.goto(home);
    await page.keyboard.press('Tab');
    assert.equal(await css(button, 'background-color'), 'rgb(0, 9, 85)');
    await page.keyboard.press('Tab');
    assert.equal(await css(page.locator('input'), 'outline-style'), 'none');
    assert.equal(await css(page.locator(layer(refs.field)), 'outline-width'), '2px');
    s.diagnostic('hover #497349, pressed #223522, focus #000955 and 2px outline');
  });

  await t.test('R3 · input matches source typography and ink, placeholder restores', async s => {
    await page.goto(home);
    const input = page.getByRole('textbox',{name:'목적지'});
    const source = app.store.get(doc).scene.nodes[refs.fieldText];
    assert.match(await css(input,'font-family'), /Gowun Dodum/);
    assert.equal(await css(input,'font-size'), source.size + 'px');
    assert.equal(await css(input,'color'), 'rgb(22, 32, 26)');
    await input.fill('');
    assert.equal(await input.getAttribute('placeholder'), '어디 가세요');
    assert(await input.evaluate(el => el.matches(':placeholder-shown')));
    await input.pressSequentially('양평 두물머리');
    assert.equal(await input.inputValue(), '양평 두물머리');
    await input.blur();
    const box = {x:37,y:155,w:280,h:28};
    const offset = Math.abs(await firstInk(await page.screenshot(), box) - await firstInk(await screenshot(doc), box));
    assert(offset <= 2);
    const area = page.getByRole('textbox',{name:'전할 말'});
    await area.fill('예약\n메모');
    assert.equal(await area.inputValue(), '예약\n메모');
    s.diagnostic('ink left edge difference ' + offset + 'px');
  });

  await t.test('R4 · tab bar links work across three local files', async s => {
    await page.getByRole('navigation').last().getByRole('link',{name:'예약',exact:true}).click();
    assert.equal(page.url(), url(booking + '.html'));
    await page.getByRole('link',{name:'정산',exact:true}).click();
    assert.equal(page.url(), url(bill + '.html'));
    await page.getByRole('link',{name:'홈',exact:true}).click();
    assert.equal(page.url(), home);
    await page.getByRole('navigation').last().getByRole('link',{name:'예약',exact:true}).click();
    const linkedButton = page.getByRole('button',{name:'정산으로'});
    assert.equal(await linkedButton.evaluate(el => el.localName),'button');
    await linkedButton.click();
    assert.equal(new URL(page.url()).pathname, new URL(url(bill + '.html')).pathname);
    await page.getByRole('textbox',{name:'홈으로 이동'}).fill('테스트');
    await page.getByRole('textbox',{name:'홈으로 이동'}).press('Enter');
    assert.equal(new URL(page.url()).pathname,new URL(home).pathname);
    s.diagnostic('홈 → 예약 → 정산 → 홈');
  });

  /** @param {import('playwright-core').Page|import('playwright-core').FrameLocator} screen */
  async function toggleExercise(screen) {
    const toggle = screen.getByRole('switch',{name:'알림'});
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-checked'), 'true');
    assert.equal(await css(toggle,'background-color'), 'rgb(34, 136, 68)');
    await toggle.press('Space');
    assert.equal(await toggle.getAttribute('aria-checked'), 'false');
    const box = screen.getByRole('checkbox',{name:'일정 확인'});
    await box.press('Enter');
    assert.equal(await box.getAttribute('aria-checked'), 'true');
    const am = screen.getByRole('tab',{name:'오전'}), pm = screen.getByRole('tab',{name:'오후'});
    await pm.click();
    assert.equal(await am.getAttribute('aria-selected'), 'false');
    assert.equal(await pm.getAttribute('aria-selected'), 'true');
    await pm.press('ArrowLeft');
    assert.equal(await am.getAttribute('aria-selected'), 'true');
    await am.press('ArrowRight');
    assert.equal(await pm.getAttribute('aria-selected'), 'true');
    await am.press('Enter');
    assert.equal(await am.getAttribute('aria-selected'), 'true');
  }

  await t.test('R5 · switch, checkbox and tabs respond to pointer and keyboard', async () => {
    await page.goto(url(booking + '.html'));
    await toggleExercise(page);
  });

  await t.test('R6 · focus follows rows then columns independently of paint order', async s => {
    const focus = await create('포커스');
    const { refs } = await apply(focus, [[2,1],[0,2],[1,0],[1,2],[0,0],[0,1]].map(([y,x]) =>
      node('b' + y + x, 'rect', { role:'button', label:y + ', ' + x, x:24 + x*84, y:24 + y*84, w:64, h:48 })));
    const {path} = await exportPages(focus);
    await page.goto(pathToFileURL(path).href);
    const order = [];
    for (let i=0; i<6; i++) {
      await page.keyboard.press('Tab');
      order.push(await page.locator(':focus').getAttribute('data-node-id'));
    }
    assert.deepEqual(order, ['b00','b01','b02','b10','b12','b21'].map(ref => refs[ref]));
    s.diagnostic('6/6 in reading order');
  });

  await t.test('R7 · play uses export behavior and keeps the scene and operation log intact', async s => {
    const entry = app.store.get(doc);
    const tree = await app.service.getTree(entry, undefined, 20);
    const bytes = await readFile(join(entry.dir,'ops.jsonl'));
    await page.goto(app.origin + '/d/' + doc);
    await page.locator('.sg-open-play').click();
    await page.waitForURL('**/play');
    await page.locator('html:not(:active-view-transition)').waitFor();
    const scene = page.frameLocator('iframe');
    await stateExercise(scene.locator(layer(refs.button)), scene.locator(layer(refs.buttonText)));
    await page.keyboard.press('Tab');
    assert.equal(await css(scene.locator(layer(refs.field)), 'outline-width'), '2px');
    await scene.getByRole('textbox',{name:'목적지'}).fill('양평 두물머리');
    assert.equal(await scene.getByRole('textbox',{name:'목적지'}).inputValue(),'양평 두물머리');
    await scene.getByRole('navigation').last().getByRole('link',{name:'예약',exact:true}).click();
    await page.getByRole('heading',{name:'예약',exact:true}).waitFor();
    await page.locator('html:not(:active-view-transition)').waitFor();
    await toggleExercise(scene);
    await page.getByRole('link',{name:'처음 화면으로'}).click();
    await page.getByRole('heading',{name:'홈',exact:true}).waitFor();
    assert.equal(await app.service.getTree(entry, undefined, 20), tree);
    assert.deepEqual(await readFile(join(entry.dir,'ops.jsonl')),bytes);
    s.diagnostic('get_tree and ops.jsonl unchanged');
  });

  await t.test('R8 · warnings plus atomic missing-frame rejection', async s => {
    const {refs,warnings} = await apply(doc,[node('unnamed','rect',{role:'button',x:304,y:540,w:32,h:32})]);
    assert(warnings.some(warning => warning.id === refs.unnamed && warning.type === 'no_label'));
    assert(warnings.some(warning => warning.id === refs.unnamed && warning.type === 'small_target'));
    const before = await readFile(join(dir,doc,'ops.jsonl'));
    const bad = await call(client,'apply_ops',{ document:doc, ops:[
      update(refs.unnamed,{label:'바뀔 이름'}), update(refs.unnamed,{link:{frame:'missing'}})]});
    assert(bad.isError);
    assert.match(bad.content[0].type === 'text' ? bad.content[0].text : '',/인덱스 1/u);
    assert.deepEqual(before,await readFile(join(dir,doc,'ops.jsonl')));
    s.diagnostic('no_label, 32×32 small_target, rejected at index 1');
  });

  await t.test('R9 · the five interactive parts author their roles', async s => {
    const tree = await app.service.getTree(app.store.get(doc), undefined, 20);
    for (const role of ['button','input','switch','tablist','tab','nav','link']) assert(tree.includes('role=' + role));
    await page.goto(url(booking + '.html'));
    assert.equal(await page.locator(layer(partIds.partButton)).evaluate(el => el.localName),'button');
    const input = page.getByRole('textbox',{name:'원하는 장소'});
    assert.equal(await input.getAttribute('placeholder'),'목적지를 입력하세요');
    await input.fill('양평 두물머리');
    assert.equal(await input.inputValue(),'양평 두물머리');
    await input.blur();
    await input.fill('');
    await input.blur();
    const mismatch = await exactMismatch(await screenshot(doc,booking),await page.screenshot());
    assert(mismatch <= .005, 'part pixel mismatch ' + mismatch);
    s.diagnostic('7 role values; part pixel mismatch ' + mismatch*100 + '%');
  });

  await t.test('R10 · pre-change SHA-256 for demo and first-run HTML', async s => {
    const hashes = {};
    const legacy = await legacyDemo(dir, app.store.get('demo'));
    for (const document of ['demo',first]) {
      const result = document === 'demo' ? await app.service.serial(() => app.service.exportHtml(legacy)) : await exportPages(document);
      for (const file of result.files) {
        let html = await readFile(file.path,'utf8');
        if (document === 'demo') {
          // The example script issues fresh UUIDs. Normalize them and their SVG references.
          const nodes = [...html.matchAll(/data-node-id="([^"]+)"/g)].map((m,index) => ({id:m[1],index})).filter(({id}) => id !== 'root');
          for (const {id,index} of nodes.sort((a,b) => b.id.length-a.id.length)) html = html.replaceAll(id,'stable-node-'+index);
        }
        Object.assign(hashes,{ [document+'/'+file.name]: createHash('sha256').update(html).digest('hex') });
      }
    }
    assert.deepEqual(hashes,baseline);
    s.diagnostic('3 saved files byte-identical, legacy demo identical after UUID normalization');
  });

  await t.test('R11 · slide jump and external relationships in PowerPoint XML', async s => {
    const result = await /** @type {Promise<{path:string}>} */ (callJson(client,'export_pptx',{document:doc}));
    const contents = unzipSync(await readFile(result.path));
    const slide = strFromU8(contents['ppt/slides/slide1.xml']);
    const rels = strFromU8(contents['ppt/slides/_rels/slide1.xml.rels']);
    const id = slide.match(/<a:hlinkClick r:id="(rId\d+)" action="ppaction:\/\/hlinksldjump"/)?.[1];
    assert(id && rels.includes('Id="' + id + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slide2.xml"'));
    assert.match(rels,/Target="https:\/\/example\.com\/\?a=1&amp;b=2" TargetMode="External"/);
    s.diagnostic('slide1 → slide2 plus external HTTPS link');
  });

  await t.test('R12 · contrast samples the composited photo and uses the large-print threshold', async s => {
    const document = await create('명암비',{tokens:{colors:{paper:'#FFFFFF',ink:'#16201A',neutral:'#59636D'}}});
    const darkPhoto = join(dir,'dark-photo.png');
    await sharp(asset).resize(390,175,{fit:'cover'}).linear(.16,5).png().toFile(darkPhoto);
    const {refs} = await apply(document,[
      node('photo','image',{path:darkPhoto,w:390,h:176}),
      node('dark','text',{x:20,y:24,size:18,text:'어두운 사진 위 글자',color:'#16201A'}),
      node('light','text',{x:20,y:64,size:18,text:'흰 글자',color:'#FFFFFF'}),
      node('small','text',{x:20,y:204,size:14,text:'흰 면 위 회색 글자',color:'#9AA0A6'}),
      node('large','text',{x:20,y:260,size:32,weight:700,text:'큰 회색 글자',color:'#9AA0A6'}),
      node('bold','text',{x:20,y:328,size:19,weight:700,text:'굵은 회색 글자',color:'#9AA0A6'})
    ]);
    const before = await readFile(join(dir,document,'ops.jsonl'));
    const result = await layout(document,['low_contrast'],true);
    assert.deepEqual(await readFile(join(dir,document,'ops.jsonl')),before);
    const rows = new Map(result.findings.map(finding => [finding.nodes[0],finding]));
    assert(!rows.has(refs.light));
    assert((rows.get(refs.dark)?.measured.ratio ?? 9) < 4.5);
    assert.equal(rows.get(refs.dark)?.suggestion,'$paper');
    assert.equal(rows.get(refs.small)?.measured.minimum,4.5);
    assert.equal(rows.get(refs.large)?.measured.minimum,3);
    assert.equal(rows.get(refs.bold)?.measured.minimum,3);
    s.diagnostic([...rows.values()].map(row => row.measured.ratio + ':' + row.measured.minimum + ' ' + row.measured.background).join(', '));
  });

  await t.test('R13 · exact small-text boundaries on desktop and mobile', async () => {
    for (const [width,small,good] of [[1536,11,12],[390,10,11]]) {
      const document = await create('글자 크기',{width,height:400});
      const {refs} = await apply(document,[node('small','text',{x:16,y:16,size:small,text:'작은 글자'}),
        node('good','text',{x:16,y:48,size:good,text:'충분한 글자'})]);
      assert.deepEqual((await layout(document,['small_text'],true)).findings.map(row => row.nodes[0]),[refs.small]);
    }
  });

  await t.test('R14 · equal gaps wrap unchanged and uneven gaps stay free', async s => {
    const document = await create('스택');
    const {refs} = await apply(document,[24,88,152,216].map((x,i) => node('r'+i,'rect',{x,y:32,w:40,h:40,fill:'#264635'})));
    const before = await screenshot(document);
    assert.equal((await layout(document,['unstacked'])).findings.length,1);
    const fixed = await layout(document,['unstacked'],true);
    assert.equal(fixed.findings.length,0);
    assert.equal(fixed.fixed.length,1);
    const {scene} = app.store.get(document);
    const parent = /** @type {string} */ (scene.nodes[refs.r0].parent);
    assert.equal(scene.nodes[parent].layout,'stack');
    assert.deepEqual(scene.children[parent],Object.values(refs));
    const mismatch = await exactMismatch(before,await screenshot(document));
    assert(mismatch <= .005);
    const uneven = await create('고르지 않은 간격');
    await apply(uneven,[24,88,152,232].map((x,i) => node('r'+i,'rect',{x,y:32,w:40,h:40,fill:'#264635'})));
    const checked = await layout(uneven,['unstacked'],true);
    assert.equal(checked.findings.length,0);
    assert.equal(checked.fixed.length,0);
    s.diagnostic('24/24/24 → 1 stack, ' + mismatch*100 + '% pixel difference; 24/24/40 → 0');
  });

  const partsDoc = await create('부품 10종',{kit:'neutral',width:1120,height:900,
    tokens:{ colors:{accent:'#74879B'} }});
  const chart = {values:[2,4,6],labels:['월','화','수'],ticks:[0,4,8],w:320,h:200};
  const parts = await apply(partsDoc,[
    part('button','button',40,72,{label:'참가 신청하기'}),
    part('input','input',248,72,{label:'찾기',placeholder:'이름 입력',w:288}),
    part('switch','switch',592,72,{on:true,label:'알림'}),
    part('tabs','tabs',40,152,{items:['모두','오늘'],active:0}),
    part('table','table',40,232,{columns:[{title:'이름'},{title:'값'}],rows:[['첫째','32'],['둘째','64']],w:680}),
    part('bars','bar-chart',40,400,chart),
    part('lines','line-chart',392,400,chart),
    part('phone','phone-frame',768,72,{w:312,h:700}),
    part('status','status-bar',0,0,{time:'9:41'}),
    part('navigation','tab-bar',0,804,{items:slots.map(({icon,label}) => ({icon,label})),active:0})
  ]);
  await t.test('R15 · expanded part layer names come from content', async () => {
    const tree = await app.service.getTree(app.store.get(partsDoc),undefined,20);
    assert(!/\b(?:text|frame) "(?:Label|Row|Text|Frame)" /u.test(tree));
    assert(tree.includes('"참가 신청하기 글자"'));
    assert(tree.includes('"참가 신청하기 버튼"'));
  });

  await t.test('R16 · no contrast false positives against independently sampled screenshots', async s => {
    let checked = 0;
    for (const [document,frame] of [[first,'root'],[first,'f-0143325f-d514-4636'],[first,'f-59abb877-bd9f-4f7a'],[partsDoc,'root']]) {
      const entry = app.store.get(document);
      const { findings } = await layout(document,['low_contrast'],false,frame);
      for (const finding of findings) {
        const id = finding.nodes[0], authored = entry.scene.nodes[id];
        const box = (await app.service.getTree(entry,id,0)).match(/\((-?[\d.]+), (-?[\d.]+), ([\d.]+) × ([\d.]+)\)/);
        assert(box);
        const [,x,y,w,h] = box.map(Number);
        // Re-measure original ink through apply_ops, then remove just the painted text for an independent screenshot.
        const result = await apply(document,[update(id,{name:authored.name})]);
        const ink = result.results[0].ink ?? {x,y,w,h};
        await apply(document,[update(id,{visible:false})]);
        const bare = await screenshot(document,frame);
        await apply(document,[update(id,{visible:true})]);
        const ratio = await actualContrast(bare,ink,finding.measured.foreground);
        assert(ratio < finding.measured.minimum, authored.name + ' ' + ratio);
        assert(Math.abs(ratio - finding.measured.ratio) < .05, authored.name + ' ' + ratio + ' vs ' + finding.measured.ratio);
        checked++;
      }
    }
    assert(checked > 0);
    s.diagnostic(checked + ' reported nodes, 0 false positives');
  });
  assert.equal(parts.results.length,10);
  assert(descendants(app.store.get(partsDoc).scene,'root').length > 10);
});
