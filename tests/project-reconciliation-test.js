'use strict';

const assert = require('node:assert/strict');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');

async function main() {
const iso = createIsolatedStore('ao-reconcile-spec-');
try {
  const legacy = {
    projects: [{ id: 'legacy-project', title: 'Legacy', prompt: 'Build a small catalogue.', status: 'executing', currentSpec: { version: 1, requirements: [], hash: 'invalid-legacy-hash' } }],
    tasks: [
      { id: 'task-active', projectId: 'legacy-project', status: 'in_progress', title: 'Active task', runId: 'old-run-id', runGeneration: 4, requirementIds: [] },
      { id: 'task-terminal', projectId: 'legacy-project', status: 'done', title: 'Terminal task', completedAt: 10 },
    ],
    messages: [],
  };
  iso.store.state = iso.store.mergeDefaults(legacy, iso.store.defaultState());
  const projectBefore = iso.store.get().projects[0];
  const activeBefore = iso.store.get().tasks.find((task) => task.id === 'task-active');
  const terminalBefore = iso.store.get().tasks.find((task) => task.id === 'task-terminal');
  assert.equal(projectBefore.needsSpecReview, true);
  assert.equal(projectBefore.currentSpec.hash, 'invalid-legacy-hash', 'hash invalid dipertahankan mentah');
  assert.equal(activeBefore.status, 'pending_spec_review');
  assert.equal(activeBefore.pending_spec_review, true);
  assert.equal(activeBefore.runId, 'old-run-id');
  assert.equal(terminalBefore.status, 'done');

  const engine = new AgentEngine({ store: iso.store, llm: {}, tools: {} });
  engine.broadcast = () => {};
  engine.drainQueuedTasks = () => {};
  engine.stopTask('task-active', 'should not rewrite pending review');
  engine.reviseTask('task-active', 'should not queue before reconciliation');
  assert.equal(engine.executeTask('task-active').ok, false);
  engine.refreshBlockedTasks();
  engine.drainQueuedTasks(true);
  await engine.processTask('task-active');
  assert.equal(iso.store.get().tasks.find((task) => task.id === 'task-active').status, 'pending_spec_review');
  assert.equal(iso.store.get().projects[0].needsSpecReview, true);

  const reconciled = engine.reconcileProjectSpec('legacy-project', {
    actor: 'test-user', decision: 'revise', revisionText: 'Add a repeatable review procedure.',
  });
  const activeAfter = iso.store.get().tasks.find((task) => task.id === 'task-active');
  const terminalAfter = iso.store.get().tasks.find((task) => task.id === 'task-terminal');
  assert.equal(reconciled.needsSpecReview, false);
  assert.equal(reconciled.migrationStatus, 'reconciled');
  assert.equal(reconciled.specReconciliation.actor, 'test-user');
  assert.ok(reconciled.specReconciliation.at > 0);
  assert.equal(reconciled.specReconciliation.decision, 'revise');
  assert.equal(reconciled.currentSpec.hash, reconciled.specReconciliation.specHash);
  assert.equal(activeAfter.status, 'queued');
  assert.equal(activeAfter.pending_spec_review, false);
  assert.equal(activeAfter.pendingSpecReviewReconciledAt, reconciled.specReconciliation.at);
  assert.equal(activeAfter.runId, 'old-run-id', 'rekonsiliasi tidak mengklaim run lama sebagai run baru');
  assert.equal(terminalAfter.status, 'done');
  assert.equal(terminalAfter.pending_spec_review, undefined);
  console.log('PASS invalid hash preserved, pending task gated, and only recorded reconciliation reopens runnable work');
  console.log('Total: 1, Lulus: 1, Gagal: 0');
} finally {
  cleanupIsolatedStore(iso.dir);
}
}
main().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
