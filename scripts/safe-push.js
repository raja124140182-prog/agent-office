'use strict';

const path = require('node:path');
const { execSync, spawnSync } = require('node:child_process');
const { scanStaged } = require('./scan-staged-secrets');

function sh(cmd, cwd) {
  return execSync(cmd, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function runInherit(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', encoding: 'utf8', env: { ...process.env } });
  return r.status === 0;
}

function gitStatusShort(cwd) {
  try {
    return sh('git status --short', cwd);
  } catch (err) {
    return '(gagal git status: ' + err.message + ')';
  }
}

function listStaged(cwd) {
  try {
    const out = sh('git diff --cached --name-only --diff-filter=ACMR', cwd);
    return out ? out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function listPushFiles(cwd) {
  for (const range of ['origin/main..HEAD', 'origin/master..HEAD']) {
    try {
      sh('git rev-parse --verify ' + range.split('..')[0], cwd);
      const out = sh('git diff --name-only ' + range, cwd);
      return out ? out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
    } catch {
      // ref belum ada, coba range lain
    }
  }
  try {
    const out = sh('git diff --name-only HEAD~1..HEAD', cwd);
    return out ? out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/**
 * Pemeriksaan pra-push: file terlarang (data/state, .env, kredensial, workspace)
 * dan pola secret pada file staged / yang akan di-push.
 * Tidak pernah menampilkan nilai secret — hanya lokasi + nama aturan.
 */
function preflight({ cwd = process.cwd(), stagedFiles = null, pushFiles = null, fileReader = null } = {}) {
  const staged = stagedFiles || listStaged(cwd);
  const push = pushFiles || listPushFiles(cwd);

  const stagedScan = scanStaged({ cwd, stagedFiles: staged, fileReader });
  if (stagedScan.hits.length) {
    return { ok: false, stage: 'staged', hits: stagedScan.hits, staged, push };
  }
  const pushScan = scanStaged({ cwd, stagedFiles: push, fileReader });
  if (pushScan.hits.length) {
    return { ok: false, stage: 'push-range', hits: pushScan.hits, staged, push };
  }
  return { ok: true, stage: null, hits: [], staged, push };
}

function reportHits(hits) {
  // Hanya lokasi + aturan; nilai secret tidak pernah ditulis.
  return hits.map((h) => '- [' + h.type + '] ' + h.file + (h.line ? ':' + h.line : '') + ' (' + h.rule + ')').join('\n');
}

function main() {
  const cwd = path.join(__dirname, '..');
  console.log('=== SAFE PUSH CHECK ===');
  console.log('git status --short:');
  console.log(gitStatusShort(cwd) || '(bersih)');

  const pre = preflight({ cwd });
  if (!pre.ok) {
    console.error('\nDITOLAK: ditemukan file terlarang/pola secret pada ' + pre.stage + '. Push dibatalkan.');
    console.error(reportHits(pre.hits));
    console.error('(Nilai secret tidak ditampilkan.)');
    process.exit(1);
  }
  console.log('Scan aman. Staged: ' + pre.staged.length + ', push-range files: ' + pre.push.length + '.');

  console.log('\nMenjalankan test:all...');
  if (!runInherit(process.execPath, [path.join(__dirname, 'test-all.js')], cwd)) {
    console.error('\nDITOLAK: tes gagal, push dibatalkan.');
    process.exit(1);
  }

  console.log('\nTes lulus & scan aman. Melakukan git push origin main...');
  if (!runInherit('git', ['push', 'origin', 'main'], cwd)) {
    console.error('Push gagal.');
    process.exit(1);
  }
  console.log('Push selesai.');
}

if (require.main === module) main();

module.exports = { preflight, reportHits, listStaged, listPushFiles, gitStatusShort };
