'use strict';

const assert = require('node:assert/strict');
const { buildCurrentSpec, createRevision } = require('../lib/project-spec');

function testMergeAndLedger() {
  const brief = 'Create a product. Support offline use. Deliver an exportable report.';
  const revisions = [
    createRevision(1, 'Add keyboard navigation.'),
    createRevision(2, 'Replace offline use with cloud sync.'),
    createRevision(3, 'Remove exportable report.'),
    ...Array.from({ length: 12 }, (_, index) => createRevision(index + 4, `Add audit marker ${index + 1}.`)),
  ];
  const spec = buildCurrentSpec(brief, revisions, 14);
  const active = spec.requirements.filter((item) => item.status === 'active').map((item) => item.description);
  assert.ok(active.some((item) => item.startsWith('Create a product')), 'unreplaced original requirement remains active');
  assert.ok(active.includes('cloud sync'), 'explicit replacement adds the new effective requirement');
  assert.ok(spec.requirements.some((item) => item.status === 'superseded' && /offline use/.test(item.description)), 'replaced source remains auditable as superseded');
  assert.ok(active.some((item) => /keyboard navigation/.test(item)), 'add remains additive');
  assert.equal(spec.revisionCount, 15, 'all revisions survive beyond five and ten');
  assert.equal(spec.requirements.filter((item) => item.description.includes('audit marker')).length, 12);
  assert.ok(spec.requirements.every((item) => Array.isArray(item.sourceIds) && Array.isArray(item.acceptanceCriteria)));
  assert.ok(spec.hash, 'effective specification carries a content hash');
}

function testExplicitReplaceRemoveAndAmbiguity() {
  const spec = buildCurrentSpec('Use SQLite for local persistence. Keep the interface minimal.', [
    createRevision(1, 'Replace SQLite for local persistence with hosted storage.'),
    createRevision(2, 'Remove the interface minimal requirement.'),
    createRevision(3, 'Remove nonexistent requirement.'),
  ], 4);
  assert.ok(spec.requirements.some((item) => item.status === 'superseded' && /SQLite/.test(item.description)));
  assert.ok(spec.requirements.some((item) => item.status === 'active' && /hosted storage/.test(item.description)));
  assert.ok(spec.requirements.some((item) => item.status === 'removed' && /interface minimal/.test(item.description)));
  assert.equal(spec.conflicts.length, 1, 'unknown destructive target is held for clarification');
}

function testDomainAgnosticFixtures() {
  const fixtures = [
    ['web backend', 'Build a web portal. Persist submitted records.'],
    ['static web', 'Build a static information site. Do not add a server.'],
    ['local game', 'Create an offline game. Save progress locally.'],
    ['automation', 'Read a folder and produce a daily summary file.'],
  ];
  for (const [name, brief] of fixtures) {
    const spec = buildCurrentSpec(brief, [createRevision(1, 'Add a reproducible acceptance check.')], 2);
    assert.ok(spec.requirements.some((item) => item.status === 'active' && item.description.includes('reproducible acceptance check')), `${name}: generic add applies`);
    assert.equal(spec.conflicts.length, 0, `${name}: no unrelated architecture conflict is invented`);
  }
}

testMergeAndLedger();
testExplicitReplaceRemoveAndAmbiguity();
testDomainAgnosticFixtures();
console.log('PASS project-spec: versioned merge, immutable revision ledger, conflicts, and cross-domain fixtures');
