import path from 'node:path';
import fs from 'node:fs/promises';

const EPHEMERAL_KEYS = new Set(['speed', 'activeConnections', 'progress', 'eta']);

/**
 * Persistent JSON task store with atomic, serialized writes.
 */
export class TaskStore {
  /** @param {string} file */
  constructor(file) {
    this.file = file;
    /** @type {Promise<void>} */
    this.chain = Promise.resolve();
    this.closed = false;
  }

  /**
   * @returns {Promise<object[]>}
   */
  async load() {
    let raw;
    try {
      raw = await fs.readFile(this.file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }

    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
      if (parsed && Array.isArray(parsed.tasks)) return parsed.tasks;
      throw new Error('Expected a tasks array');
    } catch (err) {
      const backup = `${this.file}.corrupt-${Date.now()}`;
      await fs.rename(this.file, backup).catch(() => {});
      const message = `Task store was corrupt and has been moved to ${backup}: ${err.message}`;
      const wrapped = new Error(message);
      wrapped.code = 'CORRUPT_STORE';
      throw wrapped;
    }
  }

  /**
   * Persist a snapshot. Writes are queued so concurrent calls cannot interleave.
   * @param {object[]} tasks
   */
  save(tasks) {
    if (this.closed) return Promise.resolve();
    const serialized = serializeTasks(tasks);
    this.chain = this.chain
      .catch(() => {})
      .then(() => this.#write(serialized))
      .catch((err) => {
        // Keep the chain usable and surface the error to the caller.
        throw err;
      });
    return this.chain;
  }

  async flush() {
    await this.chain.catch(() => {});
  }

  async close() {
    await this.flush();
    this.closed = true;
  }

  /** @param {string} contents */
  async #write(contents) {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, contents, { mode: 0o600 });
    await fs.rename(tmp, this.file);
  }
}

/**
 * @param {object[]} tasks
 */
export function serializeTasks(tasks) {
  const cleaned = tasks.map((task) => {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [key, value] of Object.entries(task)) {
      if (key.startsWith('_') || EPHEMERAL_KEYS.has(key)) continue;
      out[key] = value;
    }
    return out;
  });
  return `${JSON.stringify({ version: 1, savedAt: new Date().toISOString(), tasks: cleaned }, null, 2)}\n`;
}
