'use strict';

const assert = require('node:assert/strict');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');

async function main() {
const iso = createIsolatedStore('ao-reconcile-spec-');
try {
  const legacy = {
    projects: [{ id: 'legacy-project', title: 'Legacy', prompt: 'Build a small catalogue.', status: 'executing', feedback: ['first legacy revision'], currentSpec: { version: 1, requirements: [], hash: 'invalid-legacy-hash' } }],
    tasks: [
      { id: 'task-active', projectId: 'legacy-project', status: 'in_progress', title: 'Active task', runId: 'old-run-id', runGeneration: 4, requirementIds: [] },
      { id: 'task-blocked', projectId: 'legacy-project', status: 'blocked', title: 'Blocked task', blockedBy: ['task-active'] },
      { id: 'task-quota', projectId: 'legacy-project', status: 'waiting_quota', title: 'Quota task', quotaRetryAt: 9999999999999 },
      { id: 'task-terminal', projectId: 'legacy-project', status: 'done', title: 'Terminal task', completedAt: 10 },
    ],
    messages: [],
  };
  iso.store.state = iso.store.mergeDefaults(legacy, iso.store.defaultState());
  const projectBefore = iso.store.get().projects[0];
  const activeBefore = iso.store.get().tasks.find((task) => task.id === 'task-active');
  const terminalBefore = iso.store.get().tasks.find((task) => task.id === 'task-terminal');
  const blockedBefore = iso.store.get().tasks.find((task) => task.id === 'task-blocked');
  const quotaBefore = iso.store.get().tasks.find((task) => task.id === 'task-quota');
  assert.equal(projectBefore.needsSpecReview, true);
  assert.equal(projectBefore.currentSpec.hash, 'invalid-legacy-hash', 'hash invalid dipertahankan mentah');
  assert.equal(activeBefore.status, 'pending_spec_review');
  assert.equal(activeBefore.pending_spec_review, true);
  assert.equal(activeBefore.runId, 'old-run-id');
  assert.equal(terminalBefore.status, 'done');
  assert.equal(blockedBefore.pendingSpecReviewResumeStatus, 'blocked');
  assert.equal(quotaBefore.pendingSpecReviewResumeStatus, 'waiting_quota');

  const engine = new AgentEngine({ store: iso.store, llm: {}, tools: {} });
  engine.broadcast = () => {};
  engine.drainQueuedTasks = () => {};
  iso.store.get().settings.autoRun = true;
  iso.store.get().tasks.push({ id: 'task-dep-unblocked', projectId: null, department: 'engineering', status: 'blocked', dependsOnTaskIds: ['task-terminal'], assignedTo: 'rin' });
  const autoRunCalls = [];
  engine.processTask = async (id) => { autoRunCalls.push(id); };
  assert.doesNotThrow(() => engine.refreshBlockedTasks(), 'queued + autoRun tidak boleh mengakses variabel state di luar scope');
  assert.equal(iso.store.get().tasks.find((task) => task.id === 'task-dep-unblocked').status, 'queued', 'blocked→queued berjalan tanpa crash');
  assert.ok(autoRunCalls.includes('task-dep-unblocked'), 'autoRun menerima task yang baru terbuka');
  iso.store.get().settings.autoRun = false;
  engine.stopTask('task-active', 'should not rewrite pending review');
  engine.reviseTask('task-active', 'should not queue before reconciliation');
  assert.equal(engine.executeTask('task-active').ok, false);
  engine.refreshBlockedTasks();
  engine.drainQueuedTasks(true);
  await engine.processTask('task-active');
  assert.equal(iso.store.get().tasks.find((task) => task.id === 'task-active').status, 'pending_spec_review');
  assert.equal(iso.store.get().projects[0].needsSpecReview, true);

  assert.throws(() => engine.reconcileProjectSpec('legacy-project', {
    actor: 'forged-body-actor', decision: 'revise', revisionText: 'Add a repeatable review procedure.',
  }), /actor terverifikasi/i, 'actor dari body bukan provenance terpercaya');
  const reconciled = engine.reconcileProjectSpec('legacy-project', {
    actor: 'test-user', decision: 'revise', revisionText: 'Add a repeatable review procedure.',
  }, { actor: 'authenticated-test-operator', verified: true });
  const activeAfter = iso.store.get().tasks.find((task) => task.id === 'task-active');
  const terminalAfter = iso.store.get().tasks.find((task) => task.id === 'task-terminal');
  assert.equal(reconciled.needsSpecReview, true, 'migrasi/reconcile belum mengonfirmasi rencana');
  assert.equal(reconciled.confirmedSpecVersion, null, 'rekonsiliasi tidak mengisi confirmedSpecVersion');
  assert.equal(reconciled.confirmedSpecHash, null, 'rekonsiliasi tidak mengisi confirmedSpecHash');
  assert.equal(reconciled.migrationStatus, 'awaiting_plan_confirmation');
  assert.equal(reconciled.specReconciliation.actor, 'authenticated-test-operator');
  assert.equal(reconciled.specReconciliation.actorVerified, true);
  assert.ok(reconciled.specReconciliation.at > 0);
  assert.equal(reconciled.specReconciliation.decision, 'revise');
  assert.equal(reconciled.currentSpec.hash, reconciled.specReconciliation.specHash);
  assert.equal(reconciled.revisions[0].rawText, 'first legacy revision', 'feedback legacy pertama masuk ledger');
  assert.equal(activeAfter.status, 'pending_spec_review', 'rekonsiliasi tidak melepaskan task');
  assert.equal(activeAfter.pending_spec_review, true);
  assert.equal(activeAfter.pendingSpecReviewReconciledAt, undefined);
  assert.equal(activeAfter.runId, 'old-run-id', 'rekonsiliasi tidak mengklaim run lama sebagai run baru');
  assert.equal(iso.store.get().tasks.find((task) => task.id === 'task-blocked').pendingSpecReviewResumeStatus, 'blocked');
  assert.equal(iso.store.get().tasks.find((task) => task.id === 'task-quota').pendingSpecReviewResumeStatus, 'waiting_quota');
  assert.equal(terminalAfter.status, 'done');
  assert.equal(terminalAfter.pending_spec_review, undefined);

  // A reviewed legacy spec still needs a current, QA-passing plan and explicit
  // user confirmation before any production task can leave the review gate.
  const confirmProject = {
    id: 'confirm-review-project', title: 'Review fixture', prompt: 'Build a small catalogue.',
    originalBrief: 'Build a small catalogue.', revisions: [], currentSpecVersion: 1,
    currentSpec: require('../lib/project-spec').buildCurrentSpec('Build a small catalogue.', [], 1),
    status: 'waiting_confirm', needsSpecReview: true, migrationStatus: 'awaiting_plan_confirmation',
    tasks: [], feedback: [], taskIds: [],
  };
  iso.store.get().projects.push(confirmProject);
  const spec = engine.buildFinalSpecification(confirmProject);
  iso.store.get().tasks.push({
    id: 'review-resume-quota', projectId: confirmProject.id, department: 'engineering',
    status: 'pending_spec_review', pending_spec_review: true, pendingSpecReviewResumeStatus: 'waiting_quota',
    requirementIds: spec.active.map((item) => item.id), specVersion: spec.version,
  });
  const rawPlan = {
    summary: 'Build a small catalogue with a verifiable project deliverable.',
    divisions: [
      { dept: 'engineering', goal: 'Build the catalogue', tasks: [{ id: 'P1', title: 'Build a small catalogue', description: 'Build a small catalogue.', doneCriteria: 'A catalogue output and a passing check are recorded.', requirementIds: spec.active.map((item) => item.id) }] },
      { dept: 'qa', goal: 'Read-only review', tasks: [{ id: 'P2', title: 'Review catalogue evidence', description: 'Review the catalogue output and test evidence.', doneCriteria: 'Evidence review is recorded.', verificationIds: spec.active.map((item) => item.id) }] },
    ],
    checklist: { type: 'generic', items: [] }, assumptions: [], questions: [],
  };
  const plan = engine.normalizeProjectPlan(rawPlan, confirmProject);
  for (const division of plan.divisions) for (const task of division.tasks) {
    if (division.dept !== 'qa') task.requirementIds = spec.active.map((item) => item.id);
  }
  plan.specVersion = spec.version;
  plan.specHash = spec.hash;
  plan.sharedSpec = engine.buildSharedSpec(confirmProject, plan, rawPlan);
  confirmProject.plan = plan;
  confirmProject.planQa = engine.qaReviewPlan(confirmProject, plan);
  assert.ok(confirmProject.planQa.shortfalls.every((item) => item.type === 'assumption'), 'fixture has no non-assumption QA shortfall');
  const staleHash = plan.specHash;
  plan.specHash = 'old-hash';
  await assert.rejects(() => engine.confirmProject(confirmProject.id, { confirm: true, acceptAssumptions: true }), /stale terhadap currentSpec/i);
  assert.equal(confirmProject.needsSpecReview, true, 'stale confirm leaves review active');
  assert.deepEqual(iso.store.get().tasks.filter((task) => task.projectId === confirmProject.id).map((task) => task.id), ['review-resume-quota'], 'stale confirm creates no task and leaves prior gate untouched');
  plan.specHash = staleHash;
  const confirmed = await engine.confirmProject(confirmProject.id, { confirm: true, acceptAssumptions: true });
  assert.equal(confirmed.needsSpecReview, false, 'only QA-passing current confirm clears review');
  assert.equal(confirmed.confirmedSpecHash, spec.hash);
  const released = iso.store.get().tasks.filter((task) => task.projectId === confirmProject.id);
  assert.ok(released.some((task) => task.department !== 'qa'));
  assert.ok(released.every((task) => task.pending_spec_review === false && task.status !== 'pending_spec_review'));
  assert.equal(iso.store.get().tasks.find((task) => task.id === 'review-resume-quota').status, 'waiting_quota', 'confirm memulihkan status nonterminal asal');
  console.log('PASS invalid hash preserved, pending task gated, and only recorded reconciliation reopens runnable work');
  console.log('Total: 1, Lulus: 1, Gagal: 0');
} finally {
  cleanupIsolatedStore(iso.dir);
}
}
main().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
