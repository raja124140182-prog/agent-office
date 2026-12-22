'use strict';

const defaultStore = require('./store');

/**
 * LLMClient — klien LLM (Ollama / OpenAI-compatible) dengan pacing, retry,
 * backoff, deteksi rate-limit/429, dan fallback model otomatis.
 */
class LLMClient {
  constructor(store = defaultStore) {
    this.store = store;
    this._paceChain = Promise.resolve();
    this._lastCallAt = 0;
    this._cooldowns = new Map(); // model -> timestamp(ms) sampai kapan di-skip
    this._inflight = 0;
    this._inflightByModel = new Map();
    this._waiters = [];
  }

  /* ---------- limiter konkurensi ---------- */
  _limits() {
    const s = this.store.get().settings || {};
    return {
      global: Math.max(1, Math.min(3, Number(s.llmMaxConcurrent) || 2)),
      perModel: Math.max(1, Math.min(2, Number(s.llmMaxConcurrentPerModel) || 1)),
    };
  }

  _canRun(model) {
    const lim = this._limits();
    if (this._inflight >= lim.global) return false;
    const m = String(model || '').trim();
    if (m && (this._inflightByModel.get(m) || 0) >= lim.perModel) return false;
    return true;
  }

  _drainWaiters() {
    for (let i = 0; i < this._waiters.length; i++) {
      const w = this._waiters[i];
      if (this._canRun(w.model)) {
        this._waiters.splice(i, 1);
        w.resolve();
        return;
      }
    }
  }

  async _acquireSlot(model) {
    const m = String(model || '').trim();
    if (!this._canRun(m)) {
      await new Promise((resolve) => this._waiters.push({ model: m, resolve }));
    }
    this._inflight++;
    if (m) this._inflightByModel.set(m, (this._inflightByModel.get(m) || 0) + 1);
    return () => {
      this._inflight = Math.max(0, this._inflight - 1);
      if (m) {
        const n = (this._inflightByModel.get(m) || 1) - 1;
        if (n <= 0) this._inflightByModel.delete(m); else this._inflightByModel.set(m, n);
      }
      this._drainWaiters();
    };
  }

  /* ---------- cooldown per model ---------- */
  cooldownRemainingMs(model) {
    const until = this._cooldowns.get(String(model || '').trim());
    if (!until) return 0;
    const left = until - Date.now();
    if (left <= 0) { this._cooldowns.delete(String(model || '').trim()); return 0; }
    return left;
  }

  isInCooldown(model) {
    return this.cooldownRemainingMs(model) > 0;
  }

  markCooldown(model, err) {
    const key = String(model || '').trim();
    if (!key) return 0;
    const status = Number(err?.status) || 0;
    const rate = !!err?.rateLimit || status === 429;
    // 5-15 menit: rate-limit/quota lebih lama, error lain lebih pendek.
    const base = rate ? 10 * 60 * 1000 : 5 * 60 * 1000;
    const extra = rate ? 5 * 60 * 1000 : 2 * 60 * 1000;
    const ms = Math.round(base + Math.random() * extra);
    this._cooldowns.set(key, Date.now() + ms);
    return ms;
  }

  /* ---------- util ---------- */
  sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  normalizeModels(list) {
    const out = [];
    const seen = new Set();
    for (const m of (list || [])) {
      const v = String(m || '').trim();
      if (!v || seen.has(v)) continue;
      seen.add(v);
      out.push(v);
    }
    return out;
  }

  parseRetryAfter(value) {
    if (value == null) return null;
    const s = String(value).trim();
    if (!s) return null;
    const n = Number(s);
    if (Number.isFinite(n) && n >= 0) return Math.min(120000, n * 1000);
    const t = Date.parse(s);
    if (Number.isFinite(t)) {
      const ms = t - Date.now();
      return ms > 0 ? Math.min(120000, ms) : 0;
    }
    return null;
  }

  errorText(err) {
    if (!err) return '';
    return [err.message, err.bodyText, err.cause?.message].filter(Boolean).join(' | ');
  }

  isRateLimitLike(status, text) {
    if (status === 429) return true;
    return /rate.?limit|too many requests|free.?usage.?limit|quota|insufficient.?quota|exceeded/i.test(String(text || ''));
  }

  isRetryableLike(status, text, err) {
    // 429: jangan retry penuh pada model yang sama (langsung fallback).
    if (Number(status) === 429 || this.isRateLimitLike(status, text)) return false;
    if (status != null && [408, 409, 425, 500, 502, 503, 504].includes(Number(status))) return true;
    const msg = `${String(text || '')} ${this.errorText(err)}`.toLowerCase();
    return /timeout|timed out|aborted|network|fetch failed|econnreset|econnrefused|etimedout|enotfound|eai_again|socket hang up|temporarily unavailable|service unavailable|bad gateway|gateway timeout/i.test(msg);
  }

  async withPace(minIntervalMs) {
    const gap = Math.max(0, Number(minIntervalMs) || 0);
    if (!gap) return;
    this._paceChain = this._paceChain.then(async () => {
      const wait = Math.max(0, this._lastCallAt + gap - Date.now());
      if (wait > 0) await this.sleep(wait);
      this._lastCallAt = Date.now();
    }).catch(() => { this._lastCallAt = Date.now(); });
    await this._paceChain;
  }

  /* ---------- provider/config ---------- */
  provider(s = this.store.get().settings) {
    const p = String(s.llmProvider || '').toLowerCase();
    if (p === 'openai') return 'openai';
    if (!p || p === 'auto') {
      const u = String(s.ollamaUrl || '').toLowerCase();
      if (/:(20128|3000|4000|8080)\b/.test(u) || /\/v1\/?$/.test(u) || /9router/.test(u)) return 'openai';
    }
    return 'ollama';
  }

  baseUrl(s = this.store.get().settings) {
    return String(s.ollamaUrl || 'http://127.0.0.1:11434').replace(/\/$/, '');
  }

  headers(s = this.store.get().settings) {
    const h = { 'Content-Type': 'application/json' };
    const key = String(s.llmApiKey || '').trim();
    if (key) h.Authorization = 'Bearer ' + key;
    return h;
  }

  /* ---------- request + retry ---------- */
  async requestOnce(pathname, body, timeoutMs = 120000, settings = this.store.get().settings) {
    const base = this.baseUrl(settings);
    let res;
    try {
      res = await fetch(base + pathname, {
        method: 'POST',
        headers: this.headers(settings),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const e = new Error(`LLM request gagal: ${err.message || err}`);
      e.cause = err;
      e.retryable = this.isRetryableLike(null, '', err);
      e.rateLimit = this.isRateLimitLike(null, this.errorText(err));
      throw e;
    }
    const text = await res.text().catch(() => '');
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = null; }
    }
    if (!res.ok) {
      const detail = (text || res.statusText || '').slice(0, 400);
      const e = new Error(`LLM HTTP ${res.status}: ${detail}`);
      e.status = res.status;
      e.bodyText = text;
      e.retryAfterMs = this.parseRetryAfter(res.headers?.get?.('retry-after'));
      e.rateLimit = this.isRateLimitLike(res.status, text);
      e.retryable = this.isRetryableLike(res.status, text, e);
      throw e;
    }
    return data != null ? data : {};
  }

  async request(pathname, body, timeoutMs = 120000) {
    const settings = this.store.get().settings;
    const maxRetries = Math.max(0, Number(settings.llmMaxRetries) || 0);
    const baseMs = Math.max(250, Number(settings.llmRetryBaseMs) || 2000);
    const maxMs = Math.max(baseMs, Number(settings.llmRetryMaxMs) || 30000);
    let lastErr;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        await this.withPace(settings.llmMinIntervalMs);
        return await this.requestOnce(pathname, body, timeoutMs, settings);
      } catch (err) {
        lastErr = err;
        // 429/rate-limit: langsung pindah model (tanpa retry penuh pada model sama).
        if (err.rateLimit || Number(err.status) === 429) break;
        const canRetry = attempt < maxRetries && err.retryable;
        if (!canRetry) break;
        let wait = err.retryAfterMs != null ? err.retryAfterMs : Math.min(maxMs, baseMs * Math.pow(2, attempt));
        wait = Math.max(250, Math.min(maxMs, Math.round(wait * (0.7 + Math.random() * 0.6))));
        console.warn(`[ollama] percobaan ${attempt + 1}/${maxRetries + 1} gagal (${err.message}). coba lagi dalam ${wait}ms`);
        await this.sleep(wait);
      }
    }
    throw lastErr;
  }

  /* ---------- chat ---------- */
  buildBody(providerName, messages, { model, format, temperature = 0.35, options: extraOptions = {}, settings } = {}) {
    if (providerName === 'openai') {
      const body = { model: model || settings.model, messages, stream: false, temperature };
      const maxTokens = Number(extraOptions.num_predict);
      if (Number.isFinite(maxTokens) && maxTokens > 0) body.max_tokens = maxTokens;
      if (format === 'json') body.response_format = { type: 'json_object' };
      return body;
    }
    const options = {
      temperature,
      num_predict: 1600,
      num_ctx: Math.max(512, Number(settings.numCtx) || 4096),
      ...(Number(settings.numThread) > 0 ? { num_thread: Number(settings.numThread) } : {}),
      ...(Number(settings.numGpu) >= 0 ? { num_gpu: Number(settings.numGpu) } : {}),
      ...extraOptions,
    };
    const body = { model: model || settings.model, messages, stream: false, options };
    if (format) body.format = format;
    return body;
  }

  extractContent(data, providerName) {
    if (providerName === 'openai') {
      const choice = data?.choices?.[0]?.message;
      const content = typeof choice?.content === 'string'
        ? choice.content
        : Array.isArray(choice?.content)
          ? choice.content.map((p) => (p && p.type === 'text' ? p.text : '')).join('')
          : '';
      return String(content || '').trim();
    }
    return (data.message?.content || '').trim();
  }

  async chatOnce(messages, opts, settings, providerName, model) {
    const pathname = providerName === 'openai' ? '/v1/chat/completions' : '/api/chat';
    const body = this.buildBody(providerName, messages, { ...opts, model, settings });
    const release = await this._acquireSlot(model);
    let data;
    try {
      data = await this.request(pathname, body, opts.timeoutMs);
    } finally {
      release();
    }
    const content = this.extractContent(data, providerName);
    if (!String(content || '').trim()) {
      const e = new Error(`LLM respons kosong dari model ${model || '(unknown)'}`);
      e.emptyResponse = true;
      e.retryable = false;
      throw e;
    }
    return content;
  }

  shouldTryFallback(err) {
    if (!err) return false;
    if (err.rateLimit) return true;
    const status = Number(err.status);
    // Fallback untuk 400/401/404/410/429/500/503 dan error model/protokol/empty response.
    if ([400, 401, 404, 410, 429, 500, 502, 503, 504].includes(status)) return true;
    if (err.emptyResponse) return true;
    return /rate.?limit|too many requests|free.?usage.?limit|quota|insufficient.?quota|exceeded|overloaded|model.?not.?found|unavailable|unsupported|invalid.?model|service.?info.?not.?found|protocol.?unsupported|empty.?response/i.test(this.errorText(err));
  }

  async chat(messages, { model, format, temperature = 0.35, timeoutMs, options: extraOptions = {} } = {}) {
    const settings = this.store.get().settings;
    const providerName = this.provider(settings);
    const primary = String(model || settings.model || '').trim();
    const fallbacks = this.normalizeModels(settings.fallbackModels).filter((m) => m !== primary);
    const candidates = primary ? [primary, ...fallbacks] : fallbacks.slice();
    if (!candidates.length) throw new Error('Model LLM belum dikonfigurasi.');

    let lastErr = null;
    let tried = 0;
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      const remain = this.cooldownRemainingMs(candidate);
      if (remain > 0) {
        console.warn(`[ollama] lewati ${candidate} (cooldown ${Math.ceil(remain / 1000)}s)`);
        continue;
      }
      try {
        if (tried > 0) {
          const msg = `LLM dialihkan ke model cadangan: ${candidate} (sebelumnya gagal: ${(lastErr?.message || 'error').slice(0, 180)})`;
          console.warn('[ollama]', msg);
          try { this.store.activity(msg, 'info', 'nova'); } catch { /* abaikan */ }
        }
        tried++;
        return await this.chatOnce(messages, { model: candidate, format, temperature, timeoutMs, options: extraOptions }, settings, providerName, candidate);
      } catch (err) {
        lastErr = err;
        const cd = this.markCooldown(candidate, err);
        const hasNext = candidates.slice(i + 1).some((m) => !this.isInCooldown(m));
        console.warn(`[ollama] model ${candidate} gagal (${err.message}); cooldown ${Math.ceil(cd / 1000)}s`);
        if (!(hasNext && this.shouldTryFallback(err))) {
          // bila tidak ada kandidat berikutnya yang sehat, jangan lempar terlalu dini jika masih ada kandidat cooldown? 
          // (semua sisa cooldown) -> lempar error terakhir.
          if (!hasNext) throw err;
          throw err;
        }
        // lanjut ke kandidat berikutnya
      }
    }
    if (lastErr) throw lastErr;
    throw new Error('Semua model LLM gagal merespons atau sedang cooldown.');
  }

  /* ---------- status ---------- */
  async status() {
    const s = this.store.get().settings;
    const base = this.baseUrl(s);
    try {
      if (this.provider(s) === 'openai') {
        const res = await fetch(base + '/v1/models', {
          headers: this.headers(s),
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) return { ok: false, models: [], error: `HTTP ${res.status}`, provider: 'openai' };
        const data = await res.json();
        const models = (data?.data || data?.models || [])
          .map((m) => m.id || m.name || m.model)
          .filter(Boolean);
        return { ok: true, models, provider: 'openai' };
      }
      const res = await fetch(base + '/api/tags', { signal: AbortSignal.timeout(3000) });
      if (!res.ok) return { ok: false, models: [], error: `HTTP ${res.status}`, provider: 'ollama' };
      const data = await res.json();
      return { ok: true, models: (data.models || []).map((m) => m.name || m.model).filter(Boolean), provider: 'ollama' };
    } catch (err) {
      return { ok: false, models: [], error: err.message };
    }
  }

  /* ---------- helpers ---------- */
  parseJson(text) {
    if (!text) return null;
    const cleaned = text
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
    try { return JSON.parse(cleaned); } catch { /* lanjut */ }
    const first = cleaned.indexOf('{');
    const last = cleaned.lastIndexOf('}');
    if (first >= 0 && last > first) {
      try { return JSON.parse(cleaned.slice(first, last + 1)); } catch { /* abaikan */ }
    }
    return null;
  }
}

const client = new LLMClient(defaultStore);

module.exports = client;
module.exports.LLMClient = LLMClient;
module.exports.chat = client.chat.bind(client);
module.exports.status = client.status.bind(client);
module.exports.parseJson = client.parseJson.bind(client);
module.exports.request = client.request.bind(client);
module.exports.provider = client.provider.bind(client);
