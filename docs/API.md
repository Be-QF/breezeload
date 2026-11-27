# Breezeload API 参考

- Base URL：`http://127.0.0.1:8787/api/v1`
- 机器可读规范：`GET /api/v1/openapi.json`（OpenAPI 3.1）
- 内容类型：请求与响应均为 `application/json; charset=utf-8`
- 除 `GET /healthz` 与 `GET /api/v1/openapi.json` 外，所有端点都需要认证

## 认证

三种等价写法：

```http
Authorization: Bearer bl_xxxxxxxxxxxxxxxxxxxx
```

```http
X-API-Key: bl_xxxxxxxxxxxxxxxxxxxx
```

```http
GET /api/v1/events?token=bl_xxxxxxxxxxxxxxxxxxxx   # 仅 SSE（EventSource 无法设置头部）
```

密钥保存在 `~/.breezeload/config.json`，首次启动时自动生成，也可用 `BREEZELOAD_API_KEY` 覆盖。校验失败返回 `401`：

```json
{
  "error": { "code": "unauthorized", "message": "A valid API key is required" },
  "requestId": "a1b2c3d4"
}
```

## 错误格式

所有错误响应结构一致：

```json
{
  "error": {
    "code": "unsupported_protocol",
    "message": "Only http:// and https:// URLs are supported",
    "details": { "errors": [] }
  },
  "requestId": "a1b2c3d4"
}
```

| HTTP | 常见 `code` | 含义 |
|---|---|---|
| 400 | `invalid_body`、`invalid_url`、`unsupported_protocol`、`invalid_headers`、`invalid_directory`、`url_required`、`unknown_config_key` | 请求参数不合法 |
| 401 | `unauthorized` | 缺少或错误的 API 密钥 |
| 404 | `not_found`、`task_not_found` | 路由或任务不存在 |
| 405 | `method_not_allowed` | 方法不被该路由支持 |
| 409 | `invalid_state` | 非法状态转移（如继续一个已完成任务） |
| 413 | `body_too_large` | JSON 请求体超过 1 MiB |
| 500 | `internal_error` | 服务端异常 |

响应头 `X-Request-Id` 可用于排查日志。

## Task 对象

```json
{
  "id": "f92bd52ca2916611",
  "url": "https://example.com/ubuntu.iso",
  "finalUrl": "https://cdn.example.com/ubuntu.iso",
  "host": "cdn.example.com",
  "filename": "ubuntu.iso",
  "dir": "C:\\Users\\you\\Downloads\\Breezeload",
  "path": "C:\\Users\\you\\Downloads\\Breezeload\\ubuntu.iso",
  "status": "downloading",
  "size": 62914560,
  "downloaded": 28835840,
  "progress": 45.83,
  "speed": 2451114,
  "eta": 14,
  "connections": 8,
  "activeConnections": 8,
  "resumable": true,
  "segmented": true,
  "createdAt": "2026-11-27T14:49:34.857Z",
  "startedAt": "2026-11-27T14:49:34.858Z",
  "completedAt": null,
  "error": null,
  "errorCode": null,
  "message": null
}
```

| 字段 | 说明 |
|---|---|
| `status` | `queued` / `downloading` / `paused` / `completed` / `failed` / `canceled` |
| `size` | 总字节数；服务器未提供时为 `0` |
| `progress` | `0–100`；`size` 未知时为 `null` |
| `speed` | 字节/秒（指数平滑后的瞬时速度） |
| `eta` | 预计剩余秒数；不可估算时为 `null` |
| `resumable` | 服务器是否支持 `Range` |
| `segmented` | 本次任务是否使用多连接分段 |
| `error` | 失败原因（人类可读） |
| `errorCode` | 失败代码，如 `http_404`、`network_error`、`short_read` |

---

## 任务

### `GET /tasks`

查询参数：

| 名称 | 类型 | 说明 |
|---|---|---|
| `status` | string | 逗号分隔，如 `downloading,queued` |
| `q` | string | 匹配文件名、URL 或 id |
| `limit` | integer | `0–500`，默认返回全部 |
| `offset` | integer | 分页偏移，默认 `0` |
| `order` | string | `newest`（默认）或 `oldest` |

```json
{ "tasks": [ /* Task */ ], "total": 6 }
```

### `POST /tasks`

三种请求体形式：

**1. 单个任务**

```json
{
  "url": "https://example.com/ubuntu.iso",
  "filename": "ubuntu.iso",
  "dir": "/data/downloads",
  "connections": 8,
  "headers": { "Referer": "https://example.com" },
  "start": true
}
```

**2. 任务数组**

```json
[
  { "url": "https://example.com/a.zip" },
  { "url": "https://example.com/b.zip", "connections": 4 }
]
```

**3. 批量 + 公共选项**

```json
{
  "urls": ["https://example.com/a.zip", "https://example.com/b.zip"],
  "connections": 4,
  "dir": "/data/downloads",
  "headers": { "Cookie": "session=..." },
  "start": true
}
```

说明：

- `url` 必填，必须是 `http://` 或 `https://`；不接受内嵌凭据的 URL。
- `filename` 仅在单任务时有效；批量时自动从 `Content-Disposition` 或 URL 推导。
- `headers` 中会被忽略的头：`Range`、`Host`、`Content-Length`、`Connection`、`Transfer-Encoding`、`Keep-Alive`、`Upgrade`、`TE`、`Trailer`、`Proxy-Authorization`。
- `start: false` 表示以暂停状态创建。

响应 `201`：

```json
{ "task": { /* Task */ } }
```

批量响应 `201`（部分成功仍返回 201，失败项在 `errors` 中；全部失败返回 400）：

```json
{
  "tasks": [ /* Task */ ],
  "errors": [
    { "url": "ftp://x/y", "code": "unsupported_protocol", "message": "Only http:// and https:// URLs are supported" }
  ]
}
```

响应头包含 `Location: /api/v1/tasks/{id}`。

### `GET /tasks/{id}`

```json
{ "task": { /* Task */ } }
```

### `DELETE /tasks/{id}`

| 查询参数 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `deleteFile` | boolean | `false` | 同时删除磁盘上的文件 |

```json
{ "id": "f92bd52ca2916611", "deleted": true, "fileDeleted": true }
```

进行中的任务会先安全停止（等待正在写入的块落盘），再清理 `.part` 临时文件。

### `POST /tasks/{id}/pause`

暂停并把当前字节进度与分段状态落盘。响应 `{ "task": {...} }`。
对 `completed` / `failed` / `canceled` 任务返回 `409 invalid_state`。

### `POST /tasks/{id}/resume`

把暂停 / 失败 / 取消的任务重新入队，从断点继续（`canceled` 任务从头开始）。

### `POST /tasks/{id}/cancel`

停止任务、清空进度、删除临时文件。任务保留在列表中，状态为 `canceled`。

### `POST /tasks/{id}/retry`

```json
{ "fresh": true }
```

`fresh: true` 会丢弃全部已下载数据并从头开始；省略则尽量续传。

---

## 系统

### `GET /healthz`（免认证）

```json
{ "ok": true, "name": "Breezeload", "version": "1.0.0", "uptime": 128 }
```

### `GET /api/v1/auth/verify`

校验密钥，用于前端登录。返回 `{ "ok": true, "name": "Breezeload", "version": "1.0.0" }`。

### `GET /api/v1/info`

```json
{
  "name": "Breezeload",
  "version": "1.0.0",
  "apiVersion": "v1",
  "auth": "api-key",
  "uptime": 128,
  "node": "v22.11.0",
  "config": { /* Config */ }
}
```

### `GET /stats`

```json
{
  "total": 6,
  "queued": 0,
  "downloading": 1,
  "paused": 3,
  "completed": 1,
  "failed": 1,
  "canceled": 0,
  "totalSpeed": 2451114,
  "active": 1,
  "completedBytes": 768000,
  "maxConcurrent": 3,
  "speedLimit": 0,
  "uptime": 128,
  "uptimeHuman": "2m 8s",
  "version": "1.0.0",
  "downloadDir": "/data/downloads",
  "disk": { "path": "/data/downloads", "free": 219611168768, "total": 429497774080 }
}
```

### `GET /config` · `PATCH /config`

```json
{
  "host": "127.0.0.1",
  "port": 8787,
  "downloadDir": "/data/downloads",
  "maxConcurrent": 3,
  "connections": 6,
  "speedLimit": 0,
  "autoResume": true,
  "cors": false,
  "apiKey": "bl_...",
  "version": "1.0.0"
}
```

`PATCH` 可修改的键（其余返回 `400 unknown_config_key`）：

| 键 | 类型 | 说明 |
|---|---|---|
| `downloadDir` | string | 绝对路径，不存在会自动创建 |
| `maxConcurrent` | 1–10 | 全局并发任务数 |
| `connections` | 1–16 | 新任务的默认连接数 |
| `speedLimit` | integer | 全局限速，字节/秒，`0` 不限 |
| `autoResume` | boolean | 重启后自动继续 |
| `cors` | `"*"` / 具体 Origin / `false` | 跨域策略 |

`apiKey`、`host`、`port` 不能通过 API 修改（需改配置文件并重启）。修改会立即生效并写入 `config.json`。

### `GET /events`（SSE）

```
event: snapshot
data: {"tasks":[...],"stats":{...},"config":{...},"version":"1.0.0","serverTime":"..."}

event: task
data: { /* Task */ }

event: stats
data: { /* 同 /stats 的计数部分 */ }

event: removed
data: {"id":"...","path":"...","deleteFile":false}

event: config
data: { /* Config */ }
```

- 连接建立后先收到一次 `snapshot`，随后是增量事件。
- 心跳为注释行 `: keep-alive <ts>`，每 15 秒一次。
- 服务端重连提示 `retry: 3000`。
- 认证：优先 `Authorization: Bearer`，EventSource 场景可用 `?token=`。

---

## 示例

### Node.js：批量下载并等待

```js
const res = await fetch('http://127.0.0.1:8787/api/v1/tasks', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${process.env.BREEZELOAD_API_KEY}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    urls: ['https://example.com/a.zip', 'https://example.com/b.zip'],
    connections: 8,
  }),
});
const { tasks } = await res.json();

for (const task of tasks) {
  const final = await fetch(`http://127.0.0.1:8787/api/v1/tasks/${task.id}`, { /* ... */ });
  // 或订阅 /events 获取实时进度
}
```

### curl：一键下载到指定目录

```bash
curl -X POST http://127.0.0.1:8787/api/v1/tasks \
  -H "Authorization: Bearer $BREEZELOAD_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com/ubuntu.iso","dir":"/data/downloads","connections":16}'
```

### 从前端（浏览器）调用

在 Breezeload 同源页面内直接 `fetch('/api/v1/tasks')` 即可（Web UI 已注入密钥）。
跨域场景需先 `PATCH /config {"cors":"https://your.app"}`，再带上 `Authorization` 头；注意密钥不应放在前端公开代码里。
