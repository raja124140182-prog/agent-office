'use strict';

// Stopword edits are a behavior change: update this exact regression fixture too.
const STOPWORDS = Object.freeze([
  'agar', 'atau', 'bahwa', 'dan', 'dari', 'di', 'dengan', 'ini', 'itu', 'ke', 'ketika',
  'karena', 'lebih', 'maka', 'pada', 'sebagai', 'sebelum', 'setelah', 'sudah', 'untuk',
  'yang', 'the', 'a', 'an', 'and', 'as', 'before', 'for', 'in', 'of', 'or', 'to', 'with',
]);

const PROCEDURAL_WORDS = new Set([
  'selalu', 'pastikan', 'gunakan', 'hindari', 'catat', 'verifikasi', 'periksa', 'uji',
  'jalankan', 'dokumentasikan', 'simpan', 'bandingkan', 'konfirmasi', 'tinjau', 'ukur',
  'hasil', 'kriteria', 'relevan', 'pekerjaan', 'perubahan', 'langkah', 'bukti', 'risiko',
  'sebelum', 'sesudah', 'selesai', 'kembali', 'secara', 'terlebih', 'dahulu', 'jika',
]);

function normalizeTokens(value) {
  return String(value || '').toLocaleLowerCase('id-ID')
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/u)
    .filter(Boolean);
}

function isSafeGlobalMemory(text, sourceContext = '') {
  const raw = String(text || '').trim();
  if (raw.length < 24 || raw.length > 240) return false;
  if (/pelajaran\s+dari|https?:\/\/|www\.|(?:^|\s)[\w.-]+\.(?:js|ts|py|json|md|png|jpg)\b|["“”‘’]/i.test(raw)) return false;
  if (/\b[A-Z]{2,}\b|\d|[\\/]/.test(raw)) return false;
  const tokens = normalizeTokens(raw);
  const meaningful = tokens.filter((token) => token.length > 2 && !STOPWORDS.includes(token));
  if (meaningful.length < 3 || !meaningful.some((token) => PROCEDURAL_WORDS.has(token))) return false;
  if (meaningful.some((token) => !PROCEDURAL_WORDS.has(token))) return false;
  const sourceTokens = new Set(normalizeTokens(sourceContext).filter((token) => token.length > 2 && !STOPWORDS.includes(token)));
  if (meaningful.some((token) => sourceTokens.has(token))) return false;
  return true;
}

module.exports = { STOPWORDS, normalizeTokens, isSafeGlobalMemory };
