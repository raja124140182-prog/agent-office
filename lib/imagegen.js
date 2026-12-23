'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

/**
 * ImageGen — generator gambar berbasis provider LUAR (server-side), bukan lokal.
 *
 * Tujuan: meringankan perangkat pengguna. Renderer lokal (Stable Diffusion /
 * CPU / render_image.py) TIDAK lagi menjadi jalur utama; bila diaktifkan manual
 * lewat settings.imageLocalEnabled = true barulah jalur lokal boleh dipakai.
 *
 * Provider (semua gratis, tanpa metode pembayaran):
 *  - cloudflare : Cloudflare Workers AI free tier (10.000 Neuron/hari, model
 *                 @cf/black-forest-labs/flux-1-schnell = 4,80 Neuron/tile +
 *                 9,60 Neuron/step). Kredensial diambil read-only dari database
 *                 9router lokal bila settings.cloudflareApiToken/AccountId kosong.
 *  - pollinations: Pollinations image API (image.pollinations.ai) tanpa API key,
 *                 1 gambar / 45 detik per IP, skala maks 768x768.
 *
 * Bila semua provider gagal -> error jelas. Tidak ada fallback diam-diam ke lokal.
 */

const CF_MODEL = '@cf/black-forest-labs/flux-1-schnell';
const CF_DEFAULT_TIMEOUT_MS = 60_000;
const POLL_DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_ORDER = ['cloudflare', 'pollinations'];

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

/** Error yang membawa kode HTTP & provider agar pemanggil bisa memutuskan fallback. */
class ProviderError extends Error {
  constructor(message, { provider, status = 0, timeout = false, rateLimited = false, retryAfterMs = 0 } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.provider = provider;
    this.status = status;
    this.timeout = timeout;
    this.rateLimited = rateLimited || status === 429;
    this.retryAfterMs = retryAfterMs;
  }
}

function isQuotaOrRate(status, text) {
  const s = String(status || 0);
  if (s === '429' || s === '402' || s === '403') return true;
  return /neuron|quota|rate.?limit|too many requests|capacity|billing|credit|unauthori[sz]ed|exceeded/i.test(String(text || ''));
}

function parseRetryAfter(value) {
  if (!value) return 0;
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return Math.round(n * 1000);
  const t = Date.parse(value);
  if (Number.isFinite(t)) return Math.max(0, t - Date.now());
  return 0;
}

function looksLikeImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 64) return false;
  const b = buf;
  // PNG / JPEG / WEBP / GIF / SVG
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return true;
  if (b[0] === 0xff && b[1] === 0xd8) return true;
  if (b.slice(0, 4).toString('ascii') === 'RIFF' && b.slice(8, 12).toString('ascii') === 'WEBP') return true;
  if (b.slice(0, 3).toString('ascii') === 'GIF') return true;
  const head = b.slice(0, 200).toString('utf8').trim().toLowerCase();
  if (head.startsWith('<svg') || head.startsWith('<?xml')) return true;
  return false;
}

function detectExt(buf, fallback = '.png') {
  if (!Buffer.isBuffer(buf)) return fallback;
  if (buf[0] === 0x89 && buf[1] === 0x50) return '.png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return '.jpg';
  if (buf.slice(0, 4).toString('ascii') === 'RIFF') return '.webp';
  if (buf.slice(0, 3).toString('ascii') === 'GIF') return '.gif';
  const head = buf.slice(0, 200).toString('utf8').trim().toLowerCase();
  if (head.startsWith('<svg') || head.startsWith('<?xml')) return '.svg';
  return fallback;
}

/** Cari database 9router lokal (read-only) untuk mengambil kredensial Cloudflare. */
function find9routerDb() {
  const candidates = [];
  if (process.env.AGENT_OFFICE_9ROUTER_DB) candidates.push(process.env.AGENT_OFFICE_9ROUTER_DB);
  if (process.env.APPDATA) {
    candidates.push(path.join(process.env.APPDATA, '9router', 'db', 'data.sqlite'));
    candidates.push(path.join(process.env.APPDATA, '9router', 'data.sqlite'));
  }
  if (process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, '9router', 'db', 'data.sqlite'));
  candidates.push(path.join(os.homedir(), '.9router', 'db', 'data.sqlite'));
  for (const p of candidates) {
    try { if (p && fs.existsSync(p)) return p; } catch { /* ignore */ }
  }
  return null;
}

/**
 * Ambil kredensial Cloudflare dari DB 9router (read-only). Tidak pernah
 * mengembalikan nilai ke UI/log; hanya dipakai internal untuk request.
 * Hasil di-cache singkat agar /api/status tidak membuka SQLite tiap request.
 */
let _cfCache = { at: 0, value: null };
const CF_CACHE_TTL_MS = 60_000;

function readCloudflareFrom9router({ useCache = true } = {}) {
  if (useCache && _cfCache.at && (Date.now() - _cfCache.at) < CF_CACHE_TTL_MS) return _cfCache.value;
  let value = null;
  try {
    const dbPath = find9routerDb();
    if (!dbPath) { _cfCache = { at: Date.now(), value: null }; return null; }
    // node:sqlite tersedia di Node >= 22.5; jangan crash di versi lama.
    let DatabaseSync;
    try { ({ DatabaseSync } = require('node:sqlite')); } catch { return null; }
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const row = db.prepare("select data from providerConnections where provider = ? limit 1").get('cloudflare-ai');
      if (row && row.data) {
        const d = JSON.parse(row.data);
        const apiKey = String(d.apiKey || '').trim();
        const accountId = String((d.providerSpecificData && d.providerSpecificData.accountId) || '').trim();
        if (apiKey && accountId) value = { apiKey, accountId };
      }
    } finally {
      try { db.close(); } catch { /* ignore */ }
    }
  } catch {
    value = null;
  }
  _cfCache = { at: Date.now(), value };
  return value;
}

class ImageGen {
  constructor(store, options = {}) {
    this.store = store;
    this.fetchImpl = options.fetch || ((...a) => fetch(...a));
    this._cfCreds = null;
  }

  settings() {
    return (this.store.get().settings) || {};
  }

  /**
   * Urutan provider yang akan dicoba. `imageProvider` bisa:
   *  - 'auto' (default): cloudflare lalu pollinations
   *  - 'cloudflare' / 'pollinations': utamakan itu, sisanya cadangan
   */
  providerOrder(settings = this.settings()) {
    const pref = String(settings.imageProvider || 'auto').trim().toLowerCase();
    const list = [];
    if (pref === 'cloudflare') list.push('cloudflare', 'pollinations');
    else if (pref === 'pollinations') list.push('pollinations', 'cloudflare');
    else list.push(...DEFAULT_ORDER);
    return list;
  }

  cloudflareCredentials() {
    const s = this.settings();
    const key = String(s.cloudflareApiToken || '').trim();
    const acct = String(s.cloudflareAccountId || '').trim();
    if (key && acct) return { apiKey: key, accountId: acct, source: 'settings' };
    if (this._cfCreds) return this._cfCreds;
    const from9 = readCloudflareFrom9router();
    if (from9) {
      this._cfCreds = { ...from9, source: '9router' };
      return this._cfCreds;
    }
    return null;
  }

  /** Status publik (tanpa secret) untuk ditampilkan di UI / /api/status. */
  describe() {
    const s = this.settings();
    const cf = this.cloudflareCredentials();
    return {
      provider: String(s.imageProvider || 'auto'),
      localEnabled: !!s.imageLocalEnabled,
      localPrimary: false,
      order: this.providerOrder(s),
      cloudflareConfigured: !!cf,
      cloudflareSource: cf ? cf.source : null,
      cloudflareModel: CF_MODEL,
      pollinationsKeyless: true,
      limits: {
        cloudflare: '10.000 Neuron/hari gratis (reset 00:00 UTC); flux-1-schnell = 4,80 Neuron/tile 512x512 + 9,60 Neuron/step',
        pollinations: 'Tanpa API key; 1 gambar / 45 detik per IP; skala maks 768x768',
      },
    };
  }

  /* --------------------------- Provider: Cloudflare --------------------------- */

  async generateCloudflare(prompt, { timeoutMs = CF_DEFAULT_TIMEOUT_MS, steps = 4 } = {}) {
    const creds = this.cloudflareCredentials();
    if (!creds) {
      throw new ProviderError('Cloudflare Workers AI belum dikonfigurasi (token/account tidak ditemukan).', { provider: 'cloudflare' });
    }
    const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(creds.accountId)}/ai/run/${CF_MODEL}`;
    const clampedSteps = Math.max(1, Math.min(8, Number(steps) || 4));
    let res;
    try {
      res = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ prompt: String(prompt).slice(0, 2048), steps: clampedSteps }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const timeout = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw new ProviderError(
        timeout ? `Cloudflare Workers AI timeout setelah ${Math.round(timeoutMs / 1000)}s.` : `Cloudflare Workers AI gagal: ${err.message}`,
        { provider: 'cloudflare', timeout }
      );
    }
    let raw;
    try { raw = Buffer.from(await res.arrayBuffer()); } catch { raw = Buffer.alloc(0); }
    if (!res.ok) {
      const text = raw.toString('utf8').slice(0, 400);
      const retryAfterMs = parseRetryAfter(res.headers?.get?.('retry-after'));
      let detail = text;
      try {
        const j = JSON.parse(text);
        const msg = (j.errors && j.errors[0] && j.errors[0].message) || j.error || '';
        if (msg) detail = msg;
      } catch { /* biarkan teks mentah */ }
      throw new ProviderError(`Cloudflare HTTP ${res.status}: ${detail || 'gagal'}`, {
        provider: 'cloudflare', status: res.status, rateLimited: isQuotaOrRate(res.status, text), retryAfterMs,
      });
    }
    let imageBuf = null;
    const ct = String(res.headers?.get?.('content-type') || '').toLowerCase();
    if (ct.startsWith('image/')) {
      imageBuf = raw;
    } else {
      let j;
      try { j = JSON.parse(raw.toString('utf8')); } catch {
        throw new ProviderError('Cloudflare mengembalikan respons tidak valid (bukan JSON/gambar).', { provider: 'cloudflare', status: res.status });
      }
      if (j.success === false) {
        const msg = (j.errors && j.errors[0] && j.errors[0].message) || 'permintaan ditolak';
        throw new ProviderError(`Cloudflare menolak: ${msg}`, { provider: 'cloudflare', status: res.status, rateLimited: isQuotaOrRate(res.status, msg) });
      }
      const b64 = j?.result?.image || j?.image;
      if (!b64 || typeof b64 !== 'string') {
        throw new ProviderError('Cloudflare tidak mengembalikan data gambar.', { provider: 'cloudflare', status: res.status });
      }
      imageBuf = Buffer.from(b64.replace(/^data:image\/\w+;base64,/, ''), 'base64');
    }
    if (!looksLikeImage(imageBuf)) {
      throw new ProviderError('Cloudflare mengembalikan data yang bukan gambar valid.', { provider: 'cloudflare', status: res.status });
    }
    return { buffer: imageBuf, ext: detectExt(imageBuf, '.jpg'), model: CF_MODEL, provider: 'cloudflare' };
  }

  /* -------------------------- Provider: Pollinations ------------------------- */

  async generatePollinations(prompt, { timeoutMs = POLL_DEFAULT_TIMEOUT_MS, width, height } = {}) {
    const w = Math.max(64, Math.min(768, Number(width) || 768));
    const h = Math.max(64, Math.min(768, Number(height) || 768));
    const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(String(prompt).slice(0, 1200))}`
      + `?width=${w}&height=${h}&nologo=true&seed=${Math.floor(Math.random() * 1e9)}`;
    let res;
    try {
      res = await this.fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'image/*' },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const timeout = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw new ProviderError(
        timeout ? `Pollinations timeout setelah ${Math.round(timeoutMs / 1000)}s.` : `Pollinations gagal: ${err.message}`,
        { provider: 'pollinations', timeout }
      );
    }
    let raw;
    try { raw = Buffer.from(await res.arrayBuffer()); } catch { raw = Buffer.alloc(0); }
    if (!res.ok) {
      const text = raw.toString('utf8').slice(0, 400);
      const retryAfterMs = parseRetryAfter(res.headers?.get?.('retry-after'));
      throw new ProviderError(`Pollinations HTTP ${res.status}: ${text || 'gagal'}`, {
        provider: 'pollinations', status: res.status, rateLimited: isQuotaOrRate(res.status, text), retryAfterMs,
      });
    }
    const ct = String(res.headers?.get?.('content-type') || '').toLowerCase();
    if (ct.includes('json') || !looksLikeImage(raw)) {
      throw new ProviderError(`Pollinations mengembalikan respons bukan gambar (content-type: ${ct || 'tidak diketahui'}).`, {
        provider: 'pollinations', status: res.status,
      });
    }
    return { buffer: raw, ext: detectExt(raw, '.jpg'), model: 'sana', provider: 'pollinations' };
  }

  /* -------------------------------- Orchestrator ------------------------------ */

  /**
   * Coba semua provider berurutan sampai ada yang berhasil.
   * Mengembalikan { buffer, ext, provider, model, attempts }.
   * Melempar Error dengan rangkuman semua kegagalan bila semuanya gagal.
   */
  async generate(prompt, options = {}) {
    const settings = this.settings();
    const order = this.providerOrder(settings);
    const attempts = [];
    for (const provider of order) {
      const started = Date.now();
      try {
        let out;
        if (provider === 'cloudflare') {
          out = await this.generateCloudflare(prompt, {
            timeoutMs: options.cloudflareTimeoutMs || Number(settings.imageTimeoutMs) || CF_DEFAULT_TIMEOUT_MS,
            steps: options.steps,
          });
        } else if (provider === 'pollinations') {
          out = await this.generatePollinations(prompt, {
            timeoutMs: options.pollinationsTimeoutMs || Number(settings.imageTimeoutMs) || POLL_DEFAULT_TIMEOUT_MS,
            width: options.width,
            height: options.height,
          });
        } else {
          continue;
        }
        attempts.push({ provider, ok: true, ms: Date.now() - started });
        return { ...out, attempts };
      } catch (err) {
        attempts.push({
          provider, ok: false, ms: Date.now() - started,
          status: err.status || 0, timeout: !!err.timeout, rateLimited: !!err.rateLimited,
          error: String(err.message || err).slice(0, 300),
        });
        if (options.onAttempt) { try { options.onAttempt(attempts[attempts.length - 1]); } catch { /* ignore */ } }
      }
    }
    const summary = attempts.map((a) => `${a.provider}: ${a.error}`).join(' | ');
    const e = new Error(`Semua provider gambar luar gagal. ${summary}`);
    e.attempts = attempts;
    throw e;
  }
}

module.exports = { ImageGen, ProviderError, readCloudflareFrom9router, find9routerDb, CF_MODEL, looksLikeImage, detectExt, parseRetryAfter };
