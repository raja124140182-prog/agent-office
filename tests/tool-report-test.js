'use strict';

const assert = require('node:assert/strict');
const { filterMissingTools } = require('../lib/engine');
const { DEFINITIONS } = require('../lib/tools');

let pass = 0, fail = 0;
function check(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    fail++;
    console.log(`  FAIL  ${name}\n        ↳ ${err.message}`);
  }
}

console.log('=== TES LAPORAN TOOL ===');

check('Tool yang sudah ada tidak dilaporkan missing', () => {
  const out = filterMissingTools({ missingTools: [
    { name: 'web_search', reason: 'saya butuh internet' },
    { name: 'Web Search', reason: 'cari data' },
    { name: 'system-info', reason: 'cek perangkat' },
    { name: 'read_lines', reason: 'baca file' },
  ] }, '', new Set());
  assert.equal(out.length, 0, `seharusnya kosong, dapat: ${JSON.stringify(out)}`);
});

check('Hanya tool tidak dikenal yang dilaporkan', () => {
  const out = filterMissingTools({ missingTools: [
    { name: 'web_search', reason: 'sudah tersedia' },
    { name: 'screenshot', reason: 'butuh tangkap layar' },
    { name: 'email_api', reason: 'kirim email ke klien' },
  ] }, '', new Set());
  assert.deepEqual(out.map((x) => x.name), ['screenshot', 'email_api']);
  assert.match(out[0].reason, /tangkap layar/);
});

check('Format teks [TOOL_MISSING: ...] juga terbaca', () => {
  const out = filterMissingTools({}, '... [TOOL_MISSING: pdf_export|butuh ekspor PDF] ...', new Set());
  assert.deepEqual(out.map((x) => x.name), ['pdf_export']);
  assert.match(out[0].reason, /ekspor PDF/);
});

check('Kalimat natural "tool X tidak tersedia" terbaca', () => {
  const raw = '{"final":"Hasil ringkas. Namun tool screenshot_canvas tidak tersedia untuk digunakan."}';
  const out = filterMissingTools({}, raw, new Set());
  assert.deepEqual(out.map((x) => x.name), ['screenshot_canvas']);
  assert.match(out[0].reason, /belum tersedia/);
});

check('Tool yang sudah ada tidak ikut terbaca dari kalimat natural', () => {
  const raw = '{"final":"Tool web_search tidak tersedia padahal sebenarnya ada."}';
  const out = filterMissingTools({}, raw, new Set());
  assert.equal(out.length, 0, `web_search ikut dilaporkan: ${JSON.stringify(out)}`);
});

check('Duplikat dihilangkan dan laporan dibatasi 8', () => {
  const many = Array.from({ length: 12 }, (_, i) => ({ name: `tool_${i}`, reason: 'x' }));
  many.push({ name: 'tool_0', reason: 'duplikat' });
  const out = filterMissingTools({ missingTools: many }, '', new Set());
  assert.equal(out.length, 8);
  assert.equal(new Set(out.map((x) => x.name)).size, 8);
});

check('Semua tool bawaan dianggap tersedia', () => {
  assert.ok(DEFINITIONS.length >= 10, 'daftar tool terlalu sedikit');
  for (const d of DEFINITIONS) {
    const out = filterMissingTools({ missingTools: [{ name: d.name, reason: 'x' }] }, '', new Set());
    assert.equal(out.length, 0, `${d.name} ikut dilaporkan sebagai missing`);
  }
});

console.log(`\n=== HASIL: ${pass}/${pass + fail} lulus ===`);
if (fail) process.exitCode = 1;
