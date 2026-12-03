import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const project = fileURLToPath(new URL('../', import.meta.url));
export const serverPath = fileURLToPath(new URL('./index.js', import.meta.url));
export const serverStatusPath = '/api/server';

export function serverConfig() {
  const port = Number(process.env.SINGSTALT_PORT ?? 4610);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SINGSTALT_PORT는 1~65535 사이의 정수여야 합니다.');
  const liveTimeout = Number(process.env.SINGSTALT_LIVE_TIMEOUT ?? 600_000);
  if (!Number.isSafeInteger(liveTimeout) || liveTimeout < 1) throw new Error('SINGSTALT_LIVE_TIMEOUT은 양의 정수(밀리초)여야 합니다.');
  return {
    port, liveTimeout, origin: 'http://127.0.0.1:' + port,
    dataDir: resolve(project, process.env.SINGSTALT_DATA || 'data')
  };
}
