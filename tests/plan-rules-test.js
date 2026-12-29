'use strict';

/**
 * Tes aturan perencanaan Checkpoint A (deterministik, tanpa model, tanpa papan nyata):
 *  (1) klasifikasi masukan revisi: instruksi perbaikan rencana vs revisi scope vs ambigu.
 *  (2) instruksi perbaikan rencana TIDAK menambah requirement aktif / menaikkan denominator;
 *      teks asli tetap utuh di ledger; revisi scope tetap mengubah ledger & denominator.
 *  (3) revisi ambigu tertahan sebagai konflik klarifikasi, bukan jadi requirement tebakan.
 *  (4) applicability checklist dari requirement aktif: larangan cara/metode tidak membalik
 *      area (pembayaran/hosting/admin/login tetap included); negasi area eksplisit
 *      menjadi not_applicable dengan alasan yang mengutip requirement sumber.
 *  (5) satu kalimat negasi tidak membalik banyak area; negasi berlaku pada targetnya saja.
 *  (6) keputusan yang menjawab pertanyaan terbuka menutup pertanyaan tanpa requirement duplikat.
 *  (7) output model (parsed.checklist) tidak bisa mengaktifkan/membatalkan applicability.
 *  (8) QA rencana menolak checklist yang membalik requirement aktif (kontradiksi).
 */

const assert = require('node:assert/strict');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');
const ProjectSpec = require('../lib/project-spec');
const PlanRules = require('../lib/plan-rules');

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log(`  PASS  ${name}`); }
  catch (err) { fail++; console.log(`  FAIL  ${name}\n        ↳ ${err.message}`); }
}

const iso = createIsolatedStore('ao-plan-rules-');
const engine = new AgentEngine({ store: iso.store, llm: {}, tools: {} });

function projectFor(id, brief, revisions = [], currentSpecVersion) {
  return {
    id, title: id, prompt: brief, originalBrief: brief, revisions,
    currentSpecVersion: currentSpecVersion || Math.max(1, revisions.length + 1),
    feedback: revisions.map((item) => item.rawText),
  };
}

function activeTexts(project) {
  return engine.buildFinalSpecification(project).active.map((item) => item.text || item.description);
}

function checklistOf(project, parsed = {}) {
  return engine.buildProjectChecklist(project, parsed);
}

const INSTRUKSI = [
  'Perbaiki checklist: panel admin diputuskan ada.',
  'Susun ulang tahap rencana agar berurutan dan petakan coverage seluruh requirement.',
  'Jangan menaikkan denominator coverage; ini bukan requirement baru.',
].join('\n');

test('(1a) instruksi perbaikan rencana terklasifikasi plan_instruction, bukan scope', () => {
  const cls = PlanRules.classifyRevisionInput(INSTRUKSI);
  assert.equal(cls.kind, 'plan_instruction');
  assert.ok(cls.decisions.length >= 1, 'keputusan checklist terekstrak');
  assert.ok(cls.decisions.some((d) => d.key === 'admin' && d.status === 'included'));
});

test('(1b) revisi scope terklasifikasi scope_revision', () => {
  assert.equal(PlanRules.classifyRevisionInput('Tambahkan fitur ekspor laporan PDF.').kind, 'scope_revision');
  assert.equal(PlanRules.classifyRevisionInput('Ganti penyimpanan menjadi database cloud.').kind, 'scope_revision');
});

test('(1c) masukan campuran instruksi + scope dianggap ambigu (konservatif)', () => {
  const cls = PlanRules.classifyRevisionInput('Perbaiki checklist pembayaran dan tambahkan fitur QRIS baru.');
  assert.equal(cls.kind, 'ambiguous');
});

const countActive = (spec) => spec.requirements.filter((r) => r.status === 'active').length;

test('(2a) instruksi perbaikan rencana tidak menambah requirement aktif / denominator', () => {
  const brief = 'Buat web pesanan dengan panel admin, login pemilik, dan pembayaran di kasir.';
  const before = ProjectSpec.buildCurrentSpec(brief, [], 1);
  const afterInstruksi = ProjectSpec.buildCurrentSpec(brief, [ProjectSpec.createRevision(1, INSTRUKSI, Date.now(), PlanRules.classifyRevisionInput(INSTRUKSI))], 1);
  assert.equal(countActive(afterInstruksi), countActive(before), 'denominator tidak berubah');
  assert.equal(afterInstruksi.version, 1, 'versi spec tidak naik');
  const ledgerEntry = afterInstruksi.ledger.find((r) => r.kind === 'plan_instruction');
  assert.ok(ledgerEntry, 'ledger menyimpan revisi instruksi');
  assert.equal(ledgerEntry.rawText, INSTRUKSI, 'teks asli revisi utuh di ledger');
  assert.deepEqual(ledgerEntry.operations, [], 'tidak ada operasi requirement');
});

test('(2b) revisi scope sungguhan mengubah ledger & denominator', () => {
  const brief = 'Buat web pesanan dengan panel admin.';
  const spec = ProjectSpec.buildCurrentSpec(brief, [ProjectSpec.createRevision(1, 'Tambahkan pembayaran kasir.')], 2);
  assert.ok(countActive(spec) >= 2, 'requirement bertambah');
  assert.ok(spec.requirements.some((item) => item.status === 'active' && /pembayaran kasir/i.test(item.text || item.description)), 'isi revisi masuk requirement aktif');
  assert.equal(spec.ledger[0].operations.length, 1, 'operasi requirement tercatat');
});

test('(3) revisi ambigu tertahan sebagai konflik klarifikasi', () => {
  const brief = 'Buat web pesanan.';
  const ambiguous = 'Perbaiki checklist dan tambahkan fitur QRIS baru.';
  const rev = ProjectSpec.createRevision(1, ambiguous, Date.now(), PlanRules.classifyRevisionInput(ambiguous));
  assert.equal(rev.kind, 'ambiguous');
  const spec = ProjectSpec.buildCurrentSpec(brief, [rev], 1);
  assert.equal(spec.conflicts.filter((c) => c.status === 'unresolved').length, 1, 'konflik unresolved tercatat');
  assert.equal(spec.ledger[0].rawText, ambiguous, 'teks asli tetap utuh di ledger');
  assert.ok(!spec.requirements.some((item) => item.status === 'active' && /QRIS/i.test(item.text || item.description)), 'tidak jadi requirement tebakan');
});

test('(4a) larangan cara/metode tidak membalik area requirement aktif', () => {
  const project = projectFor('order-web', 'Buat web pemesanan.', [
    'pembayaran barcode statis di kasir, bukan QRIS dinamis, tanpa gateway',
    'hosting online gratis terbukti dengan URL sumber resmi',
    'panel admin dan login pemilik',
    'pesanan tersimpan di database',
    'tidak bayar layanan',
  ].map((text, index) => ProjectSpec.createRevision(index + 1, text)));
  const items = checklistOf(project).items;
  const byKey = new Map(items.map((item) => [item.key, item]));
  assert.equal(byKey.get('pembayaran').status, 'included', 'larangan metode ≠ pengecualian area pembayaran');
  assert.equal(byKey.get('hosting').status, 'included', 'hosting gratis terbukti = area hosting included');
  assert.equal(byKey.get('admin').status, 'included', 'panel admin = area admin included');
  assert.equal(byKey.get('keamanan').status, 'included', 'login pemilik = area akun/login included');
  assert.equal(byKey.get('data').status, 'included', 'penyimpanan = area data included');
});

test('(4b) negasi area eksplisit menjadi not_applicable dengan alasan mengutip sumber', () => {
  const project = projectFor('no-login-app', 'Aplikasi lokal tanpa login untuk catatan harian.');
  const item = checklistOf(project).items.find((i) => i.key === 'keamanan');
  assert.equal(item.status, 'not_applicable');
  assert.ok(/requirement aktif/i.test(item.applicability.reason || item.reason || ''), 'alasan mengutip requirement sumber');
  assert.ok((item.sourceRequirementIds || item.applicability.sourceIds || []).length >= 1, 'ada requirement sumber');
});

test('(5) satu negasi tidak membalik banyak area', () => {
  const project = projectFor('single-negation', 'Website profil client untuk pengguna dengan backend penyimpan pesan kontak tanpa login pengguna.');
  const byKey = new Map(checklistOf(project).items.map((item) => [item.key, item]));
  assert.equal(byKey.get('keamanan').status, 'not_applicable', 'negasi mengecualikan login');
  assert.notEqual(byKey.get('tujuan').status, 'not_applicable', 'pengguna sebagai audiens tidak ikut tereksklusi');
  assert.equal(byKey.get('backend').status, 'included', 'backend tetap included');
  assert.equal(byKey.get('data').status, 'included', 'penyimpanan tetap included');
});

test('(6) keputusan instruksi menutup pertanyaan terbuka tanpa requirement duplikat', () => {
  const brief = 'Buat web pemesanan dengan panel admin dan login pemilik.';
  const cls = PlanRules.classifyRevisionInput('Panel admin diputuskan ada; tutup pertanyaan terbukanya.');
  const rev = ProjectSpec.createRevision(1, 'Panel admin diputuskan ada; tutup pertanyaan terbukanya.', Date.now(), cls);
  assert.equal(rev.kind, 'plan_instruction');
  const project = projectFor('decision-close', brief, [rev], 1);
  const before = activeTexts(project).length;
  const item = checklistOf(project).items.find((i) => i.key === 'admin');
  assert.equal(item.status, 'included');
  assert.equal(item.applicability.decidedBy, 'active_requirement_decision', 'keputusan menutup pertanyaan');
  assert.equal(activeTexts(project).length, before, 'tidak ada requirement duplikat');
  assert.equal(item.question, '', 'pertanyaan tertutup');
});

test('(7) output model tidak bisa mengaktifkan/membatalkan applicability', () => {
  const noEvidence = projectFor('model-fabrication', 'Buat website profil sederhana.');
  const fabricated = checklistOf(noEvidence, {
    checklist: [{ key: 'pembayaran', status: 'included', userDecision: { actor: 'model' } }],
  });
  assert.equal(fabricated.items.find((i) => i.key === 'pembayaran').status, 'not_applicable', 'model tidak bisa mengaktifkan area tanpa requirement');
  const activeArea = projectFor('model-override', 'Buat web pemesanan dengan pembayaran kasir.');
  const overridden = checklistOf(activeArea, {
    checklist: [{ key: 'pembayaran', status: 'excluded', reason: 'Model bilang tidak perlu.' }],
  });
  assert.equal(overridden.items.find((i) => i.key === 'pembayaran').status, 'included', 'model tidak bisa membatalkan requirement aktif');
});

test('(8) QA rencana menolak checklist yang membalik requirement aktif', () => {
  const project = projectFor('contradiction', 'Buat web pemesanan dengan pembayaran kasir dan panel admin.');
  const spec = engine.buildFinalSpecification(project);
  const plan = {
    specVersion: spec.version,
    specHash: spec.hash,
    summary: 'Rencana lengkap dengan checklist yang salah.',
    checklist: { items: [{ key: 'pembayaran', label: 'Pembayaran', status: 'excluded' }] },
    sharedSpec: { sections: [] },
    divisions: [{ dept: 'engineering', tasks: [] }],
  };
  const review = engine.qaReviewPlan(project, plan);
  assert.ok(review.shortfalls.some((s) => s.key === 'checklist-contradiction'), 'kontradiksi checklist ditolak');
  assert.ok(review.shortfalls.some((s) => /pembayaran/i.test(s.reason)), 'penolakan menyebut areanya');
});

console.log(`\n=== HASIL PLAN RULES: ${pass}/${pass + fail} lulus ===`);
cleanupIsolatedStore(iso.dir);
if (fail > 0) process.exit(1);
