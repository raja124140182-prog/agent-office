const { spawnSync } = require('child_process');
const path = require('path');

const tests = [
  { name: 'syntax-check', cmd: process.execPath, args: ['--check', 'lib/engine.js'], },
  { name: 'syntax-check-store', cmd: process.execPath, args: ['--check', 'lib/store.js'], },
  { name: 'syntax-check-tools', cmd: process.execPath, args: ['--check', 'lib/tools.js'], },
  { name: 'syntax-check-ollama', cmd: process.execPath, args: ['--check', 'lib/ollama.js'], },
  { name: 'syntax-check-imagegen', cmd: process.execPath, args: ['--check', 'lib/imagegen.js'], },
  { name: 'syntax-check-server', cmd: process.execPath, args: ['--check', 'server.js'], },
  { name: 'syntax-check-app', cmd: process.execPath, args: ['--check', 'public/app.js'], },
  { name: 'syntax-check-plan-document', cmd: process.execPath, args: ['--check', 'public/plan-document.js'], },
  { name: 'ui-dom-contract', cmd: process.execPath, args: ['tests/ui-dom-contract-test.js'] },
  { name: 'unit-hardening', cmd: process.execPath, args: ['tests/unit-hardening-test.js'] },
  { name: 'project-intake', cmd: process.execPath, args: ['tests/project-intake-test.js'] },
  { name: 'tool-report', cmd: process.execPath, args: ['tests/tool-report-test.js'] },
  { name: 'audit-internal', cmd: process.execPath, args: ['tests/audit-internal-test.js'] },
  { name: 'server-routes', cmd: process.execPath, args: ['tests/server-routes-test.js'] },
  { name: 'api-auth', cmd: process.execPath, args: ['tests/api-auth-test.js'] },
  { name: 'recovery-archive', cmd: process.execPath, args: ['tests/recovery-archive-test.js'] },
  { name: 'server-files-delete', cmd: process.execPath, args: ['tests/server-files-delete-test.js'] },
  { name: 'quota-wait-retry', cmd: process.execPath, args: ['tests/quota-wait-test.js'] },
  { name: 'execute-stuck', cmd: process.execPath, args: ['tests/execute-stuck-test.js'] },
  { name: 'imagegen-provider', cmd: process.execPath, args: ['tests/imagegen-test.js'] },
  { name: 'office-ui-checklist', cmd: process.execPath, args: ['tests/office-ui-checklist-test.js'] },
  { name: 'syntax-check-office', cmd: process.execPath, args: ['--check', 'public/office.js'] },
  { name: 'report-popup', cmd: process.execPath, args: ['tests/report-popup-test.js'] },
  { name: 'chat-timeout', cmd: process.execPath, args: ['tests/chat-timeout-test.js'] },
  { name: 'screenshot-tool', cmd: process.execPath, args: ['tests/screenshot-tool-test.js'] },
  { name: 'evidence-gate', cmd: process.execPath, args: ['tests/evidence-gate-test.js'] },
  { name: 'evidence-stage', cmd: process.execPath, args: ['tests/evidence-stage-test.js'] },
  { name: 'evidence-stage4-gate', cmd: process.execPath, args: ['tests/evidence-stage4-gate-test.js'] },
  { name: 'qa-feedback-loop', cmd: process.execPath, args: ['tests/qa-feedback-loop-test.js'] },
  { name: 'task-chat', cmd: process.execPath, args: ['tests/task-chat-test.js'] },
  { name: 'board-readonly', cmd: process.execPath, args: ['tests/clean-board-test.js'] },
  { name: 'plan-qa-gate', cmd: process.execPath, args: ['tests/plan-qa-gate-test.js'] },
  { name: 'confirm-idempotent', cmd: process.execPath, args: ['tests/confirm-idempotent-test.js'] },
  { name: 'api-guard-team-limit', cmd: process.execPath, args: ['tests/api-guard-team-limit-test.js'] },
  { name: 'project-team', cmd: process.execPath, args: ['tests/project-team-test.js'] },
  { name: 'project-revision', cmd: process.execPath, args: ['tests/project-revision-test.js'] },
  { name: 'project-plan-latest', cmd: process.execPath, args: ['tests/project-plan-latest-test.js'] },
  { name: 'project-spec', cmd: process.execPath, args: ['tests/project-spec-test.js'] },
  { name: 'project-architecture', cmd: process.execPath, args: ['tests/project-architecture-test.js'] },
  { name: 'plan-stages', cmd: process.execPath, args: ['tests/plan-stages-test.js'] },
  { name: 'plan-rules', cmd: process.execPath, args: ['tests/plan-rules-test.js'] },
  { name: 'coverage-negation', cmd: process.execPath, args: ['tests/coverage-negation-test.js'] },
  { name: 'plan-qa-v3-fix', cmd: process.execPath, args: ['tests/plan-qa-v3-fix-test.js'] },
  { name: 'plan-qa-v4-fix', cmd: process.execPath, args: ['tests/plan-qa-v4-fix-test.js'] },
  { name: 'cost-policy', cmd: process.execPath, args: ['tests/cost-policy-test.js'] },
  { name: 'agent-skills', cmd: process.execPath, args: ['tests/agent-skills-test.js'] },
  { name: 'state-resilience', cmd: process.execPath, args: ['tests/state-resilience-test.js'] },
  { name: 'state-migration', cmd: process.execPath, args: ['tests/state-migration-test.js'] },
  { name: 'message-scope', cmd: process.execPath, args: ['tests/message-scope-test.js'] },
  { name: 'skill-scope', cmd: process.execPath, args: ['tests/skill-scope-test.js'] },
  { name: 'memory-scope', cmd: process.execPath, args: ['tests/memory-scope-test.js'] },
  { name: 'project-reconciliation', cmd: process.execPath, args: ['tests/project-reconciliation-test.js'] },
  { name: 'run-lifecycle', cmd: process.execPath, args: ['tests/run-lifecycle-test.js'] },
  { name: 'spec-restart', cmd: process.execPath, args: ['tests/spec-restart-test.js'] },
  { name: 'prompt-canary', cmd: process.execPath, args: ['tests/prompt-canary-test.js'] },
  { name: 'screenshot-cleanup', cmd: process.execPath, args: ['tests/screenshot-cleanup-test.js'] },
];

let failed = 0;
const results = [];
for (const t of tests) {
  const started = Date.now();
  const r = spawnSync(t.cmd, t.args, { cwd: path.join(__dirname, '..'), encoding: 'utf8', env: { ...process.env } });
  const ms = Date.now() - started;
  const ok = r.status === 0;
  if (!ok) failed++;
  results.push({ name: t.name, ok, ms, code: r.status });
  const out = (r.stdout || '') + (r.stderr || '');
  // print compact output: last meaningful lines on failure, or just status on success
  if (ok) {
    console.log(`PASS [${t.name}] (${ms}ms)`);
  } else {
    console.log(`FAIL [${t.name}] (exit ${r.status}, ${ms}ms)`);
    const lines = out.trim().split(/\r?\n/);
    const tail = lines.slice(-25).join('\n');
    console.log(tail);
  }
}

console.log('\n=== RINGKASAN TES ===');
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name} (${r.ms}ms)`);
console.log(`Total: ${results.length}, Lulus: ${results.length - failed}, Gagal: ${failed}`);
if (failed > 0) {
  console.error('TES GAGAL - hentikan push.');
  process.exit(1);
}
console.log('SEMUA TES LULUS.');
