#!/usr/bin/env node
// 싱스탈트 도구를 명령줄에서 한 번 부른다. MCP를 등록하지 않은 환경이나 점검에 쓴다.
//   node bin/singstalt-call.mjs                      도구 목록
//   node bin/singstalt-call.mjs --schema [도구]      입력 형식(JSON Schema)
//   node bin/singstalt-call.mjs get_guide            인자 없이 호출
//   node bin/singstalt-call.mjs apply_ops @ops.json  인자를 JSON 파일에서 읽기
//   node bin/singstalt-call.mjs screenshot @a.json --out shot.png   이미지 응답을 파일로 저장
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const outAt = argv.indexOf('--out');
const out = outAt >= 0 ? argv.splice(outAt, 2)[1] : null;
const [tool, raw] = argv;

/** @param {string | undefined} value */
async function readArgs(value) {
  if (!value) return {};
  const text = value.startsWith('@') ? await readFile(value.slice(1), 'utf8') : value;
  return JSON.parse(text.replace(/^﻿/, ''));
}

const client = new Client({ name: 'singstalt-call', version: '1.0.0' });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [resolve(root, 'bin/singstalt-mcp.mjs')],
  env: /** @type {Record<string, string>} */ (process.env),
  stderr: 'inherit'
});

let failed = false;
try {
  await client.connect(transport);
  if (!tool) {
    const { tools } = await client.listTools();
    for (const item of tools) console.log(item.name + '  ' + (item.description ?? ''));
  } else if (tool === '--schema') {
    // MCP 클라이언트가 에이전트에게 보여 주는 입력 형식을 그대로 출력한다.
    const { tools } = await client.listTools();
    for (const item of tools.filter(entry => !raw || entry.name === raw)) {
      console.log('## ' + item.name + '\n' + (item.description ?? '') + '\n' + JSON.stringify(item.inputSchema) + '\n');
    }
  } else {
    const result = await client.callTool({ name: tool, arguments: await readArgs(raw) });
    failed = Boolean(result.isError);
    let images = 0;
    for (const part of /** @type {Array<{type:string,text?:string,data?:string,mimeType?:string}>} */ (result.content ?? [])) {
      if (part.type === 'text') console.log(part.text);
      if (part.type === 'image' && part.data) {
        images += 1;
        if (out) {
          const file = images === 1 ? out : out.replace(/(\.\w+)?$/, '-' + images + '$1');
          await writeFile(file, Buffer.from(part.data, 'base64'));
          console.log('[image saved] ' + resolve(file));
        } else {
          console.log('[image ' + (part.mimeType ?? '') + ', ' + part.data.length + ' base64 chars] --out <파일>을 주면 저장한다');
        }
      }
    }
  }
} catch (error) {
  failed = true;
  console.error(error instanceof Error ? error.message : String(error));
} finally {
  await client.close().catch(() => {});
}
process.exitCode = failed ? 1 : 0;
