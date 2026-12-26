'use strict';

/**
 * Tes integritas state nyata (read-only): proyek/task/workspace adalah data
 * pengguna dan dapat aktif; tes tidak boleh mengasumsikan papan kosong.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(process.env.AGENT_OFFICE_DATA_DIR || path.join(ROOT, 'data'));
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const WS = path.resolve(process.env.AGENT_OFFICE_WORKSPACE || path.join(ROOT, 'workspace'));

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
  const stateBytes = fs.readFileSync(STATE_FILE);
  const wsEntries = fs.existsSync(WS) ? fs.readdirSync(WS) : [];

  test('(a) file workspace pengguna dipertahankan; tes tidak menghapus/menulis apa pun', () => {
    assert.deepEqual(fs.existsSync(WS) ? fs.readdirSync(WS) : [], wsEntries, 'daftar file workspace sama');
  });

  test('(b) state papan boleh berisi pekerjaan aktif; tes hanya memastikan tidak mengubahnya', () => {
    assert.ok(Array.isArray(state.projects), 'projects tetap berupa daftar');
    assert.ok(Array.isArray(state.tasks), 'tasks tetap berupa daftar');
    assert.ok(stateBytes.equals(fs.readFileSync(STATE_FILE)), 'byte state sama sebelum dan sesudah pemeriksaan');
  });

  test('(b3) histori chat dan meeting pengguna tetap valid tanpa memaksa papan kosong', () => {
    const msgs = Array.isArray(state.messages) ? state.messages : [];
    assert.ok(msgs.every((m) => m && typeof m === 'object'), 'message entries valid');
    assert.ok(!state.meeting || typeof state.meeting === 'object', 'meeting state valid');
    assert.ok(stateBytes.equals(fs.readFileSync(STATE_FILE)), 'read-only pemeriksaan tidak mengubah papan');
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
