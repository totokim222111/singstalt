import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { unzipSync } from 'fflate';
import { defaultGrid, defaultTokens, makeScene, replay, roots } from '../core/scene.js';
import { readHistory } from '../scripts/record-source.mjs';
import { findFfmpeg, runFfmpeg } from '../scripts/record-video.mjs';

const exec = promisify(execFile);
const ffmpeg = findFfmpeg();

test('record-live imports stored batches, rebrands historical assets and films the live-to-done transition',
  { timeout: 60_000, skip: !ffmpeg && 'FFmpeg is unavailable' }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'singstalt-record-test-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const source = join(directory, 'original');
    const output = join(directory, 'recorded');
    await mkdir(join(source, 'assets'), { recursive: true });
    const oldName = 'retired-brand';
    const oldAsset = oldName + '.png';
    const oldImage = await sharp({ create: { width: 32, height: 16, channels: 3, background: '#bb0000' } }).png().toBuffer();
    await writeFile(join(source, 'assets', oldAsset), oldImage);
    const newImage = await sharp({ create: { width: 32, height: 16, channels: 3, background: '#215cac' } }).jpeg().toBuffer();
    await writeFile(join(directory, 'replacement.jpg'), newImage);
    const makeNode = (/** @type {string} */ id, /** @type {string} */ type, /** @type {string|null} */ parent,
      /** @type {Record<string,unknown>} */ props = {}) => ({
      id, type, parent, name: id, x: 0, y: 0, w: 80, h: 40, opacity: 1, visible: true, ...props
    });
    const initial = { document: { id: 'test-original', name: oldName, root: 'root', tokens: defaultTokens },
      frame: makeNode('root', 'frame', null, { w: 512, h: 288, grid: defaultGrid, fill: '#ffffff' }), time: Date.now() };
    const groups = [
      [{ op: 'create', node: makeNode('discard', 'frame', 'root', { w: 160, h: 72 }) },
        { op: 'create', node: makeNode('discard-child', 'rect', 'discard') },
        { op: 'create', node: makeNode('image', 'image', 'root', { asset: oldAsset, alt: oldName,
          fromSample: { x: 0, y: 0, w: 32, h: 16 } }) }],
      [{ op: 'create', node: makeNode('vector', 'svg', 'root', {
        markup: '<svg viewBox="0 0 10 10"><rect id="' + oldName + '" width="10" height="10"/></svg>' }) }],
      [{ op: 'layout', edits: [{ id: 'image', props: { x: 8 } }, { id: 'discard-child', props: { x: 12 } }] }],
      [{ op: 'wrap', node: makeNode('group', 'frame', 'root', { w: 180, h: 100, layout: 'stack' }), index: 1,
        items: [{ id: 'image', props: { x: 0 } }, { id: 'vector', props: { x: 0 } }] }]
    ];
    const rows = groups.flatMap((group, batch) => group.map((operation, index) => ({
      batch: 'batch-' + batch, index, total: group.length, label: index ? undefined : oldName + ' ' + batch,
      time: initial.time, operation
    })));
    await writeFile(join(source, 'ops.jsonl'), [{ initial }, ...rows].map(row => JSON.stringify(row)).join('\n') + '\n');
    await writeFile(join(source, 'request.json'), JSON.stringify({ text: oldName, author: oldName }));
    const map = join(directory, 'rebrand.json');
    await writeFile(map, JSON.stringify({
      id: 'test-sample', replace: [{ regex: oldName.toUpperCase(), flags: 'gi', to: 'Sample' }],
      assets: { [oldAsset]: 'replacement.jpg' },
      nodes: { vector: { markup: '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>' } },
      dropNodes: ['discard'], status: { 'Sample 2': '정렬을 확인하는 중' },
      done: '샘플 완성', forbidden: [oldName.toUpperCase()]
    }));
    const args = ['scripts/record-live.mjs', '--source', source, '--map', map, '--out', output,
      '--width', '640', '--height', '360', '--fast'];
    const result = await exec(process.execPath, args, { windowsHide: true });
    assert.match(result.stdout, /금지 문자열·자산 검사 0건/);
    const doc = join(output, 'doc');
    assert.deepEqual((await readdir(doc)).sort(), ['assets', 'ops.jsonl', 'request.json', 'state.json']);
    const copied = await readHistory(doc);
    const scene = replay(makeScene(copied.initial.document, copied.initial.frame), copied.batches);
    assert.deepEqual(Object.keys(scene.nodes).sort(), ['group', 'image', 'root', 'vector']);
    assert.equal(roots(scene).length, 1);
    assert.equal(scene.nodes.image.parent, 'group');
    assert.equal(scene.nodes.image.alt, 'Sample');
    assert.match(scene.nodes.vector.markup ?? '', /circle/);
    assert(!Object.hasOwn(scene.nodes.image, 'fromSample'));
    assert.equal(copied.request?.text, 'Sample');
    assert.deepEqual(copied.batches.map(batch => [batch.id, batch.label, batch.ops.length]),
      [0, 1, 2, 3].map(index => ['batch-' + index, 'Sample ' + index, 1]));
    const files = await readdir(join(doc, 'assets'));
    assert.equal(files.length, 1);
    assert.match(files[0], /^image-[a-f0-9]{24}\.jpg$/);
    assert.equal(scene.nodes.image.asset, files[0]);
    assert.deepEqual(await readFile(join(doc, 'assets', files[0])), newImage);
    const exports = join(output, 'export');
    const deck = (await readdir(exports)).find(file => file.endsWith('.pptx'));
    assert(deck);
    for (const [name, bytes] of Object.entries(unzipSync(await readFile(join(exports, deck))))) {
      assert(!name.includes(oldName));
      assert(!Buffer.from(bytes).equals(oldImage));
      if (/\.(xml|rels)$/.test(name)) assert(!Buffer.from(bytes).toString().toLowerCase().includes(oldName));
    }
    const { operations, playback } = JSON.parse(await readFile(join(output, 'sample.json'), 'utf8'));
    assert.equal(playback.initial.received, 0);
    assert.equal(playback.initial.badge, 'LIVE');
    assert(!playback.initial.bar);
    assert.equal(playback.liveChecks.length, 4);
    assert(playback.liveChecks.every(/** @param {{badge:string,bar:boolean}} sample */ sample => sample.badge === 'LIVE' && !sample.bar));
    assert.equal(playback.maxBacklog, 1);
    assert.equal(playback.beforeDone.rendered, operations);
    assert.equal(playback.beforeDone.received, operations);
    assert(!playback.beforeDone.drawing);
    assert.equal(playback.done.badge, '끝남');
    assert.equal(playback.done.status, '샘플 완성');
    assert(playback.done.bar);
    await runFfmpeg(/** @type {string} */ (ffmpeg), ['-xerror', '-i', join(output, 'live.mp4'), '-f', 'null', '-']);

    await writeFile(map, JSON.stringify({ id: 'blocked-sample', forbidden: [oldName], done: '' }));
    args[args.indexOf(output)] = join(directory, 'blocked');
    await assert.rejects(exec(process.execPath, args, { windowsHide: true }), {
      code: 1, stderr: /공개 검사 실패.*[\s\S]*doc\/ops\.jsonl/
    });
  });
