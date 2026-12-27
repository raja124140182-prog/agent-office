'use strict';

/**
 * Kontrak scope skill setelah hardening:
 *  - hanya skill ber-scope 'project' dengan projectId proyek aktif DAN
 *    requirementIds yang beririsan dengan requirement aktif + requirement tugas
 *    yang boleh masuk rolePrompt;
 *  - skill legacy/invalid project tidak pernah masuk prompt dan ditandai
 *    scopeReviewRequired;
 *  - skill global/division (bukan project) tidak lagi disuntikkan ke rolePrompt
 *    karena konteks harus scoped ke requirement aktif.
 */

const assert = require('node:assert/strict');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');
const ProjectSpec = require('../lib/project-spec');

const iso = createIsolatedStore('ao-skill-scope-');
try {
  const specA = ProjectSpec.buildCurrentSpec('Bangun halaman katalog produk dengan pencarian.', [], 1);
  const specB = ProjectSpec.buildCurrentSpec('Tulis catatan riset umum.', [], 1);
  const reqA = specA.requirements.find((item) => item.status === 'active').id;
  const reqB = specB.requirements.find((item) => item.status === 'active').id;

  const saved = iso.store.get();
  saved.projects.push(
    { id: 'scope-project-a', title: 'A', originalBrief: 'Bangun halaman katalog produk dengan pencarian.', currentSpec: specA, currentSpecVersion: specA.version },
    { id: 'scope-project-b', title: 'B', originalBrief: 'Tulis catatan riset umum.', currentSpec: specB, currentSpecVersion: specB.version },
  );
  saved.skills.push(
    { id: 'legacy-empty', name: 'legacy empty', content: 'LEGACY_EMPTY_CANARY', departments: [], agents: [] },
    { id: 'legacy-agent', name: 'legacy agent', content: 'LEGACY_AGENT_CANARY', departments: [], agents: ['neo'] },
    { id: 'global-explicit', name: 'global', content: 'GLOBAL_CANARY', scope: 'global', departments: [], agents: ['neo'] },
    { id: 'division-limited', name: 'division', content: 'DIVISION_CANARY', departments: ['engineering'], agents: ['dev'] },
    { id: 'project-limited', name: 'project', content: 'PROJECT_CANARY', projectId: 'scope-project-a', departments: ['engineering'], agents: ['neo'], requirementIds: [reqA] },
    { id: 'project-other-req', name: 'project other', content: 'PROJECT_OTHER_REQ_CANARY', projectId: 'scope-project-a', departments: ['engineering'], agents: ['neo'], requirementIds: ['req-tidak-aktif'] },
    { id: 'invalid-project', name: 'invalid project', content: 'INVALID_PROJECT_CANARY', projectId: 'missing-project', departments: [], agents: ['neo'] },
  );
  iso.store.state = iso.store.mergeDefaults(saved, iso.store.defaultState());
  const engine = new AgentEngine({ store: iso.store, llm: {}, tools: { DEFINITIONS: [] } });

  const neo = iso.store.get().agents.find((agent) => agent.id === 'neo');
  const dev = iso.store.get().agents.find((agent) => agent.id === 'dev');
  const taskA = { id: 'task-a', projectId: 'scope-project-a', requirementIds: [reqA] };
  const taskANoReq = { id: 'task-a2', projectId: 'scope-project-a', requirementIds: [] };
  const taskB = { id: 'task-b', projectId: 'scope-project-b', requirementIds: [reqB] };
  const officePrompt = engine.rolePrompt(neo, null);
  const projectAPrompt = engine.rolePrompt(neo, taskA);
  const projectANoReqPrompt = engine.rolePrompt(neo, taskANoReq);
  const projectBPrompt = engine.rolePrompt(neo, taskB);
  const devPrompt = engine.rolePrompt(dev, taskA);

  // Skill project yang cocok requirement aktif + requirement tugas masuk prompt.
  assert.match(projectAPrompt, /PROJECT_CANARY/, 'skill project scoped aktif masuk prompt tugas terkait');
  // Tidak ada skill di luar scope project yang bocor ke prompt.
  assert.doesNotMatch(projectAPrompt, /GLOBAL_CANARY|DIVISION_CANARY|LEGACY_EMPTY_CANARY|LEGACY_AGENT_CANARY|INVALID_PROJECT_CANARY/);
  assert.doesNotMatch(officePrompt, /GLOBAL_CANARY|DIVISION_CANARY|LEGACY_EMPTY_CANARY|LEGACY_AGENT_CANARY|PROJECT_CANARY|INVALID_PROJECT_CANARY/);
  // Proyek B tidak menerima skill proyek A.
  assert.doesNotMatch(projectBPrompt, /PROJECT_CANARY|PROJECT_OTHER_REQ_CANARY/);
  // Tugas tanpa requirementId aktif tidak menerima skill project.
  assert.doesNotMatch(projectANoReqPrompt, /PROJECT_CANARY/);
  // requirementIds yang tidak aktif tidak menarik skill.
  assert.doesNotMatch(projectAPrompt, /PROJECT_OTHER_REQ_CANARY/);
  // Divisi lain tidak menerima skill yang tidak terkait requirement tugas.
  assert.doesNotMatch(devPrompt, /GLOBAL_CANARY|PROJECT_CANARY|DIVISION_CANARY/);

  // Skill invalid/legacy tetap ditandai untuk review dan tidak aktif.
  const skills = iso.store.get().skills;
  assert.equal(skills.find((skill) => skill.id === 'legacy-agent').scope, 'legacy');
  assert.equal(skills.find((skill) => skill.id === 'legacy-agent').scopeReviewRequired, true);
  assert.equal(skills.find((skill) => skill.id === 'invalid-project').scope, 'legacy');
  assert.equal(skills.find((skill) => skill.id === 'invalid-project').scopeReviewRequired, true);
  assert.equal(skills.find((skill) => skill.id === 'project-limited').scope, 'project');
  assert.equal(skills.find((skill) => skill.id === 'project-limited').scopeReviewRequired, false);

  console.log('PASS skill scope hanya project-scoped + requirementId aktif yang masuk prompt; legacy/invalid ditandai review');
  console.log('Total: 1, Lulus: 1, Gagal: 0');
} finally {
  cleanupIsolatedStore(iso.dir);
}
