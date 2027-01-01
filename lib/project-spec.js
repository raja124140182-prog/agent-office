'use strict';

const { createHash } = require('node:crypto');
const { deriveArchitecture } = require('./project-architecture');
const PlanRules = require('./plan-rules');

function idFor(prefix, value) {
  return `${prefix}-${createHash('sha256').update(String(value)).digest('hex').slice(0, 12)}`;
}

function splitRequirements(text) {
  const rows = String(text || '').split(/\r?\n|;|,(?=\s*(?:pakai|gunakan|jangan|hapus|hilangkan|tambah(?:kan)?|ganti)\b)|(?<=[.!?])\s+/)
    .map((line) => line.replace(/^\s*(?:[-*•]\s+|\d+[.)]\s*)/, '').trim())
    .filter(Boolean);
  return rows.length ? rows : (String(text || '').trim() ? [String(text).trim()] : []);
}

function categoryFor(text) {
  const value = String(text || '').toLowerCase();
  if (/\b(goal|tujuan|objective|pengguna|user)\b/.test(value)) return 'goal';
  if (/\b(deliverable|hasil akhir|output|produk|dokumen)\b/.test(value)) return 'deliverable';
  if (/\b(acceptance|kriteria|selesai|done|lulus|validasi)\b/.test(value)) return 'acceptance';
  if (/\b(batasan|constraint|deadline|tenggat|budget|anggaran|risiko)\b/.test(value)) return 'constraint';
  if (/\b(database|basis data|storage|penyimpanan data|persist(?:ent|ence)?|records|record)\b/.test(value)) return 'database';
  if (/\b(backend|api|server|endpoint)\b/.test(value)) return 'backend';
  if (/\b(frontend|ui|ux|tampilan)\b/.test(value)) return 'frontend';
  if (/\b(engine|framework|runtime|bahasa pemrograman|platform|hosting|akun|login|keamanan|asset|aset)\b/.test(value)) return 'technical';
  return 'requirement';
}

function makeRequirement(text, sourceIds, status = 'active', inheritedCategory = null) {
  const description = String(text || '').trim();
  const quantityCriteria = extractAcceptanceCriteria(description);
  // Negasi hanya berlaku pada target gramatikalnya; satu klausa negatif
  // tidak boleh mengubah applicability seluruh requirement aktif.
  const hasPositiveContent = PlanRules.analyzeRequirement(description).some((clause) => clause.positive.size > 0);
  const applicability = hasPositiveContent
    ? { status: 'applicable', reason: 'Kebutuhan dinyatakan eksplisit dalam sumbernya.', decidedBy: 'user_source' }
    : { status: 'not_applicable', reason: 'Pengguna secara eksplisit mengecualikan cabang ini.', decidedBy: 'user_source' };
  return {
    id: idFor('req', `${sourceIds.join('|')}|${description}`),
    category: inheritedCategory || categoryFor(description),
    description,
    status,
    applicability,
    decision: { status: 'user_decided', sourceIds: [...new Set(sourceIds)] },
    sourceIds: [...new Set(sourceIds)],
    acceptanceCriteria: quantityCriteria,
  };
}

function extractAcceptanceCriteria(text) {
  const value = String(text || '').trim();
  const criteria = [];
  const numberMatches = value.match(/\b\d+(?:[.,]\d+)?\s*(?:x|kali|%|ms|detik|menit|jam|hari|minggu|bulan|butir|item|pengguna|user|permintaan|pembayaran|file|record|data)\b/giu) || [];
  for (const number of numberMatches) criteria.push({ type: 'quantity', value: number.trim(), sourceText: value });
  if (/\b(?:key|kunci|kode|token)\b.{0,32}\b(?:sama|identik)\b.{0,48}\b(?:1|satu)\s+(?:kali\s+)?(?:pembayaran|bayar|charge)\b/i.test(value)) {
    criteria.push({ type: 'deduplication', entity: 'key', identity: 'same_key', maximumChargeCount: 1, sourceText: value });
  }
  if (/\b(?:hanya|maksimal|paling banyak|tidak lebih dari)\s+(?:1|satu)\s+(?:kali\s+)?(?:pembayaran|bayar|charge)\b/i.test(value)) {
    criteria.push({ type: 'maximum', metric: 'payment_count', value: 1, sourceText: value });
  }
  return criteria;
}

function normalizeWords(value) {
  return String(value || '').toLocaleLowerCase('id-ID').normalize('NFKC').match(/[\p{L}\p{N}]+/gu) || [];
}

function phraseMatches(haystack, needle) {
  const words = normalizeWords(haystack);
  const target = normalizeWords(needle);
  if (!target.length || target.length > words.length) return false;
  for (let index = 0; index <= words.length - target.length; index++) {
    if (target.every((word, offset) => words[index + offset] === word)) return true;
  }
  return false;
}

function compareLexical(left, right) {
  const a = String(left);
  const b = String(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

function canonicalValue(value, field = '') {
  if (Array.isArray(value)) {
    if (['sourceIds', 'acceptanceCriteria', 'requirementIds', 'verificationIds'].includes(field)) {
      return value.map((item) => canonicalValue(item)).sort(compareLexical);
    }
    if (['requirements', 'conflicts', 'ledger', 'operations'].includes(field)) {
      return value.map((item) => canonicalValue(item)).sort((a, b) => {
        const left = `${a?.id || a?.revisionId || ''}\u0000${a?.sourceId || ''}\u0000${a?.sequence ?? ''}\u0000${a?.index ?? ''}`;
        const right = `${b?.id || b?.revisionId || ''}\u0000${b?.sourceId || ''}\u0000${b?.sequence ?? ''}\u0000${b?.index ?? ''}`;
        return compareLexical(left, right) || compareLexical(JSON.stringify(a), JSON.stringify(b));
      });
    }
    // Every unclassified array is semantic order: encode its index explicitly.
    return value.map((item, index) => item && typeof item === 'object'
      ? { ...canonicalValue(item), index }
      : { index, value: canonicalValue(item) });
  }
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const key of Object.keys(value).sort(compareLexical)) {
    if (['updatedAt', 'createdAt', 'lastSeenAt'].includes(key)) continue;
    const item = value[key];
    if (item === undefined) continue;
    out[key] = canonicalValue(item, key);
  }
  return out;
}

function canonicalCurrentSpec(spec) {
  const value = spec && typeof spec === 'object' ? spec : {};
  const payload = { ...value };
  delete payload.hash;
  // Derived view fields are never part of the canonical specification; ignore
  // them so a decorated spec and its stored canonical form hash identically.
  delete payload.entries;
  delete payload.active;
  delete payload.revisions;
  payload.version = Math.max(1, Number(value.version) || 1);
  payload.requirements = Array.isArray(value.requirements) ? value.requirements : [];
  payload.conflicts = Array.isArray(value.conflicts) ? value.conflicts : [];
  payload.ledger = Array.isArray(value.ledger) ? value.ledger : [];
  payload.revisionCount = Math.max(0, Number(value.revisionCount) || 0);
  return canonicalValue(payload);
}

function hashCurrentSpec(spec) {
  return createHash('sha256').update(JSON.stringify(canonicalCurrentSpec(spec)), 'utf8').digest('hex');
}

function operationFor(rawText) {
  const text = String(rawText || '').trim();
  const clean = (value) => String(value || '').trim().replace(/[.!?]+$/, '').trim();
  const replacement = text.match(/^(?:(?:ganti|ubah|replace)\s+(.+?)\s+(?:total\s+)?(?:dengan|menjadi|with|to|ke)\s+(.+)|(.+?)\s+(?:diganti|diubah)\s+(?:total\s+)?(?:dengan|menjadi|oleh|ke)\s+(.+))$/i);
  if (replacement) return { type: 'replace', target: clean(replacement[1] || replacement[3]), value: clean(replacement[2] || replacement[4]), decisionStatus: 'user_decided' };
  const negatedUse = text.match(/^jangan\s+(?:pakai|gunakan|memakai|menggunakan)\s+(.+?)(?:\s*,?\s*(?:pakai|gunakan|ganti\s+dengan)\s+(.+))?$/i);
  if (negatedUse && negatedUse[2]) return { type: 'replace', target: clean(negatedUse[1]), value: clean(negatedUse[2]), decisionStatus: 'user_decided' };
  const removal = text.match(/^(?:hapus|hilangkan|remove|drop|jangan\s+(?:pakai|gunakan))\s+(.+)$/i);
  if (removal) return { type: 'remove', target: removal[1].trim() };
  const clarificationReplacement = text.match(/^(?:perjelas|klarifikasi|clarify)\s+(.+?)\s+(?:menjadi|dengan|yaitu)\s+(.+)$/i);
  if (clarificationReplacement) return { type: 'clarify', target: clean(clarificationReplacement[1]), value: clean(clarificationReplacement[2]), decisionStatus: 'user_decided' };
  const clarification = text.match(/^(?:perjelas|klarifikasi|clarify)\s+(.+)$/i);
  if (clarification) return { type: 'clarify', value: clean(clarification[1]), decisionStatus: 'user_decided' };
  const addition = text.match(/^(?:tambah(?:kan)?|add|sertakan|include)\s+(.+)$/i);
  if (addition) return { type: 'add', value: clean(addition[1]), decisionStatus: 'user_decided' };
  const use = text.match(/^(?:pakai|gunakan|memakai|menggunakan)\s+(.+)$/i);
  if (use) return { type: 'add', value: clean(use[1]), decisionStatus: 'user_decided', technologyDecision: true };
  const become = text.match(/^(.+?)\s+menjadi\s+(.+)$/i);
  if (become) return { type: 'replace', target: clean(become[1]), value: clean(become[2]), decisionStatus: 'user_decided' };
  return { type: 'add', value: clean(text), decisionStatus: 'user_decided' };
}

function targetMatches(requirements, target) {
  const needle = String(target || '').toLowerCase().trim();
  if (!needle) return [];
  const ignored = new Set(['the', 'a', 'an', 'requirement', 'fitur', 'feature', 'database', 'storage', 'teknologi', 'yang', 'untuk', 'pada', 'dalam', 'dengan']);
  const targetWords = normalizeWords(needle).filter((word) => !ignored.has(word));
  if (!targetWords.length) return [];
  const exact = requirements.filter((item) => targetWords.every((word) => normalizeWords(item.description).includes(word)));
  if (exact.length) return exact;
  return [];
}

const CONFLICT_META_WORDS = new Set([
  'pertanyaan', 'terbuka', 'soal', 'perbaiki', 'perbaikan',
  'target', 'requirement', 'lama', 'fitur', 'baru', 'tambah', 'tambahkan', 'hapus',
  'hilangkan', 'ganti', 'ubah', 'mengubah', 'menjadi', 'dengan', 'dan', 'atau', 'yang',
  'untuk', 'pada', 'dalam', 'ini', 'itu', 'semua', 'serta', 'agar', 'supaya', 'jadikan',
  'tugas', 'rencana', 'tahap', 'kriteria', 'selesai', 'generik', 'ringkas', 'butir',
  'item', 'daftar', 'checklist', 'mapping', 'pemetaan', 'ulang', 'kembali', 'saja',
]);

// Pernyataan yang benar-benar menutup pertanyaan/konflik (keputusan eksplisit),
// bukan sekadar menyebut topik yang sama. Dwibahasa agar berlaku untuk masukan
// Indonesia maupun Inggris.
const CLOSING_DECISION = /\b(?:diputuskan|ditetapkan|dijawab|dikonfirmasi|excluded|included|wajib\s+included|tidak\s+berlaku|berlaku|tidak\s+jadi|batal|dibatalkan|adalah\s+requirement\s+aktif|bukan\s+undecided|sudah\s+ada|sudah\s+termasuk|sudah\s+diputuskan|decided|confirmed|answered|resolved|not\s+applicable|not\s+used|cancell?ed)\b/i;

/**
 * Konflik/pertanyaan terbuka yang sudah ditutup keputusan eksplisit TIDAK
 * boleh memblokir QA selamanya. Konflik ditandai `resolved` dengan rujukan
 * keputusan penutup; yang belum terjawab tetap `unresolved`.
 *  - Konflik target destruktif yang tidak ditemukan boleh ditutup oleh
 *    keputusan eksplisit pada revisi yang sama (mis. baris lain yang menyatakan
 *    applicability sudah diputuskan) atau revisi sesudahnya.
 *  - Konflik revisi ambigu hanya ditutup oleh keputusan eksplisit pada revisi
 *    SESUDAHNYA (revisi ambigu itu sendiri tidak boleh menutup dirinya).
 */
function closeDecidedConflicts(conflicts, ledger) {
  if (!Array.isArray(conflicts) || !conflicts.length) return;
  const order = new Map(ledger.map((entry, index) => [String(entry.id), index]));
  for (const conflict of conflicts) {
    if (conflict.status !== 'unresolved') continue;
    const hasEntry = order.has(String(conflict.revisionId));
    const startIndex = hasEntry ? order.get(String(conflict.revisionId)) : 0;
    const fromIndex = conflict.operation === 'clarify' ? startIndex + 1 : startIndex;
    const subject = normalizeWords(conflict.target)
      .filter((word) => word.length > 2 && !CONFLICT_META_WORDS.has(word));
    if (!subject.length) continue;
    let closing = null;
    for (let i = fromIndex; i < ledger.length && !closing; i += 1) {
      const entry = ledger[i];
      const statements = [];
      for (const decision of (entry.decisions || [])) {
        if (decision?.sourceText) statements.push(String(decision.sourceText));
      }
      for (const line of String(entry.rawText || '').split(/\r?\n|;/)) {
        const text = line.trim();
        if (text) statements.push(text);
      }
      for (const statement of statements) {
        if (!CLOSING_DECISION.test(statement)) continue;
        const words = new Set(normalizeWords(statement));
        if (!subject.some((word) => words.has(word))) continue;
        closing = { revisionId: String(entry.id), statement: statement.slice(0, 200) };
        break;
      }
    }
    if (!closing) continue;
    conflict.status = 'resolved';
    conflict.resolvedBy = closing.revisionId;
    conflict.resolution = `Keputusan eksplisit pada revisi ${closing.revisionId} menutup pertanyaan/konflik ini: "${closing.statement}".`;
    const prior = ledger.find((entry) => entry.id === conflict.revisionId);
    const priorOperation = prior?.operations?.find((item) => item.id === conflict.operationId);
    if (priorOperation && priorOperation.status === 'undecided') {
      priorOperation.status = 'superseded';
      priorOperation.resolvedBy = closing.revisionId;
    }
  }
}

/**
 * Revisi lama bisa tersimpan tanpa `kind` (sebelum klasifikasi masukan ada).
 * Klasifikasi ulang dari rawText: hanya NAIK ke instruksi perbaikan rencana bila
 * klasifier sepakat, sehingga instruksi rencana tidak menggelembungkan
 * denominator requirement dan tidak menuntut dipetakan ke tugas produksi.
 * `kind` tersimpan (termasuk `ambiguous`) tidak pernah ditimpa.
 */
function revisionKindFor(revision) {
  const stored = String(revision?.kind || '').trim();
  if (stored) return { kind: stored, decisions: Array.isArray(revision.decisions) ? revision.decisions : [] };
  const rawText = String(revision?.rawText || '').trim();
  if (rawText) {
    const cls = PlanRules.classifyRevisionInput(rawText);
    if (cls.kind === 'plan_instruction') {
      return { kind: 'plan_instruction', decisions: Array.isArray(cls.decisions) ? cls.decisions : [] };
    }
  }
  return { kind: 'scope_revision', decisions: Array.isArray(revision?.decisions) ? revision.decisions : [] };
}

function buildCurrentSpec(originalBrief, revisions = [], version = 1) {
  const original = String(originalBrief || '').trim();
  const requirements = splitRequirements(original).map((text, index) => makeRequirement(text, [`brief:${index + 1}`]));
  const ledger = [];
  const conflicts = [];
  for (const revision of (Array.isArray(revisions) ? revisions : [])) {
    const resolved = revisionKindFor(revision);
    const revisionKind = resolved.kind;
    const revisionDecisions = resolved.decisions;
    const sourceId = String(revision.id || `revision:${revision.sequence}`);
    if (revisionKind === 'plan_instruction' || revisionKind === 'ambiguous') {
      if (revisionKind === 'ambiguous') {
        conflicts.push({
          id: idFor('conflict', `${sourceId}|ambiguous|${String(revision.rawText || '').slice(0, 80)}`),
          revisionId: sourceId,
          operation: 'clarify',
          target: String(revision.rawText || '').slice(0, 180),
          reason: 'Revisi ambigu/campuran instruksi perbaikan rencana dengan perubahan scope; tahan untuk klarifikasi.',
          status: 'unresolved',
        });
      }
      ledger.push({
        id: sourceId,
        sequence: Number(revision.sequence) || 0,
        rawText: String(revision.rawText || ''),
        kind: revisionKind,
        decisions: revisionDecisions,
        operations: [],
      });
      continue;
    }
    const operations = Array.isArray(revision.operations) && revision.operations.length
      ? revision.operations : splitRequirements(revision.rawText).map(operationFor);
    const processed = [];
    for (const [operationIndex, operation] of operations.entries()) {
      const sourceId = String(revision.id || `revision:${revision.sequence}`);
      const matches = targetMatches(requirements.filter((item) => item.status === 'active'), operation.target);
      const result = { ...operation, id: idFor('op', `${sourceId}|${operationIndex}|${JSON.stringify(operation)}`), index: operationIndex, sourceId, status: 'active' };
      if (operation.type === 'replace' || operation.type === 'remove') {
        if (matches.length !== 1) {
          result.status = 'undecided';
          result.reason = matches.length ? 'Target cocok dengan lebih dari satu requirement.' : 'Target requirement lama tidak ditemukan.';
          conflicts.push({ id: idFor('conflict', `${sourceId}|${operationIndex}|${result.target || ''}`), revisionId: sourceId, operationId: result.id, operation: result.type, target: result.target, reason: result.reason, status: 'unresolved' });
        } else {
          result.role = matches[0].category;
          matches[0].status = operation.type === 'remove' ? 'removed' : 'superseded';
          matches[0].sourceIds = [...new Set([...matches[0].sourceIds, sourceId])];
          if (operation.type === 'replace') {
            result.technologyDecision = ['database', 'backend', 'frontend', 'technical'].includes(result.role);
            requirements.push(makeRequirement(operation.value, [sourceId], 'active', matches[0].category));
          }
          const conflictWords = normalizeWords(operation.target).filter((word) => word.length > 2);
          for (const conflict of conflicts.filter((item) => item.status === 'unresolved')) {
            const oldWords = normalizeWords(conflict.target).filter((word) => word.length > 2);
            if (oldWords.length && (oldWords.every((word) => conflictWords.includes(word)) || conflictWords.every((word) => oldWords.includes(word)))) {
              conflict.status = 'resolved';
              conflict.resolvedBy = sourceId;
              conflict.resolution = 'later user revision uniquely matched the destructive target';
              const prior = ledger.find((entry) => entry.id === conflict.revisionId);
              const priorOperation = prior?.operations.find((item) => item.id === conflict.operationId);
              if (priorOperation) { priorOperation.status = 'superseded'; priorOperation.resolvedBy = sourceId; }
              result.resolvesConflictIds = [...(result.resolvesConflictIds || []), conflict.id];
            }
          }
        }
      } else if (operation.type === 'clarify') {
        const clarified = targetMatches(requirements.filter((item) => item.status === 'active'), operation.target || operation.value);
        if (clarified.length === 1) {
          clarified[0].sourceIds = [...new Set([...clarified[0].sourceIds, sourceId])];
          if (operation.target && operation.value) {
            clarified[0].status = 'superseded';
            requirements.push(makeRequirement(operation.value, [sourceId], 'active', clarified[0].category));
          } else {
            clarified[0].acceptanceCriteria.push(...extractAcceptanceCriteria(operation.value));
          }
        } else {
          result.status = 'undecided';
          result.reason = 'Target klarifikasi tidak cukup spesifik.';
          conflicts.push({ id: idFor('conflict', `${sourceId}|${operationIndex}|${operation.target || operation.value}`), revisionId: sourceId, operationId: result.id, operation: 'clarify', target: operation.target || operation.value, reason: result.reason, status: 'unresolved' });
        }
      } else if (operation.value) {
        const priorRole = [...processed].reverse().find((item) => ['remove', 'replace'].includes(item.type) && item.role)?.role;
        if (['database', 'backend', 'frontend', 'technical'].includes(priorRole) && operation.type === 'add') {
          result.role = priorRole;
          result.technologyDecision = true;
        }
        requirements.push(makeRequirement(operation.value, [sourceId], 'active', result.role || null));
      }
      if (result.status === 'undecided' && operation.type !== 'clarify') {
        const conflict = conflicts[conflicts.length - 1];
        if (conflict && conflict.revisionId === sourceId) { conflict.id = idFor('conflict', `${sourceId}|${operationIndex}|${operation.target || ''}`); conflict.operationId = result.id; conflict.status = 'unresolved'; }
      }
      processed.push(result);
    }
    ledger.push({ ...revision, kind: revisionKind, decisions: revisionDecisions, operations: processed });
  }
  // Konflik/pertanyaan terbuka yang sudah ditutup keputusan eksplisit tidak
  // boleh memblokir QA selamanya; yang belum terjawab tetap unresolved.
  closeDecidedConflicts(conflicts, ledger);
  const spec = {
    version: Math.max(1, Number(version) || 1),
    requirements,
    conflicts,
    ledger: ledger.map((revision) => ({
      id: String(revision.id || `revision:${revision.sequence}`),
      sequence: Number(revision.sequence) || 0,
      rawText: String(revision.rawText || ''),
      kind: String(revision.kind || 'scope_revision'),
      decisions: Array.isArray(revision.decisions) ? revision.decisions : [],
      operations: revision.operations,
    })),
    revisionCount: ledger.length,
    architecture: deriveArchitecture(requirements, ledger),
    updatedAt: Date.now(),
  };
  spec.hash = hashCurrentSpec(spec);
  return spec;
}

function createRevision(sequence, rawText, at = Date.now(), classification = null) {
  const raw = String(rawText || '').trim();
  const cls = classification || PlanRules.classifyRevisionInput(raw);
  const kind = cls.kind === 'plan_instruction' ? 'plan_instruction'
    : cls.kind === 'ambiguous' ? 'ambiguous' : 'scope_revision';
  return {
    id: `rev-${sequence}-${idFor('src', raw).slice(-8)}`,
    sequence,
    createdAt: at,
    rawText: raw,
    kind,
    decisions: Array.isArray(cls.decisions) ? cls.decisions : [],
    operations: kind === 'scope_revision' ? splitRequirements(raw).map(operationFor) : [],
  };
}

module.exports = { buildCurrentSpec, createRevision, operationFor, splitRequirements, canonicalCurrentSpec, hashCurrentSpec };
