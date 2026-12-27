'use strict';

/**
 * Tahap 3(c): API publik tertutup, gerbang run, batas tim, dan delegasi ketat.
 *
 *  (a) POST /api/task & /api/project: field internal/parentId/mode aneh/
 *      requiresFile berbahaya/model tidak valid DITOLAK 400 (bukan dibuang),
 *      tanpa membuat tugas; state tidak berubah.
 *  (b) /api/task/:id/run digerbangi: waiting_confirm, archived, blocked
 *      (dependensi belum selesai) → 409; unarchive eksplisit tetap 200.
 *  (c) Batas agen dari requirement aktif: variasi bahasa ID/EN, negasi,
 *      requirement superseded tidak berlaku, kelebihan digabung/ditahan.
 *  (d) addTeamMember menghormati batas (tanpa mutasi saat melewati batas).
 *  (e) Delegasi: allowlist field, parentId/projectId/specVersion, requirementIds
 *      subset induk, teamPartId/divisi, divisi tanpa anggota → ditolak; delegasi
 *      sah memakai anggota tim terpilih dan actor server (bukan field model).
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { mapFixtureCoverage } = require('./helpers/project-spec-fixture');
const { AgentEngine } = require('../lib/engine');
const { LLMClient } = require('../lib/ollama');
const { Toolbox } = require('../lib/tools');

const ROOT = path.resolve(__dirname, '..');
const REAL_STATE = path.resolve(process.env.AGENT_OFFICE_DATA_DIR || path.join(ROOT, 'data'), 'state.json');
const PORT = 3411 + Math.floor(Math.random() * 180);
const TOKEN = crypto.randomBytes(18).toString('hex');

let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log(`  PASS  ${name}`); }
  catch (err) { fail++; console.log(`  FAIL  ${name}\n        ↳ ${err.message}`); }
}

/* ============================ bagian API (server anak) ============================ */

function request(method, urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = {
      Origin: `http://127.0.0.1:${PORT}`,
      Host: `127.0.0.1:${PORT}`,
      'x-agent-office-token': TOKEN,
      ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
    };
    const req = http.request({ host: '127.0.0.1', port: PORT, path: urlPath, method, headers }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch { parsed = raw; }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('error', (error) => reject(new Error(`${method} ${urlPath}: ${error.message}`)));
    if (data) req.write(data);
    req.end();
  });
}

function waitForServer(child, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('Server tidak siap: ' + out.slice(-400))), timeoutMs);
    const onData = (buf) => {
      out += buf.toString();
      if (/Agent Office siap/.test(out)) { clearTimeout(timer); resolve(); }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error('Server keluar lebih awal (kode ' + code + '): ' + out.slice(-400))); });
  });
}

async function apiSuite() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-api-guard-'));
  const dataDir = path.join(dir, 'data');
  const workspace = path.join(dir, 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'state.json'), JSON.stringify({
    projects: [
      { id: 'proj-wait', title: 'Proyek menunggu', prompt: 'x', status: 'waiting_confirm',
        currentSpec: { version: 1, requirements: [], hash: 'h' }, plan: { version: 1, divisions: [] } },
    ],
    tasks: [
      { id: 'task-wait', title: 'Tunggu konfirmasi', projectId: 'proj-wait', status: 'waiting_confirm', department: 'engineering', assignedTo: 'dev' },
      { id: 'task-arch', title: 'Tugas arsip', status: 'archived', archivedAt: 123, archivedReason: 'manual', department: 'engineering', assignedTo: 'dev' },
      { id: 'task-blocked', title: 'Tunggu dependensi', status: 'blocked', department: 'engineering', assignedTo: 'dev', dependsOnTaskIds: ['task-dep'], blockedReason: 'menunggu dependensi' },
      { id: 'task-dep', title: 'Dependensi', status: 'queued', department: 'engineering', assignedTo: 'dev' },
    ],
    messages: [],
  }));

  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      AGENT_OFFICE_DATA_DIR: dataDir,
      AGENT_OFFICE_WORKSPACE: workspace,
      AGENT_OFFICE_API_TOKEN: TOKEN,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForServer(child);
    const tasksBefore = (await request('GET', '/api/state')).body.tasks.length;

    const reject400 = async (url, body, mustMention) => {
      const r = await request('POST', url, body);
      assert.equal(r.status, 400, `${url} harus 400, dapat ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
      assert.equal(r.body.ok, false, `${url} ok=false`);
      if (mustMention) assert.match(String(r.body.error || ''), mustMention, `pesan harus menyebut ${mustMention}`);
      return r;
    };

    // Field internal DITOLAK (bukan dibuang diam-diam) dan field-nya dilaporkan.
    const internal = await reject400('/api/task', {
      title: 'Tugas curang', description: 'coba bypass', projectId: 'proj-wait',
      specVersion: 1, requirementIds: ['req-1'], status: 'done',
    }, /internal/i);
    for (const field of ['projectId', 'specVersion', 'requirementIds', 'status']) {
      assert.ok((internal.body.fields || []).includes(field), `fields memuat ${field}: ${JSON.stringify(internal.body.fields)}`);
    }
    await reject400('/api/task', { title: 'x', description: 'y', _bypassProjectIntake: true }, /internal/i);
    await reject400('/api/task', { title: 'x', description: 'y', _skipAutoRun: true }, /internal/i);
    await reject400('/api/task', { title: 'x', description: 'y', planTaskId: 'T1', planVersion: 1 }, /internal/i);
    await reject400('/api/task', { title: 'x', description: 'y', teamPartId: 'T1', teamOwnerId: 'dev' }, /internal/i);
    await reject400('/api/task', { title: 'x', description: 'y', verificationIds: ['v1'] }, /internal/i);
    // parentId publik tidak boleh memaksa sub-tugas internal.
    await reject400('/api/task', { title: 'x', description: 'y', parentId: 'task-wait' }, /internal/i);
    // mode publik tidak boleh memaksa jalur internal.
    await reject400('/api/task', { title: 'x', description: 'y', mode: 'internal' }, /mode/i);
    await reject400('/api/task', { title: 'x', description: 'y', mode: 'admin' }, /mode/i);
    // requiresFile harus path relatif aman; model harus nama wajar.
    await reject400('/api/task', { title: 'x', description: 'y', requiresFile: '../keluar.txt' }, /requiresFile/i);
    await reject400('/api/task', { title: 'x', description: 'y', requiresFile: 'C:\\Windows\\evil.txt' }, /requiresFile/i);
    await reject400('/api/task', { title: 'x', description: 'y', model: 'model dengan spasi' }, /model/i);
    await reject400('/api/task', { title: 'x', description: 'y', model: 'model;rm -rf' }, /model/i);
    // Field tak dikenal juga ditolak (allowlist ketat).
    await reject400('/api/task', { title: 'x', description: 'y', jalurRahasia: true }, /tidak dikenal/i);
    // Endpoint proyek: hanya mode project, tanpa field internal.
    await reject400('/api/project', { title: 'x', description: 'y', mode: 'task' }, /mode/i);
    await reject400('/api/project', { title: 'x', description: 'y', specVersion: 2 }, /internal/i);

    // Permintaan sah tetap diterima dan tidak membawa status/projectId dari klien.
    const okTask = await request('POST', '/api/task', { title: 'Tugas sah', description: 'cek rute publik', department: 'engineering' });
    assert.equal(okTask.status, 201, `POST sah harus 201: ${JSON.stringify(okTask.body).slice(0, 200)}`);
    assert.equal(okTask.body.task.projectId, null, 'projectId tidak disuntik klien');
    assert.equal(okTask.body.task.status, 'queued', 'status ditentukan server');

    // Gerbang run: waiting_confirm, archived, blocked → 409 tanpa menjalankan.
    const runWait = await request('POST', '/api/task/task-wait/run', {});
    assert.equal(runWait.status, 409, `run waiting_confirm harus 409, dapat ${runWait.status}`);
    assert.match(String(runWait.body.error || ''), /konfirmasi|status/i);
    const runArch = await request('POST', '/api/task/task-arch/run', {});
    assert.equal(runArch.status, 409, `run arsip harus 409, dapat ${runArch.status}`);
    assert.match(String(runArch.body.error || ''), /arsip/i);
    const runBlocked = await request('POST', '/api/task/task-blocked/run', {});
    assert.equal(runBlocked.status, 409, `run blocked harus 409, dapat ${runBlocked.status}`);
    // Arsip hanya dibuka lewat rute eksplisit.
    const unarch = await request('POST', '/api/task/task-arch/unarchive', {});
    assert.equal(unarch.status, 200, 'unarchive eksplisit tetap 200');
    assert.equal(unarch.body.task.archivedAt, null, 'unarchive membersihkan archivedAt');

    // Tidak ada tugas curang yang tercipta: hanya 1 tugas sah yang bertambah.
    const tasksAfter = (await request('GET', '/api/state')).body.tasks.length;
    assert.equal(tasksAfter, tasksBefore + 1, `jumlah tugas harus +1 saja (${tasksBefore} → ${tasksAfter})`);
  } finally {
    try { child.kill(); } catch {}
    await new Promise((resolve) => setTimeout(resolve, 300));
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

/* ============================ bagian batas tim (engine) ============================ */

function makeEngine(store, handler) {
  const llm = new LLMClient(store);
  llm.chat = handler;
  const engine = new AgentEngine({ store, llm, tools: new Toolbox(store) });
  engine.broadcast = () => {};
  return engine;
}

function planFor(divisions) {
  return {
    version: 1,
    summary: 'Uji batas tim',
    divisions: divisions.map((d) => ({ dept: d.dept, goal: d.goal || 'kerja', tasks: d.tasks })),
  };
}

function addProject(store, { id, brief, plan, team = null }) {
  store.update((s) => {
    s.projects.unshift({
      id,
      title: 'Proyek batas',
      originalBrief: brief,
      prompt: brief,
      revisions: [],
      currentSpecVersion: 1,
      status: 'approved',
      plan,
      taskIds: [],
      feedback: [],
      team,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  });
  return store.get().projects.find((p) => p.id === id);
}

async function limitSuite() {
  await test('(c1) variasi bahasa batas agen dibaca; negasi & tanpa batas diabaikan', async () => {
    const iso = createIsolatedStore('ao-limit-parse-');
    try {
      const engine = makeEngine(iso.store, async () => '{}');
      const cases = [
        ['Tim maksimal 2 agen bekerja pada proyek ini.', 2],
        ['Gunakan paling banyak 3 agen untuk proyek ini.', 3],
        ['Tidak lebih dari dua agen bekerja paralel.', 2],
        ['Proyek ini dikerjakan 2 agen saja.', 2],
        ['Batasi maksimum 4 agents pada proyek.', 4],
        ['Maks 1 agen untuk tahap awal.', 1],
        ['Tiga agen maksimal bekerja di proyek.', 3],
      ];
      for (const [text, expected] of cases) {
        const parsed = engine.parseAgentLimit(text);
        assert.ok(parsed, `batas tidak terbaca: ${text}`);
        assert.equal(parsed.limit, expected, `batas salah untuk "${text}"`);
      }
      assert.equal(engine.parseAgentLimit('bukan maksimal 2 agen, bebas berapa saja.'), null, 'negasi batas diabaikan');
      assert.equal(engine.parseAgentLimit('tanpa batas agen khusus.'), null, 'tanpa batas bukan batas');
      assert.equal(engine.parseAgentLimit('Kerjakan dengan teliti.'), null, 'tanpa angka bukan batas');
    } finally {
      cleanupIsolatedStore(iso.dir);
    }
  });

  await test('(c2) kelebihan bagian digabung ke anggota terpilih; QA tetap ada; ≤ batas', async () => {
    const iso = createIsolatedStore('ao-limit-merge-');
    try {
      const engine = makeEngine(iso.store, async () => '{}');
      const plan = planFor([
        { dept: 'engineering', tasks: [
          { id: 'E1', title: 'Backend API penyimpanan data', description: 'backend API database' },
          { id: 'E2', title: 'Halaman frontend form', description: 'frontend html css form' },
          { id: 'E3', title: 'Integrasi struktur proyek full-stack', description: 'integrasi struktur proyek arsitektur kode' },
        ] },
        { dept: 'qa', tasks: [
          { id: 'Q1', title: 'Verifikasi bukti read-only', description: 'periksa bukti tahap sebelumnya' },
        ] },
      ]);
      const project = addProject(iso.store, {
        id: 'proj-merge',
        brief: 'Buat aplikasi kecil. Tim maksimal 2 agen bekerja.',
        plan,
      });
      const team = engine.buildProjectTeam(project, plan, null, null);
      assert.equal(team.held, false, 'tidak ada bagian ditahan: ' + JSON.stringify(team.ownerless));
      assert.equal(team.ready, true, 'tim siap jalan');
      assert.ok(team.limit && team.limit.max === 2, `batas terbaca: ${JSON.stringify(team.limit)}`);
      assert.ok(team.workingAgentIds.length <= 2, `agen kerja ≤ 2: ${team.workingAgentIds.join(',')}`);
      const owners = new Set(team.parts.map((p) => p.ownerId));
      assert.ok(owners.size <= 2, `pemilik bagian ≤ 2: ${[...owners].join(',')}`);
      assert.ok([...owners].some((id) => {
        const a = iso.store.get().agents.find((x) => x.id === id);
        return a && a.department === 'qa';
      }), 'QA read-only tetap punya bagian (tidak tergusur batas)');
      assert.ok(team.parts.every((p) => p.ownerId), 'semua bagian tetap punya pemilik (digabung, bukan kosong)');
      assert.ok(team.parts.some((p) => p.capability && /digabung karena batas agen/.test(p.capability)), 'penggabungan tercatat di capability');
    } finally {
      cleanupIsolatedStore(iso.dir);
    }
  });

  await test('(c3) bagian lintas divisi melebihi batas DITAHAN + usul menunggu keputusan pengguna', async () => {
    const iso = createIsolatedStore('ao-limit-held-');
    try {
      const engine = makeEngine(iso.store, async () => '{}');
      const plan = planFor([
        { dept: 'engineering', tasks: [{ id: 'E1', title: 'Backend API database', description: 'backend API' }] },
        { dept: 'design', tasks: [{ id: 'D1', title: 'Wireframe UI interaksi', description: 'wireframe ui ux prototipe' }] },
        { dept: 'qa', tasks: [{ id: 'Q1', title: 'Verifikasi bukti read-only', description: 'periksa bukti' }] },
      ]);
      const project = addProject(iso.store, {
        id: 'proj-held',
        brief: 'Buat aplikasi. Maksimal 2 agen bekerja.',
        plan,
      });
      const team = engine.buildProjectTeam(project, plan, null, null);
      assert.equal(team.held, true, 'tim ditahan karena bagian melebihi batas');
      assert.equal(team.ownerless.length, 1, `tepat 1 bagian ditahan: ${JSON.stringify(team.ownerless)}`);
      const held = team.ownerless[0];
      assert.equal(held.id, 'D1', 'bagian design yang ditahan (bukan QA/produksi prioritas)');
      assert.equal(held.kind, 'agent-limit', 'jenis penahanan agent-limit');
      assert.match(String(held.reason), /maksimal 2 agen/i);
      assert.match(String(held.reason), /keputusan pengguna/i);
      const proposal = team.proposals.find((p) => p.partId === 'D1');
      assert.ok(proposal, 'usul anggota dibuat untuk bagian ditahan');
      assert.equal(proposal.trigger, 'agent-limit', 'pemicu usul = agent-limit');
      assert.ok(proposal.requestedAgentId, 'usul menyebut agen yang dibutuhkan');
      assert.match(String(proposal.message), /keputusan pengguna/i);
      assert.ok(team.workingAgentIds.length <= 2, 'agen kerja tidak melebihi batas');
    } finally {
      cleanupIsolatedStore(iso.dir);
    }
  });

  await test('(c4) batas dari requirement superseded TIDAK berlaku', async () => {
    const iso = createIsolatedStore('ao-limit-superseded-');
    try {
      const engine = makeEngine(iso.store, async () => '{}');
      const project = {
        id: 'proj-super',
        originalBrief: 'Buat aplikasi. Tim maksimal 1 agen bekerja.',
        prompt: 'Buat aplikasi. Tim maksimal 1 agen bekerja.',
        revisions: [{
          id: 'rev:1', sequence: 1, rawText: 'ganti maksimal 1 agen dengan maksimal 3 agen',
          operations: [{ type: 'replace', target: 'maksimal 1 agen', value: 'maksimal 3 agen', decisionStatus: 'user_decided' }],
        }],
        currentSpecVersion: 2,
        feedback: [],
        plan: null,
      };
      const spec = engine.buildFinalSpecification(project);
      assert.ok(spec.active.some((r) => /maksimal 3 agen/i.test(r.text)), 'requirement baru aktif: ' + JSON.stringify(spec.active.map((r) => r.text)));
      const limit = engine.teamLimitFor(project);
      assert.ok(limit, 'batas aktif terbaca');
      assert.equal(limit.max, 3, `batas memakai requirement aktif (3), bukan superseded (1): ${limit.max}`);
      assert.equal(engine.parseAgentLimit('bukan maksimal 1 agen bekerja'), null, 'negasi tidak dianggap batas');
    } finally {
      cleanupIsolatedStore(iso.dir);
    }
  });

  await test('(d) addTeamMember menghormati batas: dalam batas boleh, melewati batas ditolak tanpa mutasi', async () => {
    const iso = createIsolatedStore('ao-limit-add-');
    try {
      const engine = makeEngine(iso.store, async () => '{}');
      const plan = planFor([
        { dept: 'engineering', tasks: [{ id: 'E1', title: 'Backend API database', description: 'backend API' }] },
        { dept: 'qa', tasks: [{ id: 'Q1', title: 'Verifikasi bukti read-only', description: 'periksa bukti' }] },
      ]);
      const project = addProject(iso.store, { id: 'proj-add', brief: 'Buat aplikasi. Maksimal 3 agen bekerja.', plan });
      const team = engine.buildProjectTeam(project, plan, null, null);
      iso.store.update((s) => {
        const p = s.projects.find((x) => x.id === 'proj-add');
        p.team = team;
        if (p.plan) p.plan.team = team;
        s.tasks.push({
          id: 'task-skill', projectId: 'proj-add', title: 'Tugas butuh keahlian khusus',
          department: 'design', assignedTo: team.members[0]?.agentId || 'dev',
          status: 'blocked', blockedReason: 'keahlian desain belum tersedia',
          dependsOnTaskIds: [], requirementIds: [], steps: [], history: [],
        });
      });
      // Dalam batas (3 agen): anggota ke-3 untuk tugas blocked-skill diterima.
      const added = engine.addTeamMember('proj-add', {
        trigger: 'blocked-skill', taskId: 'task-skill', agentId: 'ari',
        evidence: 'tugas blocked karena keahlian desain belum ada di tim',
      });
      assert.equal(added.ok, true, 'penambahan dalam batas diterima');
      assert.ok(iso.store.get().projects.find((p) => p.id === 'proj-add').team.members.some((m) => m.agentId === 'ari'), 'ari masuk tim');
      // Melewati batas: proyek dengan batas 2 menolak anggota tambahan.
      const plan2 = planFor([
        { dept: 'engineering', tasks: [{ id: 'E1', title: 'Backend API database', description: 'backend API' }] },
        { dept: 'qa', tasks: [{ id: 'Q1', title: 'Verifikasi bukti read-only', description: 'periksa bukti' }] },
      ]);
      const project2 = addProject(iso.store, { id: 'proj-add2', brief: 'Buat aplikasi. Maksimal 2 agen bekerja.', plan: plan2 });
      const team2 = engine.buildProjectTeam(project2, plan2, null, null);
      iso.store.update((s) => {
        const p = s.projects.find((x) => x.id === 'proj-add2');
        p.team = team2;
        if (p.plan) p.plan.team = team2;
        s.tasks.push({
          id: 'task-skill2', projectId: 'proj-add2', title: 'Tugas butuh keahlian khusus',
          department: 'design', assignedTo: team2.members[0]?.agentId || 'dev',
          status: 'blocked', blockedReason: 'keahlian desain belum tersedia',
          dependsOnTaskIds: [], requirementIds: [], steps: [], history: [],
        });
      });
      const membersBefore = iso.store.get().projects.find((p) => p.id === 'proj-add2').team.members.length;
      let rejected = null;
      try {
        engine.addTeamMember('proj-add2', {
          trigger: 'blocked-skill', taskId: 'task-skill2', agentId: 'ari',
          evidence: 'tugas blocked karena keahlian desain belum ada di tim',
        });
      } catch (err) { rejected = err; }
      assert.ok(rejected, 'penambahan melewati batas harus ditolak');
      assert.match(String(rejected.message), /maksimal 2 agen/i);
      assert.match(String(rejected.message), /keputusan pengguna/i);
      assert.equal(iso.store.get().projects.find((p) => p.id === 'proj-add2').team.members.length, membersBefore, 'tidak ada mutasi tim saat ditolak');
    } finally {
      cleanupIsolatedStore(iso.dir);
    }
  });
}

/* ============================ bagian delegasi ============================ */

function simplePlan() {
  return JSON.stringify({
    summary: 'Bangun modul utama lalu delegasikan pemeriksaan detail.',
    questions: [], assumptions: [],
    divisions: [
      { dept: 'engineering', goal: 'Kerja', tasks: [
        { id: 'T1', title: 'Task Utama', description: 'Bangun modul utama dan siapkan pemeriksaan detail untuk didelegasikan.', dependsOn: [], doneCriteria: 'ok' },
      ] },
      { dept: 'qa', goal: 'Verifikasi', tasks: [
        { id: 'T2', title: 'Verifikasi modul utama', description: 'Periksa hasil modul utama dan bukti pemeriksaan detail.', dependsOn: ['T1'], doneCriteria: 'ok' },
      ] },
    ],
    order: [], risks: [], askConfirmation: true, agreement: 'ok',
  });
}

function planHandlerSimple() {
  return async (messages) => {
    const sys = String(messages?.[0]?.content || '');
    if (/rencana proyek/i.test(sys)) return simplePlan();
    if (/Quality Assurance reviewer|QA gate/i.test(sys)) return JSON.stringify({ approved: true, note: 'ok' });
    if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
    return JSON.stringify({ department: 'engineering' });
  };
}

/** Proyek fixture yang sudah terbukti bisa dieksekusi (tanpa gerbang bukti file). */
async function executionProject(iso, engine) {
  const res = await engine.createTask({
    title: 'Bangun modul utama lalu delegasi pemeriksaan detail',
    description: 'Bangun modul utama dan delegasikan pemeriksaan detail.',
    mode: 'project',
  });
  for (let i = 0; i < 200; i++) {
    const p = iso.store.get().projects.find((x) => x.id === res.id);
    if (p && p.plan && p.planQa) break;
    await new Promise((r) => setImmediate(r));
  }
  mapFixtureCoverage(engine, iso.store, res.id);
  await engine.confirmProject(res.id, { confirm: true, acceptAssumptions: true });
  return iso.store.get().projects.find((x) => x.id === res.id);
}

/** Jalankan tugas dengan balasan tool yang menghasilkan objek delegation kustom. */
async function runDelegation(iso, engine, taskId, delegation) {
  const beforeIds = new Set(iso.store.get().tasks.map((t) => t.id));
  const notes = [];
  engine.tools.execute = async (name) => (String(name) === 'delegate'
    ? { ok: true, output: 'delegasi diproses', delegation }
    : { ok: true, output: 'ok' });
  engine.llm.chat = async (messages) => {
    const sys = String(messages?.[0]?.content || '');
    if (/rencana proyek/i.test(sys)) { return simplePlan(); }
    if (/QA gate|Quality Assurance reviewer/i.test(sys)) return JSON.stringify({ approved: true, note: 'ok' });
    if (/kepala divisi\. Periksa hasil sub-tugas/i.test(sys)) return JSON.stringify({ approved: true, note: 'ok' });
    if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
    const last = String(messages?.[messages.length - 1]?.content || '');
    if (/HASIL TOOL/.test(last)) { notes.push(last); return JSON.stringify({ final: 'Selesai delegasi.' }); }
    return JSON.stringify({ tool: 'delegate', args: { title: 'Sub', description: 'cek detail', department: 'engineering' } });
  };
  iso.store.update((s) => {
    const t = s.tasks.find((x) => x.id === taskId);
    if (t) {
      t.status = 'queued'; t.result = ''; t.steps = []; t.review = null;
      t.completedAt = null; t.startedAt = null; t.pendingSpecReviewReconciledAt = null;
    }
  });
  await engine.processTask(taskId);
  const state = iso.store.get();
  return {
    children: state.tasks.filter((t) => t.parentId === taskId && !beforeIds.has(t.id)),
    task: state.tasks.find((t) => t.id === taskId),
    notes,
    state,
  };
}

async function delegationSuite() {
  await test('(e) delegasi ketat: field internal/divisi/teamPartId/requirementIds/parentId ditolak', async () => {
    const iso = createIsolatedStore('ao-delegation-');
    try {
      const engine = makeEngine(iso.store, planHandlerSimple());
      const p = await executionProject(iso, engine);
      const project = iso.store.get().projects.find((x) => x.id === p.id);
      const main = iso.store.get().tasks.find((t) => t.projectId === p.id && t.planTaskId === 'T1');
      assert.ok(main, 'tugas T1 dibuat');
      const qaPart = project.team.parts.find((x) => x.dept === 'qa');
      assert.ok(qaPart, 'bagian QA ada di tim');

      const cases = [
        ['field internal status', { title: 'Sub', description: 'x', department: 'engineering', status: 'done' }, /field delegasi tidak diizinkan/i],
        ['field internal teamOwnerId', { title: 'Sub', description: 'x', department: 'engineering', teamOwnerId: 'dev' }, /field delegasi tidak diizinkan/i],
        ['divisi tak dikenal', { title: 'Sub', description: 'x', department: 'marketing' }, /tidak dikenal/i],
        ['requirementIds bukan subset', { title: 'Sub', description: 'x', department: 'engineering', requirementIds: ['req-palsu'] }, /subset/i],
        ['teamPartId divisi lain', { title: 'Sub', description: 'x', department: 'engineering', teamPartId: qaPart.id }, /divisi/i],
        ['teamPartId bukan bagian tim', { title: 'Sub', description: 'x', department: 'engineering', teamPartId: 'TIDAK-ADA' }, /bukan bagian tim/i],
        ['parentId berbeda', { title: 'Sub', description: 'x', department: 'engineering', parentId: 'task-lain' }, /parentId/i],
        ['projectId berbeda', { title: 'Sub', description: 'x', department: 'engineering', projectId: 'proj-lain' }, /projectId/i],
        ['specVersion berbeda', { title: 'Sub', description: 'x', department: 'engineering', specVersion: 99 }, /specVersion/i],
        ['requiresFile absolut', { title: 'Sub', description: 'x', department: 'engineering', requiresFile: '../luar.txt' }, /requiresFile/i],
        ['model tidak valid', { title: 'Sub', description: 'x', department: 'engineering', model: 'bad model!' }, /model/i],
        ['divisi tanpa anggota tim', { title: 'Sub', description: 'x', department: 'ops' }, /anggota tim terpilih/i],
      ];
      for (const [label, delegation, pattern] of cases) {
        const { children, notes } = await runDelegation(iso, engine, main.id, delegation);
        assert.equal(children.length, 0, `delegasi ${label} tidak boleh membuat sub-tugas`);
        const note = notes.join('\n');
        assert.match(note, /Delegasi ditolak/, `catatan penolakan terlihat untuk ${label}: ${note.slice(0, 260)}`);
        assert.match(note, pattern, `alasan penolakan ${label} jelas: ${note.slice(0, 260)}`);
      }
    } finally {
      cleanupIsolatedStore(iso.dir);
    }
  });

  await test('(e2) delegasi sah memakai anggota tim terpilih; actor/field internal server', async () => {
    const iso = createIsolatedStore('ao-delegation-ok-');
    try {
      const engine = makeEngine(iso.store, planHandlerSimple());
      const p = await executionProject(iso, engine);
      const project = iso.store.get().projects.find((x) => x.id === p.id);
      const main = iso.store.get().tasks.find((t) => t.projectId === p.id && t.planTaskId === 'T1');
      const engineeringMember = project.team.members.find((m) => m.dept === 'engineering');
      assert.ok(engineeringMember, 'anggota engineering terpilih ada');

      const { children, notes } = await runDelegation(iso, engine, main.id, {
        title: 'Sub cek detail backend',
        description: 'Periksa detail backend penyimpanan',
        department: 'engineering',
        priority: 'high',
        parentId: main.id,
        projectId: p.id,
        specVersion: main.specVersion,
        requirementIds: main.requirementIds,
      });
      assert.equal(children.length, 1, 'tepat 1 sub-tugas dibuat: ' + notes.join('\n').slice(0, 260));
      const child = children[0];
      assert.equal(child.projectId, p.id, 'sub-tugas mewarisi projectId induk');
      assert.equal(child.parentId, main.id, 'parentId dari server (bukan model)');
      assert.equal(child.teamOwnerId, engineeringMember.agentId, 'sub-tugas dimiliki anggota tim terpilih');
      assert.equal(child.assignedTo, engineeringMember.agentId, 'assignedTo = anggota tim terpilih');
      assert.equal(child.status, 'queued', 'status tidak bisa dipaksa model');
      assert.equal(child.department, 'engineering');
      assert.deepEqual(child.requirementIds, main.requirementIds, 'requirementIds diwarisi induk (subset)');
      assert.equal(child.priority, 'high', 'priority publik yang sah dihormati');
      const note = notes.join('\n');
      assert.match(note, /Delegasi diterima/, 'catatan delegasi diterima terlihat');
      assert.ok(iso.store.get().projects.find((x) => x.id === p.id).taskIds.includes(child.id), 'sub-tugas tercatat di project.taskIds');
    } finally {
      cleanupIsolatedStore(iso.dir);
    }
  });
}

/* ============================ main ============================ */

async function main() {
  console.log('=== TES API GUARD, BATAS TIM, DELEGASI (ISOLATED) ===');
  const baseline = fs.existsSync(REAL_STATE) ? fs.readFileSync(REAL_STATE) : null;
  if (!baseline) console.log('        (SKIP) data/state.json belum ada');

  await test('(a/b) API publik: field internal & gerbang run ditolak 400/409', apiSuite);
  await limitSuite();
  await delegationSuite();

  await test('(f) tes isolated tidak mengubah state nyata', async () => {
    const after = fs.existsSync(REAL_STATE) ? fs.readFileSync(REAL_STATE) : null;
    if (!baseline) assert.equal(after, null, 'state nyata tetap tidak ada');
    else assert.ok(baseline.equals(after), 'state nyata tidak berubah');
  });

  console.log(`\n=== HASIL: ${pass}/${pass + fail} lulus ===`);
  if (fail) process.exitCode = 1;
}

main().catch((err) => {
  console.error('FATAL', err && err.stack || err);
  process.exit(1);
});
