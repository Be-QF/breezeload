# Breezeload

> 下载，如风。一个像 Gopeed 一样好用、但**从第一天就为代码而生**的下载工具。

Breezeload 是一个自托管的 HTTP/HTTPS 下载管理器：分段多连接下载、断点续传、任务队列、拖拽式 Web UI，以及一套完整、稳定、有 OpenAPI 文档的 **REST API + SSE 实时事件流**。你可以在浏览器里点，也可以在脚本里调。

```bash
node bin/breezeload.js serve    # 启动服务与 Web UI（零依赖，无需 npm install）
# 浏览器打开 http://127.0.0.1:8787
```

```bash
curl -X POST http://127.0.0.1:8787/api/v1/tasks \
  -H "Authorization: Bearer $BREEZELOAD_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://example.com/ubuntu.iso","connections":8}'
```

![Breezeload Web UI](docs/ui.png)

<p align="center">
  <img src="docs/ui-add.png" width="49%" alt="新建下载" />
  <img src="docs/ui-api.png" width="49%" alt="API 面板" />
</p>

<p align="center">
  <img src="docs/ui-settings.png" width="72%" alt="设置面板" />
  <img src="docs/ui-mobile.png" width="19%" alt="移动端布局" />
</p>

---

## 特性

| | |
|---|---|
| **分段下载** | 每个任务最多 16 条连接并行拉取不同字节区间，自动探测服务器是否支持 `Range` |
| **断点续传** | 字节级进度落盘；暂停、崩溃、重启后从断点继续，不重下 |
| **队列调度** | 全局并发上限、FIFO 排队、全局限速（令牌节奏控制，跨任务共享） |
| **完整控制** | 创建 / 暂停 / 继续 / 取消 / 重试 / 移除，可用 `deleteFile` 连带删除文件 |
| **REST API** | `/api/v1` 全功能覆盖，JSON 错误码稳定，附 OpenAPI 3.1 规范 |
| **实时事件** | SSE 推送 `snapshot` / `task` / `stats` / `removed` / `config`，无需轮询 |
| **两种 SDK** | 零依赖 JavaScript SDK（Node + 浏览器）与标准库 Python SDK |
| **命令行** | `breezeload add/list/watch/pause/resume/cancel/rm/stats/config` |
| **默认安全** | 默认只监听 `127.0.0.1`、全部 API 需密钥、路径穿越与文件名注入防护、CSP |
| **单文件部署** | 零第三方运行时依赖，一个 `node` 即可运行，附带 Dockerfile |

## 快速开始

### 环境要求

- Node.js **20.11+**（使用内置 `fetch`、`AbortSignal.any`、`fs.statfs`）
- 无任何 npm 依赖

### 安装运行

```bash
git clone <this-repo> breezeload
cd breezeload

node bin/breezeload.js serve            # 或 npm start
node bin/breezeload.js serve --open     # 启动并打开浏览器
```

首次启动会创建 `~/.breezeload/config.json` 并打印 API 密钥：

```
  Breezeload v1.0.0  · 下载，如风

  Web UI    http://127.0.0.1:8787
  API       http://127.0.0.1:8787/api/v1
  API key   bl_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
  Data      C:\Users\you\.breezeload
  Saving to C:\Users\you\Downloads\Breezeload
  Concurrency 3 task(s) · 6 connection(s)/task
```

本机访问 Web UI 时密钥会自动注入并登录；远程访问需要在页面里手动填入密钥。

### 常用启动参数

```bash
breezeload serve \
  --port 8787 \
  --host 127.0.0.1 \
  --download-dir /data/downloads \
  --max-concurrent 3 \
  --connections 6 \
  --speed-limit 10        # MB/s，0 为不限
```

也可以用环境变量：`BREEZELOAD_HOME`、`BREEZELOAD_HOST`、`BREEZELOAD_PORT`、`BREEZELOAD_DOWNLOAD_DIR`、`BREEZELOAD_API_KEY`、`BREEZELOAD_MAX_CONCURRENT`、`BREEZELOAD_CONNECTIONS`、`BREEZELOAD_SPEED_LIMIT`、`BREEZELOAD_AUTO_RESUME`、`BREEZELOAD_CORS`。

## Web UI

- 侧栏按状态筛选：全部 / 进行中 / 已完成 / 已暂停 / 失败
- 实时进度、速度、ETA、连接数、磁盘余量
- 拖入链接即刻开始；`N` 新建、`/` 搜索、`Esc` 关闭
- 任务卡片支持暂停 / 继续 / 取消 / 复制路径 / 更多菜单
- 设置面板可热更新保存目录、并发、连接数、限速、自动恢复
- API 面板内置 curl / JavaScript / Python 示例，一键复制密钥

## API 速览

Base URL：`http://127.0.0.1:8787/api/v1`
认证：`Authorization: Bearer <API_KEY>` 或 `X-API-Key: <API_KEY>`
完整规范：[`docs/API.md`](docs/API.md) 与运行时 `/api/v1/openapi.json`

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/tasks` | 列表，支持 `status`、`q`、`limit`、`offset`、`order` |
| `POST` | `/tasks` | 新建（单个 / 数组 / `{urls:[...]}` 批量） |
| `GET` | `/tasks/{id}` | 详情 |
| `DELETE` | `/tasks/{id}?deleteFile=1` | 移除任务（可选删除文件） |
| `POST` | `/tasks/{id}/pause` | 暂停 |
| `POST` | `/tasks/{id}/resume` | 继续 |
| `POST` | `/tasks/{id}/cancel` | 取消并清理临时数据 |
| `POST` | `/tasks/{id}/retry` | 重试，`{"fresh":true}` 从头开始 |
| `GET` | `/stats` | 聚合统计 + 磁盘余量 |
| `GET` `PATCH` | `/config` | 读取 / 热更新配置 |
| `GET` | `/events` | SSE 实时事件流 |
| `GET` | `/healthz`、`/api/v1/openapi.json` | 免认证 |

### 创建下载

```json
POST /api/v1/tasks
{
  "url": "https://example.com/ubuntu.iso",
  "filename": "ubuntu.iso",          // 可选，覆盖自动识别
  "dir": "/data/downloads",          // 可选，覆盖默认目录
  "connections": 8,                   // 1–16
  "headers": { "Referer": "https://example.com" },
  "start": true                       // false = 以暂停状态创建
}
```

### SSE 事件流

```bash
curl -N 'http://127.0.0.1:8787/api/v1/events' \
  -H "Authorization: Bearer $BREEZELOAD_API_KEY"
```

```
event: snapshot
data: {"tasks":[...],"stats":{...},"config":{...}}

event: task
data: {"id":"...","status":"downloading","progress":42.5,"speed":1834200,...}
```

`EventSource` 无法设置请求头，因此该端点额外接受 `?token=<API_KEY>`。

## SDK

### JavaScript / TypeScript

```js
import { BreezeloadClient } from 'breezeload/sdk';

const client = new BreezeloadClient({
  baseUrl: 'http://127.0.0.1:8787',
  apiKey: process.env.BREEZELOAD_API_KEY,
});

const task = await client.add('https://example.com/ubuntu.iso', { connections: 8 });

await client.waitFor(task.id, {
  onProgress: (t) => console.log(`${t.progress}% · ${t.speed} B/s`),
});

// 或者一步到位
const done = await client.download('https://example.com/file.zip');
console.log(done.path);
```

其它方法：`list / get / pause / resume / cancel / retry / remove / stats / config / updateConfig / addMany / events()`。

### Python

```python
from breezeload import BreezeloadClient

client = BreezeloadClient("http://127.0.0.1:8787", api_key="bl_...")
task = client.add("https://example.com/ubuntu.iso", connections=8)
done = client.wait(
    task["id"],
    on_progress=lambda t: print(f'{t["progress"]}% · {t["speed"]} B/s'),
)
print(done["path"])
```

安装：`pip install ./sdk`

### 其它语言

任何能发 HTTP 请求的语言都可以直接调用 REST API。只需两个头：

```
Authorization: Bearer <API_KEY>
Content-Type: application/json
```

## 命令行

```bash
breezeload serve                 # 启动服务
breezeload add <url> [url...]    # 新建下载（-H 加请求头，--paused 暂停创建）
breezeload list --status downloading
breezeload watch <id>            # 实时进度（--follow 继续等待暂停任务）
breezeload pause|resume|cancel|retry <id>
breezeload rm <id> --delete-file
breezeload stats --json
breezeload config
breezeload open
```

CLI 会自动读取 `~/.breezeload/config.json` 里的地址与密钥；也可用 `--url` / `--token` 显式指定，或以 `BREEZELOAD_URL` / `BREEZELOAD_API_KEY` 覆盖。

## Docker

```bash
docker build -t breezeload .
docker run -d --name breezeload \
  -p 8787:8787 \
  -e BREEZELOAD_API_KEY=bl_change_me \
  -v "$PWD/downloads:/downloads" \
  -v "$PWD/data:/data" \
  breezeload
```

或 `docker compose up -d`（见 `docker-compose.yml`）。先 `cp .env.example .env` 并填入强随机密钥。容器内默认监听 `0.0.0.0:8787`，通过环境变量提供密钥。

## 数据目录

```
~/.breezeload/
├── config.json     # 配置（含 API 密钥，权限 0600）
└── tasks.json      # 任务与断点状态（原子写入）
<下载目录>/
├── your-file.zip
└── .breezeload/    # 下载中的 *.part 临时文件，完成后自动清理
```

- 任务状态每 3 秒（以及每次状态变化时）落盘，进程被杀也不会丢进度。
- 同名文件不会互相覆盖，会自动追加 ` (1)`、` (2)`。
- 非 `Range` 服务器的任务无法续传，会明确标记为「不可续传」。

## 安全说明

- 默认只监听 `127.0.0.1`，除非显式 `--host 0.0.0.0`。
- 所有 `/api/v1` 端点（除免认证的健康检查与 OpenAPI）都需要密钥；密钥比较使用定长摘要比较。
- 只允许 `http(s)`，拒绝 URL 内嵌凭据；请求头经过白名单校验，禁止 `Range`/`Host`/`Content-Length` 等逐跳头与 CRLF 注入。
- 文件名清洗掉路径分隔符、Windows 保留设备名与结尾点/空格，杜绝路径穿越。
- Web UI 默认 `DENY` 框架嵌入，严格 CSP，无第三方资源。
- 密钥只注入给本机访问的页面；跨域访问（`cors` 开启时）不会泄漏密钥。

如果要把服务暴露到公网，请置于反向代理 + HTTPS 之后，并设置一个强随机 `BREEZELOAD_API_KEY`。

## 开发与测试

```bash
npm test                 # Node 内置测试运行器，覆盖引擎 / API / SDK / 安全
node --test test/downloads.test.js
node scripts/demo.js     # 启动带样例任务的本地演示（http://127.0.0.1:8791）
node scripts/shot.mjs http://127.0.0.1:8791/ shot.png 1440 1000   # 无头截图 + 布局越界检测
```

测试使用本地 HTTP 夹具服务器，不需要外网：覆盖分段完整性（SHA-256 校验）、暂停/继续、跨进程重启续传、无 Range 回退、未知长度 chunked、404 失败、并发队列、同名文件去重、CORS、认证、路径穿越、请求头注入与超大请求体。

## 许可证

MIT
