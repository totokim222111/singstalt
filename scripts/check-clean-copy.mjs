import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { copyFile, lstat, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const project = fileURLToPath(new URL('../', import.meta.url));
const exec = promisify(execFile);

/** @param {string} cwd @param {string} command @param {string[]} args */
async function run(cwd, command, args) {
  const label = [command === process.execPath ? 'node' : command, ...args].join(' ');
  const windowsNpm = process.platform === 'win32' && command === 'npm';
  const executable = windowsNpm ? (process.env.ComSpec ?? 'cmd.exe') : command;
  const parameters = windowsNpm ? ['/d', '/c', 'npm', ...args] : args;
  const code = await new Promise((resolve, reject) => {
    const child = spawn(executable, parameters, {
      cwd, stdio: 'inherit', windowsHide: true
    });
    child.once('error', reject);
    child.once('exit', (status, signal) => resolve(status ?? signal));
  });
  console.log(label + ' · 종료 ' + code);
  return code;
}

/** @param {string} source @param {string} name */
async function scanPaths(source, name) {
  if (!/\.(?:c?js|mjs|ts|py|ps1|cmd|bat|sh|html?|css|svg|jsonl?|md|txt|ya?ml|toml|xml)$/i.test(name) &&
      !/^(?:\.gitignore|license|readme)$/i.test(basename(name))) return [];
  const username = basename(homedir()).toLowerCase();
  const drivePath = /(?<![\w/])([a-z]:[\\/]+)(?=[^\\/\s"'`<>|,;)\]}])/gi;
  const lines = (await readFile(source, 'utf8')).split('\n');
  /** @type {{line:number,drives:number,users:number}[]} */
  const findings = [];
  for (const [index, line] of lines.entries()) {
    const drives = [...line.matchAll(drivePath)].length;
    const users = username ? line.toLowerCase().split(username).length - 1 : 0;
    if (drives || users) findings.push({ line: index + 1, drives, users });
  }
  return findings;
}

async function checkDemos() {
  const [{ startDemo }, { startMobileDemo }] = await Promise.all([
    import('../examples/demo.js'), import('../examples/demo-mobile.js')
  ]);
  const temp = await mkdtemp(join(tmpdir(), 'singstalt-clean-demo-'));
  try {
    for (const [id, start] of /** @type {const} */ ([['demo', startDemo], ['demo-mobile', startMobileDemo]])) {
      const app = await start({ port: 0, dataDir: join(temp, id) });
      try {
        const response = await fetch(app.origin + '/d/' + id + '/live');
        assert.equal(response.status, 200);
        await response.text();
        assert(app.store.get(id).batches.length > 0);
        console.log(id + ' · 임시 포트에서 문서와 묶음 확인');
      } finally { await app.close(); }
    }
  } finally { await rm(temp, { recursive: true, force: true }); }
}

async function checkCopy() {
  const { stdout } = await exec('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    cwd: project, maxBuffer: 16 * 1024 * 1024, windowsHide: true
  });
  const files = [...new Set(stdout.split('\0').filter(Boolean))];
  const snapshot = await mkdtemp(join(tmpdir(), 'singstalt-clean-'));
  const copy = join(snapshot, 'repo');
  let bytes = 0;
  let drivePaths = 0;
  let userFolders = 0;
  try {
    for (const name of files) {
      const source = resolve(project, name);
      if (relative(project, source).startsWith('..')) throw new Error('저장소 밖의 파일은 복사할 수 없습니다.');
      const metadata = await lstat(source);
      if (!metadata.isFile()) throw new Error('일반 파일만 검사할 수 있습니다. ' + name);
      const destination = join(copy, name);
      await mkdir(dirname(destination), { recursive: true });
      await copyFile(source, destination);
      bytes += metadata.size;
      for (const { line, drives, users } of await scanPaths(destination, name)) {
        drivePaths += drives;
        userFolders += users;
        console.log(name + ':' + line + ' · 절대 경로 ' + drives + ' · 사용자 폴더명 ' + users);
      }
    }
    console.log('복사 ' + files.length + '개 · ' + bytes + ' B · 절대 경로 ' + drivePaths + '건 · 사용자 폴더명 ' + userFolders + '건');
    if (await run(copy, 'npm', ['ci']) !== 0) { process.exitCode = 1; return; }
    for (const args of [['test'], ['run', 'check'], ['run', 'test:e2e'], ['run', 'test:pptx']]) {
      if (await run(copy, 'npm', args) !== 0) process.exitCode = 1;
    }
    if (await run(copy, process.execPath, ['scripts/check-clean-copy.mjs', '--check-demo']) !== 0) process.exitCode = 1;
  } finally { await rm(snapshot, { recursive: true, force: true }); }
}

if (process.argv.includes('--check-demo')) await checkDemos();
else await checkCopy();
