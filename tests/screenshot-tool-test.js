'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { Toolbox, DEFINITIONS } = require('../lib/tools');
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

function startLocalPage() {
  return new Promise((resolve) => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body style="margin:0;background:#123456;color:white;font-family:sans-serif"><h1>Agent Office Screenshot Test</h1><p>Bukti halaman lokal.</p></body></html>');
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

async function main() {
  console.log('=== TES TOOL SCREENSHOT & IZIN DEPARTEMEN ===');

  await test('screenshot_url terdaftar dengan argumen lengkap', () => {
    const def = DEFINITIONS.find((d) => d.name === 'screenshot_url');
    assert(def, 'screenshot_url wajib ada di DEFINITIONS');
    for (const arg of ['url', 'path', 'width', 'height', 'waitMs']) {
      assert(arg in def.args, `argumen ${arg} wajib ada`);
    }
  });

  await test('hanya Engineering yang boleh screenshot_url / shell / write_file; QA read-only', async () => {
    const { dir, store } = createIsolatedStore('ao-perm-');
    try {
      store.update((s) => { s.settings.allowWrite = true; s.settings.allowShell = true; });
      const tools = new Toolbox(store);
      const kai = await tools.execute('screenshot_url', { url: 'http://127.0.0.1:3100/', path: 'screenshots/no-run.png' }, { agentId: 'kai' });
      assert(!/Akses ditolak/.test(kai.output), 'Engineering tidak boleh ditolak izin departemen');
      const aegis = await tools.execute('screenshot_url', { url: 'http://127.0.0.1:3100/', path: 'screenshots/qa.png' }, { agentId: 'aegis' });
      assert.equal(aegis.ok, false);
      assert.match(aegis.output, /Akses ditolak.*engineering/);
      for (const tool of ['run_command', 'write_file', 'generate_image']) {
        const r = await tools.execute(tool, { command: 'echo x', path: 'x.txt', content: 'x', prompt: 'x' }, { agentId: 'aegis' });
        assert.equal(r.ok, false, `QA tidak boleh ${tool}`);
        assert.match(r.output, /Akses ditolak/);
      }
      const read = await tools.execute('list_files', { path: '.' }, { agentId: 'aegis' });
      assert.equal(read.ok, true, 'QA tetap boleh membaca file bukti');
      const ops = await tools.execute('screenshot_url', { url: 'http://127.0.0.1:3100/' }, { agentId: 'bolt' });
      assert.equal(ops.ok, false, 'ops bukan Engineering, tidak boleh screenshot');
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('URL validation menolak host luar, LAN, file://, dan port non-proyek', () => {
    const { dir, store } = createIsolatedStore('ao-url-');
    try {
      const tools = new Toolbox(store);
      const s = store.get().settings;
      assert.equal(tools.validateScreenshotUrl('http://127.0.0.1:3100/', s), 'http://127.0.0.1:3100/');
      assert.equal(tools.validateScreenshotUrl('http://localhost:3000/index.html', s), 'http://localhost:3000/index.html');
      for (const bad of ['https://example.com/', 'http://192.168.1.10:3000/', 'http://10.0.0.5/', 'file:///C:/secret', 'http://127.0.0.1:22/', 'http://user:pass@127.0.0.1:3100/']) {
        assert.throws(() => tools.validateScreenshotUrl(bad, s), `URL harus ditolak: ${bad}`);
      }
    } finally { cleanupIsolatedStore(dir); }
  });

  await test('screenshot_url menghasilkan file PNG nyata dengan ukuran & dimensi jujur', async () => {
    const { dir, store } = createIsolatedStore('ao-real-shot-');
    const { srv, port } = await startLocalPage();
    try {
      store.update((s) => {
        s.settings.allowWrite = true;
        s.settings.screenshotAllowedPorts = [port];
      });
      const tools = new Toolbox(store);
      const res = await tools.execute('screenshot_url', {
        url: `http://127.0.0.1:${port}/`,
        path: 'screenshots/bukti.png',
        width: 960, height: 600, waitMs: 300,
      }, { agentId: 'kai' });
      assert.equal(res.ok, true, 'screenshot gagal: ' + res.output);
      assert.equal(res.screenshot.status, 'success');
      assert.equal(res.screenshot.path, 'screenshots/bukti.png');
      assert.equal(res.screenshot.width, 960);
      assert.equal(res.screenshot.height, 600);
      assert(res.screenshot.bytes > 512, 'file PNG tidak boleh kosong');
      const abs = path.join(store.get().settings.workspace, 'screenshots', 'bukti.png');
      const data = fs.readFileSync(abs);
      assert(data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'tanda PNG harus nyata');
      assert.equal(data.readUInt32BE(16), 960);
      assert.equal(data.readUInt32BE(20), 600);
      assert.match(res.output, /path=screenshots\/bukti\.png/);

      const escape = await tools.execute('screenshot_url', { url: `http://127.0.0.1:${port}/`, path: '../luar.png' }, { agentId: 'kai' });
      assert.equal(escape.ok, false, 'output di luar workspace wajib ditolak');
    } finally {
      srv.close();
      cleanupIsolatedStore(dir);
    }
  });

  await test('gerbang bukti menolak delegasi/baca/teks dan menerima file+tes+screenshot nyata', async () => {
    const { dir, store } = createIsolatedStore('ao-evidence-');
    const { srv, port } = await startLocalPage();
    try {
      store.update((s) => {
        s.settings.allowWrite = true;
        s.settings.screenshotAllowedPorts = [port];
      });
      const tools = new Toolbox(store);
      const llm = new LLMClient(store);
      llm.chat = async () => JSON.stringify({ approved: true, note: 'QA setuju.' });
      const engine = new AgentEngine({ store, llm, tools });

      const task = await engine.createTask({
        title: 'Ambil screenshot bukti halaman lokal',
        description: 'Jalankan server tes dan simpan screenshot nyata',
        department: 'engineering',
        _bypassProjectIntake: true,
        _skipAutoRun: true,
      });
      const bad = await engine.processTask(task.id);
      let t = store.get().tasks.find((x) => x.id === task.id);
      assert.equal(t.status, 'queued', 'tugas tanpa bukti tidak boleh DONE: ' + t.status);
      assert(/Gerbang|belum lengkap/i.test(String(t.review.note || '')), 'catatan harus menjelaskan kekurangan bukti');

      // Lengkapi bukti nyata lewat tool Engineering yang sah.
      const shot = await tools.execute('screenshot_url', { url: `http://127.0.0.1:${port}/`, path: 'screenshots/final.png', width: 800, height: 500, waitMs: 200 }, { agentId: 'kai' });
      assert.equal(shot.ok, true);
      const written = await tools.execute('write_file', { path: 'EVIDENCE.md', content: '# Bukti\nScreenshot: screenshots/final.png\n' }, { agentId: 'kai' });
      assert.equal(written.ok, true);
      store.update((s) => {
        const item = s.tasks.find((x) => x.id === task.id);
        item.steps.push(
          { at: Date.now(), tool: 'screenshot_url', args: { url: `http://127.0.0.1:${port}/`, path: 'screenshots/final.png' }, ok: true, output: shot.output, screenshot: shot.screenshot },
          { at: Date.now(), tool: 'write_file', args: { path: 'EVIDENCE.md', content: '# Bukti' }, ok: true, output: written.output },
          { at: Date.now(), tool: 'run_command', args: { command: 'npm run test:all' }, ok: true, output: 'Total: 21, Lulus: 21, Gagal: 0' },
        );
      });
      await engine.reviewTask(task.id, 'kai', 'Screenshot: screenshots/final.png, EVIDENCE.md, tes lulus 21/21');
      t = store.get().tasks.find((x) => x.id === task.id);
      assert.equal(t.status, 'done', 'dengan bukti lengkap boleh DONE, aktual=' + t.status + ' note=' + t.review.note);
      assert.equal(t.review.evidence.ok, true);
      assert.equal(t.review.evidence.screenshots.length, 1);

      // QA read-only tidak dikenakan gerbang produksi screenshot.
      const qaTask = await engine.createTask({ title: 'Verifikasi bukti screenshot', description: 'Periksa file bukti', department: 'qa', _bypassProjectIntake: true, _skipAutoRun: true });
      assert.equal((await engine.verifyEvidence(qaTask)).required, false);
    } finally {
      srv.close();
      cleanupIsolatedStore(dir);
    }
  });

  console.log(`\n=== HASIL: ${pass}/${pass + fail} lulus ===`);
  if (fail) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
