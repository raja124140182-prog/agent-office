'use strict';

/**
 * Tes terisolasi tombol Execute + penjaga stuck:
 *  (a) tugas BLOCKED karena dependensi ESCALATED -> Execute menjalankan dependensi
 *      duluan di tugas & proyek yang SAMA, tanpa duplikat, riwayat tersambung;
 *  (b) proyek EXECUTING tanpa agen bekerja + sisa tugas blocked/escalated -> STUCK
 *      dengan alasan tertulis (dan proyek yang masih aktif TIDAK ikut ditandai);
 *  (c) kuota habis (429) -> WAITING_QUOTA dengan keterangan model/provider dicoba,
 *      server/engine tetap hidup (bukan crash), tanpa retry berantai;
 *  (d) Tutup proyek butuh konfirmasi 2 langkah, tidak menghapus riwayat tugas,
 *      dan proyek tertutup tidak lagi berstatus executing/waiting_confirm;
 *  plus: batas kerja bersamaan global (antre jelas), execute tidak menyalakan
 *  render lokal (imageLocalEnabled tetap false), kontrak tombol UI.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');
const { LLMClient } = require('../lib/ollama');

let pass = 0;
let fail = 0;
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

function makeEngine(store, llm) {
  const tools = { safePath() { return '.'; }, list() { return []; }, execute: async () => ({ ok: true, output: '' }) };
  const engine = new AgentEngine({ store, llm, tools });
  engine.broadcast = () => {};
  return engine;
}

function addProject(store, id, status = 'executing') {
  store.update((s) => {
    // Fixture lama dibuat tanpa status konfirmasi; Tahap 3 mewajibkan proyek
    // terkonfirmasi versi+hash sebelum bisa dieksekusi. Tandai konfirmasi
    // eksplisit agar tes tetap menguji perilaku execute ulang (bukan bypass).
    const row = {
      id, title: `Proyek ${id}`, prompt: 'uji', status, planText: '', plan: null,
      taskIds: [], report: '', createdAt: Date.now(), updatedAt: Date.now(),
      confirmedAt: Date.now(), confirmedSpecVersion: 1, confirmedSpecHash: null,
    };
    s.projects.unshift(row);
    row.confirmedSpecHash = specHashFor(row);
  });
}

/** Hash spesifikasi riil dari engine agar fixture konfirmasi cocok dengan spec turunan. */
function specHashFor(project) {
  const { AgentEngine } = require('../lib/engine');
  const engine = new AgentEngine({ store: { get: () => ({ projects: [], agents: [], tasks: [] }), DEPARTMENTS: {} }, llm: null, tools: null });
  return engine.buildFinalSpecification(project).hash;
}

function addTask(store, task) {
  store.update((s) => {
    s.tasks.unshift({
      id: task.id, title: task.title || task.id, description: task.description || 'uji',
      department: task.department || 'engineering', assignedTo: task.assignedTo || 'kai',
      priority: 'normal', parentId: null, projectId: task.projectId || null,
      specVersion: 1, confirmedSpecHash: task.projectId ? specHashFor(s.projects.find((p) => p.id === task.projectId)) : null,
      status: task.status || 'queued', createdAt: Date.now(), startedAt: null,
      completedAt: null, result: task.result || '', steps: task.steps || [],
      dependsOnTaskIds: task.dependsOnTaskIds || [], blockedReason: task.blockedReason || null,
      archivedAt: null,
    });
    if (task.projectId) {
      const p = s.projects.find((x) => x.id === task.projectId);
      if (p) p.taskIds = [...new Set([...(p.taskIds || []), task.id])];
    }
  });
}

async function main() {
  console.log('=== TES EXECUTE + PENJAGA STUCK (isolated) ===');

  /* ---------------------------------------------------------------- (a) */
  await test('(a) BLOCKED karena dependensi ESCALATED: Execute jalankan dependensi duluan, ID sama, tanpa duplikat', async () => {
    const iso = createIsolatedStore('ao-exec-dep-');
    try {
      const store = iso.store;
      const engine = makeEngine(store, null);
      addProject(store, 'proj-dep-1', 'executing');
      addTask(store, {
        id: 'task-dep-1', title: 'Bangun backend contacts.db', projectId: 'proj-dep-1',
        department: 'engineering', assignedTo: 'kai', status: 'escalated',
        result: 'Hasil lama: contacts.db belum ada (eskalasi QA)',
        steps: [{ at: Date.now(), tool: 'list_files', args: { path: '.' }, ok: true, output: 'index.html' }],
      });
      addTask(store, {
        id: 'task-wait-1', title: 'Verifikasi akhir setelah backend', projectId: 'proj-dep-1',
        department: 'engineering', assignedTo: 'rin', status: 'blocked',
        dependsOnTaskIds: ['task-dep-1'],
        blockedReason: 'Menunggu perbaikan tugas eskalasi: Bangun backend contacts.db',
      });
      store.update((s) => {
        const t = s.tasks.find((x) => x.id === 'task-dep-1');
        t.history = [];
      });
      const projectsBefore = store.get().projects.length;
      const tasksBefore = store.get().tasks.length;

      const executed = [];
      engine.processTask = (id) => {
        executed.push(id);
        store.update((s) => {
          const t = s.tasks.find((x) => x.id === id);
          if (t) { t.status = 'done'; t.completedAt = Date.now(); t.result = `${t.result}\n[selesai ulang]`; }
        });
        return Promise.resolve();
      };

      // Klik Execute pada tugas yang BLOCKED (menunggu dependensi).
      const res = engine.executeTask('task-wait-1', { note: 'Execute dari UI' });
      assert.equal(res.ok, true, 'execute harus diterima: ' + JSON.stringify(res));
      assert.equal(res.delegatedToDependency, true, 'harus mendelegasikan ke dependensi duluan');
      assert.equal(res.dependencyId, 'task-dep-1', 'dependensi yang dijalankan adalah tugas eskalasi');
      await new Promise((r) => setImmediate(r));

      assert.equal(executed.length, 1, 'hanya dependensi yang dijalankan duluan, bukan tugas yang menunggu');
      assert.equal(executed[0], 'task-dep-1', 'urutan: dependensi lebih dulu');

      const s = store.get();
      assert.equal(s.projects.length, projectsBefore, 'TIDAK boleh membuat proyek duplikat');
      assert.equal(s.tasks.length, tasksBefore, 'TIDAK boleh membuat tugas duplikat');
      const dep = s.tasks.find((x) => x.id === 'task-dep-1');
      assert.equal(dep.projectId, 'proj-dep-1', 'dependensi tetap di proyek yang sama');
      assert.equal(dep.status, 'done', 'dependensi selesai setelah dijalankan ulang');
      assert.equal(Array.isArray(dep.history) && dep.history.length, 1, 'riwayat dependensi bertambah (snapshot eskalasi lama)');
      assert.equal(dep.history[0].fromStatus, 'escalated', 'snapshot mencatat status eskalasi sebelumnya');
      assert.match(String(dep.history[0].result || ''), /Hasil lama: contacts\.db belum ada/, 'hasil lama tersimpan di history');
      assert.equal(dep.steps.length, 1, 'steps lama tidak dihapus');

      // Setelah dependensi selesai, tugas yang menunggu terbuka otomatis di tugas yang sama.
      engine.refreshBlockedTasks();
      const wait = store.get().tasks.find((x) => x.id === 'task-wait-1');
      assert.equal(wait.status, 'queued', 'tugas yang menunggu lanjut otomatis setelah dependensi selesai');
      assert.equal(wait.id, 'task-wait-1', 'tetap di tugas yang sama (bukan tugas baru)');
      assert.equal(store.get().projects.filter((p) => p.id === 'proj-dep-1').length, 1, 'proyek tetap satu');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(a2) Execute tugas eskalasi di tempat: history bertambah, steps & hasil lama tetap nyambung, proyek reopen', async () => {
    const iso = createIsolatedStore('ao-exec-rerun-');
    try {
      const store = iso.store;
      const engine = makeEngine(store, null);
      addProject(store, 'proj-rerun-1', 'stuck');
      addTask(store, {
        id: 'task-rerun-1', title: 'Perbaiki form kontak', projectId: 'proj-rerun-1',
        department: 'engineering', assignedTo: 'kai', status: 'escalated',
        result: 'Hasil lama yang harus tetap ada',
        steps: [{ at: Date.now(), tool: 'write_file', args: { path: 'index.html' }, ok: true, output: 'ditulis' }],
      });
      engine.processTask = () => Promise.resolve();

      const res = engine.executeTask('task-rerun-1', { note: 'Execute ulang' });
      assert.equal(res.ok, true);
      assert.equal(res.taskId, 'task-rerun-1', 'dijalankan di tugas yang sama');
      const t = store.get().tasks.find((x) => x.id === 'task-rerun-1');
      assert.equal(t.history.length, 1, 'snapshot lama masuk history');
      assert.match(String(t.history[0].result || ''), /Hasil lama yang harus tetap ada/, 'hasil lama tersimpan');
      assert.equal(t.steps.length, 1, 'steps lama tetap nyambung');
      assert.equal(t.status, 'queued', 'status kembali antre (siap jalan)');
      const p = store.get().projects.find((x) => x.id === 'proj-rerun-1');
      assert.equal(p.status, 'executing', 'proyek dibuka kembali ke executing, bukan stuck');
      assert.equal(p.stuck, false);
      assert.equal(store.get().projects.length, 1, 'tidak ada proyek duplikat');
      assert.equal(store.get().tasks.length, 1, 'tidak ada tugas duplikat');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  /* ---------------------------------------------------------------- (b) */
  await test('(b) proyek EXECUTING tanpa agen bekerja + sisa tugas blocked/escalated -> STUCK dengan alasan', async () => {
    const iso = createIsolatedStore('ao-stuck-1-');
    try {
      const store = iso.store;
      const engine = makeEngine(store, null);
      // Proyek macet: executing, tidak ada agen aktif, sisa tugas blocked/escalated.
      addProject(store, 'proj-stuck-1', 'executing');
      addTask(store, {
        id: 'task-stuck-done', title: 'Sudah selesai', projectId: 'proj-stuck-1',
        assignedTo: 'kai', status: 'done',
      });
      addTask(store, {
        id: 'task-stuck-esc', title: 'Backend SQLite', projectId: 'proj-stuck-1',
        assignedTo: 'kai', status: 'escalated', result: 'Eskalasi QA',
      });
      addTask(store, {
        id: 'task-stuck-blk', title: 'QA verifikasi', projectId: 'proj-stuck-1',
        department: 'qa', assignedTo: 'aegis', status: 'blocked',
        dependsOnTaskIds: ['task-stuck-esc'], blockedReason: 'Menunggu perbaikan tugas eskalasi: Backend SQLite',
      });

      // Proyek yang MASIH punya agen bekerja tidak boleh ditandai stuck.
      addProject(store, 'proj-active-1', 'executing');
      addTask(store, {
        id: 'task-active-1', title: 'Sedang dikerjakan', projectId: 'proj-active-1',
        assignedTo: 'rin', status: 'in_progress',
      });

      // Proyek dengan tugas queued yang bisa jalan juga bukan stuck.
      addProject(store, 'proj-queued-1', 'executing');
      addTask(store, {
        id: 'task-queued-1', title: 'Siap jalan', projectId: 'proj-queued-1',
        assignedTo: 'dev', status: 'queued',
      });

      const changed = engine.markStuckProjects();
      assert.equal(changed, true, 'markStuckProjects harus menandai proyek macet');

      const stuck = store.get().projects.find((x) => x.id === 'proj-stuck-1');
      assert.equal(stuck.status, 'stuck', 'proyek tanpa aktivitas harus jadi stuck');
      assert.equal(stuck.stuck, true);
      assert.ok(stuck.stuckAt > 0, 'stuckAt tercatat');
      assert.match(String(stuck.stuckReason || ''), /macet/i, 'alasan tertulis tersedia');
      assert.match(String(stuck.stuckReason || ''), /Backend SQLite|QA verifikasi/, 'alasan menyebut tugas yang memblokir');

      assert.equal(store.get().projects.find((x) => x.id === 'proj-active-1').status, 'executing', 'proyek dengan agen aktif tidak stuck');
      assert.equal(store.get().projects.find((x) => x.id === 'proj-queued-1').status, 'executing', 'proyek dengan tugas antre tidak stuck');

      // Idempoten: panggilan kedua tidak mengubah/menandai ulang tanpa alasan.
      const second = engine.markStuckProjects();
      assert.equal(second, false, 'tidak ada perubahan berulang saat sudah stuck');

      // Execute proyek dari status stuck membukanya kembali ke executing (tanpa duplikat).
      engine.processTask = () => Promise.resolve();
      const projectsBefore = store.get().projects.length;
      const tasksBefore = store.get().tasks.length;
      const execRes = engine.executeProject('proj-stuck-1');
      assert.equal(execRes.ok, true, 'executeProject pada proyek stuck harus jalan: ' + JSON.stringify(execRes));
      assert.equal(execRes.targetTaskId, 'task-stuck-esc', 'kandidat prioritas: tugas eskalasi');
      assert.equal(store.get().projects.find((x) => x.id === 'proj-stuck-1').status, 'executing', 'proyek kembali executing');
      assert.equal(store.get().projects.length, projectsBefore, 'tidak ada proyek duplikat');
      assert.equal(store.get().tasks.length, tasksBefore, 'tidak ada tugas duplikat');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(b2) proyek executing tanpa tugas sama sekali tidak ditandai stuck; proyek waiting_confirm tidak diubah', async () => {
    const iso = createIsolatedStore('ao-stuck-2-');
    try {
      const store = iso.store;
      const engine = makeEngine(store, null);
      addProject(store, 'proj-empty-1', 'executing');
      addProject(store, 'proj-confirm-1', 'waiting_confirm');
      engine.markStuckProjects();
      assert.equal(store.get().projects.find((x) => x.id === 'proj-empty-1').status, 'executing', 'tanpa tugas bukan stuck otomatis');
      assert.equal(store.get().projects.find((x) => x.id === 'proj-confirm-1').status, 'waiting_confirm', 'waiting_confirm tidak diubah jadi stuck');

      // Semua tugas terminal (done/escalated/failed) -> bukan stuck; jalur finalisasi proyek yang menutupnya.
      addProject(store, 'proj-terminal-1', 'executing');
      addTask(store, { id: 'task-term-done', title: 'Selesai', projectId: 'proj-terminal-1', status: 'done' });
      addTask(store, { id: 'task-term-esc', title: 'Eskalasi', projectId: 'proj-terminal-1', status: 'escalated' });
      engine.markStuckProjects();
      assert.equal(store.get().projects.find((x) => x.id === 'proj-terminal-1').status, 'executing',
        'proyek yang semua tugasnya terminal tidak boleh dianggap stuck (ditutup lewat ringkasan akhir)');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  /* ---------------------------------------------------------------- (c) */
  await test('(c) kuota habis (429) -> WAITING_QUOTA + keterangan model/provider dicoba, engine tetap hidup', async () => {
    const iso = createIsolatedStore('ao-exec-quota-');
    try {
      const store = iso.store;
      const tried = [
        { model: 'oc/big-pickle', provider: 'oc', ok: false, error: 'LLM HTTP 429: FreeUsageLimitError quota exceeded', cooldownMs: 600000 },
        { model: 'groq/llama-3.3-70b', provider: 'groq', ok: false, error: 'LLM HTTP 429: rate limit', cooldownMs: 600000 },
      ];
      let calls = 0;
      const llm = {
        isQuotaError(err) { return !!(err && (err.quotaExhausted || err.status === 429 || /quota|rate.?limit|429/i.test(String(err.message || '')))); },
        quotaCooldownMs() { return 600000; },
        async chat() {
          calls++;
          const e = new Error('Semua model LLM gagal merespons atau sedang cooldown.');
          e.status = 429; e.rateLimit = true; e.quotaExhausted = true; e.cooldownMs = 600000;
          e.tried = tried;
          throw e;
        },
        parseJson(raw) { try { return JSON.parse(String(raw).trim()); } catch { return null; } },
      };
      const engine = makeEngine(store, llm);
      addTask(store, {
        id: 'task-quota-exec-1', title: 'Tugas kena limit kuota', description: 'uji kuota',
        department: 'engineering', assignedTo: 'rin', status: 'queued',
      });

      await engine.processTask('task-quota-exec-1');
      const t = store.get().tasks.find((x) => x.id === 'task-quota-exec-1');
      assert.equal(t.status, 'waiting_quota', 'kuota habis -> waiting_quota, bukan crash/failed');
      assert.notEqual(t.status, 'failed', 'bukan gagal permanen');
      assert.equal(t.quotaRetryCount, 1, 'percobaan pertama tercatat');
      assert.ok(Number(t.quotaRetryAt) > Date.now(), 'jadwal retry terbatas dibuat');
      assert.match(String(t.quotaWaitReason || ''), /429|kuota|cooldown/i, 'alasan kuota tertulis');
      assert.match(String(t.quotaTriedModels || ''), /oc\/big-pickle/, 'model pertama yang dicoba tercatat');
      assert.match(String(t.quotaTriedModels || ''), /groq\/llama-3\.3-70b/, 'model fallback yang dicoba tercatat');
      assert.match(String(t.quotaTriedModels || ''), /429/, 'error tiap model tercatat');
      assert.match(String(t.result || ''), /Model\/provider dicoba/i, 'keterangan tampil di hasil tugas');
      assert.equal(/apiKey|token|secret/i.test(String(t.result || '')), false, 'tidak ada secret di keterangan kuota');
      assert.equal(calls, 1, 'tidak retry berantai di dalam satu pemanggilan (satu kali coba, lalu menunggu)');
      // Server/engine tetap hidup: masih bisa melayani operasi lain.
      assert.equal(engine.markStuckProjects() !== undefined, true, 'engine masih responsif setelah 429');
      // Jalur retry otomatis tetap dibatasi (attempt count naik, bukan loop tanpa akhir).
      const t2 = engine.markTaskWaitingQuota('task-quota-exec-1', Object.assign(new Error('429 lagi'), { quotaExhausted: true, tried }), 'rin');
      assert.equal(t2.stopped, false);
      const tAfter = store.get().tasks.find((x) => x.id === 'task-quota-exec-1');
      assert.equal(tAfter.quotaRetryCount, 2, 'retry berikutnya tercatat (terbatas)');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(c2) LLMClient mencatat model/provider yang dicoba (tried) saat semua kandidat 429', async () => {
    const iso = createIsolatedStore('ao-exec-tried-');
    try {
      const store = iso.store;
      store.update((s) => {
        s.settings.llmProvider = 'openai';
        s.settings.model = 'oc/model-a';
        s.settings.fallbackModels = ['groq/model-b'];
        s.settings.llmMaxRetries = 0;
        s.settings.llmMinIntervalMs = 0;
      });
      const llm = new LLMClient(store);
      const seen = [];
      llm.chatOnce = async (_messages, _opts, _settings, _provider, model) => {
        seen.push(model);
        const e = new Error(`LLM HTTP 429: quota ${model}`);
        e.status = 429; e.rateLimit = true;
        throw e;
      };
      let captured = null;
      try {
        await llm.chat([{ role: 'user', content: 'halo' }]);
      } catch (err) {
        captured = err;
      }
      assert.ok(captured, 'chat harus melempar error kuota');
      assert.equal(captured.quotaExhausted, true, 'ditandai quotaExhausted');
      assert.deepEqual(seen, ['oc/model-a', 'groq/model-b'], 'fallback dicoba sekali masing-masing, tanpa retry berantai');
      assert.ok(Array.isArray(captured.tried), 'err.tried berisi daftar model yang dicoba');
      assert.equal(captured.tried.length, 2);
      assert.equal(captured.tried[0].model, 'oc/model-a');
      assert.equal(captured.tried[0].provider, 'oc');
      assert.equal(captured.tried[0].ok, false);
      assert.match(String(captured.tried[0].error), /429/);
      assert.equal(captured.tried[1].model, 'groq/model-b');
      assert.equal(captured.tried[1].provider, 'groq');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  /* ---------------------------------------------------------------- (d) */
  await test('(d) Tutup proyek konfirmasi 2 langkah: tidak menghapus riwayat tugas, proyek tidak lagi executing/waiting_confirm', async () => {
    const iso = createIsolatedStore('ao-close-1-');
    try {
      const store = iso.store;
      const engine = makeEngine(store, null);
      addProject(store, 'proj-dup-1', 'executing');
      addTask(store, {
        id: 'task-dup-done', title: 'Tugas selesai', projectId: 'proj-dup-1',
        assignedTo: 'kai', status: 'done', result: 'Hasil nyata tersimpan',
      });
      addTask(store, {
        id: 'task-dup-queue', title: 'Tugas antre', projectId: 'proj-dup-1',
        assignedTo: 'rin', status: 'queued', result: 'Hasil lama sebelum ditutup',
      });
      store.update((s) => {
        const t = s.tasks.find((x) => x.id === 'task-dup-done');
        t.history = [{ at: Date.now() - 1000, fromStatus: 'escalated', note: 'Revisi', result: 'riwayat lama', steps: [] }];
      });
      const tasksBefore = store.get().tasks.length;

      // Langkah 1: tanpa konfirmasi -> ditolak, tidak ada perubahan.
      const first = engine.closeProject('proj-dup-1', 'Duplikat', false);
      assert.equal(first.ok, false, 'tutup proyek tanpa konfirmasi harus ditolak');
      assert.equal(first.requiresConfirm, true, 'respons meminta konfirmasi (2 langkah)');
      assert.equal(store.get().projects.find((x) => x.id === 'proj-dup-1').status, 'executing', 'status belum berubah sebelum konfirmasi');

      // Langkah 2: dengan konfirmasi -> tertutup, riwayat tetap ada.
      const second = engine.closeProject('proj-dup-1', 'Duplikat / dibatalkan arahnya', true);
      assert.equal(second.ok, true, 'tutup proyek dengan konfirmasi diterima');
      const p = store.get().projects.find((x) => x.id === 'proj-dup-1');
      assert.equal(p.status, 'closed', 'proyek ditandai closed');
      assert.ok(p.closedAt > 0, 'closedAt tercatat');
      assert.match(String(p.closedReason || ''), /Duplikat/, 'alasan penutupan tersimpan');
      assert.equal(p.stuck, false, 'flag stuck dibersihkan');
      assert.equal(['executing', 'waiting_confirm'].includes(p.status), false, 'proyek tertutup tidak tampil executing/waiting_confirm lagi');

      const tasksAfter = store.get().tasks;
      assert.equal(tasksAfter.length, tasksBefore, 'tidak ada tugas yang dihapus');
      const done = tasksAfter.find((x) => x.id === 'task-dup-done');
      assert.ok(done, 'tugas selesai tetap ada');
      assert.equal(done.status, 'done', 'status tugas selesai tidak diubah');
      assert.match(String(done.result || ''), /Hasil nyata tersimpan/, 'hasil tugas selesai tidak dihapus');
      assert.equal(done.history.length, 1, 'riwayat tugas selesai tetap utuh');
      const queued = tasksAfter.find((x) => x.id === 'task-dup-queue');
      assert.ok(queued, 'tugas antre tidak dihapus, hanya dibatalkan');
      assert.equal(queued.status, 'cancelled', 'tugas antre dibatalkan agar proyek tidak tampil executing');
      assert.match(String(queued.result || ''), /Hasil lama sebelum ditutup/, 'hasil lama tidak dihapus');
      assert.ok(queued.history.length >= 1, 'pembatalan tercatat di riwayat');
      assert.match(String(queued.history[queued.history.length - 1].note || ''), /Proyek ditutup/, 'alasan penutupan ada di riwayat');

      // Tutup proyek tidak dikenal -> error jelas, bukan crash.
      const missing = engine.closeProject('proj-tidak-ada', 'x', true);
      assert.equal(missing.ok, false);
      assert.match(String(missing.error || ''), /tidak ditemukan/i);
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(d2) stop proyek menghentikan tugas aktif lalu menandai stuck manual (bukan menghapus)', async () => {
    const iso = createIsolatedStore('ao-stop-1-');
    try {
      const store = iso.store;
      const engine = makeEngine(store, null);
      addProject(store, 'proj-stop-1', 'executing');
      addTask(store, {
        id: 'task-stop-1', title: 'Sedang jalan', projectId: 'proj-stop-1',
        assignedTo: 'kai', status: 'in_progress', result: 'progres parsial',
      });
      const res = engine.stopProject('proj-stop-1', 'Dihentikan dari UI');
      assert.equal(res.ok, true);
      assert.equal(res.stopped, 1, 'satu tugas aktif dihentikan');
      const t = store.get().tasks.find((x) => x.id === 'task-stop-1');
      assert.equal(t.status, 'stopped_for_revision', 'tugas masuk stopped_for_revision (bisa di-execute ulang)');
      assert.match(String(t.result || ''), /progres parsial/, 'hasil parsial tidak dihapus');
      assert.ok(t.history.length >= 1, 'riwayat bertambah');
      const p = store.get().projects.find((x) => x.id === 'proj-stop-1');
      assert.equal(p.status, 'stuck', 'proyek ditandai stuck manual agar tombol Execute terlihat');
      assert.match(String(p.stuckReason || ''), /Dihentikan manual/, 'alasan tertulis');
      assert.equal(store.get().tasks.length, 1, 'tugas tidak dihapus');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  /* ------------------------------------------------------- batas global */
  await test('batas global kerja bersamaan: default 2, clamp 1-5, sisa antre dengan alasan jelas', async () => {
    const iso = createIsolatedStore('ao-exec-limit-');
    try {
      const store = iso.store;
      const engine = makeEngine(store, null);
      assert.equal(engine.maxConcurrentTasks(), 2, 'default maks 2 agen bekerja bersamaan');
      store.update((s) => { s.settings.maxConcurrentTasks = 1; });
      assert.equal(engine.maxConcurrentTasks(), 1);
      store.update((s) => { s.settings.maxConcurrentTasks = 5; });
      assert.equal(engine.maxConcurrentTasks(), 5);
      store.update((s) => { s.settings.maxConcurrentTasks = 99; });
      assert.equal(engine.maxConcurrentTasks(), 2, 'nilai di luar 1-5 kembali ke default 2');
      store.update((s) => { s.settings.maxConcurrentTasks = 2; });

      addTask(store, { id: 'task-lim-1', title: 'Slot 1', assignedTo: 'kai', status: 'in_progress' });
      addTask(store, { id: 'task-lim-2', title: 'Slot 2', assignedTo: 'rin', status: 'in_progress' });
      addTask(store, { id: 'task-lim-3', title: 'Antre', assignedTo: 'dev', status: 'queued' });

      // Simulasikan 2 slot terpakai (task lain sedang berjalan).
      engine._running.add('task-lim-1');
      engine._running.add('task-lim-2');
      let llmCalled = 0;
      engine.llm = { chat: async () => { llmCalled++; return '{}'; }, parseJson: () => null };
      await engine.processTask('task-lim-3');

      assert.equal(llmCalled, 0, 'tugas ketiga tidak boleh memanggil LLM saat slot penuh');
      const t3 = store.get().tasks.find((x) => x.id === 'task-lim-3');
      assert.equal(t3.status, 'queued', 'tetap antre (tidak hilang, tidak jalan diam-diam)');
      assert.match(String(t3.queueReason || ''), /Antre: batas 2 tugas berjalan bersamaan/i, 'alasan antre jelas terlihat: ' + t3.queueReason);

      // Execute manual saat slot penuh: tetap antre dengan keterangan, bukan gagal.
      const res = engine.executeTask('task-lim-3', { note: 'Execute saat penuh' });
      assert.equal(res.ok, true, 'execute tetap diterima');
      assert.equal(res.queued, true, 'status antre');
      assert.match(String(res.queueReason || res.note || ''), /Antre|slot/i, 'keterangan antre disertakan');
      engine._running.clear();
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  /* --------------------------------------------------- kebijakan render */
  await test('Execute tidak menyalakan render lokal: imageLocalEnabled tetap false', async () => {
    const iso = createIsolatedStore('ao-exec-img-');
    try {
      const store = iso.store;
      const engine = makeEngine(store, null);
      assert.equal(store.get().settings.imageLocalEnabled, false, 'default: render lokal mati');
      addProject(store, 'proj-img-1', 'executing');
      addTask(store, {
        id: 'task-img-1', title: 'Buat logo (render luar)', projectId: 'proj-img-1',
        department: 'design', assignedTo: 'pixel', status: 'escalated',
      });
      engine.processTask = () => Promise.resolve();
      engine.executeTask('task-img-1', { note: 'Execute tugas visual' });
      assert.equal(store.get().settings.imageLocalEnabled, false, 'execute tidak boleh menyalakan render lokal');
      const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'engine.js'), 'utf8');
      assert.equal(/imageLocalEnabled\s*=\s*true/.test(src), false, 'engine tidak pernah memaksa render lokal');
      // Jalur execute tidak boleh memuat alur pembayaran/subscribe.
      const execBlock = src.slice(src.indexOf('executeTask(taskId'), src.indexOf('/* ========================= Eksekusi tugas'));
      assert.ok(execBlock.length > 500, 'blok execute ditemukan');
      assert.equal(/subscribe|pembayaran|payment|billing/i.test(execBlock), false, 'execute tidak memuat alur pembayaran/subscribe');
      // Provider gambar tetap jalur luar gratis (cloudflare/pollinations), lokal bukan jalur utama.
      const imagegen = fs.readFileSync(path.join(__dirname, '..', 'lib', 'imagegen.js'), 'utf8');
      assert.ok(/pollinations/.test(imagegen) && /cloudflare/.test(imagegen), 'provider gambar luar gratis tetap ada');
      assert.equal(/stripe|paypal|midtrans|xendit|subscribe/i.test(imagegen), false, 'tidak ada payment gateway di generate gambar');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  /* ------------------------------------------------------ kontrak UI */
  await test('kontrak UI: tombol Execute/Stop/Tutup proyek + konfirmasi 2 langkah ada di app.js', async () => {
    const root = path.join(__dirname, '..');
    const app = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
    const css = fs.readFileSync(path.join(root, 'public', 'styles.css'), 'utf8');
    // Tombol Execute pada tugas BLOCKED/ESCALATED/WAITING_QUOTA + Stop untuk yang sedang jalan.
    assert.ok(/task-execute/.test(app), 'tombol .task-execute ada');
    assert.ok(/task-stop/.test(app), 'tombol .task-stop ada');
    const taskExecLine = app.split(/\r?\n/).find((l) => l.includes('task-execute')) || '';
    for (const st of ['blocked', 'escalated', 'waiting_quota']) {
      assert.ok(taskExecLine.includes(st), `tombol Execute harus muncul untuk status ${st}`);
    }
    const taskStopLine = app.split(/\r?\n/).find((l) => l.includes('task-stop')) || '';
    assert.ok(/in_progress|review|assigned|queued/.test(taskStopLine), 'tombol Stop muncul untuk tugas yang sedang berjalan/antre');
    // Tombol proyek Execute/Stop/Tutup + konfirmasi 2 langkah.
    assert.ok(/project-execute/.test(app), 'tombol .project-execute ada');
    assert.ok(/project-stop/.test(app), 'tombol .project-stop ada');
    assert.ok(/project-close/.test(app), 'tombol .project-close ada');
    assert.ok(/closeArmed/.test(app), 'status konfirmasi 2 langkah (closeArmed) dipakai');
    assert.ok(/Klik lagi untuk tutup proyek/.test(app), 'klik pertama mengubah teks tombol (2 langkah)');
    assert.ok(/\/close', \{ confirm: true/.test(app), 'klik kedua mengirim confirm: true');
    assert.ok(/\.project-close\.armed/.test(css), 'gaya tombol armed untuk tutup proyek ada');
    assert.ok(/\/api\/task\/\$\{[^}]+\}\/execute/.test(app) || /task\/' \+ [^+]+\+ '\/execute/.test(app) || /\/execute/.test(app), 'frontend memanggil rute execute');
  });

  console.log(`\n=== HASIL: ${pass}/${pass + fail} lulus ===`);
  if (fail) process.exitCode = 1;
}

main().catch((err) => {
  console.error('FAIL- execute/stuck test');
  console.error(err && err.stack || err);
  process.exit(1);
});
