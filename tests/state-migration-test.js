'use strict';

const assert = require('node:assert/strict');
const { StateStore } = require('../lib/store');

function makeStore() { return new StateStore({ dataDir: 'unused-data', workspace: 'unused-workspace', root: process.cwd() }); }

const store = makeStore();
const defaults = store.defaultState();
const revisions = Array.from({ length: 15 }, (_, i) => ({ id: `rev-${i + 1}`, rawText: `revision-${i + 1}` }));
const plans = Array.from({ length: 14 }, (_, i) => ({ version: i + 1 }));
const legacy = {
  tasks: [
    { id: 'task-live', projectId: 'project-old', status: 'queued' },
    { id: 'task-done', projectId: 'project-old', status: 'done' },
  ],
  projects: [{
    id: 'project-old', status: 'executing', prompt: 'legacy brief', revisions, plans,
    planHistory: plans, requirementLedger: [{ id: 'keep-ledger' }], feedback: revisions.map((r) => r.rawText),
  }],
  messages: [
    { id: 'm-task', taskId: 'task-live', text: 'private task text' },
    { id: 'm-unrelated', text: 'must stay unscoped' },
  ],
  skills: [
    { id: 'legacy-skill', name: 'Legacy', content: 'legacy', agents: ['neo'], departments: [] },
    { id: 'unknown-scope-skill', name: 'Unknown scope', content: 'legacy', agents: ['neo'], scope: 'division', departments: ['alien-division'] },
  ],
};

const once = store.mergeDefaults(legacy, defaults);
const twice = store.mergeDefaults(once, defaults);
assert.equal(once.migrationVersion, 1);
assert.equal(twice.migrationVersion, 1);
assert.equal(once.projects[0].needsSpecReview, true);
assert.equal(once.projects[0].status, 'executing');
assert.equal(once.projects[0].revisions.length, 15);
assert.equal(once.projects[0].plans.length, 14);
assert.equal(once.projects[0].planHistory.length, 14);
assert.equal(once.projects[0].feedback.length, 15);
assert.equal(once.tasks.find((t) => t.id === 'task-live').status, 'pending_spec_review');
assert.equal(once.tasks.find((t) => t.id === 'task-done').status, 'done');
assert.equal(once.messages.find((m) => m.id === 'm-task').conversationId, 'task:task-live');
assert.equal(once.messages.find((m) => m.id === 'm-task').projectId, 'project-old');
assert.equal(once.messages.find((m) => m.id === 'm-unrelated').scope, 'legacy');
assert.equal(once.skills.find((s) => s.id === 'legacy-skill').scope, 'legacy');
assert.equal(once.skills.find((s) => s.id === 'legacy-skill').scopeReviewRequired, true);
assert.equal(once.skills.find((s) => s.id === 'unknown-scope-skill').scope, 'legacy');
assert.equal(once.skills.find((s) => s.id === 'unknown-scope-skill').scopeReviewRequired, true);
assert.deepEqual(
  twice.projects[0],
  once.projects[0],
  'migration ulang mempertahankan hasil project tanpa memotong ledger/history',
);
assert.deepEqual(twice.tasks, once.tasks, 'migration ulang tidak mengubah identitas/status task');
assert.deepEqual(twice.messages, once.messages, 'migration ulang stabil untuk scope pesan');

const invalidIdentity = store.mergeDefaults({
  projects: [
    { id: '', title: 'Missing project id', status: 'executing' },
    { id: 'duplicate-project', title: 'First duplicate', status: 'executing' },
    { id: 'duplicate-project', title: 'Second duplicate', status: 'executing' },
    { id: 'bad-confirmation', title: 'Bad confirmation', status: 'executing', currentSpecVersion: 3,
      currentSpec: require('../lib/project-spec').buildCurrentSpec('A catalogue.', [], 3),
      confirmedSpecVersion: 2, confirmedSpecHash: 'stale-hash' },
  ],
  tasks: [
    { id: '', projectId: 'bad-confirmation', status: 'queued' },
    { id: 'duplicate-task', projectId: 'bad-confirmation', status: 'queued' },
    { id: 'duplicate-task', projectId: 'bad-confirmation', status: 'queued' },
  ],
}, defaults);
assert.equal(new Set(invalidIdentity.projects.map((item) => item.id)).size, invalidIdentity.projects.length, 'project IDs migration dibuat nonempty dan unik');
assert.equal(new Set(invalidIdentity.tasks.map((item) => item.id)).size, invalidIdentity.tasks.length, 'task IDs migration dibuat nonempty dan unik');
const badConfirmation = invalidIdentity.projects.find((item) => item.title === 'Bad confirmation');
assert.equal(badConfirmation.needsSpecReview, true, 'confirmed version/hash mismatch requires review');
assert.equal(badConfirmation.confirmedSpecVersion, null, 'invalid confirmed version cleared');
assert.equal(badConfirmation.confirmedSpecHash, null, 'invalid confirmed hash cleared');

console.log('PASS state migration idempotent, preserve project history, scope messages, and gate legacy tasks');
console.log('Total: 1, Lulus: 1, Gagal: 0');
