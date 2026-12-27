'use strict';
/**
 * Tes: (a) idle di meja bukan home, (b) rute lapor pekerja->kepala->kembali
 * dan kepala->Nova, (c) endpoint file memuat mtime + urutan terbaru,
 * (d) checklist Nova web/game + gerbang item belum diputuskan,
 * (e) pemetaan aset gambar 27 agen unik,
 * (f) frame jalan: pemetaan walk unik, frame berganti saat bergerak,
 *     diam memakai sprite idle, flip arah, segmentasi sheet.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { StateStore } = require('../lib/store');
const { LLMClient } = require('../lib/ollama');
const { Toolbox } = require('../lib/tools');
const { mapFixtureCoverage } = require('./helpers/project-spec-fixture');
const { AgentEngine } = require('../lib/engine');
const Office = require('../public/office.js');

async function test(name, fn) {
  try { await fn(); console.log('OK  -', name); }
  catch (err) { console.error('FAIL-', name); console.error(err && err.stack || err); process.exitCode = 1; }
}

function makeStore() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-ui-'));
  const store = new StateStore({ dataDir: path.join(root, 'data'), workspace: path.join(root, 'workspace'), root });
  store.load();
  store.update((s) => { s.settings.autoRun = false; s.settings.model = 'mock/model'; s.settings.fallbackModels = []; });
  return { store, root };
}

function mockEngine(store) {
  const llm = new LLMClient(store);
  llm.chat = async (messages) => {
    const sys = String(messages?.[0]?.content || '');
    if (sys.includes('rencana proyek')) {
      return JSON.stringify({
        summary: 'Buat web pemesanan makanan untuk client dan pengguna.',
        questions: [], assumptions: [],
        divisions: [
          { dept: 'engineering', goal: 'Halaman pemesanan', tasks: [
            { id: 'T1', title: 'Form pemesanan makanan',
              description: 'Buat halaman web untuk client/pengguna agar bisa memesan makanan melalui form pesanan.',
              dependsOn: [], doneCriteria: 'Halaman web dan form pesanan makanan dapat diuji.' },
          ] },
          { dept: 'qa', goal: 'Verifikasi read-only', tasks: [
            { id: 'T2', title: 'Verifikasi pemesanan', description: 'Periksa bukti halaman web dan pesanan makanan.', dependsOn: ['T1'], doneCriteria: 'Bukti terverifikasi.' },
          ] },
        ],
        order: ['Engineering', 'QA'], risks: [], askConfirmation: true, agreement: 'ok',
      });
    }
    return '{"department":"engineering"}';
  };
  return new AgentEngine({ store, llm, tools: new Toolbox(store) });
}

async function main() {
  await test('(a) agen default idle di meja, bukan home baris bawah', async () => {
    const { store } = makeStore();
    const agents = store.get().agents;
    assert.equal(agents.length, 27);
    for (const a of agents) {
      assert.deepEqual(a.pos, a.desk, `${a.id} pos harus di meja`);
      assert.deepEqual(a.target, a.desk, `${a.id} target harus di meja`);
      assert.ok(a.pos.y < 840, `${a.id} tidak di baris bawah`);
      assert.deepEqual(Office._route.idleGoal(a), Office._assets.deskOf(a), `${a.id} idle di meja area latar baru`);
    }
    // Tidak ada dua agen di titik yang sama (tidak menumpuk).
    const seen = new Set(agents.map((a) => `${a.pos.x},${a.pos.y}`));
    assert.equal(seen.size, 27);
  });

  await test('(a) state lama pos/target home dinormalisasi ke meja saat load', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-ui-old-'));
    const dataDir = path.join(root, 'data'); const workspace = path.join(root, 'workspace');
    fs.mkdirSync(dataDir, { recursive: true }); fs.mkdirSync(workspace, { recursive: true });
    const s1 = new StateStore({ dataDir, workspace, root });
    const st = s1.defaultState();
    for (const a of st.agents) { a.home = { x: 500, y: 860 }; a.pos = { x: 500, y: 860 }; a.target = { x: 500, y: 860 }; a.status = 'idle'; }
    st.tasks = [{ id: 'task-lama', title: 'Tugas lama', status: 'done', assignedTo: 'rin' }];
    fs.writeFileSync(path.join(dataDir, 'state.json'), JSON.stringify(st));
    const s2 = new StateStore({ dataDir, workspace, root });
    const loaded = s2.load();
    for (const a of loaded.agents) assert.deepEqual(a.pos, a.desk, `${a.id} harus pindah ke meja`);
    assert.equal(loaded.tasks.length, 1, 'data lama tidak direset');
  });

  await test('(b) rute lapor pekerja -> kepala divisi -> kembali ke meja', async () => {
    const { store } = makeStore();
    const s = store.get();
    const rin = s.agents.find((a) => a.id === 'rin');
    const kai = s.agents.find((a) => a.id === 'kai');
    const steps = Office._route.reportRoute(rin, s.agents, s.departments, 'Implementasi HTML');
    const report = steps.find((x) => x.kind === 'report');
    assert.ok(report, 'ada langkah lapor');
    assert.equal(report.x, Office._assets.deskOf(kai).x - 58);
    assert.equal(report.y, Office._assets.deskOf(kai).y + 16);
    assert.match(report.bubble, /Lapor, Kai/);
    assert.ok(report.pauseMs > 0);
    const lastStep = steps[steps.length - 1];
    assert.deepEqual({ x: lastStep.x, y: lastStep.y }, Office._assets.deskOf(rin), 'kembali ke meja sendiri');
  });

  await test('(b) rute lapor kepala divisi -> Nova -> kembali; Nova tidak jalan', async () => {
    const { store } = makeStore();
    const s = store.get();
    const kai = s.agents.find((a) => a.id === 'kai');
    const nova = s.agents.find((a) => a.id === 'nova');
    const steps = Office._route.reportRoute(kai, s.agents, s.departments, 'Bagian engineering');
    const report = steps.find((x) => x.kind === 'report');
    assert.equal(report.x, Office._assets.deskOf(nova).x - 58);
    assert.match(report.bubble, /Lapor, Nova/);
    assert.deepEqual(Office._route.reportRoute(nova, s.agents, s.departments, 'x'), []);
  });

  await test('(b) deteksi transisi selesai hanya untuk tugas yang baru done', async () => {
    const prev = new Map([['t1', 'in_progress'], ['t2', 'done'], ['t3', 'review']]);
    const done = Office._route.detectCompletions(prev, [
      { id: 't1', status: 'done', assignedTo: 'rin', title: 'A' },
      { id: 't2', status: 'done', assignedTo: 'dev', title: 'B' },
      { id: 't3', status: 'review', assignedTo: 'rex', title: 'C' },
      { id: 't4', status: 'done', assignedTo: 'neo', title: 'D' },
    ]);
    assert.deepEqual(done.map((d) => d.taskId), ['t1']);
  });

  await test('(c) endpoint file: mtime ada, folder dulu lalu terbaru dulu', async () => {
    const { store, root } = makeStore();
    const ws = store.get().settings.workspace;
    fs.mkdirSync(path.join(ws, 'folder-a'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'lama.txt'), 'lama');
    fs.writeFileSync(path.join(ws, 'baru.txt'), 'baru');
    const old = new Date('2026-01-01T00:00:00Z'); const recent = new Date('2026-12-23T00:00:00Z');
    fs.utimesSync(path.join(ws, 'lama.txt'), old, old);
    fs.utimesSync(path.join(ws, 'baru.txt'), recent, recent);
    // Panggil handler server langsung lewat HTTP lokal terisolasi.
    process.env.AGENT_OFFICE_DATA_DIR = path.join(root, 'data');
    const { spawn } = require('node:child_process');
    const crypto = require('node:crypto');
    const token = crypto.randomBytes(18).toString('hex');
    const port = 3199;
    const child = spawn(process.execPath, ['server.js'], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, PORT: String(port), AGENT_OFFICE_DATA_DIR: path.join(root, 'data'), AGENT_OFFICE_WORKSPACE: ws, AGENT_OFFICE_API_TOKEN: token },
      stdio: 'ignore',
    });
    try {
      let res = null;
      for (let i = 0; i < 50 && !res; i++) {
        try {
          const r = await fetch(`http://127.0.0.1:${port}/api/files?path=.`, { headers: { 'x-agent-office-token': token } });
          res = await r.json();
        } catch { await new Promise((r) => setTimeout(r, 200)); }
      }
      assert.ok(res && res.ok, 'endpoint /api/files merespons');
      const names = res.items.map((i) => i.name);
      assert.ok(names.indexOf('folder-a') < names.indexOf('baru.txt'), 'folder dulu');
      assert.ok(names.indexOf('baru.txt') < names.indexOf('lama.txt'), 'terbaru dulu');
      const baru = res.items.find((i) => i.name === 'baru.txt');
      assert.equal(baru.mtime, recent.getTime(), 'mtime terkirim');
      // Format tanggal UI (id-ID Asia/Jakarta) dari mtime itu.
      const label = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(baru.mtime));
      assert.match(label, /23 Des 2026/);
      const appJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
      assert.ok((appJs.match(/fileDateSpan\(i\)/g) || []).length >= 2, 'tanggal tampil di tab File dan modal dock');
    } finally { child.kill(); }
  });

  await test('(d) checklist domain-spesifik: area nonaktif punya alasan dan cabang tidak bocor', async () => {
    const { store } = makeStore();
    const engine = mockEngine(store);
    const res = await engine.createTask({ title: 'Web client pesan makanan', description: 'buatkan web untuk client bisa pesan makanan', mode: 'project' });
    mapFixtureCoverage(engine, store, res.id);
    const p = store.get().projects.find((x) => x.id === res.id);
    assert.equal(p.plan.checklist.type, 'web');
    const keys = p.plan.checklist.items.map((i) => i.key);
    for (const k of ['data', 'pembayaran', 'admin', 'hosting', 'form']) assert.ok(keys.includes(k), `checklist memuat ${k}`);
    for (const key of ['data', 'pembayaran', 'admin', 'hosting']) {
      const item = p.plan.checklist.items.find((x) => x.key === key);
      assert.ok(['included', 'excluded', 'not_applicable', 'undecided', 'assumed'].includes(item.status), `${key} punya status eksplisit`);
      if (item.status === 'not_applicable') assert.ok(item.reason, `${key} not_applicable punya alasan`);
    }
    assert.match(p.planText, /Checklist Nova/);
    assert.match(p.planText, /TIDAK BERLAKU/);
  });

  await test('(d) checklist game: cabang game aktif tanpa pertanyaan stack yang tidak diminta', async () => {
    const { store } = makeStore();
    const engine = mockEngine(store);
    const res = await engine.createTask({ title: 'Game platformer pixel', description: 'buatkan game platformer lengkap dengan level dan boss', mode: 'project' });
    const p = store.get().projects.find((x) => x.id === res.id);
    assert.equal(p.plan.checklist.type, 'game');
    const keys = p.plan.checklist.items.map((i) => i.key);
    for (const k of ['engine', 'aset-game', 'save', 'platform-rilis']) assert.ok(keys.includes(k), `checklist memuat ${k}`);
    assert.ok(!keys.includes('pembayaran') && !keys.includes('form'), 'cabang web tidak bocor ke proyek game');
    for (const key of ['engine', 'aset-game', 'save', 'platform-rilis']) {
      const item = p.plan.checklist.items.find((x) => x.key === key);
      assert.ok(item, `${key} tersedia untuk keputusan kondisional`);
      if (item.status === 'not_applicable') assert.ok(item.reason, `${key} nonaktif disertai alasan`);
    }
  });

  await test('(d) item belum diputuskan menghalangi tugas divisi; asumsi disetujui membuka', async () => {
    const { store } = makeStore();
    const engine = mockEngine(store);
    const res = await engine.createTask({ title: 'Web client pesan makanan', description: 'buatkan web untuk client bisa pesan makanan', mode: 'project' });
    mapFixtureCoverage(engine, store, res.id);
    const fixtureProject = store.get().projects.find((item) => item.id === res.id);
    fixtureProject.plan.checklist.items[0].status = 'undecided';
    fixtureProject.plan.checklist.items[0].assumption = 'Asumsi fixture untuk uji konfirmasi.';
    await assert.rejects(
      () => engine.confirmProject(res.id, { confirm: true }),
      /belum diputuskan/,
      'konfirmasi tanpa menyetujui asumsi harus ditolak'
    );
    assert.equal(store.get().tasks.filter((t) => t.projectId === res.id).length, 0, 'tidak ada tugas divisi sebelum asumsi disetujui');
    const confirmed = await engine.confirmProject(res.id, { confirm: true, acceptAssumptions: true });
    assert.equal(confirmed.status, 'executing');
    assert.ok(store.get().tasks.filter((t) => t.projectId === res.id).length >= 1, 'tugas divisi dibuat setelah asumsi disetujui');
    const p = store.get().projects.find((x) => x.id === res.id);
    assert.ok(p.plan.checklist.items.every((i) => i.status !== 'undecided'), 'item undecided menjadi assumed');
    assert.ok(p.checklistApprovedAt, 'waktu persetujuan checklist tercatat');
    const task = store.get().tasks.find((t) => t.projectId === res.id);
    assert.match(task.description, /Checklist disetujui/);
  });
  await test('(e) pemetaan aset gambar 27 agen unik (sprite + potret + meja)', async () => {
    const { store } = makeStore();
    const agents = store.get().agents;
    const A = Office._assets;
    assert.equal(A.AGENT_ORDER.length, 27);
    const spriteCells = new Set(), portraitCells = new Set(), desks = new Set();
    for (const a of agents) {
      const asset = A.assetFor(a.id);
      assert.ok(asset, `${a.id} punya aset`);
      spriteCells.add(`${asset.sprite.col},${asset.sprite.row}`);
      portraitCells.add(`${asset.portrait.sheet},${asset.portrait.col},${asset.portrait.row}`);
      const d = A.deskOf(a);
      desks.add(`${d.x},${d.y}`);
      assert.ok(d.x > 0 && d.x < 1600 && d.y > 0 && d.y < 900, `${a.id} meja di dalam dunia`);
    }
    assert.equal(spriteCells.size, 27, 'sel sprite semua unik');
    assert.equal(portraitCells.size, 27, 'sel potret semua unik');
    assert.equal(desks.size, 27, 'meja semua unik, tidak menumpuk');
    assert.equal(A.assetFor('nova').index, 0);
    assert.equal(A.assetFor('tess').index, 26);
    assert.equal(A.assetFor('tidak-ada'), null);
    for (const f of [A.ASSET_FILES.background, A.ASSET_FILES.sprites, ...A.ASSET_FILES.portraits, ...A.ASSET_FILES.walk]) {
      const file = path.join(__dirname, '..', 'public', f);
      assert.ok(fs.existsSync(file) && fs.statSync(file).size > 100000, `aset ${f} ada di repo`);
    }
    const officeJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'office.js'), 'utf8');
    assert.ok(!officeJs.includes('LOOKS'), 'gambar prosedural lama sudah dibuang');
  });
  await test('(f) frame jalan 27 agen: pemetaan unik, berganti saat bergerak, idle saat diam, flip arah', async () => {
    const { store } = makeStore();
    const A = Office._assets, W = Office._walk;
    assert.equal(W.WALK_FRAMES, 4);
    assert.ok(W.WALK_FRAME_MS >= 100 && W.WALK_FRAME_MS <= 200, 'frame berganti sekitar 140ms');
    const walkRows = new Set();
    for (const a of store.get().agents) {
      const asset = A.assetFor(a.id);
      assert.ok(asset.walk, `${a.id} punya pemetaan walk`);
      assert.equal(asset.walk.frames, 4, `${a.id} 4 frame jalan`);
      walkRows.add(`${asset.walk.sheet},${asset.walk.row}`);
    }
    assert.equal(walkRows.size, 27, 'baris walk semua unik');
    assert.deepEqual(A.assetFor('nova').walk, { sheet: 0, row: 0, frames: 4, rows: 9 });
    assert.deepEqual(A.assetFor('rin').walk, { sheet: 0, row: 7, frames: 4, rows: 9 });
    assert.deepEqual(A.assetFor('tess').walk, { sheet: 2, row: 8, frames: 4, rows: 9 });
    // Frame berganti selama bergerak dan berputar 0..3.
    const frames = [0, 1, 2, 3, 4].map((i) => W.walkFrameAt(i * W.WALK_FRAME_MS, 0, true));
    assert.deepEqual(frames, [0, 1, 2, 3, 0], 'frame jalan berputar tiap interval');
    assert.equal(W.walkFrameAt(5000, 0, false), -1, 'diam tidak memakai frame jalan');
    const walking = W.spriteChoice('rin', { moving: true, time: W.WALK_FRAME_MS, facing: 1 });
    assert.equal(walking.kind, 'walk');
    assert.equal(walking.sheet, 0); assert.equal(walking.row, 7);
    assert.ok(walking.frame >= 0 && walking.frame < 4);
    assert.equal(walking.flip, false, 'bergerak ke kanan tanpa flip');
    const walkingLeft = W.spriteChoice('rin', { moving: true, time: W.WALK_FRAME_MS, facing: -1 });
    assert.equal(walkingLeft.kind, 'walk');
    assert.equal(walkingLeft.flip, true, 'bergerak ke kiri di-flip horizontal');
    const idle = W.spriteChoice('rin', { moving: false, time: 99999, facing: 1 });
    assert.equal(idle.kind, 'stand', 'diam/working memakai sprite utuh interaktif');
    assert.ok(idle.frame >= 0 && idle.frame < 4, 'diam memakai frame idle duduk mengetik');
    assert.equal(idle.sheet, 0); assert.equal(idle.row, 7);
    const idleFrames = [0,1,2,3,4].map((i) => W.idleFrameAt(i * W.IDLE_FRAME_MS, 0));
    assert.deepEqual(idleFrames, [0,1,2,3,0], 'frame idle berputar tiap interval');
    assert.equal(W.spriteChoice('tidak-ada', { moving: true, time: 0 }), null);
    // Segmentasi sheet: celah transparan memisahkan karakter, sheet dengan
    // 8 frame per baris diambil tersebar menjadi 4, dasar kotak = kaki.
    const w = 80, h = 20, data = new Uint8ClampedArray(w * h * 4);
    const paint = (x0, x1, y0, y1) => {
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) data[(y * w + x) * 4 + 3] = 255;
    };
    for (let i = 0; i < 8; i++) paint(i * 10 + 2, i * 10 + 6, 3, 17);
    const cells = W.segmentCells({ data, width: w, height: h }, 1, 4);
    assert.equal(cells[0].length, 4, '8 frame terdeteksi diambil 4 tersebar');
    assert.deepEqual(cells[0].map((c) => c.x), [2, 22, 42, 62]);
    for (const c of cells[0]) assert.equal(c.y + c.h - 1, 17, 'dasar kotak isi tepat di kaki');
    assert.equal(W.segmentCells(null, 9, 4), null);
    // Renderer memakai frame jalan hanya saat bergerak dan kaki di lantai.
    const officeJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'office.js'), 'utf8');
    assert.match(officeJs, /spriteChoice\(agent\.id, \{ moving: p\.moving/);
    assert.match(officeJs, /feetY = p\.y \+ 2/);
    assert.match(officeJs, /assets\.walk\[choice\.sheet\]/);
  });
}

main().catch((e) => { console.error(e); process.exit(1); });
