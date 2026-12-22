const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const FORBIDDEN_FILE_PATTERNS = [
  { name: 'state-data', re: /(^|\/)(data\/state\.json|data\/.*state.*\.json|state\.corrupt-.*\.json|.*\.state\.bak.*)$/i },
  { name: 'env', re: /(^|\/)(\.env($|\.))|(^|\/).*\.env\..+$/i },
  { name: 'credential', re: /(^|\/)(credentials?\.json|.*service[-_ ]?account.*\.json|.*secret.*\.(json|txt|pem|key))$/i },
  { name: 'private-key-file', re: /\.(pem|key|p12|pfx)$/i },
  { name: 'workspace-data', re: /(^|\/)workspace\//i },
  { name: 'node-modules', re: /(^|\/)node_modules\//i },
];

const SECRET_PATTERNS = [
  { name: 'openai-key', re: /(?<![A-Za-z0-9])sk-[A-Za-z0-9]{16,}/g },
  { name: 'google-api-key', re: /AIza[0-9A-Za-z\-_]{20,}/g },
  { name: 'github-pat', re: /ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/g },
  { name: 'slack-token', re: /xox[baprs]-[A-Za-z0-9\-]{10,}/g },
  { name: 'aws-key', re: /AKIA[0-9A-Z]{16}/g },
  { name: 'private-key-block', re: /-----BEGIN (RSA|OPENSSH|EC|PGP) PRIVATE KEY-----/g },
  { name: 'api-key-assignment', re: /\b(api[_-]?key|token|secret|password)\b\s*[:=]\s*["'`][^"'`\s]{8,}["'`]/gi },
];

// Nilai contoh/palsu yang jelas bukan kredensial nyata (mis. fixture tes) tidak dianggap temuan.
const PLACEHOLDER_RE = /(FAKE|DUMMY|PLACEHOLDER|EXAMPLE|SAMPLE|YOUR[_ -]?|xxx{3,}|<[^>]+>|\.\.\.)/i;

function git(cmd, cwd) {
  return execSync(cmd, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function listStagedFiles(cwd) {
  const out = git('git diff --cached --name-only --diff-filter=ACMR', cwd);
  return out ? out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
}

function scanStaged({ cwd = process.cwd(), stagedFiles = null, fileReader = null, skipContentFor = [] } = {}) {
  const files = stagedFiles || listStagedFiles(cwd);
  const hits = [];
  const skipContent = new Set([...(skipContentFor || []).map((x)=>String(x).replace(/\\/g,'/'))]);

  for (const f of files) {
    const norm = f.replace(/\\/g, '/');
    for (const rule of FORBIDDEN_FILE_PATTERNS) {
      if (rule.re.test(norm)) hits.push({ type: 'forbidden-file', file: norm, line: 0, rule: rule.name });
    }
  }

  for (const f of files) {
    const norm = f.replace(/\\/g, '/');
    if (skipContent.has(norm)) continue;
    // File scanner berisi definisi regex (bukan kredensial nyata) -> lewati scan konten.
    if (norm.endsWith('scripts/scan-staged-secrets.js')) continue;
    let content = '';
    try {
      content = fileReader ? fileReader(f, cwd) : fs.readFileSync(path.join(cwd, f), 'utf8');
    } catch {
      continue; // unreadable as text => skip content scan
    }
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const rule of SECRET_PATTERNS) {
        rule.re.lastIndex = 0;
        const m = rule.re.exec(line);
        rule.re.lastIndex = 0;
        if (!m) continue;
        // Abaikan nilai contoh/palsu (fixture tes, placeholder dokumentasi).
        if (PLACEHOLDER_RE.test(String(m[0] || ''))) continue;
        hits.push({ type: 'secret-pattern', file: norm, line: i + 1, rule: rule.name });
      }
    }
  }

  // de-dup
  const seen = new Set();
  const uniq = [];
  for (const h of hits) {
    const k = `${h.type}|${h.file}|${h.line}|${h.rule}`;
    if (seen.has(k)) continue;
    seen.add(k); uniq.push(h);
  }
  return { files, hits: uniq };
}

function formatHits(hits) {
  if (!hits.length) return 'NO_ISSUES';
  return hits.map((h) => `- [${h.type}] ${h.file}${h.line ? ':' + h.line : ''} (${h.rule})`).join('\n');
}

function main() {
  const cwd = process.cwd();
  let files;
  try {
    files = listStagedFiles(cwd);
  } catch (err) {
    console.error('Gagal membaca staged files:', err.message);
    process.exit(2);
  }
  const { hits } = scanStaged({ cwd, stagedFiles: files });
  console.log('=== SCAN STAGED (secret/file terlarang) ===');
  console.log('Staged files:', files.length);
  if (!hits.length) {
    console.log('AMAN: tidak ada file terlarang/pola secret terdeteksi pada staged files.');
    process.exit(0);
  }
  console.error('DITOLAK: ditemukan masalah. Push/commit harus dibatalkan.');
  console.error(formatHits(hits));
  console.error('(Nilai secret tidak ditampilkan.)');
  process.exit(1);
}

if (require.main === module) main();

module.exports = { scanStaged, listStagedFiles, formatHits, FORBIDDEN_FILE_PATTERNS, SECRET_PATTERNS };
