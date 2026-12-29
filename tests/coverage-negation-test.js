'use strict';

/**
 * Tes coverage requirement negasi (Checkpoint B, deterministik + isolated store):
 *  POSITIF — requirement negasi/larangan/status tercakup bila tugas produksi
 *  yang terpetakan eksplisit mengimplementasikan perilaku diminta, tanpa
 *  konflik polaritas palsu dari kata "ganti", "sesi", "ditolak", "tanpa", "tidak":
 *   (p1) ganti token meja (dengan larangan turunan di tugas),
 *   (p2) sesi token + validasi server + larangan menganggap insert sebagai bukti sesi,
 *   (p3) status pending/diterima/ditolak,
 *   (p4) larangan cara (bukan QRIS dinamis, tanpa gateway),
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
});

test('(p3) status pending/diterima/ditolak tercakup oleh tugas penanda status', () => {
  const coverage = coverOf('pesanan punya status pending, diterima, atau ditolak', [
    { title: 'Tandai status pesanan', description: 'Tandai status pesanan menjadi menunggu, diterima, atau ditolak sesuai keputusan.', doneCriteria: 'Ketiga status bisa ditandai dan terbaca.' },
  ]);
  assert.equal(coverage.polarityConflict, false, `konflik palsu: ${coverage.polarityConflicts}`);
  assert.equal(coverage.covered, true, 'requirement status tercakup');
});

test('(p4) larangan cara (bukan QRIS dinamis, tanpa gateway) tercakup', () => {
  const coverage = coverOf('pembayaran barcode statis, bukan QRIS dinamis, tanpa gateway', [
    { title: 'Pembayaran barcode statis', description: 'Pembayaran memakai barcode statis; QRIS dinamis tidak dipakai; tanpa gateway.', doneCriteria: 'Barcode statis tampil dan bisa dibayar.' },
  ]);
  assert.equal(coverage.polarityConflict, false, `konflik palsu: ${coverage.polarityConflicts}`);
  assert.equal(coverage.covered, true, 'requirement larangan cara tercakup');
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
  const coverage = coverOf('jangan pakai QRIS dinamis untuk pembayaran', [
    { title: 'Pembayaran QRIS dinamis', description: 'Pakai QRIS dinamis untuk pembayaran pesanan.', doneCriteria: 'QRIS dinamis tampil.' },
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
  const project = projectFor('qa-verification', 'Sistem pemesanan dengan pembayaran barcode statis, bukan QRIS dinamis.');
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
        description: 'Pembayaran memakai barcode statis; QRIS dinamis tidak dipakai.', doneCriteria: 'Barcode statis bisa dibayar.',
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
});

console.log(`\n=== HASIL COVERAGE NEGASI: ${pass}/${pass + fail} lulus ===`);
cleanupIsolatedStore(iso.dir);
if (fail > 0) process.exit(1);
