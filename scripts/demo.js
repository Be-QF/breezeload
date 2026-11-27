/**
 * Local demo server with synthetic tasks, for UI work and screenshots.
 *
 *   node scripts/demo.js                 # http://127.0.0.1:8791
 *   DEMO_PORT=9000 node scripts/demo.js
 *   DEMO_DOWNLOAD_DIR=/tmp/dl node scripts/demo.js
 *
 * Everything runs on loopback with generated data; nothing touches the network.
 * The API key here is a local placeholder — never reuse it on a real instance.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { startServer } from '../src/server.js';
import { startFixtureServer } from '../test/helpers/fixture-server.js';

const port = Number(process.env.DEMO_PORT || 8791);
const home = path.resolve('.demo-home');
const apiKey = process.env.DEMO_API_KEY || 'bl_demo_placeholder_key_0000';
const downloadDir = process.env.DEMO_DOWNLOAD_DIR
  ? path.resolve(process.env.DEMO_DOWNLOAD_DIR)
  : path.join(home, 'downloads');

await fs.rm(home, { recursive: true, force: true });
await fs.mkdir(home, { recursive: true });

const config = {
  host: '127.0.0.1',
  port,
  downloadDir,
  maxConcurrent: 1,
  connections: 8,
  speedLimit: 0,
  autoResume: false,
  cors: false,
  uiEmbedToken: true,
  apiKey,
};

const fixtures = {
  done: await startFixtureServer({ size: 750 * 1024, fileName: 'Breezeload-1.0.0.zip' }),
  part: await startFixtureServer({
    size: 42 * 1024 * 1024,
    chunkDelayMs: 6,
    chunkSize: 32 * 1024,
    fileName: 'openai-model-weights.safetensors',
  }),
  queued: await startFixtureServer({
    size: 36 * 1024 * 1024,
    chunkDelayMs: 6,
    chunkSize: 32 * 1024,
    fileName: 'dataset-2026-11.tar.zst',
  }),
  live: await startFixtureServer({
    size: 60 * 1024 * 1024,
    chunkDelayMs: 320,
    chunkSize: 32 * 1024,
    fileName: 'ubuntu-24.04.1-live-server-amd64.iso',
  }),
  broken: await startFixtureServer({ status: 404 }),
};

const { server, manager, baseUrl } = await startServer({
  home,
  config,
  logger: { info() {}, warn: console.warn, error: console.error },
  port,
});

async function settle(id) {
  for (let i = 0; i < 100; i += 1) {
    if (manager.getTask(id).status !== 'downloading') return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const completed = await manager.add({ url: fixtures.done.url, connections: 4 });
await settle(completed.id);

const partial = await manager.add({ url: fixtures.part.url, connections: 8 });
await new Promise((resolve) => setTimeout(resolve, 700));
await manager.pause(partial.id);

const queued = await manager.add({
  url: fixtures.queued.url,
  connections: 8,
  start: false,
  filename: 'Blender-4.3.0-windows-x64.msi',
});

const failed = await manager.add({
  url: fixtures.broken.url,
  connections: 2,
  filename: 'missing-asset.iso',
});
await settle(failed.id);

const live = await manager.add({ url: fixtures.live.url, connections: 8 });

console.log(`
  Breezeload demo

  Web UI   ${baseUrl}
  API key  ${apiKey}

  Tasks: completed, downloading, paused, paused, failed
  Press Ctrl+C to stop.
`);

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  server.close();
  server.closeAllConnections?.();
  await manager.shutdown();
  await Promise.all(Object.values(fixtures).map((fixture) => fixture.close()));
  await fs.rm(home, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

setInterval(() => {
  void live;
  void queued;
}, 1000);
