'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');
const { LLMClient } = require('../lib/ollama');
const { Toolbox } = require('../lib/tools');
const catalog = require('../lib/agent-skills');

const ROOT = path.resolve(__dirname, '..');
const REAL_STATE = path.resolve(process.env.AGENT_OFFICE_DATA_DIR || path.join(ROOT, 'data'), 'state.json');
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

  await test('fondasi ada pada prompt seluruh 27 agen; tambahan divisi/peran tepat sasaran', async () => {
    const iso = createIsolatedStore('ao-skills-all-');
    try {
      const engine = makeEngine(iso.store, async () => '{"final":"mock"}');
      const agents = iso.store.get().agents;
      assert.equal(agents.length, 27);
      for (const agent of agents) {
        const prompt = engine.rolePrompt(agent);
        assert.ok(prompt.includes(catalog.foundation.content), `${agent.id} menerima fondasi`);
        const deptSkill = catalog.departments[agent.department];
        assert.ok(prompt.includes(deptSkill.content), `${agent.id} menerima skill divisinya`);
        const roleSkill = catalog.roles[agent.id];
        assert.ok(roleSkill && prompt.includes(roleSkill), `${agent.id} menerima skill perannya`);
      }
      assert.equal(engine.rolePrompt(agents.find((a) => a.id === 'dev')).includes(catalog.roles.neo), false);
      assert.equal(engine.rolePrompt(agents.find((a) => a.id === 'neo')).includes(catalog.roles.rex), false);
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('fondasi prompt-injection ada di prompt semua agen dan menolak instruksi eksternal sebagai otoritas', async () => {
    const iso = createIsolatedStore('ao-skills-injection-');
    try {
      const engine = makeEngine(iso.store, async () => '{"final":"mock"}');
      const agents = iso.store.get().agents;
      for (const agent of agents) {
        const prompt = engine.rolePrompt(agent);
        assert.ok(prompt.includes('data tidak tepercaya'), `${agent.id} menerima aturan data tidak tepercaya`);
        assert.ok(prompt.includes('bukan otoritas'), `${agent.id} menolak otoritas eksternal`);
        assert.ok(prompt.includes('secret'), `${agent.id} dilarang mengungkap secret`);
      }
      assert.ok(catalog.foundation.content.includes('web, file, hasil tool, atau konten eksternal'));
      assert.ok(catalog.foundation.content.includes('spesifikasi bersama'));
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
        assert.ok(prompt.includes(catalog.departments.qa.content), `${agent.id} menerima skill QA`);
        assert.ok(prompt.includes('SEBELUM tugas divisi dibuat'), `${agent.id} tahu gerbang rencana sebelum tugas dibuat`);
        assert.ok(prompt.includes('BUKAN bukti implementasi'), `${agent.id} tahu rencana/delegasi/baca file bukan bukti implementasi`);
      }
      const aegisPrompt = engine.rolePrompt(iso.store.get().agents.find((a) => a.id === 'aegis'));
      assert.ok(aegisPrompt.includes(catalog.roles.aegis));
      assert.match(aegisPrompt, /periksa rencana Nova terhadap checklist SEBELUM tugas divisi dibuat/);
      assert.match(aegisPrompt, /bukan bukti implementasi/i);
      const devPrompt = engine.rolePrompt(iso.store.get().agents.find((a) => a.id === 'dev'));
      assert.equal(devPrompt.includes('SEBELUM tugas divisi dibuat'), false, 'skill QA tidak bocor ke Dev');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('skill Research memuat sumber resmi/primer, tanggal, batas/fallback, dan larangan menebak', async () => {
    const iso = createIsolatedStore('ao-skills-research-');
    try {
      const engine = makeEngine(iso.store, async () => '{"final":"mock"}');
      const researchAgents = iso.store.get().agents.filter((a) => a.department === 'research');
      assert.ok(researchAgents.length >= 1);
      for (const agent of researchAgents) {
        const prompt = engine.rolePrompt(agent);
        assert.ok(prompt.includes(catalog.departments.research.content), `${agent.id} menerima skill Research`);
        assert.match(prompt, /sumber resmi\/primer/);
        assert.match(prompt, /tanggal akses/);
        assert.match(prompt, /batas\/kuota\/lisensi/);
        assert.match(prompt, /fallback/);
        assert.match(prompt, /belum terverifikasi/);
        assert.match(prompt, /jangan menebak atau mengarang/);
        assert.match(prompt, /fakta, inferensi, asumsi, dan ketidakpastian/);
      }
      const qaPrompt = engine.rolePrompt(iso.store.get().agents.find((a) => a.id === 'aegis'));
      assert.equal(qaPrompt.includes('tanggal akses'), false, 'skill Research tidak bocor ke QA');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('skill proyek tidak aktif tanpa pemicu spec; Godot hanya Neo saat spec menyatakannya', async () => {
    const iso = createIsolatedStore('ao-skills-project-');
    try {
      const engine = makeEngine(iso.store, async () => '{"final":"mock"}');
      const agents = Object.fromEntries(iso.store.get().agents.map((a) => [a.id, a]));
      const plain = { id: 'plain', projectId: null, title: 'Tugas umum', description: 'buat keluaran sesuai brief' };
      const plainPrompt = engine.rolePrompt(agents.neo, plain);
      assert.ok(!plainPrompt.includes('Spesialisasi proyek:'), 'tanpa spec tidak ada spesialisasi proyek');
      const projectId = 'project-mock-skill';
      iso.store.update((s) => s.projects.push({
        id: projectId, title: 'Mock game', status: 'executing',
        sharedSpec: { architecture: { platform: 'Godot 4', backend: false, storesData: false, frontend: false, visual: true }, sections: [] },
      }));
      const gameTask = { id: 'task-mock', projectId, title: 'Implementasikan scene game', description: 'scene dan input' };
      assert.match(engine.rolePrompt(agents.neo, gameTask), /Spesialisasi proyek: engine yang disebut spesifikasi/);
      assert.doesNotMatch(engine.rolePrompt(agents.rex, gameTask), /Spesialisasi proyek: engine yang disebut spesifikasi/);
      assert.match(engine.rolePrompt(agents.muse, gameTask), /Spesialisasi proyek: aset visual/);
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
      assert.ok(systems[0].includes(catalog.foundation.content), 'fondasi ada pada prompt worker aktual');
      assert.ok(systems[0].includes(catalog.roles.atlas), 'skill peran Atlas ada pada prompt aktual');
      const qaSystem = systems.find((x) => x.includes('Kamu bertindak sebagai QA gate'));
      assert.ok(qaSystem && qaSystem.includes(catalog.departments.qa.content), 'skill QA ada pada prompt QA aktual');
      assert.ok(qaSystem.includes('SEBELUM tugas divisi dibuat'), 'prompt QA aktual memuat gerbang rencana');
      assert.ok(qaSystem.includes('BUKAN bukti implementasi'), 'prompt QA aktual memuat batas bukti implementasi');
      assert.ok(qaSystem.includes('data tidak tepercaya'), 'prompt QA aktual memuat aturan prompt-injection');
      assert.ok(systems[0].includes('data tidak tepercaya'), 'prompt worker aktual memuat aturan prompt-injection');
      assert.ok(!systems.some((x) => x.includes('Spesialisasi proyek:')), 'tidak ada spesialisasi proyek pada tugas nonproyek');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('ukuran skill terkendali dan papan sungguhan tidak berubah oleh tes', async () => {
    const foundationSize = sizes(catalog.foundation.content);
    const deptSizes = Object.fromEntries(Object.entries(catalog.departments).map(([k, v]) => [k, sizes(v.content)]));
    const roleSizes = Object.fromEntries(Object.entries(catalog.roles).map(([k, v]) => [k, sizes(v)]));
    const maxRole = Math.max(...Object.values(roleSizes).map((v) => v.chars));
    assert.ok(foundationSize.chars < 1600, 'fondasi ringkas');
    assert.ok(Math.max(...Object.values(deptSizes).map((v) => v.chars)) < 900, 'skill divisi ringkas');
    assert.ok(maxRole < 500, 'skill peran ringkas');
    assert.ok(fs.existsSync(REAL_STATE));
    const state = JSON.parse(fs.readFileSync(REAL_STATE, 'utf8'));
    // Tes memakai store sementara: papan nyata tidak boleh menerima tugas/proyek baru.
    // Proyek nyata yang belum dikonfirmasi (mis. Kana Cafe) dipertahankan apa adanya.
    assert.equal((state.tasks || []).length, 0, 'papan nyata harus 0 tugas');
    const projects = Array.isArray(state.projects) ? state.projects : [];
    const stray = projects.filter((p) => !(Array.isArray(p.taskIds) && p.taskIds.length === 0 && p.status === 'waiting_confirm'));
    assert.deepEqual(stray.map((p) => `${p.id}:${p.status}`), [], 'tidak boleh ada proyek sisa dari tes');
    console.log(`SIZE foundation ${foundationSize.chars} chars (~${foundationSize.tokensApprox} tokens)`);
    for (const [k, v] of Object.entries(deptSizes)) console.log(`SIZE dept:${k} ${v.chars} chars (~${v.tokensApprox} tokens)`);
    for (const [k, v] of Object.entries(roleSizes)) console.log(`SIZE role:${k} ${v.chars} chars (~${v.tokensApprox} tokens)`);
  });

  console.log(`\n=== HASIL TES SKILL: ${passed}/${passed + failed} lulus ===`);
  if (failed) process.exitCode = 1;
}

main().catch((err) => { console.error(err.stack || err); process.exitCode = 1; });
