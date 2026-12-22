'use strict';

/**
 * Tes rute API server (terisolasi).
 * Menjalankan server.js sebagai proses anak dengan data dir & workspace sementara,
 * lalu memverifikasi rute utama tidak error dan aturan proyek/feedback berlaku.
 * Tidak menyentuh data/state.json asli maupun instance 3100.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = 3197 + Math.floor(Math.random() * 200);

function request(method, urlPath, body) {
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
      },
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch { parsed = raw; }
        resolve({ status: res.statusCode, body: parsed });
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
    const timer = setTimeout(() => reject(new Error('Server tidak siap dalam batas waktu. Output: ' + out.slice(-400))), timeoutMs);
    const onData = (buf) => {
      out += buf.toString();
      if (/Agent Office siap/.test(out)) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error('Server keluar lebih awal (kode ' + code + '). Output: ' + out.slice(-400)));
    });
  });
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-srv-routes-'));
  const dataDir = path.join(dir, 'data');
  const workspace = path.join(dir, 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });

  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      AGENT_OFFICE_DATA_DIR: dataDir,
      AGENT_OFFICE_WORKSPACE: workspace,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForServer(child);

    const status = await request('GET', '/api/status');
    assert.equal(status.status, 200, 'GET /api/status harus 200');
    assert.equal(status.body.ok, true, '/api/status ok');
    assert.equal(status.body.agents, 27, 'jumlah agen 27');
    assert.equal(status.body.llmApiKeySet !== undefined, true, 'status memuat llmApiKeySet (bukan key)');

    const state = await request('GET', '/api/state');
    assert.equal(state.status, 200, 'GET /api/state harus 200');
    assert.ok(state.body && Array.isArray(state.body.agents), '/api/state mengembalikan state dengan agents');
    assert.equal(state.body.settings.llmApiKey, '', 'llmApiKey disanitasi jadi kosong');
    assert.equal(typeof state.body.settings.llmApiKeySet, 'boolean', 'llmApiKeySet berupa flag boolean');
    assert.equal(state.body.settings.apiToken, '', 'apiToken tidak diekspos');

    // Rute proyek: id tidak ada -> 400 dengan pesan jelas (bukan crash 500)
    const confirm = await request('POST', '/api/project/tidak-ada/confirm', { confirm: false, feedback: 'x' });
    assert.equal(confirm.status, 400, 'proyek tidak ditemukan harus 400');
    assert.match(String(confirm.body.error || ''), /tidak ditemukan/i);

    // Rute task run untuk task tidak ada -> 404
    const run = await request('POST', '/api/task/tidak-ada/run', {});
    assert.equal(run.status, 404, 'task tidak ditemukan harus 404');

    console.log('OK  - rute API server berjalan tanpa error (isolated)');
  } finally {
    try { child.kill(); } catch {}
    await new Promise((r) => setTimeout(r, 200));
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

main().catch((err) => {
  console.error('FAIL- rute API server');
  console.error(err && err.stack || err);
  process.exit(1);
});
