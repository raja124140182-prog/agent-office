'use strict';

const assert = require('node:assert/strict');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');

async function main() {
const iso = createIsolatedStore('ao-message-scope-');
try {
  iso.store.update((state) => {
    state.projects.push({ id: 'project-a', title: 'A' }, { id: 'project-b', title: 'B' });
    state.tasks.push({ id: 'task-a', projectId: 'project-a' }, { id: 'task-b', projectId: 'project-b' });
    state.meeting = { id: 'meeting-a', status: 'active' };
  });
  const engine = new AgentEngine({ store: iso.store, llm: {}, tools: {} });
  engine.broadcast = () => {};

  const task = engine.addMessage('nova', 'agent', 'task canary', 'task_result', null, 'task-a', { projectId: 'project-b' });
  assert.equal(task.conversationId, 'task:task-a');
  assert.equal(task.projectId, 'project-a', 'project scope berasal dari relasi task tersimpan');
  assert.equal(task.scope, 'task');

  const project = engine.addMessage('nova', 'agent', 'project canary', 'project_plan', null, null, { projectId: 'project-a' });
  assert.equal(project.conversationId, 'project:project-a');
  assert.equal(project.scope, 'project');

  const office = engine.addMessage('nova', 'user', 'office canary', 'chat', null, null, { scope: 'office' });
  assert.equal(office.conversationId, 'office');
  assert.equal(office.scope, 'office');

  const meeting = engine.addMessage('nova', 'agent', 'meeting canary', 'meeting', null, null, { scope: 'meeting', meetingId: 'meeting-a' });
  assert.equal(meeting.conversationId, 'meeting:meeting-a');
  assert.equal(meeting.scope, 'meeting');

  const unknown = engine.addMessage('nova', 'agent', 'legacy canary', 'chat');
  assert.equal(unknown.conversationId, null);
  assert.equal(unknown.scope, 'legacy');
  const stateAfterPrune = iso.store.get();
  const normalized = iso.store.mergeDefaults(stateAfterPrune, iso.store.defaultState());
  const meetingAfterRestart = normalized.messages.find((m) => m.id === meeting.id);
  assert.equal(meetingAfterRestart.conversationId, 'meeting:meeting-a');
  assert.equal(normalized.messages.find((m) => m.id === office.id).scope, 'office');
  assert.equal(normalized.messages.find((m) => m.id === unknown.id).scope, 'legacy');

  const planMessage = engine.addMessage('nova', 'agent', 'PRESERVE_PLAN_CANARY', 'project_plan', null, null, { projectId: 'project-a' });
  for (let index = 0; index < 205; index += 1) engine.addMessage('nova', 'agent', `ordinary-${index}`, 'chat', null, null, { scope: 'office' });
  assert.ok(iso.store.get().messages.some((item) => item.id === planMessage.id), 'pruning chat biasa tidak membuang pesan rencana proyek');

  const prompts = [];
  const llm = {
    async chat(messages) { prompts.push(messages.map((message) => ({ ...message }))); return '{"reply":"ok"}'; },
    parseJson(value) { return JSON.parse(value); },
  };
  const chatEngine = new AgentEngine({ store: iso.store, llm, tools: { DEFINITIONS: [] } });
  chatEngine.broadcast = () => {};
  chatEngine.prefetchFacts = async () => {};
  await chatEngine.chatWithAgent('nova', 'CANARY_CHAT_A', { scope: 'project', projectId: 'project-a', conversationId: 'project:project-a' });
  chatEngine.addMessage('nova', 'agent', 'CANARY_LEGACY_ONLY', 'chat');
  await chatEngine.chatWithAgent('nova', 'CANARY_CHAT_B', { scope: 'project', projectId: 'project-b', conversationId: 'project:project-b' });
  await chatEngine.chatWithAgent('nova', 'continue A', { scope: 'project', projectId: 'project-a', conversationId: 'project:project-a' });
  const promptB = JSON.stringify(prompts[1]);
  const promptAContinuation = JSON.stringify(prompts[2]);
  assert.doesNotMatch(promptB, /CANARY_CHAT_A|CANARY_LEGACY_ONLY/);
  assert.match(promptAContinuation, /CANARY_CHAT_A/);
  assert.doesNotMatch(promptAContinuation, /CANARY_CHAT_B|CANARY_LEGACY_ONLY/);
  assert.match(String(prompts[1][0].content), /ringkasan kantor harus diminta eksplisit/);
  console.log('PASS message scopes, restart normalization, and A/B/legacy chat canaries stay isolated');
  console.log('Total: 1, Lulus: 1, Gagal: 0');
} finally {
  cleanupIsolatedStore(iso.dir);
}
}
main().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
