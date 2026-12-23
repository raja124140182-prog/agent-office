const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

async function test(name, fn) {
  try {
    await fn();
    console.log('OK  -', name);
  } catch (err) {
    console.error('FAIL-', name);
    console.error(err && err.stack || err);
    process.exitCode = 1;
  }
}

async function main() {
  const { LLMClient } = require('../lib/ollama');
  const { Toolbox } = require('../lib/tools');

  await test('fallback on 400 then empty response then success', async () => {
    const calls = [];
    const store = { get: () => ({ settings: { model: 'm1', fallbackModels: ['m2','m3'], llmProvider: 'openai', ollamaUrl: 'http://x', llmMaxRetries: 2, llmRetryBaseMs: 1, llmRetryMaxMs: 5, llmMinIntervalMs: 0, llmMaxConcurrent: 2, llmMaxConcurrentPerModel: 1 } }), activity(){} };
    const llm = new LLMClient(store);
    llm.requestOnce = async (_p, body) => {
      calls.push(body.model);
      if (body.model === 'm1') { const e = new Error('bad'); e.status = 400; throw e; }
      if (body.model === 'm2') { return { choices: [{ message: { content: '' } }] }; }
      return { choices: [{ message: { content: '{"ok":true}' } }] };
    };
    const out = await llm.chat([{role:'user',content:'hi'}], { format: 'json', timeoutMs: 1000 });
    assert.equal(out, '{"ok":true}');
    assert.deepEqual(calls, ['m1','m2','m3']);
  });

  await test('429 does not retry same model many times, goes to fallback + cooldown', async () => {
    let m1Calls = 0;
    const store = { get: () => ({ settings: { model: 'm1', fallbackModels: ['m2'], llmProvider: 'openai', ollamaUrl: 'http://x', llmMaxRetries: 3, llmRetryBaseMs: 1, llmRetryMaxMs: 5, llmMinIntervalMs: 0, llmMaxConcurrent: 2, llmMaxConcurrentPerModel: 1 } }), activity(){} };
    const llm = new LLMClient(store);
    llm.requestOnce = async (_p, body) => {
      if (body.model === 'm1') { m1Calls++; const e = new Error('rate limit'); e.status = 429; e.rateLimit = true; throw e; }
      return { choices: [{ message: { content: 'ok' } }] };
    };
    const out = await llm.chat([{role:'user',content:'hi'}], { timeoutMs: 1000 });
    assert.equal(out, 'ok');
    assert.equal(m1Calls, 1); // no full retry on same model for 429
    assert.equal(llm.isInCooldown('m1'), true);
    assert(llm.cooldownRemainingMs('m1') > 0);
  });

  await test('cooldown skips model on next call', async () => {
    const calls = [];
    const store = { get: () => ({ settings: { model: 'm1', fallbackModels: ['m2'], llmProvider: 'openai', ollamaUrl: 'http://x', llmMaxRetries: 0, llmRetryBaseMs: 1, llmRetryMaxMs: 5, llmMinIntervalMs: 0, llmMaxConcurrent: 2, llmMaxConcurrentPerModel: 1 } }), activity(){} };
    const llm = new LLMClient(store);
    llm._cooldowns.set('m1', Date.now() + 60000);
    llm.requestOnce = async (_p, body) => { calls.push(body.model); return { choices: [{ message: { content: 'ok' } }] }; };
    const out = await llm.chat([{role:'user',content:'hi'}], { timeoutMs: 1000 });
    assert.equal(out, 'ok');
    assert.deepEqual(calls, ['m2']);
  });

  await test('429 OpenCode mendinginkan semua oc/*, fallback lompat provider lain', async () => {
    const calls = [];
    const store = { get: () => ({ settings: { model: 'oc/big-pickle', fallbackModels: ['oc/deepseek-v4.1-flash-free','oc/mimo-v2.6-flash-free','groq/openai/gpt-oss-120b'], llmProvider: 'openai', ollamaUrl: 'http://x', llmMaxRetries: 0, llmRetryBaseMs: 1, llmRetryMaxMs: 5, llmMinIntervalMs: 0, llmMaxConcurrent: 2, llmMaxConcurrentPerModel: 1 } }), activity(){} };
    const llm = new LLMClient(store);
    llm.requestOnce = async (_p, body) => {
      calls.push(body.model);
      if (body.model.startsWith('oc/')) { const e = new Error('LLM HTTP 429: FreeUsageLimitError'); e.status = 429; e.rateLimit = true; throw e; }
      return { choices: [{ message: { content: 'ok' } }] };
    };
    const out = await llm.chat([{role:'user',content:'hi'}], { timeoutMs: 1000 });
    assert.equal(out, 'ok');
    // oc/* lain tidak dicoba satu-satu: limitnya se-akun.
    assert.deepEqual(calls, ['oc/big-pickle', 'groq/openai/gpt-oss-120b']);
    assert.equal(llm.isInCooldown('oc/iceman-free'), true);
    assert.equal(llm.isInCooldown('groq/qwen/qwen3.8-27b'), false);
  });

  await test('global concurrency limit respected', async () => {
    const store = { get: () => ({ settings: { model: 'm1', fallbackModels: [], llmProvider: 'openai', ollamaUrl: 'http://x', llmMaxRetries: 0, llmRetryBaseMs: 1, llmRetryMaxMs: 5, llmMinIntervalMs: 0, llmMaxConcurrent: 2, llmMaxConcurrentPerModel: 1 } }), activity(){} };
    const llm = new LLMClient(store);
    let active = 0, maxActive = 0;
    llm.requestOnce = async () => {
      active++; maxActive = Math.max(maxActive, active);
      await new Promise(r => setTimeout(r, 30));
      active--;
      return { choices: [{ message: { content: 'ok' } }] };
    };
    await Promise.all([1,2,3,4].map(() => llm.chat([{role:'user',content:'hi'}], { timeoutMs: 1000 })));
    assert(maxActive <= 2, 'maxActive should be <=2 but was ' + maxActive);
  });

  await test('safePath blocks symlink escape (if symlink allowed)', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-safe-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-out-'));
    const ws = path.join(root, 'ws');
    fs.mkdirSync(ws, { recursive: true });
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'x');
    const link = path.join(ws, 'leak.txt');
    let symlinkOk = true;
    try { fs.symlinkSync(path.join(outside, 'secret.txt'), link); } catch { symlinkOk = false; }
    const store = { get: () => ({ settings: { workspace: ws, allowRead: true } }), WORKSPACE: ws };
    const tools = new Toolbox(store);
    if (symlinkOk) {
      assert.throws(() => tools.safePath('leak.txt', { workspace: ws }), /Akses ditolak/);
    } else {
      console.log('SKIP - symlink not permitted on this environment');
    }
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });
}

main().catch((e) => { console.error(e); process.exit(1); });
