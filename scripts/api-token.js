'use strict';

/**
 * Pembaca token API lokal untuk skrip operasional (monitor/laporan/smoke test).
 * Sumber (berurutan):
 *  1. env AGENT_OFFICE_API_TOKEN
 *  2. settings.apiToken di state.json pada DATA_DIR aktif (akses file lokal)
 * Token TIDAK pernah dicetak oleh helper ini.
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function dataDir(explicit) {
  if (explicit) return path.resolve(explicit);
  if (process.env.AGENT_OFFICE_DATA_DIR) return path.resolve(process.env.AGENT_OFFICE_DATA_DIR);
  return path.join(ROOT, 'data');
}

function resolveToken({ dir = null } = {}) {
  const fromEnv = String(process.env.AGENT_OFFICE_API_TOKEN || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const st = JSON.parse(fs.readFileSync(path.join(dataDir(dir), 'state.json'), 'utf8'));
    return String(st?.settings?.apiToken || '').trim();
  } catch {
    return '';
  }
}

function authHeaders(opts = {}) {
  const token = resolveToken(opts);
  return token ? { 'x-agent-office-token': token } : {};
}

module.exports = { resolveToken, authHeaders, dataDir };
