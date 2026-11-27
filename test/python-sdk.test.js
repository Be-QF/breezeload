import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { startServer } from '../src/server.js';
import { startFixtureServer } from './helpers/fixture-server.js';

const run = promisify(execFile);

async function findPython() {
  for (const candidate of ['python', 'python3', 'py']) {
    try {
      const { stdout } = await run(candidate, ['-c', 'import sys;print(sys.version_info[0])']);
      if (stdout.trim() === '3') return candidate;
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

const python = await findPython();

const SCRIPT = String.raw`
import json, os, sys
sys.path.insert(0, os.environ["BL_SDK"])
from breezeload import BreezeloadClient, BreezeloadError

client = BreezeloadClient(os.environ["BL_URL"], os.environ["BL_KEY"])
assert client.verify()["name"] == "Breezeload"

task = client.add(os.environ["BL_FILE_URL"], filename="python-sdk.bin", connections=4)
statuses = []
done = client.wait(task["id"], timeout=60, interval=0.1, on_progress=lambda t: statuses.append(t["status"]))
assert done["status"] == "completed", done
assert done["size"] == int(os.environ["BL_SIZE"]), done["size"]
assert os.path.getsize(done["path"]) == done["size"]
assert "downloading" in statuses

listed = client.list_tasks(status="completed")
assert listed["total"] == 1, listed
assert client.stats()["completed"] == 1
assert client.config()["apiKey"] == os.environ["BL_KEY"]

removed = client.remove(task["id"], delete_file=True)
assert removed["deleted"] is True
assert not os.path.exists(done["path"])

try:
    client.add("ftp://example.com/x.zip")
    raise AssertionError("expected an error")
except BreezeloadError as exc:
    assert exc.status == 400 and exc.code == "unsupported_protocol", (exc.status, exc.code)

stream = client.events()
first = next(stream)
assert first["event"] == "snapshot", first
assert isinstance(first["data"]["tasks"], list)
stream.close()

print(json.dumps({"ok": True, "statuses": sorted(set(statuses))}))
`;

test('Python SDK: full lifecycle against a live server', { skip: python ? false : 'python3 not available' }, async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'breezeload-py-'));
  const fixture = await startFixtureServer({
    size: 900 * 1024,
    chunkDelayMs: 12,
    chunkSize: 64 * 1024,
    fileName: 'python-source.bin',
  });
  const config = {
    host: '127.0.0.1',
    port: 0,
    downloadDir: path.join(home, 'downloads'),
    maxConcurrent: 1,
    connections: 4,
    speedLimit: 0,
    autoResume: false,
    cors: false,
    uiEmbedToken: false,
    apiKey: 'bl_python_test_key',
  };
  const { server, manager, baseUrl } = await startServer({
    home,
    config,
    logger: { info() {}, warn() {}, error() {} },
    port: 0,
  });
  const scriptPath = path.join(home, 'sdk_check.py');
  await fs.writeFile(scriptPath, SCRIPT);

  try {
    const { stdout } = await run(python, [scriptPath], {
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        BL_SDK: path.resolve('sdk'),
        BL_URL: baseUrl,
        BL_KEY: config.apiKey,
        BL_FILE_URL: fixture.url,
        BL_SIZE: String(fixture.payload.length),
      },
      timeout: 60_000,
    });
    const result = JSON.parse(stdout.trim().split('\n').at(-1));
    assert.equal(result.ok, true);
    assert.deepEqual(result.statuses, ['completed', 'downloading']);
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
