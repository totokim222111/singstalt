import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { startBrowser } from './browser.js';
import { viewerIcons } from './icons.js';
import { fontCss, fontFile, legacyFontPaths } from './fonts.js';
import { readKits } from './kits.js';
import { readEffects } from './effects.js';
import { handleMcp } from './mcp.js';
import { makeService, viewerState } from './service.js';
import { openStore, optionalStat, replaceFile } from './store.js';
import { project, serverConfig, serverPath, serverStatusPath } from './config.js';
import { documentId, TrashError, trashedError } from './trash.js';

const hosts = new Set(['127.0.0.1', 'localhost']);
const mime = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
}));

/** @param {string|undefined} value */
function allowedOrigin(value) {
  if (!value) return true;
  try {
    const origin = new URL(value);
    return hosts.has(origin.hostname) && ['http:', 'https:'].includes(origin.protocol) &&
      origin.pathname === '/' && !origin.username && !origin.password && !origin.search && !origin.hash;
  } catch { return false; }
}

/** @param {import('node:http').ServerResponse} response @param {number} code @param {unknown} output */
function json(response, code, output) {
  response.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify(output));
}

/** @param {import('node:http').ServerResponse} response @param {string} file @param {boolean} head
 * @param {{status?:number,etag?:string,ifNoneMatch?:string}} [options] */
async function sendFile(response, file, head, { status = 200, etag, ifNoneMatch } = {}) {
  const metadata = await optionalStat(file);
  if (!metadata?.isFile()) return json(response, 404, { error: '파일을 찾을 수 없습니다.' });
  if (etag && etag === ifNoneMatch) return response.writeHead(304, { ETag: etag, 'Cache-Control': 'private, no-cache' }).end();
  response.writeHead(status, { 'Content-Type': mime.get(extname(file).toLowerCase()) ?? 'application/octet-stream',
    'Content-Length': metadata.size, 'Cache-Control': extname(file) === '.woff2' ? 'public, max-age=86400' : 'no-cache',
    ...(etag ? { ETag: etag, 'Cache-Control': 'private, no-cache' } : {}),
    'X-Content-Type-Options': 'nosniff' });
  if (head) response.end();
  else createReadStream(file).on('error', error => response.destroy(error)).pipe(response);
}

/** @param {import('node:http').IncomingMessage} req @returns {Promise<string[]>} */
async function readIds(req) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > 1024 * 1024) { req.resume(); throw new TrashError(413, '요청 본문이 너무 큽니다.'); }
    chunks.push(chunk);
  }
  let ids;
  try { ({ ids } = JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch {
    throw new TrashError(400, 'JSON 요청을 읽을 수 없습니다.');
  }
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !documentId.test(id))) {
    throw new TrashError(400, '문서 ID가 올바르지 않습니다.');
  }
  return [...new Set(ids)];
}

/** @param {{port?:number,dataDir?:string,kitsDir?:string,effectsPath?:string,guideDir?:string,managed?:boolean}} [options] */
export async function startServer(options = {}) {
  const { port, dataDir, liveTimeout } = { ...serverConfig(), ...options };
  const sockets = new WebSocketServer({ noServer: true });
  /** @type {Map<WebSocket,string>} */
  const subscriptions = new Map();
  /** @type {{store:Awaited<ReturnType<typeof openStore>>,service:ReturnType<typeof makeService>}|undefined} */
  let runtime;
  /** @type {Awaited<ReturnType<typeof startBrowser>>|undefined} */
  let browser;
  let wrotePid = false;
  /** @type {Promise<void>|undefined} */
  let closing;

  const server = createServer(async (req, res) => {
    try {
      if (!allowedOrigin(req.headers.origin) || !/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(req.headers.host ?? '')) {
        json(res, 403, { error: '로컬 요청만 허용됩니다.' });
        return;
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const path = decodeURIComponent(url.pathname);
      const head = req.method === 'HEAD';
      if (path === serverStatusPath && req.method === 'GET') {
        return json(res, 200, { server: 'singstalt', ready: Boolean(runtime && !closing), pid: process.pid });
      }
      if (path === serverStatusPath && req.method === 'POST' && options.managed &&
          !req.headers.origin && req.headers['x-singstalt-pid'] === String(process.pid)) {
        res.writeHead(202).end(() => { void close().catch(console.error); });
        return;
      }
      // The measurement page must load its modules before the API can accept work.
      if (req.method === 'GET' || head) {
        if (path === '/measure') return await sendFile(res, join(project, 'viewer', 'measure.html'), head);
        if (/^\/(viewer|core)\/[\w-]+\.(css|js)$/.test(path)) return await sendFile(res, join(project, path.slice(1)), head);
      }
      if (!runtime || closing) return json(res, 503, { error: '싱스탈트가 작업을 받을 준비 중입니다.' });
      const { store, service } = runtime;
      if (path === '/mcp') return await handleMcp(store, service, req, res, options.guideDir);
      if (req.method === 'POST' && ['/api/documents/trash', '/api/trash/restore', '/api/trash/delete'].includes(path)) {
        const address = server.address();
        const [host, hostPort = '80'] = (req.headers.host ?? '').toLowerCase().split(':');
        const port = Number(hostPort);
        const requestedOrigin = 'http://' + host + (port === 80 ? '' : ':' + port);
        if (!address || typeof address === 'string' || port !== address.port ||
            req.headers.origin !== requestedOrigin ||
            !/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']?.trim() ?? '')) {
          return json(res, 403, { error: '이 서버의 같은 주소에서 보낸 JSON 요청만 허용됩니다.' });
        }
        const ids = await readIds(req);
        await service.serial(() => path === '/api/documents/trash' ? service.trashDocuments(ids) :
          path === '/api/trash/restore' ? store.restoreTrash(ids) : store.deleteTrash(ids));
        return json(res, 200, { ids });
      }
      const exportRequest = path.match(/^\/api\/export\/([a-zA-Z0-9_-]{1,80})$/);
      if (req.method === 'POST' && exportRequest) {
        if (url.searchParams.get('format') === 'pptx') {
          if (!allowedOrigin(req.headers.origin)) return json(res,403,{ error:'허용되지 않은 Origin입니다.' });
          const { path:file } = await service.serial(() => service.exportPptx(store.get(exportRequest[1])));
          res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" +
            encodeURIComponent(basename(file)).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16)));
          return await sendFile(res,file,false);
        }
        const frame = url.searchParams.get('frame') ?? undefined;
        const result = await service.serial(() => service.exportHtml(store.get(exportRequest[1]), frame));
        res.writeHead(303, { Location: result.url }).end();
        return;
      }
      if (req.method !== 'GET' && !head) return json(res, 405, { error: '허용되지 않은 요청입니다.' });
      if (path === '/api/documents') return json(res, 200, await service.serial(() => service.listDocuments()));
      if (path === '/api/trash') return json(res, 200, service.listTrash());
      const status = path.match(/^\/api\/documents\/([\w-]{1,80})\/status$/);
      if (status) {
        if (store.trash.items.has(status[1])) return json(res, 410, { error: trashedError });
        return json(res, store.entries.has(status[1]) ? 200 : 404, {});
      }
      const thumbnail = path.match(/^\/api\/(trash\/)?thumbnail\/([\w-]{1,80})$/);
      if (thumbnail) {
        const [, trash, id] = thumbnail;
        const frame = url.searchParams.get('frame');
        const version = url.searchParams.get('v');
        const file = await service.serial(() => trash ? service.trashThumbnail(id, frame, version) : service.thumbnail(id, frame, version));
        if (file) return await sendFile(res, file, head, {
          etag: version ? '"' + version + '"' : undefined, ifNoneMatch: req.headers['if-none-match']
        });
      }
      if (path === '/api/viewer-icons') return json(res, 200, Object.fromEntries(
        ['frame', 'type', 'image', 'square', 'circle', 'minus', 'shapes', 'code-xml', 'skip-back', 'play', 'pause', 'lock'].map(name => [name, viewerIcons[name]])
      ));
      if (path === '/' || path === '/trash') return await sendFile(res, join(project, 'viewer', 'index.html'), head);
      const viewed = path.match(/^\/d\/([\w-]{1,80})(?:\/(?:live|play))?$/);
      if (viewed && store.trash.items.has(viewed[1])) {
        return await sendFile(res, join(project, 'viewer', 'trashed.html'), head, { status: 410 });
      }
      const playPath = path.match(/^\/d\/([a-zA-Z0-9_-]{1,80})\/play$/);
      if (playPath && store.entries.has(playPath[1])) {
        const entry = store.get(playPath[1]);
        const frame = url.searchParams.get('frame') ?? undefined;
        if (frame !== undefined && (!Object.hasOwn(entry.scene.nodes, frame) || entry.scene.nodes[frame].parent !== null)) {
          return json(res, 404, { error: '프레임을 찾을 수 없습니다.' });
        }
        const body = await service.serial(() => service.playPage(entry, frame, url.searchParams.get('view') === 'frame',
          url.searchParams.get('motion') === '0'));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }).end(head ? undefined : body);
        return;
      }
      const documentPath = path.match(/^\/d\/([a-zA-Z0-9_-]{1,80})(?:\/live)?$/);
      if (documentPath && store.entries.has(documentPath[1])) return await sendFile(res, join(project, 'viewer', 'document.html'), head);
      const fontAsset = path.match(/^\/fonts\/([\w-]+)\/([\w.-]+\.woff2|faces\.css)$/);
      if (fontAsset) {
        const [ , key, file] = fontAsset;
        if (file === 'faces.css') {
          const faces = fontCss(key);
          const css = url.searchParams.get('display') === 'swap' ? faces?.replaceAll('font-display:block', 'font-display:swap') : faces;
          if (css) {
            res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'no-cache' }).end(head ? undefined : css);
            return;
          }
        } else {
          const resolved = fontFile(key, file);
          if (resolved) return await sendFile(res, resolved, head);
        }
      }
      const fontPath = path.match(/^\/fonts\/(pretendard|noto|jetbrains)\/((?:(?:files|woff2)\/)?[\w.-]+\.(?:css|woff2))$/);
      if (fontPath) return await sendFile(res, join(legacyFontPaths[/** @type {keyof typeof legacyFontPaths} */ (fontPath[1])], fontPath[2]), head);
      const files = path.match(/^\/files\/([a-zA-Z0-9_-]{1,80})\/(.+)$/);
      if (files) {
        const entry = store.entries.get(files[1]);
        const relative = files[2];
        if (entry && /^(?:(?:sample(?:-[\w-]+)?|latest|(?:shot|diff)-[\w-]+)\.png|assets\/[\w.-]+\.(?:png|jpe?g|webp)|export\/(?:[\w-]+\.html|LICENSES\.txt|fonts\/[\w-]+\/(?:[\w.-]+\.woff2|LICENSE\.txt)|assets\/(?:[\w.-]+\.(?:png|jpe?g|webp)|fonts\/(?:pretendard|noto|jetbrains)\/(?:(?:files|woff2)\/)?[\w.-]+\.(?:css|woff2))))$/i.test(relative)) {
          return await sendFile(res, join(entry.dir, relative), head);
        }
      }
      json(res, 404, { error: '페이지를 찾을 수 없습니다.' });
    } catch (error) {
      if (res.headersSent) return res.destroy(error instanceof Error ? error : undefined);
      json(res, error instanceof TrashError ? error.status : 500, { error: error instanceof Error ? error.message : String(error) });
    }
  });

  server.on('upgrade', (req, socket, head) => {
    const id = req.url?.match(/^\/ws\/([a-zA-Z0-9_-]{1,80})$/)?.[1];
    const entry = id && !closing && runtime?.store.entries.get(id);
    if (!entry || !allowedOrigin(req.headers.origin) || !/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(req.headers.host ?? '')) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(req, socket, head, ws => {
      subscriptions.set(ws, entry.scene.document.id);
      ws.once('close', () => subscriptions.delete(ws));
      ws.on('error', () => ws.terminate());
      ws.send(JSON.stringify(viewerState(entry)));
    });
  });

  function close() {
    closing ??= (async () => {
      runtime?.service.stopTimers();
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      try {
        await browser?.close();
        if (wrotePid) await rm(join(dataDir, 'server.pid'), { force: true });
      } finally {
        // Active keep-alive connections and MCP requests must not hold the port open.
        await new Promise(resolve => {
          server.close(() => resolve(null));
          server.closeAllConnections();
        });
      }
    })();
    return closing;
  }

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        resolve(null);
      });
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('HTTP 포트를 열 수 없습니다.');
    const origin = 'http://127.0.0.1:' + address.port;
    const kits = readKits(options.kitsDir ? pathToFileURL(join(options.kitsDir, '/')) : undefined);
    const effects = readEffects(options.effectsPath);
    const store = await openStore(dataDir);
    browser = await startBrowser();
    const service = makeService(store, browser, (id, event) => {
      const encoded = JSON.stringify(event);
      for (const [socket, document] of subscriptions) {
        if (document === id && socket.readyState === WebSocket.OPEN) {
          socket.send(encoded);
          if (event.type === 'trashed') socket.close(4004);
        }
      }
    }, kits, effects, origin, liveTimeout);
    await browser.open(origin);
    if (options.managed) {
      await replaceFile(dataDir, 'server.pid', String(process.pid) + '\n');
      wrotePid = true;
    }
    await service.restoreSessions();
    runtime = { store, service };
    return { origin, service, store, chrome: browser.version, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** @param {Awaited<ReturnType<typeof startServer>>} app */
export function closeOnSignal(app) {
  let closing = false;
  async function close() {
    if (closing) return;
    closing = true;
    await app.close();
  }
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}

if (process.argv[1] && serverPath.toLowerCase() === process.argv[1].toLowerCase()) {
  const app = await startServer({ managed: true });
  closeOnSignal(app);
  console.log('싱스탈트 ' + app.origin + ' · Chrome ' + app.chrome);
}
