'use strict';

/**
 * Tes perilaku revisi rencana proyek (isolated store + model mock, TIDAK menyentuh papan nyata):
 *  (a) kirim revisi lewat confirmProject({confirm:false, feedback}) → feedback tersimpan di
 *      kartu proyek, status proyek kembali waiting_confirm, TIDAK ada tugas divisi.
 *  (b) rencana LENGKAP berubah sesuai revisi (judul/isi tugas, divisi, kriteria selesai) —
 *      bukan fallback generik yang sama seperti sebelum revisi.
 *  (c) QA rencana (Aegis) diperiksa ULANG: status berubah (ditolak → lolos) dan jumlah
 *      item yang dicek tercatat ulang, bukan menyalin hasil lama.
 *  (d) model yang mengabaikan revisi (mengembalikan rencana lama / gagal) tetap menghasilkan
 *      rencana yang berubah sesuai revisi (jalur fallback deterministik berbasis revisi).
 *  (e) UI: tombol "Kirim masukan/revisi" memakai dialog dalam aplikasi (textarea + Kirim/Batal),
 *      bukan prompt() browser.
 *  (f) papan nyata TIDAK dihapus/diubah: proyek Kana Cafe tetap ada, 0 tugas, status tetap.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');
const { LLMClient } = require('../lib/ollama');
const { Toolbox } = require('../lib/tools');

const ROOT = path.resolve(__dirname, '..');
const REAL_STATE = path.resolve(process.env.AGENT_OFFICE_DATA_DIR || path.join(ROOT, 'data'), 'state.json');
let pass = 0, fail = 0;

async function test(name, fn) {
  try { await fn(); pass++; console.log(`  PASS  ${name}`); }
  catch (err) { fail++; console.log(`  FAIL  ${name}\n        ↳ ${err.message}`); }
}

const KEYS = [
  'tujuan', 'hasil', 'fitur', 'data', 'backend', 'aset', 'platform', 'keamanan', 'pengujian',
  'publikasi', 'batasan', 'form', 'pembayaran', 'admin', 'hosting',
  'engine', 'aset-game', 'save', 'platform-rilis', 'distribusi', 'offline', 'format', 'sumber', 'output-riset',
];

function checklist() {
  return KEYS.map((key) => ({
    key,
    status: ['pembayaran', 'admin', 'hosting', 'engine', 'aset-game', 'save', 'platform-rilis', 'distribusi', 'offline', 'format', 'sumber', 'output-riset'].includes(key) ? 'excluded' : 'included',
    note: '', assumption: '', question: '',
  }));
}

/** Rencana awal: generik dan tidak menyinggung revisi apa pun. */
function planAwal() {
  return JSON.stringify({
    summary: 'Rencana awal yang masih umum untuk proyek ini.',
    questions: [], assumptions: [],
    checklist: checklist(),
    divisions: [
      { dept: 'engineering', goal: 'Kerjakan inti permintaan', tasks: [
        { id: 'T1', title: 'Kerjakan inti proyek', description: 'Kerjakan bagian inti permintaan user.', dependsOn: [], doneCriteria: 'File berubah dan ada output tes.' },
      ] },
      { dept: 'qa', goal: 'Periksa bukti read-only', tasks: [
        { id: 'T2', title: 'Verifikasi bukti nyata', description: 'Periksa bukti Engineering.', dependsOn: ['T1'], doneCriteria: 'Semua bukti terverifikasi.' },
      ] },
    ],
    order: ['Engineering', 'QA'], risks: [], askConfirmation: true, agreement: 'Rencana awal siap dikonfirmasi.',
  });
}

/** Rencana hasil revisi: benar-benar memuat butir revisi user. */
function planRevisi() {
  return JSON.stringify({
    summary: 'Web Kana Cafe dengan login admin, pesanan pembeli, pembayaran barcode statis, idempotency key, dan hosting gratis terbukti.',
    questions: [], assumptions: ['Tidak memakai payment gateway berbayar.'],
    checklist: KEYS.map((key) => ({
      key,
      status: ['pembayaran', 'admin', 'hosting', 'form', 'data', 'backend', 'keamanan', 'pengujian', 'tujuan', 'hasil', 'fitur', 'aset', 'platform', 'publikasi', 'batasan'].includes(key) ? 'included' : 'excluded',
      note: '', assumption: '', question: '',
    })),
    divisions: [
      { dept: 'engineering', goal: 'Backend + frontend Kana Cafe sesuai revisi', tasks: [
        { id: 'T1', title: 'Backend SQLite menu/pesanan/pembayaran + idempotency key', description: 'Buat web Kana Cafe dengan backend SQLite dan form kontak. Node.js + SQLite, POST menu/pesanan/pembayaran, idempotency key khusus anti pembayaran berlipat klik terus.', dependsOn: [], doneCriteria: 'POST 200/201 + body respons + SELECT read-back; tes 10x key sama tidak berlipat SELECT COUNT.',
          requirementIds: ['req-a4710d2d5192', 'req-d6b079e3dc72'] },
        { id: 'T2', title: 'Admin login + kelola menu/pesanan', description: 'Login admin pemilik, admin menu/harga tambah/edit/hapus + admin pesanan/pembayaran verifikasi terima/tolak, tersimpan SQLite tampil di web. Website untuk dijual.', dependsOn: ['T1'], doneCriteria: 'File berubah + bukti POST/GET admin + tampil di web.',
          requirementIds: ['req-1ab64d12ef42', 'req-43b843912fdc'] },
        { id: 'T3', title: 'Halaman pembeli responsif + barcode statis', description: 'Web Kana Cafe responsif tab/PC/laptop/Android/iOS. Pembeli tambah pesanan sendiri, nomor meja/nama, stok habis, riwayat, status pending/diterima/ditolak, bukti pembayaran foto. Pembayaran barcode STATIS, pembeli masukkan total manual sendiri, bukan QRIS dinamis/tanpa gateway. Design clover berdaun empat garis coklat abu isi putih tulang tulisan hijau.', dependsOn: ['T1'], doneCriteria: 'File berubah + bukti render desktop & mobile.',
          requirementIds: ['req-34280fa33ec6', 'req-108e510bdfd3', 'req-6c3d00a36dd2', 'req-8f6393e68a35'] },
      ] },
      { dept: 'ops', goal: 'Hosting gratis terbukti', tasks: [
        { id: 'T4', title: 'Verifikasi hosting online gratis SQLite', description: 'Hosting online gratis SQLite TERBUKTI (layanan, URL sumber resmi, tanggal cek, batas free tier/persistensi/sleep, fallback bila belum terbukti); tidak bayar layanan.', dependsOn: [], doneCriteria: 'URL sumber resmi + tanggal cek + batas free tier + fallback.',
          requirementIds: ['req-fd867f0a3215', 'req-5e61a177df00'] },
      ] },
      { dept: 'qa', goal: 'Verifikasi ulang bukti read-only', tasks: [
        { id: 'T5', title: 'Verifikasi bukti nyata terhadap revisi user', description: 'Periksa isi diff, output tes, POST/SELECT, bukti render luar + mobile.',
          dependsOn: ['T1', 'T2', 'T3', 'T4'], doneCriteria: 'Semua bukti tahap sebelumnya terverifikasi PASS.',
          verificationIds: ['req-a4710d2d5192', 'req-34280fa33ec6', 'req-1ab64d12ef42', 'req-43b843912fdc', 'req-108e510bdfd3', 'req-6c3d00a36dd2', 'req-d6b079e3dc72', 'req-fd867f0a3215', 'req-8f6393e68a35', 'req-5e61a177df00'] },
      ] },
    ],
    order: ['Backend', 'Admin', 'Pembeli', 'Hosting', 'QA'],
    risks: ['Kuota layanan gratis habis'], askConfirmation: true,
    agreement: 'Rencana revisi Kana Cafe siap dikonfirmasi.',
  });
}

function makeEngine(store, handler) {
  const llm = new LLMClient(store);
  llm.chat = handler;
  const engine = new AgentEngine({ store, llm, tools: new Toolbox(store) });
  engine.broadcast = () => {};
  return engine;
}

async function waitPlan(store, projectId, want) {
  for (let i = 0; i < 400; i++) {
    const p = store.get().projects.find((x) => x.id === projectId);
    if (p && p.plan && p.planQa && want(p)) return p;
    await new Promise((r) => setImmediate(r));
  }
  return store.get().projects.find((x) => x.id === projectId);
}

const REVISI = [
  'REVISI MATANG Web Kana Cafe: responsif tab/PC/laptop/Android/iOS, web untuk dijual',
  'login admin pemilik',
  'admin menu/harga tambah/edit/hapus + admin pesanan/pembayaran verifikasi terima/tolak, tersimpan SQLite tampil di web',
  'pembeli tambah pesanan sendiri, nomor meja/nama, stok habis, riwayat, status pending/diterima/ditolak, bukti pembayaran foto',
  'pembayaran barcode STATIS, pembeli masukkan total manual sendiri, bukan QRIS dinamis/tanpa gateway',
  'idempotency key khusus anti pembayaran berlipat klik terus, tes 10x key sama tidak berlipat SELECT COUNT',
  'hosting online gratis SQLite TERBUKTI (layanan, URL sumber resmi, tanggal cek, batas free tier/persistensi/sleep, fallback bila belum terbukti)',
  'design clover berdaun empat garis coklat abu isi putih tulang tulisan hijau',
  'tidak bayar layanan',
].join('; ');

async function main() {
  console.log('=== TES REVISI RENCANA PROYEK (ISOLATED STORE + MODEL MOCK) ===');
  const realStateBaseline = fs.existsSync(REAL_STATE) ? fs.readFileSync(REAL_STATE) : null;

  await test('(a) kirim revisi → tersimpan di kartu proyek, tanpa tugas divisi', async () => {
    const iso = createIsolatedStore('ao-revisi-simpan-');
    try {
      const store = iso.store;
      let calls = 0;
      const engine = makeEngine(store, async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        if (/rencana proyek/i.test(sys)) { calls += 1; return calls === 1 ? planAwal() : planRevisi(); }
        return JSON.stringify({ department: 'engineering' });
      });
      const res = await engine.createTask({
        title: 'Web Kana Cafe — clover berdaun empat',
        description: 'Buat web Kana Cafe dengan backend SQLite dan form kontak.',
        mode: 'project',
      });
      const before = await waitPlan(store, res.id, (p) => !!p.planQa);
      assert.equal(before.status, 'waiting_confirm', 'rencana awal menunggu konfirmasi');
      assert.equal(store.get().tasks.length, 0, 'belum ada tugas divisi');

      const after = await engine.confirmProject(res.id, { confirm: false, feedback: REVISI });
      assert.equal(after.id, res.id, 'proyek yang SAMA (tidak ada proyek duplikat)');
      assert.equal(store.get().projects.length, 1, 'tetap satu proyek');
      assert.equal((after.feedback || []).length, 1, 'revisi tersimpan di kartu proyek');
      assert.equal(after.feedback[0], REVISI, 'isi revisi tersimpan apa adanya');
      assert.equal(after.status, 'waiting_confirm', 'kembali menunggu konfirmasi user');
      assert.equal(store.get().tasks.length, 0, 'tidak ada tugas divisi dibuat oleh revisi');
      assert.equal(after.plan.feedbackApplied.length, 1, 'rencana mencatat revisi yang diterapkan');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(b) rencana LENGKAP berubah sesuai revisi (bukan fallback generik yang sama)', async () => {
    const iso = createIsolatedStore('ao-revisi-berubah-');
    try {
      const store = iso.store;
      let calls = 0;
      const prompts = [];
      const engine = makeEngine(store, async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        if (/rencana proyek/i.test(sys)) {
          calls += 1;
          prompts.push(String(messages?.[1]?.content || ''));
          return calls === 1 ? planAwal() : planRevisi();
        }
        return JSON.stringify({ department: 'engineering' });
      });
      const res = await engine.createTask({
        title: 'Web Kana Cafe — clover berdaun empat',
        description: 'Buat web Kana Cafe dengan backend SQLite dan form kontak.',
        mode: 'project',
      });
      const before = await waitPlan(store, res.id, (p) => !!p.planQa);
      const beforeTitles = before.plan.divisions.flatMap((d) => d.tasks.map((t) => t.title));
      const beforeSummary = before.plan.summary;
      assert.equal(before.plan.version, 1, 'rencana awal diberi versi 1');
      assert.equal(before.plan.revisionCount, 0, 'rencana awal mencatat 0 revisi');

      const after = await engine.confirmProject(res.id, { confirm: false, feedback: REVISI });
      assert.equal(after.plan.version, 2, 'rencana setelah revisi menjadi versi 2');
      assert.equal(after.plan.revisionCount, 1, 'rencana baru mencatat satu revisi masuk');
      assert.equal(after.planHistory.length, 1, 'versi lama disimpan dalam histori');
      assert.match(after.planHistory[0].planText, /Rencana Proyek:/, 'histori mempertahankan isi rencana awal lengkap');
      assert.equal(calls, 2, 'Nova menyusun ulang rencana sekali');
      assert.match(prompts[1], /CURRENT_SPEC/, 'revisi diteruskan ke Nova lewat CURRENT_SPEC di prompt');
      assert.ok(prompts[1].includes('idempotency key'), 'butir revisi ada di prompt Nova');

      const afterTitles = after.plan.divisions.flatMap((d) => d.tasks.map((t) => t.title));
      assert.notEqual(after.plan.summary, beforeSummary, 'ringkasan rencana berubah');
      assert.notDeepEqual(afterTitles, beforeTitles, 'daftar tugas rencana berubah');
      assert.ok(afterTitles.some((t) => /idempotency/i.test(t)), 'tugas memuat idempotency key dari revisi');
      assert.ok(afterTitles.some((t) => /admin/i.test(t)), 'tugas memuat admin dari revisi');
      assert.ok(after.plan.divisions.some((d) => d.dept === 'ops'), 'divisi hosting (ops) muncul dari revisi');
      const allDone = after.plan.divisions.flatMap((d) => d.tasks.map((t) => t.doneCriteria)).join(' ');
      assert.match(allDone, /10x key sama/i, 'kriteria selesai memuat uji idempotensi dari revisi');
      assert.match(String(after.planText || ''), /Masukan\/revisi|idempotency/i, 'rencana lengkap (planText) memuat revisi');
      // Rencana lengkap benar-benar tersimpan di kartu proyek.
      assert.equal(after.plan.source, 'llm', 'rencana hasil model dipakai apa adanya');
      assert.ok((after.plan.divisions || []).flatMap((d) => d.tasks).length >= 4, 'rencana lengkap berisi tugas konkret');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(c) QA rencana diperiksa ULANG: status berubah dan item dicek dihitung ulang', async () => {
    const iso = createIsolatedStore('ao-revisi-qa-');
    try {
      const store = iso.store;
      let calls = 0;
      const engine = makeEngine(store, async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        if (/rencana proyek/i.test(sys)) {
          calls += 1;
          // Rencana awal sengaja KABUR (tanpa QA, tanpa kriteria) agar ditolak Aegis.
          if (calls === 1) {
            return JSON.stringify({
              summary: 'Bikin web',
              questions: [], assumptions: [], checklist: [],
              divisions: [{ dept: 'engineering', goal: 'Kerjakan', tasks: [
                { id: 'T1', title: 'Buat website', description: 'Bikin halaman', dependsOn: [], doneCriteria: '' },
              ] }],
              order: [], risks: [], askConfirmation: true, agreement: 'ok',
            });
          }
          return planRevisi();
        }
        return JSON.stringify({ department: 'engineering' });
      });
      const res = await engine.createTask({
        title: 'Web Kana Cafe — clover berdaun empat',
        description: 'Buat web Kana Cafe dengan backend SQLite dan form kontak.',
        mode: 'project',
      });
      const before = await waitPlan(store, res.id, (p) => !!p.planQa);
      assert.equal(before.planQa.approved, false, 'rencana awal DITOLAK QA rencana');
      assert.ok(before.planQa.shortfalls.length > 0, 'ada kekurangan tercatat');
      const beforeQaAt = before.planQa.at;
      const beforeShortfalls = before.planQa.shortfalls.length;

      const after = await engine.confirmProject(res.id, { confirm: false, feedback: REVISI });
      assert.equal(after.planQa.approved, true, 'rencana revisi LOLOS QA rencana: ' + JSON.stringify(after.planQa.shortfalls));
      assert.equal(after.planQa.shortfalls.length, 0, 'kekurangan hilang setelah revisi');
      assert.notEqual(after.planQa.shortfalls.length, beforeShortfalls, 'status QA berubah (ditolak → lolos)');
      assert.ok(after.planQa.checkedItems > 0, 'QA rencana menghitung ulang item yang dicek');
      assert.ok(after.planQa.at >= beforeQaAt, 'QA rencana dijalankan ulang (cap waktu baru)');
      assert.equal(after.plan.qaReview.approved, true, 'hasil QA tersimpan di rencana');
      assert.match(String(after.planText || ''), /Gerbang QA rencana \(Aegis\): LOLOS/);
      assert.equal(store.get().tasks.length, 0, 'tugas divisi tetap belum dibuat sebelum konfirmasi');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(d) model gagal/mengabaikan revisi → rencana tetap berubah sesuai revisi (fallback berbasis revisi)', async () => {
    const iso = createIsolatedStore('ao-revisi-fallback-');
    try {
      const store = iso.store;
      let calls = 0;
      const engine = makeEngine(store, async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        if (/rencana proyek/i.test(sys)) {
          calls += 1;
          if (calls === 1) return planAwal();
          // Panggilan kedua: model mengembalikan rencana yang SAMA (mengabaikan revisi).
          return planAwal();
        }
        return JSON.stringify({ department: 'engineering' });
      });
      const res = await engine.createTask({
        title: 'Web Kana Cafe — clover berdaun empat',
        description: 'Buat web Kana Cafe dengan backend SQLite dan form kontak.',
        mode: 'project',
      });
      const before = await waitPlan(store, res.id, (p) => !!p.planQa);
      const beforeTitles = before.plan.divisions.flatMap((d) => d.tasks.map((t) => t.title));

      const after = await engine.confirmProject(res.id, { confirm: false, feedback: REVISI });
      const afterTitles = after.plan.divisions.flatMap((d) => d.tasks.map((t) => t.title));
      assert.equal(after.plan.source, 'feedback-fallback', 'dipakai jalur fallback berbasis revisi');
      assert.notDeepEqual(afterTitles, beforeTitles, 'rencana tetap berubah walau model mengabaikan revisi');
      assert.ok(afterTitles.some((t) => /pembayaran|pesanan/i.test(t)), 'tugas memuat alur pembayaran/pesanan dari revisi');
      assert.ok(afterTitles.some((t) => /hosting/i.test(t)), 'tugas memuat hosting dari revisi');
      assert.ok(afterTitles.some((t) => /admin/i.test(t)), 'tugas memuat admin dari revisi');
      assert.ok(after.plan.divisions.some((d) => d.dept === 'qa'), 'QA tetap ada');
      const qaDiv = after.plan.divisions.find((d) => d.dept === 'qa');
      assert.match(String(qaDiv.tasks[0].description || ''), /revisi/i, 'QA memeriksa ulang terhadap butir revisi');
      assert.equal(after.planQa.approved, true, 'rencana fallback berbasis revisi lolos QA rencana');
      assert.equal(store.get().tasks.length, 0, 'tanpa tugas divisi');
      assert.equal(after.status, 'waiting_confirm', 'tetap menunggu konfirmasi user');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(e) UI memakai dialog dalam aplikasi (textarea + Kirim/Batal), bukan prompt() browser', async () => {
    const app = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
    const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');

    // Handler tombol revisi rencana tidak lagi memanggil prompt().
    const fbHandler = app.slice(app.indexOf("closest('.project-feedback')"), app.indexOf("closest('.project-execute')"));
    assert.ok(fbHandler.length > 50, 'handler .project-feedback ditemukan');
    assert.doesNotMatch(fbHandler, /\bprompt\(/, 'tombol revisi rencana TIDAK memakai prompt() browser');
    assert.match(fbHandler, /openRevisionModal\(/, 'tombol revisi membuka dialog dalam aplikasi');

    for (const id of ['revision-modal', 'revision-modal-title', 'revision-modal-close', 'revision-text', 'revision-submit', 'revision-cancel', 'revision-error']) {
      assert.ok(html.includes(`id="${id}"`), `elemen dialog revisi ada: #${id}`);
    }
    assert.match(html, /<textarea id="revision-text"[^>]*rows="12"/, 'textarea besar untuk revisi');
    assert.match(html, /id="revision-submit"[^>]*>Kirim revisi</, 'tombol kirim ada');
    assert.match(html, /id="revision-cancel"[^>]*>Batal</, 'tombol batal ada');
    assert.match(app, /function openRevisionModal/, 'helper buka dialog ada');
    assert.match(app, /function closeRevisionModal/, 'helper tutup dialog ada');
    assert.match(app, /function submitRevision/, 'helper kirim revisi ada');
    assert.match(app, /confirm: false, feedback/, 'dialog mengirim feedback ke endpoint confirm');
    assert.match(css, /\.revision-text\s*\{[^}]*min-height:\s*220px/, 'textarea revisi besar & bisa di-resize');
    // Revisi & status QA tampil di kartu proyek.
    assert.match(app, /Masukan\/revisi tersimpan/, 'kartu proyek menampilkan revisi tersimpan');
    assert.match(app, /QA rencana: LOLOS|QA rencana: DITOLAK/, 'kartu proyek menampilkan status QA rencana');
  });

  await test('(f) tes isolated tidak mengubah papan nyata, apa pun status proyek pengguna', async () => {
    if (!fs.existsSync(REAL_STATE)) {
      console.log('        (SKIP) data/state.json belum ada');
      return;
    }
    assert.ok(realStateBaseline, 'baseline papan nyata diambil sebelum tes isolated');
    assert.ok(realStateBaseline.equals(fs.readFileSync(REAL_STATE)), 'byte papan nyata sama sebelum dan sesudah tes isolated');
  });

  console.log(`\n=== HASIL TES REVISI: ${pass}/${pass + fail} lulus ===`);
  if (fail) process.exitCode = 1;
}

main().catch((err) => { console.error(err && err.stack || err); process.exit(1); });
