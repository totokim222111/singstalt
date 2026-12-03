import assert from 'node:assert/strict';
import { copyFile, cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { startDemo } from '../examples/demo.js';
import { callJson, connect } from './fixtures.js';
import { roots } from '../core/scene.js';
import { openStore } from '../server/store.js';

/** @typedef {{path:string,slides:number,fonts:string[],warnings:Array<{type:string,font?:string,detail?:string}>}} Exported */
/** @typedef {import('../core/scene.js').Box} Box */
export const firstRun = 'd-0a2c2c19-27a8-4802';
export const htmlInputs = ['terra-direct','terra-direct-B'].map(name => resolve('test/fixtures',name,'index.html'));

/** @param {string} directory @param {import('../server/store.js').Entry} demo */
export async function legacyDemo(directory, demo) {
  const location = join(directory, 'legacy');
  await mkdir(join(location, 'demo'), { recursive: true });
  await copyFile(resolve('test/fixtures/full-run-baseline/demo.ops.jsonl'), join(location, 'demo', 'ops.jsonl'));
  const legacy = (await openStore(location)).get('demo');
  // Image crops are content-addressed. The rebuilt demo provides the same assets.
  return { ...legacy, dir: demo.dir };
}

/** @param {import('node:test').TestContext} t */
export async function pptxFixture(t) {
  await mkdir('evidence',{ recursive:true });
  const temp = await mkdtemp(resolve('evidence/pptx-'));
  const dataDir = join(temp,'documents');
  await cp(resolve('test/fixtures/first-run'),join(dataDir,firstRun),{ recursive:true });
  const app = await startDemo({ port:0,dataDir });
  const client = await connect(app.origin);
  // Close browsers and HTTP sessions before removing files on Windows.
  t.after(async () => {
    await client.close();
    await app.close();
    await rm(temp,{ recursive:true,force:true });
  });
  return {
    temp,app,client,
    /** @param {Record<string,unknown>} args */
    exportPptx: args => /** @type {Promise<Exported>} */ (callJson(client,'export_pptx',args)),
    /** @param {string} document */
    frames: document => roots(app.store.get(document).scene),
    /** @param {string} document @param {string} [frame] */
    async screenshot(document,frame) {
      const shot = /** @type {{path:string}} */ (await callJson(client,'screenshot',{ document,frame }));
      return shot.path;
    },
    /** @param {string} name @param {number} width @param {number} height */
    async create(name,width,height) {
      return (/** @type {{document:{id:string}}} */ (await callJson(client,'create_document',{ name,width,height,unit:1 }))).document.id;
    },
    /** @param {string} document @param {Array<Record<string,unknown>>} nodes */
    async add(document,nodes) {
      return callJson(client,'apply_ops',{ document,ops:nodes.map((node,index) =>
        ({ op:'create',node:{ name:'Object ' + index,parent:'root',...node } })) });
    }
  };
}

/** @param {string} path */
export async function inspectPptx(path) {
  const zip = unzipSync(await readFile(path));
  /** @param {string} part */
  function xml(part) {
    assert(zip[part],part);
    return strFromU8(zip[part]);
  }
  const slides = Object.keys(zip).filter(key => /^ppt\/slides\/slide\d+\.xml$/.test(key)).sort((a,b) =>
    Number(a.match(/(\d+)\.xml/)?.[1]) - Number(b.match(/(\d+)\.xml/)?.[1])).map(xml);
  const size = xml('ppt/presentation.xml').match(/<p:sldSz cx="(\d+)" cy="(\d+)"/);
  assert(size);
  return { slides, size:size.slice(1).map(Number), xml };
}

/** @param {string} xml */
export const objects = xml => [...xml.matchAll(/<p:(sp|pic)>[\s\S]*?<\/p:\1>/g)].map(match => match[0]);

/** @param {string} xml */
export function objectBox(xml) {
  const coordinates = xml.match(/<a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/);
  assert(coordinates);
  const [x,y,w,h] = coordinates.slice(1).map(value => Number(value) / 9525);
  return { x,y,w,h };
}

/** @param {string} xml */
export function unescapeXml(xml) {
  /** @type {Record<string,string>} */
  const entities = { amp:'&',lt:'<',gt:'>',quot:'"',apos:"'" };
  return xml.replace(/&(amp|lt|gt|quot|apos);/g, (_, c) => entities[c]);
}

/** @param {string} xml */
export const objectName = xml => unescapeXml(xml.match(/<p:cNvPr id="\d+" name="([^"]*)"/)?.[1] ?? '');
