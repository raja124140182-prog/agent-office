'use strict';
/**
 * Tes pop-up laporan gaya dialog RPG:
 * (a) pemilih ruangan menyaring (cocok tampil, tidak cocok tidak, mati
 *     tidak, semua tampil; ruangan tujuan laporan juga dihitung),
 * (b) antrean tidak menumpuk (satu tampil, sisanya menunggu, tanpa duplikat),
 * (c) ekspresi sesuai jenis laporan (selesai bangga, gagal/eskalasi khawatir,
 *     QA setuju senang, QA menolak tegas),
 * (d) kejadian lama saat halaman dimuat tidak memicu pop-up,
 * (e) potret dari portrait sheet + badge emosi.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { StateStore } = require('../lib/store');
const Office = require('../public/office.js');
const P = Office._popup;

async function test(name, fn) {
  try { await fn(); console.log('OK  -', name); }
  catch (err) { console.error('FAIL-', name); console.error(err && err.stack || err); process.exitCode = 1; }
}

function makeAgents() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-popup-'));
  const store = new StateStore({ dataDir: path.join(root, 'data'), workspace: path.join(root, 'workspace'), root });
  store.load();
  const s = store.get();
  return { agents: s.agents, departments: s.departments };
}

async function main() {
  const { agents, departments } = makeAgents();
  const byId = (id) => agents.find((a) => a.id === id);

  await test('(a) ruangan agen: pekerja di ruang divisi, kepala di pimpinan', async () => {
    assert.equal(P.roomOfAgent(byId('rin')), 'engineering');
    assert.equal(P.roomOfAgent(byId('muse')), 'design');
    assert.equal(P.roomOfAgent(byId('kai')), 'leadership');
    assert.equal(P.roomOfAgent(byId('nova')), 'leadership');
    assert.equal(P.roomOfAgent(byId('lumen')), 'qa');
    assert.deepEqual(P.POPUP_ROOMS, ['off', 'all', 'leadership', 'engineering', 'research', 'design', 'ops', 'qa', 'lounge']);
  });

  await test('(a) pemilih ruangan menyaring pop-up', async () => {
    // Rin (engineering) selesai -> melapor ke Kai (leadership)
    const prev = new Map([['t1', 'in_progress']]);
    const prevReview = new Map([['t1', '']]);
    const [ev] = P.detectReportEvents(prev, prevReview,
      [{ id: 't1', title: 'Implementasi HTML', status: 'done', assignedTo: 'rin' }], agents, departments);
    assert.ok(ev, 'kejadian selesai terdeteksi');
    assert.equal(ev.roomId, 'engineering');
    assert.equal(ev.destRoomId, 'leadership');
    assert.equal(ev.destName, 'Kai');
    assert.equal(P.shouldShowReport(ev, 'engineering'), true, 'ruangan pelapor cocok -> tampil');
    assert.equal(P.shouldShowReport(ev, 'leadership'), true, 'ruangan tujuan cocok -> tampil');
    assert.equal(P.shouldShowReport(ev, 'design'), false, 'ruangan lain -> tidak tampil');
    assert.equal(P.shouldShowReport(ev, 'off'), false, 'mati -> tidak tampil');
    assert.equal(P.shouldShowReport(ev, 'all'), true, 'semua -> tampil');
    assert.equal(P.shouldShowReport(ev, ''), false);
    assert.equal(P.shouldShowReport(null, 'all'), false);
  });

  await test('(b) antrean: satu tampil, sisanya menunggu, tanpa duplikat', async () => {
    const q = P.createReportQueue();
    const mk = (taskId, kind) => ({ taskId, kind, roomId: 'engineering', destRoomId: 'leadership' });
    assert.equal(q.enqueue([mk('a', 'done')]).taskId, 'a');
    assert.equal(q.enqueue([mk('b', 'done'), mk('c', 'failed')]).taskId, 'a', 'yang tampil tidak tertimpa');
    assert.equal(q.waitingCount(), 2);
    q.enqueue([mk('b', 'done')]); // duplikat antrean
    q.enqueue([mk('a', 'done')]); // duplikat yang sedang tampil
    assert.equal(q.waitingCount(), 2, 'duplikat tidak masuk antrean');
    assert.equal(q.next().taskId, 'b');
    assert.equal(q.next().taskId, 'c');
    assert.equal(q.next(), null);
    assert.equal(q.waitingCount(), 0);
    // Ganti ruangan: yang tidak cocok dibuang dari antrean & layar
    q.enqueue([mk('d', 'done'), { taskId: 'e', kind: 'done', roomId: 'design', destRoomId: 'leadership' }]);
    assert.equal(q.current().taskId, 'd');
    assert.equal(q.retain('design').taskId, 'e', 'current tidak cocok -> lanjut yang cocok');
    assert.equal(q.retain('off'), null, 'mati -> kosong');
    q.enqueue([mk('f', 'done')]);
    q.clear();
    assert.equal(q.current(), null);
    assert.equal(q.waitingCount(), 0);
  });

  await test('(c) ekspresi sesuai jenis laporan', async () => {
    assert.equal(P.expressionFor('done'), 'proud');
    assert.equal(P.expressionFor('failed'), 'worried');
    assert.equal(P.expressionFor('escalated'), 'worried');
    assert.equal(P.expressionFor('qa-approved'), 'happy');
    assert.equal(P.expressionFor('qa-rejected'), 'stern');

    const prev = new Map([['g1', 'in_progress'], ['g2', 'review'], ['g3', 'in_progress'], ['g4', 'review']]);
    const prevReview = new Map([['g1', ''], ['g2', ''], ['g3', ''], ['g4', '']]);
    const events = P.detectReportEvents(prev, prevReview, [
      { id: 'g1', title: 'A', status: 'failed', assignedTo: 'dev', blockedReason: 'build error' },
      { id: 'g2', title: 'B', status: 'escalated', assignedTo: 'muse', review: { reviewer: 'aegis', approved: false, note: 'kurang lengkap', at: 2 } },
      { id: 'g3', title: 'C', status: 'done', assignedTo: 'kai', review: { reviewer: 'aegis', approved: true, note: 'rapi', at: 3 } },
      { id: 'g4', title: 'D', status: 'review', assignedTo: 'rex', review: { reviewer: 'lumen', approved: true, note: 'lolos', at: 4 } },
    ], agents, departments);
    const byKind = Object.fromEntries(events.map((e) => [`${e.taskId}:${e.kind}`, e]));
    assert.equal(byKind['g1:failed'].expression, 'worried');
    assert.match(byKind['g1:failed'].text, /gagal/);
    assert.equal(byKind['g2:qa-rejected'].expression, 'stern');
    assert.equal(byKind['g2:qa-rejected'].agentId, 'aegis');
    assert.equal(byKind['g2:qa-rejected'].roomId, 'leadership');
    assert.equal(byKind['g2:qa-rejected'].destRoomId, 'design', 'tujuan QA = ruangan penulis');
    assert.equal(byKind['g2:escalated'].expression, 'worried');
    assert.equal(byKind['g3:qa-approved'].expression, 'happy');
    assert.equal(byKind['g3:done'].expression, 'proud');
    assert.equal(byKind['g3:done'].destName, 'Nova', 'kepala divisi melapor ke Nova');
    assert.equal(byKind['g4:qa-approved'].agentId, 'lumen');
    assert.equal(byKind['g4:qa-approved'].roomId, 'qa');
  });

  await test('(d) kejadian lama saat halaman dimuat tidak memicu pop-up', async () => {
    // Tugas yang sudah done/failed + review lama sejak awal: tanpa transisi.
    const tasks = [
      { id: 'old1', title: 'Lama selesai', status: 'done', assignedTo: 'rin', review: { reviewer: 'aegis', approved: true, note: 'ok', at: 1 } },
      { id: 'old2', title: 'Lama gagal', status: 'failed', assignedTo: 'dev' },
      { id: 'old3', title: 'Lama eskalasi', status: 'escalated', assignedTo: 'muse' },
    ];
    // Keadaan sebelumnya = keadaan saat muat pertama (seperti onStateTransitions).
    const prev = new Map(tasks.map((t) => [t.id, t.status]));
    const prevReview = new Map(tasks.map((t) => [t.id, P.reviewSignature(t)]));
    assert.deepEqual(P.detectReportEvents(prev, prevReview, tasks, agents, departments), []);
    // Tugas baru yang langsung muncul sudah done (belum pernah terlihat) juga tidak memicu.
    assert.deepEqual(P.detectReportEvents(new Map(), new Map(), tasks, agents, departments), []);
    // Lewat setState: muat pertama tidak memanggil handler, transisi berikutnya memanggil.
    const seen = [];
    Office.setReportHandler((evs) => seen.push(...evs));
    const base = { agents, departments, tasks: [{ id: 'live1', title: 'Live', status: 'in_progress', assignedTo: 'rin' }] };
    Office.setState(base);
    assert.equal(seen.length, 0, 'muat pertama tidak memicu');
    Office.setState({ agents, departments, tasks: [{ id: 'live1', title: 'Live', status: 'done', assignedTo: 'rin' }] });
    assert.equal(seen.length, 1, 'transisi baru memicu satu pop-up');
    assert.equal(seen[0].kind, 'done');
    Office.setState({ agents, departments, tasks: [{ id: 'live1', title: 'Live', status: 'done', assignedTo: 'rin' }] });
    assert.equal(seen.length, 1, 'status sama tidak memicu ulang');
    Office.setReportHandler(null);
  });

  await test('(e) potret dari portrait sheet + badge emosi tiap ekspresi', async () => {
    for (const expression of ['proud', 'happy', 'stern', 'worried']) {
      const calls = [];
      const gradient = { addColorStop: () => {} };
      const stubCtx = new Proxy({}, {
        get(target, prop) {
          if (prop in target) return target[prop];
          return (...args) => { calls.push([prop, ...args]); return gradient; };
        },
        set(target, prop, value) { target[prop] = value; return true; },
      });
      stubCtx.measureText = () => ({ width: 10 });
      const canvasStub = { width: 288, height: 360, getContext: () => stubCtx };
      assert.equal(Office.drawPortrait(canvasStub, byId('rin'), expression), true, `potret ${expression}`);
      const badge = P.EMOTION_BADGES[expression];
      assert.ok(badge && badge.symbol, `badge emosi ${expression}`);
      assert.ok(calls.some((c) => c[0] === 'fillText' && c[1] === badge.symbol), `badge ${expression} tergambar`);
    }
    // Pemetaan potret agen konsisten: rin indeks 7 -> sheet 0 sel (1,2).
    const rinAsset = Office._assets.assetFor('rin');
    assert.deepEqual(
      [rinAsset.portrait.sheet, rinAsset.portrait.col, rinAsset.portrait.row], [0, 1, 2]);
    assert.equal(Office.drawPortrait(null, byId('rin'), 'proud'), false);
    assert.equal(Office.drawPortrait({ width: 10, height: 10, getContext: () => null }, byId('rin'), 'proud'), false);
  });
}

main().then(() => {
  if (!process.exitCode) console.log('OK  - pop-up laporan: semua kasus lulus');
});
