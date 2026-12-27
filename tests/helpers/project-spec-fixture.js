'use strict';

/**
 * Explicitly mark mocked plan tasks as covering the isolated fixture spec.
 * The plan audit only trusts authored task prose (title/description/doneCriteria),
 * so the fixture injects the active requirement text into the mocked tasks instead
 * of relying on requirementIds alone.
 */
function mapFixtureCoverage(engine, store, projectId, taskSelector) {
  const project = (store.get().projects || []).find((item) => item.id === projectId);
  if (!project?.plan) throw new Error(`Fixture plan belum tersedia: ${projectId}`);
  const tasks = (project.plan.divisions || []).flatMap((division) => division.tasks || []);
  const spec = engine.buildFinalSpecification(project);
  const targets = taskSelector ? [taskSelector(tasks)] : tasks;
  if (!targets.length || targets.some((target) => !target)) throw new Error(`Fixture tidak punya task untuk spec: ${projectId}`);
  const coverage = spec.active.map((requirement) => requirement.text).join(' | ');
  for (const target of targets) {
    target.specVersion = spec.version;
    target.requirementIds = spec.active.map((requirement) => requirement.id);
    if (coverage && !String(target.description || '').includes(coverage)) {
      target.description = `${String(target.description || '').trim()}\nCakupan requirement aktif: ${coverage}`.trim();
    }
  }
  if (String(project.plan.summary || '').trim().length < 20) {
    project.plan.summary = 'Fixture plan covers the current specification and acceptance criteria.';
  }
  project.plan.specVersion = spec.version;
  project.plan.specHash = spec.hash;
  return project;
}

module.exports = { mapFixtureCoverage };
