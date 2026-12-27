'use strict';

const assert = require('node:assert/strict');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');
const ProjectSpec = require('../lib/project-spec');

const iso = createIsolatedStore('ao-project-architecture-');
try {
  const engine = new AgentEngine({ store: iso.store, llm: {}, tools: {} });
  const projectFor = (id, brief, revisions = []) => ({
    id, title: id, prompt: brief, originalBrief: brief, revisions,
    currentSpecVersion: Math.max(1, revisions.length + 1), feedback: revisions.map((item) => item.rawText),
  });

  const cases = [
    ['web backend cloud', 'Website backend API. Store customer records in cloud/Postgres.', 'web', true, true],
    ['web static', 'Static website, tanpa server, tanpa gambar.', 'web', false, false],
    ['game local', 'Game offline lokal dengan save progress.', 'game', false, true],
    ['app no login', 'Aplikasi lokal tanpa login.', 'app', false, false],
    ['automation', 'Read a folder and write a daily summary file.', 'general', false, false],
    ['research documentation', 'Riset dan dokumentasi metode yang bisa direproduksi.', 'research', false, false],
  ];
  for (const [id, brief, expectedType, backend, storesData] of cases) {
    const project = projectFor(id, brief);
    const plan = { checklist: { items: [] }, divisions: [] };
    const arch = engine.detectArchitecture(project, plan);
    assert.equal(engine.detectProjectType(brief), expectedType, `${id}: detected project type`);
    assert.equal(arch.backend, backend, `${id}: backend applicability`);
    assert.equal(arch.storesData, storesData, `${id}: data storage applicability`);
    const checklist = engine.buildProjectChecklist(project);
    const security = checklist.items.find((item) => item.key === 'keamanan');
    if (id === 'app no login') assert.equal(security.status, 'not_applicable', 'negated login does not enable account checklist');
    if (id === 'web static') {
      assert.equal(checklist.items.find((item) => item.key === 'backend').status, 'not_applicable');
      assert.equal(checklist.items.find((item) => item.key === 'aset').status, 'not_applicable');
    }
  }

  const antiGame = projectFor('anti-game', 'Build a local game in Godot.', [
    ProjectSpec.createRevision(1, 'Ganti game menjadi website, bukan game dan tanpa Godot.'),
  ]);
  const antiGameArch = engine.detectArchitecture(antiGame, { checklist: { items: [] }, divisions: [] });
  assert.equal(antiGameArch.platform, 'web');
  const antiGameActive = engine.buildFinalSpecification(antiGame).active.map((item) => item.text).join(' ');
  assert.equal(engine.detectProjectType(antiGameActive), 'web');

  const cloudProject = projectFor('cloud-web', 'Website backend API. Store customer records in cloud/Postgres.');
  const cloudSpec = engine.buildFinalSpecification(cloudProject);
  assert.equal(cloudSpec.architecture.platform.value, 'web');
  assert.equal(cloudSpec.architecture.backend.value, true);
  assert.equal(cloudSpec.architecture.storage.status, 'applicable');
  assert.equal(cloudSpec.architecture.technologies.status, 'undecided', 'cloud/Postgres stack is not invented from a generic fixture');
  const shared = engine.buildSharedSpec(cloudProject, {
    summary: 'A web portal with a backend for persisted customer records.',
    divisions: [{ dept: 'engineering', tasks: [{ title: 'Implement the active web requirements', description: 'Web and cloud storage', doneCriteria: 'Verified' }] }],
    checklist: { type: 'web', items: [] },
  }, {});
  assert.equal(shared.architecture.platform, 'web');
  assert.equal(shared.architecture.backend, true);
  assert.equal(shared.architecture.database, null);
  assert.equal(shared.architecture.technologies.status, 'undecided');
  const sharedText = engine.renderSharedSpecText(shared);
  assert.doesNotMatch(sharedText, /SQLite|Node\.js|Godot|Windows/);
  assert.match(shared.sections.find((section) => section.key === 'backend').content, /Stack backend belum dipilih/);

  const fallbackProject = projectFor('whole-ledger', 'Create a web portal. Export a report. Keep keyboard access.', [
    ProjectSpec.createRevision(1, 'Add an audit-friendly note.'),
  ]);
  const fallback = engine.buildFeedbackDrivenPlan(fallbackProject, '');
  const activeIds = engine.buildFinalSpecification(fallbackProject).active.map((item) => item.id).sort();
  const fallbackIds = [...new Set(fallback.divisions.flatMap((division) => division.tasks.flatMap((task) => task.requirementIds || [])))].sort();
  assert.deepEqual(fallbackIds, activeIds, 'deterministic revision fallback maps every active original and ledger requirement');

  const securitySensitive = projectFor('sensitive-no-login', 'Aplikasi lokal tanpa login untuk menyimpan data pribadi.');
  const sensitiveArch = engine.detectArchitecture(securitySensitive, { checklist: { items: [] }, divisions: [] });
  assert.equal(sensitiveArch.backend, false);
  assert.equal(sensitiveArch.sensitiveData, true, 'sensitive-data security remains evaluated independently of login negation');

  const modelAssumption = engine.buildProjectChecklist(projectFor('assumed', 'Aplikasi lokal.'), {
    checklist: [{ key: 'backend', status: 'assumed', assumption: 'Model assumed backend.' }],
    assumptions: ['Backend is assumed.'],
  });
  assert.equal(modelAssumption.items.find((item) => item.key === 'backend').status, 'undecided', 'model assumption is not user consent');

  const original = 'Build a local game using Godot.';
  const changed = projectFor('platform-revision', original, [ProjectSpec.createRevision(1, 'Ganti game menjadi website, bukan game dan tanpa Godot.')]);
  assert.equal(engine.detectArchitecture(changed, { checklist: { items: [] }, divisions: [] }).platform, 'web');

  console.log('PASS architecture/checklist fixtures: web backend, web static, local game, app, automation, research, negation, revisions');
  console.log('Total: 1, Lulus: 1, Gagal: 0');
} finally {
  cleanupIsolatedStore(iso.dir);
}
