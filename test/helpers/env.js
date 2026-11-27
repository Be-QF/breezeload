import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DownloadManager } from '../../src/manager.js';

export function makeConfig(overrides = {}) {
  return {
    host: '127.0.0.1',
    port: 0,
    downloadDir: '',
    maxConcurrent: 2,
    connections: 4,
    speedLimit: 0,
    autoResume: false,
    cors: false,
    uiEmbedToken: true,
    apiKey: 'bl_test_key',
    ...overrides,
  };
}

export async function createManager(overrides = {}, homeOverride) {
  const home = homeOverride || (await fs.mkdtemp(path.join(os.tmpdir(), 'breezeload-test-')));
  const config = makeConfig({
    downloadDir: path.join(home, 'downloads'),
    ...overrides,
  });
  const manager = new DownloadManager({
    home,
    config,
    logger: { info() {}, warn() {}, error() {} },
  });
  await manager.init();
  return {
    home,
    config,
    manager,
    async cleanup({ keepHome = false } = {}) {
      await manager.shutdown().catch(() => {});
      if (!keepHome) await fs.rm(home, { recursive: true, force: true });
    },
  };
}

export async function waitForTask(manager, id, { timeoutMs = 20000, intervalMs = 40 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const task = manager.getTask(id);
    if (task.status === 'completed' || task.status === 'failed' || task.status === 'canceled') {
      return task;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${id}: ${task.status} ${task.downloaded}/${task.size}`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

export async function waitUntil(predicate, { timeoutMs = 10000, intervalMs = 25 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

export async function sha256(buffer) {
  const { createHash } = await import('node:crypto');
  return createHash('sha256').update(buffer).digest('hex');
}
