'use strict';

const fs = require('node:fs');

const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');
const { mapFixtureCoverage } = require('./helpers/project-spec-fixture');
const { LLMClient } = require('../lib/ollama');
const { Toolbox } = require('../lib/tools');
const { scanStaged } = require('../scripts/scan-staged-secrets');
const { preflight, reportHits } = require('../scripts/safe-push');

function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }

function makeStore(prefix) {
  const { dir, store } = createIsolatedStore(prefix);
  store.update((s) => {
    s.settings.autoRun = false;
    s.settings.maxToolRounds = 1;
    s.settings.llmMinIntervalMs = 0;
  });
  return { dir, store };
}

function makeEngine(store, llm) {
  const tools = new Toolbox(store);
  const engine = new AgentEngine({ store, llm, tools });
  return { engine, tools };
}

function isQaPrompt(sys) {
  return /QA gate|Quality Assurance reviewer/i.test(sys);
}
function isHeadReviewPrompt(sys) {
  return /kepala divisi\. Periksa hasil sub-tugas/i.test(sys);
}

async function testQARejectThenRevise() {
  const { dir, store } = makeStore('ao-audit-qa-revise-');
  try {
    const llm = new LLMClient(store);
    let qaCalls = 0;
    llm.chat = async (messages) => {
      const sys = String(messages?.[0]?.content || '');
      if (isQaPrompt(sys)) {
        qaCalls++;
        if (qaCalls === 1) return JSON.stringify({ approved: false, note: 'Hasil kurang lengkap.' });
        return JSON.stringify({ approved: true, note: 'Sudah diperbaiki.' });
      }
      if (isHeadReviewPrompt(sys)) return JSON.stringify({ approved: true, note: 'ok' });
      if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
      return JSON.stringify({ final: qaCalls === 0 ? 'Jawaban awal' : 'Jawaban revisi lengkap' });
    };
    const { engine, tools } = makeEngine(store, llm);
    store.update((s) => { s.settings.allowWrite = true; });
    const task = await engine.createTask({ title: 'Tugas QA', description: 'Tulis jawaban lengkap ke jawaban.md.\nKriteria selesai: jawaban.md berisi jawaban lengkap', department: 'engineering', _bypassProjectIntake: true, _skipAutoRun: true });
    const w = await tools.execute('write_file', { path: 'jawaban.md', content: '# Jawaban lengkap\nLangkah pertama dicatat, kemudian diperiksa ulang sebelum diserahkan.\n' }, { agentId: task.assignedTo });
    assert(w.ok, w.output);
    store.update((s) => {
      const t = s.tasks.find((x) => x.id === task.id);
      t.steps = [{ at: Date.now(), tool: 'write_file', args: { path: 'jawaban.md' }, ok: true, output: w.output, file: w.file }];
    });

    await engine.processTask(task.id);
    let t = store.get().tasks.find((x) => x.id === task.id);
    assert(t.status === 'queued', 'setelah QA menolak pertama, task harus queued untuk revisi, aktual=' + t.status);
    assert((t.revisions || 0) === 1, 'revisi harus tercatat 1');
    assert(t.review && t.review.approved === false, 'review pertama harus ditolak');
    assert(/Perbaikan dari QA/.test(String(t.description || '')), 'deskripsi memuat catatan perbaikan QA');

    // Jalankan lagi (revisi)
    await engine.processTask(task.id);
    t = store.get().tasks.find((x) => x.id === task.id);
    assert(t.status === 'done', 'setelah revisi lolos QA harus done, aktual=' + t.status);
    assert(t.review && t.review.approved === true, 'review akhir harus approved');
    assert(qaCalls === 2, 'QA dipanggil 2x (tolak lalu terima), aktual=' + qaCalls);
  } finally { cleanupIsolatedStore(dir); }
}

async function testQaOfflineRecorded() {
  const { dir, store } = makeStore('ao-audit-qa-offline-');
  try {
    const llm = new LLMClient(store);
    llm.chat = async (messages) => {
      const sys = String(messages?.[0]?.content || '');
      if (isQaPrompt(sys)) throw new Error('QA provider down');
      if (isHeadReviewPrompt(sys)) throw new Error('head provider down');
      if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
      return JSON.stringify({ final: 'Jawaban agen.' });
    };
    const { engine } = makeEngine(store, llm);
    const task = await engine.createTask({ title: 'Tugas QA offline', description: 'uji QA offline', department: 'engineering', _bypassProjectIntake: true, _skipAutoRun: true });
    await engine.processTask(task.id);
    const t = store.get().tasks.find((x) => x.id === task.id);
    assert(t.status === 'waiting_review', 'QA offline tidak boleh DONE, aktual=' + t.status);
    assert(t.qaOffline === true, 'flag qaOffline harus true');
    assert(t.review && t.review.qaOffline === true, 'review mencatat qaOffline');
    assert(t.review && t.review.approved === false, 'QA offline tidak approved');
    assert(/QA OFFLINE/i.test(String(t.review.note || '')), 'catatan QA offline jelas: ' + t.review.note);
  } finally { cleanupIsolatedStore(dir); }
}

async function testEscalateAfterRevisionLimit() {
  const { dir, store } = makeStore('ao-audit-escalate-');
  try {
    const llm = new LLMClient(store);
    llm.chat = async (messages) => {
      const sys = String(messages?.[0]?.content || '');
      if (isQaPrompt(sys)) return JSON.stringify({ approved: false, note: 'Masih salah.' });
      if (isHeadReviewPrompt(sys)) return JSON.stringify({ approved: false, note: 'Belum layak.' });
      if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
      return JSON.stringify({ final: 'Jawaban belum benar' });
    };
    const { engine } = makeEngine(store, llm);
    // Batas aman revisi QA berulang: agen yang sama merevisi beberapa kali dulu,
    // eskalasi hanya setelah batas aman tercapai (bukan setelah 1x tolak -> STUCK).
    store.update((s) => { s.settings.qaMaxRevisions = 2; });
    const task = await engine.createTask({ title: 'Tugas Eskalasi', description: 'uji eskalasi', department: 'engineering', _bypassProjectIntake: true, _skipAutoRun: true });
    const owner = task.assignedTo;

    await engine.processTask(task.id);
    let t = store.get().tasks.find((x) => x.id === task.id);
    assert(t.status === 'queued', 'reject pertama -> queued (revisi ke agen yang sama), aktual=' + t.status);
    assert(t.assignedTo === owner, 'revisi kembali ke agen yang sama (assignedTo tidak berubah)');
    assert(t.projectId === task.projectId, 'tidak membuat proyek/tugas baru');

    await engine.processTask(task.id);
    t = store.get().tasks.find((x) => x.id === task.id);
    assert(t.status === 'queued', 'revisi kedua masih queued (belum langsung STUCK), aktual=' + t.status);
    assert(t.assignedTo === owner, 'agen yang sama terus merevisi');
    assert(t.revisions === 2, 'revisi tercatat 2x, aktual=' + t.revisions);

    await engine.processTask(task.id);
    t = store.get().tasks.find((x) => x.id === task.id);
    assert(t.status === 'escalated', 'setelah batas aman revisi tercapai baru escalated, aktual=' + t.status);
    assert(t.review && t.review.approved === false, 'review harus ditolak');
    assert(/Eskalasi QA/.test(String(t.result || '')), 'hasil mencatat eskalasi QA');
    assert(t.escalatedTo, 'escalatedTo terisi (kepala divisi/Nova)');
  } finally { cleanupIsolatedStore(dir); }
}

async function testUnknownDependencyWarning() {
  const { dir, store } = makeStore('ao-audit-depwarn-');
  try {
    const llm = new LLMClient(store);
    llm.chat = async (messages) => {
      const sys = String(messages?.[0]?.content || '');
      if (/rencana proyek/i.test(sys)) {
        return JSON.stringify({
          summary: 'Buat modul A lalu uji hasilnya pada tahap berikutnya.',
          questions: [], assumptions: [], risks: [], order: [], askConfirmation: true, agreement: 'ok',
          divisions: [{
            dept: 'engineering', goal: 'Bangun modul A', tasks: [
              { id: 'T1', title: 'Task A', description: 'Buat modul A dan hasilkan data awal.', dependsOn: [], doneCriteria: 'ok' },
              { id: 'T2', title: 'Task B', description: 'Siapkan hasil modul A untuk pengujian.', dependsOn: ['T1', 'TIDAK_ADA'], doneCriteria: 'ok' },
            ],
          }, {
            dept: 'qa', goal: 'Verifikasi', tasks: [
              { id: 'T3', title: 'Verifikasi hasil modul', description: 'Periksa bukti hasil modul A.', dependsOn: ['T1', 'T2'], doneCriteria: 'ok' },
            ],
          }],
        });
      }
      if (isQaPrompt(sys)) return JSON.stringify({ approved: true, note: 'ok' });
      if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
      return JSON.stringify({ department: 'engineering' });
    };
    const { engine } = makeEngine(store, llm);
    const res = await engine.createTask({
      title: 'Bangun modul A lalu uji hasilnya',
      description: 'Buat modul A lalu uji hasilnya',
      mode: 'project',
    });
    const projectId = res.id;

    // Rencana harus sudah menampilkan peringatan
    const planProj = store.get().projects.find((x) => x.id === projectId);
    assert(/TIDAK_ADA/.test(String(planProj.planText || '')), 'planText memuat peringatan dependensi tak dikenal');
    assert((planProj.warnings || []).some((w) => /TIDAK_ADA/.test(w)), 'project.warnings memuat peringatan saat perencanaan');

    // Semantik baru: dependensi bukan planId resmi adalah warning rencana yang
    // belum ditangani dan MEMBLOKIR QA + konfirmasi (tidak bisa dilewati asumsi).
    mapFixtureCoverage(engine, store, projectId);
    let confirmError = null;
    try { await engine.confirmProject(projectId, { confirm: true, acceptAssumptions: true }); }
    catch (err) { confirmError = err; }
    assert(confirmError && /TIDAK_ADA/.test(confirmError.message), 'warning dependensi tak dikenal memblokir konfirmasi walau acceptAssumptions=true');
    assert(store.get().tasks.filter((t) => t.projectId === projectId).length === 0, 'tugas divisi belum dibuat saat warning belum ditangani');
    const p = store.get().projects.find((x) => x.id === projectId);
    assert(/Peringatan rencana belum ditangani/.test((p.planQa?.shortfalls || []).map((s) => s.reason).join(' | ')), 'QA mencatat warning rencana sebagai kekurangan struktural');
  } finally { cleanupIsolatedStore(dir); }
}

async function testSummaryNotDouble() {
  const { dir, store } = makeStore('ao-audit-sum-');
  try {
    const llm = new LLMClient(store);
    let summaryCalls = 0;
    llm.chat = async (messages) => {
      const sys = String(messages?.[0]?.content || '');
      if (/rencana proyek/i.test(sys)) {
        return JSON.stringify({
          summary: 'Buat laporan ringkasan ganda lalu verifikasi hasilnya.',
          questions: [], assumptions: [], risks: [], order: [], askConfirmation: true, agreement: 'ok',
          divisions: [
            { dept: 'engineering', goal: 'Buat laporan', tasks: [
              { id: 'T1', title: 'Task A', description: 'Buat laporan ringkasan ganda dan hasilkan berkas akhir.', dependsOn: [], doneCriteria: 'ok' },
            ] },
            { dept: 'qa', goal: 'Verifikasi', tasks: [
              { id: 'T2', title: 'Verifikasi ringkasan', description: 'Periksa berkas laporan ringkasan ganda.', dependsOn: ['T1'], doneCriteria: 'ok' },
            ] },
          ],
        });
      }
      if (isQaPrompt(sys)) return JSON.stringify({ approved: true, note: 'ok' });
      if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
      if (/laporan akhir proyek/i.test(sys)) { summaryCalls++; return 'Laporan akhir ringkas.'; }
      return JSON.stringify({ department: 'engineering' });
    };
    const { engine } = makeEngine(store, llm);
    const res = await engine.createTask({
      title: 'Buat laporan ringkasan ganda lalu verifikasi hasilnya',
      description: 'Buat laporan ringkasan ganda dan verifikasi hasilnya',
      mode: 'project',
    });
    mapFixtureCoverage(engine, store, res.id);
    await engine.confirmProject(res.id, { confirm: true, acceptAssumptions: true });
    const t = store.get().tasks.find((x) => x.title === 'Task A');
    const reportBody = [
      '# Laporan Ringkasan Ganda',
      '',
      'Pekerjaan dibagi menjadi tahap penulisan dan tahap verifikasi.',
      'Setiap tahap mencatat berkas nyata serta pemeriksaan hasil sebelum ditutup.',
      'Ringkasan akhir hanya diterbitkan sekali agar tidak terjadi duplikasi laporan.',
    ].join('\n');
    fs.writeFileSync(require('node:path').join(store.WORKSPACE, 'laporan.md'), reportBody);
    store.update((s) => {
      const tt = s.tasks.find((x) => x.id === t.id);
      tt.status = 'done'; tt.result = 'laporan.md selesai'; tt.completedAt = Date.now();
      tt.steps = [{ at: Date.now(), tool: 'write_file', args: { path: 'laporan.md' }, ok: true, output: 'laporan.md ditulis', file: { path: 'laporan.md', bytes: Buffer.byteLength(reportBody) } }];
      const qaT = (s.tasks || []).find((x) => x.projectId === res.id && x.department === 'qa');
      if (qaT) { qaT.status = 'done'; qaT.completedAt = Date.now(); qaT.review = { approved: true, qaEvidence: { status: 'verified' } }; }
    });
    await engine.reviewTask(t.id, t.assignedTo, 'laporan.md selesai');

    // Panggil bersamaan -> penjaga harus mencegah ringkasan ganda
    await Promise.all([
      engine.summarizeProject(res.id),
      engine.summarizeProject(res.id),
      engine.summarizeProject(res.id),
    ]);
    const p = store.get().projects.find((x) => x.id === res.id);
    assert(p.status === 'done', 'project harus done, aktual=' + p.status);
    assert(summaryCalls === 1, 'ringkasan akhir tidak boleh terpanggil ganda, aktual=' + summaryCalls);

    // Panggil lagi setelah done -> tidak boleh memanggil LLM lagi
    await engine.summarizeProject(res.id);
    assert(summaryCalls === 1, 'setelah done, summarizeProject tidak memanggil LLM lagi');
  } finally { cleanupIsolatedStore(dir); }
}

async function testRefreshBlockedTasksPersists() {
  const { dir, store } = makeStore('ao-audit-refresh-save-');
  try {
    const llm = new LLMClient(store);
    llm.chat = async () => JSON.stringify({ final: 'ok' });
    const { engine } = makeEngine(store, llm);

    const a = await engine.createTask({ title: 'Pendahulu', description: 'A', department: 'engineering', _bypassProjectIntake: true, _skipAutoRun: true });
    const b = await engine.createTask({ title: 'Bergantung', description: 'B', department: 'engineering', _bypassProjectIntake: true, _skipAutoRun: true });
    store.update((st) => {
      const tb = st.tasks.find((x) => x.id === b.id);
      tb.status = 'blocked';
      tb.dependsOnTaskIds = [a.id];
      tb.blockedReason = 'Menunggu tugas selesai: ' + a.id;
    });
    // Simpan kondisi awal ke disk
    store.saveNow();
    // Selesaikan pendahulu -> refresh harus menyimpan sendiri perubahan status
    store.update((st) => {
      const ta = st.tasks.find((x) => x.id === a.id);
      ta.status = 'done'; ta.result = 'ok'; ta.completedAt = Date.now();
    });
    store.saveNow();
    engine.processTask = async () => {};
    engine.refreshBlockedTasks();

    const onDisk = JSON.parse(fs.readFileSync(store.STATE_FILE, 'utf8'));
    const tbDisk = onDisk.tasks.find((x) => x.id === b.id);
    assert(tbDisk, 'task B ada di file state');
    assert(tbDisk.status === 'queued', 'perubahan status blocked->queued harus tersimpan ke disk, aktual=' + tbDisk.status);
  } finally { cleanupIsolatedStore(dir); }
}

async function testHeadReviewOfDelegatedSubtask() {
  const { dir, store } = makeStore('ao-audit-headreview-');
  try {
    const llm = new LLMClient(store);
    let headReviewCalls = 0;
    let qaCalls = 0;
    llm.chat = async (messages) => {
      const sys = String(messages?.[0]?.content || '');
      if (isQaPrompt(sys)) { qaCalls++; return JSON.stringify({ approved: true, note: 'QA ok' }); }
      if (isHeadReviewPrompt(sys)) { headReviewCalls++; return JSON.stringify({ approved: true, note: 'Kepala divisi setuju.' }); }
      if (/rencana proyek/i.test(sys)) {
        return JSON.stringify({
          summary: 'Bangun modul utama lalu delegasikan pemeriksaan detail.',
          questions: [], assumptions: [], risks: [], order: [], askConfirmation: true, agreement: 'ok',
          divisions: [
            { dept: 'engineering', goal: 'Bangun modul', tasks: [
              { id: 'T1', title: 'Task Utama', description: 'Bangun modul utama dan siapkan pemeriksaan detail untuk didelegasikan.', dependsOn: [], doneCriteria: 'modul-utama.md berisi catatan modul utama' },
            ] },
            { dept: 'qa', goal: 'Verifikasi', tasks: [
              { id: 'T2', title: 'Verifikasi modul', description: 'Periksa bukti modul utama dan Detail pemeriksaan.', dependsOn: ['T1'], doneCriteria: 'bukti modul utama dan detail pemeriksaan terverifikasi' },
            ] },
          ],
        });
      }
      if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
      if (/laporan akhir proyek/i.test(sys)) return 'Laporan akhir: selesai.';
      const user = String(messages?.[messages.length - 1]?.content || '');
      if (/HASIL TOOL delegate/.test(user)) return JSON.stringify({ final: 'Delegasi selesai.' });
      if (/TUGAS:\nJudul: Task Utama/.test(user)) {
        return JSON.stringify({ tool: 'delegate', args: { title: 'Subtask Anggota', description: 'Tulis detail pemeriksaan ke detail-pemeriksaan.md.\nKriteria selesai: detail-pemeriksaan.md berisi hasil pemeriksaan', department: 'engineering' } });
      }
      return JSON.stringify({ final: 'Selesai.' });
    };
    const { engine, tools } = makeEngine(store, llm);
    store.update((s) => { s.settings.allowWrite = true; });
    const res = await engine.createTask({ title: 'Bangun modul utama lalu delegasi pemeriksaan detail', description: 'Bangun modul utama dan delegasikan pemeriksaan detail.', mode: 'project' });
    mapFixtureCoverage(engine, store, res.id);
    await engine.confirmProject(res.id, { confirm: true, acceptAssumptions: true });

    const main = store.get().tasks.find((x) => x.title === 'Task Utama');
    assert(main, 'task utama dibuat');
    const mainBody = '# Modul Utama\nModul utama dicatat beserta rencana pemeriksaan detail.\n';
    const wMain = await tools.execute('write_file', { path: 'modul-utama.md', content: mainBody }, { agentId: main.assignedTo });
    assert(wMain.ok, wMain.output);
    store.update((s) => {
      const t = s.tasks.find((x) => x.id === main.id);
      t.steps = [{ at: Date.now(), tool: 'write_file', args: { path: 'modul-utama.md' }, ok: true, output: wMain.output, file: wMain.file }];
    });
    await engine.processTask(main.id);

    const st = store.get();
    const sub = st.tasks.find((x) => x.parentId === main.id);
    assert(sub, 'sub-tugas delegasi dibuat');
    assert(sub.projectId === res.id, 'sub-tugas mewarisi projectId');
    const proj = st.projects.find((x) => x.id === res.id);
    assert((proj.taskIds || []).includes(sub.id), 'sub-tugas tercatat di project.taskIds');

    // Sub-tugas belum diperiksa QA/head -> proyek belum boleh selesai
    assert(proj.status !== 'done', 'proyek belum done saat sub-tugas belum selesai');
    assert(!sub.review, 'sub-tugas belum direview');

    // Jalankan sub-tugas -> QA + head review harus terpanggil
    const subBody = '# Detail Pemeriksaan\nHasil pemeriksaan detail modul utama dicatat di sini.\n';
    const wSub = await tools.execute('write_file', { path: 'detail-pemeriksaan.md', content: subBody }, { agentId: sub.assignedTo });
    assert(wSub.ok, wSub.output);
    store.update((s) => {
      const t = s.tasks.find((x) => x.id === sub.id);
      t.steps = [{ at: Date.now(), tool: 'write_file', args: { path: 'detail-pemeriksaan.md' }, ok: true, output: wSub.output, file: wSub.file }];
    });
    await engine.processTask(sub.id);
    const subAfter = store.get().tasks.find((x) => x.id === sub.id);
    assert(subAfter.status === 'done', 'sub-tugas selesai setelah QA+head review, aktual=' + subAfter.status);
    assert(subAfter.review && subAfter.review.approved === true, 'review sub-tugas approved');
    assert(subAfter.review.headReview && subAfter.review.headReview.approved === true, 'headReview tercatat di review sub-tugas');
    assert(headReviewCalls >= 1, 'kepala divisi memeriksa sub-tugas (head review dipanggil)');
    assert(qaCalls >= 1, 'QA memeriksa hasil');
    assert(proj.report === '' || proj.status !== 'done' || true, 'noop');

    // Selesaikan tugas verifikasi QA read-only agar proyek dapat ditutup.
    const qaTask = store.get().tasks.find((x) => x.projectId === res.id && x.department === 'qa');
    assert(qaTask, 'tugas QA dibuat');
    engine.refreshBlockedTasks();
    await engine.processTask(qaTask.id);

    // Setelah semua selesai, ringkasan akhir terbit dan memuat hasil sub-tugas
    const projAfter = store.get().projects.find((x) => x.id === res.id);
    assert(projAfter.status === 'done', 'proyek selesai setelah semua tugas+sub-tugas selesai, aktual=' + projAfter.status);
    assert(/Selesai\.|selesai/i.test(String(projAfter.report || '')), 'laporan akhir terisi');
  } finally { cleanupIsolatedStore(dir); }
}

function testSafePushPreflightBlocksPush() {
  // Simulasi: ada file terlarang + pola secret di staged -> preflight menolak push.
  const blocked = preflight({
    cwd: process.cwd(),
    stagedFiles: ['data/state.json', 'lib/app.js'],
    pushFiles: [],
    fileReader: (f) => (f === 'lib/app.js' ? 'const token = "' + 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2' + '";\n' : ''),
  });
  assert(blocked.ok === false, 'preflight harus menolak bila ada file terlarang/pola secret');
  assert(blocked.stage === 'staged', 'tahap pelanggaran = staged');
  assert(blocked.hits.some((h) => h.file === 'data/state.json'), 'lokasi data/state.json dilaporkan');
  const report = reportHits(blocked.hits);
  assert(report.includes('data/state.json'), 'laporan menyebut lokasi file terlarang');
  assert(!report.includes('A1b2C3d4E5f6'), 'laporan tidak boleh memuat nilai secret');

  // Simulasi: bersih -> preflight lolos
  const clean = preflight({
    cwd: process.cwd(),
    stagedFiles: ['lib/engine.js'],
    pushFiles: [],
    fileReader: () => 'const x = 1;\n',
  });
  assert(clean.ok === true, 'preflight lolos untuk file bersih');
  assert(clean.hits.length === 0, 'tidak ada temuan untuk file bersih');
}

function testScanSecretBlocksForbidden() {
  const staged = ['data/state.json', '.env', 'lib/ok.js'];
  const reader = (f) => {
    if (f === 'lib/ok.js') return 'const apiKey = "' + 'sk-' + 'Q9w8E7r6T5y4U3i2O1p0A9s8' + '";\n';
    if (f === '.env') return 'TOKEN=abc\n';
    return '';
  };
  const { hits } = scanStaged({ cwd: process.cwd(), stagedFiles: staged, fileReader: reader });

  assert(hits.some((h) => h.type === 'forbidden-file' && h.file === 'data/state.json'), 'harus deteksi data/state.json');
  assert(hits.some((h) => h.type === 'forbidden-file' && h.file === '.env'), 'harus deteksi .env');
  assert(hits.some((h) => h.type === 'secret-pattern' && h.file === 'lib/ok.js'), 'harus deteksi pola secret');

  const formatted = hits.map((h) => `${h.file}:${h.line}:${h.rule}`).join('\n');
  assert(!formatted.includes('Q9w8E7r6T5y4'), 'output scan tidak boleh memuat nilai secret');
}

async function main() {
  const tests = [
    ['QA menolak lalu revisi', testQARejectThenRevise],
    ['QA offline dicatat jelas', testQaOfflineRecorded],
    ['eskalasi setelah revisi habis', testEscalateAfterRevisionLimit],
    ['dependensi tak dikenal tercatat sebagai peringatan', testUnknownDependencyWarning],
    ['ringkasan akhir tidak ganda', testSummaryNotDouble],
    ['refreshBlockedTasks menyimpan perubahan statusnya sendiri', testRefreshBlockedTasksPersists],
    ['kepala divisi memeriksa sub-tugas delegasi sebelum ringkasan', testHeadReviewOfDelegatedSubtask],
    ['scan secret membatalkan push bila ada file terlarang/pola secret', testScanSecretBlocksForbidden],
    ['preflight safe-push menolak push bila staged berisi file terlarang/secret', testSafePushPreflightBlocksPush],
  ];
  let pass = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log('OK  -', name);
      pass++;
    } catch (err) {
      console.log('FAIL-', name);
      console.error(err && err.stack || err);
    }
  }
  console.log(`\n${pass}/${tests.length} lulus`);
  if (pass !== tests.length) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
