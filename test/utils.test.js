import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  guessFilenameFromUrl,
  isLoopback,
  parseContentDisposition,
  parseContentRange,
  planSegments,
  sanitizeFilename,
  resolveUniquePath,
} from '../src/utils.js';
import { SpeedGovernor } from '../src/manager.js';

test('sanitizeFilename removes traversal, illegal characters and reserved names', () => {
  assert.equal(sanitizeFilename('../../etc/passwd'), '.._.._etc_passwd');
  assert.equal(sanitizeFilename('a<b>c:"d"|e?f*g'), 'a_b_c__d__e_f_g');
  assert.equal(sanitizeFilename('CON'), '_CON');
  assert.equal(sanitizeFilename('nul.txt'), '_nul.txt');
  assert.equal(sanitizeFilename('  trailing dots... '), 'trailing dots');
  assert.equal(sanitizeFilename(''), 'download.bin');
  assert.equal(sanitizeFilename('..'), 'download.bin');
  assert.equal(sanitizeFilename('你好 世界.zip'), '你好 世界.zip');
});

test('sanitizeFilename truncates very long names while keeping the extension', () => {
  const name = sanitizeFilename(`${'x'.repeat(500)}.tar.gz`);
  assert.ok([...name].length <= 180);
  assert.ok(name.endsWith('.gz'));
});

test('parseContentDisposition prefers RFC 5987 filename*', () => {
  assert.equal(
    parseContentDisposition("attachment; filename=\"fallback.zip\"; filename*=UTF-8''n%C3%A4me%20with%20space.zip"),
    'näme with space.zip',
  );
  assert.equal(parseContentDisposition('attachment; filename="quoted name.iso"'), 'quoted name.iso');
  assert.equal(parseContentDisposition('attachment; filename=plain.txt'), 'plain.txt');
  assert.equal(parseContentDisposition(null), null);
});

test('guessFilenameFromUrl decodes path segments and handles empty paths', () => {
  assert.equal(guessFilenameFromUrl('https://example.com/files/hello%20world.zip?x=1'), 'hello world.zip');
  assert.equal(guessFilenameFromUrl('https://example.com/'), 'example.com.html');
  assert.equal(guessFilenameFromUrl('not a url'), 'download.bin');
});

test('planSegments covers the file exactly once', () => {
  const segments = planSegments(10 * 1024 * 1024, 4);
  assert.equal(segments.length, 4);
  assert.equal(segments[0].start, 0);
  assert.equal(segments.at(-1).end, 10 * 1024 * 1024 - 1);
  let total = 0;
  for (let i = 0; i < segments.length; i += 1) {
    total += segments[i].end - segments[i].start + 1;
    if (i > 0) assert.equal(segments[i].start, segments[i - 1].end + 1);
  }
  assert.equal(total, 10 * 1024 * 1024);
  assert.equal(planSegments(500, 8).length, 1);
  assert.deepEqual(planSegments(0, 8), []);
});

test('parseContentRange validates byte ranges', () => {
  assert.deepEqual(parseContentRange('bytes 0-1023/4096'), { start: 0, end: 1023, total: 4096 });
  assert.deepEqual(parseContentRange('bytes 5-9/*'), { start: 5, end: 9, total: null });
  assert.equal(parseContentRange('not a range'), null);
});

test('isLoopback recognizes IPv4 and IPv6 loopback addresses', () => {
  for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '127.5.5.5']) {
    assert.equal(isLoopback(address), true, address);
  }
  for (const address of ['192.168.1.20', '8.8.8.8', undefined]) {
    assert.equal(isLoopback(address), false, String(address));
  }
});

test('resolveUniquePath adds a numeric suffix instead of overwriting', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'breezeload-name-'));
  try {
    await fs.writeFile(path.join(dir, 'file.zip'), 'x');
    await fs.writeFile(path.join(dir, 'file (1).zip'), 'x');
    const resolved = await resolveUniquePath(dir, 'file.zip');
    assert.equal(path.basename(resolved), 'file (2).zip');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('SpeedGovernor paces bytes and can be reconfigured', async () => {
  const governor = new SpeedGovernor(1024 * 1024);
  const start = performance.now();
  await governor.consume(100 * 1024);
  const elapsed = performance.now() - start;
  assert.ok(elapsed >= 70, `expected pacing delay, got ${elapsed}ms`);

  governor.setLimit(0);
  const unlimitedStart = performance.now();
  await governor.consume(10 * 1024 * 1024);
  assert.ok(performance.now() - unlimitedStart < 30);
});
