'use strict';

const assert = require('node:assert/strict');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');
const ProjectSpec = require('../lib/project-spec');
const { STOPWORDS, normalizeTokens, isSafeGlobalMemory } = require('../lib/memory-scope');

const EXPECTED_STOPWORDS = [
  'agar', 'atau', 'bahwa', 'dan', 'dari', 'di', 'dengan', 'ini', 'itu', 'ke', 'ketika',
  'karena', 'lebih', 'maka', 'pada', 'sebagai', 'sebelum', 'setelah', 'sudah', 'untuk',
  'yang', 'the', 'a', 'an', 'and', 'as', 'before', 'for', 'in', 'of', 'or', 'to', 'with',
];
assert.deepEqual(STOPWORDS, EXPECTED_STOPWORDS, 'stopword berubah hanya dengan pembaruan fixture regresi eksplisit');
assert.deepEqual(normalizeTokens('Verifikasi, HASIL!'), ['verifikasi', 'hasil']);
assert.equal(isSafeGlobalMemory('Selalu verifikasi hasil pekerjaan dan catat bukti sebelum selesai.', 'Brief: halaman katalog produk'), true);
assert.equal(isSafeGlobalMemory('Selalu verifikasi hasil pekerjaan dan catat bukti sebelum selesai.', 'Hasil pekerjaan perlu bukti verifikasi sebelum selesai'), false);
assert.equal(isSafeGlobalMemory('PELAJARAN dari "Project X": selalu cek file config.json'), false);
assert.equal(isSafeGlobalMemory('Gunakan SQLite untuk fitur login pelanggan dan simpan token.', ''), false);

const iso = createIsolatedStore('ao-memory-scope-');
try {
  const specA = ProjectSpec.buildCurrentSpec('Menyusun halaman katalog produk', [], 1);
  const specB = ProjectSpec.buildCurrentSpec('Menulis catatan umum', [], 1);
  const reqA = specA.requirements.find((item) => item.status === 'active').id;
  const reqB = specB.requirements.find((item) => item.status === 'active').id;
  iso.store.update((state) => {
    state.projects.push(
      { id: 'memory-project', title: 'Catalog', originalBrief: 'Menyusun halaman katalog produk', currentSpec: specA, currentSpecVersion: specA.version },
      { id: 'memory-project-b', title: 'Separate', originalBrief: 'Menulis catatan umum', currentSpec: specB, currentSpecVersion: specB.version },
    );
    state.tasks.push({ id: 'memory-task', projectId: 'memory-project', title: 'Rancang katalog', description: 'Rancang halaman katalog produk.' });
    state.tasks.push({ id: 'memory-task-b', projectId: 'memory-project-b', title: 'Task B', description: 'Task B fixture.' });
    const neo = state.agents.find((agent) => agent.id === 'neo');
    neo.memory = [
      { id: 'safe-proposal', text: 'Selalu verifikasi hasil pekerjaan dan catat bukti sebelum selesai.', scope: 'project', projectId: 'memory-project', sourceTaskId: 'memory-task', requirementIds: [reqA] },
      { id: 'project-fact', text: 'Gunakan SQLite untuk fitur login pelanggan dan simpan token.', scope: 'project', projectId: 'memory-project', sourceTaskId: 'memory-task', requirementIds: [reqA] },
      { id: 'no-requirement-provenance', text: 'MEMORI_TANPA_REQUIREMENT_CANARY', scope: 'project', projectId: 'memory-project', sourceTaskId: 'memory-task' },
      { id: 'fake-global', text: 'Gunakan SQLite untuk fitur login pelanggan dan simpan token.', scope: 'global', promotedAt: 1, promotedBy: 'old-data' },
      { id: 'project-b-memory', text: 'PROJECT_B_MEMORY_CANARY', scope: 'project', projectId: 'memory-project-b', sourceTaskId: 'memory-task-b', requirementIds: [reqB] },
      { id: 'legacy', text: 'legacy canary' },
    ];
  });
  const engine = new AgentEngine({ store: iso.store, llm: {}, tools: {} });
  assert.throws(() => engine.promoteMemoryToGlobal('neo', 'project-fact', 'user-1'), /Validator konservatif menolak/);
  const promoted = engine.promoteMemoryToGlobal('neo', 'safe-proposal', 'user-1');
  assert.equal(promoted.scope, 'global');
  assert.equal(promoted.promotedBy, 'user-1');
  assert.ok(promoted.promotedAt > 0);

  const normalized = iso.store.mergeDefaults(iso.store.get(), iso.store.defaultState());
  const memory = normalized.agents.find((agent) => agent.id === 'neo').memory;
  assert.equal(memory.find((item) => item.id === 'safe-proposal').scope, 'global');
  assert.equal(memory.find((item) => item.id === 'fake-global').scope, 'legacy');
  assert.equal(memory.find((item) => item.id === 'legacy').scope, 'legacy');
  assert.equal(memory.find((item) => item.id === 'project-fact').scope, 'project');
  iso.store.state = normalized;
  const taskAgent = normalized.agents.find((agent) => agent.id === 'neo');
  const promptA = engine.memoryPromptForTask(taskAgent, { id: 'task-a', projectId: 'memory-project' });
  const promptB = engine.memoryPromptForTask(taskAgent, { id: 'task-b', projectId: 'memory-project-b' });
  assert.match(promptA, /safe-proposal|Selalu verifikasi/);
  assert.match(promptA, /project-fact|SQLite/);
  assert.doesNotMatch(promptA, /PROJECT_B_MEMORY_CANARY|legacy canary/);
  assert.doesNotMatch(promptA, /MEMORI_TANPA_REQUIREMENT_CANARY/, 'memori project tanpa requirementId aktif tidak masuk prompt');
  assert.match(promptB, /PROJECT_B_MEMORY_CANARY/);
  assert.doesNotMatch(promptB, /Rancang katalog|legacy canary/);

  console.log('PASS memory validator, explicit global promotion, project provenance, and legacy downgrade');
  console.log('Total: 1, Lulus: 1, Gagal: 0');
} finally {
  cleanupIsolatedStore(iso.dir);
}
