'use strict';

const DEFAULT_PROMPT_MAX_CHARS = 24000;
const MIN_PROMPT_MAX_CHARS = 6000;
const MAX_PROMPT_MAX_CHARS = 60000;

function promptLimit(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_PROMPT_MAX_CHARS;
  return Math.max(MIN_PROMPT_MAX_CHARS, Math.min(MAX_PROMPT_MAX_CHARS, Math.floor(parsed)));
}

function currentSpecBlock(spec, requirementIds = null) {
  if (!spec || typeof spec !== 'object') return '';
  const allowed = Array.isArray(requirementIds) && requirementIds.length
    ? new Set(requirementIds.map(String))
    : null;
  const requirements = Array.isArray(spec.requirements) ? spec.requirements : [];
  const selected = requirements.filter((item) => item.status === 'active'
    && (!allowed || allowed.has(String(item.id))));
  const block = {
    version: Number(spec.version) || 1,
    hash: String(spec.hash || ''),
    requirements: selected.map((item) => ({
      id: String(item.id || ''),
      status: String(item.status || 'undecided'),
      applicability: item.applicability || { status: 'undecided' },
      text: String(item.description || item.text || ''),
      acceptanceCriteria: Array.isArray(item.acceptanceCriteria) ? item.acceptanceCriteria : [],
      sourceIds: Array.isArray(item.sourceIds) ? item.sourceIds : [],
    })),
    conflicts: (spec.conflicts || []).filter((item) => item.status === 'unresolved').map((item) => ({
      id: String(item.id || ''),
      status: String(item.status || 'unresolved'),
      reason: String(item.reason || ''),
      target: String(item.target || ''),
    })),
  };
  return `CURRENT_SPEC (satu-satunya sumber kebutuhan/keputusan proyek; jangan inferensikan scope di luar requirement aktif):\n${JSON.stringify(block)}`;
}

function totalPromptChars(messages) {
  return (Array.isArray(messages) ? messages : []).reduce((sum, message) =>
    sum + String(message?.role || '').length + String(message?.content || '').length + 8, 0);
}

/**
 * Ringkas konteks OPSIONAL secara terstruktur saat batas prompt terlampaui.
 * Hanya pesan yang ditandai `optional: true` (memori, ringkasan tim, riwayat
 * chat, data tool) yang boleh dipendekkan/dibuang. Pesan berisi CURRENT_SPEC,
 * tugas, dan requirement aktif TIDAK PERNAH dipotong.
 */
function compactOptionalMessages(messages, limit) {
  const list = Array.isArray(messages) ? messages.map((message) => ({ ...message })) : [];
  const protectedIdx = new Set();
  list.forEach((message, index) => {
    const content = String(message?.content || '');
    if (content.includes('CURRENT_SPEC')) protectedIdx.add(index);
  });
  const removable = list
    .map((message, index) => ({ index, size: String(message?.content || '').length }))
    .filter(({ index }) => list[index].optional === true && !protectedIdx.has(index))
    .sort((a, b) => b.size - a.size);
  for (const item of removable) {
    if (totalPromptChars(list) <= limit) break;
    const message = list[item.index];
    const content = String(message.content || '');
    const budgetLeft = Math.max(200, content.length - (totalPromptChars(list) - limit) - 64);
    message.content = `${content.slice(0, budgetLeft)}\n[...konteks opsional diringkas otomatis karena batas prompt...]`;
    message.compacted = true;
  }
  return list;
}

function enforcePromptBudget(messages, configuredLimit, label = 'LLM', options = {}) {
  const limit = promptLimit(configuredLimit);
  const total = totalPromptChars(messages);
  if (total <= limit) return messages;
  const compacted = compactOptionalMessages(messages, limit);
  const after = totalPromptChars(compacted);
  if (after <= limit) {
    if (typeof options.onCompacted === 'function') {
      options.onCompacted({ label, before: total, after, limit });
    }
    return compacted;
  }
  const error = new Error(`${label}: prompt ${after} karakter melampaui batas ${limit}. Requirement aktif tidak dipotong; ringkas konteks opsional atau naikkan batas promptMaxChars.`);
  error.code = 'PROMPT_BUDGET_EXCEEDED';
  error.promptChars = after;
  error.promptLimit = limit;
  throw error;
}

module.exports = {
  DEFAULT_PROMPT_MAX_CHARS,
  MIN_PROMPT_MAX_CHARS,
  MAX_PROMPT_MAX_CHARS,
  promptLimit,
  currentSpecBlock,
  totalPromptChars,
  compactOptionalMessages,
  enforcePromptBudget,
};
