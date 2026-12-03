import { cp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { project } from '../server/config.js';
import { optionalStat, replaceFile } from '../server/store.js';
import { documentIdPattern } from '../server/stored-batch.js';

const samples = join(project, 'samples');
const data = resolve(project, process.env.SINGSTALT_DATA || 'data');
await mkdir(data, { recursive: true });
let installed = 0;
for (const sample of (await readdir(samples, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
  if (!sample.isDirectory()) continue;
  const doc = join(samples, sample.name, 'doc');
  const log = join(doc, 'ops.jsonl');
  if (!(await optionalStat(log))?.isFile()) continue;
  const logBytes = await readFile(log);
  const { initial } = JSON.parse(logBytes.toString('utf8').split('\n', 1)[0]);
  const id = initial?.document?.id;
  if (typeof id !== 'string' || !documentIdPattern.test(id)) throw new Error('샘플 문서 ID가 잘못되었습니다. ' + sample.name);
  const destination = join(data, id);
  try {
    await mkdir(destination);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
    console.log(sample.name + ' → ' + id + ' · 이미 있어 건너뜀');
    continue;
  }
  try {
    for (const file of await readdir(doc)) {
      if (file !== 'ops.jsonl') await cp(join(doc, file), join(destination, file), { recursive: true });
    }
    // Publish the log last so the server never opens a half-copied document.
    await replaceFile(destination, 'ops.jsonl', logBytes);
    installed++;
    console.log(sample.name + ' → ' + id + ' · 복사 완료');
  } catch (error) {
    await rm(destination, { recursive: true, force: true });
    throw error;
  }
}
console.log(installed + '개 문서를 복사했습니다. 서버를 다시 띄우면 목록에 나옵니다.');
