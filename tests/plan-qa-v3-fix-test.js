'use strict';

/**
 * Tes perbaikan QA rencana pola bertahap padat requirement (isolated store +
 * model offline, TIDAK menyentuh papan nyata). Menguji logika umum semua
 * proyek, tanpa nama proyek/teknologi/frasa fixture tertentu:
 *  (A) revisi instruksi perbaikan rencana murni tidak ambigu, denominator tetap;
 *      revisi campuran scope sungguhan tetap ditahan ambigu;
 *  (B) konflik/pertanyaan terbuka lama yang ditutup keputusan eksplisit tidak
 *      memblokir QA; yang belum terjawab tetap memblokir;
 *  (C) larangan majemuk "TIDAK ada X, TIDAK ada Y, TIDAK ada Z" tercakup tugas
 *      patuh dan tugas yang memakai cara terlarang tetap konflik;
 *  (D) kriteria bukti DONE spesifik diturunkan ke tugas yang memetakan
 *      requirement bukti; hilang dari tugas terkait ditolak QA;
 *  (E) klaim gratis/sumber nyata menghasilkan tugas pemeriksaan biaya
 *      terverifikasi; klaim gratis tanpa pemeriksaan ditolak QA;
 *  domain dokumen/riset dan otomasi lokal tidak dipaksakan tugas biaya
 *  hosting maupun bukti web.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');
const { LLMClient } = require('../lib/ollama');
const { Toolbox } = require('../lib/tools');
const PlanStages = require('../lib/plan-stages');
const RequirementCoverage = require('../lib/requirement-coverage');

const ROOT = path.resolve(__dirname, '..');
const REAL_STATE = path.resolve(process.env.AGENT_OFFICE_DATA_DIR || path.join(ROOT, 'data'), 'state.json');

let pass = 0, fail = 0;
async function test(name, fn) {
  try {
    await fn();
    pass++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    fail++;
    console.log(`  FAIL  ${name}\n        -> ${err.message}`);
  }
}

function makeEngine(store) {
  const llm = new LLMClient(store);
  llm.chat = async () => { throw new Error('model offline untuk uji fallback'); };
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

async function runProject(iso, brief, title) {
  const engine = makeEngine(iso.store);
  const created = await engine.createTask({ title, description: brief, mode: 'project' });
  const project = await waitPlan(iso.store, created.id, () => true);
  return { engine, project };
}

/**
 * Requirement aktif padat untuk pola rencana bertahap: negasi majemuk, klaim
 * gratis yang wajib dibuktikan, dan bukti DONE per tahap. Sengaja memakai
 * kosakata umum (bukan nama proyek/teknologi).
 */
const DENSE_BRIEF = [
  'Bangun website pemesanan produk dengan alur lengkap dari katalog hingga rilis.',
  'Siapkan fondasi skema database untuk menyimpan data pesanan pelanggan.',
  'Bangun backend API untuk membuat pesanan baru dari data pelanggan.',
  'Sediakan autentikasi login dengan sesi token untuk akun pelanggan.',
  'Tolak pesanan tanpa sesi token yang valid sesuai aturan server.',
  'Catat pembayaran pesanan yang dikonfirmasi kasir di panel admin.',
  'TIDAK ada barcode pembayaran statis, TIDAK ada total manual oleh pembeli, TIDAK ada upload bukti pembayaran foto.',
  'Bangun panel admin untuk mengelola produk, kategori, dan harga.',
  'Hubungkan alur checkout, validasi server, pembayaran, dan penyimpanan pesanan secara end-to-end.',
  'Hosting online gratis harus terbukti dari sumber resmi: tanggal cek, batas free tier, persistensi, sleep, fallback, tanpa layanan berbayar.',
  'Bukti DONE per tahap: file path dan diff, request dan status body nyata, read-back data yang sama, tes idempotency 10x, penolakan tanpa token, render luar.',
].join('\n');

const PURE_PLAN_INSTRUCTION = 'Perbaiki rencana: susun ulang tahap produksi berurutan dan petakan coverage seluruh requirement tanpa menaikkan denominator.';
const MIXED_SCOPE_REVISION = 'Perbaiki rencana dan tambahkan fitur ekspor laporan PDF.';
const CLOSING_DECISION = 'Perbaiki rencana: panel admin dan pembayaran kasir diputuskan ada dan wajib included.';

const DOCUMENT_BRIEF = [
  'Susun dokumen laporan riset pasar dengan sumber referensi yang jelas.',
  'Kumpulkan sumber data primer dan referensi publikasi terkait topik riset.',
  'Buat inventaris sumber dan catat kredibilitas tiap referensi.',
  'Analisis tren utama dari data yang dikumpulkan dan sajikan perbandingan.',
  'Tulis draft laporan dengan bagian pendahuluan, temuan, dan rekomendasi.',
  'Susun format template dokumen dan daftar sitasi yang konsisten.',
  'Verifikasi klaim laporan terhadap sumber aslinya dan lampirkan bukti kutipan.',
  'Distribusikan berkas akhir laporan kepada peminta dalam format yang disepakati.',
].join('\n');

const LOCAL_APP_BRIEF = [
  'Buat aplikasi lokal untuk otomasi pencatatan arsip tanpa layanan hosting.',
  'Siapkan struktur data penyimpanan arsip di perangkat lokal.',
  'Bangun logika otomasi pencatatan berkas dan validasi input.',
  'Sediakan antarmuka aplikasi untuk memilih berkas dan menampilkan hasil catatan.',
  'Uji alur pencatatan dari pemilihan berkas hingga tersimpan dengan bukti verifikasi.',
  'Batasan: tanpa login pengguna dan tanpa publikasi online.',
].join('\n');

function productionTasks(plan) {
  return plan.divisions.filter((d) => d.dept !== 'qa').flatMap((d) => d.tasks);
}

async function main() {
  console.log('=== TES QA RENCANA POLA PADAT (ISOLATED) ===');
  const realStateBaseline = fs.existsSync(REAL_STATE) ? fs.readFileSync(REAL_STATE) : null;

  await test('(1) fixture padat: QA lolos jujur dengan coverage penuh, tanpa shortfall', async () => {
    const iso = createIsolatedStore('ao-v3fix-pass-');
    try {
      const { engine, project } = await runProject(iso, DENSE_BRIEF, 'Pemesanan Produk Padat');
      const qa = project.planQa;
      assert.equal(qa.approved, true, `QA harus lolos jujur; kekurangan: ${JSON.stringify(qa.shortfalls)}`);
      assert.equal(qa.shortfalls.length, 0, 'tanpa kekurangan');
      assert.equal(qa.revisionAudit.included, qa.revisionAudit.total, 'coverage penuh requirement aktif');
      const spec = engine.buildFinalSpecification(project);
      assert.ok(spec.active.length >= 8, `requirement aktif cukup banyak (${spec.active.length})`);
      const prod = productionTasks(project.plan);
      const mapped = new Set(prod.flatMap((t) => t.requirementIds || []));
      for (const req of spec.active) assert.ok(mapped.has(req.id), `requirement ${req.id} terpetakan eksplisit`);
      // Kriteria tidak identik antar tugas (bukan gema generik).
      const criteria = prod.map((t) => String(t.doneCriteria || '').trim());
      assert.equal(new Set(criteria).size, criteria.length, 'kriteria selesai tidak identik');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(2) larangan majemuk "TIDAK ada X, TIDAK ada Y, TIDAK ada Z" tercakup tugas patuh (dua domain)', async () => {
    const iso = createIsolatedStore('ao-v3fix-negation-');
    try {
      const { engine, project } = await runProject(iso, DENSE_BRIEF, 'Pemesanan Produk Padat');
      const spec = engine.buildFinalSpecification(project);
      const negationReq = spec.active.find((r) => /TIDAK ada .*TIDAK ada .*TIDAK ada/i.test(r.text));
      assert.ok(negationReq, 'fixture memuat larangan majemuk tiga klausa');
      const clauses = negationReq.text.split(/,\s*(?=TIDAK)/i).map((c) => c.trim()).filter(Boolean);
      assert.equal(clauses.length, 3, 'tiga klausa larangan terpisah');
      const task = productionTasks(project.plan).find((t) => (t.requirementIds || []).includes(negationReq.id));
      assert.ok(task, 'requirement larangan dipetakan ke tugas produksi');
      const coverage = RequirementCoverage.requirementTaskCoverage({ id: negationReq.id, text: negationReq.text }, [task]);
      assert.equal(coverage.polarityConflict, false, `tugas patuh bukan konflik: ${coverage.polarityConflicts}`);
      assert.equal(coverage.covered, true, 'tugas patuh mencakup larangan majemuk');
      assert.ok(coverage.matched >= clauses.length, `minimal satu konsep per klausa (${coverage.matched} >= ${clauses.length})`);
      assert.equal(task.doneCriteria.includes('barcode pembayaran statis'), true, 'kriteria menyebut isi larangan, bukan generik');

      // Domain kedua: laporan cetak/pos/tanda tangan (pasangan positif & negatif).
      const otherReq = 'TIDAK ada laporan cetak, TIDAK ada pengiriman pos, TIDAK ada tanda tangan basah.';
      const patuh = RequirementCoverage.requirementTaskCoverage({ id: 'req-other', text: otherReq }, [
        { id: 'T1', title: 'Laporan digital', description: 'Laporan cetak tidak dipakai; pengiriman pos tidak dipakai; tanda tangan basah tidak dipakai.' },
      ]);
      assert.equal(patuh.polarityConflict, false, `domain lain patuh bukan konflik: ${patuh.polarityConflicts}`);
      assert.equal(patuh.covered, true, 'domain lain: larangan majemuk tercakup');
      const konflik = RequirementCoverage.requirementTaskCoverage({ id: 'req-other', text: otherReq }, [
        { id: 'T1', title: 'Laporan', description: 'Kirim laporan cetak lewat pos dengan tanda tangan basah.' },
      ]);
      assert.equal(konflik.polarityConflict, true, 'domain lain: memakai cara terlarang = konflik');
      assert.equal(konflik.covered, false);
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(3) kriteria bukti DONE spesifik diturunkan ke tugas terkait, tidak ke tugas tak terkait', async () => {
    const iso = createIsolatedStore('ao-v3fix-evidence-');
    try {
      const { engine, project } = await runProject(iso, DENSE_BRIEF, 'Pemesanan Produk Padat');
      const spec = engine.buildFinalSpecification(project);
      const evidenceReq = spec.active.find((r) => /Bukti DONE per tahap/i.test(r.text));
      assert.ok(evidenceReq, 'fixture memuat requirement bukti DONE');
      const items = PlanStages.evidenceItems(evidenceReq.text);
      assert.ok(items.length >= 4, `butir bukti diturunkan dari requirement (${items.length})`);
      const prod = productionTasks(project.plan);
      const related = prod.find((t) => (t.requirementIds || []).includes(evidenceReq.id));
      assert.ok(related, 'requirement bukti dipetakan ke tugas produksi');
      const missing = PlanStages.missingEvidence(evidenceReq.text, related.doneCriteria);
      assert.equal(missing.length, 0, `kriteria ${related.id} menuntut seluruh butir bukti; sisa: ${JSON.stringify(missing)}`);
      assert.match(related.doneCriteria, /file path/i);
      assert.match(related.doneCriteria, /read[ -]?back/i);
      assert.match(related.doneCriteria, /idempotency/i);
      const unrelated = prod.filter((t) => !(t.requirementIds || []).includes(evidenceReq.id));
      assert.ok(unrelated.length >= 2, 'ada tugas produksi tak terkait');
      assert.ok(unrelated.every((t) => !/Bukti wajib:/.test(t.doneCriteria)),
        'bukti DONE tidak ditempel ke tugas yang tidak memetakan requirement bukti');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(4) klaim gratis/sumber nyata menghasilkan tugas pemeriksaan biaya terverifikasi', async () => {
    const iso = createIsolatedStore('ao-v3fix-cost-');
    try {
      const { engine, project } = await runProject(iso, DENSE_BRIEF, 'Pemesanan Produk Padat');
      const spec = engine.buildFinalSpecification(project);
      const costReq = spec.active.find((r) => PlanStages.isCostVerificationRequirement(r.text));
      assert.ok(costReq, 'fixture memuat requirement klaim gratis/sumber nyata');
      const task = productionTasks(project.plan).find((t) => (t.requirementIds || []).includes(costReq.id));
      assert.ok(task, 'requirement biaya dipetakan ke tugas produksi');
      assert.ok(['publikasi', 'fondasi'].includes(task.stage), `tugas biaya pada tahap relevan: ${task.stage}`);
      const costText = `${task.title} ${task.description} ${task.doneCriteria}`;
      const missing = PlanStages.missingCostAspects(costText, costReq.text);
      assert.equal(missing.length, 0, `kriteria menuntut seluruh aspek biaya; sisa: ${JSON.stringify(missing)}`);
      assert.match(task.doneCriteria, /sumber resmi/i);
      assert.match(task.doneCriteria, /tanggal cek/i);
      assert.match(task.doneCriteria, /batas free tier/i);
      assert.match(task.doneCriteria, /fallback/i);
      // Tidak mengarang harga/URL layanan.
      assert.doesNotMatch(costText, /https?:\/\/|\bRp\s?\d|\$\s?\d/i, 'tidak mengarang URL atau harga');
      // Default kebijakan biaya tetap fail-closed.
      const policy = engine.buildCostPolicy();
      assert.ok(policy.entries.every((e) => e.verified === false && e.free === null && e.checkedAt === null),
        'kebijakan biaya tetap fail-closed sampai pemeriksaan nyata');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(5) revisi instruksi perbaikan rencana murni tidak ambigu dan denominator tetap', async () => {
    const iso = createIsolatedStore('ao-v3fix-pure-');
    try {
      const { engine, project } = await runProject(iso, DENSE_BRIEF, 'Pemesanan Produk Padat');
      const before = engine.buildFinalSpecification(project);
      await engine.confirmProject(project.id, { confirm: false, feedback: PURE_PLAN_INSTRUCTION });
      const after = await waitPlan(iso.store, project.id, (p) => p.plan && (p.plan.feedbackApplied || []).length === 1);
      assert.equal(after.revisions.length, 1);
      assert.equal(after.revisions[0].kind, 'plan_instruction', 'instruksi murni bukan ambigu/scope baru');
      const spec = engine.buildFinalSpecification(after);
      assert.equal(spec.active.length, before.active.length, 'denominator requirement tidak berubah');
      assert.equal(spec.version, before.version, 'versi spec tidak naik');
      assert.equal(spec.conflicts.filter((c) => c.status === 'unresolved').length, 0, 'tanpa konflik menggantung');
      assert.equal(after.planQa.approved, true, `QA lolos setelah instruksi murni: ${JSON.stringify(after.planQa.shortfalls)}`);
      assert.equal(after.planQa.revisionAudit.included, after.planQa.revisionAudit.total, 'coverage tetap penuh');
      assert.equal(after.status, 'waiting_confirm', 'kembali menunggu konfirmasi user');
      assert.equal(iso.store.get().tasks.filter((t) => t.projectId === project.id).length, 0, 'tanpa tugas divisi');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(6) konflik revisi lama: ditutup keputusan eksplisit tidak memblokir; belum terjawab tetap memblokir', async () => {
    const iso = createIsolatedStore('ao-v3fix-conflict-');
    try {
      const { engine, project } = await runProject(iso, DENSE_BRIEF, 'Pemesanan Produk Padat');
      // (a) pertanyaan terbuka yang belum dijawab → tetap memblokir.
      await engine.confirmProject(project.id, { confirm: false, feedback: 'Hapus pertanyaan terbuka soal kasir.' });
      let current = await waitPlan(iso.store, project.id, (p) => p.plan && (p.plan.feedbackApplied || []).length === 1);
      let spec = engine.buildFinalSpecification(current);
      assert.ok(spec.conflicts.length >= 1, 'target lama tidak ditemukan → konflik tercatat');
      assert.equal(spec.conflicts[0].status, 'unresolved', 'belum terjawab tetap unresolved');
      assert.equal(spec.conflicts[0].resolvedBy, undefined, 'tanpa rujukan penutup palsu');
      assert.equal(current.planQa.approved, false, 'konflik belum terjawab memblokir QA');
      assert.ok(current.planQa.shortfalls.some((s) => /^conflict-/.test(s.key)), 'shortfall konflik dilaporkan');

      // (b) keputusan eksplisit sesudahnya menutup konflik lama → QA lolos.
      await engine.confirmProject(project.id, { confirm: false, feedback: CLOSING_DECISION });
      current = await waitPlan(iso.store, project.id, (p) => p.plan && (p.plan.feedbackApplied || []).length === 2);
      spec = engine.buildFinalSpecification(current);
      const closed = spec.conflicts.find((c) => /pertanyaan terbuka/i.test(c.target || ''));
      assert.ok(closed, 'konflik lama tetap tercatat di ledger');
      assert.equal(closed.status, 'resolved', 'konflik lama ditutup keputusan eksplisit');
      assert.ok(closed.resolvedBy && closed.resolvedBy !== closed.revisionId, 'rujukan keputusan penutup adalah revisi sesudahnya');
      assert.match(String(closed.resolution || ''), /keputusan eksplisit/i, 'alasan penutupan jelas');
      assert.equal(spec.conflicts.filter((c) => c.status === 'unresolved').length, 0, 'tidak ada konflik menggantung');
      assert.equal(current.planQa.approved, true, `QA lolos setelah keputusan penutup: ${JSON.stringify(current.planQa.shortfalls)}`);

      // (c) revisi campuran scope sungguhan tetap ditahan ambigu.
      const activeBefore = spec.active.length;
      await engine.confirmProject(project.id, { confirm: false, feedback: MIXED_SCOPE_REVISION });
      current = await waitPlan(iso.store, project.id, (p) => p.plan && (p.plan.feedbackApplied || []).length === 3);
      assert.equal(current.revisions[2].kind, 'ambiguous', 'campuran instruksi + scope baru tetap ambigu');
      spec = engine.buildFinalSpecification(current);
      assert.ok(spec.conflicts.some((c) => c.status === 'unresolved' && c.operation === 'clarify'), 'konflik klarifikasi unresolved');
      assert.equal(current.planQa.approved, false, 'revisi campuran menahan QA');
      assert.ok(current.planQa.shortfalls.some((s) => /^conflict-/.test(s.key)), 'shortfall konflik klarifikasi dilaporkan');
      assert.equal(spec.active.length, activeBefore, 'scope baru tidak diam-diam masuk requirement aktif');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  const NEGATIVE_CASES = [
    {
      name: '(n1) kriteria bukti DONE hilang dari tugas terkait ditolak QA',
      mutate: (plan, spec) => {
        const req = spec.active.find((r) => PlanStages.evidenceItems(r.text).length >= 4);
        const task = productionTasks(plan).find((t) => (t.requirementIds || []).includes(req.id));
        task.doneCriteria = `[${req.id}] selesai.`;
        return req;
      },
      expect: (shortfalls, req) => shortfalls.some((s) => /^evidence-/.test(s.key)
        && s.reason.includes(req.id) && /tidak menyebut bukti/i.test(s.reason)),
    },
    {
      name: '(n2) klaim gratis tanpa pemeriksaan sumber ditolak QA',
      mutate: (plan, spec) => {
        const req = spec.active.find((r) => PlanStages.isCostVerificationRequirement(r.text));
        const task = productionTasks(plan).find((t) => (t.requirementIds || []).includes(req.id));
        task.title = 'Publikasi: hosting gratis';
        task.description = 'Publikasikan hasil ke hosting gratis.';
        task.doneCriteria = `[${req.id}] hosting online gratis dipakai.`;
        return req;
      },
      expect: (shortfalls) => shortfalls.some((s) => s.key === 'biaya' && /belum ada pemeriksaan harga\/billing/i.test(s.reason)),
    },
    {
      name: '(n3) tugas yang memakai cara terlarang tetap konflik polaritas',
      mutate: (plan, spec) => {
        const req = spec.active.find((r) => /TIDAK ada .*TIDAK ada .*TIDAK ada/i.test(r.text));
        const task = productionTasks(plan).find((t) => (t.requirementIds || []).includes(req.id));
        task.title = 'Inti: barcode pembayaran statis dan total manual';
        task.description = 'Pakai barcode pembayaran statis, pembeli isi total manual, upload bukti pembayaran foto.';
        task.doneCriteria = 'Barcode pembayaran statis dipakai; total manual oleh pembeli; upload bukti pembayaran foto.';
        return req;
      },
      expect: (shortfalls, req) => shortfalls.some((s) => s.key === `requirement-${req.id}` && /konflik polaritas/i.test(s.reason)),
    },
  ];

  for (const item of NEGATIVE_CASES) {
    await test(item.name, async () => {
      const iso = createIsolatedStore('ao-v3fix-neg-');
      try {
        const { engine, project } = await runProject(iso, DENSE_BRIEF, 'Uji Negatif Pola Padat');
        const spec = engine.buildFinalSpecification(project);
        const crafted = JSON.parse(JSON.stringify(project.plan));
        const req = item.mutate(crafted, spec);
        const qa = engine.qaReviewPlan(project, crafted);
        assert.equal(qa.approved, false, 'rencana cacat ditolak QA');
        assert.ok(item.expect(qa.shortfalls, req), `alasan spesifik tidak ditemukan: ${JSON.stringify(qa.shortfalls.map((s) => s.key))}`);
      } finally { cleanupIsolatedStore(iso.dir); }
    });
  }

  await test('(7) domain dokumen/riset dan otomasi lokal: tanpa tugas biaya hosting / bukti web yang dipaksakan', async () => {
    const iso = createIsolatedStore('ao-v3fix-domain-');
    try {
      for (const [brief, title] of [[DOCUMENT_BRIEF, 'Laporan Riset Pasar'], [LOCAL_APP_BRIEF, 'Otomasi Arsip Lokal']]) {
        const { engine, project } = await runProject(iso, brief, title);
        const spec = engine.buildFinalSpecification(project);
        assert.equal(spec.active.some((r) => PlanStages.isCostVerificationRequirement(r.text)), false,
          `${title}: tidak ada requirement klaim biaya yang dipaksakan`);
        const prod = productionTasks(project.plan);
        const all = prod.map((t) => `${t.title} ${t.description} ${t.doneCriteria}`).join('\n');
        assert.equal(/Pemeriksaan biaya:/.test(all), false, `${title}: tidak ada tugas pemeriksaan biaya dipaksakan`);
        assert.equal(prod.some((t) => t.stage === 'publikasi'), false, `${title}: tidak ada tahap publikasi/hosting dipaksakan`);
        const evidence = prod.flatMap((t) => PlanStages.evidenceItems(t.doneCriteria));
        assert.equal(evidence.some((item) => /render luar/i.test(item)), false,
          `${title}: tidak ada tuntutan bukti web (render luar) dipaksakan`);
      }
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  console.log(`\n=== HASIL QA RENCANA POLA PADAT: ${pass}/${pass + fail} lulus ===`);
  assert.equal(String(fs.existsSync(REAL_STATE) ? fs.readFileSync(REAL_STATE) : ''), String(realStateBaseline || ''), 'state nyata tidak berubah');
  if (fail > 0) process.exit(1);
}

main().catch((err) => { console.error(err); process.exit(1); });
