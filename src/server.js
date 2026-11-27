import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { DownloadManager } from './manager.js';
import { publicConfig, VERSION } from './config.js';
import { ApiError, toApiError } from './errors.js';
import { isLoopback, randomId, timingSafeEqual } from './utils.js';
import { openapi } from './openapi.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_DIR = path.join(__dirname, '..', 'public');
const BODY_LIMIT = 1024 * 1024;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; font-src 'self'; connect-src 'self'; " +
  "base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/**
 * Create the Breezeload HTTP server (API + web UI + SSE).
 *
 * @param {{manager: DownloadManager, logger?: Console, publicDir?: string}} options
 */
export function createServer({ manager, logger = console, publicDir = DEFAULT_PUBLIC_DIR }) {
  const server = http.createServer((req, res) => {
    const started = Date.now();
    const requestId = req.headers['x-request-id'] || randomId(6);
    res.setHeader('X-Request-Id', String(requestId));
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);

    const parsed = safeUrl(req.url);
    const pathname = parsed?.pathname || req.url || '/';

    res.on('finish', () => {
      const duration = Date.now() - started;
      if (!pathname.startsWith('/api/v1/events')) {
        logger.info?.(`${req.method} ${pathname} ${res.statusCode} ${duration}ms`);
      }
    });

    handle(req, res, parsed, { manager, logger, publicDir, requestId }).catch((err) => {
      const mapped = toApiError(err);
      if (mapped.statusCode >= 500) logger.error?.(err);
      if (!res.headersSent) {
        sendJson(res, mapped.statusCode, {
          error: {
            code: mapped.code,
            message: mapped.message,
            ...(mapped.details ? { details: mapped.details } : {}),
          },
          requestId,
        });
      } else {
        res.destroy();
      }
    });
  });

  server.headersTimeout = 30_000;
  server.requestTimeout = 0;
  return server;
}

/**
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @param {URL|null} url
 * @param {{manager: DownloadManager, logger: Console, publicDir: string, requestId: string}} context
 */
async function handle(req, res, url, context) {
  const { manager, publicDir, requestId } = context;
  const config = manager.config;
  applyCors(req, res, config);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const pathname = url?.pathname || '/';

  if (pathname === '/healthz') {
    sendJson(res, 200, {
      ok: true,
      name: 'Breezeload',
      version: VERSION,
      uptime: manager.statsSync().uptime,
    });
    return;
  }

  if (pathname === '/api/v1/openapi.json' && req.method === 'GET') {
    sendJson(res, 200, openapi);
    return;
  }

  if (pathname.startsWith('/api/')) {
    if (!authorize(req, url, config.apiKey)) {
      res.setHeader('WWW-Authenticate', 'Bearer realm="Breezeload"');
      throw new ApiError(401, 'unauthorized', 'A valid API key is required');
    }
    await handleApi(req, res, url, context);
    return;
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    await serveStatic(req, res, pathname, context);
    return;
  }

  throw new ApiError(404, 'not_found', 'Route not found');
}

/**
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @param {URL} url
 * @param {{manager: DownloadManager, logger: Console, publicDir: string, requestId: string}} context
 */
async function handleApi(req, res, url, context) {
  const { manager, requestId } = context;
  const pathname = url.pathname;
  const method = req.method || 'GET';

  res.setHeader('Cache-Control', 'no-store');

  if (pathname === '/api/v1/auth/verify' && method === 'GET') {
    sendJson(res, 200, { ok: true, name: 'Breezeload', version: VERSION });
    return;
  }

  if (pathname === '/api/v1/info' && method === 'GET') {
    sendJson(res, 200, {
      name: 'Breezeload',
      version: VERSION,
      apiVersion: 'v1',
      auth: 'api-key',
      uptime: manager.statsSync().uptime,
      node: process.version,
      config: publicConfig(manager.config),
    });
    return;
  }

  if (pathname === '/api/v1/stats' && method === 'GET') {
    sendJson(res, 200, await manager.stats());
    return;
  }

  if (pathname === '/api/v1/config') {
    if (method === 'GET') {
      sendJson(res, 200, publicConfig(manager.config));
      return;
    }
    if (method === 'PATCH' || method === 'PUT') {
      const body = await readJson(req);
      const updated = await manager.updateConfig(body || {});
      sendJson(res, 200, updated);
      return;
    }
    throw methodNotAllowed(['GET', 'PATCH']);
  }

  if (pathname === '/api/v1/events' && method === 'GET') {
    await streamEvents(req, res, manager, context);
    return;
  }

  if (pathname === '/api/v1/tasks') {
    if (method === 'GET') {
      const result = manager.list({
        status: url.searchParams.get('status') || undefined,
        q: url.searchParams.get('q') || undefined,
        limit: url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : undefined,
        offset: url.searchParams.has('offset') ? Number(url.searchParams.get('offset')) : undefined,
        order: url.searchParams.get('order') || undefined,
      });
      sendJson(res, 200, result);
      return;
    }

    if (method === 'POST') {
      const body = await readJson(req);
      if (body === null) throw new ApiError(400, 'invalid_body', 'A JSON body is required');

      if (Array.isArray(body)) {
        const result = await manager.addMany(body);
        if (result.tasks.length === 0) {
          throw new ApiError(400, 'add_failed', 'No downloads could be added', {
            errors: result.errors,
          });
        }
        sendJson(res, 201, result);
        return;
      }

      if (Array.isArray(body.urls)) {
        const common = {
          dir: body.dir,
          connections: body.connections,
          headers: body.headers,
          start: body.start,
          filename: body.filename,
        };
        const inputs = body.urls.map((entry) =>
          typeof entry === 'string' ? { ...common, url: entry } : { ...common, ...entry },
        );
        const result = await manager.addMany(inputs);
        if (result.tasks.length === 0) {
          throw new ApiError(400, 'add_failed', 'No downloads could be added', {
            errors: result.errors,
          });
        }
        sendJson(res, 201, result);
        return;
      }

      const task = await manager.add(body);
      res.setHeader('Location', `/api/v1/tasks/${task.id}`);
      sendJson(res, 201, { task: manager.publicTask(task) });
      return;
    }

    throw methodNotAllowed(['GET', 'POST']);
  }

  const actionMatch = pathname.match(
    /^\/api\/v1\/tasks\/([^/]+)\/(pause|resume|cancel|retry)$/,
  );
  if (actionMatch) {
    if (method !== 'POST') throw methodNotAllowed(['POST']);
    const id = decodeURIComponent(actionMatch[1]);
    const action = actionMatch[2];
    let task;
    if (action === 'pause') task = await manager.pause(id);
    else if (action === 'resume') task = await manager.resume(id);
    else if (action === 'cancel') task = await manager.cancel(id);
    else {
      let options = {};
      if (req.headers['content-length'] && Number(req.headers['content-length']) > 0) {
        const body = await readJson(req).catch(() => null);
        if (body && typeof body === 'object') options = body;
      }
      task = await manager.retry(id, options);
    }
    sendJson(res, 200, { task });
    return;
  }

  const taskMatch = pathname.match(/^\/api\/v1\/tasks\/([^/]+)$/);
  if (taskMatch) {
    const id = decodeURIComponent(taskMatch[1]);
    if (method === 'GET') {
      const task = manager.getTask(id);
      sendJson(res, 200, { task: manager.publicTask(task) });
      return;
    }
    if (method === 'DELETE') {
      const deleteFile = ['1', 'true', 'yes'].includes(
        String(url.searchParams.get('deleteFile') || '').toLowerCase(),
      );
      const result = await manager.remove(id, { deleteFile });
      sendJson(res, 200, result);
      return;
    }
    throw methodNotAllowed(['GET', 'DELETE']);
  }

  throw new ApiError(404, 'not_found', `No API route for ${method} ${pathname}`);
}

/**
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @param {DownloadManager} manager
 * @param {{requestId:string}} context
 */
async function streamEvents(req, res, manager, context) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');

  const send = (event, data) => {
    if (res.writableEnded) return;
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      // The client disconnected.
    }
  };

  send('snapshot', {
    tasks: manager.list().tasks,
    stats: await manager.stats(),
    config: publicConfig(manager.config),
    version: VERSION,
    serverTime: new Date().toISOString(),
  });

  const onTask = (task) => send('task', task);
  const onStats = (stats) => send('stats', stats);
  const onRemoved = (removed) => send('removed', removed);
  const onConfig = (config) => send('config', config);
  manager.on('task', onTask);
  manager.on('stats', onStats);
  manager.on('removed', onRemoved);
  manager.on('config', onConfig);

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(`: keep-alive ${Date.now()}\n\n`);
  }, 15_000);
  heartbeat.unref?.();

  const cleanup = () => {
    clearInterval(heartbeat);
    manager.off('task', onTask);
    manager.off('stats', onStats);
    manager.off('removed', onRemoved);
    manager.off('config', onConfig);
    if (!res.writableEnded) res.end();
  };
  req.on('close', cleanup);
  req.on('error', cleanup);
}

/**
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @param {string} pathname
 * @param {{manager: DownloadManager, publicDir: string, logger: Console}} context
 */
async function serveStatic(req, res, pathname, context) {
  const { manager, publicDir } = context;
  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  if (rel === 'favicon.ico') rel = 'favicon.svg';

  const file = path.resolve(publicDir, rel);
  const root = path.resolve(publicDir);
  if (file !== root && !file.startsWith(`${root}${path.sep}`)) {
    throw new ApiError(404, 'not_found', 'File not found');
  }

  let contents;
  try {
    contents = await fs.readFile(file);
  } catch (err) {
    if (err.code === 'ENOENT') throw new ApiError(404, 'not_found', 'File not found');
    throw err;
  }

  const ext = path.extname(file).toLowerCase();
  const type = MIME_TYPES[ext] || 'application/octet-stream';
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', 'no-cache');
  if (ext === '.html') {
    res.setHeader('Content-Security-Policy', CSP);
  }

  if (ext === '.html') {
    const remote = req.socket.remoteAddress;
    const local = isLoopback(remote);
    const embed = manager.config.uiEmbedToken && local;
    const token = embed ? manager.config.apiKey : '';
    const html = contents
      .toString('utf8')
      .replaceAll('__BREEZELOAD_TOKEN__', escapeHtmlAttribute(token))
      .replaceAll('__BREEZELOAD_VERSION__', VERSION)
      .replaceAll('__BREEZELOAD_HOST__', escapeHtmlAttribute(req.headers.host || ''));
    contents = Buffer.from(html, 'utf8');
  }

  res.setHeader('Content-Length', contents.byteLength);
  if (req.method === 'HEAD') {
    res.writeHead(200);
    res.end();
    return;
  }
  res.writeHead(200);
  res.end(contents);
}

/**
 * @param {http.IncomingMessage} req
 * @param {URL|null} url
 * @param {string} apiKey
 */
function authorize(req, url, apiKey) {
  let provided = '';
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && /^Bearer\s+/i.test(auth)) {
    provided = auth.replace(/^Bearer\s+/i, '').trim();
  }
  const headerKey = req.headers['x-api-key'];
  if (!provided && typeof headerKey === 'string') provided = headerKey.trim();
  if (!provided && url) provided = url.searchParams.get('token') || '';
  if (!provided) return false;
  return timingSafeEqual(provided, apiKey);
}

/**
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @param {Record<string, any>} config
 */
function applyCors(req, res, config) {
  const cors = config.cors;
  if (!cors) return;
  const origin = req.headers.origin;
  if (cors === '*' || cors === true) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else if (typeof cors === 'string' && origin === cors) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  } else {
    return;
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Authorization, Content-Type, X-API-Key, X-Request-Id',
  );
  res.setHeader('Access-Control-Expose-Headers', 'X-Request-Id, Location');
  res.setHeader('Access-Control-Max-Age', '86400');
}

/**
 * @param {http.IncomingMessage} req
 * @param {number} [limit]
 */
async function readJson(req, limit = BODY_LIMIT) {
  let size = 0;
  const chunks = [];
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) {
        req.resume();
        throw new ApiError(413, 'body_too_large', `JSON body exceeds ${limit} bytes`);
      }
      chunks.push(chunk);
    }
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(400, 'invalid_body', `Could not read request body: ${err.message}`);
  }
  if (size === 0) return null;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (err) {
    throw new ApiError(400, 'invalid_json', `Invalid JSON: ${err.message}`);
  }
}

/**
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {unknown} data
 */
function sendJson(res, status, data) {
  if (res.writableEnded) return;
  const body = JSON.stringify(data);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.setHeader('Cache-Control', 'no-store');
  res.writeHead(status);
  res.end(body);
}

/**
 * @param {string[]} allowed
 */
function methodNotAllowed(allowed) {
  const err = new ApiError(405, 'method_not_allowed', `Use one of: ${allowed.join(', ')}`);
  err.allowed = allowed;
  return err;
}

function safeUrl(raw) {
  try {
    return new URL(raw || '/', 'http://localhost');
  } catch {
    return null;
  }
}

function escapeHtmlAttribute(value) {
  return String(value).replace(/[&<>"']/g, (char) => {
    const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return map[char];
  });
}

/**
 * Create a manager, bind an HTTP server and return both.
 *
 * @param {{home:string, config:Record<string,any>, logger?:Console, publicDir?:string, port?:number, host?:string}} options
 */
export async function startServer(options) {
  const { home, config, logger = console, publicDir, port, host } = options;
  const manager = new DownloadManager({ home, config, logger });
  await manager.init();
  const server = createServer({ manager, logger, publicDir });
  const listenPort = port ?? config.port;
  const listenHost = host ?? config.host;

  await new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(listenPort, listenHost);
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : listenPort;
  const displayHost =
    listenHost === '0.0.0.0' || listenHost === '::' ? '127.0.0.1' : listenHost;
  const baseUrl = `http://${displayHost.includes(':') ? `[${displayHost}]` : displayHost}:${actualPort}`;

  return { server, manager, baseUrl, port: actualPort, host: listenHost };
}
