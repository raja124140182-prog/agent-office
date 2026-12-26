'use strict';

/**
 * Pembersihan workspace proyek lama + papan tugas (SEKALI JALAN, manual).
 *
 * Yang dilakukan:
 *  1) Backup zip isi `workspace/` + salinan `data/state.json` ke
 *     `data/backup-bersih-<timestamp>/` (di luar repo / gitignored).
 *  2) Menghapus SEMUA isi `workspace/` dengan validasi path ketat
 *     (hanya di dalam folder workspace proyek; core Agent Office, repo,
 *     node_modules root, lib/, public/, data/, .git TIDAK disentuh).
 *  3) Merapikan `data/state.json`: papan hanya berisi proyek
 *     "Studio Arunika dari awal" berstatus `waiting_confirm` (belum ada tugas),
 *     tugas & proyek lama dipindahkan ke berkas arsip di folder backup,
 *     messages direset ke pesan sambutan, activities dikosongkan, meeting null.
 *     Agen, departemen, floors, skills, settings & mapping model TIDAK diubah.
 *
 * Pemakaian: node scripts/clean-workspace-board.js [--dry-run]
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const WS = path.resolve(ROOT, 'workspace');
const DATA_DIR = path.resolve(process.env.AGENT_OFFICE_DATA_DIR || path.join(ROOT, 'data'));
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const DRY = process.argv.includes('--dry-run');
const STUDIO_MATCH = /studio arunika dari awal/i;

function die(msg) {
  console.error('GAGAL: ' + msg);
  process.exit(1);
}

/** Validasi keras: path target wajib berada di dalam workspace proyek. */
function assertInsideWorkspace(target) {
  const abs = path.resolve(target);
  if (abs === WS) return abs;
  if (!abs.startsWith(WS + path.sep)) die(`path di luar workspace ditolak: ${abs}`);
  // Jangan pernah menyentuh core repo walau workspace diarahkan aneh.
  const forbidden = [path.join(ROOT, 'lib'), path.join(ROOT, 'public'), path.join(ROOT, 'data'), path.join(ROOT, '.git'), path.join(ROOT, 'scripts')];
  for (const f of forbidden) {
    if (abs === f || abs.startsWith(f + path.sep)) die(`path terlarang (core/Repo) ditolak: ${abs}`);
  }
  return abs;
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function zipDir(srcDir, zipPath) {
  // PowerShell Compress-Archive (tersedia di Windows). Fallback: salin folder.
  const ps = spawnSync('powershell', [
    '-NoProfile', '-Command',
    `Compress-Archive -Path '${srcDir.replace(/'/g, "''")}\\*' -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`,
  ], { encoding: 'utf8' });
  if (ps.status === 0 && fs.existsSync(zipPath)) return { ok: true, mode: 'zip' };
  // Fallback: salin langsung.
  const copyDir = zipPath.replace(/\.zip$/i, '');
  fs.mkdirSync(copyDir, { recursive: true });
  fs.cpSync(srcDir, copyDir, { recursive: true });
  return { ok: true, mode: 'copy', dir: copyDir, error: (ps.stderr || '').slice(0, 300) };
}

function listEntries(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }).map((e) => ({ name: e.name, dir: e.isDirectory() })); }
  catch { return []; }
}

function main() {
  if (!fs.existsSync(WS)) die(`workspace tidak ditemukan: ${WS}`);
  if (!fs.existsSync(STATE_FILE)) die(`state tidak ditemukan: ${STATE_FILE}`);

  const entries = listEntries(WS);
  console.log(`Workspace: ${WS}`);
  console.log(`Entri level atas: ${entries.length}`);
  for (const e of entries) console.log(`  ${e.dir ? 'DIR ' : 'FILE'} ${e.name}`);

  const stateRaw = fs.readFileSync(STATE_FILE, 'utf8');
  let state;
  try { state = JSON.parse(stateRaw); } catch (e) { die('state.json tidak valid: ' + e.message); }

  const backupDir = path.join(DATA_DIR, `backup-bersih-${stamp()}`);
  console.log(`\nBackup ke: ${backupDir}`);
  if (!DRY) {
    fs.mkdirSync(backupDir, { recursive: true });
    fs.copyFileSync(STATE_FILE, path.join(backupDir, 'state.json'));
    if (entries.length) {
      const z = zipDir(WS, path.join(backupDir, 'workspace.zip'));
      console.log(`  workspace.zip: ${z.ok ? 'OK' : 'GAGAL'} (${z.mode}${z.error ? `; ${z.error}` : ''})`);
    } else {
      console.log('  workspace kosong — tidak ada zip yang dibuat.');
    }
  }

  // Papan: pisahkan proyek lama & tugas lama ke berkas arsip di folder backup.
  const projects = Array.isArray(state.projects) ? state.projects : [];
  const tasks = Array.isArray(state.tasks) ? state.tasks : [];
  const studio = projects.find((p) => STUDIO_MATCH.test(String(p.title || '')));
  if (!studio) die('proyek "Studio Arunika dari awal" tidak ditemukan di state — batal (tidak ada yang dihapus).');

  const oldProjects = projects.filter((p) => p.id !== studio.id);
  const oldTasks = tasks.filter((t) => t.projectId !== studio.id || !studio.taskIds?.includes(t.id));
  console.log(`\nProyek: ${projects.length} → 1 (${studio.id})`);
  console.log(`Tugas: ${tasks.length} → 0 (diarsipkan ke backup)`);
  console.log(`Proyek lama: ${oldProjects.length}, tugas lama: ${oldTasks.length}`);

  if (DRY) {
    console.log('\n(--dry-run) tidak ada perubahan ditulis.');
    return;
  }

  // Simpan arsip penuh proyek & tugas lama (di luar repo).
  fs.writeFileSync(path.join(backupDir, 'arsip-proyek-tugas-lama.json'), JSON.stringify({
    at: Date.now(),
    projects: oldProjects,
    tasks: oldTasks,
    messages: state.messages || [],
    activities: state.activities || [],
    meeting: state.meeting || null,
  }, null, 2), 'utf8');

  // 1) Hapus SEMUA isi workspace (validasi path per entri).
  let removed = 0;
  for (const e of entries) {
    const target = assertInsideWorkspace(path.join(WS, e.name));
    fs.rmSync(target, { recursive: true, force: true });
    removed++;
  }
  console.log(`\nEntri workspace dihapus: ${removed}`);
  const left = listEntries(WS);
  console.log(`Sisa entri workspace: ${left.length}`);

  // 2) Rapikan state: hanya proyek Studio menunggu konfirmasi, tanpa tugas.
  const now = Date.now();
  const studioNext = {
    ...studio,
    status: 'waiting_confirm',
    taskIds: [],
    report: '',
    feedback: [],
    stuck: false,
    stuckReason: null,
    stuckAt: null,
    confirmedAt: null,
    checklistApprovedAt: null,
    finishedAt: null,
    outcome: null,
    failedTaskIds: [],
    closedAt: null,
    closedReason: null,
    updatedAt: now,
  };
  state.projects = [studioNext];
  state.tasks = [];
  state.meeting = null;
  state.activities = [];
  // Pesan sambutan default (sama dengan defaultState) — chat lama dibersihkan.
  state.messages = [{
    id: 'm-welcome',
    agentId: 'nova',
    from: 'system',
    text: 'Agent Office aktif. Tugas disampaikan ke kepala divisi di Lantai Pimpinan, lalu didelegasikan ke tim di lantai divisi masing-masing.',
    ts: now,
    kind: 'system',
  }];
  // Agen: kembalikan ke kondisi idle di meja, tanpa menyentuh model/stats/memory.
  for (const a of (state.agents || [])) {
    a.status = 'idle';
    a.taskId = null;
    a.thought = 'Siap menerima tugas.';
    if (a.desk) { a.pos = { ...a.desk }; a.target = { ...a.desk }; }
    a.chatUntil = null;
    a.bubbleUntil = null;
    a.thoughtLockUntil = null;
  }
  state.updatedAt = now;

  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
  console.log('state.json diperbarui.');
  console.log(`Proyek tersisa: ${state.projects.map((p) => `${p.id} [${p.status}] ${p.title}`).join(', ')}`);
}

main();
