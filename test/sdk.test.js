import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { startServer } from '../src/server.js';
import { startFixtureServer } from './helpers/fixture-server.js';
import { BreezeloadClient, BreezeloadError } from '../sdk/breezeload.mjs';

test('SDK: add, wait with progress, list, stats, remove', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'breezeload-sdk-'));
  const fixture = await startFixtureServer({
    size: 1.5 * 1024 * 1024,
    chunkDelayMs: 10,
    chunkSize: 64 * 1024,
    fileName: 'sdk.bin',
  });
  const config = {
    host: '127.0.0.1',
    port: 0,
    downloadDir: path.join(home, 'downloads'),
    maxConcurrent: 2,
    connections: 4,
    speedLimit: 0,
    autoResume: false,
    cors: false,
    uiEmbedToken: false,
    apiKey: 'bl_sdk_test',
  };
  const { server, manager, baseUrl } = await startServer({
    home,
    config,
    logger: { info() {}, warn() {}, error() {} },
    port: 0,
  });
  const client = new BreezeloadClient({ baseUrl, apiKey: 'bl_sdk_test' });

  try {
    await client.verify();

    const task = await client.add(fixture.url, { connections: 4, filename: 'sdk-named.bin' });
    assert.equal(task.filename, 'sdk-named.bin');

    const progress = [];
    const done = await client.waitFor(task.id, {
      intervalMs: 60,
      onProgress: (t) => progress.push(t.status),
    });
    assert.equal(done.status, 'completed');
    assert.ok(progress.length >= 2);
    assert.ok(progress.includes('downloading'));

    const file = await fs.readFile(done.path);
    assert.equal(
      crypto.createHash('sha256').update(file).digest('hex'),
      crypto.createHash('sha256').update(fixture.payload).digest('hex'),
    );

    const listed = await client.list({ status: 'completed' });
    assert.equal(listed.total, 1);

    const stats = await client.stats();
    assert.equal(stats.completed, 1);

    const removed = await client.remove(done.id, { deleteFile: true });
    assert.equal(removed.deleted, true);
    await assert.rejects(fs.access(done.path));

    const unauthorized = new BreezeloadClient({ baseUrl, apiKey: 'wrong' });
    await assert.rejects(
      () => unauthorized.list(),
      (err) => {
        assert.ok(err instanceof BreezeloadError);
        assert.equal(err.status, 401);
        assert.equal(err.code, 'unauthorized');
        return true;
      },
    );

    await assert.rejects(
      () => client.add('ftp://example.com/x.zip'),
      (err) => {
        assert.equal(err.status, 400);
        assert.equal(err.code, 'unsupported_protocol');
        return true;
      },
    );

    // download() combines add + waitFor and ignores wait options when adding.
    const combo = await client.download(fixture.url, {
      connections: 2,
      timeoutMs: 20000,
      intervalMs: 50,
    });
    assert.equal(combo.status, 'completed');
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
    await manager.shutdown();
    await fixture.close();
    await fs.rm(home, { recursive: true, force: true });
  }
});

test('SDK: events() streams a snapshot', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'breezeload-sdk-sse-'));
  const config = {
    host: '127.0.0.1',
    port: 0,
    downloadDir: path.join(home, 'downloads'),
    maxConcurrent: 1,
    connections: 2,
    speedLimit: 0,
    autoResume: false,
    cors: false,
    uiEmbedToken: false,
    apiKey: 'bl_sdk_test',
  };
  const { server, manager, baseUrl } = await startServer({
    home,
    config,
    logger: { info() {}, warn() {}, error() {} },
    port: 0,
  });
  const client = new BreezeloadClient({ baseUrl, apiKey: 'bl_sdk_test' });
  const controller = new AbortController();

  try {
    const iterator = client.events({ signal: controller.signal });
    const { value, done } = await iterator.next();
    assert.equal(done, false);
    assert.equal(value.event, 'snapshot');
    assert.ok(Array.isArray(value.data.tasks));
    assert.ok(value.data.stats);
  } finally {
    controller.abort();
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
    await manager.shutdown();
    await fs.rm(home, { recursive: true, force: true });
  }
});

test('SDK: waitFor surfaces failed downloads', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'breezeload-sdk-fail-'));
  const fixture = await startFixtureServer({ status: 500, fileName: 'bad.bin' });
  const config = {
    host: '127.0.0.1',
    port: 0,
    downloadDir: path.join(home, 'downloads'),
    maxConcurrent: 1,
    connections: 2,
    speedLimit: 0,
    autoResume: false,
    cors: false,
    uiEmbedToken: false,
    apiKey: 'bl_sdk_test',
  };
  const { server, manager, baseUrl } = await startServer({
    home,
    config,
    logger: { info() {}, warn() {}, error() {} },
    port: 0,
  });
  const client = new BreezeloadClient({ baseUrl, apiKey: 'bl_sdk_test' });

  try {
    const task = await client.add(fixture.url);
    await assert.rejects(
      () => client.waitFor(task.id, { intervalMs: 80 }),
      (err) => {
        assert.ok(err instanceof BreezeloadError);
        assert.match(err.message, /500/);
        return true;
      },
    );
    const soft = await client.waitFor(task.id, { intervalMs: 80, throwOnError: false });
    assert.equal(soft.status, 'failed');
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
    await manager.shutdown();
    await fixture.close();
    await fs.rm(home, { recursive: true, force: true });
  }
});
