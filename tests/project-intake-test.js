'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { StateStore } = require('../lib/store');
const { LLMClient } = require('../lib/ollama');
const { Toolbox } = require('../lib/tools');
const { AgentEngine } = require('../lib/engine');

async function test(name, fn) {
  try {
    await fn();
    console.log('OK  -', name);
  } catch (err) {
    console.error('FAIL-', name);
    console.error(err && err.stack || err);
    process.exitCode = 1;
  }
}

function makeStore() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-proj-'));
  const dataDir = path.join(root, 'data');
  const workspace = path.join(root, 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  const store = new StateStore({ dataDir, workspace, root });
  store.load();
  // keep isolated and deterministic
  store.update((s) => {
    s.settings.autoRun = false;
    s.settings.allowWrite = false;
    s.settings.allowShell = false;
    s.settings.llmProvider = 'openai';
    s.settings.model = 'mock/model';
    s.settings.fallbackModels = [];
  });
  return { store, root };
}

async function main() {
  await test('small task uses direct route (no project)', async () => {
    const { store } = makeStore();
    const llm = new LLMClient(store);
    // classification should be keyword-based for this case, but mock just in case
    llm.chat = async () => '{"department":"ops"}';
    const tools = new Toolbox(store);
    const engine = new AgentEngine({ store, llm, tools });
    const res = await engine.createTask({ title: 'Cek status', description: 'cek status server', priority: 'normal' });
    assert.equal(res.mode, undefined);
    assert.ok(res.id);
    assert.equal(res.status, 'queued');
    assert.ok(res.assignedTo);
    const st = store.get();
    assert.equal((st.projects || []).length, 0);
    assert.equal(st.tasks.length, 1);
  });

  await test('big project goes to Nova planning, then confirm creates division tasks', async () => {
    const { store } = makeStore();
    const llm = new LLMClient(store);
    llm.chat = async (messages) => {
      const sys = String(messages?.[0]?.content || '');
      if (sys.includes('rencana proyek')) {
        return JSON.stringify({
          summary: 'Aplikasi todo sederhana dengan web UI.',
          questions: ['Apakah perlu login pengguna?', 'Apa tenggatnya?'],
          assumptions: ['Versi awal tanpa login.', 'Tenggat fleksibel.'],
          divisions: [
            { dept: 'engineering', goal: 'Bangun aplikasi', tasks: [
              { title: '[engineering] Implementasi todo app', description: 'Buat struktur app, CRUD todo, simpan data lokal.', dependsOn: [], doneCriteria: 'Fitur CRUD jalan.' }
            ]},
            { dept: 'qa', goal: 'Uji aplikasi', tasks: [
              { title: '[qa] Uji todo app', description: 'Uji tambah/edit/hapus/selesai.', dependsOn: ['[engineering] Implementasi todo app'], doneCriteria: 'Kasus utama lulus.' }
            ]}
          ],
          order: ['Engineering implementasi', 'QA uji'],
          risks: ['Scope creep'],
          askConfirmation: true,
          agreement: 'Rencana siap dikonfirmasi.'
        });
      }
      // classification fallback
      return '{"department":"research"}';
    };
    const tools = new Toolbox(store);
    const engine = new AgentEngine({ store, llm, tools });

    const res = await engine.createTask({
      title: 'Bangun aplikasi todo web lengkap',
      description: 'Buat proyek aplikasi todo web dengan frontend, backend sederhana, penyimpanan data, dan pengujian. Ini proyek multi divisi.',
      mode: 'project',
    });

    assert.equal(res.mode, 'project');
    assert.ok(String(res.id).startsWith('proj'));
    const st1 = store.get();
    assert.equal(st1.projects.length, 1);
    assert.equal(st1.tasks.length, 0, 'no division tasks before confirmation');
    const project = st1.projects[0];
    assert.equal(project.status, 'waiting_confirm');
    assert.ok(project.planText.includes('MENUNGGU KONFIRMASI USER'));
    assert.ok(Array.isArray(project.plan?.divisions));
    assert.equal(project.plan.divisions.length, 2);

    // confirm
    const confirmed = await engine.confirmProject(project.id, { confirm: true });
    assert.equal(confirmed.status, 'executing');
    assert.ok((confirmed.taskIds || []).length >= 2);

    const st2 = store.get();
    // only engineering+qa tasks created
    const projTasks = st2.tasks.filter((t) => t.projectId === project.id);
    assert.equal(projTasks.length, 2);
    const depts = projTasks.map((t) => t.department).sort();
    assert.deepEqual(depts, ['engineering', 'qa']);
    // assigned to heads
    for (const t of projTasks) {
      const a = st2.agents.find((x) => x.id === t.assignedTo);
      assert.ok(a, 'assignee exists');
      const dept = st2.departments[t.department];
      assert.equal(a.id, dept.headId, `task ${t.department} should go to head`);
    }
  });

  await test('feedback replans without creating tasks', async () => {
    const { store } = makeStore();
    const llm = new LLMClient(store);
    let planCalls = 0;
    llm.chat = async () => {
      planCalls++;
      return JSON.stringify({
        summary: 'Rencana versi ' + planCalls,
        questions: [],
        assumptions: ['a'],
        divisions: [{ dept: 'engineering', goal: 'g', tasks: [{ title: 't', description: 'd', dependsOn: [], doneCriteria: 'ok' }] }],
        order: [], risks: [], askConfirmation: true, agreement: 'ok'
      });
    };
    const tools = new Toolbox(store);
    const engine = new AgentEngine({ store, llm, tools });
    const res = await engine.createTask({ title: 'Proyek besar', description: 'bangun sistem aplikasi lengkap dengan banyak fitur modul dashboard login database', mode: 'project' });
    const beforeTasks = store.get().tasks.length;
    const p = await engine.confirmProject(res.id, { confirm: false, feedback: 'Tolong tambahkan QA.' });
    assert.equal(p.status, 'waiting_confirm');
    assert.equal(store.get().tasks.length, beforeTasks);
    assert.ok((p.feedback || []).length === 1);
  });
}

main().catch((e) => { console.error(e); process.exit(1); });
