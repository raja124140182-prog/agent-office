'use strict';

/**
 * Tahap 3(b): konfirmasi proyek atomik & idempotent (isolated store + model mock).
 *  (a) confirm bersamaan (Promise.all) + retry → tepat satu set tugas divisi,
 *      confirmedSpecVersion/Hash sama, tanpa duplikat tugas/pesan/activity;
 *  (b) retry sesudah restart store memakai tugas yang sama (kunci persisten di tugas);
 *  (c) tugas archived/cancelled dengan kunci konfirmasi sama ditolak eksplisit, tidak dipakai ulang;
 *  (d) confirm + feedback arah revisi → 409 tanpa mengubah spec/tugas; kata persetujuan eksplisit lolos;
 *  (e) tick/autoRun tidak menjalankan tugas proyek yang belum terkonfirmasi version+hash;
 *  (f) revisi saat executing hanya menahan tugas terdampak; tugas terminal dipertahankan, tanpa duplikat.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { StateStore } = require('../lib/store');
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

const ALL_CHECKLIST_KEYS = [
  'tujuan', 'hasil', 'fitur', 'data', 'backend', 'aset', 'platform', 'keamanan',
  'pengujian', 'publikasi', 'batasan',
  'form', 'pembayaran', 'admin', 'hosting',
  'engine', 'aset-game', 'save', 'platform-rilis',
  'distribusi', 'offline', 'format', 'sumber', 'output-riset',
];

function fullChecklist(excluded = []) {
  return ALL_CHECKLIST_KEYS.map((key) => ({ key, status: excluded.includes(key) ? 'excluded' : 'included', note: '', assumption: '', question: '' }));
}

/** Baca requirement aktif (id + teks) dari blok CURRENT_SPEC pada prompt Nova. */
function activeFromPrompt(messages) {
  const text = (Array.isArray(messages) ? messages : []).map((m) => String(m?.content || '')).join('\n');
  const marker = text.lastIndexOf('CURRENT_SPEC');
  const start = marker >= 0 ? text.indexOf('{', marker) : -1;
  if (start < 0) return { ids: [], texts: [] };
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (!depth) {
        try {
          const reqs = (JSON.parse(text.slice(start, i + 1)).requirements || []).filter((r) => r.status === 'active');
          return { ids: reqs.map((r) => r.id), texts: reqs.map((r) => r.description || r.text || '') };
        } catch { return { ids: [], texts: [] }; }
      }
    }
  }
  return { ids: [], texts: [] };
}
function activeIdsFromPrompt(messages) { return activeFromPrompt(messages).ids; }

/** Pemetaan fixture eksplisit: tugas backend ↔ requirement yang menyebut backend/penyimpanan; website ↔ sisanya. */
function completePlan(activeIds = [], activeTexts = []) {
  const isBackend = (i) => /backend|penyimpan|database|data/i.test(String(activeTexts[i] || ''));
  const backendIdx = activeTexts.findIndex((_, i) => isBackend(i));
  const backend = [activeIds[backendIdx >= 0 ? backendIdx : 0] || 'req-1'];
  const frontend = [activeIds[backendIdx >= 0 ? (backendIdx + 1) % activeIds.length : 1] || backend[0]];
  return JSON.stringify({
    summary: 'Website profil client dengan backend penyimpan pesan kontak.',
    questions: [], assumptions: ['Tanpa login pengguna di versi awal.'],
    divisions: [
      { dept: 'engineering', goal: 'Bangun backend + frontend', tasks: [
        { id: 'T1', title: 'Backend penyimpan pesan kontak untuk pengguna',
          description: 'Buat backend untuk website profil client. Simpan pesan kontak pengguna di database. Tanpa login pengguna.',
          dependsOn: [], doneCriteria: 'POST 200/201 + baris tersimpan terbaca lewat SELECT read-back.', requirementIds: backend },
        { id: 'T2', title: 'Website profil client + form kontak',
          description: 'Buat website profil client dengan form kontak untuk pengguna, tanpa login pengguna. Form memvalidasi pesan kontak sebelum disimpan.',
          dependsOn: ['T1'], doneCriteria: 'File berubah dan form terhubung endpoint.', requirementIds: frontend },
      ] },
      { dept: 'qa', goal: 'Verifikasi bukti read-only', tasks: [
        { id: 'T3', title: 'Verifikasi bukti nyata read-only',
          description: 'Periksa isi diff, output tes, dan bukti tahap sebelumnya terhadap requirement aktif.',
          dependsOn: ['T1', 'T2'], doneCriteria: 'Semua bukti tahap sebelumnya terverifikasi PASS.', verificationIds: [...new Set([...backend, ...frontend])] },
      ] },
    ],
    checklist: fullChecklist(['pembayaran', 'admin', 'hosting']),
    order: ['Backend', 'Frontend', 'QA'], risks: [], askConfirmation: true, agreement: 'Rencana siap dikonfirmasi.',
  });
}

function makeEngine(store, handler) {
  const llm = new LLMClient(store);
  llm.chat = handler;
  const engine = new AgentEngine({ store, llm, tools: new Toolbox(store) });
  engine.broadcast = () => {};
  return engine;
}

const BRIEF = 'buatkan website profil client dengan backend penyimpan pesan kontak tanpa login pengguna';
const BRIEF_MULTI = 'Buat website profil client untuk pengguna tanpa login pengguna. Buat backend penyimpan pesan kontak dengan database.';

async function plannedProject(iso, engine, brief = BRIEF) {
  const res = await engine.createTask({ title: 'Website profil client', description: brief, mode: 'project' });
  for (let i = 0; i < 200; i++) {
    const p = iso.store.get().projects.find((x) => x.id === res.id);
    if (p && p.plan && p.planQa) return p;
    await new Promise((r) => setImmediate(r));
  }
  return iso.store.get().projects.find((x) => x.id === res.id);
}

function defaultHandler() {
  return async (messages) => {
    const sys = String(messages?.[0]?.content || '');
    if (/rencana proyek/i.test(sys)) { const a = activeFromPrompt(messages); return completePlan(a.ids, a.texts); }
    if (/Quality Assurance reviewer|QA gate/i.test(sys)) return JSON.stringify({ approved: true, note: 'ok' });
    if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
    return JSON.stringify({ department: 'engineering' });
  };
}

async function main() {
  console.log('=== TES KONFIRMASI ATOMIK & IDEMPOTENT (ISOLATED) ===');
  const realStateBaseline = fs.existsSync(REAL_STATE) ? fs.readFileSync(REAL_STATE) : null;

  await test('(a) confirm bersamaan Promise.all + retry → satu set tugas, tanpa duplikat tugas/pesan/activity', async () => {
    const iso = createIsolatedStore('ao-confirm-concurrent-');
    try {
      const store = iso.store;
      store.update((s) => { s.settings.autoRun = false; });
      const engine = makeEngine(store, defaultHandler());
      const p = await plannedProject(iso, engine);
      assert.equal(p.planQa.approved, true, 'rencana lolos QA: ' + JSON.stringify(p.planQa.shortfalls));
      const before = store.get().tasks.filter((t) => t.projectId === p.id).length;
      const msgsBefore = store.get().messages.length;
      const actsBefore = store.get().activities.length;

      const [r1, r2, r3, r4] = await Promise.all([
        engine.confirmProject(p.id, { confirm: true }),
        engine.confirmProject(p.id, { confirm: true }),
        engine.confirmProject(p.id, { confirm: true }),
        engine.confirmProject(p.id, { confirm: true, acceptAssumptions: true }),
      ]);
      const after = store.get().tasks.filter((t) => t.projectId === p.id);
      console.log(`        [bukti] tugas sebelum=${before} sesudah=${after.length} (4 confirm bersamaan)`);
      assert.equal(before, 0);
      assert.equal(after.length, 3, 'tepat 3 tugas (2 engineering + 1 qa), tanpa duplikat');
      const planTaskIds = after.map((t) => t.planTaskId).sort();
      assert.deepEqual(planTaskIds, ['T1', 'T2', 'T3'], 'satu tugas per planTaskId');
      assert.equal(new Set(after.map((t) => t.confirmKey)).size, 3, 'kunci idempotensi unik per tugas');
      assert.ok(after.every((t) => t.planVersion === p.plan.version && t.confirmedSpecHash === p.plan.specHash), 'planVersion + confirmedSpecHash persisten di tugas');
      for (const r of [r1, r2, r3, r4]) {
        assert.equal(r.id, p.id);
        assert.equal(r.confirmedSpecVersion, r1.confirmedSpecVersion, 'confirmedSpecVersion sama');
        assert.equal(r.confirmedSpecHash, r1.confirmedSpecHash, 'confirmedSpecHash sama');
      }
      // Retry setelah selesai: tetap 3 tugas, tidak menambah pesan/activity konfirmasi baru.
      await engine.confirmProject(p.id, { confirm: true });
      const retried = store.get().tasks.filter((t) => t.projectId === p.id);
      assert.equal(retried.length, 3, 'retry tidak menambah tugas');
      assert.deepEqual(retried.map((t) => t.id).sort(), after.map((t) => t.id).sort(), 'retry memakai tugas yang sama');
      const confirmMsgs = store.get().messages.filter((m) => /dikonfirmasi\. Saya sudah membagikan/.test(String(m.text || '')));
      const confirmActs = store.get().activities.filter((a) => /Rencana proyek dikonfirmasi/.test(String(a.text || '')));
      console.log(`        [bukti] pesan konfirmasi=${confirmMsgs.length} activity konfirmasi=${confirmActs.length} (total pesan ${msgsBefore}→${store.get().messages.length})`);
      assert.equal(confirmMsgs.length, 1, 'tepat satu pesan konfirmasi');
      assert.equal(confirmActs.length, 1, 'tepat satu activity konfirmasi');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(b) retry sesudah restart store memakai tugas yang sama (kunci persisten), tidak membuat baru', async () => {
    const iso = createIsolatedStore('ao-confirm-restart-');
    try {
      let store = iso.store;
      store.update((s) => { s.settings.autoRun = false; });
      let engine = makeEngine(store, defaultHandler());
      const p = await plannedProject(iso, engine);
      await engine.confirmProject(p.id, { confirm: true });
      const firstIds = store.get().tasks.filter((t) => t.projectId === p.id).map((t) => t.id).sort();
      assert.equal(firstIds.length, 3);
      store.saveNow();
      // Restart store dari disk: state dimuat ulang dari state.json yang sama, kunci idempotensi harus tetap ada.
      const restarted = new StateStore({ dataDir: iso.dataDir, workspace: iso.workspace, root: iso.dir });
      restarted.load();
      restarted.update((s) => { s.settings.autoRun = false; });
      store = restarted;
      engine = makeEngine(store, defaultHandler());
      const before = store.get().tasks.filter((t) => t.projectId === p.id).length;
      const again = await engine.confirmProject(p.id, { confirm: true });
      const after = store.get().tasks.filter((t) => t.projectId === p.id);
      console.log(`        [bukti] tugas sebelum restart=${before} sesudah retry=${after.length}`);
      assert.equal(after.length, 3, 'restart + retry tidak menambah tugas');
      assert.deepEqual(after.map((t) => t.id).sort(), firstIds, 'ID tugas sama persis');
      assert.equal(again.confirmedSpecHash, p.plan.specHash, 'hash sama setelah restart');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(c) tugas archived/cancelled dengan kunci konfirmasi sama ditolak eksplisit, tidak dipakai ulang', async () => {
    const iso = createIsolatedStore('ao-confirm-archived-');
    try {
      const store = iso.store;
      store.update((s) => { s.settings.autoRun = false; });
      const engine = makeEngine(store, defaultHandler());
      const p = await plannedProject(iso, engine);
      await engine.confirmProject(p.id, { confirm: true });
      const t1 = store.get().tasks.find((t) => t.projectId === p.id && t.planTaskId === 'T1');
      assert.ok(t1);
      // Reset konfirmasi proyek seolah perlu konfirmasi ulang, lalu arsipkan T1.
      store.update((s) => {
        t1.archivedAt = Date.now(); t1.archivedReason = 'uji arsip';
        const pr = s.projects.find((x) => x.id === p.id);
        pr.confirmedSpecVersion = null; pr.confirmedSpecHash = null; pr.status = 'waiting_confirm';
      });
      await assert.rejects(
        () => engine.confirmProject(p.id, { confirm: true }),
        /diarsipkan\/dibatalkan dan tidak boleh dipakai ulang/,
        'tugas archived tidak boleh dipakai ulang diam-diam'
      );
      const stillOne = store.get().tasks.filter((t) => t.projectId === p.id && t.planTaskId === 'T1');
      assert.equal(stillOne.length, 1, 'tidak dibuat tugas pengganti diam-diam');
      assert.equal(store.get().projects.find((x) => x.id === p.id).confirmedSpecHash, null, 'status konfirmasi tidak ditulis');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(d) confirm + feedback arah revisi → 409 tanpa mengubah spec/tugas; persetujuan eksplisit lolos', async () => {
    const iso = createIsolatedStore('ao-confirm-409-');
    try {
      const store = iso.store;
      store.update((s) => { s.settings.autoRun = false; });
      const engine = makeEngine(store, defaultHandler());
      const p = await plannedProject(iso, engine);
      const hashBefore = engine.buildFinalSpecification(p).hash;
      const versionBefore = engine.buildFinalSpecification(p).version;
      const planVersionBefore = p.plan.version;
      let err = null;
      try { await engine.confirmProject(p.id, { confirm: true, feedback: 'Lanjut tapi ganti warna jadi biru.' }); } catch (e) { err = e; }
      assert.ok(err, 'confirm + arah revisi harus ditolak');
      assert.equal(err.status, 409, 'status 409');
      assert.equal(err.code, 'FEEDBACK_REVISION_REQUIRES_REPLAN');
      const after = store.get().projects.find((x) => x.id === p.id);
      assert.equal(engine.buildFinalSpecification(after).hash, hashBefore, 'spesifikasi tidak berubah');
      assert.equal(engine.buildFinalSpecification(after).version, versionBefore, 'versi spec tidak berubah');
      assert.equal(after.plan.version, planVersionBefore, 'rencana tidak disusun ulang');
      assert.equal(after.status, 'waiting_confirm', 'status proyek tidak berubah');
      assert.equal(store.get().tasks.filter((t) => t.projectId === p.id).length, 0, 'tidak ada tugas dibuat');

      // Variasi arah revisi lain juga ditolak.
      for (const fb of ['ubah halaman utama', 'tambahkan halaman galeri', 'jangan pakai database', 'setuju, namun perbaiki form kontak']) {
        await assert.rejects(() => engine.confirmProject(p.id, { confirm: true, feedback: fb }), (e) => e.status === 409, `feedback "${fb}" harus 409`);
      }
      // Persetujuan eksplisit dengan feedback persetujuan murni tetap boleh.
      const ok = await engine.confirmProject(p.id, { confirm: true, feedback: 'setuju' });
      assert.equal(ok.status, 'executing');
      assert.equal(store.get().tasks.filter((t) => t.projectId === p.id).length, 3);
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(e) tick/autoRun tidak menjalankan tugas proyek yang belum terkonfirmasi version+hash', async () => {
    const iso = createIsolatedStore('ao-confirm-autorun-');
    try {
      const store = iso.store;
      const engine = makeEngine(store, defaultHandler());
      const p = await plannedProject(iso, engine);
      // Tugas proyek dibuat manual tanpa status konfirmasi proyek: harus ditahan, model tidak dipanggil.
      let calls = 0;
      engine.processTask = async (id) => { calls++; };
      const rec = engine._newTaskRecord({ title: 'Tugas yatim', description: 'belum dikonfirmasi', projectId: p.id, specVersion: 1, requirementIds: [], status: 'queued' }, 'engineering', store.get());
      store.update((s) => { s.tasks.push(rec); s.settings.autoRun = true; });
      engine.drainQueuedTasks(true);
      assert.equal(calls, 0, 'autoRun/drain tidak menjalankan tugas proyek belum terkonfirmasi');
      const res = engine.executeTask(rec.id);
      assert.equal(res.ok, false, 'execute manual ditolak');
      assert.match(res.error, /konfirmasi/i);
      assert.equal(calls, 0, 'model tidak dipanggil');
      assert.ok(engine.taskExecutionBlocker(rec, store.get()), 'taskExecutionBlocker melaporkan alasan');
      // Setelah konfirmasi, tugas divisi resmi boleh dijadwalkan.
      store.update((s) => { s.settings.autoRun = false; });
      await engine.confirmProject(p.id, { confirm: true });
      const t1 = store.get().tasks.find((t) => t.projectId === p.id && t.planTaskId === 'T1');
      assert.equal(engine.taskExecutionBlocker(t1, store.get()), null, 'tugas resmi pasca konfirmasi tidak diblokir');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(f) revisi saat executing hanya menahan tugas terdampak; tugas terminal dipertahankan, tanpa duplikat', async () => {
    const iso = createIsolatedStore('ao-confirm-revise-exec-');
    try {
      const store = iso.store;
      store.update((s) => { s.settings.autoRun = false; });
      let planCalls = 0;
      const engine = makeEngine(store, async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        if (/rencana proyek/i.test(sys)) { planCalls++; const a = activeFromPrompt(messages); return completePlan(a.ids, a.texts); }
        if (/Quality Assurance reviewer|QA gate/i.test(sys)) return JSON.stringify({ approved: true, note: 'ok' });
        if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
        return JSON.stringify({ department: 'engineering' });
      });
      const p = await plannedProject(iso, engine, BRIEF_MULTI);
      const confirmed = await engine.confirmProject(p.id, { confirm: true });
      assert.equal(confirmed.status, 'executing');
      const tasks = store.get().tasks.filter((t) => t.projectId === p.id);
      assert.equal(tasks.length, 3);
      const t1 = tasks.find((t) => t.planTaskId === 'T1');
      const t2 = tasks.find((t) => t.planTaskId === 'T2');
      const t3 = tasks.find((t) => t.planTaskId === 'T3');
      // Dua requirement aktif: T1 (backend) dan T2 (website) memetakan requirement berbeda.
      const active = engine.buildFinalSpecification(confirmed).active.map((r) => r.id);
      assert.equal(active.length, 2, 'dua requirement aktif: ' + JSON.stringify(active));
      assert.notDeepEqual(t1.requirementIds, t2.requirementIds, 'T1 dan T2 memetakan requirement berbeda');
      // T1 selesai (terminal), T2/T3 masih antre/diblok.
      store.update((s) => {
        const a = s.tasks.find((x) => x.id === t1.id); a.status = 'done'; a.result = 'hasil T1 valid'; a.completedAt = Date.now();
        const b = s.tasks.find((x) => x.id === t2.id); b.status = 'in_progress';
        const c = s.tasks.find((x) => x.id === t3.id); c.status = 'blocked';
      });
      const confirmedSnapshot = { currentSpecVersion: Number(confirmed.currentSpecVersion), specVersion: Number(engine.buildFinalSpecification(confirmed).version) };
      const taskCountBefore = store.get().tasks.length;
      const supersededText = String(engine.buildFinalSpecification(confirmed).active.find((r) => r.id === t2.requirementIds[0]).text).replace(/[.!?]+$/, '');
      // Revisi mengganti requirement yang dipetakan T2 → T2 stale; T1 terminal dipertahankan; T3 ikut stale (dependen).
      const after = await engine.confirmProject(p.id, { confirm: false, feedback: `Ganti ${supersededText} dengan galeri foto produk` });
      assert.equal(after.id, p.id, 'proyek sama');
      assert.equal(store.get().projects.length, 1, 'tidak ada proyek duplikat');
      assert.equal(store.get().tasks.length, taskCountBefore, 'tidak ada tugas baru/duplikat saat revisi');
      const done = store.get().tasks.find((x) => x.id === t1.id);
      assert.equal(done.status, 'done', 'tugas terminal dipertahankan');
      assert.equal(done.result, 'hasil T1 valid', 'hasil terminal tidak diubah');
      for (const id of [t2.id, t3.id]) {
        const t = store.get().tasks.find((x) => x.id === id);
        assert.equal(t.status, 'stale', `tugas non-terminal ${t.planTaskId} ditahan (stale)`);
      }
      assert.equal(after.confirmedSpecHash, null, 'konfirmasi lama dicabut saat revisi');
      console.log(`        [bukti] currentSpecVersion ${confirmedSnapshot.currentSpecVersion}→${after.currentSpecVersion}, spec.version ${confirmedSnapshot.specVersion}→${engine.buildFinalSpecification(after).version}, status tugas: ${store.get().tasks.filter((x) => x.projectId === p.id).map((x) => `${x.planTaskId}=${x.status}`).join(',')}`);
      assert.ok(Number(engine.buildFinalSpecification(after).version) >= confirmedSnapshot.specVersion + 1, 'versi spec naik');
      assert.equal(planCalls, 2, 'Nova menyusun ulang sekali');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  const realStateAfter = fs.existsSync(REAL_STATE) ? fs.readFileSync(REAL_STATE) : null;
  await test('(g) tes isolated tidak mengubah state nyata', async () => {
    if (!realStateBaseline && !realStateAfter) { console.log('        (SKIP) data/state.json belum ada'); return; }
    assert.ok(realStateBaseline.equals(realStateAfter), 'data/state.json nyata tidak berubah');
  });

  console.log(`\n=== HASIL: ${pass}/${pass + fail} lulus ===`);
  if (fail) process.exitCode = 1;
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
