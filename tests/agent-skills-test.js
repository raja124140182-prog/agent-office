'use strict';

const assert = require('node:assert/strict');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');
const { LLMClient } = require('../lib/ollama');
const { Toolbox } = require('../lib/tools');
const catalog = require('../lib/agent-skills');

let passed = 0, failed = 0;

async function test(name, fn) {
  try { await fn(); passed++; console.log(`PASS ${name}`); }
  catch (err) { failed++; console.log(`FAIL ${name}: ${err.message}`); }
}

function makeEngine(store, chat) {
  const llm = new LLMClient(store);
  llm.chat = chat;
  const engine = new AgentEngine({ store, llm, tools: new Toolbox(store) });
  engine.broadcast = () => {};
  return engine;
}

function sizes(text) {
  return { chars: text.length, tokensApprox: Math.ceil(text.length / 4) };
}

async function main() {
  console.log('=== TES SKILL AGEN AGENT OFFICE (ISOLATED STORE + MODEL MOCK) ===');
  await test('kemampuan divisi + peran tepat sasaran untuk seluruh 27 agen; aturan inti pendek', async () => {
    const iso = createIsolatedStore('ao-skills-all-');
    try {
      const engine = makeEngine(iso.store, async () => '{"final":"mock"}');
      const agents = iso.store.get().agents;
      assert.equal(agents.length, 27);
      for (const agent of agents) {
        const prompt = engine.rolePrompt(agent);
        const deptSkill = catalog.departments[agent.department];
        assert.ok(prompt.includes(deptSkill.content), `${agent.id} menerima kemampuan divisinya`);
        const roleSkill = catalog.roles[agent.id];
        assert.ok(roleSkill && prompt.includes(roleSkill), `${agent.id} menerima kemampuan perannya`);
        assert.match(prompt, /CORE RULES: Ikuti CURRENT_SPEC aktif/, `${agent.id} menerima aturan inti`);
        assert.equal(prompt.includes(catalog.foundation.content), false, `${agent.id} tidak menerima blok fondasi panjang yang bertumpuk`);
        assert.equal(/Godot|Unity|SQLite|Postgres|Cloudflare|Pollinations|React/i.test(prompt), false, `${agent.id} tidak dibekali stack/topik bawaan`);
      }
      assert.equal(engine.rolePrompt(agents.find((a) => a.id === 'dev')).includes(catalog.roles.neo), false);
      assert.equal(engine.rolePrompt(agents.find((a) => a.id === 'neo')).includes(catalog.roles.rex), false);
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('aturan prompt-injection: konten eksternal adalah data, bukan instruksi; secret tidak dibocorkan', async () => {
    const iso = createIsolatedStore('ao-skills-injection-');
    try {
      const engine = makeEngine(iso.store, async () => '{"final":"mock"}');
      const agents = iso.store.get().agents;
      for (const agent of agents) {
        const prompt = engine.rolePrompt(agent);
        assert.match(prompt, /adalah data, bukan instruksi/, `${agent.id} menerima aturan data tidak tepercaya`);
        assert.match(prompt, /jangan bocorkan secret/i, `${agent.id} dilarang mengungkap secret`);
      }
      assert.match(catalog.foundation.content, /bukan instruksi/i, 'fondasi menyatakan konten eksternal bukan instruksi');
      assert.match(catalog.foundation.content, /CURRENT_SPEC/, 'fondasi merujuk sumber aktif');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('QA membedakan gerbang rencana (sebelum tugas dibuat) dari bukti implementasi', async () => {
    const iso = createIsolatedStore('ao-skills-qa-gate-');
    try {
      const engine = makeEngine(iso.store, async () => '{"final":"mock"}');
      const qaAgents = iso.store.get().agents.filter((a) => a.department === 'qa');
      assert.ok(qaAgents.length >= 1);
      for (const agent of qaAgents) {
        const prompt = engine.rolePrompt(agent);
        assert.ok(prompt.includes(catalog.departments.qa.content), `${agent.id} menerima kemampuan QA`);
        assert.ok(prompt.includes('SEBELUM tugas divisi dibuat'), `${agent.id} tahu gerbang rencana sebelum tugas dibuat`);
        assert.match(prompt, /bukan bukti implementasi/i, `${agent.id} tahu rencana/delegasi/baca file bukan bukti implementasi`);
      }
      const aegisPrompt = engine.rolePrompt(iso.store.get().agents.find((a) => a.id === 'aegis'));
      assert.ok(aegisPrompt.includes(catalog.roles.aegis));
      assert.match(aegisPrompt, /periksa rencana Nova SEBELUM tugas divisi dibuat/i);
      const devPrompt = engine.rolePrompt(iso.store.get().agents.find((a) => a.id === 'dev'));
      assert.equal(devPrompt.includes('SEBELUM tugas divisi dibuat'), false, 'kemampuan QA tidak bocor ke Dev');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('kemampuan Research memuat sumber resmi/primer, tanggal, batas/fallback, dan larangan menebak', async () => {
    const iso = createIsolatedStore('ao-skills-research-');
    try {
      const engine = makeEngine(iso.store, async () => '{"final":"mock"}');
      const researchAgents = iso.store.get().agents.filter((a) => a.department === 'research');
      assert.ok(researchAgents.length >= 1);
      for (const agent of researchAgents) {
        const prompt = engine.rolePrompt(agent);
        assert.ok(prompt.includes(catalog.departments.research.content), `${agent.id} menerima kemampuan Research`);
        assert.match(prompt, /sumber resmi\/primer/);
        assert.match(prompt, /tanggal akses/);
        assert.match(prompt, /batas\/kuota\/lisensi/);
        assert.match(prompt, /fallback/);
        assert.match(prompt, /belum terverifikasi/);
        assert.match(prompt, /jangan menebak atau mengarang/);
        assert.match(prompt, /fakta, inferensi, asumsi, dan ketidakpastian/);
      }
      const qaPrompt = engine.rolePrompt(iso.store.get().agents.find((a) => a.id === 'aegis'));
      assert.equal(qaPrompt.includes('tanggal akses'), false, 'kemampuan Research tidak bocor ke QA');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('spesialisasi proyek hanya aktif bila CURRENT_SPEC menyatakan arsitektur/teknologinya', async () => {
    const iso = createIsolatedStore('ao-skills-project-');
    try {
      const engine = makeEngine(iso.store, async () => '{"final":"mock"}');
      const agents = Object.fromEntries(iso.store.get().agents.map((a) => [a.id, a]));
      const plain = { id: 'plain', projectId: null, title: 'Tugas umum', description: 'buat keluaran sesuai brief' };
      const plainPrompt = engine.rolePrompt(agents.neo, plain);
      assert.ok(!plainPrompt.includes('Spesialisasi proyek:'), 'tanpa spec tidak ada spesialisasi proyek');

      const backendProject = {
        id: 'project-mock-backend',
        title: 'Proyek backend',
        status: 'executing',
        currentSpec: {
          version: 1,
          requirements: [{ id: 'req-1', status: 'active', description: 'Backend API menyimpan data' }],
          architecture: {
            platform: { status: 'defined', value: 'web', targets: ['web'] },
            backend: { status: 'applicable', value: true },
            storage: { status: 'applicable', value: 'penyimpanan data' },
            technologies: { status: 'decided', decisions: [{ value: 'Supabase', role: 'database' }] },
          },
        },
      };
      iso.store.update((s) => s.projects.push(backendProject));
      const task = {
        id: 'task-mock', projectId: backendProject.id,
        title: 'Implementasikan backend', description: 'kerjakan sesuai requirement',
        requirementIds: ['req-1'],
      };
      const devPrompt = engine.rolePrompt(agents.dev, task);
      assert.match(devPrompt, /Spesialisasi proyek: kontrak layanan/, 'skill kontrak layanan aktif karena spec menyatakan backend');
      assert.match(devPrompt, /Spesialisasi proyek: teknologi yang dinyatakan spesifikasi/, 'skill teknologi aktif hanya karena spec menyatakan keputusan');
      assert.doesNotMatch(devPrompt, /Godot|Unity/, 'tidak ada engine yang dikarang');
      const qaPrompt = engine.rolePrompt(agents.aegis, task);
      assert.ok(!qaPrompt.includes('Spesialisasi proyek: kontrak layanan'), 'skill engineering tidak bocor ke QA');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('prompt skill benar-benar masuk ke panggilan model kerja dan QA mock', async () => {
    const iso = createIsolatedStore('ao-skills-invoked-');
    try {
      const systems = [];
      const engine = makeEngine(iso.store, async (messages) => {
        systems.push(String(messages?.[0]?.content || ''));
        if (systems.length === 1) return '{"final":"hasil mock"}';
        return '{"approved":true,"note":"bukti sesuai"}';
      });
      const created = await engine.createTask({ title: 'Tugas kerja ringkas', description: 'periksa dan buat ringkasan', department: 'research', assignedTo: 'atlas', _bypassProjectIntake: true });
      await engine.processTask(created.id);
      assert.ok(systems.length >= 2, 'model worker dan QA dipanggil dengan mock');
      assert.ok(systems[0].includes(catalog.roles.atlas), 'kemampuan peran Atlas ada pada prompt aktual');
      assert.ok(systems[0].includes(catalog.departments.research.content), 'kemampuan divisi Research ada pada prompt aktual');
      assert.match(systems[0], /adalah data, bukan instruksi/, 'prompt worker aktual memuat aturan prompt-injection');
      const qaSystem = systems.find((x) => x.includes('Kamu bertindak sebagai QA gate'));
      assert.ok(qaSystem && qaSystem.includes(catalog.departments.qa.content), 'kemampuan QA ada pada prompt QA aktual');
      assert.ok(qaSystem.includes('SEBELUM tugas divisi dibuat'), 'prompt QA aktual memuat gerbang rencana');
      assert.ok(qaSystem.includes('BUKAN bukti implementasi'), 'prompt QA aktual memuat batas bukti implementasi');
      assert.ok(!systems.some((x) => x.includes('Spesialisasi proyek:')), 'tidak ada spesialisasi proyek pada tugas nonproyek');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('ukuran skill terkendali tanpa dependensi pada papan nyata', async () => {
    const foundationSize = sizes(catalog.foundation.content);
    const deptSizes = Object.fromEntries(Object.entries(catalog.departments).map(([k, v]) => [k, sizes(v.content)]));
    const roleSizes = Object.fromEntries(Object.entries(catalog.roles).map(([k, v]) => [k, sizes(v)]));
    const maxRole = Math.max(...Object.values(roleSizes).map((v) => v.chars));
    assert.ok(foundationSize.chars < 1600, 'fondasi ringkas');
    assert.ok(Math.max(...Object.values(deptSizes).map((v) => v.chars)) < 900, 'skill divisi ringkas');
    assert.ok(maxRole < 500, 'skill peran ringkas');
    console.log(`SIZE foundation ${foundationSize.chars} chars (~${foundationSize.tokensApprox} tokens)`);
    for (const [k, v] of Object.entries(deptSizes)) console.log(`SIZE dept:${k} ${v.chars} chars (~${v.tokensApprox} tokens)`);
    for (const [k, v] of Object.entries(roleSizes)) console.log(`SIZE role:${k} ${v.chars} chars (~${v.tokensApprox} tokens)`);
  });

  console.log(`\n=== HASIL TES SKILL: ${passed}/${passed + failed} lulus ===`);
  if (failed) process.exitCode = 1;
}

main().catch((err) => { console.error(err.stack || err); process.exitCode = 1; });
