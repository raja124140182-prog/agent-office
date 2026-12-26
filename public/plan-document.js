'use strict';

(function exposeProjectPlanDocument(root) {
  function fromState(state, projectId) {
    const project = (Array.isArray(state?.projects) ? state.projects : []).find((item) => item.id === projectId);
    if (!project) return null;
    const revisionCount = Number.isFinite(Number(project.plan?.revisionCount))
      ? Math.max(0, Number(project.plan.revisionCount))
      : (Array.isArray(project.feedback) ? project.feedback.length : 0);
    const generatedAt = Number(project.plan?.generatedAt || project.plan?.revisedAt || project.updatedAt || project.createdAt) || 0;
    return {
      title: String(project.title || 'Proyek'),
      text: String(project.planText || '(rencana belum tersedia)'),
      version: Math.max(1, Number(project.plan?.version) || revisionCount + 1),
      generatedAt,
      revisionCount,
    };
  }

  const api = { fromState };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ProjectPlanDocument = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
