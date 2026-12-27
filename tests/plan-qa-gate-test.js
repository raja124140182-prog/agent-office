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
const ProjectSpec = require('../lib/project-spec');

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

/**
 * Rencana lengkap: lolos gerbang QA rencana (checklist terputuskan, ada QA,
 * kriteria jelas, pemetaan requirementIds produksi / verificationIds QA eksplisit).
 * Requirement IDs diisi dari currentSpec aktif yang diuji (bukan auto-mapping).
 */
function completePlan(activeIds = []) {
  const first = [activeIds[0] || 'req-1'];
  const second = [activeIds[1] || activeIds[0] || 'req-1'];
  return JSON.stringify({
    summary: 'Website profil client dengan backend penyimpan pesan kontak.',
    questions: [],
    assumptions: ['Tanpa login pengguna di versi awal.'],
    divisions: [
      { dept: 'engineering', goal: 'Bangun backend + frontend', tasks: [
        {
          id: 'T1', title: 'Backend penyimpan pesan kontak untuk pengguna',
          description: 'Buat backend untuk website profil client. Simpan pesan kontak pengguna di database. Tanpa login pengguna.',
          dependsOn: [], doneCriteria: 'POST 200/201 + baris tersimpan terbaca lewat SELECT read-back.',
          requirementIds: first,
        },
        {
          id: 'T2', title: 'Website profil client + form kontak',
          description: 'Buat website profil client dengan form kontak untuk pengguna, tanpa login pengguna. Form memvalidasi pesan kontak sebelum disimpan.',
          dependsOn: ['T1'], doneCriteria: 'File berubah dan form terhubung endpoint.',
          requirementIds: second,
        },
      ] },
      { dept: 'qa', goal: 'Verifikasi bukti read-only', tasks: [
        {
          id: 'T3', title: 'Verifikasi bukti nyata read-only',
          description: 'Periksa isi diff, output tes, dan bukti tahap sebelumnya terhadap requirement aktif.',
          dependsOn: ['T1', 'T2'], doneCriteria: 'Semua bukti tahap sebelumnya terverifikasi PASS.',
          verificationIds: [...new Set([...first, ...second])],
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

/** Baca requirement aktif dari blok CURRENT_SPEC pada prompt Nova (sumber tunggal). */
function activeIdsFromPrompt(messages) {
  const text = (Array.isArray(messages) ? messages : []).map((m) => String(m?.content || '')).join('\n');
  const marker = text.lastIndexOf('CURRENT_SPEC');
  const start = marker >= 0 ? text.indexOf('{', marker) : -1;
  if (start < 0) return [];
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
          return (JSON.parse(text.slice(start, i + 1)).requirements || [])
            .filter((item) => item.status === 'active').map((item) => item.id);
        } catch { return []; }
      }
    }
  }
  return [];
}

function draftProject(brief, title = 'Proyek Uji Coverage') {
  const spec = ProjectSpec.buildCurrentSpec(brief, [], 1);
  return {
    id: 'proj-cov-1', title, prompt: brief, originalBrief: brief, revisions: [],
    currentSpecVersion: 1, currentSpec: spec, status: 'waiting_confirm',
    plan: null, taskIds: [], feedback: [],
  };
}

/** Jalankan pipeline nyata: normalize → sharedSpec → qaReviewPlan → auditFinalSpecification. */
function reviewDraft(iso, project, rawPlan) {
  const engine = makeEngine(iso.store, async () => JSON.stringify(rawPlan));
  const spec = engine.buildFinalSpecification(project);
  const plan = engine.normalizeProjectPlan(rawPlan, project);
  plan.specVersion = spec.version;
  plan.specHash = spec.hash;
  // Sablon checklist: uji ini memfokuskan coverage/struktur, bukan keputusan checklist.
  if (rawPlan?.checklist && Array.isArray(rawPlan.checklist.items) && !rawPlan.checklist.items.length) {
    plan.checklist.items = [];
  } else {
    for (const item of plan.checklist.items) item.status = 'included';
  }
  plan.sharedSpec = rawPlan?.sharedSpec && Array.isArray(rawPlan.sharedSpec.sections) && !rawPlan.sharedSpec.sections.length
    ? { sections: [], undecided: [] }
    : engine.buildSharedSpec(project, plan, rawPlan);
  for (const section of (plan.sharedSpec.sections || [])) {
    if (section.status === 'undecided') { section.status = 'defined'; section.content = section.content || 'Keputusan sudah ditinjau dalam fixture ini.'; }
  }
  plan.sharedSpec.undecided = [];
  const qa = engine.qaReviewPlan(project, plan);
  plan.qaReview = qa;
  return { engine, spec, plan, qa, audit: engine.auditFinalSpecification(project, plan) };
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
      const engine = makeEngine(store, async (messages) => completePlan(activeIdsFromPrompt(messages)));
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
          return planCalls === 1 ? vaguePlan() : completePlan(activeIdsFromPrompt(messages));
        }
        if (/Quality Assurance reviewer|QA gate/i.test(sys)) return JSON.stringify({ approved: true, note: 'ok' });
        if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
        return JSON.stringify({ department: 'engineering' });
      });
      const res = await engine.createTask({
        title: 'Website profil client',
        description: 'buatkan website profil client untuk pengguna dengan backend penyimpan pesan kontak tanpa login pengguna',
        mode: 'project',
      });
      const first = await waitPlan(store, res.id, (x) => !!x.planQa);
      assert.equal(first.planQa.approved, false, 'rencana pertama ditolak');
      assert.equal(store.get().tasks.length, 0);

      // Revisi lewat feedback di PROYEK YANG SAMA (bukan proyek baru).
      const afterFeedback = await engine.confirmProject(res.id, { confirm: false, feedback: 'Tambahkan validasi pesan kontak sebelum disimpan.' });
      assert.equal(afterFeedback.id, res.id, 'proyek sama');
      assert.equal(store.get().projects.length, 1, 'tidak ada proyek duplikat');
      assert.equal(planCalls, 2, 'Nova menyusun ulang sekali');
      assert.match(prompts[1], /CURRENT_SPEC/, 'prompt Nova memakai satu blok CURRENT_SPEC');
      assert.match(prompts[1], /validasi pesan kontak sebelum disimpan/, 'feedback user masuk sebagai requirement aktif di CURRENT_SPEC');
      assert.doesNotMatch(prompts[1], /SPESIFIKASI BERSAMA|rencana lama|riwayat chat/i, 'prompt Nova tidak membawa konteks proyek lain/legacy');
      assert.equal(afterFeedback.planQa.approved, true, 'rencana revisi lolos QA: ' + JSON.stringify(afterFeedback.planQa.shortfalls));
      assert.equal(afterFeedback.planQa.shortfalls.length, 0, 'tanpa kekurangan');
      assert.match(String(afterFeedback.planText || ''), /Gerbang QA rencana \(Aegis\): LOLOS/);
      assert.equal(store.get().tasks.length, 0, 'tugas divisi tetap belum dibuat sebelum konfirmasi user');

      const confirmed = await engine.confirmProject(res.id, { confirm: true });
      assert.equal(confirmed.status, 'executing');
      const tasks = store.get().tasks.filter((t) => t.projectId === res.id);
      assert.equal(tasks.length, 3, 'tugas divisi dibuat (2 engineering + 1 qa)');
      assert.ok(tasks.every((task) => task.specVersion === confirmed.currentSpecVersion), 'setiap task dibekali specVersion terkini');
      assert.ok(tasks.filter((task) => task.department !== 'qa').every((task) => Array.isArray(task.requirementIds) && task.requirementIds.length), 'tiap tugas produksi membawa requirementIds eksplisit');
      assert.ok(tasks.filter((task) => task.department === 'qa').every((task) => Array.isArray(task.verificationIds) && task.verificationIds.length && !task.requirementIds.length), 'tugas QA memakai verificationIds, bukan requirementIds');
      assert.equal(store.get().projects.length, 1, 'tetap satu proyek');
      for (const t of tasks) {
        assert.match(String(t.description || ''), /Checklist disetujui/, 'deskripsi memuat checklist disetujui');
        assert.match(String(t.description || ''), /Spesifikasi bersama/i, 'deskripsi memuat spesifikasi bersama');
      }
      // Spesifikasi bersama tersimpan di proyek dan jadi acuan tunggal.
      assert.ok(confirmed.sharedSpec && Array.isArray(confirmed.sharedSpec.sections), 'sharedSpec tersimpan');
      assert.match(String(confirmed.sharedSpecText || ''), /SPESIFIKASI BERSAMA/);
      const block = engine.projectSpecBlock(tasks[0]);
      assert.match(block, /CURRENT_SPEC/, 'prompt divisi mendapat blok CURRENT_SPEC');
      assert.doesNotMatch(block, /SPESIFIKASI BERSAMA/, 'tidak ada blok spesifikasi kedua yang bertumpuk');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(d) spesifikasi bersama: semua bagian wajib + kriteria DONE bersyarat arsitektur + biaya terbukti', async () => {
    const iso = createIsolatedStore('ao-planqa-spec-');
    try {
      const store = iso.store;
      const engine = makeEngine(store, async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        if (/rencana proyek/i.test(sys)) return completePlan(activeIdsFromPrompt(messages));
        return JSON.stringify({ department: 'engineering' });
      });
      const res = await engine.createTask({
        title: 'Website profil client',
        description: 'buatkan website profil client untuk pengguna dengan backend penyimpan pesan kontak tanpa login pengguna',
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

      // Kriteria DONE bersyarat arsitektur mengikuti storage yang dinyatakan, tanpa protocol default.
      assert.equal(spec.architecture.backend, true, 'arsitektur backend terdeteksi');
      assert.equal(spec.architecture.storesData, true, 'arsitektur simpan data terdeteksi');
      const backendDone = spec.doneCriteria.find((d) => d.stage === 'backend');
      assert.equal(backendDone.applies, true);
      assert.match(backendDone.criteria, /mekanisme yang dinyatakan/i);
      assert.match(backendDone.criteria, /read-back/i);
      assert.doesNotMatch(backendDone.criteria, /SQLite|POST|SELECT/i, 'kriteria tidak memilih teknologi/protocol default');
      const setupDone = spec.doneCriteria.find((d) => d.stage === 'setup');
      assert.match(setupDone.criteria, /requirement aktif/i);
      const frontendDone = spec.doneCriteria.find((d) => d.stage === 'frontend');
      assert.match(frontendDone.criteria, /perilaku antarmuka\/klien/i);
      const visualDone = spec.doneCriteria.find((d) => d.stage === 'visual');
      assert.match(visualDone.criteria, /artefak atau bukti render/i);
      const qaDone = spec.doneCriteria.find((d) => d.stage === 'qa');
      assert.match(qaDone.criteria, /Read-only/i);
      assert.match(qaDone.criteria, /isi diff/i);

      // Proyek tanpa penyimpanan data: backend tidak menuntut database/SELECT.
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
       assert.match(spec.cost.policy, /Hanya layanan gratis yang sudah diverifikasi/i);
      for (const e of spec.cost.entries) {
        assert.ok(e.source, 'ada sumber');
         assert.equal(e.checkedAt, null, 'tanggal build tidak dianggap sebagai pemeriksaan sumber harga');
        assert.ok(e.limits, 'ada batas');
        assert.ok(e.fallback, 'ada fallback');
      }
      assert.ok(spec.cost.entries.some((e) => e.verified === false && /hosting/i.test(e.service)), 'layanan belum terbukti ditandai verified:false');
       assert.ok(spec.cost.entries.every((e) => e.verified === false && e.free === null), 'layanan tanpa pemeriksaan aktual tetap belum terverifikasi');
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
          // Tugas ini sudah diverifikasi sebelumnya; tandai konfirmasi versi+hash agar
          // execute manual diuji sebagai jalur "keputusan pengguna" (bukan bypass confirm).
          confirmedAt: Date.now(), confirmedSpecVersion: 1, confirmedSpecHash: null,
          planText: '', plan: null, taskIds: [task.id], report: '', createdAt: Date.now(), updatedAt: Date.now(),
        });
        const x = s.tasks.find((z) => z.id === task.id);
        x.projectId = 'proj-decision-1';
        x.specVersion = 1;
        const proj = s.projects.find((p) => p.id === 'proj-decision-1');
        const spec = engine.buildFinalSpecification(proj);
        proj.confirmedSpecHash = spec.hash;
        x.confirmedSpecHash = spec.hash;
        // Tugas proyek wajib memetakan requirement aktif; tugas ini lahir sebagai tugas
        // lepas lalu dikaitkan ke proyek, jadi petakan seluruh requirement proyek secara eksplisit.
        x.requirementIds = spec.active.map((r) => r.id);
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

  await test('(h) coverage positif: parafrase sinonim/stemming, 2 tugas bersama, negasi dihormati', async () => {
    const iso = createIsolatedStore('ao-cov-pos-');
    try {
      const cases = [
        {
          name: 'parafrase sinonim + stemming + negasi berskop',
          brief: 'Buat situs profil pengguna tanpa login.',
          divisions: [
            { dept: 'engineering', goal: 'Tampilkan profil', tasks: [
              { id: 'T1', title: 'Halaman web profile untuk user/client',
                description: 'Tampilkan profil pengguna pada halaman situs. Tidak memakai autentikasi.',
                dependsOn: [], doneCriteria: 'Halaman dapat dibuka dan menampilkan profil tanpa autentikasi.' },
            ] },
            { dept: 'qa', goal: 'Verifikasi read-only', tasks: [
              { id: 'T2', title: 'Periksa profil', description: 'Periksa bukti profil dan ketiadaan autentikasi.',
                dependsOn: ['T1'], doneCriteria: 'Bukti terverifikasi.' },
            ] },
          ],
        },
        {
          name: 'requirement panjang dicakup dua tugas produksi bersama',
          brief: 'Sediakan website katalog produk dengan pencarian, filter kategori, dan formulir kontak untuk pengguna, tanpa database.',
          divisions: [
            { dept: 'engineering', goal: 'Katalog & pencarian', tasks: [
              { id: 'T1', title: 'Situs katalog produk dengan pencarian dan filter kategori',
                description: 'Bangun halaman web yang menampilkan daftar produk, pencarian, dan filter kategori.',
                dependsOn: [], doneCriteria: 'Daftar produk, pencarian, dan filter kategori berfungsi.' },
              { id: 'T2', title: 'Formulir kontak pengguna tanpa penyimpanan basis data',
                description: 'Sediakan form kontak bagi pengguna; tidak memakai database atau penyimpanan basisdata.',
                dependsOn: ['T1'], doneCriteria: 'Form kontak dapat diisi tanpa database.' },
            ] },
            { dept: 'qa', goal: 'Verifikasi read-only', tasks: [
              { id: 'T3', title: 'Periksa katalog & kontak', description: 'Periksa bukti katalog, pencarian, filter, form, dan ketiadaan database.',
                dependsOn: ['T1', 'T2'], doneCriteria: 'Bukti terverifikasi.' },
            ] },
          ],
        },
        {
          name: 'requirement negasi dihormati',
          brief: 'Bangun aplikasi pencatat tugas di berkas lokal tanpa database dan tanpa login.',
          divisions: [
            { dept: 'engineering', goal: 'Pencatat lokal', tasks: [
              { id: 'T1', title: 'Pencatat tugas pada file lokal',
                description: 'Simpan daftar tugas ke berkas teks di perangkat lokal. Tanpa database, tanpa login.',
                dependsOn: [], doneCriteria: 'Berkas lokal terbaca kembali tanpa database/login.' },
            ] },
            { dept: 'qa', goal: 'Verifikasi read-only', tasks: [
              { id: 'T2', title: 'Periksa pencatat lokal', description: 'Periksa bukti file lokal dan ketiadaan database/login.',
                dependsOn: ['T1'], doneCriteria: 'Bukti terverifikasi.' },
            ] },
          ],
        },
      ];
      for (const c of cases) {
        const project = draftProject(c.brief);
        const id = project.currentSpec.requirements.filter((r) => r.status === 'active')[0].id;
        for (const div of c.divisions) {
          for (const task of div.tasks) {
            if (div.dept === 'qa') task.verificationIds = [id];
            else task.requirementIds = [id];
            task.specVersion = 1;
          }
        }
        const { qa, audit } = reviewDraft(iso, project, {
          summary: `Rencana kerja realistis untuk: ${c.brief}`,
          checklist: fullChecklist(['pembayaran', 'admin', 'hosting']),
          divisions: c.divisions,
          order: [], risks: [], askConfirmation: true, agreement: 'Setuju?',
        });
        assert.equal(audit.missing.length, 0, `${c.name}: audit tanpa requirement belum tercakup: ${JSON.stringify(audit.missing)}`);
        assert.equal(qa.approved, true, `${c.name}: QA lolos — ${JSON.stringify(qa.shortfalls)}`);
        assert.equal(qa.uncoveredRequirements.length, 0, `${c.name}: tanpa uncoveredRequirements`);
        assert.ok(audit.results[0].productionTaskIds.length >= 1 && audit.results[0].matched >= audit.results[0].required,
          `${c.name}: bukti cakupan terstruktur hadir`);
      }
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(i) coverage negatif: ID-saja, QA-saja, larangan dilanggar, summary/sharedSpec/checklist-saja, criteria tak tercakup', async () => {
    const iso = createIsolatedStore('ao-cov-neg-');
    try {
      const brief = 'Bangun website profil pengguna dengan formulir kontak tanpa database.';
      const project = draftProject(brief);
      const id = project.currentSpec.requirements.filter((r) => r.status === 'active')[0].id;
      const base = () => ({
        summary: 'Website profil pengguna dengan formulir kontak tanpa database. Spesifikasi bersama memuat seluruh kebutuhan ini.',
        checklist: fullChecklist(['pembayaran', 'admin', 'hosting']),
        order: [], risks: [], askConfirmation: true, agreement: 'Setuju?',
      });
      const qa = (task) => ({ id: 'TQ', title: 'Verifikasi read-only', description: 'Periksa bukti tahap produksi.',
        dependsOn: ['T1'], doneCriteria: 'Bukti terverifikasi.', verificationIds: [id], specVersion: 1 });
      const production = (overrides) => ({ id: 'T1', title: 'Bagian produksi', description: 'Kerjakan bagian sesuai rencana.',
        dependsOn: [], doneCriteria: 'Hasil terselesaikan.', requirementIds: [id], specVersion: 1, ...overrides });

      // ID-saja generik: requirementIds benar, isi tugas tidak terkait.
      const idOnly = reviewDraft(iso, project, { ...base(), divisions: [
        { dept: 'engineering', goal: 'Umum', tasks: [production({ title: 'Selesaikan pekerjaan umum', description: 'Siapkan dokumen internal dan jadwal rapat.' })] },
        { dept: 'qa', goal: 'QA', tasks: [qa()] },
      ] });
      assert.equal(idOnly.audit.missing.length, 1, 'ID-saja ditolak');
      assert.ok(idOnly.audit.missing[0].matched < idOnly.audit.missing[0].required, 'bukti matched/required Menunculkan kegagalan');
      assert.equal(idOnly.qa.approved, false, 'QA menolak ID-saja');
      assert.ok(idOnly.qa.uncoveredRequirements.length, 'uncoveredRequirements terisi');

      // QA-saja yang memetakan requirement: bukan bukti produksi.
      const qaOnly = reviewDraft(iso, project, { ...base(), divisions: [
        { dept: 'engineering', goal: 'Umum', tasks: [production({ requirementIds: [] })] },
        { dept: 'qa', goal: 'QA', tasks: [{ ...qa(), requirementIds: [id] }] },
      ] });
      assert.equal(qaOnly.audit.missing.length, 1, 'QA-saja tidak menutup coverage');
      assert.equal(qaOnly.qa.approved, false, 'QA menolak pemetaan requirementIds di tugas QA');

      // Larangan dilanggar: tugas memakai database padahal requirement tanpa database.
      const forbidden = reviewDraft(iso, project, { ...base(), divisions: [
        { dept: 'engineering', goal: 'Data', tasks: [production({
          title: 'Website profil pengguna dengan form kontak',
          description: 'Buat website profil pengguna, form kontak, dan simpan data di database.',
        })] },
        { dept: 'qa', goal: 'QA', tasks: [qa()] },
      ] });
      assert.equal(forbidden.audit.missing[0].polarityConflict, true, 'konflik polaritas/larangan terdeteksi');
      assert.equal(forbidden.qa.approved, false, 'QA menolak tugas yang memakai hal dilarang');

      // Summary/sharedSpec/checklist-saja: isi tugas produksi generik.
      const metaOnly = reviewDraft(iso, project, { ...base(), divisions: [
        { dept: 'engineering', goal: 'Umum', tasks: [production({ title: 'Implementasi umum', description: 'Ikuti spesifikasi bersama pada proyek ini.' })] },
        { dept: 'qa', goal: 'QA', tasks: [qa()] },
      ] });
      assert.ok(metaOnly.plan.sharedSpec.sections.length, 'sharedSpec memang berisi');
      assert.equal(metaOnly.audit.missing.length, 1, 'summary/sharedSpec/checklist tidak dihitung sebagai cakupan');
      assert.equal(metaOnly.qa.approved, false);

      // Acceptance criteria requirement tidak tercakup tugas mana pun.
      const critBrief = 'Uji idempotency 10x pada endpoint pembayaran.';
      const critProject = draftProject(critBrief);
      const critId = critProject.currentSpec.requirements.filter((r) => r.status === 'active')[0].id;
      const critBase = { ...base(), checklist: fullChecklist(['pembayaran', 'admin', 'hosting']) };
      const critPlan = (description) => ({
        ...critBase,
        divisions: [
          { dept: 'engineering', goal: 'Uji', tasks: [{
            id: 'T1', title: 'Uji endpoint pembayaran', description,
            dependsOn: [], doneCriteria: 'Pengujian selesai.', requirementIds: [critId], specVersion: 1,
          }] },
          { dept: 'qa', goal: 'QA', tasks: [{ ...qa(), verificationIds: [critId] }] },
        ],
      });
      const critUnmet = reviewDraft(iso, critProject, critPlan('Jalankan beberapa percobaan pada endpoint pembayaran.'));
      assert.equal(critUnmet.audit.results[0].unmetCriteria.length > 0, true, 'criteria tak tercakup terdeteksi');
      assert.equal(critUnmet.qa.approved, false, 'criteria tak tercakup memblokir QA');
      const critMet = reviewDraft(iso, critProject, critPlan('Uji idempotency 10x pada endpoint pembayaran dengan 10x percobaan.'));
      assert.equal(critMet.qa.approved, true, 'criteria tercakup → lolos: ' + JSON.stringify(critMet.qa.shortfalls));
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('(j) struktur yang memblokir QA: divisi, QA, checklist/sharedSpec, planId, dependensi, siklus, owner/capability', async () => {
    const iso = createIsolatedStore('ao-cov-struct-');
    try {
      const brief = 'Buat halaman profil pengguna tanpa login.';
      const project = draftProject(brief);
      const id = project.currentSpec.requirements.filter((r) => r.status === 'active')[0].id;
      const prod = (overrides = {}) => ({
        id: 'T1', title: 'Halaman web profil pengguna',
        description: 'Tampilkan profil pengguna pada halaman situs tanpa login.',
        dependsOn: [], doneCriteria: 'Halaman menampilkan profil tanpa login.',
        requirementIds: [id], specVersion: 1, ...overrides,
      });
      const goodQa = () => ({
        id: 'TQ', title: 'Verifikasi read-only', description: 'Periksa bukti profil.',
        dependsOn: ['T1'], doneCriteria: 'Bukti terverifikasi.', verificationIds: [id], specVersion: 1,
      });
      const plan = (divisions, extra = {}) => ({
        summary: 'Rencana kerja untuk halaman profil pengguna tanpa login.',
        checklist: fullChecklist(['pembayaran', 'admin', 'hosting']),
        divisions, order: [], risks: [], askConfirmation: true, agreement: 'Setuju?', ...extra,
      });
      const cases = [
        ['divisi tidak dikenal', plan([
          { dept: 'marketing', goal: 'x', tasks: [prod()] },
          { dept: 'qa', goal: 'x', tasks: [goodQa()] },
        ]), 'plan-warning~Divisi tidak dikenal'],
        ['tanpa divisi QA', plan([{ dept: 'engineering', goal: 'x', tasks: [prod()] }]), 'qa-division'],
        ['checklist kosong', plan([
          { dept: 'engineering', goal: 'x', tasks: [prod()] },
          { dept: 'qa', goal: 'x', tasks: [goodQa()] },
        ], { checklist: { type: 'general', items: [] } }), 'checklist'],
        ['sharedSpec kosong', plan([
          { dept: 'engineering', goal: 'x', tasks: [prod()] },
          { dept: 'qa', goal: 'x', tasks: [goodQa()] },
        ], { sharedSpec: { sections: [], undecided: [] } }), 'shared-spec'],
        ['planId kosong', plan([
          { dept: 'engineering', goal: 'x', tasks: [prod({ id: '' })] },
          { dept: 'qa', goal: 'x', tasks: [goodQa()] },
        ]), 'plan-id|plan-warning'],
        ['planId duplikat', plan([
          { dept: 'engineering', goal: 'x', tasks: [prod(), prod({ id: 'T1', title: 'Tugas kedua' })] },
          { dept: 'qa', goal: 'x', tasks: [goodQa()] },
        ]), 'plan-id|plan-warning'],
        ['dependensi bukan planId resmi', plan([
          { dept: 'engineering', goal: 'x', tasks: [prod({ dependsOn: ['Halaman web profil pengguna'] })] },
          { dept: 'qa', goal: 'x', tasks: [goodQa()] },
        ]), 'dependency-ref|plan-warning'],
        ['self-dependency', plan([
          { dept: 'engineering', goal: 'x', tasks: [prod({ id: 'T1', dependsOn: ['T1'] })] },
          { dept: 'qa', goal: 'x', tasks: [goodQa()] },
        ]), 'dependency-self|plan-warning'],
        ['siklus dependensi', plan([
          { dept: 'engineering', goal: 'x', tasks: [prod({ id: 'T1', dependsOn: ['T2'] }), prod({ id: 'T2', title: 'Tugas dua', dependsOn: ['T1'] })] },
          { dept: 'qa', goal: 'x', tasks: [{ ...goodQa(), dependsOn: [] }] },
        ]), 'dependency-cycle|plan-warning'],
        ['peringatan rencana belum ditangani', plan([
          { dept: 'engineering', goal: 'x', tasks: [prod()] },
          { dept: 'qa', goal: 'x', tasks: [goodQa()] },
        ], { warnings: ['Keputusan platform belum ditangani'] }), 'plan-warning'],
        ['tugas tanpa deskripsi/doneCriteria', plan([
          { dept: 'engineering', goal: 'x', tasks: [prod({ description: '', doneCriteria: '' })] },
          { dept: 'qa', goal: 'x', tasks: [goodQa()] },
        ]), 'task-description|deliverable'],
        ['bagian produksi tanpa pemilik/capability', plan([
          { dept: 'engineering', goal: 'x', tasks: [prod({
            title: 'Integrasi audio/musik pada halaman profil',
            description: 'Tampilkan profil pengguna tanpa login dan tambahkan audio/musik latar.',
          })] },
          { dept: 'qa', goal: 'x', tasks: [goodQa()] },
        ]), 'owner-capability'],
      ];
      for (const [name, raw, keys] of cases) {
        const { qa } = reviewDraft(iso, project, raw);
        const allowed = keys.split('|');
        assert.equal(qa.approved, false, `${name}: QA harus menolak`);
        assert.ok(qa.shortfalls.some((s) => allowed.some((entry) => {
          const [key, pattern] = entry.split('~');
          return s.key === key && (!pattern || new RegExp(pattern).test(s.reason));
        })), `${name}: shortfall ${allowed.join('/')} hadir, aktual=${JSON.stringify(qa.shortfalls)}`);
      }
      const ok = reviewDraft(iso, project, plan([
        { dept: 'engineering', goal: 'x', tasks: [prod()] },
        { dept: 'qa', goal: 'x', tasks: [goodQa()] },
      ]));
      assert.equal(ok.qa.approved, true, 'kontrol struktur bersih lolos QA: ' + JSON.stringify(ok.qa.shortfalls));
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
