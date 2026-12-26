'use strict';

// Monitor test berkelanjutan. Berhenti jika data/STOP_TEST.flag ada.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const { authHeaders } = require('../scripts/api-token.js');
const LOG = path.join(ROOT, 'data', 'continuous-test.log');
const STOP_FLAG = path.join(ROOT, 'data', 'STOP_TEST.flag');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:3100';
const INTERVAL = Math.max(30000, Number(process.env.MONITOR_INTERVAL_MS || 5 * 60 * 1000));

// Test dijalankan pada server & data terpisah agar tidak menghapus pekerjaan user.
const TEST_PORT = Number(process.env.MONITOR_TEST_PORT || 3101);
const TEST_BASE = `http://127.0.0.1:${TEST_PORT}`;
const TEST_DATA = path.join(ROOT, 'data', 'test-state');
const TEST_WORKSPACE = path.join(ROOT, 'data', 'test-workspace');
let testServer = null;

const SUITES = [
  { name: 'smoke', file: 'tests/smoke-test.js', timeout: 180000 },
  { name: 'tool-report', file: 'tests/tool-report-test.js', timeout: 60000 },
  { name: 'bigdata', file: 'tests/bigdata-test.js', timeout: 120000 },
  { name: 'movement', file: 'tests/movement-test.js', timeout: 60000 },
  { name: 'hourly-report', file: 'tests/hourly-report.js', timeout: 30000 },
];

function stamp() {
  return new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function testEnv() {
  return {
    ...process.env,
    NO_COLOR: '1',
    BASE_URL: TEST_BASE,
    AGENT_OFFICE_DATA_DIR: TEST_DATA,
    AGENT_OFFICE_WORKSPACE: TEST_WORKSPACE,
    AGENT_OFFICE_HOURLY_LOG: path.join(TEST_DATA, 'hourly-report.log'),
    // Suite anak memakai token server tes, bukan token server nyata.
    AGENT_OFFICE_API_TOKEN: process.env.AGENT_OFFICE_TEST_TOKEN || '',
  };
}

async function startTestServer() {
  fs.mkdirSync(TEST_DATA, { recursive: true });
  fs.mkdirSync(TEST_WORKSPACE, { recursive: true });
  // Token uji khusus server tes (tidak menyentuh token server nyata).
  if (!process.env.AGENT_OFFICE_TEST_TOKEN) {
    process.env.AGENT_OFFICE_TEST_TOKEN = require('node:crypto').randomBytes(18).toString('hex');
  }
  const testToken = process.env.AGENT_OFFICE_TEST_TOKEN;
  // Selalu cek HTTP dulu: child bisa mati tanpa exitCode terUpdate.
  try {
    const r = await fetch(TEST_BASE + '/api/status', { headers: { 'x-agent-office-token': testToken }, signal: AbortSignal.timeout(1000) });
    if (r.ok) return true;
  } catch { /* belum siap / mati */ }
  if (testServer && !testServer.killed) testServer.kill();
  testServer = null;
  testServer = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...testEnv(), PORT: String(TEST_PORT), HOST: '127.0.0.1', AGENT_OFFICE_API_TOKEN: testToken },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let err = '';
  testServer.stderr.on('data', (d) => { err += String(d); });
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(TEST_BASE + '/api/status', { headers: { 'x-agent-office-token': testToken }, signal: AbortSignal.timeout(1000) });
      if (r.ok) return true;
    } catch { /* belum siap */ }
    if (testServer.exitCode !== null) return false;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  write(`[${stamp()}] TEST SERVER gagal start: ${err.slice(-200)}`);
  return false;
}

function stopTestServer() {
  if (testServer && !testServer.killed) testServer.kill();
  testServer = null;
}

function write(lines) {
  const text = (Array.isArray(lines) ? lines.join('\n') : String(lines)) + '\n';
  fs.appendFileSync(LOG, text, 'utf8');
  process.stdout.write(text);
}

function runSuite(suite) {
  const started = Date.now();
  try {
    const out = execFileSync(process.execPath, [suite.file], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: suite.timeout,
      windowsHide: true,
      env: testEnv(),
    });
    const m = out.match(/HASIL:\s*(\d+)\/(\d+)\s*lulus(?:,\s*(\d+)\s*gagal)?/);
    if (m) {
      const pass = Number(m[1]), total = Number(m[2]);
      const fail = Number(m[3] || 0) + Math.max(0, total - pass);
      const ms = Math.round((Date.now() - started) / 1000);
      if (fail > 0) return { ok: false, detail: `${pass}/${total} lulus · ${fail} gagal · ${ms}s`, output: out };
      return { ok: true, detail: `${pass}/${total} lulus · ${ms}s` };
    }
    if (/HASIL:\s*LANCAR/.test(out)) return { ok: true, detail: `LANCAR · ${Math.round((Date.now() - started) / 1000)}s` };
    if (/\bERROR:/.test(out) || /[1-9]\d*\s+gagal\b/i.test(out)) {
      return { ok: false, detail: 'ada ERROR/gagal di output', output: out };
    }
    return { ok: true, detail: `selesai · ${Math.round((Date.now() - started) / 1000)}s` };
  } catch (err) {
    const out = String(err.stdout || '') + String(err.stderr || '');
    return {
      ok: false,
      detail: `exit ${err.status || err.code || 'timeout'}: ${out.slice(-220).replace(/\s+/g, ' ')}`,
      output: out,
    };
  }
}

async function api(p) {
  const res = await fetch(BASE + p, { headers: authHeaders(), signal: AbortSignal.timeout(10000) });
  return res.json().catch(() => ({}));
}

function auditDependencies() {
  const files = ['server.js', 'lib/engine.js', 'lib/store.js', 'lib/tools.js', 'lib/ollama.js',
    'public/app.js', 'public/office.js', 'tests/hourly-report.js'];
  const hosts = new Set();
  const paid = [];
  const paidPattern = /\b(api[_-]?key|secret[_-]?key|sk-[a-z0-9]{12,}|openai|anthropic|stripe|paypal|billing|subscription|credit card)\b/i;
  for (const f of files) {
    const full = path.join(ROOT, f);
    if (!fs.existsSync(full)) continue;
    const src = fs.readFileSync(full, 'utf8');
    for (const m of src.matchAll(/https?:\/\/([^\s"'`<>)]+)/g)) {
      if (m[0].includes('${')) continue;
      try { hosts.add(new URL(m[0]).hostname); } catch { /* abaikan */ }
    }
    src.split('\n').forEach((line, i) => {
      if (paidPattern.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line)) {
        paid.push(`${f}:${i + 1} ${line.trim().slice(0, 100)}`);
      }
    });
  }
  return {
    hosts: [...hosts].sort(),
    paid,
  };
}

async function healthCheck() {
  const bugs = [];
  let status, state;
  try {
    status = await api('/api/status');
    state = await api('/api/state');
  } catch (err) {
    return { bugs: [`server tidak merespons: ${err.message}`], info: '' };
  }
  if (!status.ok) bugs.push('/api/status tidak ok');
  if (!status.ollama?.ok) bugs.push('Ollama offline');
  if (state.agents?.length !== 12) bugs.push(`jumlah agen ${state.agents?.length}, expected 12`);
  if (!state.departments || Object.keys(state.departments).length !== 6) bugs.push('departemen bukan 6');

  const now = Date.now();
  for (const t of state.tasks || []) {
    if (t.status === 'in_progress' && t.startedAt && now - t.startedAt > 5 * 60 * 1000) {
      bugs.push(`tugas macet >5 menit: "${t.title}"`);
    }
  }
  for (const a of state.agents || []) {
    if (a.status === 'working' && !a.taskId) bugs.push(`${a.name} working tanpa tugas`);
    if (a.status === 'chatting' && a.chatUntil && now - a.chatUntil > 8000) {
      bugs.push(`${a.name} chatting lebih dari 8 detik (chatUntil=${a.chatUntil})`);
    }
    if (a.bubbleUntil && now - a.bubbleUntil > 15000) {
      bugs.push(`${a.name} bubbleUntil sudah lewat 15 detik tapi belum dibersihkan`);
    }
  }
  const toolReports = (state.tasks || []).filter((t) => (t.missingTools || []).length).length
    + (state.agents || []).filter((a) => (a.missingTools || []).length).length;
  const info = `server=${status.ok ? 'OK' : 'GAGAL'} ollama=${status.ollama?.ok ? 'online' : 'offline'} `
    + `uptime=${Math.round(status.uptime || 0)}s agen=${state.agents?.length} tugas=${state.tasks?.length} `
    + `toolDibutuhkan=${toolReports}`;
  return { bugs, info };
}

let cycle = 0;
async function runCycle() {
  if (fs.existsSync(STOP_FLAG)) {
    stopTestServer();
    write(`[${stamp()}] STOP_TEST.flag ditemukan — monitor dihentikan.`);
    process.exit(0);
  }
  cycle++;
  const lines = [`\n[${stamp()}] SIKLUS ${cycle} — mulai`];
  const ready = await startTestServer();
  if (!ready) {
    lines.push('  BUG   test server terpisah tidak siap — siklus dilewati');
    write(lines);
    setTimeout(runCycle, INTERVAL);
    return;
  }
  lines.push(`  INFO  test server: ${TEST_BASE} (data: data/test-state)`);
  for (const suite of SUITES) {
    const r = runSuite(suite);
    lines.push(`  ${r.ok ? 'PASS' : 'FAIL'}  ${suite.name}: ${r.detail}`);
    if (!r.ok && r.output) {
      const relevant = r.output.split('\n').filter((l) => /FAIL|ERROR|↳|exit/.test(l)).slice(0, 4);
      if (relevant.length) lines.push('        ' + relevant.join(' | ').slice(0, 400));
    }
  }
  try {
    const h = await healthCheck();
    lines.push(`  INFO  ${h.info}`);
    h.bugs.forEach((b) => lines.push(`  BUG   ${b}`));
    if (cycle === 1) {
      const audit = auditDependencies();
      lines.push(`  AUDIT domain: ${audit.hosts.join(', ') || '(hanya lokal)'}`);
      lines.push(`  AUDIT pola berbayar: ${audit.paid.length ? audit.paid.join(' | ') : 'tidak ada'}`);
    }
  } catch (err) {
    lines.push(`  BUG   health check gagal: ${err.message}`);
  }
  lines.push(`[${stamp()}] SIKLUS ${cycle} — selesai. Stop: buat data/STOP_TEST.flag atau ketik stop.`);
  write(lines);
  setTimeout(runCycle, INTERVAL);
}

fs.mkdirSync(path.dirname(LOG), { recursive: true });
write(`[${stamp()}] MONITOR DIMULAI — tiap ${Math.round(INTERVAL / 1000)} detik. Log: ${LOG}`);
process.on('SIGINT', () => { stopTestServer(); process.exit(0); });
process.on('SIGTERM', () => { stopTestServer(); process.exit(0); });

runCycle().catch((err) => {
  write(`[${stamp()}] MONITOR ERROR: ${err.stack || err.message}`);
  process.exitCode = 1;
});
