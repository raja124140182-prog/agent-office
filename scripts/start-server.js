const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const dataDir = process.env.AGENT_OFFICE_DATA_DIR
  ? path.resolve(process.env.AGENT_OFFICE_DATA_DIR)
  : path.join(root, 'data');
const lockFile = path.join(dataDir, 'agent-office.lock');
const outLog = path.join(dataDir, 'server.out.log');
const errLog = path.join(dataDir, 'server.err.log');

function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (e) { return e && e.code === 'EPERM'; }
}

fs.mkdirSync(dataDir, { recursive: true });
if (fs.existsSync(lockFile)) {
  try {
    const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    if (lock && pidAlive(lock.pid)) {
      console.log(`Agent Office sudah jalan (PID ${lock.pid}).`);
      console.log(`Status: http://127.0.0.1:${process.env.PORT || 3100}/api/status`);
      console.log(`Stop: node scripts/stop-server.js`);
      process.exit(0);
    }
  } catch { /* lock rusak/basi, lanjut start */ }
}

const out = fs.openSync(outLog, 'a');
const err = fs.openSync(errLog, 'a');
const child = spawn(process.execPath, [path.join(root, 'server.js')], {
  cwd: root,
  detached: true,
  windowsHide: true,
  stdio: ['ignore', out, err],
  env: { ...process.env },
});
child.unref();
try { fs.closeSync(out); } catch {}
try { fs.closeSync(err); } catch {}

console.log(`Agent Office dimulai di background (PID ${child.pid}).`);
console.log(`Buka: http://127.0.0.1:${process.env.PORT || 3100}`);
console.log(`Status: http://127.0.0.1:${process.env.PORT || 3100}/api/status`);
console.log(`Log: ${outLog}`);
console.log(`Error log: ${errLog}`);
console.log(`Stop: node scripts/stop-server.js`);
