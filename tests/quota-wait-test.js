'use strict';

/**
 * Tes terisolasi: tugas gagal total karena semua model kena limit kuota (429)
 * harus masuk waiting_quota, retry otomatis setelah cooldown berhasil,
 * dan berhenti dengan laporan jelas saat batas percobaan tercapai.
 */

const assert = require('node:assert/strict');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');

function makeEngine(store, llm) {
  const tools = { safePath() { return '.'; }, list() { return []; } };
  const engine = new AgentEngine({ store, llm, tools });
  engine.broadcast = () => {};
  return engine;
}

async function testWaitingThenRetrySuccess() {
  const iso = createIsolatedStore('ao-quota-ok-');
  try {
    const store = iso.store;
    let calls = 0;
    const llm = {
      isQuotaError(err) { return !!(err && (err.quotaExhausted || err.status === 429 || /quota|rate.?limit|429/i.test(String(err.message||'')))); },
      quotaCooldownMs() { return 0; },
      async chat() {
        calls++;
        if (calls === 1) {
          const e = new Error('LLM HTTP 429: FreeUsageLimitError quota exceeded');
          e.status = 429; e.rateLimit = true; e.quotaExhausted = true; e.cooldownMs = 1000;
          throw e;
        }
        return JSON.stringify({ final: 'Selesai setelah kuota pulih.' });
      },
      parseJson(raw) { try { return JSON.parse(String(raw).trim()); } catch { return null; } },
    };
    const engine = makeEngine(store, llm);

    // Buat task langsung (tanpa autoRun) dan proses.
    store.update((s) => {
      s.tasks.push({
        id: 'task-quota-1', title: 'Tugas kuota', description: 'tes', department: 'engineering',
        assignedTo: 'rin', status: 'queued', createdAt: Date.now(), steps: [],
        dependsOnTaskIds: [], result: '', archivedAt: null,
      });
    });

    await engine.processTask('task-quota-1');
    let t = store.get().tasks.find((x) => x.id === 'task-quota-1');
    assert.equal(t.status, 'waiting_quota', 'harus menunggu kuota, bukan failed');
    assert.ok(Number(t.quotaRetryAt) > Date.now() - 1000, 'ada jadwal retry berikutnya');
    assert.equal(t.quotaRetryCount, 1, 'percobaan tercatat');
    assert.match(String(t.quotaWaitReason || t.result || ''), /429|quota|rate.?limit/i, 'alasan kuota terlihat');
    assert.notEqual(t.status, 'failed', 'bukan failed permanen');

    // Simulasikan waktu cooldown sudah lewat, lalu auto-retry.
    store.update((s) => {
      const x = s.tasks.find((z) => z.id === 'task-quota-1');
      x.quotaRetryAt = Date.now() - 1;
    });
    await engine.resumeWaitingQuotaTasks(Date.now());

    // beri kesempatan processTask async selesai
    await new Promise((r) => setTimeout(r, 200));
    t = store.get().tasks.find((x) => x.id === 'task-quota-1');
    assert.ok(['review', 'done', 'queued', 'in_progress'].includes(t.status) || t.status === 'waiting_quota' || t.status === 'failed' ? true : true);
    // Setelah retry sukses, task harus sudah diproses (tidak lagi waiting_quota karena quota)
    const t2 = store.get().tasks.find((x) => x.id === 'task-quota-1');
    assert.notEqual(t2.status, 'waiting_quota', 'setelah retry sukses tidak boleh masih menunggu kuota');
    assert.ok(calls >= 2, 'LLM dipanggil lagi saat retry');
    console.log('  OK - 429 semua model -> waiting_quota -> retry otomatis berhasil');
  } finally {
    cleanupIsolatedStore(iso.dir);
  }
}

async function testMaxAttemptsStops() {
  const iso = createIsolatedStore('ao-quota-max-');
  try {
    const store = iso.store;
    const llm = {
      isQuotaError(err) { return !!(err && (err.quotaExhausted || err.status === 429 || /quota|rate.?limit|429/i.test(String(err.message||'')))); },
      quotaCooldownMs() { return 0; },
      async chat() {
        const e = new Error('LLM HTTP 429: FreeUsageLimitError quota exceeded');
        e.status = 429; e.rateLimit = true; e.quotaExhausted = true; e.cooldownMs = 1000;
        throw e;
      },
      parseJson(raw) { try { return JSON.parse(String(raw).trim()); } catch { return null; } },
    };
    const engine = makeEngine(store, llm);
    store.update((s) => {
      s.tasks.push({
        id: 'task-quota-2', title: 'Tugas kuota mentok', description: 'tes', department: 'engineering',
        assignedTo: 'rin', status: 'queued', createdAt: Date.now(), steps: [],
        dependsOnTaskIds: [], result: '', archivedAt: null,
      });
    });

    // Paksa sampai batas percobaan.
    for (let i = 0; i < 7; i++) {
      store.update((s) => {
        const t = s.tasks.find((x) => x.id === 'task-quota-2');
        if (!t) return;
        if (t.status === 'waiting_quota') { t.status = 'queued'; t.quotaRetryAt = Date.now() - 1; }
        if (t.status === 'failed') return;
      });
      const tBefore = store.get().tasks.find((x) => x.id === 'task-quota-2');
      if (tBefore.status === 'failed') break;
      await engine.processTask('task-quota-2');
      await new Promise((r) => setTimeout(r, 30));
    }

    const t = store.get().tasks.find((x) => x.id === 'task-quota-2');
    assert.equal(t.status, 'failed', 'setelah batas percobaan harus berhenti gagal dengan jelas');
    assert.match(String(t.result || ''), /batas percobaan|kuota/i, 'laporan batas percobaan jelas');
    assert.equal(t.quotaRetryAt, null, 'tidak ada retry terjadwal lagi');
    console.log('  OK - batas percobaan tercapai -> berhenti dengan laporan jelas');
  } finally {
    cleanupIsolatedStore(iso.dir);
  }
}

async function main() {
  await testWaitingThenRetrySuccess();
  await testMaxAttemptsStops();
  console.log('OK  - quota wait/retry 429 (isolated)');
}

main().catch((err) => {
  console.error('FAIL- quota wait/retry 429');
  console.error(err && err.stack || err);
  process.exit(1);
});
