'use strict';

const assert = require('node:assert/strict');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');

async function main() {
  const iso = createIsolatedStore('ao-run-lifecycle-');
  try {
    const agent = iso.store.get().agents.find((item) => item.id === 'nova');
    const task = {
      id: 'run-task', title: 'Run identity fixture', description: 'run lifecycle fixture', department: 'brain',
      assignedTo: agent.id, status: 'queued', projectId: null, runId: null, runGeneration: 0,
      requirementIds: [], dependsOnTaskIds: [],
    };
    iso.store.update((state) => state.tasks.push(task));
    const engine = new AgentEngine({ store: iso.store, llm: {}, tools: { DEFINITIONS: [] } });
    engine.broadcast = () => {};
    engine.captureWorkspaceSnapshot = () => {};
    engine.qaDependencyBlocker = () => null;
    engine.teamCallBlocker = () => null;
    engine.prefetchFacts = async () => { throw new Error('intentional test boundary after run starts'); };

    const initial = iso.store.get().tasks.find((item) => item.id === task.id);
    assert.equal(initial.runGeneration, 0);
    assert.equal(initial.runId, null);
    const oldError = console.error;
    console.error = () => {};
    try { await engine.processTask(task.id).catch(() => {}); } finally { console.error = oldError; }
    const first = iso.store.get().tasks.find((item) => item.id === task.id);
    assert.equal(first.runGeneration, 1);
    assert.match(first.runId, /^[0-9a-f-]{36}$/i);

    iso.store.update((state) => {
      const row = state.tasks.find((item) => item.id === task.id);
      row.status = 'in_progress';
      row.runId = 'run-from-dead-process';
      row.runGeneration = 7;
    });
    iso.store.state = iso.store.mergeDefaults(iso.store.get(), iso.store.defaultState());
    const resumed = iso.store.get().tasks.find((item) => item.id === task.id);
    assert.equal(resumed.status, 'queued');
    assert.equal(resumed.resumeAfterRestart, true);
    assert.equal(resumed.runId, 'run-from-dead-process');
    console.error = () => {};
    try { await engine.processTask(task.id).catch(() => {}); } finally { console.error = oldError; }
    const restartedRun = iso.store.get().tasks.find((item) => item.id === task.id);
    assert.equal(restartedRun.runGeneration, 8);
    assert.notEqual(restartedRun.runId, 'run-from-dead-process');
    assert.notEqual(restartedRun.runId, first.runId);

    console.log('PASS fresh execution and restart resume receive new run identity/generation');
    console.log('Total: 1, Lulus: 1, Gagal: 0');
  } finally {
    cleanupIsolatedStore(iso.dir);
  }
}

main().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
