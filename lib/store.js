'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { isSafeGlobalMemory } = require('./memory-scope');
const ProjectSpec = require('./project-spec');

/**
 * StateStore — pusat penyimpanan state Agent Office (singleton).
 * Mengelola pemuatan, migrasi, penyimpanan, dan mutasi state secara aman.
 */
class StateStore {
  constructor(options = {}) {
    this.ROOT = options.root || path.resolve(__dirname, '..');
    this.DATA_DIR = options.dataDir || (process.env.AGENT_OFFICE_DATA_DIR
      ? path.resolve(process.env.AGENT_OFFICE_DATA_DIR)
      : path.join(this.ROOT, 'data'));
    this.STATE_FILE = path.join(this.DATA_DIR, 'state.json');
    this.BACKUP_FILE = path.join(this.DATA_DIR, 'state.sebelumnya.json');
    this.LOCK_FILE = path.join(this.DATA_DIR, 'agent-office.lock');
    this.WORKSPACE = options.workspace || (process.env.AGENT_OFFICE_WORKSPACE
      ? path.resolve(process.env.AGENT_OFFICE_WORKSPACE)
      : path.join(this.ROOT, 'workspace'));

    this._lockAcquired = false;
    this._lastBackupRotateAt = 0;
    this._lastSaveAt = null;
    this._lastSaveOk = true;
    this._consecutiveSaveFailures = 0;
    this._saveError = null;

    this.DEPARTMENTS = {
      brain: { label: 'Brain / Direktur', color: '#f5c451', icon: '◆', headId: 'nova' },
      engineering: { label: 'Engineering', color: '#4ade80', icon: '⌘', headId: 'kai' },
      research: { label: 'Research', color: '#60a5fa', icon: '🔍', headId: 'sage' },
      design: { label: 'Design', color: '#f472b6', icon: '✦', headId: 'pixel' },
      ops: { label: 'Operations', color: '#fb923c', icon: '⚙', headId: 'bolt' },
      qa: { label: 'Quality Assurance', color: '#a78bfa', icon: '✓', headId: 'aegis' },
    };

    this.FLOORS = {
      leadership: { id: 'leadership', label: 'Lantai Pimpinan', icon: '🏛', type: 'leadership', color: '#f5c451', department: null },
      engineering: { id: 'engineering', label: 'Lantai Engineering', icon: '⌘', type: 'division', color: '#4ade80', department: 'engineering' },
      research: { id: 'research', label: 'Lantai Research', icon: '🔍', type: 'division', color: '#60a5fa', department: 'research' },
      design: { id: 'design', label: 'Lantai Design', icon: '✦', type: 'division', color: '#f472b6', department: 'design' },
      ops: { id: 'ops', label: 'Lantai Operations', icon: '⚙', type: 'division', color: '#fb923c', department: 'ops' },
      qa: { id: 'qa', label: 'Lantai QA', icon: '✓', type: 'division', color: '#a78bfa', department: 'qa' },
    };

    this.state = null;
    this._saveTimer = null;
  }

  /** Factory agen default */
  createAgent(id, name, role, department, floor, desk, color, opts = {}) {
    const d = desk || [480, 200];
    // Idle = di meja masing-masing. `home` dipertahankan hanya untuk
    // kompatibilitas state lama; nilainya kini sama dengan desk agar
    // agen tidak menumpuk di baris bawah (y=860) seperti sebelumnya.
    return {
      id, name, role, department, floor, color,
      isHead: !!opts.isHead,
      desk: { x: d[0], y: d[1] },
      home: { x: d[0], y: d[1] },
      pos: { x: d[0], y: d[1] },
      target: { x: d[0], y: d[1] },
      status: 'idle',
      taskId: null,
      model: null,
      thought: 'Siap bekerja.',
      memory: [],
      stats: { tasksDone: 0, messages: 0, toolsUsed: 0 },
    };
  }

  defaultSkills() {
    return [
      {
        id: 'skill-brain-strategy',
        name: 'Strategi & Orkestrasi',
        description: 'Perencanaan, prioritas, delegasi, dan pengambilan keputusan',
        content: 'Pecah tujuan besar menjadi rencana bertahap dengan prioritas jelas. Definisikan sub-tugas, pemilik/departemen, dependensi, dan kriteria selesai. Delegasikan dengan instruksi yang spesifik (konteks, tujuan, langkah, output/path). Hindari duplikasi kerja, pantau progres, dan ambil keputusan tegas saat ada trade-off.',
        departments: ['brain'],
        agents: [],
        enabled: true,
      },
      {
        id: 'skill-engineering-code',
        name: 'Engineering & Implementasi',
        description: 'Pengembangan kode yang rapi, terstruktur, dan bisa dijalankan',
        content: 'Tulis implementasi yang bersih, terstruktur, dan konsisten dengan pola artefak/proyek. Pecah solusi menjadi bagian jelas, tangani error dasar, simpan pada path yang diminta, dan sertakan verifikasi yang sesuai. Ikuti bahasa/framework hanya bila requirement aktif menentukannya.',
        departments: ['engineering'],
        agents: [],
        enabled: true,
      },
      {
        id: 'skill-research-analysis',
        name: 'Riset & Analisis',
        description: 'Riset terarah, perbandingan, dan sintesis temuan',
        content: 'Kumpulkan dan sintesis informasi sesuai pertanyaan aktif. Bedakan fakta, asumsi, dan rekomendasi; sajikan temuan terstruktur dengan sumber dan batas ketidakpastian yang relevan.',
        departments: ['research'],
        agents: [],
        enabled: true,
      },
      {
        id: 'skill-design-visual',
        name: 'Desain & Spesifikasi Aset',
        description: 'Desain UI/UX, visual, dan spesifikasi aset yang konsisten',
        content: 'Buat konsep visual atau interaksi yang jelas sesuai format dan batas dalam requirement. Nyatakan layout, hierarki, ukuran, state, atau spesifikasi aset hanya bila relevan; jangan menganggap tool atau format tertentu.',
        departments: ['design'],
        agents: [],
        enabled: true,
      },
      {
        id: 'skill-ops-execution',
        name: 'Operasional & Eksekusi',
        description: 'Struktur proyek, otomasi aman, dan pengelolaan lingkungan',
        content: 'Jaga struktur folder/proyek rapi dan konvensi penamaan konsisten. Jalankan perintah/otomasi secara aman dan bertahap, verifikasi hasil (file/path/exit). Dokumentasikan langkah setup/run yang relevan. Hindari tindakan destruktif; utamakan reproducibility dan keteraturan workspace.',
        departments: ['ops'],
        agents: [],
        enabled: true,
      },
      {
        id: 'skill-qa-quality',
        name: 'QA & Verifikasi',
        description: 'Pengujian, review bukti, dan jaminan kualitas',
        content: 'Verifikasi hasil berdasarkan bukti nyata (file ada, isi sesuai, langkah dapat dijalankan). Buat checklist uji, skenario (normal/edge), dan laporan temuan yang spesifik (apa yang salah, dampak, cara reproduksi, saran perbaikan). Tolak klaim tanpa bukti dan pastikan kriteria selesai/DoD terpenuhi.',
        departments: ['qa'],
        agents: [],
        enabled: true,
      },
      {
        id: 'sp-brainstorming',
        name: 'SP: Brainstorming',
        description: 'Eksplorasi ide & pendekatan sebelum merencanakan/implementasi',
        content: 'Gunakan sebelum pekerjaan kreatif/implementasi. Klarifikasi tujuan, batasan, dan kriteria sukses; eksplorasi 2–3 pendekatan beserta pro-kontra dan trade-off; ajukan pertanyaan bila asumsi kritis belum jelas; lalu rekomendasikan arah terbaik sebagai dasar rencana.',
        departments: ['brain', 'research', 'design'],
        agents: [],
        enabled: true,
      },
      {
        id: 'sp-writing-plans',
        name: 'SP: Menulis Rencana',
        description: 'Menyusun rencana eksekusi bertahap yang jelas & dapat didelegasikan',
        content: 'Susun rencana langkah demi langkah yang actionable: tujuan, asumsi, urutan tugas, pemilik/departemen, dependensi, output/path yang dihasilkan, dan kriteria verifikasi tiap langkah. Pecah pekerjaan kompleks menjadi unit kecil yang bisa dikerjakan dan diuji.',
        departments: ['brain', 'research'],
        agents: [],
        enabled: true,
      },
      {
        id: 'sp-tdd',
        name: 'SP: Test-Driven Development',
        description: 'Pendekatan implementasi berbasis verifikasi & skenario uji',
        content: 'Definisikan perilaku yang diharapkan dan skenario uji (normal/edge) sebelum atau saat implementasi. Untuk deliverable interaktif, siapkan langkah verifikasi perilaku (input, state, transisi, kondisi akhir) sesuai platform yang dinyatakan spesifikasi. Pastikan perubahan kecil, terverifikasi, dan tidak merusak fungsi lain.',
        departments: ['engineering'],
        agents: [],
        enabled: true,
      },
      {
        id: 'sp-systematic-debugging',
        name: 'SP: Debugging Sistematis',
        description: 'Investigasi bug terstruktur dari gejala ke akar masalah',
        content: 'Tangani bug secara sistematis: reproduksi gejala, kumpulkan bukti/log, isolasi komponen penyebab, ajukan hipotesis, uji satu perubahan pada satu waktu, lalu verifikasi perbaikan dan risiko regresi. Hindari tebakan acak; dokumentasikan akar masalah dan solusi.',
        departments: ['engineering', 'ops', 'qa'],
        agents: [],
        enabled: true,
      },
      {
        id: 'sp-verification',
        name: 'SP: Verifikasi Sebelum Selesai',
        description: 'Pastikan bukti & kriteria selesai terpenuhi sebelum menyatakan done',
        content: 'Jangan nyatakan selesai tanpa bukti. Periksa kembali output/path/isi file, jalankan langkah uji yang relevan, dan cocokkan hasil dengan kriteria selesai/permintaan. Laporkan apa yang terverifikasi, keterbatasan, dan langkah yang belum bisa dijalankan (beserta alasannya).',
        departments: ['engineering', 'ops', 'qa'],
        agents: [],
        enabled: true,
      },
      {
        id: 'sp-requesting-code-review',
        name: 'SP: Review Kode/Hasil',
        description: 'Menyiapkan & melakukan review terstruktur berbasis bukti',
        content: 'Saat meminta/melakukan review, sertakan konteks, tujuan, perubahan/output (path), dan cara verifikasi. Tinjau kebenaran, konsistensi, risiko/regresi, dan kesesuaian spesifikasi. Beri temuan yang spesifik dan actionable (lokasi, dampak, saran perbaikan) serta putuskan setujui/tolak berdasarkan bukti.',
        departments: ['engineering', 'qa'],
        agents: [],
        enabled: true,
      },
    ];
  }

  defaultState() {
    const D = this.DEPARTMENTS;
    const a = this.createAgent.bind(this);
    return {
      migrationVersion: 1,
      version: 1,
      settings: {
        model: 'hermes-agent:latest',
        ollamaUrl: 'http://127.0.0.1:11434',
        llmProvider: 'ollama',
        llmApiKey: '',
        fallbackModels: [],
        llmMaxRetries: 3,
        llmRetryBaseMs: 2000,
        llmRetryMaxMs: 30000,
        llmMinIntervalMs: 1200,
        llmMaxConcurrent: 2,
        llmMaxConcurrentPerModel: 1,
        // Batas global agen/tugas bekerja bersamaan di seluruh sistem (1-2 default, clamp 1-5).
        maxConcurrentTasks: 2,
        numThread: 0,
        numGpu: -1,
        numCtx: 4096,
        autoRun: true,
        allowRead: true,
        allowWrite: false,
        allowShell: false,
        allowNetwork: false,
        workHours: false,
        maxToolRounds: 4,
        promptMaxChars: 24000,
        // Batas waktu chat & rantai LLM: mencegah status 'chatting' menggantung.
        chatTimeoutMs: 60000,
        chatTotalTimeoutMs: 120000,
        llmTotalTimeoutMs: 120000,
        apiToken: '',
        workspace: this.WORKSPACE,
        tickMs: 100,
        autoArchive: true,
        autoArchiveFinalDays: 7,
        autoArchiveMaxAgeDays: 30,
        // Batas aman revisi QA: agen yang sama merevisi berulang sampai bukti lengkap.
        qaMaxRevisions: 8,
        // Generate gambar: default ke provider LUAR (server), bukan perangkat pengguna.
        imageProvider: 'auto',
        imageLocalEnabled: false,
        imageTimeoutMs: 60000,
        cloudflareApiToken: '',
        cloudflareAccountId: '',
        lastImage: null,
      },
      departments: D,
      floors: this.FLOORS,
      agents: [
        a('nova', 'Nova', 'Direktur & Task Router', 'brain', 'leadership', [500, 120], D.brain.color, { isHead: true }),
        a('echo', 'Echo', 'Sekretaris & Scheduler', 'brain', 'leadership', [620, 120], D.brain.color, { home: [560, 860] }),
        a('kai', 'Kai', 'Kepala Divisi Engineering', 'engineering', 'leadership', [740, 120], D.engineering.color, { isHead: true }),
        a('sage', 'Sage', 'Kepala Divisi Research', 'research', 'leadership', [860, 120], D.research.color, { isHead: true }),
        a('pixel', 'Pixel', 'Kepala Divisi Design', 'design', 'leadership', [980, 120], D.design.color, { isHead: true }),
        a('bolt', 'Bolt', 'Kepala Divisi Operations', 'ops', 'leadership', [1100, 120], D.ops.color, { isHead: true }),
        a('aegis', 'Aegis', 'Kepala Divisi QA', 'qa', 'leadership', [1220, 120], D.qa.color, { isHead: true }),

        a('rin', 'Rin', 'Full-stack Developer', 'engineering', 'engineering', [120, 340], D.engineering.color, { home: [120, 860] }),
        a('dev', 'Dev', 'Backend Developer', 'engineering', 'engineering', [280, 340], D.engineering.color, { home: [180, 860] }),
        a('rex', 'Rex', 'Frontend Developer', 'engineering', 'engineering', [120, 450], D.engineering.color, { home: [240, 860] }),
        a('neo', 'Neo', 'Interactive Developer', 'engineering', 'engineering', [280, 450], D.engineering.color, { home: [300, 860] }),

        a('atlas', 'Atlas', 'Data Scout', 'research', 'research', [640, 340], D.research.color, { home: [640, 860] }),
        a('ivy', 'Ivy', 'Comparative Researcher', 'research', 'research', [800, 340], D.research.color, { home: [700, 860] }),
        a('leo', 'Leo', 'Technical Researcher', 'research', 'research', [640, 450], D.research.color, { home: [760, 860] }),
        a('quinn', 'Quinn', 'Systems Analyst', 'research', 'research', [800, 450], D.research.color, { home: [820, 860] }),

        a('muse', 'Muse', 'Visual Designer', 'design', 'design', [1160, 340], D.design.color, { home: [1160, 860] }),
        a('ari', 'Ari', 'UI/Interaction Designer', 'design', 'design', [1320, 340], D.design.color, { home: [1220, 860] }),
        a('noa', 'Noa', 'Raster/Asset Artist', 'design', 'design', [1160, 450], D.design.color, { home: [1280, 860] }),
        a('skye', 'Skye', 'Art Director', 'design', 'design', [1320, 450], D.design.color, { home: [1340, 860] }),

        a('mira', 'Mira', 'System Operator', 'ops', 'ops', [120, 670], D.ops.color, { home: [360, 860] }),
        a('zen', 'Zen', 'Build & Pipeline Engineer', 'ops', 'ops', [280, 670], D.ops.color, { home: [420, 860] }),
        a('pio', 'Pio', 'Automation Engineer', 'ops', 'ops', [120, 780], D.ops.color, { home: [480, 860] }),
        a('orion', 'Orion', 'Tools & Environment Engineer', 'ops', 'ops', [280, 780], D.ops.color, { home: [540, 860] }),

        a('lumen', 'Lumen', 'Test Engineer', 'qa', 'qa', [640, 670], D.qa.color, { home: [920, 860] }),
        a('vera', 'Vera', 'QA Analyst', 'qa', 'qa', [800, 670], D.qa.color, { home: [980, 860] }),
        a('jin', 'Jin', 'QA Automation Engineer', 'qa', 'qa', [640, 780], D.qa.color, { home: [1040, 860] }),
        a('tess', 'Tess', 'Interaction & Balance QA', 'qa', 'qa', [800, 780], D.qa.color, { home: [1100, 860] }),
      ],
      tasks: [],
      projects: [],
      meeting: null,
      messages: [{
        id: 'm-welcome',
        agentId: 'nova',
        from: 'system',
        text: 'Agent Office aktif. Tugas disampaikan ke kepala divisi di Lantai Pimpinan, lalu didelegasikan ke tim di lantai divisi masing-masing.',
         ts: Date.now(),
         kind: 'system',
        conversationId: 'office',
        scope: 'office',
      }],
      activities: [],
      skills: this.defaultSkills(),
    };
  }

  load() {
    fs.mkdirSync(this.DATA_DIR, { recursive: true });
    fs.mkdirSync(this.WORKSPACE, { recursive: true });
    if (!fs.existsSync(this.STATE_FILE)) {
      this.state = this.defaultState();
      this.saveNow({ forceRotate: true });
      return this.state;
    }
    const raw = fs.readFileSync(this.STATE_FILE, 'utf8');
    try {
      const parsed = JSON.parse(raw);
      this.state = this.mergeDefaults(parsed, this.defaultState());
    } catch (err) {
      // State korup: simpan salinan korup dan berhenti, jangan timpa default.
      try {
        const corrupt = path.join(this.DATA_DIR, `state.corrupt-${Date.now()}.json`);
        fs.copyFileSync(this.STATE_FILE, corrupt);
        console.error('[store] state korup, salinan disimpan:', corrupt);
      } catch {}
      throw new Error(`State korup: ${err.message}. File asli tidak ditimpa; periksa salinan *.corrupt-*.json`);
    }
    // Rotasi backup saat load/startup (bukan tiap save)
    this.rotateBackups(true);
    return this.state;
  }

  mergeDefaults(saved, defaults) {
    const legacyState = Number(saved?.migrationVersion || 0) < 1;
    const out = { ...defaults, ...saved, migrationVersion: Math.max(1, Number(saved?.migrationVersion) || 0) };
    out.settings = { ...defaults.settings, ...(saved.settings || {}) };
    out.settings.tickMs = Math.min(200, Math.max(50, Number(out.settings.tickMs) || 100));
    if (!out.settings.llmProvider) out.settings.llmProvider = 'ollama';
    if (typeof out.settings.llmApiKey !== 'string') out.settings.llmApiKey = '';
    if (typeof out.settings.fallbackModels === 'string') {
      out.settings.fallbackModels = out.settings.fallbackModels.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
    }
    if (!Array.isArray(out.settings.fallbackModels)) out.settings.fallbackModels = [];
    out.settings.fallbackModels = out.settings.fallbackModels.map((x) => String(x || '').trim()).filter(Boolean);
    out.settings.llmMaxRetries = Math.max(0, Math.min(8, Number(out.settings.llmMaxRetries ?? defaults.settings.llmMaxRetries) || 0));
    out.settings.llmRetryBaseMs = Math.max(250, Math.min(60000, Number(out.settings.llmRetryBaseMs ?? defaults.settings.llmRetryBaseMs) || defaults.settings.llmRetryBaseMs));
    out.settings.llmRetryMaxMs = Math.max(1000, Math.min(120000, Number(out.settings.llmRetryMaxMs ?? defaults.settings.llmRetryMaxMs) || defaults.settings.llmRetryMaxMs));
    out.settings.llmMinIntervalMs = Math.max(0, Math.min(10000, Number(out.settings.llmMinIntervalMs ?? defaults.settings.llmMinIntervalMs) || 0));
    out.settings.llmMaxConcurrent = Math.max(1, Math.min(3, Number(out.settings.llmMaxConcurrent ?? defaults.settings.llmMaxConcurrent) || 2));
    out.settings.llmMaxConcurrentPerModel = Math.max(1, Math.min(2, Number(out.settings.llmMaxConcurrentPerModel ?? defaults.settings.llmMaxConcurrentPerModel) || 1));
    out.settings.maxConcurrentTasks = Math.max(1, Math.min(5, Number(out.settings.maxConcurrentTasks ?? defaults.settings.maxConcurrentTasks) || 2));
    out.settings.maxToolRounds = Math.max(1, Math.min(4, Number(out.settings.maxToolRounds ?? defaults.settings.maxToolRounds) || 4));
    out.settings.promptMaxChars = Math.max(6000, Math.min(60000, Number(out.settings.promptMaxChars ?? defaults.settings.promptMaxChars) || defaults.settings.promptMaxChars));
    out.settings.chatTimeoutMs = Math.max(5000, Math.min(120000, Number(out.settings.chatTimeoutMs ?? defaults.settings.chatTimeoutMs) || 60000));
    out.settings.chatTotalTimeoutMs = Math.max(out.settings.chatTimeoutMs, Math.min(300000, Number(out.settings.chatTotalTimeoutMs ?? defaults.settings.chatTotalTimeoutMs) || 120000));
    out.settings.llmTotalTimeoutMs = Math.max(5000, Math.min(300000, Number(out.settings.llmTotalTimeoutMs ?? defaults.settings.llmTotalTimeoutMs) || 120000));
    out.settings.autoArchive = out.settings.autoArchive !== false;
    out.settings.autoArchiveFinalDays = Math.max(1, Math.min(365, Number(out.settings.autoArchiveFinalDays ?? defaults.settings.autoArchiveFinalDays) || 7));
    out.settings.autoArchiveMaxAgeDays = Math.max(7, Math.min(3650, Number(out.settings.autoArchiveMaxAgeDays ?? defaults.settings.autoArchiveMaxAgeDays) || 30));
    // Batas aman revisi QA berulang ke agen yang sama (bukan langsung STUCK).
    out.settings.qaMaxRevisions = Math.max(2, Math.min(20, Number(out.settings.qaMaxRevisions ?? defaults.settings.qaMaxRevisions) || 8));
    if (typeof out.settings.apiToken !== 'string') out.settings.apiToken = String(defaults.settings.apiToken || '');
    // Generate gambar: provider luar (default), jalur lokal hanya jika diaktifkan sadar.
    {
      const pref = String(out.settings.imageProvider || 'auto').trim().toLowerCase();
      out.settings.imageProvider = ['auto', 'cloudflare', 'pollinations'].includes(pref) ? pref : 'auto';
      out.settings.imageLocalEnabled = out.settings.imageLocalEnabled === true;
      out.settings.imageTimeoutMs = Math.max(5000, Math.min(180000, Number(out.settings.imageTimeoutMs) || 60000));
      if (typeof out.settings.cloudflareApiToken !== 'string') out.settings.cloudflareApiToken = '';
      if (typeof out.settings.cloudflareAccountId !== 'string') out.settings.cloudflareAccountId = '';
      if (out.settings.lastImage && typeof out.settings.lastImage !== 'object') out.settings.lastImage = null;
    }

    if (!Array.isArray(out.projects)) out.projects = [];
    const usedProjectIds = new Set();
    out.projects = out.projects.filter((p) => p && typeof p === 'object').map((p, index) => {
      const originalId = String(p.id || '').trim();
      let id = originalId || `proj_legacy_${index + 1}`;
      const duplicateId = usedProjectIds.has(id);
      if (duplicateId || !originalId) {
        const stem = originalId || 'proj_legacy';
        id = `${stem}__migrated_${index + 1}`;
        while (usedProjectIds.has(id)) id += '_';
      }
      usedProjectIds.add(id);
      const feedback = Array.isArray(p.feedback) ? p.feedback.map((value) => String(value ?? '')) : [];
      const revisions = Array.isArray(p.revisions) && p.revisions.length
        ? p.revisions
        : feedback.map((rawText, revisionIndex) => ProjectSpec.createRevision(revisionIndex + 1, rawText));
      const currentSpec = p.currentSpec && typeof p.currentSpec === 'object' ? p.currentSpec : null;
      const currentVersion = Number.isInteger(Number(p.currentSpecVersion)) ? Number(p.currentSpecVersion) : Number(currentSpec?.version) || 1;
      const canonicalSpec = ProjectSpec.buildCurrentSpec(String(p.originalBrief ?? p.prompt ?? ''), revisions, currentVersion);
      const canonicalHash = currentSpec ? ProjectSpec.hashCurrentSpec(currentSpec) : null;
      const currentHashValid = !!currentSpec && Number(currentSpec.version) === Number(currentVersion)
        && String(currentSpec.hash || '') === canonicalHash && String(canonicalSpec.hash) === canonicalHash;
      const confirmationClaimed = p.confirmedSpecVersion != null || p.confirmedSpecHash != null;
      const confirmedValid = !!currentHashValid && Number(p.confirmedSpecVersion) === Number(currentSpec.version)
        && String(p.confirmedSpecHash || '') === canonicalHash;
      const confirmationMismatch = confirmationClaimed && !confirmedValid;
      const needsSpecReview = p.needsSpecReview === true || (currentSpec && !currentHashValid)
        || confirmationMismatch || duplicateId || !originalId
        || (legacyState && !confirmedValid);
      const migrationStatus = duplicateId || !originalId ? 'project_id_review_required'
        : confirmationMismatch ? 'confirmed_spec_review_required'
          : currentSpec && !currentHashValid ? 'spec_hash_review_required'
            : needsSpecReview ? 'review_required' : (p.migrationStatus || (legacyState ? 'migrated' : 'current'));
      return {
        ...p,
        id,
        title: String(p.title || 'Proyek').slice(0, 200),
        prompt: String(p.prompt || ''),
        status: String(p.status || 'planning'),
        planText: String(p.planText || ''),
        plan: p.plan && typeof p.plan === 'object' ? p.plan : null,
        taskIds: Array.isArray(p.taskIds) ? p.taskIds.map(String) : [],
        report: String(p.report || ''),
        createdAt: Number(p.createdAt) || Date.now(),
        updatedAt: Number(p.updatedAt) || Date.now(),
        confirmedAt: p.confirmedAt ? Number(p.confirmedAt) : null,
        finishedAt: p.finishedAt ? Number(p.finishedAt) : null,
        outcome: p.outcome ? String(p.outcome) : null,
        failedTaskIds: Array.isArray(p.failedTaskIds) ? p.failedTaskIds.map(String) : [],
        warnings: [...(Array.isArray(p.warnings) ? p.warnings.map(String) : []), ...(duplicateId || !originalId ? ['Project ID kosong/duplikat diperbaiki; relasi lama perlu ditinjau.'] : [])],
        feedback,
        sharedSpec: p.sharedSpec && typeof p.sharedSpec === 'object' ? p.sharedSpec : null,
        sharedSpecText: String(p.sharedSpecText || ''),
        planQa: p.planQa && typeof p.planQa === 'object' ? p.planQa : null,
        checklistApprovedAt: p.checklistApprovedAt ? Number(p.checklistApprovedAt) : null,
        team: p.team && typeof p.team === 'object' ? p.team : null,
        originalBrief: String(p.originalBrief ?? p.prompt ?? ''),
        revisions,
        currentSpec,
        currentSpecVersion: currentVersion,
        plans: Array.isArray(p.plans) ? p.plans : [],
        planHistory: Array.isArray(p.planHistory) ? p.planHistory : [],
        requirementLedger: Array.isArray(p.requirementLedger) ? p.requirementLedger : [],
        confirmedSpecVersion: confirmationMismatch ? null : (p.confirmedSpecVersion ?? null),
        confirmedSpecHash: confirmationMismatch ? null : (p.confirmedSpecHash ?? null),
        migrationStatus,
        needsSpecReview: !!needsSpecReview,
      };
    });
    out.departments = { ...defaults.departments, ...(saved.departments || {}) };

    const defSkills = Array.isArray(defaults.skills) ? defaults.skills : [];
    const savedSkills = Array.isArray(saved.skills) ? saved.skills : null;
    const validProjectIds = new Set(out.projects.map((project) => String(project.id)));
    if (savedSkills) {
      const byId = new Map();
      for (const sk of defSkills) byId.set(sk.id, { ...sk });
      for (const sk of savedSkills) {
        if (!sk || !sk.id) continue;
        const base = byId.get(sk.id) || {};
        const knownDepartments = new Set(Object.keys(out.departments || defaults.departments || {}));
        const rawDepartments = Array.isArray(sk.departments) ? sk.departments.map(String) : (Array.isArray(base.departments) ? base.departments : []);
        const hasUnknownDepartment = rawDepartments.some((department) => !knownDepartments.has(department));
        const departments = [...new Set(rawDepartments.filter((department) => knownDepartments.has(department)))];
        const agents = Array.isArray(sk.agents) ? sk.agents.map(String) : (Array.isArray(base.agents) ? base.agents : []);
        const projectId = sk.projectId && validProjectIds.has(String(sk.projectId)) ? String(sk.projectId) : null;
        // Label legacy eksplisit tidak boleh "naik" ke scope project hanya
        // karena ada projectId: skill lama wajib ditandai butuh review scope.
        const scope = String(sk.scope || '') === 'legacy' ? 'legacy'
          : projectId ? 'project'
            : !hasUnknownDepartment && sk.scope === 'global' ? 'global'
              : !hasUnknownDepartment && departments.length && ['division', 'legacy'].includes(String(sk.scope || 'division')) ? 'division' : 'legacy';
        byId.set(sk.id, {
          ...base,
          ...sk,
          id: String(sk.id),
          name: String(sk.name || base.name || sk.id),
          description: String(sk.description || base.description || ''),
          content: String(sk.content || base.content || ''),
          departments,
          agents,
          enabled: sk.enabled !== false,
          projectId,
          scope,
          scopeReviewRequired: scope === 'legacy' || hasUnknownDepartment,
        });
      }
      out.skills = Array.from(byId.values());
    } else {
      out.skills = defSkills.map((sk) => ({
        ...sk,
        scope: Array.isArray(sk.departments) && sk.departments.length && sk.departments.every((department) => Object.prototype.hasOwnProperty.call(out.departments, department)) ? 'division' : 'legacy',
        scopeReviewRequired: !(Array.isArray(sk.departments) && sk.departments.length && sk.departments.every((department) => Object.prototype.hasOwnProperty.call(out.departments, department))),
      }));
    }

    out.floors = { ...(defaults.floors || {}), ...(saved.floors || {}) };

    const savedAgents = new Map((saved.agents || []).map((a) => [a.id, a]));
    const mergedAgents = defaults.agents.map((a) => {
      const s = savedAgents.get(a.id);
      if (!s) return a;
      const runtime = {
        pos: s.pos || a.pos,
        target: s.target || a.target,
        stats: { ...a.stats, ...(s.stats || {}) },
        memory: Array.isArray(s.memory) ? s.memory : [],
        status: s.status === 'working' ? 'idle' : (s.status || 'idle'),
        taskId: null,
        thought: s.thought || a.thought,
        model: s.model ?? a.model,
        // Penanda waktu runtime WAJIB dipertahankan; bila hilang, status
        // 'chatting' tidak punya tenggat dan bisa menempel selamanya.
        chatUntil: Number.isFinite(Number(s.chatUntil)) && s.chatUntil ? Number(s.chatUntil) : null,
        bubbleUntil: Number.isFinite(Number(s.bubbleUntil)) && s.bubbleUntil ? Number(s.bubbleUntil) : null,
      };
      // Normalisasi state lama: agen idle/tanpa tugas yang pos/target-nya
      // masih di home baris bawah dipindah ke mejanya (tanpa reset data).
      const idleLike = !runtime.taskId && ['idle', 'walking'].includes(runtime.status);
      const atOldHome = (pt) => pt && Number(pt.y) >= 840;
      if (idleLike && (atOldHome(runtime.pos) || atOldHome(runtime.target) || runtime.status === 'idle')) {
        runtime.pos = { ...a.desk };
        runtime.target = { ...a.desk };
        if (runtime.status === 'walking') runtime.status = 'idle';
      }
      // Pemulihan aman: 'chatting' tanpa tenggat atau yang tenggatnya sudah
      // lewat saat proses mati tidak boleh dibiarkan menggantung.
      if (runtime.status === 'chatting' && (!runtime.chatUntil || runtime.chatUntil < Date.now())) {
        runtime.status = 'idle';
        runtime.chatUntil = null;
        runtime.bubbleUntil = null;
        runtime.pos = { ...a.desk };
        runtime.target = { ...a.desk };
        runtime.thought = 'Kembali ke meja.';
      }
      if (defaults.floors) {
        return { ...a, ...runtime, floor: a.floor, isHead: !!a.isHead, desk: a.desk, home: a.home, department: a.department, role: a.role, name: a.name, color: a.color };
      }
      return { ...a, ...s, ...runtime, desk: a.desk, home: a.home };
    });
    for (const [id, s] of savedAgents) {
      if (defaults.agents.some((a) => a.id === id)) continue;
      mergedAgents.push({
        ...s,
        id,
        isHead: !!s.isHead,
        floor: s.floor || 'leadership',
        memory: Array.isArray(s.memory) ? s.memory : [],
        stats: { tasksDone: 0, messages: 0, toolsUsed: 0, ...(s.stats || {}) },
        status: s.status === 'working' ? 'idle' : (s.status || 'idle'),
        taskId: null,
      });
    }
    out.agents = mergedAgents;
    const usedTaskIds = new Set();
    const taskIdMap = new Map();
    out.tasks = (saved.tasks || []).map((t, index) => {
      const originalTaskId = String(t?.id || '').trim();
      let taskId = originalTaskId || `task_legacy_${index + 1}`;
      const duplicateTaskId = usedTaskIds.has(taskId);
      if (duplicateTaskId || !originalTaskId) {
        const stem = originalTaskId || 'task_legacy';
        taskId = `${stem}__migrated_${index + 1}`;
        while (usedTaskIds.has(taskId)) taskId += '_';
      }
      usedTaskIds.add(taskId);
      if (originalTaskId && !taskIdMap.has(originalTaskId)) taskIdMap.set(originalTaskId, taskId);
      const base = (t.status === 'in_progress' || t.status === 'assigned')
        ? { ...t, status: 'queued', resumeAfterRestart: true }
        : { ...t };
      base.id = taskId;
      // Normalisasi field arsip & model per tugas (aditif, aman untuk state lama).
      if (base.archivedAt != null && !Number.isFinite(Number(base.archivedAt))) base.archivedAt = null;
      base.archivedAt = base.archivedAt ? Number(base.archivedAt) : null;
      base.archivedReason = base.archivedAt ? String(base.archivedReason || 'manual') : null;
      base.model = base.model ? String(base.model).trim() || null : null;
      // Chat per tugas: penanda arsip/hapus chat (bukti DONE tidak ikut terhapus).
      base.chatArchivedAt = Number.isFinite(Number(base.chatArchivedAt)) && Number(base.chatArchivedAt) ? Number(base.chatArchivedAt) : null;
      base.chatDeletedAt = Number.isFinite(Number(base.chatDeletedAt)) && Number(base.chatDeletedAt) ? Number(base.chatDeletedAt) : null;
      if (Array.isArray(base.qaMissing)) base.qaMissing = base.qaMissing.map(String);
      // Menunggu kuota (429): lanjutkan otomatis setelah cooldown/reset.
      if (base.status === 'waiting_quota') {
        base.quotaRetryAt = Number(base.quotaRetryAt) || null;
        base.quotaRetryCount = Math.max(0, Number(base.quotaRetryCount) || 0);
        base.quotaWaitReason = String(base.quotaWaitReason || '');
        // Setelah restart, jadwalkan ulang dengan jeda aman bila waktu sudah lewat.
        if (!base.quotaRetryAt) base.quotaRetryAt = Date.now() + 60_000;
      } else {
        if (base.quotaRetryAt != null && !Number.isFinite(Number(base.quotaRetryAt))) base.quotaRetryAt = null;
        if (base.quotaRetryCount != null) base.quotaRetryCount = Math.max(0, Number(base.quotaRetryCount) || 0);
        if (base.quotaWaitReason != null) base.quotaWaitReason = String(base.quotaWaitReason || '');
      }
      if (!Number.isInteger(Number(base.runGeneration)) || Number(base.runGeneration) < 0) base.runGeneration = 0;
      if (typeof base.runId !== 'string' || !base.runId) base.runId = null;
      const terminal = ['done', 'completed', 'failed', 'cancelled', 'archived', 'escalated'].includes(String(base.status || '').toLowerCase());
      if (!terminal && base.projectId) {
        const owner = out.projects.find((p) => p.id === base.projectId);
        if (owner?.needsSpecReview) {
          if (!base.pendingSpecReviewResumeStatus) base.pendingSpecReviewResumeStatus = base.status === 'pending_spec_review' ? 'queued' : base.status;
          base.status = 'pending_spec_review';
          base.pending_spec_review = true;
        }
      }
      return base;
    });
    for (const project of out.projects) {
      project.taskIds = [...new Set((project.taskIds || []).map((id) => taskIdMap.get(String(id)) || String(id)))];
    }
    for (const task of out.tasks) {
      task.parentId = task.parentId ? (taskIdMap.get(String(task.parentId)) || String(task.parentId)) : null;
      task.dependsOnTaskIds = Array.isArray(task.dependsOnTaskIds)
        ? [...new Set(task.dependsOnTaskIds.map((id) => taskIdMap.get(String(id)) || String(id)))] : [];
    }
    const taskByIdForMemory = new Map(out.tasks.map((task) => [String(task.id), task]));
    for (const agent of out.agents) {
      agent.memory = (Array.isArray(agent.memory) ? agent.memory : []).map((entry) => {
        const memory = entry && typeof entry === 'object' ? { ...entry } : { text: String(entry || '') };
        if (memory.sourceTaskId) memory.sourceTaskId = taskIdMap.get(String(memory.sourceTaskId)) || String(memory.sourceTaskId);
        const sourceTask = memory.sourceTaskId ? taskByIdForMemory.get(String(memory.sourceTaskId)) : null;
        if (memory.scope === 'global' && memory.promotedAt && memory.promotedBy && isSafeGlobalMemory(memory.text)) {
          memory.scope = 'global';
          memory.projectId = null;
        } else if (memory.scope === 'project' && memory.projectId && sourceTask
          && String(sourceTask.projectId || '') === String(memory.projectId)) {
          memory.scope = 'project';
        } else {
          memory.scope = 'legacy';
        }
        return memory;
      });
    }

    for (const t of out.tasks.filter((x) => x.resumeAfterRestart && !x.pending_spec_review)) {
      const agent = out.agents.find((x) => x.id === t.assignedTo);
      if (agent) {
        agent.taskId = t.id;
        agent.status = 'walking';
        agent.target = { ...agent.desk };
        agent.thought = `Melanjutkan tugas: ${t.title}`.slice(0, 140);
      }
    }

    // Backfill metadata proyek lama yang sudah selesai (state versi sebelumnya
    // belum menyimpan outcome/finishedAt/failedTaskIds).
    for (const p of out.projects) {
      if (p.status !== 'done') continue;
      if (!p.finishedAt) p.finishedAt = Number(p.updatedAt) || Number(p.createdAt) || Date.now();
      const ids = new Set(Array.isArray(p.taskIds) ? p.taskIds : []);
      for (const t of out.tasks) if (t.projectId === p.id) ids.add(t.id);
      for (const t of out.tasks) if (t.parentId && ids.has(t.parentId)) ids.add(t.id);
      const projTasks = [...ids].map((id) => out.tasks.find((t) => t.id === id)).filter(Boolean);
      const failed = projTasks.filter((t) => ['failed', 'cancelled', 'escalated'].includes(t.status));
      if (!Array.isArray(p.failedTaskIds) || !p.failedTaskIds.length) p.failedTaskIds = failed.map((t) => t.id);
      if (!p.outcome) p.outcome = (failed.length || p.failedTaskIds.length) ? 'partial_failed' : 'all_done';
    }
    if (out.meeting?.status === 'active') {
      out.meeting.status = 'done';
      out.meeting.aborted = true;
      out.meeting.completedAt = Date.now();
      out.agents = out.agents.map((ag) => ({
        ...ag,
        status: 'idle',
        target: { ...ag.desk },
        pos: { ...ag.desk },
        chatUntil: null,
        taskId: null,
        thought: 'Kantor dimulai ulang.',
      }));
    }
    out.messages = Array.isArray(saved.messages) ? saved.messages.map((m) => {
      if (!m || typeof m !== 'object') return m;
      const base = { ...m };
      // Chat per tugas: taskId & penanda arsip dipertahankan/dinormalisasi.
      if (base.taskId != null) base.taskId = String(base.taskId).trim() || null;
      if (!base.taskId) delete base.taskId;
      if (base.archivedAt != null) base.archivedAt = Number.isFinite(Number(base.archivedAt)) ? Number(base.archivedAt) : null;
      if (base.archivedAt) base.archivedReason = String(base.archivedReason || 'task_done');
      else { delete base.archivedAt; delete base.archivedReason; }
      return base;
    }) : out.messages;
    const migratedTaskById = new Map(out.tasks.map((t) => [String(t.id), t]));
    const migratedProjectIds = new Set(out.projects.map((p) => String(p.id)));
    out.messages = out.messages.map((message) => {
      if (!message || typeof message !== 'object') return message;
      const m = { ...message };
      if (m.taskId) m.taskId = taskIdMap.get(String(m.taskId)) || String(m.taskId);
      const task = m.taskId ? migratedTaskById.get(String(m.taskId)) : null;
      const taskProjectId = task?.projectId && migratedProjectIds.has(String(task.projectId)) ? String(task.projectId) : null;
      const projectId = taskProjectId || (m.projectId && migratedProjectIds.has(String(m.projectId)) ? String(m.projectId) : null);
      if (task) {
        m.taskId = String(task.id);
        m.projectId = taskProjectId;
        m.conversationId = `task:${task.id}`;
        m.scope = 'task';
      } else if (projectId) {
        m.taskId = null;
        m.projectId = projectId;
        m.conversationId = `project:${projectId}`;
        m.scope = 'project';
      } else if (m.scope === 'office' && m.conversationId === 'office') {
        m.taskId = null;
        m.projectId = null;
      } else if (m.scope === 'meeting' && m.conversationId === `meeting:${m.meetingId}` && out.meeting?.id === m.meetingId) {
        m.taskId = null;
        m.projectId = null;
      } else {
        m.taskId = null;
        m.projectId = null;
        m.conversationId = null;
        m.scope = 'legacy';
      }
      return m;
    });
    out.activities = saved.activities || [];
    return out;
  }

  get() {
    if (!this.state) this.load();
    return this.state;
  }

  _sleepSync(ms) {
    try {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.max(0, ms | 0));
    } catch {
      const until = Date.now() + Math.max(0, ms | 0);
      while (Date.now() < until) { /* fallback busy wait singkat */ }
    }
  }

  rotateBackups(force = false) {
    try {
      const now = Date.now();
      const minIntervalMs = 5 * 60 * 1000; // 5 menit
      if (!force && this._lastBackupRotateAt && (now - this._lastBackupRotateAt) < minIntervalMs) {
        return { rotated: false, reason: 'throttled', lastRotateAt: this._lastBackupRotateAt };
      }
      const max = 5;
      // Geser dari generasi tertua ke terbaru: bak4->bak5, ..., bak1->bak2
      for (let i = max - 1; i >= 1; i--) {
        const from = this.STATE_FILE + '.bak' + i;
        const to = this.STATE_FILE + '.bak' + (i + 1);
        if (fs.existsSync(from)) fs.copyFileSync(from, to);
      }
      if (fs.existsSync(this.STATE_FILE)) {
        fs.copyFileSync(this.STATE_FILE, this.STATE_FILE + '.bak1');
        // kompatibilitas lama
        fs.copyFileSync(this.STATE_FILE, this.BACKUP_FILE);
      }
      this._lastBackupRotateAt = now;
      return { rotated: true, at: now };
    } catch (err) {
      console.error('[store] gagal rotasi backup:', err.message);
      return { rotated: false, error: err.message };
    }
  }

  saveNow(opts = {}) {
    if (!this.state) return { ok: false, error: 'state belum dimuat' };
    const maxRetries = Number.isInteger(opts.maxRetries) ? opts.maxRetries : 5;
    const forceRotate = !!opts.forceRotate;
    const retryable = new Set(['EPERM', 'EBUSY', 'EACCES']);
    const startedAt = Date.now();
    try {
      fs.mkdirSync(this.DATA_DIR, { recursive: true });
      this.rotateBackups(forceRotate);
      const content = JSON.stringify(this.state, null, 2);
      const tmp = `${this.STATE_FILE}.${process.pid}.tmp`;

      let lastErr = null;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          const fd = fs.openSync(tmp, 'w');
          try {
            fs.writeFileSync(fd, content, 'utf8');
            fs.fsyncSync(fd);
          } finally {
            fs.closeSync(fd);
          }

          // Retry rename khusus EPERM/EBUSY (Windows: file lock/AV/indexer)
          let renamed = false;
          let renameErr = null;
          for (let r = 0; r <= maxRetries; r++) {
            try {
              fs.renameSync(tmp, this.STATE_FILE);
              renamed = true;
              break;
            } catch (e) {
              renameErr = e;
              if (!retryable.has(e.code) || r === maxRetries) break;
              const delay = Math.min(100 * Math.pow(2, r), 2000);
              console.error(`[store] rename gagal (${e.code}) attempt ${r + 1}/${maxRetries + 1}, retry ${delay}ms`);
              this._sleepSync(delay);
            }
          }
          if (!renamed) throw renameErr || new Error('rename gagal');

          this._saveError = null;
          this._lastSaveAt = Date.now();
          this._lastSaveOk = true;
          this._consecutiveSaveFailures = 0;
          return { ok: true, at: this._lastSaveAt, attempts: attempt + 1, ms: this._lastSaveAt - startedAt };
        } catch (err) {
          lastErr = err;
          // Bersihkan tmp gagal agar tidak menumpuk
          try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
          if (!retryable.has(err.code) || attempt === maxRetries) break;
          const delay = Math.min(100 * Math.pow(2, attempt), 2000);
          console.error(`[store] simpan state gagal (${err.code}) attempt ${attempt + 1}/${maxRetries + 1}: ${err.message}; retry ${delay}ms`);
          this._sleepSync(delay);
        }
      }

      this._saveError = {
        at: Date.now(),
        message: lastErr?.message || 'unknown error',
        code: lastErr?.code || null,
        fallback: fs.existsSync(this.BACKUP_FILE) ? 'backup available' : null,
      };
      this._lastSaveOk = false;
      this._consecutiveSaveFailures = (this._consecutiveSaveFailures || 0) + 1;
      console.error('[store] gagal menyimpan state:', this._saveError.message);
      return { ok: false, error: this._saveError, attempts: maxRetries + 1 };
    } catch (err) {
      this._saveError = { at: Date.now(), message: err.message, code: err.code || null };
      this._lastSaveOk = false;
      this._consecutiveSaveFailures = (this._consecutiveSaveFailures || 0) + 1;
      console.error('[store] gagal simpan state (unexpected):', err.message);
      return { ok: false, error: this._saveError };
    }
  }

  getSaveStatus() {
    return {
      lastSaveAt: this._lastSaveAt || null,
      lastSaveOk: this._lastSaveOk !== false,
      consecutiveFailures: this._consecutiveSaveFailures || 0,
      lastError: this._saveError || null,
      lastBackupRotateAt: this._lastBackupRotateAt || null,
      lockFile: this.LOCK_FILE,
      lockAcquired: !!this._lockAcquired,
    };
  }

  _pidAlive(pid) {
    const n = Number(pid);
    if (!Number.isInteger(n) || n <= 0) return false;
    try {
      process.kill(n, 0);
      return true;
    } catch (err) {
      // EPERM means process exists but no permission; ESRCH means not found
      return err && err.code === 'EPERM';
    }
  }

  readLock() {
    try {
      const raw = fs.readFileSync(this.LOCK_FILE, 'utf8');
      const data = JSON.parse(raw);
      return data && typeof data === 'object' ? data : null;
    } catch {
      return null;
    }
  }

  acquireLock(opts = {}) {
    const force = !!opts.force;
    fs.mkdirSync(this.DATA_DIR, { recursive: true });
    const current = {
      pid: process.pid,
      startedAt: new Date().toISOString(),
      cwd: process.cwd(),
      dataDir: this.DATA_DIR,
      host: process.env.COMPUTERNAME || process.env.HOSTNAME || null,
    };

    const writeLock = () => {
      fs.writeFileSync(this.LOCK_FILE, JSON.stringify(current, null, 2), 'utf8');
      this._lockAcquired = true;
      this._lockOwner = current;
      // Rilis lock otomatis saat exit normal (SIGINT/SIGTERM ditangani server)
      const release = () => this.releaseLock();
      if (!this._lockExitHooked) {
        this._lockExitHooked = true;
        process.once('exit', release);
      }
      return { ok: true, lock: current, path: this.LOCK_FILE };
    };

    if (fs.existsSync(this.LOCK_FILE)) {
      const existing = this.readLock();
      const ownerPid = Number(existing?.pid);
      if (ownerPid && ownerPid === process.pid) {
        this._lockAcquired = true;
        return { ok: true, lock: existing, path: this.LOCK_FILE, alreadyOwned: true };
      }
      if (ownerPid && this._pidAlive(ownerPid) && !force) {
        const msg = `DATA_DIR sedang dipakai instance Agent Office lain (PID ${ownerPid}, lock: ${this.LOCK_FILE}). Tutup instance itu dulu atau gunakan DATA_DIR berbeda.`;
        const err = new Error(msg);
        err.code = 'LOCK_HELD';
        err.lock = existing;
        throw err;
      }
      // Lock basi (PID tidak hidup) atau force: ambil alih
      try { fs.unlinkSync(this.LOCK_FILE); } catch { /* lanjut tulis ulang */ }
    }

    return writeLock();
  }

  releaseLock() {
    if (!this._lockAcquired) return { ok: true, released: false };
    try {
      const existing = this.readLock();
      if (existing && Number(existing.pid) && Number(existing.pid) !== process.pid) {
        return { ok: false, released: false, reason: 'lock dimiliki PID lain' };
      }
      if (fs.existsSync(this.LOCK_FILE)) fs.unlinkSync(this.LOCK_FILE);
      this._lockAcquired = false;
      return { ok: true, released: true };
    } catch (err) {
      return { ok: false, released: false, error: err.message };
    }
  }

  save() {
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(() => { this._saveTimer = null; this.saveNow(); }, 500);
  }

  update(mutator, opts = {}) {
    const s = this.get();
    const result = mutator(s);
    if (opts.save !== false) this.save();
    return result;
  }

  nextId(prefix) {
    const s = this.get();
    const n = (s._seq = (s._seq || 0) + 1);
    return `${prefix}-${Date.now().toString(36)}-${n}`;
  }

  activity(text, kind = 'info', agentId = null) {
    this.update((s) => {
      s.activities.unshift({ id: this.nextId('act'), text, kind, agentId, ts: Date.now() });
      s.activities = s.activities.slice(0, 60);
    });
  }
}

const store = new StateStore();

module.exports = store;
module.exports.StateStore = StateStore;
module.exports.ROOT = store.ROOT;
module.exports.DATA_DIR = store.DATA_DIR;
module.exports.STATE_FILE = store.STATE_FILE;
module.exports.WORKSPACE = store.WORKSPACE;
module.exports.DEPARTMENTS = store.DEPARTMENTS;
module.exports.FLOORS = store.FLOORS;
module.exports.load = store.load.bind(store);
module.exports.get = store.get.bind(store);
module.exports.save = store.save.bind(store);
module.exports.saveNow = store.saveNow.bind(store);
module.exports.update = store.update.bind(store);
module.exports.nextId = store.nextId.bind(store);
module.exports.activity = store.activity.bind(store);
module.exports.defaultState = store.defaultState.bind(store);
