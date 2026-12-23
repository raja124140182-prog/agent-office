'use strict';

/**
 * Tes terisolasi generate_image dengan MOCK provider (tanpa jaringan nyata).
 *
 * Cakupan:
 *  1. Sukses provider utama (Cloudflare mock) -> file gambar tersimpan, provider tercatat.
 *  2. 429 dari provider utama -> pindah ke cadangan (Pollinations mock) -> tersimpan.
 *  3. Semua provider gagal -> laporan gagal jelas, TIDAK ada file, TIDAK kembali ke lokal.
 *  4. Jalur lokal (SD/CPU) TIDAK terpanggil selama imageLocalEnabled = false.
 *  5. Preferensi provider (cloudflare/pollinations/auto) mengatur urutan.
 *  6. Jalur lokal hanya jalan bila imageLocalEnabled = true (eksplisit).
 *  7. Timeout provider utama -> fallback ke cadangan.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { ImageGen, CF_MODEL } = require('../lib/imagegen');
const { Toolbox } = require('../lib/tools');

let pass = 0;
let fail = 0;
async function check(name, fn) {
  try {
    await fn();
    pass++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    fail++;
    console.log(`  FAIL  ${name}\n        -> ${err.message}`);
  }
}

// PNG 1x1 valid (base64) supaya deteksi format gambar bekerja nyata.
const PNG_1X1_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG_1X1 = Buffer.from(PNG_1X1_B64, 'base64');

function makeEnv(settings = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-imagegen-'));
  const workspace = path.join(root, 'workspace');
  fs.mkdirSync(workspace, { recursive: true });
  const state = {
    settings: {
      workspace,
      allowWrite: true,
      allowNetwork: true,
      imageProvider: 'auto',
      imageLocalEnabled: false,
      imageTimeoutMs: 5000,
      cloudflareApiToken: 'test-cf-token',
      cloudflareAccountId: 'test-account',
      ...settings,
    },
    agents: [{ id: 'pixel', stats: { toolsUsed: 0 } }],
  };
  const store = {
    ROOT: root,
    WORKSPACE: workspace,
    get: () => state,
    update: (fn) => fn(state),
  };
  return { root, workspace, state, store };
}

function okCloudflare() {
  return async () => new Response(JSON.stringify({ success: true, result: { image: PNG_1X1_B64 } }), {
    status: 200, headers: { 'content-type': 'application/json' },
  });
}

function okPollinations() {
  return async () => new Response(PNG_1X1, { status: 200, headers: { 'content-type': 'image/png' } });
}

async function main() {
  console.log('=== TES GENERATE IMAGE (MOCK PROVIDER) ===');

  await check('sukses provider utama (Cloudflare mock) menyimpan file & mencatat provider', async () => {
    const { workspace, state, store } = makeEnv();
    const calls = [];
    const ig = new ImageGen(store, {
      fetch: async (url, opts) => { calls.push(String(url)); return okCloudflare()(url, opts); },
    });
    const out = await ig.generate('kucing oranye lucu');
    assert.equal(out.provider, 'cloudflare');
    assert.equal(out.model, CF_MODEL);
    assert.ok(out.buffer.length > 0, 'buffer gambar harus terisi');
    assert.equal(out.attempts.filter((a) => a.ok).length, 1);
    assert.equal(calls.length, 1);
    assert.match(calls[0], /api\.cloudflare\.com\/client\/v4\/accounts\/test-account\/ai\/run/);

    // Simpan lewat toolbox (mock fetch disuntik lewat instance ImageGen pada Toolbox)
    const tools = new Toolbox(store);
    tools.imageGenFactory = (s) => new ImageGen(s, { fetch: okCloudflare() });
    let localCalled = false;
    const origLocal = tools.generateImageLocal.bind(tools);
    tools.generateImageLocal = async (...a) => { localCalled = true; return origLocal(...a); };
    const res = await tools.execute('generate_image', { prompt: 'kucing oranye lucu', filename: 'kucing.png' }, { agentId: 'pixel' });
    assert.equal(res.ok, true, `hasil harus ok, dapat: ${res.output}`);
    assert.equal(localCalled, false, 'jalur lokal TIDAK boleh terpanggil');
    assert.match(res.output, /Cloudflare Workers AI/);
    assert.match(res.output, /Provider dipakai: cloudflare/);
    const saved = path.join(workspace, 'kucing.png');
    assert.ok(fs.existsSync(saved), 'file gambar harus tersimpan di workspace');
    assert.ok(fs.statSync(saved).size > 0);
    assert.equal(state.settings.lastImage.provider, 'cloudflare', 'provider terakhir tercatat di state');
    assert.equal(state.settings.lastImage.file, 'kucing.png');
  });

  await check('429 provider utama -> fallback ke Pollinations dan tetap tersimpan', async () => {
    const { store } = makeEnv();
    const seen = [];
    const ig = new ImageGen(store, {
      fetch: async (url) => {
        seen.push(String(url));
        if (String(url).includes('api.cloudflare.com')) {
          return new Response(JSON.stringify({ success: false, errors: [{ code: 3036, message: 'daily free allocation exceeded (429)' }] }), {
            status: 429, headers: { 'content-type': 'application/json', 'retry-after': '30' },
          });
        }
        return okPollinations()(url);
      },
    });
    const out = await ig.generate('pemandangan gunung');
    assert.equal(out.provider, 'pollinations', 'harus pindah ke cadangan Pollinations');
    assert.equal(seen.length, 2, 'dua provider dicoba');
    assert.match(seen[0], /api\.cloudflare\.com/);
    assert.match(seen[1], /image\.pollinations\.ai/);
    const failed = out.attempts.filter((a) => !a.ok);
    assert.equal(failed.length, 1);
    assert.equal(failed[0].provider, 'cloudflare');
    assert.equal(failed[0].status, 429);
    assert.equal(failed[0].rateLimited, true);
    assert.ok(out.attempts[1].ok);
  });

  await check('timeout provider utama -> fallback ke cadangan', async () => {
    const { store } = makeEnv();
    const ig = new ImageGen(store, {
      fetch: async (url) => {
        if (String(url).includes('api.cloudflare.com')) {
          const err = new Error('The operation was aborted due to timeout');
          err.name = 'TimeoutError';
          throw err;
        }
        return okPollinations()(url);
      },
    });
    const out = await ig.generate('rumah adat');
    assert.equal(out.provider, 'pollinations');
    assert.equal(out.attempts[0].timeout, true);
  });

  await check('semua provider gagal -> laporan jelas, tidak ada file, tidak kembali ke lokal', async () => {
    const { workspace, state, store } = makeEnv();
    const tools = new Toolbox(store);
    tools.imageGenFactory = (s) => new ImageGen(s, {
      fetch: async (url) => {
        if (String(url).includes('api.cloudflare.com')) {
          return new Response('{"success":false,"errors":[{"message":"Insufficient credits"}]}', { status: 402, headers: { 'content-type': 'application/json' } });
        }
        return new Response('rate limited', { status: 429, headers: { 'content-type': 'text/plain' } });
      },
    });
    let localCalled = false;
    const origLocal = tools.generateImageLocal.bind(tools);
    tools.generateImageLocal = async (...a) => { localCalled = true; return origLocal(...a); };

    const res = await tools.execute('generate_image', { prompt: 'apa saja', filename: 'gagal.png' }, { agentId: 'pixel' });
    assert.equal(res.ok, false, 'hasil harus gagal');
    assert.match(res.output, /semua provider gambar luar gagal/i);
    assert.match(res.output, /cloudflare/i);
    assert.match(res.output, /pollinations/i);
    assert.match(res.output, /TIDAK dipakai otomatis/i);
    assert.equal(localCalled, false, 'jalur lokal tidak boleh dipanggil saat semua provider gagal');
    assert.equal(fs.existsSync(path.join(workspace, 'gagal.png')), false, 'tidak boleh ada file tersimpan');
    assert.equal(state.settings.lastImage, undefined, 'tidak boleh mencatat lastImage saat gagal');
  });

  await check('preferensi provider mengatur urutan (pollinations dulu, cloudflare cadangan)', async () => {
    const { store } = makeEnv({ imageProvider: 'pollinations' });
    const order = new ImageGen(store).providerOrder();
    assert.deepEqual(order, ['pollinations', 'cloudflare']);

    const seen = [];
    const ig = new ImageGen(store, {
      fetch: async (url) => {
        seen.push(String(url));
        return okPollinations()(url);
      },
    });
    const out = await ig.generate('bunga');
    assert.equal(out.provider, 'pollinations');
    assert.equal(seen.length, 1, 'provider utama sukses -> cadangan tidak dipanggil');
  });

  await check('auto: cloudflare gagal (tanpa kredensial) -> pollinations', async () => {
    const { store, state } = makeEnv({ cloudflareApiToken: '', cloudflareAccountId: '' });
    const ig = new ImageGen(store, { fetch: okPollinations() });
    // Paksa tidak ada kredensial dari 9router agar tes deterministik.
    ig.cloudflareCredentials = () => null;
    const out = await ig.generate('kucing');
    assert.equal(out.provider, 'pollinations');
    assert.match(out.attempts[0].error, /belum dikonfigurasi/i);
    assert.equal(state.settings.imageLocalEnabled, false);
  });

  await check('jalur lokal hanya aktif bila imageLocalEnabled = true (eksplisit)', async () => {
    const { store, state } = makeEnv({ imageLocalEnabled: true });
    const tools = new Toolbox(store);
    tools.imageGenFactory = () => new ImageGen(store, { fetch: okCloudflare() });
    let localCalled = false;
    tools.generateImageLocal = async () => { localCalled = true; return 'LOKAL DIPANGGIL'; };
    const res = await tools.execute('generate_image', { prompt: 'uji lokal', filename: 'lokal.png' }, { agentId: 'pixel' });
    assert.equal(localCalled, true, 'jalur lokal harus dipanggil saat imageLocalEnabled = true');
    assert.equal(res.ok, true);
    assert.match(res.output, /LOKAL DIPANGGIL/);
    assert.equal(state.settings.imageLocalEnabled, true);
  });

  await check('describe() tidak membocorkan token/secret', async () => {
    const { store } = makeEnv({ cloudflareApiToken: 'rahasia-sekali-123', cloudflareAccountId: 'acct-1' });
    const info = new ImageGen(store).describe();
    const json = JSON.stringify(info);
    assert.equal(/rahasia-sekali-123/.test(json), false, 'token tidak boleh muncul di describe()');
    assert.equal(/acct-1/.test(json), false, 'account id tidak perlu diekspos');
    assert.equal(info.localPrimary, false, 'lokal bukan jalur utama');
    assert.equal(info.cloudflareConfigured, true);
    assert.deepEqual(info.order, ['cloudflare', 'pollinations']);
  });

  console.log(`\n=== RINGKASAN: ${pass} lulus, ${fail} gagal ===`);
  if (fail > 0) process.exit(1);
}

main().catch((err) => { console.error(err); process.exit(1); });
