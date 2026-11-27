import path from 'node:path';
import fs from 'node:fs/promises';
import { VERSION } from './config.js';
import {
  abortError,
  ensureDir,
  isAbortError,
  nowIso,
  parseContentDisposition,
  parseContentLength,
  parseContentRange,
  planSegments,
  sanitizeFilename,
  sleep,
} from './utils.js';
import { DownloadError } from './errors.js';

const MIN_SEGMENT_SIZE = 1024 * 1024;
const MAX_ATTEMPTS = 3;
const PROBE_TIMEOUT_MS = 30_000;

/**
 * Runs a single download task: probe, segment, write, resume and finalize.
 */
export class TaskRunner {
  /**
   * @param {{task: any, manager: any}} options
   */
  constructor({ task, manager }) {
    this.task = task;
    this.manager = manager;
    this.intent = null;
    this.controller = new AbortController();
    this.fh = null;
    this.promise = null;
    this._activeSegments = 0;
  }

  get signal() {
    return this.controller.signal;
  }

  /**
   * @param {'pause'|'cancel'} intent
   */
  abort(intent) {
    if (!this.intent) this.intent = intent;
    if (!this.controller.signal.aborted) this.controller.abort();
  }

  async run() {
    const task = this.task;
    task.status = 'downloading';
    task.startedAt = task.startedAt || nowIso();
    task.completedAt = null;
    task.error = null;
    task.errorCode = null;
    task.speed = 0;
    task.activeConnections = 0;
    this.manager.emitTask(task, { force: true });

    try {
      const meta = await this.resolveMetadata();
      if (this.signal.aborted) throw abortError();
      await this.applyMetadata(meta);
      task.message = null;
      await this.preparePart();

      this.fh = await this.openPart();
      if (this.signal.aborted) throw abortError();

      if (task.segmented) {
        await this.runSegments();
      } else {
        await this.runSingle();
      }

      if (this.signal.aborted) throw abortError();
      await this.finish();
    } catch (err) {
      await this.closePart();
      const intent = this.intent;
      if (intent === 'cancel') {
        task.status = 'canceled';
        task.speed = 0;
        task.activeConnections = 0;
        task.downloaded = 0;
        task.segments = [];
        task.error = null;
        task.errorCode = null;
        await this.removePartial();
      } else if (intent === 'pause' || isAbortError(err)) {
        task.status = 'paused';
        task.speed = 0;
        task.activeConnections = 0;
        task.error = null;
        task.errorCode = null;
        if (task.downloaded < task.size) task.completedAt = null;
      } else {
        task.status = 'failed';
        task.speed = 0;
        task.activeConnections = 0;
        task.error = describeError(err);
        task.errorCode = err?.code ?? 'download_error';
        task.completedAt = nowIso();
      }
      this.manager.emitTask(task, { force: true });
      await this.manager.persist().catch(() => {});
    } finally {
      task.activeConnections = 0;
      this.manager.emitTask(task, { force: true });
    }
  }

  /**
   * Fetch metadata using a HEAD request for fallback headers and a one-byte
   * ranged GET to definitively learn the size and range support.
   */
  async resolveMetadata() {
    const task = this.task;
    const baseHeaders = this.buildHeaders();
    let head = null;

    try {
      head = await fetchWithTimeout(
        task.url,
        {
          method: 'HEAD',
          headers: baseHeaders,
          redirect: 'follow',
        },
        this.signal,
        PROBE_TIMEOUT_MS,
      );
      await head.body?.cancel().catch(() => {});
    } catch (err) {
      if (this.signal.aborted) throw abortError();
      head = null;
    }

    let probe;
    try {
      probe = await fetchWithTimeout(
        task.url,
        {
          method: 'GET',
          headers: { ...baseHeaders, Range: 'bytes=0-0' },
          redirect: 'follow',
        },
        this.signal,
        PROBE_TIMEOUT_MS,
      );
    } catch (err) {
      if (this.signal.aborted) throw abortError();
      if (head && head.ok) {
        const size = parseContentLength(head.headers.get('content-length'));
        return metadataFrom(head, size, null, task);
      }
      throw new DownloadError(`Could not reach the URL: ${err.message}`, {
        code: 'network_error',
      });
    }

    let size = null;
    let ranges = false;
    if (probe.status === 206) {
      const range = parseContentRange(probe.headers.get('content-range'));
      if (range && range.total !== null) {
        size = range.total;
        ranges = true;
      } else {
        size = parseContentLength(probe.headers.get('content-length'));
      }
    } else if (probe.ok) {
      size = parseContentLength(probe.headers.get('content-length'));
      ranges = false;
    } else if (probe.status === 416) {
      // Empty resources can answer 416 to a range probe.
      size = parseContentLength(head?.headers.get('content-length') ?? null) ?? 0;
      ranges = false;
    } else if (probe.status === 405 || probe.status === 501) {
      await probe.body?.cancel().catch(() => {});
      if (!head || !head.ok) {
        throw new DownloadError(`Remote server returned HTTP ${probe.status}`, {
          fatal: true,
          httpStatus: probe.status,
          code: `http_${probe.status}`,
        });
      }
      size = parseContentLength(head.headers.get('content-length'));
      return metadataFrom(head, size, null, task);
    } else {
      const status = probe.status;
      await probe.body?.cancel().catch(() => {});
      throw new DownloadError(`Remote server returned HTTP ${status}`, {
        fatal: status >= 400 && status < 500 && status !== 408 && status !== 429,
        httpStatus: status,
        code: `http_${status}`,
      });
    }

    if ((size === null || size === 0) && head && head.ok) {
      const headSize = parseContentLength(head.headers.get('content-length'));
      if (headSize !== null && headSize > 0) size = headSize;
    }

    await probe.body?.cancel().catch(() => {});
    return metadataFrom(probe, size === null ? 0 : size, ranges, task, head);
  }

  /**
   * @param {{finalUrl:string,size:number,ranges:boolean,etag:string|null,lastModified:string|null,contentType:string|null,filename:string}} meta
   */
  async applyMetadata(meta) {
    const task = this.task;
    const sizeChanged = task.size > 0 && meta.size > 0 && task.size !== meta.size;
    const etagChanged = Boolean(task.etag && meta.etag && task.etag !== meta.etag);
    const modifiedChanged = Boolean(
      task.lastModified && meta.lastModified && task.lastModified !== meta.lastModified,
    );

    task.finalUrl = meta.finalUrl;
    task.contentType = meta.contentType || task.contentType || null;

    if (task.downloaded > 0 && (sizeChanged || etagChanged || modifiedChanged)) {
      await this.resetPartial();
      task.message = 'Remote file changed — restarted from zero';
    }

    task.size = meta.size;
    task.resumable = Boolean(meta.ranges && meta.size > 0);
    task.etag = meta.etag;
    task.lastModified = meta.lastModified;

    if (!task.filenameLocked) {
      const safe = sanitizeFilename(meta.filename || task.filename);
      if (safe !== task.filename || !task.path) {
        task.filename = safe;
        task.path = await this.manager.resolveTaskPath(task.dir, safe, task);
        this.manager.reserveTaskPath(task, task.path);
      }
    }
    if (!task.path) {
      task.path = await this.manager.resolveTaskPath(task.dir, task.filename, task);
      this.manager.reserveTaskPath(task, task.path);
    }
    task.partPath = path.join(task.dir, '.breezeload', `${task.id}.part`);

    task.segmented = Boolean(
      task.resumable &&
        meta.size >= MIN_SEGMENT_SIZE * 2 &&
        Number(task.connections) > 1,
    );

    if (task.segmented) {
      const valid =
        Array.isArray(task.segments) &&
        task.segments.length > 0 &&
        task.segments.every(
          (seg) =>
            Number.isFinite(seg.start) &&
            Number.isFinite(seg.end) &&
            Number.isFinite(seg.downloaded) &&
            seg.start >= 0 &&
            seg.end >= seg.start &&
            seg.downloaded >= 0 &&
            seg.downloaded <= seg.end - seg.start + 1,
        ) &&
        task.segments[0].start === 0 &&
        task.segments.at(-1).end === meta.size - 1 &&
        task.segments.reduce((sum, seg) => sum + (seg.end - seg.start + 1), 0) === meta.size;

      if (!valid) {
        task.segments = planSegments(meta.size, task.connections, MIN_SEGMENT_SIZE);
        task.downloaded = 0;
        await this.removePartial();
        task.message = 'Prepared segmented download';
      } else {
        task.downloaded = task.segments.reduce((sum, seg) => sum + seg.downloaded, 0);
      }
    } else {
      task.segments = [];
      if (!task.resumable) {
        // Without range support a partial file cannot be resumed.
        if (task.downloaded > 0) await this.removePartial();
        task.downloaded = 0;
      }
    }
  }

  async preparePart() {
    const task = this.task;
    task.partPath = path.join(task.dir, '.breezeload', `${task.id}.part`);
    await ensureDir(task.dir);
    await ensureDir(path.dirname(task.partPath));
  }

  /** @returns {Promise<import('node:fs/promises').FileHandle>} */
  async openPart() {
    const task = this.task;
    try {
      await fs.access(task.partPath);
    } catch {
      if (task.downloaded > 0) {
        // State says we have bytes, but the partial file is gone.
        task.downloaded = 0;
        task.segments = task.segmented
          ? planSegments(task.size, task.connections, MIN_SEGMENT_SIZE)
          : [];
      }
      const handle = await fs.open(task.partPath, 'w+');
      return handle;
    }
    return fs.open(task.partPath, 'r+');
  }

  async runSegments() {
    const task = this.task;
    const signal = this.signal;
    const segments = task.segments;

    // Errors in one segment should stop the rest, but we always wait for every
    // writer to settle before closing the file handle.
    const local = new AbortController();
    const combined = AbortSignal.any([signal, local.signal]);
    let active = 0;
    /** @type {unknown} */
    let firstError = null;

    const results = await Promise.allSettled(
      segments.map(async (segment) => {
        active += 1;
        task.activeConnections = active;
        try {
          await this.downloadSegment(segment, combined);
        } catch (err) {
          if (!firstError) firstError = err;
          local.abort();
          throw err;
        } finally {
          active -= 1;
          task.activeConnections = active;
        }
      }),
    );

    const rejected = results.filter((result) => result.status === 'rejected');
    if (rejected.length > 0) {
      if (signal.aborted) throw abortError();
      throw firstError || rejected[0].reason;
    }

    const remaining = segments.some(
      (seg) => seg.downloaded !== seg.end - seg.start + 1,
    );
    if (remaining) {
      throw new DownloadError('Some segments did not finish', {
        fatal: false,
        code: 'incomplete_segments',
      });
    }
  }

  /**
   * @param {{start:number,end:number,downloaded:number}} segment
   * @param {AbortSignal} signal
   */
  async downloadSegment(segment, signal) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await this.downloadSegmentOnce(segment, signal);
        return;
      } catch (err) {
        if (
          signal.aborted ||
          isAbortError(err) ||
          (err instanceof DownloadError && err.fatal) ||
          attempt >= MAX_ATTEMPTS - 1
        ) {
          throw err;
        }
        await sleep(400 * 2 ** attempt, signal);
      }
    }
  }

  /**
   * @param {{start:number,end:number,downloaded:number}} segment
   * @param {AbortSignal} signal
   */
  async downloadSegmentOnce(segment, signal) {
    const task = this.task;
    let position = segment.start + segment.downloaded;
    const end = segment.end;
    if (position > end) return;

    let response;
    try {
      response = await fetchWithTimeout(
        task.url,
        {
          method: 'GET',
          headers: {
            ...this.buildHeaders(),
            Range: `bytes=${position}-${end}`,
          },
          redirect: 'follow',
        },
        signal,
        60_000,
      );
    } catch (err) {
      throw asDownloadError(err, signal);
    }

    if (response.status === 416) {
      await response.body?.cancel().catch(() => {});
      if (position > end) return;
      throw new DownloadError('Server rejected the requested byte range', {
        fatal: true,
        httpStatus: 416,
        code: 'range_not_satisfiable',
      });
    }
    if (response.status === 206) {
      const range = parseContentRange(response.headers.get('content-range'));
      if (range && range.start !== position) {
        await response.body?.cancel().catch(() => {});
        throw new DownloadError(
          `Server returned an unexpected byte range (${range.start} instead of ${position})`,
          { fatal: true, code: 'range_mismatch' },
        );
      }
    } else if (!response.ok) {
      const status = response.status;
      await response.body?.cancel().catch(() => {});
      throw new DownloadError(`Remote server returned HTTP ${status}`, {
        fatal: status >= 400 && status < 500 && status !== 408 && status !== 429,
        httpStatus: status,
        code: `http_${status}`,
      });
    } else if (position > 0) {
      await response.body?.cancel().catch(() => {});
      throw new DownloadError('Server ignored the Range request mid-download', {
        fatal: true,
        code: 'range_ignored',
      });
    }

    const reader = response.body?.getReader();
    if (!reader) throw new DownloadError('Response had no body', { code: 'empty_body' });

    try {
      while (position <= end) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        const remaining = end - position + 1;
        const chunk =
          value.byteLength > remaining ? value.subarray(0, remaining) : value;

        await this.manager.governor.consume(chunk.byteLength, signal);
        await this.fh.write(chunk, 0, chunk.byteLength, position);
        position += chunk.byteLength;
        segment.downloaded = position - segment.start;
        task.downloaded += chunk.byteLength;
      }
    } catch (err) {
      throw asDownloadError(err, signal);
    } finally {
      await reader.cancel().catch(() => {});
    }

    if (position !== end + 1) {
      throw new DownloadError(
        `Connection closed early (${position - segment.start} of ${end - segment.start + 1} bytes)`,
        { code: 'short_read' },
      );
    }
  }

  async runSingle() {
    const task = this.task;
    const signal = this.signal;

    if (!task.resumable) {
      await this.fh.truncate(0);
      task.downloaded = 0;
    } else if (task.downloaded > 0) {
      // Bytes beyond the recorded offset may be stale; never append past them.
      await this.fh.truncate(task.downloaded);
    }

    for (let attempt = 0; ; attempt += 1) {
      try {
        await this.downloadSingleOnce(signal);
        return;
      } catch (err) {
        if (
          signal.aborted ||
          isAbortError(err) ||
          (err instanceof DownloadError && err.fatal) ||
          attempt >= MAX_ATTEMPTS - 1
        ) {
          throw err;
        }
        await sleep(400 * 2 ** attempt, signal);
      }
    }
  }

  async downloadSingleOnce(signal) {
    const task = this.task;
    let offset = task.resumable ? task.downloaded : 0;
    const headers = this.buildHeaders();
    if (offset > 0) headers.Range = `bytes=${offset}-`;

    let response;
    try {
      response = await fetchWithTimeout(
        task.url,
        { method: 'GET', headers, redirect: 'follow' },
        signal,
        60_000,
      );
    } catch (err) {
      throw asDownloadError(err, signal);
    }

    if (response.status === 416) {
      await response.body?.cancel().catch(() => {});
      if (task.size > 0 && offset >= task.size) return;
      throw new DownloadError('Server rejected the requested byte range', {
        fatal: true,
        httpStatus: 416,
        code: 'range_not_satisfiable',
      });
    }

    if (!response.ok) {
      const status = response.status;
      await response.body?.cancel().catch(() => {});
      throw new DownloadError(`Remote server returned HTTP ${status}`, {
        fatal: status >= 400 && status < 500 && status !== 408 && status !== 429,
        httpStatus: status,
        code: `http_${status}`,
      });
    }

    let position = offset;
    let total = task.size || null;
    if (response.status === 206) {
      const range = parseContentRange(response.headers.get('content-range'));
      if (range) {
        if (offset > 0 && range.start !== offset) {
          await response.body?.cancel().catch(() => {});
          throw new DownloadError(
            `Server resumed at byte ${range.start}, expected ${offset}`,
            { fatal: true, code: 'range_mismatch' },
          );
        }
        if (range.total !== null) total = range.total;
      }
    } else if (response.status === 200) {
      if (offset > 0) {
        // The server ignored Range; start over with the full response body.
        await this.fh.truncate(0);
        task.downloaded = 0;
        position = 0;
      }
      total = parseContentLength(response.headers.get('content-length')) ?? total;
    }

    if (total && total !== task.size) {
      task.size = total;
    }
    if (task.size && task.downloaded > task.size) {
      task.downloaded = 0;
      position = 0;
      await this.fh.truncate(0);
    }

    const reader = response.body?.getReader();
    if (!reader) throw new DownloadError('Response had no body', { code: 'empty_body' });

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        const limit =
          task.size > 0 ? Math.max(0, task.size - position) : Number.MAX_SAFE_INTEGER;
        if (limit === 0) break;
        const chunk = value.byteLength > limit ? value.subarray(0, limit) : value;

        await this.manager.governor.consume(chunk.byteLength, signal);
        await this.fh.write(chunk, 0, chunk.byteLength, position);
        position += chunk.byteLength;
        task.downloaded = position;
      }
    } catch (err) {
      throw asDownloadError(err, signal);
    } finally {
      await reader.cancel().catch(() => {});
    }

    if (task.size > 0 && position < task.size) {
      throw new DownloadError(
        `Connection closed early (${position} of ${task.size} bytes)`,
        { code: 'short_read' },
      );
    }

    if (task.size === 0) task.size = position;
    task.downloaded = position;
  }

  async finish() {
    const task = this.task;
    if (!this.fh) throw new Error('Internal error: no file handle');
    if (task.size > 0) await this.fh.truncate(task.size);
    await this.fh.sync();
    await this.closePart();

    await ensureDir(task.dir);
    const finalPath = await this.manager.resolveTaskPath(task.dir, task.filename, task);
    await fs.rename(task.partPath, finalPath);
    await fs.rmdir(path.dirname(task.partPath)).catch(() => {});

    task.path = finalPath;
    task.filename = path.basename(finalPath);
    this.manager.reserveTaskPath(task, finalPath);
    task.status = 'completed';
    task.completedAt = nowIso();
    task.downloaded = task.size || task.downloaded;
    task.speed = 0;
    task.activeConnections = 0;
    task.error = null;
    task.errorCode = null;
    task.progress = 100;
    task.segments = [];
    task.message = null;
    this.manager.emitTask(task, { force: true });
    await this.manager.persist().catch(() => {});
  }

  async closePart() {
    if (this.fh) {
      try {
        await this.fh.close();
      } catch {
        // Already closed.
      }
      this.fh = null;
    }
  }

  async resetPartial() {
    const task = this.task;
    await this.closePart();
    await this.removePartial();
    task.downloaded = 0;
    task.segments = [];
  }

  async removePartial() {
    const task = this.task;
    if (!task.partPath) return;
    await fs.rm(task.partPath, { force: true }).catch(() => {});
    await fs.rmdir(path.dirname(task.partPath)).catch(() => {});
  }

  buildHeaders() {
    const task = this.task;
    return {
      'User-Agent': `Breezeload/${VERSION}`,
      Accept: '*/*',
      'Accept-Encoding': 'identity',
      ...(task.headers || {}),
    };
  }
}

/**
 * @param {Response} response
 * @param {number|null} size
 * @param {boolean|null} ranges
 * @param {any} task
 * @param {Response|null} [head]
 */
function metadataFrom(response, size, ranges, task, head = null) {
  const pick = (name) => response.headers.get(name) || head?.headers.get(name) || null;
  const fileName =
    parseContentDisposition(pick('content-disposition')) ||
    task.filename;
  return {
    finalUrl: response.url || task.url,
    size: size === null ? 0 : size,
    ranges: Boolean(ranges),
    etag: pick('etag'),
    lastModified: pick('last-modified'),
    contentType: pick('content-type'),
    filename: fileName,
  };
}

/**
 * Fetch with a timeout that only covers the response headers. Once the response
 * has arrived the timer is cleared, so long downloads are never cut short.
 * The outer abort signal remains attached and can cancel the body stream.
 *
 * @param {string} url
 * @param {RequestInit} options
 * @param {AbortSignal} signal
 * @param {number} timeoutMs
 */
async function fetchWithTimeout(url, options, signal, timeoutMs) {
  if (signal.aborted) throw abortError();
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  timer.unref?.();

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (signal.aborted) throw abortError();
    if (timedOut) {
      throw new DownloadError('The server did not respond in time', {
        code: 'timeout',
      });
    }
    throw new DownloadError(`Network error: ${err.message}`, {
      code: 'network_error',
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {unknown} err
 * @param {AbortSignal} signal
 */
function asDownloadError(err, signal) {
  if (signal.aborted || isAbortError(err)) throw abortError();
  if (err instanceof DownloadError) return err;
  return new DownloadError(err instanceof Error ? err.message : String(err), {
    code: 'download_error',
  });
}

/**
 * @param {any} err
 */
function describeError(err) {
  if (!err) return 'Download failed';
  if (err instanceof DownloadError) {
    if (err.httpStatus) {
      const hints = {
        401: 'authentication required',
        403: 'access denied',
        404: 'file not found',
        429: 'too many requests',
      };
      const hint = hints[err.httpStatus];
      return hint ? `HTTP ${err.httpStatus} — ${hint}` : err.message;
    }
    return err.message;
  }
  return err.message || 'Download failed';
}
