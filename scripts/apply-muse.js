'use strict';

/**
 * Terapkan perubahan UI Muse ke repo Agent Office lokal (di atas HEAD saat ini).
 *
 * Mendukung dua bentuk masukan:
 *  1. Git bundle  -> git fetch <bundle> lalu git cherry-pick rentang commit Muse.
 *  2. Patch email -> git am / git apply.
 *
 * Skrip ini TIDAK menghapus data/state, TIDAK menyentuh API key/token, dan
 * TIDAK mengubah mapping model. Bila ada konflik, skrip berhenti dan melaporkan
 * file yang berkonflik agar bisa diselesaikan manual dengan mempertahankan
 * perilaku yang sudah jalan (generate gambar provider luar, jam header, dll).
 *
 * Pemakaian:
 *   node scripts/apply-muse.js data/incoming/muse.bundle
 *   node scripts/apply-muse.js data/incoming/0001-*.patch
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const MUSE_COMMITS = ['7237377', 'ce98931', '95035b6', '9dd4f27', 'beb2b41', '703f7dd'];

function git(args, opts = {}) {
  return spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', ...opts });
}

function fail(msg, extra = '') {
  console.error(`\nGAGAL: ${msg}`);
  if (extra) console.error(extra.trim());
  process.exit(1);
}

function main() {
  const input = process.argv[2];
  if (!input) {
    fail('Sebutkan path file bundle/patch Muse.',
      'Contoh: node scripts/apply-muse.js data/incoming/muse.bundle');
  }
  const abs = path.resolve(ROOT, input);
  if (!fs.existsSync(abs)) fail(`File tidak ditemukan: ${abs}`);

  const status = git(['status', '--porcelain']);
  if (String(status.stdout || '').trim()) {
    fail('Working tree tidak bersih. Commit atau stash dulu sebelum menerapkan perubahan Muse.',
      status.stdout);
  }

  const head = String(git(['rev-parse', '--short', 'HEAD']).stdout || '').trim();
  console.log(`HEAD lokal: ${head}`);

  const isBundle = /\.bundle$/i.test(abs);
  if (isBundle) {
    console.log('Mendeteksi git bundle. Melakukan git fetch...');
    const fetched = git(['fetch', abs, 'HEAD:refs/muse/incoming']);
    if (fetched.status !== 0) {
      // Coba ambil semua ref dari bundle.
      const alt = git(['fetch', abs, '+refs/heads/*:refs/muse/*']);
      if (alt.status !== 0) fail('git fetch bundle gagal.', `${fetched.stderr}\n${alt.stderr}`);
    }
    const log = git(['log', '--oneline', '-12', 'refs/muse/incoming']);
    console.log('Commit di bundle:\n' + String(log.stdout || '').trim());

    const present = MUSE_COMMITS.filter((c) => git(['cat-file', '-t', c]).status === 0);
    console.log(`Commit Muse yang terdeteksi di objek lokal: ${present.length ? present.join(', ') : '(tidak ada)'}`);

    if (present.length === MUSE_COMMITS.length) {
      console.log('Menerapkan berurutan dengan cherry-pick (tanpa commit otomatis bila konflik)...');
      for (const c of MUSE_COMMITS) {
        const r = git(['cherry-pick', '--no-commit', c]);
        if (r.status !== 0) {
          const conflicts = String(git(['diff', '--name-only', '--diff-filter=U']).stdout || '').trim();
          fail(`Konflik saat cherry-pick ${c}. Selesaikan manual lalu commit.`,
            `File konflik:\n${conflicts}\n\n${r.stderr || r.stdout}`);
        }
        console.log(`  ok  ${c}`);
      }
      console.log('\nSemua commit Muse diterapkan ke working tree (belum di-commit).');
      console.log('Periksa: git diff --stat, lalu jalankan npm run test:all.');
      console.log('Pertahankan perilaku yang sudah jalan sebelum commit.');
    } else {
      console.log('\nCommit Muse belum lengkap di bundle. Isi bundle bisa dilihat dengan:');
      console.log(`  git log --oneline refs/muse/incoming`);
      console.log('Minta pembuat bundle menjalankan:');
      console.log('  git bundle create muse.bundle 673d9f6..703f7dd');
    }
    return;
  }

  // Patch / mbox
  console.log('Mendeteksi file patch. Mencoba git am --3way...');
  const am = git(['am', '--3way', '--keep-cr', abs]);
  if (am.status === 0) {
    console.log('Patch diterapkan bersih via git am.');
    return;
  }
  const conflicts = String(git(['diff', '--name-only', '--diff-filter=U']).stdout || '').trim();
  if (conflicts) {
    fail('Konflik saat git am. Selesaikan manual, lalu jalankan: git am --continue',
      `File konflik:\n${conflicts}\n\n${am.stderr || am.stdout}`);
  }
  // Coba git apply biasa (patch non-email).
  git(['am', '--abort']);
  console.log('git am gagal tanpa konflik terdeteksi; mencoba git apply --3way...');
  const apply = git(['apply', '--3way', abs]);
  if (apply.status !== 0) fail('git apply gagal.', apply.stderr || apply.stdout);
  console.log('Patch diterapkan ke working tree (belum di-commit).');
}

main();
