'use strict';

/**
 * Tes PEMBERSIHAN NYATA (read-only, tidak mengubah apa pun):
 *  (a) workspace proyek bersih: tidak ada file proyek lama (web Studio lama,
 *      game, aset, contacts.db, node_modules proyek) yang tertinggal.
 *  (b) papan kosong total: 0 proyek, 0 tugas (tidak ada sisa Studio / STUCK /
 *      WAITING_CONFIRM).
 *  (c) data inti TIDAK terhapus/diubah: agen, departemen, floors, skills,
 *      settings & mapping model tetap utuh.
 *
 * Catatan: `data/` dan `workspace/` di-gitignore. Pada clone baru (belum ada
 * data/state.json) tes ini melaporkan SKIP, bukan gagal.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(process.env.AGENT_OFFICE_DATA_DIR || path.join(ROOT, 'data'));
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const WS = path.resolve(process.env.AGENT_OFFICE_WORKSPACE || path.join(ROOT, 'workspace'));

const OLD_ARTIFACTS = [
  'index.html', 'server.js', 'package.json', 'package-lock.json', 'contacts.db',
  'server.log', 'server-run.log', 'game', 'assets', 'docs', 'screenshots',
  'leadership-3d', 'leadership-3d-new', 'aegis-rig-sample', 'node_modules',
  'video-kesatria-pedang-ganda.html', 'storyboard_kesatria.md',
  'rencana-game-creature-collection.md',
];

let pass = 0, fail = 0;
function test(name, fn) {
  try {
    fn();
    pass++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    fail++;
    console.log(`  FAIL  ${name}\n        ↳ ${err.message}`);
  }
}

function main() {
  console.log('=== TES PEMBERSIHAN WORKSPACE & PAPAN TUGAS (READ-ONLY) ===');

  if (!fs.existsSync(STATE_FILE)) {
    console.log('  SKIP  data/state.json belum ada (clone baru / data belum dibuat) — tidak ada yang diperiksa.');
    console.log('\n=== HASIL: 0/0 lulus (SKIP) ===');
    return;
  }

  const state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  const wsEntries = fs.existsSync(WS) ? fs.readdirSync(WS) : [];

  test('(a) workspace bersih: tidak ada file proyek lama yang tertinggal', () => {
    const found = OLD_ARTIFACTS.filter((n) => wsEntries.includes(n));
    assert.deepEqual(found, [], `file/folder proyek lama masih ada di workspace: ${found.join(', ')}`);
    // Tidak ada sisa aset gambar game/notulensi lama.
    const leftovers = wsEntries.filter((n) => /^(aset-|monster-|naga|kesatria|frame_|notulensi-|hero\.|portfolio-|gambar-|aegis_reference)/i.test(n));
    assert.deepEqual(leftovers, [], `sisa aset lama masih ada: ${leftovers.join(', ')}`);
    // Total entri workspace harus 0 (workspace bersih total).
    assert.equal(wsEntries.length, 0, `workspace harus kosong, aktual: ${wsEntries.length} entri (${wsEntries.slice(0, 10).join(', ')})`);
  });

  test('(b) papan kosong total: 0 proyek, 0 tugas, tidak ada STUCK/WAITING_CONFIRM', () => {
    const projects = Array.isArray(state.projects) ? state.projects : [];
    assert.equal(projects.length, 0, `papan harus 0 proyek, aktual: ${projects.length} (${projects.map((p) => p.title).join(' | ')})`);
    const tasks = Array.isArray(state.tasks) ? state.tasks : [];
    assert.equal(tasks.length, 0, `papan tugas harus 0 tugas, aktual: ${tasks.length} tugas`);
    const stuck = projects.filter((p) => p.stuck || p.status === 'stuck');
    assert.deepEqual(stuck, [], 'tidak boleh ada proyek STUCK tertinggal');
    const waiting = projects.filter((p) => p.status === 'waiting_confirm');
    assert.deepEqual(waiting, [], 'tidak boleh ada proyek WAITING_CONFIRM tertinggal');
  });

  test('(b3) chat & aktivitas lama dibersihkan, meeting tidak aktif', () => {
    const msgs = Array.isArray(state.messages) ? state.messages : [];
    assert.ok(msgs.length <= 1, `messages harus bersih (maks 1 pesan sambutan), aktual: ${msgs.length}`);
    assert.ok(msgs.every((m) => !m.taskId), 'tidak ada chat tugas lama tertinggal');
    assert.equal((state.activities || []).length, 0, 'activities harus kosong');
    assert.ok(!state.meeting || state.meeting.status !== 'active', 'meeting tidak boleh aktif');
  });

  test('(c) data inti TIDAK terhapus: agen, departemen, floors, skills, settings, mapping model utuh', () => {
    assert.equal((state.agents || []).length, 27, 'jumlah agen harus tetap 27');
    const depts = Object.keys(state.departments || {});
    for (const d of ['brain', 'engineering', 'research', 'design', 'ops', 'qa']) {
      assert.ok(depts.includes(d), `departemen ${d} harus tetap ada`);
    }
    for (const f of ['leadership', 'engineering', 'research', 'design', 'ops', 'qa']) {
      assert.ok(state.floors && state.floors[f], `floor ${f} harus tetap ada`);
    }
    assert.ok((state.skills || []).length >= 12, 'skills default harus tetap ada (>=12)');
    assert.ok(state.settings && state.settings.model, 'settings.model harus tetap ada');
    assert.equal(state.settings.llmProvider, 'openai', 'provider LLM tidak boleh berubah');
    assert.equal(state.settings.maxConcurrentTasks, 2, 'maxConcurrentTasks tetap 2');
    // Mapping model per agen tidak boleh berubah/terhapus.
    const withModel = (state.agents || []).filter((a) => a.model);
    assert.ok(withModel.length >= 20, 'mapping model per agen tetap utuh, aktual: ' + withModel.length);
    const nova = state.agents.find((a) => a.id === 'nova');
    assert.ok(nova && nova.model, 'model Nova tetap tersimpan');
    // Semua agen idle (tidak ada status menggantung setelah pembersihan).
    const busy = (state.agents || []).filter((a) => ['working', 'chatting'].includes(a.status));
    assert.deepEqual(busy.map((a) => a.id), [], 'tidak boleh ada agen berstatus bekerja/chatting menggantung');
  });

  console.log(`\n=== HASIL: ${pass}/${pass + fail} lulus ===`);
  if (fail) process.exitCode = 1;
}

main();
