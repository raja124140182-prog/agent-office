'use strict';

/**
 * Tes terisolasi: hapus file/folder workspace lewat endpoint yang dipakai
 * tombol atas, ikon baris, dan modal (POST /api/files/delete).
 * Tidak menyentuh data/state.json asli.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = 3397 + Math.floor(Math.random() * 200);
// Token diacak saat runtime (tidak ada kredensial di source).
const TOKEN = crypto.randomBytes(18).toString('hex');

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
        'x-agent-office-token': TOKEN,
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
    const timer = setTimeout(() => reject(new Error('Server tidak siap. Output: ' + out.slice(-500))), timeoutMs);
    const onData = (buf) => {
      out += buf.toString();
      if (/Agent Office siap/.test(out)) { clearTimeout(timer); resolve(); }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error('Server keluar cepat (' + code + '): ' + out.slice(-500))); });
  });
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-files-del-'));
  const dataDir = path.join(dir, 'data');
  const workspace = path.join(dir, 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });

  // Seed file/folder
  fs.writeFileSync(path.join(workspace, 'note.txt'), 'halo', 'utf8');
  fs.mkdirSync(path.join(workspace, 'folder-a', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(workspace, 'folder-a', 'sub', 'isi.txt'), 'isi', 'utf8');
  fs.mkdirSync(path.join(workspace, 'folder-modal'), { recursive: true });
  fs.writeFileSync(path.join(workspace, 'folder-modal', 'x.txt'), 'x', 'utf8');

  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), AGENT_OFFICE_DATA_DIR: dataDir, AGENT_OFFICE_WORKSPACE: workspace, AGENT_OFFICE_API_TOKEN: TOKEN },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForServer(child);

    // List awal
    const list0 = await request('GET', '/api/files?path=.');
    assert.equal(list0.status, 200);
    const names0 = (list0.body.items || []).map((i) => i.name).sort();
    assert.ok(names0.includes('note.txt'));
    assert.ok(names0.includes('folder-a'));

    // Hapus file (simulasi tombol atas / ikon baris / modal -> endpoint sama)
    const delFile = await request('POST', '/api/files/delete', { path: 'note.txt' });
    assert.equal(delFile.status, 200, 'hapus file harus 200');
    assert.equal(delFile.body.ok, true);
    assert.equal(fs.existsSync(path.join(workspace, 'note.txt')), false, 'file benar-benar terhapus');

    // Hapus folder beserta isinya
    const delDir = await request('POST', '/api/files/delete', { path: 'folder-a' });
    assert.equal(delDir.status, 200, 'hapus folder harus 200');
    assert.equal(delDir.body.ok, true);
    assert.equal(fs.existsSync(path.join(workspace, 'folder-a')), false, 'folder benar-benar terhapus beserta isi');

    // Hapus folder (kasus modal / pilih folder)
    const delDir2 = await request('POST', '/api/files/delete', { path: 'folder-modal' });
    assert.equal(delDir2.status, 200);
    assert.equal(fs.existsSync(path.join(workspace, 'folder-modal')), false);

    // Akar workspace tidak boleh dihapus
    const delRoot = await request('POST', '/api/files/delete', { path: '.' });
    assert.equal(delRoot.status, 400, 'akar workspace harus ditolak');
    assert.match(String(delRoot.body.error || ''), /akar workspace/i);

    // Path keluar workspace ditolak
    const delEscape = await request('POST', '/api/files/delete', { path: '../keluar' });
    assert.equal(delEscape.status, 400, '../keluar harus ditolak');
    assert.match(String(delEscape.body.error || ''), /workspace|akses/i);

    // Setelah hapus, daftar refresh tidak memuat item yang dihapus
    const list1 = await request('GET', '/api/files?path=.');
    assert.equal(list1.status, 200);
    const names1 = (list1.body.items || []).map((i) => i.name);
    assert.ok(!names1.includes('note.txt'));
    assert.ok(!names1.includes('folder-a'));
    assert.ok(!names1.includes('folder-modal'));

    // Konfirmasi batal adalah perilaku UI (confirm() browser) — tidak bisa diotomasi di Node tanpa browser.
    console.log('NOTE- konfirmasi batal (UI confirm) diverifikasi lewat review kode: deletePath() return false saat confirm dibatalkan, tanpa memanggil API.');
    console.log('OK  - endpoint hapus file/folder workspace aman (file, folder+isi, tolak akar, tolak ../keluar)');
  } finally {
    try { child.kill(); } catch {}
    await new Promise((r) => setTimeout(r, 200));
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

main().catch((err) => {
  console.error('FAIL- server files delete test');
  console.error(err && err.stack || err);
  process.exit(1);
});
