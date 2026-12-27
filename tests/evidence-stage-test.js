'use strict';

/**
 * Tes gerbang bukti PER TAHAP:
 *  (a) tugas setup  : file berubah + output run_command sukses → DONE tanpa POST/SELECT
 *  (b) tugas backend: tanpa POST + SELECT read-back → DITOLAK
 *  (c) tugas backend: POST (status+body) + SELECT read-back baris hasil POST → LOLOS
 *  (d) QA read-only : required === false (tidak dituntut bukti produksi)
 */

const assert = require('node:assert/strict');
const path = require('node:path');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { Toolbox } = require('../lib/tools');
const { AgentEngine } = require('../lib/engine');
const { LLMClient } = require('../lib/ollama');

let pass = 0, fail = 0;
async function test(name, fn) {
  try {
    await fn();
    pass++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    fail++;
    console.log(`  FAIL  ${name}\n        ↳ ${err.message}`);
  }
}

function mockLlm(store) {
  const llm = new LLMClient(store);
  llm.chat = async () => JSON.stringify({ approved: true, note: 'QA setuju.' });
  return llm;
}

async function main() {
  console.log('=== TES GERBANG BUKTI PER TAHAP (setup / backend / frontend / QA) ===');

  await test('(a) tugas setup: file berubah + output run_command lolos DONE tanpa POST/SELECT', async () => {
    const { dir, store } = createIsolatedStore('ao-stage-setup-');
    try {
      store.update((s) => { s.settings.allowWrite = true; s.settings.allowShell = true; });
      const tools = new Toolbox(store);
      const engine = new AgentEngine({ store, llm: mockLlm(store), tools });
      engine.captureWorkspaceSnapshot('task-setup');

      const written = await tools.execute('write_file', {
        path: 'index.html',
        content: '<!doctype html><html><body><h1>Studio Arunika</h1></body></html>\n',
      }, { agentId: 'kai' });
      assert.equal(written.ok, true, written.output);

      const listing = await tools.execute('run_command', { command: 'dir /b' }, { agentId: 'kai' });
      assert.equal(listing.ok, true, listing.output);
      assert.match(listing.output, /index\.html/i);

      const task = await engine.createTask({
        title: 'Setup dan verifikasi struktur proyek Studio Arunika',
        description: 'Pastikan struktur folder siap. Langkah: list file dengan dir untuk memastikan index.html ada.\n'
          + 'Kriteria selesai: Output dir menunjukkan index.html ada; path folder proyek tercatat',
        department: 'engineering',
        _bypassProjectIntake: true,
        _skipAutoRun: true,
      });
      assert.equal(task.stage, 'setup', 'tugas ini harus terdeteksi tahap setup');

      store.update((s) => {
        const t = s.tasks.find((x) => x.id === task.id);
        t.startedAt = Date.now() - 2000;
        t.steps = [
          { at: Date.now(), tool: 'write_file', args: { path: 'index.html' }, ok: true, output: written.output, file: written.file },
          { at: Date.now(), tool: 'run_command', args: { command: 'dir /b' }, ok: true, output: listing.output },
        ];
        t.result = 'Struktur proyek siap; index.html terverifikasi lewat dir.';
      });

      engine.attachEvidence(task.id);
      const t = store.get().tasks.find((x) => x.id === task.id);
      const ev = engine.verifyEvidence(t);
      assert.equal(ev.stage, 'setup');
      assert.equal(ev.ok, true, 'setup harus lolos tanpa POST/SELECT: ' + ev.missing.join('; '));
      assert.equal(ev.needsDb, false, 'setup tidak menuntut database');
      assert.equal(ev.needsBackend, false, 'setup tidak menuntut bukti backend');
      assert.equal(ev.missing.some((m) => /POST|SELECT|read-back/i.test(m)), false,
        'setup tidak boleh dituntut POST/SELECT: ' + ev.missing.join('; '));
      assert.match(ev.stageRequirement, /SETUP/i);
      assert.equal(ev.changedFiles.length >= 1, true, 'file berubah terdeteksi');
      assert.equal(ev.execProofs.length >= 1, true, 'output run_command terdeteksi');

      await engine.reviewTask(task.id, 'kai', t.result);
      const done = store.get().tasks.find((x) => x.id === task.id);
      assert.equal(done.status, 'done', 'tugas setup dengan file+output harus DONE: ' + (done.review?.note || ''));
      assert.equal(done.review.evidence.ok, true);
      assert.equal(done.review.evidence.stage, 'setup');
      engine.clearWorkspaceSnapshot('task-setup');
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('(b) tugas backend tanpa POST dan tanpa SELECT read-back ditolak', async () => {
    const { dir, store } = createIsolatedStore('ao-stage-backend-reject-');
    try {
      store.update((s) => { s.settings.allowWrite = true; s.settings.allowShell = true; });
      const tools = new Toolbox(store);
      const engine = new AgentEngine({ store, llm: mockLlm(store), tools });
      engine.captureWorkspaceSnapshot('task-backend-bad');

      const written = await tools.execute('write_file', {
        path: 'server.js',
        content: 'const http = require("http");\n// POST /api/contact belum dijalankan\n',
      }, { agentId: 'kai' });
      assert.equal(written.ok, true, written.output);

      // Hanya inisialisasi tabel: TIDAK ada POST, TIDAK ada SELECT read-back.
      const dbInit = await tools.execute('run_command', {
        command: 'sqlite3 contacts.db "CREATE TABLE IF NOT EXISTS contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, email TEXT, message TEXT);"',
      }, { agentId: 'kai' });
      assert.equal(dbInit.ok, true, dbInit.output);

      const task = await engine.createTask({
        title: 'Setup backend Node.js + SQLite lokal',
        description: 'Buat backend Node.js + SQLite contacts.db dengan endpoint POST /api/contact. Bukti: curl POST /api/contact return 200 + body {success:true, id}, SELECT read-back baris hasil POST.\n'
          + 'Kriteria selesai: server.js dan contacts.db exist, curl POST /api/contact return 200 + {success:true, id}, SELECT read-back menampilkan baris dengan data POST yang sama',
        department: 'engineering',
        _bypassProjectIntake: true,
        _skipAutoRun: true,
      });
      assert.equal(task.stage, 'backend', 'tugas ini harus terdeteksi tahap backend');

      store.update((s) => {
        const t = s.tasks.find((x) => x.id === task.id);
        t.startedAt = Date.now() - 2000;
        t.steps = [
          { at: Date.now(), tool: 'write_file', args: { path: 'server.js' }, ok: true, output: written.output, file: written.file },
          { at: Date.now(), tool: 'run_command', args: { command: 'sqlite3 contacts.db "CREATE TABLE IF NOT EXISTS contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, email TEXT, message TEXT);"' }, ok: true, output: dbInit.output },
        ];
        t.result = 'server.js dan contacts.db sudah dibuat.';
      });

      engine.attachEvidence(task.id);
      const t = store.get().tasks.find((x) => x.id === task.id);
      const ev = engine.verifyEvidence(t);
      assert.equal(ev.stage, 'backend');
      assert.equal(ev.ok, false, 'backend tanpa POST/SELECT harus ditolak');
      assert.ok(ev.missing.some((m) => /pemanggilan layanan/i.test(m)), 'harus menuntut bukti pemanggilan layanan: ' + ev.missing.join('; '));
      assert.ok(ev.missing.some((m) => /read-back|SELECT/i.test(m)), 'harus menuntut read-back SELECT: ' + ev.missing.join('; '));
      assert.equal(ev.needsDb, true);
      assert.equal(ev.postProofs.length, 0);

      await engine.reviewTask(task.id, 'kai', t.result);
      const after = store.get().tasks.find((x) => x.id === task.id);
      assert.notEqual(after.status, 'done', 'backend tanpa POST/SELECT tidak boleh DONE');
      assert.equal(after.review.evidence.ok, false);
      assert.match(after.review.note || '', /tahap backend/i);
      engine.clearWorkspaceSnapshot('task-backend-bad');
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('(c) tugas backend dengan POST (status+body) + SELECT read-back baris hasil POST lolos', async () => {
    const { dir, store } = createIsolatedStore('ao-stage-backend-ok-');
    try {
      store.update((s) => { s.settings.allowWrite = true; s.settings.allowShell = true; });
      const tools = new Toolbox(store);
      const engine = new AgentEngine({ store, llm: mockLlm(store), tools });
      engine.captureWorkspaceSnapshot('task-backend-ok');

      const written = await tools.execute('write_file', {
        path: 'server.js',
        content: 'const http = require("http");\n// server dengan POST /api/contact + INSERT INTO contacts\n',
      }, { agentId: 'kai' });
      assert.equal(written.ok, true, written.output);

      const dbInit = await tools.execute('run_command', {
        command: 'sqlite3 contacts.db "CREATE TABLE IF NOT EXISTS contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, email TEXT, message TEXT);"',
      }, { agentId: 'kai' });
      assert.equal(dbInit.ok, true, dbInit.output);

      // Server lokal nyata yang melayani POST /api/contact dan INSERT ke contacts.db.
      const http = require('node:http');
      const { DatabaseSync } = require('node:sqlite');
      const dbPath = path.join(store.WORKSPACE, 'contacts.db');
      const srv = http.createServer((req, res) => {
        if (req.method === 'POST' && req.url === '/api/contact') {
          let body = '';
          req.on('data', (c) => { body += c; });
          req.on('end', () => {
            try {
              const p = JSON.parse(body || '{}');
              const db = new DatabaseSync(dbPath);
              const info = db.prepare('INSERT INTO contacts (name, email, message) VALUES (?, ?, ?)')
                .run(String(p.name || ''), String(p.email || ''), String(p.message || ''));
              db.close();
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: true, id: Number(info.lastInsertRowid) }));
            } catch (err) {
              res.writeHead(500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ success: false, error: err.message }));
            }
          });
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<html><body>Studio Arunika</body></html>');
      });
      await new Promise((r) => srv.listen(0, '127.0.0.1', r));
      const port = srv.address().port;
      try {
        const postCmd = `curl -s -X POST http://127.0.0.1:${port}/api/contact -H "Content-Type: application/json" -d "{\\"name\\":\\"Rani\\",\\"email\\":\\"rani@studio.id\\",\\"message\\":\\"Halo Studio Arunika\\"}" -w "\\nHTTP %{http_code}"`;
        const posted = await tools.execute('run_command', { command: postCmd }, { agentId: 'kai' });
        assert.equal(posted.ok, true, posted.output);
        assert.match(posted.output, /"success":true/);
        assert.match(posted.output, /HTTP 200/);

        const readbackCmd = 'sqlite3 contacts.db "SELECT id, name, email, message FROM contacts ORDER BY id DESC LIMIT 1;"';
        const readback = await tools.execute('run_command', { command: readbackCmd }, { agentId: 'kai' });
        assert.equal(readback.ok, true, readback.output);
        assert.match(readback.output, /Halo Studio Arunika/);

        const task = await engine.createTask({
          title: 'Setup backend Node.js + SQLite lokal',
          description: 'Buat backend Node.js + SQLite contacts.db dengan endpoint POST /api/contact. Bukti: curl POST /api/contact return 200 + body {success:true, id}, SELECT read-back baris hasil POST.\n'
            + 'Kriteria selesai: server.js dan contacts.db exist, curl POST /api/contact return 200 + {success:true, id}, SELECT read-back menampilkan baris dengan data POST yang sama',
          department: 'engineering',
          _bypassProjectIntake: true,
          _skipAutoRun: true,
        });
        store.update((s) => {
          const t = s.tasks.find((x) => x.id === task.id);
          t.startedAt = Date.now() - 2000;
          t.steps = [
            { at: Date.now(), tool: 'write_file', args: { path: 'server.js' }, ok: true, output: written.output, file: written.file },
            { at: Date.now(), tool: 'run_command', args: { command: 'sqlite3 contacts.db "CREATE TABLE IF NOT EXISTS contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, email TEXT, message TEXT);"' }, ok: true, output: dbInit.output },
            { at: Date.now(), tool: 'run_command', args: { command: postCmd }, ok: true, output: posted.output },
            { at: Date.now(), tool: 'run_command', args: { command: readbackCmd }, ok: true, output: readback.output },
          ];
          t.result = 'Backend selesai: POST /api/contact 200 dan read-back SELECT cocok.';
        });

        engine.attachEvidence(task.id);
        const t = store.get().tasks.find((x) => x.id === task.id);
        const ev = engine.verifyEvidence(t);
        assert.equal(ev.stage, 'backend');
        assert.equal(ev.ok, true, 'backend lengkap harus lolos: ' + ev.missing.join('; '));
        assert.equal(ev.postProofs.length, 1);
        assert.equal(ev.postProofs[0].status, '200');
        assert.equal(ev.postProofs[0].bodyOk, true);
        assert.equal(ev.db.sqlite, true);
        assert.equal(ev.db.readbackMatchesPost, true, 'read-back memuat data yang di-POST');
        assert.match(ev.db.readback, /Halo Studio Arunika/);

        await engine.reviewTask(task.id, 'kai', t.result);
        const done = store.get().tasks.find((x) => x.id === task.id);
        assert.equal(done.status, 'done', 'backend berbukti lengkap harus DONE: ' + (done.review?.note || ''));
        assert.equal(done.review.evidence.ok, true);
        assert.match(done.result, /Bukti pemanggilan layanan \(status \+ body respons\)/);
      } finally {
        srv.close();
      }
      engine.clearWorkspaceSnapshot('task-backend-ok');
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('(d) QA read-only: required=false, tidak dituntut bukti produksi; tahap frontend tidak menuntut SELECT', async () => {
    const { dir, store } = createIsolatedStore('ao-stage-qa-front-');
    try {
      store.update((s) => { s.settings.allowWrite = true; s.settings.allowShell = true; });
      const tools = new Toolbox(store);
      const engine = new AgentEngine({ store, llm: mockLlm(store), tools });

      const qaTask = await engine.createTask({
        title: 'Verifikasi checklist bukti DONE',
        description: 'Periksa bukti read-only: file diubah, contacts.db, record database, screenshot.',
        department: 'qa',
        _bypassProjectIntake: true,
        _skipAutoRun: true,
      });
      const qaEv = engine.verifyEvidence(qaTask);
      assert.equal(qaEv.stage, 'qa');
      assert.equal(qaEv.required, false, 'QA read-only tidak dikenakan gerbang bukti produksi');
      assert.equal(qaEv.ok, true);

      // Tahap frontend: form terhubung endpoint cukup; TIDAK menuntut SELECT read-back.
      engine.captureWorkspaceSnapshot('task-frontend');
      const html = '<!doctype html><html><body>\n'
        + '<form id="contact"><input name="name"><input name="email"><textarea name="message"></textarea>'
        + '<button type="submit">Kirim</button></form>\n'
        + '<script>document.getElementById("contact").addEventListener("submit", async (e) => {\n'
        + '  e.preventDefault();\n'
        + '  await fetch("/api/contact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "A", email: "a@b.c", message: "Halo" }) });\n'
        + '});</script>\n</body></html>\n';
      const written = await tools.execute('write_file', { path: 'index.html', content: html }, { agentId: 'kai' });
      assert.equal(written.ok, true, written.output);

      const frontTask = await engine.createTask({
        title: 'Perbaiki/tambahkan form kontak di index.html',
        description: 'Tambahkan form HTML dengan fetch POST ke /api/contact.\n'
          + 'Kriteria selesai: File index.html dimodifikasi dan disimpan; kode form HTML dan fetch JavaScript tertulis lengkap',
        department: 'engineering',
        _bypassProjectIntake: true,
        _skipAutoRun: true,
      });
      assert.equal(frontTask.stage, 'frontend', 'tugas ini harus terdeteksi tahap frontend');
      store.update((s) => {
        const t = s.tasks.find((x) => x.id === frontTask.id);
        t.startedAt = Date.now() - 2000;
        t.steps = [{ at: Date.now(), tool: 'write_file', args: { path: 'index.html' }, ok: true, output: written.output, file: written.file }];
        t.result = 'Form kontak dan fetch POST ditambahkan di index.html.';
      });
      engine.attachEvidence(frontTask.id);
      const ft = store.get().tasks.find((x) => x.id === frontTask.id);
      const fev = engine.verifyEvidence(ft);
      assert.equal(fev.stage, 'frontend');
      assert.equal(fev.formLinked, true, 'form terhubung endpoint terdeteksi');
      assert.equal(fev.needsDb, false, 'frontend tidak menuntut database/read-back');
      assert.equal(fev.ok, true, 'frontend dengan form terhubung harus lolos: ' + fev.missing.join('; '));
      assert.equal(fev.missing.some((m) => /SELECT|read-back/i.test(m)), false);
      engine.clearWorkspaceSnapshot('task-frontend');
    } finally { cleanupIsolatedStore(dir); }
  });

  console.log(`\n=== HASIL: ${pass}/${pass + fail} lulus ===`);
  if (fail) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
