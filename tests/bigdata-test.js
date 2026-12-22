'use strict';

const fs = require('node:fs');
const path = require('node:path');
const store = require('../lib/store');
const tools = require('../lib/tools');

const results = [];
const ctx = { agentId: 'atlas', taskId: null };
const SAMPLE = 'bigdata-contoh.csv';

function assert(cond, msg) { if (!cond) throw new Error(msg); }

async function check(name, fn) {
  const started = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  PASS  ${name}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  } catch (err) {
    results.push({ name, ok: false, error: err.message });
    console.log(`  FAIL  ${name}`);
    console.log(`        ↳ ${err.message}`);
  }
}

async function main() {
  console.log('\n=== BIG DATA & NETWORK TOOL TEST ===\n');
  store.load();
  const originalNetwork = store.get().settings.allowNetwork;
  const originalRead = store.get().settings.allowRead;
  const samplePath = path.join(store.WORKSPACE, SAMPLE);

  fs.writeFileSync(samplePath, [
    'nama,bulan,penjualan',
    'Splash,Januari,120',
    'Splash,Februari,150',
    'Rocket,Januari,200',
    'Rocket,Februari,175',
  ].join('\n'));

  store.update((s) => { s.settings.allowNetwork = false; s.settings.allowRead = true; });

  await check('Internet ditolak saat allowNetwork = false', async () => {
    let r = await tools.execute('web_search', { query: 'Agent Office' }, ctx);
    assert(!r.ok && /nonaktif/i.test(r.output), `web_search: ${r.output}`);
    r = await tools.execute('http_get', { url: 'https://example.com' }, ctx);
    assert(!r.ok && /nonaktif/i.test(r.output), `http_get: ${r.output}`);
  });

  await check('analyze_csv menghitung baris & statistik numerik', async () => {
    const r = await tools.execute('analyze_csv', { path: SAMPLE }, ctx);
    assert(r.ok === true, `gagal: ${r.output}`);
    assert(/Jumlah baris data: 4/.test(r.output), `jumlah baris salah: ${r.output}`);
    assert(/penjualan: min=120, max=200, rata-rata=161\.25/.test(r.output), `statistik salah: ${r.output}`);
    assert(/Kolom \(3\): nama, bulan, penjualan/.test(r.output), `kolom salah: ${r.output}`);
    console.log(`        ${r.output.split('\n').filter(Boolean).slice(0, 2).join(' | ')}`);
  });

  await check('read_lines membaca offset & batas tertentu', async () => {
    const r = await tools.execute('read_lines', { path: SAMPLE, offset: 1, limit: 2 }, ctx);
    assert(r.ok === true, `gagal: ${r.output}`);
    assert(/Baris 2-3/.test(r.output), `offset salah: ${r.output}`);
    assert(/Splash,Januari,120/.test(r.output) && /Splash,Februari,150/.test(r.output), 'isi baris salah');
  });

  await check('Path luar workspace ditolak (case-insensitive aman)', async () => {
    const r = await tools.execute('read_lines', { path: '../../package.json' }, ctx);
    assert(!r.ok && /ditolak/i.test(r.output), `path luar tidak ditolak: ${r.output}`);
  });

  await check('read_lines & analyze_csv patuh allowRead', async () => {
    store.update((s) => { s.settings.allowRead = false; });
    let r = await tools.execute('read_lines', { path: SAMPLE }, ctx);
    assert(!r.ok && /nonaktif/i.test(r.output), `read_lines: ${r.output}`);
    r = await tools.execute('analyze_csv', { path: SAMPLE }, ctx);
    assert(!r.ok && /nonaktif/i.test(r.output), `analyze_csv: ${r.output}`);
    store.update((s) => { s.settings.allowRead = true; });
  });

  await check('http_get menolak alamat privat/localhost', async () => {
    store.update((s) => { s.settings.allowNetwork = true; });
    for (const url of ['http://127.0.0.1:3100/api/status', 'http://localhost:11434', 'http://192.168.1.1']) {
      const r = await tools.execute('http_get', { url }, ctx);
      assert(!r.ok && /privat/i.test(r.output), `${url} tidak ditolak: ${r.output}`);
    }
  });

  await check('web_search live (DuckDuckGo / Wikipedia)', async () => {
    const r = await tools.execute('web_search', { query: 'Node.js fetch API' }, ctx);
    if (!r.ok) {
      console.log(`        SKIP (jaringan tidak tersedia): ${r.output.slice(0, 100)}`);
      return;
    }
    assert(r.output.length > 50, 'hasil terlalu pendek');
    assert(/^1\./.test(r.output), 'tidak ada hasil terformat');
    console.log(`        ${r.output.split('\n')[0].slice(0, 100)}`);
  });

  await check('http_get live ke situs publik', async () => {
    const r = await tools.execute('http_get', { url: 'https://example.com' }, ctx);
    if (!r.ok) {
      console.log(`        SKIP (jaringan tidak tersedia): ${r.output.slice(0, 100)}`);
      return;
    }
    assert(/HTTP 200/.test(r.output), `status bukan 200: ${r.output.slice(0, 100)}`);
    assert(/Example Domain/i.test(r.output), 'konten tidak sesuai');
  });

  try { fs.unlinkSync(samplePath); } catch {}
  store.update((s) => { s.settings.allowNetwork = originalNetwork; s.settings.allowRead = originalRead; });

  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log(`\n=== HASIL: ${passed}/${results.length} lulus, ${failed} gagal ===\n`);
  if (failed) process.exitCode = 1;
}

main().catch((err) => { console.error('Test crash:', err); process.exitCode = 1; });
