'use strict';

/**
 * Tes kontrak DOM frontend: semua ID yang diakses lewat $('#id') di app.js
 * harus ada di index.html. ID yang hilang membuat bind() melempar TypeError
 * dan menghentikan seluruh inisialisasi UI (ticker "Menyiapkan kantor",
 * ruangan/daftar tim kosong) meski server & /api/state sehat.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const app = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');

const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
const refIds = new Set([...app.matchAll(/\$\('#([A-Za-z0-9_-]+)'\)/g)].map((m) => m[1]));

assert.ok(refIds.size > 50, `jumlah referensi ID terlalu sedikit (${refIds.size}), pola regex mungkin rusak`);
const missing = [...refIds].filter((id) => !htmlIds.has(id)).sort();
assert.deepEqual(missing, [], `ID yang dipakai app.js tapi hilang di index.html: ${missing.join(', ')}`);

// Tombol yang wajib ada agar bind() & aksi file tidak gagal.
for (const required of ['file-open', 'file-delete', 'file-modal-open', 'file-modal-delete', 'office', 'ticker', 'team-grid']) {
  assert.ok(htmlIds.has(required), `ID wajib hilang: #${required}`);
}

// Tanggal/jam & pengaturan provider gambar (fitur baru) wajib terdaftar.
for (const required of [
  'pill-clock', 'pill-image',
  'set-image-provider', 'set-image-local', 'set-image-timeout',
  'set-cf-account', 'set-cf-token', 'cf-token-status', 'image-provider-status', 'save-image',
]) {
  assert.ok(htmlIds.has(required), `ID fitur gambar/jam hilang: #${required}`);
}

// Pop-up laporan RPG per ruangan wajib terdaftar.
for (const required of [
  'report-popup-room', 'report-popup', 'report-popup-portrait',
  'report-popup-name', 'report-popup-kind', 'report-popup-queue',
  'report-popup-role', 'report-popup-text', 'report-popup-skip', 'report-popup-close', 'report-popup-next',
]) {
  assert.ok(htmlIds.has(required), `ID pop-up laporan hilang: #${required}`);
}
assert.match(app, /ao\.reportPopupRoom/, 'pilihan ruangan pop-up harus tersimpan di localStorage');
assert.match(html, /id="report-popup-portrait" width="288" height="360"/, 'kanvas potret setengah badan harus besar');
assert.match(html, /id="report-popup-room"[\s\S]{0,200}value="off" selected/, 'pop-up laporan default mati');

// Jam harus diperbarui berkala (setiap detik) dan memakai zona Asia/Jakarta.
assert.match(app, /timeZone:\s*'Asia\/Jakarta'/, 'format jam harus memakai Asia/Jakarta');
assert.match(app, /setInterval\([\s\S]{0,120}renderClock[\s\S]{0,40},\s*1000\)/, 'jam harus diperbarui tiap detik');

// Gambar hasil tugas yang file-nya tidak ada harus diganti keterangan teks
// (bukan ikon gambar rusak). Error gambar tidak bubble -> listener fase capture.
assert.match(app, /document\.addEventListener\('error',[\s\S]{0,600}\}, true\)/, 'harus ada listener error capture untuk gambar hasil');
assert.match(app, /result-image-missing/, 'harus ada penanda gambar hasil yang tidak tersedia');
const css = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
assert.match(css, /\.result-image-missing\s*\{/, 'style .result-image-missing harus ada');

// Tanggal file: daftar file menampilkan mtime format Indonesia (WIB).
assert.match(app, /function formatFileDate\(mtime\)/, 'harus ada formatter tanggal file');
assert.match(app, /class="file-date"/, 'baris file harus memuat elemen .file-date');

// Panel chat harus re-render walau riwayat dipangkas 200 pesan: signature
// tidak boleh hanya bergantung pada jumlah pesan (id + waktu terakhir wajib).
assert.match(app, /const sig = `\$\{agent\.id\}:\$\{msgs\.length\}:\$\{last \? `\$\{last\.id \|\| ''\}@\$\{last\.ts \|\| ''\}` : ''\}`/,
  'signature panel chat harus memuat id & waktu pesan terakhir');
assert.match(app, /log\.dataset\.sig !== sig/, 'panel chat harus membandingkan signature');

// Status agen chatting yang gagal/timeout harus pulih: engine wajib punya
// jaring pengaman di tick() dan pemulihan saat load di store.
const engineSrc = fs.readFileSync(path.join(ROOT, 'lib/engine.js'), 'utf8');
assert.match(engineSrc, /a\.status === 'chatting' && a\.chatUntil && now > a\.chatUntil/, 'tick() wajib memulihkan chatting kadaluarsa');
assert.match(engineSrc, /async withDeadline\(/, 'chat harus punya batas waktu keras');
const storeSrc = fs.readFileSync(path.join(ROOT, 'lib/store.js'), 'utf8');
assert.match(storeSrc, /runtime\.status === 'chatting' && \(!runtime\.chatUntil \|\| runtime\.chatUntil < Date\.now\(\)\)/, 'load() wajib memulihkan chatting tanpa tenggat');

console.log(`OK  - kontrak DOM: ${refIds.size} referensi ID di app.js tersedia di index.html`);
