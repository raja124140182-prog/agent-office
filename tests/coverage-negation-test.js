'use strict';

/**
 * Tes coverage requirement negasi (Checkpoint B, deterministik + isolated store):
 *  POSITIF — requirement negasi/larangan/status tercakup bila tugas produksi
 *  yang terpetakan eksplisit mengimplementasikan perilaku diminta, tanpa
 *  konflik polaritas palsu dari kata "ganti", "sesi", "ditolak", "tanpa", "tidak":
 *   (p1) ganti token meja (dengan larangan turunan di tugas),
 *   (p2) sesi token + validasi server + larangan menganggap insert sebagai bukti sesi,
 *   (p3) status pending/diterima/ditolak,
 *   (p4) larangan cara (bukan barcode pembayaran dinamis, tanpa gateway),
 *   (p5) larangan kondisional "jangan terima tanpa bukti" vs tugas "terima dengan bukti".
 *  NEGATIF — konflik polaritas hanya bila tugas melakukan kebalikan requirement:
 *   (n1) requirement mewajibkan penolakan tanpa kredensial, tugas menerima,
 *   (n2) requirement melarang cara X, tugas memakai cara X,
 *   (n3) larangan kondisional, tugas melakukan hal terlarang dalam kondisi terlarang.
 *  (e1) QA rencana menolak rencana yang tugasnya berkonflik polaritas.
 *  (e2) QA memakai verificationIds (bukan requirementIds) — laporan coverage
 *  hanya dari tugas produksi non-QA.
 */

const assert = require('node:assert/strict');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');
const Coverage = require('../lib/requirement-coverage');

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log(`  PASS  ${name}`); }
  catch (err) { fail++; console.log(`  FAIL  ${name}\n        ↳ ${err.message}`); }
}

function coverOf(requirementText, taskFields) {
  const tasks = taskFields.map((fields, index) => ({ id: `T${index + 1}`, ...fields }));
  return Coverage.requirementTaskCoverage({ id: 'req-test', text: requirementText }, tasks);
}

test('(p1) "ganti" di requirement + larangan turunan di tugas bukan konflik', () => {
  const coverage = coverOf('ganti token meja setiap sesi selesai', [
    { title: 'Ganti token meja', description: 'Ganti token meja saat sesi selesai; jangan ganti token tanpa konfirmasi pemilik.', doneCriteria: 'Token baru terbit dan tercatat.' },
  ]);
  assert.equal(coverage.polarityConflict, false, `konflik palsu: ${coverage.polarityConflicts}`);
  assert.equal(coverage.covered, true, 'requirement ganti token tercakup');
});

test('(p2) sesi token + validasi server + larangan insert sebagai bukti sesi tercakup', () => {
  const coverage = coverOf('tabel sesi token dan validasi sesi di server; jangan anggap insert sebagai bukti sesi', [
    { title: 'Validasi sesi token di server', description: 'Buat tabel sesi token dengan validasi sesi di server; insert bukan bukti sesi, sesi hanya valid lewat validasi server.', doneCriteria: 'Sesi tanpa token valid ditolak server.' },
  ]);
  assert.equal(coverage.polarityConflict, false, `konflik palsu: ${coverage.polarityConflicts}`);
  assert.equal(coverage.covered, true, 'requirement sesi validasi tercakup');

  // Pasangan positif/negatif dari domain lain: struktur predikat, bukan frasa tetap.
  const otherReq = 'tabel persetujuan dan pemeriksaan pengaju di server; jangan sebut lampiran sebagai bukti persetujuan';
  const patuh = coverOf(otherReq, [
    { title: 'Pemeriksaan pengaju di server', description: 'Buat tabel persetujuan dengan pemeriksaan pengaju di server; lampiran bukan bukti persetujuan; persetujuan hanya lewat pemeriksaan server.' },
  ]);
  assert.equal(patuh.polarityConflict, false, `konflik palsu domain lain: ${patuh.polarityConflicts}`);
  assert.equal(patuh.covered, true, 'tugas menyatakan X bukan Y → tercakup');
  const konflik = coverOf(otherReq, [
    { title: 'Anggap lampiran sebagai bukti persetujuan', description: 'Anggap lampiran sebagai bukti persetujuan; persetujuan langsung dari lampiran.' },
  ]);
  assert.equal(konflik.polarityConflict, true, 'tugas memperlakukan X sebagai Y → konflik');
  assert.equal(konflik.covered, false);

  const reqCukup = 'tabel mutasi dan audit saldo di server; lampiran saja tidak cukup membuktikan saldo';
  const validasiLain = coverOf(reqCukup, [
    { title: 'Audit saldo di server', description: 'Buat tabel mutasi dan audit saldo di server; lampiran bukan bukti saldo; saldo hanya sah lewat audit server.' },
  ]);
  assert.equal(validasiLain.polarityConflict, false, `konflik palsu "tidak cukup membuktikan": ${validasiLain.polarityConflicts}`);
  assert.equal(validasiLain.covered, true, 'validasi Y lewat cara lain → tercakup');
  const pakaiLampiran = coverOf(reqCukup, [
    { title: 'Pakai lampiran sebagai bukti saldo', description: 'Saldo diterima dari lampiran tanpa audit saldo di server.' },
  ]);
  assert.equal(pakaiLampiran.polarityConflict, true, 'memakai X sebagai bukti Y → konflik');
  assert.equal(pakaiLampiran.covered, false);

  // Bentuk 1 (relasi ditolak) tetap menolak X, bukan Y.
  const relasiDitolak = coverOf('lampiran bukan bukti persetujuan', [
    { title: 'Pemeriksaan', description: 'Persetujuan lewat pemeriksaan; lampiran tidak dipakai.' },
  ]);
  assert.equal(relasiDitolak.polarityConflict, false, `konflik palsu relasi ditolak: ${relasiDitolak.polarityConflicts}`);
  assert.equal(relasiDitolak.covered, true, 'X bukan bukti Y → X ditolak, Y tetap netral');

  // Bentuk 2 ("X bukan <frasa benda>" tanpa kata relasi): Y yang dilarang,
  // X tetap positif. Dibuktikan pada dua domain berbeda.
  const bentukBenda = [
    {
      req: 'laporan bukan dokumen cetak, tanpa tinta',
      patuh: 'laporan digital; dokumen cetak tidak dipakai; tanpa tinta',
      konflik: 'laporan dokumen cetak; tanpa tinta',
    },
    {
      req: 'notifikasi bukan pesan suara, tanpa panggilan',
      patuh: 'notifikasi teks; pesan suara tidak dipakai; tanpa panggilan',
      konflik: 'notifikasi memakai pesan suara; tanpa panggilan',
    },
  ];
  for (const { req, patuh: teksPatuh, konflik: teksKonflik } of bentukBenda) {
    const ok = coverOf(req, [{ title: 'Tugas patuh', description: teksPatuh }]);
    assert.equal(ok.polarityConflict, false, `konflik palsu "X bukan frasa benda": ${req} → ${ok.polarityConflicts}`);
    assert.equal(ok.covered, true, `tugas patuh tercakup: ${req}`);
    const salah = coverOf(req, [{ title: 'Tugas memakai Y', description: teksKonflik }]);
    assert.equal(salah.polarityConflict, true, `memakai Y terlarang harus konflik: ${req}`);
    assert.equal(salah.covered, false);
  }
  const berkoma = coverOf('laporan digital, bukan dokumen cetak, tanpa tinta', [
    { title: 'Laporan digital', description: 'laporan digital; dokumen cetak tidak dipakai; tanpa tinta' },
  ]);
  assert.equal(berkoma.polarityConflict, false, `bentuk berkoma tidak boleh rusak: ${berkoma.polarityConflicts}`);
  assert.equal(berkoma.covered, true, 'bentuk berkoma tetap tercakup');
});

test('(p3) status pending/diterima/ditolak tercakup oleh tugas penanda status', () => {
  const coverage = coverOf('pesanan punya status pending, diterima, atau ditolak', [
    { title: 'Tandai status pesanan', description: 'Tandai status pesanan menjadi menunggu, diterima, atau ditolak sesuai keputusan.', doneCriteria: 'Ketiga status bisa ditandai dan terbaca.' },
  ]);
  assert.equal(coverage.polarityConflict, false, `konflik palsu: ${coverage.polarityConflicts}`);
  assert.equal(coverage.covered, true, 'requirement status tercakup');
});

test('(p4) larangan cara (bukan barcode pembayaran dinamis, tanpa gateway) tercakup', () => {
  const coverage = coverOf('pembayaran barcode statis, bukan barcode pembayaran dinamis, tanpa gateway', [
    { title: 'Pembayaran barcode statis', description: 'Pembayaran memakai barcode statis; barcode pembayaran dinamis tidak dipakai; tanpa gateway.', doneCriteria: 'Barcode statis tampil dan bisa dibayar.' },
  ]);
  assert.equal(coverage.polarityConflict, false, `konflik palsu: ${coverage.polarityConflicts}`);
  assert.equal(coverage.covered, true, 'requirement larangan cara tercakup');

  const req = 'pembayaran barcode statis, bukan barcode pembayaran dinamis, tanpa gateway';
  const bentukObjekDulu = [
    'Pembayaran memakai barcode statis; dinamis tidak dipakai; tanpa gateway.',
    'Pembayaran memakai barcode statis; metode dinamis tidak digunakan; tanpa gateway.',
    'Pembayaran memakai barcode statis; tanpa barcode dinamis; tanpa gateway.',
  ];
  for (const description of bentukObjekDulu) {
    const patuh = coverOf(req, [{ title: 'Pembayaran barcode statis', description }]);
    assert.equal(patuh.polarityConflict, false, `konflik palsu bentuk objek-dulu: ${description} → ${patuh.polarityConflicts}`);
    assert.equal(patuh.covered, true, `bentuk objek-dulu patuh tercakup: ${description}`);
  }
  const normalPatuh = coverOf(req, [
    { title: 'Pembayaran barcode statis', description: 'Pembayaran memakai barcode statis; barcode pembayaran dinamis tidak dipakai; tanpa gateway.' },
  ]);
  assert.equal(normalPatuh.polarityConflict, false);
  assert.equal(normalPatuh.covered, true, 'bentuk normal patuh tercakup');
  for (const description of [
    'Pembayaran memakai barcode pembayaran dinamis; tanpa gateway.',
    'Pembayaran memakai barcode statis; barcode pembayaran dinamis dipakai; tanpa gateway.',
  ]) {
    const konflik = coverOf(req, [{ title: 'Pembayaran', description }]);
    assert.equal(konflik.polarityConflict, true, `cara terlarang dipakai harus konflik: ${description}`);
    assert.equal(konflik.covered, false);
  }
});

test('(p5) "jangan terima tanpa bukti" vs tugas "terima dengan bukti" patuh, bukan konflik', () => {
  const coverage = coverOf('jangan terima pesanan tanpa bukti pembayaran', [
    { title: 'Terima pesanan dengan bukti', description: 'Terima pesanan hanya dengan bukti pembayaran yang valid.', doneCriteria: 'Pesanan dengan bukti diterima.' },
  ]);
  assert.equal(coverage.polarityConflict, false, `konflik palsu: ${coverage.polarityConflicts}`);
  assert.equal(coverage.covered, true, 'patuh pada larangan kondisional');
});

test('(n1) requirement mewajibkan penolakan, tugas menerima → konflik polaritas', () => {
  const coverage = coverOf('tolak akses tanpa kredensial', [
    { title: 'Terima akses', description: 'Terima akses tanpa kredensial langsung.', doneCriteria: 'Akses diberikan.' },
  ]);
  assert.equal(coverage.polarityConflict, true, 'kebalikan requirement harus konflik');
  assert.ok(coverage.polarityConflicts.length >= 1, 'konflik tercatat dengan konsepnya');
  assert.equal(coverage.covered, false, 'requirement berkonflik tidak tercakup');
});

test('(n2) requirement melarang cara X, tugas memakai cara X → konflik polaritas', () => {
  const coverage = coverOf('jangan pakai barcode pembayaran dinamis untuk pembayaran', [
    { title: 'Pembayaran barcode pembayaran dinamis', description: 'Pakai barcode pembayaran dinamis untuk pembayaran pesanan.', doneCriteria: 'barcode pembayaran dinamis tampil.' },
  ]);
  assert.equal(coverage.polarityConflict, true, 'memakai cara yang dilarang harus konflik');
  assert.equal(coverage.covered, false);
});

test('(n3) larangan kondisional dilanggar dalam kondisi terlarang → konflik', () => {
  const coverage = coverOf('jangan terima pesanan tanpa bukti pembayaran', [
    { title: 'Terima pesanan cepat', description: 'Terima pesanan tanpa bukti pembayaran agar cepat.', doneCriteria: 'Pesanan langsung diterima.' },
  ]);
  assert.equal(coverage.polarityConflict, true, 'terima tanpa bukti = kebalikan requirement');
  assert.equal(coverage.covered, false);
});

const iso = createIsolatedStore('ao-coverage-negation-');
const engine = new AgentEngine({ store: iso.store, llm: {}, tools: {} });

function projectFor(id, brief, revisions = []) {
  return {
    id, title: id, prompt: brief, originalBrief: brief, revisions,
    currentSpecVersion: Math.max(1, revisions.length + 1),
    feedback: revisions.map((item) => item.rawText),
  };
}

test('(e1) QA rencana menolak rencana yang tugas produksinya berkonflik polaritas', () => {
  const project = projectFor('qa-conflict', 'Sistem pemesanan: tolak akses tanpa kredensial.');
  const spec = engine.buildFinalSpecification(project);
  const reqId = spec.active[0].id;
  const plan = {
    specVersion: spec.version,
    specHash: spec.hash,
    summary: 'Rencana pemesanan dengan akses tamu.',
    checklist: { items: [] },
    sharedSpec: { sections: [] },
    divisions: [{
      dept: 'engineering',
      tasks: [{
        id: 'T1', title: 'Terima akses tanpa kredensial',
        description: 'Terima akses tanpa kredensial langsung.', doneCriteria: 'Akses diberikan.',
        requirementIds: [reqId],
      }],
    }],
  };
  const audit = engine.auditFinalSpecification(project, plan);
  assert.equal(audit.included < audit.total, true, 'requirement berkonflik tidak tercakup');
  const row = audit.results.find((r) => r.id === reqId);
  assert.equal(row.polarityConflict, true, 'audit mencatat konflik polaritas');
  assert.match(row.reason, /konflik polaritas/i, 'alasan menyebut konflik polaritas');
  const review = engine.qaReviewPlan(project, plan);
  assert.ok(review.shortfalls.length > 0, 'QA rencana menolak rencana berkonflik');
  assert.ok(review.shortfalls.some((s) => /konflik polaritas|polaritas/i.test(s.reason) || s.type === 'coverage'), `QA menyebut kegagalan coverage: ${JSON.stringify(review.shortfalls.slice(0, 3))}`);
});

test('(e2) coverage hanya dari tugas produksi; tugas QA memakai verificationIds', () => {
  const project = projectFor('qa-verification', 'Sistem pemesanan dengan pembayaran barcode statis, bukan barcode pembayaran dinamis.');
  const spec = engine.buildFinalSpecification(project);
  const reqId = spec.active[0].id;
  const compliantPlan = {
    specVersion: spec.version,
    specHash: spec.hash,
    summary: 'Rencana pemesanan patuh requirement.',
    checklist: { items: [] },
    sharedSpec: { sections: [] },
    divisions: [
      { dept: 'engineering', tasks: [{
        id: 'T1', title: 'Pembayaran barcode statis',
        description: 'Pembayaran memakai barcode statis; barcode pembayaran dinamis tidak dipakai.', doneCriteria: 'Barcode statis bisa dibayar.',
        requirementIds: [reqId],
      }] },
      { dept: 'qa', tasks: [{
        id: 'Q1', title: 'Verifikasi bukti', description: 'Verifikasi bukti pembayaran read-only.',
        doneCriteria: 'Bukti terverifikasi.', verificationIds: [reqId],
      }] },
    ],
  };
  const audit = engine.auditFinalSpecification(project, compliantPlan);
  assert.equal(audit.included, audit.total, 'tugas produksi patuh = coverage penuh');
  const row = audit.results[0];
  assert.deepEqual(row.productionTaskIds, ['T1'], 'hanya tugas produksi yang dihitung');
  assert.equal(row.polarityConflict, false);

  // Tugas QA dengan verificationIds tidak boleh mengubah cakupan produksi.
  const qaBertentangan = {
    ...compliantPlan,
    divisions: compliantPlan.divisions.map((d) => d.dept === 'qa'
      ? { dept: 'qa', tasks: [{
        id: 'Q2', title: 'Verifikasi cara terlarang',
        description: 'Pakai barcode pembayaran dinamis untuk verifikasi.',
        doneCriteria: 'Cara terlarang dipakai.', verificationIds: [reqId],
      }] }
      : d),
  };
  const auditQa = engine.auditFinalSpecification(project, qaBertentangan);
  assert.equal(auditQa.included, auditQa.total, 'tugas QA tidak mengurangi cakupan produksi');
  assert.deepEqual(auditQa.results[0].productionTaskIds, ['T1'], 'tugas QA tidak masuk cakupan produksi');
  assert.equal(auditQa.results[0].polarityConflict, false, 'tugas QA tidak memicu konflik polaritas produksi');
});

console.log(`\n=== HASIL COVERAGE NEGASI: ${pass}/${pass + fail} lulus ===`);
cleanupIsolatedStore(iso.dir);
if (fail > 0) process.exit(1);
