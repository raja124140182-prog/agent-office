const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');

async function test(name, fn) {
  try {
    await fn();
    console.log('OK  -', name);
  } catch (err) {
    console.error('FAIL-', name);
    console.error(err && err.stack || err);
    process.exitCode = 1;
  }
}

function mkTmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ao-state-test-'));
}

async function main() {
  const { StateStore } = require('../lib/store');

  await test('lock: instance kedua dengan DATA_DIR sama ditolak dengan pesan PID', async () => {
    const dir = mkTmp();
    const store1 = new StateStore({ dataDir: dir, workspace: path.join(dir, 'ws') });
    const res1 = store1.acquireLock();
    assert.equal(res1.ok, true);
    assert.equal(res1.lock.pid, process.pid);

    // Simulasikan instance kedua: lock file menunjuk ke PID yang masih hidup (spawn child)
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true });
    try {
      // Tulis lock seolah milik child (PID hidup, bukan PID kita)
      fs.writeFileSync(path.join(dir, 'agent-office.lock'), JSON.stringify({ pid: child.pid, startedAt: new Date().toISOString() }), 'utf8');
      // store2 harus ditolak
      const store2 = new StateStore({ dataDir: dir, workspace: path.join(dir, 'ws2') });
      let err = null;
      try {
        store2.acquireLock();
      } catch (e) {
        err = e;
      }
      assert.ok(err, 'harus throw');
      assert.equal(err.code, 'LOCK_HELD');
      assert.match(err.message, new RegExp(`PID ${child.pid}`));
      assert.match(err.message, /agent-office\.lock/);
    } finally {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      try { store1.releaseLock(); } catch { /* ignore */ }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await test('lock: lock basi (PID mati) boleh diambil alih', async () => {
    const dir = mkTmp();
    // PID pasti mati: pakai PID sangat besar yang tidak ada
    const deadPid = 99999999;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'agent-office.lock'), JSON.stringify({ pid: deadPid, startedAt: new Date().toISOString() }), 'utf8');
    const store = new StateStore({ dataDir: dir, workspace: path.join(dir, 'ws') });
    const res = store.acquireLock();
    assert.equal(res.ok, true);
    assert.equal(res.lock.pid, process.pid);
    const lock = JSON.parse(fs.readFileSync(path.join(dir, 'agent-office.lock'), 'utf8'));
    assert.equal(lock.pid, process.pid);
    store.releaseLock();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await test('saveNow: simulasi rename gagal EPERM sekali -> retry berhasil dan state utuh', async () => {
    const dir = mkTmp();
    const store = new StateStore({ dataDir: dir, workspace: path.join(dir, 'ws') });
    store.acquireLock();
    store.state = store.defaultState();
    store.state._seq = 42;

    const realRename = fs.renameSync;
    let failCount = 0;
    fs.renameSync = (from, to) => {
      if (failCount === 0 && String(to).endsWith('state.json')) {
        failCount++;
        const e = new Error('simulated EPERM');
        e.code = 'EPERM';
        throw e;
      }
      return realRename.call(fs, from, to);
    };

    try {
      const result = store.saveNow({ forceRotate: true });
      assert.equal(result.ok, true);
      assert.ok(result.attempts >= 1);
      assert.equal(failCount, 1, 'EPERM harus terjadi sekali');
      // State utuh
      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
      assert.equal(saved._seq, 42);
      assert.equal(store.getSaveStatus().lastSaveOk, true);
      assert.equal(store.getSaveStatus().consecutiveFailures, 0);
    } finally {
      fs.renameSync = realRename;
      try { store.releaseLock(); } catch {}
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await test('saveNow: kegagalan beruntun terlihat di status', async () => {
    const dir = mkTmp();
    const store = new StateStore({ dataDir: dir, workspace: path.join(dir, 'ws') });
    store.state = store.defaultState();
    const realRename = fs.renameSync;
    // Paksa gagal rename agar retry habis (EPERM retryable)
    fs.renameSync = () => { const e = new Error('EPERM terus'); e.code = 'EPERM'; throw e; };
    try {
      const result = store.saveNow({ forceRotate: true, maxRetries: 1 });
      assert.equal(result.ok, false);
      const st = store.getSaveStatus();
      assert.equal(st.lastSaveOk, false);
      assert.ok(st.consecutiveFailures >= 1);
      assert.equal(st.lastError.code, 'EPERM');
      assert.ok(String(st.lastError.message).includes('EPERM'));
    } finally {
      fs.renameSync = realRename;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await test('backup tidak berotasi pada save beruntun dalam 5 menit', async () => {
    const dir = mkTmp();
    const store = new StateStore({ dataDir: dir, workspace: path.join(dir, 'ws') });
    store.state = store.defaultState();

    // Save awal (membuat state.json). Lalu force rotate sekali (simulasi startup berikutnya)
    const r0 = store.saveNow({ forceRotate: false });
    assert.equal(r0.ok, true);
    const r1 = store.saveNow({ forceRotate: true }); // force rotate saat startup/load
    assert.equal(r1.ok, true);
    const bak1 = path.join(dir, 'state.json.bak1');
    assert.ok(fs.existsSync(bak1), 'bak1 harus ada setelah force rotate');
    const stat1 = fs.statSync(bak1);

    // Save beruntun tanpa forceRotate - tidak boleh rotasi
    store.state._seq = 100;
    const r2 = store.saveNow();
    assert.equal(r2.ok, true);
    store.state._seq = 101;
    const r3 = store.saveNow();
    assert.equal(r3.ok, true);

    const stat2 = fs.statSync(bak1);
    assert.equal(stat2.mtimeMs, stat1.mtimeMs, 'bak1 mtime tidak boleh berubah (tidak dirotasi)');
    // Pastikan isi state.json tetap update
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    assert.equal(saved._seq, 101);

    const status = store.getSaveStatus();
    assert.ok(status.lastBackupRotateAt > 0);
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
