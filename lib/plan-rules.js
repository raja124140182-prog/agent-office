'use strict';

/**
 * Aturan perencanaan umum untuk semua jenis proyek:
 *  - klasifikasi deterministik masukan (revisi scope vs instruksi perbaikan rencana vs ambigu)
 *  - turunan applicability checklist dari requirement aktif & arsitektur aktif
 *  - deteksi kontradiksi checklist/sharedSpec/requirement
 * Tidak memuat nama proyek, teknologi, atau domain tertentu.
 */

const NEGATORS = new Set([
  'tanpa', 'tidak', 'jangan', 'bukan', 'belum', 'larang', 'dilarang', 'hindari',
  'no', 'not', 'without', 'never', 'avoid', 'exclude', 'excluded',
]);

const NEGATION_BOUNDARY = new Set([
  'dan', 'atau', 'untuk', 'bagi', 'dengan', 'pada', 'di', 'ke', 'dari', 'karena',
  'supaya', 'agar', 'melainkan', 'tapi', 'namun', 'but', 'and', 'or', 'with',
  'for', 'yang', 'bila', 'jika', 'saat', 'lalu', 'setelah', 'sebelum', 'maka',
]);

const STOPWORDS = new Set([
  'yang', 'untuk', 'dengan', 'dari', 'pada', 'agar', 'atau', 'dan', 'ini', 'itu',
  'lalu', 'setelah', 'sebelum', 'ketika', 'saat', 'maka', 'jadi', 'bisa', 'harus',
  'wajib', 'tetap', 'semua', 'setiap', 'serta', 'dalam', 'adalah', 'akan', 'oleh',
  'juga', 'tidak', 'jangan', 'tanpa', 'bukan', 'belum', 'larang', 'dilarang',
  'hindari', 'no', 'not', 'without', 'never', 'avoid', 'exclude', 'excluded',
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'must', 'shall', 'should',
  'will', 'can', 'could', 'would', 'into', 'onto', 'their', 'they', 'them', 'are',
  'was', 'were', 'have', 'has', 'had', 'only', 'if', 'unless', 'except', 'but',
  'per', 'by', 'of', 'to', 'in', 'on', 'at', 'a', 'an', 'baru', 'dulu', 'saja',
  'bila', 'jika', 'perlu', 'supaya', 'karena', 'ada', 'ataupun', 'maupun',
]);

function words(value) {
  return String(value || '').toLocaleLowerCase('id-ID').normalize('NFKC').match(/[\p{L}\p{N}]+/gu) || [];
}

function splitLines(raw) {
  return String(raw || '')
    .split(/\r?\n|;/)
    .map((line) => line.replace(/^\s*(?:[-*•]\s+|\d+[.)]\s*)/, '').trim())
    .filter(Boolean);
}

function splitClauses(text) {
  return String(text || '')
    .split(/[\r\n.;,!?|]+/)
    .map((clause) => clause.trim())
    .filter(Boolean);
}

/** Negasi hanya berlaku pada target gramatikalnya (kata berikutnya sampai batas klausa). */
const NEGATION_FILLER = new Set([
  'ada', 'perlu', 'pakai', 'gunakan', 'memakai', 'menggunakan', 'use', 'using',
  'a', 'an', 'the', 'bisa', 'dapat', 'mengandung', 'memiliki', 'ini', 'itu',
]);

function analyzeClause(clause) {
  const tokens = words(clause);
  const negated = new Set();
  const negatedHeads = [];
  const positive = new Set();
  for (let i = 0; i < tokens.length; i += 1) {
    if (NEGATORS.has(tokens[i])) {
      let j = i + 1;
      let taken = 0;
      const target = [];
      while (j < tokens.length && !NEGATION_BOUNDARY.has(tokens[j]) && taken < 3) {
        negated.add(tokens[j]);
        target.push(tokens[j]);
        j += 1;
        taken += 1;
      }
      const head = target.find((word) => !NEGATION_FILLER.has(word));
      if (head) negatedHeads.push(head);
      i = j - 1;
      continue;
    }
    if (!STOPWORDS.has(tokens[i])) positive.add(tokens[i]);
  }
  for (const word of negated) positive.delete(word);
  return { tokens, negated, negatedHeads, positive };
}

function matchPhrase(info, phrase) {
  const target = words(phrase);
  if (!target.length || target.length > info.tokens.length) return null;
  for (let i = 0; i <= info.tokens.length - target.length; i += 1) {
    if (target.every((word, offset) => info.tokens[i + offset] === word)) {
      return {
        at: i,
        negated: target.some((word) => info.negated.has(word)),
        text: info.tokens.slice(i, i + target.length).join(' '),
      };
    }
  }
  return null;
}

function analyzeRequirement(text) {
  return splitClauses(text).map((clause) => ({
    clause,
    ...analyzeClause(clause),
  }));
}

/* ================= Klasifikasi jenis masukan revisi ================= */

const PLAN_META_NOUN = /\b(?:rencana|checklist|applicability|coverage|cakupan|tahap|urutan|dependensi|kriteria\s*selesai|done\s*criteria|pertanyaan(?:\s+terbuka(?:nya)?)?|undecided|gate|denominator|ledger|current\s*spec|shared\s*spec|spesifikasi\s*bersama|mapping|pemetaan)\b/i;
const PLAN_META_ACTION = /\b(?:perbaiki|perbaikan|susun ulang|atur ulang|tata ulang|lengkapi|petakan|tutup|jawab|koreksi|audit|hitung ulang|validasi ulang|tandai|sesuaikan|klasifikasikan|bedakan|jangan jadikan|bukan requirement|tidak menambah|tidak menaikkan|pertahankan|pastikan konsisten|cek konsistensi|normalisasi|hindari gema|berurutan|mengkelompokkan|kelompokkan)\b/i;
const PLAN_META_PHRASE = /\b(?:instruksi perbaikan|revisi instruksi|perbaikan rencana|tidak ada penyimpanan data|tidak ada auth|semua tidak berlaku|semua termasuk|tugas generik|tugas berurutan|jangan mengubah requirement|bukan requirement baru|tidak menambah requirement)\b/i;
const SCOPE_ACTION = /\b(?:tambah(?:kan)?|add|hapus|hilangkan|remove|delete|drop|ganti|mengganti|diganti|replace|ubah|mengubah|change|sertakan|include|pakai|gunakan|memakai|menggunakan|use|using|terapkan|wajib|harus|must|required|bisa|dapat|mendukung|memiliki|menyimpan|menampilkan|mengirim|membuat|mengizinkan|melarang|menerima|menolak|menandai|menganggap|menghitung|mengatur|hanya|maksimal|minimal|tidak lebih dari)\b/i;
const AMBIGUOUS_CUE = /\?|\b(?:mungkin|entah|bisa jadi|perlu klarifikasi|tidak jelas|belum jelas|atau yang mana|silakan pilih)\b/i;
const DECISION_CUE = /\b(?:diputuskan|ditetapkan|dijawab|dikonfirmasi|termasuk|berlaku|tidak berlaku|excluded|included)\b/i;

// Kata kerja yang benar-benar bisa mengubah isi produk (bukan modality).
const SCOPE_VERB = /\b(?:tambah(?:kan)?|add|hapus|hilangkan|remove|delete|drop|ganti|mengganti|diganti|replace|ubah|mengubah|change|sertakan|pakai|gunakan|memakai|menggunakan|use|terapkan)\b/i;
// Objek yang merupakan artefak perencanaan, bukan perilaku produk.
const PLAN_ARTIFACT_OBJECT = /\b(?:rencana|plan|tahap|stage|checklist|applicability|coverage|cakupan|denominator|ledger|pertanyaan|question|kriteria|criteria|mapping|pemetaan|urutan|dependensi|tugas|task|requirement|spec|spesifikasi)\b/i;
const NEGATED_SCOPE_VERB = /\b(?:jangan|tidak|bukan|tanpa|belum|hindari|dilarang)\s+(?:\w+\s+){0,2}?(?:tambah(?:kan)?|add|hapus|hilangkan|remove|delete|drop|ganti|mengganti|diganti|replace|ubah|mengubah|change|sertakan|pakai|gunakan|memakai|menggunakan|use|terapkan)\b/i;
// Referensi nama requirement ("requirement ganti token") bukan perintah mengubah.
const NAMED_REQUIREMENT_SCOPE = /\b(?:requirement|kebutuhan|butir|permintaan|item)\s+(?:\w+\s+){0,3}?(?:tambah(?:kan)?|hapus|ganti|mengganti|mengubah|ubah)\b/i;
// Penegasan keputusan yang sudah ada (bukan perubahan scope baru).
const DECISION_ASSERTION = /\b(?:sudah\s+diputuskan|diputuskan\s+(?:ada|aktif|termasuk|tidak|menjadi|sebagai)|adalah\s+requirement\s+aktif|wajib\s+included|bukan\s+undecided|tidak\s+excluded|sudah\s+ada|sudah\s+termasuk|sudah\s+berlaku|tidak\s+berlaku)\b/i;
const NEW_SCOPE_MARKER = /\b(?:baru|tambahan|fitur\s+baru|tambahkan\s+fitur|add\s+(?:a\s+)?(?:new\s+)?feature)\b/i;

/**
 * Apakah baris benar-benar mengubah perilaku produk di luar ledger?
 * Kata kerja scope yang dinegasikan, yang objeknya artefak rencana, yang hanya
 * menamai requirement, atau yang merinci keputusan yang sudah ada BUKAN
 * perubahan scope. Campuran hanya bila benar-benar menambah/menghapus/mengubah
 * perilaku produk.
 */
function hasRealScopeChange(text) {
  const value = String(text || '');
  const clauses = value.split(/[;,.!?]|\b(?:dan|serta)\b/i).map((part) => part.trim()).filter(Boolean);
  const assertsDecision = DECISION_ASSERTION.test(value);
  const newMarker = NEW_SCOPE_MARKER.test(value);
  for (const clause of clauses) {
    if (!SCOPE_VERB.test(clause)) continue;
    if (NEGATED_SCOPE_VERB.test(clause)) continue;
    if (NAMED_REQUIREMENT_SCOPE.test(clause)) continue;
    const hit = clause.match(SCOPE_VERB);
    const after = clause.slice((hit.index || 0) + hit[0].length).trim();
    if (!after || PLAN_ARTIFACT_OBJECT.test(after)) continue;
    if (assertsDecision && !newMarker) continue;
    return true;
  }
  return false;
}

function classifyRevisionLine(line) {
  const text = String(line || '').trim();
  if (!text) return 'empty';
  const metaNoun = PLAN_META_NOUN.test(text);
  const strongMeta = PLAN_META_PHRASE.test(text);
  const meta = strongMeta
    || (metaNoun && PLAN_META_ACTION.test(text))
    // Larangan/negasi atas aktivitas perencanaan (mis. "jangan menaikkan
    // denominator") adalah instruksi, bukan perubahan scope produk.
    || (metaNoun && /\b(?:jangan|tidak|bukan|jangan jadikan)\b/i.test(text));
  // Scope = kata kerja yang benar-benar mengubah isi produk (bukan modality
  // seperti "harus"/"bisa", dan bukan bagian dari instruksi perencanaan murni).
  const scope = !strongMeta && hasRealScopeChange(text);
  if (meta && scope) return 'ambiguous';
  if (meta) return 'plan_instruction';
  if (DECISION_CUE.test(text) && /\b(?:checklist|pertanyaan|applicability|admin|pembayaran|hosting|data|backend|login|panel|akun)\b/i.test(text)) {
    return 'plan_instruction';
  }
  if (AMBIGUOUS_CUE.test(text)) return 'ambiguous';
  if (scope) return 'scope_revision';
  if (/^[^:]{0,80}:\s*$/.test(text)) return 'context';
  return 'scope_revision';
}

/**
 * Kamus area umum (kategori deliverable), bukan nama proyek/teknologi.
 * `cues` = kata/frasa yang menandai area disebut; `areaCues` = bagian dari cues
 * yang menamai AREA-nya sendiri. Negasi hanya mengecualikan area bila target
 * gramatikalnya adalah areaCue; negasi pada cue metode/penyedia/biaya (mis.
 * "bukan QRIS dinamis", "tidak bayar layanan") adalah larangan cara, bukan
 * pengecualian area.
 */
const CHECKLIST_DEFS = [
  { key: 'tujuan', label: 'Tujuan & pengguna', cues: ['tujuan', 'pengguna', 'user', 'client', 'klien', 'pelanggan', 'pembeli', 'pengunjung', 'siswa', 'pemain'], areaCues: ['tujuan', 'pengguna', 'user'] },
  { key: 'hasil', label: 'Hasil akhir / deliverable', cues: ['hasil akhir', 'deliverable', 'output', 'laporan', 'dokumen', 'aplikasi', 'website', 'situs', 'halaman', 'game', 'berkas'], areaCues: ['hasil akhir', 'deliverable', 'output'] },
  { key: 'fitur', label: 'Fitur utama', cues: ['fitur', 'menu', 'halaman', 'fungsi', 'modul'], areaCues: ['fitur', 'fungsi', 'modul'] },
  { key: 'data', label: 'Data, database & penyimpanan', cues: ['database', 'basis data', 'penyimpanan', 'simpan data', 'menyimpan', 'persistensi', 'records', 'data tersimpan', 'cloud storage'], areaCues: ['database', 'basis data', 'penyimpanan', 'persistensi'] },
  { key: 'backend', label: 'Backend / API', cues: ['backend', 'api', 'server', 'endpoint', 'validasi server', 'autentikasi server'], areaCues: ['backend', 'api', 'server'] },
  { key: 'aset', label: 'Aset & media', cues: ['aset', 'gambar', 'foto', 'logo', 'ilustrasi', 'audio', 'musik', 'video', 'sprite', 'desain', 'visual', 'warna'], areaCues: ['aset', 'desain', 'visual'] },
  { key: 'platform', label: 'Platform', cues: ['platform', 'web', 'website', 'browser', 'android', 'ios', 'mobile', 'desktop', 'windows', 'linux', 'macos', 'game'], areaCues: ['platform'] },
  { key: 'keamanan', label: 'Akun, login & keamanan', cues: ['login', 'akun', 'password', 'auth', 'autentikasi', 'keamanan', 'admin', 'pemilik', 'role', 'hak akses', 'token', 'sesi'], areaCues: ['login', 'akun', 'auth', 'autentikasi', 'keamanan', 'hak akses'] },
  { key: 'pengujian', label: 'Pengujian / QA', cues: ['uji', 'test', 'qa', 'validasi', 'verifikasi', 'bukti', 'idempotensi'], areaCues: ['uji', 'test', 'qa', 'pengujian'] },
  { key: 'publikasi', label: 'Publikasi / hosting / distribusi', cues: ['hosting', 'deploy', 'publikasi', 'rilis', 'publish', 'domain', 'distribusi', 'online'], areaCues: ['publikasi', 'hosting', 'deploy', 'distribusi'] },
  { key: 'batasan', label: 'Batasan & tenggat', cues: ['tenggat', 'deadline', 'budget', 'anggaran', 'batas', 'biaya', 'gratis', 'layanan'], areaCues: ['batasan', 'tenggat', 'deadline', 'budget', 'anggaran'] },
  { key: 'form', label: 'Formulir & alur input/pesan', cues: ['form', 'formulir', 'pesan', 'order', 'pesanan', 'checkout', 'kontak', 'input'], areaCues: ['form', 'formulir'] },
  { key: 'pembayaran', label: 'Pembayaran', cues: ['pembayaran', 'bayar', 'payment', 'transfer', 'barcode', 'qris', 'kasir', 'lunas', 'tagihan'], areaCues: ['pembayaran', 'payment'] },
  { key: 'admin', label: 'Panel admin & pengelolaan', cues: ['panel admin', 'admin', 'kelola', 'pengelolaan', 'cms', 'panel', 'manajemen', 'pemilik'], areaCues: ['panel admin', 'admin', 'panel', 'cms', 'pengelolaan', 'manajemen'] },
  { key: 'hosting', label: 'Hosting & domain', cues: ['hosting', 'domain', 'deploy', 'publikasi', 'online gratis', 'free tier'], areaCues: ['hosting', 'domain'] },
  { key: 'engine', label: 'Engine game', cues: ['engine game', 'mesin game', 'game engine', 'scene', 'level'], areaCues: ['engine game', 'mesin game', 'game engine'] },
  { key: 'aset-game', label: 'Aset game', cues: ['sprite', 'tile', 'aset game', 'animasi', 'audio', 'musik'], areaCues: ['aset game'] },
  { key: 'save', label: 'Save data & progres', cues: ['save', 'simpan progres', 'progres', 'checkpoint', 'skor'], areaCues: ['save', 'simpan progres', 'progres'] },
  { key: 'platform-rilis', label: 'Platform rilis', cues: ['windows', 'android', 'ios', 'steam', 'itch', 'rilis'], areaCues: ['platform rilis', 'rilis'] },
  { key: 'distribusi', label: 'Distribusi / instalasi', cues: ['install', 'distribusi', 'rilis', 'paket'], areaCues: ['distribusi', 'instalasi', 'install'] },
  { key: 'offline', label: 'Mode offline & sinkronisasi', cues: ['offline', 'sinkron', 'sync'], areaCues: ['offline', 'sinkronisasi', 'sinkron'] },
  { key: 'format', label: 'Format & template dokumen', cues: ['format', 'template', 'docx', 'pdf', 'pptx'], areaCues: ['format', 'template'] },
  { key: 'sumber', label: 'Sumber data & referensi', cues: ['sumber', 'referensi', 'jurnal', 'riset', 'studi'], areaCues: ['sumber', 'referensi'] },
  { key: 'output-riset', label: 'Bentuk laporan riset', cues: ['laporan', 'presentasi', 'ringkasan', 'tabel', 'rekomendasi'], areaCues: ['laporan riset', 'bentuk laporan'] },
];

const DEFINITIONS = new Map(CHECKLIST_DEFS.map((item) => [item.key, item]));

function detectType(text) {
  const low = String(text || '').toLocaleLowerCase('id-ID');
  if (/\b(game|permainan|platformer|rpg)\b/.test(low)) return 'game';
  if (/\b(web|website|situs|portal|browser|landing page)\b/.test(low)) return 'web';
  if (/\b(riset|penelitian|survei|analisis pasar|studi|dokumentasi)\b/.test(low)) return 'research';
  if (/\b(dokumen|laporan|proposal|presentasi|makalah|skripsi|artikel|buku)\b/.test(low)) return 'document';
  if (/\b(aplikasi|\bapp\b|software|sistem|dashboard|bot|api|skrip|otomasi)\b/.test(low)) return 'app';
  return 'general';
}

function branchKeysForType(type, targets = []) {
  const branch = {
    web: ['form', 'pembayaran', 'admin', 'hosting'],
    game: ['engine', 'aset-game', 'save', 'platform-rilis'],
    app: ['distribusi', 'offline'],
    document: ['format', 'sumber'],
    research: ['sumber', 'output-riset'],
    general: [],
  };
  const types = [...new Set([type, ...(targets || []).map((t) => (t === 'mobile' || t === 'desktop' ? 'app' : t))])];
  return [...new Set(types.flatMap((key) => branch[key] || []))];
}

// Sinyal keputusan applicability yang menyatakan AREA ada/termasuk.
const INCLUSIVE_DECISION_PATTERNS = [
  /\b(?:tidak|bukan|tanpa)\s+(?:di)?excluded\b/i,
  /\b(?:wajib|harus)\s+(?:di)?(?:included|ada|berlaku)\b/i,
  /\b(?:adalah|merupakan)\s+(?:requirement|kebutuhan|bagian)\s+aktif\b/i,
];
const STATUS_DECISION_PATTERN = /\b(?:diputuskan|ditetapkan|dijawab|dikonfirmasi|dinyatakan|adalah)\s+(ada|included|berlaku|diperlukan|wajib\s+included|tidak\s+ada|tidak\s+berlaku|excluded|tidak\s+diperlukan)\b/i;

const NEGATED_DECISION_PREFIX = /\b(?:tidak|bukan|tanpa|jangan|belum)\s+(?:\w+\s+){0,2}$/i;

function extractChecklistDecisions(rawText) {
  const decisions = [];
  for (const line of splitLines(rawText)) {
    const hits = [];
    for (const pattern of INCLUSIVE_DECISION_PATTERNS) {
      const match = line.match(pattern);
      if (!match) continue;
      if (NEGATED_DECISION_PREFIX.test(line.slice(0, match.index))) continue;
      hits.push({ index: match.index, status: 'included' });
    }
    const statusMatch = line.match(STATUS_DECISION_PATTERN);
    if (statusMatch) {
      const status = /^(?:tidak|excluded)/i.test(statusMatch[1]) ? 'not_applicable' : 'included';
      hits.push({ index: statusMatch.index, status });
    }
    if (!hits.length) continue;
    hits.sort((a, b) => a.index - b.index);
    const first = hits[0];
    // Area = subjek keputusan: segmen kalimat sebelum kata keputusan (setelah
    // titik dua/titik terakhir) agar daftar area tidak menyerap judul instruksi.
    let prefix = line.slice(0, first.index);
    const cut = Math.max(prefix.lastIndexOf(':'), prefix.lastIndexOf('.'), prefix.lastIndexOf('!'), prefix.lastIndexOf('?'));
    if (cut >= 0) prefix = prefix.slice(cut + 1);
    const area = prefix.toLocaleLowerCase('id-ID');
    if (!area.trim()) continue;
    for (const def of CHECKLIST_DEFS) {
      if (def.cues.some((cue) => words(area).includes(cue) || words(area).join(' ').includes(cue))) {
        decisions.push({ key: def.key, status: first.status, sourceText: line.trim().slice(0, 240) });
      }
    }
  }
  return decisions;
}

function classifyRevisionInput(rawText) {
  const lines = splitLines(rawText);
  const classified = lines.map((line) => ({ line, kind: classifyRevisionLine(line) }));
  const kinds = new Set(classified.map((item) => item.kind).filter((kind) => kind !== 'context' && kind !== 'empty'));
  let kind;
  if (!kinds.size) kind = 'context';
  else if (kinds.size === 1) kind = [...kinds][0];
  else kind = 'ambiguous';
  return {
    kind,
    lines,
    classified,
    decisions: extractChecklistDecisions(rawText),
    reasons: kind === 'ambiguous'
      ? ['Masukan memuat campuran revisi scope, instruksi perbaikan rencana, atau butir yang tidak jelas; tahan untuk klarifikasi.']
      : [],
  };
}

/* ================= Turunan applicability checklist ================= */

function requirementEvidence(activeRequirements, def) {
  const included = [];
  const excluded = [];
  const areaCues = new Set((def.areaCues || []).flatMap((cue) => words(cue)));
  for (const req of (Array.isArray(activeRequirements) ? activeRequirements : [])) {
    const text = String(req.text || req.description || '');
    const clauses = analyzeRequirement(text);
    let positiveHit = null;
    let negativeHit = null;
    for (const info of clauses) {
      for (const cue of def.cues) {
        const hit = matchPhrase(info, cue);
        if (!hit) continue;
        if (hit.negated) {
          // Negasi hanya mengecualikan AREA bila cue yang dinegasikan adalah
          // areaCue (noun yang menamai area itu sendiri) dan targetnya memang
          // dinegasikan. Negasi pada cue metode/penyedia/biaya (mis. nama kanal
          // pembayaran, kata kerja "bayar layanan") adalah larangan cara,
          // bukan pengecualian area.
          const cueWords = words(cue);
          const isAreaCue = (def.areaCues || []).includes(cue)
            || (cueWords.length > 1 && cueWords.every((word) => areaCues.has(word)));
          // Kepala frasa negasi (kata konten pertama setelah negator) harus
          // termuat dalam cue; kata lain di frasa itu hanya modifier.
          // "tanpa login pengguna" mengecualikan login, bukan area pengguna.
          const headNegatesCue = info.negatedHeads.some((head) => cueWords.includes(head));
          const targetNegated = cueWords.length > 1
            ? (cueWords.every((word) => info.negated.has(word)) || headNegatesCue)
            : headNegatesCue;
          if (isAreaCue && targetNegated && !negativeHit) {
            negativeHit = { reqId: req.id, text, cue, phrase: hit.text };
          }
        } else if (!positiveHit) {
          positiveHit = { reqId: req.id, text, cue, phrase: hit.text };
        }
      }
    }
    if (positiveHit) included.push(positiveHit);
    if (negativeHit) excluded.push(negativeHit);
  }
  return { included, excluded };
}

function archivedDecisionEvidence(revisions = [], key) {
  for (let i = revisions.length - 1; i >= 0; i -= 1) {
    const revision = revisions[i];
    if (String(revision.kind || '') !== 'plan_instruction') continue;
    const decision = (revision.decisions || []).find((item) => item.key === key);
    if (decision) return decision;
  }
  return null;
}

function deriveChecklistItems(spec, options = {}) {
  const active = (spec?.requirements || []).filter((item) => item.status === 'active');
  const activeText = active.map((item) => item.text || item.description || '').join('\n');
  const architecture = spec?.architecture || options.architecture || {};
  const type = detectType(`${options.title || ''} ${activeText}`);
  const targets = architecture?.platform?.targets || [];
  const keys = [...new Set(['tujuan', 'hasil', 'fitur', 'data', 'backend', 'aset', 'platform', 'keamanan', 'pengujian', 'publikasi', 'batasan', ...branchKeysForType(type, targets)])];
  const decisions = options.decisions || [];
  const llmItems = new Map((Array.isArray(options.parsedChecklist) ? options.parsedChecklist : [])
    .filter((item) => item && item.key).map((item) => [String(item.key), item]));
  const items = [];
  for (const key of keys) {
    const def = DEFINITIONS.get(key);
    if (!def) continue;
    const evidence = requirementEvidence(active, def);
    const decision = decisions.find((item) => item.key === key) || archivedDecisionEvidence(spec?.ledger || [], key);
    const llm = llmItems.get(key);
    const assumption = def.cues.length ? `Kebutuhan ${def.label.toLowerCase()} mengikuti requirement aktif; jangan menambahkan di luar scope.` : '';
    let status;
    let reason = '';
    let decidedBy = 'active_requirement';
    let sourceIds = [];

    if (evidence.included.length && evidence.excluded.length) {
      status = 'undecided';
      sourceIds = [...new Set([...evidence.included, ...evidence.excluded].map((item) => item.reqId))];
      reason = `[${sourceIds.join(', ')}] Requirement aktif memuat kebutuhan dan pengecualian untuk ${def.label.toLowerCase()}; perlu keputusan yang lebih spesifik.`.slice(0, 300);
    } else if (evidence.included.length) {
      // Keputusan menjawab pertanyaan terbuka yang sudah ada di requirement aktif:
      // menutup pertanyaan tanpa membuat requirement duplikat. Instruksi perbaikan
      // rencana tidak bisa menurunkan scope requirement aktif (bukan revisi scope).
      status = 'included';
      decidedBy = decision ? 'active_requirement_decision' : 'active_requirement';
      sourceIds = [...new Set(evidence.included.map((item) => item.reqId))];
    } else if (key === 'backend' && architecture.backend?.value === true) {
      status = 'included';
      decidedBy = 'active_architecture';
      sourceIds = [...new Set(architecture.backend.sourceIds || [])];
    } else if (key === 'data' && (architecture.storage?.status === 'applicable' || architecture.database)) {
      status = 'included';
      decidedBy = 'active_architecture';
      sourceIds = [...new Set(architecture.storage?.sourceIds || [])];
    } else if (key === 'platform' && architecture.platform?.status === 'defined') {
      status = 'included';
      decidedBy = 'active_architecture';
      sourceIds = [...new Set(architecture.platform.sourceIds || [])];
    } else if (evidence.excluded.length) {
      // Pengecualian eksplisit pengguna tetap dihormati: keputusan perencanaan
      // tidak bisa membalik area yang dinegasikan requirement aktif.
      status = 'not_applicable';
      const hit = evidence.excluded[0];
      sourceIds = [hit.reqId];
      reason = `[${hit.reqId}] Dikecualikan eksplisit dalam requirement aktif: "${String(hit.text || '').slice(0, 180)}" (target: ${hit.phrase}).`.slice(0, 300);
    } else if (decision && decision.status === 'included') {
      // Keputusan revisi menyatakan area ada/wajib included: checklist tidak boleh
      // menandainya excluded/tidak berlaku meski requirement awal tidak menyebutnya.
      status = 'included';
      decidedBy = 'revision_decision';
      reason = `Keputusan revisi: "${String(decision.sourceText || '').slice(0, 200)}".`.slice(0, 300);
    } else if (decision && decision.status === 'not_applicable') {
      status = 'not_applicable';
      decidedBy = 'revision_decision';
      reason = `Keputusan revisi: "${String(decision.sourceText || '').slice(0, 200)}".`.slice(0, 300);
    } else {
      const needsSecurityReview = key === 'keamanan'
        && (architecture.backend?.value === true || (targets || []).includes('web'));
      const modelAsksDecision = ['assumed', 'undecided'].includes(String(llm?.status || ''));
      status = (needsSecurityReview || modelAsksDecision) ? 'undecided' : 'not_applicable';
      if (status === 'not_applicable') {
        reason = `Tidak dinyatakan/diaktifkan dalam requirement aktif proyek ${type}; jangan menambahkan scope ini tanpa revisi.`;
      }
    }
    const applicabilityStatus = status === 'included' ? 'applicable'
      : ['excluded', 'not_applicable'].includes(status) ? 'not_applicable'
        : status === 'assumed' ? 'assumed' : 'undecided';
    items.push({
      key,
      label: def.label,
      status,
      applicability: {
        status: applicabilityStatus,
        decidedBy,
        ...(sourceIds.length ? { sourceIds } : {}),
        ...(applicabilityStatus === 'not_applicable' ? { reason: reason || 'Tidak berlaku menurut requirement aktif.' } : {}),
        ...(applicabilityStatus === 'assumed' ? { pendingUserApproval: true, assumption } : {}),
      },
      note: String(llmItems.get(key)?.note || '').slice(0, 300),
      ...(reason ? { reason } : {}),
      ...(sourceIds.length ? { sourceRequirementIds: sourceIds } : {}),
      assumption: status === 'undecided' ? String(llmItems.get(key)?.assumption || assumption).slice(0, 300) : '',
      question: status === 'undecided'
        ? String(llmItems.get(key)?.question || `Bagaimana keputusan untuk ${def.label.toLowerCase()}? Bila setuju asumsi: ${assumption}`).slice(0, 400)
        : '',
    });
  }
  return { type, items };
}

/**
 * Kontradiksi antara checklist/sharedSpec yang diklaim rencana dengan requirement
 * aktif, keputusan revisi, dan tahap yang benar-benar dikerjakan rencana. Deteksi
 * memakai negasi berskop yang sama dengan turunan checklist, bukan pencocokan kata
 * "tanpa"/"tidak ada" yang lepas: hanya klaim bahwa AREA-nya tidak ada/tidak berlaku
 * (kepala frasa negasi = areaCue, tanpa sebutan positif area) yang dianggap
 * kontradiksi terhadap area yang wajib ada.
 * Pengecualian eksplisit pengguna tetap dihormati: area yang dinegasikan requirement
 * aktif tidak pernah dituntut included.
 */
function checklistContradictions(spec, plan, options = {}) {
  const problems = [];
  const derived = deriveChecklistItems(spec, { title: plan?.title || '', decisions: options.decisions || [] });
  const derivedByKey = new Map(derived.items.map((item) => [item.key, item]));
  const items = new Map(((plan?.checklist?.items) || []).map((item) => [item.key, item]));
  const sections = new Map(((plan?.sharedSpec?.sections) || []).map((section) => [section.key, section]));
  for (const [key, item] of derivedByKey) {
    // Area wajib = didukung requirement aktif, arsitektur aktif, atau keputusan revisi.
    // Area yang dinegasikan eksplisit pengguna berstatus not_applicable, bukan included.
    const requiredBy = item.status === 'included'
      && (item.sourceRequirementIds?.length || ['revision_decision', 'active_architecture', 'active_requirement_decision'].includes(item.applicability?.decidedBy));
    if (!requiredBy) continue;
    const stated = items.get(key);
    if (stated && ['excluded', 'not_applicable'].includes(stated.status)) {
      const basis = item.sourceRequirementIds?.length
        ? `requirement aktif [${item.sourceRequirementIds.join(', ')}]`
        : `keputusan/arsitektur aktif (${item.applicability?.decidedBy})`;
      problems.push(`checklist "${item.label}" ditandai ${stated.status} padahal ${basis} menyebutnya sebagai kebutuhan.`);
    }
    const def = DEFINITIONS.get(key);
    const section = sections.get(key);
    if (def && section && String(section.content || '').trim()) {
      const evidence = requirementEvidence([{ id: 'section', text: String(section.content || '') }], def);
      if (!evidence.included.length && evidence.excluded.length) {
        const basis = item.sourceRequirementIds?.length
          ? `requirement aktif [${item.sourceRequirementIds.join(', ')}]`
          : `keputusan/arsitektur aktif (${item.applicability?.decidedBy})`;
        problems.push(`sharedSpec "${section.label || def.label}" menyatakan ${def.label.toLowerCase()} tidak ada/tidak berlaku padahal ${basis} membutuhkannya.`);
      }
    }
  }
  // Tahap rencana yang benar-benar dikerjakan menyatakan area ada: pekerjaan
  // tugas produksi pada tahap itu tidak boleh bertentangan dengan checklist yang
  // menandai areanya excluded/tidak berlaku. Pengecualian eksplisit pengguna
  // tetap dihormati: area yang dinegasikan requirement aktif tidak pernah dituntut,
  // dan tugas yang mematuhi larangan tidak menyatakan area itu positif.
  const stageTasks = (plan?.divisions || [])
    .filter((d) => String(d?.dept || '').toLowerCase() !== 'qa')
    .flatMap((d) => (Array.isArray(d?.tasks) ? d.tasks : []))
    .filter((t) => t && String(t.stage || '').trim());
  for (const [key, derivedItem] of derivedByKey) {
    const def = DEFINITIONS.get(key);
    if (!def) continue;
    const stated = items.get(key);
    if (!stated || !['excluded', 'not_applicable'].includes(stated.status)) continue;
    if (derivedItem.status === 'included') continue; // sudah dilaporkan sebagai kontradiksi requirement/keputusan
    // Area yang dinegasikan eksplisit oleh requirement aktif tidak dituntut.
    const activeEvidence = requirementEvidence((spec?.requirements || []).filter((item) => item.status === 'active'), def);
    if (activeEvidence.excluded.length && !activeEvidence.included.length) continue;
    const offenders = stageTasks.filter((task) => {
      // Judul dan baris pertama deskripsi tugas sering memuat label tahap
      // ("Inti / Backend: ..."), jadi label tahap tidak dihitung sebagai bukti
      // area; hanya isi tugas nyata.
      const titleBody = String(task.title || '').replace(/^[^:]{0,40}:\s*/, '');
      const descLines = String(task.description || '').split(/\r?\n/);
      const descBody = descLines.slice(1).join('\n');
      const evidence = requirementEvidence([{ id: task.id || 'task', text: `${titleBody} ${descBody}` }], def);
      return evidence.included.length && !evidence.excluded.length;
    });
    if (!offenders.length) continue;
    const stages = [...new Set(offenders.map((t) => String(t.stage)))].join(', ');
    problems.push(`checklist "${stated.label || def.label}" ditandai ${stated.status} padahal tahap rencana "${stages}" memuat tugas yang menyatakan area itu ada: ${offenders.slice(0, 3).map((t) => `${t.id || '?'} "${String(t.title || '').slice(0, 60)}"`).join('; ')}.`);
  }
  // Pertanyaan terbuka yang sebenarnya sudah dijawab requirement aktif.
  for (const [key, item] of derivedByKey) {
    if (item.status === 'undecided') continue;
    const stated = items.get(key);
    if (stated && stated.status === 'undecided' && (plan?.questions || []).some((q) => String(q || '').toLowerCase().includes(item.label.toLowerCase()))) {
      problems.push(`Pertanyaan terbuka "${item.label}" sudah dijawab requirement aktif.`);
    }
  }
  return problems;
}

/**
 * Konflik revisi yang masih benar-benar terbuka setelah checklist akhir dinilai.
 * Konflik yang dituntut oleh keputusan revisi ("X wajib included") tertutup bila
 * checklist akhir benar-benar memasukkan X; bila checklist belum memasukkan X,
 * konflik tetap memblokir. Revisi tanpa keputusan (mis. target destruktif tidak
 * ditemukan, revisi ambigu) tidak pernah ditutup dengan cara ini.
 */
function unresolvedConflicts(spec, plan) {
  const checklist = new Map(((plan?.checklist?.items) || []).map((item) => [String(item.key), String(item.status)]));
  const ledger = new Map((spec?.ledger || []).map((entry) => [String(entry.id), entry]));
  return (spec?.conflicts || [])
    .filter((conflict) => conflict.status === 'unresolved')
    .filter((conflict) => {
      const entry = ledger.get(String(conflict.revisionId));
      const demanded = (Array.isArray(entry?.decisions) ? entry.decisions : [])
        .filter((decision) => decision?.status === 'included')
        .map((decision) => String(decision.key));
      if (!demanded.length) return true;
      return !demanded.every((key) => checklist.get(key) === 'included');
    });
}

module.exports = {
  words,
  splitLines,
  splitClauses,
  analyzeClause,
  matchPhrase,
  analyzeRequirement,
  classifyRevisionLine,
  classifyRevisionInput,
  extractChecklistDecisions,
  deriveChecklistItems,
  requirementEvidence,
  detectType,
  branchKeysForType,
  checklistContradictions,
  unresolvedConflicts,
  CHECKLIST_DEFS,
};
