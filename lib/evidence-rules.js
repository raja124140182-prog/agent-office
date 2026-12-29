'use strict';

/**
 * Aturan bukti per TIPE DELIVERABLE yang diturunkan dari requirement aktif +
 * doneCriteria tugas. Modul ini TIDAK mengenal nama proyek/teknologi tertentu:
 * semua target (path endpoint, nama berkas data, format, perintah otomasi)
 * dibaca dari teks requirement/tugas dan dari langkah tool yang benar-benar
 * dijalankan. Teknologi hanya muncul bila requirement menyebutnya.
 *
 * Prinsip:
 *  - Klaim teks agen tidak pernah bukti. Verifikasi menjalankan sendiri request
 *    HTTP, query/read-back berkas data, perintah otomasi, dan pemeriksaan berkas.
 *  - Bila target/kredensial/jaringan tidak tersedia, hasilnya
 *    `waiting_verification` dengan alasan — bukan DONE, bukan gagal palsu.
 *  - Mock/stub tidak pernah dihitung sebagai database nyata.
 */

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const TYPE = Object.freeze({
  ARTIFACT: 'file_artefak',
  API: 'backend_api',
  DB_LOCAL: 'database_lokal',
  DB_CLOUD: 'database_cloud',
  FRONTEND: 'frontend_visual',
  DOCUMENT: 'dokumen_riset',
  AUTOMATION: 'otomasi_skrip',
  QA: 'qa_verifikasi',
});

const DATA_EXT = /\.(?:db|sqlite3?|json|ndjson|jsonl|csv|tsv)$/i;
const DOC_EXT = /\.(?:md|markdown|txt|rst|adoc|pdf|docx?|odt)$/i;
const IMAGE_EXT = /\.(?:png|jpe?g|webp|gif)$/i;
const CODE_EXT = /\.(?:html?|jsx?|tsx?|vue|svelte|js|ts|php|py|rb|go|java|cs|css)$/i;

const PLACEHOLDER_RE = /\[\s*(?:path(?:\.[\w]+)?|ukuran(?:\s+(?:bytes|byte|kb))?|isi\s+data(?:\s+tes\s+lengkap)?|nama\s+file|output\s+tes|hasil\s+tes|output\s+perintah|file\s+yang\s+diubah)\s*\]|\[[^\]]{0,30}\.\.\.[^\]]{0,30}\]/gi;

function hashText(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

function sha256File(abs) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
  } catch { return null; }
}

function findPlaceholders(text) {
  return [...new Set((String(text || '').match(PLACEHOLDER_RE) || []).map((x) => x.trim()))];
}

function criteriaOf(text) {
  const s = String(text || '');
  const lines = [...s.matchAll(/^\s*(?:kriteria\s+selesai|done\s+criteria|acceptance(?:\s+criteria)?)\s*:\s*(.+)$/gim)].map((m) => m[1].trim());
  return lines.filter(Boolean).join('\n');
}

function criteriaIsGeneric(criteria) {
  const c = String(criteria || '').trim().toLowerCase();
  if (!c) return true;
  if (c.length < 8) return true;
  return /^(?:selesai|done|ok|oke|bukti|pass|beres|tuntas|sesuai\s+(?:spesifikasi|requirement|kebutuhan)|tugas\s+selesai|selesaikan(?:\s+tugas)?)[.!;]*$/.test(c);
}

/** Nama berkas data yang disebut requirement/tugas (bukan daftar bawaan kode). */
function extractNamedStores(text) {
  const found = new Set();
  for (const m of String(text || '').matchAll(/(?:^|[\s"'`(\[])([\w./-]+\.(?:db|sqlite3?|json|ndjson|jsonl|csv|tsv))\b/gi)) {
    const name = m[1].replace(/^\.\//, '');
    if (name.length > 2) found.add(name);
  }
  return [...found];
}

function declaredStoreFormat(text) {
  const s = String(text || '');
  if (/\bsqlite3?\b/i.test(s) || /\.(?:db|sqlite3?)\b/i.test(s)) return 'sqlite';
  if (/\bndjson\b|\bjsonl\b/i.test(s)) return 'ndjson';
  if (/\bcsv\b/i.test(s) || /\.csv\b/i.test(s)) return 'csv';
  if (/\bjson\b/i.test(s) || /\.json\b/i.test(s)) return 'json';
  return null;
}

function cleanDeclaredPath(p) {
  return String(p || '').replace(/[.,;:!?)\]]+$/, '');
}

function extractDeclaredPaths(text) {
  const paths = new Set();
  for (const m of String(text || '').matchAll(/\b(?:GET|POST|PUT|PATCH|DELETE)\s+(?:https?:\/\/[^\s"'`)]+)?(\/[\w\-./:{}]{2,})/gi)) {
    paths.add(cleanDeclaredPath(m[1]));
  }
  for (const m of String(text || '').matchAll(/\/api\/[\w\-./:{}]{1,}/gi)) paths.add(cleanDeclaredPath(m[0]));
  return [...paths].filter((p) => p.length >= 3);
}

function isLocalUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname);
  } catch { return false; }
}

function classifyTaskEvidence({ title = '', description = '', requirementText = '', department = '', hasImageStep = false } = {}) {
  const own = [title, description].filter(Boolean).join('\n');
  const text = [own, requirementText].filter(Boolean).join('\n');
  const criteria = criteriaOf(description) || criteriaOf(requirementText);
  const types = new Set();
  const reasons = [];
  const namedStores = extractNamedStores(text);
  const declaredPaths = extractDeclaredPaths(text);
  const dept = String(department || '').toLowerCase();

  if (dept === 'qa') {
    types.add(TYPE.QA);
    return { types: [...types], criteria, criteriaGeneric: criteriaIsGeneric(criteria), unclear: false, namedStores, declaredPaths, api: false, dbLocal: false, dbCloud: false, frontend: false, visual: false, document: false, automation: false, reasons: ['tugas QA/verifikasi read-only'] };
  }

  const apiCall = /\b(?:GET|POST|PUT|PATCH|DELETE)\s+(?:https?:\/\/|\/)/i.test(text);
  const apiWord = /\b(?:endpoint|rest|request|http|backend|respons|response)\b/i.test(text)
    || /\bstatus\s*(?:code\s*)?(?:200|201|202|204)\b/i.test(text);
  const storeishStores = namedStores.filter((n) => !/\.json$/i.test(n));
  const storeWord = /\b(?:database|basis\s+data|penyimpanan|storage|tabel|table|query|sql|sqlite3?|db)\b/i.test(text);
  const saveWord = /\b(?:simpan|menyimpan|record)\b/i.test(text) && namedStores.length > 0;
  const dbWord = storeWord || saveWord || storeishStores.length > 0;
  const cloudWord = /\b(?:cloud|awan|hosted|remote|jarak\s+jauh|eksternal|external|managed|terkelola|online|serverless|url\s+koneksi|connection\s+string)\b/i.test(text);
  const formWord = /\b(?:form(?:ulir)?|fetch|axios|antarmuka|frontend|komponen|klik|interaksi)\b/i.test(text);
  const frontendContract = formWord && /\b(?:endpoint|fetch|axios|action|api|post)\b/i.test(text);
  const htmlWord = /\b(?:html|css|halaman|ui|tampilan)\b/i.test(text);
  const visualWord = /\b(?:gambar|ilustrasi|logo|poster|visual|sprite|karakter|avatar|wallpaper|thumbnail|mockup|render|foto|desain|screenshot)\b/i.test(text);
  const docWord = /\b(?:dokumen|laporan|riset|penelitian|sumber|referensi|artikel|makalah|proposal|analisis|panduan|readme|ringkasan\s+tertulis|studi\s+pustaka)\b/i.test(text);
  const autoWord = /\b(?:otomasi|automation|skrip|script|cron|job|pipeline|backup|cadangan|pemantauan\s+otomatis)\b/i.test(text);
  const setupWord = /\b(?:setup|struktur|persiapan|folder|direktori|daftar\s+file|listing)\b/i.test(criteria) || /\b(?:ls|dir|tree)\b/i.test(criteria);
  const sourceWord = /\b(?:sumber|referensi|source|sitasi|daftar\s+pustaka|url)\b/i.test(text);

  // Kontrak antarmuka (form/fetch ke endpoint) diverifikasi sebagai frontend,
  // bukan sebagai layanan backend yang harus dipanggil sistem.
  const api = (apiCall || apiWord) && !frontendContract;
  const dbCloud = dbWord && cloudWord;
  const dbLocal = dbWord && !dbCloud;
  const visual = visualWord || hasImageStep;
  const frontend = formWord || (htmlWord && !setupWord && !api);
  const document = docWord && !api && !dbWord;
  const automation = autoWord && /\b(?:jalankan|eksekusi|run|exit(?:\s+code)?|output|perintah|command)\b/i.test(text);

  if (api) { types.add(TYPE.API); reasons.push('requirement menuntut layanan/API'); }
  if (dbLocal) { types.add(TYPE.DB_LOCAL); reasons.push('requirement menyebut penyimpanan/database lokal'); }
  if (dbCloud) { types.add(TYPE.DB_CLOUD); reasons.push('requirement menyebut database cloud/eksternal'); }
  if (automation) { types.add(TYPE.AUTOMATION); reasons.push('requirement menuntut otomasi/skrip dijalankan'); }
  if (visual && (!api || dept === 'design')) { types.add(TYPE.FRONTEND); reasons.push('requirement menuntut artefak visual/gambar'); }
  else if (frontend && !setupWord) { types.add(TYPE.FRONTEND); reasons.push('requirement menuntut antarmuka/form'); }
  if (document) { types.add(TYPE.DOCUMENT); reasons.push('requirement menuntut dokumen/riset'); }

  const signalCount = [api, dbLocal || dbCloud, automation, visual || frontend, document].filter(Boolean).length;
  if (!types.size) {
    // Tugas generik: tetap wajib artefak/output nyata. Bila doneCriteria kosong
    // atau generik, DONE tidak boleh diberikan (kembalikan untuk diperjelas).
    types.add(TYPE.ARTIFACT);
    reasons.push('tugas generik: wajib artefak/output nyata');
  }
  if (types.has(TYPE.API) || types.has(TYPE.AUTOMATION) || types.has(TYPE.FRONTEND)) types.add(TYPE.ARTIFACT);

  const criteriaGeneric = criteriaIsGeneric(criteria);
  const unclear = !signalCount && criteriaGeneric;
  return {
    types: [...types],
    criteria,
    criteriaGeneric,
    unclear,
    namedStores,
    declaredPaths,
    sourceRequired: sourceWord,
    api, dbLocal, dbCloud, frontend, visual, document, automation,
    reasons,
  };
}

/* ------------------------------ HTTP nyata ------------------------------ */

function httpRequest(urlStr, { method = 'GET', body = null, headers = {}, timeoutMs = 5000, allowNetwork = false } = {}) {
  return new Promise((resolve) => {
    let url;
    try { url = new URL(urlStr); } catch { resolve({ ok: false, invalid: true, error: 'URL tidak valid' }); return; }
    if (!['http:', 'https:'].includes(url.protocol)) { resolve({ ok: false, invalid: true, error: 'protokol tidak didukung' }); return; }
    if (!isLocalUrl(urlStr) && !allowNetwork) {
      resolve({ ok: false, waiting: true, error: 'URL non-lokal memerlukan allowNetwork + endpoint proyek yang dinyatakan spec' });
      return;
    }
    const lib = url.protocol === 'https:' ? https : http;
    let settled = false;
    const done = (value) => { if (!settled) { settled = true; resolve(value); } };
    let req;
    try {
      req = lib.request(url, { method, headers: { 'Content-Type': 'application/json', ...headers } }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { if (text.length < 131072) text += chunk; });
        res.on('end', () => done({ ok: true, status: Number(res.statusCode) || 0, headers: res.headers, body: text }));
        res.on('error', (err) => done({ ok: false, error: err.message }));
      });
    } catch (err) { done({ ok: false, error: err.message }); return; }
    req.on('error', (err) => done({ ok: false, error: err.code || err.message }));
    req.setTimeout(timeoutMs, () => { try { req.destroy(new Error('timeout')); } catch { /* abaikan */ } });
    if (body != null) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

function cleanUrl(raw) {
  return String(raw || '').replace(/[.,;:!?]+$/, '');
}

function unescapeJsonCandidate(raw) {
  const s = String(raw || '').trim().replace(/^['"]|['"]$/g, '').replace(/\\"/g, '"').replace(/\\'/g, "'");
  try { return JSON.parse(s); } catch { return null; }
}

function apiPlanFrom({ text = '', steps = [] }) {
  const commands = (steps || [])
    .filter((s) => s && s.ok && String(s.tool || '').toLowerCase() === 'run_command')
    .map((s) => String(s.args?.command || ''));
  const blobs = [String(text || ''), ...commands];
  const allUrls = [];
  for (const blob of blobs) {
    for (const m of blob.matchAll(/https?:\/\/[^\s"'`)]+/g)) allUrls.push(cleanUrl(m[0]));
  }
  const localUrls = allUrls.filter(isLocalUrl);
  if (!localUrls.length) return { failed: 'URL layanan lokal (http://127.0.0.1 / localhost) tidak ditemukan pada requirement atau langkah tool' };

  let write = null;
  let read = null;
  let payload = null;
  for (const blob of blobs) {
    for (const m of blob.matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\b([^\n]{0,120}?)(https?:\/\/[^\s"'`)]+)/gi)) {
      const method = m[1].toUpperCase();
      const url = cleanUrl(m[3]);
      if (!isLocalUrl(url)) continue;
      if (!write && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) write = { method, url };
      else if (!read && method === 'GET') read = { method, url };
    }
  }
  // curl tanpa metode eksplisit: anggap POST bila ada data (-d/--data), GET bila tidak.
  if (!write) {
    for (const cmd of commands) {
      const url = cleanUrl((cmd.match(/https?:\/\/[^\s"'`)]+/) || [])[0]);
      if (!url || !isLocalUrl(url)) continue;
      if (/\bcurl\b/i.test(cmd) && /(?:-d|--data|--data-raw|--data-binary)\b/i.test(cmd)) { write = { method: 'POST', url }; break; }
    }
  }
  if (!write) {
    // Path eksplisit tanpa host: pakai host lokal pertama.
    const pathMatch = String(text || '').match(/\b(?:POST|PUT|PATCH)\s+(\/[\w\-./:{}]+)/i);
    if (pathMatch) {
      try { const base = new URL(localUrls[0]); write = { method: 'POST', url: `${base.origin}${cleanUrl(pathMatch[1])}` }; } catch { /* abaikan */ }
    }
  }
  if (!write) return { failed: 'metode+URL pemanggilan layanan tidak dinyatakan requirement/step' };

  // Payload dari argumen -d yang nyata (bila ada), lalu tambahkan penanda run.
  for (const cmd of commands) {
    const m = cmd.match(/(?:-d|--data|--data-raw|--data-binary)\s+(['"])([\s\S]*?)\1/);
    const parsed = m ? unescapeJsonCandidate(m[2]) : null;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) { payload = parsed; break; }
  }
  if (!read) {
    try { const u = new URL(write.url); read = { method: 'GET', url: u.origin + u.pathname }; } catch { /* abaikan */ }
  }
  return { write, read, payload: payload || {} };
}

async function verifyApi({ text = '', steps = [], nonce = '', allowNetwork = false, requireReadback = true } = {}) {
  const plan = apiPlanFrom({ text, steps });
  if (plan.waiting) return { status: 'waiting', reason: plan.waiting };
  if (plan.failed) return { status: 'failed', reason: plan.failed };
  const body = { ...plan.payload, nonce };
  const headers = { 'X-AO-Nonce': nonce };
  const writeRes = await httpRequest(plan.write.url, { method: plan.write.method, body, headers, allowNetwork });
  if (!writeRes.ok) {
    if (writeRes.waiting) return { status: 'waiting', reason: `${plan.write.method} ${plan.write.url}: ${writeRes.error}` };
    return { status: 'failed', reason: `request ${plan.write.method} ${plan.write.url} gagal: ${writeRes.error}`, request: { method: plan.write.method, url: plan.write.url } };
  }
  const write = {
    method: plan.write.method, url: plan.write.url, status: writeRes.status,
    body: String(writeRes.body || '').slice(0, 600), nonce,
  };
  if (!(writeRes.status >= 200 && writeRes.status < 300)) {
    return { status: 'failed', reason: `request ${plan.write.method} ${plan.write.url} menjawab HTTP ${writeRes.status}`, request: write };
  }
  let readback = null;
  if (plan.read) {
    const readRes = await httpRequest(plan.read.url, { method: 'GET', headers: { 'X-AO-Nonce': nonce }, allowNetwork });
    if (readRes.ok) {
      const found = String(readRes.body || '').includes(nonce);
      readback = { method: 'GET', url: plan.read.url, status: readRes.status, foundNonce: found, body: String(readRes.body || '').slice(0, 600) };
      if (requireReadback && !found) {
        return { status: 'failed', reason: `read-back GET ${plan.read.url} tidak menemukan penanda run`, request: write, readback };
      }
    } else if (requireReadback) {
      return { status: readRes.waiting ? 'waiting' : 'failed', reason: `read-back GET ${plan.read.url} gagal: ${readRes.error}`, request: write };
    }
  }
  if (requireReadback && !readback) return { status: 'failed', reason: 'jalur baca (GET/query) untuk read-back tidak tersedia', request: write };
  return { status: 'verified', reason: `request ${plan.write.method} ${plan.write.url} nyata (HTTP ${writeRes.status})`, request: write, readback, nonce };
}

/* --------------------------- Penyimpanan lokal --------------------------- */

function snippetAround(text, needle) {
  const s = String(text || '');
  const i = s.indexOf(needle);
  if (i < 0) return null;
  return s.slice(Math.max(0, i - 120), Math.min(s.length, i + needle.length + 120));
}

function sqliteRowsContain(abs, nonce) {
  let DatabaseSync;
  try { ({ DatabaseSync } = require('node:sqlite')); } catch { return { unavailable: true }; }
  let db;
  try { db = new DatabaseSync(abs, { readOnly: true }); } catch (err) { return { error: err.message }; }
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => String(r.name));
    for (const table of tables) {
      let rows = [];
      try { rows = db.prepare(`SELECT * FROM "${String(table).replace(/"/g, '""')}" LIMIT 500`).all(); } catch { continue; }
      const dump = JSON.stringify(rows);
      if (dump.includes(nonce)) return { found: true, table, snippet: snippetAround(dump, nonce) || dump.slice(0, 240) };
    }
    return { found: false, tables };
  } finally { try { db.close(); } catch { /* abaikan */ } }
}

function dataFileHasNonce(abs, format, nonce) {
  const stat = fs.statSync(abs);
  if (!stat.size) return { ok: false, reason: 'berkas kosong' };
  const head = Buffer.alloc(16);
  { const fd = fs.openSync(abs, 'r'); try { fs.readSync(fd, head, 0, 16, 0); } finally { fs.closeSync(fd); } }
  const headText = head.toString('utf8');
  const isSqlite = headText.startsWith('SQLite format 3');
  if (format === 'sqlite') {
    if (!isSqlite) return { ok: false, reason: 'header bukan SQLite (requirement memilih SQLite)', headerOk: false };
    const probe = sqliteRowsContain(abs, nonce);
    if (probe.unavailable) return { ok: false, waiting: 'runtime node:sqlite tidak tersedia untuk query read-back', headerOk: true };
    if (probe.error) return { ok: false, reason: `query SQLite gagal: ${probe.error}`, headerOk: true };
    if (!probe.found) return { ok: false, reason: 'query read-back tidak menemukan penanda run', headerOk: true, tables: probe.tables };
    return { ok: true, headerOk: true, readback: probe.snippet, readbackMatchesPost: true };
  }
  if (format === 'json') {
    let parsed;
    try { parsed = JSON.parse(fs.readFileSync(abs, 'utf8')); } catch { return { ok: false, reason: 'berkas bukan JSON valid' }; }
    const dump = JSON.stringify(parsed);
    if (!dump.includes(nonce)) return { ok: false, reason: 'isi JSON tidak memuat penanda run' };
    return { ok: true, readback: snippetAround(dump, nonce), readbackMatchesPost: true };
  }
  if (format === 'ndjson') {
    const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/).filter((l) => l.trim());
    for (const line of lines) {
      let parsed;
      try { parsed = JSON.parse(line); } catch { return { ok: false, reason: 'baris NDJSON tidak valid' }; }
      const dump = JSON.stringify(parsed);
      if (dump.includes(nonce)) return { ok: true, readback: snippetAround(line, nonce), readbackMatchesPost: true };
    }
    return { ok: false, reason: 'NDJSON tidak memuat penanda run' };
  }
  if (format === 'csv' || format === 'tsv') {
    const sep = format === 'tsv' ? '\t' : ',';
    const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 2 || !lines[0].includes(sep)) return { ok: false, reason: 'header CSV/TSV tidak terbaca' };
    const hit = lines.find((l) => l.includes(nonce));
    if (!hit) return { ok: false, reason: 'baris CSV/TSV tidak memuat penanda run' };
    return { ok: true, readback: snippetAround(hit, nonce), readbackMatchesPost: true };
  }
  // Format tidak dinyatakan: berkas data apa pun yang benar-benar memuat penanda run.
  const raw = fs.readFileSync(abs);
  if (!raw.includes(Buffer.from(nonce))) return { ok: false, reason: 'berkas data tidak memuat penanda run' };
  return { ok: true, headerOk: isSqlite, readback: snippetAround(raw.toString('utf8'), nonce) || `penanda ${nonce} ditemukan`, readbackMatchesPost: true };
}

function verifyLocalStore({ workspace, text = '', files = [], namedStores = [], nonce = '' } = {}) {
  const format = declaredStoreFormat(text);
  const candidates = [];
  const push = (rel) => {
    const abs = path.isAbsolute(rel) ? path.resolve(rel) : path.resolve(workspace, rel);
    if (!(abs === workspace || abs.startsWith(workspace + path.sep))) return;
    if (fs.existsSync(abs) && !candidates.includes(abs)) candidates.push(abs);
  };
  for (const name of namedStores) push(name);
  if (!candidates.length) {
    for (const f of files) if (DATA_EXT.test(String(f.path || ''))) push(f.path);
  }
  if (!candidates.length) return { status: 'failed', reason: 'berkas penyimpanan lokal tidak ditemukan di workspace' };
  const failures = [];
  for (const abs of candidates) {
    let probe;
    try { probe = dataFileHasNonce(abs, format, nonce); } catch (err) { failures.push(`${path.relative(workspace, abs)}: ${err.message}`); continue; }
    if (probe.ok) {
      return {
        status: 'verified',
        reason: `read-back penyimpanan ${path.relative(workspace, abs).replace(/\\/g, '/')} menemukan penanda run`,
        path: path.relative(workspace, abs).replace(/\\/g, '/'),
        bytes: fs.statSync(abs).size,
        format,
        sqlite: probe.headerOk === true,
        readback: probe.readback,
        readbackMatchesPost: probe.readbackMatchesPost === true,
      };
    }
    if (probe.waiting) return { status: 'waiting', reason: probe.waiting };
    failures.push(`${path.relative(workspace, abs).replace(/\\/g, '/')}: ${probe.reason}`);
  }
  return { status: 'failed', reason: failures.join('; ') };
}

/* ----------------------------- Database cloud ---------------------------- */

async function verifyCloudStore({ text = '', nonce = '', allowNetwork = false, env = process.env, adapter = null } = {}) {
  const names = [...new Set([...String(text || '').matchAll(/\b([A-Z][A-Z0-9_]{3,})\b/g)].map((m) => m[1]))];
  const credentialEnv = adapter && Array.isArray(adapter.credentialEnv) ? adapter.credentialEnv : names;
  const available = credentialEnv.filter((name) => String(env[name] || '').trim());
  if (!adapter) return { status: 'waiting', reason: `adapter database cloud tidak tersedia; kredensial proyek (${credentialEnv.join(', ') || 'tidak dinyatakan'}) tidak dapat dipakai` };
  if (adapter.mock === true || adapter.real !== true) {
    return { status: 'waiting', reason: 'adapter database cloud berlabel MOCK — mock/stub tidak pernah dihitung sebagai database nyata' };
  }
  if (!credentialEnv.length) return { status: 'waiting', reason: 'nama environment kredensial proyek tidak dinyatakan requirement' };
  if (!available.length) return { status: 'waiting', reason: `kredensial proyek tidak tersedia di env lokal: ${credentialEnv.join(', ')}` };
  if (allowNetwork !== true || adapter.allowNetwork === false) return { status: 'waiting', reason: 'jaringan ke database cloud tidak diizinkan requirement (allowNetwork=false)' };
  const endpoint = String(adapter.endpoint || '');
  if (!endpoint) return { status: 'waiting', reason: 'endpoint database cloud tidak dinyatakan adapter/spec' };
  if (!String(text || '').includes(endpoint)) return { status: 'waiting', reason: `endpoint "${endpoint}" bukan endpoint proyek yang dinyatakan requirement` };
  try {
    await adapter.write({ nonce });
    const read = await adapter.read({ nonce });
    const dump = typeof read === 'string' ? read : JSON.stringify(read);
    if (!dump.includes(nonce)) return { status: 'failed', reason: 'read-back cloud tidak menemukan penanda run' };
    return { status: 'verified', reason: `write+read-back cloud nyata via ${endpoint}`, nonce };
  } catch (err) {
    return { status: 'waiting', reason: `write/read cloud gagal: ${String(err.message || err).slice(0, 160)}` };
  }
}

/* -------------------------- Dokumen / riset ------------------------------ */

function verifyDocument({ workspace, text = '', files = [], sourceRequired = false } = {}) {
  const docFiles = files.filter((f) => DOC_EXT.test(String(f.path || '')) && !CODE_EXT.test(String(f.path || '')));
  if (!docFiles.length) return { status: 'failed', reason: 'berkas dokumen/laporan nyata tidak ditemukan di workspace' };
  const failures = [];
  for (const f of docFiles) {
    const abs = path.resolve(workspace, f.path);
    if (!(abs === workspace || abs.startsWith(workspace + path.sep)) || !fs.existsSync(abs)) { failures.push(`${f.path}: tidak ada`); continue; }
    const stat = fs.statSync(abs);
    const ext = path.extname(abs).toLowerCase();
    if (['.pdf', '.docx', '.odt'].includes(ext)) {
      const head = Buffer.alloc(5);
      const fd = fs.openSync(abs, 'r');
      try { fs.readSync(fd, head, 0, 5, 0); } finally { fs.closeSync(fd); }
      const sigOk = ext === '.pdf' ? head.toString('latin1') === '%PDF-' : head.subarray(0, 2).toString('latin1') === 'PK';
      if (!sigOk) { failures.push(`${f.path}: header format dokumen tidak valid`); continue; }
      if (stat.size < 1024) { failures.push(`${f.path}: dokumen terlalu kecil/placeholder`); continue; }
      return { status: 'verified', reason: `dokumen biner nyata ${f.path} (${stat.size} byte)`, path: f.path, bytes: stat.size };
    }
    let content = '';
    try { content = fs.readFileSync(abs, 'utf8'); } catch { failures.push(`${f.path}: tidak terbaca`); continue; }
    const placeholders = findPlaceholders(content);
    if (placeholders.length) { failures.push(`${f.path}: placeholder ${placeholders.join(', ')}`); continue; }
    const words = content.split(/\s+/).filter(Boolean).length;
    if (stat.size < 200 || words < 30) { failures.push(`${f.path}: isi terlalu pendek (${words} kata) — bukan dokumen substantif`); continue; }
    if (sourceRequired && !/(?:https?:\/\/|sumber\s*:|referensi\s*:|daftar\s+pustaka|source\s*:)/i.test(content)) {
      failures.push(`${f.path}: requirement menuntut sumber, tetapi tidak ada sumber/referensi`);
      continue;
    }
    return { status: 'verified', reason: `dokumen substantif ${f.path} (${words} kata)`, path: f.path, bytes: stat.size, words, hasSources: sourceRequired };
  }
  return { status: 'failed', reason: failures.join('; ') };
}

/* ------------------------------ Visual ---------------------------------- */

function imageInfo(abs) {
  let buf;
  try { buf = fs.readFileSync(abs); } catch { return null; }
  if (buf.length < 24) return null;
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.subarray(0, 8).equals(pngSig) && buf.toString('ascii', 12, 16) === 'IHDR') {
    return { format: 'png', width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bytes: buf.length };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { format: 'jpeg', height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7), bytes: buf.length };
      }
      i += 2 + len;
    }
    return null;
  }
  if (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a') {
    return { format: 'gif', width: buf.readUInt16LE(6), height: buf.readUInt16LE(8), bytes: buf.length };
  }
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8X') {
      const w = 1 + buf.readUIntLE(24, 3);
      const h = 1 + buf.readUIntLE(27, 3);
      return { format: 'webp', width: w, height: h, bytes: buf.length };
    }
    return { format: 'webp', width: 0, height: 0, bytes: buf.length };
  }
  return null;
}

function verifyVisual({ workspace, files = [], screenshots = [], explicitScreenshot = false, text = '' } = {}) {
  const imageFiles = [];
  for (const f of files) {
    if (!IMAGE_EXT.test(String(f.path || ''))) continue;
    const abs = path.resolve(workspace, f.path);
    if (!(abs === workspace || abs.startsWith(workspace + path.sep)) || !fs.existsSync(abs)) continue;
    const info = imageInfo(abs);
    if (!info || !(info.width > 0 && info.height > 0)) continue;
    imageFiles.push({ path: String(f.path).replace(/\\/g, '/'), ...info });
  }
  const imageCandidate = files.some((f) => IMAGE_EXT.test(String(f.path || '')));
  if (!imageFiles.length) {
    return {
      status: 'failed',
      reason: imageCandidate
        ? 'berkas berekstensi gambar bukan gambar nyata (signature/dimensi tidak terbaca)'
        : 'file gambar/visual nyata (PNG/JPEG/WebP/GIF dengan dimensi) tidak ditemukan',
    };
  }
  if (explicitScreenshot) {
    const realScreens = (screenshots || []).filter((s) => s && s.width > 0 && s.height > 0);
    if (!realScreens.length) return { status: 'failed', reason: 'screenshot lokal eksplisit diminta, tetapi tidak ada PNG nyata dari tool screenshot' };
  }
  return { status: 'verified', reason: `artefak visual nyata ${imageFiles.map((i) => `${i.path} (${i.width}x${i.height})`).join(', ')}`, images: imageFiles };
}

function verifyFrontend({ workspace, files = [], text = '', declaredPaths = [] } = {}) {
  const codeFiles = files.filter((f) => CODE_EXT.test(String(f.path || '')));
  if (!codeFiles.length) return { status: 'failed', reason: 'file antarmuka nyata tidak ditemukan di workspace' };
  const failures = [];
  for (const f of codeFiles) {
    const abs = path.resolve(workspace, f.path);
    if (!(abs === workspace || abs.startsWith(workspace + path.sep)) || !fs.existsSync(abs)) continue;
    let content = '';
    try { content = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    const hasForm = /<form\b/i.test(content) || /createElement\(\s*['"]form['"]/i.test(content);
    const hasInputs = /<(?:input|textarea|select)\b/i.test(content);
    const postsToEndpoint = /fetch\s*\(\s*['"`][^'"`]*\/[^'"`]*['"`]/i.test(content)
      || /action\s*=\s*['"`][^'"`]*\/[^'"`]*['"`]/i.test(content)
      || /axios\.(?:post|put|patch)\s*\(/i.test(content)
      || /method\s*:\s*['"](?:POST|PUT|PATCH)['"]/i.test(content);
    const declaredLinked = !declaredPaths.length || declaredPaths.some((p) => content.includes(p));
    if (hasForm && hasInputs && postsToEndpoint && declaredLinked) {
      return { status: 'verified', reason: `antarmuka ${f.path} terhubung ke endpoint nyata`, path: f.path };
    }
  }
  failures.push('kontrol antarmuka (form + fetch/action) belum terhubung ke endpoint yang dinyatakan');
  return { status: 'failed', reason: failures.join('; ') };
}

/* ----------------------------- Otomasi/skrip ------------------------------ */

function workspaceMap(workspace) {
  const map = new Map();
  const skip = new Set(['node_modules', '.git', 'data']);
  const walk = (dir, depth) => {
    if (depth > 3) return;
    let items;
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const item of items) {
      if (skip.has(item.name)) continue;
      const full = path.join(dir, item.name);
      if (item.isDirectory()) { walk(full, depth + 1); continue; }
      try {
        const st = fs.statSync(full);
        if (!st.size) continue;
        map.set(path.relative(workspace, full).replace(/\\/g, '/'), { size: st.size, mtimeMs: st.mtimeMs });
      } catch { /* abaikan */ }
    }
  };
  walk(workspace, 0);
  return map;
}

function extractAutomationCommand(text) {
  const s = String(text || '');
  const patterns = [
    /(?:jalankan|eksekusi|run|perintah|command)\s*[:=]?\s*`([^`\n]{3,300})`/i,
    /(?:jalankan|eksekusi|perintah|command)\s*[:=]\s*([^\n`]{3,220})/i,
    /`((?:node|npm|npx|python|py|bash|sh|pwsh|powershell|cmd|deno|ruby|php|go|cargo|make|java)\b[^`\n]{0,300})`/i,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m && String(m[1]).trim().length >= 3) return String(m[1]).trim();
  }
  return null;
}

function verifyAutomation({ workspace, text = '', nonce = '', allowShell = false } = {}) {
  const command = extractAutomationCommand(text);
  if (!command) return { status: 'failed', reason: 'perintah otomasi yang wajib dijalankan tidak dinyatakan requirement/doneCriteria' };
  if (allowShell !== true) return { status: 'failed', reason: 'izin shell (allowShell) tidak aktif; perintah otomasi tidak dapat dijalankan verifikasi' };
  const before = workspaceMap(workspace);
  const started = Date.now();
  const proc = spawnSync(command, {
    cwd: workspace,
    shell: true,
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, AO_RUN_NONCE: nonce, AO_RUN_ID: nonce },
  });
  const after = workspaceMap(workspace);
  const changed = [...after.entries()].filter(([rel, meta]) => {
    const prev = before.get(rel);
    return !prev || prev.size !== meta.size || prev.mtimeMs !== meta.mtimeMs;
  }).map(([rel]) => rel).slice(0, 8);
  const output = `${proc.stdout || ''}${proc.stderr || ''}`.trim();
  const proof = { command, exitCode: proc.status, output: output.slice(0, 1500), changed, ms: Date.now() - started };
  if (proc.error) return { status: 'failed', reason: `perintah otomasi gagal dijalankan: ${proc.error.message}`, proof };
  if (proc.status !== 0) return { status: 'failed', reason: `perintah otomasi exit code ${proc.status}`, proof };
  if (!output) return { status: 'failed', reason: 'perintah otomasi tidak menghasilkan output nyata', proof };
  if (!changed.length && !output.includes(nonce)) {
    return { status: 'failed', reason: 'efek nyata perintah otomasi tidak terbukti (tidak ada file berubah/output penanda run)', proof };
  }
  return { status: 'verified', reason: `perintah otomasi dijalankan verifikasi (exit 0, ${changed.length} file berubah)`, proof };
}

/* ------------------------------- QA/verifikasi ----------------------------- */

function verifyQaEvidence({ task = {}, productionTasks = [], qaNote = '', qaResult = '' } = {}) {
  const withEvidence = productionTasks.filter((t) => t && t.status === 'done'
    && ((t.review?.evidence?.required === true && t.review.evidence.ok === true)
      || t.review?.evidence?.status === 'verified'));
  if (!productionTasks.length) {
    return { status: 'waiting', reason: 'tidak ada tugas produksi yang dapat diperiksa; laporan QA belum menunjuk bukti nyata' };
  }
  if (withEvidence.length !== productionTasks.length) {
    const missing = productionTasks.filter((t) => !withEvidence.includes(t)).map((t) => t.title || t.id);
    return { status: 'failed', reason: `bukti tugas produksi belum lengkap: ${missing.join(', ')}` };
  }
  const checked = withEvidence.map((t) => ({
    taskId: t.id,
    runId: t.review?.evidence?.binding?.runId || t.runId || null,
    runGeneration: t.review?.evidence?.binding?.runGeneration ?? t.runGeneration ?? null,
    artifacts: (t.review?.evidence?.binding?.artifacts || []).map((a) => ({ path: a.path, hash: a.hash, bytes: a.bytes })),
    types: t.review?.evidence?.types || [],
  }));
  const hashes = checked.flatMap((c) => c.artifacts.map((a) => a.hash)).filter(Boolean);
  const report = `${qaNote}\n${qaResult}`;
  const citesArtifact = !hashes.length || hashes.some((h) => report.includes(String(h).slice(0, 12)));
  const citesTask = checked.some((c) => report.includes(c.taskId));
  // Laporan model TIDAK wajib menyebut ID (QA offline/laptop tetap fail-closed),
  // tetapi bukti yang diperiksa DIKUNCI oleh sistem: id tugas, run, hash artefak.
  return {
    status: 'verified',
    reason: `QA memeriksa ${checked.length} tugas produksi (run+hash tercatat)`,
    checked,
    citesTask,
    citesArtifact,
  };
}

module.exports = {
  TYPE,
  hashText,
  sha256File,
  findPlaceholders,
  criteriaOf,
  criteriaIsGeneric,
  extractNamedStores,
  declaredStoreFormat,
  extractDeclaredPaths,
  classifyTaskEvidence,
  apiPlanFrom,
  httpRequest,
  verifyApi,
  verifyLocalStore,
  verifyCloudStore,
  verifyDocument,
  verifyVisual,
  verifyFrontend,
  verifyAutomation,
  extractAutomationCommand,
  verifyQaEvidence,
  imageInfo,
  isLocalUrl,
};
