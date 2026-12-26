'use strict';

/** Tahap 2: tim kecil, owner gate, penambahan anggota, QA loop, kuota (isolated + mock). */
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
  'tujuan','hasil','fitur','data','backend','aset','platform','keamanan','pengujian','publikasi','batasan',
  'form','pembayaran','admin','hosting','engine','aset-game','save','platform-rilis','distribusi','offline','format','sumber','output-riset',
];

function checklist() {
  return KEYS.map((key) => ({
    key,
    status: ['data','backend','aset','form','pembayaran','admin','hosting','engine','aset-game','save','platform-rilis','distribusi','offline','format','sumber','output-riset'].includes(key) ? 'excluded' : 'included',
    note: '', assumption: '', question: '',
  }));
}

function plan({ audio = false, divisions = null } = {}) {
  return JSON.stringify({
    summary: 'Proyek uji tim kecil Agent Office dengan tanggung jawab jelas.',
    questions: [], assumptions: [], checklist: checklist(),
    divisions: divisions || [
      { dept: 'engineering', goal: 'Implementasi inti', tasks: [
        { id: 'T1', title: audio ? 'Buat audio dan musik produk' : 'Implementasi backend API', description: audio ? 'Buat soundtrack, SFX, dan audio produk.' : 'Buat backend API untuk data aplikasi.', dependsOn: [], doneCriteria: 'Perubahan konkret dan bisa diverifikasi.' },
      ] },
      { dept: 'qa', goal: 'QA read-only', tasks: [
        { id: 'T2', title: 'Verifikasi hasil dan bukti', description: 'Periksa bukti dan kriteria terhadap spesifikasi bersama.', dependsOn: ['T1'], doneCriteria: 'Temuan QA dan hasil verifikasi jelas.' },
      ] },
    ],
    order: ['Engineering', 'QA'], risks: [], askConfirmation: true, agreement: 'Rencana disetujui.',
  });
}

function makeEngine(store, responder) {
  const llm = new LLMClient(store);
  llm.chat = responder;
  const engine = new AgentEngine({ store, llm, tools: new Toolbox(store) });
  engine.broadcast = () => {};
  return engine;
}

async function createProject(engine, store, { audio = false } = {}) {
  const result = await engine.createTask({
    title: audio ? 'Proyek perlu audio dan musik' : 'Proyek API minimal',
    description: audio ? 'Produk dengan soundtrack, SFX, dan musik.' : 'Sistem API sederhana untuk data pengguna.',
    mode: 'project',
  });
  for (let i = 0; i < 200; i++) {
    const p = store.get().projects.find((x) => x.id === result.id);
    if (p?.plan && p?.team) return p;
    await new Promise((r) => setImmediate(r));
  }
  throw new Error('Nova mock tidak selesai membuat rencana');
}

async function main() {
  console.log('=== TES TAHAP 2 TIM KECIL (ISOLATED STORE + MODEL MOCK) ===');

  await test('(a) hanya anggota terpilih dipanggil; agen tak terpilih = 0 panggilan model', async () => {
    const iso = createIsolatedStore('ao-team-small-');
    try {
      const calls = [];
      const engine = makeEngine(iso.store, async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        calls.push({ sys, user: String(messages?.[1]?.content || '') });
        if (/rencana proyek/i.test(sys)) return plan();
        if (/QA gate|Quality Assurance reviewer/i.test(sys)) return JSON.stringify({ approved: true, note: 'QA lengkap.' });
        if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
        return JSON.stringify({ final: 'Implementasi mock selesai.' });
      });
      const p = await createProject(engine, iso.store);
      const confirmed = await engine.confirmProject(p.id, { confirm: true });
      assert.equal(confirmed.team.ready, true);
      assert.deepEqual(confirmed.team.members.map((m) => m.agentId).sort(), ['dev', 'vera']);
      assert.equal(confirmed.team.heads.length, 2, 'kepala Engineering dan QA jadi jalur sinkronisasi');
      const task = iso.store.get().tasks.find((t) => t.planTaskId === 'T1');
      assert.ok(task, 'tugas Engineering dibuat satu kali');
      assert.equal(task.assignedTo, 'kai', 'tugas masuk lewat kepala divisi');
      await engine.processTask(task.id);
      const after = iso.store.get().tasks.find((t) => t.id === task.id);
      assert.equal(after.assignedTo, 'dev', 'eksekusi oleh pemilik bagian terpilih');
      const modelPrompts = calls.filter((c) => !/rencana proyek/i.test(c.sys) && !/REFLEKSI SINGKAT/.test(c.sys));
      assert.ok(modelPrompts.some((c) => /Kamu adalah Dev,/i.test(c.sys)), 'model Dev dipanggil');
      assert.ok(modelPrompts.some((c) => /Kamu adalah Vera,/i.test(c.sys)), 'model QA anggota terpilih dipanggil');
      for (const forbidden of ['Rin','Rex','Muse','Noa','Aegis','Pixel','Neo','Sage']) {
        assert.equal(modelPrompts.filter((c) => new RegExp(`Kamu adalah ${forbidden},`, 'i').test(c.sys)).length, 0, `${forbidden} tidak dipanggil`);
      }
      assert.equal(iso.store.get().tasks.filter((t) => t.projectId === p.id).length, 2, 'jumlah tugas rencana tetap');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(b) bagian tanpa pemilik menahan proyek dan kepala divisi mengusulkan anggota', async () => {
    const iso = createIsolatedStore('ao-team-ownerless-');
    try {
      let workerCalls = 0;
      const engine = makeEngine(iso.store, async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        if (/rencana proyek/i.test(sys)) return plan({ audio: true });
        workerCalls++;
        return JSON.stringify({ final: 'seharusnya tidak dipanggil' });
      });
      const p = await createProject(engine, iso.store, { audio: true });
      assert.equal(p.team.ready, false);
      assert.equal(p.team.held, true);
      assert.equal(p.team.ownerless.length, 1);
      assert.equal(p.team.ownerless[0].missingCapability, 'Audio/musik/SFX');
      assert.equal(p.team.proposals[0].headId, 'kai');
      assert.match(p.team.proposals[0].message, /BAGIAN TANPA PEMILIK/);
      await assert.rejects(() => engine.confirmProject(p.id, { confirm: true, acceptAssumptions: true }), /belum boleh jalan/i);
      assert.equal(iso.store.get().tasks.length, 0, 'tidak ada tugas saat tim ditahan');
      assert.equal(workerCalls, 0, 'tidak ada model anggota dipanggil');
      assert.ok(iso.store.get().messages.some((m) => /Usul anggota dari kepala divisi/.test(m.text || '')));
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(c) penambahan anggota memakai paket konteks terbatas tanpa duplikasi dan menjaga riwayat', async () => {
    const iso = createIsolatedStore('ao-team-add-');
    try {
      const engine = makeEngine(iso.store, async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        if (/rencana proyek/i.test(sys)) return plan();
        if (/QA gate|Quality Assurance reviewer/i.test(sys)) return JSON.stringify({ approved: true, note: 'ok' });
        return JSON.stringify({ final: 'ok' });
      });
      const p = await createProject(engine, iso.store);
      await engine.confirmProject(p.id, { confirm: true });
      iso.store.update((s) => { s.projects.find((x) => x.id === p.id).team.decisions.push({ at: Date.now(), text: 'Keputusan: API memakai JSON dan tidak menyimpan data sensitif.' }); });
      const taskBefore = iso.store.get().tasks.find((t) => t.planTaskId === 'T1');
      engine.addTaskChatMessage(taskBefore.id, 'Keputusan tugas: API tetap sederhana.', 'agent', 'dev');
      iso.store.update((s) => {
        const t = s.tasks.find((x) => x.id === taskBefore.id);
        t.result = 'Hasil versi awal yang harus dipertahankan.';
        t.steps = [{ at: Date.now(), tool: 'write_file', args: { path: 'src/api.js' }, ok: true, output: 'file dibuat', file: { path: 'src/api.js' } }];
        t.history = [{ at: Date.now() - 100, fromStatus: 'review', note: 'Bukti versi awal', result: 'riwayat lama', steps: [{ output: 'bukti lama' }] }];
        t.review = { approved: false, note: 'QA menolak karena bagian integrasi belum dikerjakan dan kurang keahlian integrasi.' };
        t.status = 'queued';
      });
      const beforeCount = iso.store.get().tasks.filter((t) => t.projectId === p.id).length;
      const added = engine.addTeamMember(p.id, {
        trigger: 'qa-rejected', taskId: taskBefore.id, agentId: 'rin',
        evidence: 'QA menolak karena bagian integrasi belum dikerjakan; dibutuhkan keahlian full-stack untuk menyambungkan modul.',
      });
      assert.equal(added.added, true);
      assert.ok(added.contextPack.sharedSpec, 'sharedSpec di paket');
      assert.match(added.contextPack.responsibility, /Implementasi backend API/);
      assert.ok(added.contextPack.taskChats.some((c) => c.taskId === taskBefore.id), 'chat tugas relevan saja masuk paket');
      assert.deepEqual(added.contextPack.relevantFiles, ['src/api.js']);
      assert.ok(added.contextPack.decisions.length, 'ringkasan keputusan masuk paket');
      assert.match(added.contextPack.text, /riwayat semua agen.*TIDAK dikirim/i);
      const after = iso.store.get();
      assert.equal(after.projects.length, 1, 'proyek tidak diduplikasi');
      assert.equal(after.tasks.filter((t) => t.projectId === p.id).length, beforeCount, 'tugas tidak diduplikasi');
      const taskAfter = after.tasks.find((t) => t.id === taskBefore.id);
      assert.equal(taskAfter.assignedTo, 'rin', 'tugas sama pindah ke anggota tambahan');
      assert.equal(taskAfter.result, 'Hasil versi awal yang harus dipertahankan.');
      assert.equal(taskAfter.steps[0].file.path, 'src/api.js');
      assert.equal(taskAfter.history[0].result, 'riwayat lama');
      assert.ok(after.messages.some((m) => m.agentId === 'rin' && m.kind === 'team_context' && m.taskId === taskBefore.id));
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(d) feedback QA kembali ke tugas/pemilik sama dan berhenti di batas revisi', async () => {
    const iso = createIsolatedStore('ao-team-qa-loop-');
    try {
      iso.store.update((s) => { s.settings.qaMaxRevisions = 2; });
      const engine = makeEngine(iso.store, async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        if (/rencana proyek/i.test(sys)) return plan();
        if (/QA gate|Quality Assurance reviewer/i.test(sys)) return JSON.stringify({ approved: false, note: 'QA menolak karena bagian belum dikerjakan.' });
        if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
        return JSON.stringify({ final: 'hasil revisi mock' });
      });
      const p = await createProject(engine, iso.store);
      await engine.confirmProject(p.id, { confirm: true });
      const task = iso.store.get().tasks.find((t) => t.planTaskId === 'T1');
      const owner = 'dev';
      // Matikan timer retry otomatis agar setiap batas diuji secara deterministik.
      const realProcess = engine.processTask.bind(engine);
      engine.processTask = async () => {};
      for (let i = 0; i < 3; i++) {
        iso.store.update((s) => { const t = s.tasks.find((x) => x.id === task.id); t.assignedTo = owner; t.status = 'review'; t.result = `hasil versi ${i}`; });
        await engine.reviewTask(task.id, owner, `hasil versi ${i}`);
      }
      engine.processTask = realProcess;
      const after = iso.store.get().tasks.find((t) => t.id === task.id);
      assert.equal(after.status, 'escalated');
      assert.equal(after.assignedTo, owner, 'feedback/revisi tetap untuk owner yang sama');
      assert.equal(after.revisions, 3, 'stop tepat setelah batas revisi 2');
      assert.equal(iso.store.get().tasks.filter((t) => t.projectId === p.id).length, 2, 'revisi tidak membuat tugas baru');
      assert.ok(engine.taskChat(task.id, { includeArchived: true }).some((m) => m.kind === 'task_feedback'));
      assert.match(String(after.decisionReason), /Batas revisi QA \(2x\)/);
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(e) kuota habis berhenti di WAITING_QUOTA tanpa retry loop', async () => {
    const iso = createIsolatedStore('ao-team-quota-');
    try {
      let workerCalls = 0;
      const engine = makeEngine(iso.store, async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        if (/rencana proyek/i.test(sys)) return plan();
        workerCalls++;
        const err = new Error('LLM HTTP 429 quota exceeded');
        err.status = 429; err.rateLimit = true; err.quotaExhausted = true; err.cooldownMs = 1000;
        throw err;
      });
      const p = await createProject(engine, iso.store);
      await engine.confirmProject(p.id, { confirm: true });
      const task = iso.store.get().tasks.find((t) => t.planTaskId === 'T1');
      await engine.processTask(task.id);
      const after = iso.store.get().tasks.find((t) => t.id === task.id);
      assert.equal(after.status, 'waiting_quota');
      assert.equal(after.quotaRetryCount, 1);
      assert.ok(after.quotaRetryAt > Date.now());
      assert.equal(workerCalls, 1, 'satu panggilan lalu menunggu, bukan loop');
      assert.notEqual(iso.store.get().projects.find((x) => x.id === p.id).status, 'stuck');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(f) papan nyata tetap 0 tugas; proyek nyata belum dikonfirmasi tidak disentuh', async () => {
    assert.ok(fs.existsSync(REAL_STATE), 'state papan nyata tersedia untuk verifikasi');
    const state = JSON.parse(fs.readFileSync(REAL_STATE, 'utf8'));
    assert.equal((state.tasks || []).length, 0, 'papan nyata harus 0 tugas');
    const projects = Array.isArray(state.projects) ? state.projects : [];
    const stray = projects.filter((p) => !(Array.isArray(p.taskIds) && p.taskIds.length === 0 && p.status === 'waiting_confirm'));
    assert.deepEqual(stray.map((p) => `${p.id}:${p.status}`), [], 'tes tidak boleh meninggalkan proyek yang sudah berjalan di papan nyata');
  });

  console.log(`\n=== HASIL TES TAHAP 2: ${pass}/${pass + fail} lulus ===`);
  if (fail) process.exitCode = 1;
}

main().catch((err) => { console.error(err && err.stack || err); process.exitCode = 1; });
