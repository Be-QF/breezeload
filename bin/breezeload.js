#!/usr/bin/env node
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { BreezeloadClient, BreezeloadError } from '../sdk/breezeload.mjs';
import { loadConfig, resolveHome, VERSION } from '../src/config.js';
import { startServer } from '../src/server.js';

const BRAND = 'Breezeload';
const colorEnabled = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, text) => (colorEnabled ? `\x1b[${code}m${text}\x1b[0m` : String(text));
const bold = (text) => paint('1', text);
const dim = (text) => paint('2', text);
const cyan = (text) => paint('36', text);
const green = (text) => paint('32', text);
const yellow = (text) => paint('33', text);
const red = (text) => paint('31', text);

const BOOLEAN_FLAGS = new Set([
  'help',
  'version',
  'json',
  'deleteFile',
  'paused',
  'open',
  'noAutoResume',
  'follow',
  'fresh',
]);

const SHORT_FLAGS = {
  p: 'port',
  H: 'header',
  v: 'version',
  h: 'help',
  o: 'open',
  j: 'json',
};

/**
 * @param {string[]} argv
 */
function parseArgs(argv) {
  const flags = {};
  const positional = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const equal = arg.indexOf('=');
      let key = equal === -1 ? arg.slice(2) : arg.slice(2, equal);
      let value = equal === -1 ? undefined : arg.slice(equal + 1);
      key = key.replace(/-([a-z])/g, (_, char) => char.toUpperCase());
      if (value === undefined) {
        if (!BOOLEAN_FLAGS.has(key) && argv[i + 1] && !argv[i + 1].startsWith('-')) {
          value = argv[i + 1];
          i += 1;
        } else {
          value = true;
        }
      }
      if (key === 'header') {
        flags.headers = flags.headers || [];
        flags.headers.push(String(value));
      } else {
        flags[key] = value;
      }
      continue;
    }
    if (/^-[A-Za-z]$/.test(arg)) {
      const key = SHORT_FLAGS[arg.slice(1)];
      if (!key) {
        positional.push(arg);
        continue;
      }
      if (key === 'header') {
        const value = argv[i + 1];
        i += 1;
        flags.headers = flags.headers || [];
        flags.headers.push(String(value ?? ''));
      } else if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = true;
      } else {
        flags[key] = argv[i + 1];
        i += 1;
      }
      continue;
    }
    positional.push(arg);
  }

  return { flags, positional };
}

function printHelp() {
  const examples = [
    ['breezeload serve', '启动服务（默认 http://127.0.0.1:8787）'],
    ['breezeload serve --open', '启动并打开 Web UI'],
    ['breezeload add <url> [url...] -H "Cookie: ..."', '创建下载'],
    ['breezeload list --status downloading', '查看进行中的任务'],
    ['breezeload watch <id>', '实时查看一个任务'],
    ['breezeload pause <id> | resume <id> | cancel <id>', '控制任务'],
    ['breezeload rm <id> --delete-file', '删除任务及文件'],
    ['breezeload stats --json', '输出 JSON 统计'],
  ];
  console.log(`
${bold('Breezeload')} ${dim(`v${VERSION}`)}  —  下载，如风
${dim('A scriptable download manager with a first-class HTTP API.')}

${bold('USAGE')}
  breezeload <command> [options]

${bold('COMMANDS')}
  serve                     启动 API + Web UI
  add <url...>              新建下载
  list                      列出任务
  get <id>                  查看任务详情
  watch <id>                实时跟踪进度
  pause <id>                暂停
  resume <id>               继续
  cancel <id>               取消并清理临时数据
  retry <id>                重试
  rm <id>                   从列表移除
  stats                     查看统计
  config                    查看配置
  open                      在浏览器中打开 Web UI

${bold('COMMON OPTIONS')}
  --url <url>               API 地址（默认读取本地配置）
  --token <key>             API 密钥（也可用 BREEZELOAD_API_KEY）
  --home <dir>              数据目录（默认 ~/.breezeload）
  --json                    输出原始 JSON
  -h, --help                显示帮助
  -v, --version             显示版本

${bold('SERVE OPTIONS')}
  -p, --port <port>         监听端口（默认 8787）
  --host <host>             监听地址（默认 127.0.0.1）
  --download-dir <dir>      默认下载目录
  --max-concurrent <n>      最大同时下载数
  --connections <n>         默认每任务连接数
  --speed-limit <MB/s>      全局限速，0 为不限
  --no-auto-resume          启动时不自动恢复任务
  -o, --open                启动后打开浏览器

${bold('ADD OPTIONS')}
  --dir <dir>               保存目录
  --name <filename>         指定文件名（仅单链接）
  --connections <n>         连接数 1–16
  -H, --header "K: V"       附加请求头（可重复）
  --paused                  以暂停状态创建

${bold('EXAMPLES')}
${examples.map(([cmd, desc]) => `  ${cyan(cmd)}\n    ${dim(desc)}`).join('\n')}
`);
}

function printVersion() {
  console.log(`breezeload ${VERSION}`);
}

function humanBytes(bytes, decimals = 1) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${Math.round(value)} B`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let n = value / 1024;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i += 1;
  }
  return `${n.toFixed(n >= 100 ? 0 : decimals)} ${units[i]}`;
}

function humanSpeed(bytes) {
  return `${humanBytes(bytes)}/s`;
}

function humanEta(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return `${Math.ceil(seconds)}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.round((seconds % 3600) / 60)}m`;
}

function relative(iso) {
  if (!iso) return '';
  const diff = Math.max(0, Date.now() - new Date(iso).getTime());
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function statusLabel(status) {
  const map = {
    downloading: cyan('downloading'),
    queued: paint('34', 'queued'),
    paused: yellow('paused'),
    completed: green('completed'),
    failed: red('failed'),
    canceled: dim('canceled'),
  };
  return map[status] || status;
}

function progress(task) {
  if (task.status === 'completed') return '100%';
  if (task.progress === null || task.progress === undefined) return '—';
  return `${task.progress.toFixed(task.progress >= 10 ? 0 : 1)}%`;
}

function displayWidth(text) {
  let width = 0;
  for (const char of String(text)) {
    width += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff01-\uff60]/.test(char)
      ? 2
      : 1;
  }
  return width;
}

function pad(text, width) {
  const str = String(text);
  return str + ' '.repeat(Math.max(0, width - displayWidth(str)));
}

function truncate(text, width) {
  const str = String(text);
  if (displayWidth(str) <= width) return str;
  let out = '';
  for (const char of str) {
    if (displayWidth(out + char) > width - 1) break;
    out += char;
  }
  return `${out}…`;
}

function printTask(task) {
  console.log(`${bold(task.filename)}`);
  console.log(`  ${dim('id')}       ${task.id}`);
  console.log(`  ${dim('status')}   ${statusLabel(task.status)}  ${progress(task)}`);
  console.log(
    `  ${dim('size')}     ${humanBytes(task.downloaded)} / ${task.size ? humanBytes(task.size) : '未知'}`,
  );
  if (task.speed) console.log(`  ${dim('speed')}    ${humanSpeed(task.speed)}`);
  if (task.eta) console.log(`  ${dim('eta')}      ${humanEta(task.eta)}`);
  if (task.error) console.log(`  ${dim('error')}    ${red(task.error)}`);
  console.log(`  ${dim('path')}     ${task.path}`);
  console.log(`  ${dim('url')}      ${task.url}`);
}

function printTable(tasks) {
  if (tasks.length === 0) {
    console.log(dim('没有任务。运行 `breezeload add <url>` 开始下载。'));
    return;
  }
  const rows = tasks.map((task) => ({
    id: task.id.slice(0, 8),
    status: task.status,
    progress: progress(task),
    size: task.size ? humanBytes(task.size) : '—',
    speed: task.speed ? humanSpeed(task.speed) : '—',
    name: truncate(task.filename, 46),
  }));
  const widths = {
    id: 8,
    status: 13,
    progress: 8,
    size: 9,
    speed: 11,
  };
  console.log(
    [
      dim(pad('ID', widths.id)),
      dim(pad('STATUS', widths.status)),
      dim(pad('PROGRESS', widths.progress)),
      dim(pad('SIZE', widths.size)),
      dim(pad('SPEED', widths.speed)),
      dim('NAME'),
    ].join('  '),
  );
  for (const row of rows) {
    console.log(
      [
        dim(pad(row.id, widths.id)),
        pad(statusLabel(row.status).replace(/\x1b\[\d+m/g, ''), widths.status),
        pad(row.progress, widths.progress),
        pad(row.size, widths.size),
        pad(row.speed, widths.speed),
        row.name,
      ].join('  '),
    );
  }
  console.log(dim(`\n${tasks.length} task(s)`));
}

function serverHost(host) {
  if (host === '0.0.0.0' || host === '::' || host === '::0') return '127.0.0.1';
  return host.includes(':') ? `[${host}]` : host;
}

async function getClient(flags) {
  const home = resolveHome(flags.home);
  let config = null;
  try {
    config = await loadConfig({ home, create: false });
  } catch {
    config = null;
  }

  let baseUrl = flags.url || process.env.BREEZELOAD_URL;
  if (!baseUrl && config) {
    baseUrl = `http://${serverHost(config.host)}:${config.port}`;
  }
  if (!baseUrl) {
    throw new Error(
      '还没有配置 Breezeload。先运行 `breezeload serve`，或用 --url 指定 API 地址。',
    );
  }

  const apiKey =
    flags.token ||
    process.env.BREEZELOAD_API_KEY ||
    config?.apiKey ||
    '';
  if (!apiKey) {
    throw new Error('缺少 API 密钥：使用 --token 或设置 BREEZELOAD_API_KEY。');
  }
  return new BreezeloadClient({ baseUrl, apiKey });
}

function parseHeaders(list) {
  if (!list) return undefined;
  const headers = {};
  for (const entry of list) {
    const index = entry.indexOf(':');
    if (index <= 0) throw new Error(`请求头格式应为 "Name: Value"：${entry}`);
    headers[entry.slice(0, index).trim()] = entry.slice(index + 1).trim();
  }
  return headers;
}

function openBrowser(url) {
  const platform = process.platform;
  let command;
  let args;
  if (platform === 'win32') {
    command = 'rundll32';
    args = ['url.dll,FileProtocolHandler', url];
  } else if (platform === 'darwin') {
    command = 'open';
    args = [url];
  } else {
    command = 'xdg-open';
    args = [url];
  }
  execFile(command, args, () => {});
}

async function commandServe(flags) {
  const home = resolveHome(flags.home);
  const config = await loadConfig({
    home,
    overrides: {
      host: flags.host,
      port: flags.port,
      downloadDir: flags.downloadDir,
      maxConcurrent: flags.maxConcurrent,
      connections: flags.connections,
      speedLimit:
        flags.speedLimit !== undefined
          ? Math.round(Number(flags.speedLimit) * 1024 * 1024)
          : undefined,
      autoResume: flags.noAutoResume ? false : undefined,
    },
  });

  const { server, manager, baseUrl } = await startServer({ home, config });
  const api = `${baseUrl}/api/v1`;

  console.log(`
  ${bold(cyan('Breezeload'))} ${dim(`v${VERSION}`)}  ${dim('· 下载，如风')}

  ${dim('Web UI')}    ${cyan(baseUrl)}
  ${dim('API')}       ${cyan(api)}
  ${dim('API key')}   ${yellow(config.apiKey)}
  ${dim('Data')}      ${home}
  ${dim('Saving to')} ${config.downloadDir}
  ${dim('Concurrency')} ${config.maxConcurrent} task(s) · ${config.connections} connection(s)/task
  ${dim('Auth')}      Authorization: Bearer <api-key>  ${dim('or')}  X-API-Key

  ${dim('Press Ctrl+C to stop.')}
`);

  if (flags.open) openBrowser(baseUrl);

  let stopping = false;
  const shutdown = async (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`\n${dim(`${signal} received, finishing active writes…`)}`);
    server.close();
    setTimeout(() => server.closeAllConnections?.(), 1200).unref();
    try {
      await manager.shutdown();
      console.log(green('Saved. Bye.'));
      process.exit(0);
    } catch (err) {
      console.error(red(`Shutdown error: ${err.message}`));
      process.exit(1);
    }
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  // Keep the event loop alive even if the server closes unexpectedly.
  return new Promise(() => {});
}

async function commandAdd(flags, urls) {
  if (urls.length === 0) throw new Error('用法：breezeload add <url> [url...]');
  const client = await getClient(flags);
  const headers = parseHeaders(flags.headers);
  const options = {
    connections: flags.connections ? Number(flags.connections) : undefined,
    dir: flags.dir,
    headers,
    start: !flags.paused,
  };
  for (const key of Object.keys(options)) {
    if (options[key] === undefined) delete options[key];
  }

  if (urls.length === 1) {
    if (flags.name) options.filename = flags.name;
    const task = await client.add(urls[0], options);
    if (flags.json) {
      console.log(JSON.stringify(task, null, 2));
    } else {
      console.log(`${green('✓')} 已加入队列 ${bold(task.filename)} ${dim(`(${task.id})`)}`);
      console.log(`  ${dim('保存到')} ${task.path}`);
    }
    return;
  }

  const result = await client.addMany(urls, options);
  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`${green('✓')} 已添加 ${result.tasks.length} 个任务`);
    for (const task of result.tasks) {
      console.log(`  ${dim(task.id.slice(0, 8))}  ${task.filename}`);
    }
    for (const error of result.errors) {
      console.log(`  ${red('✗')} ${error.url}: ${error.message}`);
    }
  }
  if (result.errors.length > 0) process.exitCode = 1;
}

async function commandList(flags) {
  const client = await getClient(flags);
  const result = await client.list({
    status: flags.status,
    q: flags.q,
    limit: flags.limit ? Number(flags.limit) : undefined,
    offset: flags.offset ? Number(flags.offset) : undefined,
  });
  if (flags.json) console.log(JSON.stringify(result, null, 2));
  else printTable(result.tasks);
}

async function commandGet(flags, id) {
  if (!id) throw new Error('用法：breezeload get <id>');
  const client = await getClient(flags);
  const task = await client.get(id);
  if (flags.json) console.log(JSON.stringify(task, null, 2));
  else printTask(task);
}

async function commandAction(flags, action, id) {
  if (!id) throw new Error(`用法：breezeload ${action} <id>`);
  const client = await getClient(flags);
  let task;
  if (action === 'pause') task = await client.pause(id);
  else if (action === 'resume') task = await client.resume(id);
  else if (action === 'cancel') task = await client.cancel(id);
  else if (action === 'retry') task = await client.retry(id, { fresh: Boolean(flags.fresh) });
  if (flags.json) {
    console.log(JSON.stringify(task, null, 2));
  } else {
    console.log(`${green('✓')} ${task.filename} → ${statusLabel(task.status)}`);
  }
}

async function commandRemove(flags, id) {
  if (!id) throw new Error('用法：breezeload rm <id> [--delete-file]');
  const client = await getClient(flags);
  const result = await client.remove(id, { deleteFile: Boolean(flags.deleteFile) });
  if (flags.json) console.log(JSON.stringify(result, null, 2));
  else console.log(`${green('✓')} 已移除 ${id}${flags.deleteFile ? '（含文件）' : ''}`);
}

async function commandStats(flags) {
  const client = await getClient(flags);
  const stats = await client.stats();
  if (flags.json) {
    console.log(JSON.stringify(stats, null, 2));
    return;
  }
  console.log(bold('Breezeload stats'));
  console.log(`  ${dim('version')}       ${stats.version}`);
  console.log(`  ${dim('uptime')}        ${stats.uptimeHuman}`);
  console.log(`  ${dim('tasks')}         ${stats.total} total · ${stats.downloading} downloading · ${stats.queued} queued`);
  console.log(`  ${dim('finished')}      ${stats.completed} completed · ${stats.failed} failed`);
  console.log(`  ${dim('speed')}         ${humanSpeed(stats.totalSpeed)}`);
  console.log(`  ${dim('concurrency')}   ${stats.active}/${stats.maxConcurrent}`);
  if (stats.disk) {
    console.log(`  ${dim('disk free')}     ${humanBytes(stats.disk.free)} / ${humanBytes(stats.disk.total)}`);
  }
  console.log(`  ${dim('download dir')}  ${stats.downloadDir}`);
}

async function commandConfig(flags) {
  const client = await getClient(flags);
  const config = await client.config();
  console.log(JSON.stringify(config, null, 2));
}

async function commandWatch(flags, id) {
  if (!id) throw new Error('用法：breezeload watch <id>');
  const client = await getClient(flags);
  const isTty = process.stdout.isTTY && !flags.json;
  const follow = Boolean(flags.follow);
  let stopped = false;
  process.on('SIGINT', () => {
    stopped = true;
    if (isTty) process.stdout.write('\n');
    process.exit(0);
  });

  let lastSignature = null;

  for (;;) {
    if (stopped) return;
    const task = await client.get(id);
    const signature = `${task.status}:${task.downloaded}:${task.size}`;

    if (flags.json) {
      if (signature !== lastSignature) console.log(JSON.stringify(task));
    } else if (isTty) {
      const barWidth = 26;
      const ratio = task.size > 0 ? Math.min(1, task.downloaded / task.size) : 0;
      const filled = Math.round(ratio * barWidth);
      const bar = `${'█'.repeat(filled)}${'░'.repeat(barWidth - filled)}`;
      const tail =
        task.status === 'downloading'
          ? `${humanBytes(task.downloaded)}/${task.size ? humanBytes(task.size) : '?'} ${humanSpeed(task.speed)} ${humanEta(task.eta)}`
          : statusLabel(task.status);
      process.stdout.write(`\r${cyan(bar)} ${pad(progress(task), 7)} ${tail}${' '.repeat(10)}`);
    } else if (signature !== lastSignature) {
      console.log(
        `${pad(progress(task), 7)} ${humanBytes(task.downloaded)}/${task.size ? humanBytes(task.size) : '?'} ${statusLabel(task.status)}`,
      );
    }
    lastSignature = signature;

    if (task.status === 'completed') {
      if (isTty) process.stdout.write('\n');
      console.log(
        `${green('✓')} 完成：${task.path} ${dim(`(${humanBytes(task.size)}, ${relative(task.completedAt)})`)}`,
      );
      return task;
    }
    if (task.status === 'failed' || task.status === 'canceled') {
      if (isTty) process.stdout.write('\n');
      console.log(`${red('✗')} ${task.status}：${task.error || task.message || ''}`);
      process.exitCode = 1;
      return task;
    }
    if (task.status === 'paused' || task.status === 'queued') {
      if (!follow) {
        if (isTty) process.stdout.write('\n');
        console.log(
          `${yellow('⏸')} ${task.status === 'paused' ? '已暂停' : '排队中'}：${task.filename}`,
        );
        console.log(dim(`  继续用 \`breezeload resume ${task.id}\`，或加 --follow 持续等待。`));
        return task;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

async function commandOpen(flags) {
  const home = resolveHome(flags.home);
  let config = null;
  try {
    config = await loadConfig({ home, create: false });
  } catch {}
  const baseUrl =
    flags.url ||
    (config ? `http://${serverHost(config.host)}:${config.port}` : 'http://127.0.0.1:8787');
  console.log(`打开 ${cyan(baseUrl)}`);
  openBrowser(baseUrl);
}

async function main() {
  const { flags, positional } = parseArgs(process.argv.slice(2));

  if (flags.version) {
    printVersion();
    return;
  }
  if (flags.help || positional.length === 0) {
    printHelp();
    return;
  }

  const command = positional.shift();
  const [first, second] = positional;

  switch (command) {
    case 'serve':
    case 'server':
      await commandServe(flags);
      break;
    case 'add':
    case 'download':
      await commandAdd(flags, positional);
      break;
    case 'list':
    case 'ls':
      await commandList(flags);
      break;
    case 'get':
    case 'show':
      await commandGet(flags, first);
      break;
    case 'watch':
      await commandWatch(flags, first);
      break;
    case 'pause':
    case 'resume':
    case 'cancel':
    case 'retry':
      await commandAction(flags, command, first);
      break;
    case 'rm':
    case 'remove':
      await commandRemove(flags, first);
      break;
    case 'stats':
      await commandStats(flags);
      break;
    case 'config':
      await commandConfig(flags);
      break;
    case 'open':
      await commandOpen(flags);
      break;
    case 'help':
      printHelp();
      break;
    default:
      console.error(`${red('未知命令')} ${command}`);
      printHelp();
      process.exitCode = 2;
  }
}

main().catch(async (err) => {
  if (err instanceof BreezeloadError) {
    console.error(`${red('错误')} ${err.message}${err.code ? ` ${dim(`(${err.code})`)}` : ''}`);
    if (err.details?.errors) {
      for (const detail of err.details.errors) {
        console.error(`  ${detail.url || ''} ${detail.message || ''}`);
      }
    }
  } else if (err?.code === 'EADDRINUSE') {
    console.error(`${red('端口已被占用')} 换一个端口：breezeload serve --port 8788`);
  } else {
    console.error(`${red('错误')} ${err?.message || err}`);
    if (process.env.DEBUG) console.error(err);
  }
  process.exitCode = 1;
});
