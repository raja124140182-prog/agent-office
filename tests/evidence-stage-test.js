'use strict';

/**
 * Tes gerbang bukti PER TIPE DELIVERABLE (Tahap 4).
 * Tipe diturunkan dari requirement + doneCriteria aktif, bukan dari nama teknologi:
 *  (1) file/artefak        : file nyata berubah → verified
 *  (2) backend/API         : request NYATA dijalankan sistem + read-back nonce run
 *  (3) klaim teks (echo)   : "POST 200"/"SELECT ..." tanpa request nyata → ditolak
 *  (4) database lokal JSON : berkas + read-back penanda run → verified
 *  (5) database lokal SQLite: baris LAMA tanpa penanda run → ditolak; baris run ini → verified
 *  (6) database cloud mock : adapter MOCK/kredensial kurang → waiting_verification (bukan DONE)
 *  (7) dokumen/riset       : substantif → verified; placeholder → ditolak
 *  (8) otomasi/skrip       : exit 0 + efek nyata → verified; exit != 0 → ditolak
 *  (9) visual              : PNG nyata berdimensi → verified; file teks .png → ditolak
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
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

function setup(prefix) {
  const env = createIsolatedStore(prefix);
  env.store.update((s) => { s.settings.allowWrite = true; s.settings.allowShell = true; });
  env.tools = new Toolbox(env.store);
  env.engine = new AgentEngine({ store: env.store, llm: mockLlm(env.store), tools: env.tools });
  return env;
}

async function mkTask(engine, input) {
  const task = await engine.createTask({
    department: 'engineering',
    _bypassProjectIntake: true,
    _skipAutoRun: true,
    ...input,
  });
  // Run nyata: startedAt+runId menentukan penanda unik run ini.
  engine.store.update((s) => {
    const t = s.tasks.find((x) => x.id === task.id);
    t.startedAt = Date.now() - 2000;
    t.runGeneration = 1;
    t.runId = crypto.randomUUID();
  });
  const saved = engine.store.get().tasks.find((x) => x.id === task.id);
  saved.evidenceNonce = engine.evidenceNonceFor(saved);
  return saved;
}

function saveSteps(engine, taskId, steps, result) {
  engine.store.update((s) => {
    const t = s.tasks.find((x) => x.id === taskId);
    t.steps = steps;
    t.result = result;
  });
  return engine.store.get().tasks.find((x) => x.id === taskId);
}

const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function main() {
  console.log('=== TES BUKTI PER TIPE DELIVERABLE (Tahap 4) ===');

  await test('(1) file/artefak: file nyata berubah lolos, klaim tanpa file ditolak', async () => {
    const { dir, store, engine, tools } = setup('ao-t4-artifact-');
    try {
      const task = await mkTask(engine, {
        title: 'Catat langkah setup workspace',
        description: 'Tulis catatan langkah setup ke catatan.md.\nKriteria selesai: catatan.md berisi daftar langkah nyata yang sudah dijalankan',
      });
      const w = await tools.execute('write_file', { path: 'catatan.md', content: '# Langkah\n1. Siapkan folder\n2. Tulis catatan\n3. Verifikasi isi\n' }, { agentId: 'kai' });
      assert.equal(w.ok, true, w.output);
      saveSteps(engine, task.id, [
        { at: Date.now(), tool: 'write_file', args: { path: 'catatan.md' }, ok: true, output: w.output, file: w.file },
      ], 'catatan.md sudah ditulis.');
      const ev = await engine.verifyEvidence(store.get().tasks.find((x) => x.id === task.id));
      assert.equal(ev.ok, true, ev.missing.join('; '));
      assert.equal(ev.types.includes('file_artefak'), true);
      await engine.reviewTask(task.id, 'kai', 'catatan.md sudah ditulis.');
      assert.equal(store.get().tasks.find((x) => x.id === task.id).status, 'done');

      const t2 = await mkTask(engine, {
        title: 'Tulis catatan tanpa file',
        description: 'Tulis catatan.md.\nKriteria selesai: catatan.md berisi langkah nyata',
      });
      saveSteps(engine, t2.id, [], 'Saya sudah menulis catatan.md.');
      const ev2 = await engine.verifyEvidence(store.get().tasks.find((x) => x.id === t2.id));
      assert.equal(ev2.ok, false, 'klaim teks tanpa file tidak boleh lolos');
      await engine.reviewTask(t2.id, 'kai', 'Saya sudah menulis catatan.md.');
      assert.notEqual(store.get().tasks.find((x) => x.id === t2.id).status, 'done');
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('(2) backend/API: sistem menjalankan POST nyata + read-back nonce run → verified', async () => {
    const { dir, store, engine, tools } = setup('ao-t4-api-');
    const rows = [];
    const srv = http.createServer((req, res) => {
      if (req.url === '/api/items' && req.method === 'POST') {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          try { rows.push(JSON.parse(body || '{}')); } catch { rows.push({ raw: body }); }
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, id: rows.length }));
        });
        return;
      }
      if (req.url === '/api/items' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(rows));
        return;
      }
      res.writeHead(404); res.end('{}');
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    try {
      const url = `http://127.0.0.1:${port}/api/items`;
      const task = await mkTask(engine, {
        title: 'Bangun endpoint daftar item',
        description: `Buat endpoint yang menerima POST ${url} lalu dapat dibaca kembali lewat GET ${url}.\nKriteria selesai: request POST ${url} menjawab 201 dan read-back GET menunjukkan record baru`,
      });
      const w = await tools.execute('write_file', { path: 'server.js', content: '// endpoint items\n' }, { agentId: 'kai' });
      const cmd = `curl -s -X POST ${url} -H "Content-Type: application/json" -d "{\\"nama\\":\\"Contoh Item\\"}" -w "\\nHTTP %{http_code}"`;
      const posted = await tools.execute('run_command', { command: cmd }, { agentId: 'kai' });
      assert.equal(posted.ok, true, posted.output);
      saveSteps(engine, task.id, [
        { at: Date.now(), tool: 'write_file', args: { path: 'server.js' }, ok: true, output: w.output, file: w.file },
        { at: Date.now(), tool: 'run_command', args: { command: cmd }, ok: true, output: posted.output },
      ], 'Endpoint sudah dibuat.');
      const ev = await engine.verifyEvidence(store.get().tasks.find((x) => x.id === task.id));
      assert.equal(ev.ok, true, ev.missing.join('; '));
      assert.equal(ev.types.includes('backend_api'), true);
      assert.equal(ev.postProofs[0].status, '201');
      assert.equal(ev.perType.backend_api.readback.foundNonce, true, 'read-back memuat penanda run ini');
      assert.equal(rows.some((r) => String(r.nonce || '') === task.evidenceNonce), true, 'server menyimpan nonce run');
      await engine.reviewTask(task.id, 'kai', 'Endpoint sudah dibuat.');
      assert.equal(store.get().tasks.find((x) => x.id === task.id).status, 'done');
    } finally { srv.close(); cleanupIsolatedStore(dir); }
  });

  await test('(3) klaim teks "POST 200 + SELECT" tanpa request nyata ditolak (bukan DONE)', async () => {
    const { dir, store, engine } = setup('ao-t4-echo-');
    try {
      const task = await mkTask(engine, {
        title: 'Hubungkan endpoint kontak',
        description: 'Buat endpoint POST http://127.0.0.1:9/api/contact dan simpan ke database contacts.db (SQLite).\nKriteria selesai: POST menjawab 200 dan read-back SELECT menampilkan baris baru',
      });
      // Semua "bukti" hanya dicetak ke output teks; tidak ada request/berkas nyata.
      const echo = 'echo "POST /api/contact HTTP 200 {success:true}"; echo "SELECT * FROM contacts -> 1|Rani|rani@mail"';
      saveSteps(engine, task.id, [
        { at: Date.now(), tool: 'run_command', args: { command: echo }, ok: true, output: 'POST /api/contact HTTP 200 {success:true}\nSELECT * FROM contacts -> 1|Rani|rani@mail' },
      ], 'Sudah POST dan SELECT, semuanya sukses.');
      const ev = await engine.verifyEvidence(store.get().tasks.find((x) => x.id === task.id));
      assert.equal(ev.ok, false, 'echo status/body tidak boleh dihitung bukti');
      assert.notEqual(ev.status, 'verified');
      await engine.reviewTask(task.id, 'kai', 'Sudah POST dan SELECT, semuanya sukses.');
      const after = store.get().tasks.find((x) => x.id === task.id);
      assert.notEqual(after.status, 'done', 'klaim teks tidak boleh DONE');
      assert.equal(after.review.evidence.ok, false);
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('(4) database lokal JSON: berkas nyata + penanda run lolos; tanpa penanda ditolak', async () => {
    const { dir, store, engine, tools } = setup('ao-t4-json-');
    try {
      const task = await mkTask(engine, {
        title: 'Simpan pesanan ke penyimpanan JSON',
        description: 'Simpan setiap pesanan sebagai record di penyimpanan data.json (JSON).\nKriteria selesai: data.json berisi record pesanan run ini dan bisa dibaca kembali',
      });
      const payload = JSON.stringify([{ id: 1, item: 'Kopi', nonce: task.evidenceNonce }], null, 2);
      const w = await tools.execute('write_file', { path: 'data.json', content: payload }, { agentId: 'kai' });
      assert.equal(w.ok, true, w.output);
      saveSteps(engine, task.id, [
        { at: Date.now(), tool: 'write_file', args: { path: 'data.json' }, ok: true, output: w.output, file: w.file },
      ], 'data.json sudah diisi.');
      const ev = await engine.verifyEvidence(store.get().tasks.find((x) => x.id === task.id));
      assert.equal(ev.ok, true, ev.missing.join('; '));
      assert.equal(ev.db.path, 'data.json');
      assert.equal(ev.db.format, 'json');
      assert.equal(ev.perType.database_lokal.readbackMatchesPost, true);

      const t2 = await mkTask(engine, {
        title: 'Simpan pesanan lama',
        description: 'Simpan record pesanan di penyimpanan lama.json (JSON).\nKriteria selesai: lama.json berisi record pesanan run ini',
      });
      const w2 = await tools.execute('write_file', { path: 'lama.json', content: JSON.stringify([{ id: 1, item: 'Teh' }]) }, { agentId: 'kai' });
      saveSteps(engine, t2.id, [
        { at: Date.now(), tool: 'write_file', args: { path: 'lama.json' }, ok: true, output: w2.output, file: w2.file },
      ], 'lama.json sudah diisi.');
      const ev2 = await engine.verifyEvidence(store.get().tasks.find((x) => x.id === t2.id));
      assert.equal(ev2.ok, false, 'record lama tanpa penanda run tidak boleh lolos');
      assert.equal(ev2.perType.database_lokal.status, 'failed');
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('(5) database lokal SQLite: baris lama ditolak, baris run ini lolos', async () => {
    const { dir, store, workspace, engine, tools } = setup('ao-t4-sqlite-');
    try {
      const { DatabaseSync } = require('node:sqlite');
      const dbPath = path.join(workspace, 'contacts.db');
      const db = new DatabaseSync(dbPath);
      db.exec('CREATE TABLE contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, nonce TEXT)');
      db.prepare('INSERT INTO contacts (name, nonce) VALUES (?, ?)').run('Lama', null);
      db.close();

      const task = await mkTask(engine, {
        title: 'Simpan kontak ke database SQLite',
        description: 'Simpan kontak baru ke database contacts.db (SQLite) dan baca kembali.\nKriteria selesai: contacts.db berisi baris kontak run ini',
      });
      const w = await tools.execute('write_file', { path: 'server.js', content: '// simpan kontak\n' }, { agentId: 'kai' });
      saveSteps(engine, task.id, [
        { at: Date.now(), tool: 'write_file', args: { path: 'server.js' }, ok: true, output: w.output, file: w.file },
      ], 'Kontak sudah disimpan.');
      const evOld = await engine.verifyEvidence(store.get().tasks.find((x) => x.id === task.id));
      assert.equal(evOld.ok, false, 'baris SQLite lama tanpa penanda run harus ditolak');
      assert.match(evOld.perType.database_lokal.reason, /penanda run/i);

      const db2 = new DatabaseSync(dbPath);
      db2.prepare('INSERT INTO contacts (name, nonce) VALUES (?, ?)').run('Rani', task.evidenceNonce);
      db2.close();
      const evNew = await engine.verifyEvidence(store.get().tasks.find((x) => x.id === task.id));
      assert.equal(evNew.ok, true, evNew.missing.join('; '));
      assert.equal(evNew.db.sqlite, true);
      assert.equal(evNew.db.readbackMatchesPost, true);
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('(6) database cloud mock / tanpa kredensial → waiting_verification, bukan DONE', async () => {
    const { dir, store, engine, tools } = setup('ao-t4-cloud-');
    try {
      const adapter = { mock: true, real: false, endpoint: 'https://db.example.com/items', credentialEnv: ['AO_TEST_DB_URL'] };
      const engineCloud = new AgentEngine({ store, llm: mockLlm(store), tools, cloudStore: adapter });
      const task = await mkTask(engineCloud, {
        title: 'Simpan data ke database cloud',
        description: 'Simpan record ke database cloud/eksternal hosted di https://db.example.com/items lewat kredensial proyek.\nKriteria selesai: record run ini bisa dibaca kembali dari database cloud',
      });
      const w = await tools.execute('write_file', { path: 'cloud.js', content: '// adapter cloud\n' }, { agentId: 'kai' });
      saveSteps(engineCloud, task.id, [
        { at: Date.now(), tool: 'write_file', args: { path: 'cloud.js' }, ok: true, output: w.output, file: w.file },
      ], 'Data sudah dikirim ke cloud.');
      const ev = await engineCloud.verifyEvidence(store.get().tasks.find((x) => x.id === task.id));
      assert.equal(ev.types.includes('database_cloud'), true);
      assert.equal(ev.status, 'waiting_verification', 'mock cloud bukan bukti database nyata');
      assert.equal(ev.ok, false);
      await engineCloud.reviewTask(task.id, 'kai', 'Data sudah dikirim ke cloud.');
      const after = store.get().tasks.find((x) => x.id === task.id);
      assert.equal(after.status, 'waiting_verification', 'tidak boleh DONE: aktual=' + after.status);
      assert.match(String(after.blockedReason || ''), /MOCK|kredensial|mock/i);
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('(7) dokumen/riset substantif lolos; placeholder ditolak', async () => {
    const { dir, store, engine, tools } = setup('ao-t4-doc-');
    try {
      const task = await mkTask(engine, {
        title: 'Tulis laporan analisis alur kerja',
        description: 'Tulis laporan analisis alur kerja tim ke laporan.md.\nKriteria selesai: laporan memuat analisis langkah, risiko, dan rekomendasi konkret',
      });
      const body = [
        '# Laporan Analisis Alur Kerja',
        '',
        '## Langkah yang diamati',
        'Tim memulai pekerjaan dengan menerima tugas, memeriksa spesifikasi, lalu menuliskan hasil.',
        'Setiap hasil diperiksa ulang sebelum diserahkan kepada pemeriksa.',
        '',
        '## Risiko',
        'Risiko utama adalah pekerjaan yang berhenti tanpa catatan sehingga status tidak jelas.',
        '',
        '## Rekomendasi',
        'Catat setiap langkah, simpan bukti perubahan berkas, dan periksa hasil sebelum menutup tugas.',
      ].join('\n');
      const w = await tools.execute('write_file', { path: 'laporan.md', content: body }, { agentId: 'kai' });
      saveSteps(engine, task.id, [
        { at: Date.now(), tool: 'write_file', args: { path: 'laporan.md' }, ok: true, output: w.output, file: w.file },
      ], 'Laporan sudah ditulis.');
      const ev = await engine.verifyEvidence(store.get().tasks.find((x) => x.id === task.id));
      assert.equal(ev.ok, true, ev.missing.join('; '));
      assert.equal(ev.perType.dokumen_riset.status, 'verified');

      const t2 = await mkTask(engine, {
        title: 'Tulis laporan singkat',
        description: 'Tulis laporan analisis ke kosong.md.\nKriteria selesai: laporan memuat analisis lengkap',
      });
      const w2 = await tools.execute('write_file', { path: 'kosong.md', content: '# Laporan\n\n[isi laporan]\n' }, { agentId: 'kai' });
      saveSteps(engine, t2.id, [
        { at: Date.now(), tool: 'write_file', args: { path: 'kosong.md' }, ok: true, output: w2.output, file: w2.file },
      ], 'Laporan sudah ditulis.');
      const ev2 = await engine.verifyEvidence(store.get().tasks.find((x) => x.id === t2.id));
      assert.equal(ev2.ok, false, 'placeholder bukan dokumen substantif');
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('(8) otomasi: perintah dijalankan sistem (exit 0 + efek nyata) lolos; exit != 0 ditolak', async () => {
    const { dir, store, engine, tools } = setup('ao-t4-auto-');
    try {
      const cmd = 'node -e "require(\'fs\').writeFileSync(\'hasil.txt\', process.env.AO_RUN_NONCE || \'x\'); console.log(\'otomasi selesai\')"';
      const task = await mkTask(engine, {
        title: 'Buat otomasi pencatat hasil',
        description: `Buat skrip otomasi skrip-catat.js. Jalankan: \`${cmd}\`\nKriteria selesai: perintah otomasi exit 0 dan menulis hasil.txt`,
      });
      const w = await tools.execute('write_file', { path: 'skrip-catat.js', content: '// otomasi\n' }, { agentId: 'kai' });
      saveSteps(engine, task.id, [
        { at: Date.now(), tool: 'write_file', args: { path: 'skrip-catat.js' }, ok: true, output: w.output, file: w.file },
      ], 'Otomasi sudah dibuat dan dijalankan.');
      const ev = await engine.verifyEvidence(store.get().tasks.find((x) => x.id === task.id));
      assert.equal(ev.perType.otomasi_skrip.status, 'verified', JSON.stringify(ev.perType.otomasi_skrip));
      assert.equal(ev.perType.otomasi_skrip.proof.exitCode, 0);
      assert.equal(fs.existsSync(path.join(store.WORKSPACE, 'hasil.txt')), true, 'efek nyata otomasi terbukti');

      const badCmd = 'node -e "process.exit(3)"';
      const t2 = await mkTask(engine, {
        title: 'Buat otomasi gagal',
        description: `Buat otomasi skrip-gagal.js. Jalankan: \`${badCmd}\`\nKriteria selesai: perintah otomasi exit 0`,
      });
      const w2 = await tools.execute('write_file', { path: 'skrip-gagal.js', content: '// otomasi gagal\n' }, { agentId: 'kai' });
      saveSteps(engine, t2.id, [
        { at: Date.now(), tool: 'write_file', args: { path: 'skrip-gagal.js' }, ok: true, output: w2.output, file: w2.file },
      ], 'Otomasi sudah dijalankan.');
      const ev2 = await engine.verifyEvidence(store.get().tasks.find((x) => x.id === t2.id));
      assert.equal(ev2.perType.otomasi_skrip.status, 'failed');
      assert.match(ev2.perType.otomasi_skrip.reason, /exit code 3/);
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('(9) visual: PNG nyata berdimensi lolos; file teks menyamar .png ditolak', async () => {
    const { dir, store, workspace, engine, tools } = setup('ao-t4-visual-');
    try {
      const task = await mkTask(engine, {
        title: 'Buat gambar logo aplikasi',
        description: 'Buat gambar logo aplikasi sebagai logo.png.\nKriteria selesai: logo.png adalah gambar nyata yang bisa dirender',
      });
      fs.writeFileSync(path.join(workspace, 'logo.png'), PNG_1X1);
      saveSteps(engine, task.id, [
        { at: Date.now(), tool: 'write_file', args: { path: 'logo.png' }, ok: true, output: 'logo.png ditulis', file: { path: 'logo.png', bytes: PNG_1X1.length } },
      ], 'Logo sudah dibuat.');
      const ev = await engine.verifyEvidence(store.get().tasks.find((x) => x.id === task.id));
      assert.equal(ev.perType.frontend_visual.status, 'verified', JSON.stringify(ev.perType.frontend_visual));
      assert.equal(ev.imageFiles[0].width, 1);
      assert.equal(ev.imageFiles[0].height, 1);

      const t2 = await mkTask(engine, {
        title: 'Buat gambar banner',
        description: 'Buat gambar banner sebagai banner.png.\nKriteria selesai: banner.png adalah gambar nyata',
      });
      const w2 = await tools.execute('write_file', { path: 'banner.png', content: 'ini hanya teks, bukan gambar' }, { agentId: 'kai' });
      saveSteps(engine, t2.id, [
        { at: Date.now(), tool: 'write_file', args: { path: 'banner.png' }, ok: true, output: w2.output, file: w2.file },
      ], 'Banner sudah dibuat.');
      const ev2 = await engine.verifyEvidence(store.get().tasks.find((x) => x.id === t2.id));
      assert.equal(ev2.ok, false, 'file teks berekstensi .png bukan gambar');
      assert.match(ev2.perType.frontend_visual.reason, /signature|dimensi|gambar nyata/i);
    } finally { cleanupIsolatedStore(dir); }
  });

  console.log(`\n=== HASIL: ${pass}/${pass + fail} lulus ===`);
  if (fail) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
