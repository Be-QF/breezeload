import path from 'node:path';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';

/**
 * Format a byte count for humans.
 * @param {number} bytes
 * @param {number} decimals
 */
export function formatBytes(bytes, decimals = 1) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : decimals)} ${units[unit]}`;
}

/**
 * Format a duration in seconds for humans.
 * @param {number} seconds
 */
export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  if (seconds < 1) return '<1s';
  if (seconds < 60) return `${Math.ceil(seconds)}s`;
  if (seconds < 3600) {
    const m = Math.floor(seconds / 60);
    const s = Math.round(seconds % 60);
    return `${m}m ${s}s`;
  }
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return `${h}h ${m}m`;
}

/**
 * Make a string safe to use as a filename on Windows, macOS and Linux.
 * @param {string} input
 * @param {string} fallback
 */
export function sanitizeFilename(input, fallback = 'download.bin') {
  let name = String(input ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');

  if (!name || name === '.' || name === '..') name = fallback;

  // Windows reserves these device names, with or without an extension.
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(name)) {
    name = `_${name}`;
  }

  const max = 180;
  const chars = [...name];
  if (chars.length > max) {
    const ext = path.extname(name).slice(0, 24);
    const base = name.slice(0, Math.max(0, name.length - ext.length));
    const truncated = [...base].slice(0, max - ext.length).join('');
    name = `${truncated}${ext}`;
  }

  return name || fallback;
}

/**
 * Parse a Content-Disposition header, preferring RFC 5987 filename*.
 * @param {string | null | undefined} header
 * @returns {string | null}
 */
export function parseContentDisposition(header) {
  if (!header || typeof header !== 'string') return null;

  const starMatch = header.match(/filename\*\s*=\s*([^;]+)/i);
  if (starMatch) {
    let value = starMatch[1].trim().replace(/^"(.*)"$/s, '$1');
    const encoded = value.match(/^[^']*'[^']*'(.*)$/s);
    if (encoded) value = encoded[1];
    try {
      const decoded = decodeURIComponent(value);
      if (decoded.trim()) return decoded.trim();
    } catch {
      // Fall through to the plain filename parameter.
    }
  }

  const plainMatch = header.match(/filename\s*=\s*("(?:[^"\\]|\\.)*"|[^;]+)/i);
  if (plainMatch) {
    let value = plainMatch[1].trim();
    if (value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1).replace(/\\(.)/g, '$1');
    }
    if (value.trim()) return value.trim();
  }

  return null;
}

/**
 * Derive a reasonable filename from a URL.
 * @param {string} rawUrl
 */
export function guessFilenameFromUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    const pieces = url.pathname.split('/').filter(Boolean);
    const last = pieces.at(-1) ?? '';
    let name = '';
    try {
      name = decodeURIComponent(last);
    } catch {
      name = last;
    }
    if (name) return sanitizeFilename(name, 'download.bin');
    const host = url.hostname.replace(/[^a-z0-9.-]+/gi, '_');
    return sanitizeFilename(`${host || 'download'}.html`, 'download.bin');
  } catch {
    return 'download.bin';
  }
}

/**
 * Find a non-existing path in `dir` for `filename`, appending (1), (2), ...
 * @param {string} dir
 * @param {string} filename
 * @returns {Promise<string>}
 */
export async function resolveUniquePath(dir, filename) {
  const safe = sanitizeFilename(filename);
  const ext = path.extname(safe);
  const base = safe.slice(0, safe.length - ext.length) || 'download';
  for (let i = 0; i < 10000; i += 1) {
    const candidate = path.join(dir, i === 0 ? safe : `${base} (${i})${ext}`);
    try {
      await fs.access(candidate);
    } catch (err) {
      if (err.code === 'ENOENT') return candidate;
      throw err;
    }
  }
  throw new Error(`Could not find an available filename for ${safe}`);
}

/** @param {string} dir */
export async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true });
}

/**
 * Abortable sleep.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 */
export function sleep(ms, signal) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    function onAbort() {
      clearTimeout(timer);
      reject(abortError());
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function abortError(message = 'The operation was aborted') {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export function isAbortError(err) {
  return Boolean(err && (err.name === 'AbortError' || err.code === 'ABORT_ERR'));
}

/**
 * Parse `Content-Range: bytes 0-1023/4096`.
 * @param {string | null | undefined} header
 * @returns {{start: number, end: number, total: number | null} | null}
 */
export function parseContentRange(header) {
  if (!header) return null;
  const match = String(header).match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
  if (!match) return null;
  const total = match[3] === '*' ? null : Number(match[3]);
  return { start: Number(match[1]), end: Number(match[2]), total };
}

export function parseContentLength(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Plan byte ranges for a segmented download.
 * @param {number} size
 * @param {number} connections
 * @param {number} minSegmentSize
 */
export function planSegments(size, connections, minSegmentSize = 1024 * 1024) {
  if (!Number.isFinite(size) || size <= 0) return [];
  const requested = Math.max(1, Math.floor(Number(connections) || 1));
  const count = Math.max(
    1,
    Math.min(16, requested, Math.ceil(size / Math.max(1, minSegmentSize))),
  );
  const base = Math.floor(size / count);
  const remainder = size % count;
  /** @type {{start:number,end:number,downloaded:number}[]} */
  const segments = [];
  let start = 0;
  for (let i = 0; i < count; i += 1) {
    const length = base + (i < remainder ? 1 : 0);
    segments.push({ start, end: start + length - 1, downloaded: 0 });
    start += length;
  }
  return segments;
}

/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 */
export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * Normalize user supplied request headers and remove hop-by-hop / unsafe ones.
 * @param {Record<string, unknown> | undefined | null} headers
 * @returns {Record<string, string>}
 */
export function normalizeHeaders(headers) {
  if (headers === undefined || headers === null) return {};
  if (typeof headers !== 'object' || Array.isArray(headers)) {
    throw new Error('headers must be an object of string values');
  }
  const blocked = new Set([
    'range',
    'host',
    'content-length',
    'connection',
    'transfer-encoding',
    'keep-alive',
    'upgrade',
    'te',
    'trailer',
    'proxy-authorization',
  ]);
  /** @type {Record<string, string>} */
  const result = {};
  let count = 0;
  for (const [rawKey, rawValue] of Object.entries(headers)) {
    const key = String(rawKey).trim();
    if (!key || !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(key)) {
      throw new Error(`Invalid header name: ${rawKey}`);
    }
    if (blocked.has(key.toLowerCase())) continue;
    const value = String(rawValue);
    if (/[\r\n]/.test(value)) throw new Error(`Invalid header value for ${key}`);
    if (value.length > 8192) throw new Error(`Header ${key} is too long`);
    result[key] = value;
    count += 1;
    if (count > 50) throw new Error('Too many request headers');
  }
  return result;
}

/**
 * @param {string | undefined} address
 */
export function isLoopback(address) {
  if (!address) return false;
  const normalized = address.toLowerCase();
  return (
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '::ffff:127.0.0.1' ||
    normalized.startsWith('127.')
  );
}

/**
 * Constant-time string comparison for secrets.
 * @param {string} a
 * @param {string} b
 */
export function timingSafeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a ?? '')).digest();
  const hb = crypto.createHash('sha256').update(String(b ?? '')).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function nowIso() {
  return new Date().toISOString();
}

export function randomId(bytes = 8) {
  return crypto.randomBytes(bytes).toString('hex');
}

export function randomApiKey() {
  return `bl_${crypto.randomBytes(24).toString('base64url')}`;
}

/**
 * @param {string} value
 */
export function parseBoolean(value, fallback = false) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}
