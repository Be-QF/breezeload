import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { startServer } from '../src/server.js';
import { startFixtureServer } from './helpers/fixture-server.js';
import { waitForTask } from './helpers/env.js';

const TOKEN = 'bl_api_test_key';

test('Breezeload HTTP API: auth, tasks, config, SSE and static UI', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'breezeload-api-'));
  const fixture = await startFixtureServer({ size: 2 * 1024 * 1024, fileName: 'api.bin' });
  const slow = await startFixtureServer({
    size: 3 * 1024 * 1024,
    chunkDelayMs: 35,
    chunkSize: 32 * 1024,
    fileName: 'api-slow.bin',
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
    uiEmbedToken: true,
    apiKey: TOKEN,
  };
  const { server, manager, baseUrl } = await startServer({
    home,
    config,
    logger: { info() {}, warn() {}, error() {} },
    port: 0,
  });

  const api = `${baseUrl}/api/v1`;
  const authHeaders = {
    Authorization: `Bearer ${TOKEN}`,
    'Content-Type': 'application/json',
  };

  async function call(pathname, options = {}) {
    const response = await fetch(`${api}${pathname}`, {
      ...options,
      headers: { ...authHeaders, ...(options.headers || {}) },
    });
    const text = await response.text();
    const data = text ? JSON.parse(text) : null;
    return { response, data };
  }

  async function waitForApi(id, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const { data } = await call(`/tasks/${id}`);
      const task = data.task;
      if (['completed', 'failed', 'canceled'].includes(task.status)) return task;
      if (Date.now() > deadline) throw new Error(`timeout ${task.status}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  try {
    // Auth is required for API routes, but not health/OpenAPI/static UI.
    let response = await fetch(`${api}/tasks`);
    assert.equal(response.status, 401);
    response = await fetch(`${api}/tasks`, { headers: { Authorization: 'Bearer nope' } });
    assert.equal(response.status, 401);
    response = await fetch(`${baseUrl}/healthz`);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).ok, true);
    response = await fetch(`${api}/openapi.json`);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).openapi, '3.1.0');

    response = await fetch(`${baseUrl}/`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /name="breezeload-token" content="bl_api_test_key"/);
    assert.match(html, /Breezeload/);

    const verified = await call('/auth/verify');
    assert.equal(verified.response.status, 200);

    // Create + complete a segmented task.
    const created = await call('/tasks', {
      method: 'POST',
      body: JSON.stringify({ url: fixture.url, connections: 4, filename: 'named-api.bin' }),
    });
    assert.equal(created.response.status, 201);
    assert.equal(created.data.task.filename, 'named-api.bin');
    const done = await waitForApi(created.data.task.id);
    assert.equal(done.status, 'completed');
    assert.equal(done.size, fixture.payload.length);
    const bytes = await fs.readFile(done.path);
    assert.equal(
      crypto.createHash('sha256').update(bytes).digest('hex'),
      crypto.createHash('sha256').update(fixture.payload).digest('hex'),
    );

    const listed = await call('/tasks?status=completed&q=named');
    assert.equal(listed.response.status, 200);
    assert.equal(listed.data.total, 1);
    assert.equal(listed.data.tasks[0].id, done.id);

    // Invalid inputs are rejected with structured errors.
    const invalid = await call('/tasks', {
      method: 'POST',
      body: JSON.stringify({ url: 'ftp://example.com/file.zip' }),
    });
    assert.equal(invalid.response.status, 400);
    assert.equal(invalid.data.error.code, 'unsupported_protocol');

    const missing = await call('/tasks/does-not-exist');
    assert.equal(missing.response.status, 404);

    // Batch request: partial success.
    const batch = await call('/tasks', {
      method: 'POST',
      body: JSON.stringify({ urls: [fixture.url, 'not-a-url'], connections: 2 }),
    });
    assert.equal(batch.response.status, 201);
    assert.equal(batch.data.tasks.length, 1);
    assert.equal(batch.data.errors.length, 1);
    await waitForApi(batch.data.tasks[0].id);

    // Pause / resume a slow task.
    const slowCreated = await call('/tasks', {
      method: 'POST',
      body: JSON.stringify({ url: slow.url, connections: 4 }),
    });
    const slowId = slowCreated.data.task.id;
    const deadline = Date.now() + 10000;
    while (manager.getTask(slowId).downloaded === 0) {
      if (Date.now() > deadline) throw new Error('slow task did not start');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const paused = await call(`/tasks/${slowId}/pause`, { method: 'POST' });
    assert.equal(paused.response.status, 200);
    assert.equal(paused.data.task.status, 'paused');
    const frozen = manager.getTask(slowId).downloaded;
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(manager.getTask(slowId).downloaded, frozen);
    const resumed = await call(`/tasks/${slowId}/resume`, { method: 'POST' });
    assert.equal(resumed.response.status, 200);
    const slowDone = await waitForApi(slowId, 30000);
    assert.equal(slowDone.status, 'completed');

    // Config patch is validated and persisted.
    const patched = await call('/config', {
      method: 'PATCH',
      body: JSON.stringify({ speedLimit: 1048576, maxConcurrent: 3 }),
    });
    assert.equal(patched.response.status, 200);
    assert.equal(patched.data.speedLimit, 1048576);
    const configFile = JSON.parse(
      await fs.readFile(path.join(home, 'config.json'), 'utf8'),
    );
    assert.equal(configFile.speedLimit, 1048576);

    const badConfig = await call('/config', {
      method: 'PATCH',
      body: JSON.stringify({ nope: true }),
    });
    assert.equal(badConfig.response.status, 400);

    const stats = await call('/stats');
    assert.equal(stats.response.status, 200);
    assert.ok(stats.data.completed >= 2);
    assert.ok(stats.data.disk);

    // SSE snapshot.
    const controller = new AbortController();
    const sseResponse = await fetch(`${api}/events`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
      signal: controller.signal,
    });
    assert.equal(sseResponse.status, 200);
    const reader = sseResponse.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let snapshot = null;
    const sseDeadline = Date.now() + 5000;
    while (!snapshot && Date.now() < sseDeadline) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const eventLine = block.split('\n').find((line) => line.startsWith('event:'));
        const dataLines = block
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim());
        if (eventLine?.includes('snapshot') && dataLines.length > 0) {
          snapshot = JSON.parse(dataLines.join('\n'));
        }
      }
    }
    controller.abort();
    await reader.cancel().catch(() => {});
    assert.ok(snapshot, 'expected an SSE snapshot');
    assert.ok(snapshot.tasks.length >= 2);
    assert.ok(snapshot.stats);

    // Delete with the file.
    const remove = await call(`/tasks/${done.id}?deleteFile=1`, { method: 'DELETE' });
    assert.equal(remove.response.status, 200);
    await assert.rejects(fs.access(done.path));
    const after = await call('/tasks?q=named');
    assert.equal(after.data.total, 0);
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
    await manager.shutdown();
    await fixture.close();
    await slow.close();
    await fs.rm(home, { recursive: true, force: true });
  }
});

test('CORS can be enabled through config', async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'breezeload-cors-'));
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
    apiKey: TOKEN,
  };
  const { server, manager, baseUrl } = await startServer({
    home,
    config,
    logger: { info() {}, warn() {}, error() {} },
    port: 0,
  });
  try {
    let response = await fetch(`${baseUrl}/api/v1/auth/verify`, {
      headers: { Authorization: `Bearer ${TOKEN}`, Origin: 'https://example.com' },
    });
    assert.equal(response.headers.get('access-control-allow-origin'), null);

    response = await fetch(`${baseUrl}/api/v1/config`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ cors: '*' }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).cors, '*');

    response = await fetch(`${baseUrl}/api/v1/auth/verify`, {
      headers: { Authorization: `Bearer ${TOKEN}`, Origin: 'https://example.com' },
    });
    assert.equal(response.headers.get('access-control-allow-origin'), '*');

    response = await fetch(`${baseUrl}/`, { headers: { Origin: 'https://example.com' } });
    const html = await response.text();
    assert.doesNotMatch(html, /name="breezeload-token" content="bl_api_test_key"/);
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
    await manager.shutdown();
    await fs.rm(home, { recursive: true, force: true });
  }
});
