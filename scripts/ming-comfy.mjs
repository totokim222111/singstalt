import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const usage = 'node scripts/ming-comfy.mjs --prompt <파일> --out <png> --width W --height H ' +
  '[--seed N] [--steps 12] [--server http://127.0.0.1:8188] [--unet 파일] [--clip 파일] [--vae 파일]';
const { values } = parseArgs({ options: {
  prompt: { type: 'string' }, out: { type: 'string' }, width: { type: 'string' }, height: { type: 'string' },
  seed: { type: 'string' }, steps: { type: 'string', default: '12' },
  server: { type: 'string', default: 'http://127.0.0.1:8188' },
  unet: { type: 'string', default: 'ming_image_0.2_design_int8_convrot.safetensors' },
  clip: { type: 'string', default: 'ming_image_0.2_ling_mini_2.0_int8_convrot.safetensors' },
  vae: { type: 'string', default: 'ming_image_vae_bf16.safetensors' },
  help: { type: 'boolean', short: 'h' }
} });

/** @typedef {{server:string,width:number,height:number,seed:number,steps:number,cfg:1,unet:string,clip:string,vae:string,prefix:string}} Settings */
/** @typedef {{startedAt:number,settings:Settings,prompt_id?:string}} Receipt */
/** @typedef {{filename:string,subfolder:string,type:string}} OutputImage */

/** @param {string|undefined} value @param {string} flag @param {number} minimum */
function integer(value, flag, minimum) {
  const parsed = Number(value);
  if (value === undefined || !/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed < minimum) {
    throw new Error('--' + flag + ' 값은 ' + minimum + ' 이상의 정수여야 합니다.');
  }
  return parsed;
}

/** @param {string} prompt @param {Settings} settings */
function graph(prompt, { width, height, seed, steps, cfg, unet, clip, vae, prefix }) {
  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: unet, weight_dtype: 'default' } },
    '2': { class_type: 'ModelSamplingFlux', inputs: { model: ['1', 0], max_shift: 1.15, base_shift: 0.5, width, height } },
    '3': { class_type: 'CLIPLoader', inputs: { clip_name: clip, type: 'qwen_image', device: 'default' } },
    '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['3', 0], text: prompt } },
    '5': { class_type: 'ConditioningZeroOut', inputs: { conditioning: ['4', 0] } },
    '6': { class_type: 'CFGGuider', inputs: { model: ['2', 0], positive: ['4', 0], negative: ['5', 0], cfg } },
    '7': { class_type: 'RandomNoise', inputs: { noise_seed: seed } },
    '8': { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } },
    '9': { class_type: 'BasicScheduler', inputs: { model: ['2', 0], scheduler: 'simple', steps, denoise: 1 } },
    '10': { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } },
    '11': { class_type: 'SamplerCustomAdvanced', inputs: { noise: ['7', 0], guider: ['6', 0], sampler: ['8', 0], sigmas: ['9', 0], latent_image: ['10', 0] } },
    '12': { class_type: 'VAELoader', inputs: { vae_name: vae } },
    '13': { class_type: 'VAEDecode', inputs: { samples: ['11', 0], vae: ['12', 0] } },
    '14': { class_type: 'SaveImage', inputs: { images: ['13', 0], filename_prefix: prefix } }
  };
}

/** @param {string} server @param {string} path @param {RequestInit} [options] */
async function request(server, path, options) {
  const response = await fetch(server.replace(/\/+$/, '') + path, {
    ...options, redirect: 'error', signal: AbortSignal.timeout(30_000)
  });
  if (!response.ok) throw new Error('ComfyUI ' + path + ' (HTTP ' + response.status + '): ' + await response.text());
  return response;
}

/** @param {string} path @param {string|Buffer} data */
async function replaceFile(path, data) {
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, data, { flag: 'wx' });
    await rename(temp, path);
  } finally { await rm(temp, { force: true }); }
}

/** @param {string} path @returns {Promise<Receipt|undefined>} */
async function readReceipt(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error;
  }
}

/** @param {string} out @param {string} path @returns {Promise<Receipt>} */
async function submit(out, path) {
  if (!values.prompt || !values.width || !values.height) throw new Error(usage);
  const source = await readFile(values.prompt, 'utf8');
  const prompt = extname(values.prompt).toLowerCase() === '.json' ? JSON.stringify(JSON.parse(source)) : source;
  const name = basename(out, extname(out)).replace(/[^\p{L}\p{N}_-]/gu, '-');
  /** @type {Settings} */
  const settings = { server: new URL(values.server).href, width: integer(values.width, 'width', 1),
    height: integer(values.height, 'height', 1), seed: values.seed === undefined ? randomBytes(6).readUIntBE(0, 6) : integer(values.seed, 'seed', 0),
    steps: integer(values.steps, 'steps', 1), cfg: 1, unet: values.unet, clip: values.clip, vae: values.vae,
    prefix: 'singstalt/' + name + '-' + randomUUID() };
  /** @type {Receipt} */
  const receipt = { startedAt: Date.now(), settings };
  // Reserve this output before the POST so two processes cannot submit the same job.
  try { await writeFile(path, JSON.stringify(receipt), { flag: 'wx' }); }
  catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
    const existing = await readReceipt(path);
    if (existing) return existing;
    throw error;
  }
  const response = await request(settings.server, '/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: graph(prompt, settings) }) });
  const result = await response.json();
  if (result?.error || typeof result?.prompt_id !== 'string' || !result.prompt_id) {
    throw new Error('ComfyUI /prompt: ' + JSON.stringify(result));
  }
  receipt.prompt_id = result.prompt_id;
  await replaceFile(path, JSON.stringify(receipt, null, 2) + '\n');
  return receipt;
}

/** @param {string} server @param {string} id @returns {Promise<OutputImage>} */
async function waitForImage(server, id) {
  const path = '/history/' + encodeURIComponent(id);
  for (;;) {
    const history = await (await request(server, path)).json();
    if (history?.error) throw new Error('ComfyUI ' + path + ': ' + JSON.stringify(history));
    const job = history?.[id];
    if (job) {
      const status = job.status;
      if (job.error || status?.status_str === 'error' || status?.messages?.some(
        (/** @type {unknown[]} */ message) => ['execution_error', 'execution_interrupted'].includes(String(message[0])))) {
        throw new Error('ComfyUI ' + path + ': ' + JSON.stringify(job.error ?? status));
      }
      const outputs = /** @type {Record<string,{images?:OutputImage[]}>} */ (job.outputs ?? {});
      const image = Object.values(outputs).find(output => output.images?.length)?.images?.[0];
      if (image) return image;
      if (status?.completed || status?.status_str === 'success') throw new Error('ComfyUI ' + path + '에 SaveImage 출력이 없습니다.');
    }
    await delay(1000);
  }
}

async function run() {
  if (values.help) { console.log(usage); return; }
  if (!values.out) throw new Error(usage);
  const out = resolve(values.out);
  await mkdir(dirname(out), { recursive: true });
  const path = out + '.comfy.json';
  const receipt = await readReceipt(path) ?? await submit(out, path);
  if (!receipt.prompt_id) throw new Error('ComfyUI prompt_id가 기록되지 않았습니다. 제출 상태를 확인하세요. ' + path);
  const { prompt_id, settings } = receipt;
  const image = await waitForImage(settings.server, prompt_id);
  const query = new URLSearchParams({ filename: image.filename, subfolder: image.subfolder, type: image.type });
  const data = Buffer.from(await (await request(settings.server, '/view?' + query)).arrayBuffer());
  if (!data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) throw new Error('ComfyUI /view에서 PNG를 받지 못했습니다.');
  await replaceFile(out, data);
  console.log(out + ' · ' + ((Date.now() - receipt.startedAt) / 1000).toFixed(1) + '초');
}

run().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
