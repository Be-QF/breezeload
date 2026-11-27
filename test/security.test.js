import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.js';
import { startFixtureServer } from './helpers/fixture-server.js';
import { normalizeHeaders, sanitizeFilename } from '../src/utils.js';

const TOKEN = 'bl_security_test';
const AUTH = { Authorization: `Bearer ${TOKEN}` };

async function withServer(run) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'breezeload-sec-'));
  const config = {
    host: '127.0.0.1',
    port: 0,
    downloadDir: path.join(home, 'downloads'),
    maxConcurrent: 1,
    connections: 2,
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
    publicDir: path.resolve('public'),
  });
  try {
    await run({ baseUrl, manager, home, config });
  } finally {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections?.();
    });
    await manager.shutdown();
    await fs.rm(home, { recursive: true, force: true });
  }
}

test('static server refuses path traversal', async () => {
  await withServer(async ({ baseUrl }) => {
    for (const attempt of [
      '/../src/server.js',
      '/..%2Fsrc%2Fserver.js',
      '/%2e%2e/%2e%2e/package.json',
      '/....//package.json',
    ]) {
      const response = await fetch(`${baseUrl}${attempt}`);
      assert.ok(
        [400, 404].includes(response.status),
        `${attempt} returned ${response.status}`,
      );
      const body = await response.text();
      assert.doesNotMatch(body, /createServer|"breezeload"/);
    }
  });
});

test('requests with a bad key never reach the API', async () => {
  await withServer(async ({ baseUrl }) => {
    const attempts = [
      {},
      { Authorization: 'Bearer ' },
      { Authorization: 'Bearer wrong' },
      { Authorization: `Basic ${Buffer.from(`user:${TOKEN}`).toString('base64')}` },
      { 'X-API-Key': 'wrong' },
    ];
    for (const headers of attempts) {
      const response = await fetch(`${baseUrl}/api/v1/tasks`, { headers });
      assert.equal(response.status, 401, JSON.stringify(headers));
      const body = await response.json();
      assert.equal(body.error.code, 'unauthorized');
    }

    const viaHeader = await fetch(`${baseUrl}/api/v1/auth/verify`, {
      headers: { 'X-API-Key': TOKEN },
    });
    assert.equal(viaHeader.status, 200);

    const viaQuery = await fetch(`${baseUrl}/api/v1/auth/verify?token=${TOKEN}`);
    assert.equal(viaQuery.status, 200);
  });
});

test('hostile header values and invalid URLs are rejected', async () => {
  await withServer(async ({ baseUrl, manager }) => {
    const post = (body) =>
      fetch(`${baseUrl}/api/v1/tasks`, {
        method: 'POST',
        headers: { ...AUTH, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

    const injection = await post({
      url: 'https://example.com/a.zip',
      headers: { 'X-Test': 'value\r\nHost: evil.example' },
    });
    assert.equal(injection.status, 400);
    assert.equal((await injection.json()).error.code, 'invalid_headers');

    const badName = await post({
      url: 'https://example.com/a.zip',
      headers: { 'Bad Name': 'x' },
    });
    assert.equal(badName.status, 400);

    const credentials = await post({ url: 'https://user:pass@example.com/a.zip' });
    assert.equal(credentials.status, 400);
    assert.equal((await credentials.json()).error.code, 'url_credentials');

    const javascript = await post({ url: 'javascript:alert(1)' });
    assert.equal(javascript.status, 400);

    const unknownKey = await fetch(`${baseUrl}/api/v1/config`, {
      method: 'PATCH',
      headers: { ...AUTH, 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: 'hijack' }),
    });
    assert.equal(unknownKey.status, 400);
    assert.equal(manager.config.apiKey, TOKEN);

    const malformed = await fetch(`${baseUrl}/api/v1/tasks`, {
      method: 'POST',
      headers: { ...AUTH, 'Content-Type': 'application/json' },
      body: '{"url":',
    });
    assert.equal(malformed.status, 400);

    const wrongMethod = await fetch(`${baseUrl}/api/v1/tasks`, {
      method: 'PUT',
      headers: AUTH,
    });
    assert.equal(wrongMethod.status, 405);
  });
});

test('oversized JSON bodies are refused', async () => {
  await withServer(async ({ baseUrl }) => {
    const huge = JSON.stringify({
      url: 'https://example.com/a.zip',
      headers: { 'X-Pad': 'a'.repeat(1024 * 1024 + 32) },
    });
    const response = await fetch(`${baseUrl}/api/v1/tasks`, {
      method: 'POST',
      headers: { ...AUTH, 'Content-Type': 'application/json' },
      body: huge,
    });
    assert.equal(response.status, 413);
    assert.equal((await response.json()).error.code, 'body_too_large');
  });
});

test('filenames from Content-Disposition cannot escape the download directory', async () => {
  const fixture = await startFixtureServer({
    size: 200 * 1024,
    fileName: '../../evil\\payload.sh',
  });
  try {
    await withServer(async ({ baseUrl, config }) => {
      const response = await fetch(`${baseUrl}/api/v1/tasks`, {
        method: 'POST',
        headers: { ...AUTH, 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: fixture.url, connections: 2 }),
      });
      assert.equal(response.status, 201);
      const { task } = await response.json();

      const deadline = Date.now() + 15000;
      let current = task;
      while (!['completed', 'failed'].includes(current.status) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 80));
        current = (
          await (
            await fetch(`${baseUrl}/api/v1/tasks/${task.id}`, { headers: AUTH })
          ).json()
        ).task;
      }
      assert.equal(current.status, 'completed');
      assert.equal(path.dirname(path.resolve(current.path)), path.resolve(config.downloadDir));
      assert.equal(path.basename(current.path), current.filename);
      assert.ok(!current.filename.includes('\\'));
      assert.ok(!current.filename.includes('/'));
      assert.ok(!current.filename.includes(':'));
      // The file must physically exist inside the download directory.
      const stat = await fs.stat(current.path);
      assert.ok(stat.isFile());
      assert.equal(stat.size, fixture.payload.length);
    });
  } finally {
    await fixture.close();
  }
});

test('normalizeHeaders keeps safe headers and drops hop-by-hop ones', () => {
  const headers = normalizeHeaders({
    Authorization: 'Bearer token',
    Referer: 'https://example.com',
    Range: 'bytes=0-1',
    Host: 'evil',
    'Content-Length': '10',
    Connection: 'close',
  });
  assert.deepEqual(headers, {
    Authorization: 'Bearer token',
    Referer: 'https://example.com',
  });
  assert.throws(() => normalizeHeaders({ 'X-Evil': 'a\nb' }), /Invalid header value/);
  assert.throws(() => normalizeHeaders('nope'), /headers must be an object/);
});

test('sanitizeFilename blocks separators and device names', () => {
  assert.equal(sanitizeFilename('..\\..\\windows\\system32\\evil.exe'), '.._.._windows_system32_evil.exe');
  assert.equal(sanitizeFilename('COM1.txt'), '_COM1.txt');
  assert.equal(sanitizeFilename('a/b/c'), 'a_b_c');
});
