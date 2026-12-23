'use strict';

/**
 * Tes perbaikan chat Nova yang menggantung:
 *  1. LLM timeout -> chat tidak menggantung, balasan fallback lokal terkirim.
 *  2. Status agen kembali 'idle' (bukan 'chatting') bila gagal/timeout.
 *  3. Pesan pengguna TETAP tersimpan di riwayat walau balasan gagal.
 *  4. LLM timeout memicu fallback ke model cadangan (shouldTryFallback).
 *  5. Batas waktu total rantai fallback (tidak 21 model x 60s).
 *  6. Prompt audit/checklist TIDAK memicu generate_image.
 *  7. State 'chatting' kadaluarsa/tanpa tenggat dipulihkan saat load.
 *  8. tick() memulihkan 'chatting' yang lewat tenggat walau agen belum di target.
 *  9. Tool-call XML dari model dijalankan & tidak bocor ke balasan.
 * 10. Balasan tool-call berulang tidak lagi menjadi kalimat "belum berhasil merangkum".
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { StateStore } = require('../lib/store');
const { LLMClient } = require('../lib/ollama');
const { Toolbox } = require('../lib/tools');
const { AgentEngine } = require('../lib/engine');

async function test(name, fn) {
  try { await fn(); console.log('OK  -', name); }
  catch (err) { console.error('FAIL-', name); console.error(err && err.stack || err); process.exitCode = 1; }
}

function makeStore(prefix = 'ao-nova-') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dataDir = path.join(root, 'data');
  const workspace = path.join(root, 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  const store = new StateStore({ dataDir, workspace, root });
  store.load();
  store.update((s) => {
    s.settings.autoRun = false;
    s.settings.allowWrite = false;
    s.settings.allowShell = false;
    s.settings.allowNetwork = false;
    s.settings.llmProvider = 'openai';
    s.settings.ollamaUrl = 'http://127.0.0.1:1';
    s.settings.model = 'mock/model';
    s.settings.fallbackModels = [];
    s.settings.llmMaxRetries = 0;
    s.settings.llmMinIntervalMs = 0;
    s.settings.llmRetryBaseMs = 1;
    s.settings.llmRetryMaxMs = 2;
    s.settings.maxToolRounds = 1;
    s.settings.chatTimeoutMs = 5000;
    s.settings.chatTotalTimeoutMs = 6000;
  });
  return { root, store, dataDir, workspace };
}

function makeEngine(store, llm) {
  const tools = new Toolbox(store);
  const engine = new AgentEngine({ store, llm, tools });
  return { engine, tools };
}

const PROMPT_CHECKLIST = 'Lanjutkan proyek web profile Studio Arunika yang sudah ada, jangan buat proyek baru dan jangan reset data. '
  + 'Terapkan checklist Nova ke proyek ini sebelum mengerjakan apa pun. Audit proyek terhadap checklist: tujuan dan pengguna, '
  + 'hasil akhir, fitur, data/database/penyimpanan, backend/API, aset/media, platform, akun/login/keamanan, pengujian, '
  + 'publikasi/hosting, batasan/tenggat. Tandai tiap item: sudah ada, belum ada, atau belum diputuskan. Kekurangan yang sudah '
  + 'diketahui: form kontak belum terhubung backend/database, gambar masih placeholder luar, data kontak fiktif, belum hosting, '
  + 'satu tugas tinjauan Ari masih escalated. Tanyakan ke saya dulu untuk item belum diputuskan sebelum membuat tugas divisi: '
  + 'database apa untuk form kontak, data kontak asli, gambar asli atau generate dari provider luar gratis, hosting di mana.';

async function main() {
  await test('(1) timeout LLM: chat tidak menggantung & balasan fallback lokal terkirim', async () => {
    const { root, store } = makeStore('ao-nova-timeout-');
    try {
      const llm = new LLMClient(store);
      const hang = () => new Promise(() => {}); // tidak pernah selesai
      llm.chat = hang;
      const { engine } = makeEngine(store, llm);
      const t0 = Date.now();
      const reply = await engine.chatWithAgent('nova', 'Halo Nova, apa kabar?');
      const elapsed = Date.now() - t0;
      assert.ok(elapsed < 12000, `chat harus selesai dalam batas waktu, aktual ${elapsed}ms`);
      assert.match(reply, /tidak merespons|waktu habis/i, 'balasan harus menjelaskan LLM tidak merespons');
      assert.ok(reply.length > 30, 'balasan fallback tidak boleh kosong');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  await test('(2) status chatting kembali idle saat gagal/timeout', async () => {
    const { root, store } = makeStore('ao-nova-idle-');
    try {
      const llm = new LLMClient(store);
      llm.chat = async () => { throw Object.assign(new Error('LLM request gagal: timeout'), { timeout: true }); };
      const { engine } = makeEngine(store, llm);
      await engine.chatWithAgent('nova', 'Halo Nova');
      const a = store.get().agents.find((x) => x.id === 'nova');
      assert.equal(a.status, 'idle', `status harus idle setelah gagal, aktual=${a.status}`);
      assert.equal(a.chatUntil, null, 'chatUntil harus dibersihkan saat gagal');
      const disk = JSON.parse(fs.readFileSync(store.STATE_FILE, 'utf8')).agents.find((x) => x.id === 'nova');
      assert.equal(disk.status, 'idle', 'status idle harus tersimpan ke disk');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  await test('(3) pesan pengguna tetap tersimpan walau balasan gagal', async () => {
    const { root, store } = makeStore('ao-nova-history-');
    try {
      const llm = new LLMClient(store);
      llm.chat = async () => { throw new Error('provider mati total'); };
      const { engine } = makeEngine(store, llm);
      const teks = 'Pesan penting yang tidak boleh hilang';
      await engine.chatWithAgent('nova', teks);
      const msgs = store.get().messages;
      const user = msgs.find((m) => m.kind === 'chat' && m.from === 'user' && m.text === teks);
      assert.ok(user, 'pesan user harus tersimpan di riwayat');
      assert.equal(user.agentId, 'nova', 'pesan user terkait agen nova');
      const disk = JSON.parse(fs.readFileSync(store.STATE_FILE, 'utf8')).messages;
      assert.ok(disk.some((m) => m.text === teks), 'pesan user harus tersimpan di disk');
      const agentMsg = msgs.filter((m) => m.kind === 'chat' && m.from === 'agent').pop();
      assert.ok(agentMsg, 'harus ada balasan (fallback) agar UI tidak kosong');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  await test('(4) timeout memicu fallback ke model cadangan', async () => {
    const store = {
      get: () => ({ settings: { model: 'm1', fallbackModels: ['m2'], llmProvider: 'openai', ollamaUrl: 'http://x', llmMaxRetries: 0, llmRetryBaseMs: 1, llmRetryMaxMs: 5, llmMinIntervalMs: 0, llmMaxConcurrent: 2, llmMaxConcurrentPerModel: 1 } }),
      activity() {},
    };
    const llm = new LLMClient(store);
    const calls = [];
    llm.requestOnce = async (_p, body) => {
      calls.push(body.model);
      if (body.model === 'm1') { const e = new Error('LLM request gagal: timeout'); e.timeout = true; throw e; }
      return { choices: [{ message: { content: '{"reply":"dari cadangan"}' } }] };
    };
    const out = await llm.chat([{ role: 'user', content: 'hi' }], { timeoutMs: 1000 });
    assert.equal(out, '{"reply":"dari cadangan"}');
    assert.deepEqual(calls, ['m1', 'm2'], 'timeout harus langsung pindah ke model cadangan');
    assert.equal(llm.isInCooldown('m1'), true, 'model yang timeout masuk cooldown');
  });

  await test('(5) batas waktu total rantai fallback dihormati', async () => {
    const many = Array.from({ length: 20 }, (_, i) => `m${i + 2}`);
    const store = {
      get: () => ({ settings: { model: 'm1', fallbackModels: many, llmProvider: 'openai', ollamaUrl: 'http://x', llmMaxRetries: 0, llmRetryBaseMs: 1, llmRetryMaxMs: 5, llmMinIntervalMs: 0, llmMaxConcurrent: 2, llmMaxConcurrentPerModel: 1 } }),
      activity() {},
    };
    const llm = new LLMClient(store);
    let calls = 0;
    llm.requestOnce = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 120));
      const e = new Error('LLM request gagal: timeout');
      e.timeout = true;
      throw e;
    };
    const t0 = Date.now();
    await assert.rejects(() => llm.chat([{ role: 'user', content: 'hi' }], { timeoutMs: 1000, totalTimeoutMs: 900 }));
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 2500, `rantai fallback harus berhenti di batas waktu total, aktual ${elapsed}ms`);
    assert.ok(calls < 20, `tidak boleh mencoba semua 21 model, aktual ${calls} percobaan`);
  });

  await test('(6) prompt audit/checklist TIDAK memicu generate_image', async () => {
    const { root, store } = makeStore('ao-nova-image-');
    try {
      const llm = new LLMClient(store);
      llm.chat = async () => JSON.stringify({ reply: 'Baik, ini hasil audit checklist.' });
      const { engine } = makeEngine(store, llm);
      const calls = engine.suggestedTools(PROMPT_CHECKLIST, 'brain').map((c) => c.tool);
      assert.ok(!calls.includes('generate_image'), `prompt checklist tidak boleh memicu generate_image: ${calls.join(', ')}`);
      // Permintaan gambar yang jelas tetap harus memicu.
      const minta = engine.suggestedTools('Tolong buatkan gambar kucing oranye lucu', 'design').map((c) => c.tool);
      assert.ok(minta.includes('generate_image'), 'permintaan gambar jelas harus tetap memicu generate_image');
      const logo = engine.suggestedTools('buatkan logo untuk toko buku', 'design').map((c) => c.tool);
      assert.ok(logo.includes('generate_image'), 'permintaan logo harus tetap memicu generate_image');
      // Chat checklist nyata tidak boleh membuat file gambar.
      const before = fs.readdirSync(store.WORKSPACE).length;
      await engine.chatWithAgent('nova', PROMPT_CHECKLIST);
      const after = fs.readdirSync(store.WORKSPACE).length;
      assert.equal(after, before, 'chat checklist tidak boleh membuat file gambar di workspace');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  await test('(7) state chatting kadaluarsa/tanpa tenggat dipulihkan saat load', async () => {
    const { root, store } = makeStore('ao-nova-load-');
    try {
      const write = (mut) => {
        store.update((s) => { const a = s.agents.find((x) => x.id === 'nova'); mut(a); });
        store.saveNow();
        const s2 = new StateStore({ dataDir: store.DATA_DIR, workspace: store.WORKSPACE, root });
        s2.load();
        return s2.get().agents.find((x) => x.id === 'nova');
      };
      const tanpaTenggat = write((a) => { a.status = 'chatting'; a.chatUntil = null; });
      assert.equal(tanpaTenggat.status, 'idle', 'chatting tanpa chatUntil harus pulih jadi idle');
      const kadaluarsa = write((a) => { a.status = 'chatting'; a.chatUntil = Date.now() - 60000; });
      assert.equal(kadaluarsa.status, 'idle', 'chatting kadaluarsa harus pulih jadi idle');
      const aktif = write((a) => { a.status = 'chatting'; a.chatUntil = Date.now() + 4000; });
      assert.equal(aktif.status, 'chatting', 'chatting yang masih aktif harus dipertahankan');
      assert.ok(aktif.chatUntil > Date.now(), 'chatUntil aktif harus ikut tersimpan');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  await test('(8) tick() memulihkan chatting lewat tenggat walau agen belum di target', async () => {
    const { root, store } = makeStore('ao-nova-tick-');
    try {
      const llm = new LLMClient(store);
      const { engine } = makeEngine(store, llm);
      store.update((s) => {
        const a = s.agents.find((x) => x.id === 'nova');
        a.status = 'chatting';
        a.chatUntil = Date.now() - 1000;
        a.pos = { x: 480, y: 350 };
        a.target = { x: 480, y: 350 };
      });
      engine.tick();
      const a = store.get().agents.find((x) => x.id === 'nova');
      assert.equal(a.status, 'idle', `status chatting kadaluarsa harus jadi idle, aktual=${a.status}`);
      assert.equal(a.chatUntil, null, 'chatUntil dibersihkan');
      assert.deepEqual(a.target, a.desk, 'target kembali ke meja');
      const disk = JSON.parse(fs.readFileSync(store.STATE_FILE, 'utf8')).agents.find((x) => x.id === 'nova');
      assert.equal(disk.status, 'idle', 'pemulihan harus tersimpan ke disk (tick menyimpan berkala)');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  await test('(9) tool-call XML dari model dijalankan & tidak bocor ke balasan', async () => {
    const { root, store } = makeStore('ao-nova-xml-');
    try {
      fs.writeFileSync(path.join(store.WORKSPACE, 'catatan.txt'), 'isi catatan uji');
      const llm = new LLMClient(store);
      let round = 0;
      llm.chat = async () => {
        round++;
        if (round === 1) {
          return '```json\n{"reply":"Tunggu sebentar ya."}\n```\n\n<read_file>\n<path>catatan.txt</path>\n</read_file>';
        }
        return JSON.stringify({ reply: 'Isi catatan: "isi catatan uji".' });
      };
      const { engine } = makeEngine(store, llm);
      const reply = await engine.chatWithAgent('nova', 'Baca catatan.txt lalu ringkas');
      assert.match(reply, /isi catatan uji/, `balasan harus memuat hasil tool, aktual: ${reply}`);
      assert.ok(!/<read_file>|<\/read_file>/i.test(reply), 'markup tool tidak boleh bocor ke balasan');
      assert.equal(round, 2, 'tool XML harus dijalankan lalu model dipanggil lagi');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  await test('(10) tool-call berulang tidak lagi jadi "belum berhasil merangkum"', async () => {
    const { root, store } = makeStore('ao-nova-repeat-');
    try {
      fs.writeFileSync(path.join(store.WORKSPACE, 'data.txt'), 'konten data');
      const llm = new LLMClient(store);
      llm.chat = async () => JSON.stringify({ tool: 'read_file', args: { path: 'data.txt' } });
      const { engine } = makeEngine(store, llm);
      const reply = await engine.chatWithAgent('nova', 'Baca data.txt');
      assert.ok(!/belum berhasil merangkum jawabannya/i.test(reply),
        `balasan tidak boleh berupa kalimat gagal lama, aktual: ${reply.slice(0, 200)}`);
      assert.match(reply, /read_file|konten data/i, 'balasan harus menyertakan hasil tool yang terbaca');
      const a = store.get().agents.find((x) => x.id === 'nova');
      assert.ok(['idle', 'chatting'].includes(a.status), `status wajar setelah chat, aktual=${a.status}`);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
}

main().catch((e) => { console.error(e); process.exit(1); });
