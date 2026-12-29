'use strict';

/**
 * Tes loop feedback QA -> revisi di TUGAS YANG SAMA (bukan STUCK):
 *  (a) QA menolak dengan daftar kekurangan PERSIS (dari isi diff nyata + output tes,
 *      bukan hanya ukuran file) -> tugas kembali ke agen yang SAMA (assignedTo tetap),
 *      bukan tugas/proyek baru, bukan langsung escalated.
 *  (b) Agen merevisi beberapa kali sampai bukti lengkap -> DONE di tugas yang sama.
 *  (c) Proyek TIDAK menjadi STUCK karena penolakan QA (masih ada revisi berjalan).
 *  (d) Bukti diff nyata (cuplikan baris berubah) dan output tes ikut dikirim ke QA.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { Toolbox } = require('../lib/tools');
const { AgentEngine } = require('../lib/engine');
const { LLMClient } = require('../lib/ollama');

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

function isQaPrompt(sys) { return /QA gate|Quality Assurance reviewer/i.test(sys); }
function isHeadPrompt(sys) { return /kepala divisi\. Periksa hasil sub-tugas/i.test(sys); }

/** LLM palsu: mencatat prompt QA yang diterima agar bisa diperiksa isinya. */
function fakeLlm(store, qaAnswers) {
  const llm = new LLMClient(store);
  const seen = { qa: [], final: 0 };
  llm.chat = async (messages) => {
    const sys = String(messages?.[0]?.content || '');
    if (isQaPrompt(sys)) {
      seen.qa.push(String(messages?.[1]?.content || ''));
      const next = qaAnswers[Math.min(seen.qa.length - 1, qaAnswers.length - 1)];
      return JSON.stringify(next);
    }
    if (isHeadPrompt(sys)) return JSON.stringify({ approved: true, note: 'ok' });
    if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
    seen.final++;
    return JSON.stringify({ final: `Hasil kerja versi ${seen.final}` });
  };
  return { llm, seen };
}

function makeEngine(store, llm) {
  const tools = new Toolbox(store);
  const engine = new AgentEngine({ store, llm, tools });
  return { engine, tools };
}

async function main() {
  console.log('=== TES LOOP FEEDBACK QA: KEKURANGAN PERSIS -> REVISI TUGAS SAMA -> DONE ===');

  await test('(a) QA menolak menyebut kekurangan persis (isi diff + output tes), tugas kembali ke agen SAMA', async () => {
    const { dir, store } = createIsolatedStore('ao-qa-loop-reject-');
    try {
      store.update((s) => { s.settings.allowWrite = true; s.settings.allowShell = true; s.settings.qaMaxRevisions = 8; });
      const { llm, seen } = fakeLlm(store, [
        { approved: false, note: 'Kekurangan: kontak belum dikirim ke endpoint dan belum ada bukti POST 200.' },
        { approved: true, note: 'Bukti lengkap.' },
      ]);
      const { engine, tools } = makeEngine(store, llm);

      // Tugas tahap frontend: file berubah tapi form BELUM terhubung endpoint.
      const task = await engine.createTask({
        title: 'Bangun frontend web profile + form kontak',
        description: 'Buat index.html dengan form kontak yang terhubung ke endpoint /api/contact lewat fetch POST.\n'
          + 'Kriteria selesai: index.html berubah dan form terhubung ke endpoint',
        department: 'engineering',
        _bypassProjectIntake: true,
        _skipAutoRun: true,
      });
      const ownerBefore = task.assignedTo;
      assert.equal(task.stage, 'frontend', 'tugas harus terdeteksi tahap frontend');

      // Tulis file nyata TANPA fetch POST -> gerbang bukti frontend gagal.
      const written = await tools.execute('write_file', {
        path: 'index.html',
        content: '<!doctype html><html><body><form id="contact"><input name="name"><textarea name="message"></textarea></form></body></html>\n',
      }, { agentId: ownerBefore });
      assert.equal(written.ok, true, written.output);

      store.update((s) => {
        const t = s.tasks.find((x) => x.id === task.id);
        t.startedAt = Date.now() - 2000;
        t.steps = [{ at: Date.now(), tool: 'write_file', args: { path: 'index.html' }, ok: true, output: written.output, file: written.file }];
        t.result = 'Frontend selesai dibuat.';
      });
      await engine.attachEvidence(task.id);

      await engine.reviewTask(task.id, ownerBefore, store.get().tasks.find((x) => x.id === task.id).result);
      let t = store.get().tasks.find((x) => x.id === task.id);

      // 1) Dikembalikan ke agen yang sama & tugas yang sama (bukan STUCK / bukan tugas baru).
      assert.equal(t.status, 'queued', 'ditolak QA -> queued untuk revisi, aktual=' + t.status);
      assert.equal(t.assignedTo, ownerBefore, 'assignedTo TIDAK berubah (agen yang sama merevisi)');
      assert.equal(t.id, task.id, 'tetap tugas yang sama');
      assert.equal(store.get().tasks.filter((x) => x.projectId === task.projectId).length, 1, 'tidak membuat tugas duplikat');

      // 2) Feedback menyebut KEKURANGAN PERSIS dari sistem (bukan kalimat umum).
      assert.ok(Array.isArray(t.qaMissing) && t.qaMissing.length >= 1, 'qaMissing berisi daftar kekurangan');
      assert.ok(t.qaMissing.some((m) => /terhubung ke endpoint/i.test(m)), 'kekurangan persis: form belum terhubung -> ' + t.qaMissing.join('; '));
      assert.match(String(t.review.note || ''), /kontak belum dikirim|POST 200|Kekurangan/i, 'catatan QA tersimpan');
      assert.match(String(t.description || ''), /\[Perbaikan dari QA #1\]/, 'deskripsi memuat instruksi perbaikan');
      assert.match(String(t.description || ''), /Kekurangan persis:/, 'deskripsi memuat daftar kekurangan persis');

      // 3) Prompt QA memuat ISI diff nyata (cuplikan baris) + output tes, bukan hanya ukuran file.
      assert.equal(seen.qa.length, 1);
      const qaPrompt = seen.qa[0];
      assert.match(qaPrompt, /ISI DIFF NYATA/i, 'QA menerima isi diff nyata');
      assert.match(qaPrompt, /<form id="contact">/, 'cuplikan baris file yang berubah ikut dikirim ke QA');
      assert.match(qaPrompt, /index\.html/, 'path file berubah ikut dikirim');
      assert.match(qaPrompt, /KEKURANGAN YANG TERDETEKSI SISTEM/i, 'QA menerima daftar kekurangan sistem');

      // 4) Chat per tugas mencatat bukti + feedback QA + revisi.
      const chat = engine.taskChat(task.id);
      assert.ok(chat.length >= 2, 'chat tugas menyimpan bukti & feedback QA, aktual=' + chat.length);
      assert.ok(chat.some((m) => /Kekurangan persis/i.test(String(m.text || ''))), 'feedback QA tersimpan di chat tugas');
      assert.ok(chat.some((m) => m.kind === 'task_feedback'), 'pesan revisi tercatat di chat tugas');
      assert.equal(engine.taskChat('tugas-tidak-ada').length, 0, 'chat tugas lain tidak tercampur');

      // 5) Proyek tidak boleh STUCK karena penolakan QA.
      const proj = await engine.createTask({
        title: 'Proyek uji tidak stuck', description: 'uji', mode: 'project', _skipAutoRun: true,
      });
      assert.ok(proj && proj.id, 'proyek uji dibuat');
      store.update((s) => {
        const p = s.projects.find((x) => x.id === proj.id);
        p.status = 'executing';
        const x = s.tasks.find((y) => y.id === task.id);
        x.projectId = p.id;
        p.taskIds = [x.id];
      });
      engine.markStuckProjects();
      const pAfter = store.get().projects.find((x) => x.id === proj.id);
      assert.notEqual(pAfter.status, 'stuck', 'proyek tidak STUCK saat tugas sedang menunggu revisi QA, aktual=' + pAfter.status);
      assert.notEqual(store.get().tasks.find((x) => x.id === task.id).status, 'escalated', 'tugas tidak dieskalasi setelah 1x tolak');
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('(b) agen merevisi beberapa kali di tugas yang sama sampai bukti lengkap -> DONE (bukan STUCK)', async () => {
    const { dir, store } = createIsolatedStore('ao-qa-loop-revise-');
    try {
      store.update((s) => { s.settings.allowWrite = true; s.settings.allowShell = true; s.settings.qaMaxRevisions = 8; });
      const { llm, seen } = fakeLlm(store, [
        { approved: false, note: 'Kurang: form belum terhubung endpoint.' },
        { approved: false, note: 'Kurang: masih belum ada fetch POST ke /api/contact.' },
        { approved: true, note: 'Bukti lengkap: file + form terhubung endpoint.' },
      ]);
      const { engine, tools } = makeEngine(store, llm);
      const task = await engine.createTask({
        title: 'Bangun frontend web profile + form kontak',
        description: 'Buat index.html dengan form kontak terhubung endpoint.\nKriteria selesai: index.html berubah dan form terhubung ke endpoint',
        department: 'engineering',
        _bypassProjectIntake: true,
        _skipAutoRun: true,
      });
      const owner = task.assignedTo;
      const proj = await engine.createTask({
        title: 'Proyek Studio uji loop', description: 'uji loop', mode: 'project', _skipAutoRun: true,
      });
      store.update((s) => {
        const p = s.projects.find((x) => x.id === proj.id);
        p.status = 'executing';
        p.taskIds = [task.id];
        const x = s.tasks.find((y) => y.id === task.id);
        x.projectId = p.id;
        x.startedAt = Date.now() - 2000;
      });

      // Revisi 1: file ditulis tapi belum ada fetch POST.
      const w1 = await tools.execute('write_file', {
        path: 'index.html',
        content: '<!doctype html><html><body><form id="contact"><input name="name"></form></body></html>\n',
      }, { agentId: owner });
      store.update((s) => {
        const t = s.tasks.find((x) => x.id === task.id);
        t.steps = [{ at: Date.now(), tool: 'write_file', args: { path: 'index.html' }, ok: true, output: w1.output, file: w1.file }];
        t.result = 'Frontend versi 1.';
      });
      await engine.attachEvidence(task.id);
      await engine.reviewTask(task.id, owner, store.get().tasks.find((x) => x.id === task.id).result);
      let t = store.get().tasks.find((x) => x.id === task.id);
      assert.equal(t.status, 'queued', 'tolak #1 -> queued');
      assert.equal(t.revisions, 1);
      assert.equal(t.assignedTo, owner, 'revisi #1 ke agen sama');

      // Revisi 2: form masih belum fetch POST (mis. hanya action GET).
      const w2 = await tools.execute('write_file', {
        path: 'index.html',
        content: '<!doctype html><html><body><form id="contact" action="/api/contact" method="get"><input name="name"></form></body></html>\n',
      }, { agentId: owner });
      store.update((s) => {
        const x = s.tasks.find((y) => y.id === task.id);
        x.steps = [...(x.steps || []), { at: Date.now(), tool: 'write_file', args: { path: 'index.html' }, ok: true, output: w2.output, file: w2.file }];
        x.result = 'Frontend versi 2.';
      });
      await engine.attachEvidence(task.id);
      await engine.reviewTask(task.id, owner, store.get().tasks.find((x) => x.id === task.id).result);
      t = store.get().tasks.find((x) => x.id === task.id);
      assert.equal(t.status, 'queued', 'tolak #2 -> masih queued (revisi berulang, bukan STUCK), aktual=' + t.status);
      assert.equal(t.revisions, 2);
      assert.equal(t.assignedTo, owner, 'revisi #2 tetap ke agen yang sama');
      assert.notEqual(t.status, 'escalated', 'belum dieskalasi pada revisi ke-2');

      // Revisi 3: form terhubung endpoint (fetch POST) -> bukti lengkap -> DONE.
      const w3 = await tools.execute('write_file', {
        path: 'index.html',
        content: '<!doctype html><html><body>\n'
          + '<form id="contact"><input name="name"><input name="email"><textarea name="message"></textarea><button type="submit">Kirim</button></form>\n'
          + '<script>document.getElementById("contact").addEventListener("submit", async (e) => {\n'
          + '  e.preventDefault();\n'
          + '  await fetch("/api/contact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "A", email: "a@b.c", message: "Halo" }) });\n'
          + '});</script>\n</body></html>\n',
      }, { agentId: owner });
      store.update((s) => {
        const x = s.tasks.find((y) => y.id === task.id);
        x.steps = [...(x.steps || []), { at: Date.now(), tool: 'write_file', args: { path: 'index.html' }, ok: true, output: w3.output, file: w3.file }];
        x.result = 'Frontend versi 3: form terhubung fetch POST.';
      });
      await engine.attachEvidence(task.id);
      await engine.reviewTask(task.id, owner, store.get().tasks.find((x) => x.id === task.id).result);
      t = store.get().tasks.find((x) => x.id === task.id);
      assert.equal(t.status, 'done', 'setelah revisi lengkap harus DONE: ' + (t.review?.note || ''));
      assert.equal(t.review.approved, true, 'review akhir approved');
      assert.equal(t.revisions, 2, 'revisi tidak bertambah saat DONE');
      assert.equal(seen.qa.length, 3, 'QA menilai 3x (tolak, tolak, terima)');
      assert.ok(store.get().tasks.filter((x) => x.title === task.title).length === 1, 'hanya 1 tugas (tidak duplikat)');
      // Bukti DONE tetap tersimpan walau chat tugas diarsipkan otomatis.
      assert.ok(String(t.result || '').length > 10, 'bukti hasil DONE tersimpan');
      assert.ok((t.steps || []).length >= 3, 'langkah tool tersimpan');
      assert.ok(t.review && t.review.evidence && t.review.evidence.ok === true, 'bukti DONE tersimpan di review');
      // Proyek tidak STUCK.
      engine.markStuckProjects();
      const pAfter = store.get().projects.find((x) => x.id === proj.id);
      assert.notEqual(pAfter.status, 'stuck', 'proyek dengan tugas DONE tidak STUCK');
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('(c) QA menolak karena file klaim tidak ada -> kekurangan menyebut path yang hilang', async () => {
    const { dir, store } = createIsolatedStore('ao-qa-loop-artifact-');
    try {
      store.update((s) => { s.settings.allowWrite = true; s.settings.allowShell = true; });
      const { llm } = fakeLlm(store, [{ approved: false, note: 'File klaim tidak ada.' }]);
      const { engine } = makeEngine(store, llm);
      const task = await engine.createTask({
        title: 'Setup struktur proyek', description: 'Pastikan struktur folder siap.\nKriteria selesai: Output dir menunjukkan struktur ada',
        department: 'engineering', _bypassProjectIntake: true, _skipAutoRun: true,
      });
      store.update((s) => {
        const t = s.tasks.find((x) => x.id === task.id);
        t.result = 'Selesai. File: assets/hantu.png sudah dibuat.';
      });
      await engine.reviewTask(task.id, task.assignedTo, store.get().tasks.find((x) => x.id === task.id).result);
      const t = store.get().tasks.find((x) => x.id === task.id);
      assert.notEqual(t.status, 'done', 'klaim file hantu tidak boleh DONE');
      assert.ok(t.review.evidence.missing.some((m) => /file/i.test(m)), 'kekurangan menyebut file nyata');
      assert.ok((t.qaMissing || []).length >= 1, 'qaMissing terisi');
      assert.equal(t.assignedTo, task.assignedTo, 'kembali ke agen yang sama');
    } finally { cleanupIsolatedStore(dir); }
  });

  console.log(`\n=== HASIL: ${pass}/${pass + fail} lulus ===`);
  if (fail) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
