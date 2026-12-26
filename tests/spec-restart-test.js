'use strict';

const assert = require('node:assert/strict');
const { StateStore } = require('../lib/store');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { buildCurrentSpec, createRevision } = require('../lib/project-spec');

const iso = createIsolatedStore('ao-spec-restart-');
try {
  const brief = 'Keep the catalog. Keep the export.';
  const revisions = [
    createRevision(1, 'Replace Keep the export with generated report.'),
    createRevision(2, 'Remove Keep the catalog.'),
    ...Array.from({ length: 13 }, (_, index) => createRevision(index + 3, `Add review marker ${index + 1}.`)),
  ];
  const spec = buildCurrentSpec(brief, revisions, 15);
  const project = {
    id: 'restart-project', title: 'Restart fixture', prompt: brief, originalBrief: brief,
    status: 'executing', revisions, currentSpecVersion: 15, currentSpec: spec,
    confirmedSpecVersion: 15, confirmedSpecHash: spec.hash,
    plans: Array.from({ length: 14 }, (_, index) => ({ version: index + 1 })),
    planHistory: Array.from({ length: 16 }, (_, index) => ({ version: index + 1 })),
    requirementLedger: revisions.map((revision) => ({ id: revision.id, sequence: revision.sequence })),
    feedback: revisions.map((revision) => revision.rawText), migrationStatus: 'current', needsSpecReview: false,
  };
  iso.store.update((state) => {
    state.projects.push(project);
    state.tasks.push(
      { id: 'restart-active', projectId: project.id, status: 'in_progress', runId: 'old-process-run', runGeneration: 8 },
      { id: 'restart-terminal', projectId: project.id, status: 'done', completedAt: 1 },
    );
  });
  const savedHash = iso.store.get().projects.find((item) => item.id === project.id).currentSpec.hash;
  iso.store.saveNow();
  const restarted = new StateStore({ dataDir: iso.dataDir, workspace: iso.workspace, root: iso.dir });
  const loaded = restarted.load();
  const loadedProject = loaded.projects.find((item) => item.id === project.id);
  assert.equal(loadedProject.revisions.length, 15);
  assert.equal(loadedProject.feedback.length, 15);
  assert.equal(loadedProject.plans.length, 14);
  assert.equal(loadedProject.planHistory.length, 16);
  assert.equal(loadedProject.requirementLedger.length, 15);
  assert.equal(loadedProject.currentSpec.hash, savedHash);
  assert.equal(loadedProject.currentSpecVersion, 15);
  assert.equal(loadedProject.needsSpecReview, false);
  assert.equal(loaded.tasks.find((item) => item.id === 'restart-active').status, 'queued');
  assert.equal(loaded.tasks.find((item) => item.id === 'restart-active').runId, 'old-process-run');
  assert.equal(loaded.tasks.find((item) => item.id === 'restart-terminal').status, 'done');
  assert.ok(loadedProject.currentSpec.requirements.some((item) => item.status === 'removed'));
  assert.ok(loadedProject.currentSpec.requirements.some((item) => item.status === 'superseded'));

  const nextRevisions = [...loadedProject.revisions, createRevision(16, 'Add another stable review marker.')];
  const nextSpec = buildCurrentSpec(loadedProject.originalBrief, nextRevisions, 16);
  restarted.update((state) => {
    const target = state.projects.find((item) => item.id === project.id);
    target.revisions = nextRevisions;
    target.currentSpec = nextSpec;
    target.currentSpecVersion = 16;
  });
  restarted.saveNow();
  const restartedAgain = new StateStore({ dataDir: iso.dataDir, workspace: iso.workspace, root: iso.dir });
  const continued = restartedAgain.load().projects.find((item) => item.id === project.id);
  assert.equal(continued.revisions.length, 16);
  assert.equal(continued.currentSpecVersion, 16);
  assert.equal(continued.currentSpec.hash, nextSpec.hash);
  assert.ok(continued.currentSpec.requirements.some((item) => item.status === 'removed'));
  assert.ok(continued.currentSpec.requirements.some((item) => item.status === 'superseded'));
  console.log('PASS save/restart preserves 15+ revision ledger/history and canonical hash through continuation');
  console.log('Total: 1, Lulus: 1, Gagal: 0');
} finally {
  cleanupIsolatedStore(iso.dir);
}
