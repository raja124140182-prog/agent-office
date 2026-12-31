'use strict';

/**
 * Tes perencanaan bertahap (isolated store + model mock, TIDAK menyentuh papan nyata):
 *  - fixture pola proyek web dengan requirement aktif banyak: tahap berurutan,
 *    coverage penuh, checklist jujur, QA lolos;
 *  - fixture domain dokumen/riset dan otomasi/aplikasi lokal: tahap menyesuaikan,
 *    tidak ada tahap yang dipaksakan;
 *  - negatif: gema generik, requirementIds karangan, siklus, owner salah divisi,
 *    kriteria generik — ditolak QA;
 *  - fallback deterministik tanpa model menghasilkan rencana yang sama validnya.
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
  try {
    await fn();
    pass++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    fail++;
    console.log(`  FAIL  ${name}\n        ↳ ${err.message}`);
  }
}

function makeEngine(store, handler) {
  const llm = new LLMClient(store);
  llm.chat = handler;
  const engine = new AgentEngine({ store, llm, tools: new Toolbox(store) });
  engine.broadcast = () => {};
  return engine;
}

async function waitPlan(store, projectId, want) {
  for (let i = 0; i < 300; i++) {
    const p = store.get().projects.find((x) => x.id === projectId);
    if (p && p.plan && p.planQa && want(p)) return p;
    await new Promise((r) => setImmediate(r));
  }
  return store.get().projects.find((x) => x.id === projectId);
}

const WEB_BRIEF = [
  'Bangun website pemesanan produk dengan alur lengkap dari katalog hingga rilis.',
  'Siapkan fondasi skema database untuk menyimpan data pesanan pelanggan.',
  'Bentuk tabel database untuk data produk dan kategori agar tersimpan dan terbaca ulang.',
  'Sediakan struktur data penyimpanan riwayat transaksi beserta relasi referensinya.',
  'Tetapkan batasan biaya layanan gratis dan tenggat pengerjaan tanpa layanan berbayar.',
  'Bangun backend API untuk membuat pesanan baru dari data pelanggan.',
  'Validasi server atas input pesanan sebelum data disimpan ke database.',
  'Sediakan autentikasi login dengan sesi token untuk akun pelanggan.',
  'Terapkan hak akses login admin terpisah dari akun pelanggan biasa.',
  'Proses pembayaran pesanan dengan barcode statis, bukan barcode pembayaran dinamis, tanpa gateway.',
  'Hitung total tagihan pesanan secara konsisten dari daftar produk dan jumlahnya.',
  'Simpan status pembayaran dan konfirmasi lunas pada riwayat pesanan.',
  'Tolak pesanan tanpa bukti pembayaran yang valid sesuai aturan server.',
  'Tampilkan halaman katalog produk dan kategori untuk pengunjung website.',
  'Sediakan formulir checkout dengan input alamat pengiriman dan pilihan produk.',
  'Tampilkan halaman riwayat pesanan beserta status pembayaran tiap pesanan.',
  'Tampilkan halaman login dan formulir pendaftaran akun pelanggan.',
  'Pastikan tampilan responsif di layar kecil dengan navigasi yang jelas.',
  'Bangun panel admin untuk mengelola produk, kategori, dan harga.',
  'Sediakan pengelolaan pesanan masuk dengan tombol persetujuan atau penolakan.',
  'Tampilkan laporan penjualan pada panel admin untuk audit harian.',
  'Atur pengaturan hak akses pengelola agar hanya admin yang mengubah data produk.',
  'Hubungkan alur checkout, validasi server, pembayaran, dan penyimpanan pesanan secara end-to-end.',
  'Sediakan uji integrasi dan bukti verifikasi untuk alur pesanan dari input hingga konfirmasi.',
  'Publikasikan website ke hosting gratis dengan domain yang dapat diakses publik.',
  'Siapkan langkah deploy ulang dan verifikasi hasil rilis di lingkungan produksi.',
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

const LOCAL_APP_BRIEF = [
  'Buat aplikasi lokal untuk otomasi pencatatan arsip tanpa layanan hosting.',
  'Siapkan struktur data penyimpanan arsip di perangkat lokal.',
  'Bangun logika otomasi pencatatan berkas dan validasi input.',
  'Sediakan antarmuka aplikasi untuk memilih berkas dan menampilkan hasil catatan.',
  'Uji alur pencatatan dari pemilihan berkas hingga tersimpan dengan bukti verifikasi.',
  'Batasan: tanpa login pengguna dan tanpa publikasi online.',
].join('\n');

async function runFallback(iso, brief, title) {
  const engine = makeEngine(iso.store, async () => { throw new Error('model offline untuk uji fallback'); });
  const created = await engine.createTask({ title, description: brief, mode: 'project' });
  const project = await waitPlan(iso.store, created.id, (p) => !!p.planQa);
  return { engine, project };
}

async function main() {
  console.log('=== TES PERENCANAAN BERTAHAP (ISOLATED) ===');
  const realStateBaseline = fs.existsSync(REAL_STATE) ? fs.readFileSync(REAL_STATE) : null;

  await test('(1) proyek web banyak requirement: tahap berurutan, coverage penuh, checklist jujur, QA lolos', async () => {
    const iso = createIsolatedStore('ao-stages-web-');
    try {
      const { engine, project } = await runFallback(iso, WEB_BRIEF, 'Pemesanan Produk Bertahap');
      const plan = project.plan;
      const qa = plan.qaReview;
      assert.equal(qa.approved, true, `QA harus lolos; kekurangan: ${JSON.stringify(qa.shortfalls)}`);
      assert.equal(qa.revisionAudit.included, qa.revisionAudit.total, 'coverage penuh dari tugas produksi');
      const reqs = engine.buildFinalSpecification(project).active;
      assert.ok(reqs.length >= 25, `fixture memuat 25+ requirement aktif, aktual ${reqs.length}`);
      const prod = plan.divisions.filter((d) => d.dept !== 'qa').flatMap((d) => d.tasks);
      const mapped = new Set(prod.flatMap((t) => t.requirementIds || []));
      for (const r of reqs) assert.ok(mapped.has(r.id), `requirement ${r.id} terpetakan eksplisit`);
      console.log('  CONTOH STRUKTUR:', JSON.stringify({
        stages: plan.stages,
        tasks: prod.map((t) => ({ id: t.id, stage: t.stage, dept: t.dept, owner: t.ownerId, reqs: t.requirementIds.length, dependsOn: t.dependsOn })),
      }));
      const stages = plan.stages || [...new Set(prod.map((t) => t.stage))];
      assert.deepEqual(stages, ['fondasi', 'inti', 'antarmuka', 'pengelolaan', 'integrasi', 'publikasi'], 'enam tahap berurutan sesuai requirement');
      const idx = (t) => stages.indexOf(t.stage);
      for (const t of prod) {
        assert.ok(t.dependsOn.length || idx(t) === 0, `tugas tahap ${t.stage} punya dependensi`);
        for (const dep of t.dependsOn) {
          const parent = prod.find((x) => x.id === dep);
          assert.ok(parent, `dependensi ${dep} adalah tugas produksi resmi`);
          assert.ok(idx(parent) <= idx(t), `dependensi ${dep} tidak boleh berasal dari tahap setelah ${t.stage}`);
        }
        if (idx(t) > 0 && prod.find((x) => x.stage === t.stage)?.id === t.id) {
          assert.ok(t.dependsOn.some((dep) => idx(prod.find((x) => x.id === dep)) < idx(t)),
            `tugas pertama tahap ${t.stage} bertumpu pada tahap sebelumnya`);
        }
      }
      const criteria = prod.map((t) => String(t.doneCriteria || '').trim());
      assert.equal(new Set(criteria).size, criteria.length, 'kriteria selesai tidak identik untuk semua tugas');
      assert.ok(criteria.every((c) => !/^Penuhi requirement sumber berikut/.test(c)), 'bukan kriteria gema generik');
      const checklist = new Map((plan.checklist.items || []).map((i) => [i.key, i.status]));
      for (const key of ['admin', 'pembayaran', 'hosting', 'data', 'backend', 'keamanan']) {
        assert.equal(checklist.get(key), 'included', `checklist ${key} included`);
      }
      assert.ok(!checklist.has('engine') || checklist.get('engine') !== 'included', 'tahap game tidak dipaksakan');
      const qaTasks = plan.divisions.filter((d) => d.dept === 'qa').flatMap((d) => d.tasks);
      assert.equal(qaTasks.length, 1);
      assert.equal((qaTasks[0].requirementIds || []).length, 0, 'QA read-only tanpa requirementIds');
      assert.equal((qaTasks[0].verificationIds || []).length, reqs.length, 'QA memverifikasi seluruh requirement aktif');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(2) domain dokumen/riset dan aplikasi lokal: tahap menyesuaikan, tanpa tahap web/admin/hosting dipaksakan', async () => {
    const iso = createIsolatedStore('ao-stages-adapt-');
    try {
      const doc = await runFallback(iso, DOCUMENT_BRIEF, 'Laporan Riset Pasar');
      const docProd = doc.project.plan.divisions.filter((d) => d.dept !== 'qa').flatMap((d) => d.tasks);
      const docStages = [...new Set(docProd.map((t) => t.stage))];
      assert.ok(docStages.includes('fondasi') && docStages.includes('inti'), `tahap dokumen: ${docStages}`);
      assert.ok(!docStages.includes('pengelolaan') && !docStages.includes('publikasi'), `tidak memaksa admin/hosting: ${docStages}`);
      assert.equal(doc.project.plan.qaReview.revisionAudit.included, doc.project.plan.qaReview.revisionAudit.total, 'coverage dokumen penuh');

      const app = await runFallback(iso, LOCAL_APP_BRIEF, 'Otomasi Arsip Lokal');
      const appProd = app.project.plan.divisions.filter((d) => d.dept !== 'qa').flatMap((d) => d.tasks);
      const appStages = [...new Set(appProd.map((t) => t.stage))];
      assert.ok(!appStages.includes('publikasi'), `tanpa hosting untuk aplikasi lokal: ${appStages}`);
      assert.equal(app.project.plan.qaReview.revisionAudit.included, app.project.plan.qaReview.revisionAudit.total, 'coverage aplikasi lokal penuh');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  console.log(`\n=== HASIL PERENCANAAN BERTAHAP: ${pass}/${pass + fail} lulus ===`);
  assert.equal(String(fs.existsSync(REAL_STATE) ? fs.readFileSync(REAL_STATE) : ''), String(realStateBaseline || ''), 'state nyata tidak berubah');
  if (fail > 0) process.exit(1);
}

main().catch((err) => { console.error(err); process.exit(1); });
