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
    this._providerCooldowns = new Map(); // prefix provider -> timestamp(ms)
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

  async _acquireSlot(model, timeoutMs = 0) {
    const m = String(model || '').trim();
    if (!this._canRun(m)) {
      const waitMs = Math.max(1000, Number(timeoutMs) || 60000);
      await new Promise((resolve, reject) => {
        const waiter = { model: m, resolve: () => { clearTimeout(timer); resolve(); } };
        const timer = setTimeout(() => {
          const i = this._waiters.indexOf(waiter);
          if (i >= 0) this._waiters.splice(i, 1);
          const e = new Error('LLM antre terlalu lama (slot penuh).');
          e.timeout = true;
          e.retryable = false;
          reject(e);
        }, waitMs);
        if (timer.unref) timer.unref();
        this._waiters.push(waiter);
      });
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
    const key = String(model || '').trim();
    const now = Date.now();
    let left = 0;
    const until = this._cooldowns.get(key);
    if (until) {
      if (until - now > 0) left = Math.max(left, until - now);
      else this._cooldowns.delete(key);
    }
    // Cooldown se-provider (lihat markCooldown): model lain satu akun ikut skip.
    const prefix = key.includes('/') ? key.split('/')[0] : '';
    const pUntil = prefix ? this._providerCooldowns.get(prefix) : null;
    if (pUntil) {
      if (pUntil - now > 0) left = Math.max(left, pUntil - now);
      else this._providerCooldowns.delete(prefix);
    }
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
    // FreeUsageLimit OpenCode (oc/*) adalah limit se-akun, bukan per model:
    // satu 429 berarti model oc/* lain di rantai fallback pasti 429 juga.
    // Dinginkan se-provider supaya fallback langsung lompat ke provider lain.
    // Provider lain (groq/, mistral/, cf/...) limitnya per model, tidak digrup.
    if (rate && key.startsWith('oc/')) {
      this._providerCooldowns.set('oc', Date.now() + ms);
    }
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
      // AbortSignal.timeout -> name 'TimeoutError' (Node 18+) / 'AbortError'.
      const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError'
        || /timeout|timed out|aborted/i.test(String(err?.message || ''));
      if (isTimeout) e.timeout = true;
      e.retryable = this.isRetryableLike(null, '', err) || isTimeout;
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

  async request(pathname, body, timeoutMs = 120000, retryOverride) {
    const settings = this.store.get().settings;
    const maxRetries = retryOverride != null
      ? Math.max(0, Number(retryOverride) || 0)
      : Math.max(0, Number(settings.llmMaxRetries) || 0);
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

  extractFinishReason(data, providerName) {
    if (providerName === 'openai') {
      const reason = data?.choices?.[0]?.finish_reason;
      return String(reason || '').toLowerCase();
    }
    return String(data?.done_reason || (data?.done === true ? 'stop' : '') || '').toLowerCase();
  }

  /**
   * Deteksi keluaran terpotong: finish_reason length/max_tokens ATAU teks
   * berakhir tidak wajar (JSON belum tertutup, tanda baca menggantung, dsb).
   */
  isTruncated(content, finishReason = '', format = '') {
    const reason = String(finishReason || '').toLowerCase();
    if (/length|max_tokens|max_length|token_limit|truncat/.test(reason)) return true;
    return this.looksTruncatedText(content, format);
  }

  looksTruncatedText(text, format = '') {
    const raw = String(text || '');
    const t = raw.trim();
    if (!t) return false;

    // 1) JSON/objek belum tertutup — tetapi JSON yang valid tidak dianggap terpotong
    //    (kurung kurawal di dalam string tidak boleh memicu false positive).
    const opens = (t.match(/[{[]/g) || []).length;
    const closes = (t.match(/[}\]]/g) || []).length;
    const jsonLike = /^[{[]/.test(t) || format === 'json';
    if (jsonLike) {
      let validJson = false;
      try { JSON.parse(t); validJson = true; } catch { /* belum tentu terpotong */ }
      if (validJson) return false;
      if (opens > closes) return true;
    }

    // 2) Code fence belum ditutup.
    if (((t.match(/```/g) || []).length % 2) === 1) return true;

    // 3) Berakhir dengan tanda baca/kata sambung yang menggantung.
    if (/[,;:\-–—(\[{]$/.test(t)) return true;
    if (/\b(?:dan|atau|yang|serta|tetapi|namun|dengan|untuk|karena|the|and|or|with|of|to|in)$/i.test(t)) return true;

    // 4) Baris terakhir membuka kutip yang tidak ditutup (JSON string).
    if (jsonLike) {
      const lastLine = t.split(/\r?\n/).pop() || '';
      const quotes = (lastLine.match(/(?<!\\)"/g) || []).length;
      if (quotes % 2 === 1) return true;
    }
    return false;
  }

  async chatOnce(messages, opts, settings, providerName, model) {
    const pathname = providerName === 'openai' ? '/v1/chat/completions' : '/api/chat';
    const body = this.buildBody(providerName, messages, { ...opts, model, settings });
    const release = await this._acquireSlot(model, opts.timeoutMs);
    let data;
    try {
      data = await this.request(pathname, body, opts.timeoutMs, opts.maxRetries);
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
    const finishReason = this.extractFinishReason(data, providerName);
    return {
      content,
      finishReason,
      truncated: this.isTruncated(content, finishReason, opts.format),
      model: model || settings.model,
    };
  }

  shouldTryFallback(err) {
    if (!err) return false;
    if (err.rateLimit) return true;
    // Timeout/abort: model utama menggantung -> wajib pindah ke model cadangan.
    if (err.timeout) return true;
    const status = Number(err.status);
    // Fallback untuk 400/401/404/410/429/500/503 dan error model/protokol/empty response.
    if ([400, 401, 404, 410, 429, 500, 502, 503, 504].includes(status)) return true;
    if (err.emptyResponse) return true;
    return /rate.?limit|too many requests|free.?usage.?limit|quota|insufficient.?quota|exceeded|overloaded|model.?not.?found|unavailable|unsupported|invalid.?model|service.?info.?not.?found|protocol.?unsupported|empty.?response|timeout|timed out|aborted/i.test(this.errorText(err));
  }

  quotaCooldownMs(candidates = []) {
    const list = this.normalizeModels(candidates);
    if (!list.length) return 0;
    let max = 0;
    for (const m of list) max = Math.max(max, this.cooldownRemainingMs(m));
    return max;
  }

  isQuotaError(err) {
    if (!err) return false;
    if (err.quotaExhausted) return true;
    if (err.rateLimit || Number(err.status) === 429) return true;
    return /rate.?limit|too many requests|free.?usage.?limit|quota|insufficient.?quota|exceeded/i.test(this.errorText(err));
  }

  async chat(messages, { model, format, temperature = 0.35, timeoutMs, options: extraOptions = {}, withMeta = false, totalTimeoutMs, maxCandidates, maxRetries } = {}) {
    const settings = this.store.get().settings;
    const providerName = this.provider(settings);
    const primary = String(model || settings.model || '').trim();
    const fallbacks = this.normalizeModels(settings.fallbackModels).filter((m) => m !== primary);
    let candidates = primary ? [primary, ...fallbacks] : fallbacks.slice();
    // Planning Nova sengaja dibatasi 1 kandidat & tanpa retry berantai agar cepat.
    if (Number.isFinite(Number(maxCandidates)) && Number(maxCandidates) > 0) {
      candidates = candidates.slice(0, Number(maxCandidates));
    }
    if (!candidates.length) throw new Error('Model LLM belum dikonfigurasi.');

    // Anggaran waktu total: rantai fallback (bisa 20+ model) TIDAK boleh
    // menggantung tanpa batas. Per-request tetap dibatasi timeoutMs.
    const perRequestMs = Math.max(1000, Number(timeoutMs) || 60000);
    const budgetMs = Math.max(perRequestMs, Number(totalTimeoutMs) || Math.max(perRequestMs, Number(settings.llmTotalTimeoutMs) || 120000));
    const deadline = Date.now() + budgetMs;

    let lastErr = null;
    let tried = 0;
    let quotaHits = 0;
    const triedLog = []; // { model, provider, ok, error, cooldownMs } — untuk keterangan WAITING_QUOTA
    const providerOf = (m) => String(m || '').includes('/') ? String(m).split('/')[0] : providerName;
    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      const remain = this.cooldownRemainingMs(candidate);
      if (remain > 0) {
        console.warn(`[ollama] lewati ${candidate} (cooldown ${Math.ceil(remain / 1000)}s)`);
        triedLog.push({ model: candidate, provider: providerOf(candidate), ok: false, error: `cooldown ${Math.ceil(remain / 1000)}s` });
        continue;
      }
      const sisa = deadline - Date.now();
      if (sisa <= 250) {
        const e = lastErr || new Error('Batas waktu total LLM habis sebelum semua model cadangan dicoba.');
        e.timeout = true;
        if (triedLog.length) e.tried = triedLog.slice();
        throw e;
      }
      try {
        if (tried > 0) {
          const msg = `LLM dialihkan ke model cadangan: ${candidate} (sebelumnya gagal: ${(lastErr?.message || 'error').slice(0, 180)})`;
          console.warn('[ollama]', msg);
          try { this.store.activity(msg, 'info', 'nova'); } catch { /* abaikan */ }
        }
        tried++;
        const res = await this.chatOnce(messages, { model: candidate, format, temperature, timeoutMs: Math.min(perRequestMs, Math.max(1000, sisa)), options: extraOptions, maxRetries }, settings, providerName, candidate);
        triedLog.push({ model: candidate, provider: providerOf(candidate), ok: true });
        if (withMeta) return { ...res, format, tried: triedLog.slice() };
        return res.content;
      } catch (err) {
        lastErr = err;
        const cd = this.markCooldown(candidate, err);
        const isQuota = this.isQuotaError(err);
        if (isQuota) quotaHits++;
        triedLog.push({ model: candidate, provider: providerOf(candidate), ok: false, error: String(err.message || err).slice(0, 120), cooldownMs: cd });
        const hasNext = candidates.slice(i + 1).some((m) => !this.isInCooldown(m));
        console.warn(`[ollama] model ${candidate} gagal (${err.message}); cooldown ${Math.ceil(cd / 1000)}s`);
        if (!(hasNext && this.shouldTryFallback(err))) {
          if (!hasNext) {
            const allQuota = (tried === 0 && candidates.length > 0) || (quotaHits > 0 && quotaHits >= tried);
            if (allQuota) {
              err.quotaExhausted = true;
              err.cooldownMs = this.quotaCooldownMs(candidates);
            }
            err.tried = triedLog.slice();
            throw err;
          }
          const allQuota = quotaHits > 0 && quotaHits >= tried;
          if (allQuota) { err.quotaExhausted = true; err.cooldownMs = this.quotaCooldownMs(candidates); }
          err.tried = triedLog.slice();
          throw err;
        }
        // lanjut ke kandidat berikutnya
      }
    }
    if (lastErr) {
      const allQuota = (tried === 0 && candidates.length > 0) || (quotaHits > 0 && quotaHits >= tried);
      if (allQuota) { lastErr.quotaExhausted = true; lastErr.cooldownMs = this.quotaCooldownMs(candidates); }
      lastErr.tried = triedLog.slice();
      throw lastErr;
    }
    const err = new Error('Semua model LLM gagal merespons atau sedang cooldown.');
    err.quotaExhausted = true;
    err.cooldownMs = this.quotaCooldownMs(candidates);
    err.tried = triedLog.slice();
    throw err;
  }

  /**
   * Panggil LLM lalu otomatis lanjutkan bila keluarannya terpotong.
   * Mengembalikan { content, truncated, continuations, finishReason, model }.
   * @param {object} opts opsi chat + { maxContinuations, continuationPrompt }
   */
  async chatComplete(messages, opts = {}) {
    const { maxContinuations = 3, continuationPrompt, ...chatOpts } = opts;
    const normalize = (r, format) => {
      if (r && typeof r === 'object' && typeof r.content === 'string') return r;
      const text = String(r ?? '');
      return {
        content: text,
        finishReason: '',
        truncated: this.isTruncated(text, '', format),
        model: chatOpts.model || this.store.get().settings?.model,
        format,
      };
    };
    const first = normalize(await this.chat(messages, { ...chatOpts, withMeta: true }), chatOpts.format || '');
    let content = String(first.content || '');
    let truncated = !!first.truncated;
    let finishReason = first.finishReason || '';
    let model = first.model;
    const format = chatOpts.format || first.format || '';
    let continuations = 0;
    let lastReason = finishReason;
    const seenJoins = [];

    while (truncated && continuations < Math.max(0, Number(maxContinuations) || 0)) {
      continuations++;
      const already = content;
      const tail = already.slice(-900);
      const instruction = continuationPrompt
        || 'Lanjutkan TEPAT dari bagian terakhir jawabanmu di atas. JANGAN mengulang teks yang sudah ada, jangan membuka kalimat baru bila belum selesai, jangan menambah penjelasan pembuka. Langsung sambung kelanjutannya.';
      const convo = [
        ...messages,
        { role: 'assistant', content: already },
        { role: 'user', content: instruction },
      ];
      let next;
      try {
        next = normalize(await this.chat(convo, { ...chatOpts, withMeta: true }), format);
      } catch (err) {
        console.warn('[ollama] lanjutan gagal:', err.message);
        break;
      }
      const pieceRaw = String(next.content || '');
      const piece = this.stripContinuationOverlap(already, pieceRaw, seenJoins);
      if (!piece.trim()) break;
      content = this.joinContinuation(already, piece);
      lastReason = next.finishReason || '';
      model = next.model || model;
      truncated = this.isTruncated(content, lastReason, format);
      if (lastReason && /length|max_tokens|max_length|token_limit|truncat/.test(lastReason)) truncated = true;
      if (!next.truncated && !truncated) break;
    }

    return { content, truncated, finishReason: lastReason, continuations, model };
  }

  /** Buang tumpang-tindih bila model mengulang ekor jawaban sebelum melanjutkan. */
  stripContinuationOverlap(existing, piece, seen = []) {
    let out = String(piece || '');
    // Buang pembuka basa-basi HANYA bila diikuti pemisah (titik dua/koma/strip/baris baru),
    // supaya kata yang memang bagian isi tidak ikut terhapus.
    out = out.replace(/^\s*(?:tentu(?: saja)?|baik(?:lah)?|berikut\s+(?:ini\s+)?(?:lanjutan|kelanjutannya)|lanjutan(?:nya)?)\s*[:,\-–—]\s*/i, '');
    out = out.replace(/^\s*\n+/, '');
    const ex = String(existing || '');
    const tail = ex.slice(-400);
    // Cari potongan awal `out` (>=20 char) yang sudah ada di ekor `existing`.
    const maxProbe = Math.min(out.length, 200);
    for (let len = maxProbe; len >= 20; len--) {
      const probe = out.slice(0, len);
      if (tail.endsWith(probe) || ex.endsWith(probe)) {
        out = out.slice(len);
        break;
      }
    }
    // Hindari mengulang blok yang sudah pernah ditambahkan.
    for (const s of seen) {
      if (s && out.startsWith(s)) { out = out.slice(s.length); break; }
    }
    seen.push(String(piece || '').slice(0, 80));
    return out;
  }

  joinContinuation(existing, piece) {
    const a = String(existing || '');
    const b = String(piece || '');
    if (!a) return b;
    if (!b) return a;
    if (/\s$/.test(a) || /^\s/.test(b)) return a + b;
    // Setelah tanda buka/kutip/strip: sambung langsung tanpa spasi.
    if (/[(\[{"'/]$/.test(a) || /^-$/.test(a)) return a + b;
    // Setelah tanda baca penutup kalimat: butuh spasi sebelum kata berikutnya.
    if (/[.,;:!?)\]}]$/.test(a)) return a + ' ' + b;
    if (/[A-Za-z0-9]$/.test(a) && /[A-Za-z0-9]/.test(b)) {
      // Sambung langsung hanya bila kata terakhir tampak terpotong (<= 2 huruf);
      // selain itu beri spasi agar kata tidak menempel ("dan penutup").
      const lastWord = (a.match(/[A-Za-z0-9]+$/) || [''])[0];
      return lastWord.length <= 2 ? a + b : a + ' ' + b;
    }
    return a + b;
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
module.exports.chatComplete = client.chatComplete.bind(client);
module.exports.isTruncated = client.isTruncated.bind(client);
module.exports.looksTruncatedText = client.looksTruncatedText.bind(client);
module.exports.status = client.status.bind(client);
module.exports.parseJson = client.parseJson.bind(client);
module.exports.request = client.request.bind(client);
module.exports.provider = client.provider.bind(client);
