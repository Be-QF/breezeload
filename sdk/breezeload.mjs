/**
 * Breezeload JavaScript SDK.
 *
 * Works in Node.js 20+ and modern browsers (anything with fetch and
 * ReadableStream). No dependencies.
 *
 * @example
 * import { BreezeloadClient } from 'breezeload/sdk';
 *
 * const client = new BreezeloadClient({
 *   baseUrl: 'http://127.0.0.1:8787',
 *   apiKey: process.env.BREEZELOAD_API_KEY,
 * });
 *
 * const task = await client.add('https://example.com/file.iso', { connections: 8 });
 * await client.waitFor(task.id, { onProgress: (t) => console.log(t.progress) });
 */

export class BreezeloadError extends Error {
  /**
   * @param {string} message
   * @param {{status?:number, code?:string, details?:unknown, body?:unknown}} [options]
   */
  constructor(message, options = {}) {
    super(message);
    this.name = 'BreezeloadError';
    this.status = options.status ?? 0;
    this.code = options.code ?? 'error';
    this.details = options.details;
    this.body = options.body;
  }
}

export class BreezeloadClient {
  /**
   * @param {{
   *   baseUrl?: string,
   *   apiKey?: string,
   *   fetch?: typeof fetch,
   *   timeoutMs?: number,
   * }} [options]
   */
  constructor(options = {}) {
    const env =
      typeof process !== 'undefined' && process.env ? process.env : {};
    const base = options.baseUrl || env.BREEZELOAD_URL || 'http://127.0.0.1:8787';
    this.baseUrl = base.replace(/\/+$/, '');
    this.root = this.baseUrl.endsWith('/api/v1') ? this.baseUrl : `${this.baseUrl}/api/v1`;
    this.apiKey = options.apiKey || env.BREEZELOAD_API_KEY || '';
    this.fetchImpl = options.fetch || globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    if (typeof this.fetchImpl !== 'function') {
      throw new Error('A fetch implementation is required');
    }
  }

  /**
   * @param {string} path
   * @param {Record<string, unknown>} [query]
   */
  url(path, query) {
    const suffix = path.startsWith('/') ? path : `/${path}`;
    const url = new URL(this.root + suffix);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null || value === '') continue;
        url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }

  headers(extra = {}) {
    /** @type {Record<string,string>} */
    const headers = { Accept: 'application/json', ...extra };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    return headers;
  }

  /**
   * @param {string} path
   * @param {{method?:string, body?:unknown, query?:Record<string,unknown>, signal?:AbortSignal}} [options]
   */
  async request(path, options = {}) {
    const { method = 'GET', body, query, signal } = options;
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

    let response;
    try {
      response = await this.fetchImpl(this.url(path, query), {
        method,
        headers: this.headers(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: combined,
      });
    } catch (err) {
      if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
        throw new BreezeloadError('Request to Breezeload timed out', {
          code: 'timeout',
        });
      }
      throw new BreezeloadError(`Could not reach Breezeload: ${err.message}`, {
        code: 'network_error',
      });
    }

    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }

    if (!response.ok) {
      const error = data?.error || {};
      throw new BreezeloadError(error.message || `HTTP ${response.status}`, {
        status: response.status,
        code: error.code || 'http_error',
        details: error.details,
        body: data,
      });
    }
    return data;
  }

  /**
   * Create one download. Also accepts an options object as the first argument.
   * @param {string|Record<string,unknown>} urlOrOptions
   * @param {Record<string,unknown>} [options]
   * @returns {Promise<any>}
   */
  async add(urlOrOptions, options = {}) {
    if (Array.isArray(urlOrOptions)) return this.addMany(urlOrOptions, options);
    const body =
      typeof urlOrOptions === 'string'
        ? { url: urlOrOptions, ...options }
        : { ...urlOrOptions };
    const data = await this.request('/tasks', { method: 'POST', body });
    return data.task || data.tasks?.[0] || data;
  }

  /** Alias for add(). */
  create(urlOrOptions, options = {}) {
    return this.add(urlOrOptions, options);
  }

  /**
   * @param {Array<string|Record<string,unknown>>} urls
   * @param {Record<string,unknown>} [options]
   * @returns {Promise<{tasks:any[], errors:any[]}>}
   */
  async addMany(urls, options = {}) {
    const { filename, ...common } = options;
    const data = await this.request('/tasks', {
      method: 'POST',
      body: { ...common, urls },
    });
    return { tasks: data.tasks || [], errors: data.errors || [] };
  }

  /**
   * @param {{status?:string,q?:string,limit?:number,offset?:number,order?:string}} [query]
   */
  list(query = {}) {
    return this.request('/tasks', { query });
  }

  async get(id) {
    const data = await this.request(`/tasks/${encodeURIComponent(id)}`);
    return data.task;
  }

  async pause(id) {
    const data = await this.request(`/tasks/${encodeURIComponent(id)}/pause`, { method: 'POST' });
    return data.task;
  }

  async resume(id) {
    const data = await this.request(`/tasks/${encodeURIComponent(id)}/resume`, { method: 'POST' });
    return data.task;
  }

  async cancel(id) {
    const data = await this.request(`/tasks/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
    return data.task;
  }

  /**
   * @param {string} id
   * @param {{fresh?:boolean}} [options]
   */
  async retry(id, options = {}) {
    const data = await this.request(`/tasks/${encodeURIComponent(id)}/retry`, {
      method: 'POST',
      body: options.fresh ? { fresh: true } : {},
    });
    return data.task;
  }

  /**
   * @param {string} id
   * @param {{deleteFile?:boolean}} [options]
   */
  async remove(id, options = {}) {
    return this.request(`/tasks/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      query: { deleteFile: options.deleteFile ? '1' : '0' },
    });
  }

  stats() {
    return this.request('/stats');
  }

  config() {
    return this.request('/config');
  }

  updateConfig(patch) {
    return this.request('/config', { method: 'PATCH', body: patch });
  }

  async verify() {
    return this.request('/auth/verify');
  }

  /**
   * Poll until a task reaches a terminal state.
   * @param {string} id
   * @param {{
   *   timeoutMs?: number,
   *   intervalMs?: number,
   *   onProgress?: (task:any)=>void,
   *   throwOnError?: boolean,
   *   signal?: AbortSignal,
   * }} [options]
   */
  async waitFor(id, options = {}) {
    const {
      timeoutMs = 0,
      intervalMs = 500,
      onProgress,
      throwOnError = true,
      signal,
    } = options;
    const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : Infinity;

    for (;;) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (Date.now() > deadline) {
        throw new BreezeloadError(`Timed out waiting for download ${id}`, {
          code: 'wait_timeout',
        });
      }
      const task = await this.get(id);
      if (typeof onProgress === 'function') onProgress(task);
      if (task.status === 'completed') return task;
      if (task.status === 'failed' || task.status === 'canceled') {
        if (!throwOnError) return task;
        throw new BreezeloadError(task.error || `Download ${task.status}`, {
          status: 0,
          code: task.errorCode || task.status,
          details: task,
        });
      }
      await sleep(intervalMs, signal);
    }
  }

  /**
   * Add a URL and wait for completion. Returns the final task.
   * @param {string|Record<string,unknown>} urlOrOptions
   * @param {Record<string,unknown>} [options]
   */
  async download(urlOrOptions, options = {}) {
    const {
      timeoutMs,
      intervalMs,
      onProgress,
      throwOnError,
      signal,
      ...addOptions
    } = options;
    const task = await this.add(urlOrOptions, addOptions);
    return this.waitFor(task.id, {
      timeoutMs,
      intervalMs,
      onProgress,
      throwOnError,
      signal,
    });
  }

  /**
   * Iterate server-sent events.
   * @param {{signal?:AbortSignal}} [options]
   * @returns {AsyncGenerator<{event:string, data:any}>}
   */
  async *events(options = {}) {
    const response = await this.fetchImpl(this.url('/events'), {
      headers: this.headers({ Accept: 'text/event-stream' }),
      signal: options.signal,
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new BreezeloadError(`Could not open event stream (HTTP ${response.status})`, {
        status: response.status,
        body: text,
      });
    }
    if (!response.body) throw new BreezeloadError('Event stream had no body', { code: 'no_body' });

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        let index;
        while ((index = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const parsed = parseSse(block);
          if (parsed) yield parsed;
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
}

function parseSse(block) {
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
  let parsed;
  try {
    parsed = JSON.parse(data.join('\n'));
  } catch {
    parsed = data.join('\n');
  }
  return { event, data: parsed };
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export default BreezeloadClient;
