'use strict';

/**
 * Tes rute API server (terisolasi).
 * Menjalankan server.js sebagai proses anak dengan data dir & workspace sementara,
 * lalu memverifikasi rute utama tidak error dan aturan proyek/feedback berlaku.
 * Tidak menyentuh data/state.json asli maupun instance 3100.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = 3197 + Math.floor(Math.random() * 200);
// Token diacak saat runtime (tidak ada kredensial di source).
const TOKEN = crypto.randomBytes(18).toString('hex');

function request(method, urlPath, body, opts = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const headers = {
      Origin: `http://127.0.0.1:${PORT}`,
      Host: `127.0.0.1:${PORT}`,
      ...(opts.noToken ? {} : { 'x-agent-office-token': TOKEN }),
      ...(opts.headers || {}),
      ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
    };
    const req = http.request({
      host: '127.0.0.1',
      port: PORT,
      path: urlPath,
      method,
      headers,
    }, (res) => {
      let raw = '';
      const chunks = [];
      res.on('data', (c) => { raw += c; chunks.push(c); });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch { parsed = raw; }
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: parsed,
          bytes: Buffer.concat(chunks).length,
        });
      });
    });
    req.on('error', (error) => reject(new Error(`${method} ${urlPath}: ${error.message}`)));
    if (data) req.write(data);
    req.end();
  });
}

function waitForServer(child, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error('Server tidak siap dalam batas waktu. Output: ' + out.slice(-400))), timeoutMs);
    const onData = (buf) => {
      out += buf.toString();
      if (/Agent Office siap/.test(out)) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error('Server keluar lebih awal (kode ' + code + '). Output: ' + out.slice(-400)));
    });
  });
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-srv-routes-'));
  const dataDir = path.join(dir, 'data');
  const workspace = path.join(dir, 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'state.json'), JSON.stringify({
    projects: [{ id: 'route-reconcile-project', title: 'Route reconcile', prompt: 'Review this project.',
      status: 'executing', needsSpecReview: true, currentSpec: { version: 1, requirements: [], hash: 'legacy-invalid-hash' } }],
    tasks: [], messages: [],
  }));

  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      AGENT_OFFICE_DATA_DIR: dataDir,
      AGENT_OFFICE_WORKSPACE: workspace,
      AGENT_OFFICE_API_TOKEN: TOKEN,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  try {
    await waitForServer(child);

    const status = await request('GET', '/api/status');
    assert.equal(status.status, 200, 'GET /api/status harus 200');
    assert.equal(status.body.ok, true, '/api/status ok');
    assert.equal(status.body.agents, 27, 'jumlah agen 27');
    assert.equal(status.body.llmApiKeySet !== undefined, true, 'status memuat llmApiKeySet (bukan key)');
    // Status generate gambar: default provider luar, lokal mati, tanpa secret.
    assert.ok(status.body.image, '/api/status memuat info image');
    assert.equal(status.body.image.provider, 'auto', 'provider gambar default auto');
    assert.equal(status.body.image.localEnabled, false, 'jalur lokal default mati');
    assert.equal(status.body.image.localPrimary, false, 'lokal bukan jalur utama');
    assert.deepEqual(status.body.image.order, ['cloudflare', 'pollinations'], 'urutan provider luar');
    assert.equal(/apiKey|token|secret/i.test(JSON.stringify(status.body.image).replace(/cloudflareApiTokenSet|pollinationsKeyless|cloudflareConfigured/g, '')), false, 'status gambar tidak memuat secret');

    const state = await request('GET', '/api/state');
    assert.equal(state.status, 200, 'GET /api/state harus 200');
    assert.ok(state.body && Array.isArray(state.body.agents), '/api/state mengembalikan state dengan agents');
    assert.equal(state.body.settings.llmApiKey, '', 'llmApiKey disanitasi jadi kosong');
    assert.equal(typeof state.body.settings.llmApiKeySet, 'boolean', 'llmApiKeySet berupa flag boolean');
    assert.equal(state.body.settings.apiToken, '', 'apiToken tidak diekspos');

    // Rute proyek: id tidak ada -> 400 dengan pesan jelas (bukan crash 500)
    const confirm = await request('POST', '/api/project/tidak-ada/confirm', { confirm: false, feedback: 'x' });
    assert.equal(confirm.status, 400, 'proyek tidak ditemukan harus 400');
    assert.match(String(confirm.body.error || ''), /tidak ditemukan/i);

    // Rute task run untuk task tidak ada -> 404
    const run = await request('POST', '/api/task/tidak-ada/run', {});
    assert.equal(run.status, 404, 'task tidak ditemukan harus 404');

    // Rute arsip: daftar arsip aman & tidak menghapus apa pun
    const archList = await request('GET', '/api/tasks/archive');
    assert.equal(archList.status, 200, 'GET /api/tasks/archive harus 200');
    assert.equal(archList.body.ok, true, '/api/tasks/archive ok');
    assert.ok(Array.isArray(archList.body.items), 'items berupa array');
    assert.equal(archList.body.items.length, 0, 'arsip awal kosong');
    const archSearch = await request('GET', '/api/tasks/archive?q=zzz');
    assert.equal(archSearch.status, 200, 'pencarian arsip 200');
    assert.equal(archSearch.body.total, 0, 'pencarian arsip tanpa hasil = 0');
    const archMissing = await request('POST', '/api/task/tidak-ada/archive', { reason: 'manual' });
    assert.equal(archMissing.status, 404, 'arsip tugas tidak ada harus 404');
    const unarchMissing = await request('POST', '/api/task/tidak-ada/unarchive', {});
    assert.equal(unarchMissing.status, 404, 'buka arsip tugas tidak ada harus 404');

    // Settings arsip otomatis dapat diubah & tersimpan
    const setArchive = await request('POST', '/api/settings', { autoArchive: true, autoArchiveFinalDays: 5, autoArchiveMaxAgeDays: 20 });
    assert.equal(setArchive.status, 200, 'settings arsip diterima');
    const stateAfter = await request('GET', '/api/state');
    assert.equal(stateAfter.body.settings.autoArchiveFinalDays, 5, 'autoArchiveFinalDays tersimpan');
    assert.equal(stateAfter.body.settings.autoArchiveMaxAgeDays, 20, 'autoArchiveMaxAgeDays tersimpan');

    // Settings generate gambar: provider bisa dipilih, jalur lokal bisa dimatikan/dinyalakan,
    // dan token Cloudflare tidak pernah dikembalikan ke klien.
    const setImage = await request('POST', '/api/settings', {
      imageProvider: 'pollinations', imageLocalEnabled: false, imageTimeoutMs: 30000,
      cloudflareApiToken: 'rahasia-uji-123', cloudflareAccountId: 'akun-uji',
    });
    assert.equal(setImage.status, 200, 'settings gambar diterima');
    assert.equal(setImage.body.settings.cloudflareApiToken, '', 'token Cloudflare disanitasi jadi kosong');
    assert.equal(setImage.body.settings.cloudflareApiTokenSet, true, 'flag token Cloudflare tersimpan');
    assert.equal(/rahasia-uji-123/.test(JSON.stringify(setImage.body)), false, 'token Cloudflare tidak bocor di respons');
    const stateImg = await request('GET', '/api/state');
    assert.equal(stateImg.body.settings.imageProvider, 'pollinations', 'imageProvider tersimpan');
    assert.equal(stateImg.body.settings.imageLocalEnabled, false, 'imageLocalEnabled tersimpan');
    assert.equal(stateImg.body.settings.imageTimeoutMs, 30000, 'imageTimeoutMs tersimpan');
    assert.equal(stateImg.body.settings.cloudflareApiToken, '', 'token tidak diekspos di /api/state');
    assert.equal(/rahasia-uji-123/.test(JSON.stringify(stateImg.body)), false, 'token tidak bocor di /api/state');
    const statusImg = await request('GET', '/api/status');
    assert.deepEqual(statusImg.body.image.order, ['pollinations', 'cloudflare'], 'urutan mengikuti preferensi provider');
    // Nilai provider tidak dikenal dinormalisasi ke auto.
    await request('POST', '/api/settings', { imageProvider: 'ngawur' });
    const stateImg2 = await request('GET', '/api/state');
    assert.equal(stateImg2.body.settings.imageProvider, 'auto', 'provider tidak dikenal -> auto');

    // Model per tugas tersimpan tanpa mengubah model bawaan agen
    const agentsBefore = (await request('GET', '/api/state')).body.agents.map((a) => `${a.id}:${a.model}`).join('|');
    const created = await request('POST', '/api/task', {
      title: 'Tugas model khusus', description: 'uji model per tugas', department: 'engineering',
      model: 'oc/deepseek-v4.1-flash-free', _bypassProjectIntake: true, _skipAutoRun: true,
    });
    assert.equal(created.status, 201, 'POST /api/task 201');
    const createdTask = (await request('GET', '/api/state')).body.tasks.find((t) => t.id === created.body.task.id);
    assert.equal(createdTask.model, 'oc/deepseek-v4.1-flash-free', 'model per tugas tersimpan');
    const agentsAfter = (await request('GET', '/api/state')).body.agents.map((a) => `${a.id}:${a.model}`).join('|');
    assert.equal(agentsAfter, agentsBefore, 'mapping model per agen tidak berubah');

    const unscopedChat = await request('POST', '/api/chat', { agentId: 'nova', message: 'scope required' });
    assert.equal(unscopedChat.status, 400, 'chat tanpa scope deterministik ditolak');
    const badConversation = await request('POST', '/api/chat', {
      agentId: 'nova', message: 'scope mismatch', taskId: createdTask.id,
      conversationId: 'task:arbitrary',
    });
    assert.equal(badConversation.status, 400, 'conversationId harus cocok dengan task tersimpan');
    const badProject = await request('POST', '/api/chat', {
      agentId: 'nova', message: 'project mismatch', taskId: createdTask.id,
      projectId: 'project-arbitrary',
    });
    assert.equal(badProject.status, 400, 'projectId klien tidak boleh mengesampingkan relasi task');
    const missingReconcileActor = await request('POST', '/api/project/tidak-ada/reconcile-spec', { decision: 'accept_current' });
    assert.equal(missingReconcileActor.status, 400, 'rekonsiliasi tanpa aktor tercatat ditolak');
    const spoofedReconcileActor = await request('POST', '/api/project/route-reconcile-project/reconcile-spec', {
      actor: 'forged-body-user', decision: 'revise', revisionText: 'Add a verifiable review requirement.',
    });
    assert.equal(spoofedReconcileActor.status, 200, 'API token terautentikasi dapat mengirim rekonsiliasi');
    assert.equal(spoofedReconcileActor.body.project.specReconciliation.actor, 'authenticated-api-operator', 'actor ditetapkan server, bukan body');
    assert.equal(spoofedReconcileActor.body.project.needsSpecReview, true, 'route reconcile tidak menghapus review');
    const missingPromotionActor = await request('POST', '/api/agent/neo/memory/no-memory/promote-global', {});
    assert.equal(missingPromotionActor.status, 400, 'promosi memori global tanpa aktor tercatat ditolak');

    // Jalur eskalasi: stop lalu revise di tugas & proyek yang sama, tanpa menghapus riwayat.
    const stopped = await request('POST', `/api/task/${createdTask.id}/stop`, { note: 'Hentikan untuk revisi uji' });
    assert.equal(stopped.status, 200, 'POST /api/task/:id/stop 200');
    assert.equal(stopped.body.task.status, 'stopped_for_revision');
    assert.equal(stopped.body.task.history, 1);
    const revised = await request('POST', `/api/task/${createdTask.id}/revise`, { feedback: 'Perbaiki bukti uji' });
    assert.equal(revised.status, 200, 'POST /api/task/:id/revise 200');
    assert.equal(revised.body.task.id, createdTask.id, 'revisi tetap di tugas yang sama');
    assert.equal(revised.body.task.history, 2, 'riwayat stop + revisi tersambung');
    const stateRev = await request('GET', '/api/state');
    const taskRev = stateRev.body.tasks.find((t) => t.id === createdTask.id);
    assert.ok(taskRev, 'tugas tidak dihapus saat revisi');
    assert.ok(Array.isArray(taskRev.history) && taskRev.history.length >= 2, 'riwayat lama tersimpan');
    assert.ok(taskRev.history.some((h) => /Hentikan untuk revisi uji/.test(String(h.result || ''))), 'result lama tersambung di history (tidak dihapus)');
    assert.match(String(taskRev.description || ''), /\[Revisi eskalasi\]/, 'catatan revisi tercatat di deskripsi');

    // Chat per tugas via API: POST pesan -> GET hanya tugas itu -> DELETE (bukti tugas tetap).
    const chatPost = await request('POST', `/api/task/${createdTask.id}/chat`, { message: 'Diskusi khusus tugas ini' });
    assert.equal(chatPost.status, 200, 'POST /api/task/:id/chat 200');
    const chatGet = await request('GET', `/api/task/${createdTask.id}/chat`);
    assert.equal(chatGet.status, 200, 'GET /api/task/:id/chat 200');
    assert.ok(Array.isArray(chatGet.body.messages), 'respons chat memuat daftar pesan');
    assert.ok(chatGet.body.messages.some((m) => /Diskusi khusus tugas ini/.test(String(m.text || ''))), 'pesan chat tugas tersimpan & terbaca');
    assert.ok(chatGet.body.messages.every((m) => String(m.taskId || '') === String(createdTask.id)), 'chat hanya milik tugas ini (tidak bercampur)');
    const chatMissing = await request('GET', '/api/task/tidak-ada/chat');
    assert.equal(chatMissing.status, 404, 'GET chat tugas tidak ada -> 404');
    const chatDel = await request('DELETE', `/api/task/${createdTask.id}/chat`);
    assert.equal(chatDel.status, 200, 'DELETE /api/task/:id/chat 200');
    assert.ok(chatDel.body.removed >= 1, 'jumlah pesan chat terhapus dilaporkan');
    const chatGet2 = await request('GET', `/api/task/${createdTask.id}/chat`);
    assert.equal(chatGet2.body.messages.length, 0, 'chat tugas kosong setelah dihapus manual');
    const stateAfterChatDel = await request('GET', '/api/state');
    const taskAfterChatDel = stateAfterChatDel.body.tasks.find((t) => t.id === createdTask.id);
    assert.ok(taskAfterChatDel, 'tugas TIDAK ikut terhapus saat chat tugas dihapus');
    assert.ok(Array.isArray(taskAfterChatDel.history) && taskAfterChatDel.history.length >= 2, 'riwayat inti tugas tetap utuh setelah chat dihapus');

    // Rute Execute/Stop/Tutup proyek: id tidak ada -> 404 jelas (bukan crash 500).
    const execMissing = await request('POST', '/api/task/tidak-ada/execute', {});
    assert.equal(execMissing.status, 404, 'POST /api/task/:id/execute untuk task tidak ada harus 404');
    const projExecMissing = await request('POST', '/api/project/tidak-ada/execute', {});
    assert.equal(projExecMissing.status, 404, 'POST /api/project/:id/execute untuk proyek tidak ada harus 404');
    const projStopMissing = await request('POST', '/api/project/tidak-ada/stop', {});
    assert.equal(projStopMissing.status, 404, 'POST /api/project/:id/stop untuk proyek tidak ada harus 404');
    const projCloseMissing = await request('POST', '/api/project/tidak-ada/close', { confirm: true, reason: 'x' });
    assert.equal(projCloseMissing.status, 404, 'POST /api/project/:id/close untuk proyek tidak ada harus 404');

    // /api/status memuat ringkasan status proyek + batas kerja bersamaan + kebijakan render lokal.
    const statusStuck = await request('GET', '/api/status');
    assert.equal(statusStuck.status, 200);
    assert.equal(typeof statusStuck.body.projectsByStatus, 'object', 'status memuat ringkasan status proyek');
    assert.ok(Array.isArray(statusStuck.body.stuckProjects), 'status memuat daftar proyek stuck');
    assert.ok(Array.isArray(statusStuck.body.closedProjects), 'status memuat daftar proyek tertutup');
    assert.equal(statusStuck.body.maxConcurrentTasks, 2, 'batas kerja bersamaan default 2');
    assert.equal(statusStuck.body.imageLocalEnabled, false, 'render lokal tetap mati');
    assert.equal(/apiKey|token|secret/i.test(JSON.stringify(statusStuck.body).replace(/llmApiKeySet|cloudflareApiTokenSet|cloudflareConfigured|pollinationsKeyless/g, '')), false, 'status tidak memuat secret');

    // Batas kerja bersamaan dapat diatur (clamp 1-5) tanpa mengubah mapping model agen.
    const setConc = await request('POST', '/api/settings', { maxConcurrentTasks: 1 });
    assert.equal(setConc.status, 200, 'settings maxConcurrentTasks diterima');
    const statusConc = await request('GET', '/api/status');
    assert.equal(statusConc.body.maxConcurrentTasks, 1, 'maxConcurrentTasks tersimpan');
    await request('POST', '/api/settings', { maxConcurrentTasks: 99 });
    const statusConc2 = await request('GET', '/api/status');
    assert.equal(statusConc2.body.maxConcurrentTasks, 2, 'nilai di luar 1-5 kembali ke default 2');
    const agentsAfterConc = (await request('GET', '/api/state')).body.agents.map((a) => `${a.id}:${a.model}`).join('|');
    assert.equal(agentsAfterConc, agentsBefore, 'mapping model per agen tetap tidak berubah');

    // Aset .webp dari public/assets harus disajikan dengan content-type image/webp.
    const assetsDir = path.join(ROOT, 'public', 'assets');
    const createdAssetsDir = !fs.existsSync(assetsDir);
    fs.mkdirSync(assetsDir, { recursive: true });
    const probeName = '_route-probe.webp';
    const probePath = path.join(assetsDir, probeName);
    const hadProbe = fs.existsSync(probePath);
    if (!hadProbe) {
      // Header RIFF....WEBP + isi dummy: cukup untuk menguji MIME & penyajian statis.
      fs.writeFileSync(probePath, Buffer.concat([
        Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WEBP'),
        Buffer.from('VP8L'), Buffer.from([0, 0, 0, 0]),
      ]));
    }
    try {
      const webp = await request('GET', `/assets/${probeName}`);
      assert.equal(webp.status, 200, 'GET /assets/*.webp harus 200');
      assert.equal(String(webp.headers['content-type'] || '').toLowerCase(), 'image/webp', 'content-type .webp harus image/webp');
      assert.ok(webp.bytes > 0, 'isi berkas .webp tersaji');
    } finally {
      if (!hadProbe) { try { fs.unlinkSync(probePath); } catch {} }
      if (createdAssetsDir) { try { fs.rmdirSync(assetsDir); } catch {} }
    }

    console.log('OK  - rute API server berjalan tanpa error (isolated)');
  } finally {
    try { child.kill(); } catch {}
    await new Promise((r) => setTimeout(r, 200));
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

main().catch((err) => {
  console.error('FAIL- rute API server');
  console.error(err && err.stack || err);
  process.exit(1);
});
