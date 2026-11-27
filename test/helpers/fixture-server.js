import http from 'node:http';

/**
 * Deterministic test payload.
 * @param {number} size
 */
export function makePayload(size) {
  const buffer = Buffer.allocUnsafe(size);
  for (let i = 0; i < size; i += 1) buffer[i] = (i * 31 + 7) & 0xff;
  return buffer;
}

/**
 * A small HTTP fixture with optional Range support, throttling, redirects and failures.
 *
 * @param {{
 *   payload?: Buffer,
 *   size?: number,
 *   supportsRanges?: boolean,
 *   chunkDelayMs?: number,
 *   chunkSize?: number,
 *   fileName?: string|null,
 *   contentType?: string,
 *   etag?: string|null,
 *   status?: number,
 *   unknownSize?: boolean,
 *   authHeader?: string|null,
 * }} [options]
 */
export async function startFixtureServer(options = {}) {
  const payload = options.payload || makePayload(options.size ?? 4 * 1024 * 1024);
  const supportsRanges = options.supportsRanges !== false;
  const chunkDelayMs = options.chunkDelayMs ?? 0;
  const chunkSize = options.chunkSize ?? 64 * 1024;
  const fileName = options.fileName === undefined ? 'fixture.bin' : options.fileName;
  const contentType = options.contentType || 'application/octet-stream';
  const etag = options.etag === undefined ? '"fixture-v1"' : options.etag;
  const status = options.status ?? 200;
  const unknownSize = Boolean(options.unknownSize);
  const requests = [];
  let bytesServed = 0;

  const server = http.createServer(async (req, res) => {
    const rangeHeader = req.headers.range || null;
    requests.push({ method: req.method, url: req.url, range: rangeHeader });
    if (options.authHeader && req.headers.authorization !== options.authHeader) {
      res.writeHead(401, { 'Content-Type': 'text/plain' });
      res.end('unauthorized');
      return;
    }

    if (status !== 200) {
      res.writeHead(status, { 'Content-Type': 'text/plain' });
      res.end(`fixture status ${status}`);
      return;
    }

    const baseHeaders = {
      'Content-Type': contentType,
      'Accept-Ranges': supportsRanges ? 'bytes' : 'none',
    };
    if (etag) baseHeaders.ETag = etag;
    if (fileName) {
      baseHeaders['Content-Disposition'] = `attachment; filename="${fileName}"`;
    }
    if (!unknownSize) baseHeaders['Content-Length'] = payload.length;
    if (supportsRanges) baseHeaders['Accept-Ranges'] = 'bytes';

    if (req.method === 'HEAD') {
      res.writeHead(200, baseHeaders);
      res.end();
      return;
    }

    let start = 0;
    let end = payload.length - 1;
    let responseStatus = 200;
    if (supportsRanges && rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (!match) {
        res.writeHead(416, { 'Content-Range': `bytes */${payload.length}` });
        res.end();
        return;
      }
      if (match[1] === '' && match[2] === '') {
        res.writeHead(416, { 'Content-Range': `bytes */${payload.length}` });
        res.end();
        return;
      }
      if (match[1] === '') {
        const suffix = Number(match[2]);
        start = Math.max(0, payload.length - suffix);
      } else {
        start = Number(match[1]);
        if (match[2] !== '') end = Number(match[2]);
      }
      if (start >= payload.length) {
        res.writeHead(416, { 'Content-Range': `bytes */${payload.length}` });
        res.end();
        return;
      }
      end = Math.min(end, payload.length - 1);
      responseStatus = 206;
      baseHeaders['Content-Range'] = `bytes ${start}-${end}/${payload.length}`;
      baseHeaders['Content-Length'] = end - start + 1;
    } else if (unknownSize) {
      delete baseHeaders['Content-Length'];
      baseHeaders['Transfer-Encoding'] = 'chunked';
    }

    res.writeHead(responseStatus, baseHeaders);
    if (req.method !== 'GET') {
      res.end();
      return;
    }

    let position = start;
    let cancelled = false;
    res.on('close', () => {
      cancelled = true;
    });

    while (position <= end) {
      if (cancelled) return;
      const next = Math.min(position + chunkSize, end + 1);
      const chunk = payload.subarray(position, next);
      const canContinue = res.write(chunk);
      bytesServed += chunk.length;
      position = next;
      if (chunkDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, chunkDelayMs));
      } else if (!canContinue) {
        await new Promise((resolve) => res.once('drain', resolve));
      }
    }
    res.end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    server,
    baseUrl,
    url: `${baseUrl}/fixture.bin`,
    payload,
    requests,
    get bytesServed() {
      return bytesServed;
    },
    async close() {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections?.();
      });
    },
  };
}
