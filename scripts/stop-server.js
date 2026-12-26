const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const dataDir = process.env.AGENT_OFFICE_DATA_DIR
  ? path.resolve(process.env.AGENT_OFFICE_DATA_DIR)
  : path.join(root, 'data');
const lockFile = path.join(dataDir, 'agent-office.lock');

function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (e) { return e && e.code === 'EPERM'; }
}

if (!fs.existsSync(lockFile)) {
  console.log('Tidak ada lock server. Agent Office mungkin sudah tidak jalan.');
  process.exit(0);
}

let lock = null;
try { lock = JSON.parse(fs.readFileSync(lockFile, 'utf8')); } catch {
  console.log('Lock file rusak. Hapus manual jika perlu:', lockFile);
  process.exit(1);
}

const pid = Number(lock && lock.pid);
if (!pidAlive(pid)) {
  console.log(`Lock basi (PID ${pid} tidak aktif). Membersihkan lock.`);
  try { fs.unlinkSync(lockFile); } catch {}
  process.exit(0);
}

try {
  process.kill(pid, 'SIGTERM');
  console.log(`Sinyal stop dikirim ke Agent Office (PID ${pid}).`);
  console.log('Cek status: http://127.0.0.1:' + (process.env.PORT || 3100) + '/api/status');
} catch (err) {
  console.error(`Gagal stop PID ${pid}: ${err.message}`);
  process.exit(1);
}
