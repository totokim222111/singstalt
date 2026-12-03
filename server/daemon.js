import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { project, serverConfig, serverPath, serverStatusPath } from './config.js';

/** @typedef {ReturnType<typeof serverConfig>} Config */
/** @typedef {{server:'singstalt',ready:boolean,pid:number}} Status */

/** @param {Config} config @param {number} timeout @returns {Promise<Status|undefined>} */
async function serverStatus(config, timeout) {
  let response;
  try {
    response = await fetch(config.origin + serverStatusPath, { headers: { Connection: 'close' }, signal: AbortSignal.timeout(timeout) });
  } catch (error) {
    if (error instanceof Error && /** @type {NodeJS.ErrnoException|undefined} */ (error.cause)?.code === 'ECONNREFUSED') return;
    throw new Error('싱스탈트 서버 확인 실패 (' + config.origin + '): ' + String(error), { cause: error });
  }
  const status = await response.json().catch(() => null);
  if (!response.ok || status?.server !== 'singstalt' || !Number.isInteger(status.pid) || typeof status.ready !== 'boolean') {
    throw new Error(config.origin + ' 포트를 다른 서비스가 사용 중입니다. HTTP ' + response.status);
  }
  return status;
}

/** @param {number} port */
async function claimStartup(port) {
  const name = 'singstalt-start-' + port;
  // Windows named pipes and Linux abstract sockets are released when their owner exits.
  const path = process.platform === 'win32' ? '\\\\.\\pipe\\' + name :
    process.platform === 'linux' ? '\0' + name : join(tmpdir(), name + '.sock');
  const lock = createServer(socket => socket.destroy());
  try {
    await new Promise((resolve, reject) => {
      lock.once('error', reject);
      lock.listen(path, () => {
        lock.off('error', reject);
        resolve(null);
      });
    });
    return lock;
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EADDRINUSE') throw error;
  }
}

/** @param {Config} config @param {string} logPath @param {(reason:string)=>void} fail */
async function launchServer(config, logPath, fail) {
  await mkdir(config.dataDir, { recursive: true });
  const log = openSync(logPath, 'a');
  try {
    const child = spawn(process.execPath, [serverPath], {
      cwd: project, detached: true, windowsHide: true,
      stdio: ['ignore', log, log],
      env: { ...process.env, SINGSTALT_PORT: String(config.port), SINGSTALT_DATA: config.dataDir }
    });
    child.once('error', error => fail(error.message));
    child.once('exit', (code, signal) => fail('서버 프로세스 종료 (' + (code ?? signal) + ')'));
    child.unref();
  } finally {
    closeSync(log);
  }
}

/** @param {Config} config */
export async function ensureServer(config) {
  const deadline = Date.now() + 20_000;
  const logPath = join(config.dataDir, 'server.log');
  const timeout = () => Math.max(1, Math.min(1000, deadline - Date.now()));
  /** @type {Awaited<ReturnType<typeof claimStartup>>} */
  let lock;
  let childFailure = '';
  let launched = false;
  try {
    while (Date.now() < deadline) {
      const status = await serverStatus(config, timeout());
      if (status?.ready) return;
      if (childFailure && !status) throw new Error(childFailure);
      if (!status && !lock) lock = await claimStartup(config.port);
      if (!status && lock && !launched) {
        // Recheck after taking the lock. Another relay may have just released it.
        if (await serverStatus(config, timeout())) continue;
        launched = true;
        await launchServer(config, logPath, reason => { childFailure = reason; });
      }
      await delay(Math.max(1, Math.min(100, deadline - Date.now())));
    }
    throw new Error(config.origin + '/mcp 준비 시간이 20초를 넘었습니다.');
  } catch (error) {
    throw new Error((error instanceof Error ? error.message : String(error)) + ' · 로그 ' + logPath, { cause: error });
  } finally {
    const acquired = lock;
    if (acquired) await new Promise(resolve => acquired.close(resolve));
  }
}

export async function stopServer() {
  const config = serverConfig();
  const pidPath = join(config.dataDir, 'server.pid');
  const pid = await readFile(pidPath, 'utf8').then(raw => Number(raw.trim()), error => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!pid) return false;
  const status = await serverStatus(config, 1000);
  if (!status || status.pid !== pid) return false;
  const response = await fetch(config.origin + serverStatusPath, {
    method: 'POST', headers: { 'X-Singstalt-Pid': String(pid), Connection: 'close' }, signal: AbortSignal.timeout(2000)
  });
  if (response.status !== 202) throw new Error('싱스탈트 종료 요청 실패. HTTP ' + response.status);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      if ((await serverStatus(config, 1000))?.pid !== pid) return true;
    } catch (error) {
      // A probe accepted just before closeAllConnections may lose its socket
      // before the HTTP response. Check the port again to confirm termination.
      const fetchError = error instanceof Error ? error.cause : undefined;
      const code = fetchError instanceof Error ? /** @type {NodeJS.ErrnoException|undefined} */ (fetchError.cause)?.code : undefined;
      if (code !== 'ECONNRESET' && code !== 'UND_ERR_SOCKET') throw error;
    }
    await delay(100);
  }
  throw new Error('싱스탈트 서버가 10초 안에 종료되지 않았습니다. PID ' + pid);
}
