import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { compareImages } from '../server/images.js';
import { installedFaces, matchingFaces } from '../server/pptx-fonts.js';
import { firstRun, htmlInputs, inspectPptx, objects, pptxFixture } from './pptx-fixtures.js';

/** @typedef {import('../core/scene.js').Box} Box */
/** @typedef {{data:Buffer,width:number,height:number}} Raster */
const ps = promisify(execFile);
const evidence = resolve('evidence');
const writeEvidence = process.env.SINGSTALT_WRITE_EVIDENCE !== '0';

/** @param {string} script @param {string[]} arguments_ */
function powershell(script,arguments_) {
  return ps('powershell.exe',['-NoProfile','-NonInteractive',script,...arguments_],{ windowsHide:true,timeout:60_000 });
}

async function processIds() {
  const { stdout } = await powershell('-Command',['Get-Process POWERPNT -ErrorAction SilentlyContinue | Sort-Object Id | Select-Object -ExpandProperty Id; exit 0']);
  return stdout.trim();
}

/** @param {string} file @param {string} directory @param {number} count */
async function render(file,directory,count) {
  await powershell('-File',[resolve('scripts/pptx-render.ps1'),'-Path',file,'-Out',directory]);
  return Array.from({length:count},(_,i) => join(directory,'slide-' + (i+1) + '.png'));
}

/** @param {string} file @returns {Promise<Raster>} */
async function raster(file) {
  const { data,info } = await sharp(file).flatten({background:'#ffffff'}).toColourspace('srgb').removeAlpha().raw().toBuffer({resolveWithObject:true});
  return { data,width:info.width,height:info.height };
}

/** @param {Raster} raster @param {number} x @param {number} y */
function pixel(raster,x,y) {
  const start = (raster.width*y + x)*3;
  return [...raster.data.subarray(start,start+3)];
}

/** @param {Raster} image @param {Box} region @param {number[]} color @param {'row'|'column'} direction */
function inkRows(image,region,color,direction) {
  /** @type {Box[]} */
  const result = [];
  const rows = direction === 'row';
  const length = rows ? region.h : region.w, breadth = rows ? region.w : region.h;
  /** @type {{start:number,end:number,near:number,far:number}|undefined} */
  let band;
  for (let i = 0; i <= length; i++) {
    let near = Infinity, far = -Infinity;
    if (i < length) for (let j = 0; j < breadth; j++) {
      const rgb = pixel(image,region.x+(rows ? j : i),region.y+(rows ? i : j));
      if (rgb.every((channel,k) => Math.abs(channel-color[k]) < 75)) {
        near = Math.min(near,j); far = j;
      }
    }
    if (Number.isFinite(near)) {
      band ??= { start:i,end:i,near,far };
      band.end = i;
      band.near = Math.min(band.near,near); band.far = Math.max(band.far,far);
    } else if (band) {
      result.push(rows ? { x:region.x+band.near,y:region.y+band.start,w:band.far-band.near+1,h:band.end-band.start+1 } :
        { x:region.x+band.start,y:region.y+band.near,w:band.end-band.start+1,h:band.far-band.near+1 });
      band = undefined;
    }
  }
  return result;
}

/** @param {Box} first @param {Box} second */
function edgeDelta(first,second) {
  return Math.max(Math.abs(first.x-second.x),Math.abs(first.y-second.y),
    Math.abs(first.x+first.w-second.x-second.w),Math.abs(first.y+first.h-second.y-second.h));
}

/** @param {string} out @param {string[][]} rows */
async function sheet(out,rows) {
  const layers = [];
  let top = 0, width = 0;
  for (const row of rows) {
    let left = 0, height = 0;
    for (const input of row) {
      const size = await sharp(input).metadata();
      layers.push({input,left,top});
      left += size.width + 12; height = Math.max(height,size.height);
    }
    width = Math.max(width,left-12);
    top += height + 12;
  }
  await sharp({create:{width,height:top-12,channels:3,background:'#d5d8db'}}).composite(layers).png().toFile(join(evidence,out));
}

/** @param {string} file */
async function testPhoto(file) {
  const stripes = '<svg width="360" height="200" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g"><stop stop-color="#305f84"/>' +
    '<stop offset="1" stop-color="#8db696"/></linearGradient></defs><rect width="360" height="200" fill="url(#g)"/>' +
    '<path d="M0 32H360 M0 92H360 M0 152H360 M36 0V200 M140 0V200 M246 0V200 M324 0V200" stroke="#edf0ad" stroke-width="7"/>' +
    '<circle cx="203" cy="114" r="31" fill="#a85456"/><circle cx="117" cy="73" r="24" fill="#475cbd"/></svg>';
  await sharp(Buffer.from(stripes)).png().toFile(file);
}

test('PowerPoint COM renders the exported, editable slides', { timeout:150000 }, async t => {
  const f = await pptxFixture(t);
  const { temp,exportPptx } = f;
  if (writeEvidence) await mkdir(evidence,{recursive:true});
  const source = join(temp,'test-photo.png');
  await testPhoto(source);
  const drawing = await f.create('Drawing and pictures',640,420);
  const art = [
    { name:'Rounded',type:'rect',x:24,y:24,w:148,h:76,radius:16,fill:'#2b6078' },
    { name:'Bottom border',type:'rect',x:204,y:24,w:134,h:76,fill:'#e9ebed',stroke:{color:'#762743',width:3,sides:['bottom']} },
    { name:'Dashes',type:'line',x:24,y:138,length:200,direction:'horizontal',stroke:{color:'#762743',width:2,dash:[8,5]} },
    { type:'ellipse',x:375,y:25,w:90,h:66,fill:'#3c72aa',stroke:{color:'#273958',width:2} },
    { type:'line',x1:520,y1:30,x2:599,y2:107,stroke:{color:'#3e9760',width:4} },
    { type:'image',x:24,y:192,w:184,h:192,path:source,fit:'cover',radius:16 },
    { type:'image',x:236,y:192,w:130,h:88,path:source,fit:'contain' },
    { type:'icon',name:'coffee',x:410,y:192,w:64,h:64,color:'#762743' },
    { type:'svg',x:496,y:188,w:96,h:84,color:'#1e6d75',
      markup:'<svg viewBox="0 0 96 84"><path fill="currentColor" d="M8 76L48 8L88 76Z"/><circle cx="48" cy="53" r="13" fill="#fff"/></svg>' }
  ];
  await f.add(drawing,art);
  const artShot = await f.screenshot(drawing);
  const artDeck = await exportPptx({document:drawing});
  const before = await processIds();
  const [artPowerPoint] = await render(artDeck.path,join(temp,'art'),1);
  const after = await processIds();
  const [drawn,reference] = await Promise.all([artPowerPoint,artShot].map(raster));
  const actual = await sharp(artPowerPoint).toBuffer();
  await t.test('P4 · editable shapes and pictures under the default compare metric', async s => {
    const result = await compareImages(actual,artShot);
    s.diagnostic((result.mismatch*100) + '% mismatch');
    assert(result.mismatch <= 0.02);
  });
  await t.test('P7 · cover crop and rounded picture', async s => {
    const result = await compareImages(actual,artShot,undefined,{x:24,y:192,w:184,h:192});
    s.diagnostic((result.regionMismatch ?? 1)*100 + '% mismatch');
    assert((result.regionMismatch ?? 1) <= 0.02);
  });
  await t.test('P8 · rounded corners, bottom-only border and dash positions', s => {
    const regions = [
      ...[[24,24],[155,24],[24,83],[155,83]].map(([x,y]) => ({x,y,w:17,h:17})),
      {x:200,y:20,w:141,h:85}, {x:22,y:134,w:205,h:10}
    ];
    let worst = 0;
    for (const [index,region] of regions.entries()) {
      const color = index < 4 ? [43,96,120] : [118,39,67];
      const direction = index === 5 ? 'column' : 'row';
      const a = inkRows(drawn,region,color,direction);
      const b = inkRows(reference,region,color,direction);
      assert.equal(a.length,b.length);
      assert(a.length);
      for (const [j,item] of a.entries()) worst = Math.max(worst,edgeDelta(item,b[j]));
    }
    for (const [cx,cy,dx,dy] of [[24,24,1,1],[171,24,-1,1],[24,99,1,-1],[171,99,-1,-1]]) {
      for (let row=0; row<16; row++) {
        const edge = (/** @type {Raster} */ image) => Array.from({length:17},(_, i) => i)
          .find(i => pixel(image,cx+i*dx,cy+row*dy)[0] < 145) ?? 17;
        worst = Math.max(worst,Math.abs(edge(drawn)-edge(reference)));
      }
    }
    s.diagnostic('maximum ' + worst + 'px');
    assert(worst <= 2);
  });
  await t.test('P9 · icon and SVG remain visible in the rasterized picture objects', async s => {
    for (const region of [{x:410,y:192,w:64,h:64},{x:496,y:188,w:96,h:84}]) {
      const result = await compareImages(actual,artShot,undefined,region);
      const mask = (/** @type {Raster} */ image) => Array.from({length:region.h},(_,y) =>
        Array.from({length:region.w},(_,x) => pixel(image,region.x+x,region.y+y).some(channel => channel < 180)).filter(Boolean).length)
        .reduce((sum,n) => sum+n,0);
      s.diagnostic((result.regionMismatch ?? 1)*100 + '% mismatch, ' + mask(drawn) + ' foreground pixels');
      assert(mask(drawn)>0);
      assert((result.regionMismatch ?? 1) <= 0.03);
    }
  });
  await t.test('P11 · isolated render stops and an already running session survives', async s => {
    assert.equal(after,before);
    const { stdout } = await powershell('-File',[resolve('test/pptx-reuse.ps1'),'-Path',artDeck.path,'-Out',join(temp,'reuse')]);
    s.diagnostic((before ? 'prior PID ' + before : 'no PowerPoint process before or after') + ', ' + stdout.trim());
  });

  const catalog = /** @type {{fonts:Array<{family:string}>}} */ (JSON.parse(await readFile('library/fonts.json','utf8')));
  const faces = await installedFaces();
  const overlap = catalog.fonts.map(font => font.family).filter(name => matchingFaces(faces,name).length);
  const font = overlap.includes('Pretendard') ? 'Pretendard' : overlap[0];
  t.diagnostic('installed catalog families: ' + overlap.join(', '));
  await t.test('P5 · 12 text boxes match ink edges and line counts', { skip:!font && 'installed catalog font unavailable' }, async s => {
    const document = await f.create('Typography',1056,864);
    const examples = ['This month','Room 58 • Year 2026','근무 시간 12시','Hello again\n13:22 PM','가나다라\n마바사아',
      'Two explicit lines\nLetter space','Right aligned','이번 달 원두\n로스터리', 'Hard wrap words on a narrow fixed box',
      'Carefully spaced','Center Aligned', 'Bold text 800위'];
    const specs = examples.map((text,i) => ({
      type:'text',text,font,x:24+(i%2)*516,y:16+Math.floor(i/2)*142,
      w:i===8 ? 210 : 476,size:[24,32,36,29,32,25,35,32,22,35,28,34][i],
      lineHeight:[34,36,42,34,40,36,42,43,29,47,38,49][i],
      weight:i===11 ? 700 : 400,letterSpacing:[5,9].includes(i) ? 1.8 : 0,
      align:[6,7,9].includes(i) ? 'right' : i===10 ? 'center' : 'left',color:'#183646'
    }));
    await f.add(document,specs);
    const screenshot = await f.screenshot(document);
    const result = await exportPptx({document});
    const [png] = await render(result.path,join(temp,'typography'),1);
    const [ppt,browser] = await Promise.all([png,screenshot].map(raster));
    let worst = 0;
    const lines = [];
    for (const [i,spec] of specs.entries()) {
      const region = {x:spec.x-5,y:spec.y-8,w:spec.w+15,h:140};
      const rows = (/** @type {Raster} */ image) => inkRows(image,region,[24,54,70],'row');
      const expected = rows(browser), got = rows(ppt);
      lines.push(got.length);
      assert(expected.length>0,i + ' visible browser lines');
      assert.equal(got.length,expected.length,i + ' line count');
      for (const [j,box] of got.entries()) {
        const error = edgeDelta(box,expected[j]);
        if (error > 3) s.diagnostic('text ' + (i+1) + ', line ' + (j+1) + ': ' +
          JSON.stringify(box) + ' vs ' + JSON.stringify(expected[j]));
        worst = Math.max(worst,error);
      }
    }
    s.diagnostic(font + ', ' + lines.join('/') + ' lines, maximum ' + worst + 'px');
    assert(worst <= 3);
  });

  await t.test('P13 · rotation, gradient, opacity and overlap order', async s => {
    const document = await f.create('Overlapping artwork',640,440);
    const gradient = { type:'linear',angle:180,stops:[{at:0,color:'rgba(7,17,29,0)'},{at:0.55,color:'rgba(7,17,29,0.42)'},{at:1,color:'rgba(7,17,29,0.92)'}] };
    await f.add(document,[
      {type:'image',name:'Background photo',x:0,y:0,w:640,h:440,path:source,fit:'cover'},
      {type:'rect',name:'Gradient',x:0,y:0,w:640,h:440,fill:gradient},
      {type:'rect',name:'Translucent panel',x:170,y:128,w:350,h:166,fill:'rgba(239,220,208,0.72)'},
      {type:'rect',name:'Bottom strip',x:159,y:362,w:481,h:78,fill:'#283444'},
      {type:'text',name:'Vertical text',x:12,y:154,w:160,font:font ?? 'Pretendard',size:30,lineHeight:42,
        rotation:-90,color:'#f246da',text:'SINGSTALT'},
      ...[0,1,2].map(i => ({type:'image',name:'Small photo ' + (i+1),x:184+i*139,y:341,w:112,h:68,radius:8,path:source,fit:'cover'}))
    ]);
    const expected = await f.screenshot(document);
    const deck = await exportPptx({document});
    const [png] = await render(deck.path,join(temp,'overlap'),1);
    const [ppt,browser] = await Promise.all([png,expected].map(raster));
    const vertical = {x:64,y:90,w:55,h:180};
    const needle = (/** @type {Raster} */ source) => inkRows(source,vertical,[242,70,218],'row').reduce((outer,b) => {
      const x = Math.min(outer.x,b.x), y = Math.min(outer.y,b.y);
      return { x,y,w:Math.max(outer.x+outer.w,b.x+b.w)-x,h:Math.max(outer.y+outer.h,b.y+b.h)-y };
    });
    const actualInk = needle(ppt), expectedInk = needle(browser);
    const inkError = edgeDelta(actualInk,expectedInk);
    const channels = [20,220,436].map(y => Math.max(...pixel(ppt,130,y).map((channel,i) => Math.abs(channel-pixel(browser,130,y)[i]))));
    const panel = await compareImages(await sharp(png).toBuffer(),expected,undefined,{x:170,y:128,w:350,h:166});
    const smallPhotos = await compareImages(await sharp(png).toBuffer(),expected,undefined,{x:184,y:364,w:390,h:42});
    const { slides } = await inspectPptx(deck.path);
    const order = objects(slides[0]).map(object => object.match(/name="([^"]+)"/)?.[1]);
    s.diagnostic('rotated ink ' + inkError + 'px ' + JSON.stringify(actualInk) + ' vs ' + JSON.stringify(expectedInk) +
      ', gradient ΔRGB ' + channels.join('/') + ', panel ' +
      (panel.regionMismatch ?? 1)*100 + '%, photos on strip ' + (smallPhotos.regionMismatch ?? 1)*100 + '%');
    assert(inkError <= 4);
    assert(channels.every(value => value <= 12));
    assert((panel.regionMismatch ?? 1) <= 0.03);
    assert(order.indexOf('Background photo') < order.indexOf('Translucent panel'));
    assert(order.indexOf('Bottom strip') < order.indexOf('Small photo 1'));
    assert((smallPhotos.regionMismatch ?? 1) <= 0.03);
  });

  await t.test('radial fill · native center, stops and ellipse comparison', async s => {
    const document = await f.create('Radial fill',520,360);
    const { frame:ellipse } = /** @type {{frame:{id:string}}} */ (await f.app.service.createFrame(f.app.store.get(document),
      {name:'Ellipse',width:520,height:360}));
    const fill = {
      type:'radial',cx:0.35,cy:0.42,r:0.48,stops:[{at:0,color:'#10234c'},{at:0.45,color:'#19865c'},{at:1,color:'#e2b341'}]
    };
    await f.add(document,[{type:'rect',name:'Circle',x:50,y:50,w:240,h:240,fill},
      {type:'rect',parent:ellipse.id,name:'Ellipse',x:50,y:50,w:400,h:240,fill}]);
    const deck = await exportPptx({document});
    const [circlePng,ellipsePng] = await render(deck.path,join(temp,'radial'),2);
    /** @param {string} png @param {string} frame @param {number[][]} coordinates */
    async function differences(png,frame,coordinates) {
      const [ppt,browser] = await Promise.all([png,await f.screenshot(document,frame)].map(raster));
      return coordinates.map(([x,y]) => Math.max(...pixel(ppt,x,y).map((channel,i) => Math.abs(channel-pixel(browser,x,y)[i]))));
    }
    const circle = await differences(circlePng,'root',[[134,151],[186,151],[134,203],[64,151],[270,151]]);
    const stretched = await differences(ellipsePng,ellipse.id,[[190,151],[245,151],[190,209],[91,151],[419,151]]);
    s.diagnostic('radial circle channel deltas ' + circle.join('/') + ', ellipse ' + stretched.join('/'));
    assert(circle.every(delta => delta <= 12));
  });

  await t.test('font inspection · compare binary weight with Office family aliases',
    { skip:!matchingFaces(faces,'Pretendard Medium').length || !matchingFaces(faces,'Pretendard ExtraBold').length }, async s => {
      const html = join(temp,'font-weights.html');
      const weights = [['Pretendard',400],['Pretendard',500],['Pretendard Medium',400],
        ['Pretendard',700],['Pretendard',800],['Pretendard ExtraBold',400]];
      await writeFile(html,'<!doctype html><meta charset="utf-8"><style>body{margin:0;background:white}' +
        'div{height:85px;padding-left:12px;font-size:47px;line-height:77px;color:black}</style>' +
        weights.map(([family,weight]) =>
          '<div style="font-family:\'' + family + '\';font-weight:' + weight + '">Hamburgefonts 780</div>').join(''));
      const deck = await exportPptx({html,width:520,height:510});
      const [png] = await render(deck.path,join(temp,'font-weights'),1);
      const image = await raster(png);
      const counts = weights.map((_,index) => {
        let dark = 0;
        for (let y=index*85; y<(index+1)*85; y++) for (let x=0; x<image.width; x++) {
          if (image.data[(y*image.width+x)*3]<128) dark++;
        }
        return dark;
      });
      s.diagnostic('400, 500, Medium, 700, 800, ExtraBold dark pixels: ' + counts.join('/'));
      const { slides } = await inspectPptx(deck.path);
      const fields = objects(slides[0]).filter(shape => shape.includes('<p:txBody>'));
      assert.deepEqual(fields.map(shape => shape.match(/<a:rPr sz="\d+" b="(\d)"/)?.[1]),['0','0','0','1','1','0']);
      assert(fields[2].includes('typeface="Pretendard Medium"') && fields[5].includes('typeface="Pretendard ExtraBold"'));
    });

  await t.test('P12 · HTML graphics compared with actual PowerPoint PNG', async s => {
    const chrome = await chromium.launch({ channel:'chrome',headless:true });
    /** @type {string[][]} */
    const comparisons = [];
    const mismatches = [];
    try {
      const page = await chrome.newPage({ viewport:{width:1536,height:1024} });
      for (const [index,file] of htmlInputs.entries()) {
        const name = ['landing','console'][index];
        const deck = await exportPptx({html:file,width:1536,height:1024,out:join(temp,name+'.pptx')});
        const [ppt] = await render(deck.path,join(temp,name),1);
        await page.goto(pathToFileURL(file).href);
        await page.evaluate(() => document.fonts.ready.then(() => {}));
        const screenshot = join(temp,name+'.png');
        await page.screenshot({path:screenshot});
        const { textRects, graphicRects } = await page.evaluate(() => {
          const range = document.createRange(), walker = document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
          const textRects = [];
          for (let text = walker.nextNode(); text; text = walker.nextNode()) {
            if (!text.textContent?.trim() || !text.parentElement || text.parentElement.closest('svg,script,style') ||
                getComputedStyle(text.parentElement).visibility !== 'visible') continue;
            range.selectNodeContents(text);
            for (const box of range.getClientRects()) textRects.push({x:box.x,y:box.y,w:box.width,h:box.height});
          }
          const graphicRects = [...document.body.querySelectorAll('*')].flatMap(element => {
            if (element.parentElement?.closest('svg')) return [];
            const style = getComputedStyle(element);
            if (style.visibility !== 'visible' || Number(style.opacity) === 0) return [];
            const picture = element.matches('img,svg,canvas');
            const background = style.backgroundColor !== 'rgba(0, 0, 0, 0)' || style.backgroundImage !== 'none';
            const border = ['Top','Right','Bottom','Left'].some(side =>
              Number.parseFloat(style.getPropertyValue('border-' + side.toLowerCase() + '-width')) > 0);
            if (!picture && !background && !border) return [];
            const {x,y,width:w,height:h} = element.getBoundingClientRect();
            return w && h ? [{x,y,w,h}] : [];
          });
          return { textRects,graphicRects };
        });
        const comparison = await compareImages(await sharp(ppt).toBuffer(),screenshot);
        const mask = new Uint8Array(1536*1024);
        /** @param {Box[]} boxes @param {number} padding @param {number} value */
        function mark(boxes,padding,value) {
          for (const {x,y,w,h} of boxes) for (let row = Math.max(0,Math.floor(y)-padding); row < Math.min(1024,Math.ceil(y+h)+padding); row++) {
            const left = Math.max(0,Math.floor(x)-padding), right = Math.min(1536,Math.ceil(x+w)+padding);
            if (right > left) mask.fill(value,row*1536+left,row*1536+right);
          }
        }
        mark(graphicRects,0,1);
        mark(textRects,3,0);
        const diff = (await sharp(comparison.diff).raw().toBuffer());
        let bad = 0, total = 0;
        for (let i=0; i<mask.length; i++) if (mask[i]) {
          total++;
          if (diff[i*3]===220 && diff[i*3+1]===31 && diff[i*3+2]===68) bad++;
        }
        comparisons.push([ppt,screenshot]);
        if (writeEvidence) await copyFile(deck.path,join(evidence,'from-html-'+name+'.pptx'));
        s.diagnostic(name + ' ' + bad/total*100 + '% in graphics excluding text, ' + total + ' pixels and ' + comparison.mismatch*100 + '% full-slide');
        mismatches.push(bad/total);
      }
      assert(mismatches.every(value => value <= 0.03));
    } finally {
      await chrome.close();
      if (writeEvidence && comparisons.length) await sheet('pptx-from-html.png',comparisons);
    }
  });

  if (writeEvidence) {
    for (const [document,name] of [[ 'demo','demo' ],[ firstRun,'first-run' ]]) {
      const start = performance.now();
      const deck = await exportPptx({ document });
      t.diagnostic(name + ' export ' + (performance.now()-start) + 'ms');
      await copyFile(deck.path,join(evidence,name+'.pptx'));
      const screenshots = [];
      for (const frame of f.frames(document)) screenshots.push(await f.screenshot(document,frame.id));
      const office = await render(deck.path,join(temp,name),deck.slides);
      await sheet('pptx-'+name+'.png',name === 'demo' ? [[office[0],screenshots[0]]] : [office,screenshots]);
    }
  }
});
