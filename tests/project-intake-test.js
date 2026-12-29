'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { StateStore } = require('../lib/store');
const { LLMClient } = require('../lib/ollama');
const { Toolbox } = require('../lib/tools');
const { AgentEngine } = require('../lib/engine');
const { mapFixtureCoverage } = require('./helpers/project-spec-fixture');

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
          summary: 'Aplikasi todo web lengkap dengan frontend, backend sederhana, penyimpanan data, dan pengujian.',
          questions: ['Apakah perlu login pengguna?', 'Apa tenggatnya?'],
          assumptions: ['Versi awal tanpa login.', 'Tenggat fleksibel.'],
          divisions: [
            { dept: 'engineering', goal: 'Bangun aplikasi', tasks: [
              { id: 'T1', title: '[engineering] Implementasi todo app',
                description: 'Bangun aplikasi todo web lengkap: buat frontend form todo, backend sederhana dengan CRUD, dan penyimpanan data lokal.',
                dependsOn: [], doneCriteria: 'Fitur CRUD jalan dan data tersimpan.' }
            ]},
            { dept: 'qa', goal: 'Uji aplikasi', tasks: [
              { id: 'T2', title: '[qa] Uji todo app',
                description: 'Uji tambah/edit/hapus/selesai dan lakukan pengujian hasil aplikasi todo web.',
                dependsOn: ['T1'], doneCriteria: 'Kasus utama lulus.' }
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
      description: 'Buat proyek aplikasi todo web dengan frontend, backend sederhana, penyimpanan data, dan pengujian.',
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
    mapFixtureCoverage(engine, store, project.id);
    const confirmed = await engine.confirmProject(project.id, { confirm: true, acceptAssumptions: true });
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

  await test('dependsOn: B waits for A, then unblocks when A done', async () => {
    const { store } = makeStore();
    const llm = new LLMClient(store);
    llm.chat = async (messages) => {
      const sys = String(messages?.[0]?.content || '');
      if (sys.includes('rencana proyek')) {
        return JSON.stringify({
          summary: 'Bangun modul A lalu uji hasilnya pada tahap B.',
          questions: [], assumptions: [],
          divisions: [
            { dept: 'engineering', goal: 'A', tasks: [{ id: 'T1', title: 'Task A', description: 'Buat modul A dan hasilkan data awal.', dependsOn: [], doneCriteria: 'A selesai' }] },
            { dept: 'qa', goal: 'B', tasks: [{ id: 'T2', title: 'Task B', description: 'Uji hasil modul A setelah selesai.', dependsOn: ['T1'], doneCriteria: 'B selesai' }] }
          ],
          order: ['A','B'], risks: [], askConfirmation: true, agreement: 'ok'
        });
      }
      return '{"department":"engineering"}';
    };
    const tools = new Toolbox(store);
    const engine = new AgentEngine({ store, llm, tools });
    const res = await engine.createTask({ title: 'Bangun modul A lalu uji hasilnya', description: 'Buat modul A lalu uji hasilnya', mode: 'project' });
    mapFixtureCoverage(engine, store, res.id, (tasks) => tasks.find((task) => task.title === 'Task A'));
    const confirmed = await engine.confirmProject(res.id, { confirm: true, acceptAssumptions: true });
    const st = store.get();
    const a = st.tasks.find((t) => t.title === 'Task A');
    const b = st.tasks.find((t) => t.title === 'Task B');
    assert.ok(a && b);
    assert.equal(a.status, 'queued');
    assert.equal(b.status, 'blocked');
    assert.ok((b.dependsOnTaskIds || []).includes(a.id));
    assert.match(String(b.blockedReason || ''), /Menunggu tugas selesai/);

    // B must not run while A not done
    let ranB = false;
    const orig = engine.processTask.bind(engine);
    engine.processTask = async (id) => { if (id === b.id) ranB = true; return orig(id); };
    engine.refreshBlockedTasks();
    assert.equal(ranB, false);
    assert.equal(store.get().tasks.find((t)=>t.id===b.id).status, 'blocked');

    // Complete A, then B becomes queued
    store.update((s) => { const t=s.tasks.find((x)=>x.id===a.id); t.status='done'; t.completedAt=Date.now(); t.result='ok'; });
    // prevent actual LLM run of B; just confirm unblock
    engine.processTask = async () => {};
    engine.refreshBlockedTasks();
    const b2 = store.get().tasks.find((t)=>t.id===b.id);
    assert.equal(b2.status, 'queued');
  });

  await test('failed dependency marks dependent as failed and reported', async () => {
    const { store } = makeStore();
    const llm = new LLMClient(store);
    llm.chat = async (messages) => {
      const sys = String(messages?.[0]?.content || '');
      if (sys.includes('rencana proyek')) {
        return JSON.stringify({
          summary: 'Buat modul A lalu uji hasilnya; kegagalan pendahulu menghentikan uji.',
          questions: [], assumptions: [],
          divisions: [
            { dept: 'engineering', goal: 'A', tasks: [{ id: 'T1', title: 'Task A', description: 'Buat modul A dan hasilkan data awal.', dependsOn: [], doneCriteria: 'ok' }] },
            { dept: 'qa', goal: 'B', tasks: [{ id: 'T2', title: 'Task B', description: 'Uji hasil modul A setelah selesai.', dependsOn: ['T1'], doneCriteria: 'ok' }] }
          ],
          order: [], risks: [], askConfirmation: true, agreement: 'ok'
        });
      }
      return '{"department":"engineering"}';
    };
    const tools = new Toolbox(store);
    const engine = new AgentEngine({ store, llm, tools });
    const res = await engine.createTask({ title: 'Buat modul A lalu uji hasilnya', description: 'Buat modul A lalu uji hasilnya', mode: 'project' });
    mapFixtureCoverage(engine, store, res.id, (tasks) => tasks.find((task) => task.title === 'Task A'));
    await engine.confirmProject(res.id, { confirm: true, acceptAssumptions: true });
    const a = store.get().tasks.find((t)=>t.title==='Task A');
    store.update((s)=>{ const t=s.tasks.find((x)=>x.id===a.id); t.status='failed'; t.result='boom'; t.completedAt=Date.now(); });
    engine.processTask = async () => {};
    engine.refreshBlockedTasks();
    const b = store.get().tasks.find((t)=>t.title==='Task B');
    assert.equal(b.status, 'failed');
    assert.match(String(b.result||''), /pendahulu gagal/);
  });

  await test('delegation subtask is recorded in project and summary waits for it', async () => {
    const { store } = makeStore();
    const llm = new LLMClient(store);
    let phase = 0;
    llm.chat = async (messages) => {
      const sys = String(messages?.[0]?.content || '');
      if (sys.includes('rencana proyek')) {
        return JSON.stringify({
          summary: 'Bangun modul utama lalu delegasikan pemeriksaan detail.',
          questions: [], assumptions: [],
          divisions: [
            { dept: 'engineering', goal: 'Kerja', tasks: [
              { id: 'T1', title: 'Task Utama', description: 'Bangun modul utama dan siapkan pemeriksaan detail untuk didelegasikan.', dependsOn: [], doneCriteria: 'modul utama tercatat di modul-utama.md' },
            ] },
            { dept: 'qa', goal: 'Verifikasi', tasks: [
              { id: 'T2', title: 'Verifikasi modul utama', description: 'Periksa hasil modul utama dan bukti pemeriksaan detail.', dependsOn: ['T1'], doneCriteria: 'ok' },
            ] },
          ],
          order: [], risks: [], askConfirmation: true, agreement: 'ok'
        });
      }
      if (sys.includes('Quality Assurance reviewer')) {
        return JSON.stringify({ approved: true, catatan: 'ok' });
      }
      if (sys.includes('laporan akhir proyek')) {
        return 'Ringkasan akhir: semua selesai termasuk subtask ok.';
      }
      if (sys.includes('REFLEKSI SINGKAT')) {
        return JSON.stringify({ pelajaran: ['Catat dependensi dengan jelas.'] });
      }
      // main agent: first delegate, then final
      phase++;
      if (phase === 1) {
        return JSON.stringify({ tool: 'delegate', args: { title: 'Subtask QA', description: 'cek detail', department: 'engineering' } });
      }
      if (phase === 2) {
        return JSON.stringify({ final: 'Selesai delegasi.' });
      }
      return JSON.stringify({ final: 'ok' });
    };
    const tools = new Toolbox(store);
    store.update((s) => { s.settings.allowWrite = true; });
    // prevent real tool side effects; delegate is handled by engine special-case
    const engine = new AgentEngine({ store, llm, tools });

    const res = await engine.createTask({ title: 'Bangun modul utama lalu delegasi pemeriksaan detail', description: 'Bangun modul utama dan delegasikan pemeriksaan detail.', mode: 'project' });
    mapFixtureCoverage(engine, store, res.id, (tasks) => tasks.find((task) => task.title === 'Task Utama'));
    await engine.confirmProject(res.id, { confirm: true, acceptAssumptions: true });
    const main = store.get().tasks.find((t)=>t.title==='Task Utama');
    assert.ok(main);

    // Bukti nyata untuk gerbang Tahap 4 (file di workspace + langkah tool).
    const w = await tools.execute('write_file', { path: 'modul-utama.md', content: '# Modul Utama\nModul utama dan rencana pemeriksaan detail sudah dicatat.\n' }, { agentId: main.assignedTo });
    assert.equal(w.ok, true, w.output);
    store.update((s) => {
      const t = s.tasks.find((x) => x.id === main.id);
      t.steps = [{ at: Date.now(), tool: 'write_file', args: { path: 'modul-utama.md' }, ok: true, output: w.output, file: w.file }];
    });
    await engine.processTask(main.id);

    const st = store.get();
    const project = st.projects.find((p)=>p.id===res.id);
    const subs = st.tasks.filter((t)=>t.parentId===main.id);
    assert.equal(subs.length, 1);
    assert.equal(subs[0].projectId, res.id);
    assert.ok(project.taskIds.includes(subs[0].id), 'subtask recorded in project');

    // main done, subtask still queued -> project not done
    const mainAfter = st.tasks.find((t)=>t.id===main.id);
    assert.equal(mainAfter.status, 'done');
    const projAfter = st.projects.find((p)=>p.id===res.id);
    assert.notEqual(projAfter.status, 'done');

    // complete subtask + QA verifikasi bukti, lalu finalize
    store.update((s)=>{
      const t=s.tasks.find((x)=>x.id===subs[0].id); t.status='done'; t.result='subtask ok'; t.completedAt=Date.now();
      const qaT=(s.tasks||[]).find((x)=>x.projectId===res.id && x.department==='qa');
      if (qaT) { qaT.status='done'; qaT.completedAt=Date.now(); qaT.review={ approved: true, qaEvidence: { status: 'verified' } }; }
    });
    engine.processTask = async () => {};
    engine.refreshBlockedTasks();
    await engine.summarizeProject(res.id);
    const projDone = store.get().projects.find((p)=>p.id===res.id);
    assert.equal(projDone.status, 'done');
    assert.match(String(projDone.report||''), /subtask ok/);
  });

  await test('feedback after executing becomes a revision and replans same project', async () => {
    const { store } = makeStore();
    const llm = new LLMClient(store);
    llm.chat = async (messages) => {
      const sys = String(messages?.[0]?.content || '');
      if (sys.includes('rencana proyek')) {
        return JSON.stringify({
          summary: 'Bangun modul eksekusi lalu verifikasi hasilnya.',
          questions: [], assumptions: [],
          divisions: [
            { dept: 'engineering', goal: 'g', tasks: [{ id: 'T1', title: 'Modul eksekusi', description: 'Bangun modul eksekusi dan siapkan hasil untuk verifikasi.', dependsOn: [], doneCriteria: 'ok' }] },
            { dept: 'qa', goal: 'Verifikasi', tasks: [{ id: 'T2', title: 'Verifikasi hasil', description: 'Periksa bukti hasil modul eksekusi.', dependsOn: ['T1'], doneCriteria: 'ok' }] },
          ],
          order: [], risks: [], askConfirmation: true, agreement: 'ok',
        });
      }
      return '{"department":"engineering"}';
    };
    const tools = new Toolbox(store);
    const engine = new AgentEngine({ store, llm, tools });
    const res = await engine.createTask({ title: 'Bangun modul eksekusi lalu verifikasi hasil', description: 'Bangun modul eksekusi dan verifikasi hasilnya', mode: 'project' });
    mapFixtureCoverage(engine, store, res.id);
    await engine.confirmProject(res.id, { confirm: true, acceptAssumptions: true });
    const before = store.get().projects.find((p)=>p.id===res.id);
    const taskBeforeRevision = store.get().tasks.find((task) => task.projectId === res.id);
    assert.equal(before.status, 'executing');
    const revised = await engine.confirmProject(res.id, { confirm: false, feedback: 'ubah rencana' });
    const after = store.get().projects.find((p)=>p.id===res.id);
    assert.equal(revised.id, res.id, 'revisi tetap pada proyek yang sama');
    assert.equal(after.status, 'waiting_confirm');
    assert.deepEqual(after.feedback || [], ['ubah rencana']);
    assert.equal(after.revisions.length, 1);
    assert.equal((after.taskIds || []).length, (before.taskIds || []).length);
    const preserved = store.get().tasks.find((task) => task.id === taskBeforeRevision.id);
    assert.notEqual(preserved.status, 'stale', 'task yang masih memetakan requirement aktif dipertahankan');
    assert.equal(preserved.specVersion, after.currentSpecVersion, 'task valid direbase ke versi spec baru');
  });
}

main().catch((e) => { console.error(e); process.exit(1); });
