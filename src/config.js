import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { randomApiKey } from './utils.js';

export const VERSION = '1.0.0';
export const DEFAULT_PORT = 8787;

/**
 * Resolve the Breezeload data directory.
 * @param {string} [override]
 */
export function resolveHome(override) {
  return path.resolve(
    override || process.env.BREEZELOAD_HOME || path.join(os.homedir(), '.breezeload'),
  );
}

/**
 * @param {string} home
 */
export function defaultConfig(home) {
  return {
    host: '127.0.0.1',
    port: DEFAULT_PORT,
    downloadDir: defaultDownloadDir(),
    maxConcurrent: 3,
    connections: 6,
    speedLimit: 0,
    autoResume: true,
    cors: false,
    uiEmbedToken: true,
    apiKey: randomApiKey(),
    createdAt: new Date().toISOString(),
  };
}

export function defaultDownloadDir() {
  return path.resolve(path.join(os.homedir(), 'Downloads', 'Breezeload'));
}

/**
 * Load config from <home>/config.json, creating it on first run when `create` is true.
 * Environment variables override the stored values (runtime only).
 *
 * @param {{home?: string, create?: boolean, overrides?: Record<string, unknown>}} [options]
 */
export async function loadConfig(options = {}) {
  const home = resolveHome(options.home);
  const create = options.create !== false;
  const file = path.join(home, 'config.json');
  const defaults = defaultConfig(home);

  /** @type {Record<string, any>} */
  let stored = {};
  let existed = false;
  try {
    const raw = await fs.readFile(file, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('config.json must contain a JSON object');
    }
    stored = parsed;
    existed = true;
  } catch (err) {
    if (err.code !== 'ENOENT') throw new Error(`Could not read ${file}: ${err.message}`);
    if (!create) {
      throw new Error(
        `Breezeload is not configured yet (${file} missing). Run "breezeload serve" once first.`,
      );
    }
  }

  let config = normalizeConfig({ ...defaults, ...stored });
  let changed = !existed;

  if (!stored.apiKey) {
    config.apiKey = defaults.apiKey;
    changed = true;
  }

  applyEnv(config);
  config = normalizeConfig(config);
  applyCliOverrides(config, options.overrides);

  if (create && changed) {
    await fs.mkdir(home, { recursive: true });
    await saveConfig(home, config);
  }

  return config;
}

/**
 * @param {Record<string, any>} config
 */
export function normalizeConfig(config) {
  const port = Number(config.port);
  const maxConcurrent = Number(config.maxConcurrent);
  const connections = Number(config.connections);
  const speedLimit = Number(config.speedLimit);
  const result = {
    host: String(config.host || '127.0.0.1'),
    port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : DEFAULT_PORT,
    downloadDir: path.resolve(String(config.downloadDir || defaultDownloadDir())),
    maxConcurrent: clampInt(maxConcurrent, 1, 10, 3),
    connections: clampInt(connections, 1, 16, 6),
    speedLimit: Number.isFinite(speedLimit) && speedLimit > 0 ? Math.floor(speedLimit) : 0,
    autoResume: config.autoResume !== false,
    cors: typeof config.cors === 'string' ? config.cors : Boolean(config.cors),
    uiEmbedToken: config.uiEmbedToken !== false,
    apiKey: typeof config.apiKey === 'string' && config.apiKey ? config.apiKey : randomApiKey(),
    createdAt: config.createdAt || new Date().toISOString(),
  };
  return result;
}

/**
 * @param {string} home
 * @param {Record<string, any>} config
 */
export async function saveConfig(home, config) {
  await fs.mkdir(home, { recursive: true });
  const file = path.join(home, 'config.json');
  const tmp = `${file}.${process.pid}.tmp`;
  const serialized = `${JSON.stringify(normalizeConfig(config), null, 2)}\n`;
  await fs.writeFile(tmp, serialized, { mode: 0o600 });
  await fs.rename(tmp, file);
  try {
    await fs.chmod(file, 0o600);
  } catch {
    // Windows does not support POSIX modes; ignore.
  }
}

/**
 * @param {Record<string, any>} config
 */
function applyEnv(config) {
  if (process.env.BREEZELOAD_HOST) config.host = process.env.BREEZELOAD_HOST;
  if (process.env.BREEZELOAD_PORT) config.port = Number(process.env.BREEZELOAD_PORT);
  if (process.env.BREEZELOAD_DOWNLOAD_DIR) {
    config.downloadDir = path.resolve(process.env.BREEZELOAD_DOWNLOAD_DIR);
  }
  if (process.env.BREEZELOAD_API_KEY) config.apiKey = process.env.BREEZELOAD_API_KEY;
  if (process.env.BREEZELOAD_MAX_CONCURRENT) {
    config.maxConcurrent = Number(process.env.BREEZELOAD_MAX_CONCURRENT);
  }
  if (process.env.BREEZELOAD_CONNECTIONS) config.connections = Number(process.env.BREEZELOAD_CONNECTIONS);
  if (process.env.BREEZELOAD_SPEED_LIMIT) config.speedLimit = Number(process.env.BREEZELOAD_SPEED_LIMIT);
  if (process.env.BREEZELOAD_AUTO_RESUME !== undefined) {
    config.autoResume = !['0', 'false', 'no', 'off'].includes(
      process.env.BREEZELOAD_AUTO_RESUME.toLowerCase(),
    );
  }
  if (process.env.BREEZELOAD_CORS !== undefined) {
    config.cors = process.env.BREEZELOAD_CORS === '1' ? '*' : process.env.BREEZELOAD_CORS;
  }
}

/**
 * @param {Record<string, any>} config
 * @param {Record<string, unknown>} overrides
 */
function applyCliOverrides(config, overrides) {
  if (!overrides) return;
  if (overrides.host) config.host = String(overrides.host);
  if (overrides.port !== undefined) config.port = Number(overrides.port);
  if (overrides.downloadDir) config.downloadDir = path.resolve(String(overrides.downloadDir));
  if (overrides.maxConcurrent !== undefined) config.maxConcurrent = Number(overrides.maxConcurrent);
  if (overrides.connections !== undefined) config.connections = Number(overrides.connections);
  if (overrides.speedLimit !== undefined) config.speedLimit = Number(overrides.speedLimit);
  if (overrides.autoResume !== undefined) config.autoResume = Boolean(overrides.autoResume);
  if (overrides.apiKey) config.apiKey = String(overrides.apiKey);
}

function clampInt(value, min, max, fallback) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * The public representation of config (safe to return to an authenticated client).
 * @param {Record<string, any>} config
 */
export function publicConfig(config) {
  return {
    host: config.host,
    port: config.port,
    downloadDir: config.downloadDir,
    maxConcurrent: config.maxConcurrent,
    connections: config.connections,
    speedLimit: config.speedLimit,
    autoResume: config.autoResume,
    cors: config.cors,
    apiKey: config.apiKey,
    version: VERSION,
  };
}

/**
 * Keys that may be changed through the API.
 */
export const EDITABLE_CONFIG_KEYS = new Set([
  'downloadDir',
  'maxConcurrent',
  'connections',
  'speedLimit',
  'autoResume',
  'cors',
]);
