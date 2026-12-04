import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { callJson } from './fixtures.js';
import { firstRun, htmlInputs, inspectPptx, objectBox, objectName, objects, pptxFixture, unescapeXml } from './pptx-fixtures.js';

/** @typedef {import('../core/scene.js').SceneNode} Node */
/** @typedef {import('../core/scene.js').Box} Box */

test('edit-friendly PowerPoint export through MCP and viewer', { timeout:120000 }, async t => {
  const fixture = await pptxFixture(t);
  const { app, client, temp, exportPptx, frames } = fixture;
  const chrome = await chromium.launch({ channel:'chrome',headless:true });
  t.after(() => chrome.close());
  const page = await chrome.newPage({ viewport:{ width:1536,height:1024 } });
  const demo = await exportPptx({ document:'demo' });
  const saved = await inspectPptx(demo.path);
  const root = frames('demo')[0];
  const scene = app.store.get('demo').scene;

  await t.test('P1 · same slide count and exact CSS pixel to EMU size', s => {
    s.diagnostic(saved.slides.length + ' slides, ' + saved.size.join(' × ') + ' EMU');
    assert.equal(saved.slides.length,frames('demo').length);
    assert.deepEqual(saved.size,[Number(root.w)*9525,root.h*9525]);
    assert(saved.slides[0].includes('<p:cSld name="' + root.name + '">'));
  });

  await page.goto(app.origin + '/measure');
  const measured = await page.evaluate(async ({ scene,frame }) => {
    /** @type {typeof import('../viewer/measure.js').measurement} */
    const api = Reflect.get(window,'measurement');
    const geometry = await api.draw(scene,'/files/demo/assets/',null,frame);
    /** @type {Record<string,{lines:string[],color:string}>} */
    const text = {};
    const segmenter = new Intl.Segmenter(undefined,{ granularity:'grapheme' });
    for (const element of document.querySelectorAll('[data-node-type="text"]')) {
      const content = element.firstChild;
      if (content instanceof Text) {
        const range = document.createRange(), rows = new Map();
        for (const item of segmenter.segment(content.data)) {
          if (item.segment === '\n') continue;
          range.setStart(content,item.index);
          range.setEnd(content,item.index + item.segment.length);
          const { top } = range.getBoundingClientRect();
          rows.set(top,(rows.get(top) ?? '') + item.segment);
        }
        const color = getComputedStyle(element).color.match(/\d+/g)?.slice(0,3)
          .map(value => Number(value).toString(16).padStart(2,'0')).join('').toUpperCase() ?? '';
        text[element.getAttribute('data-node-id') ?? ''] = { lines:[...rows.values()],color };
      }
    }
    return { geometry,text };
  },{ scene,frame:root.id });
  const visible = Object.values(scene.nodes).filter(node => node.id !== root.id && measured.geometry[node.id]?.visible);
  const shapes = objects(saved.slides[0]);
  const textBoxes = shapes.filter(object => object.includes('<p:txBody>'));
  const pictures = shapes.filter(object => object.startsWith('<p:pic>'));
  /** @param {Node} node @param {string[]} list */
  function findObject(node,list) {
    const name = visible.filter(other => other.name === node.name && other.type === node.type).findIndex(other => other.id === node.id);
    const matches = list.filter(object => objectName(object) === node.name);
    assert(matches[name],node.name);
    return matches[name];
  }
  await t.test('P2 · editable text and measured visual lines, expected pictures only', s => {
    const texts = visible.filter(node => node.type === 'text' && measured.text[node.id]);
    assert.equal(textBoxes.length,texts.length);
    assert.equal(pictures.length,visible.filter(node => ['image','icon','svg'].includes(node.type)).length);
    for (const node of texts) {
      const shape = findObject(node,textBoxes);
      const expected = measured.text[node.id];
      const contents = shape.match(/<\/a:pPr>(.*?)<a:endParaRPr/s)?.[1] ?? '';
      const lines = contents.split(/<a:br>.*?<\/a:br>/s).map(line =>
        unescapeXml(line.match(/<a:t[^>]*>(.*?)<\/a:t>/s)?.[1] ?? ''));
      assert.deepEqual(lines,expected.lines,node.name);
      assert.equal(unescapeXml(shape.match(/<a:latin typeface="([^"]*)"/)?.[1] ?? ''),node.font ?? 'Pretendard');
      assert(Math.abs(Number(shape.match(/<a:rPr sz="(\d+)"/)?.[1])/100 - (node.size ?? 16)*0.75) <= 0.1);
      assert(shape.includes('<a:srgbClr val="' + expected.color + '"'));
      assert(shape.includes('wrap="none"') && shape.includes('<a:noAutofit/>'));
    }
    assert(pictures.every(object => objectBox(object).w < Number(root.w) || objectBox(object).h < root.h));
    s.diagnostic(textBoxes.length + ' text boxes, ' + pictures.length + ' pictures');
  });
  await t.test('P3 · positioned shapes and pictures match independently measured boxes', s => {
    const remaining = shapes.filter(object => !object.includes('<p:txBody>'));
    /** @param {Box} a @param {Box} b */
    const offset = (a,b) => Math.max(...(/** @type {const} */ (['x','y','w','h'])).map(key => Math.abs(a[key] - b[key])));
    let worst = 0, count = 0;
    for (const node of visible.filter(node => node.type !== 'text')) {
      const expected = measured.geometry[node.id].box;
      const matches = remaining.filter(object => objectName(object) === node.name).map(object => ({
        object,error:offset(objectBox(object),expected)
      })).sort((a,b) => a.error - b.error);
      assert(matches.length,node.name);
      const { error,object } = matches[0];
      remaining.splice(remaining.indexOf(object),1);
      if (error > 1) s.diagnostic(node.name + ' ' + JSON.stringify(objectBox(object)) + ' vs ' + JSON.stringify(expected));
      worst = Math.max(worst,error);
      count++;
    }
    s.diagnostic(count + ' boxes, max ' + worst + 'px');
    assert(worst <= 1);
  });

  await t.test('P6 · three mobile slides, selection order, natural placement and scale', async s => {
    const mobile = await exportPptx({ document:firstRun });
    assert.equal(mobile.slides,3);
    const mixed = await fixture.create('Mixed canvas size',480,320);
    const { frame } = /** @type {{frame:{id:string}}} */ (await callJson(client,'create_frame',{
      document:mixed,name:'Small slide',width:240,height:120
    }));
    await fixture.add(mixed,[{ parent:frame.id,name:'Marker',type:'rect',x:20,y:10,w:50,h:30,fill:'#27805b' }]);
    await callJson(client,'apply_ops',{ document:mixed,ops:[{ op:'update',id:'root',props:{ fill:'#dcf0ff' } },
      { op:'update',id:frame.id,props:{ fill:'#f2e7da' } }] });
    for (const [fit,box] of /** @type {const} */ ([
      ['natural',{x:140,y:110,w:50,h:30}],['scale',{x:40,y:60,w:100,h:60}]
    ])) {
      const deck = await inspectPptx((await exportPptx({ document:mixed,frames:[frame.id,'root'],fit })).path);
      assert.deepEqual(deck.size,[480*9525,320*9525]);
      assert(deck.slides[0].includes('<p:cSld name="Small slide">'));
      assert.match(deck.slides[0],/<p:bg>.*?F2E7DA/);
      const object = objects(deck.slides[0]).find(sp => objectName(sp) === 'Marker');
      assert(object);
      assert.deepEqual(objectBox(object),box);
    }
    s.diagnostic('3 mobile slides, 480 × 320 mixed slides, natural (140,110) 50 × 30, scale (40,60) 100 × 60');
  });

  await t.test('P10 · first-run duration, byte size, installed-font warnings', async s => {
    const start = performance.now();
    const result = await exportPptx({ document:firstRun });
    const elapsed = performance.now() - start, bytes = (await stat(result.path)).size;
    s.diagnostic(elapsed + 'ms, ' + bytes + ' bytes, ' + JSON.stringify(result.warnings));
    assert.equal(result.slides,3);
    assert(result.warnings.some(warning => warning.type === 'font_not_installed' && warning.font === 'Wanted Sans'));
  });

  await t.test('P12 · direct local HTML objects and multi-file export', async s => {
    const result = await exportPptx({ html:htmlInputs,width:1536,height:1024,out:join(temp,'direct.pptx') });
    const { slides,size } = await inspectPptx(result.path);
    assert.equal(slides.length,2);
    assert.deepEqual(size,[1536*9525,1024*9525]);
    for (const [index,file] of htmlInputs.entries()) {
      await page.goto(pathToFileURL(file).href);
      const expected = await page.evaluate(async () => {
        await document.fonts.ready;
        return Array.from(document.body.querySelectorAll('*')).filter(el => {
          if (el.closest('svg, style, script, template') || getComputedStyle(el).visibility !== 'visible' || !el.getClientRects().length) return false;
          return [...el.childNodes].some(node => node instanceof Text && !!node.data.trim());
        }).length;
      });
      const items = objects(slides[index]);
      const texts = items.filter(object => object.includes('<p:txBody>'));
      const images = items.filter(object => object.startsWith('<p:pic>'));
      s.diagnostic(file.split(/[\\/]/).at(-2) + ' ' + texts.length + '/' + expected + ' text boxes, ' + images.length + ' pictures');
      assert(Math.abs(texts.length - expected) <= 2);
      assert.equal(images.length,[2,6][index]);
      assert(images.every(object => objectBox(object).w < 1536 || objectBox(object).h < 1024));
    }
  });

  await t.test('viewer · export menu keyboard access and PowerPoint download', async () => {
    await page.goto(app.origin + '/d/demo');
    const toggle = page.getByRole('button',{ name:'내보내기' });
    await toggle.click();
    const menu = page.getByRole('menu',{ name:'내보내기' });
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(),['HTML','PowerPoint']);
    await page.keyboard.press('Escape');
    await page.locator('#export-menu').waitFor({ state:'hidden' });
    assert.equal(await toggle.getAttribute('aria-expanded'),'false');
    await toggle.click();
    const popupEvent = page.waitForEvent('popup');
    await menu.getByRole('menuitem',{ name:'HTML',exact:true }).click();
    const popup = await popupEvent;
    try {
      await popup.locator('[data-node-id="root"]').waitFor();
      assert.match(popup.url(),/\/export\/index\.html$/);
    } finally { await popup.close(); }
    await toggle.click();
    const downloadEvent = page.waitForEvent('download');
    await menu.getByRole('menuitem',{ name:'PowerPoint',exact:true }).click();
    const download = await downloadEvent;
    assert.match(download.suggestedFilename(),/\.pptx$/);
    await download.delete();
    const response = await fetch(app.origin + '/api/export/demo?format=pptx',{ method:'POST' });
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-disposition') ?? '',/attachment;.*\.pptx/);
    assert.equal(dirname(demo.path),join(app.store.get('demo').dir,'export'));
  });
});
