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
      assert.ok(!systems.some((x) => x.includes('Spesialisasi proyek:')), 'tidak ada spesialisasi proyek pada tugas nonproyek');
    } finally { cleanupIsolatedStore(iso.dir); }
  });

  await test('ukuran skill terkendali dan papan sungguhan tetap kosong', async () => {
    const foundationSize = sizes(catalog.foundation.content);
    const deptSizes = Object.fromEntries(Object.entries(catalog.departments).map(([k, v]) => [k, sizes(v.content)]));
    const roleSizes = Object.fromEntries(Object.entries(catalog.roles).map(([k, v]) => [k, sizes(v)]));
    const maxRole = Math.max(...Object.values(roleSizes).map((v) => v.chars));
    assert.ok(foundationSize.chars < 1600, 'fondasi ringkas');
    assert.ok(Math.max(...Object.values(deptSizes).map((v) => v.chars)) < 900, 'skill divisi ringkas');
    assert.ok(maxRole < 500, 'skill peran ringkas');
    assert.ok(fs.existsSync(REAL_STATE));
    const state = JSON.parse(fs.readFileSync(REAL_STATE, 'utf8'));
    assert.equal((state.projects || []).length, 0);
    assert.equal((state.tasks || []).length, 0);
    console.log(`SIZE foundation ${foundationSize.chars} chars (~${foundationSize.tokensApprox} tokens)`);
    for (const [k, v] of Object.entries(deptSizes)) console.log(`SIZE dept:${k} ${v.chars} chars (~${v.tokensApprox} tokens)`);
    for (const [k, v] of Object.entries(roleSizes)) console.log(`SIZE role:${k} ${v.chars} chars (~${v.tokensApprox} tokens)`);
  });

  console.log(`\n=== HASIL TES SKILL: ${passed}/${passed + failed} lulus ===`);
  if (failed) process.exitCode = 1;
}

main().catch((err) => { console.error(err.stack || err); process.exitCode = 1; });
