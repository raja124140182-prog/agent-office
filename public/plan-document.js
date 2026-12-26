'use strict';

(function exposeProjectPlanDocument(root) {
  function fromMessage(message, title, index, revisionCount) {
    if (message?.kind !== 'project_plan' || !String(message.text || '').includes(`Rencana proyek "${title}"`)) return null;
    const source = String(message.text || '');
    const start = source.lastIndexOf('# Rencana Proyek:');
    if (start < 0) return null;
    const statusEnd = source.indexOf('\nStatus: MENUNGGU KONFIRMASI USER', start);
    const stop = source.indexOf('\nBalas/konfirmasi', start);
    const end = statusEnd >= 0 ? source.indexOf('\n', statusEnd + 1) : (stop >= 0 ? stop : source.length);
    const planText = source.slice(start, end > start ? end : source.length).trim();
    if (!planText) return null;
    return { version: index, generatedAt: Number(message.ts) || 0, revisionCount, planText };
  }

  function fromState(state, projectId) {
    const project = (Array.isArray(state?.projects) ? state.projects : []).find((item) => item.id === projectId);
    if (!project) return null;
    const revisionCount = Number.isFinite(Number(project.plan?.revisionCount))
      ? Math.max(0, Number(project.plan.revisionCount))
      : (Array.isArray(project.feedback) ? project.feedback.length : 0);
    const generatedAt = Number(project.plan?.generatedAt || project.plan?.revisedAt || project.updatedAt || project.createdAt) || 0;
    const snapshots = [];
    const addSnapshot = (entry) => {
      const text = String(entry?.planText || '').trim();
      if (!text || snapshots.some((item) => item.planText === text)) return;
      snapshots.push({
        version: Math.max(1, Number(entry.version) || snapshots.length + 1),
        generatedAt: Number(entry.generatedAt) || 0,
        revisionCount: Math.max(0, Number(entry.revisionCount) || 0),
        specVersion: Number(entry.specVersion) || 0,
        specHash: String(entry.specHash || ''),
        planText: text,
      });
    };
    for (const entry of (Array.isArray(project.planHistory) ? project.planHistory : [])) addSnapshot(entry);
    for (const entry of (Array.isArray(project.plans) ? project.plans : [])) addSnapshot(entry);
    const historicalMessages = (Array.isArray(state.messages) ? state.messages : [])
      .filter((message) => message?.kind === 'project_plan' && String(message.text || '').includes(`Rencana proyek "${project.title}"`))
      .sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));
    for (const message of historicalMessages) {
      const item = fromMessage(message, String(project.title || 'Proyek'), snapshots.length + 1, snapshots.length);
      if (item) addSnapshot(item);
    }
    if (String(project.planText || '').trim()) {
      addSnapshot({ version: Number(project.plan?.version) || revisionCount + 1, generatedAt, revisionCount, specVersion: project.plan?.specVersion, specHash: project.plan?.specHash, planText: project.planText });
    }
    const history = snapshots.map((entry) => {
      const when = entry.generatedAt ? new Date(entry.generatedAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB' : 'waktu tidak tercatat';
      const spec = entry.specVersion ? ` · spec v${entry.specVersion}${entry.specHash ? ` · ${entry.specHash.slice(0, 12)}` : ''}` : '';
      return `===== RENCANA v${entry.version}${spec} · ${entry.revisionCount} revisi masuk · ${when} =====\n${entry.planText}`;
    }).join('\n\n');
    const requestHistory = [
      project.prompt ? `PERMINTAAN AWAL\n${String(project.prompt).trim()}` : '',
      ...(Array.isArray(project.feedback) ? project.feedback.map((item, index) => `REVISI #${index + 1}\n${String(item || '').trim()}`) : []),
    ].filter(Boolean).join('\n\n');
    const completeText = [
      `RIWAYAT RENCANA LENGKAP — ${String(project.title || 'Proyek')}`,
      'Urutan: permintaan awal → semua revisi tersimpan → setiap versi rencana yang dapat dipulihkan → versi terbaru.',
      requestHistory ? `\n${requestHistory}` : '',
      history ? `\n\nRIWAYAT VERSI RENCANA\n\n${history}` : `\n\n${String(project.planText || '(rencana belum tersedia)')}`,
    ].join('\n');
    return {
      title: String(project.title || 'Proyek'),
      text: completeText,
      version: Math.max(1, Number(project.plan?.version) || revisionCount + 1),
      generatedAt,
      revisionCount,
      historyCount: snapshots.length,
    };
  }

  const api = { fromState };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ProjectPlanDocument = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
