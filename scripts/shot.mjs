/**
 * Headless screenshot + layout probe over the Chrome DevTools Protocol.
 *
 *   node scripts/shot.mjs <url> <out.png> [width] [height] [--full]
 *
 * Uses an installed Chrome/Edge; set CHROME_PATH to override discovery.
 * Prints viewport metrics plus any element overflowing the viewport, which is
 * how UI regressions get caught without a real browser session.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

const args = process.argv.slice(2);
const evalArg = args.find((arg) => arg.startsWith('--eval='));
const positional = args.filter((arg) => !arg.startsWith('--'));
const fullPage = args.includes('--full');
const [url, outPath, widthArg, heightArg] = positional;
if (!url || !outPath) {
  console.error('usage: node scripts/shot.mjs <url> <out.png> [width] [height] [--full] [--eval=js]');
  process.exit(2);
}
const width = Number(widthArg || 1440);
const height = Number(heightArg || 1000);

async function findBrowser() {
  for (const candidate of CANDIDATES) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Try the next one.
    }
  }
  throw new Error('No Chrome/Edge found; set CHROME_PATH');
}

const browser = await findBrowser();
const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'breezeload-shot-'));
const port = 9200 + Math.floor(Math.random() * 500);

const child = spawn(
  browser,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--hide-scrollbars',
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    'about:blank',
  ],
  { stdio: 'ignore' },
);

async function waitForEndpoint() {
  const deadline = Date.now() + 20_000;
  for (;;) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (response.ok) return;
    } catch {
      // Not up yet.
    }
    if (Date.now() > deadline) throw new Error('Browser did not start');
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

await waitForEndpoint();

const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});

let nextId = 1;
const pending = new Map();
const events = [];

ws.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  } else if (message.method) {
    events.push(message);
  }
});

function send(method, params = {}, sessionId) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
}

try {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const session = (method, params) => send(method, params, sessionId);

  await session('Page.enable');
  await session('Runtime.enable');
  await session('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });

  const loaded = new Promise((resolve) => {
    const timer = setInterval(() => {
      if (events.some((event) => event.method === 'Page.loadEventFired')) {
        clearInterval(timer);
        resolve();
      }
    }, 80);
    setTimeout(() => {
      clearInterval(timer);
      resolve();
    }, 15000);
  });

  await session('Page.navigate', { url });
  await loaded;
  await new Promise((resolve) => setTimeout(resolve, 1200));

  if (evalArg) {
    const script = evalArg.slice('--eval='.length);
    const result = await session('Runtime.evaluate', {
      expression: script,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      console.error(`eval failed: ${result.exceptionDetails.text}`);
    } else if (result.result?.value !== undefined) {
      console.log(`eval: ${JSON.stringify(result.result.value)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }

  const probe = await session('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      const offenders = [...document.querySelectorAll('*')]
        .map((el) => ({ el, rect: el.getBoundingClientRect() }))
        .filter(({ rect }) => rect.right > window.innerWidth + 1 && rect.width > 0)
        .slice(0, 10)
        .map(({ el, rect }) => ({
          tag: el.tagName.toLowerCase(),
          cls: typeof el.className === 'string' ? el.className.slice(0, 48) : '',
          right: Math.round(rect.right),
        }));
      return {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
        title: document.title,
        offenders,
      };
    })()`,
  });

  const metrics = probe.result.value;
  console.log(JSON.stringify(metrics, null, 2));

  if (fullPage) {
    await session('Emulation.setDeviceMetricsOverride', {
      width,
      height: Math.min(4000, Math.max(height, metrics.scrollHeight)),
      deviceScaleFactor: 1,
      mobile: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
  }

  const shot = await session('Page.captureScreenshot', { format: 'png', captureBeyondViewport: fullPage });
  await fs.mkdir(path.dirname(path.resolve(outPath)), { recursive: true });
  await fs.writeFile(outPath, Buffer.from(shot.data, 'base64'));
  console.log(`saved ${outPath}`);
} finally {
  ws.close();
  child.kill();
  await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
  process.exit(0);
}
