'use strict';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3100';
const { authHeaders } = require('../scripts/api-token.js');
const results = [];

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function api(path, options) {
  const res = await fetch(BASE + path, {
    headers: { 'Content-Type': 'application/json', ...authHeaders(), ...((options || {}).headers || {}) },
    ...(options || {}),
    body: options?.body ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(150000),
  });
  return res.json().catch(() => ({ ok: false }));
}

async function check(name, fn) {
  const started = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - started });
    console.log(`  PASS  ${name}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  } catch (err) {
    results.push({ name, ok: false, ms: Date.now() - started, error: err.message });
    console.log(`  FAIL  ${name}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
    console.log(`        ↳ ${err.message}`);
  }
}

function assert(cond, msg) { if (!cond) throw new Error(msg); }

async function waitTask(id, timeoutMs = 150000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const s = await api('/api/state');
    const t = s.tasks.find((x) => x.id === id);
    if (t && ['done', 'failed'].includes(t.status)) return t;
    await sleep(1000);
  }
  throw new Error('Timeout menunggu tugas selesai');
}

async function main() {
  console.log('\n=== AGENT OFFICE SMOKE TEST ===');
  console.log(`Target: ${BASE}\n`);

  await check('Server & Ollama merespons', async () => {
    const s = await api('/api/status');
    assert(s.ok === true, 'server tidak ok');
    assert(s.ollama?.ok === true, `Ollama offline: ${s.ollama?.error}`);
    assert(s.ollama.models.length > 0, 'tidak ada model Ollama');
    console.log(`        model: ${s.ollama.models.join(', ')}`);
  });

  await check('State awal: 27 agen, 6 departemen, struktur kepala divisi & lantai', async () => {
    const s = await api('/api/state');
    assert(s.agents?.length === 27, `agen = ${s.agents?.length}`);
    assert(Object.keys(s.departments || {}).length === 6, 'departemen tidak lengkap');
    const floors = s.floors || {};
    assert(Object.keys(floors).length >= 6, `lantai = ${Object.keys(floors).length}`);
    for (const [dept, info] of Object.entries(s.departments || {})) {
      const head = s.agents.find((a) => a.id === info.headId);
      assert(head, `kepala divisi tidak ditemukan: ${dept}`);
      assert(head.department === dept, `kepala divisi departemen salah: ${dept}`);
      assert(head.isHead === true, `flag isHead tidak aktif: ${head.id}`);
    }
    assert(s.agents.some((a) => a.floor === 'leadership'), 'tidak ada agen di lantai pimpinan');
  });

  await check('Settings CPU/GPU/context tersimpan', async () => {
    await api('/api/settings', { method: 'POST', body: { numThread: 4, numGpu: 0, numCtx: 8192 } });
    let s = await api('/api/state');
    assert(s.settings.numThread === 4 && s.settings.numGpu === 0 && s.settings.numCtx === 8192, 'nilai tidak tersimpan');
    await api('/api/settings', { method: 'POST', body: { numThread: 0, numGpu: -1, numCtx: 4096 } });
    s = await api('/api/state');
    assert(s.settings.numThread === 0 && s.settings.numGpu === -1, 'restore gagal');
  });

  await check('Model per agen bisa diatur & direset', async () => {
    await api('/api/agent/kai/model', { method: 'POST', body: { model: 'hermes3:8b' } });
    let s = await api('/api/state');
    assert(s.agents.find((a) => a.id === 'kai').model === 'hermes3:8b', 'model tidak terset');
    await api('/api/agent/kai/model', { method: 'POST', body: { model: null } });
    s = await api('/api/state');
    assert(s.agents.find((a) => a.id === 'kai').model === null, 'reset model gagal');
  });

  await check('Akses file workspace & penolakan path luar', async () => {
    const ok = await api('/api/files?path=.');
    assert(ok.ok === true && Array.isArray(ok.items), 'list workspace gagal');
    const bad = await api('/api/files?path=' + encodeURIComponent('../../..'));
    assert(bad.ok === false, 'path luar workspace tidak ditolak');
  });

  await check('SSE mengirim event hello', async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(BASE + '/api/events', { headers: authHeaders(), signal: controller.signal });
      const reader = res.body.getReader();
      const { value } = await reader.read();
      const chunk = new TextDecoder().decode(value || new Uint8Array());
      assert(chunk.includes('event: hello'), `chunk tidak mengandung hello: ${chunk.slice(0, 80)}`);
    } finally { clearTimeout(timer); controller.abort(); }
  });

  await check('Routing otomatis: tugas coding → Engineering (ke kepala divisi)', async () => {
    const r = await api('/api/task', { method: 'POST', body: {
      title: 'Buat fungsi Python untuk menghitung deret Fibonacci',
      description: 'Tulis penjelasan singkat dan contoh pemakaiannya.',
    } });
    assert(r.ok === true, `create task gagal: ${r.error}`);
    assert(r.task.department === 'engineering', `department = ${r.task.department}`);
    assert(r.task.assignedTo === 'kai', `tugas tidak ke kepala divisi engineering: ${r.task.assignedTo}`);
    console.log(`        agen: ${r.task.assignedTo}`);
    const done = await waitTask(r.task.id);
    assert(done.status === 'done', `status = ${done.status}: ${done.result}`);
    assert((done.result || '').length > 40, 'hasil terlalu pendek');
    assert(done.review && typeof done.review.approved === 'boolean', 'QA gate tidak berjalan');
    console.log(`        QA: ${done.review.reviewer} — ${done.review.approved ? 'disetujui' : 'ditolak'}`);
  });

  await check('Tool system_info dipakai & hasil sesuai perangkat asli', async () => {
    const r = await api('/api/task', { method: 'POST', body: {
      title: 'Cek spesifikasi perangkat komputer ini',
      description: 'Ambil data asli OS, CPU, dan RAM lalu ringkas.',
      department: 'ops',
    } });
    assert(r.ok === true, `create task gagal: ${r.error}`);
    const done = await waitTask(r.task.id);
    assert(done.status === 'done', `status = ${done.status}: ${done.result}`);
    const toolsUsed = (done.steps || []).map((s) => s.tool);
    assert(toolsUsed.includes('system_info'), `tool terpakai: ${toolsUsed.join(', ') || 'tidak ada'}`);
    assert(/windows|linux|darwin/i.test(done.result), 'hasil tidak menyebut OS asli');
    console.log(`        tool: ${toolsUsed.join(', ')}`);
    console.log(`        hasil: ${done.result.slice(0, 140).replace(/\n/g, ' ')}…`);
  });

  await check('Chat agen menghasilkan balasan AI', async () => {
    const r = await api('/api/chat', { method: 'POST', body: {
      agentId: 'nova',
      message: 'Sebutkan nama dan departemenmu dalam satu kalimat.',
      scope: 'office',
      conversationId: 'office',
    } });
    assert(r.ok === true, `chat gagal: ${r.error}`);
    assert((r.reply || '').length > 15, `balasan terlalu pendek: ${r.reply}`);
    assert(!/^\s*\{/.test(r.reply), `balasan masih JSON mentah: ${r.reply}`);
    assert(!/"tool"\s*:/.test(r.reply), `balasan mengandung tool call: ${r.reply}`);
    const s = await api('/api/state');
    const a = s.agents.find((x) => x.id === 'nova');
    const sisa = a.chatUntil - Date.now();
    assert(sisa > 3000 && sisa <= 5200, `bubble chat bukan ~5 detik: ${sisa}ms`);
    assert(a.bubbleUntil && a.bubbleUntil - Date.now() <= 5200, 'bubbleUntil tidak diatur');
    console.log(`        balasan: ${r.reply.slice(0, 140).replace(/\n/g, ' ')}…`);
    console.log(`        bubble chat: ${(sisa / 1000).toFixed(1)} detik`);
  });

  await check('Tugas kreatif tidak menolak workspace kosong', async () => {
    const r = await api('/api/task', { method: 'POST', body: {
      title: 'Desain rumah sederhana 2 kamar',
      description: 'Berikan konsep denah, pembagian ruang, dan pilihan material.',
      department: 'design',
    } });
    assert(r.ok === true, 'gagal membuat tugas desain');
    const done = await waitTask(r.task.id);
    assert(done.status === 'done', `status = ${done.status}: ${done.result}`);
    assert(!/belum dapat|tidak dapat|menunggu (file|direktori)|workspace kosong/i.test(done.result),
      `agen masih menolak: ${done.result}`);
    assert(/kamar|denah|ruang|dapur|material/i.test(done.result), 'hasil tidak berisi desain nyata');
    console.log(`        agen: ${r.task.assignedTo}`);
  });

  await check('Tugas kreatif judul singkat tidak minta klarifikasi', async () => {
    const r = await api('/api/task', { method: 'POST', body: {
      title: 'design',
      department: 'design',
    } });
    assert(r.ok === true, 'gagal membuat tugas desain');
    const done = await waitTask(r.task.id);
    assert(done.status === 'done', `status = ${done.status}: ${done.result}`);
    assert(!/membutuhkan informasi|butuh informasi|kriteria|tidak dapat|belum dapat|menunggu/i.test(done.result),
      `agen masih minta klarifikasi: ${done.result}`);
    assert(/denah|ruang|kamar|warna|gaya|material|layout|konsep|tampilan/i.test(done.result),
      'hasil tidak berisi desain nyata');
    console.log(`        hasil: ${done.result.slice(0, 120).replace(/\n/g, ' ')}…`);
  });

  await check('Dua tugas bersamaan tetap stabil', async () => {
    const a = await api('/api/task', { method: 'POST', body: {
      title: 'Buat fungsi JavaScript untuk memvalidasi email',
      department: 'engineering',
    } });
    const b = await api('/api/task', { method: 'POST', body: {
      title: 'Rangkum riset singkat tentang REST API',
      department: 'research',
    } });
    assert(a.ok && b.ok, 'gagal membuat dua tugas');
    const [da, db] = await Promise.all([waitTask(a.task.id), waitTask(b.task.id)]);
    assert(da.status === 'done', `tugas A = ${da.status}`);
    assert(db.status === 'done', `tugas B = ${db.status}`);
    console.log(`        agen: ${a.task.assignedTo} & ${b.task.assignedTo}`);
  });

  await check('Rapat interaktif menghasilkan transkrip AI', async () => {
    await api('/api/meeting/end', { method: 'POST' });
    const before = await api('/api/state');
    const beforeCount = before.messages.filter((m) => m.kind === 'meeting').length;
    const r = await api('/api/meeting', { method: 'POST', body: {
      topic: 'Strategi meningkatkan kualitas laporan mingguan',
    } });
    assert(r.ok === true, `rapat gagal: ${r.error}`);
    const peserta = r.meeting.participants?.length || 0;
    assert(peserta >= 5, `peserta rapat terlalu sedikit: ${peserta}`);
    assert(r.meeting.turns.length === peserta, `jumlah giliran = ${r.meeting.turns.length}, peserta = ${peserta}`);
    assert(r.meeting.turns.every((t) => (t.reply || '').length > 20), 'ada giliran kosong');
    const s = await api('/api/state');
    assert(s.meeting.status === 'done', `status rapat = ${s.meeting.status}`);
    assert(s.meeting.aborted !== true, 'rapat normal ditandai aborted');
    const transcript = s.messages.filter((m) => m.kind === 'meeting');
    assert(transcript.length - beforeCount === peserta, `pesan rapat baru = ${transcript.length - beforeCount}`);
    console.log(`        pembicara: ${r.meeting.turns.map((t) => t.name).join(', ')}`);
  });

  await check('Akhiri rapat menghentikan giliran berikutnya', async () => {
    await api('/api/meeting/end', { method: 'POST' });
    fetch(BASE + '/api/meeting', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ topic: 'Rapat yang akan dihentikan' }),
    }).catch(() => {});
    await sleep(400);
    const stopped = await api('/api/meeting/end', { method: 'POST' });
    assert(stopped.ok === true, 'endpoint akhir rapat gagal');
    await sleep(1800);
    const s = await api('/api/state');
    const peserta = s.meeting?.participants?.length || 0;
    assert(s.meeting.aborted === true, 'flag aborted tidak terset');
    assert(s.meeting.turns.length < peserta, `giliran tetap jalan: ${s.meeting.turns.length}/${peserta}`);
    assert(s.meeting.status === 'done', `status = ${s.meeting.status}`);
    console.log(`        giliran sebelum dihentikan: ${s.meeting.turns.length}/${peserta}`);
  });

  await check('Jam Kerja mendudukkan agen di meja masing-masing', async () => {
    const on = await api('/api/workhours', { method: 'POST', body: { active: true } });
    assert(on.ok === true, 'gagal mengaktifkan jam kerja');
    const s = await api('/api/state');
    assert(s.settings.workHours === true, 'flag workHours tidak terset');
    assert(s.agents.every((a) => a.target.x === a.desk.x && a.target.y === a.desk.y),
      'ada agen yang tidak diarahkan ke mejanya');
    assert(s.agents.filter((a) => !a.taskId).every((a) => a.status === 'idle' || a.status === 'walking'),
      'agen tanpa tugas dalam status tidak wajar saat jam kerja');
    console.log(`        ${s.agents.length} agen di meja masing-masing (status tetap sesuai tugas)`);
    const off = await api('/api/workhours', { method: 'POST', body: { active: false } });
    assert(off.ok === true, 'gagal menonaktifkan jam kerja');
    assert((await api('/api/state')).settings.workHours === false, 'flag workHours tidak kembali');
  });

  await check('Reset kantor berhasil', async () => {
    const r = await api('/api/reset', { method: 'POST' });
    assert(r.ok === true, 'reset gagal');
    const s = await api('/api/state');
    assert(s.tasks.length === 0, `sisa tugas: ${s.tasks.length}`);
  });

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log(`\n=== HASIL: ${passed}/${results.length} lulus, ${failed} gagal ===\n`);
  if (failed) process.exitCode = 1;
}

main().catch((err) => { console.error('Test crash:', err); process.exitCode = 1; });
