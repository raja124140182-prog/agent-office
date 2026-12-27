'use strict';

const assert = require('node:assert/strict');
const { buildCurrentSpec, createRevision, hashCurrentSpec } = require('../lib/project-spec');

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
  const spec = buildCurrentSpec('Use SQLite for local database persistence. Keep the interface minimal.', [
    createRevision(1, 'Replace SQLite for local database persistence with Supabase.'),
    createRevision(2, 'Remove the interface minimal requirement.'),
    createRevision(3, 'Remove nonexistent requirement.'),
  ], 4);
  assert.ok(spec.requirements.some((item) => item.status === 'superseded' && /SQLite/.test(item.description)));
  assert.ok(spec.requirements.some((item) => item.status === 'active' && /Supabase/.test(item.description)));
  assert.equal(spec.requirements.find((item) => item.status === 'active' && /Supabase/.test(item.description)).category, 'database', 'replace mewarisi kategori role database');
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

function testNaturalRevisionLedger() {
  const initial = 'Use SQLite for persistent account records. Require login for account changes. Keep loginless guest browsing available. Store form submissions in a database.';
  const revisions = [
    createRevision(1, 'SQLite diganti total dengan Supabase'),
    createRevision(2, '10x key sama hanya 1 pembayaran'),
    createRevision(3, 'Hapus login'),
  ];
  const spec = buildCurrentSpec(initial, revisions, 4);
  assert.ok(spec.requirements.some((item) => item.status === 'superseded' && /SQLite/.test(item.description)));
  assert.ok(spec.requirements.some((item) => item.status === 'active' && /Supabase/.test(item.description)));
  assert.ok(spec.architecture.technologies.decisions.some((item) => /Supabase/i.test(item.value) && item.status === 'decided'));
  assert.equal(spec.architecture.technologies.status, 'decided');
  assert.ok(spec.requirements.some((item) => item.status === 'active' && /loginless/.test(item.description)), 'token mirip bukan target phrase');
  assert.ok(spec.requirements.some((item) => item.status === 'removed' && /login/.test(item.description) && !/loginless/.test(item.description)));
  const payment = spec.requirements.find((item) => item.status === 'active' && /10x key/.test(item.description));
  assert.ok(payment.acceptanceCriteria.some((item) => item.type === 'quantity' && /10x/.test(item.value)));
  assert.ok(payment.acceptanceCriteria.some((item) => item.type === 'deduplication' && item.maximumChargeCount === 1));
  assert.ok(spec.ledger.every((entry) => entry.operations.length && entry.operations[0].status === 'active'));
  assert.notDeepEqual(spec.requirements.find((item) => /10x key/.test(item.description)).acceptanceCriteria, [payment.description]);

  const ambiguous = buildCurrentSpec('Persist form submissions in a database. Keep a database for account records.', [
    createRevision(1, 'Hapus database'),
    createRevision(2, 'Hapus database untuk form submissions'),
  ], 3);
  assert.equal(ambiguous.conflicts[0].status, 'resolved');
  assert.equal(ambiguous.conflicts[0].resolvedBy, ambiguous.ledger[1].id);
  assert.equal(ambiguous.ledger[0].operations[0].status, 'superseded');
  assert.equal(ambiguous.ledger[0].operations[0].resolvedBy, ambiguous.ledger[1].id);
  assert.ok(ambiguous.requirements.some((item) => item.status === 'removed' && /form submissions/.test(item.description)));
  assert.ok(ambiguous.requirements.some((item) => item.status === 'active' && /account records/.test(item.description)));

  const negatedChoice = buildCurrentSpec('Use SQLite for persistent records.', [
    createRevision(1, 'Jangan pakai SQLite, pakai Supabase'),
  ], 2);
  assert.ok(negatedChoice.requirements.some((item) => item.status === 'removed' && /SQLite/.test(item.description)));
  assert.ok(negatedChoice.requirements.some((item) => item.status === 'active' && /Supabase/.test(item.description)));
  assert.equal(negatedChoice.architecture.technologies.decisions.at(-1).value, 'Supabase');
  assert.equal(negatedChoice.architecture.technologies.decisions.at(-1).role, 'database', 'teknologi tetap berada di role database');

  const nonStackLanguage = buildCurrentSpec('The result should become greener, be accepted, and run faster in Indonesian.', [], 1);
  assert.equal(nonStackLanguage.architecture.technologies.status, 'undecided', 'kata hasil, quality, dan bahasa manusia bukan stack');
  const shortWords = buildCurrentSpec('Use language with the words yang, untuk, dan dengan.', [], 1);
  assert.equal(shortWords.architecture.technologies.status, 'undecided', 'function words tidak terdeteksi sebagai teknologi');

  const stillAmbiguous = buildCurrentSpec('Persist account records. Persist billing records.', [createRevision(1, 'Hapus records')], 2);
  assert.equal(stillAmbiguous.conflicts[0].status, 'unresolved');
  assert.ok(stillAmbiguous.requirements.every((item) => item.status === 'active'), 'parser does not guess destructive target');
}

function testCanonicalHash() {
  const left = {
    version: 3,
    updatedAt: 100,
    requirements: [
      { id: 'req-b', sourceIds: ['src-z', 'src-a'], acceptanceCriteria: ['z', 'a'], description: 'café' },
      { id: 'req-a', sourceIds: ['src-c'], acceptanceCriteria: ['done'], description: '東京' },
    ],
    conflicts: [{ revisionId: 'rev-b', target: 'two' }, { revisionId: 'rev-a', target: 'one' }],
    ledger: [{ id: 'rev-b', sequence: 2, operations: [{ id: 'op-z', index: 1 }, { id: 'op-a', index: 0 }] }],
    revisionCount: 2,
  };
  const reordered = {
    ...left,
    updatedAt: 999,
    requirements: [...left.requirements].reverse().map((item) => ({
      ...item,
      sourceIds: [...item.sourceIds].reverse(),
      acceptanceCriteria: [...item.acceptanceCriteria].reverse(),
    })),
    conflicts: [...left.conflicts].reverse(),
    ledger: [...left.ledger].reverse().map((entry) => ({ ...entry, operations: [...entry.operations].reverse() })),
  };
  assert.equal(hashCurrentSpec(left), hashCurrentSpec(reordered), 'key-set arrays and ID arrays canonicalize independent of insertion order');
  assert.notEqual(hashCurrentSpec({ ...left, requirements: [{ id: 'req-a', description: 'changed' }] }), hashCurrentSpec(left));
  const semanticA = { version: 1, steps: [{ text: 'first' }, { text: 'second' }] };
  const semanticB = { version: 1, steps: [{ text: 'second' }, { text: 'first' }] };
  assert.notEqual(hashCurrentSpec(semanticA), hashCurrentSpec(semanticB), 'semantic sequence order and explicit indices are hashed');
  const spec = buildCurrentSpec('Hasil 😀 tetap UTF-8.', [createRevision(1, 'Add stable hash test.')], 2);
  assert.match(spec.hash, /^[a-f0-9]{64}$/);
  assert.equal(spec.hash, hashCurrentSpec({ ...spec, updatedAt: spec.updatedAt + 1234 }), 'updatedAt volatil dikecualikan');
}

testMergeAndLedger();
testExplicitReplaceRemoveAndAmbiguity();
testDomainAgnosticFixtures();
testNaturalRevisionLedger();
testCanonicalHash();
console.log('PASS project-spec: versioned merge, immutable revision ledger, conflicts, and cross-domain fixtures');
console.log('Total: 5, Lulus: 5, Gagal: 0');
