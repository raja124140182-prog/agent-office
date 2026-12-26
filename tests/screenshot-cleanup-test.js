const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawnSync } = require('node:child_process');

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

function listAoShotProcesses() {
  if (process.platform !== 'win32') return [];
  const ps = [
    "$ErrorActionPreference='SilentlyContinue';",
    "$p = Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('chrome.exe','msedge.exe') -and $_.CommandLine -and $_.CommandLine -like '*--user-data-dir=*ao-shot-*' };",
    "$p | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress"
  ].join(' ');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, encoding: 'utf8', timeout: 10000 });
  const out = String(r.stdout || '').trim();
  if (!out) return [];
  try {
    const parsed = JSON.parse(out);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch { return []; }
}

function listAoShotProfiles() {
  const tmp = os.tmpdir();
  try {
    return fs.readdirSync(tmp).filter((n) => n.startsWith('ao-shot-')).map((n) => path.join(tmp, n));
  } catch { return []; }
}

function isPng(buf) {
  return Buffer.isBuffer(buf) && buf.length > 24
    && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    && buf.toString('ascii', 12, 16) === 'IHDR';
}

async function main() {
  const { Toolbox } = require('../lib/tools');

  // Mini server lokal di port 5500 (whitelist screenshot)
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>AO Test</title>
  <style>body{font-family:Arial;background:#f6f0e6;color:#2b2b2b;margin:40px} .card{padding:24px;border:2px solid #d9c7a7;border-radius:12px;background:#fffaf0}</style>
  </head><body><div class="card"><h1>Agent Office Screenshot Test</h1><p>Bukti cleanup headless.</p></div></body></html>`;
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(5500, '127.0.0.1', resolve);
  });

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-shot-proof-'));
  const workspace = path.join(tmpRoot, 'ws');
  fs.mkdirSync(workspace, { recursive: true });
  const store = { get: () => ({ settings: { workspace, allowWrite: true, allowShell: true, allowRead: true } }) };
  const tools = new Toolbox(store);

  try {
    await test('screenshot cleanup: 3x berurutan, tidak ada proses/profil ao-shot tersisa', async () => {
      const browser = tools.findBrowser();
      if (!browser) {
        console.log('SKIP - browser headless tidak ditemukan (Chrome/Edge)');
        return;
      }

      const beforeProcs = listAoShotProcesses();
      const beforeProfiles = listAoShotProfiles();
      const results = [];

      for (let i = 1; i <= 3; i++) {
        const r = await tools.screenshotUrl({
          url: 'http://127.0.0.1:5500/',
          path: `screenshots/proof-${i}.png`,
          width: 1280,
          height: 800,
          waitMs: 500,
          timeoutMs: 25000,
        }, store.get().settings);
        results.push(r);
        assert.equal(r.ok, true, `screenshot ${i} harus sukses: ${r.output}`);
        const abs = path.join(workspace, `screenshots/proof-${i}.png`);
        const buf = fs.readFileSync(abs);
        assert.ok(isPng(buf), `proof-${i}.png harus PNG valid`);
        assert.ok(buf.length > 512, `proof-${i}.png terlalu kecil`);
        // setelah setiap screenshot, tidak boleh ada sisa proses ao-shot
        const midProcs = listAoShotProcesses();
        const midProfiles = listAoShotProfiles().filter((p) => !beforeProfiles.includes(p));
        console.log(`  screenshot ${i}: ok, bytes=${buf.length}, sisaProsesAoShot=${midProcs.length}, sisaProfilBaru=${midProfiles.length}`);
        assert.equal(midProcs.length, 0, `setelah screenshot ${i} masih ada proses ao-shot: ${JSON.stringify(midProcs.map(p=>p.ProcessId))}`);
        assert.equal(midProfiles.length, 0, `setelah screenshot ${i} masih ada profil ao-shot: ${midProfiles.join(', ')}`);
      }

      // Final check
      const afterProcs = listAoShotProcesses();
      const afterProfiles = listAoShotProfiles().filter((p) => !beforeProfiles.includes(p));
      console.log(`  beforeProcs=${beforeProcs.length} afterProcs=${afterProcs.length} beforeProfiles=${beforeProfiles.length} afterProfilesBaru=${afterProfiles.length}`);
      assert.equal(afterProcs.length, 0, 'tidak boleh ada proses ao-shot tersisa');
      assert.equal(afterProfiles.length, 0, 'tidak boleh ada folder profil ao-shot tersisa');

      // Bukti PNG valid
      for (let i = 1; i <= 3; i++) {
        const abs = path.join(workspace, `screenshots/proof-${i}.png`);
        const buf = fs.readFileSync(abs);
        const width = buf.readUInt32BE(16);
        const height = buf.readUInt32BE(20);
        console.log(`  proof-${i}.png: ${buf.length} bytes, ${width}x${height}`);
        assert.ok(width > 0 && height > 0);
      }
    });
  } finally {
    await new Promise((r) => server.close(r));
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
