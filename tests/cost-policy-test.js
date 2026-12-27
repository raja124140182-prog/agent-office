'use strict';

const assert = require('node:assert/strict');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');

const iso = createIsolatedStore('ao-cost-policy-');
try {
  const engine = new AgentEngine({ store: iso.store, llm: {}, tools: {} });
  const policy = engine.buildCostPolicy();
  const cloudflare = policy.entries.find((item) => item.service.startsWith('Cloudflare Workers AI'));
  const llm = policy.entries.find((item) => item.service.startsWith('LLM'));
  const pollinations = policy.entries.find((item) => /Pollinations/.test(item.service));
  assert.equal(cloudflare.verified, true);
  assert.match(cloudflare.source, /^https:\/\/developers\.cloudflare\.com\/workers-ai\/platform\/pricing\//);
  assert.match(cloudflare.checkedAt, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(cloudflare.limits, /10\.000 Neurons per hari/);
  assert.match(cloudflare.limits, /\$0\.011\/1\.000 Neurons/);
  assert.match(cloudflare.fallback, /jangan upgrade/);
  assert.equal(llm.verified, false, 'local provider configuration is not pricing evidence');
  assert.equal(llm.free, null);
  assert.equal(pollinations.verified, false, 'absence of an API key is not evidence of free service');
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

  console.log('PASS cost policy: sourced free allocation, dated check, limits/fallback, unverified billing warning, user evidence gate');
  console.log('Total: 1, Lulus: 1, Gagal: 0');
} finally {
  cleanupIsolatedStore(iso.dir);
}
