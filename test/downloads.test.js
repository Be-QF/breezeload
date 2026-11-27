import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { startFixtureServer } from './helpers/fixture-server.js';
import { createManager, waitForTask, waitUntil } from './helpers/env.js';
import { DownloadManager } from '../src/manager.js';

test('segmented download writes an exact file and cleans its part', async () => {
  const fixture = await startFixtureServer({
    size: 8 * 1024 * 1024,
    fileName: 'archive.zip',
  });
  const env = await createManager({ connections: 4 });
  try {
    const task = await env.manager.add({ url: fixture.url, connections: 4 });
    const done = await waitForTask(env.manager, task.id);
    assert.equal(done.status, 'completed');
    assert.equal(done.size, fixture.payload.length);
    assert.equal(done.downloaded, fixture.payload.length);
    assert.equal(done.segmented, true);
    assert.equal(done.filename, 'archive.zip');

    const data = await fs.readFile(done.path);
    assert.equal(crypto.createHash('sha256').update(data).digest('hex'), hash(fixture.payload));

    const ranged = fixture.requests.filter((request) => request.range?.startsWith('bytes='));
    assert.ok(ranged.length >= 5, `expected a probe plus four segments, got ${ranged.length}`);
    await assert.rejects(fs.access(path.join(env.config.downloadDir, '.breezeload')));
  } finally {
    await env.cleanup();
    await fixture.close();
  }
});

test('pause freezes progress and resume continues to a valid file', async () => {
  const fixture = await startFixtureServer({
    size: 4 * 1024 * 1024,
    chunkDelayMs: 35,
    chunkSize: 32 * 1024,
    fileName: 'paused.bin',
  });
  const env = await createManager({ connections: 4, maxConcurrent: 1 });
  try {
    const task = await env.manager.add({ url: fixture.url, connections: 4 });
    await waitUntil(() => env.manager.getTask(task.id).downloaded > 200 * 1024);
    const paused = await env.manager.pause(task.id);
    assert.equal(paused.status, 'paused');
    const frozen = env.manager.getTask(task.id).downloaded;
    assert.ok(frozen > 0);
    await new Promise((resolve) => setTimeout(resolve, 350));
    assert.equal(env.manager.getTask(task.id).downloaded, frozen);

    await env.manager.resume(task.id);
    const done = await waitForTask(env.manager, task.id, { timeoutMs: 30000 });
    assert.equal(done.status, 'completed');
    const data = await fs.readFile(done.path);
    assert.equal(crypto.createHash('sha256').update(data).digest('hex'), hash(fixture.payload));
  } finally {
    await env.cleanup();
    await fixture.close();
  }
});

test('partial downloads survive a manager restart and resume', async () => {
  const fixture = await startFixtureServer({
    size: 3 * 1024 * 1024,
    chunkDelayMs: 30,
    chunkSize: 32 * 1024,
    fileName: 'restart.bin',
  });
  const first = await createManager({ connections: 3, maxConcurrent: 1 });
  let second;
  try {
    const task = await first.manager.add({ url: fixture.url, connections: 3 });
    await waitUntil(() => first.manager.getTask(task.id).downloaded > 300 * 1024);
    await first.manager.pause(task.id);
    const before = first.manager.getTask(task.id);
    const partSize = (await fs.stat(before.partPath)).size;
    assert.ok(partSize > 0);

    await first.manager.shutdown();

    second = await createManager(
      { connections: 3, maxConcurrent: 1, autoResume: false },
      first.home,
    );
    const restored = second.manager.getTask(task.id);
    assert.equal(restored.status, 'paused');
    assert.ok(restored.downloaded > 0);

    await second.manager.resume(task.id);
    const done = await waitForTask(second.manager, task.id, { timeoutMs: 30000 });
    assert.equal(done.status, 'completed');
    const data = await fs.readFile(done.path);
    assert.equal(crypto.createHash('sha256').update(data).digest('hex'), hash(fixture.payload));
  } finally {
    if (second) await second.cleanup();
    else await first.cleanup();
    await fixture.close();
  }
});

test('servers without Range support fall back to a single stream', async () => {
  const fixture = await startFixtureServer({
    size: 1024 * 1024,
    supportsRanges: false,
    fileName: 'single.bin',
  });
  const env = await createManager({ connections: 8 });
  try {
    const task = await env.manager.add({ url: fixture.url, connections: 8 });
    const done = await waitForTask(env.manager, task.id);
    assert.equal(done.status, 'completed');
    assert.equal(done.segmented, false);
    assert.equal(done.resumable, false);
    const data = await fs.readFile(done.path);
    assert.equal(crypto.createHash('sha256').update(data).digest('hex'), hash(fixture.payload));
  } finally {
    await env.cleanup();
    await fixture.close();
  }
});

test('unknown-length chunked responses are supported', async () => {
  const fixture = await startFixtureServer({
    size: 340 * 1024,
    supportsRanges: false,
    unknownSize: true,
    fileName: 'chunked.bin',
  });
  const env = await createManager({ connections: 4 });
  try {
    const task = await env.manager.add({ url: fixture.url, connections: 4 });
    const done = await waitForTask(env.manager, task.id);
    assert.equal(done.status, 'completed');
    assert.equal(done.size, fixture.payload.length);
    const data = await fs.readFile(done.path);
    assert.equal(crypto.createHash('sha256').update(data).digest('hex'), hash(fixture.payload));
  } finally {
    await env.cleanup();
    await fixture.close();
  }
});

test('HTTP errors fail the task with a useful message', async () => {
  const fixture = await startFixtureServer({ status: 404, fileName: 'gone.bin' });
  const env = await createManager();
  try {
    const task = await env.manager.add({ url: fixture.url });
    const done = await waitForTask(env.manager, task.id);
    assert.equal(done.status, 'failed');
    assert.match(done.error, /404/);
    assert.equal(done.downloaded, 0);
  } finally {
    await env.cleanup();
    await fixture.close();
  }
});

test('the queue respects maxConcurrent', async () => {
  const slow = await startFixtureServer({
    size: 3 * 1024 * 1024,
    chunkDelayMs: 30,
    chunkSize: 32 * 1024,
    fileName: 'first.bin',
  });
  const fast = await startFixtureServer({ size: 400 * 1024, fileName: 'second.bin' });
  const env = await createManager({ maxConcurrent: 1, connections: 2 });
  try {
    const first = await env.manager.add({ url: slow.url, connections: 2 });
    const second = await env.manager.add({ url: fast.url, connections: 2 });
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(env.manager.getTask(first.id).status, 'downloading');
    assert.equal(env.manager.getTask(second.id).status, 'queued');

    await waitForTask(env.manager, first.id, { timeoutMs: 30000 });
    const done = await waitForTask(env.manager, second.id);
    assert.equal(done.status, 'completed');
  } finally {
    await env.cleanup();
    await slow.close();
    await fast.close();
  }
});

test('two tasks with the same remote filename get distinct paths', async () => {
  const fixture = await startFixtureServer({ size: 600 * 1024, fileName: 'same.zip' });
  const env = await createManager({ maxConcurrent: 2, connections: 2 });
  try {
    const first = await env.manager.add({ url: fixture.url, connections: 2 });
    const second = await env.manager.add({ url: fixture.url, connections: 2 });
    const [a, b] = await Promise.all([
      waitForTask(env.manager, first.id),
      waitForTask(env.manager, second.id),
    ]);
    assert.equal(a.status, 'completed');
    assert.equal(b.status, 'completed');
    assert.notEqual(a.path, b.path);
    assert.ok(path.basename(a.path).startsWith('same'));
    assert.ok(path.basename(b.path).startsWith('same'));
    assert.equal((await fs.stat(a.path)).size, fixture.payload.length);
    assert.equal((await fs.stat(b.path)).size, fixture.payload.length);
  } finally {
    await env.cleanup();
    await fixture.close();
  }
});

test('single-connection downloads resume with a byte offset', async () => {
  const fixture = await startFixtureServer({
    size: 1.2 * 1024 * 1024,
    chunkDelayMs: 25,
    chunkSize: 32 * 1024,
    fileName: 'single-resume.bin',
  });
  const env = await createManager({ connections: 1, maxConcurrent: 1 });
  try {
    const task = await env.manager.add({ url: fixture.url, connections: 1 });
    await waitUntil(() => env.manager.getTask(task.id).downloaded > 200 * 1024);
    await env.manager.pause(task.id);
    const paused = env.manager.getTask(task.id);
    assert.equal(paused.segmented, false);
    assert.ok(paused.downloaded > 0);

    await env.manager.resume(task.id);
    const done = await waitForTask(env.manager, task.id, { timeoutMs: 30000 });
    assert.equal(done.status, 'completed');

    const ranged = fixture.requests.filter((request) => request.range?.startsWith('bytes=') && request.range !== 'bytes=0-0');
    assert.ok(ranged.length >= 1, 'expected a resumed range request');
    assert.ok(ranged.some((request) => Number(request.range.match(/bytes=(\d+)-/)[1]) > 0));

    const data = await fs.readFile(done.path);
    assert.equal(crypto.createHash('sha256').update(data).digest('hex'), hash(fixture.payload));
  } finally {
    await env.cleanup();
    await fixture.close();
  }
});

test('cancel discards partial data and allows a fresh start', async () => {
  const fixture = await startFixtureServer({
    size: 2 * 1024 * 1024,
    chunkDelayMs: 30,
    chunkSize: 32 * 1024,
    fileName: 'cancel.bin',
  });
  const env = await createManager({ connections: 3, maxConcurrent: 1 });
  try {
    const task = await env.manager.add({ url: fixture.url, connections: 3 });
    await waitUntil(() => env.manager.getTask(task.id).downloaded > 200 * 1024);
    const canceled = await env.manager.cancel(task.id);
    assert.equal(canceled.status, 'canceled');
    assert.equal(canceled.downloaded, 0);
    await assert.rejects(fs.access(task.partPath));

    await env.manager.resume(task.id);
    const done = await waitForTask(env.manager, task.id, { timeoutMs: 30000 });
    assert.equal(done.status, 'completed');
    const data = await fs.readFile(done.path);
    assert.equal(crypto.createHash('sha256').update(data).digest('hex'), hash(fixture.payload));
  } finally {
    await env.cleanup();
    await fixture.close();
  }
});

test('autoResume restarts queued work after a restart', async () => {
  const fixture = await startFixtureServer({
    size: 2 * 1024 * 1024,
    chunkDelayMs: 30,
    chunkSize: 32 * 1024,
    fileName: 'auto.bin',
  });
  const home = await fs.mkdtemp(path.join(process.env.TEMP || '/tmp', 'breezeload-auto-'));
  const config = {
    host: '127.0.0.1',
    port: 0,
    downloadDir: path.join(home, 'downloads'),
    maxConcurrent: 1,
    connections: 3,
    speedLimit: 0,
    autoResume: true,
    cors: false,
    uiEmbedToken: true,
    apiKey: 'test',
  };
  const first = new DownloadManager({ home, config, logger: silentLogger });
  await first.init();
  let second;
  try {
    const task = await first.add({ url: fixture.url, connections: 3 });
    await waitUntil(() => first.getTask(task.id).downloaded > 150 * 1024);
    await first.shutdown();

    second = new DownloadManager({ home, config, logger: silentLogger });
    await second.init();
    const done = await waitForTask(second, task.id, { timeoutMs: 30000 });
    assert.equal(done.status, 'completed');
    const data = await fs.readFile(done.path);
    assert.equal(crypto.createHash('sha256').update(data).digest('hex'), hash(fixture.payload));
  } finally {
    if (second) await second.shutdown();
    else await first.shutdown().catch(() => {});
    await fs.rm(home, { recursive: true, force: true });
    await fixture.close();
  }
});

function hash(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

const silentLogger = { info() {}, warn() {}, error() {} };
