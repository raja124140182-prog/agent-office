'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { Toolbox } = require('../lib/tools');
const { AgentEngine } = require('../lib/engine');
const { mapFixtureCoverage } = require('./helpers/project-spec-fixture');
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

function startLocalPage(dbPath) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/api/contact') {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          try {
            const payload = JSON.parse(body || '{}');
            const { DatabaseSync } = require('node:sqlite');
            const db = new DatabaseSync(dbPath);
            db.exec('CREATE TABLE IF NOT EXISTS contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, email TEXT, message TEXT)');
            const info = db.prepare('INSERT INTO contacts (name, email, message) VALUES (?, ?, ?)')
              .run(String(payload.name || ''), String(payload.email || ''), String(payload.message || ''));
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
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body style="margin:0;background:#224466;color:#fff"><h1>Studio Arunika</h1><p>Bukti nyata halaman lokal.</p></body></html>');
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

function mockLlm(store, handler) {
  const llm = new LLMClient(store);
  llm.chat = handler;
  return llm;
}

async function waitForPlan(store, projectId) {
  for (let i = 0; i < 50; i++) {
    const p = store.get().projects.find((x) => x.id === projectId);
    if (p && ['waiting_confirm', 'planning_error'].includes(p.status)) return p;
    await new Promise((r) => setImmediate(r));
  }
  return store.get().projects.find((x) => x.id === projectId);
}

async function main() {
  console.log('=== TES FONDASI BUKTI, GERBANG DONE, QA & REVISI ===');

  await test('DONE ditolak tanpa bukti nyata; placeholder & klaim teks tidak dihitung bukti', async () => {
    const { dir, store } = createIsolatedStore('ao-gate-reject-');
    try {
      const llm = mockLlm(store, async () => JSON.stringify({ approved: true, note: 'QA setuju.' }));
      const engine = new AgentEngine({ store, llm, tools: new Toolbox(store) });
      const task = await engine.createTask({
        title: 'Perbaiki backend SQLite contacts.db dan screenshot',
        description: 'Jalankan server, kirim pesan tes, verifikasi contacts.db, dan screenshot halaman.',
        department: 'engineering',
        _bypassProjectIntake: true,
        _skipAutoRun: true,
      });
      const placeholderText = 'Selesai: index.html [path], server.js [path], contacts.db [path] [ukuran bytes], '
        + 'record [isi data tes lengkap], screenshot [path.png] [ukuran KB].';
      store.update((s) => {
        const t = s.tasks.find((x) => x.id === task.id);
        t.result = placeholderText;
        t.steps = [
          { at: Date.now(), tool: 'list_files', args: { path: '.' }, ok: true, output: 'index.html' },
          { at: Date.now(), tool: 'delegate_task', args: { department: 'engineering' }, ok: true, output: 'delegasi' },
        ];
      });
      await engine.reviewTask(task.id, 'kai', placeholderText);
      const t = store.get().tasks.find((x) => x.id === task.id);
      assert.notEqual(t.status, 'done', 'placeholder-only TIDAK boleh DONE (status=' + t.status + ')');
      assert.equal(t.review.evidence.ok, false);
      // Bukti nyata wajib: berkas/read-back dan file berubah; placeholder tidak dihitung.
      assert.ok(t.review.evidence.missing.some((m) => /berkas penyimpanan|read-back/i.test(m)), 'harus menuntut berkas+read-back: ' + t.review.evidence.missing.join('; '));
      assert.ok(t.review.evidence.missing.some((m) => /file|artefak/i.test(m)), 'harus menuntut file nyata: ' + t.review.evidence.missing.join('; '));
      assert.ok(t.review.evidence.missing.some((m) => /placeholder/i.test(m)), 'placeholder harus ditolak: ' + t.review.evidence.missing.join('; '));
      assert.ok(!t.review.evidence.missing.some((m) => m.includes('screenshot_url')), 'screenshot lokal tidak boleh jadi blokir tugas visual: ' + t.review.evidence.missing.join('; '));
      assert.equal(engine.findPlaceholders(placeholderText).length >= 5, true, 'semua placeholder terdeteksi');

      // Jaring pengaman audit: tugas DONE lama dengan placeholder ditandai tanpa menghapus/mengubah status.
      store.update((s) => {
        const old = s.tasks.find((x) => x.id === task.id);
        old.status = 'done';
      });
      const flagged = engine.auditEvidencePlaceholders();
      assert.equal(flagged.length, 1);
      const t2 = store.get().tasks.find((x) => x.id === task.id);
      assert.equal(t2.status, 'done', 'audit tidak mengubah status tugas lama');
      assert.equal(t2.evidenceAudit.ok, false);
      assert.match(t2.evidenceAudit.note, /placeholder/);
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('bukti nyata tersemat otomatis: file+diff, output tes verbatim, penyimpanan+read-back nonce, screenshot PNG', async () => {
    const { dir, store } = createIsolatedStore('ao-gate-proof-');
    const dbPath = path.join(store.WORKSPACE, 'contacts.db');
    const rows = [];
    const srv = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/api/contact') {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          try {
            const payload = JSON.parse(body || '{}');
            const { DatabaseSync } = require('node:sqlite');
            const db = new DatabaseSync(dbPath);
            db.exec('CREATE TABLE IF NOT EXISTS contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, email TEXT, message TEXT, nonce TEXT)');
            db.prepare('INSERT INTO contacts (name, email, message, nonce) VALUES (?, ?, ?, ?)')
              .run(String(payload.name || ''), String(payload.email || ''), String(payload.message || ''), String(payload.nonce || ''));
            db.close();
            rows.push(payload);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, id: rows.length }));
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: err.message }));
          }
        });
        return;
      }
      if (req.url === '/api/contact') {
        const { DatabaseSync } = require('node:sqlite');
        let all = [];
        try {
          const db = new DatabaseSync(dbPath, { readOnly: true });
          all = db.prepare('SELECT id, name, email, message, nonce FROM contacts ORDER BY id').all();
          db.close();
        } catch { all = rows; }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(all));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body style="margin:0;background:#224466;color:#fff"><h1>Studio Arunika</h1><p>Bukti nyata halaman lokal.</p></body></html>');
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    try {
      store.update((s) => {
        s.settings.allowWrite = true;
        s.settings.allowShell = true;
        s.settings.screenshotAllowedPorts = [port];
      });
      const tools = new Toolbox(store);
      const llm = mockLlm(store, async () => JSON.stringify({ approved: true, note: 'QA setuju.' }));
      const engine = new AgentEngine({ store, llm, tools });
      engine.captureWorkspaceSnapshot('task-proof');

      const written = await tools.execute('write_file', { path: 'server.js', content: 'const http = require("http");\nconsole.log("Studio Arunika");\n' }, { agentId: 'kai' });
      assert.equal(written.ok, true);
      assert.match(written.file.diff, /baru|add|\+/i, 'write_file mengembalikan ringkasan diff nyata');

      const url = `http://127.0.0.1:${port}/api/contact`;
      const postCmd = `curl -s -X POST ${url} -H "Content-Type: application/json" -d "{\\"name\\":\\"tes-qa\\",\\"email\\":\\"bukti@lokal.id\\",\\"message\\":\\"Halo Studio Arunika\\"}" -w "\\nHTTP %{http_code}"`;
      const posted = await tools.execute('run_command', { command: postCmd }, { agentId: 'kai' });
      assert.equal(posted.ok, true, posted.output);
      assert.match(posted.output, /"success":true/);
      assert.match(posted.output, /HTTP 200/);

      const shot = await tools.execute('screenshot_url', {
        url: `http://127.0.0.1:${port}/`, path: 'screenshots/bukti.png', width: 800, height: 500, waitMs: 200,
      }, { agentId: 'kai' });
      assert.equal(shot.ok, true, shot.output);

      const task = await engine.createTask({
        title: 'Buktikan backend penyimpanan kontak + screenshot',
        description: `Buat backend yang menerima POST ${url} dan menyimpan ke database contacts.db (SQLite); baca kembali lewat GET ${url}.\nKriteria selesai: POST ${url} menjawab 200 dan read-back menunjukkan baris baru`,
        department: 'engineering',
        _bypassProjectIntake: true,
        _skipAutoRun: true,
      });
      store.update((s) => {
        const t = s.tasks.find((x) => x.id === task.id);
        t.startedAt = Date.now() - 2000;
        t.runGeneration = 1;
        t.runId = 'run-gate-proof';
      });
      const saved = store.get().tasks.find((x) => x.id === task.id);
      const nonce = engine.evidenceNonceFor(saved);
      store.update((s) => {
        const t = s.tasks.find((x) => x.id === task.id);
        t.evidenceNonce = nonce;
        t.steps = [
          { at: Date.now(), tool: 'write_file', args: { path: 'server.js' }, ok: true, output: written.output, file: written.file },
          { at: Date.now(), tool: 'run_command', args: { command: postCmd }, ok: true, output: posted.output },
          { at: Date.now(), tool: 'screenshot_url', args: { url: `http://127.0.0.1:${port}/`, path: 'screenshots/bukti.png' }, ok: true, output: shot.output, screenshot: shot.screenshot },
        ];
        t.result = 'Pekerjaan selesai lewat tool Engineering.';
      });

      const ev = await engine.attachEvidence(task.id);
      const t = store.get().tasks.find((x) => x.id === task.id);
      assert.match(t.result, /\[BUKTI NYATA — OTOMATIS\]/);
      assert.match(t.result, /server\.js \| \d+ byte \| baru:/);
      assert.match(t.result, /Berkas data: contacts\.db \| \d+ byte \| format=sqlite/);
      assert.match(t.result, /Isi read-back data dari penyimpanan/);
      assert.match(t.result, /backend_api: verified/);
      assert.match(t.result, /!\[Bukti screenshot\]\(screenshots\/bukti\.png\)/, 'PNG tersemat agar bisa dibuka di UI');
      assert.equal(ev.screenshots.length, 1);
      assert.equal(ev.db.sqlite, true);
      assert.equal(ev.db.readbackMatchesPost, true, 'read-back harus memuat penanda run');
      assert.equal(ev.postProofs.length, 1, 'bukti POST terdeteksi');
      assert.equal(ev.postProofs[0].status, '200');
      assert.equal(ev.postProofs[0].bodyOk, true);
      assert.equal(rows.some((r) => r.nonce === nonce), true, 'server menyimpan penanda run ini');

      const check = await engine.verifyEvidence(t);
      assert.equal(check.ok, true, 'bukti wajib lengkap: ' + check.missing.join('; '));
      await engine.reviewTask(task.id, 'kai', t.result);
      const done = store.get().tasks.find((x) => x.id === task.id);
      assert.equal(done.status, 'done', 'dengan bukti lengkap boleh DONE: ' + done.review.note);
      assert.equal(done.review.evidence.ok, true);
      assert.equal(done.review.evidence.screenshots.length, 1);
      assert.match(done.result, /\[BUKTI NYATA — OTOMATIS\]/);
      engine.clearWorkspaceSnapshot('task-proof');
    } finally {
      srv.close();
      cleanupIsolatedStore(dir);
    }
  });

  await test('rencana >4 tugas/divisi tak terpotong & QA otomatis bergantung pada semua Engineering', async () => {
    const { dir, store } = createIsolatedStore('ao-gate-qa-dep-');
    try {
      const engDescriptions = [
        'Siapkan backend SQLite untuk menyimpan data aplikasi.',
        'Bangun form kontak pada halaman utama.',
        'Kirim pesan tes melalui form kontak dan simpan ke SQLite.',
        'Ambil screenshot tampilan form kontak setelah pesan terkirim.',
        'Periksa read-back data pesan dari SQLite.',
        'Rapikan validated input pada form kontak.',
        'Catat hasil pengujian pesan tes dan lampirkan screenshot.',
        'Kumpulkan seluruh bukti backend, form, pesan, dan screenshot untuk QA.',
      ];
      const engTasks = engDescriptions.map((description, i) => ({
        id: `T${i + 1}`, title: `Engineering ${i + 1}`,
        description, dependsOn: i ? [`T${i}`] : [], doneCriteria: 'bukti',
      }));
      const planJson = JSON.stringify({
        summary: 'Perbaikan Studio Arunika',
        questions: [], assumptions: [],
        divisions: [
          { dept: 'engineering', goal: 'Backend & UI', tasks: engTasks },
          { dept: 'qa', goal: 'Cek bukti', tasks: [{ id: 'T9', title: 'Verifikasi checklist bukti DONE', description: 'Periksa bukti read-only', dependsOn: ['T8'], doneCriteria: 'PASS' }] },
        ],
        order: [], risks: [], askConfirmation: true, agreement: 'Setuju?',
      });
      let calls = 0;
      const llm = mockLlm(store, async () => { calls++; return planJson; });
      const engine = new AgentEngine({ store, llm, tools: new Toolbox(store) });
      const project = await engine.createTask({
        title: 'Perbaikan Studio Arunika lengkap',
        description: 'Backend SQLite, form kontak, pesan tes, screenshot, QA',
        mode: 'project',
      });
      await waitForPlan(store, project.id);
      mapFixtureCoverage(engine, store, project.id);
      await engine.confirmProject(project.id, { confirm: true, acceptAssumptions: true });
      const tasks = store.get().tasks.filter((t) => t.projectId === project.id);
      const prod = tasks.filter((t) => t.department === 'engineering');
      const qa = tasks.find((t) => t.department === 'qa');
      assert.equal(prod.length, 8, 'T1..T8 tidak terpotong');
      assert.ok(qa, 'tugas QA dibuat');
      assert.equal(qa.dependsOnTaskIds.length, 8, 'QA bergantung pada semua tugas Engineering');
      assert.equal(qa.status, 'blocked');
      assert.equal(store.get().projects.find((p) => p.id === project.id).warnings.filter((w) => /T8/.test(w)).length, 0, 'tidak ada warning dependensi T8');

      for (const t of prod.slice(0, 7)) {
        store.update((s) => {
          const x = s.tasks.find((y) => y.id === t.id);
          x.status = 'done';
          x.review = { evidence: { required: true, ok: true, missing: [] } };
        });
      }
      engine.refreshBlockedTasks();
      assert.equal(store.get().tasks.find((x) => x.id === qa.id).status, 'blocked', 'QA tetap ditahan selama 1 Engineering belum selesai');

      store.update((s) => {
        const x = s.tasks.find((y) => y.id === prod[7].id);
        x.status = 'done';
        x.review = { evidence: { required: true, ok: true, missing: [] } };
      });
      engine.refreshBlockedTasks();
      assert.equal(store.get().tasks.find((x) => x.id === qa.id).status, 'queued', 'QA terbuka setelah semua Engineering berbukti');
      assert.equal(calls, 1, 'planning Nova sekali panggil model');
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('stop + revise eskalasi di tugas & proyek yang sama, steps/result/history tetap nyambung', async () => {
    const { dir, store } = createIsolatedStore('ao-gate-revise-');
    try {
      const llm = mockLlm(store, async () => JSON.stringify({ approved: true, note: 'QA setuju.' }));
      const engine = new AgentEngine({ store, llm, tools: new Toolbox(store) });
      const task = await engine.createTask({
        title: 'Perbaikan backend SQLite', description: 'Buat contacts.db', department: 'engineering',
        _bypassProjectIntake: true, _skipAutoRun: true,
      });
      store.update((s) => {
        const t = s.tasks.find((x) => x.id === task.id);
        t.status = 'escalated';
        t.escalatedTo = 'nova';
        t.result = 'Hasil lama: contacts.db belum ada';
        t.steps = [{ at: Date.now(), tool: 'list_files', args: { path: '.' }, ok: true, output: 'index.html' }];
        t.review = { approved: false, note: 'Bukti belum ada', evidence: { required: true, ok: false } };
      });
      const stopped = engine.stopTask(task.id, 'Hentikan untuk perbaikan eskalasi');
      assert.equal(stopped.id, task.id);
      assert.equal(stopped.status, 'stopped_for_revision');
      assert.equal(stopped.steps.length, 1, 'stop tidak menghapus steps lama');
      assert.match(stopped.result, /Hasil lama: contacts.db belum ada/);
      assert.equal(stopped.history.length, 1);

      const revised = engine.reviseTask(task.id, 'Jalankan server & buktikan contacts.db');
      assert.equal(revised.id, task.id, 'ID tugas tidak berubah');
      assert.equal(revised.projectId, task.projectId, 'proyek tidak duplikat');
      assert.equal(revised.status, 'queued');
      assert.equal(revised.steps.length, 1, 'revise tidak menghapus steps lama');
      assert.match(revised.result, /Hasil lama: contacts.db belum ada/);
      assert.equal(revised.history.length, 2, 'riwayat lama tersambung');
      assert.match(revised.description, /\[Revisi eskalasi\]/);
      assert.equal(store.get().projects.filter((p) => p.title === task.title).length, 0);
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('tugas visual: file nyata + dimensi tanpa screenshot lokal lolos; klaim tanpa file tetap ditolak', async () => {
    const { dir, store } = createIsolatedStore('ao-gate-visual-');
    try {
      store.update((s) => { s.settings.allowWrite = true; s.settings.allowShell = true; });
      const tools = new Toolbox(store);
      const llm = mockLlm(store, async () => JSON.stringify({ approved: true, note: 'QA setuju.' }));
      const engine = new AgentEngine({ store, llm, tools });
      engine.captureWorkspaceSnapshot('task-visual-proof');

      // File gambar nyata (PNG minimal valid) + output tes
      const png = Buffer.alloc(256);
      png.write('\x89PNG\r\n\x1a\n', 0, 'binary');
      png.write('IHDR', 12, 'ascii');
      png.writeUInt32BE(64, 16);
      png.writeUInt32BE(64, 20);
      fs.mkdirSync(path.join(store.WORKSPACE, 'assets'), { recursive: true });
      fs.writeFileSync(path.join(store.WORKSPACE, 'assets/logo.png'), png);
      const testOut = await tools.execute('run_command', { command: 'node -e "console.log(\'ok\')"' }, { agentId: 'kai' });
      assert.equal(testOut.ok, true, testOut.output);

      const task = await engine.createTask({
        title: 'Buat logo Studio Arunika',
        description: 'Generate gambar logo dan simpan file PNG di workspace.',
        department: 'design',
        _bypassProjectIntake: true,
        _skipAutoRun: true,
      });
      store.update((s) => {
        const t = s.tasks.find((x) => x.id === task.id);
        t.startedAt = Date.now() - 1000;
        t.steps = [
          { at: Date.now(), tool: 'generate_image', args: { prompt: 'logo studio arunika' }, ok: true, output: 'Gambar disimpan: assets/logo.png', file: { path: 'assets/logo.png', bytes: png.length, diff: 'baru (256 byte)', status: 'baru' } },
          { at: Date.now(), tool: 'run_command', args: { command: 'node -e "console.log(\'ok\')"' }, ok: true, output: testOut.output },
        ];
        t.result = 'Logo dibuat.';
      });

      await engine.attachEvidence(task.id);
      const t = store.get().tasks.find((x) => x.id === task.id);
      const ev = await engine.verifyEvidence(t);
      assert.equal(ev.ok, true, 'bukti visual tanpa screenshot lokal harus lolos: ' + ev.missing.join('; '));
      assert.equal(ev.externalRenderPending, true, 'harus menunggu bukti render luar');
      assert.equal(ev.missing.some((m) => m.includes('screenshot')), false);

      await engine.reviewTask(task.id, 'pixel', t.result);
      const done = store.get().tasks.find((x) => x.id === task.id);
      assert.equal(done.status, 'done', 'tugas visual dengan file nyata tidak boleh ditolak hanya karena tanpa PNG lokal: ' + (done.review?.note || ''));
      assert.match(done.review.note || '', /Menunggu bukti render luar/i);

      // Klaim tanpa file tetap ditolak
      const bad = await engine.createTask({
        title: 'Buat ilustrasi produk',
        description: 'Generate ilustrasi produk.',
        department: 'design',
        _bypassProjectIntake: true,
        _skipAutoRun: true,
      });
      store.update((s) => {
        const b = s.tasks.find((x) => x.id === bad.id);
        b.result = 'Ilustrasi sudah dibuat. [path] [ukuran]';
        b.steps = [{ at: Date.now(), tool: 'list_files', args: { path: '.' }, ok: true, output: 'workspace' }];
      });
      await engine.reviewTask(bad.id, 'pixel', 'Ilustrasi sudah dibuat. [path] [ukuran]');
      const badAfter = store.get().tasks.find((x) => x.id === bad.id);
      assert.notEqual(badAfter.status, 'done', 'klaim tanpa file tetap ditolak');
      assert.equal(badAfter.review.evidence.ok, false);
      assert.ok(badAfter.review.evidence.missing.some((m) => m.includes('file')), 'harus menolak karena file hilang: ' + badAfter.review.evidence.missing.join('; '));
      engine.clearWorkspaceSnapshot('task-visual-proof');
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('bukti terikat: artefak berubah/hilang membatalkan bukti (hash tidak cocok → verifikasi ulang)', async () => {
    const { dir, store, workspace } = createIsolatedStore('ao-gate-bind-artifact-');
    try {
      store.update((s) => { s.settings.allowWrite = true; s.settings.allowShell = true; });
      const tools = new Toolbox(store);
      const engine = new AgentEngine({ store, llm: mockLlm(store, async () => JSON.stringify({ approved: true, note: 'ok' })), tools });
      const task = await engine.createTask({
        title: 'Tulis berkas hasil', description: 'Tulis hasil.md.\nKriteria selesai: hasil.md berisi isi nyata',
        department: 'engineering', _bypassProjectIntake: true, _skipAutoRun: true,
      });
      store.update((s) => { const t = s.tasks.find((x) => x.id === task.id); t.startedAt = Date.now() - 1000; t.runGeneration = 1; t.runId = 'run-1'; });
      const saved = store.get().tasks.find((x) => x.id === task.id);
      saved.evidenceNonce = engine.evidenceNonceFor(saved);
      const w = await tools.execute('write_file', { path: 'hasil.md', content: '# Hasil\n\nIsi nyata run ini.\n' }, { agentId: 'kai' });
      store.update((s) => {
        const t = s.tasks.find((x) => x.id === task.id);
        t.steps = [{ at: Date.now(), tool: 'write_file', args: { path: 'hasil.md' }, ok: true, output: w.output, file: w.file }];
        t.result = 'hasil.md ditulis.';
      });
      const ev = await engine.verifyEvidence(store.get().tasks.find((x) => x.id === task.id));
      assert.equal(ev.ok, true, ev.missing.join('; '));
      assert.equal(ev.binding.artifacts.length >= 1, true, 'hash artefak tercatat');
      let t = store.get().tasks.find((x) => x.id === task.id);
      assert.equal(engine.evidenceStillValid(t, ev).valid, true);

      fs.writeFileSync(path.join(workspace, 'hasil.md'), '# Hasil diubah setelah bukti dicatat\n');
      assert.equal(engine.evidenceStillValid(t, ev).valid, false, 'hash berubah membatalkan bukti');
      assert.match(engine.evidenceStillValid(t, ev).reason, /artefak berubah/i);

      fs.rmSync(path.join(workspace, 'hasil.md'));
      assert.match(engine.evidenceStillValid(t, ev).reason, /artefak hilang/i);
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('bukti terikat: bukti dari run/generasi/spec lain ditolak → wajib verifikasi ulang', async () => {
    const { dir, store } = createIsolatedStore('ao-gate-bind-run-');
    try {
      const engine = new AgentEngine({ store, llm: mockLlm(store, async () => '{}'), tools: new Toolbox(store) });
      const task = await engine.createTask({
        title: 'Catat hasil', description: 'Tulis hasil.txt.\nKriteria selesai: hasil.txt ada',
        department: 'engineering', _bypassProjectIntake: true, _skipAutoRun: true,
      });
      store.update((s) => {
        const t = s.tasks.find((x) => x.id === task.id);
        t.startedAt = Date.now() - 1000; t.runGeneration = 1; t.runId = 'run-A'; t.confirmedSpecHash = 'spec-A'; t.specVersion = 1;
      });
      const t0 = store.get().tasks.find((x) => x.id === task.id);
      const evidence = {
        ok: true, required: true,
        binding: { taskId: t0.id, projectId: null, specVersion: 1, specHash: 'spec-A', runId: 'run-A', runGeneration: 1, agentId: t0.assignedTo, artifacts: [] },
      };
      assert.equal(engine.evidenceStillValid(t0, evidence).valid, true);
      assert.match(engine.evidenceStillValid(t0, { ...evidence, binding: { ...evidence.binding, runId: 'run-LAMA' } }).reason, /run lain/i);
      assert.match(engine.evidenceStillValid(t0, { ...evidence, binding: { ...evidence.binding, runGeneration: 0 } }).reason, /generasi run lain/i);
      assert.match(engine.evidenceStillValid(t0, { ...evidence, binding: { ...evidence.binding, specHash: 'spec-LAMA' } }).reason, /spec berubah|requirement/i);
      assert.match(engine.evidenceStillValid(t0, { ...evidence, binding: { ...evidence.binding, taskId: 'task-lain' } }).reason, /tugas lain/i);
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('planning Nova cepat: 1 kandidat, tanpa retry berantai, fallback deterministik', async () => {
    const { dir, store } = createIsolatedStore('ao-gate-plan-');
    try {
      const calls = [];
      const llm = mockLlm(store, async (_messages, opts) => {
        calls.push(opts);
        throw new Error('model lagi sibuk');
      });
      const engine = new AgentEngine({ store, llm, tools: new Toolbox(store) });
      const project = await engine.createTask({
        title: 'Perbaikan kecil Studio Arunika', description: 'Tambah satu pesan tes', mode: 'project',
      });
      await waitForPlan(store, project.id);
      assert.equal(calls.length, 1, 'hanya sekali panggil model, tanpa retry berantai');
      assert.equal(calls[0].maxCandidates, 1);
      assert.equal(calls[0].maxRetries, 0);
      assert.ok(calls[0].timeoutMs <= 45000 && calls[0].totalTimeoutMs <= 50000);
      const p = store.get().projects.find((x) => x.id === project.id);
      assert.equal(p.status, 'waiting_confirm');
      assert.equal(p.plan.divisions.length, 2, 'fallback deterministik: engineering + qa');
      assert.equal(p.plan.divisions[1].dept, 'qa');
      assert.deepEqual(p.plan.divisions[1].tasks[0].dependsOn, ['T1'], 'QA bergantung pada T1');
    } finally { cleanupIsolatedStore(dir); }
  });

  console.log(`\n=== HASIL: ${pass}/${pass + fail} lulus ===`);
  if (fail) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
