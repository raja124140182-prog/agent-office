'use strict';

/**
 * Adaptasi fixture rencana isolasi terhadap semantik baru:
 *  - tugas produksi non-QA memetakan requirement aktif lewat requirementIds;
 *  - tugas QA memakai verificationIds (bukan requirementIds produksi);
 *  - cakupan dibuktikan oleh prosa tugas yang ditulis realistis di fixture,
 *    BUKAN dengan menjejalkan daftar kata kunci/teks requirement mentah.
 *
 * Helper ini gagal keras bila prosa fixture belum benar-benar mencakup
 * requirement aktif, sehingga regresi coverage tidak tersembunyi.
 */
function mapFixtureCoverage(engine, store, projectId, taskSelector) {
  const project = (store.get().projects || []).find((item) => item.id === projectId);
  if (!project?.plan) throw new Error(`Fixture plan belum tersedia: ${projectId}`);
  const divisions = project.plan.divisions || [];
  const tasks = divisions.flatMap((division) => division.tasks || []);
  const spec = engine.buildFinalSpecification(project);
  const activeIds = spec.active.map((requirement) => requirement.id);
  const selected = taskSelector ? [taskSelector(tasks)] : tasks;
  if (!selected.length || selected.some((target) => !target)) {
    throw new Error(`Fixture tidak punya task untuk spec: ${projectId}`);
  }
  const targetSet = new Set(selected);
  for (const division of divisions) {
    const isQa = String(division.dept || '').toLowerCase() === 'qa';
    for (const task of (division.tasks || [])) {
      task.specVersion = spec.version;
      if (isQa) {
        if (targetSet.has(task)) task.verificationIds = [...activeIds];
        task.requirementIds = [];
      } else if (targetSet.has(task)) {
        task.requirementIds = [...activeIds];
        task.verificationIds = [];
      } else {
        task.requirementIds = [];
        task.verificationIds = [];
      }
    }
  }
  if (String(project.plan.summary || '').trim().length < 20) {
    project.plan.summary = 'Rencana kerja fixture ini membahas seluruh kebutuhan aktif dan langkah verifikasinya.';
  }
  project.plan.specVersion = spec.version;
  project.plan.specHash = spec.hash;
  const audit = engine.auditFinalSpecification(project, project.plan);
  if (audit.missing.length) {
    throw new Error(`Fixture "${projectId}" belum mencakup requirement aktif lewat prosa tugas produksi: `
      + audit.missing.map((item) => `${item.requirement} (${item.reason})`).join(' | '));
  }
  return project;
}

module.exports = { mapFixtureCoverage };
