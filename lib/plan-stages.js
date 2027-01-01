'use strict';

/**
 * Sintesis rencana bertahap umum untuk semua jenis proyek.
 * Tahap, urutan, pemilik, dependensi, dan kriteria selesai diturunkan dari
 * requirement aktif + struktur hasil yang diminta, tanpa template domain
 * tetap dan tanpa mengarang keputusan teknologi.
 */

const PlanRules = require('./plan-rules');

const STAGES = [
  {
    id: 'fondasi',
    label: 'Fondasi',
    engineeringOwner: 'dev',
    cues: [
      'fondasi', 'skema', 'struktur data', 'basis data', 'database', 'tabel',
      'model data', 'penyimpanan', 'persistensi', 'migrasi', 'setup',
      'inisialisasi', 'konfigurasi', 'arsitektur', 'sumber data', 'referensi',
      'katalog', 'inventaris',
    ],
    evidence: 'struktur/basis acuan terbentuk dan terbaca ulang',
  },
  {
    id: 'inti',
    label: 'Inti / Backend',
    engineeringOwner: 'dev',
    cues: [
      'backend', 'api', 'endpoint', 'server', 'logika', 'validasi',
      'autentikasi', 'login', 'sesi', 'token', 'transaksi', 'pembayaran',
      'bayar', 'perhitungan', 'proses', 'simpan', 'query', 'layanan',
      'analisis', 'penulisan', 'draft', 'konten utama', 'otomasi', 'skrip',
    ],
    evidence: 'perilaku inti/validasi terverifikasi lewat uji yang dapat diulang',
  },
  {
    id: 'antarmuka',
    label: 'Antarmuka',
    engineeringOwner: 'rex',
    cues: [
      'antarmuka', 'tampilan', 'halaman', 'form', 'formulir', 'frontend',
      'client', 'tombol', 'input', 'navigasi', 'layout', 'ui', 'ux',
      'presentasi', 'visual', 'desain', 'format',
    ],
    evidence: 'tampilan/interaksi dapat diakses dan mematuhi aturan input',
  },
  {
    id: 'pengelolaan',
    label: 'Pengelolaan / Admin',
    engineeringOwner: 'dev',
    cues: [
      'admin', 'panel', 'kelola', 'pengelolaan', 'manajemen', 'cms',
      'persetujuan', 'moderasi', 'hak akses', 'role', 'audit', 'pengaturan',
    ],
    evidence: 'tindakan pengelolaan tercatat dan batas hak akses teruji',
  },
  {
    id: 'integrasi',
    label: 'Integrasi / Tes / Bukti',
    engineeringOwner: 'rin',
    cues: [
      'integrasi', 'menghubungkan', 'terhubung', 'end-to-end', 'alur',
      'uji', 'test', 'verifikasi', 'bukti', 'idempoten', 'sinkron',
      'konsistensi', 'penolakan', 'konfirmasi',
    ],
    evidence: 'alur lintas bagian tersambung dengan bukti hasil yang dapat diverifikasi',
  },
  {
    id: 'publikasi',
    label: 'Publikasi / Hosting',
    engineeringOwner: 'rin',
    cues: [
      'publikasi', 'hosting', 'deploy', 'rilis', 'publish', 'domain',
      'distribusi', 'online', 'lingkungan produksi',
    ],
    evidence: 'hasil dapat diakses/didistribusikan di lingkungan rilis dan dicek ulang',
  },
];

const STAGE_BY_ID = new Map(STAGES.map((stage) => [stage.id, stage]));
const MAX_REQS_PER_TASK = 3;
const NEGATORS = new Set([
  'tidak', 'jangan', 'bukan', 'tanpa', 'belum', 'larang', 'dilarang', 'hindari',
  'no', 'not', 'without', 'never', 'avoid', 'exclude', 'excluded',
]);

/** Kata pengisi yang tidak membawa makna perilaku pada ringkasan singkat. */
const FILLER = new Set([
  'yang', 'untuk', 'dengan', 'dari', 'pada', 'agar', 'atau', 'dan', 'ini', 'itu',
  'lalu', 'setelah', 'sebelum', 'ketika', 'saat', 'maka', 'jadi', 'bisa', 'harus',
  'wajib', 'tetap', 'semua', 'setiap', 'serta', 'dalam', 'adalah', 'akan', 'oleh',
  'juga', 'tidak', 'jangan', 'tanpa', 'bukan', 'belum', 'hanya', 'saja', 'lebih',
  'sama', 'bila', 'jika', 'perlu', 'supaya', 'karena', 'maksimal', 'minimal',
  'paling', 'banyak', 'tidak', 'bukan', 'juga', 'atau', 'sistem', 'proyek',
  'tugas', 'bagian', 'hasil', 'fitur', 'requirement', 'spesifikasi', 'kriteria',
]);

function contentWords(text) {
  return String(text || '').toLocaleLowerCase('id-ID').normalize('NFKC')
    .match(/[\p{L}\p{N}]+/gu) || [];
}

const EVIDENCE_STOP = new Set([
  'yang', 'untuk', 'dengan', 'dari', 'pada', 'agar', 'atau', 'dan', 'ini', 'itu',
  'lalu', 'setelah', 'sebelum', 'ketika', 'saat', 'maka', 'jadi', 'bisa', 'harus',
  'wajib', 'tetap', 'semua', 'setiap', 'serta', 'dalam', 'adalah', 'akan', 'oleh',
  'juga', 'tidak', 'jangan', 'tanpa', 'bukan', 'belum', 'hanya', 'saja', 'lebih',
  'sama', 'bila', 'jika', 'perlu', 'supaya', 'karena', 'bukan', 'para', 'tiap',
  'satu', 'dua', 'tiga', 'the', 'and', 'for', 'with', 'from', 'that', 'this',
]);

/** Token isi (bukan kata fungsi) untuk membandingkan bukti requirement vs kriteria. */
function contentTokens(text) {
  const tokens = contentWords(text)
    .filter((word) => word.length >= 3 && !EVIDENCE_STOP.has(word));
  return [...new Set(tokens)];
}

const EVIDENCE_LEAD = /\b(?:bukti(?:\s+done)?|dibuktikan|terbukti|proof|evidence)\b/i;
const NEGATED_PROOF = /\b(?:tidak|bukan|belum)\s+(?:\w+\s+){0,3}(?:cukup\s+)?(?:membuktikan|terbukti|dibuktikan|bukti)\b/i;
const PROHIBITION_ITEM = /^\s*(?:bukan|tidak|jangan|tanpa|belum|dilarang|hindari|no|not|without)\b/i;
const EVIDENCE_QUALIFIER = /^(?:layanan|sistem|proyek|aplikasi|hasil|data|semua|umum|dasar|utama|penting|wajib|singkat|rinci|aktif)$/i;
// Bentuk bukti konkret yang bisa diperiksa ulang (kosakata umum, bukan domain).
const CONCRETE_EVIDENCE = /\b(?:path|file|berkas|diff|status|body|read[\s-]?back|render|screenshot|tangkapan|log|output|keluaran|tes|uji|idempoten\w*|token|url|tautan|tanggal|batas|limit|fallback|sumber|mobile|desktop|angka|jumlah|hitungan|baris|kutipan|sampel|contoh|respons|response|request|permintaan|endpoint|dokumen|nilai|penolakan|ditolak|terbuka|terkunci)\b/i;

/**
 * Turunkan butir bukti yang DITUNTUT requirement: daftar setelah
 * "bukti/terbukti/dibuktikan ...:" atau di dalam tanda kurung, atau ekor
 * setelah kata bukti. Butir larangan ("bukan ..."), kata kategori tunggal,
 * dan frasa tanpa bentuk bukti konkret bukan bukti yang dituntut. Tidak
 * mengarang bukti yang tidak dinyatakan requirement.
 */
function evidenceItems(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  const items = [];
  const push = (value, explicit) => {
    const clean = String(value || '').replace(/^[\s\-*•(]+|[\s.)]+$/g, '').trim();
    if (clean.length < 4 || PROHIBITION_ITEM.test(clean)) return;
    const tokens = contentTokens(clean);
    if (!tokens.length) return;
    if (tokens.length === 1 && EVIDENCE_QUALIFIER.test(tokens[0])) return;
    if (!explicit && !CONCRETE_EVIDENCE.test(clean)) return;
    if (!explicit && tokens.length < 2) return;
    items.push(clean.slice(0, 150));
  };
  for (const clause of raw.split(/[;\n|]+/)) {
    const lead = clause.match(EVIDENCE_LEAD);
    if (lead && !NEGATED_PROOF.test(clause)) {
      const colon = clause.indexOf(':', lead.index);
      if (colon >= 0 && colon <= 200) {
        for (const part of clause.slice(colon + 1).split(',')) push(part, true);
        continue;
      }
      const open = clause.indexOf('(', lead.index);
      const close = clause.lastIndexOf(')');
      if (open >= 0 && close > open) {
        for (const part of clause.slice(open + 1, close).split(',')) push(part, true);
        continue;
      }
      const tail = clause.slice(lead.index + lead[0].length).replace(/^[\s:,-]+/, '').trim();
      if (contentTokens(tail).length >= 2) {
        for (const part of tail.split(',')) push(part, false);
      }
      continue;
    }
  }
  return [...new Set(items)].slice(0, 10);
}

/** Token isi butir bukti yang benar-benar membedakan bukti. */
function evidenceTokens(text) {
  return contentTokens(text).filter((token) => !/^(?:bukti|terbukti|dibuktikan|membuktikan|belum|sudah|bisa|dapat|sama|hal|halnya)$/.test(token));
}

/** Persentase token butir bukti yang muncul di kriteria tugas. */
function evidenceTokenOverlap(item, criteria) {
  const want = evidenceTokens(item);
  if (!want.length) return 1;
  const have = new Set(contentTokens(criteria));
  const hit = want.filter((token) => have.has(token)).length;
  return hit / want.length;
}

/** Butir bukti requirement yang TIDAK disebut pada kriteria tugas terkait. */
function missingEvidence(requirementText, criteriaText) {
  return evidenceItems(requirementText)
    .filter((item) => evidenceTokenOverlap(item, criteriaText) < 0.6);
}

const COST_CLAIM = /\b(?:gratis|free\s*tier|free|berbayar|billing|harga|biaya|langganan|sumber\s+resmi|official\s+source|paid)\b/i;
const COST_SERVICE = /\b(?:hosting|provider|layanan|server|cloud|domain|api|model|gambar|publikasi|deploy|kuota|akun)\b/i;
const COST_VERIFY_DEMAND = /\b(?:terbukti|dibuktikan|bukti|sumber\s+resmi|pemeriksaan|diperiksa|diverifikasi|verified|official\s+source)\b/i;
const COST_ASPECTS = [
  { key: 'sumber', re: /\b(?:sumber|url|resmi|official|pricing)\b/i, label: 'sumber resmi (URL)' },
  { key: 'tanggal', re: /\b(?:tanggal\s+cek|tanggal\s+pemeriksaan|dicek|diperiksa|checked)\b/i, label: 'tanggal cek' },
  { key: 'batas', re: /\b(?:batas|limit|kuota|free\s*tier|kapasitas)\b/i, label: 'batas free tier' },
  { key: 'fallback', re: /\b(?:fallback|alternatif|cadangan|bila\s+belum|jika\s+belum|tanpa\s+hosting)\b/i, label: 'fallback' },
];
const COST_EVIDENCE_LINE = 'Pemeriksaan biaya: sumber resmi (URL), tanggal cek, batas free tier, risiko billing, fallback; klaim gratis tanpa pemeriksaan ditolak.';

/** Requirement yang menuntut klaim biaya/gratis dibuktikan lewat pemeriksaan. */
function isCostVerificationRequirement(text) {
  const value = String(text || '');
  return COST_CLAIM.test(value) && COST_SERVICE.test(value) && COST_VERIFY_DEMAND.test(value);
}

const COST_BILLING_RISK = /\b(?:billing|tagihan|berbayar|paid|risiko\s+biaya|kartu\s+kredit)\b/i;

/** Aspek pemeriksaan biaya yang dituntut (risiko billing hanya bila requirement menyebutnya). */
function costAspectsFor(requirementText) {
  const aspects = [...COST_ASPECTS];
  if (COST_BILLING_RISK.test(String(requirementText || ''))) {
    aspects.push({ key: 'billing', re: /\b(?:billing|tagihan|berbayar|paid|risiko|kartu\s+kredit)\b/i, label: 'risiko billing' });
  }
  return aspects;
}

/** Kriteria sudah memuat pemeriksaan biaya yang dapat diverifikasi? */
function costEvidenceCovered(text, requirementText = '') {
  const value = String(text || '');
  return costAspectsFor(requirementText).every((aspect) => aspect.re.test(value));
}

function missingCostAspects(text, requirementText = '') {
  const value = String(text || '');
  return costAspectsFor(requirementText).filter((aspect) => !aspect.re.test(value)).map((aspect) => aspect.label);
}

/**
 * Ringkasan perilaku yang mempertahankan kata kunci penting dan larangan,
 * tetapi bukan gema verbatim kalimat requirement.
 */
function summarizeBehavior(text) {
  const clauses = String(text || '').split(/[.;,\n|!?]/).map((s) => s.trim()).filter(Boolean);
  const parts = [];
  for (const clause of clauses) {
    const words = contentWords(clause);
    // Klausa negasi dipertahankan strukturnya agar polaritas larangan tidak bergeser.
    if (words.some((word) => NEGATORS.has(word))) {
      parts.push(clause.toLocaleLowerCase('id-ID'));
      continue;
    }
    const kept = words.filter((word) => !FILLER.has(word)).slice(0, 16);
    if (kept.length) parts.push(kept.join(' '));
  }
  return parts.join('; ') || 'perilaku yang dinyatakan';
}

/** Skor kemunculan cue pada klausa positif (klausa dinegasi tidak menambah skor). */
function stageScores(text) {
  const clauses = PlanRules.analyzeRequirement(text);
  const positiveText = clauses
    .map((clause) => clause.tokens.filter((word) => clause.positive.has(word)).join(' '))
    .join(' ');
  const scores = new Map(STAGES.map((stage) => [stage.id, 0]));
  for (const stage of STAGES) {
    let score = 0;
    for (const cue of stage.cues) {
      if (positiveText.includes(cue)) score += cue.includes(' ') ? 2 : 1;
    }
    scores.set(stage.id, score);
  }
  return scores;
}

function stageForRequirement(requirement) {
  const scores = stageScores(requirement?.text || '');
  let best = 'inti';
  let bestScore = 0;
  for (const stage of STAGES) {
    const value = scores.get(stage.id) || 0;
    if (value > bestScore) {
      best = stage.id;
      bestScore = value;
    }
  }
  return best;
}

/** Pilih divisi/agen produksi yang mampu mengerjakan tahap pada domain hasil. */
function ownerForStage(stageId, domain) {
  if (domain === 'document' || domain === 'research') {
    if (stageId === 'fondasi') return { dept: 'research', ownerId: 'atlas' };
    if (stageId === 'inti') return { dept: 'research', ownerId: 'quinn' };
    if (stageId === 'antarmuka') return { dept: 'design', ownerId: 'muse' };
    if (stageId === 'pengelolaan') return { dept: 'research', ownerId: 'quinn' };
    if (stageId === 'integrasi') return { dept: 'research', ownerId: 'quinn' };
    return { dept: 'ops', ownerId: 'zen' };
  }
  if (stageId === 'publikasi') return { dept: 'ops', ownerId: 'zen' };
  if (stageId === 'antarmuka' && domain !== 'app') return { dept: 'engineering', ownerId: 'rex' };
  return { dept: 'engineering', ownerId: STAGE_BY_ID.get(stageId)?.engineeringOwner || 'rin' };
}

/**
 * Susun tugas produksi bertahap dari ledger aktif. Mengembalikan divisions
 * tanpa QA (ditambahkan engine), daftar tahap yang dipakai, dan urutan tugas.
 */
function buildStagedProduction(engine, spec, project, options = {}) {
  const active = Array.isArray(spec?.active) ? spec.active : [];
  const headline = `${String(project?.title || '')} ${String(project?.prompt || '').split(/\r?\n/)[0] || ''}`;
  const platform = String(spec?.architecture?.platform || '');
  const domain = ['web', 'game'].includes(platform) ? platform : PlanRules.detectType(headline);
  const limit = engine.teamLimitFor(project)?.max || null;
  const productionBudget = limit ? Math.max(1, limit - 1) : Infinity;
  const grouped = new Map();
  for (const requirement of active) {
    const stageId = stageForRequirement(requirement);
    if (!grouped.has(stageId)) grouped.set(stageId, []);
    grouped.get(stageId).push(requirement);
  }
  const stageOrder = STAGES.filter((stage) => grouped.has(stage.id)).map((stage) => stage.id);
  const selectedOwners = new Map();
  const production = [];
  const terminalByStage = new Map();
  let counter = 0;

  for (const stageId of stageOrder) {
    const stage = STAGE_BY_ID.get(stageId);
    const requirements = grouped.get(stageId);
    const previousStages = stageOrder.slice(0, stageOrder.indexOf(stageId));
    const allPriorTerminals = previousStages.flatMap((id) => terminalByStage.get(id) || []);
    const nearestTerminals = previousStages.length
      ? (terminalByStage.get(previousStages[previousStages.length - 1]) || [])
      : [];
    let prevTaskId = null;
    for (let i = 0; i < requirements.length; i += MAX_REQS_PER_TASK) {
      const chunk = requirements.slice(i, i + MAX_REQS_PER_TASK);
      counter += 1;
      const id = `T${counter}`;
      let choice = ownerForStage(stageId, domain);
      // Batas agen proyek: bila pemilik baru melebihi batas, pakai pemilik
      // yang sudah terpilih (divisi disesuaikan agar capability tetap cocok).
      if (selectedOwners.size >= productionBudget && !selectedOwners.has(choice.ownerId)) {
        const fallback = [...selectedOwners.keys()][0];
        choice = { dept: selectedOwners.get(fallback), ownerId: fallback };
      }
      selectedOwners.set(choice.ownerId, choice.dept);
      const deps = prevTaskId
        ? [prevTaskId]
        : (['integrasi', 'publikasi'].includes(stageId) ? allPriorTerminals : nearestTerminals);
      const behaviorLines = chunk.map((item) => `[${item.id}] ${summarizeBehavior(item.text)}`);
      // Kriteria selesai tiap tugas: perilaku requirement + bukti yang DITUNTUT
      // requirement itu sendiri (bila ada) + pemeriksaan biaya bila requirement
      // menuntut klaim gratis/sumber nyata diverifikasi. Tidak ada bukti yang
      // ditempel generik ke tugas yang requirement-nya tidak menuntutnya.
      let costCheckNeeded = false;
      const criteriaLines = chunk.map((item) => {
        const summary = summarizeBehavior(item.text);
        const extras = [];
        const missing = missingEvidence(item.text, `${summary} ${stage.evidence}`);
        if (missing.length) extras.push(`Bukti wajib: ${missing.join('; ')}.`);
        // Requirement yang menuntut klaim biaya/sumber nyata diverifikasi selalu
        // mendapat baris pemeriksaan konkret (sumber resmi URL, tanggal cek, batas
        // free tier, risiko billing, fallback), bukan hanya bila ringkasan
        // kebetulan memuat kata kuncinya.
        if (isCostVerificationRequirement(item.text)) {
          costCheckNeeded = true;
        }
        return `[${item.id}] ${summary} → ${stage.evidence}.${extras.length ? ` ${extras.join(' ')}` : ''}`;
      });
      if (costCheckNeeded) criteriaLines.unshift(COST_EVIDENCE_LINE);
      production.push({
        id,
        stage: stage.id,
        stageLabel: stage.label,
        stageIndex: stageOrder.indexOf(stage.id),
        dept: choice.dept,
        ownerId: choice.ownerId,
        title: `${stage.label}: ${behaviorLines[0].split('] ')[1] || stage.label}`,
        description: [
          `Tahap ${stage.label} (${stage.id}) — cakupan eksplisit ${chunk.map((item) => item.id).join(', ')}.`,
          ...chunk.map((item) => `- ${item.id}: ${summarizeBehavior(item.text)}.`),
        ].join('\n'),
        dependsOn: [...new Set(deps)].filter(Boolean),
        doneCriteria: criteriaLines.join('\n').slice(0, 1600),
        requirementIds: chunk.map((item) => item.id),
      });
      prevTaskId = id;
      terminalByStage.set(stageId, [id]);
    }
  }

  // Kelompokkan ke divisi (± 3 produksi + QA = maksimal 4 divisi).
  const byDept = new Map();
  for (const task of production) {
    if (!byDept.has(task.dept)) byDept.set(task.dept, []);
    byDept.get(task.dept).push(task);
  }
  const divisions = [...byDept.entries()].map(([dept, tasks]) => ({
    dept,
    goal: `Menyelesaikan tahap produksi yang menjadi tanggung jawab divisi ${dept} sesuai requirement aktif.`,
    tasks,
  }));
  const terminalProduction = stageOrder.flatMap((id) => terminalByStage.get(id) || []);
  const qaId = `T${counter + 1}`;
  divisions.push({
    dept: 'qa',
    goal: 'Verifikasi read-only terhadap seluruh requirement aktif dan bukti tiap tahap produksi',
    tasks: [{
      id: qaId,
      stage: 'verifikasi',
      stageLabel: 'Verifikasi',
      stageIndex: stageOrder.length,
      title: 'Verifikasi bukti seluruh tahap produksi',
      description: options.hasFeedback
        ? `Periksa ulang bukti/kriteria tiap tahap produksi terhadap ${active.length} requirement aktif, termasuk butir revisi yang diterapkan pada spesifikasi ini, tanpa mengubah artefak atau scope.`
        : `Periksa bukti/kriteria tiap tahap produksi terhadap ${active.length} requirement aktif tanpa mengubah artefak atau scope.`,
      dependsOn: terminalProduction.slice(-5),
      doneCriteria: 'Setiap requirement aktif memiliki bukti tahap produksi yang dapat diverifikasi ulang, tanpa konflik polaritas.',
      requirementIds: [],
      verificationIds: active.map((item) => item.id),
    }],
  });
  return { divisions, stageOrder, productionTaskIds: production.map((task) => task.id) };
}

module.exports = {
  STAGES,
  stageForRequirement,
  summarizeBehavior,
  buildStagedProduction,
  evidenceItems,
  missingEvidence,
  isCostVerificationRequirement,
  costEvidenceCovered,
  missingCostAspects,
};
