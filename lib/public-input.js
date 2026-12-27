'use strict';

/**
 * Kontrak input publik (API & delegasi model).
 *
 * Allowlist ketat: hanya field publik yang dikenal yang boleh masuk ke
 * `createTask`. Field internal (projectId, specVersion, requirementIds,
 * status, planTaskId, teamOwnerId, ...) DITOLAK 400 — bukan dibuang diam-diam —
 * agar klien tidak bisa memaksa jalur internal orkestrasi.
 */

const TASK_FIELDS = new Set([
  'title', 'description', 'department', 'priority', 'assignedTo', 'requiresFile', 'model', 'mode',
]);
const PROJECT_FIELDS = new Set(['title', 'description', 'prompt', 'mode']);

/** Nama field internal yang dikenali, untuk pesan penolakan yang jelas. */
const KNOWN_INTERNAL_FIELDS = new Set([
  'projectId', 'specVersion', 'specHash', 'requirementIds', 'verificationIds',
  'planTaskId', 'planVersion', 'teamPartId', 'teamOwnerId', 'teamDept', 'status',
  'parentId', 'dependsOnTaskIds', 'confirmKey', 'confirmedSpecHash', 'blockedReason',
  'blockedBy', 'pending_spec_review', 'pickAsMember', 'requiresBackend', 'doneCriteria',
]);

const PUBLIC_PRIORITIES = new Set(['low', 'normal', 'high', 'urgent']);

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Path file relatif yang aman di dalam workspace (bukan absolut, tanpa `..`). */
function safeRelativeFile(value) {
  const s = String(value ?? '').trim();
  if (!s || s.length > 300) return null;
  if (/^[a-zA-Z]:[\\/]/.test(s) || s.startsWith('/') || s.startsWith('\\')) return null;
  if (s.split(/[\\/]+/).some((segment) => segment === '..')) return null;
  // eslint-disable-next-line no-control-regex
  if (/[<>|"\u0000-\u001f]/.test(s)) return null;
  return s;
}

/** Nama model wajar (tanpa spasi/kontrol); kosong tidak valid. */
function safeModelName(value) {
  const s = String(value ?? '').trim();
  if (!s || s.length > 120) return null;
  return /^[A-Za-z0-9][A-Za-z0-9._:\/@#-]*$/.test(s) ? s : null;
}

/**
 * Validasi + sanitasi body publik untuk POST /api/task dan POST /api/project.
 * @returns {{ok: true, value: object} | {ok: false, error: string, fields: string[]}}
 */
function validatePublicInput(body, { kind = 'task', departments = {}, agents = [] } = {}) {
  if (!isPlainObject(body)) return { ok: false, error: 'Body harus objek JSON.', fields: [] };
  const allowed = kind === 'project' ? PROJECT_FIELDS : TASK_FIELDS;
  const internal = [];
  const unknown = [];
  for (const key of Object.keys(body)) {
    if (allowed.has(key)) continue;
    if (KNOWN_INTERNAL_FIELDS.has(key) || key.startsWith('_')) internal.push(key);
    else unknown.push(key);
  }
  if (internal.length || unknown.length) {
    const parts = [];
    if (internal.length) parts.push(`field internal tidak diizinkan: ${internal.sort().join(', ')}`);
    if (unknown.length) parts.push(`field tidak dikenal: ${unknown.sort().join(', ')}`);
    return { ok: false, error: `Permintaan ditolak (${parts.join('; ')}).`, fields: [...internal, ...unknown] };
  }

  const out = {};
  const problems = [];
  const stringField = (key, max) => {
    if (body[key] === undefined) return;
    if (typeof body[key] !== 'string') { problems.push(`${key} harus string.`); return; }
    if (body[key].length > max) { problems.push(`${key} melebihi ${max} karakter.`); return; }
    out[key] = body[key];
  };
  stringField('title', 300);
  stringField('description', 20000);
  if (kind === 'project') stringField('prompt', 20000);

  if (body.department !== undefined) {
    if (typeof body.department !== 'string') problems.push('department harus string.');
    else {
      const dept = body.department.trim().toLowerCase();
      if (dept && !departments[dept]) problems.push(`department tidak dikenal: ${dept}.`);
      else if (dept) out.department = dept;
    }
  }
  if (body.priority !== undefined) {
    const priority = String(body.priority || '').trim().toLowerCase();
    if (!PUBLIC_PRIORITIES.has(priority)) problems.push('priority harus salah satu low/normal/high/urgent.');
    else out.priority = priority;
  }
  if (body.assignedTo !== undefined) {
    const id = String(body.assignedTo || '').trim();
    if (id && !(Array.isArray(agents) ? agents : []).some((agent) => agent && agent.id === id)) {
      problems.push(`assignedTo bukan agen terdaftar: ${id}.`);
    } else if (id) {
      out.assignedTo = id;
    }
  }
  if (body.requiresFile !== undefined) {
    const safe = safeRelativeFile(body.requiresFile);
    if (!safe) problems.push('requiresFile harus path relatif aman di workspace (bukan absolut/tanpa ..).');
    else out.requiresFile = safe;
  }
  if (body.model !== undefined) {
    const safe = safeModelName(body.model);
    if (!safe) problems.push('model harus nama model valid (huruf/angka/._:/@#-).');
    else out.model = safe;
  }
  if (body.mode !== undefined) {
    const mode = String(body.mode || '').trim().toLowerCase();
    if (kind === 'project') {
      if (mode && mode !== 'project') problems.push('mode pada endpoint proyek hanya boleh "project".');
      else if (mode) out.mode = mode;
    } else if (mode && !['project', 'task'].includes(mode)) {
      problems.push('mode publik hanya boleh "project" atau "task".');
    } else if (mode) {
      out.mode = mode;
    }
  }

  if (problems.length) return { ok: false, error: problems.join(' '), fields: [] };
  return { ok: true, value: out };
}

module.exports = {
  validatePublicInput,
  safeRelativeFile,
  safeModelName,
  TASK_FIELDS,
  PROJECT_FIELDS,
  KNOWN_INTERNAL_FIELDS,
  PUBLIC_PRIORITIES,
};
