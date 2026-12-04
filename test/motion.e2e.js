import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { strFromU8, unzipSync } from 'fflate';
import sharp from 'sharp';
import { startServer } from '../server/index.js';
import { call, callJson, connect, exactMismatch } from './fixtures.js';

/** @typedef {import('playwright-core').Page} Page */
/** @typedef {import('playwright-core').Locator} Locator */
/** @typedef {{refs:Record<string,string>}} Applied */
/** @typedef {{path:string}} Saved */
const viewport = { width: 820, height: 600 };
const evidence = resolve('evidence/motion');
const passive = ['spin', 'pump', 'marquee', 'parallax', 'scrub', 'pointer'];
const colors = ['#203d49', '#b95032', '#dab96d', '#49716b'];
const motions = {
  spin: { type:'spin', turn:2, boost:4 }, pump: { type:'pump', y:-40, beat:0.25, boost:0 },
  marquee: { type:'marquee', speed:116, boost:3 }, parallax: { type:'parallax', y:80 },
  scrub: { type:'scrub', rotate:180, x:40, scale:1.2 }, reveal: { type:'reveal', from:'bottom', duration:0.25 },
  pointer: { type:'pointer', x:24, y:16 }, swap: { type:'swap', duration:0.16 }, compare: { type:'compare' }
};

/** @param {string} ref @param {Record<string,unknown>} props */
const createNode = (ref, props) => ({ op:'create', ref, node:{ type:'rect', ...props } });
/** @param {string} id @param {unknown} motion */
const change = (id, motion) => ({ op:'update', id, props:{ motion } });
/** @param {Locator} locator @param {string} key */
const css = (locator, key) => locator.evaluate((el, property) => getComputedStyle(el).getPropertyValue(property), key);
/** @param {Locator} locator */
async function offset(locator) {
  const cssValue = await css(locator, 'translate');
  return (cssValue === 'none' ? [0, 0] : cssValue.split(' ').map(parseFloat)).concat(0).slice(0, 2);
}

/** @param {Page} page @param {number} y */
async function scroll(page, y) {
  await page.evaluate(async y => {
    scrollTo(0, y);
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
  }, y);
}

/** @param {Locator} target @param {number} time */
async function freeze(target, time) {
  await target.evaluate(async (el, time) => {
    const [animation] = el.getAnimations();
    animation.pause();
    await animation.ready;
    animation.currentTime = time;
  }, time);
}

/** @param {Buffer} png @param {number} x @param {number} y */
async function pixel(png, x, y) {
  const rgb = await sharp(png).extract({ left:x, top:y, width:1, height:1 }).removeAlpha().raw().toBuffer();
  return '#' + rgb.toString('hex');
}

/** @param {string} file @param {Buffer[]} images @param {string[]} labels */
async function sheet(file, images, labels) {
  const gap = 12, label = 28;
  const sizes = await Promise.all(images.map(buffer => sharp(buffer).metadata()));
  const width = sizes.reduce((total, item) => total + item.width + gap, gap);
  const height = Math.max(...sizes.map(item => item.height)) + label + 2 * gap;
  let left = gap;
  const tiles = images.flatMap((input, index) => {
    const tile = { input, left, top:gap + label };
    const caption = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="' + sizes[index].width + '" height="28">' +
      '<text x="0" y="19" font-family="monospace" font-size="14" fill="#222">' + labels[index] + '</text></svg>');
    const title = { input:caption, left, top:gap };
    left += sizes[index].width + gap;
    return [title, tile];
  });
  await sharp({ create:{ width, height, channels:3, background:'#efebe2' } }).composite(tiles).png().toFile(join(evidence, file));
}

test('Node motion in standalone HTML and the prototype', { timeout: 90000 }, async t => {
  await mkdir(evidence, { recursive:true });
  const dataDir = await mkdtemp(join(evidence, 'e2e-'));
  t.after(() => rm(dataDir, { recursive:true, force:true }));
  const app = await startServer({ port:0, dataDir });
  const client = await connect(app.origin);
  const browser = await chromium.launch({ channel:'chrome', headless:true });
  t.after(async () => { await browser.close(); await client.close(); await app.close(); });

  /** @param {string} name @param {number} width @param {number} height */
  const create = async (name, width, height) =>
    (await /** @type {Promise<{document:{id:string}}>} */ (callJson(client, 'create_document', {
      name, width, height, unit:1
    }))).document.id;
  /** @param {string} document @param {unknown[]} ops */
  const apply = (document, ops) => /** @type {Promise<Applied>} */ (callJson(client, 'apply_ops', { document, ops }));
  /** @param {string} document */
  const exportHtml = (document) => /** @type {Promise<Saved>} */ (callJson(client, 'export_html', { document }));
  /** @param {string} document */
  async function screenshot(document) {
    const output = await call(client, 'screenshot', { document });
    const image = output.content.find(item => item.type === 'image');
    assert(image && !output.isError);
    return Buffer.from(image.data, 'base64');
  }

  await t.test('N1 · Strict schema, sibling order, defaults, instance placement and removal', async () => {
    const document = await create('스키마', 420, 420);
    const entries = Object.entries(motions);
    const applied = await apply(document, entries.map(([ref, motion]) => createNode(ref, {
      type:ref === 'marquee' ? 'frame' : 'rect', motion
    })));
    const scene = () => app.store.get(document).scene;
    const id = applied.refs.pump;
    const defaults = {
      spin:{ reverse:false }, pump:{ x:0 }, marquee:{ reverse:false }, parallax:{ x:0 },
      scrub:{}, reveal:{}, pointer:{}, swap:{}, compare:{ value:50 }
    };
    for (const [name, spec] of entries) {
      assert.deepEqual(scene().nodes[applied.refs[name]].motion, { ...spec, ...defaults[/** @type {keyof typeof defaults} */ (name)] });
    }
    /** @type {Array<[keyof typeof motions,Record<string,unknown>]>} */
    const schemaErrors = [
      ['spin', { turn:0.19 }], ['spin', { reverse:'yes' }], ['pump', { y:2001 }],
      ['marquee', { speed:0 }], ['parallax', { x:401 }], ['scrub', { scale:0.05 }],
      ['reveal', { from:'diagonal' }], ['pointer', { y:65 }], ['swap', { duration:3.01 }], ['compare', { value:101 }]
    ];
    const rejects = [...schemaErrors.map(([key, invalid]) => change(applied.refs[key], { ...motions[key], ...invalid })),
    ...entries.map(([key, spec]) => change(applied.refs[key], { ...spec, unexpected:0 })),
    change(id, { type:'pump', x:0, y:0 }), change(id, { type:'pointer' }), change(id, { type:'parallax' }),
    change(id, { type:'scrub' }), change(id, { type:'marquee' }), change(id, { type:'other' }),
    change(applied.refs.spin, { type:'swap' }), change('root', { type:'compare' }),
    { op:'move', id:applied.refs.swap, index:0 }];
    const saved = scene();
    for (const op of rejects) {
      const result = await call(client, 'apply_ops', { document, ops:[op] });
      assert(result.isError, JSON.stringify(op));
      assert.equal(result.structuredContent?.index, 0);
      assert.match(JSON.stringify(result.content), /조작 인덱스.*(?:이어야|이하여야|아니어야|허용되지|입력하세요|올바르지|필요합니다|줄 수 있습니다)/);
      assert.equal(scene(), saved);
    }
    await apply(document, [change(id, null), change(applied.refs.spin, { type:'spin' })]);
    assert(!Object.hasOwn(scene().nodes[id], 'motion'));
    assert.deepEqual(scene().nodes[applied.refs.spin].motion, { type:'spin', turn:8, boost:4, reverse:false });
    await callJson(client, 'define_component', { document, node:applied.refs.spin, name:'Disc' });
    const { refs } = await apply(document, [createNode('instance', { type:'instance', component:'Disc', motion:{ type:'spin', turn:3 } })]);
    assert.deepEqual(scene().nodes[refs.instance].motion, { type:'spin', turn:3, boost:4, reverse:false });
    await apply(document, [change(refs.instance, null)]);
    assert(!Object.hasOwn(scene().nodes[refs.instance], 'motion'));
    assert.match(JSON.stringify((await call(client, 'get_tree', { document })).content), /움직임: spin · 8초 · 가속 4/);
    assert.match(JSON.stringify((await call(client, 'get_guide', { topic:'nodes' })).content), /## 움직임/);
  });

  const document = await create('움직이는 부품', 1440, 2880);
  const { refs } = await apply(document, [
    { op:'update', id:'root', props:{ fill:'#f3efe5' } },
    createNode('spin', { type:'frame', name:'레코드판', x:36, y:40, w:164, h:164, fill:'#202e32', radius:82, rotation:15 }),
    createNode('groove', { parent:'$spin', type:'ellipse', x:12, y:12, w:140, h:140, stroke:{ width:1, color:'#607578' } }),
    createNode('groove2', { parent:'$spin', type:'ellipse', x:21, y:21, w:122, h:122, stroke:{ width:1, color:'#607578' } }),
    createNode('label', { parent:'$spin', type:'ellipse', x:50, y:50, w:64, h:64, fill:'#dab96d' }),
    createNode('pin', { parent:'$spin', type:'ellipse', x:78, y:78, w:8, h:8, fill:'#202e32' }),
    createNode('mark', { parent:'$spin', x:76, y:55, w:12, h:17, fill:'#b95032' }),
    createNode('pump', { x:230, y:108, w:58, h:82, fill:'#49716b' }),
    createNode('scrub', { x:340, y:56, w:92, h:92, fill:'#dab96d', rotation:10 }),
    createNode('pointer', { x:504, y:72, w:96, h:76, fill:'#b95032' }),
    createNode('marquee', { type:'frame', x:36, y:256, w:540, h:72, layout:'stack', direction:'row' }),
    ...colors.map((fill, i) => createNode('band' + i, {
      parent:'$marquee', x:0, y:0, w: [52, 88, 40, 64][i], h:72, fill,
      ...(i === 0 ? { link:{ url:'https://example.com/' } } : {})
    })),
    createNode('swapHost', { type:'frame', x:40, y:388, w:200, h:136 }),
    createNode('swapBefore', { parent:'$swapHost', w:200, h:136, name:'Swap before', fill:colors[0] }),
    createNode('swap', { parent:'$swapHost', w:200, h:136, name:'Swap after', fill:colors[1] }),
    createNode('compareHost', { type:'frame', x:280, y:388, w:240, h:136 }),
    createNode('compareBefore', { parent:'$compareHost', w:240, h:136, fill:colors[2] }),
    createNode('compare', { parent:'$compareHost', w:240, h:136, fill:colors[3] }),
    createNode('landscape', { x:602, y:636, w:190, h:230, fill:'#a9b8ad' }),
    createNode('parallax', { x:624, y:704, w:140, h:120, type:'ellipse', fill:'#203d49' }),
    createNode('reveal', { x:40, y:1000, w:200, h:144, fill:'#b95032' }),
    createNode('lower', { x:36, y:1450, w:1368, h:600, fill:'#dbd1bd' }),
    createNode('footer', { x:36, y:2500, w:1368, h:300, fill:'#49716b' })
  ]);
  const before = await screenshot(document);
  const beforeHtml = await readFile((await exportHtml(document)).path, 'utf8');
  await apply(document, [...passive, 'reveal'].map(name => change(refs[name], motions[/** @type {keyof typeof motions} */ (name)])));
  const still = await screenshot(document);
  await apply(document, [change(refs.swap, motions.swap), change(refs.compare, motions.compare)]);
  const finalStill = await screenshot(document);
  const url = pathToFileURL((await exportHtml(document)).path).href;
  const path = app.origin + '/d/' + document;
  await callJson(client, 'set_status', { document, state:'done' });

  await t.test('N2 · Static render matches pixel for pixel and shows the correct swap and compare sides', async () => {
    assert.equal(await exactMismatch(before, still), 0);
    assert.equal(await pixel(finalStill, 80, 430), colors[0]);
    assert.equal(await pixel(finalStill, 340, 430), colors[2]);
    assert.equal(await pixel(finalStill, 460, 430), colors[3]);
  });
  await t.test('N3 · HTML without motion omits attributes and runtime', () => {
    assert.doesNotMatch(beforeHtml, /data-motion|enableMotion/);
  });

  /** @param {import('playwright-core').BrowserContextOptions} [options] @param {string} [suffix] */
  async function open(options, suffix = '') {
    const page = await browser.newPage({ viewport, ...options });
    page.on('pageerror', error => assert.fail(error.stack ?? error.message));
    await page.goto(url + suffix);
    return page;
  }
  /** @param {Page | import('playwright-core').FrameLocator} page @param {string} name */
  const layer = (page, name) => page.locator('[data-node-id="' + refs[name] + '"]');
  /** @param {Locator} locator @param {'running'|'paused'} state */
  async function waitState(locator, state) {
    await locator.evaluate(async (el, state) => {
      const deadline = performance.now() + 1500;
      while (el.getAnimations()[0]?.playState !== state && performance.now() < deadline) await new Promise(requestAnimationFrame);
      if (el.getAnimations()[0]?.playState !== state) throw new Error('Expected ' + state);
      await el.getAnimations()[0].ready;
      await new Promise(requestAnimationFrame);
    }, state);
  }

  const page = await open();
  t.after(() => page.close());
  const spin = layer(page, 'spin');
  const strip = layer(page, 'marquee');
  const track = strip.locator('[data-motion-track]');

  await t.test('N4 · Spin duration, smooth scroll boost, visual evidence and pause off screen', async s => {
    await waitState(spin, 'running');
    const sample = await spin.evaluate(async el => {
      const start = performance.now();
      const initial = parseFloat(getComputedStyle(el).rotate);
      let turned = 0;
      let last = initial, half = last;
      while (performance.now() - start < 2000) {
        await new Promise(requestAnimationFrame);
        const angle = parseFloat(getComputedStyle(el).rotate);
        turned += (angle - last + 540) % 360 - 180;
        last = angle;
        if (performance.now() - start < 500) half = angle;
      }
      return { turned, start:initial, half, transform:getComputedStyle(el).transform };
    });
    assert.notEqual(sample.start, sample.half);
    assert(Math.abs(sample.turned - 360) <= 54, JSON.stringify(sample));
    assert.equal(sample.transform, 'none');
    const rates = await spin.evaluate(async el => {
      const [animation] = el.getAnimations();
      const rates = [animation.playbackRate];
      let now = await new Promise(requestAnimationFrame);
      const start = now;
      while (now - start < 530) {
        // A rapid wheel-like scroll while the disc remains partially in view.
        const phase = (now - start) % 120;
        scrollTo(0, 14 + (phase < 60 ? phase : 120 - phase) * 2.5);
        now = await new Promise(requestAnimationFrame);
        rates.push(animation.playbackRate);
      }
      const stop = now;
      while (now - stop < 1500) {
        now = await new Promise(requestAnimationFrame);
        rates.push(animation.playbackRate);
      }
      return rates;
    });
    const peak = Math.max(...rates), tail = rates.at(-1);
    const jump = Math.max(...rates.slice(1).map((rate, i) => Math.abs(rate - rates[i])));
    s.diagnostic(JSON.stringify({ turn:sample.turned, peak, jump, tail }));
    assert(peak > 2 && tail !== undefined && tail < 1.1 && jump <= 0.5, JSON.stringify({ peak, jump, tail }));
    await scroll(page, 720);
    await waitState(spin, 'paused');
    await scroll(page, 0);
    await waitState(spin, 'running');
    await page.evaluate(() => {
      Object.defineProperty(window.document, 'hidden', { value:true, configurable:true });
      window.document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitState(spin, 'paused');
    await page.evaluate(() => {
      Reflect.deleteProperty(window.document, 'hidden');
      window.document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitState(spin, 'running');
    const images = [];
    for (const ms of [0, 500, 1000, 1500]) {
      await freeze(spin, ms);
      images.push(await page.screenshot({ clip:{ x:25, y:29, width:186, height:186 } }));
    }
    await sheet('spin.png', images, ['0 s', '0.5 s', '1 s', '1.5 s']);
  });

  await t.test('N5 · Pump completes both directions without overshoot', async () => {
    const values = await layer(page, 'pump').evaluate(async el => {
      const samples = [];
      const start = performance.now();
      while (performance.now() - start < 650) {
        await new Promise(requestAnimationFrame);
        samples.push(parseFloat(getComputedStyle(el).translate.split(' ')[1] ?? '0'));
      }
      return samples;
    });
    assert(Math.min(...values) >= -40 && Math.min(...values) < -39);
    assert(Math.max(...values) <= 0 && Math.max(...values) > -1);
  });

  await t.test('N6 · Marquee copies fill every frame of five seconds and reverse on upward scroll', async s => {
    await page.reload();
    await scroll(page, 0);
    const copies = strip.locator('[data-motion-copy]');
    assert(await copies.count() > 1);
    assert(await copies.evaluateAll(nodes => nodes.every(node => node.getAttribute('aria-hidden') === 'true' && node.hasAttribute('inert'))));
    const coverage = await strip.evaluate(async el => {
      const { left, right } = el.getBoundingClientRect();
      const children = [...el.querySelectorAll('[data-motion-track] [data-node-id]')];
      let uncovered = 0, frames = 0;
      const start = performance.now();
      while (performance.now() - start < 5000) {
        await new Promise(requestAnimationFrame);
        let covered = left;
        for (const item of children) {
          const box = item.getBoundingClientRect();
          if (box.left > covered + 0.05) break;
          covered = Math.max(covered, box.right);
          if (covered >= right - 0.05) break;
        }
        uncovered = Math.max(uncovered, right - covered);
        frames++;
      }
      return { uncovered, frames };
    });
    assert(coverage.frames >= 60 && coverage.uncovered <= 0.05, JSON.stringify(coverage));
    const startingRate = await track.evaluate(el => el.getAnimations()[0].playbackRate);
    await scroll(page, 160);
    await scroll(page, 48);
    await page.waitForFunction(() => {
      const animation = window.document.querySelector('[data-motion-track]')?.getAnimations()[0];
      return (animation?.playbackRate ?? 0) < -0.5;
    });
    await scroll(page, 0);
    const endingRate = await track.evaluate(el => el.getAnimations()[0].playbackRate);
    s.diagnostic(JSON.stringify({ ...coverage, startingRate, endingRate }));
    assert(startingRate > 0 && endingRate < 0);
    const images = [];
    for (const ms of [0, 1000, 2000]) {
      await freeze(track, ms);
      const png = await strip.screenshot();
      const row = await sharp(png).extract({ left:0, top:36, width:540, height:1 }).removeAlpha().raw().toBuffer();
      assert(!row.includes(Buffer.from('f3efe5', 'hex')));
      images.push(png);
    }
    await sheet('marquee.png', images, ['0 s', '1 s', '2 s']);
  });

  await t.test('N7 · Parallax barely entered, centered and leaving', async s => {
    const parallax = layer(page, 'parallax');
    const values = [], images = [];
    const positions = [200, 464, 728];
    for (const y of positions) {
      await scroll(page, y);
      values.push((await offset(parallax))[1]);
      images.push(await page.screenshot({ clip:{ x:602, y:0, width:190, height:600 } }));
    }
    s.diagnostic('translateY ' + values.join(', '));
    assert(values[0] > 0 && Math.abs(values[1]) <= 1 && values[2] < 0);
    assert(values.every(n => Math.abs(n) <= 40));
    await sheet('parallax.png', images, positions.map(y => 'Scroll ' + y + ' px'));
  });

  await t.test('N8 · Scrub starts at design position and adds the requested rotation', async () => {
    const scrub = layer(page, 'scrub');
    await scroll(page, 0);
    assert.equal(await css(scrub, 'rotate'), '10deg');
    assert.deepEqual(await offset(scrub), [0, 0]);
    assert.equal(await css(scrub, 'scale'), '1');
    await scroll(page, 200);
    assert(Math.abs(parseFloat(await css(scrub, 'rotate')) - 190) <= 1);
  });

  await t.test('N9 · Reveal waits for 20%, finishes once and is visible with scripts disabled', async () => {
    const reveal = layer(page, 'reveal');
    await page.reload();
    await scroll(page, 409);
    assert.match(await css(reveal, 'clip-path'), /100%/);
    await scroll(page, 450);
    await reveal.evaluate(async el => {
      const deadline = performance.now() + 450;
      while (getComputedStyle(el).clipPath !== 'none' && performance.now() < deadline) await new Promise(requestAnimationFrame);
    });
    assert.equal(await css(reveal, 'clip-path'), 'none');
    await scroll(page, 0);
    assert.equal(await css(reveal, 'clip-path'), 'none');
    const noScript = await open({ javaScriptEnabled:false });
    try {
      assert.equal(await css(layer(noScript, 'reveal'), 'clip-path'), 'none');
      assert.equal(await pixel(await layer(noScript, 'reveal').screenshot(), 20, 20), colors[1]);
    } finally { await noScript.close(); }
  });

  await t.test('N10 · Fine pointer follows and recenters, touch stays still', async () => {
    await page.mouse.move(viewport.width - 1, viewport.height - 1);
    await page.waitForFunction(() => parseFloat(getComputedStyle(/** @type {Element} */ (
      window.document.querySelector('[data-motion*="pointer"]'))).translate) >= 19.2);
    const [x, y] = await offset(layer(page, 'pointer'));
    assert(x >= 19.2 && x <= 24 && y >= 12.8 && y <= 16);
    await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointerout')));
    await page.waitForFunction(() => parseFloat(getComputedStyle(/** @type {Element} */ (
      window.document.querySelector('[data-motion*="pointer"]'))).translate) < 0.4);
    const touch = await open({ hasTouch:true, isMobile:true });
    try {
      await touch.tap('[data-node-id="' + refs.pointer + '"]');
      assert.deepEqual(await offset(layer(touch, 'pointer')), [0, 0]);
      const swapHost = layer(touch, 'swapHost');
      await swapHost.tap();
      await waitOpacity(layer(touch, 'swap'), '1');
      await swapHost.tap();
      await waitOpacity(layer(touch, 'swap'), '0');
    } finally { await touch.close(); }
  });

  /** @param {Locator} target @param {string} value */
  async function waitOpacity(target, value) {
    await target.evaluate(async (el, value) => {
      const deadline = performance.now() + 750;
      while (getComputedStyle(el).opacity !== value && performance.now() < deadline) await new Promise(requestAnimationFrame);
    }, value);
    assert.equal(await css(target, 'opacity'), value);
  }

  await t.test('N11 · Swap responds to hover, departure, keyboard focus and focus leaving', async () => {
    await scroll(page, 0);
    const card = layer(page, 'swapHost'), swap = layer(page, 'swap');
    await card.hover();
    await waitOpacity(swap, '1');
    await page.mouse.move(5, 5);
    await waitOpacity(swap, '0');
    await card.focus();
    await waitOpacity(swap, '1');
    await page.keyboard.press('Tab');
    await waitOpacity(swap, '0');
  });

  await t.test('N12 · Compare has an accessible slider and responds to keyboard and dragging', async () => {
    const photo = layer(page, 'compare');
    const handle = page.getByRole('slider', { name:'전후 경계' });
    assert.equal(await handle.getAttribute('aria-valuenow'), '50');
    await handle.press('ArrowRight');
    assert.equal(await handle.getAttribute('aria-valuenow'), '52');
    assert.match(await css(photo, 'clip-path'), /52%/);
    await handle.press('Shift+ArrowRight');
    assert.equal(await handle.getAttribute('aria-valuenow'), '62');
    await handle.press('Home');
    assert.equal(await handle.getAttribute('aria-valuenow'), '0');
    await handle.press('End');
    assert.equal(await handle.getAttribute('aria-valuenow'), '100');
    const area = await photo.boundingBox();
    assert(area);
    const images = [];
    for (const value of [20, 50, 80]) {
      const thumb = await handle.boundingBox();
      assert(thumb);
      await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2);
      await page.mouse.down();
      await page.mouse.move(area.x + area.width * value / 100, area.y + area.height / 2, { steps:6 });
      await page.mouse.up();
      assert.equal(await handle.getAttribute('aria-valuenow'), String(value));
      assert.match(await css(photo, 'clip-path'), new RegExp(value + '%'));
      await handle.evaluate(el => el.blur());
      const image = await layer(page, 'compareHost').screenshot();
      assert.equal(await pixel(image, area.width * value / 100 - 3, 10), colors[2]);
      assert.equal(await pixel(image, area.width * value / 100, 10), '#ffffff');
      assert.equal(await pixel(image, area.width * value / 100 + 3, 10), colors[3]);
      images.push(image);
    }
    await sheet('compare.png', images, ['20%', '50%', '80%']);
    const touch = await open({ hasTouch:true, isMobile:true });
    try {
      const box = await touch.getByRole('slider', { name:'전후 경계' }).boundingBox();
      assert(box);
      const session = await touch.context().newCDPSession(touch);
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      await session.send('Input.dispatchTouchEvent', { type:'touchStart', touchPoints:[{ x, y }] });
      await session.send('Input.dispatchTouchEvent', { type:'touchMove', touchPoints:[{ x:x - 70, y:y - 52 }] });
      await session.send('Input.dispatchTouchEvent', { type:'touchEnd', touchPoints:[] });
      assert.equal(await touch.evaluate(() => scrollY), 0);
      assert(Number(await touch.getByRole('slider').getAttribute('aria-valuenow')) < 25);
    } finally { await touch.close(); }
  });

  await t.test('N13 · Reduced motion and motion=0 keep static visuals while controls work', async () => {
    for (const [options, suffix] of /** @type {const} */ ([[{ reducedMotion:'reduce' }, ''], [{}, '?motion=0']])) {
      const reducedPage = await open(options, suffix);
      try {
        /** @param {Page} current */
        const read = (current) => current.locator('[data-motion]').evaluateAll(nodes => nodes.map(el => {
          const css = getComputedStyle(el);
          return { rotate:css.rotate, translate:css.translate, scale:css.scale, clip:css.clipPath, opacity:css.opacity };
        }));
        const initial = await read(reducedPage);
        await scroll(reducedPage, 760);
        await reducedPage.mouse.move(801, 581);
        assert.deepEqual(await read(reducedPage), initial);
        assert.equal(await reducedPage.evaluate(() => window.document.getAnimations().length), 0);
        assert.equal(await reducedPage.locator('[data-motion-copy]').count(), 0);
        assert.equal(await css(layer(reducedPage, 'reveal'), 'clip-path'), 'none');
        await scroll(reducedPage, 0);
        await layer(reducedPage, 'swapHost').hover();
        assert.equal(await css(layer(reducedPage, 'swap'), 'opacity'), '1');
        assert.equal(await css(layer(reducedPage, 'swap'), 'transition-duration'), '0s');
        const slider = reducedPage.getByRole('slider', { name:'전후 경계' });
        await slider.press('ArrowLeft');
        assert.equal(await slider.getAttribute('aria-valuenow'), '48');
        assert.match(await css(layer(reducedPage, 'compare'), 'clip-path'), /48%/);
      } finally { await reducedPage.close(); }
    }
  });

  await t.test('N14 · Tall play frame scrolls internally, retains live motion and resizes', async s => {
    const play = await browser.newPage({ viewport:{ width:1100, height:820 } });
    const frame = play.frameLocator('iframe');
    try {
      await play.goto(path + '/play');
      const record = layer(frame, 'spin');
      await waitState(record, 'running');
      assert.equal(await css(frame.locator('html'), 'scrollbar-width'), 'thin');
      const turn = await css(record, 'rotate');
      await record.evaluate(async () => { for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame); });
      assert.notEqual(await css(record, 'rotate'), turn);
      const stage = await play.locator('iframe').boundingBox();
      assert(stage);
      await play.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
      await play.mouse.wheel(0, 300);
      await play.waitForFunction(() => (window.document.querySelector('iframe')?.contentWindow?.scrollY ?? 0) > 0);
      await play.mouse.move(0, 0);
      const images = [];
      for (const y of [0, 1070]) {
        const actual = await frame.locator('html').evaluate(async (_, y) => {
          scrollTo(0, y);
          for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
          return scrollY;
        }, y);
        assert.equal(actual, y);
        await frame.locator('html').evaluate(async (_, y) => {
          const animations = window.document.getAnimations();
          for (const animation of animations) animation.pause();
          await Promise.all(animations.map(animation => animation.ready));
          for (const animation of animations) {
            const timing = animation.effect?.getTiming();
            animation.currentTime = timing?.iterations === Infinity ? 500 : y === 0 ? 0 : Number(timing?.duration);
          }
        }, y);
        images.push(await play.screenshot());
      }
      assert.equal(await play.evaluate(() => scrollY), 0);
      const initialH = Number(await play.locator('iframe').getAttribute('height'));
      assert(initialH < 2880);
      await play.setViewportSize({ width:1100, height:670 });
      await play.waitForFunction(height => Number(window.document.querySelector('iframe')?.height) < height, initialH);
      await sheet('play-long.png', images, ['Inside frame: 0 px', 'Inside frame: 1070 px']);
      await play.goto(path + '/play?motion=0');
      assert.equal(await frame.locator('html').evaluate(() => window.document.getAnimations().length), 0);
      for (const [width, height] of [[1440,900], [390,844]]) {
        await play.setViewportSize(width < 600 ? { width:390, height:844 } : { width:1100, height:820 });
        const short = await create('한 화면', width, height);
        await play.goto(app.origin + '/d/' + short + '/play');
        const iframe = play.locator('iframe');
        await play.waitForFunction(() => window.document.querySelector('iframe')?.style.transform);
        const fitted = await iframe.evaluate((el, size) => {
          const stage = /** @type {Element} */ (el.parentElement).getBoundingClientRect();
          return { height:Number(el.getAttribute('height')), scale:new DOMMatrix(getComputedStyle(el).transform).a,
            before: Math.max(0.01, Math.min((stage.width - 32) / size.width, (stage.height - 32) / size.height)) };
        }, { width, height });
        assert.equal(fitted.height, height);
        assert(Math.abs(fitted.scale - fitted.before) <= 0.000001, JSON.stringify(fitted));
        s.diagnostic(width + '×' + height + ' scale ' + fitted.scale);
        if (width === 1440) {
          // 창보다 조금 긴 한 장짜리 프레임은 잘라서 스크롤하지 않고, 예전처럼 전체를 줄여 보여 준다.
          await play.setViewportSize({ width:1440, height:900 });
          await play.waitForFunction(() => new DOMMatrix(getComputedStyle(/** @type {Element} */ (
            window.document.querySelector('iframe'))).transform).a < 0.9);
          const whole = await iframe.evaluate(el => ({ height:Number(el.getAttribute('height')),
            scale:new DOMMatrix(getComputedStyle(el).transform).a }));
          assert.equal(whole.height, 900);
          assert(Math.abs(whole.scale - 788 / 900) <= 0.000001, JSON.stringify(whole));
          s.diagnostic('1440×900 window: stage 1440×820, whole frame at scale ' + whole.scale);
        }
      }
    } finally { await play.close(); }
  });

  await t.test('N15 · Workspace shows motion properties and both canvases stay still', async () => {
    const work = await browser.newPage({ viewport:{ width:1440, height:900 } });
    try {
      await work.goto(path);
      await work.locator('.sg-layer-name[data-id="' + refs.spin + '"]').click();
      assert.match(await work.locator('#props').innerText(), /움직임\s+spin · 2초 · 가속 4/);
      for (const view of [path, path + '/live']) {
        await work.goto(view);
        const canvas = work.locator('.sg-scene').filter({ has:work.locator('[data-motion]') }).first();
        await canvas.waitFor({ state:'attached' });
        assert.equal(await canvas.evaluate(el => el.getAnimations({ subtree:true }).filter(a => a.playState === 'running').length), 0);
      }
    } finally { await work.close(); }
  });

  await t.test('N16 · PowerPoint export succeeds and skips the hidden swap layer', async () => {
    const html = (await exportHtml(document)).path;
    for (const args of [{ document }, { html, width:1440, height:2880, out:join(dataDir, 'from-html.pptx') }]) {
      const result = await /** @type {Promise<Saved>} */ (callJson(client, 'export_pptx', args));
      const slide = strFromU8(unzipSync(await readFile(result.path))['ppt/slides/slide1.xml']);
      if ('document' in args) assert.match(slide, /Swap before/);
      assert.doesNotMatch(slide, /Swap after|전후 경계|←→/);
    }
  });
});
