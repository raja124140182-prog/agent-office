'use strict';

const { createHash } = require('node:crypto');

function idFor(prefix, value) {
  return `${prefix}-${createHash('sha256').update(String(value)).digest('hex').slice(0, 12)}`;
}

function splitRequirements(text) {
  const rows = String(text || '').split(/\r?\n|;|(?<=[.!?])\s+/)
    .map((line) => line.replace(/^\s*[-*•\d.)]+\s*/, '').trim())
    .filter(Boolean);
  return rows.length ? rows : (String(text || '').trim() ? [String(text).trim()] : []);
}

function categoryFor(text) {
  const value = String(text || '').toLowerCase();
  if (/\b(goal|tujuan|objective|pengguna|user)\b/.test(value)) return 'goal';
  if (/\b(deliverable|hasil akhir|output|produk|dokumen)\b/.test(value)) return 'deliverable';
  if (/\b(acceptance|kriteria|selesai|done|lulus|validasi)\b/.test(value)) return 'acceptance';
  if (/\b(batasan|constraint|deadline|tenggat|budget|anggaran|risiko)\b/.test(value)) return 'constraint';
  if (/\b(data|database|api|backend|hosting|platform|engine|akun|login|keamanan|asset|aset)\b/.test(value)) return 'technical';
  return 'requirement';
}

function makeRequirement(text, sourceIds, status = 'active') {
  const description = String(text || '').trim();
  return {
    id: idFor('req', `${sourceIds.join('|')}|${description}`),
    category: categoryFor(description),
    description,
    status,
    applicability: { status: 'applicable', reason: 'Kebutuhan dinyatakan eksplisit dalam sumbernya.' },
    sourceIds: [...new Set(sourceIds)],
    acceptanceCriteria: [description],
  };
}

function operationFor(rawText) {
  const text = String(rawText || '').trim();
  const replacement = text.match(/^(?:ganti|ubah|replace)\s+(.+?)\s+(?:dengan|menjadi|with|to|ke)\s+(.+)$/i);
  if (replacement) return { type: 'replace', target: replacement[1].trim().replace(/[.!?]+$/, ''), value: replacement[2].trim().replace(/[.!?]+$/, '') };
  const removal = text.match(/^(?:hapus|hilangkan|remove|drop)\s+(.+)$/i);
  if (removal) return { type: 'remove', target: removal[1].trim() };
  const clarification = text.match(/^(?:perjelas|klarifikasi|clarify)\s+(.+)$/i);
  if (clarification) return { type: 'clarify', value: clarification[1].trim() };
  const addition = text.match(/^(?:tambah(?:kan)?|add|sertakan|include)\s+(.+)$/i);
  if (addition) return { type: 'add', value: addition[1].trim() };
  return { type: 'add', value: text, defaulted: true };
}

function targetMatches(requirements, target) {
  const needle = String(target || '').toLowerCase().trim();
  if (!needle) return [];
  const exact = requirements.filter((item) => item.description.toLowerCase().includes(needle));
  if (exact.length) return exact;
  const words = (needle.match(/[\p{L}\p{N}]{4,}/gu) || []).filter((word) => !['database', 'requirement', 'feature'].includes(word));
  const matches = requirements.filter((item) => words.some((word) => item.description.toLowerCase().includes(word)));
  return matches.length === 1 ? matches : [];
}

function buildCurrentSpec(originalBrief, revisions = [], version = 1) {
  const original = String(originalBrief || '').trim();
  const requirements = splitRequirements(original).map((text, index) => makeRequirement(text, [`brief:${index + 1}`]));
  const ledger = [];
  const conflicts = [];
  for (const revision of (Array.isArray(revisions) ? revisions : [])) {
    const operations = Array.isArray(revision.operations) && revision.operations.length
      ? revision.operations : splitRequirements(revision.rawText).map(operationFor);
    const processed = [];
    for (const operation of operations) {
      const sourceId = String(revision.id || `revision:${revision.sequence}`);
      const matches = targetMatches(requirements.filter((item) => item.status === 'active'), operation.target);
      const result = { ...operation, sourceId, status: 'active' };
      if (operation.type === 'replace' || operation.type === 'remove') {
        if (matches.length !== 1) {
          result.status = 'undecided';
          result.reason = matches.length ? 'Target cocok dengan lebih dari satu requirement.' : 'Target requirement lama tidak ditemukan.';
          conflicts.push({ revisionId: sourceId, operation: result.type, target: result.target, reason: result.reason });
        } else {
          matches[0].status = operation.type === 'remove' ? 'removed' : 'superseded';
          matches[0].sourceIds = [...new Set([...matches[0].sourceIds, sourceId])];
          if (operation.type === 'replace') requirements.push(makeRequirement(operation.value, [sourceId]));
        }
      } else if (operation.type === 'clarify') {
        const clarified = targetMatches(requirements.filter((item) => item.status === 'active'), operation.value);
        if (clarified.length === 1) {
          clarified[0].sourceIds = [...new Set([...clarified[0].sourceIds, sourceId])];
          clarified[0].acceptanceCriteria.push(operation.value);
        } else {
          requirements.push(makeRequirement(operation.value, [sourceId]));
        }
      } else if (operation.value) {
        requirements.push(makeRequirement(operation.value, [sourceId]));
      }
      processed.push(result);
    }
    ledger.push({ ...revision, operations: processed });
  }
  const spec = {
    version: Math.max(1, Number(version) || 1),
    requirements,
    conflicts,
    revisionCount: ledger.length,
    updatedAt: Date.now(),
  };
  spec.hash = createHash('sha256').update(JSON.stringify({ ...spec, updatedAt: undefined })).digest('hex');
  return spec;
}

function createRevision(sequence, rawText, at = Date.now()) {
  const raw = String(rawText || '').trim();
  return {
    id: `rev-${sequence}-${idFor('src', raw).slice(-8)}`,
    sequence,
    createdAt: at,
    rawText: raw,
    operations: splitRequirements(raw).map(operationFor),
  };
}

module.exports = { buildCurrentSpec, createRevision, operationFor, splitRequirements };
