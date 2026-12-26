'use strict';

const fs = require('node:fs');
const path = require('node:path');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:3100';
const { authHeaders } = require('../scripts/api-token.js');
const LOG = process.env.AGENT_OFFICE_HOURLY_LOG
  ? path.resolve(process.env.AGENT_OFFICE_HOURLY_LOG)
  : path.join(__dirname, '..', 'data', 'hourly-report.log');

async function api(p) {
  const res = await fetch(BASE + p, { headers: authHeaders(), signal: AbortSignal.timeout(10000) });
  return res.json().catch(() => ({ ok: false }));
}

(async () => {
  const ts = new Date().toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' });
  const lines = [`\n===== LAPORAN AGENT OFFICE — ${ts} =====`];
  try {
    const status = await api('/api/status');
    const up = Math.max(0, Math.round(status.uptime || 0));
    const uptimeText = up >= 3600
      ? `${Math.floor(up / 3600)}j${String(Math.floor((up % 3600) / 60)).padStart(2, '0')}m`
      : (up >= 60 ? `${Math.floor(up / 60)}m${String(up % 60).padStart(2, '0')}s` : `${up}s`);
    lines.push(`Server: ${status.ok ? 'OK' : 'GAGAL'} | Ollama: ${status.ollama?.ok ? 'online' : 'offline'} | uptime: ${uptimeText}`);

    const s = await api('/api/state');
    const aktif = s.tasks.filter((t) => ['queued', 'in_progress', 'review'].includes(t.status));
    const selesai = s.tasks.filter((t) => t.status === 'done').length;
    const gagal = s.tasks.filter((t) => t.status === 'failed').length;
    lines.push(`Agen: ${s.agents.length} | Jam Kerja: ${s.settings.workHours ? 'ON' : 'OFF'} | Internet: ${s.settings.allowNetwork ? 'ON' : 'OFF'}`);
    lines.push(`Tugas: ${s.tasks.length} total · ${aktif.length} aktif · ${selesai} selesai · ${gagal} gagal`);

    for (const t of aktif) {
      const a = s.agents.find((x) => x.id === t.assignedTo);
      const detik = Math.round((Date.now() - (t.startedAt || Date.now())) / 1000);
      lines.push(`  - ${t.title} [${t.status}] → ${a?.name || '?'} (${a?.status}) · ${t.steps?.length || 0} tool · ${detik}d`);
    }

    const stuck = s.tasks.filter((t) => t.status === 'in_progress' && Date.now() - (t.startedAt || 0) > 180000);
    lines.push(`Tugas >3 menit: ${stuck.length ? stuck.map((t) => t.title).join(', ') : 'tidak ada'}`);

    const nonIdle = s.agents.filter((a) => a.status !== 'idle');
    lines.push(`Agen aktif: ${nonIdle.length ? nonIdle.map((a) => `${a.name}:${a.status}`).join(', ') : 'semua idle'}`);

    const toolRequests = s.tasks.filter((t) => (t.missingTools || []).length);
    const agentRequests = s.agents.filter((a) => (a.missingTools || []).length
      && !toolRequests.some((t) => t.assignedTo === a.id));
    if (toolRequests.length || agentRequests.length) {
      lines.push(`Tool dibutuhkan (belum tersedia): ${toolRequests.length + agentRequests.length} laporan`);
      for (const t of toolRequests) {
        const a = s.agents.find((x) => x.id === t.assignedTo);
        lines.push(`  - ${a?.name || '?'} / "${t.title}": ${t.missingTools.map((m) => `${m.name} (${m.reason})`).join('; ')}`);
      }
      for (const a of agentRequests) {
        lines.push(`  - ${a.name} (chat): ${a.missingTools.map((m) => `${m.name} (${m.reason})`).join('; ')}`);
      }
    } else {
      lines.push('Tool dibutuhkan: tidak ada');
    }
    lines.push(`Pesan: ${s.messages.length} · Aktivitas: ${s.activities.length}`);
  } catch (err) {
    lines.push(`ERROR: ${err.message}`);
    lines.push('Pastikan server berjalan: node server.js');
  }

  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  fs.appendFileSync(LOG, lines.join('\n') + '\n', 'utf8');
  console.log(lines.join('\n'));
})().catch((err) => { console.error(err); process.exitCode = 1; });
