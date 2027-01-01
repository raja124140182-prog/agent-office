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
  'anggap', 'sebagai', 'sebut', 'bilang', 'katakan', 'ciptakan',
  'sistem', 'system',
]);

const NEGATORS = new Set([
  'tanpa', 'tidak', 'jangan', 'bukan', 'belum', 'larang', 'dilarang', 'hindari',
  'no', 'not', 'without', 'never', 'avoid', 'exclude', 'excluded',
]);

// Kosakata gramatikal umum untuk struktur predikat, bukan istilah domain.
const PREDICATE_VERBS = new Set([
  'anggap', 'menganggap', 'dianggap', 'anggapan',
  'sebut', 'menyebut', 'disebut', 'sebutkan', 'menyebutkan',
  'kata', 'katakan', 'mengatakan', 'bilang', 'mengbilang',
  'jadikan', 'menjadikan', 'dijadikan',
  'perlakukan', 'memperlakukan', 'diperlakukan',
  'treat', 'treated', 'consider', 'considered', 'call', 'called', 'claim', 'claimed',
]);
const AS_MARKERS = new Set(['sebagai', 'baga', 'as', 'menjadi', 'jadi']);
const RELATION_WORDS = new Set([
  ...STOPWORDS, 'cukup', 'membuktikan', 'buktikan', 'prove', 'proves',
  'proof', 'evidence', 'berarti', 'menjadi', 'baga', 'as',
]);
const PHRASE_BOUNDARIES = new Set([
  'dan', 'atau', 'serta', 'untuk', 'dengan', 'pada', 'di', 'ke', 'dari',
  'lewat', 'melalui', 'bagi', 'demi', 'oleh', 'dalam', 'tentang', 'bahwa',
  'jika', 'bila', 'saat', 'ketika', 'setelah', 'sebelum', 'agar', 'supaya',
  'karena', 'maka', 'lalu',
]);

const PREFIXES = ['meng', 'meny', 'men', 'mem', 'me', 'peng', 'peny', 'pen', 'pem', 'pe', 'ber', 'ter', 'di', 'ke', 'se'];
const SUFFIXES = ['kannya', 'annya', 'nya', 'kan', 'an', 'i'];

const SYNONYM_GROUPS = [
  ['web', 'website', 'situs', 'halaman', 'webpage', 'page', 'site'],
  ['profil', 'profile'],
  ['user', 'pengguna', 'guna', 'client', 'klien', 'pengunjung', 'pemakai', 'customer', 'pelanggan'],
  ['kontak', 'contact'],
  ['pesan', 'esan', 'message', 'msg', 'impanpesan'],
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
  ['bukti', 'bukt', 'evidence', 'proof'],
  ['sebagai', 'baga', 'as'],
  // Bentuk gagal di fixture nyata: imbuhan meN-/di-/ter- dan padanan EN.
  ['ganti', 'mengganti', 'diganti', 'gantikan', 'replace', 'replaced', 'swap'],
  ['sesi', 'session', 'sessions'],
  ['tolak', 'olak', 'reject', 'rejected', 'refuse', 'decline'],
  ['terima', 'ima', 'erima', 'accept', 'accepted'],
  ['pending', 'pend', 'unggu', 'menunggu', 'wait', 'await'],
  ['bayar', 'lunas', 'paid', 'pembayaran', 'paka'],
  ['token', 'tokens'],
  ['valid', 'validas', 'validate', 'validation', 'verifikasi'],
  ['pakai', 'paka', 'gunakan', 'memakai', 'menggunakan'],
  ['dinamis', 'nam', 'dynamic', 'dinamik'],
];

/**
 * Pasangan perilaku berlawanan (antonym perilaku, bukan kata negasi):
 * konflik polaritas hanya bila tugas terpetakan melakukan KEBALIKAN
 * requirement, mis. requirement mewajibkan penolakan tetapi tugas menegaskan
 * penerimaan (atau sebaliknya).
 */
const ANTONYM_PAIRS = [
  ['tolak', 'terima'],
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

/** Pisahkan klausa agar negasi tidak meluas melewati tanda baca. Label
 *  (mis. "Tahap X:" atau "[req-...]") adalah batas klausa, bukan bagian
 *  frasa yang dinegasikan. */
function analyzeText(text) {
  // Tanda pisah berapit ("Inti - tidak ada X") adalah batas klausa seperti
  // titik dua: negasi sesudahnya tidak boleh membalik polaritas klausa sebelumnya.
  const clauses = String(text || '').toLocaleLowerCase('id-ID').normalize('NFKC')
    .split(/[.;,\n|!?:[\]()→—]+|->|\s[-–]\s/);
  const positive = new Set();
  const negated = new Set();
  const conditionals = [];
  const negatedRelations = [];
  const relationTargets = new Set();
  let lastNegatedHead = null;
  for (const clause of clauses) {
    const words = clause.match(/[\p{L}\p{N}]+/gu) || [];
    const tokens = words.map((raw) => {
      const stem = stemToken(raw);
      return { raw, stem, neg: NEGATORS.has(raw), stop: STOPWORDS.has(raw) || STOPWORDS.has(stem) || NEGATORS.has(raw) };
    });
    const substantive = (tok) => tok && tok.stem && !tok.stop;
    const isNoise = (tok) => !substantive(tok) || RELATION_WORDS.has(tok.raw) || RELATION_WORDS.has(tok.stem);
    const consumed = new Set();

    // Struktur predikat berantai "anggap/sebut/katakan/jadikan/perlakukan X
    // sebagai Y": negasi pada predikat menolak perlakuan X sebagai Y,
    // bukan menegaskan Y ataupun memakai X.
    for (let i = 0; i < tokens.length; i++) {
      if (!PREDICATE_VERBS.has(tokens[i].raw) || consumed.has(i)) continue;
      let j = i + 1;
      while (j < tokens.length && isNoise(tokens[j])) j++;
      if (j >= tokens.length || !substantive(tokens[j])) continue;
      let k = j + 1;
      while (k < tokens.length && !AS_MARKERS.has(tokens[k].raw)
        && !tokens[k].neg && !PHRASE_BOUNDARIES.has(tokens[k].raw)) k++;
      if (k >= tokens.length || !AS_MARKERS.has(tokens[k].raw)) continue;
      let m = k + 1;
      while (m < tokens.length && isNoise(tokens[m])) m++;
      if (m >= tokens.length || !substantive(tokens[m])) continue;
      let negBefore = false;
      for (let p = 0; p < i; p++) if (tokens[p].neg && !consumed.has(p)) negBefore = true;
      const x = tokens[j].stem;
      const y = tokens[m].stem;
      for (let p = i; p <= m; p++) consumed.add(p);
      if (negBefore) {
        negatedRelations.push({ x, y });
        relationTargets.add(y);
        negated.add(x);
      } else {
        positive.add(x);
        positive.add(y);
      }
    }

    // Negasi frasa objek pada modifier/kepala terakhir sebelum batas frasa,
    // agar kata umum yang juga muncul pada frasa sah tetap netral.
    const negatePhraseTail = (from, to) => {
      const stems = [];
      for (let p = from; p <= to; p++) {
        if (consumed.has(p) || PHRASE_BOUNDARIES.has(tokens[p].raw) || tokens[p].neg) break;
        if (substantive(tokens[p])) stems.push({ index: p, stem: tokens[p].stem });
      }
      if (!stems.length) return null;
      const last = stems[stems.length - 1];
      negated.add(last.stem);
      consumed.add(last.index);
      return last.stem;
    };

    let negScope = false;
    let negHeadCaptured = false;
    let pendingCondition = null;
    let negatedHeadIndex = -1;
    for (let i = 0; i < tokens.length; i++) {
      if (consumed.has(i)) continue;
      const token = tokens[i];
      if (token.neg) {
        // Rantai negator ganda ("jangan X tanpa Y") = larangan kondisional.
        if (negScope && negHeadCaptured) pendingCondition = lastNegatedHead;
        // "tidak ada X" / "tidak terdapat X" adalah negasi eksistensial atas
        // frasa benda sesudahnya, bukan relasi "kepala-sebelumnya bukan X":
        // label di depan ("Tahap inti tidak ada ...") tidak boleh dibalik.
        const existentialNeg = ['tidak', 'no', 'not'].includes(token.raw)
          && tokens[i + 1] && ['ada', 'terdapat'].includes(tokens[i + 1].raw);
        // Negasi objek-dulu membuka skop baru: tanpa kata relasi sesudah
        // negator yang dilarang ialah frasa benda Y (X tetap positif);
        // dengan kata relasi yang ditolak ialah relasi "X bukan Y".
        if (!negScope && negatedHeadIndex >= 0 && !existentialNeg
          && token.raw !== 'tanpa' && token.raw !== 'without') {
          let sawRelation = false;
          let y = null;
          let yIndex = -1;
          for (let j = i + 1; j < tokens.length; j++) {
            const t = tokens[j];
            if (PHRASE_BOUNDARIES.has(t.raw)) break;
            if (RELATION_WORDS.has(t.raw) || RELATION_WORDS.has(t.stem)) sawRelation = true;
            else if (substantive(t) && !consumed.has(j)) { y = t.stem; yIndex = j; break; }
          }
          if (y && !sawRelation) {
            const forbidden = negatePhraseTail(i + 1, tokens.length - 1);
            negScope = true;
            negHeadCaptured = true;
            lastNegatedHead = forbidden || lastNegatedHead;
            negatedHeadIndex = -1;
            continue;
          }
          const x = negatePhraseTail(0, negatedHeadIndex);
          if (x && y && sawRelation) {
            negatedRelations.push({ x, y });
            relationTargets.add(y);
            consumed.add(yIndex);
          }
          negScope = true;
          negHeadCaptured = true;
          lastNegatedHead = x || lastNegatedHead;
          negatedHeadIndex = -1;
          continue;
        }
        negScope = true;
        negHeadCaptured = false;
        continue;
      }
      if (!token.stem || STOPWORDS.has(token.stem)) continue;
      if (negScope && !negHeadCaptured) {
        if (pendingCondition) {
          // Bagian "tanpa Y" pada larangan kondisional: kepala pertama saja.
          negated.add(token.stem);
          negHeadCaptured = true;
          lastNegatedHead = token.stem;
          conditionals.push({ prohibited: pendingCondition, without: token.stem });
          pendingCondition = null;
        } else if (tokens.slice(i + 1).some((t) => t.neg)
          || token.raw === 'tanpa' || token.raw === 'without') {
          negated.add(token.stem);
          negHeadCaptured = true;
          lastNegatedHead = token.stem;
        } else {
          const head = negatePhraseTail(i, tokens.length - 1);
          negHeadCaptured = true;
          lastNegatedHead = head || token.stem;
        }
        continue;
      }
      positive.add(token.stem);
      negatedHeadIndex = i;
    }
  }
  return {
    positive, negated, conditionals, negatedRelations, relationTargets,
    concepts: new Set([...positive, ...negated, ...relationTargets]),
  };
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

  // Larangan kondisional "jangan X tanpa Y": X hanya konflik bila tugas
  // menegaskan X dalam kondisi tanpa-Y; "X dengan Y" adalah patuh.
  const conditionalByProhibited = new Map();
  const conditionalWithout = new Set();
  for (const conditional of (req.conditionals || [])) {
    conditionalByProhibited.set(conditional.prohibited, conditional.without);
    conditionalWithout.add(conditional.without);
  }

  const taskRelations = taskAnalysis.flatMap((a) => a.negatedRelations || []);
  const polarityConflicts = [];
  const matchedSignals = [];
  const unmatchedSignals = [];
  for (const concept of signals) {
    // Target relasi yang ditolakan ("bukan bukti Y") bukan kewajiban maupun
    // larangan atas Y; penyebutannya dalam polaritas apa pun adalah patuh.
    if (req.relationTargets.has(concept)) {
      (taskPositive.has(concept) || taskNegated.has(concept) ? matchedSignals : unmatchedSignals).push(concept);
      continue;
    }
    const reqNegated = req.negated.has(concept);
    const taskHasPositive = taskPositive.has(concept);
    const taskHasNegated = taskNegated.has(concept);
    // Konflik polaritas HANYA bila tugas melakukan kebalikan requirement dan
    // tidak juga menyatakan perilaku yang diminta: tegas memakai hal yang
    // dilarang, atau menolak hal yang diwajibkan. Menyebut kedua kutub
    // (mis. tugas merumuskan larangan turunan "jangan ganti tanpa konfirmasi")
    // bukan konflik; kata negasi di requirement/tugas yang sama juga bukan.
    if (reqNegated && conditionalByProhibited.has(concept)) {
      const without = conditionalByProhibited.get(concept);
      if (taskHasPositive && taskNegated.has(without)) {
        polarityConflicts.push(concept);
        continue;
      }
      (taskHasPositive || taskHasNegated ? matchedSignals : unmatchedSignals).push(concept);
      continue;
    }
    // Kata syarat larangan kondisional ("tanpa Y") bukan larangan atas Y itu
    // sendiri; tugas yang menyebut Y dalam polaritas apa pun adalah patuh.
    if (reqNegated && conditionalWithout.has(concept)) {
      (taskHasPositive || taskHasNegated ? matchedSignals : unmatchedSignals).push(concept);
      continue;
    }
    if (reqNegated && taskHasPositive && !taskHasNegated) {
      polarityConflicts.push(concept);
      continue;
    }
    if (!reqNegated && taskHasNegated && !taskHasPositive) {
      polarityConflicts.push(concept);
      continue;
    }
    const matched = reqNegated ? taskHasNegated : taskHasPositive;
    (matched ? matchedSignals : unmatchedSignals).push(concept);
  }
  // Larangan memperlakukan X sebagai Y: konflik hanya bila tugas benar-benar
  // memperlakukan X sebagai Y, bukan bila tugas menyatakan X bukan Y atau
  // memvalidasi Y lewat cara lain.
  for (const rel of (req.negatedRelations || [])) {
    const rejected = taskRelations.some((t) => t.x === rel.x && (!rel.y || t.y === rel.y));
    if (rejected || taskNegated.has(rel.x)) continue;
    if (taskPositive.has(rel.x) && !polarityConflicts.includes(rel.x)) {
      polarityConflicts.push(rel.x);
    }
  }
  // Perilaku berlawanan eksplisit (antonym): requirement menegaskan
  // kewajiban (mis. "tolak") tetapi tugas menegaskan kebalikannya
  // ("terima") tanpa menyebut perilaku yang diwajibkan. Larangan
  // kondisional ("jangan X tanpa Y") tidak termasuk: X masih boleh dalam
  // kondisi Y, jadi tugas yang menyebut X bukan kebalikan requirement.
  for (const [required, opposite] of ANTONYM_PAIRS) {
    const reqWants = req.positive.has(required);
    const taskDoesOpposite = taskPositive.has(opposite) && !taskPositive.has(required);
    const reqWantsOpposite = req.positive.has(opposite);
    const taskDoesRequired = taskPositive.has(required) && !taskPositive.has(opposite);
    if (reqWants && taskDoesOpposite && !polarityConflicts.includes(opposite)) {
      polarityConflicts.push(opposite);
    } else if (reqWantsOpposite && taskDoesRequired && !polarityConflicts.includes(required)) {
      polarityConflicts.push(required);
    }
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
