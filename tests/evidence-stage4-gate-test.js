'use strict';

/**
 * Tes Tahap 4 (c): QA/head review fail-closed dan gerbang DONE proyek.
 *  - QA offline → waiting_review (bukan approved/DONE)
 *  - Head review offline → waiting_review
 *  - QA approved tanpa bukti tugas produksi → ditolak/ditahan
 *  - Proyek DONE hanya bila QA lolos atas bukti run terkini
 *  - Tugas arsip & waiting_verification tetap menahan DONE proyek
 */

const assert = require('node:assert/strict');
const path = require('node:path');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { Toolbox } = require('../lib/tools');
const { AgentEngine } = require('../lib/engine');
const LLMRules = require('../lib/evidence-rules');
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

function makeLlm(store, handler) {
  const llm = new LLMClient(store);
  llm.chat = handler;
  return llm;
}

function seedProject(store, id, extra = {}) {
  store.update((s) => {
    s.projects = (s.projects || []).filter((p) => p.id !== id);
    s.projects.push({
      id, title: `Proyek ${id}`, status: 'executing', taskIds: [], warnings: [],
      plan: { checklist: { items: [] } }, createdAt: Date.now(), ...extra,
    });
  });
  return store.get().projects.find((p) => p.id === id);
}

function seedTask(store, over) {
  const t = {
    id: 'task-1', title: 'Tugas', department: 'engineering', projectId: null,
    status: 'done', steps: [], dependsOnTaskIds: [], result: 'selesai', assignedTo: 'kai',
    ...over,
  };
  store.update((s) => {
    s.tasks = (s.tasks || []).filter((x) => x.id !== t.id);
    s.tasks.push(t);
  });
  return store.get().tasks.find((x) => x.id === t.id);
}

async function main() {
  console.log('=== TES QA/HEAD FAIL-CLOSED + GERBANG DONE PROYEK (Tahap 4) ===');

  await test('QA offline → waiting_review, tidak approved dan tidak DONE', async () => {
    const { dir, store } = createIsolatedStore('ao-t4-qa-offline-');
    try {
      const engine = new AgentEngine({
        store,
        llm: makeLlm(store, async () => { throw new Error('QA offline uji'); }),
        tools: new Toolbox(store),
      });
      seedProject(store, 'pr1');
      seedTask(store, { id: 'prod-1', projectId: 'pr1', title: 'Bangun fitur', review: { evidence: { required: true, ok: true }, approved: true } });
      const qaTask = await engine.createTask({
        title: 'Verifikasi bukti fitur', description: 'Periksa bukti read-only tugas produksi.',
        department: 'qa', projectId: 'pr1', _bypassProjectIntake: true, _skipAutoRun: true,
      });
      await engine.reviewTask(qaTask.id, 'kai', 'Sudah diperiksa.');
      const after = store.get().tasks.find((x) => x.id === qaTask.id);
      assert.equal(after.status, 'waiting_review', 'QA offline harus waiting_review, aktual=' + after.status);
      assert.notEqual(after.review.approved, true);
      assert.equal(after.review.qaOffline, true);
      const blocker = engine.projectCompletionBlocker(store.get().projects.find((p) => p.id === 'pr1'));
      assert.match(String(blocker || ''), /QA .*belum selesai/i, 'proyek tidak DONE selama QA belum selesai');
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('head review offline → waiting_review (tidak disetujui otomatis)', async () => {
    const { dir, store } = createIsolatedStore('ao-t4-head-offline-');
    try {
      let calls = 0;
      const engine = new AgentEngine({
        store,
        llm: makeLlm(store, async () => {
          calls++;
          if (calls === 1) return JSON.stringify({ approved: true, note: 'QA setuju.' });
          throw new Error('Head offline uji');
        }),
        tools: new Toolbox(store),
      });
      store.update((s) => { s.settings.allowWrite = true; });
      const depts = store.get().departments || {};
      const headId = depts.engineering?.headId || 'nova';
      const author = (store.get().agents || []).find((a) => a.department === 'engineering' && a.id !== headId)?.id || 'kaz';
      const tools = new Toolbox(store);
      const task = await engine.createTask({
        title: 'Tulis catatan hasil', description: 'Tulis catatan.md.\nKriteria selesai: catatan.md berisi langkah nyata',
        department: 'engineering', parentId: 'parent-x', _bypassProjectIntake: true, _skipAutoRun: true,
      });
      const w = await tools.execute('write_file', { path: 'catatan.md', content: '# Catatan\n\nLangkah nyata sudah dicatat di sini.\n' }, { agentId: author });
      store.update((s) => {
        const t = s.tasks.find((x) => x.id === task.id);
        t.startedAt = Date.now() - 1000;
        t.steps = [{ at: Date.now(), tool: 'write_file', args: { path: 'catatan.md' }, ok: true, output: w.output, file: w.file }];
        t.result = 'catatan.md sudah ditulis.';
      });
      await engine.reviewTask(task.id, author, 'catatan.md sudah ditulis.');
      const after = store.get().tasks.find((x) => x.id === task.id);
      assert.equal(after.status, 'waiting_review', 'head offline harus waiting_review, aktual=' + after.status);
      assert.equal(after.review.approved, false);
      assert.equal(after.review.headReview?.offline, true);
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('QA tidak boleh approved bila bukti tugas produksi belum terverifikasi', async () => {
    const { dir, store } = createIsolatedStore('ao-t4-qa-noproof-');
    try {
      const engine = new AgentEngine({
        store, llm: makeLlm(store, async () => JSON.stringify({ approved: true, note: 'setuju' })), tools: new Toolbox(store),
      });
      seedProject(store, 'pr2');
      seedTask(store, { id: 'prod-2', projectId: 'pr2', title: 'Bangun fitur', review: { evidence: { required: true, ok: false }, approved: false } });
      const qaTask = await engine.createTask({
        title: 'Verifikasi bukti fitur', description: 'Periksa bukti read-only.',
        department: 'qa', projectId: 'pr2', _bypassProjectIntake: true, _skipAutoRun: true,
      });
      await engine.reviewTask(qaTask.id, 'kai', 'Setuju.');
      const after = store.get().tasks.find((x) => x.id === qaTask.id);
      assert.equal(after.status, 'blocked', 'QA ditahan menunggu bukti produksi, aktual=' + after.status);
      assert.equal(after.review.approved, false);
      assert.match(String(after.blockedReason || ''), /Bukti Engineering belum terverifikasi/i);

      assert.equal(LLMRules.verifyQaEvidence({ productionTasks: [{ id: 'p', status: 'done', review: {} }] }).status, 'failed');
      assert.equal(LLMRules.verifyQaEvidence({ productionTasks: [{ id: 'p', status: 'done', review: { evidence: { required: true, ok: true } } }] }).status, 'verified');
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('proyek DONE hanya setelah semua tugas produksi terbukti + QA lolos atas bukti run', async () => {
    const { dir, store } = createIsolatedStore('ao-t4-project-done-');
    try {
      const engine = new AgentEngine({ store, llm: makeLlm(store, async () => 'Laporan akhir uji.'), tools: new Toolbox(store) });
      seedProject(store, 'pr3');
      seedTask(store, { id: 'prod-3', projectId: 'pr3', title: 'Bangun fitur', review: { evidence: { required: true, ok: true }, approved: true } });
      seedTask(store, {
        id: 'qa-3', projectId: 'pr3', title: 'Verifikasi', department: 'qa',
        review: { approved: true, evidence: { required: false, ok: true }, qaEvidence: { status: 'verified' } },
      });
      store.update((s) => { const p = s.projects.find((x) => x.id === 'pr3'); p.taskIds = ['prod-3', 'qa-3']; });
      assert.equal(engine.projectCompletionBlocker(store.get().projects.find((p) => p.id === 'pr3')), null);
      await engine.summarizeProject('pr3');
      const p = store.get().projects.find((x) => x.id === 'pr3');
      assert.equal(p.status, 'done', 'proyek berbukti + QA lolos harus DONE, aktual=' + p.status);
      assert.equal(p.completionBlocker, null);
      assert.equal(p.outcome, 'all_done');
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('QA approved tanpa qaEvidence tidak membuat proyek DONE', async () => {
    const { dir, store } = createIsolatedStore('ao-t4-project-qa-bad-');
    try {
      const engine = new AgentEngine({ store, llm: makeLlm(store, async () => 'Laporan uji.'), tools: new Toolbox(store) });
      seedProject(store, 'pr4');
      seedTask(store, { id: 'prod-4', projectId: 'pr4', title: 'Bangun fitur', review: { evidence: { required: true, ok: true }, approved: true } });
      seedTask(store, {
        id: 'qa-4', projectId: 'pr4', title: 'Verifikasi', department: 'qa',
        review: { approved: true, evidence: { required: false, ok: true }, qaEvidence: { status: 'failed', reason: 'tidak menunjuk bukti' } },
      });
      store.update((s) => { const p = s.projects.find((x) => x.id === 'pr4'); p.taskIds = ['prod-4', 'qa-4']; });
      const blocker = engine.projectCompletionBlocker(store.get().projects.find((p) => p.id === 'pr4'));
      assert.match(String(blocker || ''), /tidak menunjuk bukti produksi terverifikasi/i);
      await engine.summarizeProject('pr4');
      const p = store.get().projects.find((x) => x.id === 'pr4');
      assert.equal(p.status, 'blocked', 'QA tanpa bukti tidak boleh membuat proyek DONE');
      assert.match(String(p.completionBlocker || ''), /bukti produksi/i);
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('arsip tugas gagal TIDAK menghilangkan blocker proyek', async () => {
    const { dir, store } = createIsolatedStore('ao-t4-archive-block-');
    try {
      const engine = new AgentEngine({ store, llm: makeLlm(store, async () => 'Laporan uji.'), tools: new Toolbox(store) });
      seedProject(store, 'pr5');
      seedTask(store, { id: 'prod-5', projectId: 'pr5', title: 'Bangun fitur', status: 'failed', blockedReason: 'tidak bisa diverifikasi', review: null });
      seedTask(store, { id: 'qa-5', projectId: 'pr5', title: 'Verifikasi', department: 'qa', status: 'queued', review: null });
      store.update((s) => { const p = s.projects.find((x) => x.id === 'pr5'); p.taskIds = ['prod-5', 'qa-5']; });
      engine.archiveTask('prod-5', 'uji arsip');
      assert.equal(store.get().tasks.find((x) => x.id === 'prod-5').archivedAt != null, true);
      const blocker = engine.projectCompletionBlocker(store.get().projects.find((p) => p.id === 'pr5'));
      assert.match(String(blocker || ''), /Bangun fitur/i, 'tugas arsip tetap dihitung sebagai blocker');
      await engine.summarizeProject('pr5');
      const p = store.get().projects.find((x) => x.id === 'pr5');
      assert.equal(p.status, 'blocked', 'proyek tidak boleh DONE meski tugas gagal diarsipkan');
      assert.match(String(p.report || ''), /GERBANG DONE BELUM LOLOS/);
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('waiting_verification yang diwajibkan requirement menahan DONE proyek', async () => {
    const { dir, store } = createIsolatedStore('ao-t4-waiting-block-');
    try {
      const engine = new AgentEngine({ store, llm: makeLlm(store, async () => 'Laporan uji.'), tools: new Toolbox(store) });
      seedProject(store, 'pr6');
      seedTask(store, {
        id: 'prod-6', projectId: 'pr6', title: 'Sinkronisasi database cloud', status: 'waiting_verification',
        blockedReason: 'Menunggu verifikasi bukti: kredensial proyek tidak tersedia',
        review: { approved: false, evidence: { required: true, ok: false, status: 'waiting_verification' } },
      });
      store.update((s) => { const p = s.projects.find((x) => x.id === 'pr6'); p.taskIds = ['prod-6']; });
      const blocker = engine.projectCompletionBlocker(store.get().projects.find((p) => p.id === 'pr6'));
      assert.match(String(blocker || ''), /waiting_verification/i);
      await engine.summarizeProject('pr6');
      const p = store.get().projects.find((x) => x.id === 'pr6');
      assert.equal(p.status, 'blocked');
      assert.equal(p.outcome, 'incomplete');
    } finally { cleanupIsolatedStore(dir); }
  });

  console.log(`\n=== HASIL: ${pass}/${pass + fail} lulus ===`);
  if (fail) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
