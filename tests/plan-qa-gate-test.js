'use strict';

/**
 * Tes gerbang QA rencana (isolated store + model mock, TIDAK menyentuh papan nyata):
 *  (a) rencana Nova kabur DITOLAK QA (Aegis) dengan kekurangan PERSIS per item checklist;
 *      tugas divisi BELUM dibuat; proyek TETAP satu (tidak ada proyek duplikat).
 *  (b) rencana kabur tidak bisa dikonfirmasi tanpa persetujuan asumsi (acceptAssumptions).
 *  (c) revisi Nova di proyek yang SAMA lolos QA → tugas divisi dibuat, spesifikasi bersama
 *      (acuan tunggal) tersuntik ke deskripsi tugas + prompt divisi.
 *  (d) spesifikasi bersama memuat semua bagian wajib + kriteria DONE bersyarat arsitektur
 *      + batasan biaya hanya layanan gratis terbukti (sumber/tanggal/batas/fallback).
 *  (e) setelah batas revisi QA / batas percobaan kuota → keputusan pengguna
 *      (bukan loop retry otomatis, bukan STUCK).
 *  (f) papan nyata TETAP kosong (0 proyek / 0 tugas) — tes ini tidak membuat proyek nyata.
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

const ALL_CHECKLIST_KEYS = [
  'tujuan', 'hasil', 'fitur', 'data', 'backend', 'aset', 'platform', 'keamanan',
  'pengujian', 'publikasi', 'batasan',
  'form', 'pembayaran', 'admin', 'hosting',
  'engine', 'aset-game', 'save', 'platform-rilis',
  'distribusi', 'offline', 'format', 'sumber', 'output-riset',
];

function fullChecklist(excluded = []) {
  return ALL_CHECKLIST_KEYS.map((key) => ({
    key,
    status: excluded.includes(key) ? 'excluded' : 'included',
    note: '',
    assumption: '',
    question: '',
  }));
}

/** Rencana kabur: ringkasan terlalu umum, tugas tanpa requirement mapping/kriteria selesai. */
function vaguePlan() {
  return JSON.stringify({
    summary: 'Bikin web',
    questions: [],
    assumptions: [],
    divisions: [
      { dept: 'engineering', goal: 'Kerjakan', tasks: [
        { id: 'T1', title: 'Buat website', description: 'Bikin halaman', dependsOn: [], doneCriteria: '' },
      ] },
    ],
    order: [], risks: [], askConfirmation: true, agreement: 'ok',
  });
}

/** Rencana lengkap: lolos gerbang QA rencana (checklist terputuskan, ada QA, kriteria jelas). */
function completePlan() {
  return JSON.stringify({
    summary: 'Website profil client dengan backend SQLite untuk menyimpan pesan kontak.',
    questions: [],
    assumptions: ['Tanpa login pengguna di versi awal.'],
    divisions: [
      { dept: 'engineering', goal: 'Bangun backend + frontend', tasks: [
        {
          id: 'T1', title: 'Backend SQLite + endpoint kontak',
          description: 'Buat server Node.js, tabel pesan di contacts.db, endpoint POST /api/contact.',
          dependsOn: [], doneCriteria: 'POST 200/201 + baris tersimpan terbaca lewat SELECT read-back.',
        },
        {
          id: 'T2', title: 'Frontend halaman profil + form kontak',
          description: 'Buat index.html dengan form kontak yang terhubung ke endpoint /api/contact.',
          dependsOn: ['T1'], doneCriteria: 'File berubah dan form terhubung endpoint.',
        },
      ] },
      { dept: 'qa', goal: 'Verifikasi bukti read-only', tasks: [
        {
          id: 'T3', title: 'Verifikasi bukti nyata read-only',
          description: 'Periksa isi diff, output tes, bukti POST/SELECT tahap sebelumnya.',
          dependsOn: ['T1', 'T2'], doneCriteria: 'Semua bukti tahap sebelumnya terverifikasi PASS.',
        },
      ] },
    ],
    checklist: fullChecklist(['pembayaran', 'admin', 'hosting']),
    order: ['Backend', 'Frontend', 'QA'],
    risks: ['Kuota layanan gratis habis'],
    askConfirmation: true,
    agreement: 'Rencana siap dikonfirmasi.',
  });
}

function makeEngine(store, handler) {
  const llm = new LLMClient(store);
  llm.chat = handler;
  const engine = new AgentEngine({ store, llm, tools: new Toolbox(store) });
  engine.broadcast = () => {};
  return engine;
}

async function waitPlan(store, projectId, want) {
  for (let i = 0; i < 200; i++) {
    const p = store.get().projects.find((x) => x.id === projectId);
    if (p && p.plan && p.planQa && want(p)) return p;
    await new Promise((r) => setImmediate(r));
  }
  return store.get().projects.find((x) => x.id === projectId);
}

async function main() {
  console.log('=== TES GERBANG QA RENCANA (ISOLATED) ===');
  const realStateBaseline = fs.existsSync(REAL_STATE) ? fs.readFileSync(REAL_STATE) : null;

  await test('(a) rencana kabur ditolak QA dengan kekurangan persis per item checklist, tanpa tugas divisi', async () => {
    const iso = createIsolatedStore('ao-planqa-vague-');
    try {
      const store = iso.store;
      let planCalls = 0;
      const engine = makeEngine(store, async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        if (/rencana proyek/i.test(sys)) { planCalls++; return vaguePlan(); }
        return JSON.stringify({ department: 'engineering' });
      });
      const res = await engine.createTask({
        title: 'Website profil client',
        description: 'buatkan website profil client dengan backend sqlite untuk menerima pesan kontak',
        mode: 'project',
      });
      const p = await waitPlan(store, res.id, (x) => !!x.planQa);
      assert.equal(planCalls, 1, 'Nova hanya dipanggil sekali (tanpa retry berantai)');
      assert.equal(p.status, 'waiting_confirm');
      assert.ok(p.planQa && p.planQa.reviewer === 'aegis', 'diperiksa Aegis (QA)');
      assert.equal(p.planQa.approved, false, 'rencana kabur harus DITOLAK');
      const shortfalls = p.planQa.shortfalls || [];
      assert.ok(shortfalls.length >= 3, 'kekurangan dilaporkan per item, aktual=' + shortfalls.length);
      const reasons = shortfalls.map((s) => `${s.key}|${s.label}|${s.reason}`).join('\n');
      assert.match(reasons, /Tujuan kabur/i, 'menyebut tujuan kabur');
      assert.match(reasons, /kriteria selesai/i, 'menyebut tugas tanpa kriteria selesai');
      assert.match(reasons, /requirement ID aktif/i, 'menyebut tugas yang belum dipetakan ke requirement');
      assert.match(reasons, /BELUM DIPUTUSKAN/i, 'menyebut item checklist yang belum diputuskan');
      assert.ok(shortfalls.some((s) => s.key === 'keamanan'), 'kekurangan memuat key item checklist (keamanan)');
      assert.ok(shortfalls.every((s) => s.label && s.reason), 'tiap kekurangan punya label + alasan');

      // Tugas divisi BELUM dibuat, proyek tetap satu (bukan proyek duplikat).
      assert.equal(store.get().tasks.length, 0, 'belum ada tugas divisi');
      assert.equal(store.get().projects.length, 1, 'tidak ada proyek duplikat');
      assert.equal(store.get().projects[0].id, res.id, 'proyek yang sama');

      // Pesan ke Nova menyebut kekurangan persis (dikembalikan ke Nova, bukan ke user biasa).
      const msg = store.get().messages.filter((m) => /BELUM LOLOS QA/.test(String(m.text || ''))).pop();
      assert.ok(msg, 'pesan penolakan rencana terkirim');
      assert.match(String(msg.text), /dikembalikan ke Nova/i);
      assert.match(String(msg.text), /Kekurangan persis/i);
      assert.match(String(msg.text), /keamanan/i);

      // Plan text menampilkan status gerbang QA rencana.
      assert.match(String(p.planText || ''), /Gerbang QA rencana \(Aegis\): DITOLAK/);
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(a2) divisi invalid, tanpa QA, dependensi T99, dan self-dependency ditolak', async () => {
    const iso = createIsolatedStore('ao-planqa-structure-');
    try {
      const store = iso.store;
      const engine = makeEngine(store, async (messages) => /rencana proyek/i.test(String(messages?.[0]?.content || ''))
        ? completePlan()
        : JSON.stringify({ department: 'engineering' }));
      const res = await engine.createTask({ title: 'Website profil client', description: 'buatkan website profil client untuk pengguna dengan backend sqlite penyimpan pesan kontak', mode: 'project' });
      const project = await waitPlan(store, res.id, (item) => !!item.planQa);
      const base = JSON.parse(completePlan());
      const cases = [
        ['dept invalid', (raw) => { raw.divisions[0].dept = 'unknown'; }],
        ['without QA', (raw) => { raw.divisions = raw.divisions.filter((division) => division.dept !== 'qa'); }],
        ['T99 dependency', (raw) => { raw.divisions[0].tasks[0].dependsOn = ['T99']; }],
        ['self dependency', (raw) => { raw.divisions[0].tasks[0].dependsOn = ['T1']; }],
      ];
      for (const [label, mutate] of cases) {
        const raw = JSON.parse(JSON.stringify(base));
        mutate(raw);
        const normalized = engine.normalizeProjectPlan(raw, project);
        normalized.specVersion = project.plan.specVersion;
        normalized.specHash = project.plan.specHash;
        normalized.sharedSpec = engine.buildSharedSpec(project, normalized, raw);
        const qa = engine.qaReviewPlan(project, normalized);
        assert.equal(qa.approved, false, `${label} harus ditolak`);
      }
      assert.equal(store.get().tasks.length, 0, 'validasi struktur tidak membuat tugas');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(b3) feedback ambigu mendapat 409 dan confirm bersamaan/retry idempotent', async () => {
    const iso = createIsolatedStore('ao-planqa-confirm-race-');
    try {
      const store = iso.store;
      const engine = makeEngine(store, async (messages) => /rencana proyek/i.test(String(messages?.[0]?.content || ''))
        ? completePlan()
        : JSON.stringify({ department: 'engineering' }));
      const res = await engine.createTask({ title: 'Website profil client', description: 'buatkan website profil client untuk pengguna dengan backend sqlite penyimpan pesan kontak', mode: 'project' });
      await waitPlan(store, res.id, (item) => !!item.planQa);
      await assert.rejects(
        () => engine.confirmProject(res.id, { confirm: true, feedback: 'ganti alur form' }),
        (error) => error.statusCode === 409,
      );
      const [first, second] = await Promise.all([
        engine.confirmProject(res.id, { confirm: true }),
        engine.confirmProject(res.id, { confirm: true }),
      ]);
      assert.equal(first.confirmedSpecHash, second.confirmedSpecHash);
      assert.equal(store.get().tasks.filter((task) => task.projectId === res.id).length, 3, 'retry/concurrent confirm tidak menggandakan tugas');
      assert.equal(new Set(store.get().tasks.filter((task) => task.projectId === res.id).map((task) => `${task.projectId}:${task.planVersion}:${task.planTaskId}`)).size, 3, 'kunci planTask unik');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(c2) batas maksimal 2 agen membatasi anggota proyek, bukan hanya konkurensi', async () => {
    const iso = createIsolatedStore('ao-planqa-team-limit-');
    try {
      const engine = makeEngine(iso.store, async () => JSON.stringify({ department: 'engineering' }));
      const project = { title: 'Fixture', prompt: 'Fixture', originalBrief: 'Maksimal 2 agen untuk proyek ini.' };
      const plan = JSON.parse(completePlan());
      plan.divisions.push(
        { dept: 'research', goal: 'research', tasks: [{ id: 'T4', title: 'Research sources', description: 'Cari dan rangkum sumber resmi', doneCriteria: 'Sumber dan ringkasan tercatat' }] },
        { dept: 'design', goal: 'design', tasks: [{ id: 'T5', title: 'Visual layout', description: 'Buat layout visual dan wireframe', doneCriteria: 'Wireframe selesai' }] },
      );
      const team = engine.buildProjectTeam(project, plan, {});
      assert.equal(team.maxAgents, 2);
      assert.ok(team.members.length <= 2, `anggota aktual ${team.members.length} tidak melebihi batas 2`);
      assert.equal(team.held, true, 'bagian yang melewati batas tetap ditahan, tidak didelegasikan diam-diam');
      assert.ok(team.ownerless.some((part) => /maksimal tim 2 agen/i.test(part.reason)));
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(b) rencana yang ditolak QA tidak bisa dikonfirmasi tanpa persetujuan asumsi', async () => {
    const iso = createIsolatedStore('ao-planqa-confirm-');
    try {
      const store = iso.store;
      const engine = makeEngine(store, async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        if (/rencana proyek/i.test(sys)) return vaguePlan();
        return JSON.stringify({ department: 'engineering' });
      });
      const res = await engine.createTask({
        title: 'Website profil client', description: 'buatkan website profil client', mode: 'project',
      });
      await waitPlan(store, res.id, (x) => !!x.planQa);
      await assert.rejects(
        () => engine.confirmProject(res.id, { confirm: true }),
        /belum diputuskan|QA rencana|Aegis|requirement aktif yang belum tercakup/,
        'konfirmasi tanpa persetujuan asumsi harus ditolak'
      );
      assert.equal(store.get().tasks.length, 0, 'tidak ada tugas divisi saat rencana ditolak QA');

      // Rencana yang DITOLAK QA (bukan sekadar checklist undecided) juga ditolak saat
      // checklist sudah diputuskan: paksa item checklist selesai lalu coba konfirmasi lagi.
      store.update((s) => {
        const p = s.projects.find((x) => x.id === res.id);
        for (const i of (p.plan.checklist.items || [])) i.status = 'included';
      });
      await assert.rejects(
        () => engine.confirmProject(res.id, { confirm: true }),
        /QA rencana|Aegis|requirement aktif|Persetujuan asumsi/,
        'rencana yang ditolak QA tidak boleh melahirkan tugas divisi'
      );
      assert.equal(store.get().tasks.length, 0, 'tetap tanpa tugas divisi');

      // Persetujuan asumsi tidak mengesahkan requirement aktif yang tidak dicakup.
      await assert.rejects(
        () => engine.confirmProject(res.id, { confirm: true, acceptAssumptions: true }),
        /requirement aktif yang belum tercakup|QA rencana|requirement aktif/i,
        'asumsi tidak dapat menggantikan requirement aktif yang belum tercakup'
      );
      assert.equal(store.get().tasks.length, 0, 'requirement tidak tercakup tetap menahan delegasi');
      assert.equal(store.get().projects.length, 1, 'tetap satu proyek');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(b2) konfirmasi stale terhadap currentSpec ditolak sebelum delegasi', async () => {
    const iso = createIsolatedStore('ao-planqa-stale-');
    try {
      const store = iso.store;
      const engine = makeEngine(store, async () => completePlan());
      const res = await engine.createTask({ title: 'Fixture stale', description: 'Create a local utility and write a report.', mode: 'project' });
      const planned = await waitPlan(store, res.id, (project) => !!project.planQa);
      store.update((state) => {
        const project = state.projects.find((item) => item.id === res.id);
        project.currentSpecVersion += 1;
        project.currentSpec = require('../lib/project-spec').buildCurrentSpec(project.originalBrief, project.revisions, project.currentSpecVersion);
      });
      await assert.rejects(
        () => engine.confirmProject(res.id, { confirm: true, specVersion: planned.plan.specVersion, specHash: planned.plan.specHash }),
        /rencana stale terhadap currentSpec/,
        'rencana dari versi lama tidak boleh dikonfirmasi'
      );
      assert.equal(store.get().tasks.filter((task) => task.projectId === res.id).length, 0, 'tidak ada delegasi dari rencana stale');
      const staleTask = await engine.createTask({
        title: 'Stale fixture task', description: 'must not execute', department: 'engineering', projectId: res.id,
        specVersion: planned.plan.specVersion, requirementIds: planned.plan.requirementIds, _bypassProjectIntake: true, _skipAutoRun: true,
      });
      await engine.processTask(staleTask.id);
      assert.equal(store.get().tasks.find((task) => task.id === staleTask.id).status, 'stale', 'delegasi/task lama ditahan di processTask');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(c) revisi Nova di proyek yang sama lolos QA → tugas divisi dibuat + spesifikasi bersama tersuntik', async () => {
    const iso = createIsolatedStore('ao-planqa-revise-');
    try {
      const store = iso.store;
      let planCalls = 0;
      const prompts = [];
      const engine = makeEngine(store, async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        if (/rencana proyek/i.test(sys)) {
          planCalls++;
          prompts.push(String(messages?.[1]?.content || ''));
          return planCalls === 1 ? vaguePlan() : completePlan();
        }
        if (/Quality Assurance reviewer|QA gate/i.test(sys)) return JSON.stringify({ approved: true, note: 'ok' });
        if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
        return JSON.stringify({ department: 'engineering' });
      });
      const res = await engine.createTask({
        title: 'Website profil client',
        description: 'buatkan website profil client untuk pengguna dengan backend sqlite penyimpan pesan kontak',
        mode: 'project',
      });
      const first = await waitPlan(store, res.id, (x) => !!x.planQa);
      assert.equal(first.planQa.approved, false, 'rencana pertama ditolak');
      assert.equal(store.get().tasks.length, 0);

      // Revisi lewat feedback di PROYEK YANG SAMA (bukan proyek baru).
      const afterFeedback = await engine.confirmProject(res.id, { confirm: false, feedback: 'Backend SQLite menyimpan pesan kontak dengan POST dan SELECT read-back.' });
      assert.equal(afterFeedback.id, res.id, 'proyek sama');
      assert.equal(store.get().projects.length, 1, 'tidak ada proyek duplikat');
      assert.equal(planCalls, 2, 'Nova menyusun ulang sekali');
      assert.match(prompts[1], /MASUKAN\/KONFIRMASI USER SEBELUMNYA/, 'feedback user diteruskan ke Nova');
      assert.equal(afterFeedback.planQa.approved, true, 'rencana revisi lolos QA: ' + JSON.stringify(afterFeedback.planQa.shortfalls));
      assert.equal(afterFeedback.planQa.shortfalls.length, 0, 'tanpa kekurangan');
      assert.match(String(afterFeedback.planText || ''), /Gerbang QA rencana \(Aegis\): LOLOS/);
      assert.equal(store.get().tasks.length, 0, 'tugas divisi tetap belum dibuat sebelum konfirmasi user');

      const confirmed = await engine.confirmProject(res.id, { confirm: true });
      assert.equal(confirmed.status, 'executing');
      const tasks = store.get().tasks.filter((t) => t.projectId === res.id);
      assert.equal(tasks.length, 3, 'tugas divisi dibuat (2 engineering + 1 qa)');
      assert.ok(tasks.every((task) => task.specVersion === confirmed.currentSpecVersion), 'setiap task dibekali specVersion terkini');
      assert.ok(tasks.filter((task) => task.department !== 'qa').every((task) => Array.isArray(task.requirementIds) && task.requirementIds.length), 'tugas produksi membawa requirementIds');
      assert.ok(tasks.filter((task) => task.department === 'qa').every((task) => task.requirementIds.length === 0 && task.verificationIds.length > 0), 'QA read-only memakai verificationIds, bukan requirementIds produksi');
      assert.equal(store.get().projects.length, 1, 'tetap satu proyek');
      for (const t of tasks) {
        assert.match(String(t.description || ''), /Checklist disetujui/, 'deskripsi memuat checklist disetujui');
        assert.match(String(t.description || ''), /Spesifikasi bersama/i, 'deskripsi memuat spesifikasi bersama');
      }
      // Spesifikasi bersama tersimpan di proyek dan jadi acuan tunggal.
      assert.ok(confirmed.sharedSpec && Array.isArray(confirmed.sharedSpec.sections), 'sharedSpec tersimpan');
      assert.match(String(confirmed.sharedSpecText || ''), /SPESIFIKASI BERSAMA/);
      const block = engine.projectSpecBlock(tasks[0]);
      assert.match(block, /SPESIFIKASI BERSAMA PROYEK/, 'prompt divisi mendapat blok spesifikasi bersama');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(d) spesifikasi bersama: semua bagian wajib + kriteria DONE bersyarat arsitektur + biaya terbukti', async () => {
    const iso = createIsolatedStore('ao-planqa-spec-');
    try {
      const store = iso.store;
      const engine = makeEngine(store, async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        if (/rencana proyek/i.test(sys)) return completePlan();
        return JSON.stringify({ department: 'engineering' });
      });
      const res = await engine.createTask({
        title: 'Website profil client',
        description: 'buatkan website profil client untuk pengguna dengan backend sqlite penyimpan pesan kontak',
        mode: 'project',
      });
      const p = await waitPlan(store, res.id, (x) => !!x.planQa);
      assert.equal(p.planQa.approved, true, 'rencana lengkap lolos QA');
      const spec = p.sharedSpec;
      assert.ok(spec, 'sharedSpec ada');
      const keys = spec.sections.map((s) => s.key);
      for (const [key, label] of AgentEngine.SHARED_SPEC_SECTIONS) {
        assert.ok(keys.includes(key), `bagian wajib ada: ${label}`);
        assert.ok(spec.sections.find((s) => s.key === key).content, `bagian ${label} berisi`);
      }
      assert.equal(spec.undecided.length, 0, 'tidak ada bagian yang belum diputuskan');

      // Kriteria DONE bersyarat arsitektur: backend penyimpan data → POST + SQLite + SELECT.
      assert.equal(spec.architecture.backend, true, 'arsitektur backend terdeteksi');
      assert.equal(spec.architecture.storesData, true, 'arsitektur simpan data terdeteksi');
      const backendDone = spec.doneCriteria.find((d) => d.stage === 'backend');
      assert.equal(backendDone.applies, true);
      assert.match(backendDone.criteria, /POST/);
      assert.match(backendDone.criteria, /sqlite/i);
      assert.match(backendDone.criteria, /SELECT/);
      const setupDone = spec.doneCriteria.find((d) => d.stage === 'setup');
      assert.match(setupDone.criteria, /run_command/i);
      assert.match(setupDone.criteria, /Tidak menuntut POST\/SELECT/i);
      const frontendDone = spec.doneCriteria.find((d) => d.stage === 'frontend');
      assert.match(frontendDone.criteria, /form terhubung endpoint/i);
      const visualDone = spec.doneCriteria.find((d) => d.stage === 'visual');
      assert.match(visualDone.criteria, /Screenshot lokal tidak wajib/i);
      const qaDone = spec.doneCriteria.find((d) => d.stage === 'qa');
      assert.match(qaDone.criteria, /Read-only/i);
      assert.match(qaDone.criteria, /isi diff/i);

      // Proyek tanpa penyimpanan data: backend tidak menuntut SQLite/SELECT.
      const noDataSpec = engine.buildSharedSpec(
        { title: 'Landing page statis', prompt: 'landing page statis untuk profil, tanpa database' },
        { summary: 'Landing page statis tanpa database', divisions: [{ dept: 'engineering', tasks: [{ title: 'Buat landing', description: 'HTML statis', doneCriteria: 'file berubah' }] }], checklist: { type: 'web', items: [{ key: 'data', status: 'excluded' }, { key: 'backend', status: 'excluded' }] } },
        {}
      );
      const noDataBackend = noDataSpec.doneCriteria.find((d) => d.stage === 'backend');
      assert.equal(noDataSpec.architecture.storesData, false, 'tanpa data → storesData false');
      assert.equal(noDataBackend.applies, false, 'tahap backend TIDAK BERLAKU bila tanpa backend');

      // Batasan biaya: hanya layanan gratis yang sudah terbukti (sumber + tanggal + batas + fallback).
      assert.ok(spec.cost && Array.isArray(spec.cost.entries) && spec.cost.entries.length >= 2);
      assert.match(spec.cost.policy, /Hanya layanan gratis yang sudah terbukti/i);
      for (const e of spec.cost.entries) {
        assert.ok(e.source, 'ada sumber');
        assert.match(String(e.checkedAt), /^\d{4}-\d{2}-\d{2}$/, 'ada tanggal cek');
        assert.ok(e.limits, 'ada batas');
        assert.ok(e.fallback, 'ada fallback');
      }
      assert.ok(spec.cost.entries.some((e) => e.verified === false && /hosting/i.test(e.service)), 'layanan belum terbukti ditandai verified:false');
      assert.ok(spec.cost.entries.some((e) => e.verified === true && /Cloudflare|Pollinations/i.test(e.service)), 'layanan gambar gratis terbukti tercatat');
      assert.match(String(p.sharedSpecText || ''), /Kriteria DONE per tahap \(bersyarat arsitektur\)/);
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(e) setelah batas revisi QA / batas percobaan kuota → keputusan pengguna (bukan loop, bukan STUCK)', async () => {
    const iso = createIsolatedStore('ao-planqa-decision-');
    try {
      const store = iso.store;
      store.update((s) => { s.settings.qaMaxRevisions = 2; });
      let qaCalls = 0;
      const engine = makeEngine(store, async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        if (/QA gate|Quality Assurance reviewer/i.test(sys)) { qaCalls++; return JSON.stringify({ approved: false, note: 'Belum lengkap.' }); }
        if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
        return JSON.stringify({ final: 'Hasil awal.' });
      });
      const task = await engine.createTask({
        title: 'Tugas keputusan', description: 'uji batas revisi', department: 'engineering',
        _bypassProjectIntake: true, _skipAutoRun: true,
      });
      for (let i = 0; i < 3; i++) {
        store.update((s) => {
          const t = s.tasks.find((x) => x.id === task.id);
          if (t.status === 'queued') { t.status = 'queued'; }
        });
        await engine.processTask(task.id);
      }
      const t = store.get().tasks.find((x) => x.id === task.id);
      assert.equal(t.status, 'escalated', 'setelah batas revisi → escalated');
      assert.equal(t.needsUserDecision, true, 'ditandai butuh keputusan pengguna');
      assert.match(String(t.decisionReason || ''), /keputusan pengguna/i);
      assert.match(String(t.result || ''), /KEPUTUSAN PENGGUNA DIPERLUKAN/);
      assert.match(String(t.result || ''), /bukan loop, bukan STUCK/i);
      assert.equal(t.revisions, 3, 'revisi berhenti di batas (tidak loop tanpa akhir)');
      assert.ok(qaCalls <= 3, 'QA tidak dipanggil berulang tanpa batas, aktual=' + qaCalls);

      // Proyek dengan tugas yang menunggu keputusan pengguna TIDAK ditandai STUCK.
      store.update((s) => {
        s.projects.push({
          id: 'proj-decision-1', title: 'Proyek keputusan', prompt: 'uji', status: 'executing',
          planText: '', plan: null, taskIds: [task.id], report: '', createdAt: Date.now(), updatedAt: Date.now(),
        });
        const x = s.tasks.find((z) => z.id === task.id);
        x.projectId = 'proj-decision-1';
      });
      engine.markStuckProjects();
      const proj = store.get().projects.find((p) => p.id === 'proj-decision-1');
      assert.notEqual(proj.status, 'stuck', 'proyek tidak boleh STUCK saat menunggu keputusan pengguna');
      assert.equal(proj.needsUserDecision, true, 'proyek mencatat menunggu keputusan pengguna');

      // Keputusan pengguna (execute manual) membersihkan penanda tunggu keputusan.
      engine.processTask = async () => {};
      const rerun = engine.executeTask(task.id, { note: 'Jalankan ulang manual' });
      assert.equal(rerun.ok, true, 'execute manual diterima');
      const after = store.get().tasks.find((x) => x.id === task.id);
      assert.equal(after.needsUserDecision, false, 'penanda keputusan dibersihkan setelah keputusan diambil');
      assert.equal(after.status, 'queued', 'tugas kembali antre di tempat yang sama');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(g) revisi Supabase mengalahkan SQLite, mempertahankan scope lain, generic QA gagal dan confirm diblokir', async () => {
    const iso = createIsolatedStore('ao-revision-spec-audit-');
    try {
      const store = iso.store;
      let planCalls = 0;
      const engine = makeEngine(store, async (messages) => {
        if (/rencana proyek/i.test(String(messages?.[0]?.content || ''))) {
          planCalls++;
          if (planCalls === 1) return vaguePlan();
          return JSON.stringify({
            summary: 'Web Cafe diperbarui dengan rencana sederhana.', questions: [], assumptions: [],
            divisions: [
              { dept: 'engineering', goal: 'Kerjakan web', tasks: [{ id: 'T1', title: 'Buat website Cafe', description: 'Bangun halaman web sederhana.', dependsOn: [], doneCriteria: 'Website dapat dibuka.' }] },
              { dept: 'qa', goal: 'Periksa', tasks: [{ id: 'T2', title: 'Periksa hasil', description: 'Periksa hasil akhir.', dependsOn: ['T1'], doneCriteria: 'Hasil diperiksa.' }] },
            ], order: [], risks: [], askConfirmation: true, agreement: 'Setuju?',
          });
        }
        return JSON.stringify({ department: 'engineering' });
      });
      const res = await engine.createTask({
        title: 'Kana Cafe', mode: 'project',
        description: 'Web responsif mobile-first. Node.js + SQLite untuk kontak dan POST /api/contact. Hanya Engineering bershell, QA read-only, maksimal 2 agen. Bukti DONE: POST status+body dan SELECT read-back.',
      });
      await waitPlan(store, res.id, (x) => !!x.planQa);
      await engine.confirmProject(res.id, { confirm: false, feedback: 'GANTI database SQLite menjadi Supabase. Verifikasi schema/RLS/storage sebelum coding. Supabase Auth dan bucket payment-proofs. Pertahankan form kontak + POST /api/contact. Mobile-first web. Bukti DONE: POST body, SELECT read-back, tes idempotency 10x.' });
      const revised = store.get().projects.find((x) => x.id === res.id);
      const activeText = revised.plan.finalSpecification.active.map((x) => x.text).join(' ').toLowerCase();
      assert.match(activeText, /supabase/, 'database revisi aktif');
      assert.equal(revised.plan.finalSpecification.active.some((x) => /Node\.js \+ SQLite untuk kontak/i.test(x.text)), false, 'requirement SQLite lama tersupersede');
      assert.match(activeText, /post \/api\/contact/, 'kebutuhan awal non-konflik bertahan');
      assert.match(activeText, /engineering bershell/, 'batas agen bertahan');
      assert.match(activeText, /idempotency 10x/, 'bukti DONE revisi masuk');
      const genericPlan = {
        summary: 'Web Cafe diperbarui dengan rencana sederhana.',
        divisions: [
          { dept: 'engineering', tasks: [{ id: 'T1', title: 'Buat website Cafe', description: 'Bangun halaman web sederhana.', doneCriteria: 'Website dapat dibuka.' }] },
          { dept: 'qa', tasks: [{ id: 'T2', title: 'Periksa hasil', description: 'Periksa hasil akhir.', doneCriteria: 'Hasil diperiksa.' }] },
        ],
      };
      const audit = engine.auditFinalSpecification(revised, genericPlan);
      assert.ok(audit.missing.length > 0, 'QA audit rencana generik menemukan revisi yang hilang: ' + JSON.stringify(audit));
      assert.ok(revised.planDiff && revised.planDiff.changed, 'diff rencana disimpan');
      assert.equal(store.get().tasks.length, 0, 'belum ada tugas divisi');
      store.update((s) => {
        const row = s.projects.find((x) => x.id === res.id);
        row.plan.divisions = genericPlan.divisions;
        for (const item of row.plan.checklist.items) item.status = 'included';
      });
      const beforeConfirm = store.get().projects.find((x) => x.id === res.id);
      assert.ok(engine.auditFinalSpecification(beforeConfirm, beforeConfirm.plan).missing.length > 0, 'stored generic plan still fails revision audit: feedback=' + JSON.stringify(beforeConfirm.feedback) + ', summary=' + beforeConfirm.plan.summary + ', divs=' + JSON.stringify(beforeConfirm.plan.divisions));
      await assert.rejects(() => engine.confirmProject(res.id, { confirm: true, acceptAssumptions: true }), /requirement aktif yang belum tercakup/i);
      assert.equal(store.get().tasks.length, 0, 'confirm tetap terblokir walau acceptAssumptions');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(f) tes isolated tidak mengubah papan nyata, apa pun status proyek pengguna', async () => {
    if (!fs.existsSync(REAL_STATE)) {
      console.log('        (SKIP) data/state.json belum ada');
      return;
    }
    assert.ok(realStateBaseline, 'baseline papan nyata diambil sebelum tes isolated');
    assert.ok(realStateBaseline.equals(fs.readFileSync(REAL_STATE)), 'byte papan nyata sama sebelum dan sesudah tes isolated');
  });

  console.log(`\n=== HASIL: ${pass}/${pass + fail} lulus ===`);
  if (fail) process.exitCode = 1;
}

main().catch((err) => {
  console.error('FAIL- gerbang QA rencana');
  console.error(err && err.stack || err);
  process.exit(1);
});
