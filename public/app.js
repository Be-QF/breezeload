const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const STATUS_LABELS = {
  downloading: '下载中',
  queued: '排队中',
  paused: '已暂停',
  completed: '已完成',
  failed: '失败',
  canceled: '已取消',
};

const FILTERS = {
  all: {
    eyebrow: 'LIBRARY',
    title: '全部下载',
    subtitle: '把链接交给风，剩下的交给 Breezeload。',
    statuses: null,
  },
  active: {
    eyebrow: 'IN FLIGHT',
    title: '进行中',
    subtitle: '正在传输与等待队列的任务。',
    statuses: ['downloading', 'queued'],
  },
  completed: {
    eyebrow: 'ARCHIVE',
    title: '已完成',
    subtitle: '风停之后，文件已经就位。',
    statuses: ['completed'],
  },
  paused: {
    eyebrow: 'ON HOLD',
    title: '已暂停',
    subtitle: '随时可以继续，已经下载的字节不会浪费。',
    statuses: ['paused'],
  },
  failed: {
    eyebrow: 'ATTENTION',
    title: '失败',
    subtitle: '检查链接或网络后，再给它们一次机会。',
    statuses: ['failed', 'canceled'],
  },
};

const FILE_KINDS = {
  zip: 'archive',
  rar: 'archive',
  '7z': 'archive',
  tar: 'archive',
  gz: 'archive',
  bz2: 'archive',
  xz: 'archive',
  iso: 'archive',
  dmg: 'archive',
  mp4: 'video',
  mkv: 'video',
  mov: 'video',
  avi: 'video',
  webm: 'video',
  flv: 'video',
  mp3: 'audio',
  flac: 'audio',
  wav: 'audio',
  m4a: 'audio',
  aac: 'audio',
  ogg: 'audio',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
  avif: 'image',
  pdf: 'document',
  doc: 'document',
  docx: 'document',
  xls: 'document',
  xlsx: 'document',
  ppt: 'document',
  pptx: 'document',
  txt: 'document',
  md: 'document',
  epub: 'document',
  exe: 'app',
  msi: 'app',
  apk: 'app',
  deb: 'app',
  rpm: 'app',
  appimage: 'app',
};

const state = {
  token: '',
  authenticated: false,
  authPromptOpen: false,
  tasks: new Map(),
  nodes: new Map(),
  stats: {},
  config: null,
  filter: 'all',
  query: '',
  connected: false,
  sseController: null,
  reconnectTimer: null,
  reconnectDelay: 1000,
  snapshotLoaded: false,
  menuTaskId: null,
  codeLang: 'curl',
  apiKeyVisible: false,
  confirm: null,
  dragDepth: 0,
  renderScheduled: false,
};

const els = {
  addDialog: $('#add-dialog'),
  addForm: $('#add-form'),
  addUrls: $('#add-urls'),
  addDir: $('#add-dir'),
  addConnections: $('#add-connections'),
  addFilename: $('#add-filename'),
  addHeaders: $('#add-headers'),
  addStart: $('#add-start'),
  addError: $('#add-error'),
  addSubmit: $('#add-submit'),
  pasteUrl: $('#paste-url'),
  openAdd: $('#open-add'),
  settingsDialog: $('#settings-dialog'),
  settingsForm: $('#settings-form'),
  settingsError: $('#settings-error'),
  settingsSave: $('#settings-save'),
  settingDir: $('#setting-dir'),
  settingMaxConcurrent: $('#setting-max-concurrent'),
  settingConnections: $('#setting-connections'),
  settingSpeed: $('#setting-speed'),
  settingAutoResume: $('#setting-auto-resume'),
  settingKey: $('#setting-key'),
  settingBase: $('#setting-base'),
  toggleSettingKey: $('#toggle-setting-key'),
  copySettingKey: $('#copy-setting-key'),
  apiDialog: $('#api-dialog'),
  apiBase: $('#api-base'),
  apiKeyDisplay: $('#api-key-display'),
  toggleApiKey: $('#toggle-api-key'),
  copyApiKey: $('#copy-api-key'),
  exampleCode: $('#example-code'),
  copyExample: $('#copy-example'),
  tokenDialog: $('#token-dialog'),
  tokenForm: $('#token-form'),
  tokenInput: $('#token-input'),
  tokenError: $('#token-error'),
  tokenHint: $('#token-hint'),
  tokenSubmit: $('#token-submit'),
  confirmDialog: $('#confirm-dialog'),
  confirmTitle: $('#confirm-title'),
  confirmMessage: $('#confirm-message'),
  confirmDeleteRow: $('#confirm-delete-row'),
  confirmDeleteFile: $('#confirm-delete-file'),
  confirmOk: $('#confirm-ok'),
  taskList: $('#task-list'),
  emptyState: $('#empty-state'),
  emptyTitle: $('#empty-title'),
  emptyText: $('#empty-text'),
  emptyAction: $('#empty-action'),
  emptyActionLabel: $('#empty-action-label'),
  pageTitle: $('#page-title'),
  pageSubtitle: $('#page-subtitle'),
  pageEyebrow: $('#page-eyebrow'),
  visibleCount: $('#visible-count'),
  searchInput: $('#search-input'),
  refreshButton: $('#refresh-button'),
  pauseAll: $('#pause-all'),
  sseDot: $('#sse-dot'),
  sseLabel: $('#sse-label'),
  statActive: $('#stat-active'),
  statActiveSub: $('#stat-active-sub'),
  statSpeed: $('#stat-speed'),
  statSpeedSub: $('#stat-speed-sub'),
  statCompleted: $('#stat-completed'),
  statCompletedSub: $('#stat-completed-sub'),
  statDisk: $('#stat-disk'),
  statDiskSub: $('#stat-disk-sub'),
  speedBars: $('#speed-bars'),
  menu: $('#task-menu'),
  toasts: $('#toasts'),
  dropOverlay: $('#drop-overlay'),
};

const metaToken = $('meta[name="breezeload-token"]')?.getAttribute('content')?.trim() || '';
const metaVersion = $('meta[name="breezeload-version"]')?.getAttribute('content')?.trim() || '';
const storedToken = localStorage.getItem('breezeload.token') || '';
const urlToken = new URLSearchParams(location.search).get('token') || '';
state.token = urlToken || metaToken || storedToken;

if (urlToken) {
  try {
    localStorage.setItem('breezeload.token', urlToken);
  } catch {}
  const clean = new URL(location.href);
  clean.searchParams.delete('token');
  history.replaceState(null, '', clean.pathname + clean.search + clean.hash);
}

if (metaVersion) {
  $$('.app-version').forEach((el) => {
    el.textContent = metaVersion;
  });
}

/* ------------------------------------------------------------------ helpers */

function icon(name) {
  return `<svg class="icon" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}

function formatBytes(bytes, decimals = 1) {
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

function formatSpeed(bytesPerSecond) {
  return `${formatBytes(bytesPerSecond)}/s`;
}

function formatEta(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return '';
  if (value < 1) return '<1 秒';
  if (value < 60) return `${Math.ceil(value)} 秒`;
  if (value < 3600) {
    const m = Math.floor(value / 60);
    const s = Math.round(value % 60);
    return s > 0 ? `${m} 分 ${s} 秒` : `${m} 分`;
  }
  const h = Math.floor(value / 3600);
  const m = Math.round((value % 3600) / 60);
  return m > 0 ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

function relativeTime(iso) {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return '';
  const diff = Math.max(0, Date.now() - then);
  const seconds = Math.floor(diff / 1000);
  if (seconds < 10) return '刚刚';
  if (seconds < 60) return `${seconds} 秒前`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} 天前`;
  return new Date(then).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
}

function percentText(task) {
  if (task.size > 0 && Number.isFinite(task.progress)) {
    const pct = task.progress;
    return `${pct >= 10 ? Math.round(pct) : Math.round(pct * 10) / 10}%`;
  }
  if (task.status === 'completed') return '100%';
  return '—';
}

function setConnection(mode) {
  const label = els.sseLabel;
  const dot = els.sseDot;
  dot.className = 'live-dot';
  state.connected = mode === 'live';
  if (mode === 'live') {
    dot.classList.add('is-live');
    label.textContent = '实时同步';
  } else if (mode === 'connecting') {
    label.textContent = '正在连接…';
  } else if (mode === 'error') {
    dot.classList.add('is-error');
    label.textContent = '需要密钥';
  } else {
    dot.classList.add('is-warn');
    label.textContent = '正在重连…';
  }
}

function scheduleRender() {
  if (state.renderScheduled) return;
  state.renderScheduled = true;
  requestAnimationFrame(() => {
    state.renderScheduled = false;
    renderAll();
  });
}

/* --------------------------------------------------------------------- api */

class RequestError extends Error {
  constructor(message, status, code, details) {
    super(message);
    this.name = 'RequestError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.isAuth = status === 401;
  }
}

async function api(path, options = {}) {
  const headers = { Accept: 'application/json' };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  let response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method: options.method || 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      cache: 'no-store',
      signal: options.signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new RequestError('无法连接 Breezeload 服务，请确认服务仍在运行。', 0, 'network_error');
  }

  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!response.ok) {
    const error = data?.error || {};
    const requestError = new RequestError(
      error.message || `请求失败（HTTP ${response.status}）`,
      response.status,
      error.code || 'http_error',
      error.details,
    );
    if (response.status === 401) handleUnauthorized();
    throw requestError;
  }

  return data;
}

async function checkToken(candidate) {
  try {
    const response = await fetch('/api/v1/auth/verify', {
      headers: { Authorization: `Bearer ${candidate}` },
      cache: 'no-store',
    });
    return response.ok;
  } catch {
    throw new RequestError('无法连接 Breezeload 服务。', 0, 'network_error');
  }
}

function saveToken(value) {
  state.token = value;
  try {
    localStorage.setItem('breezeload.token', value);
  } catch {}
}

function handleUnauthorized() {
  if (state.authPromptOpen) return;
  state.authenticated = false;
  state.token = '';
  try {
    localStorage.removeItem('breezeload.token');
  } catch {}
  if (state.sseController) {
    state.sseController.abort();
    state.sseController = null;
  }
  setConnection('error');
  showTokenDialog('密钥无效或已被更换，请输入新的 API 密钥。');
}

/* ------------------------------------------------------------------- boot */

async function boot() {
  bindEvents();
  updateFilenameState();
  renderAll();
  setConnection('connecting');

  if (!state.token) {
    setConnection('error');
    showTokenDialog();
    return;
  }

  try {
    if (!(await checkToken(state.token))) {
      handleUnauthorized();
      return;
    }
    state.authenticated = true;
    localStorage.setItem('breezeload.token', state.token);
    hideTokenDialog();
    await refreshAll({ silent: true });
    connectStream();
    openDeepLinkedDialog();
  } catch (err) {
    setConnection('offline');
    showTokenDialog(err.message || '无法连接服务。');
  }

  setInterval(() => {
    if (state.authenticated && !state.connected) {
      refreshAll({ silent: true }).catch(() => {});
    }
  }, 6000);
}

async function refreshAll({ silent = false } = {}) {
  if (!state.authenticated && !state.token) return;
  els.refreshButton.classList.add('is-spinning');
  try {
    const [tasks, stats, config] = await Promise.all([
      api('/tasks'),
      api('/stats'),
      api('/config'),
    ]);
    state.tasks = new Map((tasks.tasks || []).map((task) => [task.id, task]));
    state.stats = { ...state.stats, ...stats };
    state.config = config;
    state.authenticated = true;
    renderAll();
  } catch (err) {
    if (!silent && !err.isAuth) toast(err.message, 'error');
    if (!err.isAuth && !state.connected) setConnection('offline');
  } finally {
    els.refreshButton.classList.remove('is-spinning');
  }
}

/* --------------------------------------------------------------- event stream */

function connectStream() {
  if (!state.token || !state.authenticated) return;
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }
  if (state.sseController) state.sseController.abort();

  const controller = new AbortController();
  state.sseController = controller;
  setConnection('connecting');

  (async () => {
    try {
      const response = await fetch('/api/v1/events', {
        headers: {
          Accept: 'text/event-stream',
          Authorization: `Bearer ${state.token}`,
        },
        cache: 'no-store',
        signal: controller.signal,
      });

      if (response.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!response.ok || !response.body) {
        throw new Error(`实时连接失败（HTTP ${response.status}）`);
      }

      setConnection('live');
      state.reconnectDelay = 1000;

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index;
        while ((index = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const event = parseSseBlock(block);
          if (event) handleSseEvent(event);
        }
      }
      throw new Error('实时连接已断开');
    } catch (err) {
      if (controller.signal.aborted) return;
      setConnection('offline');
      scheduleReconnect();
    }
  })();
}

function scheduleReconnect() {
  if (state.reconnectTimer || !state.authenticated) return;
  const delay = state.reconnectDelay;
  state.reconnectDelay = Math.min(15000, Math.round(state.reconnectDelay * 1.7));
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null;
    connectStream();
  }, delay);
}

function parseSseBlock(block) {
  let event = 'message';
  const data = [];
  for (const line of block.split('\n')) {
    if (!line || line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
  }
  if (data.length === 0) return null;
  try {
    return { event, data: JSON.parse(data.join('\n')) };
  } catch {
    return null;
  }
}

function handleSseEvent({ event, data }) {
  if (event === 'snapshot') {
    state.tasks = new Map((data.tasks || []).map((task) => [task.id, task]));
    state.stats = { ...state.stats, ...(data.stats || {}) };
    state.config = data.config || state.config;
    state.snapshotLoaded = true;
    setConnection('live');
    scheduleRender();
    return;
  }

  if (event === 'task') {
    const previous = state.tasks.get(data.id);
    state.tasks.set(data.id, data);
    if (state.snapshotLoaded && previous) {
      if (previous.status !== 'completed' && data.status === 'completed') {
        toast(`「${data.filename}」下载完成`, 'success');
      } else if (previous.status !== 'failed' && data.status === 'failed') {
        toast(`「${data.filename}」下载失败：${data.error || '未知错误'}`, 'error', 6500);
      }
    }
    scheduleRender();
    return;
  }

  if (event === 'stats') {
    state.stats = { ...state.stats, ...data };
    scheduleRender();
    return;
  }

  if (event === 'removed') {
    state.tasks.delete(data.id);
    const node = state.nodes.get(data.id);
    if (node) {
      node.el.remove();
      state.nodes.delete(data.id);
    }
    scheduleRender();
    return;
  }

  if (event === 'config') {
    state.config = data;
    return;
  }
}

/* ------------------------------------------------------------------ render */

function counts() {
  const result = { all: state.tasks.size, active: 0, completed: 0, paused: 0, failed: 0 };
  for (const task of state.tasks.values()) {
    if (task.status === 'downloading' || task.status === 'queued') result.active += 1;
    else if (task.status === 'completed') result.completed += 1;
    else if (task.status === 'paused') result.paused += 1;
    else if (task.status === 'failed' || task.status === 'canceled') result.failed += 1;
  }
  return result;
}

function visibleTasks() {
  const filter = FILTERS[state.filter] || FILTERS.all;
  const query = state.query.trim().toLowerCase();
  return [...state.tasks.values()]
    .filter((task) => !filter.statuses || filter.statuses.includes(task.status))
    .filter((task) => {
      if (!query) return true;
      return `${task.filename} ${task.url} ${task.host || ''} ${task.id}`.toLowerCase().includes(query);
    })
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

function renderAll() {
  renderNav();
  renderStats();
  renderList();
  renderPageHeading();
}

function renderNav() {
  const c = counts();
  $$('.nav-count').forEach((el) => {
    const key = el.dataset.count;
    el.textContent = String(c[key] ?? 0);
  });
}

function renderPageHeading() {
  const meta = FILTERS[state.filter] || FILTERS.all;
  els.pageEyebrow.textContent = meta.eyebrow;
  els.pageTitle.textContent = meta.title;
  if (state.query.trim()) {
    els.pageSubtitle.textContent = `正在搜索「${state.query.trim()}」`;
  } else {
    els.pageSubtitle.textContent = meta.subtitle;
  }
}

function renderStats() {
  const stats = state.stats || {};
  const downloading = stats.downloading ?? 0;
  const queued = stats.queued ?? 0;
  els.statActive.textContent = String(downloading);
  els.statActiveSub.textContent = queued > 0
    ? `${queued} 个排队 · 并发 ${stats.maxConcurrent ?? '—'}`
    : `并发 ${stats.maxConcurrent ?? '—'} · 队列空闲`;

  const speed = stats.totalSpeed || 0;
  els.statSpeed.textContent = formatSpeed(speed);
  els.statSpeedSub.textContent = stats.speedLimit > 0
    ? `全局限速 ${formatSpeed(stats.speedLimit)}`
    : '全局不限速';
  els.speedBars.classList.toggle('is-idle', speed <= 0);

  els.statCompleted.textContent = String(stats.completed ?? 0);
  els.statCompletedSub.textContent = `共 ${formatBytes(stats.completedBytes || 0)}`;

  if (stats.disk) {
    els.statDisk.textContent = formatBytes(stats.disk.free);
    els.statDiskSub.textContent = `共 ${formatBytes(stats.disk.total)}`;
  } else {
    els.statDisk.textContent = '—';
    els.statDiskSub.textContent = '磁盘信息不可用';
  }

  const active = [...state.tasks.values()].filter((t) =>
    t.status === 'downloading' || t.status === 'queued',
  );
  els.pauseAll.disabled = active.length === 0;
  els.pauseAll.textContent = active.length > 0 ? `全部暂停 · ${active.length}` : '全部暂停';
}

function renderList() {
  const tasks = visibleTasks();
  const list = els.taskList;
  const seen = new Set();

  tasks.forEach((task, index) => {
    let node = state.nodes.get(task.id);
    if (!node) {
      node = createTaskNode(task);
      state.nodes.set(task.id, node);
      list.appendChild(node.el);
    }
    updateTaskNode(node, task);
    seen.add(task.id);
    const target = list.children[index] || null;
    if (node.el !== target) list.insertBefore(node.el, target);
  });

  for (const [id, node] of state.nodes) {
    if (!seen.has(id)) {
      node.el.remove();
      state.nodes.delete(id);
    }
  }

  els.visibleCount.textContent = String(tasks.length);
  const isEmpty = tasks.length === 0;
  els.emptyState.hidden = !isEmpty;
  if (isEmpty) renderEmptyState();
}

function renderEmptyState() {
  let title = '还没有下载任务';
  let text = '把链接拖进窗口，或点击「新建下载」，让第一阵风开始吹。';
  let action = '新建下载';

  if (state.query.trim()) {
    title = '没有找到匹配的下载';
    text = `没有任务匹配「${state.query.trim()}」，换一个关键词试试。`;
    action = '清除搜索';
  } else if (state.filter === 'active') {
    title = '现在很安静';
    text = '没有正在传输或排队的任务。新建一个下载，让风重新吹起来。';
  } else if (state.filter === 'completed') {
    title = '还没有完成的任务';
    text = '完成的文件会安静地留在这里，随时可以复制路径。';
  } else if (state.filter === 'paused') {
    title = '没有暂停的任务';
    text = '所有任务都在该在的位置。';
  } else if (state.filter === 'failed') {
    title = '没有失败的任务';
    text = '一切顺利，没有需要处理的问题。';
  }

  els.emptyTitle.textContent = title;
  els.emptyText.textContent = text;
  els.emptyActionLabel.textContent = action;
}

function fileMeta(filename) {
  const clean = String(filename || '');
  const dot = clean.lastIndexOf('.');
  const rawExt = dot > 0 && dot < clean.length - 1 ? clean.slice(dot + 1) : '';
  const ext = rawExt ? rawExt.slice(0, 4).toUpperCase() : 'FILE';
  const kind = FILE_KINDS[rawExt.toLowerCase()] || 'other';
  return { ext, kind };
}

function createTaskNode(task) {
  const el = document.createElement('article');
  el.className = 'task is-new';
  el.dataset.id = task.id;
  el.innerHTML = `
    <div class="file-tile" data-kind="other">
      ${icon('file')}
      <span class="file-ext"></span>
    </div>
    <div class="task-body">
      <div class="task-top">
        <div class="task-title">
          <h3 class="task-name"></h3>
          <span class="chip"></span>
          <span class="conn-badge"></span>
        </div>
        <div class="task-actions">
          <button class="task-action" data-action="pause" type="button" title="暂停">${icon('pause')}</button>
          <button class="task-action" data-action="resume" type="button" title="继续">${icon('play')}</button>
          <button class="task-action" data-action="cancel" type="button" title="取消">${icon('x')}</button>
          <button class="task-action" data-action="copy-path" type="button" title="复制路径">${icon('folder')}</button>
          <button class="task-action" data-action="menu" type="button" title="更多">${icon('more')}</button>
        </div>
      </div>
      <div class="task-url"><span class="url-host"></span><span class="url-path"></span></div>
      <div class="progress-row">
        <div class="progress-track"><div class="progress-fill"></div></div>
        <span class="progress-pct"></span>
      </div>
      <div class="task-meta"></div>
    </div>
  `;

  const node = {
    el,
    tile: $('.file-tile', el),
    ext: $('.file-ext', el),
    name: $('.task-name', el),
    chip: $('.chip', el),
    conn: $('.conn-badge', el),
    host: $('.url-host', el),
    urlPath: $('.url-path', el),
    fill: $('.progress-fill', el),
    pct: $('.progress-pct', el),
    meta: $('.task-meta', el),
    pause: $('[data-action="pause"]', el),
    resume: $('[data-action="resume"]', el),
    cancel: $('[data-action="cancel"]', el),
    copyPath: $('[data-action="copy-path"]', el),
  };
  window.setTimeout(() => el.classList.remove('is-new'), 450);
  return node;
}

function updateTaskNode(node, task) {
  const status = task.status;
  node.el.dataset.status = status;

  const { ext, kind } = fileMeta(task.filename);
  node.tile.dataset.kind = kind;
  node.ext.textContent = ext;
  node.name.textContent = task.filename || '未命名文件';
  node.name.title = task.filename || '';

  node.chip.className = `chip ${status}`;
  node.chip.textContent = STATUS_LABELS[status] || status;

  let source;
  try {
    source = new URL(task.url);
  } catch {
    source = null;
  }
  node.host.textContent = source ? source.host : '';
  node.urlPath.textContent = source ? `${source.pathname}${source.search}` : task.url;
  node.el.title = task.url;

  if (status === 'downloading') {
    node.conn.hidden = false;
    node.conn.textContent = `${task.activeConnections || 0}/${task.connections} 线程`;
  } else if (status === 'queued') {
    node.conn.hidden = false;
    node.conn.textContent = `${task.connections} 线程`;
  } else if (status === 'paused' && task.size > 0) {
    node.conn.hidden = false;
    node.conn.textContent = task.resumable ? '可续传' : '不可续传';
  } else {
    node.conn.hidden = true;
  }

  node.pause.hidden = !(status === 'downloading' || status === 'queued');
  node.resume.hidden = !(status === 'paused' || status === 'failed' || status === 'canceled');
  node.resume.title = status === 'paused' ? '继续' : '重试';
  node.cancel.hidden = !(status === 'downloading' || status === 'queued' || status === 'paused');
  node.copyPath.hidden = status !== 'completed';
  node.copyPath.title = '复制保存路径';

  const pct = Number.isFinite(task.progress) ? task.progress : status === 'completed' ? 100 : 0;
  node.fill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  node.fill.classList.toggle('is-indeterminate', status === 'downloading' && !(task.size > 0));
  node.pct.textContent =
    status === 'downloading' && !(task.size > 0) ? '···' : percentText(task);

  renderTaskMeta(node.meta, task);
}

function renderTaskMeta(container, task) {
  const parts = [];
  const push = (text, cls = '') => {
    if (text) parts.push({ text, cls });
  };

  if (task.status === 'downloading') {
    if (task.size > 0) {
      push(`${formatBytes(task.downloaded)} / ${formatBytes(task.size)}`);
    } else {
      push(`${formatBytes(task.downloaded)} 已接收`);
      push('大小未知', 'status-note');
    }
    if (task.speed > 0) push(`↓ ${formatSpeed(task.speed)}`, 'speed');
    if (task.eta) push(`剩余 ${formatEta(task.eta)}`, 'eta');
  } else if (task.status === 'queued') {
    push('等待空闲下载槽位');
    push(`${task.connections} 个连接待命`);
  } else if (task.status === 'paused') {
    push(task.size > 0 ? `${formatBytes(task.downloaded)} / ${formatBytes(task.size)}` : formatBytes(task.downloaded));
    push('已暂停');
  } else if (task.status === 'completed') {
    push(formatBytes(task.size || task.downloaded));
    push(relativeTime(task.completedAt));
  } else if (task.status === 'failed') {
    push(task.error || '下载失败', 'error');
    if (task.downloaded > 0 && task.size > 0) {
      push(`${formatBytes(task.downloaded)} / ${formatBytes(task.size)}`);
    }
  } else if (task.status === 'canceled') {
    push('已取消，可重新开始');
    push(relativeTime(task.completedAt));
  }

  container.textContent = '';
  parts.forEach((part, index) => {
    if (index > 0) {
      const dot = document.createElement('span');
      dot.className = 'dot';
      container.append(dot);
    }
    const span = document.createElement('span');
    if (part.cls) span.className = part.cls;
    span.textContent = part.text;
    if (part.cls === 'error') span.title = part.text;
    container.append(span);
  });

  if (task.status === 'completed' && task.path) {
    const dot = document.createElement('span');
    dot.className = 'dot';
    container.append(dot);
    const path = document.createElement('span');
    path.className = 'path';
    path.textContent = task.path;
    path.title = task.path;
    container.append(path);
  }
}

/* -------------------------------------------------------------- task actions */

function upsertTask(task) {
  if (!task) return;
  state.tasks.set(task.id, task);
  scheduleRender();
}

async function performAction(id, action, button) {
  const task = state.tasks.get(id);
  if (!task) return;
  if (button) button.disabled = true;
  try {
    if (action === 'pause') {
      const data = await api(`/tasks/${id}/pause`, { method: 'POST' });
      upsertTask(data.task);
      toast('下载已暂停', 'info');
    } else if (action === 'resume') {
      const data = await api(`/tasks/${id}/resume`, { method: 'POST' });
      upsertTask(data.task);
      toast(task.status === 'paused' ? '下载已继续' : '已重新加入队列', 'success');
    } else if (action === 'cancel') {
      const ok = await openConfirm({
        title: '取消这个下载？',
        message: `「${task.filename}」已下载的临时数据会被清理，之后需要重新开始。`,
        confirmLabel: '取消下载',
      });
      if (!ok) return;
      const data = await api(`/tasks/${id}/cancel`, { method: 'POST' });
      upsertTask(data.task);
      toast('下载已取消', 'info');
    } else if (action === 'copy-path') {
      await copyText(task.path);
      toast('保存路径已复制', 'success');
    } else if (action === 'menu') {
      openTaskMenu(id, button);
    }
  } catch (err) {
    if (!err.isAuth) toast(err.message || '操作失败', 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

function openTaskMenu(id, anchor) {
  const task = state.tasks.get(id);
  if (!task) return;
  state.menuTaskId = id;
  const menu = els.menu;
  menu.hidden = false;

  const retryButton = $('[data-menu="retry"]', menu);
  const deleteButton = $('[data-menu="delete-file"]', menu);
  retryButton.hidden = !['failed', 'canceled', 'paused'].includes(task.status);
  deleteButton.hidden = task.status !== 'completed';

  const rect = anchor.getBoundingClientRect();
  const width = 204;
  const height = menu.offsetHeight || 190;
  let left = Math.min(window.innerWidth - width - 12, rect.right - width);
  let top = rect.bottom + 6;
  if (top + height > window.innerHeight - 12) top = rect.top - height - 6;
  menu.style.left = `${Math.max(12, left)}px`;
  menu.style.top = `${Math.max(12, top)}px`;
}

function closeTaskMenu() {
  els.menu.hidden = true;
  state.menuTaskId = null;
}

async function handleMenuAction(action) {
  const id = state.menuTaskId;
  const task = id ? state.tasks.get(id) : null;
  closeTaskMenu();
  if (!task) return;

  if (action === 'copy-url') {
    await copyText(task.url);
    toast('下载链接已复制', 'success');
    return;
  }
  if (action === 'copy-path') {
    await copyText(task.path);
    toast('保存路径已复制', 'success');
    return;
  }
  if (action === 'retry') {
    const ok = await openConfirm({
      title: '重新开始下载？',
      message: `「${task.filename}」已下载的临时数据会被丢弃，并从零开始。`,
      confirmLabel: '重新开始',
    });
    if (!ok) return;
    try {
      const data = await api(`/tasks/${task.id}/retry`, {
        method: 'POST',
        body: { fresh: true },
      });
      upsertTask(data.task);
      toast('已重新开始', 'success');
    } catch (err) {
      if (!err.isAuth) toast(err.message, 'error');
    }
    return;
  }
  if (action === 'remove') {
    await removeTask(task, false);
    return;
  }
  if (action === 'delete-file') {
    await removeTask(task, true);
  }
}

async function removeTask(task, deleteFile) {
  const ok = await openConfirm({
    title: deleteFile ? '删除任务和文件？' : '从列表移除？',
    message: deleteFile
      ? `磁盘上的「${task.filename}」也会被永久删除。`
      : `「${task.filename}」会从列表移除，未完成的临时数据会被清理。`,
    confirmLabel: deleteFile ? '删除文件' : '移除任务',
    deleteOption: task.status === 'completed',
    defaultDelete: deleteFile,
  });
  if (!ok) return;

  const shouldDelete = Boolean(ok.deleteFile);
  try {
    await api(`/tasks/${task.id}?deleteFile=${shouldDelete ? '1' : '0'}`, {
      method: 'DELETE',
    });
    state.tasks.delete(task.id);
    const node = state.nodes.get(task.id);
    if (node) {
      node.el.remove();
      state.nodes.delete(task.id);
    }
    scheduleRender();
    toast(shouldDelete ? '任务和文件已删除' : '任务已移除', 'success');
  } catch (err) {
    if (!err.isAuth) toast(err.message, 'error');
  }
}

/* ---------------------------------------------------------------- confirm */

function openConfirm({ title, message, confirmLabel = '确认', deleteOption = false, defaultDelete = false }) {
  if (state.confirm) {
    state.confirm.resolve(false);
    state.confirm = null;
  }
  els.confirmTitle.textContent = title;
  els.confirmMessage.textContent = message;
  els.confirmOk.textContent = confirmLabel;
  els.confirmDeleteRow.hidden = !deleteOption;
  els.confirmDeleteFile.checked = defaultDelete;
  if (!els.confirmDialog.open) els.confirmDialog.showModal();

  return new Promise((resolve) => {
    state.confirm = { resolve };
  });
}

function finishConfirm(value) {
  if (!state.confirm) return;
  const { resolve } = state.confirm;
  state.confirm = null;
  if (els.confirmDialog.open) els.confirmDialog.close();
  resolve(value);
}

/* ------------------------------------------------------------------ toasts */

function toast(message, type = 'info', duration = 4200) {
  if (!message) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  const iconName = type === 'success' ? 'check' : type === 'error' ? 'alert' : 'wind';
  el.innerHTML = `${icon(iconName)}<span></span>`;
  $('span', el).textContent = message;
  els.toasts.append(el);
  while (els.toasts.children.length > 4) els.toasts.firstElementChild?.remove();
  window.setTimeout(() => {
    el.classList.add('is-leaving');
    window.setTimeout(() => el.remove(), 220);
  }, duration);
}

async function copyText(text) {
  const value = String(text ?? '');
  if (!value) throw new Error('没有可复制的内容');
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      return;
    }
  } catch {}
  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.append(textarea);
  textarea.select();
  try {
    document.execCommand('copy');
  } finally {
    textarea.remove();
  }
}

/* --------------------------------------------------------------- add modal */

function openAdd(prefill = '') {
  if (!state.authenticated) {
    showTokenDialog();
    return;
  }
  const config = state.config || {};
  els.addDir.value = config.downloadDir || '';
  els.addConnections.value = String(config.connections || 6);
  els.addFilename.value = '';
  els.addHeaders.value = '';
  els.addStart.checked = true;
  els.addUrls.value = prefill;
  els.addError.textContent = '';
  updateFilenameState();
  if (!els.addDialog.open) els.addDialog.showModal();
  window.setTimeout(() => {
    els.addUrls.focus();
    if (prefill) els.addUrls.setSelectionRange(prefill.length, prefill.length);
  }, 40);
}

function updateFilenameState() {
  const lines = els.addUrls.value.split('\n').map((line) => line.trim()).filter(Boolean);
  const multiple = lines.length > 1;
  els.addFilename.disabled = multiple;
  els.addFilename.placeholder = multiple
    ? '批量模式下文件名自动识别'
    : '留空则自动识别';
  if (multiple) els.addFilename.value = '';
}

async function submitAdd(event) {
  event.preventDefault();
  els.addError.textContent = '';
  const urls = els.addUrls.value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  if (urls.length === 0) {
    els.addError.textContent = '请至少粘贴一个下载链接。';
    els.addUrls.focus();
    return;
  }

  const invalid = [];
  for (const [index, value] of urls.entries()) {
    try {
      const parsed = new URL(value);
      if (!['http:', 'https:'].includes(parsed.protocol)) invalid.push(index + 1);
    } catch {
      invalid.push(index + 1);
    }
  }
  if (invalid.length > 0) {
    els.addError.textContent = `第 ${invalid.join('、')} 行不是有效的 HTTP/HTTPS 链接。`;
    return;
  }

  let headers;
  if (els.addHeaders.value.trim()) {
    try {
      headers = JSON.parse(els.addHeaders.value);
      if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
        throw new Error('请求头必须是 JSON 对象');
      }
    } catch (err) {
      els.addError.textContent = `请求头 JSON 无效：${err.message}`;
      return;
    }
  }

  const dir = els.addDir.value.trim() || undefined;
  const connections = Number(els.addConnections.value) || 6;
  const start = els.addStart.checked;
  const body =
    urls.length === 1
      ? {
          url: urls[0],
          ...(els.addFilename.value.trim() && !els.addFilename.disabled
            ? { filename: els.addFilename.value.trim() }
            : {}),
          dir,
          connections,
          ...(headers ? { headers } : {}),
          start,
        }
      : { urls, dir, connections, ...(headers ? { headers } : {}), start };

  setButtonLoading(els.addSubmit, true, '创建中…');
  try {
    const data = await api('/tasks', { method: 'POST', body });
    const added = data.tasks || (data.task ? [data.task] : []);
    added.forEach(upsertTask);
    const errors = data.errors || [];
    if (added.length === 0) {
      throw new Error(errors[0]?.message || '没有任务被创建');
    }
    if (state.filter !== 'all') setFilter('all');
    els.addDialog.close();
    els.addForm.reset();
    updateFilenameState();
    if (errors.length > 0) {
      toast(`已添加 ${added.length} 个任务，${errors.length} 个失败：${errors[0].message}`, 'error', 6500);
    } else {
      toast(added.length === 1 ? '已加入下载队列' : `已加入 ${added.length} 个下载任务`, 'success');
    }
    if (!state.connected) refreshAll({ silent: true }).catch(() => {});
  } catch (err) {
    const detail = err.details?.errors?.[0]?.message;
    els.addError.textContent = detail || err.message || '创建失败';
  } finally {
    setButtonLoading(els.addSubmit, false);
  }
}

function setButtonLoading(button, loading, label) {
  if (!button) return;
  if (loading) {
    if (!button.dataset.originalHtml) button.dataset.originalHtml = button.innerHTML;
    button.disabled = true;
    button.classList.add('is-loading');
    if (label) button.innerHTML = `${icon('refresh')}<span>${label}</span>`;
  } else {
    button.disabled = false;
    button.classList.remove('is-loading');
    if (button.dataset.originalHtml) {
      button.innerHTML = button.dataset.originalHtml;
      delete button.dataset.originalHtml;
    }
  }
}

/* --------------------------------------------------------------- settings */

function openSettings() {
  if (!state.authenticated) {
    showTokenDialog();
    return;
  }
  const config = state.config || {};
  els.settingDir.value = config.downloadDir || '';
  els.settingMaxConcurrent.value = String(config.maxConcurrent || 3);
  els.settingConnections.value = String(config.connections || 6);
  els.settingSpeed.value = config.speedLimit
    ? String(Math.round((config.speedLimit / (1024 * 1024)) * 10) / 10)
    : '0';
  els.settingAutoResume.checked = config.autoResume !== false;
  els.settingKey.value = state.token;
  els.settingKey.type = 'password';
  els.settingBase.textContent = `${location.origin}/api/v1`;
  els.settingsError.textContent = '';
  els.settingsDialog.showModal();
  window.setTimeout(() => els.settingDir.focus(), 40);
}

async function submitSettings(event) {
  event.preventDefault();
  els.settingsError.textContent = '';
  const dir = els.settingDir.value.trim();
  if (!dir) {
    els.settingsError.textContent = '默认保存目录不能为空。';
    return;
  }
  const speedMb = Math.max(0, Number(els.settingSpeed.value) || 0);
  const patch = {
    downloadDir: dir,
    maxConcurrent: Number(els.settingMaxConcurrent.value),
    connections: Number(els.settingConnections.value),
    speedLimit: Math.round(speedMb * 1024 * 1024),
    autoResume: els.settingAutoResume.checked,
  };

  setButtonLoading(els.settingsSave, true, '保存中…');
  try {
    const updated = await api('/config', { method: 'PATCH', body: patch });
    state.config = updated;
    els.settingsDialog.close();
    toast('设置已保存', 'success');
    renderStats();
  } catch (err) {
    els.settingsError.textContent = err.message || '保存失败';
  } finally {
    setButtonLoading(els.settingsSave, false);
  }
}

/* --------------------------------------------------------------- api modal */

function openApiDialog() {
  if (!state.authenticated) {
    showTokenDialog();
    return;
  }
  if (els.settingsDialog.open) els.settingsDialog.close();
  els.apiBase.textContent = `${location.origin}/api/v1`;
  els.apiKeyDisplay.textContent = maskKey(state.token);
  state.apiKeyVisible = false;
  updateApiKeyIcon();
  renderExample();
  els.apiDialog.showModal();
}

function maskKey(key) {
  if (!key) return '未设置';
  if (key.length <= 10) return '••••••••';
  return `${key.slice(0, 5)}${'•'.repeat(Math.max(8, key.length - 9))}${key.slice(-4)}`;
}

function updateApiKeyIcon() {
  els.toggleApiKey.innerHTML = icon(state.apiKeyVisible ? 'eye-off' : 'eye');
  els.apiKeyDisplay.textContent = state.apiKeyVisible ? state.token : maskKey(state.token);
}

function buildExample(lang) {
  const base = `${location.origin}/api/v1`;
  const origin = location.origin;
  const key = state.token || 'bl_your_api_key';

  if (lang === 'javascript') {
    return [
      "import { BreezeloadClient } from 'breezeload/sdk';",
      '',
      'const client = new BreezeloadClient({',
      `  baseUrl: '${origin}',`,
      `  apiKey: '${key}',`,
      '});',
      '',
      "const task = await client.add('https://example.com/ubuntu.iso', {",
      '  connections: 8,',
      '});',
      '',
      'await client.waitFor(task.id, {',
      '  onProgress: (t) => console.log(`${t.progress}% · ${t.speed} B/s`),',
      '});',
      '',
      'console.log(task.path);',
    ].join('\n');
  }

  if (lang === 'python') {
    return [
      'from breezeload import BreezeloadClient',
      '',
      'client = BreezeloadClient(',
      `    base_url="${origin}",`,
      `    api_key="${key}",`,
      ')',
      '',
      'task = client.add(',
      '    "https://example.com/ubuntu.iso",',
      '    connections=8,',
      ')',
      'task = client.wait(',
      '    task["id"],',
      '    on_progress=lambda t: print(f\'{t["progress"]}% · {t["speed"]} B/s\'),',
      ')',
      'print(task["path"])',
    ].join('\n');
  }

  return [
    `curl -X POST '${base}/tasks' \\`,
    `  -H 'Authorization: Bearer ${key}' \\`,
    "  -H 'Content-Type: application/json' \\",
    `  -d '{"url":"https://example.com/ubuntu.iso","connections":8}'`,
    '',
    '# Live progress (SSE)',
    `curl -N '${base}/events' \\`,
    `  -H 'Authorization: Bearer ${key}'`,
  ].join('\n');
}

function renderExample() {
  els.exampleCode.textContent = buildExample(state.codeLang);
  $$('.code-tab').forEach((tab) => {
    tab.classList.toggle('is-active', tab.dataset.lang === state.codeLang);
  });
}

/* ----------------------------------------------------------------- token */

function showTokenDialog(message = '') {
  state.authPromptOpen = true;
  els.tokenError.textContent = message;
  if (!els.tokenInput.value) els.tokenInput.value = state.token || '';
  if (!els.tokenDialog.open) els.tokenDialog.showModal();
  window.setTimeout(() => els.tokenInput.focus(), 60);
}

function hideTokenDialog() {
  state.authPromptOpen = false;
  if (els.tokenDialog.open) els.tokenDialog.close();
}

async function submitToken(event) {
  event.preventDefault();
  const candidate = els.tokenInput.value.trim();
  els.tokenError.textContent = '';
  if (!candidate) {
    els.tokenError.textContent = '请输入 API 密钥。';
    return;
  }

  setButtonLoading(els.tokenSubmit, true, '验证中…');
  try {
    const ok = await checkToken(candidate);
    if (!ok) {
      els.tokenError.textContent = '密钥无效，请检查后重试。';
      return;
    }
    saveToken(candidate);
    state.authenticated = true;
    hideTokenDialog();
    await refreshAll({ silent: true });
    connectStream();
    toast('已连接 Breezeload', 'success');
  } catch (err) {
    els.tokenError.textContent = err.message || '验证失败';
  } finally {
    setButtonLoading(els.tokenSubmit, false);
  }
}

/* --------------------------------------------------------------- dropzone */

function isTextDrag(event) {
  return [...(event.dataTransfer?.types || [])].some(
    (type) => type === 'text/plain' || type === 'text/uri-list',
  );
}

function showDrop(show) {
  els.dropOverlay.classList.toggle('is-active', show);
  els.dropOverlay.setAttribute('aria-hidden', show ? 'false' : 'true');
}

function bindDropzone() {
  window.addEventListener('dragenter', (event) => {
    if (!isTextDrag(event)) return;
    event.preventDefault();
    state.dragDepth += 1;
    showDrop(true);
  });
  window.addEventListener('dragover', (event) => {
    if (!isTextDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (event) => {
    if (!isTextDrag(event)) return;
    state.dragDepth = Math.max(0, state.dragDepth - 1);
    if (state.dragDepth === 0) showDrop(false);
  });
  window.addEventListener('drop', (event) => {
    event.preventDefault();
    state.dragDepth = 0;
    showDrop(false);
    const raw =
      event.dataTransfer?.getData('text/uri-list') ||
      event.dataTransfer?.getData('text/plain') ||
      '';
    const urls = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
    if (urls.length === 0) {
      toast('没有识别到链接', 'error');
      return;
    }
    openAdd(urls.join('\n'));
  });
}

/* ------------------------------------------------------------------ events */

function bindEvents() {
  els.openAdd.addEventListener('click', () => openAdd());
  els.emptyAction.addEventListener('click', () => {
    if (state.query.trim()) {
      state.query = '';
      els.searchInput.value = '';
      renderAll();
      return;
    }
    if (state.filter !== 'all') {
      setFilter('all');
      return;
    }
    openAdd();
  });
  $('#settings-button').addEventListener('click', openSettings);
  $('#open-settings').addEventListener('click', openSettings);
  $('#open-api').addEventListener('click', openApiDialog);
  $('#foot-api').addEventListener('click', openApiDialog);
  $('#foot-docs').addEventListener('click', () => window.open('/api/v1/openapi.json', '_blank', 'noopener'));
  $('#open-api-from-settings').addEventListener('click', openApiDialog);
  $('#refresh-button').addEventListener('click', () => refreshAll({ silent: false }));

  $$('.nav-item').forEach((item) => {
    item.addEventListener('click', () => setFilter(item.dataset.filter));
  });

  els.searchInput.addEventListener('input', () => {
    state.query = els.searchInput.value;
    renderAll();
  });
  els.searchInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      els.searchInput.value = '';
      state.query = '';
      els.searchInput.blur();
      renderAll();
    }
  });

  els.pauseAll.addEventListener('click', async () => {
    const active = [...state.tasks.values()].filter(
      (task) => task.status === 'downloading' || task.status === 'queued',
    );
    if (active.length === 0) return;
    els.pauseAll.disabled = true;
    let paused = 0;
    for (const task of active) {
      try {
        const data = await api(`/tasks/${task.id}/pause`, { method: 'POST' });
        upsertTask(data.task);
        paused += 1;
      } catch (err) {
        if (err.isAuth) break;
      }
    }
    toast(`已暂停 ${paused} 个任务`, 'info');
    renderStats();
  });

  els.addForm.addEventListener('submit', submitAdd);
  els.addUrls.addEventListener('input', updateFilenameState);
  els.addUrls.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      els.addForm.requestSubmit();
    }
  });
  els.pasteUrl.addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        toast('剪贴板是空的', 'info');
        return;
      }
      els.addUrls.value = text.trim();
      updateFilenameState();
      els.addUrls.focus();
    } catch {
      toast('无法读取剪贴板，请手动粘贴', 'error');
    }
  });

  els.settingsForm.addEventListener('submit', submitSettings);
  els.toggleSettingKey.addEventListener('click', () => {
    const show = els.settingKey.type === 'password';
    els.settingKey.type = show ? 'text' : 'password';
    els.toggleSettingKey.innerHTML = icon(show ? 'eye-off' : 'eye');
  });
  els.copySettingKey.addEventListener('click', async () => {
    await copyText(state.token);
    toast('API 密钥已复制', 'success');
  });

  els.tokenForm.addEventListener('submit', submitToken);
  els.apiDialog.addEventListener('close', () => {
    state.apiKeyVisible = false;
  });

  els.taskList.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const card = button.closest('.task');
    if (!card) return;
    event.stopPropagation();
    performAction(card.dataset.id, button.dataset.action, button);
  });

  els.menu.addEventListener('click', (event) => {
    const button = event.target.closest('[data-menu]');
    if (!button) return;
    handleMenuAction(button.dataset.menu);
  });

  document.addEventListener('click', (event) => {
    if (els.menu.hidden) return;
    if (els.menu.contains(event.target)) return;
    if (event.target.closest('[data-action="menu"]')) return;
    closeTaskMenu();
  });
  window.addEventListener('scroll', closeTaskMenu, true);
  window.addEventListener('resize', closeTaskMenu);

  els.confirmOk.addEventListener('click', () => {
    finishConfirm({
      deleteFile: !els.confirmDeleteRow.hidden && els.confirmDeleteFile.checked,
    });
  });
  els.confirmDialog.addEventListener('close', () => {
    if (state.confirm) finishConfirm(false);
  });

  $$('[data-close]').forEach((button) => {
    button.addEventListener('click', () => {
      const dialog = document.getElementById(button.dataset.close);
      if (dialog?.open) dialog.close();
    });
  });

  $$('dialog.modal').forEach((dialog) => {
    dialog.addEventListener('click', (event) => {
      if (event.target !== dialog) return;
      if (dialog.id === 'token-dialog' && !state.authenticated) return;
      dialog.close();
    });
    dialog.addEventListener('cancel', (event) => {
      if (dialog.id === 'token-dialog' && !state.authenticated) event.preventDefault();
    });
  });

  $$('.code-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.codeLang = tab.dataset.lang;
      renderExample();
    });
  });
  els.copyExample.addEventListener('click', async () => {
    await copyText(els.exampleCode.textContent);
    toast('示例代码已复制', 'success');
  });
  $('#copy-api-key').addEventListener('click', async () => {
    await copyText(state.token);
    toast('API 密钥已复制', 'success');
  });
  $('#toggle-api-key').addEventListener('click', () => {
    state.apiKeyVisible = !state.apiKeyVisible;
    updateApiKeyIcon();
  });
  $$('[data-copy-target]').forEach((button) => {
    button.addEventListener('click', async () => {
      const target = document.getElementById(button.dataset.copyTarget);
      await copyText(target?.textContent || '');
      toast('已复制', 'success');
    });
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeTaskMenu();
      showDrop(false);
      return;
    }
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (isTypingTarget(event.target)) return;
    if (event.key.toLowerCase() === 'n') {
      event.preventDefault();
      openAdd();
    } else if (event.key === '/') {
      event.preventDefault();
      els.searchInput.focus();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.authenticated && !state.connected) {
      connectStream();
      refreshAll({ silent: true }).catch(() => {});
    }
  });

  bindDropzone();
}

function setFilter(filter) {
  if (!FILTERS[filter]) return;
  state.filter = filter;
  $$('.nav-item').forEach((item) => {
    item.classList.toggle('is-active', item.dataset.filter === filter);
  });
  renderAll();
}

function isTypingTarget(target) {
  if (!target) return false;
  const tag = target.tagName?.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
}

/**
 * Support deep links such as `/?dialog=add&url=https://example.com/file.zip`.
 */
function openDeepLinkedDialog() {
  const params = new URLSearchParams(location.search);
  const dialog = params.get('dialog');
  const url = params.get('url') || '';
  if (!dialog) return;
  if (dialog === 'add') openAdd(url);
  else if (dialog === 'settings') openSettings();
  else if (dialog === 'api') openApiDialog();
  if (params.has('dialog')) {
    const clean = new URL(location.href);
    clean.searchParams.delete('dialog');
    clean.searchParams.delete('url');
    history.replaceState(null, '', clean.pathname + clean.search + clean.hash);
  }
}

boot();
