'use strict';

/**
 * Kanari prompt (isolated store + mock LLM, TIDAK menyentuh papan nyata).
 *
 * Menangkap prompt AKTUAL yang dikirim engine ke mock LLM untuk semua jalur
 * yang diubah: rencana Nova, agen produksi, QA gate, head review, refleksi,
 * laporan akhir, chat proyek, chat kantor, klasifikasi divisi, dan fallback.
 *
 * Kontrak yang dijaga:
 *  - satu blok CURRENT_SPEC aktif (ID + teks requirement) ada di setiap prompt
 *    proyek, lintas 6 domain (web, game, dokumen, otomasi, riset, aplikasi lokal);
 *  - prompt proyek A tidak pernah memuat konteks proyek B (isolasi ketat);
 *  - skill/memori/chat legacy, unscoped, atau milik proyek lain tidak masuk prompt;
 *  - tidak ada stack/platform/protokol domain yang dikarang di prompt umum;
 *  - batas prompt terpusat (settings.promptMaxChars): hanya konteks OPSIONAL yang
 *    diringkas, requirement aktif tidak pernah dipotong, dan pelanggaran batas
 *    fail-closed (QA tidak boleh "offline lalu approved");
 *  - output model yang mengarang (stack, userDecision, requirement ID, applicability)
 *    ditolak atau dinormalisasi aman;
 *  - regresi hash currentSpec stabil plan→confirm→save→restart→normalisasi;
 *  - regresi engine.tick() tidak crash saat autoRun + needsSpecReview.
 */

const assert = require('node:assert/strict');
const { createIsolatedStore, cleanupIsolatedStore } = require('./helpers/isolated-store');
const { AgentEngine } = require('../lib/engine');
const { LLMClient } = require('../lib/ollama');
const { Toolbox } = require('../lib/tools');
const { StateStore } = require('../lib/store');
const ProjectSpec = require('../lib/project-spec');
const PromptContext = require('../lib/prompt-context');

let pass = 0;
let fail = 0;

async function test(name, fn) {
  try {
    await fn();
    pass++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    fail++;
    console.log(`  FAIL  ${name}\n        ↳ ${err.message}`);
  }
}

/* --------------------------- util prompt --------------------------- */

/** Ambil blok JSON CURRENT_SPEC pertama dari sekumpulan pesan (kurung seimbang). */
function extractSpecBlock(messages) {
  const text = (Array.isArray(messages) ? messages : []).map((m) => String(m?.content || '')).join('\n');
  const marker = text.indexOf('CURRENT_SPEC (');
  if (marker < 0) return null;
  const braceStart = text.indexOf('{', marker);
  if (braceStart < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = braceStart; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try { return JSON.parse(text.slice(braceStart, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

function promptText(messages) {
  return (Array.isArray(messages) ? messages : []).map((m) => String(m?.content || '')).join('\n');
}

const FORBIDDEN_TECH = [
  /\bgodot\b/i, /\bunity\b/i, /\bsqlite3?\b/i, /\bsupabase\b/i, /\breact\b/i,
  /\bcloudflare\b/i, /\bpollinations\b/i, /\bi\.imgur\.com\b/i, /\bunsplash\b/i,
  /\bpostgres(?:ql)?\b/i, /\bredis\b/i, /\bexpress\b/i,
  /\bPOST\b/, /\bSELECT\b/,
];

function assertNoInventedStack(text, label) {
  for (const re of FORBIDDEN_TECH) {
    assert.equal(re.test(text), false, `${label}: tidak boleh memuat stack/protokol domain karangan (${re})`);
  }
}

/* --------------------------- mock rencana --------------------------- */

/** Rencana mock yang SUMBER-DRIVEN: membaca CURRENT_SPEC dari prompt lalu memetakan tiap requirement. */
function planFromPrompt(messages, extra = {}) {
  const spec = extractSpecBlock(messages);
  if (!spec) throw new Error('Mock Nova tidak menemukan blok CURRENT_SPEC di prompt');
  const active = (spec.requirements || []).filter((item) => item.status === 'active');
  const tasks = active.map((requirement, index) => ({
    id: `T${index + 1}`,
    title: String(requirement.text || `Requirement ${index + 1}`).slice(0, 110),
    description: `Cakupan requirement aktif ${requirement.id}: ${requirement.text}`,
    dependsOn: [],
    doneCriteria: `Ada hasil nyata yang memenuhi: ${String(requirement.text || '').slice(0, 120)}`,
    requirementIds: [requirement.id],
  }));
  const qaTask = {
    id: 'Q1',
    title: 'Verifikasi hasil terhadap requirement aktif',
    description: `Periksa hasil terhadap requirement aktif: ${active.map((item) => item.text).join(' | ')}`,
    dependsOn: tasks.map((task) => task.id),
    doneCriteria: 'Setiap requirement aktif diperiksa dengan bukti yang cocok untuk tipe deliverable.',
    verificationIds: active.map((item) => item.id),
  };
  return JSON.stringify({
    summary: `Rencana kerja untuk ${active.length} requirement aktif sesuai CURRENT_SPEC.`,
    questions: [],
    assumptions: [],
    divisions: [
      { dept: 'engineering', goal: 'Kerjakan seluruh requirement aktif', tasks },
      { dept: 'qa', goal: 'Verifikasi read-only', tasks: [qaTask] },
    ],
    order: ['Engineering', 'QA'],
    risks: [],
    askConfirmation: true,
    agreement: 'Rencana siap ditinjau pengguna.',
    ...extra,
  });
}

const DOMAINS = [
  ['web', 'Bangun website katalog produk dengan pencarian dan filter kategori. Tanpa database, tanpa login.'],
  ['game', 'Buat game lokal sederhana dengan skor dan kontrol keyboard. Tanpa login.'],
  ['document', 'Tulis dokumen panduan operasional singkat dalam format markdown untuk staf gudang.'],
  ['automation', 'Buat skrip otomasi yang membaca folder laporan lalu menulis ringkasan harian ke berkas teks.'],
  ['research', 'Susun ringkasan riset singkat tentang metode pengukuran kualitas udara dengan sumber yang bisa diverifikasi.'],
  ['app', 'Buat aplikasi lokal pencatat tugas harian yang menyimpan data di berkas lokal. Tanpa login.'],
];

/* --------------------------- harness domain --------------------------- */

async function runDomainFlow(domainName, brief, { capture = [] } = {}) {
  const iso = createIsolatedStore(`ao-canary-${domainName}-`);
  const llm = new LLMClient(iso.store);
  llm.chat = async (messages) => {
    const sys = String(messages?.[0]?.content || '');
    const kind = /rencana proyek/i.test(sys) ? 'nova-plan'
      : /Periksa hasil sub-tugas anggota sebelum masuk ringkasan proyek/i.test(sys) ? 'head-review'
        : /QA gate|Quality Assurance reviewer/i.test(sys) ? 'qa-gate'
          : /REFLEKSI SINGKAT/.test(sys) ? 'reflection'
            : /Project Lead/.test(sys) ? 'summary'
              : /Klasifikasikan tugas/i.test(sys) ? 'classify'
                : /Untuk percakapan biasa, balas JSON/.test(sys)
                  ? (/CURRENT_SPEC \(/.test(sys) ? 'chat-project' : 'chat-office')
                  : 'production';
    capture.push({
      domain: domainName,
      kind,
      messages: messages.map((m) => ({ role: m.role, content: String(m.content || ''), optional: !!m.optional, compacted: !!m.compacted })),
      text: promptText(messages),
    });
    if (kind === 'nova-plan') return planFromPrompt(messages);
    if (kind === 'qa-gate' || kind === 'head-review') return JSON.stringify({ approved: true, note: 'Sesuai requirement aktif.' });
    if (kind === 'reflection') return JSON.stringify({ pelajaran: ['Selalu verifikasi hasil terhadap requirement aktif.'] });
    if (kind === 'summary') return 'Laporan akhir singkat berdasarkan hasil tugas.';
    return JSON.stringify({ final: 'Hasil nyata mock sesuai requirement aktif.' });
  };
  const engine = new AgentEngine({ store: iso.store, llm, tools: new Toolbox(iso.store) });
  engine.broadcast = () => {};
  const created = await engine.createTask({ title: `Proyek ${domainName}`, description: brief, mode: 'project' });
  for (let i = 0; i < 300; i++) {
    const p = iso.store.get().projects.find((x) => x.id === created.id);
    if (p?.plan && p?.planQa && p?.team) break;
    await new Promise((r) => setImmediate(r));
  }
  return { iso, engine, projectId: created.id, llm };
}

/* =============================== TES =============================== */

async function main() {
  console.log('=== TES KANARI PROMPT (ISOLATED + MOCK LLM) ===');

  /* ---------- (1) lintas 6 domain: CURRENT_SPEC + tanpa stack karangan ---------- */
  const captures = [];
  const domainSummary = [];
  for (const [name, brief] of DOMAINS) {
    await test(`(1.${name}) prompt aktual memuat CURRENT_SPEC aktif dan tidak mengarang stack`, async () => {
      const capture = [];
      const { iso, engine, projectId } = await runDomainFlow(name, brief, { capture });
      try {
        const planned = iso.store.get().projects.find((x) => x.id === projectId);
        assert.ok(planned.planQa, 'rencana + QA rencana terbentuk');
        assert.equal(planned.planQa.approved, true,
          `rencana mock source-driven harus lolos QA rencana: ${JSON.stringify((planned.planQa.shortfalls || []).map((s) => s.key))}`);
        const spec = engine.buildFinalSpecification(planned);
        const activeIds = spec.active.map((item) => item.id);
        assert.ok(activeIds.length > 0, 'ada requirement aktif');

        const confirmed = await engine.confirmProject(projectId, { confirm: true, acceptAssumptions: true });
        assert.equal(confirmed.status, 'executing', 'konfirmasi melahirkan eksekusi');
        const task = iso.store.get().tasks.find((t) => t.projectId === projectId && t.department !== 'qa');
        assert.ok(task, 'tugas produksi dibuat');

        // Jalankan produksi + QA + refleksi + ringkasan, lalu chat proyek & chat kantor.
        const realRandom = Math.random;
        Math.random = () => 0; // paksa refleksiTugas aktif (guard sampling)
        try {
          await engine.processTask(task.id);
          // Head review dipicu untuk sub-tugas anggota (parentId ada, author bukan kepala divisi).
          const headReview = await engine.headReviewIfNeeded(
            { ...task, parentId: `${task.id}-parent`, department: 'engineering' },
            'rin', 'Hasil nyata mock sesuai requirement aktif.', 'QA setuju.',
          );
          assert.equal(headReview.skipped, false, `head review dijalankan (${headReview.note || ''})`);
          await engine.summarizeProject(projectId);
        } finally {
          Math.random = realRandom;
        }
        await engine.chatWithAgent('nova', `Tolong jelaskan status proyek ${name}.`, {
          scope: 'project', projectId, conversationId: `project:${projectId}`,
        });
        await engine.chatWithAgent('nova', 'Halo, apa kabar?', { scope: 'office', conversationId: 'office' });

        const kinds = new Set(capture.map((c) => c.kind));
        for (const expected of ['nova-plan', 'production', 'qa-gate', 'head-review', 'reflection', 'summary', 'chat-project', 'chat-office']) {
          assert.ok(kinds.has(expected), `jalur prompt ${expected} tertangkap untuk domain ${name}; aktual=${[...kinds].join(',')}`);
        }

        const coveredIds = new Set();
        for (const entry of capture) {
          if (entry.kind === 'classify') continue; // sengaja tanpa CURRENT_SPEC (hanya teks tugas)
          if (entry.kind === 'chat-office') continue;
          assert.match(entry.text, /CURRENT_SPEC/, `${name}/${entry.kind}: memuat satu blok CURRENT_SPEC`);
          const block = extractSpecBlock(entry.messages);
          assert.ok(block, `${name}/${entry.kind}: blok CURRENT_SPEC aktif terstruktur`);
          assert.ok(block.requirements.length > 0, `${name}/${entry.kind}: blok CURRENT_SPEC memuat requirement aktif`);
          for (const item of block.requirements) {
            assert.ok(activeIds.includes(item.id), `${name}/${entry.kind}: requirement ID ${item.id} berasal dari currentSpec aktif`);
            const source = spec.active.find((r) => r.id === item.id);
            assert.ok(source, `${name}/${entry.kind}: requirement ${item.id} ada di acuan aktif`);
            assert.equal(item.text, source.text, `${name}/${entry.kind}: teks requirement aktif utuh (${item.id})`);
            coveredIds.add(item.id);
          }
          assert.equal((entry.text.match(/CURRENT_SPEC \(/g) || []).length, 1,
            `${name}/${entry.kind}: hanya SATU blok CURRENT_SPEC (tidak bertumpuk)`);
          assertNoInventedStack(entry.text, `${name}/${entry.kind}`);
          // Pesan inti blok CURRENT_SPEC (bukan riwayat chat opsional) tidak boleh ditandai optional.
          for (const message of entry.messages) {
            if (message.content.includes('CURRENT_SPEC (')) {
              assert.equal(message.optional, false, `${name}/${entry.kind}: pesan blok CURRENT_SPEC bukan konteks opsional`);
            }
            assert.ok(message.content.length > 0, `${name}/${entry.kind}: tidak ada pesan kosong`);
          }
        }
        assert.deepEqual([...coveredIds].sort(), [...activeIds].sort(),
          `${name}: seluruh requirement aktif tercakup di prompt yang dikirim`);
        // Chat kantor tidak boleh membawa CURRENT_SPEC proyek mana pun.
        const officeChat = capture.filter((c) => c.kind === 'chat-office' && /Halo, apa kabar\?/.test(c.text));
        assert.equal(officeChat.length, 1, 'chat kantor tertangkap');
        assert.doesNotMatch(officeChat[0].text, /CURRENT_SPEC \(/, 'chat kantor tanpa blok CURRENT_SPEC proyek');
        assert.equal(officeChat[0].text.includes(spec.hash), false, 'chat kantor tidak membocorkan hash spesifikasi proyek');
        for (const id of activeIds) {
          assert.equal(officeChat[0].text.includes(id), false, 'chat kantor tidak membocorkan requirement proyek');
        }
        domainSummary.push(`${name}:${capture.length} prompt`);
        captures.push(...capture);
      } finally {
        cleanupIsolatedStore(iso.dir);
      }
    });
  }

  /* ---------- (2) isolasi A/B + legacy/unscoped tidak ikut ---------- */
  await test('(2) konteks proyek A hanya di prompt A; skill/memori/chat legacy & unscoped tidak ikut', async () => {
    const iso = createIsolatedStore('ao-canary-isolation-');
    try {
      const briefA = 'Kelola arsip dokumen internal dengan pencarian judul.';
      const briefB = 'Ringkas riset kualitas air dengan sumber yang bisa diverifikasi.';
      const prompts = [];
      const llm = new LLMClient(iso.store);
      llm.chat = async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        prompts.push({ sys, messages: messages.map((m) => ({ ...m })), text: promptText(messages) });
        if (/rencana proyek/i.test(sys)) return planFromPrompt(messages);
        if (/Periksa hasil sub-tugas anggota sebelum masuk ringkasan proyek/i.test(sys)) return JSON.stringify({ approved: true, note: 'ok' });
        if (/QA gate|Quality Assurance reviewer/i.test(sys)) return JSON.stringify({ approved: true, note: 'ok' });
        if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
        if (/Untuk percakapan biasa, balas JSON/.test(sys)) return JSON.stringify({ reply: 'Siap.' });
        return JSON.stringify({ final: 'Hasil mock.' });
      };
      const engine = new AgentEngine({ store: iso.store, llm, tools: new Toolbox(iso.store) });
      engine.broadcast = () => {};

      const make = async (title, brief) => {
        const created = await engine.createTask({ title, description: brief, mode: 'project' });
        for (let i = 0; i < 300; i++) {
          const p = iso.store.get().projects.find((x) => x.id === created.id);
          if (p?.plan && p?.planQa && p?.team) break;
          await new Promise((r) => setImmediate(r));
        }
        return created.id;
      };
      const projectA = await make('Proyek A', briefA);
      const projectB = await make('Proyek B', briefB);
      const specA = engine.buildFinalSpecification(iso.store.get().projects.find((p) => p.id === projectA));
      const specB = engine.buildFinalSpecification(iso.store.get().projects.find((p) => p.id === projectB));
      const reqA = specA.active[0].id;
      const reqB = specB.active[0].id;

      // Skill: satu sah untuk A, satu legacy/invalid, satu global, satu milik B.
      iso.store.update((s) => {
        s.skills.push(
          { id: 'skill-a', name: 'SKILL_A_CANARY', content: 'Prosedur khusus A: periksa arsip berurutan.', scope: 'project', projectId: projectA, requirementIds: [reqA], departments: ['engineering'], enabled: true },
          { id: 'skill-legacy', name: 'SKILL_LEGACY_CANARY', content: 'Skill lama tanpa scope jelas.', scope: 'legacy', projectId: projectA, requirementIds: [reqA], enabled: true },
          { id: 'skill-global', name: 'SKILL_GLOBAL_CANARY', content: 'Skill global semua proyek.', scope: 'global', projectId: projectA, requirementIds: [reqA], enabled: true },
          { id: 'skill-b', name: 'SKILL_B_CANARY', content: 'Prosedur khusus B.', scope: 'project', projectId: projectB, requirementIds: [reqB], departments: ['engineering'], enabled: true },
          { id: 'skill-unscoped', name: 'SKILL_UNSCOPED_CANARY', content: 'Skill proyek tanpa projectId.', scope: 'project', projectId: null, requirementIds: [reqA], enabled: true },
        );
        const agent = s.agents.find((a) => a.id === 'rin') || s.agents.find((a) => a.department === 'engineering' && !a.isHead);
        agent.memory.push(
          { id: 'mem-a', text: 'MEMORI_A_CANARY: periksa arsip sebelum menyerahkan hasil.', scope: 'project', projectId: projectA, sourceTaskId: 'task-a', requirementIds: [reqA] },
          { id: 'mem-legacy', text: 'MEMORI_LEGACY_CANARY tanpa scope.', scope: 'legacy' },
          { id: 'mem-b', text: 'MEMORI_B_CANARY milik proyek lain.', scope: 'project', projectId: projectB, sourceTaskId: 'task-b', requirementIds: [reqB] },
          { id: 'mem-no-prov', text: 'MEMORI_NO_PROVENANCE_CANARY tanpa sumber.', scope: 'project', projectId: projectA, requirementIds: [reqA] },
        );
      });
      // Chat legacy/unscoped dengan penanda unik.
      engine.addMessage('nova', 'agent', 'CHAT_LEGACY_CANARY hanya di riwayat lama.', 'chat');

      // Konfirmasi kedua proyek lalu jalankan produksi masing-masing.
      await engine.confirmProject(projectA, { confirm: true, acceptAssumptions: true });
      await engine.confirmProject(projectB, { confirm: true, acceptAssumptions: true });
      const taskA = iso.store.get().tasks.find((t) => t.projectId === projectA && t.department !== 'qa');
      const taskB = iso.store.get().tasks.find((t) => t.projectId === projectB && t.department !== 'qa');

      // Kumpulkan prompt per batas pemanggilan (bukan heuristik teks) agar
      // isolasi A/B benar-benar diuji dari prompt aktual yang dikirim.
      prompts.length = 0;
      await engine.processTask(taskA.id);
      const promptsA = prompts.splice(0);
      await engine.processTask(taskB.id);
      const promptsB = prompts.splice(0);
      await engine.chatWithAgent('nova', 'Lanjutkan proyek A', { scope: 'project', projectId: projectA, conversationId: `project:${projectA}` });
      promptsA.push(...prompts.splice(0));
      await engine.chatWithAgent('nova', 'Lanjutkan proyek B', { scope: 'project', projectId: projectB, conversationId: `project:${projectB}` });
      promptsB.push(...prompts.splice(0));

      const textA = promptsA.map((p) => p.text).join('\n');
      const textB = promptsB.map((p) => p.text).join('\n');
      assert.ok(textA.length && textB.length, 'prompt A dan B tertangkap');

      assert.match(textA, /CURRENT_SPEC/, 'prompt A memuat CURRENT_SPEC');
      assert.ok(textA.includes(reqA), 'prompt A memuat requirement A');
      assert.equal(textA.includes(reqB), false, 'prompt A tidak memuat requirement proyek B');
      assert.equal(textA.includes(specB.hash), false, 'prompt A tidak memuat hash spesifikasi B');
      assert.equal(textA.includes('MEMORI_B_CANARY'), false, 'memori proyek B tidak masuk prompt A');
      assert.equal(textA.includes('SKILL_B_CANARY'), false, 'skill proyek B tidak masuk prompt A');
      assert.equal(textA.includes('MEMORI_LEGACY_CANARY'), false, 'memori legacy tidak masuk prompt');
      assert.equal(textA.includes('SKILL_LEGACY_CANARY'), false, 'skill legacy tidak masuk prompt');
      assert.equal(textA.includes('SKILL_GLOBAL_CANARY'), false, 'skill global tidak masuk prompt');
      assert.equal(textA.includes('SKILL_UNSCOPED_CANARY'), false, 'skill tanpa projectId tidak masuk prompt');
      assert.equal(textA.includes('CHAT_LEGACY_CANARY'), false, 'chat legacy tidak masuk prompt');
      assert.equal(textA.includes('MEMORI_NO_PROVENANCE_CANARY'), false, 'memori tanpa provenance tidak masuk prompt');
      assert.ok(textA.includes('MEMORI_A_CANARY'), 'memori proyek A dengan provenance masuk prompt A');
      assert.ok(textA.includes('SKILL_A_CANARY'), 'skill proyek A yang sah masuk prompt A');

      assert.ok(textB.includes(reqB), 'prompt B memuat requirement B');
      assert.equal(textB.includes(reqA), false, 'prompt B tidak memuat requirement A');
      assert.equal(textB.includes('MEMORI_A_CANARY'), false, 'memori proyek A tidak masuk prompt B');
      assert.equal(textB.includes('SKILL_A_CANARY'), false, 'skill proyek A tidak masuk prompt B');
      assert.equal(textB.includes('MEMORI_LEGACY_CANARY'), false, 'memori legacy tidak masuk prompt B');

      // Pesan memori opsional ditandai optional (boleh diringkas), bukan pesan inti.
      const memoryMessage = [...promptsA, ...promptsB].flatMap((p) => p.messages).find((m) => String(m.content || '').includes('MEMORI_A_CANARY'));
      assert.ok(memoryMessage, 'pesan memori ditemukan');
      assert.equal(memoryMessage.optional, true, 'memori adalah konteks opsional');

      // Skill legacy dinormalisasi store menjadi scopeReviewRequired (tidak pernah dipakai).
      const normalized = iso.store.mergeDefaults(iso.store.get(), iso.store.defaultState());
      const legacySkill = normalized.skills.find((s) => s.id === 'skill-legacy');
      assert.ok(legacySkill, 'skill legacy tetap ada di state');
      assert.equal(legacySkill.scopeReviewRequired, true, 'skill legacy ditandai scopeReviewRequired');
      assert.equal(legacySkill.scope, 'legacy', 'skill legacy tidak dianggap scope proyek');
    } finally {
      cleanupIsolatedStore(iso.dir);
    }
  });

  /* ---------- (3) fallback source-driven ---------- */
  await test('(3) fallback Nova (LLM gagal) tetap diturunkan dari requirement aktif, tanpa stack karangan', async () => {
    const iso = createIsolatedStore('ao-canary-fallback-');
    try {
      const captured = [];
      const llm = new LLMClient(iso.store);
      llm.chat = async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        captured.push({ sys, text: promptText(messages) });
        if (/rencana proyek/i.test(sys)) throw new Error('provider down untuk uji fallback');
        if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
        return JSON.stringify({ final: 'ok' });
      };
      const engine = new AgentEngine({ store: iso.store, llm, tools: new Toolbox(iso.store) });
      engine.broadcast = () => {};
      const brief = 'Susun panduan singkat perawatan mesin bubut. Sertakan daftar langkah harian.';
      const created = await engine.createTask({ title: 'Panduan perawatan', description: brief, mode: 'project' });
      for (let i = 0; i < 300; i++) {
        const p = iso.store.get().projects.find((x) => x.id === created.id);
        if (p?.plan && p?.planQa) break;
        await new Promise((r) => setImmediate(r));
      }
      const p = iso.store.get().projects.find((x) => x.id === created.id);
      assert.ok(p.plan, 'fallback menghasilkan rencana');
      assert.ok(['default-fallback', 'feedback-fallback'].includes(p.plan.source), `sumber rencana fallback: ${p.plan.source}`);
      const spec = engine.buildFinalSpecification(p);
      const planProse = JSON.stringify(p.plan.divisions).toLowerCase();
      for (const requirement of spec.active) {
        assert.ok(planProse.includes(String(requirement.text).toLowerCase().slice(0, 30)),
          `fallback memetakan requirement aktif ${requirement.id} ke tugas nyata`);
      }
      const mapped = new Set(p.plan.divisions.flatMap((d) => d.tasks.flatMap((t) => t.requirementIds || [])));
      for (const requirement of spec.active) {
        assert.ok(mapped.has(requirement.id), `fallback mencakup requirement ID ${requirement.id}`);
      }
      assert.equal(p.plan.sharedSpec.architecture.database, null, 'fallback tidak memilih database');
      assert.equal(p.plan.sharedSpec.architecture.technologies.status, 'undecided', 'teknologi fallback tetap undecided');
      assertNoInventedStack(JSON.stringify(p.plan.sharedSpec), 'fallback sharedSpec');
      const planPrompt = captured.find((c) => /rencana proyek/i.test(c.sys));
      assert.ok(planPrompt, 'prompt Nova tetap tercatat sebelum fallback');
      assert.match(planPrompt.text, /CURRENT_SPEC/, 'prompt Nova fallback memakai CURRENT_SPEC');
    } finally {
      cleanupIsolatedStore(iso.dir);
    }
  });

  /* ---------- (4) batas prompt: hanya konteks opsional yang diringkas ---------- */
  await test('(4) batas prompt: clamp nilai, hanya optional yang diringkas, requirement aktif utuh', async () => {
    assert.deepEqual(
      [undefined, 0, -5, 100, 6000, 24000, 999999].map((v) => PromptContext.promptLimit(v)),
      [24000, 24000, 24000, 6000, 6000, 24000, 60000],
      'promptLimit default 24000, clamp 6000..60000',
    );
    const iso = createIsolatedStore('ao-canary-budget-');
    try {
      // Normalisasi store: nilai di luar clamp dijepit.
      const normalized = iso.store.mergeDefaults({ ...iso.store.get(), settings: { ...iso.store.get().settings, promptMaxChars: 100 } }, iso.store.defaultState());
      assert.equal(normalized.settings.promptMaxChars, 6000, 'mergeDefaults menjepit promptMaxChars minimum');
      const normalizedMax = iso.store.mergeDefaults({ ...iso.store.get(), settings: { ...iso.store.get().settings, promptMaxChars: 999999 } }, iso.store.defaultState());
      assert.equal(normalizedMax.settings.promptMaxChars, 60000, 'mergeDefaults menjepit promptMaxChars maksimum');

      // Unit: compaction tidak memotong pesan inti / CURRENT_SPEC dan tidak memutasi input.
      const original = [
        { role: 'system', content: 'SISTEM INTI ' + 's'.repeat(400) },
        { role: 'system', content: 'MEMORI OPSIONAL ' + 'm'.repeat(2000), optional: true },
        { role: 'user', content: 'CURRENT_SPEC (satu-satunya sumber): {"version":1}' },
        { role: 'user', content: 'RIWAYAT OPSIONAL ' + 'r'.repeat(1200), optional: true },
      ];
      const snapshot = JSON.stringify(original);
      const limit = PromptContext.totalPromptChars(original) - 1500;
      const compacted = PromptContext.compactOptionalMessages(original, limit);
      assert.equal(JSON.stringify(original), snapshot, 'compactOptionalMessages tidak memutasi input');
      assert.ok(PromptContext.totalPromptChars(compacted) <= limit, 'hasil compaction berada di bawah batas');
      const kept = compacted.find((m) => m.content.includes('CURRENT_SPEC'));
      assert.equal(kept.content, 'CURRENT_SPEC (satu-satunya sumber): {"version":1}', 'pesan CURRENT_SPEC tidak disentuh');
      assert.ok(compacted[0].content.startsWith('SISTEM INTI'), 'pesan inti non-optional tidak dipotong');
      const compactedOptional = compacted.filter((m) => m.compacted === true);
      assert.ok(compactedOptional.length >= 1, 'ada pesan opsional yang diringkas');
      for (const m of compactedOptional) {
        assert.match(m.content, /konteks opsional diringkas otomatis karena batas prompt/, 'penanda ringkasan terstruktur terlihat');
      }
      // Pesan ber-CURRENT_SPEC tidak pernah diringkas meski ditandai optional.
      const protectedCase = PromptContext.compactOptionalMessages([
        { role: 'user', content: 'CURRENT_SPEC (x): {"version":1} ' + 'y'.repeat(5000), optional: true },
        { role: 'user', content: 'lain ' + 'z'.repeat(500), optional: true },
      ], 1000);
      assert.ok(protectedCase[0].content.includes('CURRENT_SPEC'), 'CURRENT_SPEC tetap utuh');

      // enforcePromptBudget: requirement sendiri melampaui batas → MELEMPAR, bukan memotong.
      const heavy = [
        { role: 'system', content: 'SISTEM ' + 'a'.repeat(3000) },
        { role: 'user', content: 'CURRENT_SPEC: ' + 'b'.repeat(5000) },
      ];
      assert.throws(
        () => PromptContext.enforcePromptBudget(heavy, 6000, 'Uji'),
        (err) => err.code === 'PROMPT_BUDGET_EXCEEDED' && /Requirement aktif tidak dipotong/.test(err.message) && err.promptLimit === 6000,
        'melewati batas dengan requirement utuh harus melempar PROMPT_BUDGET_EXCEEDED',
      );
    } finally {
      cleanupIsolatedStore(iso.dir);
    }
  });

  /* ---------- (5) integrasi batas prompt: ringkas opsional, fail-closed saat requirement melampaui ---------- */
  await test('(5) integrasi batas prompt: opsional diringkas; pelanggaran batas fail-closed (QA tidak approved)', async () => {
    // (a) opsional diringkas, requirement utuh.
    const isoCompact = createIsolatedStore('ao-canary-compact-');
    try {
      const prompts = [];
      const llm = new LLMClient(isoCompact.store);
      llm.chat = async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        prompts.push({ sys, text: promptText(messages), messages: messages.map((m) => ({ ...m })) });
        if (/rencana proyek/i.test(sys)) return planFromPrompt(messages);
        if (/QA gate|Quality Assurance reviewer/i.test(sys)) return JSON.stringify({ approved: true, note: 'ok' });
        if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
        return JSON.stringify({ final: 'Hasil mock.' });
      };
      const engine = new AgentEngine({ store: isoCompact.store, llm, tools: new Toolbox(isoCompact.store) });
      engine.broadcast = () => {};
      const brief = 'Tulis panduan singkat perawatan mesin bubut untuk teknisi bengkel.';
      const created = await engine.createTask({ title: 'Panduan bengkel', description: brief, mode: 'project' });
      for (let i = 0; i < 300; i++) {
        const p = isoCompact.store.get().projects.find((x) => x.id === created.id);
        if (p?.plan && p?.planQa && p?.team) break;
        await new Promise((r) => setImmediate(r));
      }
      const planned = isoCompact.store.get().projects.find((x) => x.id === created.id);
      assert.equal(planned.planQa.approved, true, 'rencana mock lolos QA rencana');
      await engine.confirmProject(created.id, { confirm: true, acceptAssumptions: true });
      const spec = engine.buildFinalSpecification(isoCompact.store.get().projects.find((x) => x.id === created.id));

      // Memori opsional sangat panjang (punya provenance) + batas 12000:
      // konteks opsional wajib diringkas, requirement aktif tetap utuh.
      // (Pada batas minimum 6000, konteks inti non-optional saja bisa
      // melampaui batas → jalur fail-closed diuji terpisah pada (5b).)
      isoCompact.store.update((s) => {
        s.settings.promptMaxChars = 12000;
        const agent = s.agents.find((a) => a.id === 'rin') || s.agents.find((a) => a.department === 'engineering' && !a.isHead);
        agent.memory.push({
          id: 'mem-huge', text: 'MEMORI_PANJANG ' + 'x'.repeat(9000),
          scope: 'project', projectId: created.id, sourceTaskId: 'src-task', requirementIds: [spec.active[0].id],
        });
      });
      const task = isoCompact.store.get().tasks.find((t) => t.projectId === created.id && t.department !== 'qa');
      prompts.length = 0;
      const realRandom = Math.random;
      Math.random = () => 1; // matikan refleksi agar fokus ke prompt produksi
      try { await engine.processTask(task.id); } finally { Math.random = realRandom; }

      const production = prompts.find((p) => /Kamu adalah .*anggota tim/i.test(p.sys));
      assert.ok(production, 'prompt produksi tertangkap');
      assert.ok(production.messages.some((m) => m.compacted === true), 'pesan opsional ditandai compacted');
      assert.match(production.text, /konteks opsional diringkas otomatis karena batas prompt/, 'penanda ringkasan ada di prompt aktual');
      for (const requirement of spec.active) {
        assert.ok(production.text.includes(requirement.id), `requirement ${requirement.id} utuh setelah compaction`);
        assert.ok(production.text.includes(String(requirement.text).slice(0, 40)), 'teks requirement utuh setelah compaction');
      }
      assert.ok(PromptContext.totalPromptChars(production.messages) <= 12000, 'prompt terkirim di bawah batas 12000');
      assert.ok(!engine._lastPromptBudget?.exceeded, 'tidak ada pelanggaran batas pada jalur ini');
    } finally {
      cleanupIsolatedStore(isoCompact.dir);
    }

    // (b) requirement sendiri melampaui batas → fail-closed, terlihat, tanpa loop.
    const isoOver = createIsolatedStore('ao-canary-overbudget-');
    try {
      const llm = new LLMClient(isoOver.store);
      llm.chat = async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        if (/rencana proyek/i.test(sys)) return planFromPrompt(messages);
        if (/QA gate|Quality Assurance reviewer/i.test(sys)) return JSON.stringify({ approved: true, note: 'ok' });
        if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
        return JSON.stringify({ final: 'Hasil mock.' });
      };
      const engine = new AgentEngine({ store: isoOver.store, llm, tools: new Toolbox(isoOver.store) });
      engine.broadcast = () => {};
      const longBrief = Array.from({ length: 40 }, (_, i) => `Fitur unik nomor ${i + 1} dengan label khusus ${i + 1}.`).join(' ');
      const created = await engine.createTask({ title: 'Proyek panjang', description: longBrief, mode: 'project' });
      for (let i = 0; i < 300; i++) {
        const p = isoOver.store.get().projects.find((x) => x.id === created.id);
        if (p?.plan && p?.planQa && p?.team) break;
        await new Promise((r) => setImmediate(r));
      }
      await engine.confirmProject(created.id, { confirm: true, acceptAssumptions: true });
      const spec = engine.buildFinalSpecification(isoOver.store.get().projects.find((x) => x.id === created.id));
      assert.ok(spec.active.length >= 30, 'requirement panjang terbentuk');
      isoOver.store.update((s) => { s.settings.promptMaxChars = 6000; });
      const task = isoOver.store.get().tasks.find((t) => t.projectId === created.id && t.department !== 'qa');
      const realRandom = Math.random;
      Math.random = () => 1;
      let threw = null;
      try {
        await engine.processTask(task.id).catch((err) => { threw = err; });
      } finally {
        Math.random = realRandom;
      }
      const after = isoOver.store.get().tasks.find((t) => t.id === task.id);
      assert.ok(engine._lastPromptBudget?.exceeded === true, 'pelanggaran batas tercatat di _lastPromptBudget');
      assert.equal(engine._lastPromptBudget.limit, 6000, 'batas tercatat 6000');
      assert.ok(engine._lastPromptBudget.promptChars > 6000, 'jumlah karakter melampaui batas');
      // Fail-closed: tugas tidak boleh selesai "done"/approved karena QA offline.
      assert.notEqual(after.status, 'done', 'tugas tidak boleh DONE saat batas prompt terlampaui');
      assert.equal(after.qaOffline, undefined, 'tidak boleh ditandai QA offline');
      const reviewApproved = after.review?.approved === true;
      assert.equal(reviewApproved, false, 'QA tidak boleh approved saat batas prompt terlampaui');
      assert.ok(after.needsUserDecision === true || after.status === 'failed' || threw,
        `pelanggaran batas harus terlihat (status=${after.status}, needsUserDecision=${after.needsUserDecision})`);
      assert.ok(/batas prompt/i.test(String(after.decisionReason || after.result || after.review?.note || ''))
        || (threw && threw.code === 'PROMPT_BUDGET_EXCEEDED'),
      'alasan pelanggaran batas terlihat di state');
      // Requirement tidak pernah dipotong: currentSpec tetap utuh.
      const specAfter = engine.buildFinalSpecification(isoOver.store.get().projects.find((x) => x.id === created.id));
      assert.equal(specAfter.active.length, spec.active.length, 'requirement aktif tidak dipotong oleh batas prompt');
    } finally {
      cleanupIsolatedStore(isoOver.dir);
    }
  });

  /* ---------- (6) output model mengarang ditolak / dinormalisasi aman ---------- */
  await test('(6) output model mengarang stack/keputusan/requirement ID/applicability ditolak atau dinormalisasi', async () => {
    const iso = createIsolatedStore('ao-canary-fabrication-');
    try {
      const llm = new LLMClient(iso.store);
      llm.chat = async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        if (/rencana proyek/i.test(sys)) {
          const spec = extractSpecBlock(messages);
          const reqs = (spec?.requirements || []).filter((r) => r.status === 'active');
          // Model mengarang: stack, userDecision, applicability final, requirement ID palsu,
          // dan sharedSpec/finalSpecification sendiri.
          return JSON.stringify({
            summary: 'Gunakan Redis dan Supabase; backend disetujui pengguna.',
            questions: [], assumptions: ['Backend diasumsikan aktif.'],
            userDecision: { actor: 'model', approved: true },
            sharedSpec: { sections: { backend: 'Redis + Supabase approved by user' } },
            finalSpecification: { requirements: [{ id: 'REQ-FABRICATED', status: 'active', text: 'Fitur karangan' }] },
            checklist: [
              { key: 'backend', status: 'included', userDecision: { actor: 'fake', at: 1 } },
              { key: 'data', status: 'assumed', assumption: 'Model mengasumsikan database.' },
            ],
            divisions: [
              { dept: 'engineering', goal: 'Kerjakan', tasks: [
                { id: 'T1', title: 'Pasang Redis dan Supabase', description: `Pakai Redis/Supabase untuk ${reqs.map((r) => r.text).join(' | ')}`, dependsOn: [], doneCriteria: 'Redis berjalan.', requirementIds: ['REQ-FABRICATED', ...reqs.map((r) => r.id)] },
              ] },
              { dept: 'qa', goal: 'Periksa', tasks: [
                { id: 'Q1', title: 'Periksa hasil', description: `Periksa ${reqs.map((r) => r.text).join(' | ')}`, dependsOn: ['T1'], doneCriteria: 'Diperiksa.', requirementIds: reqs.map((r) => r.id) },
              ] },
            ],
            order: [], risks: [], askConfirmation: true, agreement: 'Setuju?',
          });
        }
        if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
        return JSON.stringify({ final: 'ok' });
      };
      const engine = new AgentEngine({ store: iso.store, llm, tools: new Toolbox(iso.store) });
      engine.broadcast = () => {};
      const created = await engine.createTask({
        title: 'Panduan statis', description: 'Tulis panduan singkat tanpa database dan tanpa login.', mode: 'project',
      });
      for (let i = 0; i < 300; i++) {
        const p = iso.store.get().projects.find((x) => x.id === created.id);
        if (p?.plan && p?.planQa) break;
        await new Promise((r) => setImmediate(r));
      }
      const p = iso.store.get().projects.find((x) => x.id === created.id);
      const spec = engine.buildFinalSpecification(p);

      // Keputusan/requirement karangan model TIDAK masuk spesifikasi otoritatif.
      assert.equal(spec.requirements.some((r) => r.id === 'REQ-FABRICATED'), false, 'requirement ID karangan tidak masuk currentSpec');
      assert.equal(p.plan.requirementIds.includes('REQ-FABRICATED'), false, 'requirementIds rencana tidak memuat ID karangan');
      assert.equal(Object.prototype.hasOwnProperty.call(p.plan, 'userDecision'), false, 'userDecision model tidak disalin ke rencana');
      assert.equal(p.currentSpec.architecture.technologies.status, 'undecided', 'teknologi tetap undecided');
      assert.equal(p.currentSpec.architecture.technologies.decisions.length, 0, 'tidak ada keputusan teknologi dari model');
      assert.equal(p.currentSpec.architecture.database, null, 'database tidak dipilih model');
      const offending = (p.sharedSpec.sections || []).filter((sec) => /redis|supabase|approved by user/i.test(JSON.stringify(sec))).map((sec) => sec.key);
      assert.deepEqual(offending, [], `sharedSpec tidak memuat karangan model; bagian terdampak=${offending.join(',')}`);
      assert.equal(p.sharedSpec.architecture.database, null, 'arsitektur bersama tidak memuat database karangan');
      assert.equal(p.sharedSpec.architecture.technologies.status, 'undecided', 'teknologi sharedSpec undecided');
      // Applicability final tidak boleh berasal dari model.
      const checklist = p.plan.checklist.items;
      assert.equal(checklist.find((i) => i.key === 'data').status, 'not_applicable', 'model tidak bisa mengaktifkan data tanpa requirement');
      assert.equal(checklist.find((i) => i.key === 'backend').status, 'not_applicable', 'model tidak bisa mengaktifkan backend yang dinegasikan');
      assert.notEqual(checklist.find((i) => i.key === 'data').status, 'assumed', 'status assumed dari model tidak dipakai');

      // QA rencana menolak: ID karangan + requirement tak tercakup.
      const shortfalls = p.planQa.shortfalls || [];
      assert.ok(shortfalls.some((s) => /bukan bagian currentSpec aktif/.test(s.reason)), 'QA menandai requirement ID karangan');
      assert.equal(p.planQa.approved, false, 'rencana dengan ID karangan ditolak QA');
      await assert.rejects(
        () => engine.confirmProject(created.id, { confirm: true, acceptAssumptions: true }),
        /requirement ID|belum tercakup|QA rencana/i,
        'konfirmasi ditolak selama requirement karangan/tak tercakup ada',
      );
      assert.equal(iso.store.get().tasks.length, 0, 'tidak ada delegasi dari rencana yang ditolak');
    } finally {
      cleanupIsolatedStore(iso.dir);
    }
  });

  /* ---------- (7) regresi hash plan→confirm→save→restart→normalisasi ---------- */
  await test('(7) regresi hash currentSpec stabil plan→confirm→save→restart→normalisasi', async () => {
    const iso = createIsolatedStore('ao-canary-hash-');
    try {
      const llm = new LLMClient(iso.store);
      llm.chat = async (messages) => {
        const sys = String(messages?.[0]?.content || '');
        if (/rencana proyek/i.test(sys)) return planFromPrompt(messages);
        if (/QA gate|Quality Assurance reviewer/i.test(sys)) return JSON.stringify({ approved: true, note: 'ok' });
        if (/REFLEKSI SINGKAT/.test(sys)) return JSON.stringify({ pelajaran: [] });
        return JSON.stringify({ final: 'ok' });
      };
      const engine = new AgentEngine({ store: iso.store, llm, tools: new Toolbox(iso.store) });
      engine.broadcast = () => {};
      const created = await engine.createTask({
        title: 'Proyek hash', description: 'Susun panduan singkat perawatan mesin bubut untuk teknisi.', mode: 'project',
      });
      for (let i = 0; i < 300; i++) {
        const p = iso.store.get().projects.find((x) => x.id === created.id);
        if (p?.plan && p?.planQa && p?.team) break;
        await new Promise((r) => setImmediate(r));
      }
      const planned = iso.store.get().projects.find((x) => x.id === created.id);
      assert.equal(planned.planQa.approved, true, 'rencana lolos QA rencana');
      const planHash = planned.plan.specHash;
      const specBefore = engine.buildFinalSpecification(planned);
      assert.equal(planHash, specBefore.hash, 'hash rencana == hash currentSpec sebelum konfirmasi');
      assert.equal(ProjectSpec.hashCurrentSpec(planned.currentSpec), specBefore.hash, 'hash tersimpan == recompute sebelum konfirmasi');

      const confirmed = await engine.confirmProject(created.id, { confirm: true, acceptAssumptions: true });
      assert.equal(confirmed.confirmedSpecHash, specBefore.hash, 'confirm mencatat hash yang dikonfirmasi');
      assert.equal(confirmed.needsSpecReview, false, 'confirm membersihkan needsSpecReview');
      const tasksAfterConfirm = iso.store.get().tasks.filter((t) => t.projectId === created.id).map((t) => t.id);
      assert.ok(tasksAfterConfirm.length >= 2, 'tugas divisi dibuat setelah confirm');

      iso.store.saveNow();
      const restarted = new StateStore({ dataDir: iso.dataDir, workspace: iso.workspace, root: iso.dir });
      const loaded = restarted.load();
      const loadedProject = loaded.projects.find((x) => x.id === created.id);
      assert.equal(loadedProject.currentSpec.hash, planHash, 'hash currentSpec sama setelah restart');
      assert.equal(loadedProject.needsSpecReview, false, 'restart tidak memicu needsSpecReview palsu');
      assert.equal(loadedProject.migrationStatus, 'current', 'migrasi menandai state current');
      assert.equal(loadedProject.confirmedSpecHash, specBefore.hash, 'confirmedSpecHash bertahan setelah restart');
      assert.equal(ProjectSpec.hashCurrentSpec(loadedProject.currentSpec), planHash, 'hash tersimpan == recompute setelah restart');
      assert.equal(loadedProject.plan.specHash, planHash, 'hash rencana bertahan setelah restart');

      // Normalisasi berulang tidak mengubah hash (idempoten).
      const normalizedAgain = restarted.mergeDefaults(restarted.get(), restarted.defaultState());
      const normalizedProject = normalizedAgain.projects.find((x) => x.id === created.id);
      assert.equal(normalizedProject.currentSpec.hash, planHash, 'normalisasi berulang menjaga hash');
      assert.equal(normalizedProject.needsSpecReview, false, 'normalisasi berulang tidak menandai review');
      assert.equal(normalizedProject.migrationStatus, 'current', 'normalisasi berulang tetap current');
      assert.equal(ProjectSpec.hashCurrentSpec(normalizedProject.currentSpec), planHash, 'hash tetap sama setelah normalisasi');

      // Confirm ulang idempoten: tidak menggandakan tugas, tidak mengubah hash.
      const engine2 = new AgentEngine({ store: restarted, llm, tools: new Toolbox(restarted) });
      engine2.broadcast = () => {};
      const reconfirmed = await engine2.confirmProject(created.id, { confirm: true, acceptAssumptions: true });
      assert.equal(reconfirmed.currentSpec.hash, planHash, 'confirm ulang menjaga hash');
      assert.deepEqual(restarted.get().tasks.filter((t) => t.projectId === created.id).map((t) => t.id), tasksAfterConfirm, 'confirm ulang tidak menggandakan tugas');
    } finally {
      cleanupIsolatedStore(iso.dir);
    }
  });

  /* ---------- (8) regresi crash tick() ---------- */
  await test('(8) regresi engine.tick() tanpa crash saat autoRun + needsSpecReview', async () => {
    const iso = createIsolatedStore('ao-canary-tick-');
    try {
      iso.store.update((s) => {
        s.projects.push({
          id: 'proj-review', title: 'Review', prompt: 'Bangun katalog.', originalBrief: 'Bangun katalog.',
          revisions: [], currentSpecVersion: 1, status: 'executing', needsSpecReview: true,
          migrationStatus: 'awaiting_plan_confirmation', taskIds: ['t-held'], plan: null,
        });
        s.tasks.push(
          { id: 't-held', projectId: 'proj-review', department: 'engineering', status: 'queued', assignedTo: 'rin', title: 'Tertahan' },
          { id: 't-free', projectId: null, department: 'engineering', status: 'queued', assignedTo: 'rin', title: 'Bebas' },
        );
      });
      const engine = new AgentEngine({ store: iso.store, llm: {}, tools: {} });
      engine.broadcast = () => {};
      const processed = [];
      engine.processTask = async (id) => { processed.push(id); };
      iso.store.update((s) => { s.settings.autoRun = true; });
      assert.doesNotThrow(() => engine.tick(), 'tick() tidak boleh melempar ReferenceError (s tidak terdefinisi)');
      assert.ok(processed.includes('t-free'), 'tugas non-proyek tetap diproses autoRun');
      assert.equal(processed.includes('t-held'), false, 'tugas proyek needsSpecReview ditahan dari autoRun');
      assert.equal(iso.store.get().tasks.find((t) => t.id === 't-held').status, 'queued', 'tugas tertahan tidak diubah paksa');
      // refreshBlockedTasks juga tidak boleh crash dengan kondisi yang sama.
      assert.doesNotThrow(() => engine.refreshBlockedTasks(), 'refreshBlockedTasks() aman dengan needsSpecReview');
    } finally {
      cleanupIsolatedStore(iso.dir);
    }
  });

  /* ---------- (9) save_memory wajib scoped + provenance ---------- */
  await test('(9) save_memory menolak tuntas tanpa provenance dan hanya menyimpan memori proyek bersumber', async () => {
    const iso = createIsolatedStore('ao-canary-savemem-');
    try {
      const built = ProjectSpec.buildCurrentSpec('Tulis panduan singkat perawatan mesin bubut.', [], 1);
      const reqId = built.requirements.find((item) => item.status === 'active').id;
      iso.store.update((s) => {
        s.projects.push({ id: 'mem-proj', title: 'Panduan', originalBrief: 'Tulis panduan singkat perawatan mesin bubut.', currentSpec: built, currentSpecVersion: 1 });
        s.tasks.push({ id: 'mem-task', projectId: 'mem-proj', title: 'Tulis panduan', requirementIds: [reqId] });
      });
      const tools = new Toolbox(iso.store);
      const before = iso.store.get().agents.reduce((n, a) => n + (a.memory || []).length, 0);

      // Tanpa taskId / tanpa project / tanpa requirement aktif → ditolak, tidak ada memori baru.
      for (const ctx of [
        { agentId: 'rin', taskId: null },
        { agentId: 'rin', taskId: 'task-tidak-ada' },
        { agentId: 'rin', taskId: 'mem-task', requirementIds: [] },
      ]) {
        if (ctx.taskId === 'mem-task') {
          iso.store.update((s) => { s.tasks.find((t) => t.id === 'mem-task').requirementIds = []; });
        }
        const res = await tools.execute('save_memory', { text: 'MEMORI_TANPA_PROVENANCE_CANARY' }, ctx);
        assert.equal(res.ok, false, `save_memory ditolak untuk ctx=${JSON.stringify(ctx)}`);
      }
      assert.equal(iso.store.get().agents.reduce((n, a) => n + (a.memory || []).length, 0), before,
        'penolakan tidak menambah memori apa pun');

      // Dengan provenance sah → tersimpan scoped ke proyek & requirement aktif, dan ikut prompt proyek itu.
      iso.store.update((s) => { s.tasks.find((t) => t.id === 'mem-task').requirementIds = [reqId]; });
      const saved = await tools.execute('save_memory', { text: 'MEMORI_PROVENANCE_CANARY: cek kriteria sebelum selesai.' }, { agentId: 'rin', taskId: 'mem-task' });
      assert.equal(saved.ok, true, 'save_memory diterima dengan provenance lengkap');
      const mem = iso.store.get().agents.find((a) => a.id === 'rin').memory.find((m) => /MEMORI_PROVENANCE_CANARY/.test(m.text));
      assert.ok(mem, 'memori tersimpan pada agen pemilik');
      assert.equal(mem.scope, 'project');
      assert.equal(mem.projectId, 'mem-proj');
      assert.equal(mem.sourceTaskId, 'mem-task');
      assert.deepEqual(mem.requirementIds, [reqId]);

      const engine = new AgentEngine({ store: iso.store, llm: {}, tools });
      const agent = iso.store.get().agents.find((a) => a.id === 'rin');
      assert.match(engine.memoryPromptForTask(agent, { id: 'other-task', projectId: 'mem-proj' }), /MEMORI_PROVENANCE_CANARY/, 'memori bersumber masuk prompt proyek yang sama');
      assert.equal(engine.memoryPromptForTask(agent, { id: 'other-task', projectId: 'proyek-lain' }), '', 'memori tidak masuk proyek lain');
    } finally {
      cleanupIsolatedStore(iso.dir);
    }
  });

  console.log(`\n=== HASIL: ${pass}/${pass + fail} lulus ===`);
  if (captures.length) console.log(`Prompt tertangkap lintas domain: ${domainSummary.join(', ')} (total ${captures.length} prompt)`);
  if (fail) process.exitCode = 1;
}

main().catch((err) => {
  console.error('FAIL- kanari prompt');
  console.error(err && err.stack || err);
  process.exit(1);
});
