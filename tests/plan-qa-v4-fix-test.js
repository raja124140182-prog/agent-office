'use strict';

/**
 * Fixture regresi QA rencana putaran 2 ("v4"), isolated store + model offline,
 * TIDAK menyentuh papan nyata. Bentuk data meniru state tersimpan nyata:
 *  - revisi-1 tersimpan TANPA `kind` dan membawa `operations` (dibaca kode lama
 *    sebagai scope_revision sehingga requirement turunannya bocor ke denominator);
 *  - revisi-2 dan revisi-3 tersimpan `ambiguous` dengan `decisions` 6 area;
 *  - rencana tersimpan (versi 4) dibangun saat revisi-1 masih scope_revision:
 *    specHash/requirementIds stale, kriteria dipotong 900 karakter, dan baris
 *    "Pemeriksaan biaya:" belum ada di kriteria tugas biaya.
 * Kosakata sengaja umum (tanpa nama proyek/teknologi) agar logika yang diuji
 * berlaku untuk semua proyek.
 *
 * Cakupan:
 *  (1) replan dari fixture: instruksi perbaikan rencana → plan_instruction,
 *      denominator tetap, QA lolos jujur, coverage penuh;
 *  (2) rencana tersimpan lama: kelas shortfall v4 (biaya, konflik revisi 1/2/3,
 *      criteria-echo, konflik polaritas requirement) hilang; yang tersisa hanya
 *      penanda stale (hash/pemetaan);
 *  (3) konflik revisi tertutup hanya bila checklist akhir memasukkan area yang
 *      dituntut; bila belum, konflik + kontradiksi checklist tetap memblokir;
 *  (4) requirement biaya → pemeriksaan konkret (sumber resmi URL, tanggal cek,
 *      batas free tier, risiko billing, fallback) di jalur rencana yang dipakai;
 *  (5) larangan majemuk tercakup tugas patuh, cara terlarang tetap konflik;
 *  (6) pengecualian eksplisit pengguna (aplikasi lokal tanpa hosting/login)
 *      tetap dihormati, tidak ada kontradiksi checklist palsu;
 *  (7) campuran instruksi + scope baru tetap ambigu dan menahan QA;
 *  (8) klaim gratis tanpa pemeriksaan ditolak;
 *  (9) domain dokumen/riset tidak dipaksakan hosting/biaya/bukti web;
 * (10) rencana model yang melanggar keputusan otoritatif tidak pernah lolos:
 *      ditolak QA dengan alasan spesifik dan fallback deterministik valid dipakai.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');
const { LLMClient } = require('../lib/ollama');
const { Toolbox } = require('../lib/tools');
const ProjectSpec = require('../lib/project-spec');
const PlanRules = require('../lib/plan-rules');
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

function makeEngine(store, handler) {
  const llm = new LLMClient(store);
  llm.chat = handler || (async () => { throw new Error('model offline untuk uji fallback'); });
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

const BRIEF = [
  'Bangun situs pemesanan produk untuk klien dengan tampilan khas dan responsif di ponsel, tablet, laptop, dan desktop.',
  'Satu domain tiga panel: (1) / halaman profil dan katalog saja, TANPA tombol pesan dan TANPA tautan ke panel pemesanan; (2) /order panel pemesanan terkunci, hanya terbuka lewat kode fisik meja berisi nomor meja dan token rahasia per meja, server memvalidasi token terhadap data meja, token salah ditolak, sesi pemesanan sekitar 1 jam terikat nomor meja, nomor meja terisi otomatis dan tidak bisa diganti manual, permintaan tanpa sesi valid wajib ditolak server, token per meja bisa diganti atau dicabut dari panel pengelolaan; (3) /panel panel pemilik dengan login pengelola, tambah/edit/hapus produk, harga, stok, kelola pesanan dan riwayat, ganti token meja.',
  'Database terkelola yang sudah disiapkan (proyek referensi sudah ada), tabel produk, pesanan, item_pesanan, pembayaran, profil_pengelola dengan RLS aktif.',
  'Baris data uji yang ada harus dihapus sebelum data nyata dimasukkan.',
  'Alur pembayaran penuh di kasir: pembeli memesan dari panel kode meja, kasir menandai lunas, status pesanan menunggu/diterima/ditolak.',
  'TIDAK ada kode pembayaran statis, TIDAK ada total manual oleh pembeli, TIDAK ada unggah bukti pembayaran foto.',
  'Gambar produk memakai penyedia luar gratis; bukan placeholder; imageLocalEnabled false.',
  'Hosting online gratis harus terbukti dari sumber resmi: tanggal cek, batas free tier, persistensi, sleep, fallback.',
  'Maksimal 2 agen bekerja, hanya Engineering bershell untuk backend/database/server/tes, QA read-only.',
  'Bukti DONE per tahap: file path dan diff, permintaan dan status body nyata, read-back data yang sama, tes idempotency 10x, penolakan tanpa token, render luar di perangkat lain.',
  'Batasan: tanpa layanan berbayar, tanpa data pribadi sensitif, tenggat mengikuti antrean.',
].join('\n');

const REV1 = [
  'Revisi rencana v1 — jawab kekurangan QA dan perbaiki struktur rencana, jangan ubah scope:',
  '1. Panel admin DIPUTUSKAN ADA, bukan undecided: /panel login pemilik pemilik@contoh.test, tambah/edit/hapus produk/harga/stok, kelola pesanan/riwayat, ganti token meja. Hapus pertanyaan terbuka soal admin.',
  '2. Checklist pembayaran dan hosting TIDAK excluded: pembayaran full di kasir adalah requirement aktif, hosting online gratis terbukti adalah requirement aktif. Perbaiki applicability keduanya menjadi included.',
  '3. Enam requirement yang dihitung belum tercakup sebenarnya sudah ada sebagai T8, T13, T14, T15, T17, T25. Petakan ulang requirementIds/verificationIds secara eksplisit ke tugas produksi yang benar, termasuk requirement negasi/larangan, supaya coverage terbaca jujur. Jangan mengarang requirement baru.',
  '4. Rencana jangan hanya menggemakan 25 requirement jadi 25 tugas generik untuk satu agen. Susun tahap kerja nyata berurutan dengan dependensi: (a) fondasi proyek + skema token meja/sesi + hapus data uji, (b) backend/API validasi token + pesanan + idempotency, (c) frontend tiga panel responsif, (d) panel pengelolaan produk/pesanan/lunas kasir, (e) integrasi + tes idempotency 10x + bukti akses token, (f) hosting gratis terbukti + render luar. Maksimal 2 agen: satu Engineering bershell, satu QA read-only.',
  '5. Teknologi yang sudah diputuskan jangan undecided: database terkelola yang sudah disiapkan, gambar penyedia luar gratis imageLocalEnabled false. Yang belum dipilih hanya hosting dan penyedia gambar spesifik, keduanya wajib dibuktikan gratis dari sumber resmi saat eksekusi, bukan sekarang diklaim verified.',
  '6. Kriteria selesai tiap tahap spesifik dan bisa dibuktikan sesuai bukti DONE di brief, bukan kriteria generik yang sama untuk semua tugas.',
].join('\n');

const REV_PLAN = 'Perbaiki rencana: susun ulang rencana produksi bertahap berurutan fondasi, inti/backend, antarmuka, pengelolaan/admin, integrasi/tes/bukti, publikasi/hosting dari requirement aktif yang sama. Panel admin, pembayaran kasir, hosting, database terkelola, dan login admin sudah diputuskan ada dan wajib included. Petakan eksplisit requirement ganti token meja, tabel/sesi token dan validasi server, RLS insert bukan bukti sesi kode meja, pembeli memesan dari panel kode, status menunggu/diterima/ditolak, dan bukti DONE per tahap. Maksimal 2 agen bekerja, Engineering bershell dan QA read-only. Kriteria selesai spesifik per tugas, bukan generik.';

const MIXED_SCOPE_REVISION = 'Perbaiki rencana dan tambahkan fitur ekspor laporan PDF.';

const LOCAL_APP_BRIEF = [
  'Buat aplikasi lokal untuk otomasi pencatatan arsip tanpa layanan hosting.',
  'Siapkan struktur data penyimpanan arsip di perangkat lokal.',
  'Bangun logika otomasi pencatatan berkas dan validasi input.',
  'Sediakan antarmuka aplikasi untuk memilih berkas dan menampilkan hasil catatan.',
  'Uji alur pencatatan dari pemilihan berkas hingga tersimpan dengan bukti verifikasi.',
  'Batasan: tanpa login pengguna dan tanpa publikasi online.',
].join('\n');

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

/** Revisi berbentuk state nyata: rev-1 tanpa kind + operations; rev-2/3 ambiguous. */
function legacyRevisions() {
  const rev1 = ProjectSpec.createRevision(1, REV1, Date.now());
  delete rev1.kind;
  delete rev1.decisions;
  rev1.operations = ProjectSpec.splitRequirements(REV1).map(ProjectSpec.operationFor);
  const rev2 = ProjectSpec.createRevision(2, REV_PLAN, Date.now());
  rev2.kind = 'ambiguous';
  rev2.decisions = PlanRules.extractChecklistDecisions(REV_PLAN);
  rev2.operations = [];
  const rev3 = ProjectSpec.createRevision(3, REV_PLAN, Date.now());
  rev3.kind = 'ambiguous';
  rev3.decisions = PlanRules.extractChecklistDecisions(REV_PLAN);
  rev3.operations = [];
  return [rev1, rev2, rev3];
}

function fixtureProject() {
  return {
    id: 'proj-v4-fix',
    title: 'Situs Pemesanan Produk',
    prompt: BRIEF,
    originalBrief: BRIEF,
    revisions: legacyRevisions(),
    currentSpecVersion: 2,
    feedback: [REV1, REV_PLAN, REV_PLAN],
    status: 'waiting_confirm',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

/**
 * Rencana tersimpan versi 4: dibangun saat revisi-1 masih dibaca sebagai
 * scope_revision (denominator membengkak) dengan kode lama (kriteria 900
 * karakter, tanpa baris pemeriksaan biaya).
 */
function buildStoredLegacyPlan(engine, project) {
  const legacyRevisionsForSpec = project.revisions.map((r, i) => (i === 0 ? { ...r, kind: 'scope_revision' } : r));
  const legacySpec = ProjectSpec.buildCurrentSpec(BRIEF, legacyRevisionsForSpec, 2);
  const legacyProject = { ...project, revisions: legacyRevisionsForSpec };
  const built = engine.buildFeedbackDrivenPlan(legacyProject, REV_PLAN);
  const plan = engine.normalizeProjectPlan(built, project);
  plan.stages = built.stages;
  plan.specVersion = legacySpec.version;
  plan.specHash = legacySpec.hash;
  plan.version = 4;
  plan.source = 'feedback-fallback';
  plan.sharedSpec = engine.buildSharedSpec(project, plan, built);
  plan.checklist = engine.buildProjectChecklist(legacyProject, built);
  for (const division of plan.divisions) {
    for (const task of division.tasks) {
      task.doneCriteria = String(task.doneCriteria || '').split('\n')
        .filter((line) => !/^Pemeriksaan biaya:/.test(line.trim()))
        .join('\n')
        .slice(0, 900);
    }
  }
  return { legacySpec, legacyProject, storedPlan: plan };
}

function productionTasks(plan) {
  return (plan.divisions || []).filter((d) => String(d?.dept || '').toLowerCase() !== 'qa')
    .flatMap((d) => (Array.isArray(d.tasks) ? d.tasks : []));
}

function shortfallKeys(qa) {
  return (qa.shortfalls || []).map((s) => s.key);
}

async function main() {
  console.log('=== TES PERBAIKAN QA RENCANA v4 (ISOLATED) ===');
  const realStateBaseline = fs.existsSync(REAL_STATE) ? fs.readFileSync(REAL_STATE) : null;

  await test('(1) fixture v4: replan lolos QA jujur, denominator tetap, coverage penuh', async () => {
    const iso = createIsolatedStore('ao-v4fix-replan-');
    try {
      const engine = makeEngine(iso.store);
      const project = fixtureProject();
      iso.store.update((st) => { st.projects = [project]; st.tasks = []; });
      await engine.planProject(project.id);
      const p = iso.store.get().projects[0];
      const spec = engine.buildFinalSpecification(p);
      assert.equal(p.plan.source, 'feedback-fallback', 'rencana deterministik yang dipakai');
      assert.equal(p.planQa.approved, true, `QA lolos jujur; kekurangan: ${JSON.stringify(p.planQa.shortfalls)}`);
      assert.equal(p.planQa.shortfalls.length, 0, 'tanpa shortfall');
      assert.equal(p.planQa.revisionAudit.included, p.planQa.revisionAudit.total, 'coverage penuh requirement aktif');

      // Instruksi perbaikan rencana: bukan scope_revision, denominator tetap.
      const rev1 = spec.ledger.find((e) => e.id === p.revisions[0].id);
      assert.equal(rev1.kind, 'plan_instruction', 'revisi-1 lama diklasifikasi ulang jadi instruksi rencana');
      assert.ok((rev1.decisions || []).length >= 4, `keputusan area dari revisi-1 terbaca (${(rev1.decisions || []).length})`);
      assert.equal(spec.active.some((r) => (r.sourceIds || []).includes(p.revisions[0].id)), false,
        'revisi-1 tidak menambah requirement aktif / denominator');
      assert.equal(spec.active.length, spec.requirements.filter((r) => (r.sourceIds || []).every((id) => String(id).startsWith('brief:'))).length,
        'semua requirement aktif berasal dari brief');
      // Tidak dituntut terpetakan ke tugas produksi.
      const activeIds = new Set(spec.active.map((r) => r.id));
      const prod = productionTasks(p.plan);
      assert.ok(prod.length >= 2, 'ada tugas produksi nyata');
      for (const task of prod) {
        for (const id of (task.requirementIds || [])) assert.ok(activeIds.has(id), `task ${task.id} memetakan requirement aktif`);
        assert.doesNotMatch(String(task.title || ''), /jawab kekurangan qa|perbaiki struktur rencana|jangan ubah scope/i,
          `instruksi rencana tidak jadi tugas produksi: ${task.title}`);
      }
      // Checklist memuat area yang diputuskan revisi.
      const checklist = new Map(p.plan.checklist.items.map((i) => [i.key, i.status]));
      for (const key of ['admin', 'pembayaran', 'hosting', 'keamanan', 'data']) {
        assert.equal(checklist.get(key), 'included', `area ${key} included`);
      }
      // Konflik revisi-2 tertutup revisi-3; revisi-3 unresolved tapi tertutup
      // karena checklist akhir memasukkan semua area yang dituntutnya.
      assert.equal(spec.conflicts.some((c) => c.status === 'unresolved' && c.revisionId === p.revisions[2].id), true,
        'konflik revisi-3 tetap tercatat unresolved di ledger');
      assert.equal(p.planQa.approved, true, 'QA tidak memblokir karena checklist memasukkan area yang dituntut');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(2) rencana tersimpan lama: kelas shortfall v4 hilang, sisa hanya penanda stale', async () => {
    const iso = createIsolatedStore('ao-v4fix-stored-');
    try {
      const engine = makeEngine(iso.store);
      const project = fixtureProject();
      iso.store.update((st) => { st.projects = [project]; st.tasks = []; });
      const live = iso.store.get().projects[0];
      const { legacySpec, storedPlan } = buildStoredLegacyPlan(engine, live);
      // Prasyarat bentuk lama: denominator membengkak & kriteria terpotong.
      const legacyActive = legacySpec.requirements.filter((r) => r.status === 'active');
      assert.ok(legacyActive.length > engine.buildFinalSpecification(live).active.length,
        'rencana lama dibangun dengan denominator lebih besar (revisi-1 dianggap scope)');
      const legacyCostReqs = legacyActive.filter((r) => PlanStages.isCostVerificationRequirement(r.description));
      assert.ok(legacyCostReqs.length >= 2, 'fixture memuat beberapa requirement biaya di denominator lama');
      const uncoveredCost = legacyCostReqs.filter((r) => {
        const mapped = productionTasks(storedPlan).filter((t) => (t.requirementIds || []).includes(r.id));
        return !mapped.some((t) => PlanStages.costEvidenceCovered(`${t.title} ${t.description} ${t.doneCriteria}`, r.description));
      });
      assert.ok(uncoveredCost.length >= 1, 'prasyarat: rencana lama belum memeriksa seluruh requirement biaya');

      // Recompute dengan kode berjalan: kelas shortfall v4 tidak boleh muncul lagi.
      const qa = engine.qaReviewPlan(live, storedPlan);
      assert.equal(qa.approved, false, 'rencana lama tetap ditolak (stale)');
      const keys = shortfallKeys(qa);
      assert.equal(keys.some((k) => k === 'biaya'), false, `biaya hilang: ${keys.join(',')}`);
      assert.equal(keys.some((k) => /^conflict-rev-1/.test(k)), false, 'konflik revisi-1 hilang');
      assert.equal(keys.some((k) => /^conflict-rev-2/.test(k)), false, 'konflik revisi-2 sudah ditutup revisi-3');
      assert.equal(keys.some((k) => /^conflict-rev-3/.test(k)), false, 'konflik revisi-3 tertutup checklist');
      assert.equal(keys.some((k) => k === 'criteria-echo'), false, 'criteria-echo hilang');
      assert.equal(keys.some((k) => /^requirement-/.test(k)), false, 'konflik polaritas requirement hilang');
      assert.ok(keys.every((k) => /^(?:spec-hash|plan-warning|task-mapping|qa-verification-mapping)$/.test(k)),
        `sisa shortfall hanya penanda stale: ${keys.join(',')}`);
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(3) konflik revisi tertutup hanya bila checklist memasukkan area yang dituntut', async () => {
    const iso = createIsolatedStore('ao-v4fix-conflict-');
    try {
      const engine = makeEngine(iso.store);
      const project = fixtureProject();
      iso.store.update((st) => { st.projects = [project]; st.tasks = []; });
      const live = iso.store.get().projects[0];
      const { storedPlan } = buildStoredLegacyPlan(engine, live);
      const base = engine.qaReviewPlan(live, storedPlan);
      assert.equal(shortfallKeys(base).some((k) => /^conflict-rev-3/.test(k)), false,
        'checklist lengkap → konflik revisi-3 tidak memblokir');

      // Checklist belum memasukkan area yang dituntut revisi-3 → konflik tetap memblokir.
      const excluded = JSON.parse(JSON.stringify(storedPlan));
      for (const item of excluded.checklist.items) {
        if (['admin', 'hosting'].includes(item.key)) item.status = 'excluded';
      }
      const qaExcluded = engine.qaReviewPlan(live, excluded);
      assert.ok(shortfallKeys(qaExcluded).some((k) => /^conflict-rev-3/.test(k)),
        `konflik revisi-3 tetap memblokir: ${shortfallKeys(qaExcluded).join(',')}`);
      assert.ok(shortfallKeys(qaExcluded).includes('checklist-contradiction'),
        'kontradiksi checklist dilaporkan dengan alasan');

      // Hanya satu area dituntut yang belum included → tetap memblokir.
      const partial = JSON.parse(JSON.stringify(storedPlan));
      for (const item of partial.checklist.items) if (item.key === 'admin') item.status = 'excluded';
      const qaPartial = engine.qaReviewPlan(live, partial);
      assert.ok(shortfallKeys(qaPartial).some((k) => /^conflict-rev-3/.test(k)),
        'satu area belum included → konflik belum tertutup');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(4) requirement biaya menghasilkan pemeriksaan konkret di jalur rencana yang dipakai', async () => {
    const iso = createIsolatedStore('ao-v4fix-cost-');
    try {
      const engine = makeEngine(iso.store);
      const project = fixtureProject();
      iso.store.update((st) => { st.projects = [project]; st.tasks = []; });
      await engine.planProject(project.id);
      const p = iso.store.get().projects[0];
      const spec = engine.buildFinalSpecification(p);
      const costReqs = spec.active.filter((r) => PlanStages.isCostVerificationRequirement(r.text));
      assert.ok(costReqs.length >= 1, 'fixture memuat requirement biaya aktif');
      const prod = productionTasks(p.plan);
      for (const req of costReqs) {
        const mapped = prod.filter((t) => (t.requirementIds || []).includes(req.id));
        assert.ok(mapped.length >= 1, `requirement biaya ${req.id} dipetakan ke tugas produksi`);
        const covered = mapped.some((t) => PlanStages.costEvidenceCovered(`${t.title} ${t.description} ${t.doneCriteria}`, req.text));
        assert.equal(covered, true, `kriteria ${mapped[0].id} menuntut aspek biaya; sisa: ${JSON.stringify(PlanStages.missingCostAspects(`${mapped[0].title} ${mapped[0].description} ${mapped[0].doneCriteria}`, req.text))}`);
        assert.match(mapped[0].doneCriteria, /Pemeriksaan biaya:/, 'baris pemeriksaan biaya ada di kriteria');
        assert.match(mapped[0].doneCriteria, /sumber resmi \(URL\)/i);
        assert.match(mapped[0].doneCriteria, /tanggal cek/i);
        assert.match(mapped[0].doneCriteria, /batas free tier/i);
        assert.match(mapped[0].doneCriteria, /risiko billing/i);
        assert.match(mapped[0].doneCriteria, /fallback/i);
        assert.ok(String(mapped[0].doneCriteria).length < 1600, 'kriteria tidak terpotong');
      }
      // Tidak mengarang URL/harga; kebijakan biaya tetap fail-closed.
      const all = prod.map((t) => `${t.title} ${t.description} ${t.doneCriteria}`).join('\n');
      assert.doesNotMatch(all, /https?:\/\/|\bRp\s?\d|\$\s?\d/i, 'tidak mengarang URL atau harga');
      const policy = engine.buildCostPolicy();
      assert.ok(policy.entries.every((e) => e.verified === false && e.free === null && e.checkedAt === null),
        'kebijakan biaya tetap fail-closed sampai pemeriksaan nyata');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(5) larangan majemuk tercakup tugas patuh; cara terlarang tetap konflik', async () => {
    const iso = createIsolatedStore('ao-v4fix-negation-');
    try {
      const engine = makeEngine(iso.store);
      const project = fixtureProject();
      iso.store.update((st) => { st.projects = [project]; st.tasks = []; });
      await engine.planProject(project.id);
      const p = iso.store.get().projects[0];
      const spec = engine.buildFinalSpecification(p);
      const negation = spec.active.find((r) => /TIDAK ada .*TIDAK ada .*TIDAK ada/i.test(r.text));
      assert.ok(negation, 'fixture memuat larangan majemuk tiga klausa');
      const prod = productionTasks(p.plan);
      const task = prod.find((t) => (t.requirementIds || []).includes(negation.id));
      assert.ok(task, 'requirement larangan dipetakan ke tugas produksi');
      const coverage = RequirementCoverage.requirementTaskCoverage({ id: negation.id, text: negation.text }, [task]);
      assert.equal(coverage.polarityConflict, false, `tugas patuh bukan konflik: ${coverage.polarityConflicts}`);
      assert.equal(coverage.covered, true, 'tugas patuh mencakup larangan majemuk');
      assert.match(task.doneCriteria, /tidak ada/i, 'kriteria menyebut isi larangan');

      // Tugas yang memakai cara terlarang tetap ditolak QA dengan konflik polaritas.
      const crafted = JSON.parse(JSON.stringify(p.plan));
      const badTask = productionTasks(crafted).find((t) => (t.requirementIds || []).includes(negation.id));
      badTask.title = 'Inti: kode pembayaran statis dan total manual';
      badTask.description = 'Pakai kode pembayaran statis, pembeli isi total manual, unggah bukti pembayaran foto.';
      badTask.doneCriteria = 'Kode pembayaran statis dipakai; total manual oleh pembeli; unggah bukti pembayaran foto.';
      const qa = engine.qaReviewPlan(p, crafted);
      assert.equal(qa.approved, false, 'rencana dengan cara terlarang ditolak');
      assert.ok(qa.shortfalls.some((s) => s.key === `requirement-${negation.id}` && /konflik polaritas/i.test(s.reason)),
        `alasan konflik polaritas tidak ditemukan: ${JSON.stringify(shortfallKeys(qa))}`);
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(6) pengecualian eksplisit pengguna (tanpa hosting/login) tetap dihormati', async () => {
    const iso = createIsolatedStore('ao-v4fix-local-');
    try {
      const engine = makeEngine(iso.store);
      const created = await engine.createTask({ title: 'Otomasi Arsip Lokal', description: LOCAL_APP_BRIEF, mode: 'project' });
      const p = await waitPlan(iso.store, created.id, () => true);
      const spec = engine.buildFinalSpecification(p);
      const checklist = new Map(p.plan.checklist.items.map((i) => [i.key, i.status]));
      // Area yang dinegasikan eksplisit pengguna tidak boleh dipaksa included.
      for (const key of ['publikasi', 'keamanan', 'backend']) {
        assert.equal(checklist.get(key), 'not_applicable', `${key} tidak dipaksakan untuk aplikasi lokal`);
      }
      if (checklist.has('hosting')) {
        assert.equal(checklist.get('hosting'), 'not_applicable', 'hosting dinegasikan eksplisit pengguna');
      }
      assert.notEqual(checklist.get('publikasi'), 'included', 'publikasi tidak included bila dinegasikan');
      const prod = productionTasks(p.plan);
      assert.equal(prod.some((t) => t.stage === 'publikasi'), false, 'tidak ada tahap publikasi dipaksakan');
      assert.equal(/Pemeriksaan biaya:/.test(prod.map((t) => `${t.title} ${t.description} ${t.doneCriteria}`).join('\n')), false,
        'tidak ada pemeriksaan biaya dipaksakan');
      assert.equal(spec.active.some((r) => PlanStages.isCostVerificationRequirement(r.text)), false,
        'tidak ada requirement biaya dipaksakan');
      assert.equal(p.planQa.approved, true, `QA lolos tanpa kontradiksi palsu: ${JSON.stringify(p.planQa.shortfalls)}`);
      assert.equal(shortfallKeys(p.planQa).includes('checklist-contradiction'), false, 'tidak ada kontradiksi checklist palsu');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(7) campuran instruksi perbaikan rencana + scope baru tetap ambigu dan menahan QA', async () => {
    const iso = createIsolatedStore('ao-v4fix-mixed-');
    try {
      const engine = makeEngine(iso.store);
      const project = fixtureProject();
      project.revisions.push(ProjectSpec.createRevision(4, MIXED_SCOPE_REVISION, Date.now()));
      iso.store.update((st) => { st.projects = [project]; st.tasks = []; });
      const live = iso.store.get().projects[0];
      const before = engine.buildFinalSpecification({ ...live, revisions: live.revisions.slice(0, 3) });
      const spec = engine.buildFinalSpecification(live);
      const mixed = live.revisions[3];
      assert.equal(mixed.kind, 'ambiguous', 'campuran tetap ambigu (konservatif)');
      assert.ok(spec.conflicts.some((c) => c.status === 'unresolved' && c.revisionId === mixed.id && c.operation === 'clarify'),
        'konflik klarifikasi unresolved');
      assert.equal(spec.active.length, before.active.length, 'scope baru tidak diam-diam masuk denominator');
      await engine.planProject(live.id);
      const p = iso.store.get().projects[0];
      assert.equal(p.planQa.approved, false, 'revisi campuran menahan QA');
      assert.ok(shortfallKeys(p.planQa).some((k) => k === `conflict-${mixed.id}`),
        `shortfall konflik klarifikasi dilaporkan: ${JSON.stringify(shortfallKeys(p.planQa))}`);
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(8) klaim gratis tanpa pemeriksaan sumber tetap ditolak QA', async () => {
    const iso = createIsolatedStore('ao-v4fix-cost-neg-');
    try {
      const engine = makeEngine(iso.store);
      const project = fixtureProject();
      iso.store.update((st) => { st.projects = [project]; st.tasks = []; });
      await engine.planProject(project.id);
      const p = iso.store.get().projects[0];
      const spec = engine.buildFinalSpecification(p);
      const costReq = spec.active.find((r) => PlanStages.isCostVerificationRequirement(r.text));
      const crafted = JSON.parse(JSON.stringify(p.plan));
      const task = productionTasks(crafted).find((t) => (t.requirementIds || []).includes(costReq.id));
      assert.ok(task, 'tugas biaya ditemukan');
      task.title = 'Publikasi: hosting gratis';
      task.description = 'Publikasikan hasil ke hosting gratis.';
      task.doneCriteria = `[${costReq.id}] hosting online gratis dipakai.`;
      const qa = engine.qaReviewPlan(p, crafted);
      assert.equal(qa.approved, false, 'klaim gratis tanpa pemeriksaan ditolak');
      assert.ok(qa.shortfalls.some((s) => s.key === 'biaya' && /belum ada pemeriksaan harga\/billing/i.test(s.reason)),
        `alasan biaya spesifik tidak ditemukan: ${JSON.stringify(shortfallKeys(qa))}`);
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(9) domain dokumen/riset: tanpa hosting/biaya/bukti web yang dipaksakan', async () => {
    const iso = createIsolatedStore('ao-v4fix-doc-');
    try {
      const engine = makeEngine(iso.store);
      const created = await engine.createTask({ title: 'Laporan Riset Pasar', description: DOCUMENT_BRIEF, mode: 'project' });
      const p = await waitPlan(iso.store, created.id, () => true);
      const spec = engine.buildFinalSpecification(p);
      assert.equal(spec.active.some((r) => PlanStages.isCostVerificationRequirement(r.text)), false,
        'tidak ada requirement biaya dipaksakan');
      const prod = productionTasks(p.plan);
      const all = prod.map((t) => `${t.title} ${t.description} ${t.doneCriteria}`).join('\n');
      assert.equal(/Pemeriksaan biaya:/.test(all), false, 'tidak ada pemeriksaan biaya dipaksakan');
      assert.equal(prod.some((t) => t.stage === 'publikasi'), false, 'tidak ada tahap publikasi/hosting dipaksakan');
      const evidence = prod.flatMap((t) => PlanStages.evidenceItems(t.doneCriteria));
      assert.equal(evidence.some((item) => /render luar/i.test(item)), false, 'tidak ada bukti web dipaksakan');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(10) rencana model yang melanggar keputusan otoritatif tidak pernah lolos', async () => {
    const iso = createIsolatedStore('ao-v4fix-model-');
    try {
      let planCalls = 0;
      const brief = [
        'Bangun website pemesanan produk dengan katalog.',
        'Panel admin wajib mengelola produk dan pesanan.',
        'Pembayaran di kasir wajib tercatat lunas oleh admin.',
        'Hosting online gratis harus terbukti dari sumber resmi: tanggal cek, batas free tier, fallback.',
        'Bangun backend API validasi pesanan sebelum data disimpan ke database.',
      ].join('\n');
      const llm = new LLMClient(iso.store);
      llm.chat = async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        if (/rencana proyek/i.test(sys)) {
          planCalls += 1;
          // Model mengabaikan keputusan: checklist membalik area wajib, kriteria seragam,
          // dan mengklaim hosting gratis tanpa pemeriksaan.
          const tasks = ['T1', 'T2', 'T3', 'T4'].map((id, i) => ({
            id, stage: 'inti', title: `Kerjakan bagian ${i + 1}`,
            description: 'Implementasi umum pada sistem.',
            dependsOn: i ? [`T${i}`] : [],
            doneCriteria: 'Hasil nyata terverifikasi lewat uji yang dapat diulang.',
            requirementIds: [],
          }));
          return JSON.stringify({
            summary: 'Rencana model yang melanggar keputusan.',
            questions: [], assumptions: [],
            checklist: [
              { key: 'hosting', status: 'excluded' },
              { key: 'pembayaran', status: 'excluded' },
              { key: 'admin', status: 'excluded' },
            ],
            divisions: [{ dept: 'engineering', goal: 'Kerjakan', tasks }],
            order: ['Engineering'], risks: [], askConfirmation: true, agreement: 'ok',
          });
        }
        return JSON.stringify({ department: 'engineering' });
      };
      const engine = new AgentEngine({ store: iso.store, llm, tools: new Toolbox(iso.store) });
      engine.broadcast = () => {};
      const created = await engine.createTask({ title: 'Uji Rencana Model Melanggar', description: brief, mode: 'project' });
      const p = await waitPlan(iso.store, created.id, () => true);
      assert.equal(planCalls, 1, 'Nova dipanggil sekali (tanpa retry berantai)');
      if (p.plan.source === 'llm') {
        assert.equal(p.planQa.approved, false, 'rencana model yang melanggar tidak boleh diloloskan');
        assert.ok(p.planQa.shortfalls.length > 0, 'ditolak dengan alasan spesifik');
      } else {
        assert.equal(p.planQa.approved, true, `fallback deterministik valid dipakai: ${JSON.stringify(p.planQa.shortfalls)}`);
        assert.match(String(p.plan.fallbackReason || ''), /ditolak QA/i, 'alasan penolakan QA dicatat di fallbackReason');
        assert.equal(p.planQa.revisionAudit.included, p.planQa.revisionAudit.total, 'coverage penuh di fallback');
        const checklist = new Map(p.plan.checklist.items.map((i) => [i.key, i.status]));
        for (const key of ['admin', 'pembayaran', 'hosting']) {
          assert.equal(checklist.get(key), 'included', `area ${key} dipulihkan di fallback`);
        }
      }
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  console.log(`\n=== HASIL QA RENCANA v4: ${pass}/${pass + fail} lulus ===`);
  assert.equal(String(fs.existsSync(REAL_STATE) ? fs.readFileSync(REAL_STATE) : ''), String(realStateBaseline || ''), 'state nyata tidak berubah');
  if (fail > 0) process.exit(1);
}

main().catch((err) => { console.error(err); process.exit(1); });
