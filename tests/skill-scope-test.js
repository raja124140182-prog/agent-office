'use strict';

const assert = require('node:assert/strict');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');

const iso = createIsolatedStore('ao-skill-scope-');
try {
  const saved = iso.store.get();
  saved.projects.push({ id: 'scope-project-a', title: 'A' }, { id: 'scope-project-b', title: 'B' });
  saved.skills.push(
    { id: 'legacy-empty', name: 'legacy empty', content: 'LEGACY_EMPTY_CANARY', departments: [], agents: [] },
    { id: 'legacy-agent', name: 'legacy agent', content: 'LEGACY_AGENT_CANARY', departments: [], agents: ['neo'] },
    { id: 'global-explicit', name: 'global', content: 'GLOBAL_CANARY', scope: 'global', departments: [], agents: ['neo'] },
    { id: 'division-limited', name: 'division', content: 'DIVISION_CANARY', departments: ['engineering'], agents: ['dev'] },
    { id: 'project-limited', name: 'project', content: 'PROJECT_CANARY', projectId: 'scope-project-a', departments: ['engineering'], agents: ['neo'] },
    { id: 'invalid-project', name: 'invalid project', content: 'INVALID_PROJECT_CANARY', projectId: 'missing-project', departments: [], agents: ['neo'] },
  );
  iso.store.state = iso.store.mergeDefaults(saved, iso.store.defaultState());
  const engine = new AgentEngine({ store: iso.store, llm: {}, tools: { DEFINITIONS: [] } });

  const neo = iso.store.get().agents.find((agent) => agent.id === 'neo');
  const dev = iso.store.get().agents.find((agent) => agent.id === 'dev');
  const taskA = { id: 'task-a', projectId: 'scope-project-a' };
  const taskB = { id: 'task-b', projectId: 'scope-project-b' };
  const officePrompt = engine.rolePrompt(neo, null);
  const projectAPrompt = engine.rolePrompt(neo, taskA);
  const projectBPrompt = engine.rolePrompt(neo, taskB);
  const devPrompt = engine.rolePrompt(dev, taskA);

  assert.match(officePrompt, /GLOBAL_CANARY/);
  assert.doesNotMatch(officePrompt, /LEGACY_EMPTY_CANARY|LEGACY_AGENT_CANARY|PROJECT_CANARY|INVALID_PROJECT_CANARY/);
  assert.match(projectAPrompt, /PROJECT_CANARY/);
  assert.doesNotMatch(projectBPrompt, /PROJECT_CANARY/);
  assert.match(devPrompt, /DIVISION_CANARY/);
  assert.doesNotMatch(devPrompt, /GLOBAL_CANARY|PROJECT_CANARY/);
  assert.equal(iso.store.get().skills.find((skill) => skill.id === 'legacy-agent').scope, 'legacy');
  assert.equal(iso.store.get().skills.find((skill) => skill.id === 'invalid-project').scope, 'legacy');

  console.log('PASS skill global/project/division scopes enforce explicit scope and agent/department limits');
  console.log('Total: 1, Lulus: 1, Gagal: 0');
} finally {
  cleanupIsolatedStore(iso.dir);
}
