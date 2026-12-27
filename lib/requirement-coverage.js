'use strict';

/**
 * Evaluasi cakupan requirement aktif terhadap isi tugas produksi.
 * Umum untuk semua jenis proyek: normalisasi bahasa Indonesia/Inggris,
 * stemming ringan, sinonim umum, dan negasi berskop. Tidak memuat
 * proyek/teknologi/domain tertentu.
 */

const STOPWORDS = new Set([
  'yang', 'untuk', 'dengan', 'dari', 'pada', 'agar', 'atau', 'dan', 'ini', 'itu',
  'lalu', 'setelah', 'sebelum', 'ketika', 'saat', 'maka', 'jadi',
  'bisa', 'harus', 'wajib', 'tetap', 'semua', 'setiap', 'serta', 'dalam', 'adalah',
  'akan', 'oleh', 'juga', 'tidak', 'jangan', 'tanpa', 'bukan', 'belum', 'larang',
  'dilarang', 'hindari', 'no', 'not', 'without', 'never', 'avoid', 'exclude',
  'excluded', 'the', 'and', 'for', 'with', 'from', 'this', 'that', 'must',
  'shall', 'should', 'will', 'can', 'could', 'would', 'into', 'onto', 'their',
  'they', 'them', 'are', 'was', 'were', 'have', 'has', 'had', 'only', 'if',
  'unless', 'except', 'but', 'per', 'by', 'of', 'to', 'in', 'on', 'at', 'a', 'an',
  'baru', 'dulu', 'saja', 'bila', 'jika', 'perlu', 'supaya', 'karena', 'agar',
  'proyek', 'project', 'tugas', 'task', 'hasil', 'fitur', 'feature', 'tahap',
  'butir', 'bagian', 'kerja', 'kerjakan', 'lakukan', 'pastikan', 'lengkap',
  'matang', 'jelas', 'sesuai', 'awal', 'versi', 'requirement', 'spesifikasi',
  'spec', 'kriteria', 'bukti', 'verifikasi', 'id', 'maksimal', 'maksimum',
  'maks', 'max', 'maximum', 'paling', 'banyak', 'agen', 'agent', 'anggota',
  'orang', 'bekerja', 'terlibat', 'digunakan', 'dikerahkan', 'pakai', 'gunakan',
  'memakai', 'menggunakan', 'boleh', 'ada', 'mengandung', 'use', 'using',
  'include', 'including', 'tersebut', 'lain', 'other', 'lebih', 'sama', 'kunci',
]);

const NEGATORS = new Set([
  'tanpa', 'tidak', 'jangan', 'bukan', 'belum', 'larang', 'dilarang', 'hindari',
  'no', 'not', 'without', 'never', 'avoid', 'exclude', 'excluded',
]);

const PREFIXES = ['meng', 'meny', 'men', 'mem', 'me', 'peng', 'peny', 'pen', 'pem', 'pe', 'ber', 'ter', 'di', 'ke', 'se'];
const SUFFIXES = ['kannya', 'annya', 'nya', 'kan', 'an', 'i'];

const SYNONYM_GROUPS = [
  ['web', 'website', 'situs', 'halaman', 'webpage', 'page', 'site'],
  ['profil', 'profile'],
  ['user', 'pengguna', 'guna', 'client', 'klien', 'pengunjung', 'pemakai', 'customer', 'pelanggan'],
  ['kontak', 'contact'],
  ['pesan', 'message', 'msg', 'impanpesan'],
  ['simpan', 'impan', 'store', 'stor', 'save', 'persist', 'record', 'rekam'],
  ['buat', 'create', 'build', 'bangun', 'formulate'],
  ['form', 'formulir'],
  ['login', 'auth', 'authenticate', 'autentikasi', 'signin', 'masuk'],
  ['database', 'basisdata', 'db', 'datastore'],
  ['backend', 'back-end', 'server', 'endpoint', 'api'],
  ['frontend', 'tampilan', 'antarmuka', 'interface', 'ui'],
  ['cari', 'pencarian', 'search', 'filter'],
  ['laporan', 'report', 'ringkasan', 'summary', 'dokumen', 'document'],
  ['berkas', 'file', 'fail'],
  ['daftar', 'list', 'listing', 'katalog', 'catalog'],
  ['produk', 'product', 'barang'],
  ['kategori', 'category'],
];

const CANONICAL = new Map();
for (const group of SYNONYM_GROUPS) {
  const head = group[0];
  for (const word of group) CANONICAL.set(word, head);
}

function stemToken(raw) {
  let token = String(raw || '').toLocaleLowerCase('id-ID').normalize('NFKC');
  if (!token) return '';
  if (/^\d+[a-z]?$/.test(token)) return token;
  if (token.length > 5 && token.endsWith('ing')) token = token.slice(0, -3);
  else if (token.length > 4 && token.endsWith('ed')) token = token.slice(0, -2);
  else if (token.length > 4 && token.endsWith('s') && !token.endsWith('ss')) token = token.slice(0, -1);
  for (const prefix of PREFIXES) {
    const minRoot = prefix.length <= 2 ? 4 : 3;
    if (token.startsWith(prefix) && token.length - prefix.length >= minRoot) {
      token = token.slice(prefix.length);
      break;
    }
  }
  for (const suffix of SUFFIXES) {
    if (token.endsWith(suffix) && token.length - suffix.length >= 3) {
      token = token.slice(0, -suffix.length);
      break;
    }
  }
  return CANONICAL.get(token) || token;
}

/** Pisahkan klausa agar negasi tidak meluas melewati tanda baca. */
function analyzeText(text) {
  const clauses = String(text || '').toLocaleLowerCase('id-ID').normalize('NFKC').split(/[.;,\n|!?]/);
  const positive = new Set();
  const negated = new Set();
  for (const clause of clauses) {
    const words = clause.match(/[\p{L}\p{N}]+/gu) || [];
    let negScope = false;
    let negHeadCaptured = false;
    for (const word of words) {
      if (NEGATORS.has(word)) { negScope = true; negHeadCaptured = false; continue; }
      const stem = stemToken(word);
      if (!stem || STOPWORDS.has(stem)) continue;
      if (negScope && !negHeadCaptured) {
        negated.add(stem);
        negHeadCaptured = true;
      } else {
        positive.add(stem);
      }
    }
  }
  for (const concept of negated) positive.delete(concept);
  return { positive, negated, concepts: new Set([...positive, ...negated]) };
}

function criterionText(item) {
  if (typeof item === 'string') return item;
  if (!item || typeof item !== 'object') return '';
  return Object.entries(item)
    .filter(([key]) => !['sourceText', 'type', 'status'].includes(key))
    .map(([, value]) => (value && typeof value === 'object' ? JSON.stringify(value) : String(value || '')))
    .join(' ');
}

function criterionSignals(item) {
  return [...new Set((criterionText(item).toLocaleLowerCase('id-ID').normalize('NFKC').match(/[\p{L}\p{N}]+/gu) || [])
    .map(stemToken)
    .filter((stem) => stem && !STOPWORDS.has(stem)))];
}

/** Hitung cakupan satu requirement terhadap sekumpulan tugas produksi yang memetakannya. */
function requirementTaskCoverage(requirement, tasks = []) {
  const requirementText = String(requirement?.text || requirement?.description || '');
  const req = analyzeText(requirementText);
  const signals = [...req.concepts];
  const taskAnalysis = tasks.map((task) => ({
    taskId: task?.id || null,
    title: String(task?.title || ''),
    description: String(task?.description || ''),
    doneCriteria: String(task?.doneCriteria || ''),
    ...analyzeText(`${task?.title || ''}\n${task?.description || ''}\n${task?.doneCriteria || ''}`),
  }));
  const taskPositive = new Set(taskAnalysis.flatMap((a) => [...a.positive]));
  const taskNegated = new Set(taskAnalysis.flatMap((a) => [...a.negated]));
  const taskConcepts = new Set([...taskPositive, ...taskNegated]);

  const polarityConflicts = [];
  const matchedSignals = [];
  const unmatchedSignals = [];
  for (const concept of signals) {
    const reqNegated = req.negated.has(concept);
    const taskHasPositive = taskPositive.has(concept);
    const taskHasNegated = taskNegated.has(concept);
    if (reqNegated && taskHasPositive) {
      polarityConflicts.push(concept);
      continue;
    }
    if (!reqNegated && taskHasNegated) {
      polarityConflicts.push(concept);
      continue;
    }
    const matched = reqNegated ? taskHasNegated : taskHasPositive;
    (matched ? matchedSignals : unmatchedSignals).push(concept);
  }

  const criteria = Array.isArray(requirement?.acceptanceCriteria) ? requirement.acceptanceCriteria : [];
  const unmetCriteria = [];
  for (const item of criteria) {
    const tokens = criterionSignals(item);
    if (!tokens.length) continue; // kriteria tanpa isi tidak membuat cakupan otomatis lolos
    if (!tokens.some((token) => taskConcepts.has(token))) unmetCriteria.push(criterionText(item).slice(0, 160) || 'kriteria tanpa rincian');
  }

  const required = signals.length ? Math.max(1, Math.ceil(signals.length * 0.6)) : 1;
  const matched = matchedSignals.length;
  const exactPhrase = signals.length === 0 && taskAnalysis.some((a) =>
    String(`${a.title}\n${a.description || ''}\n${a.doneCriteria || ''}`).toLocaleLowerCase('id-ID')
      .includes(requirementText.toLocaleLowerCase('id-ID').trim()));
  const covered = !polarityConflicts.length && !unmetCriteria.length
    && (signals.length ? matched >= required : exactPhrase) && taskAnalysis.length > 0;

  return {
    covered,
    matched,
    required,
    signals: signals.length,
    polarityConflict: polarityConflicts.length > 0,
    polarityConflicts,
    unmetCriteria,
    matchedSignals,
    unmatchedSignals,
    productionTaskIds: tasks.map((task) => task?.id).filter(Boolean),
  };
}

/** Usulan semantik HANYA untuk laporan QA; tidak pernah menulis requirementIds final. */
function suggestSemanticTaskIds(requirement, tasks = []) {
  const req = analyzeText(String(requirement?.text || requirement?.description || ''));
  const concepts = [...req.concepts];
  if (!concepts.length) return [];
  return tasks
    .map((task) => {
      const analysis = analyzeText(`${task?.title || ''}\n${task?.description || ''}\n${task?.doneCriteria || ''}`);
      const overlap = concepts.filter((c) => analysis.concepts.has(c)).length;
      return { taskId: task?.id || null, overlap };
    })
    .filter((item) => item.taskId && item.overlap > 0)
    .sort((a, b) => b.overlap - a.overlap)
    .map((item) => item.taskId);
}

module.exports = {
  analyzeText,
  stemToken,
  criterionSignals,
  requirementTaskCoverage,
  suggestSemanticTaskIds,
};
