'use strict';

/**
 * Tes CHAT PER TUGAS:
 *  (a) Chat tiap tugas terpisah: pesan bertanda taskId hanya muncul di tugas itu,
 *      tidak bercampur dengan tugas lain maupun chat agen umum.
 *  (b) Chat tugas bisa DIHAPUS manual (deleteTaskChat) tanpa menghapus bukti DONE
 *      (result/steps/review/history tetap utuh).
 *  (c) Chat tugas diarsipkan OTOMATIS saat tugas DONE; bukti DONE & riwayat inti tetap ada.
 *  (d) Chat tugas tidak ikut terpangkas oleh batas 200 pesan chat umum.
 *  (e) Rute API: GET/POST/DELETE /api/task/:id/chat (diuji terisolasi di engine+server).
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

function makeEngine(store, qaApproved = true) {
  const llm = new LLMClient(store);
  llm.chat = async (messages) => {
    const sys = String(messages?.[0]?.content || '');
    if (isQaPrompt(sys)) return JSON.stringify({ approved: qaApproved, note: qaApproved ? 'Bukti lengkap.' : 'Kurang bukti.' });
    if (isHeadPrompt(sys)) return JSON.stringify({ approved: true, note: 'ok' });
    if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
    return JSON.stringify({ final: 'Jawaban agen.' });
  };
  const tools = new Toolbox(store);
  return { engine: new AgentEngine({ store, llm, tools }), tools };
}

async function main() {
  console.log('=== TES CHAT PER TUGAS (TERPISAH, BISA DIHAPUS, ARSIP OTOMATIS) ===');

  await test('(a) chat tiap tugas terpisah & tidak bercampur dengan tugas lain', async () => {
    const { dir, store } = createIsolatedStore('ao-tchat-separate-');
    try {
      store.update((s) => { s.settings.allowWrite = true; s.settings.allowShell = true; });
      const { engine } = makeEngine(store);
      const a = await engine.createTask({ title: 'Tugas A', description: 'a', department: 'engineering', _bypassProjectIntake: true, _skipAutoRun: true });
      const b = await engine.createTask({ title: 'Tugas B', description: 'b', department: 'engineering', _bypassProjectIntake: true, _skipAutoRun: true });

      engine.addTaskChatMessage(a.id, 'Diskusi khusus tugas A: pakai SQLite.', 'user', a.assignedTo);
      engine.addTaskChatMessage(b.id, 'Diskusi khusus tugas B: pakai gambar PNG.', 'user', b.assignedTo);
      engine.addMessage('kai', 'agent', 'Bukti hasil kerja A', 'task_result', null, a.id);

      const chatA = engine.taskChat(a.id);
      const chatB = engine.taskChat(b.id);
      assert.equal(chatA.length, 2, 'chat tugas A berisi 2 pesan');
      assert.equal(chatB.length, 1, 'chat tugas B berisi 1 pesan');
      assert.ok(chatA.every((m) => m.taskId === a.id), 'semua pesan chat A bertanda taskId A');
      assert.ok(chatB.every((m) => m.taskId === b.id), 'semua pesan chat B bertanda taskId B');
      assert.ok(chatA.every((m) => !/tugas B|PNG/.test(String(m.text || ''))), 'chat A tidak memuat pesan tugas B');
      assert.ok(chatB.every((m) => !/tugas A|SQLite/.test(String(m.text || ''))), 'chat B tidak memuat pesan tugas A');
      assert.equal(engine.taskChat('tugas-lain').length, 0, 'tugas lain tidak punya chat campuran');

      // Chat umum agen (tanpa taskId) tetap terpisah dari chat tugas.
      engine.addMessage('kai', 'user', 'Halo Kai (chat umum)', 'chat');
      const general = store.get().messages.filter((m) => !m.taskId && m.kind === 'chat');
      assert.ok(general.length >= 1, 'chat umum tetap ada');
      assert.ok(general.every((m) => !m.taskId), 'chat umum tidak bertanda taskId');
      assert.ok(engine.taskChat(a.id).every((m) => !/chat umum/.test(String(m.text || ''))), 'chat umum tidak bocor ke chat tugas');
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('(b) hapus manual chat tugas TIDAK menghapus bukti DONE & riwayat inti tugas', async () => {
    const { dir, store } = createIsolatedStore('ao-tchat-delete-');
    try {
      store.update((s) => { s.settings.allowWrite = true; s.settings.allowShell = true; });
      const { engine, tools } = makeEngine(store, true);
      const task = await engine.createTask({
        title: 'Setup struktur proyek Studio',
        description: 'Pastikan struktur folder siap.\nKriteria selesai: Output dir menunjukkan struktur ada',
        department: 'engineering', _bypassProjectIntake: true, _skipAutoRun: true,
      });
      const written = await tools.execute('write_file', { path: 'index.html', content: '<!doctype html><html><body>Studio</body></html>\n' }, { agentId: task.assignedTo });
      const listing = await tools.execute('run_command', { command: 'dir /b' }, { agentId: task.assignedTo });
      store.update((s) => {
        const t = s.tasks.find((x) => x.id === task.id);
        t.startedAt = Date.now() - 2000;
        t.steps = [
          { at: Date.now(), tool: 'write_file', args: { path: 'index.html' }, ok: true, output: written.output, file: written.file },
          { at: Date.now(), tool: 'run_command', args: { command: 'dir /b' }, ok: true, output: listing.output },
        ];
        t.result = 'Struktur siap.';
      });
      await engine.attachEvidence(task.id);
      await engine.reviewTask(task.id, task.assignedTo, store.get().tasks.find((x) => x.id === task.id).result);
      let t = store.get().tasks.find((x) => x.id === task.id);
      assert.equal(t.status, 'done', 'tugas harus DONE: ' + (t.review?.note || ''));
      assert.ok(engine.taskChat(task.id, { includeArchived: true }).length >= 1, 'chat tugas berisi bukti & QA sebelum dihapus');

      const proofBefore = {
        result: t.result, steps: (t.steps || []).length, review: JSON.stringify(t.review || {}), history: (t.history || []).length,
      };
      const out = engine.deleteTaskChat(task.id);
      assert.ok(out.removed >= 1, 'chat tugas terhapus, aktual=' + out.removed);
      t = store.get().tasks.find((x) => x.id === task.id);
      assert.equal(engine.taskChat(task.id).length, 0, 'chat tugas kosong setelah dihapus');
      assert.equal(engine.taskChat(task.id, { includeArchived: true }).length, 0, 'termasuk arsip: tetap kosong');
      // Bukti DONE & riwayat inti TIDAK terhapus.
      assert.equal(t.status, 'done', 'status DONE tidak berubah');
      assert.equal(t.result, proofBefore.result, 'bukti hasil DONE tetap utuh');
      assert.equal((t.steps || []).length, proofBefore.steps, 'langkah tool tetap utuh');
      assert.equal(JSON.stringify(t.review || {}), proofBefore.review, 'review QA & bukti evidence tetap utuh');
      assert.equal((t.history || []).length, proofBefore.history, 'riwayat inti tugas tetap utuh');
      assert.ok(t.chatDeletedAt, 'waktu hapus chat tercatat di tugas');
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('(c) chat tugas diarsipkan OTOMATIS saat DONE (tidak dihapus), bukti DONE tetap ada', async () => {
    const { dir, store } = createIsolatedStore('ao-tchat-archive-');
    try {
      store.update((s) => { s.settings.allowWrite = true; s.settings.allowShell = true; });
      const { engine, tools } = makeEngine(store, true);
      const task = await engine.createTask({
        title: 'Setup struktur proyek Studio',
        description: 'Pastikan struktur folder siap.\nKriteria selesai: Output dir menunjukkan struktur ada',
        department: 'engineering', _bypassProjectIntake: true, _skipAutoRun: true,
      });
      const written = await tools.execute('write_file', { path: 'index.html', content: '<!doctype html><html><body>Studio</body></html>\n' }, { agentId: task.assignedTo });
      const listing = await tools.execute('run_command', { command: 'dir /b' }, { agentId: task.assignedTo });
      store.update((s) => {
        const t = s.tasks.find((x) => x.id === task.id);
        t.startedAt = Date.now() - 2000;
        t.steps = [
          { at: Date.now(), tool: 'write_file', args: { path: 'index.html' }, ok: true, output: written.output, file: written.file },
          { at: Date.now(), tool: 'run_command', args: { command: 'dir /b' }, ok: true, output: listing.output },
        ];
        t.result = 'Struktur siap.';
      });
      await engine.attachEvidence(task.id);
      await engine.reviewTask(task.id, task.assignedTo, store.get().tasks.find((x) => x.id === task.id).result);
      const t = store.get().tasks.find((x) => x.id === task.id);
      assert.equal(t.status, 'done', 'tugas DONE');
      assert.ok(t.chatArchivedAt, 'chat tugas ditandai arsip otomatis (chatArchivedAt)');
      const all = engine.taskChat(task.id, { includeArchived: true });
      assert.ok(all.length >= 1, 'pesan chat tugas TIDAK dihapus saat arsip otomatis');
      assert.ok(all.every((m) => m.archivedAt && m.archivedReason === 'task_done'), 'semua pesan chat ditandai arsip task_done');
      assert.equal(engine.taskChat(task.id).length, 0, 'chat aktif tugas selesai kosong (diarsipkan)');
      assert.equal(t.status, 'done', 'status DONE tetap');
      assert.ok(String(t.result || '').includes('[BUKTI NYATA — OTOMATIS]'), 'bukti DONE tetap tersimpan');
      assert.ok((t.review?.evidence?.ok) === true, 'evidence DONE tetap tersimpan');
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('(d) chat per tugas tidak terpangkas oleh batas 200 pesan chat umum', async () => {
    const { dir, store } = createIsolatedStore('ao-tchat-prune-');
    try {
      const { engine } = makeEngine(store);
      const task = await engine.createTask({ title: 'Tugas panjang', description: 'x', department: 'engineering', _bypassProjectIntake: true, _skipAutoRun: true });
      engine.addTaskChatMessage(task.id, 'Pesan tugas pertama (harus tetap ada).', 'user', task.assignedTo);
      for (let i = 0; i < 260; i++) engine.addMessage('kai', 'user', `Chat umum ${i}`, 'chat');
      const chat = engine.taskChat(task.id);
      assert.equal(chat.length, 1, 'chat tugas tidak ikut terpangkas oleh 260 pesan chat umum, aktual=' + chat.length);
      assert.match(String(chat[0].text), /Pesan tugas pertama/);
      const general = store.get().messages.filter((m) => !m.taskId);
      assert.ok(general.length <= 200, 'chat umum tetap dibatasi 200 pesan, aktual=' + general.length);
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('(e) kontrak rute & UI: /api/task/:id/chat (GET/POST/DELETE) + tombol hapus chat ada', async () => {
    const root = path.join(__dirname, '..');
    const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
    const app = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
    assert.match(server, /api\\\/task\\\/\(\[\^\/\]\+\)\\\/chat/, 'regex rute chat per tugas ada di server');
    assert.match(server, /engine\.taskChat\(/, 'server memanggil taskChat');
    assert.match(server, /engine\.addTaskChatMessage\(/, 'server memanggil addTaskChatMessage');
    assert.match(server, /engine\.deleteTaskChat\(/, 'server memanggil deleteTaskChat');
    assert.match(app, /task-chat-delete/, 'tombol hapus chat tugas ada di UI');
    assert.match(app, /\/api\/task\/\$\{[^}]+\}\/chat/, 'UI memanggil rute hapus chat tugas');
    assert.match(app, /m\.taskId/, 'UI memfilter pesan berdasarkan taskId');
    assert.match(app, /renderTaskChat/, 'panel chat per tugas dirender di UI');
  });

  console.log(`\n=== HASIL: ${pass}/${pass + fail} lulus ===`);
  if (fail) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
