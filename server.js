'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const store = require('./lib/store');
const engine = require('./lib/engine');
const ollama = require('./lib/ollama');
const tools = require('./lib/tools');
const { ImageGen } = require('./lib/imagegen');
const { validatePublicInput } = require('./lib/public-input');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * AgentOfficeServer — HTTP server, REST API, SSE, dan static file serving.
 */
class AgentOfficeServer {
  constructor(options = {}) {
    this.port = Number(options.port || process.env.PORT || 3100);
    this.host = options.host || process.env.HOST || '127.0.0.1';
    this.publicDir = path.join(store.ROOT, 'public');
    this.clients = new Set();
    this.server = null;
    this._tickTimer = null;
    this._heartbeatTimer = null;
  }

  /* ---------------------------- HTTP helpers ---------------------------- */
  send(res, status, body, type = 'application/json; charset=utf-8', extraHeaders = {}) {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...extraHeaders });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  }

  sseSend(event, data) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data ?? null)}\n\n`;
    for (const res of this.clients) {
      try { res.write(payload); } catch { this.clients.delete(res); }
    }
  }

  sendState() { this.sseSend('state', this.sanitizeState()); }

  readBody(req, maxBytes = 2_000_000) {
    return new Promise((resolve, reject) => {
      let data = '';
      req.on('data', (chunk) => {
        data += chunk;
        if (data.length > maxBytes) { reject(new Error('Body terlalu besar')); req.destroy(); }
      });
      req.on('end', () => {
        if (!data) return resolve({});
        try { resolve(JSON.parse(data)); } catch { reject(new Error('JSON tidak valid')); }
      });
      req.on('error', reject);
    });
  }

  /* ------------------------- Auth & Host guards ------------------------- */
  static normalizeHostname(raw) {
    let h = String(raw || '').trim().toLowerCase();
    if (!h) return '';
    if (h.startsWith('[')) {
      const end = h.indexOf(']');
      return end > 0 ? h.slice(1, end) : '';
    }
    // "host:port" (satu titik dua) -> ambil host; IPv6 tanpa kurung dibiarkan utuh.
    const first = h.indexOf(':');
    if (first >= 0 && h.indexOf(':', first + 1) < 0) h = h.slice(0, first);
    return h;
  }

  isLoopbackHostname(name) {
    const h = AgentOfficeServer.normalizeHostname(name);
    if (!h) return false;
    if (h === 'localhost' || h === '::1') return true;
    return /^127(?:\.\d{1,3}){3}$/.test(h);
  }

  isLoopbackBindHost() {
    return this.isLoopbackHostname(this.host);
  }

  // Daftar Host yang boleh dipakai (menutup DNS rebinding).
  allowedHostnames() {
    const set = new Set(['127.0.0.1', 'localhost', '::1']);
    const extra = String(process.env.AGENT_OFFICE_ALLOWED_HOSTS || '')
      .split(/[,\s]+/)
      .map((x) => AgentOfficeServer.normalizeHostname(x))
      .filter(Boolean);
    for (const h of extra) set.add(h);
    const bind = AgentOfficeServer.normalizeHostname(this.host);
    // Host bind spesifik (bukan wildcard) boleh dipakai sebagai Host header.
    if (bind && bind !== '0.0.0.0' && bind !== '::' && bind !== '*') set.add(bind);
    return set;
  }

  isAllowedHost(req) {
    const name = AgentOfficeServer.normalizeHostname(req && req.headers ? req.headers.host : '');
    if (!name) return false;
    return this.allowedHostnames().has(name);
  }

  // Loopback dilihat dari alamat soket (bukan dari Origin/Referer yang bisa dipalsukan).
  isLoopbackRequest(req) {
    const raw = String((req && req.socket && req.socket.remoteAddress) || '').toLowerCase();
    if (!raw) return false;
    const addr = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
    return addr === '::1' || /^127(?:\.\d{1,3}){3}$/.test(addr);
  }

  getApiToken() {
    // Token dari environment (operator) mengalahkan token di state.
    const fromEnv = String(process.env.AGENT_OFFICE_API_TOKEN || '').trim();
    if (fromEnv) return fromEnv;
    return String((store.get().settings || {}).apiToken || '').trim();
  }

  ensureApiToken() {
    const existing = this.getApiToken();
    if (existing) return existing;
    const token = crypto.randomBytes(24).toString('hex');
    store.update((st) => { st.settings.apiToken = token; });
    return token;
  }

  sessionCookie(token) {
    return `ao_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/`;
  }

  parseCookies(req) {
    const out = {};
    const raw = String((req && req.headers && req.headers.cookie) || '');
    for (const part of raw.split(';')) {
      const i = part.indexOf('=');
      if (i < 0) continue;
      const k = part.slice(0, i).trim();
      if (!k) continue;
      const v = part.slice(i + 1).trim();
      try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
    }
    return out;
  }

  tokensEqual(a, b) {
    const ba = Buffer.from(String(a || ''), 'utf8');
    const bb = Buffer.from(String(b || ''), 'utf8');
    if (!ba.length || ba.length !== bb.length) return false;
    try { return crypto.timingSafeEqual(ba, bb); } catch { return false; }
  }

  /**
   * Token yang dikirim klien:
   * - header x-agent-office-token (semua method; wajib untuk mutasi)
   * - cookie HttpOnly SameSite=Strict `ao_session` (hanya GET/HEAD: EventSource, <img>, unduhan)
   * Token TIDAK diterima lewat query string agar tidak bocor ke riwayat/log.
   */
  givenToken(req, method) {
    const m = String(method || req.method || 'GET').toUpperCase();
    const header = String((req.headers && req.headers['x-agent-office-token']) || '').trim();
    if (header) return header;
    if (m === 'GET' || m === 'HEAD') {
      const cookie = this.parseCookies(req).ao_session;
      if (cookie) return String(cookie).trim();
    }
    return '';
  }

  authorize(req, method) {
    const m = String(method || req.method || 'GET').toUpperCase();
    // Origin hanya pertahanan tambahan (bukan bukti autentikasi).
    if (m !== 'GET' && m !== 'HEAD') {
      const origin = String((req.headers && req.headers.origin) || '').trim();
      if (origin && !this.isSameOrigin(req)) {
        return { ok: false, status: 403, reason: 'Origin tidak sesuai Host.' };
      }
    }
    const token = this.getApiToken();
    if (!token) return { ok: false, status: 401, reason: 'Token API belum dikonfigurasi di server.' };
    const given = this.givenToken(req, m);
    if (!given) return { ok: false, status: 401, reason: 'Token API diperlukan untuk semua endpoint /api/*.' };
    if (!this.tokensEqual(given, token)) return { ok: false, status: 403, reason: 'Token API tidak valid.' };
    return { ok: true, actor: 'authenticated-api-operator' };
  }

  serveStatic(req, res, urlPath) {
    const rel = decodeURIComponent(urlPath === '/' ? '/index.html' : urlPath);
    const target = path.resolve(this.publicDir, '.' + rel);
    if (!target.startsWith(this.publicDir + path.sep) && target !== this.publicDir) {
      return this.send(res, 403, 'Forbidden', 'text/plain');
    }
    fs.readFile(target, (err, buf) => {
      if (err) return this.send(res, 404, 'Not found', 'text/plain');
      const ext = path.extname(target).toLowerCase();
      // Halaman UI: hanya request loopback yang mendapat token tersuntik + cookie sesi.
      if (ext === '.html' && this.isLoopbackRequest(req)) {
        const token = this.ensureApiToken();
        return this.send(res, 200, this.injectToken(buf.toString('utf8'), token), MIME['.html'], {
          'Set-Cookie': this.sessionCookie(token),
        });
      }
      this.send(res, 200, buf, MIME[ext] || 'application/octet-stream');
    });
  }

  injectToken(html, token) {
    const tag = `<script>window.__AO_TOKEN=${JSON.stringify(String(token || ''))};</script>`;
    if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, `  ${tag}\n</head>`);
    return tag + html;
  }

  sanitizeSettings(settings) {
    const out = { ...(settings || {}) };
    out.llmApiKeySet = !!String(out.llmApiKey || '').trim();
    out.llmApiKey = '';
    out.apiToken = '';
    out.cloudflareApiTokenSet = !!String(out.cloudflareApiToken || '').trim();
    out.cloudflareApiToken = '';
    return out;
  }

  sanitizeState(stateObj) {
    const src = stateObj || store.get();
    return { ...src, settings: this.sanitizeSettings(src.settings || {}) };
  }

  isSameOrigin(req) {
    const host = String(req.headers.host || '').trim().toLowerCase();
    if (!host) return false;
    const origin = String(req.headers.origin || '').trim();
    if (origin) {
      try { return new URL(origin).host.toLowerCase() === host; } catch { return false; }
    }
    const referer = String(req.headers.referer || '').trim();
    if (referer) {
      try { return new URL(referer).host.toLowerCase() === host; } catch { return false; }
    }
    return false;
  }

  /* ---------------------------- API routing ----------------------------- */
  async handleApi(req, res, url) {
    const p = url.pathname;
    const method = req.method;
    let m;
    if (!this.isAllowedHost(req)) {
      return this.send(res, 403, { ok: false, error: 'Host tidak diizinkan.' });
    }
    const auth = this.authorize(req, method, url);
    if (!auth.ok) return this.send(res, auth.status || 403, { ok: false, error: auth.reason });

    if (p === '/api/session' && method === 'GET') {
      // Endpoint ini pun wajib token (lihat authorize di atas). Tidak pernah
      // mengeluarkan token hanya berdasarkan Origin/Referer.
      return this.send(res, 200, { ok: true, authenticated: true }, undefined, {
        'Set-Cookie': this.sessionCookie(this.getApiToken()),
      });
    }
    if (p === '/api/state' && method === 'GET') return this.send(res, 200, this.sanitizeState());

    if (p === '/api/status' && method === 'GET') {
      const llmStatus = await ollama.status();
      let image = null;
      try { image = new ImageGen(store).describe(); } catch { image = null; }
      const state = store.get();
      const saveStatus = typeof store.getSaveStatus === 'function' ? store.getSaveStatus() : null;
      const projectsByStatus = {};
      for (const pr of (state.projects || [])) {
        const k = String(pr?.status || 'unknown');
        projectsByStatus[k] = (projectsByStatus[k] || 0) + 1;
      }
      const stuckProjects = (state.projects || [])
        .filter((pr) => pr && pr.status === 'stuck')
        .map((pr) => ({ id: pr.id, title: pr.title, stuckReason: String(pr.stuckReason || '').slice(0, 300) }));
      const closedProjects = (state.projects || [])
        .filter((pr) => pr && pr.status === 'closed')
        .map((pr) => ({ id: pr.id, title: pr.title, closedReason: String(pr.closedReason || '').slice(0, 200) }));
      return this.send(res, 200, {
        ok: true,
        uptime: process.uptime(),
        pid: process.pid,
        model: state.settings?.model,
        provider: state.settings?.llmProvider || 'ollama',
        agents: (state.agents || []).length,
        projects: (state.projects || []).length,
        tasks: (state.tasks || []).length,
        projectsByStatus,
        stuckProjects,
        closedProjects,
        maxConcurrentTasks: typeof engine.maxConcurrentTasks === 'function' ? engine.maxConcurrentTasks() : null,
        imageLocalEnabled: state.settings?.imageLocalEnabled === true,
        saveError: saveStatus?.lastError || store._saveError || null,
        saveStatus,
        llmApiKeySet: !!String(state.settings?.llmApiKey || '').trim(),
        ollama: llmStatus,
        image,
      });
    }

    if (p === '/api/events' && method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(`event: hello\ndata: ${JSON.stringify({ ok: true })}\n\n`);
      this.clients.add(res);
      req.on('close', () => this.clients.delete(res));
      return;
    }

    if (p === '/api/task' && method === 'POST') {
      const body = await this.readBody(req);
      // Allowlist ketat: field internal (projectId/specVersion/requirementIds/
      // status/planTaskId/teamOwnerId/...) DITOLAK 400, bukan dibuang diam-diam.
      const checked = validatePublicInput(body, {
        kind: 'task',
        departments: store.DEPARTMENTS || store.get().departments || {},
        agents: store.get().agents || [],
      });
      if (!checked.ok) {
        return this.send(res, 400, { ok: false, error: checked.error, fields: checked.fields || [] });
      }
      try {
        const result = await engine.createTask(checked.value);
        if (result && result.mode === 'project') {
          return this.send(res, 201, { ok: true, project: result, mode: 'project' });
        }
        return this.send(res, 201, { ok: true, task: result });
      } catch (err) {
        return this.send(res, 400, { ok: false, error: err.message });
      }
    }

    if (p === '/api/project' && method === 'POST') {
      const body = await this.readBody(req);
      const checked = validatePublicInput(body, {
        kind: 'project',
        departments: store.DEPARTMENTS || store.get().departments || {},
        agents: store.get().agents || [],
      });
      if (!checked.ok) {
        return this.send(res, 400, { ok: false, error: checked.error, fields: checked.fields || [] });
      }
      try {
        const project = await engine.createTask({ ...checked.value, mode: 'project' });
        return this.send(res, 201, { ok: true, project });
      } catch (err) {
        return this.send(res, 400, { ok: false, error: err.message });
      }
    }

    if ((m = p.match(/^\/api\/project\/([^/]+)\/confirm$/)) && method === 'POST') {
      const body = await this.readBody(req);
      try {
        const project = await engine.confirmProject(m[1], body || {});
        return this.send(res, 200, { ok: true, project });
      } catch (err) {
        return this.send(res, err.status === 409 ? 409 : 400, { ok: false, error: err.message, code: err.code || null });
      }
    }

    if ((m = p.match(/^\/api\/project\/([^/]+)\/reconcile-spec$/)) && method === 'POST') {
      const body = await this.readBody(req);
      try {
        const project = engine.reconcileProjectSpec(m[1], body || {}, { actor: auth.actor, verified: true });
        return this.send(res, 200, { ok: true, project });
      } catch (err) {
        return this.send(res, 400, { ok: false, error: err.message });
      }
    }

    if ((m = p.match(/^\/api\/agent\/([^/]+)\/memory\/([^/]+)\/promote-global$/)) && method === 'POST') {
      const body = await this.readBody(req);
      try {
        const memory = engine.promoteMemoryToGlobal(m[1], m[2], String(body?.actor || '').trim());
        return this.send(res, 200, { ok: true, memory });
      } catch (err) {
        return this.send(res, 400, { ok: false, error: err.message });
      }
    }

    if ((m = p.match(/^\/api\/project\/([^/]+)\/team\/member$/)) && method === 'POST') {
      const body = await this.readBody(req);
      try {
        const result = engine.addTeamMember(m[1], body || {});
        return this.send(res, 200, result);
      } catch (err) {
        return this.send(res, 400, { ok: false, error: err.message });
      }
    }

    if ((m = p.match(/^\/api\/project\/([^/]+)$/)) && method === 'GET') {
      const project = (store.get().projects || []).find((x) => x.id === m[1]);
      if (!project) return this.send(res, 404, { ok: false, error: 'Proyek tidak ditemukan' });
      return this.send(res, 200, { ok: true, project });
    }

    if ((m = p.match(/^\/api\/task\/([^/]+)\/run$/)) && method === 'POST') {
      const task = store.get().tasks.find((t) => t.id === m[1]);
      if (!task) return this.send(res, 404, { ok: false, error: 'Tugas tidak ditemukan' });
      // Gerbang server: waiting_confirm / pending_spec_review / archived / stale /
      // proyek belum terkonfirmasi version+hash TIDAK boleh dijalankan.
      // Tugas arsip hanya boleh dibuka lewat rute /unarchive yang eksplisit.
      const execBlocker = typeof engine.taskExecutionBlocker === 'function'
        ? engine.taskExecutionBlocker(task, store.get()) : null;
      if (execBlocker) {
        return this.send(res, 409, { ok: false, error: execBlocker, blocked: true });
      }
      // Tugas yang masih menunggu dependensi tidak boleh dijalankan paksa.
      if (task.status === 'blocked' && (task.dependsOnTaskIds || []).length) {
        engine.refreshBlockedTasks();
        const now = store.get().tasks.find((x) => x.id === m[1]);
        if (now && now.status === 'blocked') {
          return this.send(res, 409, { ok: false, error: now.blockedReason || 'Tugas masih menunggu dependensi selesai.' });
        }
      }
      store.update((s) => {
        const t = s.tasks.find((x) => x.id === m[1]);
        if (!t) return;
        if (['done', 'failed', 'review', 'escalated', 'waiting_quota', 'stopped_for_revision'].includes(t.status)) {
          // Riwayat & bukti lama tetap tersimpan: revisi/jalankan ulang tidak menghapus steps/result.
          t.history = [...(t.history || []), {
            at: Date.now(), fromStatus: t.status, note: 'Dijalankan ulang',
            result: String(t.result || '').slice(0, 4000),
            steps: Array.isArray(t.steps) ? t.steps.slice(-20) : [],
            review: t.review || null,
          }].slice(-20);
          t.status = 'queued';
          t.completedAt = null;
          t.review = null;
          t.reviewStartedAt = null;
          t.startedAt = null;
          t.escalatedTo = null;
          t.stoppedAt = null;
          t.stopNote = null;
          t.resultTruncated = false;
          t.quotaRetryAt = null;
          t.quotaRetryCount = 0;
          t.quotaWaitReason = '';
          t.quotaCancelled = false;
        } else if (t.status !== 'in_progress') {
          t.status = 'queued';
          t.quotaRetryAt = null;
          t.quotaWaitReason = '';
          t.quotaCancelled = false;
        }
      });
      // Tugas dependen yang ikut gagal karena tugas ini dibuka kembali (proyek lanjut, bukan ulang dari awal).
      try { engine.reopenDependents(task.id); } catch (err) { console.error('[reopen]', err.message); }
      try { engine.refreshBlockedTasks(); } catch (err) { console.error('[refreshBlocked]', err.message); }
      // Jika proyek sudah "done" (mis. partial_failed), buka kembali status proyek agar bisa difinalisasi ulang setelah retry.
      try {
        const t2 = store.get().tasks.find((x) => x.id === m[1]);
        if (t2?.projectId) {
          store.update((s) => {
            const p = (s.projects || []).find((x) => x.id === t2.projectId);
            if (!p || p.status !== 'done') return;
            p.status = 'executing';
            p.updatedAt = Date.now();
            p.finishedAt = null;
            p.outcome = null;
            p.failedTaskIds = [];
            p.report = String(p.report || '') + `\n\n[Retry ${new Date().toLocaleString('id-ID')}] Menjalankan ulang tugas "${t2.title}" (lanjut dari tugas yang belum selesai).`;
          });
        }
      } catch (err) { console.error('[project-reopen]', err.message); }
      engine.processTask(task.id).catch(() => {});
      this.sendState();
      return this.send(res, 200, { ok: true });
    }

    if ((m = p.match(/^\/api\/task\/([^/]+)\/cancel-quota-retry$/)) && method === 'POST') {
      let found = null;
      store.update((s) => {
        const t = (s.tasks || []).find((x) => x.id === m[1]);
        if (!t) return;
        t.quotaCancelled = true;
        t.quotaRetryAt = null;
        if (t.status === 'waiting_quota') {
          t.status = 'failed';
          t.completedAt = Date.now();
          t.blockedReason = 'Retry otomatis kuota dibatalkan pengguna.';
          t.result = (String(t.result || '').trim() ? String(t.result).trim() + '\n\n' : '')
            + '[Menunggu kuota dibatalkan pengguna] Retry otomatis dibatalkan. Jalankan ulang manual setelah kuota pulih (tanpa mengulang proyek dari awal).';
        }
        found = t;
      });
      if (!found) return this.send(res, 404, { ok: false, error: 'Tugas tidak ditemukan' });
      try { engine.refreshBlockedTasks(); } catch {}
      this.sendState();
      return this.send(res, 200, { ok: true, task: found });
    }

    if ((m = p.match(/^\/api\/task\/([^/]+)\/archive$/)) && method === 'POST') {
      const body = await this.readBody(req);
      const found = engine.archiveTask(m[1], body.reason || 'manual');
      if (!found) return this.send(res, 404, { ok: false, error: 'Tugas tidak ditemukan' });
      this.sendState();
      return this.send(res, 200, { ok: true, task: found });
    }

    if ((m = p.match(/^\/api\/task\/([^/]+)\/unarchive$/)) && method === 'POST') {
      const found = engine.unarchiveTask(m[1]);
      if (!found) return this.send(res, 404, { ok: false, error: 'Tugas tidak ditemukan' });
      this.sendState();
      return this.send(res, 200, { ok: true, task: found });
    }

    if (p === '/api/tasks/archive' && method === 'GET') {
      const q = url.searchParams.get('q') || '';
      const items = engine.listArchivedTasks(q);
      return this.send(res, 200, { ok: true, total: items.length, items });
    }

    if ((m = p.match(/^\/api\/task\/([^/]+)\/stop$/)) && method === 'POST') {
      const body = await this.readBody(req);
      const task = engine.stopTask(m[1], String(body?.note || 'Dihentikan untuk revisi'));
      if (!task) return this.send(res, 404, { ok: false, error: 'Tugas tidak ditemukan' });
      this.sendState();
      return this.send(res, 200, { ok: true, task: { id: task.id, projectId: task.projectId, status: task.status, history: (task.history || []).length } });
    }

    if ((m = p.match(/^\/api\/task\/([^/]+)\/execute$/)) && method === 'POST') {
      const body = await this.readBody(req);
      const result = engine.executeTask(m[1], { note: String(body?.note || 'Execute manual dari UI') });
      if (!result.ok && result.error === 'Tugas tidak ditemukan') return this.send(res, 404, result);
      if (!result.ok) return this.send(res, 409, result);
      this.sendState();
      return this.send(res, 200, result);
    }

    if ((m = p.match(/^\/api\/project\/([^/]+)\/execute$/)) && method === 'POST') {
      const result = engine.executeProject(m[1]);
      if (!result.ok && result.error === 'Proyek tidak ditemukan') return this.send(res, 404, result);
      if (!result.ok) return this.send(res, 409, result);
      this.sendState();
      return this.send(res, 200, result);
    }

    if ((m = p.match(/^\/api\/project\/([^/]+)\/stop$/)) && method === 'POST') {
      const body = await this.readBody(req);
      const result = engine.stopProject(m[1], String(body?.note || 'Dihentikan manual'));
      if (!result.ok && result.error === 'Proyek tidak ditemukan') return this.send(res, 404, result);
      this.sendState();
      return this.send(res, 200, result);
    }

    if ((m = p.match(/^\/api\/project\/([^/]+)\/close$/)) && method === 'POST') {
      const body = await this.readBody(req);
      const result = engine.closeProject(m[1], String(body?.reason || ''), body?.confirm === true);
      if (!result.ok && result.error === 'Proyek tidak ditemukan') return this.send(res, 404, result);
      if (!result.ok && result.requiresConfirm) return this.send(res, 409, result);
      if (!result.ok) return this.send(res, 400, result);
      this.sendState();
      return this.send(res, 200, result);
    }

    if ((m = p.match(/^\/api\/task\/([^/]+)\/revise$/)) && method === 'POST') {
      const body = await this.readBody(req);
      const feedback = String(body.feedback || '').trim();
      if (!feedback) return this.send(res, 400, { ok: false, error: 'Catatan revisi wajib diisi.' });
      // Revisi di tugas & proyek yang SAMA: steps/result lama dipertahankan, disalin ke history.
      const revised = engine.reviseTask(m[1], feedback);
      if (!revised) return this.send(res, 404, { ok: false, error: 'Tugas tidak ditemukan' });
      this.sendState();
      return this.send(res, 200, { ok: true, task: { id: revised.id, projectId: revised.projectId, status: revised.status, steps: (revised.steps || []).length, history: (revised.history || []).length } });
    }

    if ((m = p.match(/^\/api\/task\/([^/]+)$/)) && method === 'DELETE') {
      const found = store.update((s) => {
        const i = s.tasks.findIndex((t) => t.id === m[1]);
        if (i < 0) return false;
        s.tasks.splice(i, 1);
        for (const a of s.agents) if (a.taskId === m[1]) { a.taskId = null; a.status = 'idle'; }
        return true;
      });
      if (!found) return this.send(res, 404, { ok: false, error: 'Tugas tidak ditemukan' });
      // Chat per tugas ikut dihapus saat tugas dihapus manual.
      try { engine.deleteTaskChat(m[1]); } catch { /* abaikan */ }
      this.sendState();
      return this.send(res, 200, { ok: true });
    }

    // Chat per tugas: GET (hanya chat tugas ini) & DELETE (hapus manual; bukti DONE tetap).
    if ((m = p.match(/^\/api\/task\/([^/]+)\/chat$/)) && method === 'GET') {
      const t = store.get().tasks.find((x) => x.id === m[1]);
      if (!t) return this.send(res, 404, { ok: false, error: 'Tugas tidak ditemukan' });
      const includeArchived = String(req.headers['x-include-archived'] || '') === '1';
      const messages = engine.taskChat(m[1], { includeArchived });
      return this.send(res, 200, { ok: true, taskId: m[1], messages, archivedAt: t.chatArchivedAt || null });
    }

    if ((m = p.match(/^\/api\/task\/([^/]+)\/chat$/)) && method === 'POST') {
      const t = store.get().tasks.find((x) => x.id === m[1]);
      if (!t) return this.send(res, 404, { ok: false, error: 'Tugas tidak ditemukan' });
      const body = await this.readBody(req);
      const text = String(body.message || '').trim();
      if (!text) return this.send(res, 400, { ok: false, error: 'Pesan kosong' });
      const msg = engine.addTaskChatMessage(m[1], text, 'user', body.agentId || t.assignedTo || 'nova');
      if (!msg) return this.send(res, 400, { ok: false, error: 'Gagal menyimpan pesan tugas' });
      this.sendState();
      return this.send(res, 200, { ok: true, taskId: m[1], message: msg });
    }

    if ((m = p.match(/^\/api\/task\/([^/]+)\/chat$/)) && method === 'DELETE') {
      const t = store.get().tasks.find((x) => x.id === m[1]);
      if (!t) return this.send(res, 404, { ok: false, error: 'Tugas tidak ditemukan' });
      const out = engine.deleteTaskChat(m[1]);
      this.sendState();
      return this.send(res, 200, { ok: true, removed: out.removed, taskId: m[1], result: String(t.result || '').length, steps: (t.steps || []).length });
    }

    if (p === '/api/chat' && method === 'POST') {
      const body = await this.readBody(req);
      const text = String(body.message || '').trim();
      if (!text) return this.send(res, 400, { ok: false, error: 'Pesan kosong' });
      const tasks = store.get().tasks || [];
      const projects = store.get().projects || [];
      let chatScope = null;
      const requestedTaskId = String(body.taskId || '').trim();
      const requestedProjectId = String(body.projectId || '').trim();
      if (requestedTaskId) {
        const task = tasks.find((item) => String(item.id) === requestedTaskId);
        if (!task) return this.send(res, 400, { ok: false, error: 'taskId tidak valid.' });
        const conversationId = `task:${task.id}`;
        if (body.conversationId && body.conversationId !== conversationId) return this.send(res, 400, { ok: false, error: 'conversationId tidak cocok dengan taskId.' });
        if (requestedProjectId && requestedProjectId !== String(task.projectId || '')) return this.send(res, 400, { ok: false, error: 'projectId tidak cocok dengan relasi task tersimpan.' });
        chatScope = { scope: 'task', taskId: task.id, projectId: task.projectId || null, conversationId };
      } else if (requestedProjectId) {
        const project = projects.find((item) => String(item.id) === requestedProjectId);
        if (!project) return this.send(res, 400, { ok: false, error: 'projectId tidak valid.' });
        const conversationId = `project:${project.id}`;
        if (body.conversationId && body.conversationId !== conversationId) return this.send(res, 400, { ok: false, error: 'conversationId tidak cocok dengan projectId.' });
        chatScope = { scope: 'project', projectId: project.id, conversationId };
      } else if (body.scope === 'meeting') {
        const meetingId = String(body.meetingId || '');
        if (!meetingId || store.get().meeting?.id !== meetingId) return this.send(res, 400, { ok: false, error: 'meetingId tidak valid.' });
        const conversationId = `meeting:${meetingId}`;
        if (body.conversationId && body.conversationId !== conversationId) return this.send(res, 400, { ok: false, error: 'conversationId tidak cocok dengan meetingId.' });
        chatScope = { scope: 'meeting', meetingId, conversationId };
      } else if (body.scope === 'office' || body.officeSummary === true) {
        if (body.conversationId && body.conversationId !== 'office') return this.send(res, 400, { ok: false, error: 'conversationId office tidak cocok.' });
        chatScope = { scope: 'office', conversationId: 'office', includeOfficeSummary: body.officeSummary === true };
      } else {
        return this.send(res, 400, { ok: false, error: 'Tentukan scope office, taskId, projectId, atau meetingId yang valid.' });
      }
      try {
        const reply = await engine.chatWithAgent(body.agentId || 'nova', text, chatScope);
        return this.send(res, 200, { ok: true, reply });
      } catch (err) {
        return this.send(res, 500, { ok: false, error: err.message });
      }
    }

    if (p === '/api/settings' && method === 'POST') {
      const body = await this.readBody(req);
      store.update((s) => {
        const allowed = [
          'model', 'ollamaUrl', 'llmProvider', 'llmApiKey', 'fallbackModels',
          'llmMaxRetries', 'llmRetryBaseMs', 'llmRetryMaxMs', 'llmMinIntervalMs',
          'llmMaxConcurrent', 'llmMaxConcurrentPerModel', 'maxConcurrentTasks',
          'numThread', 'numGpu', 'numCtx', 'autoRun', 'allowRead', 'allowWrite',
          'allowShell', 'allowNetwork', 'screenshotAllowedPorts', 'workHours', 'maxToolRounds', 'tickMs',
          'qaMaxRevisions',
          'autoArchive', 'autoArchiveFinalDays', 'autoArchiveMaxAgeDays',
          'imageProvider', 'imageLocalEnabled', 'imageTimeoutMs',
          'cloudflareApiToken', 'cloudflareAccountId',
        ];
        for (const key of allowed) {
          if (!(key in body)) continue;
          if (key === 'fallbackModels') {
            const v = body[key];
            s.settings.fallbackModels = typeof v === 'string'
              ? v.split(/[,\n]/).map((x) => x.trim()).filter(Boolean)
              : Array.isArray(v) ? v.map((x) => String(x || '').trim()).filter(Boolean) : s.settings.fallbackModels;
          } else if (key === 'llmApiKey') {
            const v = String(body[key] ?? '');
            if (v.trim() && v !== '***' && v !== '[REDACTED]') s.settings.llmApiKey = v;
          } else if (key === 'cloudflareApiToken') {
            const v = String(body[key] ?? '').trim();
            if (v && v !== '***' && v !== '[REDACTED]') s.settings.cloudflareApiToken = v;
          } else {
            s.settings[key] = body[key];
          }
        }
        // Normalisasi & batas aman
        if (typeof s.settings.fallbackModels === 'string') {
          s.settings.fallbackModels = s.settings.fallbackModels.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
        }
        if (!Array.isArray(s.settings.fallbackModels)) s.settings.fallbackModels = [];
        s.settings.fallbackModels = s.settings.fallbackModels.map((x) => String(x || '').trim()).filter(Boolean);
        s.settings.llmMaxRetries = Math.max(0, Math.min(8, Number(s.settings.llmMaxRetries) || 0));
        s.settings.llmRetryBaseMs = Math.max(250, Math.min(60000, Number(s.settings.llmRetryBaseMs) || 2000));
        s.settings.llmRetryMaxMs = Math.max(1000, Math.min(120000, Number(s.settings.llmRetryMaxMs) || 30000));
        s.settings.llmMinIntervalMs = Math.max(0, Math.min(10000, Number(s.settings.llmMinIntervalMs) || 0));
        // Batas aman revisi QA berulang (setelah batas: keputusan pengguna, bukan loop/STUCK).
        s.settings.qaMaxRevisions = Math.max(2, Math.min(20, Number(s.settings.qaMaxRevisions) || 8));
        // Generate gambar: provider luar default, jalur lokal hanya jika diaktifkan sadar.
        {
          const pref = String(s.settings.imageProvider || 'auto').trim().toLowerCase();
          s.settings.imageProvider = ['auto', 'cloudflare', 'pollinations'].includes(pref) ? pref : 'auto';
          s.settings.imageLocalEnabled = s.settings.imageLocalEnabled === true;
          s.settings.imageTimeoutMs = Math.max(5000, Math.min(180000, Number(s.settings.imageTimeoutMs) || 60000));
          if (typeof s.settings.cloudflareAccountId !== 'string') s.settings.cloudflareAccountId = '';
        }
      });
      this.sendState();
      return this.send(res, 200, { ok: true, settings: this.sanitizeSettings(store.get().settings) });
    }

    if (p === '/api/workhours' && method === 'POST') {
      const body = await this.readBody(req);
      const active = body.active !== false;
      store.update((s) => {
        s.settings.workHours = active;
        for (const a of s.agents) {
          if (active) {
            const t = s.tasks.find((x) => x.id === a.taskId);
            a.target = { ...a.desk };
            a.status = a.taskId ? 'working' : 'idle';
            a.thought = t ? `Jam kerja: fokus — ${t.title}`.slice(0, 140) : 'Jam kerja: duduk di meja masing-masing.';
            a.thoughtLockUntil = Date.now() + 20000;
            a.bubbleUntil = Date.now() + 5000;
            a.chatUntil = null;
            a.roamUntil = Date.now() + 20000;
          } else {
            a.target = { ...a.home };
            a.status = 'walking';
            a.thought = 'Jam kerja selesai, kembali ke area tunggu.';
            a.thoughtLockUntil = Date.now() + 10000;
            a.roamUntil = Date.now() + 20000;
          }
        }
      });
      store.activity(active
        ? 'Jam kerja dimulai — semua agen duduk di meja masing-masing.'
        : 'Jam kerja selesai — agen kembali ke area tunggu.', 'info', 'nova');
      this.sendState();
      return this.send(res, 200, { ok: true, active });
    }

    if ((m = p.match(/^\/api\/agent\/([^/]+)\/model$/)) && method === 'POST') {
      const body = await this.readBody(req);
      const found = store.update((s) => {
        const a = s.agents.find((x) => x.id === m[1]);
        if (!a) return null;
        a.model = body.model ? String(body.model) : null;
        return a;
      });
      if (!found) return this.send(res, 404, { ok: false, error: 'Agen tidak ditemukan' });
      this.sendState();
      return this.send(res, 200, { ok: true, agent: found.id, model: found.model });
    }

    if (p === '/api/meeting' && method === 'POST') {
      const body = await this.readBody(req);
      try {
        const meeting = await engine.startMeeting(body);
        return this.send(res, 200, { ok: true, meeting });
      } catch (err) {
        return this.send(res, 400, { ok: false, error: err.message });
      }
    }

    if (p === '/api/meeting/continue' && method === 'POST') {
      const body = await this.readBody(req);
      try {
        const meeting = await engine.continueMeeting(body);
        return this.send(res, 200, { ok: true, meeting });
      } catch (err) {
        return this.send(res, 400, { ok: false, error: err.message });
      }
    }

    if (p === '/api/meeting/end' && method === 'POST') {
      // Tandai berhenti lebih dulu: loop diskusi memeriksa flag ini sebelum giliran berikutnya.
      store.update((s) => {
        if (!s.meeting) return;
        s.meeting.status = 'done';
        s.meeting.aborted = true;
        s.meeting.completedAt = Date.now();
        for (const id of s.meeting.participants || []) {
          const a = s.agents.find((x) => x.id === id);
          if (a) {
            a.status = 'walking';
            a.target = s.settings.workHours ? { ...a.desk } : { ...a.home };
            a.chatUntil = null;
          }
        }
      });
      this.sendState();
      await engine.endSettledDiscussion();
      try {
        await engine.generateMeetingMinutes();
      } catch (err) {
        console.error('[notulensi]', err);
      }
      this.sendState();
      return this.send(res, 200, { ok: true });
    }

    if (p === '/api/workspace-file' && method === 'GET') {
      const rel = url.searchParams.get('path') || '';
      try {
        const target = tools.safePath(rel, store.get().settings);
        const ext = path.extname(target).toLowerCase();
        const type = MIME[ext] || 'application/octet-stream';
        const headers = {};
        if (url.searchParams.get('download') === '1') {
          headers['Content-Disposition'] = `attachment; filename="${path.basename(target).replace(/"/g, '')}"`;
        }
        return this.send(res, 200, fs.readFileSync(target), type, headers);
      } catch (err) {
        return this.send(res, 400, { ok: false, error: err.message });
      }
    }

    if (p === '/api/file-content' && method === 'GET') {
      const rel = url.searchParams.get('path') || '';
      try {
        const target = tools.safePath(rel, store.get().settings);
        const stat = fs.statSync(target);
        if (!stat.isFile()) throw new Error('Bukan file.');
        if (stat.size > 500 * 1024) throw new Error('File terlalu besar untuk pratinjau (maks 500 KB).');
        const ext = path.extname(target).toLowerCase();
        const text = fs.readFileSync(target, 'utf8');
        return this.send(res, 200, { ok: true, path: rel, ext, size: stat.size, text });
      } catch (err) {
        return this.send(res, 400, { ok: false, error: err.message });
      }
    }

    if (p === '/api/files' && method === 'GET') {
      const rel = url.searchParams.get('path') || '.';
      try {
        const target = tools.safePath(rel, store.get().settings);
        const items = fs.readdirSync(target, { withFileTypes: true }).map((i) => {
          let mtime = null; let size = null;
          try {
            const st = fs.statSync(path.join(target, i.name));
            mtime = st.mtimeMs;
            size = st.isFile() ? st.size : null;
          } catch { /* file hilang saat dibaca: tetap tampilkan */ }
          return { name: i.name, dir: i.isDirectory(), mtime, size };
        }).sort((a, b) => (Number(b.dir) - Number(a.dir)) || ((b.mtime || 0) - (a.mtime || 0)) || a.name.localeCompare(b.name));
        // Folder dulu, lalu terbaru dulu (mtime) di tiap kelompok.
        return this.send(res, 200, { ok: true, path: path.relative(store.get().settings.workspace, target) || '.', items });
      } catch (err) {
        return this.send(res, 400, { ok: false, error: err.message });
      }
    }

    if (p === '/api/files/mkdir' && method === 'POST') {
      const body = await this.readBody(req);
      const rel = String(body.path || '').trim();
      if (!rel) return this.send(res, 400, { ok: false, error: 'Nama folder wajib diisi.' });
      try {
        const root = path.resolve(store.get().settings.workspace || store.WORKSPACE);
        const target = tools.safePath(rel, store.get().settings);
        if (path.resolve(target) === root) throw new Error('Akar workspace tidak boleh dibuat ulang.');
        fs.mkdirSync(target, { recursive: true });
        return this.send(res, 200, { ok: true, path: path.relative(root, target).replace(/\\/g, '/') });
      } catch (err) {
        return this.send(res, 400, { ok: false, error: err.message });
      }
    }

    if (p === '/api/files/delete' && method === 'POST') {
      const body = await this.readBody(req);
      const rel = String(body.path || '').trim();
      if (!rel) return this.send(res, 400, { ok: false, error: 'Path file/folder wajib diisi.' });
      try {
        const root = path.resolve(store.get().settings.workspace || store.WORKSPACE);
        const target = tools.safePath(rel, store.get().settings);
        if (path.resolve(target) === root) throw new Error('Akar workspace tidak boleh dihapus.');
        const stat = fs.statSync(target);
        if (stat.isDirectory()) fs.rmSync(target, { recursive: true, force: true });
        else fs.unlinkSync(target);
        return this.send(res, 200, { ok: true, path: rel, deletedDir: stat.isDirectory() });
      } catch (err) {
        return this.send(res, 400, { ok: false, error: err.message });
      }
    }

    if (p === '/api/tasks/clear' && method === 'POST') {
      store.update((s) => { s.tasks = []; });
      this.sendState();
      return this.send(res, 200, { ok: true });
    }

    // Skills: CRUD & toggle
    if (p === '/api/skill' && method === 'POST') {
      const body = await this.readBody(req);
      const id = String(body.id || '').trim() || store.nextId('skill');
      const skill = store.update((s) => {
        if (!Array.isArray(s.skills)) s.skills = [];
        const i = s.skills.findIndex((x) => x.id === id);
        const prev = i >= 0 ? s.skills[i] : {};
        const next = {
          ...prev,
          id,
          name: String(body.name ?? prev.name ?? id).trim().slice(0, 80) || id,
          description: String(body.description ?? prev.description ?? '').trim().slice(0, 200),
          content: String(body.content ?? prev.content ?? '').trim().slice(0, 4000),
          departments: Array.isArray(body.departments) ? body.departments.map(String) : (Array.isArray(prev.departments) ? prev.departments : []),
          agents: Array.isArray(body.agents) ? body.agents.map(String) : (Array.isArray(prev.agents) ? prev.agents : []),
          enabled: body.enabled !== undefined ? body.enabled !== false : (prev.enabled !== false),
        };
        if (i >= 0) s.skills[i] = next; else s.skills.push(next);
        return next;
      });
      this.sendState();
      return this.send(res, 200, { ok: true, skill });
    }

    if ((m = p.match(/^\/api\/skill\/([^/]+)$/)) && method === 'DELETE') {
      const found = store.update((s) => {
        if (!Array.isArray(s.skills)) return false;
        const i = s.skills.findIndex((x) => x.id === m[1]);
        if (i < 0) return false;
        s.skills.splice(i, 1);
        return true;
      });
      if (!found) return this.send(res, 404, { ok: false, error: 'Skill tidak ditemukan' });
      this.sendState();
      return this.send(res, 200, { ok: true });
    }

    if (p === '/api/skills/reset' && method === 'POST') {
      const skills = store.update((s) => {
        s.skills = store.defaultState().skills;
        return s.skills;
      });
      this.sendState();
      return this.send(res, 200, { ok: true, skills });
    }

    if (p === '/api/reset' && method === 'POST') {
      const fresh = store.defaultState();
      store.update((s) => {
        Object.keys(s).forEach((k) => delete s[k]);
        Object.assign(s, fresh);
      });
      store.saveNow();
      this.sendState();
      return this.send(res, 200, { ok: true });
    }

    return this.send(res, 404, { ok: false, error: 'Endpoint tidak ditemukan' });
  }

  /* ---------------------------- Lifecycle ------------------------------- */
  attachEngineEvents() {
    engine.setEmitter((type, payload) => {
      if (type === 'tick') {
        this.sseSend('tick', {
          at: Date.now(),
          agents: store.get().agents.map((a) => ({
            id: a.id,
            pos: a.pos,
            target: a.target,
            status: a.status,
            thought: a.thought,
            taskId: a.taskId,
            bubbleUntil: a.bubbleUntil,
            chatUntil: a.chatUntil,
          })),
        });
        return;
      }
      this.sseSend(type, payload);
      this.sendState();
    });
  }

  resumePendingTasks() {
    setTimeout(() => {
      for (const t of store.get().tasks.filter((x) => x.resumeAfterRestart)) {
        engine.processTask(t.id).catch((err) => console.error('[resume]', t.id, err.message));
      }
    }, 1800);
  }

  start() {
    // Kunci instance tunggal per DATA_DIR (point 6)
    try {
      const lock = store.acquireLock();
      console.log(`[lock] acquired: ${lock.path} (PID ${process.pid})`);
    } catch (err) {
      if (err && err.code === 'LOCK_HELD') {
        console.error(`[lock] ${err.message}`);
        process.exit(1);
      }
      throw err;
    }

    store.load();

    // Keamanan: bind non-loopback tanpa token = API terbuka ke jaringan → tolak jalan.
    if (!this.isLoopbackBindHost() && !this.getApiToken()) {
      console.error('');
      console.error(`[auth] DITOLAK: HOST=${this.host} bukan loopback, tetapi token API belum terpasang.`);
      console.error('       Set AGENT_OFFICE_API_TOKEN (atau isi settings.apiToken di state) sebelum membuka ke jaringan.');
      console.error('       Default aman: HOST=127.0.0.1 (hanya bisa diakses dari mesin ini).');
      console.error('');
      try { store.releaseLock(); } catch { /* ignore */ }
      process.exit(1);
    }
    if (this.isLoopbackBindHost()) {
      // Pastikan token sudah ada agar UI loopback bisa langsung memakainya (tidak pernah dicetak ke log).
      try { this.ensureApiToken(); } catch (err) { console.error('[auth] gagal menyiapkan token:', err.message); }
    }

    this.attachEngineEvents();
    this.resumePendingTasks();
    try { engine.markStuckProjects(); } catch (err) { console.error('[stuck]', err.message); }

    // Handler global: catat error, coba simpan state, lalu exit (jangan mati diam-diam)
    const fatal = (label, err) => {
      try {
        console.error(`[FATAL] ${label}:`, err && (err.stack || err.message || err));
      } catch { /* ignore */ }
      try { store.saveNow({ forceRotate: false }); } catch { /* ignore */ }
      try { store.releaseLock(); } catch { /* ignore */ }
      process.exit(1);
    };
    process.on('uncaughtException', (err) => fatal('uncaughtException', err));
    process.on('unhandledRejection', (reason) => {
      // Jangan exit untuk rejection biasa; log + coba simpan agar state tidak hilang
      try {
        console.error('[unhandledRejection]', reason && (reason.stack || reason.message || reason));
      } catch { /* ignore */ }
      try { store.saveNow({ forceRotate: false }); } catch { /* ignore */ }
    });

    this.server = http.createServer(async (req, res) => {
      try {
        // Validasi Host untuk SEMUA request (API + statis) → menutup DNS rebinding.
        if (!this.isAllowedHost(req)) {
          return this.send(res, 403, { ok: false, error: 'Host tidak diizinkan.' });
        }
        const safeHost = this.allowedHostnames().has(AgentOfficeServer.normalizeHostname(req.headers.host))
          ? req.headers.host
          : '127.0.0.1';
        const url = new URL(req.url, `http://${safeHost || 'localhost'}`);
        if (url.pathname.startsWith('/api/') || url.pathname === '/api') {
          return await this.handleApi(req, res, url);
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          return this.send(res, 405, 'Method not allowed', 'text/plain');
        }
        return this.serveStatic(req, res, url.pathname);
      } catch (err) {
        console.error('[server]', err);
        if (!res.headersSent) this.send(res, 500, { ok: false, error: err.message });
      }
    });

    this._tickTimer = setInterval(() => engine.tick(), 100);
    this._heartbeatTimer = setInterval(() => {
      for (const res of this.clients) {
        try { res.write(': heartbeat\n\n'); } catch { this.clients.delete(res); }
      }
    }, 25000);
    this._stuckTimer = setInterval(() => {
      try { engine.markStuckProjects(); } catch (err) { console.error('[stuck]', err.message); }
    }, 30000);
    this._stuckTimer.unref?.();

    this.server.on('error', (err) => {
      if (err && err.code === 'EADDRINUSE') {
        console.error(`[server] Port ${this.host}:${this.port} sudah dipakai (EADDRINUSE). Tutup proses yang memakai port ini atau set PORT berbeda.`);
        try { store.releaseLock(); } catch { /* ignore */ }
        process.exit(1);
      }
      console.error('[server] error:', err && (err.stack || err.message || err));
    });

    this.server.listen(this.port, this.host, () => {
      console.log('');
      console.log('  Agent Office siap.');
      console.log(`  Buka: http://${this.host}:${this.port}`);
      console.log(`  Workspace: ${store.get().settings.workspace}`);
      console.log(`  Model: ${store.get().settings.model}`);
      console.log(`  PID: ${process.pid}`);
      console.log('  Auth API: token wajib (disuntik otomatis ke UI loopback; tidak pernah ditampilkan di log).');
      console.log(`  Stop: node scripts/stop-server.js (atau kirim SIGTERM ke PID)`);
      console.log('');
    });

    const shutdown = (signal) => {
      console.log(`[shutdown] ${signal}`);
      try { store.saveNow({ forceRotate: false }); } catch { /* ignore */ }
      try { store.releaseLock(); } catch { /* ignore */ }
      process.exit(0);
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));

    return this.server;
  }
}

if (require.main === module) {
  const appServer = new AgentOfficeServer();
  appServer.start();
}

module.exports = AgentOfficeServer;
module.exports.AgentOfficeServer = AgentOfficeServer;
module.exports.createServer = (opts) => new AgentOfficeServer(opts);

