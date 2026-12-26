'use strict';

/**
 * Tes autentikasi API Agent Office (terisolasi).
 * Memverifikasi:
 *  - semua /api/* (termasuk GET /api/state, /api/status, /api/events) wajib token valid
 *  - tanpa token = 401, token salah = 403
 *  - mutasi dengan Origin cocok tapi tanpa token = 401 (Origin bukan bukti auth)
 *  - Host asing ditolak (403) → menutup DNS rebinding
 *  - UI lokal tetap jalan: halaman / menyuntik token + cookie HttpOnly SameSite=Strict,
 *    sehingga /api/state & /api/events bisa diakses tanpa input token manual
 *  - /api/session tidak lagi memberi token hanya berdasar Origin/Referer
 *  - HOST non-loopback tanpa token → server menolak jalan
 *  - token tidak pernah muncul di log, /api/status, /api/state, atau pesan error
 * Tidak menyentuh data/state.json asli maupun instance 3100.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = 3697 + Math.floor(Math.random() * 200);
// Token diacak saat runtime (tidak ada kredensial di source).
const TOKEN = crypto.randomBytes(20).toString('hex');
const WRONG_TOKEN = crypto.randomBytes(20).toString('hex');

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('OK  -', name);
  } catch (err) {
    failed++;
    console.error('FAIL-', name);
    console.error(err && err.stack || err);
  }
}

function rawRequest(method, urlPath, { body = null, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({
      host: '127.0.0.1',
      port: PORT,
      path: urlPath,
      method,
      headers: {
        Origin: `http://127.0.0.1:${PORT}`,
        Host: `127.0.0.1:${PORT}`,
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
        ...headers,
      },
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let parsed = raw;
        try { parsed = JSON.parse(raw); } catch { /* tetap teks */ }
        resolve({ status: res.statusCode, headers: res.headers, body: parsed, raw });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function waitForServer(child, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('Server tidak siap. Output: ' + out.slice(-500))), timeoutMs);
    const onData = (buf) => {
      out += buf.toString();
      if (/Agent Office siap/.test(out)) { clearTimeout(timer); resolve(out); }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error('Server keluar lebih awal (kode ' + code + '). Output: ' + out.slice(-500)));
    });
  });
}

function cookieFrom(setCookie) {
  const first = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  if (!first) return '';
  return String(first).split(';')[0];
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-api-auth-'));
  const dataDir = path.join(dir, 'data');
  const workspace = path.join(dir, 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });

  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      AGENT_OFFICE_DATA_DIR: dataDir,
      AGENT_OFFICE_WORKSPACE: workspace,
      AGENT_OFFICE_API_TOKEN: TOKEN,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let serverLog = '';
  child.stdout.on('data', (d) => { serverLog += String(d); });
  child.stderr.on('data', (d) => { serverLog += String(d); });

  try {
    await waitForServer(child);

    await test('GET /api/state tanpa token ditolak 401', async () => {
      const r = await rawRequest('GET', '/api/state');
      assert.equal(r.status, 401, `status harus 401, dapat ${r.status}`);
      assert.equal(r.body.ok, false);
      assert.equal(r.body.agents, undefined, 'state tidak boleh bocor tanpa token');
    });

    await test('GET /api/state dengan token header diterima 200', async () => {
      const r = await rawRequest('GET', '/api/state', { headers: { 'x-agent-office-token': TOKEN } });
      assert.equal(r.status, 200, `status harus 200, dapat ${r.status}`);
      assert.ok(Array.isArray(r.body.agents), 'state memuat agents');
      assert.equal(r.body.settings.apiToken, '', 'apiToken tidak diekspos di state');
    });

    await test('Token salah ditolak 403', async () => {
      const r = await rawRequest('GET', '/api/state', { headers: { 'x-agent-office-token': WRONG_TOKEN } });
      assert.equal(r.status, 403, `token salah harus 403, dapat ${r.status}`);
    });

    await test('GET /api/status tanpa token ditolak 401', async () => {
      const r = await rawRequest('GET', '/api/status');
      assert.equal(r.status, 401, `status harus 401, dapat ${r.status}`);
      assert.equal(r.body.ok, false);
    });

    await test('GET /api/events tanpa token ditolak 401 (SSE tidak bocor)', async () => {
      const r = await rawRequest('GET', '/api/events');
      assert.equal(r.status, 401, `SSE tanpa token harus 401, dapat ${r.status}`);
      assert.equal(/event:\s*(hello|state)/.test(String(r.raw || '')), false, 'tidak boleh ada event SSE tanpa token');
    });

    await test('Mutasi dengan Origin cocok tapi tanpa token ditolak 401', async () => {
      const r = await rawRequest('POST', '/api/settings', {
        body: { maxConcurrentTasks: 3 },
        headers: { Origin: `http://127.0.0.1:${PORT}` },
      });
      assert.equal(r.status, 401, `mutasi tanpa token harus 401, dapat ${r.status}`);
      assert.equal(r.body.ok, false);
    });

    await test('Mutasi dengan token salah ditolak 403', async () => {
      const r = await rawRequest('POST', '/api/settings', {
        body: { maxConcurrentTasks: 3 },
        headers: { 'x-agent-office-token': WRONG_TOKEN },
      });
      assert.equal(r.status, 403, `mutasi token salah harus 403, dapat ${r.status}`);
    });

    await test('Host asing ditolak 403 pada API (DNS rebinding)', async () => {
      const r = await rawRequest('GET', '/api/state', {
        headers: { Host: 'evil.example', 'x-agent-office-token': TOKEN },
      });
      assert.equal(r.status, 403, `Host asing harus 403, dapat ${r.status}`);
      assert.equal(r.body.ok, false);
    });

    await test('Host asing ditolak 403 pada halaman statis', async () => {
      const r = await rawRequest('GET', '/', { headers: { Host: 'evil.example' } });
      assert.equal(r.status, 403, `Host asing pada / harus 403, dapat ${r.status}`);
      assert.equal(/__AO_TOKEN/.test(String(r.raw || '')), false, 'token tidak boleh tersuntik ke host asing');
    });

    await test('/api/session tanpa token ditolak 401 (Origin saja tidak cukup)', async () => {
      const r = await rawRequest('GET', '/api/session', {
        headers: { Origin: `http://127.0.0.1:${PORT}`, Referer: `http://127.0.0.1:${PORT}/` },
      });
      assert.equal(r.status, 401, `/api/session tanpa token harus 401, dapat ${r.status}`);
      assert.equal(String(r.raw || '').includes(TOKEN), false, 'tidak boleh mengembalikan token');
      assert.equal(r.body.token, undefined, 'body tidak boleh memuat field token');
    });

    await test('UI lokal: halaman / menyuntik token + cookie HttpOnly SameSite=Strict', async () => {
      const r = await rawRequest('GET', '/', { headers: { Accept: 'text/html' } });
      assert.equal(r.status, 200, 'halaman / harus 200');
      const html = String(r.raw || '');
      assert.ok(html.includes(`window.__AO_TOKEN=${JSON.stringify(TOKEN)}`), 'token disuntik ke halaman loopback');
      const setCookie = String(Array.isArray(r.headers['set-cookie']) ? r.headers['set-cookie'][0] : r.headers['set-cookie'] || '');
      assert.match(setCookie, /ao_session=/i, 'cookie sesi dipasang');
      assert.match(setCookie, /HttpOnly/i, 'cookie HttpOnly');
      assert.match(setCookie, /SameSite=Strict/i, 'cookie SameSite=Strict');
      assert.match(setCookie, /Path=\//i, 'cookie Path=/');

      // Cookie sesi dipakai untuk memuat state (UI lokal tidak perlu input token manual).
      const cookie = cookieFrom(r.headers['set-cookie']);
      const state = await rawRequest('GET', '/api/state', { headers: { Cookie: cookie } });
      assert.equal(state.status, 200, 'cookie sesi bisa memuat /api/state');
      assert.ok(Array.isArray(state.body.agents), 'state lengkap dengan cookie sesi');

      // Cookie juga cukup untuk SSE (EventSource tidak bisa mengirim header kustom).
      const sse = await new Promise((resolve, reject) => {
        const req = http.request({
          host: '127.0.0.1', port: PORT, path: '/api/events', method: 'GET',
          headers: { Host: `127.0.0.1:${PORT}`, Cookie: cookie, Accept: 'text/event-stream' },
        }, (res) => {
          let chunk = '';
          res.on('data', (c) => {
            chunk += String(c);
            if (chunk.includes('event: hello')) { req.destroy(); resolve({ status: res.statusCode, chunk }); }
          });
          res.on('error', () => resolve({ status: res.statusCode, chunk }));
        });
        req.on('error', reject);
        req.end();
      });
      assert.equal(sse.status, 200, 'SSE dengan cookie sesi harus 200');
      assert.match(sse.chunk, /event: hello/, 'SSE mengirim event hello untuk sesi valid');
    });

    await test('Cookie sesi tidak berlaku untuk mutasi tanpa header token', async () => {
      const page = await rawRequest('GET', '/');
      const cookie = cookieFrom(page.headers['set-cookie']);
      const r = await rawRequest('POST', '/api/settings', {
        body: { maxConcurrentTasks: 3 },
        headers: { Cookie: cookie },
      });
      assert.equal(r.status, 401, `mutasi hanya dengan cookie harus 401, dapat ${r.status}`);
    });

    await test('GET /api/status dengan token bebas token/secret', async () => {
      const r = await rawRequest('GET', '/api/status', { headers: { 'x-agent-office-token': TOKEN } });
      assert.equal(r.status, 200);
      const raw = JSON.stringify(r.body);
      assert.equal(raw.includes(TOKEN), false, 'token API tidak boleh muncul di /api/status');
      assert.equal(/apiKey|token|secret/i.test(raw.replace(/llmApiKeySet|cloudflareApiTokenSet|cloudflareConfigured|pollinationsKeyless/g, '')), false, 'status tidak memuat secret');
    });

    await test('Token tidak muncul di log server', async () => {
      assert.equal(serverLog.includes(TOKEN), false, 'token tidak boleh tercetak di log');
      assert.equal(serverLog.includes(WRONG_TOKEN), false, 'token salah pun tidak boleh tercetak di log');
    });
  } finally {
    try { child.kill(); } catch {}
    await new Promise((r) => setTimeout(r, 250));
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }

  // Server dengan HOST non-loopback tanpa token wajib menolak jalan.
  await test('HOST non-loopback tanpa token → server menolak jalan dengan pesan jelas', async () => {
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-api-auth-bind-'));
    const env = { ...process.env, PORT: String(PORT + 1), HOST: '0.0.0.0', AGENT_OFFICE_DATA_DIR: path.join(dir2, 'data'), AGENT_OFFICE_WORKSPACE: path.join(dir2, 'workspace') };
    delete env.AGENT_OFFICE_API_TOKEN;
    const c = spawn(process.execPath, ['server.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', (d) => { out += String(d); });
    c.stderr.on('data', (d) => { out += String(d); });
    try {
      const code = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { try { c.kill(); } catch {} reject(new Error('Server tidak menolak dalam batas waktu. Output: ' + out.slice(-300))); }, 12000);
        c.on('exit', (exitCode) => { clearTimeout(timer); resolve(exitCode); });
      });
      assert.notEqual(code, 0, 'server harus keluar dengan kode bukan 0');
      assert.match(out, /HOST=0\.0\.0\.0/i, 'pesan menyebut HOST');
      assert.match(out, /token/i, 'pesan menyebut token');
      assert.match(out, /AGENT_OFFICE_API_TOKEN|apiToken/i, 'pesan menyebut cara mengisi token');
    } finally {
      try { c.kill(); } catch {}
      await new Promise((r) => setTimeout(r, 200));
      try { fs.rmSync(dir2, { recursive: true, force: true }); } catch {}
    }
  });

  console.log(`\nHASIL: ${passed}/${passed + failed} lulus${failed ? `, ${failed} gagal` : ''}`);
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error('FAIL- api auth test');
  console.error(err && err.stack || err);
  process.exit(1);
});
