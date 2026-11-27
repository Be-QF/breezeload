import path from 'node:path';
import fs from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { TaskRunner } from './downloader.js';
import { TaskStore } from './store.js';
import { publicConfig, saveConfig, VERSION } from './config.js';
import { ApiError } from './errors.js';
import {
  clamp,
  ensureDir,
  formatDuration,
  guessFilenameFromUrl,
  normalizeHeaders,
  nowIso,
  randomId,
  sanitizeFilename,
  sleep,
} from './utils.js';

/**
 * Global token-bucket-ish pacing shared by every active task.
 */
export class SpeedGovernor {
  /** @param {number} limit bytes/sec, 0 = unlimited */
  constructor(limit = 0) {
    this.limit = Number(limit) > 0 ? Number(limit) : 0;
    this.nextAt = performance.now();
  }

  /** @param {number} limit */
  setLimit(limit) {
    this.limit = Number(limit) > 0 ? Math.floor(Number(limit)) : 0;
    this.nextAt = performance.now();
  }

  /**
   * @param {number} bytes
   * @param {AbortSignal} [signal]
   */
  async consume(bytes, signal) {
    if (!this.limit || bytes <= 0) return;
    const now = performance.now();
    if (this.nextAt < now) this.nextAt = now;
    this.nextAt += (bytes * 1000) / this.limit;
    const wait = this.nextAt - performance.now();
    if (wait > 0) await sleep(wait, signal);
  }
}

/**
 * Owns the task list, queue, persistence and progress sampling.
 */
export class DownloadManager extends EventEmitter {
  /**
   * @param {{home:string, config:Record<string,any>, logger?:Console}} options
   */
  constructor({ home, config, logger = console }) {
    super();
    this.setMaxListeners(0);
    this.home = home;
    this.config = config;
    this.logger = logger;
    this.store = new TaskStore(path.join(home, 'tasks.json'));
    /** @type {Map<string, any>} */
    this.tasks = new Map();
    /** @type {Map<string, TaskRunner>} */
    this.active = new Map();
    /** @type {Map<string, string>} */
    this.reservedPaths = new Map();
    this.governor = new SpeedGovernor(config.speedLimit);
    this.timer = null;
    this.closed = false;
    this.startedAt = Date.now();
    this._lastBytes = new Map();
    this._lastPersist = 0;
  }

  async init() {
    await ensureDir(this.home);
    await ensureDir(this.config.downloadDir);

    let loaded = [];
    try {
      loaded = await this.store.load();
    } catch (err) {
      this.logger.warn?.(`[breezeload] ${err.message}`);
    }

    /** @type {any[]} */
    const interrupted = [];
    for (const raw of loaded) {
      const task = this.normalizeTask(raw);
      if (!task) continue;
      const wasRunning =
        task.status === 'downloading' || task.status === 'queued' || task.interrupted;
      task.speed = 0;
      task.activeConnections = 0;
      if (wasRunning) {
        task.status = 'paused';
        task.message = 'Interrupted when Breezeload stopped';
        task.interrupted = false;
        interrupted.push(task);
      }
      this.tasks.set(task.id, task);
      this.reserveTaskPath(task, task.path);
    }

    if (this.config.autoResume) {
      for (const task of interrupted) {
        task.status = 'queued';
        task.message = 'Resuming after restart';
      }
    }

    this.timer = setInterval(() => this.tick(), 1000);
    this.timer.unref?.();
    this.emit('stats', this.statsSync());
    this.pump();
    return this;
  }

  /**
   * @param {any} raw
   */
  normalizeTask(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const url = String(raw.url || '');
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    } catch {
      return null;
    }

    const dir = path.resolve(String(raw.dir || this.config.downloadDir));
    let filename = sanitizeFilename(raw.filename || guessFilenameFromUrl(url));
    const id = String(raw.id || randomId(8));
    const statuses = new Set([
      'queued',
      'downloading',
      'paused',
      'completed',
      'failed',
      'canceled',
    ]);
    const status = statuses.has(raw.status) ? raw.status : 'paused';
    const pathValue = raw.path ? path.resolve(String(raw.path)) : path.join(dir, filename);

    return {
      id,
      url,
      finalUrl: raw.finalUrl || null,
      dir,
      filename,
      path: pathValue,
      partPath: path.join(dir, '.breezeload', `${id}.part`),
      status,
      size: Number(raw.size) || 0,
      downloaded: Math.max(0, Number(raw.downloaded) || 0),
      speed: 0,
      activeConnections: 0,
      connections: clamp(Number(raw.connections) || this.config.connections, 1, 16),
      headers: raw.headers && typeof raw.headers === 'object' ? raw.headers : {},
      resumable: Boolean(raw.resumable),
      segmented: Boolean(raw.segmented),
      segments: Array.isArray(raw.segments) ? raw.segments : [],
      etag: raw.etag || null,
      lastModified: raw.lastModified || null,
      contentType: raw.contentType || null,
      filenameLocked: Boolean(raw.filenameLocked),
      createdAt: raw.createdAt || nowIso(),
      startedAt: raw.startedAt || null,
      completedAt: raw.completedAt || null,
      error: raw.error || null,
      errorCode: raw.errorCode || null,
      message: raw.message || null,
      interrupted: Boolean(raw.interrupted),
    };
  }

  /**
   * @param {Record<string, any>} input
   */
  async add(input) {
    if (!input || typeof input !== 'object') {
      throw new ApiError(400, 'invalid_body', 'Request body must be a JSON object');
    }
    const rawUrl = String(input.url ?? '').trim();
    if (!rawUrl) throw new ApiError(400, 'url_required', 'A URL is required');
    if (rawUrl.length > 8192) throw new ApiError(400, 'url_too_long', 'URL is too long');

    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new ApiError(400, 'invalid_url', 'The URL is not valid');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new ApiError(400, 'unsupported_protocol', 'Only http:// and https:// URLs are supported');
    }
    if (parsed.username || parsed.password) {
      throw new ApiError(
        400,
        'url_credentials',
        'URLs containing credentials are not supported; pass an Authorization header instead',
      );
    }

    let headers;
    try {
      headers = normalizeHeaders(input.headers);
    } catch (err) {
      throw new ApiError(400, 'invalid_headers', err.message);
    }

    let dir;
    try {
      dir = path.resolve(String(input.dir || this.config.downloadDir));
      if (dir.length > 1024) throw new Error('Directory path is too long');
      await ensureDir(dir);
      const stat = await fs.stat(dir);
      if (!stat.isDirectory()) throw new Error('Target path is not a directory');
    } catch (err) {
      throw new ApiError(400, 'invalid_directory', `Cannot use download directory: ${err.message}`);
    }

    let filename = input.filename
      ? sanitizeFilename(String(input.filename))
      : guessFilenameFromUrl(rawUrl);
    const filenameLocked = Boolean(input.filename);
    const targetPath = await this.resolveTaskPath(dir, filename, null);
    filename = path.basename(targetPath);

    const connections = clamp(
      Math.floor(Number(input.connections ?? this.config.connections)) || this.config.connections,
      1,
      16,
    );

    const task = {
      id: randomId(8),
      url: rawUrl,
      finalUrl: null,
      dir,
      filename,
      path: targetPath,
      partPath: null,
      status: input.start === false ? 'paused' : 'queued',
      size: 0,
      downloaded: 0,
      speed: 0,
      activeConnections: 0,
      connections,
      headers,
      resumable: false,
      segmented: false,
      segments: [],
      etag: null,
      lastModified: null,
      contentType: null,
      filenameLocked,
      createdAt: nowIso(),
      startedAt: null,
      completedAt: null,
      error: null,
      errorCode: null,
      message: input.start === false ? 'Added paused' : 'Queued',
      interrupted: false,
    };
    task.partPath = path.join(dir, '.breezeload', `${task.id}.part`);
    this.tasks.set(task.id, task);
    this.reserveTaskPath(task, task.path);

    this.emitTask(task, { force: true });
    await this.persist();
    this.pump();
    return task;
  }

  /**
   * @param {Record<string, any>[]} inputs
   */
  async addMany(inputs) {
    const added = [];
    const errors = [];
    for (const input of inputs) {
      try {
        added.push(await this.add(input));
      } catch (err) {
        errors.push({
          url: input?.url ?? null,
          code: err.code || 'error',
          message: err.message,
        });
      }
    }
    return { tasks: added, errors };
  }

  /**
   * @param {string} id
   */
  getTask(id) {
    const task = this.tasks.get(id);
    if (!task) throw new ApiError(404, 'task_not_found', `No download with id ${id}`);
    return task;
  }

  /**
   * @param {{status?:string,q?:string,limit?:number,offset?:number,order?:string}} [options]
   */
  list(options = {}) {
    let tasks = [...this.tasks.values()];
    if (options.status) {
      const wanted = new Set(
        String(options.status)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      );
      if (wanted.size > 0) tasks = tasks.filter((task) => wanted.has(task.status));
    }
    if (options.q) {
      const needle = String(options.q).toLowerCase();
      tasks = tasks.filter(
        (task) =>
          task.filename.toLowerCase().includes(needle) ||
          task.url.toLowerCase().includes(needle) ||
          task.id.toLowerCase().includes(needle),
      );
    }

    tasks.sort((a, b) => {
      if (options.order === 'oldest') return String(a.createdAt).localeCompare(String(b.createdAt));
      return String(b.createdAt).localeCompare(String(a.createdAt));
    });

    const total = tasks.length;
    const offset = Math.max(0, Math.floor(Number(options.offset) || 0));
    const limit =
      options.limit === undefined
        ? total
        : Math.min(500, Math.max(0, Math.floor(Number(options.limit))));
    if (limit !== undefined && Number.isFinite(limit)) {
      tasks = tasks.slice(offset, offset + limit);
    }
    return { tasks: tasks.map((task) => this.publicTask(task)), total };
  }

  /**
   * @param {string} id
   */
  async pause(id) {
    const task = this.getTask(id);
    if (task.status === 'paused') return this.publicTask(task);
    if (task.status === 'completed' || task.status === 'canceled' || task.status === 'failed') {
      throw new ApiError(409, 'invalid_state', `Cannot pause a ${task.status} download`);
    }
    if (task.status === 'queued') {
      task.status = 'paused';
      task.message = 'Paused';
      this.emitTask(task, { force: true });
      await this.persist();
      return this.publicTask(task);
    }

    const runner = this.active.get(id);
    if (runner) {
      runner.abort('pause');
      await runner.promise;
    } else if (task.status === 'downloading') {
      task.status = 'paused';
      task.speed = 0;
      task.activeConnections = 0;
    }
    if (task.status === 'completed') return this.publicTask(task);
    task.status = 'paused';
    task.speed = 0;
    task.activeConnections = 0;
    task.message = 'Paused';
    this.emitTask(task, { force: true });
    await this.persist();
    return this.publicTask(task);
  }

  /**
   * @param {string} id
   */
  async resume(id) {
    const task = this.getTask(id);
    if (task.status === 'queued' || task.status === 'downloading') {
      return this.publicTask(task);
    }
    if (task.status === 'completed') {
      throw new ApiError(409, 'invalid_state', 'Download is already completed');
    }
    if (task.status === 'canceled') {
      task.downloaded = 0;
      task.segments = [];
    }
    task.status = 'queued';
    task.error = null;
    task.errorCode = null;
    task.message = 'Queued';
    task.completedAt = null;
    task.speed = 0;
    task.interrupted = false;
    this.emitTask(task, { force: true });
    await this.persist();
    this.pump();
    return this.publicTask(task);
  }

  /**
   * @param {string} id
   * @param {{fresh?:boolean}} [options]
   */
  async retry(id, options = {}) {
    const task = this.getTask(id);
    if (!['failed', 'canceled', 'paused'].includes(task.status)) {
      throw new ApiError(409, 'invalid_state', `Cannot retry a ${task.status} download`);
    }
    if (options.fresh) {
      await this.removePartial(task);
      task.downloaded = 0;
      task.segments = [];
      task.resumable = false;
      task.segmented = false;
      task.size = 0;
    }
    task.status = 'queued';
    task.error = null;
    task.errorCode = null;
    task.message = 'Queued';
    task.completedAt = null;
    task.interrupted = false;
    this.emitTask(task, { force: true });
    await this.persist();
    this.pump();
    return this.publicTask(task);
  }

  /**
   * @param {string} id
   */
  async cancel(id) {
    const task = this.getTask(id);
    if (task.status === 'canceled') return this.publicTask(task);
    if (task.status === 'completed') {
      throw new ApiError(409, 'invalid_state', 'Use DELETE to remove a completed download');
    }
    const runner = this.active.get(id);
    if (runner) {
      runner.abort('cancel');
      await runner.promise;
    }
    if (task.status === 'completed') {
      throw new ApiError(409, 'invalid_state', 'Download completed before it could be canceled');
    }
    task.status = 'canceled';
    task.speed = 0;
    task.activeConnections = 0;
    task.downloaded = 0;
    task.segments = [];
    task.error = null;
    task.errorCode = null;
    task.message = 'Canceled';
    task.completedAt = nowIso();
    await this.removePartial(task);
    this.emitTask(task, { force: true });
    await this.persist();
    return this.publicTask(task);
  }

  /**
   * @param {string} id
   * @param {{deleteFile?:boolean}} [options]
   */
  async remove(id, options = {}) {
    const task = this.getTask(id);
    const runner = this.active.get(id);
    if (runner) {
      runner.abort('cancel');
      await runner.promise;
    }
    this.tasks.delete(id);
    this.reservedPaths.delete(this.pathKey(task.path));
    await this.removePartial(task);
    if (options.deleteFile) {
      await fs.rm(task.path, { force: true }).catch((err) => {
        this.logger.warn?.(`[breezeload] Could not delete ${task.path}: ${err.message}`);
      });
    }
    this.emit('removed', { id, path: task.path, deleteFile: Boolean(options.deleteFile) });
    await this.persist();
    return { id, deleted: true, fileDeleted: Boolean(options.deleteFile) };
  }

  /**
   * @param {Record<string, any>} patch
   */
  async updateConfig(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new ApiError(400, 'invalid_body', 'Config patch must be a JSON object');
    }
    const next = { ...this.config };
    for (const [key, value] of Object.entries(patch)) {
      switch (key) {
        case 'downloadDir': {
          const dir = path.resolve(String(value));
          await ensureDir(dir);
          const stat = await fs.stat(dir);
          if (!stat.isDirectory()) throw new ApiError(400, 'invalid_directory', 'Not a directory');
          next.downloadDir = dir;
          break;
        }
        case 'maxConcurrent':
          next.maxConcurrent = clamp(Math.floor(Number(value)) || 1, 1, 10);
          break;
        case 'connections':
          next.connections = clamp(Math.floor(Number(value)) || 1, 1, 16);
          break;
        case 'speedLimit':
          next.speedLimit = Math.max(0, Math.floor(Number(value) || 0));
          break;
        case 'autoResume':
          next.autoResume = Boolean(value);
          break;
        case 'cors':
          next.cors = typeof value === 'string' ? value : Boolean(value);
          break;
        default:
          throw new ApiError(400, 'unknown_config_key', `Unknown config key: ${key}`);
      }
    }
    this.config = { ...this.config, ...next };
    this.governor.setLimit(this.config.speedLimit);
    await saveConfig(this.home, this.config);
    this.emit('config', publicConfig(this.config));
    this.pump();
    return publicConfig(this.config);
  }

  statsSync() {
    const counts = {
      total: 0,
      queued: 0,
      downloading: 0,
      paused: 0,
      completed: 0,
      failed: 0,
      canceled: 0,
    };
    let totalSpeed = 0;
    let completedBytes = 0;
    for (const task of this.tasks.values()) {
      counts.total += 1;
      if (counts[task.status] !== undefined) counts[task.status] += 1;
      if (task.status === 'downloading') totalSpeed += task.speed || 0;
      if (task.status === 'completed') completedBytes += task.size || 0;
    }
    return {
      ...counts,
      totalSpeed,
      active: this.active.size,
      completedBytes,
      maxConcurrent: this.config.maxConcurrent,
      speedLimit: this.config.speedLimit,
      uptime: Math.floor((Date.now() - this.startedAt) / 1000),
      uptimeHuman: formatDuration((Date.now() - this.startedAt) / 1000),
      version: VERSION,
    };
  }

  async stats() {
    const stats = this.statsSync();
    let disk = null;
    try {
      const info = await fs.statfs(this.config.downloadDir);
      disk = {
        path: this.config.downloadDir,
        free: info.bavail * info.bsize,
        total: info.blocks * info.bsize,
      };
    } catch {
      disk = null;
    }
    return { ...stats, disk, downloadDir: this.config.downloadDir };
  }

  /**
   * @param {any} task
   */
  publicTask(task) {
    const size = task.size || 0;
    const downloaded = task.downloaded || 0;
    const progress =
      size > 0 ? Math.min(100, Math.round((downloaded / size) * 10000) / 100) : null;
    const eta =
      task.status === 'downloading' && size > downloaded && task.speed > 0
        ? Math.round((size - downloaded) / task.speed)
        : null;
    let host = null;
    try {
      host = new URL(task.url).host;
    } catch {
      host = null;
    }
    return {
      id: task.id,
      url: task.url,
      finalUrl: task.finalUrl,
      host,
      filename: task.filename,
      dir: task.dir,
      path: task.path,
      status: task.status,
      size,
      downloaded,
      progress,
      speed: task.status === 'downloading' ? Math.round(task.speed || 0) : 0,
      eta,
      connections: task.connections,
      activeConnections: task.activeConnections || 0,
      resumable: task.resumable,
      segmented: task.segmented,
      createdAt: task.createdAt,
      startedAt: task.startedAt,
      completedAt: task.completedAt,
      error: task.error,
      errorCode: task.errorCode,
      message: task.message,
    };
  }

  emitTask(task, options = {}) {
    this.emit('task', this.publicTask(task), options);
  }

  pump() {
    if (this.closed) return;
    const activeCount = this.active.size;
    const limit = this.config.maxConcurrent;
    if (activeCount >= limit) return;

    const queued = [...this.tasks.values()]
      .filter((task) => task.status === 'queued')
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));

    for (const task of queued) {
      if (this.active.size >= limit) break;
      this.startTask(task);
    }
  }

  /** @param {any} task */
  startTask(task) {
    if (this.active.has(task.id) || this.closed) return;
    task.status = 'downloading';
    task.startedAt = task.startedAt || nowIso();
    task.error = null;
    task.errorCode = null;
    task.interrupted = false;
    task.message = 'Resolving metadata…';
    this._lastBytes.set(task.id, task.downloaded);
    const runner = new TaskRunner({ task, manager: this });
    this.active.set(task.id, runner);
    this.emitTask(task, { force: true });

    runner.promise = runner
      .run()
      .catch(async (err) => {
        task.status = 'failed';
        task.error = err instanceof Error ? err.message : String(err);
        task.errorCode = 'internal_error';
        task.speed = 0;
        this.emitTask(task, { force: true });
        await this.persist().catch(() => {});
      })
      .finally(() => {
        if (this.active.get(task.id) === runner) this.active.delete(task.id);
        this._lastBytes.delete(task.id);
        this.emitTask(task, { force: true });
        this.pump();
      });
  }

  tick() {
    if (this.closed) return;
    const now = Date.now();
    const dt = Math.max(0.2, (now - (this._lastTick || now - 1000)) / 1000);
    this._lastTick = now;

    for (const [id, task] of this.tasks) {
      if (task.status !== 'downloading') continue;
      const previous = this._lastBytes.get(id) ?? task.downloaded;
      const delta = Math.max(0, task.downloaded - previous);
      const instant = delta / dt;
      task.speed = task.speed ? task.speed * 0.55 + instant * 0.45 : instant;
      this._lastBytes.set(id, task.downloaded);
      this.emitTask(task);
    }

    this.emit('stats', this.statsSync());

    if (this.active.size > 0 && now - this._lastPersist > 3000) {
      this._lastPersist = now;
      this.persist().catch(() => {});
    }
  }

  async persist() {
    if (this.closed) return;
    await this.store.save([...this.tasks.values()]);
  }

  /**
   * Choose a final path that is neither used by another task nor present on disk.
   * @param {string} dir
   * @param {string} filename
   * @param {any|null} owner
   */
  async resolveTaskPath(dir, filename, owner) {
    const safe = sanitizeFilename(filename);
    const ext = path.extname(safe);
    const base = safe.slice(0, safe.length - ext.length) || 'download';
    const ownerKey = owner ? owner.id : null;
    for (let i = 0; i < 10000; i += 1) {
      const candidate = path.join(dir, i === 0 ? safe : `${base} (${i})${ext}`);
      const key = this.pathKey(candidate);
      const reservedBy = this.reservedPaths.get(key);
      if (reservedBy && reservedBy !== ownerKey) continue;
      try {
        await fs.access(candidate);
        continue;
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
      return candidate;
    }
    throw new ApiError(409, 'no_filename', 'Could not allocate a filename');
  }

  /**
   * @param {any} task
   * @param {string} targetPath
   */
  reserveTaskPath(task, targetPath) {
    for (const [key, id] of this.reservedPaths) {
      if (id === task.id) this.reservedPaths.delete(key);
    }
    this.reservedPaths.set(this.pathKey(targetPath), task.id);
  }

  /** @param {string} targetPath */
  pathKey(targetPath) {
    const resolved = path.resolve(targetPath);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  async removePartial(task) {
    if (!task.partPath) return;
    await fs.rm(task.partPath, { force: true }).catch(() => {});
    await fs.rmdir(path.dirname(task.partPath)).catch(() => {});
  }

  async shutdown() {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;

    const running = [...this.active.values()];
    for (const task of this.tasks.values()) {
      if (task.status === 'downloading') task.interrupted = true;
    }
    for (const runner of running) runner.abort('pause');
    await Promise.allSettled(running.map((runner) => runner.promise));
    // `closed` makes persist() a no-op, so write the final snapshot directly.
    await this.store.save([...this.tasks.values()]).catch((err) => {
      this.logger.warn?.(`[breezeload] Final save failed: ${err.message}`);
    });
    await this.store.close();
    this.active.clear();
  }
}
