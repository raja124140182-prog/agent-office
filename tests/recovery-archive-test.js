'use strict';

/**
 * Tes pemulihan proyek & arsip (terisolasi, mock LLM, tanpa jaringan).
 * Mencakup:
 *  1) respons terpotong dilanjutkan otomatis lalu digabung;
 *  2) proyek yang semua tugasnya terminal wajib menutup status + ringkasan kegagalan;
 *  3) retry/eskalasi membuka kembali tugas dependen (proyek lanjut, bukan ulang dari awal);
 *  4) arsip tugas lama/final (manual + otomatis, tidak tampil di papan, bisa dicari/dibuka);
 *  5) rencana & laporan proyek tersimpan utuh dan bisa dibaca penuh di UI.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');
const { LLMClient } = require('../lib/ollama');
const { Toolbox } = require('../lib/tools');
const { mapFixtureCoverage } = require('./helpers/project-spec-fixture');

function makeStore(prefix) {
  const { dir, store } = createIsolatedStore(prefix);
  store.update((s) => {
    s.settings.autoRun = false;
    s.settings.maxToolRounds = 1;
    s.settings.llmMinIntervalMs = 0;
    s.settings.autoArchiveFinalDays = 7;
    s.settings.autoArchiveMaxAgeDays = 30;
  });
  return { dir, store };
}

function makeEngine(store, llm) {
  const tools = new Toolbox(store);
  const engine = new AgentEngine({ store, llm, tools });
  return { engine, tools };
}

function isQaPrompt(sys) { return /QA gate|Quality Assurance reviewer/i.test(sys); }
function isHeadReviewPrompt(sys) { return /kepala divisi\. Periksa hasil sub-tugas/i.test(sys); }
function isPlanPrompt(sys) { return /rencana proyek/i.test(sys); }
function isSummaryPrompt(sys) { return /laporan akhir proyek/i.test(sys); }
function isContinuePrompt(sys) { return /LANJUTKAN TEKS/i.test(sys); }
function isReflectionPrompt(sys) { return /REFLEKSI SINGKAT/.test(sys); }

async function waitFor(fn, timeoutMs = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* 1) Respons terpotong dilanjutkan otomatis lalu digabung             */
/* ------------------------------------------------------------------ */
async function testTruncatedResponseContinuedAndMerged() {
  const { dir, store } = makeStore('ao-rec-trunc-');
  try {
    const llm = new LLMClient(store);
    let agentCalls = 0;
    let continueCalls = 0;
    const seen = [];
    llm.requestOnce = async (_pathname, body) => {
      const sys = String(body?.messages?.[0]?.content || '');
      const json = (content, finish = 'stop') => ({
        choices: [{ message: { content }, finish_reason: finish }],
      });
      if (isContinuePrompt(sys)) {
        continueCalls++;
        seen.push('continue');
        return json('lanjutan penutup yang lengkap dan tuntas.');
      }
      if (isQaPrompt(sys)) return json(JSON.stringify({ approved: true, note: 'lengkap' }));
      if (isHeadReviewPrompt(sys)) return json(JSON.stringify({ approved: true, note: 'ok' }));
      if (isReflectionPrompt(sys)) return json(JSON.stringify({ pelajaran: [] }));
      agentCalls++;
      seen.push('agent');
      // Respons pertama TERPOTONG: JSON belum tertutup + finish_reason=length.
      return json('{"final":"Bagian pertama dokumen spesifikasi. Isi rincian dan', 'length');
    };
    const { engine } = makeEngine(store, llm);
    const task = await engine.createTask({
      title: 'Dokumen spesifikasi fitur',
      description: 'Tulis dokumen spesifikasi lengkap ke spesifikasi.md.\nKriteria selesai: spesifikasi.md berisi spesifikasi fitur lengkap',
      department: 'engineering',
      _bypassProjectIntake: true,
      _skipAutoRun: true,
    });
    // Gerbang Tahap 4: dokumen nyata di workspace sebagai bukti tugas produksi.
    const specBody = [
      '# Spesifikasi Fitur',
      '',
      'Bagian pertama dokumen spesifikasi dan lanjutan penutup yang lengkap dan tuntas.',
      'Rincian fitur, kriteria penerimaan, serta langkah verifikasi dicatat di sini.',
      'Setiap fitur utama memiliki tujuan pengguna, alur interaksi, dan batasan yang jelas.',
      'Kriteria penerimaan memuat hasil yang dapat diperiksa secara nyata sebelum tugas ditutup.',
      'Verifikasi dilakukan dengan membaca berkas hasil dan mencocokkannya dengan rencana yang disetujui.',
      'Perubahan selanjutnya wajib dicatat kembali agar Bukti tetap terikat pada versi spesifikasi aktif.',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(store.WORKSPACE, 'spesifikasi.md'), specBody);
    store.update((s) => {
      const t = s.tasks.find((x) => x.id === task.id);
      t.steps = [{ at: Date.now(), tool: 'write_file', args: { path: 'spesifikasi.md' }, ok: true, output: 'spesifikasi.md ditulis', file: { path: 'spesifikasi.md', bytes: Buffer.byteLength(specBody) } }];
    });

    await engine.processTask(task.id);
    const t = store.get().tasks.find((x) => x.id === task.id);
    assert.equal(t.status, 'done', 'tugas selesai setelah hasil dilengkapi, aktual=' + t.status);
    assert.ok(continueCalls >= 1, 'permintaan lanjutan dikirim (lanjutan=' + continueCalls + ')');
    assert.ok(/Bagian pertama dokumen spesifikasi/.test(t.result), 'bagian awal hasil dipertahankan');
    assert.ok(/lanjutan penutup yang lengkap dan tuntas/.test(t.result), 'kelanjutan digabung ke hasil');
    assert.ok(!/Bagian pertama dokumen spesifikasi\. Isi rincian dan\s*Bagian pertama/.test(t.result), 'tidak menggandakan bagian awal');
    assert.equal(t.resultTruncated, false, 'hasil akhir tidak lagi ditandai terpotong');
    assert.equal(agentCalls, 1, 'agen dipanggil sekali untuk hasil terpotong (lanjutan lewat jalur khusus)');

    // Deteksi truncation langsung pada LLMClient (unit).
    assert.equal(llm.isTruncated('{"final":"belum selesai', 'length', 'json'), true, 'finish_reason length => terpotong');
    assert.equal(llm.isTruncated('{"final":"selesai"}', 'stop', 'json'), false, 'JSON valid + stop => tidak terpotong');
    assert.equal(llm.isTruncated('Kalimat yang menggantung dan', 'stop', 'text'), true, 'kata sambung menggantung => terpotong');
    assert.equal(llm.isTruncated('Kalimat sudah selesai.', 'stop', 'text'), false, 'kalimat tuntas => tidak terpotong');

    // Gabung tanpa duplikasi bila model mengulang ekor.
    const merged = llm.joinContinuation('Baris satu,', 'baris dua selesai.');
    assert.equal(merged, 'Baris satu, baris dua selesai.');
    const dedup = llm.stripContinuationOverlap('Alpha beta gamma delta epsilon zeta', 'gamma delta epsilon zeta ditambah lagi');
    assert.ok(!/^gamma delta epsilon zeta/.test(dedup), 'tumpang-tindih ekor dibuang');
  } finally { cleanupIsolatedStore(dir); }
}

/* ------------------------------------------------------------------ */
/* 2) Proyek semua terminal menutup status + ringkasan kegagalan       */
/* ------------------------------------------------------------------ */
async function testTerminalProjectClosesWithFailureSummary() {
  const { dir, store } = makeStore('ao-rec-finalize-');
  try {
    const llm = new LLMClient(store);
    llm.chat = async (messages) => {
      const sys = String(messages?.[0]?.content || '');
      if (isPlanPrompt(sys)) {
        return JSON.stringify({
          summary: 'Susun dokumen desain dan implementasi untuk menguji penutupan status proyek besar kompleks.',
          questions: [], assumptions: [], risks: [], order: [], askConfirmation: true, agreement: 'ok',
          divisions: [{
            dept: 'design', goal: 'Desain', tasks: [
              { id: 'T1', title: 'Dokumen Desain',
                description: 'Susun dokumen desain untuk menguji penutupan status proyek besar kompleks.',
                dependsOn: [], doneCriteria: 'dokumen lengkap dan status penutupan jelas' },
            ],
          }, {
            dept: 'engineering', goal: 'Bangun', tasks: [
              { id: 'T2', title: 'Implementasi', description: 'Bangun fitur sesuai dokumen desain dan penutupan status.', dependsOn: ['T1'], doneCriteria: 'jalan' },
            ],
          }, {
            dept: 'qa', goal: 'Verifikasi', tasks: [
              { id: 'T3', title: 'Verifikasi penutupan', description: 'Periksa bukti dokumen desain dan implementasi.', dependsOn: ['T1', 'T2'], doneCriteria: 'bukti lengkap' },
            ],
          }],
        });
      }
      if (isSummaryPrompt(sys)) return 'Laporan akhir: ada tugas gagal/eskalasi, perlu perbaikan.';
      return JSON.stringify({ department: 'engineering' });
    };
    const { engine } = makeEngine(store, llm);
    const res = await engine.createTask({
      title: 'Uji penutupan status proyek besar kompleks',
      description: 'Susun dokumen desain dan implementasi untuk menguji penutupan status proyek besar kompleks',
      mode: 'project',
    });
    mapFixtureCoverage(engine, store, res.id);
    await engine.confirmProject(res.id, { confirm: true, acceptAssumptions: true });

    const st = store.get();
    const design = st.tasks.find((t) => t.title === 'Dokumen Desain');
    const impl = st.tasks.find((t) => t.title === 'Implementasi');
    assert.ok(design && impl, 'dua tugas proyek dibuat');
    assert.equal(impl.status, 'blocked', 'tugas dependen awalnya blocked');

    // Simulasikan kondisi nyata: desain dieskalasi (QA revisi habis), implementasi gagal karena pendahulu.
    store.update((s) => {
      const d = s.tasks.find((x) => x.id === design.id);
      d.status = 'escalated';
      d.escalatedTo = 'pixel';
      d.result = 'Dokumen terpotong dan tidak lolos QA.';
      d.completedAt = Date.now();
      d.blockedReason = 'Revisi QA habis: dokumen tidak lengkap';
    });
    engine.processTask = async () => {};
    engine.refreshBlockedTasks();
    // Tugas dependen TIDAK boleh mati permanen karena eskalasi.
    const implAfterEsc = store.get().tasks.find((x) => x.id === impl.id);
    assert.equal(implAfterEsc.status, 'blocked', 'dependen tetap blocked menunggu perbaikan eskalasi, aktual=' + implAfterEsc.status);
    assert.match(String(implAfterEsc.blockedReason || ''), /eskalasi/i, 'alasan blocked menyebut eskalasi');

    // Lalu dependen dibuat gagal permanen (mis. pendahulu failed) agar ringkasan kegagalan teruji.
    store.update((s) => {
      const t = s.tasks.find((x) => x.id === impl.id);
      t.status = 'failed';
      t.result = 'Dibatalkan karena tugas pendahulu gagal: Dokumen Desain (escalated).';
      t.blockedReason = t.result;
      t.completedAt = Date.now();
    });

    // Jaring pengaman tick(): semua terminal -> proyek WAJIB menutup + terbit ringkasan.
    engine.tick();
    const closed = await waitFor(() => {
      const p = store.get().projects.find((x) => x.id === res.id);
      return p && p.status === 'blocked';
    }, 4000);
    assert.ok(closed, 'proyek harus menutup status blocked (tidak tertinggal executing, tidak DONE palsu)');

    const p = store.get().projects.find((x) => x.id === res.id);
    assert.equal(p.status, 'blocked', 'status proyek blocked karena tugas produksi gagal');
    assert.equal(p.outcome, 'incomplete', 'outcome menandai proyek belum selesai');
    assert.ok(/Dokumen Desain|Implementasi/.test(String(p.completionBlocker || '')), 'blocker gerbang DONE tercatat');
    assert.ok(/GERBANG DONE BELUM LOLOS/.test(String(p.report || '')), 'laporan menyebut gerbang DONE belum lolos');
    assert.ok(p.finishedAt, 'finishedAt terisi');
    assert.ok(/GAGAL\/ESKALASI/i.test(String(p.report || '')), 'ringkasan menyebut tugas gagal/eskalasi');
    assert.ok(/Dokumen Desain/.test(String(p.report || '')), 'ringkasan menyebut nama tugas gagal');
    assert.ok(/Implementasi/.test(String(p.report || '')), 'ringkasan menyebut tugas dependen yang gagal');
    assert.ok(/Revisi QA habis|tidak lengkap/i.test(String(p.report || '')), 'ringkasan menyebut penyebab kegagalan');
    assert.ok(Array.isArray(p.failedTaskIds) && p.failedTaskIds.length >= 1, 'failedTaskIds tercatat');
    assert.ok(/BELUM SELESAI/i.test(String(p.report || '')), 'status akhir jujur: belum selesai');
  } finally { cleanupIsolatedStore(dir); }
}

/* ------------------------------------------------------------------ */
/* 3) Retry tugas eskalasi membuka kembali tugas dependen              */
/* ------------------------------------------------------------------ */
async function testRetryEscalatedReopensDependents() {
  const { dir, store } = makeStore('ao-rec-reopen-');
  try {
    const llm = new LLMClient(store);
    llm.chat = async (messages) => {
      const sys = String(messages?.[0]?.content || '');
      if (isPlanPrompt(sys)) {
        return JSON.stringify({
          summary: 'Uji reopen rantai tugas dependen setelah eskalasi diperbaiki.',
          questions: [], assumptions: [], risks: [], order: [], askConfirmation: true, agreement: 'ok',
          divisions: [{
            dept: 'engineering', goal: 'Rantai dependen', tasks: [
              { id: 'T1', title: 'Tahap Satu', description: 'Siapkan dasar pekerjaan sebelum uji reopen rantai dependen.', dependsOn: [], doneCriteria: 'ok' },
              { id: 'T2', title: 'Tahap Dua', description: 'Uji reopen dan perbaikan tugas dependen setelah eskalasi.', dependsOn: ['T1'], doneCriteria: 'ok' },
              { id: 'T3', title: 'Tahap Tiga', description: 'Selesaikan pemeriksaan akhir rantai dependen yang di-reopen.', dependsOn: ['T2'], doneCriteria: 'ok' },
            ],
          }, {
            dept: 'qa', goal: 'Verifikasi', tasks: [
              { id: 'T4', title: 'Verifikasi reopen', description: 'Periksa bukti reopen dan dependensi yang dibuka kembali.', dependsOn: ['T3'], doneCriteria: 'ok' },
            ],
          }],
        });
      }
      return JSON.stringify({ department: 'engineering' });
    };
    const { engine } = makeEngine(store, llm);
    const res = await engine.createTask({ title: 'Uji reopen dependen', description: 'Uji reopen rantai tugas dependen setelah eskalasi diperbaiki', mode: 'project' });
    mapFixtureCoverage(engine, store, res.id);
    await engine.confirmProject(res.id, { confirm: true, acceptAssumptions: true });
    engine.processTask = async () => {};

    const one = store.get().tasks.find((t) => t.title === 'Tahap Satu');
    const two = store.get().tasks.find((t) => t.title === 'Tahap Dua');
    const three = store.get().tasks.find((t) => t.title === 'Tahap Tiga');
    assert.equal(two.status, 'blocked', 'Tahap Dua blocked menunggu Tahap Satu');
    assert.equal(three.status, 'blocked', 'Tahap Tiga blocked menunggu Tahap Dua');

    // Tahap Satu gagal permanen -> seluruh rantai dependen ikut gagal (perilaku lama dipertahankan).
    store.update((s) => {
      const t = s.tasks.find((x) => x.id === one.id);
      t.status = 'failed';
      t.result = 'boom';
      t.completedAt = Date.now();
    });
    engine.refreshBlockedTasks();
    assert.equal(store.get().tasks.find((x) => x.id === two.id).status, 'failed', 'dependen gagal saat pendahulu failed permanen');
    engine.refreshBlockedTasks();
    assert.equal(store.get().tasks.find((x) => x.id === three.id).status, 'failed', 'dependen tingkat dua ikut gagal');

    // Pengguna menjalankan ulang pendahulu (mis. via /api/task/:id/run): seluruh rantai dependen dibuka kembali.
    store.update((s) => {
      const t = s.tasks.find((x) => x.id === one.id);
      t.status = 'queued';
      t.result = '';
      t.completedAt = null;
      t.revisions = 0;
    });
    const reopened = engine.reopenDependents(one.id);
    assert.ok(reopened.includes(two.id), 'reopenDependents mengembalikan id dependen yang dibuka');
    assert.ok(reopened.includes(three.id), 'reopenDependents rekursif membuka dependen tingkat dua');
    const twoReopened = store.get().tasks.find((x) => x.id === two.id);
    const threeReopened = store.get().tasks.find((x) => x.id === three.id);
    assert.ok(['blocked', 'queued'].includes(twoReopened.status), 'dependen kembali aktif (blocked/queued), aktual=' + twoReopened.status);
    assert.equal(twoReopened.status, 'blocked', 'masih menunggu pendahulu selesai (belum dijalankan)');
    assert.equal(threeReopened.status, 'blocked', 'dependen tingkat dua menunggu Tahap Dua selesai');

    // Pendahulu selesai -> dependen otomatis queued (proyek lanjut tanpa mengulang dari awal).
    store.update((s) => {
      const t = s.tasks.find((x) => x.id === one.id);
      t.status = 'done';
      t.result = 'ok';
      t.completedAt = Date.now();
    });
    engine.refreshBlockedTasks();
    assert.equal(store.get().tasks.find((x) => x.id === two.id).status, 'queued', 'dependen queued setelah pendahulu selesai');
    // Tahap Tiga tetap menunggu Tahap Dua sampai Tahap Dua selesai.
    assert.equal(store.get().tasks.find((x) => x.id === three.id).status, 'blocked', 'Tahap Tiga masih menunggu Tahap Dua');
    store.update((s) => {
      const t = s.tasks.find((x) => x.id === two.id);
      t.status = 'done';
      t.result = 'ok';
      t.completedAt = Date.now();
    });
    engine.refreshBlockedTasks();
    assert.equal(store.get().tasks.find((x) => x.id === three.id).status, 'queued', 'rantai lanjut ke Tahap Tiga');
  } finally { cleanupIsolatedStore(dir); }
}

/* ------------------------------------------------------------------ */
/* 4) Arsip tugas lama / final (manual + otomatis)                     */
/* ------------------------------------------------------------------ */
async function testArchiveOldTasks() {
  const { dir, store } = makeStore('ao-rec-archive-');
  try {
    const llm = new LLMClient(store);
    llm.chat = async () => JSON.stringify({ final: 'ok' });
    const { engine } = makeEngine(store, llm);
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;

    const doneOld = await engine.createTask({ title: 'Tugas selesai lama', description: 'arsip otomatis final', department: 'engineering', _bypassProjectIntake: true, _skipAutoRun: true });
    const queuedOld = await engine.createTask({ title: 'Tugas antre tua', description: 'arsip otomatis umur', department: 'research', _bypassProjectIntake: true, _skipAutoRun: true });
    const running = await engine.createTask({ title: 'Tugas sedang jalan', description: 'jangan diarsipkan', department: 'ops', _bypassProjectIntake: true, _skipAutoRun: true });
    const fresh = await engine.createTask({ title: 'Tugas baru', description: 'biarkan di papan', department: 'qa', _bypassProjectIntake: true, _skipAutoRun: true });

    store.update((s) => {
      const d = s.tasks.find((x) => x.id === doneOld.id);
      d.status = 'done'; d.completedAt = now - 10 * day; d.createdAt = now - 12 * day; d.result = 'hasil lama selesai';
      const q = s.tasks.find((x) => x.id === queuedOld.id);
      q.status = 'queued'; q.createdAt = now - 40 * day;
      const r = s.tasks.find((x) => x.id === running.id);
      r.status = 'in_progress'; r.createdAt = now - 60 * day;
      const f = s.tasks.find((x) => x.id === fresh.id);
      f.createdAt = now - day;
    });

    const res = engine.autoArchiveTasks(now);
    assert.ok(res.archived >= 2, 'minimal 2 tugas lama diarsipkan otomatis, aktual=' + res.archived);

    const st = store.get();
    const dArch = st.tasks.find((x) => x.id === doneOld.id);
    const qArch = st.tasks.find((x) => x.id === queuedOld.id);
    const rArch = st.tasks.find((x) => x.id === running.id);
    const fArch = st.tasks.find((x) => x.id === fresh.id);
    assert.ok(dArch.archivedAt, 'tugas final lama diarsipkan');
    assert.equal(dArch.archivedReason, 'auto_final', 'alasan arsip otomatis final');
    assert.ok(qArch.archivedAt, 'tugas berumur > 1 bulan diarsipkan');
    assert.equal(qArch.archivedReason, 'auto_age', 'alasan arsip otomatis umur');
    assert.ok(!rArch.archivedAt, 'tugas yang sedang dikerjakan tidak diarsipkan');
    assert.ok(!fArch.archivedAt, 'tugas baru tidak diarsipkan');

    // Arsip bukan hapus: data tetap ada & bisa dicari.
    assert.equal(st.tasks.length, 4, 'tidak ada tugas yang dihapus');
    const found = engine.listArchivedTasks('selesai lama');
    assert.equal(found.length, 1, 'pencarian arsip menemukan tugas');
    assert.equal(found[0].id, doneOld.id);
    assert.equal(engine.listArchivedTasks('tidak-ada-yang-cocok').length, 0, 'pencarian tanpa hasil mengembalikan kosong');

    // Buka lagi dari arsip.
    const un = engine.unarchiveTask(doneOld.id);
    assert.ok(un && !un.archivedAt, 'tugas bisa dibuka kembali dari arsip');
    assert.equal(engine.listArchivedTasks('').length, 1, 'arsip berkurang setelah dibuka kembali');

    // Arsip manual (tugas final/fresh).
    const manual = engine.archiveTask(fresh.id, 'manual');
    assert.ok(manual.archivedAt, 'arsip manual berhasil');
    assert.equal(manual.archivedReason, 'manual');

    // State tersimpan ke disk (arsip tidak hilang saat restart).
    store.saveNow();
    const onDisk = JSON.parse(fs.readFileSync(store.STATE_FILE, 'utf8'));
    assert.ok(onDisk.tasks.find((x) => x.id === fresh.id).archivedAt, 'status arsip tersimpan di disk');
    assert.equal(onDisk.tasks.length, 4, 'tugas arsip tetap tersimpan di state');

    // Papan utama UI menyaring arsip.
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    assert.ok(/filter\(\(t\) => !t\.archivedAt\)/.test(appJs), 'papan tugas UI menyaring tugas arsip');
    assert.ok(/id="archive-panel"/.test(fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8')), 'panel arsip tersedia di UI');
  } finally { cleanupIsolatedStore(dir); }
}

/* ------------------------------------------------------------------ */
/* 5) Rencana & laporan proyek utuh (tidak terpotong di UI)            */
/* ------------------------------------------------------------------ */
async function testFullPlanAndReportReadable() {
  const { dir, store } = makeStore('ao-rec-plan-');
  try {
    const llm = new LLMClient(store);
    const longNote = 'Rincian teknis panjang. '.repeat(120); // > 2500 karakter
    llm.chat = async (messages) => {
      const sys = String(messages?.[0]?.content || '');
      if (isPlanPrompt(sys)) {
        return JSON.stringify({
          summary: 'Rencana panjang ' + longNote.slice(0, 900),
          questions: ['Apakah perlu multi-bahasa?'], assumptions: ['Asumsi A'], risks: ['Risiko B'],
          order: ['Langkah 1', 'Langkah 2', 'Langkah 3'], askConfirmation: true, agreement: 'ok',
          divisions: [{
            dept: 'engineering', goal: 'Bangun ' + longNote.slice(0, 500),
            tasks: [{ id: 'T1', title: 'Implementasi inti',
              description: 'Uji implementasi inti sesuai rencana panjang ini.\n' + longNote,
              dependsOn: [], doneCriteria: 'Semua fitur jalan' }],
          }, {
            dept: 'qa', goal: 'Verifikasi', tasks: [
              { id: 'T2', title: 'Verifikasi rencana panjang', description: 'Periksa bukti implementasi inti dan kelengkapan rencana panjang.', dependsOn: ['T1'], doneCriteria: 'bukti lengkap' },
            ],
          }],
        });
      }
      if (isSummaryPrompt(sys)) return 'Laporan akhir panjang: ' + longNote;
      return JSON.stringify({ department: 'engineering' });
    };
    const { engine } = makeEngine(store, llm);
    const res = await engine.createTask({ title: 'Uji rencana panjang', description: 'Uji implementasi inti sesuai rencana panjang', mode: 'project' });

    const p = store.get().projects.find((x) => x.id === res.id);
    assert.ok(String(p.planText || '').length > 1200, 'planText tersimpan utuh (>1200 char), aktual=' + String(p.planText || '').length);
    assert.ok(String(p.planText).includes('Implementasi inti'), 'rencana memuat judul tugas');
    assert.ok(String(p.planText).includes('Kriteria selesai'), 'rencana memuat kriteria selesai');
    assert.ok(String(p.planText).includes('Semua fitur jalan'), 'kriteria selesai utuh (tidak terpotong)');

    mapFixtureCoverage(engine, store, res.id);
    await engine.confirmProject(res.id, { confirm: true, acceptAssumptions: true });
    const task = store.get().tasks.find((t) => t.title === 'Implementasi inti');
    const implBody = '# Implementasi Inti\nSemua fitur jalan sesuai rencana panjang yang disetujui.\n';
    fs.writeFileSync(path.join(store.WORKSPACE, 'implementasi-inti.md'), implBody);
    store.update((s) => {
      const t = s.tasks.find((x) => x.id === task.id);
      t.status = 'done'; t.result = 'implementasi-inti.md selesai'; t.completedAt = Date.now();
      t.steps = [{ at: Date.now(), tool: 'write_file', args: { path: 'implementasi-inti.md' }, ok: true, output: 'implementasi-inti.md ditulis', file: { path: 'implementasi-inti.md', bytes: Buffer.byteLength(implBody) } }];
      const qaT = (s.tasks || []).find((x) => x.projectId === res.id && x.department === 'qa');
      if (qaT) { qaT.status = 'done'; qaT.completedAt = Date.now(); qaT.review = { approved: true, qaEvidence: { status: 'verified' } }; }
    });
    await engine.reviewTask(task.id, task.assignedTo, 'implementasi-inti.md selesai');
    assert.equal(store.get().tasks.find((x) => x.id === task.id).status, 'done', 'tugas produksi DONE dengan bukti nyata');
    await engine.summarizeProject(res.id);
    const p2 = store.get().projects.find((x) => x.id === res.id);
    assert.equal(p2.status, 'done', 'proyek selesai');
    assert.ok(String(p2.report || '').length > 1200, 'report tersimpan utuh (>1200 char), aktual=' + String(p2.report || '').length);
    assert.ok(String(p2.report).includes('Rincian teknis panjang.'), 'isi laporan utuh');

    // Sanitasi API: state memuat planText/report penuh (tanpa potongan).
    const { StateStore } = require('../lib/store');
    const roundtrip = JSON.parse(JSON.stringify(store.get()));
    const reloaded = new StateStore({ dataDir: store.DATA_DIR, workspace: store.WORKSPACE, root: dir });
    const merged = reloaded.mergeDefaults(roundtrip, reloaded.defaultState());
    const rp = merged.projects.find((x) => x.id === res.id);
    assert.ok(String(rp.planText || '').length > 1200, 'planText tetap utuh setelah load/merge');
    assert.ok(String(rp.report || '').length > 1200, 'report tetap utuh setelah load/merge');

    // UI: tidak ada lagi pemotongan 1200 karakter untuk rencana/laporan, ada modal dokumen penuh.
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
    const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.ok(!/planText \|\| ''\)\)\.slice\(0, 1200\)/.test(appJs), 'tidak ada slice(0,1200) untuk planText');
    assert.ok(!/report \|\| ''\)\)\.slice\(0, 1200\)/.test(appJs), 'tidak ada slice(0,1200) untuk report');
    assert.ok(/openDocModal/.test(appJs), 'UI punya modal dokumen penuh');
    assert.ok(/project-doc/.test(appJs), 'tombol buka rencana/laporan lengkap ada');
    assert.ok(/id="doc-modal"/.test(html), 'modal dokumen penuh ada di HTML');
    assert.ok(/doc-copy/.test(html), 'tombol salin dokumen ada');
  } finally { cleanupIsolatedStore(dir); }
}

async function main() {
  const tests = [
    ['hasil terpotong dilanjutkan otomatis lalu digabung', testTruncatedResponseContinuedAndMerged],
    ['proyek semua terminal menutup status + ringkasan kegagalan', testTerminalProjectClosesWithFailureSummary],
    ['retry tugas eskalasi membuka kembali tugas dependen', testRetryEscalatedReopensDependents],
    ['arsip tugas lama (manual + otomatis, tidak menghapus)', testArchiveOldTasks],
    ['rencana & laporan proyek utuh dan terbaca penuh di UI', testFullPlanAndReportReadable],
  ];
  let pass = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log('OK  -', name);
      pass++;
    } catch (err) {
      console.log('FAIL-', name);
      console.error(err && err.stack || err);
    }
  }
  console.log(`\n${pass}/${tests.length} lulus`);
  if (pass !== tests.length) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
