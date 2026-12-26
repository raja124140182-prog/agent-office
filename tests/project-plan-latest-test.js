'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const PlanDocument = require('../public/plan-document');

const ROOT = path.resolve(__dirname, '..');
const app = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');

function testLatestPlanFor(projectType, projectId) {
  const first = {
    id: projectId, title: `${projectType} dummy`,
    plan: { version: 1, generatedAt: 100, revisionCount: 0 },
    planText: 'Rencana versi lama — GENERIC PLAN',
  };
  const newest = {
    ...first,
    plan: { version: 2, generatedAt: 200, revisionCount: 1 },
    planText: `Rencana versi baru — ${projectType.toUpperCase()} REVISION SPEC`,
  };
  // Simulates UI's stale card object followed by authoritative GET /api/state at click.
  const stateAtClick = { agents: [], projects: [newest] };
  const document = PlanDocument.fromState(stateAtClick, projectId);
  assert.ok(document, `${projectType}: project resolved from fresh state`);
  assert.match(document.text, /REVISION SPEC/, `${projectType}: opened text is revised version`);
  assert.doesNotMatch(document.text, /GENERIC PLAN/, `${projectType}: stale cached text is not opened`);
  assert.equal(document.version, 2, `${projectType}: displays latest version`);
  assert.equal(document.revisionCount, 1, `${projectType}: displays included revision count`);
  assert.equal(document.generatedAt, 200, `${projectType}: carries latest timestamp`);
}

testLatestPlanFor('web', 'dummy-web');
testLatestPlanFor('non-web desktop app', 'dummy-non-web');
assert.match(app, /const latest = await API\.get\('\/api\/state'\)/, 'click fetches fresh persisted state');
assert.match(app, /ProjectPlanDocument\?\.fromState\(latest, projectId\)/, 'click uses the latest project document');
assert.match(html, /<script src="\/plan-document\.js"><\/script>/, 'latest plan resolver loaded before app');

console.log('PASS project-plan-latest: latest revision opens for web and non-web dummy projects');
