'use strict';

const assert = require('node:assert/strict');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');

const iso = createIsolatedStore('ao-cost-policy-');
try {
  const engine = new AgentEngine({ store: iso.store, llm: {}, tools: {} });
  const policy = engine.buildCostPolicy();
  assert.equal(policy.checkedAt, null, 'build/spec time bukan waktu pemeriksaan harga nyata');
  assert.ok(policy.entries.length > 0);
  assert.ok(policy.entries.every((entry) => entry.verified === false && entry.free === null), 'tanpa pemeriksaan sumber terkini semua biaya fail-closed');
  assert.ok(policy.entries.every((entry) => entry.checkedAt === null), 'tanggal build tidak diklaim sebagai checkedAt');
  assert.ok(policy.entries.every((entry) => /belum diperiksa|belum dipilih/i.test(entry.source)));
  assert.ok(policy.entries.every((entry) => entry.limits && entry.fallback), 'peringatan tetap memuat batas dan fallback');
  assert.equal(policy.evidenceRequiredByUser, false);

  const base = { id: 'cost-project', title: 'Cost project', prompt: 'Build a static site.', originalBrief: 'Build a static site.', feedback: [], revisions: [], currentSpecVersion: 1 };
  const plan = { summary: 'Build and verify a static site with tests.', divisions: [], checklist: { items: [] }, risks: [] };
  const regularSpec = engine.buildSharedSpec(base, plan, {});
  assert.equal(regularSpec.cost.gate, 'warning_only');
  assert.match(regularSpec.sections.find((section) => section.key === 'biaya').content, /PERINGATAN|Peringatan/);
  assert.match(engine.renderSharedSpecText(regularSpec), /PERINGATAN BIAYA/);

  const sourceRequired = { ...base, originalBrief: 'Use a free service only if you provide an official source and verified proof of its limits.', prompt: 'Use a free service only if you provide an official source and verified proof of its limits.' };
  const requiredSpec = engine.buildSharedSpec(sourceRequired, plan, {});
  assert.equal(requiredSpec.cost.evidenceRequiredByUser, true);
  assert.equal(requiredSpec.cost.gate, 'source_required_by_user');
  const current = engine.buildFinalSpecification(sourceRequired);
  const requiredPlan = { ...plan, specVersion: current.version, specHash: current.hash, sharedSpec: requiredSpec };
  const requiredQa = engine.qaReviewPlan(sourceRequired, requiredPlan);
  assert.equal(requiredQa.shortfalls.some((item) => item.type === 'cost'), true, 'sumber wajib yang belum diverifikasi memblokir QA rencana');

  console.log('PASS cost policy: fail-closed unverified services, null check dates, limits/fallback, and user evidence gate');
  console.log('Total: 1, Lulus: 1, Gagal: 0');
} finally {
  cleanupIsolatedStore(iso.dir);
}
