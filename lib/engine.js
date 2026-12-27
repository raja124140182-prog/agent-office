'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { skillBundleForAgent } = require('./agent-skills');
const ProjectSpec = require('./project-spec');
const { isSafeGlobalMemory } = require('./memory-scope');
const ProjectArchitecture = require('./project-architecture');

/**
 * AgentEngine — inti orkestrasi Agent Office.
 * Menangani routing tugas, eksekusi agen/tool, chat, rapat/diskusi,
 * QA, refleksi, dan simulasi pergerakan agen.
 */
class AgentEngine {
  /**
   * @param {object} deps
   * @param {import('./store').StateStore} deps.store
   * @param {import('./ollama').LLMClient} deps.llm
   * @param {import('./tools').Toolbox} deps.tools
   */
  constructor({ store, llm, tools }) {
    this.store = store;
    this.llm = llm;
    this.tools = tools;

    this._emit = () => {};
    this._lastTickAt = Date.now();
    this._running = new Set();
    this._discussionJob = null;
    this._projectConfirmLocks = new Map();

    this.MEETING_CENTER = { x: 800, y: 170 };
    this.MEETING_SEATS = [
      [-90, -40], [-30, -46], [30, -46], [90, -40],
      [120, 0], [90, 40], [30, 46], [-30, 46],
      [-90, 40], [-120, 0],
    ];
    this.ROAM_SPOTS = [
      { x: 800, y: 170, thought: 'Menuju ruang rapat pimpinan.' },
      { x: 120, y: 560, thought: 'Mampir ke pantry.' },
      { x: 1480, y: 760, thought: 'Cek server & perangkat.' },
      { x: 520, y: 560, thought: 'Jalan-jalan antar ruangan.' },
      { x: 1040, y: 560, thought: 'Ngobrol dengan rekan divisi.' },
      { x: 800, y: 860, thought: 'Istirahat di area lounge.' },
    ];
    this.AMBIENT_THOUGHTS = {
      idle: ['Menunggu tugas masuk...', 'Merapikan meja kerja.', 'Membaca catatan tim.', 'Ngopi sebentar.'],
      walking: ['Menuju lokasi tugas...', 'Lagi jalan ke meeting room.', 'Segera tiba.'],
      working: ['Fokus mengerjakan tugas.', 'Mengecek hasil keluaran.', 'Menyusun solusi.'],
      chatting: ['Sedang membalas pesan.', 'Mendiskusikan sesuatu.'],
    };
    this.KEYWORDS = {
      engineering: ['code', 'coding', 'bug', 'fungsi', 'script', 'api', 'website', 'aplikasi', 'compile', 'refactor', 'javascript', 'python', 'node', 'program', 'fitur', 'endpoint', 'database', 'backend', 'frontend', 'perbaiki'],
      research: ['riset', 'cari', 'analisis', 'data', 'laporan', 'survei', 'fakta', 'dokumentasi', 'penelitian', 'ringkas', 'info', 'research', 'bandingkan'],
      design: ['desain', 'ui', 'ux', 'warna', 'logo', 'layout', 'gambar', 'ilustrasi', 'css', 'template', 'tampilan', 'visual'],
      ops: ['deploy', 'server', 'install', 'konfigurasi', 'jalankan', 'perintah', 'shell', 'command', 'file', 'folder', 'backup', 'monitoring', 'git', 'npm', 'cek perangkat', 'akses'],
      qa: ['test', 'testing', 'uji', 'validasi', 'review', 'quality', 'periksa', 'qa', 'verifikasi', 'assertion'],
      brain: ['rencana', 'strategi', 'koordinasi', 'rapat', 'delegasi', 'prioritas', 'keputusan', 'atur', 'koordinasikan'],
    };
    this.STOPWORDS = new Set([
      'yang', 'dengan', 'untuk', 'dari', 'tidak', 'juga', 'sangat', 'lebih', 'atau', 'ini', 'itu',
      'adalah', 'dalam', 'pada', 'akan', 'harus', 'bisa', 'saya', 'kita', 'mereka', 'jadi', 'agar',
    ]);
    this.GENERIC_WORDS = new Set([
      'yang', 'ini', 'itu', 'dan', 'atau', 'untuk', 'dengan', 'dari', 'tidak', 'belum',
      'tool', 'fitur', 'kemampuan', 'akses', 'internet', 'data', 'hasil', 'file',
    ]);
  }

  /* ========================= Event & util dasar ========================= */
  setEmitter(fn) { this._emit = typeof fn === 'function' ? fn : () => {}; }
  broadcast(type, payload = {}) { this._emit(type, payload); }

  isPendingSpecReview(task, state = this.store.get()) {
    if (!task) return false;
    if (task.pending_spec_review === true || task.status === 'pending_spec_review') return true;
    if (!task.projectId) return false;
    return (state.projects || []).some((project) => project.id === task.projectId && project.needsSpecReview === true);
  }

  /* ========================= Klasifikasi & pemilihan agen ========================= */
  classifyByKeywords(text) {
    const lower = String(text || '').toLowerCase();
    let best = null;
    let score = 0;
    for (const [dept, words] of Object.entries(this.KEYWORDS)) {
      let s = 0;
      for (const w of words) if (lower.includes(w)) s++;
      if (s > score) { score = s; best = dept; }
    }
    return score > 0 ? best : null;
  }

  async classifyDepartment(text) {
    const keyword = this.classifyByKeywords(text);
    if (keyword) return keyword;
    // Hemat kuota: cukup keyword. LLM hanya bila benar-benar ambigu (teks panjang & tanpa sinyal jelas).
    const t = String(text || '').trim();
    if (t.length > 120) {
      const online = await this.llm.status().catch(() => ({ ok: false }));
      if (online.ok) {
        try {
          const answer = await this.llm.chat([
            { role: 'system', content: 'Klasifikasikan tugas ke salah satu departemen: brain, engineering, research, design, ops, qa. Balas JSON saja: {"department":"..."}' },
            { role: 'user', content: t.slice(0, 500) },
          ], { model: undefined, format: 'json', temperature: 0, timeoutMs: 20000, options: { num_predict: 60 } });
          const parsed = this.llm.parseJson(answer);
          const dept = parsed?.department?.toLowerCase();
          const depts = this.store.DEPARTMENTS || this.store.get().departments || {};
          if (dept && depts[dept]) return dept;
        } catch { /* fallback */ }
      }
    }
    return 'research';
  }

  pickAgent(department, opts = {}) {
    const s = this.store.get();
    const deptInfo = (this.store.DEPARTMENTS && this.store.DEPARTMENTS[department]) || (s.departments && s.departments[department]) || {};
    const headId = deptInfo.headId;
    const inDept = s.agents.filter((a) => a.department === department);
    const pool = inDept.length ? inDept : s.agents.filter((a) => a.department === 'brain');
    const head = (headId && pool.find((a) => a.id === headId)) || pool.find((a) => a.isHead) || null;

    let candidates = pool;
    if (opts.forMember) {
      // Delegasi ke tim divisi: pilih anggota (non-head) agar tidak loop kembali ke kepala divisi.
      const members = pool.filter((a) => !a.isHead && a.id !== headId);
      candidates = members.length ? members : pool.filter((a) => a.id !== (head && head.id));
      if (!candidates.length) candidates = pool;
    } else if (head) {
      // Tugas baru/rute masuk: sampaikan ke kepala divisi.
      candidates = [head];
    }

    return candidates.map((a) => {
      const load = s.tasks.filter((t) => t.assignedTo === a.id && ['queued', 'assigned', 'in_progress'].includes(t.status)).length;
      return { a, load: load + (a.status === 'chatting' ? 0.3 : 0) };
    }).sort((x, y) => x.load - y.load)[0]?.a || pool[0] || s.agents[0];
  }

  /* ========================= Pesan & pergerakan ========================= */
  addMessage(agentId, from, text, kind, round, taskId = null, scopeInfo = {}) {
    const state = this.store.get();
    const task = taskId ? state.tasks.find((item) => String(item.id) === String(taskId)) : null;
    const requestedProjectId = scopeInfo && typeof scopeInfo === 'object' ? scopeInfo.projectId : null;
    const project = requestedProjectId ? state.projects.find((item) => String(item.id) === String(requestedProjectId)) : null;
    let scope = 'legacy';
    let conversationId = null;
    let resolvedTaskId = null;
    let projectId = null;
    let meetingId = null;
    if (task) {
      scope = 'task';
      resolvedTaskId = String(task.id);
      projectId = task.projectId && state.projects.some((item) => String(item.id) === String(task.projectId)) ? String(task.projectId) : null;
      conversationId = `task:${task.id}`;
      if (requestedProjectId && String(requestedProjectId) !== String(projectId || '')) {
        console.warn('[message] projectId mismatch for task scope; using stored task relation');
      }
    } else if (project) {
      scope = 'project';
      projectId = String(project.id);
      conversationId = `project:${project.id}`;
    } else if (scopeInfo?.scope === 'meeting' && scopeInfo.meetingId && state.meeting?.id === scopeInfo.meetingId) {
      scope = 'meeting';
      meetingId = String(state.meeting.id);
      conversationId = `meeting:${meetingId}`;
    } else if (scopeInfo?.scope === 'office') {
      scope = 'office';
      conversationId = 'office';
    } else {
      console.warn(`[message] storing ${kind || 'message'} as legacy/unscoped: no deterministic scope`);
    }
    const msg = {
      id: this.store.nextId('m'),
      agentId,
      from,
      text,
      ts: Date.now(),
      kind,
      conversationId,
      scope,
      taskId: resolvedTaskId,
      projectId,
      meetingId,
      ...(round ? { round } : {}),
    };
    this.store.update((s) => {
      s.messages.push(msg);
      if (s.messages.length > 200) {
        // Chat per tugas tidak boleh ikut terpangkas oleh riwayat chat umum:
        // pesan tugas disimpan per taskId (maks 60 per tugas), chat umum 200 terakhir.
        const taskMsgs = s.messages.filter((m) => m.taskId);
        const otherMsgs = s.messages.filter((m) => !m.taskId).slice(-200);
        const byTask = new Map();
        for (const m of taskMsgs) {
          const key = String(m.taskId);
          if (!byTask.has(key)) byTask.set(key, []);
          byTask.get(key).push(m);
        }
        const keptTask = [];
        for (const list of byTask.values()) keptTask.push(...list.slice(-60));
        s.messages = [...otherMsgs, ...keptTask].sort((a, b) => (a.ts || 0) - (b.ts || 0));
      }
      if (from === 'user') {
        const a = s.agents.find((x) => x.id === agentId);
        if (a) a.stats.messages++;
      }
    });
    this.broadcast('message', msg);
    return msg;
  }

  /* ===================== Chat per tugas (terpisah) ===================== */
  /** Ambil chat milik satu tugas saja (tidak bercampur dengan tugas lain). */
  taskChat(taskId, { includeArchived = false } = {}) {
    const id = String(taskId || '');
    if (!id) return [];
    return (this.store.get().messages || []).filter((m) =>
      String(m.taskId || '') === id && (includeArchived || !m.archivedAt)
    );
  }

  /** Tambah pesan diskusi/bukti ke chat satu tugas (terpisah dari chat agen umum). */
  addTaskChatMessage(taskId, text, from = 'user', agentId = 'nova') {
    const id = String(taskId || '');
    const body = String(text || '').trim();
    if (!id || !body) return null;
    const t = this.store.get().tasks.find((x) => x.id === id);
    if (!t) return null;
    return this.addMessage(agentId, from, body.slice(0, 4000), from === 'user' ? 'task_chat' : 'task_result', null, id);
  }

  /** Hapus manual chat satu tugas. Bukti DONE (result/steps/review/history) TIDAK disentuh. */
  deleteTaskChat(taskId) {
    const id = String(taskId || '');
    if (!id) return { removed: 0 };
    let removed = 0;
    this.store.update((s) => {
      const before = (s.messages || []).length;
      s.messages = (s.messages || []).filter((m) => String(m.taskId || '') !== id);
      removed = before - s.messages.length;
      const t = (s.tasks || []).find((x) => x.id === id);
      if (t) t.chatDeletedAt = removed ? Date.now() : (t.chatDeletedAt || null);
    });
    if (removed) this.broadcast('message', null);
    return { removed };
  }

  /** Arsipkan chat satu tugas (otomatis saat tugas DONE / manual). Pesan tidak dihapus. */
  archiveTaskChat(taskId, reason = 'task_done') {
    const id = String(taskId || '');
    if (!id) return { archived: 0 };
    let archived = 0;
    const now = Date.now();
    this.store.update((s) => {
      for (const m of (s.messages || [])) {
        if (String(m.taskId || '') !== id || m.archivedAt) continue;
        m.archivedAt = now;
        m.archivedReason = reason;
        archived++;
      }
      const t = (s.tasks || []).find((x) => x.id === id);
      if (t) t.chatArchivedAt = t.chatArchivedAt || now;
    });
    return { archived };
  }

  /** Jaring pengaman berkala: chat tugas yang sudah DONE diarsipkan otomatis. */
  syncTaskChats() {
    const s = this.store.get();
    let changed = 0;
    const doneIds = new Set((s.tasks || []).filter((t) => t && t.status === 'done').map((t) => t.id));
    if (!doneIds.size) return changed;
    const now = Date.now();
    this.store.update((st) => {
      for (const m of (st.messages || [])) {
        if (!m.taskId || m.archivedAt) continue;
        if (doneIds.has(String(m.taskId))) {
          m.archivedAt = now;
          m.archivedReason = 'task_done';
          changed++;
        }
      }
      for (const t of (st.tasks || [])) {
        if (t.status === 'done' && !t.chatArchivedAt) t.chatArchivedAt = now;
      }
    });
    return changed;
  }

  moveAgent(agentId, target, status, thought) {
    this.store.update((s) => {
      const a = s.agents.find((x) => x.id === agentId);
      if (!a) return;
      a.target = { ...target };
      if (status) a.status = status;
      if (thought) {
        a.thought = String(thought).slice(0, 140);
        a.thoughtLockUntil = Date.now() + 20000;
        a.bubbleUntil = Date.now() + (status === 'chatting' ? 5000 : 10000);
      }
    });
    this.broadcast('agents', null);
  }

  restTarget(a, s) {
    // Istirahat/idle selalu di meja sendiri (bukan home baris bawah).
    return { ...a.desk };
  }

  roamSpot(a, s) {
    if (true) { // idle tetap di sekitar meja; jalan-jalan jauh dihapus agar tidak menumpuk/berkeliaran
      return {
        x: Math.max(20, Math.min(1580, a.desk.x + (Math.random() * 36 - 18))),
        y: Math.max(40, Math.min(880, a.desk.y + (Math.random() * 20 - 6))),
        thought: 'Bergerak kecil di meja.',
      };
    }
    const base = this.ROAM_SPOTS[Math.floor(Math.random() * this.ROAM_SPOTS.length)];
    return {
      x: base.x + (Math.random() * 40 - 20),
      y: base.y + (Math.random() * 30 - 15),
      thought: base.thought,
    };
  }

  /* ========================= Tugas ========================= */
  isBigProjectRequest(input, fullText) {
    if (String(input?.mode || '').toLowerCase() === 'project') return true;
    const t = String(fullText || '').trim();
    if (t.length >= 280) return true;
    const cues = ['proyek', 'project', 'aplikasi', 'sistem', 'website', 'web app', 'platform', 'bangun', 'buatkan aplikasi', 'buat aplikasi', 'lengkap', 'end-to-end', 'multi', 'fitur', 'modul', 'dashboard', 'login', 'database', 'deploy'];
    let hits = 0;
    const low = t.toLowerCase();
    for (const c of cues) if (low.includes(c)) hits++;
    return hits >= 3 && t.length >= 120;
  }

  async createTask(input) {
    const title = String(input.title || '').trim();
    if (!title) throw new Error('Judul tugas wajib diisi.');
    const fullText = `${title}\n${String(input.description || '').trim()}`.trim();

    // Jalur proyek besar: masuk ke Nova dulu (tanpa membuat tugas divisi).
    if (!input._bypassProjectIntake && !input.projectId && !input.parentId && this.isBigProjectRequest(input, fullText)) {
      return this.createProject({ ...input, title, description: String(input.description || '').trim() });
    }

    const depts = this.store.DEPARTMENTS || this.store.get().departments || {};
    const department = input.department && depts[input.department]
      ? input.department
      : await this.classifyDepartment(`${title} ${input.description || ''}`);
    const idDiminta = String(input.assignedTo || '').trim();
    const agenDiminta = idDiminta ? this.store.get().agents.find((a) => a.id === idDiminta) : null;
    const assignee = agenDiminta || this.pickAgent(department, { forMember: !!input.pickAsMember });

    // Deteksi tahap tugas → checklist langkah deterministic hanya untuk tahap backend
    // (setup/frontend tidak boleh dituntut POST /api/contact atau SELECT read-back).
    const stage = this.detectTaskStage({
      title,
      description: String(input.description || ''),
      department,
      requiresBackend: input.requiresBackend === true,
    });
    const isBackendTask = stage === 'backend';
    const projectNeedsReview = !!this.store.get().projects.find((project) => project.id === input.projectId)?.needsSpecReview;
    const backendChecklist = isBackendTask ? {
      checkServerJs: false,
      createDatabase: false,
      postMessage: false,
      selectReadback: false,
      screenshotUrl: false,
    } : null;

    const task = {
      id: this.store.nextId('task'),
      title,
      description: String(input.description || '').trim(),
      department,
      assignedTo: assignee.id,
      priority: input.priority || 'normal',
      parentId: input.parentId || null,
      projectId: input.projectId || null,
      planTaskId: input._planTaskId ? String(input._planTaskId) : null,
      planVersion: Number(input._planVersion) || null,
      specVersion: Number(input.specVersion) || null,
      requirementIds: Array.isArray(input.requirementIds) ? [...new Set(input.requirementIds.map((x) => String(x || '').trim()).filter(Boolean))] : [],
      verificationIds: Array.isArray(input.verificationIds) ? [...new Set(input.verificationIds.map((x) => String(x || '').trim()).filter(Boolean))] : [],
      requiresFile: input.requiresFile || null,
      model: input.model ? String(input.model).trim() || null : null,
      status: projectNeedsReview ? 'pending_spec_review' : (input.status || 'queued'),
      runId: null,
      runGeneration: 0,
      pending_spec_review: projectNeedsReview,
      createdAt: Date.now(),
      startedAt: null,
      completedAt: null,
      result: '',
      steps: [],
      dependsOnTaskIds: Array.isArray(input.dependsOnTaskIds) ? input.dependsOnTaskIds : [],
      blockedReason: input.blockedReason || null,
      stage,
      backendChecklist,
      _isBackendTask: !!isBackendTask,
    };

    this.store.update((s) => s.tasks.unshift(task));
    const deptLabel = (depts[department] || (this.store.get().departments && this.store.get().departments[department]) || {}).label || department;
    this.store.activity(`Tugas baru: "${title}" -> ${deptLabel} (${assignee.name})`, 'task', assignee.id);
    this.moveAgent(assignee.id, { x: this.MEETING_CENTER.x, y: this.MEETING_CENTER.y + 40 }, 'walking', `Menerima tugas: ${title}`);
    this.broadcast('task', task);

    if (this.store.get().settings.autoRun && !input._skipAutoRun && task.status === 'queued') {
      setTimeout(() => this.processTask(task.id).catch(() => {}), 1200);
    }
    return task;
  }

  createProject(input) {
    const title = String(input.title || '').trim();
    const prompt = String(input.description || input.prompt || title).trim();
    const project = {
      id: this.store.nextId('proj'),
      title,
      prompt,
      originalBrief: prompt,
      revisions: [],
      currentSpecVersion: 1,
      currentSpec: ProjectSpec.buildCurrentSpec(prompt, [], 1),
      plans: [],
      status: 'planning',
      planText: '',
      plan: null,
      taskIds: [],
      report: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      confirmedAt: null,
      feedback: [],
    };
    this.store.update((s) => { if (!Array.isArray(s.projects)) s.projects = []; s.projects.unshift(project); });
    this.store.activity(`Proyek baru masuk ke Nova: "${title}" (menunggu perencanaan)`, 'task', 'nova');
    this.addMessage('nova', 'agent', `Saya terima proyek "${title}". Saya akan menggali kebutuhan dan menyusun rencana dulu sebelum membagi tugas ke divisi.`, 'chat', null, null, { projectId: project.id });
    this.broadcast('projects', project);
    // Jalankan perencanaan async (Nova model hanya untuk diskusi/perencanaan).
    this.planProject(project.id).catch((err) => {
      console.error('[project] plan gagal:', err.message);
      this.store.update((s) => {
        const p = (s.projects || []).find((x) => x.id === project.id);
        if (p) { p.status = 'planning_error'; p.updatedAt = Date.now(); p.report = err.message; }
      });
      this.broadcast('projects', null);
    });
    return { ...project, mode: 'project' };
  }

  /* ================= Perencanaan Nova: revisi user WAJIB memengaruhi rencana ================= */
  /**
   * Kelompok pekerjaan yang dikenali dari masukan user. Dipakai HANYA saat model
   * Nova tidak merespons (fallback deterministik) atau mengembalikan rencana yang
   * sama seperti sebelumnya, agar revisi user tetap diterjemahkan ke rencana nyata.
   */
  static get PLAN_WORKSTREAMS() {
    return [
      { key: 'hosting', dept: 'ops', label: 'Hosting & publikasi', re: /(hosting|deploy|domain|publikasi|rilis|free tier|online gratis)/i },
      { key: 'payment', dept: 'engineering', label: 'Alur pesanan & pembayaran', re: /(pembayaran|bayar|pesanan|order|barcode|qris|gateway|stok|meja|keranjang)/i },
      { key: 'admin', dept: 'engineering', label: 'Panel admin & login', re: /(admin|login|kelola|hak akses|pemilik)/i },
      { key: 'design', dept: 'design', label: 'Desain visual & aset', re: /(desain|design|clover|warna|gambar|ilustrasi|aset|visual|logo|tipografi)/i },
      { key: 'research', dept: 'research', label: 'Riset & verifikasi sumber', re: /(riset|banding|studi|sumber resmi|tanggal cek|verifikasi layanan)/i },
      { key: 'backend', dept: 'engineering', label: 'Backend, database & API', re: /(backend|database|sqlite|tabel|select|insert|crud|api|endpoint|server|idempoten|node\.?js)/i },
      { key: 'frontend', dept: 'engineering', label: 'Frontend & tampilan responsif', re: /(responsif|mobile|android|ios|tampilan|halaman|form|frontend|web|ui|ux)/i },
    ];
  }

  /** Pecah masukan/revisi user menjadi butir kebutuhan konkret (deterministik). */
  parseFeedbackRequirements(feedbackText) {
    const raw = String(feedbackText || '').trim();
    if (!raw) return [];
    const parts = raw
      .split(/\r?\n|;/)
      .map((x) => x.replace(/^[\s\-*•\d.)]+/, '').replace(/\s+/g, ' ').trim())
      .filter((x) => x.length >= 6);
    return [...new Set(parts)].slice(0, 12);
  }

  /** Merge the original request and revisions in chronological order. Explicit
   * architecture/policy conflicts are latest-wins; unrelated requirements stay active. */
  buildFinalSpecification(project) {
    const originalBrief = String(project?.originalBrief || project?.prompt || '');
    const revisions = Array.isArray(project?.revisions) && project.revisions.length
      ? project.revisions
      : (Array.isArray(project?.feedback) ? project.feedback.map((rawText, index) => ProjectSpec.createRevision(index + 1, rawText)) : []);
    const spec = ProjectSpec.buildCurrentSpec(originalBrief, revisions, project?.currentSpecVersion || Math.max(1, revisions.length + 1));
    const revisionById = new Map(revisions.map((revision) => [String(revision.id), Number(revision.sequence) || 0]));
    const entries = spec.requirements.map((item) => ({
      id: item.id,
      revision: Math.max(0, ...item.sourceIds.map((id) => revisionById.get(id) || 0)),
      text: item.description,
      status: item.status,
      key: item.category,
      sourceIds: item.sourceIds,
      acceptanceCriteria: item.acceptanceCriteria,
      active: item.status === 'active',
    }));
    return { ...spec, entries, active: entries.filter((item) => item.status === 'active'), revisions: revisions.length };
  }

  requirementSignals(text) {
    const stop = new Set(['yang','untuk','dengan','dari','pada','agar','atau','dan','ini','itu','bisa','harus','tidak','jangan','tanpa','serta','dalam','adalah','akan','oleh','juga','wajib','tetap','semua','setiap','user','tahap','hasil','fitur','buat','buatkan','membuat','proyek','project','the','and','for','with','from','this','that','must','shall','should','into','onto','their','they','them','are','was','were','have','has','had','will','can','could','would','not','use','using']);
    return [...new Set((String(text || '').toLocaleLowerCase('id-ID').normalize('NFKC').match(/[\p{L}\p{N}]+/gu) || [])
      .filter((token) => token.length >= 3 && !stop.has(token)))];
  }

  isNegatedRequirementToken(text, token) {
    const words = String(text || '').toLocaleLowerCase('id-ID').normalize('NFKC').match(/[\p{L}\p{N}]+/gu) || [];
    const negators = new Set(['no','not','without','never','avoid','exclude','excluded','tanpa','bukan','jangan','tidak','belum']);
    return words.some((word, index) => word === token && words.slice(Math.max(0, index - 3), index).some((prior) => negators.has(prior)));
  }

  requirementTaskCoverage(requirement, task) {
    const requirementText = String(requirement?.text || requirement?.description || '');
    const authoredText = `${task?.title || ''}\n${task?.description || ''}\n${task?.doneCriteria || ''}`;
    const signals = this.requirementSignals(requirementText);
    const taskSignals = new Set(this.requirementSignals(authoredText));
    const matched = signals.filter((token) => taskSignals.has(token));
    const minimum = signals.length <= 2 ? signals.length : Math.max(2, Math.ceil(signals.length * 0.6));
    const negators = ['no','not','without','never','avoid','exclude','excluded','tanpa','bukan','jangan','tidak','belum'];
    const requirementNegated = negators.some((word) => new RegExp(`\\b${word}\\b`, 'i').test(requirementText));
    const taskNegated = negators.some((word) => new RegExp(`\\b${word}\\b`, 'i').test(authoredText));
    // Negation words are also included among lexical signals; this catches a
    // missing negation without treating unrelated clauses as opposite claims.
    const polarityConflict = requirementNegated && !taskNegated
      && signals.some((token) => this.isNegatedRequirementToken(requirementText, token));
    const criteria = Array.isArray(requirement?.acceptanceCriteria) ? requirement.acceptanceCriteria : [];
    const criteriaTexts = criteria.map((item) => typeof item === 'string'
      ? item
      : Object.entries(item || {}).filter(([key]) => key !== 'sourceText').map(([, value]) => String(value || '')).join(' '));
    const unmetCriteria = criteriaTexts.filter((criterion) => {
      const criterionSignals = this.requirementSignals(criterion);
      if (!criterionSignals.length) return false;
      const criterionMatches = criterionSignals.filter((token) => taskSignals.has(token)).length;
      return criterionMatches < Math.max(1, Math.ceil(criterionSignals.length * 0.35));
    });
    const covered = signals.length > 0 && matched.length >= minimum && !polarityConflict && unmetCriteria.length === 0;
    return {
      covered,
      matched: matched.length,
      required: minimum,
      signals: signals.length,
      polarityConflict,
      unmetCriteria,
    };
  }

  auditFinalSpecification(project, plan) {
    const specification = this.buildFinalSpecification(project);
    // Audit Nova's authored plan only. Do not let automatically generated sharedSpec
    // (which is populated from the request) falsely prove that Nova covered a requirement.
    const authoredTasks = (plan?.divisions || []).flatMap((d) => (d.tasks || []).map((task) => ({ ...task, dept: String(d.dept || '').toLowerCase() })));
    const missing = [];
    const audited = specification.active;
    const results = [];
    for (const req of audited) {
      const production = authoredTasks.filter((task) => task.dept !== 'qa' && (task.requirementIds || []).includes(req.id));
      const coverage = production.map((task) => ({ taskId: task.id, title: task.title, ...this.requirementTaskCoverage(req, task) }));
      const included = coverage.some((entry) => entry.covered);
      const reason = included ? '' : production.length
        ? `Ada ID tugas produksi, tetapi isi/kriteria tidak membuktikan cakupan requirement (semantik cocok ${Math.max(0, ...coverage.map((item) => item.matched))}/${Math.max(0, ...coverage.map((item) => item.required))}; konflik negasi=${coverage.some((item) => item.polarityConflict)}).`
        : 'Tidak ada tugas produksi non-QA dengan pemetaan requirement yang relevan.';
      const row = { id: req.id, revision: req.revision, requirement: req.text, included, reason, productionTaskIds: production.map((task) => task.id), coverage };
      results.push(row);
      if (!row.included) missing.push({ id: req.id, revision: req.revision, requirement: req.text, reason });
    }
    return { specification, missing, uncoveredRequirements: missing, results, included: audited.length - missing.length, total: audited.length };
  }

  /** Kriteria selesai per butir pekerjaan, bersyarat isi permintaan (bukan seragam). */
  doneCriteriaForText(text) {
    const t = String(text || '');
    const parts = [];
    if (/(sqlite|supabase|postgres|database|tabel|select|insert|crud)/i.test(t)) parts.push('File berubah + POST 200/201 + body respons + database aktual + SELECT read-back baris tersimpan');
    if (/(idempoten|berlipat|count)/i.test(t)) parts.push('Tes idempotensi: kirim 10x key sama → SELECT COUNT tidak berlipat');
    if (/(hosting|deploy|online|free tier|sumber resmi)/i.test(t)) parts.push('Layanan gratis TERBUKTI: URL sumber resmi + tanggal cek + batas free tier + fallback');
    if (/(gambar|render|screenshot|visual|desain|clover)/i.test(t)) parts.push('File nyata (path + ukuran) + bukti render dari provider luar (bukan placeholder)');
    if (/(responsif|mobile|android|ios|tampilan|ui)/i.test(t)) parts.push('File berubah + bukti render desktop & mobile');
    if (!parts.length) parts.push('File berubah (path + ukuran + diff) + output tes/eksekusi');
    return parts.join('; ').slice(0, 400);
  }

  /**
   * Rencana deterministik yang BENAR-BENAR memakai masukan/revisi user:
   * tiap butir revisi dikelompokkan ke divisi terkait, QA memeriksa ulang bukti
   * terhadap butir revisi tersebut, dan tidak ada tugas divisi yang dibuat.
   */
  buildFeedbackDrivenPlan(project, feedbackText) {
    const final = this.buildFinalSpecification(project);
    const reqs = final.active;
    const title = String(project?.title || 'Proyek').slice(0, 120);
    const prompt = String(project?.prompt || '');
    const requirementLines = reqs.map((item) => `- [${item.id}] ${item.text}`);
    const workText = reqs.map((item) => item.text).join('; ');
    const productionTasks = reqs.map((requirement, index) => ({
      id: `T${index + 1}`,
      title: String(requirement.text || title).slice(0, 120),
      description: `Cakupan tunggal requirement aktif ${requirement.id}.\nBrief awal: ${String(project?.originalBrief || prompt).slice(0, 1000)}\nRequirement wajib dipenuhi verbatim:\n${requirement.text}`,
      dependsOn: [],
      requirementIds: [requirement.id],
      doneCriteria: this.doneCriteriaForText(requirement.text),
    }));
    const divisions = [{
      dept: 'engineering',
      goal: 'Menghasilkan rencana kerja yang mencakup seluruh requirement aktif tanpa memilih stack default',
      tasks: productionTasks,
    }];
    divisions.push({
      dept: 'qa',
      goal: 'Periksa cakupan seluruh requirement aktif secara read-only',
      tasks: [{
        id: `T${productionTasks.length + 1}`,
        title: 'Verifikasi cakupan requirement aktif',
        description: `Pastikan seluruh requirement berikut tetap tercakup tanpa mengarang keputusan stack:\n${requirementLines.join('\n')}`,
        dependsOn: productionTasks.map((task) => task.id),
        requirementIds: reqs.map((item) => item.id),
        doneCriteria: 'Setiap requirement aktif memiliki cakupan eksplisit dan bukti/kriteria yang dapat diverifikasi.',
      }],
    });
    const deptList = ['ENGINEERING', 'QA'];
    return {
      summary: `Rencana deterministik "${title}" mencakup seluruh ${reqs.length} requirement aktif dari brief dan ledger; teknologi yang belum dipilih tetap undecided.`.slice(0, 800),
      questions: [],
      assumptions: [
        `Rencana dibangun dari seluruh ${reqs.length} requirement aktif; tidak ada tugas divisi sebelum konfirmasi user.`,
      ],
      divisions,
      order: [...deptList, 'Konfirmasi user'],
      risks: ['Rencana fallback mencakup seluruh requirement aktif tetapi perlu tinjauan manusia untuk pemetaan tahap dan teknologi yang masih undecided.'],
      askConfirmation: true,
      agreement: `Rencana fallback untuk "${title}" mencakup seluruh requirement aktif (${reqs.length}); keputusan teknologi undecided tetap belum dipilih. Setuju untuk dikonfirmasi?`,
    };
  }

  /** Rencana cadangan generik saat Nova gagal dan belum ada masukan/revisi user. */
  defaultFallbackPlan(project) {
    return {
      summary: project.title,
      questions: [],
      assumptions: ['Asumsi: kerjakan inti permintaan dengan bukti nyata (file berubah, output tes, dan screenshot bila visual).'],
      divisions: [
        { dept: 'engineering', goal: 'Kerjakan inti permintaan dan sertakan bukti nyata', tasks: [{
          id: 'T1', title: `Kerjakan inti: ${String(project.title).slice(0, 100)}`,
          description: String(project.prompt || '').slice(0, 1200), dependsOn: [],
          doneCriteria: 'File berubah, output tes/eksekusi, dan screenshot bila tugas visual.',
        }] },
        { dept: 'qa', goal: 'Periksa bukti secara read-only', tasks: [{
          id: 'T2', title: 'Verifikasi bukti nyata secara read-only',
          description: 'Periksa bukti Engineering yang tersemat; tolak placeholder/klaim teks.',
          dependsOn: ['T1'], doneCriteria: 'Semua bukti Engineering terverifikasi PASS.',
        }] },
      ],
      order: ['Engineering menghasilkan bukti', 'QA memeriksa bukti'],
      risks: ['Kebutuhan belum lengkap'],
      askConfirmation: true,
      agreement: `Rencana sederhana untuk "${project.title}": Engineering menghasilkan bukti nyata, lalu QA memeriksa. Setuju?`,
    };
  }

  /** Apakah rencana baru identik dengan rencana lama (revisi user diabaikan model)? */
  isPlanUnchanged(parsed, prevPlan) {
    if (!parsed || !prevPlan) return false;
    const sig = (p) => JSON.stringify({
      summary: String(p?.summary || '').trim(),
      agreement: String(p?.agreement || '').trim(),
      divisions: (Array.isArray(p?.divisions) ? p.divisions : []).map((d) => ({
        dept: String(d?.dept || '').toLowerCase(),
        tasks: (Array.isArray(d?.tasks) ? d.tasks : []).map((t) => String(t?.title || '').trim()),
      })),
    });
    return sig(parsed) === sig(prevPlan);
  }

  /** Apakah rencana hasil model sama sekali tidak menyinggung masukan/revisi user? */
  planIgnoresFeedback(parsed, feedbackText) {
    if (!parsed || !feedbackText) return false;
    const STOP = new Set(['yang', 'untuk', 'dengan', 'dari', 'pada', 'agar', 'atau', 'dan', 'ini', 'itu', 'bisa', 'harus', 'tidak', 'jangan', 'tanpa', 'serta', 'dalam', 'adalah', 'akan', 'oleh', 'juga', 'maks', 'lebih', 'sama', 'kunci', 'baru', 'dulu', 'saja', 'bila', 'jika', 'semua', 'setiap', 'perlu', 'wajib', 'bukan', 'tetap']);
    const tokens = (t) => new Set(String(t || '').toLowerCase().match(/[a-z0-9]+/g)?.filter((w) => w.length >= 4 && !STOP.has(w)) || []);
    const fb = tokens(feedbackText);
    if (fb.size < 3) return false; // masukan terlalu pendek untuk dinilai otomatis
    const planText = JSON.stringify(parsed);
    const pt = tokens(planText);
    let overlap = 0;
    for (const w of fb) if (pt.has(w)) overlap += 1;
    // Satu kata kunci pun cukup sebagai bukti revisi terserap; nol berarti diabaikan.
    return overlap === 0;
  }

  async planProject(projectId, feedback = '') {
    const s = this.store.get();
    const project = (s.projects || []).find((p) => p.id === projectId);
    if (!project) throw new Error('Proyek tidak ditemukan.');
    const nova = s.agents.find((a) => a.id === 'nova') || s.agents.find((a) => a.isHead) || s.agents[0];
    const feedbackList = Array.isArray(project.revisions) && project.revisions.length
      ? project.revisions.map((item) => String(item.rawText || '').trim()).filter(Boolean)
      : (Array.isArray(project.feedback) ? project.feedback.map((x) => String(x || '').trim()).filter(Boolean) : []);
    const feedbackUnique = [...new Set([...feedbackList, feedback].map((x) => String(x || '').trim()).filter(Boolean))];
    const feedbackText = feedbackUnique.join('\n- ');
    const feedbackAll = feedbackUnique.join('; ');
    const finalSpecification = this.buildFinalSpecification({ ...project, feedback: feedbackUnique });
    const finalSpecificationText = JSON.stringify({
      version: finalSpecification.version,
      hash: finalSpecification.hash,
      requirements: finalSpecification.requirements,
      conflicts: finalSpecification.conflicts,
    }, null, 2);

    const sys = `${this.skillPromptForAgent(nova)}
Kamu Nova, Direktur Agent Office. Buat rencana proyek RINGKAS, cepat, sekali jalan (tanpa diskusi berputar).
Aturan:
- Tugas kecil/perbaikan: maksimal 2-4 tugas total, deskripsi singkat, dependsOn hanya bila benar-benar berurutan. Jangan memecah berlebihan atau menambah looping.
- Gabungkan pertanyaan penting jadi maksimal 2 kalimat; bila info cukup, tulis asumsi wajar dan lanjut.
- JANGAN membuat/mendelegasikan tugas divisi. Kamu hanya menyusun rencana dan meminta konfirmasi user.
- Pilih hanya divisi yang benar-benar dibutuhkan (engineering/research/design/ops/qa). Tugas QA selalu bergantung pada tugas Engineering/produksi (dependsOn berisi id tugas tersebut).
- Balas HANYA JSON valid dengan bentuk:
{
  "summary":"ringkasan singkat",
  "questions":["pertanyaan gabungan (maksimal 2, boleh kosong)"],
  "assumptions":["asumsi singkat"],
  "divisions":[{"dept":"engineering|research|design|ops|qa","goal":"tujuan divisi","tasks":[{"id":"T1","title":"...","description":"konteks, tujuan, langkah singkat, kriteria bukti nyata","dependsOn":["T1"],"doneCriteria":"..."}]}],
  "order":["urutan singkat"],
  "risks":["risiko singkat (maksimal 3)"],
  "askConfirmation":true,
  "agreement":"ringkasan kesepakatan untuk dikonfirmasi user"
}
- Checklist inti: tujuan/pengguna, deliverable, fitur, acceptance criteria, risiko, batasan/tenggat. Area teknis (data, API, aset, akun/keamanan, platform, testing, hosting/publikasi, dll.) hanya aktif bila relevan; selain itu tandai not_applicable dengan reason, bukan mengarang stack atau mengajukan pertanyaan wajib. Status yang sah: included, excluded, not_applicable, undecided, assumed. Item yang benar-benar belum bisa diputuskan memakai status undecided + assumption + question.
- Gunakan id stabil (T1,T2,...) dan isi dependsOn dengan id tersebut. Semua id yang disebut HARUS ada di daftar tugas rencana ini.`;

    const user = `PROYEK: ${project.title}
BRIEF AWAL IMMUTABLE (lengkap):
${String(project.originalBrief || project.prompt || '')}

LEDGER REVISI IMMUTABLE (urut kronologis; teks asli dan operasi):
${JSON.stringify(project.revisions || [], null, 2)}
${feedbackText ? `\nMASUKAN/KONFIRMASI USER SEBELUMNYA (teks audit; jangan menggantikan brief):\n- ${feedbackText}` : ''}

SPESIFIKASI EFEKTIF OTORITATIF (versi/hash; status nonaktif wajib dipertahankan sebagai audit saja):
${finalSpecificationText}

RENCANA SEBELUMNYA: ${String(project.planText || '(belum ada)')}
HASIL PEKERJAAN YANG SUDAH ADA: ${JSON.stringify((s.tasks || []).filter((task) => task.projectId === projectId && !task.archivedAt).map((task) => ({ id: task.id, title: task.title, status: task.status, result: task.result, specVersion: task.specVersion, requirementIds: task.requirementIds })), null, 2)}

Tulis ulang SELURUH rencana untuk semua requirement berstatus active dari spec di atas. Jangan menurunkan kebutuhan dari ingatan/chat atau hanya mengerjakan revisi terakhir. Setiap tugas wajib mengisi specVersion dan requirementIds yang dicakup. Konflik/undecided tidak boleh dijadikan keputusan final.`;

    let parsed = null;
    let planSource = 'llm';
    let fallbackReason = '';
    try {
      const raw = await this.llm.chat([
        { role: 'system', content: sys },
        { role: 'user', content: user },
      ], {
        model: nova?.model || undefined,
        format: 'json',
        temperature: 0.2,
        timeoutMs: 45000,
        totalTimeoutMs: 50000,
        maxCandidates: 1,
        maxRetries: 0,
        options: { num_predict: 900 },
      });
      parsed = this.llm.parseJson(raw);
    } catch (err) {
      fallbackReason = `LLM gagal: ${err.message}`;
      console.error('[project] LLM plan fallback:', err.message);
    }

    // Revisi user TIDAK boleh hilang: bila model gagal/timeout ATAU mengembalikan
    // rencana yang sama seperti sebelumnya padahal ada masukan user, susun rencana
    // deterministik yang memuat butir revisi (bukan fallback generik yang sama).
    const hasFeedback = feedbackUnique.length > 0;
    const prevPlan = project.plan || null;
    if (hasFeedback && (!parsed || this.isPlanUnchanged(parsed, prevPlan) || this.planIgnoresFeedback(parsed, feedbackAll))) {
      fallbackReason = fallbackReason || 'Model mengembalikan rencana yang sama/mengabaikan masukan user';
      parsed = this.buildFeedbackDrivenPlan(project, feedbackAll);
      planSource = 'feedback-fallback';
    } else if (!parsed) {
      // Fallback deterministik langsung (tanpa retry error berantai).
      parsed = this.defaultFallbackPlan(project);
      planSource = 'default-fallback';
    }

    const plan = this.normalizeProjectPlan(parsed, project);
    plan.finalSpecification = finalSpecification;
    plan.specVersion = finalSpecification.version;
    plan.specHash = finalSpecification.hash;
    plan.requirementIds = finalSpecification.active.map((requirement) => requirement.id);
    for (const division of plan.divisions) for (const task of division.tasks) {
      task.specVersion = finalSpecification.version;
    }
    plan.version = Math.max(0, Number(project.plan?.version) || 0) + 1;
    plan.generatedAt = Date.now();
    plan.revisionCount = finalSpecification.revisionCount;
    plan.source = planSource;
    plan.feedbackApplied = hasFeedback ? feedbackUnique.slice(-5) : [];
    plan.revisedAt = hasFeedback ? Date.now() : null;
    if (fallbackReason && planSource !== 'llm') plan.fallbackReason = fallbackReason;
    // Spesifikasi bersama (acuan tunggal semua divisi) + gerbang QA rencana (Aegis).
    const sharedSpec = this.buildSharedSpec(project, plan, parsed);
    plan.sharedSpec = sharedSpec;
    plan.sharedSpecText = this.renderSharedSpecText(sharedSpec);
    const planQa = this.qaReviewPlan(project, plan);
    plan.qaReview = planQa;
    // Tim kecil lintas divisi: hanya divisi/agen yang punya bagian pekerjaan.
    // Bagian tanpa pemilik → tim DITAHAN + usul anggota dari kepala divisi terkait.
    const team = this.buildProjectTeam(project, plan, sharedSpec, project.team);
    plan.team = team;
    plan.planDiff = { oldText: String(project.planText || ''), newText: '', changed: true, revisionCoverage: planQa.revisionAudit || { included: 0, missing: [] } };
    const planText = this.renderProjectPlanText(project, plan);
    const planDiff = {
      oldText: String(project.planText || ''),
      newText: planText,
      changed: String(project.planText || '') !== planText,
      revisionCoverage: planQa.revisionAudit || { included: 0, missing: [] },
    };
    plan.planDiff = planDiff;
    const planHistory = Array.isArray(project.planHistory) ? [...project.planHistory] : [];
    if (String(project.planText || '').trim() && !planHistory.some((x) => String(x.planText || '') === String(project.planText))) {
      planHistory.push({
        version: Number(project.plan?.version) || Math.max(1, planHistory.length + 1),
        generatedAt: Number(project.plan?.generatedAt || project.plan?.revisedAt || project.updatedAt || project.createdAt) || Date.now(),
        revisionCount: Number.isFinite(Number(project.plan?.revisionCount)) ? Number(project.plan.revisionCount) : (Array.isArray(project.feedback) ? project.feedback.length : 0),
        planText: String(project.planText),
      });
    }
    this.store.update((st) => {
      const p = (st.projects || []).find((x) => x.id === projectId);
      if (!p) return;
      p.plan = plan;
      p.planText = planText;
      p.planHistory = planHistory.slice(-30);
      p.plans = [...(Array.isArray(p.plans) ? p.plans : []), { version: plan.version, specVersion: plan.specVersion, specHash: plan.specHash, generatedAt: plan.generatedAt, planText, qa: planQa }];
      p.currentSpec = finalSpecification;
      p.planDiff = planDiff;
      p.sharedSpec = sharedSpec;
      p.sharedSpecText = plan.sharedSpecText;
      p.planQa = planQa;
      p.team = team;
      if (Array.isArray(plan.warnings) && plan.warnings.length) {
        p.warnings = [...new Set([...(p.warnings || []), ...plan.warnings])].slice(-30);
      }
      p.status = 'waiting_confirm';
      p.updatedAt = Date.now();
    });
    if (team.held) {
      // Bagian tanpa pemilik: tim belum boleh jalan; kepala divisi terkait mengusulkan anggota.
      const usul = team.proposals.map((x) => `- ${x.message}`).join('\n');
      this.addMessage('nova', 'agent', `Rencana proyek "${project.title}" sudah tersusun, TETAPI TIM DITAHAN: ${team.ownerless.length} bagian pekerjaan BELUM ADA PEMILIKNYA. Tim belum boleh jalan sebelum setiap bagian punya satu pemilik.\n\nUsul anggota dari kepala divisi terkait (pemicu: bagian tanpa pemilik):\n${usul}\n\nTambahkan anggota lewat addTeamMember (pemicu "ownerless") atau kirim feedback agar rencana diperbaiki.\n\n${planText}`, 'project_plan', null, null, { projectId: project.id });
      this.store.activity(`Tim proyek DITAHAN: ${team.ownerless.length} bagian tanpa pemilik — usul anggota dikirim ke kepala divisi: "${project.title}"`, 'warn', 'nova');
    } else if (planQa.approved) {
      this.addMessage('nova', 'agent', `Rencana proyek "${project.title}" siap.\n\n${planText}\n\nBalas/konfirmasi rencana ini agar saya bisa membagi tugas ke divisi. Saya tidak akan menyebar tugas sebelum ada konfirmasi.`, 'project_plan', null, null, { projectId: project.id });
      this.store.activity(`Rencana proyek menunggu konfirmasi: "${project.title}"`, 'task', 'nova');
    } else {
      // Rencana kabur: QA (Aegis) menolak dengan kekurangan persis per item checklist.
      // Rencana dikembalikan ke Nova di proyek yang SAMA (tidak membuat proyek duplikat,
      // tidak membuat tugas divisi). Tidak ada retry otomatis/loop.
      const kurang = planQa.shortfalls.map((s) => `${s.label}: ${s.reason}`);
      this.addMessage('nova', 'agent', `Rencana proyek "${project.title}" BELUM LOLOS QA (Aegis) — dikembalikan ke Nova untuk revisi di proyek yang sama.\n\nKekurangan persis (${planQa.shortfalls.length}):\n- ${kurang.join('\n- ')}\n\nTugas divisi BELUM dibuat. Kirim masukan/revisi, atau setujui asumsi (acceptAssumptions) agar tugas divisi boleh dibuat.\n\n${planText}`, 'project_plan', null, null, { projectId: project.id });
      this.store.activity(`Rencana proyek ditolak QA (${planQa.shortfalls.length} kekurangan), dikembalikan ke Nova: "${project.title}"`, 'warn', 'nova');
    }
    this.broadcast('projects', this.store.get().projects.find((x) => x.id === projectId));
    return plan;
  }

  /* ================= Checklist perencanaan Nova (umum, semua jenis proyek) ================= */
  detectProjectType(text) {
    const t = String(text || '').toLowerCase();
    const platform = ProjectArchitecture.classifyPlatform([{ description: t, sourceIds: [] }]).value;
    if (platform === 'game') return 'game';
    if (platform === 'web') return 'web';
    if (/(aplikasi|\bapp\b|software|sistem|dashboard|bot|api)/.test(t)) return 'app';
    if (/(riset|penelitian|survei|analisis pasar|studi|dokumentasi)/.test(t)) return 'research';
    if (/(dokumen|laporan|proposal|presentasi|makalah|skripsi|artikel|buku)/.test(t)) return 'document';
    return 'general';
  }

  /**
   * Checklist wajib Nova sebelum rencana bisa dikonfirmasi.
    * Status tiap item: included | excluded | not_applicable | undecided | assumed.
   * Item undecided menghalangi confirmProject kecuali acceptAssumptions=true.
   */
  buildProjectChecklist(project, parsed = {}) {
    const current = this.buildFinalSpecification(project);
    const activeText = current.active.map((item) => item.text).join('\n');
    const type = this.detectProjectType(`${project.title} ${activeText}`);
    const hay = `${project.title} ${activeText} ${parsed.summary || ''}`.toLowerCase();
    const excluded = (cues) => cues.some((cue) => ProjectArchitecture.hasPhrase(hay, cue) && ProjectArchitecture.isNegated(hay, cue));
    const applicable = (cues) => ProjectArchitecture.positive(hay, cues);
    const core = [
      ['tujuan', 'Tujuan & pengguna', /(tujuan|untuk|pengguna|client|klien|pelanggan|user)/, 'Tujuan mengikuti permintaan awal; pengguna utama adalah peminta/client.'],
      ['hasil', 'Hasil akhir / deliverable', /(hasil|jadi|file|aplikasi|web|game|laporan|dokumen)/, 'Hasil akhir berupa deliverable yang bisa dibuka/dijalankan dan diverifikasi.'],
      ['fitur', 'Fitur utama', /(fitur|bisa|menu|halaman|level|fungsi)/, 'Fitur utama hanya yang disebut; fitur tambahan di luar daftar tidak termasuk.'],
      ['data', 'Data, database & penyimpanan', /(database|basis data|penyimpanan|simpan data|mysql|postgres|sqlite|mongodb|firebase|supabase)/, 'Kebutuhan persistensi dan pilihan storage harus mengikuti brief; jangan memilih teknologi tanpa keputusan eksplisit.'],
      ['backend', 'Backend / API', /(backend|api|server|endpoint)/, 'Buat backend/API hanya bila dibutuhkan requirement aktif; stack belum dipilih kecuali dinyatakan.'],
      ['aset', 'Aset & media', /(aset|gambar|foto|logo|ilustrasi|audio|musik|video|sprite|desain|design|clover|warna|visual)/, 'Sumber, lisensi, dan kebutuhan aset mengikuti brief; placeholder harus diberi label bila memang diperlukan.'],
      ['platform', 'Platform', /(platform|android|ios|windows|linux|mac|browser|mobile|desktop|godot|unity)/, 'Target platform mengikuti requirement eksplisit; jangan mengasumsikan engine atau sistem operasi.'],
      ['keamanan', 'Akun, login & keamanan', /(login|akun|password|auth|keamanan|admin|role|hak akses)/, 'Terapkan kontrol akun/keamanan sesuai requirement dan risiko yang dinyatakan; jangan menambahkan login tanpa kebutuhan.'],
      ['pengujian', 'Pengujian / QA', /(uji|test|qa|validasi|verifikasi)/, 'QA memeriksa hasil terhadap checklist ini dan kriteria selesai tiap tugas.'],
      ['publikasi', 'Publikasi / hosting / distribusi', /(hosting|deploy|publikasi|rilis|publish|domain|distribusi|upload)/, 'Hasil diserahkan sebagai file/folder siap jalan; hosting/publikasi dilakukan setelah persetujuan terpisah.'],
      ['batasan', 'Batasan & tenggat', /(tenggat|deadline|budget|anggaran|batas|minggu|hari|bulan)/, 'Tenggat fleksibel mengikuti antrean; batasan biaya: hanya layanan gratis yang sudah ada.'],
    ];
    const branch = {
      web: [
        ['form', 'Formulir & alur pesan/kontak', /(form|formulir|pesan|order|checkout|kontak|whatsapp)/, 'Formulir menyimpan pesanan lokal dan/atau meneruskan ke WhatsApp client.'],
        ['pembayaran', 'Pembayaran', /(bayar|pembayaran|payment|transfer|qris|midtrans|xendit)/, 'Metode dan integrasi pembayaran hanya ditentukan bila requirement menyebut pembayaran.'],
        ['admin', 'Panel admin & pengelolaan konten/menu', /(admin|kelola|dashboard admin|cms)/, 'Panel admin hanya dibuat bila dibutuhkan requirement aktif.'],
        ['hosting', 'Hosting & domain', /(hosting|domain|deploy|vercel|netlify)/, 'Hosting/domain hanya termasuk bila diminta; platform publikasi belum diasumsikan.'],
      ],
      game: [
        ['engine', 'Engine game', /(godot|unity|unreal|engine|construct|gamemaker)/, 'Engine hanya dipilih bila dinyatakan/ditetapkan dalam requirement aktif.'],
        ['aset-game', 'Aset game (sprite, tile, audio)', /(sprite|tile|aset|audio|musik|animasi)/, 'Jenis dan lisensi aset mengikuti requirement aktif.'],
        ['save', 'Save data & progres', /(save|simpan|progres|checkpoint|skor)/, 'Persistensi progres hanya diterapkan bila dibutuhkan; media penyimpanan belum diasumsikan.'],
        ['platform-rilis', 'Platform rilis', /(windows|android|ios|web|steam|itch|rilis)/, 'Platform rilis mengikuti requirement aktif; belum diasumsikan.'],
      ],
      app: [
        ['distribusi', 'Distribusi / instalasi', /(install|distribusi|play store|app store|rilis)/, 'Diserahkan sebagai build/file siap install; publikasi store tidak termasuk.'],
        ['offline', 'Mode offline & sinkronisasi', /(offline|sinkron|sync)/, 'Berjalan lokal/offline dulu; sinkronisasi cloud tidak termasuk.'],
      ],
      document: [
        ['format', 'Format & template dokumen', /(format|template|docx|pdf|pptx|word)/, 'Format mengikuti template yang diberikan; bila tidak ada, PDF rapi.'],
        ['sumber', 'Sumber data & referensi', /(sumber|referensi|data|jurnal)/, 'Sumber dari materi yang diberikan; tidak mengarang data.'],
      ],
      research: [
        ['sumber', 'Sumber & metode riset', /(sumber|metode|survei|wawancara|data)/, 'Metode desk research dari sumber terbuka yang bisa diverifikasi.'],
        ['output-riset', 'Bentuk laporan riset', /(laporan|presentasi|ringkasan|tabel)/, 'Laporan tertulis dengan ringkasan, temuan, dan rekomendasi.'],
      ],
      general: [],
    };
    const defs = [...core, ...(branch[type] || [])];
    // Status dari LLM (bila memberi checklist) dihormati bila valid.
    const llmItems = new Map((Array.isArray(parsed.checklist) ? parsed.checklist : [])
      .filter((x) => x && x.key).map((x) => [String(x.key), x]));
    const items = defs.map(([key, label, re, assumption]) => {
      const llm = llmItems.get(key);
      // Model may suggest an assumption, but only a user-recorded decision can activate it.
      const userDecision = llm?.userDecision && llm.userDecision.actor && llm.userDecision.at;
      const assumedByModel = llm?.status === 'assumed' && !userDecision;
      const cueMap = {
        data: ['database', 'basis data', 'penyimpanan', 'simpan data', 'cloud storage'],
        backend: ['backend', 'api', 'server', 'endpoint'],
        keamanan: ['login', 'akun', 'password', 'auth', 'keamanan', 'admin', 'role', 'hak akses'],
        platform: ['web', 'website', 'game', 'permainan', 'android', 'ios', 'mobile', 'desktop', 'browser', 'windows', 'linux', 'macos'],
        aset: ['aset', 'gambar', 'foto', 'logo', 'ilustrasi', 'audio', 'musik', 'video', 'sprite', 'desain', 'visual'],
      };
      const cues = cueMap[key] || [key, label.split(' ')[0].toLowerCase()];
      const isExcluded = excluded(cues);
      const isApplicable = applicable(cues) || (key === 'backend' && current.architecture.backend.value === true)
        || (key === 'data' && current.architecture.storage.status === 'applicable')
        || (key === 'platform' && current.architecture.platform.status === 'defined')
        || (key === 'teknologi' && current.architecture.technologies.status === 'decided');
      const architectureNeedsSecurityReview = key === 'keamanan'
        && (current.architecture.backend.value === true || current.architecture.platform.value === 'web');
      let status = assumedByModel ? 'undecided' : isExcluded ? 'not_applicable'
        : isApplicable ? 'included' : architectureNeedsSecurityReview ? 'undecided' : 'not_applicable';
      if (!assumedByModel && !isExcluded && ['included', 'excluded', 'not_applicable', 'undecided'].includes(llm?.status)) status = llm.status;
      if (userDecision && ['included', 'excluded', 'not_applicable'].includes(llm.status)) status = llm.status;
      const notApplicableReason = status === 'not_applicable'
        ? String(isExcluded ? `Dikecualikan eksplisit dalam requirement aktif (${key}).` : llm?.reason || `Tidak dinyatakan/diaktifkan dalam requirement aktif proyek ${type}; jangan menambahkan scope ini tanpa revisi.`).slice(0, 300)
        : '';
      const applicabilityStatus = status === 'included' ? 'applicable'
        : ['excluded', 'not_applicable'].includes(status) ? 'not_applicable'
          : status === 'assumed' ? 'assumed' : 'undecided';
      return {
        key, label, status,
        applicability: {
          status: applicabilityStatus,
          ...(applicabilityStatus === 'not_applicable' ? { reason: notApplicableReason || String(llm?.reason || 'Tidak berlaku menurut requirement aktif.').slice(0, 300) } : {}),
          ...(applicabilityStatus === 'assumed' ? { pendingUserApproval: true, assumption: String(llm?.assumption || assumption).slice(0, 300) } : {}),
        },
        note: String(llm?.note || '').slice(0, 300),
        ...(notApplicableReason ? { reason: notApplicableReason } : {}),
        assumption: ['undecided', 'assumed'].includes(status) ? String(assumedByModel ? llm?.assumption || assumption : assumption).slice(0, 300) : '',
        question: status === 'undecided'
          ? String(llm?.question || `Bagaimana keputusan untuk ${label.toLowerCase()}? Bila setuju asumsi: ${assumption}`).slice(0, 400)
          : '',
      };
    });
    return { type, items };
  }

  checklistUndecided(plan) {
    return ((plan?.checklist?.items) || []).filter((i) => i.status === 'undecided');
  }

  /* ====== Spesifikasi bersama Nova (acuan tunggal Design/Engineering/Research/Ops/QA) ====== */
  static get SHARED_SPEC_SECTIONS() {
    return [
      ['tujuan', 'Tujuan'],
      ['pengguna', 'Pengguna'],
      ['deliverable', 'Deliverable / hasil akhir'],
      ['fitur', 'Fitur utama'],
      ['data', 'Data, database & penyimpanan'],
      ['backend', 'Backend / API'],
      ['aset', 'Aset & media'],
      ['platform', 'Platform'],
      ['keamanan', 'Akun, login & keamanan'],
      ['pengujian', 'Pengujian / QA'],
      ['publikasi', 'Publikasi / hosting / distribusi'],
      ['biaya', 'Batasan biaya (hanya layanan gratis yang sudah terbukti)'],
      ['tenggat', 'Tenggat'],
      ['risiko', 'Risiko'],
      ['done', 'Kriteria DONE per tahap'],
    ];
  }

  todayStamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  /** Arsitektur proyek menentukan kriteria DONE yang berlaku (bersyarat, bukan seragam). */
  detectArchitecture(project, plan = {}) {
    const current = this.buildFinalSpecification(project);
    const active = current.active.map((item) => item.text).join('\n');
    const low = active.toLowerCase();
    const backend = current.architecture.backend.value === true;
    const storesDataRaw = current.architecture.storage.status === 'applicable';
    const frontend = current.architecture.platform.value === 'web';
    const visual = ProjectArchitecture.positive(low, ['gambar', 'ilustrasi', 'logo', 'poster', 'sprite', 'desain visual', 'mockup', 'aset', 'visual']);
    const platform = current.architecture.platform.value || 'undecided';
    const database = current.architecture.technologies.decisions.map((item) => item.value).join(', ') || null;
    const sensitiveData = ProjectArchitecture.positive(low, ['password', 'credential', 'data pribadi', 'data sensitif', 'payment card', 'kartu pembayaran', 'token', 'medical record', 'contact details', 'pesan kontak', 'customer records', 'informasi pelanggan']);
    return { backend, storesData: storesDataRaw, storageDecision: current.architecture.storage.value, database, technologies: current.architecture.technologies, frontend, visual, platform, sensitiveData, type: plan?.checklist?.type || this.detectProjectType(active) };
  }

  /** Batasan biaya: hanya layanan gratis yang sudah terbukti (sumber + tanggal + batas + fallback). */
  buildCostPolicy() {
    const checkedAt = this.todayStamp();
    return {
      policy: 'Hanya layanan gratis yang sudah terbukti yang boleh digunakan. Klaim gratis wajib didukung sumber nyata, tanggal pemeriksaan, batas penggunaan, dan fallback. Konfigurasi lokal bukan bukti harga/billing. Layanan berbayar dilarang tanpa keputusan pengguna; klaim yang belum diverifikasi ditampilkan sebagai peringatan dan tidak otomatis memblokir DONE kecuali brief mensyaratkan bukti sumber.',
      evidenceRequiredByUser: false,
      warning: 'Ada layanan/provider yang status biaya atau billing-nya belum diverifikasi; jangan mengaktifkan penggunaan berbayar.',
      checkedAt,
      entries: [
        {
          service: 'LLM (provider yang terkonfigurasi di Agent Office)',
          free: null, verified: false,
          source: 'belum ada sumber harga/kuota provider terkonfigurasi yang diverifikasi; konfigurasi lokal hanya menunjukkan pilihan provider',
          checkedAt,
          limits: 'belum diverifikasi; status akun, billing method, kuota, dan tarif bergantung provider/model',
          fallback: 'jangan pindah ke model berbayar; gunakan provider lokal yang tersedia atau tandai WAITING_QUOTA dan minta keputusan pengguna',
        },
        {
          service: 'Cloudflare Workers AI (khusus alokasi free yang dijelaskan sumber)',
          free: true, verified: true,
          source: 'https://developers.cloudflare.com/workers-ai/platform/pricing/ (dokumentasi harga resmi Cloudflare)',
          checkedAt,
          sourceModifiedAt: '2026-12-23',
          limits: '10.000 Neurons per hari tanpa biaya; reset 00:00 UTC. Di atas alokasi: Workers Paid $0.011/1.000 Neurons; beberapa model mewajibkan metode billing berbayar.',
          fallback: 'hentikan permintaan saat alokasi terlampaui; jangan upgrade atau memakai model bermetode billing berbayar tanpa keputusan pengguna',
        },
        {
          service: 'Provider gambar lain yang disebut konfigurasi lama (termasuk Pollinations)',
          free: null, verified: false,
          source: 'belum ada sumber harga/ketentuan terkini yang diverifikasi untuk provider dan mode penggunaan spesifik',
          checkedAt,
          limits: 'belum diverifikasi; jangan klaim gratis hanya karena tidak diminta API key',
          fallback: 'hindari provider tersebut sampai syarat biaya/billing terverifikasi dan pengguna menyetujui bila ada biaya',
        },
        {
          service: 'Hosting / publikasi',
          free: null, verified: false,
          source: 'provider belum dipilih dan belum diperiksa',
          checkedAt,
          limits: 'belum diverifikasi — tidak boleh diasumsikan gratis',
          fallback: 'serahkan file/folder siap jalan tanpa hosting',
        },
      ],
    };
  }

  /** Kriteria DONE per tahap — database aktual + POST/SELECT hanya untuk backend penyimpan data. */
  buildDoneCriteria(arch = {}) {
    const backendStorage = !!arch.backend && !!arch.storesData;
    return [
      {
        stage: 'setup', applies: true,
        criteria: 'File berubah (path + ukuran + ringkasan diff) atau output ls/dir/tree bersih, plus output run_command sukses. Tidak menuntut POST/SELECT.',
      },
      {
        stage: 'backend', applies: !!arch.backend,
        criteria: backendStorage
          ? `File berubah, POST status 200/201/202, body respons, database ${arch.database || 'aktual'} valid, SELECT read-back memuat data yang sama dengan yang di-POST.`
          : 'File berubah, endpoint merespons 200/201/202 + body respons. Tidak menuntut database/SELECT karena tahap ini tidak menyimpan data.',
      },
      {
        stage: 'frontend', applies: !!arch.frontend,
        criteria: 'File berubah, form terhubung endpoint, gambar bukan placeholder lokal.',
      },
      {
        stage: 'visual', applies: !!arch.visual,
        criteria: 'File nyata (path + ukuran + dimensi). Screenshot lokal tidak wajib; menunggu bukti render luar.',
      },
      {
        stage: 'qa', applies: true,
        criteria: 'Read-only: periksa isi diff, output tes, POST/SELECT sesuai tahap (bukan hanya ukuran file).',
      },
    ];
  }

  /** Susun spesifikasi bersama: dari Nova (parsed.sharedSpec) bila ada, sisanya diturunkan deterministik. */
  buildSharedSpec(project, plan, parsed = {}) {
    const given = (parsed && typeof parsed.sharedSpec === 'object' && parsed.sharedSpec)
      || (parsed && typeof parsed.spec === 'object' && parsed.spec) || null;
    const givenSections = given && given.sections && typeof given.sections === 'object' ? given.sections : (given || {});
    const prompt = String(project?.prompt || '');
    // Masukan/revisi user adalah acuan yang mengikat: harus masuk ke spesifikasi
    // bersama, bukan hanya prompt awal proyek.
    const feedbackRaw = Array.isArray(project?.feedback) ? project.feedback.map((x) => String(x || '').trim()).filter(Boolean) : [];
    const finalSpec = this.buildFinalSpecification(project);
    const feedbackReq = finalSpec.active.map((x) => x.text);
    const feedbackText = feedbackRaw.join(' ');
    const low = `${project?.title || ''} ${prompt} ${feedbackText}`.toLowerCase();
    const tasks = [];
    for (const d of (plan.divisions || [])) for (const t of (d.tasks || [])) tasks.push({ dept: d.dept, ...t });
    const items = new Map(((plan.checklist && plan.checklist.items) || []).map((i) => [i.key, i]));
    const arch = this.detectArchitecture(project, plan);
    const takeGiven = (key) => {
      const g = givenSections[key];
      const text = typeof g === 'string' ? g : (g && typeof g === 'object' ? String(g.content || g.text || '') : '');
      return String(text || '').trim();
    };
    const st = (key) => (items.get(key) || {}).status || 'undecided';
    const asm = (key, dflt) => String((items.get(key) || {}).assumption || dflt || '').slice(0, 240);
    const hasQaDivision = (plan.divisions || []).some((d) => String(d.dept || '').toLowerCase() === 'qa');
    const sections = [];
    const push = (key, label, content, status = 'defined', assumption = '') => {
      sections.push({ key, label, content: String(content || '').trim(), status, ...(status === 'undecided' && assumption ? { assumption } : {}) });
    };

    const tujuanGiven = takeGiven('tujuan');
    const tujuanText = tujuanGiven || (String(plan.summary || '').trim().length >= 20 ? String(plan.summary).trim() : '');
    push('tujuan', 'Tujuan', tujuanText, tujuanText ? 'defined' : 'undecided', 'Tujuan belum dirinci; asumsi: kerjakan inti permintaan user.');

    const penggunaGiven = takeGiven('pengguna');
    const penggunaMatch = prompt.match(/(?:untuk|bagi|pengguna|user|client|klien|pelanggan|admin|pemain|player|siswa|guru)[^.\n]{0,110}/i);
    // Peran yang disebut revisi user (pembeli/pelanggan didahulukan, lalu admin/pemilik).
    const penggunaFeedback = feedbackReq.find((r) => /(pembeli|pelanggan|pengunjung|pengguna|user|siswa|pemain)/i.test(r))
      || feedbackReq.find((r) => /(admin|pemilik|kasir|operator)/i.test(r));
    const penggunaText = penggunaGiven || (penggunaFeedback ? penggunaFeedback.slice(0, 300) : (penggunaMatch ? penggunaMatch[0].trim() : ''));
    push('pengguna', 'Pengguna', penggunaText, penggunaText ? 'defined' : 'undecided', 'Pengguna belum disebut eksplisit; asumsi: peminta proyek.');

    const deliverableGiven = takeGiven('deliverable');
    const deliverableText = deliverableGiven || tasks.map((t) => `- ${t.title}${t.doneCriteria ? ` (kriteria: ${t.doneCriteria})` : ''}`).join('\n');
    push('deliverable', 'Deliverable / hasil akhir', deliverableText, deliverableText ? 'defined' : 'undecided', 'Deliverable belum dirinci.');

    const fiturGiven = takeGiven('fitur');
    const fiturFromFeedback = feedbackReq.length
      ? `Butir masukan/revisi user yang WAJIB dipenuhi:\n${feedbackReq.map((r) => `- ${r}`).join('\n')}`
      : '';
    const fiturText = fiturGiven || [tasks.map((t) => `- ${t.title}`).join('\n'), fiturFromFeedback].filter(Boolean).join('\n');
    push('fitur', 'Fitur utama', fiturText, fiturText ? 'defined' : 'undecided', 'Fitur utama belum dirinci.');

    const dataGiven = takeGiven('data');
    let dataText = dataGiven; let dataStatus = dataText ? 'defined' : 'undecided'; let dataAsm = '';
    if (!dataText) {
      if (st('data') === 'included') { dataText = `Penyimpanan data: ${arch.storesData ? `database ${arch.database || 'aktual'} + read-back SELECT` : 'tidak menyimpan data (statis)'}.`; dataStatus = 'defined'; }
      else if (['excluded', 'not_applicable'].includes(st('data'))) { dataText = 'Tidak ada penyimpanan data menurut applicability checklist aktif; pilihan storage tidak diasumsikan.'; dataStatus = 'defined'; }
      else dataAsm = asm('data', 'Pilihan penyimpanan belum diputuskan; jangan memilih teknologi atau lokasi penyimpanan secara default.');
    }
    push('data', 'Data, database & penyimpanan', dataText, dataStatus, dataAsm);

    const backendGiven = takeGiven('backend');
    let backendText = backendGiven; let backendStatus = backendText ? 'defined' : 'undecided'; let backendAsm = '';
    if (!backendText) {
      if (st('backend') === 'included' || arch.backend) {
        backendText = arch.backend
          ? `Backend/API diperlukan sesuai requirement aktif${arch.storesData ? `; penyimpanan yang dinyatakan: ${arch.storageDecision}` : ' tanpa penyimpanan data'}. Stack backend belum dipilih kecuali tercantum pada keputusan teknologi di bawah.`
          : 'Tanpa backend/API (hasil statis/lokal).';
        backendStatus = 'defined';
      } else if (['excluded', 'not_applicable'].includes(st('backend'))) { backendText = 'Backend/API tidak berlaku menurut requirement aktif; hasil tidak diberi stack backend default.'; backendStatus = 'defined'; }
      else backendAsm = asm('backend', 'Kebutuhan backend dan stack belum diputuskan; tidak ada runtime atau framework bawaan.');
    }
    push('backend', 'Backend / API', backendText, backendStatus, backendAsm);

    const asetGiven = takeGiven('aset');
    let asetText = asetGiven; let asetStatus = asetText ? 'defined' : 'undecided'; let asetAsm = '';
    if (!asetText) {
      if (st('aset') === 'included' || arch.visual) {
        asetText = 'Aset/media mengikuti format, sumber, dan lisensi yang dinyatakan requirement aktif; provider belum dipilih.';
        asetStatus = 'defined';
      } else if (['excluded', 'not_applicable'].includes(st('aset'))) { asetText = 'Tidak ada aset/media khusus yang berlaku pada requirement aktif.'; asetStatus = 'defined'; }
      else asetAsm = asm('aset', 'Kebutuhan dan sumber aset belum diputuskan; tidak ada provider bawaan.');
    }
    push('aset', 'Aset & media', asetText, asetStatus, asetAsm);

    const platformGiven = takeGiven('platform');
    let platformText = platformGiven; let platformStatus = platformText ? 'defined' : 'undecided'; let platformAsm = '';
    if (!platformText) {
      if (arch.platform !== 'undecided') {
        platformText = arch.platform === 'game' ? 'Game; engine dan target rilis belum dipilih.'
          : arch.platform === 'mobile' ? 'Mobile; OS dan framework belum dipilih.'
            : arch.platform === 'desktop' ? 'Desktop; OS dan framework belum dipilih.'
              : arch.platform === 'web' ? 'Web/browser; frontend dan backend stack belum dipilih.' : '';
        // Revisi user yang menyebut perangkat/OS eksplisit mengalahkan tebakan arsitektur.
        const platformFeedback = feedbackReq.find((r) => /(responsif|android|ios|mobile|laptop|tab|desktop|browser|web)/i.test(r));
        if (platformFeedback) platformText = `${platformText} — ${platformFeedback}`.slice(0, 300);
        platformStatus = 'defined';
      } else if (['excluded', 'not_applicable'].includes(st('platform')) || arch.backend && arch.platform === 'undecided') {
        platformText = 'Target client/platform rilis tidak dinyatakan sebagai scope aktif; backend/API tidak diberi OS atau engine default.';
        platformStatus = 'defined';
      } else platformAsm = asm('platform', 'Platform belum diputuskan dari requirement aktif; tidak ada default platform/OS/engine.');
    }
    push('platform', 'Platform', platformText, platformText ? platformStatus : 'undecided', platformText ? platformAsm : platformAsm || 'Platform belum diputuskan; tidak ada default platform/OS/engine.');

    const keamananGiven = takeGiven('keamanan');
    let keamananText = keamananGiven; let keamananStatus = keamananText ? 'defined' : 'undecided'; let keamananAsm = '';
    if (!keamananText) {
      if (st('keamanan') === 'included') { keamananText = `Review keamanan mengikuti data/arsitektur aktif (${arch.sensitiveData ? 'data sensitif dinyatakan' : 'baseline perlindungan data'}); keputusan login/auth tetap hanya mengikuti requirement eksplisit. Jangan tampilkan token/API key di log/UI/laporan.`; keamananStatus = 'defined'; }
      else if (['excluded', 'not_applicable'].includes(st('keamanan')) && !arch.sensitiveData) { keamananText = 'Tidak ada requirement akun/login atau data sensitif aktif; kontrol auth tidak diasumsikan.'; keamananStatus = 'defined'; }
      else if (arch.sensitiveData) { keamananText = 'Data sensitif dinyatakan dalam requirement aktif; perlindungan data harus ditentukan sesuai arsitektur. Login/auth tetap belum diputuskan.'; keamananStatus = 'defined'; }
      else keamananAsm = asm('keamanan', 'Login dan kontrol akses belum diputuskan; jangan mengasumsikan ada atau tidak ada autentikasi.');
    }
    push('keamanan', 'Akun, login & keamanan', keamananText, keamananStatus, keamananAsm);

    const pengujianGiven = takeGiven('pengujian');
    let pengujianText = pengujianGiven; let pengujianStatus = pengujianText ? 'defined' : 'undecided'; let pengujianAsm = '';
    if (!pengujianText) {
      if (hasQaDivision || st('pengujian') === 'included') {
        pengujianText = 'QA read-only memeriksa bukti tiap tahap terhadap spesifikasi bersama ini (isi diff, output tes, POST/SELECT sesuai tahap).';
        pengujianStatus = 'defined';
      } else pengujianAsm = asm('pengujian', 'QA memeriksa hasil terhadap checklist ini dan kriteria selesai tiap tugas.');
    }
    push('pengujian', 'Pengujian / QA', pengujianText, pengujianStatus, pengujianAsm);

    const publikasiGiven = takeGiven('publikasi');
    let publikasiText = publikasiGiven; let publikasiStatus = publikasiText ? 'defined' : 'undecided'; let publikasiAsm = '';
    if (!publikasiText) {
      if (st('publikasi') === 'included' || st('hosting') === 'included') { publikasiText = 'Belum di-hosting; file/folder siap deploy; hosting/domain diputuskan user (hanya layanan gratis yang terbukti).'; publikasiStatus = 'defined'; }
      else if (['excluded', 'not_applicable'].includes(st('publikasi')) || ['excluded', 'not_applicable'].includes(st('hosting'))) { publikasiText = 'Publikasi/hosting tidak berlaku menurut requirement aktif; hasil tetap diserahkan dalam bentuk yang diminta.'; publikasiStatus = 'defined'; }
      else publikasiAsm = asm('publikasi', 'Hasil diserahkan sebagai file/folder siap jalan; hosting/publikasi setelah persetujuan terpisah.');
    }
    push('publikasi', 'Publikasi / hosting / distribusi', publikasiText, publikasiStatus, publikasiAsm);

    const biaya = this.buildCostPolicy(arch);
    biaya.evidenceRequiredByUser = feedbackReq.some((item) => /(?:wajib|harus|must|required|only\s+if|hanya\s+jika|unless|kecuali).{0,100}(?:bukti|proof|sumber|source|terbukti|verified|verif)|(?:bukti|proof|sumber|source|terbukti|verified|verif).{0,100}(?:wajib|harus|must|required|only\s+if|hanya\s+jika|unless|kecuali)/i.test(item));
    biaya.gate = biaya.evidenceRequiredByUser ? 'source_required_by_user' : 'warning_only';
    push('biaya', 'Batasan biaya (hanya layanan gratis yang sudah terbukti)',
      `${biaya.policy} Gate: ${biaya.gate}. Peringatan: ${biaya.warning} Layanan: ${biaya.entries.map((e) => `${e.service} [${e.verified ? 'terbukti' : 'BELUM TERBUKTI'}; batas: ${e.limits}; fallback: ${e.fallback}]`).join(' | ')}`,
      'defined');

    const tenggatGiven = takeGiven('tenggat');
    let tenggatText = tenggatGiven; let tenggatStatus = tenggatText ? 'defined' : 'undecided'; let tenggatAsm = '';
    if (!tenggatText) {
      if (['included', 'excluded', 'not_applicable'].includes(st('batasan'))) { tenggatText = st('batasan') === 'included' ? 'Tenggat mengikuti antrean tugas; biaya dinilai terpisah dari applicability ini.' : 'Tidak ada tenggat eksplisit; tidak ditetapkan tanggal default.'; tenggatStatus = 'defined'; }
      else tenggatAsm = asm('batasan', 'Tenggat fleksibel mengikuti antrean; batasan biaya: hanya layanan gratis yang sudah terbukti.');
    }
    push('tenggat', 'Tenggat', tenggatText, tenggatStatus, tenggatAsm);

    const risikoGiven = takeGiven('risiko');
    const risikoText = risikoGiven || ((plan.risks || []).length
      ? plan.risks.map((r) => `- ${r}`).join('\n')
      : '- Kebutuhan berubah di tengah jalan; mitigasi: spesifikasi bersama jadi acuan tunggal, perubahan lewat Nova.');
    push('risiko', 'Risiko', risikoText, risikoText ? 'defined' : 'undecided', 'Risiko belum dirinci.');

    const doneCriteria = this.buildDoneCriteria(arch);
    push('done', 'Kriteria DONE per tahap',
      doneCriteria.map((d) => `- [${d.applies ? 'BERLAKU' : 'TIDAK BERLAKU'}] ${d.stage}: ${d.criteria}`).join('\n'), 'defined');

    const missing = AgentEngine.SHARED_SPEC_SECTIONS.filter(([key]) => !sections.some((s) => s.key === key));
    for (const [key, label] of missing) push(key, label, '', 'undecided', `${label} belum diisi Nova.`);

    return {
      version: 1,
      generatedAt: Date.now(),
      generatedDate: this.todayStamp(),
      architecture: arch,
      sections,
      doneCriteria,
      cost: biaya,
      undecided: sections.filter((s) => s.status === 'undecided').map((s) => s.key),
    };
  }

  renderSharedSpecText(spec) {
    if (!spec || !Array.isArray(spec.sections)) return '';
    const lines = [];
    lines.push('SPESIFIKASI BERSAMA (acuan tunggal Design, Engineering, Research, Operations, QA — tidak ada divisi jalan dengan asumsi sendiri):');
    spec.sections.forEach((s, i) => {
      const tag = s.status === 'undecided' ? ' [BELUM DIPUTUSKAN]' : '';
      lines.push(`${i + 1}. ${s.label}${tag}: ${s.content || '-'}${s.assumption ? ` (asumsi: ${s.assumption})` : ''}`);
    });
    const arch = spec.architecture || {};
    lines.push('');
    lines.push(`Arsitektur terdeteksi: backend=${arch.backend ? 'YA' : 'TIDAK'}, simpanData=${arch.storesData ? 'YA' : 'TIDAK'}, frontend=${arch.frontend ? 'YA' : 'TIDAK'}, visual=${arch.visual ? 'YA' : 'TIDAK'}, platform=${arch.platform || 'general'}.`);
    lines.push('Kriteria DONE per tahap (bersyarat arsitektur):');
    for (const d of (spec.doneCriteria || [])) {
      lines.push(`- [${d.applies ? 'BERLAKU' : 'TIDAK BERLAKU'}] ${d.stage}: ${d.criteria}`);
    }
    const cost = spec.cost || { entries: [] };
    lines.push('');
    lines.push(`Batasan biaya (${cost.gate || 'warning_only'}): ${cost.policy || '-'}`);
    if (cost.warning) lines.push(`PERINGATAN BIAYA: ${cost.warning}`);
    for (const e of (cost.entries || [])) {
      lines.push(`- ${e.service} | klaim gratis=${e.free === null ? 'BELUM DIKETAHUI' : e.free ? 'YA' : 'TIDAK'} | terbukti=${e.verified ? 'YA' : 'BELUM'} | sumber: ${e.source} | tanggal cek status: ${e.checkedAt || 'belum diperiksa'}${e.sourceModifiedAt ? ` | sumber diperbarui: ${e.sourceModifiedAt}` : ''} | batas: ${e.limits} | fallback: ${e.fallback}`);
    }
    return lines.join('\n');
  }

  /** Ringkas satu baris untuk deskripsi tugas (acuan kerja tiap divisi). */
  compactSharedSpec(spec) {
    if (!spec || !Array.isArray(spec.sections)) return '';
    const short = (t, n = 110) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);
    const map = new Map(spec.sections.map((s) => [s.key, s]));
    const parts = [
      `Tujuan=${short(map.get('tujuan')?.content, 100)}`,
      `Pengguna=${short(map.get('pengguna')?.content, 80)}`,
      `Deliverable=${short(map.get('deliverable')?.content, 100)}`,
      `Fitur=${short(map.get('fitur')?.content, 100)}`,
      `Data=${short(map.get('data')?.content, 90)}`,
      `Backend=${short(map.get('backend')?.content, 90)}`,
      `Aset=${short(map.get('aset')?.content, 90)}`,
      `Platform=${short(map.get('platform')?.content, 70)}`,
      `Keamanan=${short(map.get('keamanan')?.content, 80)}`,
      `QA=${short(map.get('pengujian')?.content, 80)}`,
      `Publikasi=${short(map.get('publikasi')?.content, 80)}`,
      `Biaya=hanya layanan gratis yang sudah terbukti (sumber+tanggal+batas+fallback)`,
      `Tenggat=${short(map.get('tenggat')?.content, 70)}`,
      `Risiko=${short(map.get('risiko')?.content, 90)}`,
      `DONE per tahap: ${(spec.doneCriteria || []).map((d) => `${d.stage}${d.applies ? '' : '(tidak berlaku)'}: ${short(d.criteria, 120)}`).join(' | ')}`,
    ];
    return parts.join('; ');
  }

  /**
   * Blok spesifikasi bersama proyek untuk prompt kerja & QA (acuan tunggal semua divisi).
   * Kosong bila tugas tidak terikat proyek (tugas mandiri).
   */
  projectSpecBlock(task) {
    if (!task || !task.projectId) return '';
    const s = this.store.get();
    const p = (s.projects || []).find((x) => x.id === task.projectId);
    if (!p) return '';
    const spec = p.sharedSpec || p.plan?.sharedSpec || null;
    if (!spec || !Array.isArray(spec.sections)) return '';
    const compact = this.compactSharedSpec(spec);
    if (!compact) return '';
    return `\n\nSPESIFIKASI BERSAMA PROYEK (acuan tunggal — jangan pakai asumsi sendiri di luar ini):\n${compact}`;
  }

  /* ================== TAHAP 2: TIM KECIL LINTAS DIVISI ================== */
  /**
   * Keahlian → job desk yang BENAR-BENAR ADA di Agent Office.
   * Dipakai deterministik untuk memilih SATU pemilik tiap bagian pekerjaan.
   */
  static get TEAM_CAPABILITIES() {
    return [
      { key: 'backend', label: 'Backend/API', dept: 'engineering', agentId: 'dev', re: /\b(backend|api|server|endpoint|database|sqlite|express|node\.?js|crud)\b/i },
      { key: 'frontend', label: 'Frontend/UI web', dept: 'engineering', agentId: 'rex', re: /\b(frontend|html|css|halaman|landing|form|react|ui web)\b/i },
      { key: 'game', label: 'Game (Godot)', dept: 'engineering', agentId: 'neo', re: /\b(godot|gdscript|game|level|boss|platformer|scene)\b/i },
      { key: 'fullstack', label: 'Full-stack / struktur proyek', dept: 'engineering', agentId: 'rin', re: /\b(full.?stack|integrasi|struktur proyek|setup proyek|arsitektur kode)\b/i },
      { key: 'wireframe', label: 'UI/Interaction Design', dept: 'design', agentId: 'ari', re: /\b(wireframe|ui|ux|interaksi|prototipe|alur pengguna)\b/i },
      { key: 'asset', label: 'Aset visual/pixel', dept: 'design', agentId: 'noa', re: /\b(aset|sprite|pixel|gambar|ilustrasi|logo|ikon|tekstur)\b/i },
      { key: 'artdir', label: 'Art direction', dept: 'design', agentId: 'skye', re: /\b(art direction|mood ?board|palet|gaya visual|brand)\b/i },
      { key: 'visual', label: 'Desain visual', dept: 'design', agentId: 'muse', re: /\b(desain|visual|layout|mockup|poster)\b/i },
      { key: 'datascout', label: 'Data scouting', dept: 'research', agentId: 'atlas', re: /\b(data|scout|sumber|survei)\b/i },
      { key: 'gameresearch', label: 'Riset game', dept: 'research', agentId: 'ivy', re: /\b(riset game|game research|mekanik game|referensi game)\b/i },
      { key: 'techresearch', label: 'Riset teknis', dept: 'research', agentId: 'leo', re: /\b(riset teknis|banding|evaluasi teknologi|studi pustaka)\b/i },
      { key: 'analysis', label: 'Analisis sistem', dept: 'research', agentId: 'quinn', re: /\b(analisis|spesifikasi sistem|kebutuhan sistem|alur sistem)\b/i },
      { key: 'pipeline', label: 'Build & pipeline', dept: 'ops', agentId: 'zen', re: /\b(build|pipeline|deploy|rilis|paket)\b/i },
      { key: 'automation', label: 'Automasi', dept: 'ops', agentId: 'pio', re: /\b(otomasi|automation|cron)\b/i },
      { key: 'tools', label: 'Tools & environment', dept: 'ops', agentId: 'orion', re: /\b(environment|lingkungan|tools|instalasi|konfigurasi)\b/i },
      { key: 'ops', label: 'Operasi sistem', dept: 'ops', agentId: 'mira', re: /\b(operasi|monitor|log|backup)\b/i },
      { key: 'testeng', label: 'Test engineering', dept: 'qa', agentId: 'lumen', re: /\b(test engineer|uji unit|unit test|skenario uji|test case)\b/i },
      { key: 'qaauto', label: 'QA automation', dept: 'qa', agentId: 'jin', re: /\b(otomasi uji|qa automation|regresi otomatis|test otomatis)\b/i },
      { key: 'playtest', label: 'Playtest & balance', dept: 'qa', agentId: 'tess', re: /\b(playtest|balance|keseimbangan|pengalaman pemain)\b/i },
      { key: 'qa', label: 'QA analisis', dept: 'qa', agentId: 'vera', re: /\b(qa|verifikasi|periksa bukti|audit|checklist)\b/i },
    ];
  }

  /** Keahlian yang BELUM punya agen di Agent Office → bagian ini WAJIB berstatus tanpa pemilik. */
  static get TEAM_UNOWNED_CAPABILITIES() {
    return [
      { key: 'audio', label: 'Audio/musik/SFX', proposed: 'Audio/Sound Engineer', re: /\b(audio|musik|music|soundtrack|sfx|sound effect|voice ?over|dubbing)\b/i },
      { key: 'video', label: 'Video editing', proposed: 'Video Editor', re: /\b(video|editing video|render video)\b/i },
    ];
  }

  static get TEAM_GENERALIST() {
    return { engineering: 'rin', design: 'muse', research: 'quinn', ops: 'mira', qa: 'vera' };
  }

  /** Pilih SATU pemilik untuk satu bagian pekerjaan (deterministik, tanpa panggilan model). */
  matchTeamOwner(part, dept) {
    const s = this.store.get();
    const members = (s.agents || []).filter((a) => a.department === dept && !a.isHead);
    if (!members.length) return { ownerId: null, reason: `divisi ${dept} tidak punya anggota yang bisa jadi pemilik` };
    const text = `${part?.title || ''} ${part?.description || ''} ${part?.doneCriteria || ''}`;
    for (const u of AgentEngine.TEAM_UNOWNED_CAPABILITIES) {
      if (u.re.test(text)) {
        return {
          ownerId: null, missing: u,
          reason: `bagian "${String(part?.title || '').slice(0, 80)}" butuh keahlian ${u.label}, dan belum ada agen dengan job desk itu di Agent Office`,
        };
      }
    }
    const declared = String(part?.ownerId || part?.owner || '').trim();
    if (declared) {
      const m = members.find((a) => a.id === declared);
      if (m) return { ownerId: m.id, capability: 'ditunjuk rencana' };
      return { ownerId: null, reason: `pemilik yang disebut rencana ("${declared}") bukan anggota divisi ${dept}` };
    }
    for (const c of AgentEngine.TEAM_CAPABILITIES.filter((x) => x.dept === dept)) {
      if (!c.re.test(text)) continue;
      const m = members.find((a) => a.id === c.agentId);
      if (m) return { ownerId: m.id, capability: c.label };
    }
    const genId = AgentEngine.TEAM_GENERALIST[dept];
    const g = members.find((a) => a.id === genId) || members[0];
    return { ownerId: g.id, capability: 'umum' };
  }

  maxAgentsForProject(project) {
    const spec = this.buildFinalSpecification(project);
    const text = [project?.originalBrief, project?.prompt, ...spec.active.map((item) => item.text)].filter(Boolean).join('\n');
    const patterns = [
      /\b(?:maksimal|maksimum|max(?:imum)?|paling banyak|tidak lebih dari)\s*(\d{1,2})\s*(?:orang|agen|agent|anggota)\b/i,
      /\b(\d{1,2})\s*(?:orang|agen|agent|anggota)\s*(?:maksimal|maksimum|max(?:imum)?)\b/i,
    ];
    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (match) return Math.max(1, Math.min(20, Number(match[1])));
    }
    return null;
  }

  /**
   * Bentuk tim kecil proyek dari spesifikasi bersama: hanya divisi/agen yang
   * benar-benar punya bagian pekerjaan. Kepala divisi = jalur sinkronisasi.
   * Bagian tanpa pemilik → tim DITAHAN + usul anggota dari kepala divisi terkait.
   */
  buildProjectTeam(project, plan, spec, existingTeam = null) {
    const s = this.store.get();
    const agents = s.agents || [];
    const byId = new Map(agents.map((a) => [a.id, a]));
    const depts = this.store.DEPARTMENTS || s.departments || {};
    const prevOwners = new Map(((existingTeam?.parts) || []).map((p) => [p.id, { ownerId: p.ownerId, dept: p.dept }]).filter(([, v]) => v && v.ownerId));
    const parts = [];
    const heads = [];
    let idx = 0;
    for (const div of (plan?.divisions || [])) {
      const dept = String(div.dept || '').toLowerCase();
      if (!depts[dept]) continue;
      const headId = (depts[dept] && depts[dept].headId)
        || (agents.find((a) => a.department === dept && a.isHead) || {}).id || null;
      if (headId && !heads.some((h) => h.agentId === headId)) {
        heads.push({ dept, agentId: headId, name: byId.get(headId)?.name || headId, role: 'kepala divisi (jalur sinkronisasi)' });
      }
      for (const t of (Array.isArray(div.tasks) ? div.tasks : [])) {
        idx += 1;
        const partId = String(t.id || t.index || ('P' + idx));
        // Pemilik lama hanya dipakai ulang bila bagian itu masih di divisi yang sama
        // (id bagian bisa bergeser setelah revisi rencana).
        const prev = prevOwners.get(partId) || null;
        const prevOwner = prev && String(prev.dept || '').toLowerCase() === dept && byId.get(prev.ownerId) ? prev.ownerId : null;
        const match = prevOwner
          ? { ownerId: prevOwner, capability: 'anggota ditambahkan' }
          : this.matchTeamOwner(t, dept);
        parts.push({
          id: partId,
          dept,
          title: String(t.title || '').slice(0, 160),
          ownerId: match.ownerId || null,
          ownerName: match.ownerId ? (byId.get(match.ownerId)?.name || match.ownerId) : null,
          capability: match.capability || null,
          status: match.ownerId ? 'owned' : 'ownerless',
          reason: match.ownerId ? '' : String(match.reason || 'belum ada pemilik'),
          ...(match.missing ? { missingCapability: match.missing.label, proposedRole: match.missing.proposed } : {}),
        });
      }
    }
    // QA adalah gate wajib Tahap 1 meski rencana tidak memiliki deliverable
    // divisi QA tersendiri; izinkan hanya kepala QA untuk review lintas tim.
    const qaHeadId = depts.qa?.headId
      || (agents.find((a) => String(a.department || '').toLowerCase() === 'qa' && a.isHead) || {}).id || null;
    if (qaHeadId && !heads.some((h) => h.agentId === qaHeadId)) {
      heads.push({ dept: 'qa', agentId: qaHeadId, name: byId.get(qaHeadId)?.name || qaHeadId, role: 'kepala divisi (jalur sinkronisasi QA)' });
    }
    const members = [];
    for (const p of parts) {
      if (!p.ownerId) continue;
      let m = members.find((x) => x.agentId === p.ownerId);
      if (!m) {
        const a = byId.get(p.ownerId);
        m = { agentId: p.ownerId, name: a?.name || p.ownerId, dept: p.dept, role: a?.role || '', parts: [] };
        members.push(m);
      }
      if (!m.parts.includes(p.id)) m.parts.push(p.id);
    }
    const maxAgents = this.maxAgentsForProject(project);
    if (maxAgents && members.length > maxAgents) {
      const excessOwners = new Set(members.slice(maxAgents).map((member) => member.agentId));
      for (const part of parts) {
        if (!excessOwners.has(part.ownerId)) continue;
        part.ownerId = null;
        part.ownerName = null;
        part.status = 'ownerless';
        part.reason = `Batas maksimal tim ${maxAgents} agen dari requirement proyek tercapai.`;
      }
      members.splice(maxAgents);
    }
    const ownerless = parts.filter((p) => p.status === 'ownerless');
    const proposals = ownerless.map((p) => {
      const h = heads.find((x) => x.dept === p.dept) || null;
      const proposedRole = p.proposedRole || `${p.dept} specialist`;
      return {
        dept: p.dept,
        headId: h?.agentId || null,
        headName: h?.name || null,
        trigger: 'ownerless',
        partId: p.id,
        partTitle: p.title,
        missingCapability: p.missingCapability || '',
        reason: p.reason,
        proposedRole,
        proposedName: proposedRole,
        message: `Kepala divisi ${h?.name || p.dept} (${h?.agentId || '-'}) mengusulkan menambah anggota untuk bagian "${p.title}" [${p.id}]. Pemicu PERSIS: BAGIAN TANPA PEMILIK — ${p.reason}. Usul peran: ${proposedRole}.`,
      };
    });
    return {
      version: 1,
      maxAgents,
      builtAt: Date.now(),
      builtBy: 'nova',
      director: 'nova',
      divisions: [...new Set(parts.map((p) => p.dept))],
      heads,
      members,
      parts,
      ownerless: ownerless.map((p) => ({ id: p.id, dept: p.dept, title: p.title, reason: p.reason, missingCapability: p.missingCapability || '' })),
      proposals,
      ready: ownerless.length === 0,
      held: ownerless.length > 0,
      additions: Array.isArray(existingTeam?.additions) ? existingTeam.additions : [],
      decisions: Array.isArray(existingTeam?.decisions) ? existingTeam.decisions : [],
      taskMap: existingTeam?.taskMap && typeof existingTeam.taskMap === 'object' ? existingTeam.taskMap : {},
    };
  }

  /** Tim proyek (null bila proyek belum/tidak memakai tim kecil). */
  projectTeam(projectId) {
    if (!projectId) return null;
    const p = (this.store.get().projects || []).find((x) => x.id === projectId);
    return p && p.team && typeof p.team === 'object' ? p.team : null;
  }

  /** Anggota tim terpilih (non-kepala) untuk satu divisi. */
  teamMembersFor(projectId, dept) {
    const team = this.projectTeam(projectId);
    if (!team) return [];
    const agents = this.store.get().agents || [];
    return (team.members || [])
      .filter((m) => !dept || m.dept === String(dept).toLowerCase())
      .map((m) => agents.find((a) => a.id === m.agentId))
      .filter(Boolean);
  }

  /**
   * Pembatasan panggilan model: hanya anggota tim terpilih + kepala divisi
   * (jalur sinkronisasi) + Direktur (Nova). Agen lain TIDAK dipanggil modelnya.
   */
  teamAllowsAgent(projectId, agentId) {
    const team = this.projectTeam(projectId);
    if (!team) return true; // proyek tanpa tim kecil (mis. proyek lama / tugas mandiri)
    if (!agentId) return false;
    if (agentId === (team.director || 'nova')) return true;
    if ((team.heads || []).some((h) => h.agentId === agentId)) return true;
    if ((team.members || []).some((m) => m.agentId === agentId)) return true;
    return false;
  }

  /** Blokir pemanggilan model untuk agen di luar tim proyek (ditegakkan sistem). */
  teamCallBlocker(task, agent) {
    if (!task || !task.projectId || !agent) return null;
    const team = this.projectTeam(task.projectId);
    if (!team) return null;
    if (this.teamAllowsAgent(task.projectId, agent.id)) return null;
    return `Agen ${agent.name} (${agent.id}) BUKAN anggota tim kecil proyek ini. Panggilan model dibatalkan (hemat token). `
      + 'Kepala divisi harus mengusulkan penambahan anggota lewat addTeamMember dengan pemicu terbukti '
      + '(bagian tanpa pemilik / tugas blocked karena keahlian / penolakan QA).';
  }

  /** Render paket konteks terbatas untuk anggota tim (hemat token, tanpa riwayat semua agen). */
  renderTeamContextPack(pack, { includeSpec = true } = {}) {
    if (!pack) return '';
    const lines = [];
    if (includeSpec && pack.sharedSpec) {
      lines.push(`SPESIFIKASI BERSAMA (ringkas): ${String(pack.sharedSpec).slice(0, 900)}`);
    }
    lines.push(`BAGIAN TANGGUNG JAWABMU: ${String(pack.responsibility || '-').slice(0, 400)}`);
    const chats = (pack.taskChats || []).slice(0, 3).map((c) => {
      const msgs = (c.messages || []).slice(-4).map((m) => `  - ${m.from}: ${String(m.text || '').slice(0, 220)}`).join('\n');
      return `  [${c.taskId}] ${String(c.title || '').slice(0, 80)}\n${msgs}`;
    }).join('\n');
    lines.push(`CHAT PER TUGAS TERKAIT:\n${chats || '  (belum ada)'}`);
    lines.push(`FILE RELEVAN: ${(pack.relevantFiles || []).slice(0, 10).join(', ') || '(belum ada)'}`);
    lines.push(`RINGKASAN KEPUTUSAN:\n${(pack.decisions || []).slice(0, 6).map((d) => `  - ${String(d).slice(0, 200)}`).join('\n') || '  (belum ada)'}`);
    lines.push('CATATAN: paket ini dibatasi — riwayat semua agen dan chat umum TIDAK dikirim.');
    return lines.join('\n').slice(0, 2600);
  }

  /**
   * Paket konteks terbatas & relevan untuk anggota tim (baru atau lama):
   * spesifikasi bersama + bagian tanggung jawab + chat per tugas terkait +
   * daftar file relevan + ringkasan keputusan. Bukan seluruh riwayat kantor.
   */
  teamContextPack(projectId, { partId = null, taskId = null, agentId = null } = {}) {
    const s = this.store.get();
    const p = (s.projects || []).find((x) => x.id === projectId);
    if (!p) return null;
    const team = p.team || null;
    const agent = (s.agents || []).find((a) => a.id === agentId) || null;
    const part = (team?.parts || []).find((x) => x.id === partId)
      || (taskId ? (team?.parts || []).find((x) => x.id === (s.tasks || []).find((t) => t.id === taskId)?.teamPartId) : null)
      || (agentId ? (team?.parts || []).find((x) => x.ownerId === agentId) : null)
      || null;
    const task = taskId
      ? (s.tasks || []).find((t) => t.id === taskId)
      : (part ? (s.tasks || []).find((t) => t.projectId === projectId && t.teamPartId === part.id) : null);
    const spec = p.sharedSpec || p.plan?.sharedSpec || null;
    const specCompact = spec ? this.compactSharedSpec(spec) : '';
    const relatedTaskIds = [...new Set([task?.id, ...((task?.dependsOnTaskIds) || [])].filter(Boolean))];
    const taskChats = relatedTaskIds.map((id) => {
      const t = (s.tasks || []).find((x) => x.id === id);
      const messages = (s.messages || [])
        .filter((m) => String(m.taskId || '') === String(id))
        .slice(-6)
        .map((m) => ({ from: m.from, text: String(m.text || '').slice(0, 300), ts: m.ts }));
      return { taskId: id, title: t?.title || '', messages };
    }).filter((x) => x.messages.length);
    const files = new Set();
    for (const id of relatedTaskIds) {
      const t = (s.tasks || []).find((x) => x.id === id);
      for (const st of (t?.steps || [])) {
        const f = st?.file?.path || (st?.tool === 'write_file' ? st?.args?.path : null);
        if (f) files.add(String(f));
      }
    }
    const decisions = [
      ...((p.plan?.assumptions || []).slice(0, 4).map((a) => `Asumsi disetujui: ${String(a).slice(0, 160)}`)),
      ...((team?.decisions || []).slice(-4).map((d) => String(d.text || d).slice(0, 180))),
      ...((p.feedback || []).slice(-2).map((f) => `Masukan pengguna: ${String(f).slice(0, 140)}`)),
    ].slice(0, 8);
    const pack = {
      projectId,
      projectTitle: p.title,
      agentId: agentId || null,
      agentName: agent?.name || null,
      part: part ? { id: part.id, title: part.title, dept: part.dept, capability: part.capability || null } : null,
      responsibility: part
        ? `${part.id} — ${part.title} (divisi ${part.dept}; pemilik ${part.ownerName || agent?.name || '-'}${part.capability ? `; keahlian ${part.capability}` : ''})`
        : (task ? `${task.title} (${task.department})` : '-'),
      sharedSpec: specCompact,
      taskChats,
      relevantFiles: [...files].slice(0, 12),
      decisions,
      omitted: 'riwayat semua agen dan chat umum tidak dikirim (hemat token)',
    };
    pack.text = this.renderTeamContextPack(pack);
    return pack;
  }

  /** Blok konteks tim untuk prompt kerja (dibatasi; spesifikasi sudah ada di projectSpecBlock). */
  teamContextBlock(task, agent) {
    if (!task || !task.projectId || !agent) return '';
    const p = (this.store.get().projects || []).find((x) => x.id === task.projectId);
    if (!p || !p.team) return '';
    if (!this.teamAllowsAgent(task.projectId, agent.id)) return '';
    const pack = this.teamContextPack(task.projectId, { taskId: task.id, agentId: agent.id });
    if (!pack) return '';
    return `\n\nPAKET KONTEKS TIM (dibatasi, hanya yang relevan):\n${this.renderTeamContextPack(pack, { includeSpec: false }).slice(0, 1500)}`;
  }

  /**
   * Tambah anggota di tengah jalan — HANYA dengan pemicu terbukti:
   * 'ownerless' (bagian tanpa pemilik) | 'blocked-skill' (tugas blocked karena keahlian) |
   * 'qa-rejected' (QA menolak karena keahlian/bagian belum dikerjakan).
   * Tidak membuat proyek/tugas duplikat; riwayat & bukti lama tidak dihapus.
   */
  addTeamMember(projectId, body = {}) {
    const s = this.store.get();
    const p = (s.projects || []).find((x) => x.id === projectId);
    if (!p) throw new Error('Proyek tidak ditemukan.');
    const team = p.team;
    if (!team) throw new Error('Tim proyek belum dibentuk. Konfirmasi rencana dulu agar tim kecil tersusun.');
    const trigger = String(body.trigger || '').trim();
    const allowedTriggers = ['ownerless', 'blocked-skill', 'qa-rejected'];
    if (!allowedTriggers.includes(trigger)) {
      throw new Error(`Pemicu penambahan anggota wajib salah satu dari: ${allowedTriggers.join(' / ')}. Alasan umum seperti "kurang anggota" DITOLAK.`);
    }
    const evidence = String(body.evidence || body.reason || '').trim();
    if (evidence.length < 12 || /^(kurang anggota|butuh anggota|tambah anggota|tim kurang|perlu anggota|kurang orang)\.?$/i.test(evidence)) {
      throw new Error('Kepala divisi wajib menyebut pemicunya PERSIS (bagian tanpa pemilik / tugas blocked karena keahlian kurang / QA menolak karena keahlian), bukan sekadar "kurang anggota".');
    }
    const agentId = String(body.agentId || '').trim();
    const agent = (s.agents || []).find((a) => a.id === agentId);
    if (!agent) throw new Error('Agen yang diusulkan tidak ditemukan.');
    if (agent.isHead) throw new Error(`Kepala divisi ${agent.name} sudah menjadi jalur sinkronisasi; usulkan anggota (bukan kepala divisi).`);
    if ((team.members || []).some((m) => m.agentId === agent.id)) {
      return { ok: true, added: false, alreadyMember: true, agentId: agent.id, message: `${agent.name} sudah anggota tim proyek ini (tidak ada duplikat).` };
    }
    const partId = String(body.partId || '').trim();
    const taskId = String(body.taskId || '').trim();
    let part = null;
    let task = null;
    if (trigger === 'ownerless') {
      part = (team.parts || []).find((x) => x.id === partId) || (team.ownerless || []).find((x) => x.id === partId);
      if (!part || (part.status && part.status !== 'ownerless')) {
        throw new Error(`Pemicu "ownerless" butuh partId bagian TANPA PEMILIK yang nyata. Bagian "${partId || '-'}" tidak berstatus tanpa pemilik.`);
      }
      task = (s.tasks || []).find((t) => t.projectId === projectId && t.teamPartId === partId) || null;
    } else if (trigger === 'blocked-skill') {
      task = (s.tasks || []).find((t) => t.id === taskId && t.projectId === projectId);
      if (!task) throw new Error('Pemicu "blocked-skill" butuh taskId tugas proyek ini yang benar-benar blocked.');
      if (task.status !== 'blocked') throw new Error(`Tugas "${task.title}" berstatus "${task.status}" — pemicu blocked-skill butuh tugas yang benar-benar blocked.`);
      if (!/keahlian|skill|kemampuan|expertise/i.test(String(task.blockedReason || ''))) {
        throw new Error(`Tugas "${task.title}" memang blocked, tetapi blockedReason tidak membuktikan kekurangan keahlian/skill.`);
      }
    } else if (trigger === 'qa-rejected') {
      task = (s.tasks || []).find((t) => t.id === taskId && t.projectId === projectId);
      if (!task) throw new Error('Pemicu "qa-rejected" butuh taskId tugas proyek ini yang ditolak QA.');
      if (!task.review || task.review.approved !== false) {
        throw new Error(`Tugas "${task.title}" belum tercatat ditolak QA — pemicu qa-rejected butuh penolakan QA yang nyata.`);
      }
      if (!/keahlian|skill|kemampuan|belum dikerjakan|bagian belum|kurang/i.test(String(task.review.note || ''))) {
        throw new Error(`QA menolak "${task.title}", tetapi catatan QA tidak menunjukkan kekurangan keahlian/bagian yang belum dikerjakan.`);
      }
    }
    const dept = agent.department;
    const headId = (team.heads || []).find((h) => h.dept === dept)?.agentId || body.headId || null;
    const pack = this.teamContextPack(projectId, {
      partId: part?.id || task?.teamPartId || null,
      taskId: task?.id || null,
      agentId: agent.id,
    });
    const now = Date.now();
    const addition = {
      at: now,
      trigger,
      evidence: evidence.slice(0, 400),
      partId: part?.id || task?.teamPartId || null,
      taskId: task?.id || null,
      agentId: agent.id,
      agentName: agent.name,
      dept,
      proposedBy: headId,
      contextPack: pack ? {
        responsibility: pack.responsibility,
        relevantFiles: pack.relevantFiles,
        decisions: pack.decisions,
        taskChats: pack.taskChats.length,
        sharedSpecIncluded: true,
        omitted: pack.omitted,
        text: pack.text,
      } : null,
    };
    this.store.update((st) => {
      const pr = (st.projects || []).find((x) => x.id === projectId);
      if (!pr || !pr.team) return;
      const tm = pr.team;
      // 1) anggota masuk tim + bagian jadi miliknya
      let m = (tm.members || []).find((x) => x.agentId === agent.id);
      if (!m) {
        m = { agentId: agent.id, name: agent.name, dept, role: agent.role || '', parts: [], addedMidway: true, addedAt: now, trigger };
        tm.members = [...(tm.members || []), m];
      }
      if (part) {
        const tp = (tm.parts || []).find((x) => x.id === part.id);
        if (tp) { tp.ownerId = agent.id; tp.ownerName = agent.name; tp.status = 'owned'; tp.reason = ''; tp.capability = tp.capability || 'anggota ditambahkan'; }
        tm.ownerless = (tm.ownerless || []).filter((x) => x.id !== part.id);
        if (!m.parts.includes(part.id)) m.parts.push(part.id);
      }
      if (task?.teamPartId) {
        const tp = (tm.parts || []).find((x) => x.id === task.teamPartId);
        if (tp) { tp.ownerId = agent.id; tp.ownerName = agent.name; tp.status = 'owned'; tp.reason = ''; tp.capability = tp.capability || 'anggota ditambahkan'; }
        tm.ownerless = (tm.ownerless || []).filter((x) => x.id !== task.teamPartId);
        if (!m.parts.includes(task.teamPartId)) m.parts.push(task.teamPartId);
      }
      tm.ready = (tm.ownerless || []).length === 0;
      tm.held = !tm.ready;
      tm.proposals = (tm.proposals || []).filter((x) => !(part && x.partId === part.id));
      tm.additions = [...(tm.additions || []), addition];
      tm.decisions = [...(tm.decisions || []), { at: now, text: `Anggota ${agent.name} (${agent.id}) ditambahkan di tengah jalan. Pemicu: ${trigger} — ${evidence.slice(0, 200)}` }];
      // 2) tugas yang sama dipindahkan ke anggota baru — TANPA duplikat, riwayat/bukti lama utuh
      if (task) {
        const t = (st.tasks || []).find((x) => x.id === task.id);
        if (t) {
          t.history = [...(t.history || []), {
            at: now, fromStatus: t.status, note: `Anggota ditambahkan (${trigger})`,
            result: String(t.result || '').slice(0, 4000),
            steps: Array.isArray(t.steps) ? t.steps.slice(-20) : [],
            review: t.review || null,
            assignedToBefore: t.assignedTo,
          }].slice(-20);
          t.assignedTo = agent.id;
          t.teamOwnerId = agent.id;
          if (t.status === 'blocked') { t.status = 'queued'; t.blockedReason = null; t.blockedBy = []; }
          t.updatedAt = now;
        }
      }
    });
    // 3) paket konteks terbatas dikirim ke anggota baru (chat agen + chat tugas terkait)
    if (pack) {
      const header = `[Paket konteks anggota baru — ${agent.name} (${agent.id})]\nPemicu: ${trigger} — ${evidence.slice(0, 300)}\n\n`;
      this.addMessage(agent.id, 'agent', `${header}${pack.text}`, 'team_context', null, task?.id || null);
    }
    this.store.activity(
      `Anggota tim ditambahkan: ${agent.name} (${agent.id}) ke proyek "${p.title}" — pemicu ${trigger}: ${evidence.slice(0, 120)}`,
      'info', headId || agent.id
    );
    this.broadcast('projects', this.store.get().projects.find((x) => x.id === projectId));
    this.broadcast('task', null);
    this.broadcast('agents', null);
    const after = this.store.get().projects.find((x) => x.id === projectId);
    return {
      ok: true, added: true, trigger, evidence,
      member: (after?.team?.members || []).find((m) => m.agentId === agent.id) || null,
      part: part ? (after?.team?.parts || []).find((x) => x.id === part.id) || null : null,
      task: task ? (this.store.get().tasks || []).find((x) => x.id === task.id) || null : null,
      contextPack: pack,
      teamReady: after?.team?.ready === true,
    };
  }

  /**
   * Alur wajib Design → kepala Engineering: begitu tugas Design DONE, hasilnya
   * diserahkan ke tugas Engineering (proyek & spesifikasi bersama yang sama).
   */
  recordDesignHandoff(designTask) {
    if (!designTask || !designTask.projectId) return 0;
    const s = this.store.get();
    const depts = this.store.DEPARTMENTS || s.departments || {};
    const headId = depts.engineering?.headId || 'kai';
    const head = (s.agents || []).find((a) => a.id === headId);
    const engTasks = (s.tasks || []).filter((t) =>
      t.projectId === designTask.projectId &&
      String(t.department || '').toLowerCase() === 'engineering' && !t.archivedAt);
    if (!engTasks.length) return 0;
    const text = `[Serah terima Design → kepala Engineering (${head?.name || headId})] `
      + `Hasil Design "${designTask.title}" sudah DONE dan menjadi acuan bersama (spesifikasi bersama proyek yang sama).\n`
      + `Ringkasan hasil Design: ${String(designTask.result || '').slice(0, 500)}`;
    for (const t of engTasks) this.addMessage(headId, 'agent', text, 'task_handoff', null, t.id);
    this.store.update((st) => {
      const p = (st.projects || []).find((x) => x.id === designTask.projectId);
      if (p?.team) {
        p.team.decisions = [...(p.team.decisions || []), {
          at: Date.now(),
          text: `Design menyerahkan hasil "${designTask.title}" ke kepala Engineering (${head?.name || headId}).`,
        }].slice(-20);
      }
    });
    this.store.activity(`Serah terima Design → kepala Engineering: "${designTask.title}"`, 'info', headId);
    return engTasks.length;
  }

  /**
   * QA (Aegis) memeriksa RENCANA Nova terhadap checklist SEBELUM tugas divisi dibuat.
   * Deterministik & tanpa panggilan model (hemat kuota, tidak retry berantai).
   * Penolakan menyebut kekurangan persis per item checklist; rencana dikembalikan
   * ke Nova di proyek yang SAMA (tidak membuat proyek duplikat).
   */
  qaReviewPlan(project, plan) {
    const shortfalls = [];
    const seen = new Set();
    const add = (key, label, reason, type = 'plan') => {
      const k = `${key}|${reason}`;
      if (seen.has(k)) return;
      seen.add(k);
      shortfalls.push({ key, label, reason, type });
    };
    const effectiveSpec = this.buildFinalSpecification(project);
    if (Number(plan?.specVersion) !== Number(effectiveSpec.version)) {
      add('spec-version', 'Versi spesifikasi', `Rencana memakai spec v${Number(plan?.specVersion) || 0}; currentSpec sekarang v${effectiveSpec.version}.`, 'stale');
    }
    if (String(plan?.specHash || '') !== String(effectiveSpec.hash || '')) {
      add('spec-hash', 'Hash spesifikasi', 'Hash rencana tidak cocok dengan currentSpec otoritatif.', 'stale');
    }
    for (const conflict of (effectiveSpec.conflicts || [])) {
      add(`conflict-${conflict.revisionId}`, 'Konflik revisi', `Revisi ${conflict.revisionId} perlu klarifikasi: ${conflict.reason} Target: ${conflict.target || '-'}.`, 'conflict');
    }
    const spec = plan?.sharedSpec || null;
    const items = (plan?.checklist?.items) || [];
    if (!Array.isArray(plan?.checklist?.items) || !plan.checklist.items.length) {
      add('checklist', 'Checklist proyek', 'Checklist wajib tidak ada atau kosong.', 'structure');
    }
    if (!Array.isArray(spec?.sections) || !spec.sections.length) {
      add('shared-spec', 'Spesifikasi bersama', 'Spesifikasi bersama tidak ada atau tidak memiliki bagian.', 'structure');
    }
    for (const i of items) {
      if (i.status !== 'undecided') continue;
      add(i.key, i.label,
        `${i.label}: BELUM DIPUTUSKAN tanpa jawaban user${i.assumption ? ` (asumsi: ${i.assumption})` : ''}.`,
        'assumption');
    }
    for (const i of items) {
      if (i.status === 'not_applicable' && !String(i.reason || i.note || '').trim()) {
        add(i.key, i.label, `${i.label}: ditandai tidak berlaku tanpa alasan.`, 'plan');
      }
    }
    for (const s of (spec?.sections || [])) {
      if (s.status !== 'undecided') continue;
      if (items.some((i) => i.key === s.key && i.status === 'undecided')) continue;
      add(s.key, s.label, `${s.label}: BELUM DIPUTUSKAN${s.assumption ? ` (asumsi: ${s.assumption})` : ''}.`, 'assumption');
    }
    if (String(plan?.summary || '').trim().length < 20) {
      add('tujuan', 'Tujuan & pengguna', 'Tujuan kabur: ringkasan rencana kosong/terlalu umum (<20 karakter).', 'plan');
    }
    const divisions = Array.isArray(plan?.divisions) ? plan.divisions : [];
    const validDepartments = new Set(['engineering', 'research', 'design', 'ops', 'qa']);
    for (const division of divisions) {
      if (!validDepartments.has(String(division?.dept || '').toLowerCase())) {
        add('division', 'Divisi', `Divisi tidak dikenal: ${String(division?.dept || '(kosong)')}.`, 'structure');
      }
    }
    if (!divisions.some((division) => String(division?.dept || '').toLowerCase() === 'qa' && Array.isArray(division.tasks) && division.tasks.length)) {
      add('qa-division', 'Divisi QA', 'Rencana harus memiliki divisi QA dengan setidaknya satu tugas verifikasi read-only.', 'structure');
    }
    const tasks = divisions.flatMap((d) => (d.tasks || []).map((t) => ({ ...t, dept: String(d.dept || '').toLowerCase() })));
    const planIds = new Set();
    for (const task of tasks) {
      const id = String(task.id || '').trim().toLowerCase();
      if (!id || planIds.has(id)) add(`plan-id-${id || task.title}`, 'ID tugas rencana', `ID tugas rencana kosong atau duplikat: "${task.id || ''}".`, 'structure');
      planIds.add(id);
    }
    const dependencyGraph = new Map(tasks.map((task) => [String(task.id || '').toLowerCase(), (task.dependsOn || []).map((ref) => String(ref || '').toLowerCase())]));
    const visiting = new Set(); const visited = new Set(); let hasCycle = false;
    const visit = (id) => {
      if (visiting.has(id)) { hasCycle = true; return; }
      if (visited.has(id)) return;
      visiting.add(id);
      for (const dep of dependencyGraph.get(id) || []) {
        if (dep === id) add(`self-dependency-${id}`, 'Dependensi tugas', `Tugas "${id}" tidak boleh bergantung pada dirinya sendiri.`, 'structure');
        if (!dependencyGraph.has(dep)) add(`unknown-dependency-${id}-${dep}`, 'Dependensi tugas', `Dependensi "${dep}" bukan planId resmi pada tugas "${id}".`, 'structure');
        else visit(dep);
      }
      visiting.delete(id); visited.add(id);
    };
    for (const id of dependencyGraph.keys()) visit(id);
    if (hasCycle) add('dependency-cycle', 'Dependensi tugas', 'Dependensi rencana membentuk siklus.', 'structure');
    for (const warning of (Array.isArray(plan?.warnings) ? plan.warnings : [])) {
      add(`warning-${String(warning)}`, 'Peringatan rencana', `Peringatan belum ditangani: ${String(warning)}`, 'structure');
    }
    const activeRequirementIds = new Set(effectiveSpec.active.map((requirement) => requirement.id));
    if (!tasks.length) {
      add('deliverable', 'Deliverable / hasil akhir', 'Deliverable tidak jelas: rencana belum memuat satu pun tugas konkret.', 'plan');
    }
    for (const t of tasks) {
      if (!String(t.description || '').trim()) add('task-description', 'Isi tugas', `Tugas "${t.title}" tidak memiliki deskripsi kerja.`, 'structure');
      if (!String(t.doneCriteria || '').trim()) {
        add('deliverable', 'Deliverable / hasil akhir', `Deliverable tidak jelas: tugas "${t.title}" belum punya kriteria selesai.`, 'plan');
      }
      if (t.dept === 'qa' && Array.isArray(t.requirementIds) && t.requirementIds.length) {
        add('qa-requirement-mapping', 'Batas QA read-only', `Tugas QA "${t.title}" tidak boleh memakai requirementIds produksi; gunakan verificationIds.`, 'structure');
      } else if (t.dept !== 'qa' && (!Array.isArray(t.requirementIds) || !t.requirementIds.length)) {
        add('task-mapping', 'Pemetaan requirement tugas', `Tugas produksi "${t.title}" tidak mengacu pada requirement ID aktif dengan isi/kriteria yang memenuhinya.`, 'requirement');
      } else if (t.dept !== 'qa' && t.requirementIds.some((id) => !activeRequirementIds.has(id))) {
        add('task-mapping', 'Pemetaan requirement tugas', `Tugas "${t.title}" memuat requirement ID yang bukan bagian currentSpec aktif.`, 'requirement');
      }
      if (t.dept === 'qa' && (t.verificationIds || []).some((id) => !activeRequirementIds.has(id))) {
        add('qa-verification-mapping', 'Pemetaan verifikasi QA', `Tugas QA "${t.title}" memuat verificationIds yang bukan bagian currentSpec aktif.`, 'structure');
      }
      if (Number(t.specVersion) !== Number(effectiveSpec.version)) {
        add('task-version', 'Versi spesifikasi tugas', `Tugas "${t.title}" memakai spec v${Number(t.specVersion) || 0}, bukan v${effectiveSpec.version}.`, 'stale');
      }
    }
    const maxDiv = 4;
    if (divisions.length > maxDiv) {
      add('tim', 'Tim', `Tim tidak sesuai kebutuhan: ${divisions.length} divisi terlibat (maksimal ${maxDiv} untuk tim kecil lintas divisi).`, 'plan');
    }
    const revisionAudit = this.auditFinalSpecification(project, plan);
    for (const miss of revisionAudit.missing) add('requirement-' + miss.id, 'Requirement aktif', `${miss.reason} Butir: “${miss.requirement.slice(0, 180)}”`, 'requirement');
    return {
      reviewer: 'aegis',
      at: Date.now(),
      approved: shortfalls.length === 0,
      shortfalls,
      checkedItems: items.length,
      specUndecided: (spec?.undecided || []).slice(0, 20),
      uncoveredRequirements: revisionAudit.uncoveredRequirements,
      revisionAudit: { included: revisionAudit.included, total: revisionAudit.total, requirements: revisionAudit.results, missing: revisionAudit.uncoveredRequirements },
      specVersion: effectiveSpec.version,
      specHash: effectiveSpec.hash,
    };
  }


  normalizeProjectPlan(parsed, project) {
    const p = parsed && typeof parsed === 'object' ? parsed : {};
    const depts = new Set(['engineering','research','design','ops','qa']);
    const divisions = Array.isArray(p.divisions) ? p.divisions : [];
    const normDivs = [];
    const planWarnings = (Array.isArray(p.warnings) ? p.warnings : []).map((warning) => String(warning || '').trim()).filter(Boolean);
    for (const d of divisions) {
      const dept = String(d?.dept || '').toLowerCase().trim();
      if (!depts.has(dept)) {
        planWarnings.push(`Divisi tidak valid atau tidak dikenal: "${String(d?.dept || '').trim() || '(kosong)'}".`);
        continue;
      }
      const tasks = Array.isArray(d.tasks) ? d.tasks : [];
      const normTasks = tasks.slice(0, 12).map((t) => ({
        id: String(t?.id || t?.index || '').trim().slice(0, 20),
        title: String(t?.title || '').trim().slice(0, 140),
        description: String(t?.description || '').trim().slice(0, 2000),
        dependsOn: Array.isArray(t?.dependsOn) ? t.dependsOn.map((x)=>String(x||'').trim()).filter(Boolean).slice(0,5) : [],
        doneCriteria: String(t?.doneCriteria || '').trim().slice(0, 400),
        specVersion: Number(t?.specVersion) || Number(project?.currentSpecVersion) || 1,
        requirementIds: dept === 'qa' ? [] : (Array.isArray(t?.requirementIds) ? [...new Set(t.requirementIds.map((x) => String(x || '').trim()).filter(Boolean))] : []),
        verificationIds: dept === 'qa' && Array.isArray(t?.verificationIds) ? [...new Set(t.verificationIds.map((x) => String(x || '').trim()).filter(Boolean))] : [],
        ...(t?.ownerId || t?.owner ? { ownerId: String(t.ownerId || t.owner || '').trim().slice(0, 40) } : {}),
      })).filter((t) => t.title);
      if (!normTasks.length) continue;
      normDivs.push({
        dept,
        goal: String(d?.goal || '').trim().slice(0, 300),
        tasks: normTasks,
      });
    }
    // Jika LLM tidak memberi divisi valid, buat default minimal berbasis heuristik.
    let finalDivs = normDivs;
    if (!finalDivs.length) {
      const text = `${project.title} ${project.prompt}`.toLowerCase();
      const guess = [];
      if (/(kode|api|bug|fitur|app|website|sistem|script|bot)/.test(text)) guess.push('engineering');
      if (/(riset|analisis|banding|data|sumber)/.test(text)) guess.push('research');
      if (/(desain|ui|ux|logo|tampilan)/.test(text)) guess.push('design');
      if (/(deploy|server|ops|install|konfigurasi)/.test(text)) guess.push('ops');
      guess.push('qa');
      const fallbackDepartments = [...new Set(guess.filter((dept) => dept !== 'qa'))].slice(0, 3).concat('qa');
      finalDivs = fallbackDepartments.map((dept) => ({
        dept,
        goal: dept === 'qa' ? 'Memverifikasi hasil akhir.' : `Mengerjakan bagian ${dept} sesuai kebutuhan proyek.`,
        tasks: [{ title: `[${dept}] Kerjakan bagian utama ${project.title}`, description: `Konteks: ${String(project.prompt).slice(0,800)}\nTujuan: hasilkan deliverable ${dept} yang konkret.\nLangkah: analisis kebutuhan, kerjakan bagian inti, serahkan hasil terstruktur.\nKriteria selesai: hasil bisa dipakai dan diverifikasi.`, dependsOn: [], doneCriteria: 'Deliverable konkret dan jelas.' }]
      }));
    }
    // Pastikan setiap task punya ID stabil (T1, T2, ...) untuk dependensi.
    let autoIdx = 0;
    const seenIds = new Set();
    for (const d of finalDivs) {
      for (const t of d.tasks) {
        autoIdx += 1;
        let id = String(t.id || '').trim();
        if (!id) id = 'T' + autoIdx;
        else if (seenIds.has(id.toLowerCase())) {
          planWarnings.push(`ID tugas rencana duplikat: "${id}".`);
          id = 'T' + autoIdx;
        }
        t.id = id;
        seenIds.add(id.toLowerCase());
      }
    }
    // Validasi dependensi tak dikenal sejak tahap rencana (jangan diam-diam diabaikan).
    const knownRefs = new Set();
    for (const d of finalDivs) {
      for (const t of d.tasks) {
        knownRefs.add(String(t.id || '').toLowerCase());
      }
    }
    for (const d of finalDivs) {
      for (const t of d.tasks) {
        for (const ref of t.dependsOn || []) {
          const normalizedRef = String(ref).trim().toLowerCase();
          if (!knownRefs.has(normalizedRef)) {
            planWarnings.push(`Dependensi bukan planId resmi pada "${t.title}" (${t.id}): "${ref}"`);
          } else if (normalizedRef === String(t.id).toLowerCase()) {
            planWarnings.push(`Self-dependency pada "${t.title}" (${t.id}).`);
          }
        }
      }
    }

    const graph = new Map(finalDivs.flatMap((division) => division.tasks.map((task) => [String(task.id).toLowerCase(), (task.dependsOn || []).map((ref) => String(ref).toLowerCase())])));
    const visiting = new Set(); const visited = new Set(); let hasCycle = false;
    const visit = (id) => {
      if (visiting.has(id)) { hasCycle = true; return; }
      if (visited.has(id)) return;
      visiting.add(id);
      for (const dep of graph.get(id) || []) if (graph.has(dep)) visit(dep);
      visiting.delete(id); visited.add(id);
    };
    for (const id of graph.keys()) visit(id);
    if (hasCycle) planWarnings.push('Siklus dependensi terdeteksi pada planId resmi.');

    const checklist = this.buildProjectChecklist(project, p);
    const spec = this.buildFinalSpecification(project);
    const activeRequirements = spec.active;
    for (const division of finalDivs) for (const task of division.tasks) {
      const taskTokens = new Set(this.requirementSignals(`${task.title} ${task.description} ${task.doneCriteria}`));
      const semanticIds = activeRequirements.filter((requirement) => {
        const tokens = this.requirementSignals(requirement.text);
        const overlap = tokens.filter((token) => taskTokens.has(token)).length;
        return tokens.length > 0 && overlap >= Math.min(2, tokens.length);
      }).map((requirement) => requirement.id);
      if (division.dept === 'qa') {
        task.requirementIds = [];
        if (!task.verificationIds.length) task.verificationIds = semanticIds;
      } else if (!task.requirementIds.length) task.requirementIds = semanticIds;
      task.specVersion = spec.version;
    }
    const undecided = checklist.items.filter((i) => i.status === 'undecided');
    const llmQuestions = Array.isArray(p.questions) ? p.questions.map((x)=>String(x||'').trim()).filter(Boolean) : [];
    // Pertanyaan checklist digabung & dibatasi (maks 6): item cabang jenis
    // proyek + data/backend/keamanan/publikasi didahulukan agar tidak
    // tenggelam oleh item inti yang generik.
    const prio = ['pembayaran', 'admin', 'hosting', 'form', 'engine', 'aset-game', 'save', 'platform-rilis', 'data', 'backend', 'keamanan', 'publikasi', 'aset', 'platform'];
    const ordered = [...undecided].sort((a, b) => {
      const ia = prio.indexOf(a.key); const ib = prio.indexOf(b.key);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    const questions = [...new Set([...ordered.map((i) => i.question), ...llmQuestions])].slice(0, 6);
    const llmAssumptions = Array.isArray(p.assumptions) ? p.assumptions.map((x)=>String(x||'').trim()).filter(Boolean) : [];
    const assumptions = [...new Set([...llmAssumptions, ...undecided.map((i) => `[${i.label}] ${i.assumption}`)])].slice(0, 16);
    const order = Array.isArray(p.order) ? p.order.map((x)=>String(x||'').trim()).filter(Boolean).slice(0,10) : [];
    const risks = Array.isArray(p.risks) ? p.risks.map((x)=>String(x||'').trim()).filter(Boolean).slice(0,8) : [];
    return {
      summary: String(p.summary || project.title).trim().slice(0, 800),
      questions,
      assumptions,
      divisions: finalDivs,
      order,
      risks,
      warnings: [...new Set(planWarnings)].slice(0, 20),
      checklist,
      askConfirmation: true,
      agreement: String(p.agreement || 'Mohon konfirmasi rencana ini sebelum tugas dibagi.').trim().slice(0, 800),
    };
  }

  renderProjectPlanText(project, plan) {
    const lines = [];
    lines.push(`# Rencana Proyek: ${project.title}`);
    lines.push('');
    lines.push(`Versi rencana: v${Number(plan.version) || 1} | Dibuat: ${plan.generatedAt ? new Date(plan.generatedAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB' : '-'} | Revisi masuk: ${Number(plan.revisionCount) || 0}`);
    lines.push(`Spesifikasi acuan: v${Number(plan.specVersion) || 0} | hash ${String(plan.specHash || '-').slice(0, 16)}`);
    lines.push(`Ringkasan: ${plan.summary || '-'}`);
    if (plan.assumptions?.length) { lines.push(''); lines.push('Asumsi:'); plan.assumptions.forEach((a)=>lines.push(`- ${a}`)); }
    if (plan.questions?.length) { lines.push(''); lines.push('Pertanyaan/cek cepat (digabung):'); plan.questions.forEach((q)=>lines.push(`- ${q}`)); }
    if (plan.checklist?.items?.length) {
      lines.push(''); lines.push(`Checklist Nova (jenis proyek: ${plan.checklist.type}):`);
      const label = { included: 'TERMASUK', excluded: 'TIDAK TERMASUK', not_applicable: 'TIDAK BERLAKU', undecided: 'BELUM DIPUTUSKAN', assumed: 'DISETUJUI VIA ASUMSI' };
      for (const i of plan.checklist.items) {
        lines.push(`- [${label[i.status] || i.status}] ${i.label}${i.note ? ': ' + i.note : i.reason ? ': ' + i.reason : ''}`);
        if (i.status === 'undecided' && i.assumption) lines.push(`  Asumsi bila disetujui: ${i.assumption}`);
      }
      const und = plan.checklist.items.filter((i) => i.status === 'undecided');
      if (und.length) lines.push(`Ada ${und.length} item BELUM DIPUTUSKAN: tugas divisi hanya dibuat setelah item dijawab atau asumsinya disetujui (acceptAssumptions).`);
    }
    lines.push(''); lines.push('Pembagian tugas per divisi:');
    for (const d of plan.divisions || []) {
      lines.push(`- ${d.dept.toUpperCase()}: ${d.goal || '-'}`);
      for (const t of d.tasks || []) {
        lines.push(`  - ${t.id ? '[' + t.id + '] ' : ''}${t.title}`);
        if (t.doneCriteria) lines.push(`    Kriteria selesai: ${t.doneCriteria}`);
        if (t.dependsOn?.length) lines.push(`    Ketergantungan: ${t.dependsOn.join(', ')}`);
      }
    }
    if (plan.team) {
      const tm = plan.team;
      lines.push('');
      lines.push(`TIM KECIL PROYEK (${tm.ready ? 'SIAP JALAN' : 'DITAHAN'}): hanya agen yang punya bagian pekerjaan yang dipakai.`);
      lines.push(`- Kepala divisi (jalur sinkronisasi): ${(tm.heads || []).map((h) => `${h.name} (${h.dept})`).join(', ') || '-'}`);
      lines.push(`- Anggota terpilih (${(tm.members || []).length}): ${(tm.members || []).map((m) => `${m.name} [${m.dept}] ← ${(m.parts || []).join(', ')}`).join(' | ') || '-'}`);
      lines.push(`- Agen lain TIDAK dipanggil modelnya (hemat token).`);
      const ownerless = tm.ownerless || [];
      if (ownerless.length) {
        lines.push(`- BAGIAN TANPA PEMILIK (${ownerless.length}) — tim BELUM BOLEH JALAN:`);
        for (const o of ownerless) lines.push(`  - [${o.id}] ${o.title} (${o.dept}): ${o.reason}`);
        for (const p of (tm.proposals || [])) lines.push(`  - Usul: ${p.message}`);
      }
    }
    if (plan.order?.length) { lines.push(''); lines.push('Urutan:'); plan.order.forEach((o,i)=>lines.push(`${i+1}. ${o}`)); }
    if (plan.risks?.length) { lines.push(''); lines.push('Risiko:'); plan.risks.forEach((r)=>lines.push(`- ${r}`)); }
    if (plan.warnings?.length) { lines.push(''); lines.push('Peringatan dependensi (tidak dikenal, akan diabaikan):'); plan.warnings.forEach((w)=>lines.push(`- ${w}`)); }
    if (plan.sharedSpecText) { lines.push(''); lines.push(plan.sharedSpecText); }
    const audit = plan.qaReview?.revisionAudit;
    if (audit) {
      lines.push('');
      lines.push(`Audit revisi: ${audit.included}/${audit.total} butir aktif tercakup.`);
      for (const req of (audit.requirements || [])) lines.push(`- [${req.included ? 'MASUK' : 'BELUM MASUK'}] ${req.revision ? `Revisi #${req.revision}` : 'Brief awal'} · ${req.id}: ${req.requirement}${req.reason ? ` — ${req.reason}` : ''}`);
    }
    if (plan.planDiff?.oldText) {
      lines.push(''); lines.push('Diff rencana lama → baru:');
      lines.push(`- Lama: ${String(plan.planDiff.oldText).split('\n').find((x) => /^Ringkasan:/.test(x)) || '(ringkasan lama)'}`);
      lines.push(`+ Baru: Ringkasan: ${plan.summary || '-'}`);
    }
    if (plan.qaReview) {
      lines.push('');
      if (plan.qaReview.approved) {
        lines.push('Gerbang QA rencana (Aegis): LOLOS — rencana sesuai checklist; tugas divisi boleh dibuat setelah konfirmasi user.');
      } else {
        lines.push(`Gerbang QA rencana (Aegis): DITOLAK — ${plan.qaReview.shortfalls.length} kekurangan (dikembalikan ke Nova di proyek yang sama; tugas divisi BELUM dibuat):`);
        for (const s of plan.qaReview.shortfalls) lines.push(`- ${s.label}: ${s.reason}`);
      }
    }
    lines.push(''); lines.push(`Kesepakatan: ${plan.agreement || 'Perlu konfirmasi user.'}`);
    lines.push('Status: MENUNGGU KONFIRMASI USER (belum ada tugas divisi dibuat).');
    return lines.join('\n');
  }

  async confirmProject(projectId, body = {}) {
    const key = String(projectId || '');
    const previous = this._projectConfirmLocks.get(key) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => { release = resolve; });
    const lockEntry = previous.then(() => current);
    this._projectConfirmLocks.set(key, lockEntry);
    await previous;
    try {
      return await this._confirmProjectLocked(projectId, body);
    } finally {
      release();
      if (this._projectConfirmLocks.get(key) === lockEntry) this._projectConfirmLocks.delete(key);
    }
  }

  async _confirmProjectLocked(projectId, body = {}) {
    const project = (this.store.get().projects || []).find((p) => p.id === projectId);
    if (!project) throw new Error('Proyek tidak ditemukan.');
    const feedback = String(body.feedback || '').trim();
    const confirm = body.confirm === true;

    if (confirm && feedback) {
      const revisionIntent = /\b(ganti|hapus|tambah|perjelas|menjadi|dengan)\b/i.test(feedback);
      const explicitApproval = /\b(setuju|lanjut|confirm|konfirmasi|approve)\b/i.test(feedback);
      if (revisionIntent && !explicitApproval) {
        const error = new Error('Feedback berisi arah revisi yang ambigu; gunakan endpoint revisi atau kirim konfirmasi eksplisit tanpa feedback.');
        error.statusCode = 409;
        throw error;
      }
    }

    if (!confirm) {
      // Revisions are allowed before confirmation and while execution is
      // underway. Existing tasks remain; only stale/uncertain work is paused.
      if (!['waiting_confirm', 'executing', 'stuck'].includes(project.status)) {
        throw new Error(`Feedback/replan ditolak: proyek berstatus "${project.status}".`);
      }
      if (feedback) {
        const sequence = (Array.isArray(project.revisions) ? project.revisions.length : (Array.isArray(project.feedback) ? project.feedback.length : 0)) + 1;
        const revision = ProjectSpec.createRevision(sequence, feedback);
        const nextSpecVersion = Math.max(1, Number(project.currentSpecVersion) || Number(project.plan?.specVersion) || 1) + 1;
        this.store.update((st) => {
          const p = (st.projects || []).find((x) => x.id === projectId);
          if (!p) return;
          p.originalBrief = String(p.originalBrief || p.prompt || '');
          p.revisions = [...(Array.isArray(p.revisions) ? p.revisions : (p.feedback || []).map((raw, index) => ProjectSpec.createRevision(index + 1, raw))), revision];
          p.feedback = [...(p.feedback || []), feedback];
          p.currentSpecVersion = nextSpecVersion;
          p.currentSpec = ProjectSpec.buildCurrentSpec(p.originalBrief, p.revisions, nextSpecVersion);
          p.confirmedAt = null;
          p.confirmedSpecVersion = null;
          p.status = 'planning';
          const activeIds = new Set(p.currentSpec.requirements.filter((item) => item.status === 'active').map((item) => item.id));
          const existingTasks = (st.tasks || []).filter((task) => task.projectId === projectId && !task.archivedAt);
          for (const task of existingTasks) {
            if (['done', 'completed', 'failed', 'cancelled', 'archived', 'escalated'].includes(String(task.status || '').toLowerCase())) continue;
            const mapped = Array.isArray(task.requirementIds) ? task.requirementIds : [];
            if (!mapped.length || mapped.some((id) => !activeIds.has(id))) {
              task.status = 'stale';
              task.staleAt = Date.now();
              task.blockedReason = `Menunggu rekonsiliasi dengan currentSpec v${nextSpecVersion}.`;
            } else {
              task.specVersion = nextSpecVersion;
            }
          }
          p.updatedAt = Date.now();
        });
        this.store.activity(`Masukan proyek diterima, Nova menyusun ulang rencana: "${project.title}"`, 'task', 'nova');
        this.broadcast('projects', null);
        await this.planProject(projectId, feedback);
        return this.store.get().projects.find((p) => p.id === projectId);
      }
      throw new Error('Konfirmasi belum diberikan. Kirim confirm=true untuk menyetujui, atau kirim feedback untuk revisi rencana.');
    }

    if (project.status === 'approved' || project.status === 'executing' || project.status === 'done') {
      return project; // idempotent
    }
    const plan = project.plan;
    if (!plan || !Array.isArray(plan.divisions) || !plan.divisions.length) {
      throw new Error('Rencana belum siap. Tunggu Nova menyusun rencana.');
    }
    const currentSpec = this.buildFinalSpecification(project);
    if (Number(plan.specVersion) !== Number(currentSpec.version) || String(plan.specHash || '') !== String(currentSpec.hash || '')) {
      throw new Error('Konfirmasi ditolak: rencana stale terhadap currentSpec. Nova harus menyusun ulang rencana pada proyek yang sama.');
    }
    if (body.specVersion !== undefined && Number(body.specVersion) !== Number(currentSpec.version)) {
      throw new Error('Konfirmasi ditolak: versi spesifikasi pada tindakan pengguna sudah lama. Muat ulang rencana terbaru.');
    }
    if (body.specHash !== undefined && String(body.specHash) !== String(currentSpec.hash)) {
      throw new Error('Konfirmasi ditolak: hash spesifikasi pada tindakan pengguna sudah lama. Muat ulang rencana terbaru.');
    }
    // Gerbang checklist: item belum diputuskan menghalangi pembagian tugas
    // kecuali pengguna menyetujui asumsinya secara eksplisit.
    const undecided = this.checklistUndecided(plan);
    if (undecided.length && body.acceptAssumptions !== true) {
      throw new Error(
        `Checklist Nova: ${undecided.length} item belum diputuskan (${undecided.map((i) => i.label).join(', ')}). ` +
        'Jawab lewat feedback, atau setujui asumsinya dengan acceptAssumptions=true. Tugas divisi belum dibuat.'
      );
    }
    // Gerbang QA rencana: rencana yang ditolak Aegis (kabur / shortfalls) TIDAK boleh
    // melahirkan tugas divisi kecuali pengguna menyetujui asumsinya secara eksplisit.
    // Always recompute: stored QA may predate a revision, plan edit, or stale audit.
    let planQa = this.qaReviewPlan(project, plan);
    if (planQa.revisionAudit?.missing?.length) {
      this.store.update((st) => {
        const p = (st.projects || []).find((x) => x.id === projectId);
        if (p) { p.planQa = planQa; if (p.plan) p.plan.qaReview = planQa; p.updatedAt = Date.now(); }
      });
      const absent = planQa.revisionAudit.missing.map((x) => `${x.revision ? `Revisi #${x.revision}` : 'Brief awal'} [${x.id}]: ${x.requirement}`).join(' | ');
      throw new Error(`Konfirmasi diblokir: ada requirement aktif yang belum tercakup dalam rencana (${absent}). Nova harus menyusun ulang rencana. Persetujuan asumsi tidak dapat melewati kekurangan requirement.`);
    }
    if (!planQa.approved) {
      if (body.acceptAssumptions !== true) {
        const kurang = (planQa.shortfalls || []).map((s) => `${s.label}: ${s.reason}`);
        throw new Error(
          `Rencana belum lolos QA rencana (Aegis): ${planQa.shortfalls.length} kekurangan — ${kurang.join(' | ')}. ` +
          'Rencana dikembalikan ke Nova di proyek yang sama; kirim feedback, atau setujui asumsi (acceptAssumptions=true). Tugas divisi belum dibuat.'
        );
      }
      const nonAssumptionShortfalls = (planQa.shortfalls || []).filter((item) => item.type !== 'assumption');
      if (nonAssumptionShortfalls.length) {
        throw new Error(`Persetujuan asumsi tidak dapat melewati kekurangan QA rencana: ${nonAssumptionShortfalls.map((item) => item.reason).join(' | ')}. Tugas divisi belum dibuat.`);
      }
      // Asumsi disetujui pengguna: tandai rencana lolos atas persetujuan user.
      planQa = { ...planQa, approvedByUser: true, approvedAt: Date.now() };
    }
    const checklistSummary = (plan.checklist?.items || [])
      .map((i) => `${i.label}=${i.status}${i.assumption ? ` (${i.assumption})` : ''}`).join('; ');
    const spec = plan.sharedSpec || this.store.get().projects.find((x) => x.id === projectId)?.sharedSpec || this.buildSharedSpec(project, plan, {});
    const specCompact = this.compactSharedSpec(spec);
    const specText = this.renderSharedSpecText(spec);

    // GERBANG TIM KECIL: setiap bagian pekerjaan WAJIB punya satu pemilik.
    // Ada bagian tanpa pemilik → tim BELUM BOLEH JALAN (tidak ada tugas dibuat),
    // kepala divisi terkait mengusulkan anggota untuk bagian itu.
    const teamNow = this.buildProjectTeam(project, plan, spec, this.store.get().projects.find((x) => x.id === projectId)?.team || null);
    if (teamNow.held) {
      this.store.update((st) => {
        const p = (st.projects || []).find((x) => x.id === projectId);
        if (p) { p.team = teamNow; if (p.plan) p.plan.team = teamNow; p.updatedAt = Date.now(); }
      });
      const usul = (teamNow.proposals || []).map((x) => x.message).join(' | ');
      const bagian = (teamNow.ownerless || []).map((o) => `[${o.id}] ${o.title} (${o.dept}): ${o.reason}`).join(' | ');
      this.addMessage('nova', 'agent', `Tim proyek "${project.title}" DITAHAN: ${teamNow.ownerless.length} bagian pekerjaan belum ada pemiliknya, jadi tim BELUM BOLEH JALAN dan tugas divisi belum dibuat.\n\nBagian tanpa pemilik: ${bagian}\n\nUsul anggota dari kepala divisi terkait: ${usul}\n\nTambahkan anggota lewat addTeamMember (pemicu "ownerless") lalu konfirmasi lagi.`, 'project_plan', null, null, { projectId: project.id });
      this.store.activity(`Tim DITAHAN: ${teamNow.ownerless.length} bagian tanpa pemilik, tugas divisi belum dibuat: "${project.title}"`, 'warn', 'nova');
      this.broadcast('projects', this.store.get().projects.find((x) => x.id === projectId));
      throw new Error(
        `Tim belum boleh jalan: ${teamNow.ownerless.length} bagian spesifikasi TANPA PEMILIK — ${bagian}. `
        + `Kepala divisi terkait wajib mengusulkan anggota untuk bagian itu (addTeamMember, pemicu "ownerless"). Tugas divisi belum dibuat.`
      );
    }
    const partById = new Map((teamNow.parts || []).map((x) => [x.id, x]));

    // Buat tugas detail untuk kepala divisi terkait saja (dari rencana). Tidak ada tugas sebelum ini.
    const created = [];
    const indexToId = new Map(); // only official planTaskId values
    const pendingDeps = []; // {id, dependsOnRefs, title}
    let planIndex = 0;
    for (const div of plan.divisions) {
      const dept = String(div.dept || '').toLowerCase();
      const depts = this.store.DEPARTMENTS || this.store.get().departments || {};
      if (!depts[dept]) continue;
      const tasks = Array.isArray(div.tasks) ? div.tasks : [];
      for (const t of tasks.slice(0, 12)) {
        planIndex += 1;
        const planId = String(t.id || t.index || ('T' + planIndex)).trim();
        const existingTask = (this.store.get().tasks || []).find((row) => row.projectId === projectId
          && Number(row.planVersion) === Number(plan.version) && String(row.planTaskId || '') === planId);
        if (existingTask) {
          created.push(existingTask.id);
          indexToId.set(planId.toLowerCase(), existingTask.id);
          continue;
        }
        const title = String(t.title || `[${dept}] ${project.title}`).slice(0, 160);
        const part = partById.get(planId) || null;
        const owner = part && part.ownerId ? (this.store.get().agents || []).find((a) => a.id === part.ownerId) : null;
        const task = await this.createTask({
          title,
          description: `[Proyek: ${project.title}]\nTujuan divisi: ${String(div.goal || '-')}\nID rencana: ${planId}\nPemilik bagian (satu pemilik): ${owner ? `${owner.name} (${owner.id}) — ${part.capability || 'umum'}` : '-'}\n\n${String(t.description || '').trim()}\n\nKriteria selesai: ${String(t.doneCriteria || '-')}\nKetergantungan: ${(t.dependsOn || []).join(', ') || '-'}\n\nRingkasan proyek: ${String(plan.summary || '').slice(0, 800)}\nChecklist disetujui (QA wajib memeriksa hasil terhadap ini): ${checklistSummary.slice(0, 1200)}\n\nSpesifikasi bersama (acuan tunggal semua divisi): ${specCompact.slice(0, 1800)}`,
          department: dept,
          parentId: null,
          projectId: projectId,
          specVersion: currentSpec.version,
          requirementIds: Array.isArray(t.requirementIds) ? t.requirementIds : [],
          verificationIds: Array.isArray(t.verificationIds) ? t.verificationIds : [],
          _planTaskId: planId,
          _planVersion: plan.version,
          pickAsMember: false, // ke kepala divisi (jalur sinkronisasi); eksekusi diteruskan ke pemilik bagian
          _bypassProjectIntake: true,
          _skipAutoRun: true,
        });
        if (task && task.id) {
          created.push(task.id);
          indexToId.set(planId.toLowerCase(), task.id);
          if (part) {
            this.store.update((st) => {
              const x = (st.tasks || []).find((z) => z.id === task.id);
              if (!x) return;
              x.teamPartId = part.id;
              x.teamOwnerId = part.ownerId || null;
              x.teamDept = dept;
            });
          }
          pendingDeps.push({ id: task.id, title, planId, dept, dependsOnRefs: Array.isArray(t.dependsOn) ? t.dependsOn.map((x)=>String(x||'').trim()).filter(Boolean) : [] });
        }
      }
    }

    // Resolusi dependsOn -> taskId + catat dependensi tak dikenal sebagai warning.
    const depMap = new Map(); // id -> [depIds]
    const depWarnings = [];
    for (const pdep of pendingDeps) {
      const ids = [];
      for (const ref of pdep.dependsOnRefs) {
        const key = String(ref).toLowerCase().trim();
        const depId = indexToId.get(key);
        if (depId && depId !== pdep.id) {
          ids.push(depId);
        } else if (!depId) {
          depWarnings.push(`Dependensi tak dikenal pada "${pdep.title}" (${pdep.planId}): "${ref}"`);
        }
      }
      depMap.set(pdep.id, [...new Set(ids)]);
    }
    // QA di proyek otomatis bergantung pada SEMUA tugas non-QA proyek itu:
    // QA read-only tidak boleh DONE/approved sebelum Engineering selesai & berbukti.
    const productionIds = pendingDeps.filter((x) => x.dept !== 'qa').map((x) => x.id);
    for (const pdep of pendingDeps) {
      if (pdep.dept === 'qa') {
        depMap.set(pdep.id, [...new Set([...(depMap.get(pdep.id) || []), ...productionIds])]);
      }
    }
    // deteksi siklus: DFS
    const cyclic = new Set();
    const visiting = new Set();
    const visited = new Set();
    const dfs = (id, stack) => {
      if (visited.has(id)) return false;
      if (visiting.has(id)) {
        // mark cycle nodes in stack
        const idx = stack.indexOf(id);
        if (idx >= 0) for (const n of stack.slice(idx)) cyclic.add(n);
        cyclic.add(id);
        return true;
      }
      visiting.add(id); stack.push(id);
      for (const dep of (depMap.get(id) || [])) dfs(dep, stack);
      stack.pop(); visiting.delete(id); visited.add(id);
      return false;
    };
    for (const id of depMap.keys()) dfs(id, []);
    // Terapkan ke task: jika siklus, catat dan abaikan dependensi siklik.
    this.store.update((st) => {
      for (const pdep of pendingDeps) {
        const t = (st.tasks || []).find((x) => x.id === pdep.id);
        if (!t) continue;
        let depIds = depMap.get(pdep.id) || [];
        let cycleNote = '';
        if (depIds.some((d) => cyclic.has(d) && cyclic.has(pdep.id))) {
          // buang edge yang terlibat siklus
          depIds = depIds.filter((d) => !(cyclic.has(d) && cyclic.has(pdep.id)));
          cycleNote = 'Siklus ketergantungan terdeteksi; dependensi siklik diabaikan.';
        }
        t.dependsOnTaskIds = depIds;
        t.dependsOnTitles = pdep.dependsOnRefs;
        t.planTaskId = pdep.planId || null;
        if (depIds.length > 0) {
          t.status = 'blocked';
          t.blockedReason = `Menunggu tugas selesai: ${depIds.join(', ')}`;
          t.blockedBy = depIds;
        }
        if (cycleNote) t.result = ((t.result || '') + '\n[' + cycleNote + ']').trim();
        const unknownForTask = depWarnings.filter((w) => w.includes(`"${pdep.title}"`));
        if (unknownForTask.length) {
          t.depWarning = unknownForTask.join(' | ');
          t.result = ((t.result || '') + '\n[Peringatan dependensi] ' + t.depWarning).trim();
        }
      }
      const p = (st.projects || []).find((x) => x.id === projectId);
      if (p) {
        p.warnings = [...new Set([...(p.warnings || []), ...(Array.isArray(plan.warnings) ? plan.warnings : []), ...depWarnings])].slice(-30);
        if (depWarnings.length) {
          p.planText = String(p.planText || '') + '\n\n[PERINGATAN DEPENDENSI]\n- ' + depWarnings.join('\n- ');
        }
      }
    });

    this.store.update((st) => {
      const p = (st.projects || []).find((x) => x.id === projectId);
      if (!p) return;
      const latestSpec = this.buildFinalSpecification(p);
      if (Number(latestSpec.version) !== Number(currentSpec.version) || String(latestSpec.hash) !== String(currentSpec.hash)
        || Number(p.plan?.version) !== Number(plan.version) || String(p.plan?.specHash || '') !== String(currentSpec.hash)) {
        throw new Error('Konfirmasi dibatalkan: spesifikasi/rencana berubah selama proses confirm. Tidak ada status konfirmasi yang ditulis.');
      }
      if (undecided.length) {
        for (const item of (p.plan?.checklist?.items || [])) if (item.status === 'undecided') item.status = 'assumed';
        p.checklistApprovedAt = Date.now();
      }
      if (planQa.approvedByUser) {
        p.planQa = planQa;
        if (p.plan) p.plan.qaReview = planQa;
      }
      p.status = created.length ? 'executing' : 'approved';
      p.confirmedAt = Date.now();
      p.confirmedSpecVersion = currentSpec.version;
      p.confirmedSpecHash = currentSpec.hash;
      p.updatedAt = Date.now();
      p.taskIds = [...new Set([...(p.taskIds || []), ...created])];
      p.sharedSpec = spec;
      p.sharedSpecText = specText;
      p.planQa = planQa;
      if (p.plan) { p.plan.sharedSpec = spec; p.plan.sharedSpecText = specText; p.plan.qaReview = planQa; }
      if (feedback) p.feedback = [...(p.feedback || []), feedback].slice(-10);
      p.planText = String(p.planText || '') + `\n\n[DIKONFIRMASI USER ${new Date().toLocaleString('id-ID')}] Tugas divisi dibuat: ${created.length}.${planQa.approvedByUser ? ' (Asumsi/spesifikasi bersama disetujui pengguna.)' : ''}`;
    });
    // Start only after the confirmed version/hash has been committed to state.
    const stAfter = this.store.get();
    if (stAfter.settings?.autoRun) {
      for (const id of created) {
        const t = (stAfter.tasks || []).find((x) => x.id === id);
        if (t && t.status === 'queued' && !this._running.has(t.id)) {
          this.processTask(t.id).catch((err) => console.error('[queue]', t.id, err.message));
        }
      }
    }
    this.store.activity(`Rencana proyek dikonfirmasi: "${project.title}" (${created.length} tugas divisi dibuat)`, 'task', 'nova');
    this.addMessage('nova', 'agent', `Rencana proyek "${project.title}" dikonfirmasi. Saya sudah membagikan ${created.length} tugas ke kepala divisi terkait. Tugas akan diteruskan ke anggota tim oleh kepala divisi.`, 'chat', null, null, { projectId: project.id });
    this.broadcast('projects', this.store.get().projects.find((p) => p.id === projectId));
    return this.store.get().projects.find((p) => p.id === projectId);
  }

  refreshBlockedTasks() {
    let changed = false;
    this.store.update((s) => {
      const tasks = s.tasks || [];
      // QA antre tidak boleh mulai sebelum Engineering proyeknya selesai & berbukti.
      for (const t of tasks) {
        if (t.status !== 'queued' || t.archivedAt || this.isPendingSpecReview(t, s)) continue;
        const qaBlock = this.qaDependencyBlocker(t);
        if (qaBlock) {
          t.status = 'blocked';
          t.blockedReason = qaBlock;
          t.blockedBy = (s.tasks || []).filter((x) => x.projectId === t.projectId && String(x.department || '').toLowerCase() !== 'qa' && !x.archivedAt).map((x) => x.id);
          changed = true;
        }
      }
      for (const t of tasks) {
        if (t.status !== 'blocked' || this.isPendingSpecReview(t, s)) continue;
        const deps = Array.isArray(t.dependsOnTaskIds) ? t.dependsOnTaskIds : [];
        if (!deps.length) {
          t.status = 'queued';
          t.blockedReason = null;
          t.blockedBy = [];
          changed = true;
          continue;
        }
        const depTasks = deps.map((id) => tasks.find((x) => x.id === id));
        const missing = deps.filter((id, i) => !depTasks[i]);
        const knownDeps = depTasks.filter(Boolean);
        // Gagal permanen: pendahulu failed/cancelled atau hilang. Tugas eskalasi BUKAN
        // kegagalan permanen — dependen ditahan (blocked) agar proyek bisa dilanjutkan
        // setelah tugas eskalasi diperbaiki/dijalankan ulang.
        const hardFailed = knownDeps.find((d) => ['failed', 'cancelled'].includes(d.status) && !d.quotaCancelled);
        const escalatedDeps = knownDeps.filter((d) => d.status === 'escalated');
        const quotaDeps = knownDeps.filter((d) => d.status === 'waiting_quota');
        const quotaCancelledDeps = knownDeps.filter((d) => d.status === 'failed' && d.quotaCancelled);
        if (hardFailed || missing.length) {
          const reason = hardFailed
            ? `Dibatalkan/gagal karena tugas pendahulu gagal: ${hardFailed.title || hardFailed.id} (${hardFailed.status}).`
            : `Dibatalkan karena tugas pendahulu tidak ditemukan: ${missing.join(', ')}.`;
          t.status = 'failed';
          t.result = reason;
          t.completedAt = Date.now();
          t.blockedReason = reason;
          changed = true;
          // lepaskan agen jika ada
          const a = (s.agents || []).find((x) => x.id === t.assignedTo);
          if (a && a.taskId === t.id) { a.status = 'idle'; a.taskId = null; a.thought = 'Tugas dibatalkan karena dependensi gagal/hilang.'; }
          continue;
        }
        if (escalatedDeps.length) {
          // Tahan dependen: menunggu perbaikan tugas eskalasi (bisa di-retry via UI/API).
          const names = escalatedDeps.map((d) => d.title || d.id).join(', ');
          const reason = `Menunggu perbaikan tugas eskalasi: ${names} (perbaiki/jalankan ulang lalu dependen terbuka otomatis)`;
          if (t.blockedReason !== reason) { t.blockedReason = reason; t.blockedBy = deps.slice(); changed = true; }
          continue;
        }
        if (quotaDeps.length || quotaCancelledDeps.length) {
          const names = [...quotaDeps, ...quotaCancelledDeps].map((d) => d.title || d.id).join(', ');
          const reason = quotaCancelledDeps.length && !quotaDeps.length
            ? `Menunggu tugas dijalankan ulang manual (retry kuota dibatalkan): ${names}`
            : `Menunggu kuota/reset model untuk tugas: ${names} (lanjut otomatis/manual)`;
          if (t.blockedReason !== reason) { t.blockedReason = reason; t.blockedBy = deps.slice(); changed = true; }
          continue;
        }
        const qaBlock = this.qaDependencyBlocker(t);
        const allDone = knownDeps.length === deps.length && knownDeps.every((d) => d.status === 'done');
        if (allDone && !qaBlock) {
          t.status = 'queued';
          t.blockedReason = null;
          t.blockedBy = [];
          changed = true;
        } else {
          const waiting = depTasks.filter((d) => d.status !== 'done').map((d) => d.title || d.id);
          const reason = qaBlock || `Menunggu tugas selesai: ${waiting.join(', ')}`;
          if (t.blockedReason !== reason) { t.blockedReason = reason; t.blockedBy = deps.slice(); changed = true; }
        }
      }
    }, { save: false });
    if (changed) {
      // Simpan sendiri secara eksplisit agar perubahan status blocked/queued/failed tidak hilang.
      if (typeof this.store.saveNow === 'function') this.store.saveNow();
      else this.store.save();
      this.broadcast('task', null);
      this.broadcast('agents', null);
      // auto-run tasks that became queued
      const st = this.store.get();
      if (st.settings?.autoRun) {
        for (const t of st.tasks || []) {
          if (t.status === 'queued' && !this.isPendingSpecReview(t, s) && !t.archivedAt && !this._running.has(t.id)) {
            this.processTask(t.id).catch((err) => console.error('[queue]', t.id, err.message));
          }
        }
      }
      // finalize any affected projects
      const pids = new Set((st.tasks || []).filter((t) => t.projectId).map((t) => t.projectId));
      for (const pid of pids) this.maybeFinalizeProject(pid);
      try { this.markStuckProjects(); } catch (e) { console.error('[stuck]', e.message); }
    }
  }

  maybeFinalizeProject(projectId) {
    if (!projectId) return;
    const s = this.store.get();
    const p = (s.projects || []).find((x) => x.id === projectId);
    if (!p || !['executing', 'approved', 'stuck'].includes(p.status)) return;
    const ids = new Set(Array.isArray(p.taskIds) ? p.taskIds : []);
    // Sertakan juga sub-tugas delegasi (anak dari task proyek) agar ringkasan menunggu semuanya.
    for (const t of s.tasks || []) {
      if (t.projectId === projectId) ids.add(t.id);
    }
    for (const t of s.tasks || []) {
      if (t.parentId && ids.has(t.parentId)) ids.add(t.id);
    }
    if (!ids.size) return;
    const tasks = [...ids].map((id) => (s.tasks || []).find((t) => t.id === id)).filter(Boolean);
    if (!tasks.length) return;
    const done = tasks.every((t) => ['done', 'failed', 'cancelled', 'escalated'].includes(t.status));
    if (!done) return;
    // Ringkasan akhir (model sekunder, hemat token) - Nova melaporkan.
    this.summarizeProject(projectId).catch((err) => console.error('[project] summary gagal:', err.message));
  }

  /**
   * Hentikan tugas yang sedang berjalan/menunggu tanpa proyek duplikat.
   * Riwayat, langkah tool, dan bukti lama TIDAK dihapus — disimpan ke t.history
   * agar revisi berikutnya tetap nyambung di tugas yang sama.
   */
  stopTask(taskId, note = '') {
    const cur = this.store.get().tasks.find((x) => x.id === taskId);
    if (!cur) return null;
    if (this.isPendingSpecReview(cur)) return cur;
    this._stopRequested = this._stopRequested || new Set();
    this._stopRequested.add(taskId);
    const reason = String(note || '').trim() || 'Dihentikan untuk revisi';
    this.store.update((s) => {
      const t = (s.tasks || []).find((x) => x.id === taskId);
      if (!t) return;
      t.history = [...(t.history || []), {
        at: Date.now(), fromStatus: t.status, note: reason,
        result: String(t.result || '').slice(0, 4000),
        steps: Array.isArray(t.steps) ? t.steps.slice(-20) : [],
        review: t.review || null,
      }].slice(-20);
      t.status = 'stopped_for_revision';
      t.stoppedAt = Date.now();
      t.stopNote = reason;
      t.result = `${String(t.result || '').trim()}\n\n[Dihentikan untuk revisi] ${reason}`.trim();
      t.completedAt = null;
      t.escalatedTo = null;
      const a = (s.agents || []).find((x) => x.id === t.assignedTo);
      if (a && a.taskId === t.id) { a.status = 'idle'; a.taskId = null; a.target = this.restTarget(a, s); a.thought = 'Tugas dihentikan untuk revisi.'; }
    });
    this.store.activity(`Tugas dihentikan untuk revisi: "${cur.title}"`, 'warn', cur.assignedTo || 'nova');
    this.broadcast('task', null);
    this.broadcast('agents', null);
    return this.store.get().tasks.find((x) => x.id === taskId) || cur;
  }

  /**
   * Revisi eskalasi/tugas di ID & proyek yang sama: steps/result lama tetap ada,
   * snapshot lama masuk history, lalu tugas kembali antre & diproses ulang.
   */
  reviseTask(taskId, note = '') {
    const cur = this.store.get().tasks.find((x) => x.id === taskId);
    if (!cur) return null;
    if (this.isPendingSpecReview(cur)) return cur;
    const feedback = String(note || '').trim() || 'Perbaiki sesuai catatan eskalasi.';
    if (this._stopRequested) this._stopRequested.delete(taskId);
    this.store.update((s) => {
      const t = (s.tasks || []).find((x) => x.id === taskId);
      if (!t) return;
      t.history = [...(t.history || []), {
        at: Date.now(), fromStatus: t.status, note: feedback,
        result: String(t.result || '').slice(0, 4000),
        steps: Array.isArray(t.steps) ? t.steps.slice(-20) : [],
        review: t.review || null,
      }].slice(-20);
      if (t.archivedAt) { t.archivedAt = null; t.archivedReason = null; }
      t.status = 'queued';
      t.description = `${t.description || ''}\n\n[Revisi eskalasi] ${feedback}`.trim();
      t.stoppedAt = null;
      t.stopNote = null;
      t.escalatedTo = null;
      t.escalatedAt = null;
      t.completedAt = null;
      t.review = null;
      t.reviewStartedAt = null;
      t.startedAt = null;
      t.blockedReason = null;
      t.blockedBy = [];
      t.resumeAfterRestart = false;
      t.needsUserDecision = false;
      t.decisionAt = null;
      t.decisionReason = null;
      const a = (s.agents || []).find((x) => x.id === t.assignedTo);
      if (a) {
        a.status = 'walking';
        a.taskId = t.id;
        a.thought = 'Mengerjakan revisi eskalasi.';
        a.target = { ...a.desk };
      }
    });
    this.store.activity(`Revisi eskalasi: "${cur.title}" (${cur.id}, proyek ${cur.projectId || '-'})`, 'info', cur.assignedTo || 'nova');
    this.addMessage(cur.assignedTo || 'nova', 'user', `[Revisi manual] ${feedback}`, 'task_feedback', null, taskId);
    this.reopenDependents(taskId);
    this.refreshBlockedTasks();
    if (this.store.get().settings?.autoRun) {
      this.processTask(taskId).catch((err) => console.error('[revise]', taskId, err.message));
    }
    this.broadcast('task', null);
    return this.store.get().tasks.find((x) => x.id === taskId) || cur;
  }

  /**
   * Buka kembali tugas dependen yang sebelumnya ikut gagal karena pendahulunya
   * gagal/eskalasi. Dipakai saat tugas pendahulu dijalankan ulang/direvisi agar
   * proyek bisa dilanjutkan tanpa mengulang dari awal. Rekursif: seluruh rantai
   * dependen yang ikut gagal dibuka kembali.
   */
  reopenDependents(taskId, depth = 0) {
    if (!taskId || depth > 6) return [];
    const reopened = [];
    this.store.update((s) => {
      for (const t of s.tasks || []) {
        if (t.archivedAt) continue;
        if (t.status !== 'failed') continue;
        const deps = Array.isArray(t.dependsOnTaskIds) ? t.dependsOnTaskIds : [];
        if (!deps.includes(taskId)) continue;
        const reason = String(t.blockedReason || t.result || '');
        if (!/pendahulu|dependensi|blocked/i.test(reason)) continue;
        t.status = 'blocked';
        t.result = '';
        t.completedAt = null;
        t.blockedReason = 'Menunggu tugas selesai (dibuka kembali setelah pendahulu dijalankan ulang)';
        reopened.push(t.id);
      }
    }, { save: false });
    if (reopened.length) {
      if (typeof this.store.saveNow === 'function') this.store.saveNow();
      else this.store.save();
      this.broadcast('task', null);
      // Buka juga rantai dependen di bawah tugas yang baru dibuka (proyek lanjut berurutan).
      for (const id of reopened) {
        const deeper = this.reopenDependents(id, depth + 1);
        for (const d of deeper) if (!reopened.includes(d)) reopened.push(d);
      }
      this.refreshBlockedTasks();
    }
    return reopened;
  }

  /**
   * Jaring pengaman: proyek yang semua tugas + sub-tugasnya sudah terminal
   * tidak boleh tertinggal berstatus executing tanpa ringkasan akhir.
   * Dipanggil berkala dari tick() (hemat: hanya proyek yang belum done).
   */
  finalizeTerminalProjects() {
    const s = this.store.get();
    for (const p of (s.projects || [])) {
      if (!p || !['executing', 'approved', 'stuck'].includes(p.status)) continue;
      if (this._summarizingProjects?.has(p.id)) continue;
      this.maybeFinalizeProject(p.id);
    }
  }

  /* ========================= Arsip tugas (bukan hapus) ========================= */
  static get FINAL_STATUSES() { return ['done', 'failed', 'cancelled', 'escalated']; }

  archiveTask(taskId, reason = 'manual') {
    const id = String(taskId || '').trim();
    if (!id) return null;
    let out = null;
    this.store.update((s) => {
      const t = (s.tasks || []).find((x) => x.id === id);
      if (!t) return;
      t.archivedAt = Date.now();
      t.archivedReason = String(reason || 'manual').slice(0, 40);
      out = t;
    });
    if (!out) return null;
    this.broadcast('task', null);
    this.store.activity(`Tugas diarsipkan: "${out.title}" (${out.archivedReason})`, 'info', out.assignedTo || 'nova');
    return out;
  }

  unarchiveTask(taskId) {
    const id = String(taskId || '').trim();
    if (!id) return null;
    let out = null;
    this.store.update((s) => {
      const t = (s.tasks || []).find((x) => x.id === id);
      if (!t) return;
      t.archivedAt = null;
      t.archivedReason = null;
      out = t;
    });
    if (!out) return null;
    this.broadcast('task', null);
    this.store.activity(`Tugas dibuka kembali dari arsip: "${out.title}"`, 'info', out.assignedTo || 'nova');
    return out;
  }

  /** Daftar tugas arsip (opsional filter pencarian teks). */
  listArchivedTasks(query = '') {
    const q = String(query || '').trim().toLowerCase();
    const all = (this.store.get().tasks || []).filter((t) => t.archivedAt);
    if (!q) return all;
    return all.filter((t) => `${t.title || ''}\n${t.description || ''}\n${t.result || ''}\n${t.department || ''}`
      .toLowerCase().includes(q));
  }

  /**
   * Arsip otomatis terjadwal: tugas final yang sudah lewat `autoArchiveFinalDays`
   * atau tugas apa pun yang umurnya > `autoArchiveMaxAgeDays` (default 30 hari).
   * Tidak menghapus apa pun; hanya menandai arsip.
   */
  autoArchiveTasks(now = Date.now()) {
    const s = this.store.get();
    const st = s.settings || {};
    if (st.autoArchive === false) return { archived: 0 };
    const finalDays = Math.max(1, Number(st.autoArchiveFinalDays) || 7);
    const maxAgeDays = Math.max(7, Number(st.autoArchiveMaxAgeDays) || 30);
    const finalCutoff = now - finalDays * 24 * 60 * 60 * 1000;
    const ageCutoff = now - maxAgeDays * 24 * 60 * 60 * 1000;
    const finals = AgentEngine.FINAL_STATUSES;
    const toArchive = [];
    for (const t of s.tasks || []) {
      if (t.archivedAt) continue;
      if (['in_progress', 'review', 'waiting_quota'].includes(t.status)) continue; // jangan ganggu tugas aktif/menunggu kuota
      const isFinal = finals.includes(t.status);
      const completedAt = Number(t.completedAt) || 0;
      const createdAt = Number(t.createdAt) || 0;
      if (isFinal && completedAt && completedAt < finalCutoff) {
        toArchive.push({ id: t.id, reason: 'auto_final' });
      } else if (createdAt && createdAt < ageCutoff) {
        toArchive.push({ id: t.id, reason: 'auto_age' });
      }
    }
    if (!toArchive.length) return { archived: 0 };
    const map = new Map(toArchive.map((x) => [x.id, x.reason]));
    let count = 0;
    this.store.update((st2) => {
      for (const t of st2.tasks || []) {
        const reason = map.get(t.id);
        if (!reason) continue;
        t.archivedAt = now;
        t.archivedReason = reason;
        count++;
      }
    });
    if (count) {
      this.broadcast('task', null);
      this.store.activity(`${count} tugas lama dipindahkan ke arsip otomatis (tidak dihapus; bisa dibuka lagi).`, 'info', 'nova');
    }
    return { archived: count };
  }

  async summarizeProject(projectId) {
    if (this._summarizingProjects?.has(projectId)) return;
    if (!this._summarizingProjects) this._summarizingProjects = new Set();
    const s0 = this.store.get();
    const p0 = (s0.projects || []).find((x) => x.id === projectId);
    if (!p0 || p0.status === 'done') return;
    this._summarizingProjects.add(projectId);
    try {
    const s = this.store.get();
    const p = (s.projects || []).find((x) => x.id === projectId);
    if (!p || p.status === 'done') return;
    // Sertakan sub-tugas delegasi (anak dari task proyek) agar hasilnya masuk ringkasan.
    const idSet = new Set(Array.isArray(p.taskIds) ? p.taskIds : []);
    for (const t of s.tasks || []) if (t.projectId === projectId) idSet.add(t.id);
    for (const t of s.tasks || []) if (t.parentId && idSet.has(t.parentId)) idSet.add(t.id);
    const tasks = [...idSet].map((id) => (s.tasks || []).find((t) => t.id === id)).filter(Boolean);
    const unfinished = tasks.filter((t) => !['done'].includes(t.status));
    const failed = tasks.filter((t) => ['failed', 'cancelled', 'escalated'].includes(t.status));
    const warnings = Array.isArray(p.warnings) ? p.warnings : [];
    const reasonOf = (t) => String(t.blockedReason || t.review?.note || t.result || '(tanpa keterangan)')
      .replace(/\s+/g, ' ').trim().slice(0, 300);
    const lines = tasks.map((t) => {
      const dep = (t.dependsOnTaskIds || []).length ? ` | dependsOn: ${t.dependsOnTaskIds.join(',')}` : '';
      const reason = t.blockedReason ? ` | catatan: ${t.blockedReason}` : '';
      const qa = t.review ? ` | QA: ${t.review.approved ? 'lolos' : 'ditolak'}${t.review.qaOffline ? ' (OFFLINE)' : ''}` : ' | QA: belum ada review';
      const warn = t.depWarning ? ` | peringatan: ${t.depWarning}` : '';
      return `- [${t.department}] ${t.title}: ${t.status}${dep}${reason}${qa}${warn}\n  Hasil: ${String(t.result || '(belum ada)').slice(0, 500)}`;
    }).join('\n');
    const failureLines = failed.length
      ? failed.map((t) => `- ${t.title} [${t.status}${t.escalatedTo ? ` -> ${t.escalatedTo}` : ''}]: ${reasonOf(t)}`).join('\n')
      : '- (tidak ada tugas gagal/eskalasi)';
    const statusLine = unfinished.length
      ? `Status akhir: BELUM SEPENUHNYA SELESAI (${failed.length} gagal/eskalasi, ${unfinished.length - failed.length} belum selesai). `
      : 'Status akhir: SEMUA TUGAS SELESAI. ';
    const failureBlock = failed.length
      ? `\n\nTugas GAGAL/ESKALASI (${failed.length}):\n${failureLines}\n\nLangkah lanjut: perbaiki tugas di atas lewat tombol "Jalankan ulang"/"Revisi" di papan tugas; tugas yang bergantung padanya akan terbuka otomatis setelah pendahulu selesai.`
      : '';
    // Verifikasi checklist yang disetujui terhadap bukti tugas.
    const checklistItems = p.plan?.checklist?.items || [];
    const evidence = tasks.map((t) => `${t.title} ${t.result || ''}`).join(' ').toLowerCase();
    const checklistLines = checklistItems.map((i) => {
      if (i.status === 'excluded' || i.status === 'not_applicable') return `- [${i.status === 'excluded' ? 'TIDAK TERMASUK' : 'TIDAK BERLAKU'}] ${i.label}${i.reason ? ': ' + i.reason : ''}`;
      const keyword = i.label.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3)[0] || i.key;
      const terbukti = evidence.includes(keyword) || evidence.includes(i.key);
      return `- [${i.status === 'assumed' ? 'ASUMSI DISETUJUI' : 'TERMASUK'}] ${i.label}: ${terbukti && !unfinished.length ? 'terbukti di hasil tugas' : 'BELUM TERBUKTI di hasil tugas — perlu verifikasi manual'}${i.assumption ? ` (asumsi: ${i.assumption})` : ''}`;
    });
    const checklistBlock = checklistLines.length ? `\n\nVerifikasi checklist Nova:\n${checklistLines.join('\n')}` : '';
    let report = `Ringkasan proyek "${p.title}"\n${statusLine}\n\nPeringatan:\n${warnings.length ? '- ' + warnings.join('\n- ') : '- (tidak ada)'}\n\nTugas:\n${lines}${checklistBlock}${failureBlock}`;
    try {
      const raw = await this.llm.chat([
        { role: 'system', content: 'Kamu Nova, Project Lead. Buat laporan akhir proyek singkat, jujur, dalam Bahasa Indonesia. Wajib sebut: (1) yang selesai, (2) yang GAGAL/BELUM SELESAI dengan label jelas, (3) peringatan dependensi/risiko, (4) langkah lanjut. Jangan mengaku selesai bila ada tugas gagal/belum selesai. Maks 280 kata.' },
        { role: 'user', content: `Proyek: ${p.title}\nRencana:\n${String(p.planText || '').slice(0, 1200)}\nPeringatan:\n${warnings.join('\n') || '-'}\n\nTugas gagal/belum selesai:\n${unfinished.map((t)=>`- ${t.title} [${t.status}] ${t.blockedReason||t.result||''}`).join('\n') || '- tidak ada'}\n\nHasil tugas:\n${lines.slice(0, 3200)}` },
      ], { model: this.secondaryModel(), temperature: 0.2, timeoutMs: 60000, options: { num_predict: 500 } });
      if (String(raw || '').trim()) {
        report = `Status akhir: ${unfinished.length ? 'BELUM SEPENUHNYA SELESAI' : 'SELESAI'}\n${warnings.length ? 'Peringatan dependensi: ' + warnings.join(' | ') + '\n' : ''}${failed.length ? `Tugas gagal/eskalasi: ${failed.map((t) => `${t.title} [${t.status}]`).join('; ')}\n` : ''}\n${String(raw).trim()}${checklistBlock}${failureBlock}`;
      }
    } catch (err) {
      console.warn('[project] ringkasan LLM gagal, pakai ringkasan sederhana:', err.message);
    }
    this.store.update((st) => {
      const pr = (st.projects || []).find((x) => x.id === projectId);
      if (!pr) return;
      pr.status = 'done';
      pr.report = report;
      pr.finishedAt = Date.now();
      pr.updatedAt = Date.now();
      pr.outcome = failed.length ? 'partial_failed' : 'all_done';
      pr.failedTaskIds = failed.map((t) => t.id);
    });
    this.addMessage('nova', 'agent', `Laporan akhir proyek "${p.title}":\n\n${report}`, 'project_report', null, null, { projectId: p.id });
    this.store.activity(
      failed.length
        ? `Laporan akhir proyek terbit (${failed.length} tugas gagal/eskalasi): "${p.title}"`
        : `Laporan akhir proyek siap: "${p.title}"`,
      failed.length ? 'warn' : 'done',
      'nova'
    );
    this.broadcast('projects', this.store.get().projects.find((x) => x.id === projectId));
    } finally {
      this._summarizingProjects.delete(projectId);
    }
  }

  /* ========================= Prompt & tool helpers ========================= */
  get toolNames() {
    return new Set((this.tools.DEFINITIONS || []).map((t) => String(t.name).toLowerCase()));
  }

  /** Daftar tool yang benar-benar boleh dipakai agen ini berdasarkan departemennya. */
  toolDefsFor(agent) {
    return (this.tools.DEFINITIONS || []).filter((t) =>
      this.tools.allowedForAgent ? this.tools.allowedForAgent(t.name, { agentId: agent?.id }) : true
    );
  }

  skillPromptForAgent(agent, task = null) {
    const project = task?.projectId
      ? (this.store.get().projects || []).find((p) => p.id === task.projectId)
      : null;
    const spec = project?.sharedSpec || project?.plan?.sharedSpec || null;
    const skills = skillBundleForAgent(agent, { spec, task });
    if (!skills.length) return '';
    return `\n\nSKILL AGENT OFFICE (terpilih sesuai agen/tugas; ikuti spesifikasi bersama):\n${skills.map((sk, i) => `${i + 1}. ${sk.name}\n${sk.content}`).join('\n\n')}`;
  }

  memoryPromptForTask(agent, task) {
    if (!agent || !task) return '';
    const usable = (Array.isArray(agent.memory) ? agent.memory : []).filter((memory) =>
      (memory.scope === 'project' && !!task.projectId && String(memory.projectId) === String(task.projectId)) ||
      (memory.scope === 'global' && !!memory.promotedAt && !!memory.promotedBy && isSafeGlobalMemory(memory.text))
    );
    return usable.length
      ? 'Pelajaran dari scope project ini atau memori global prosedural yang lolos validator:\n' + usable.slice(-5).map((memory) => '- ' + memory.text).join('\n')
      : '';
  }

  rolePrompt(agent, task = null) {
    const s = this.store.get();
    const depts = this.store.DEPARTMENTS || s.departments || {};
    const deptInfo = depts[agent.department] || s.departments[agent.department] || { label: agent.department };
    const headId = (depts[agent.department] && depts[agent.department].headId) || (s.departments[agent.department] && s.departments[agent.department].headId);
    const isHead = !!(agent.isHead || headId === agent.id);
    const deptLabel = deptInfo.label || agent.department;

    const arahanDirektur = agent.id === 'nova' ? `
- PERAN DIREKTUR (khusus Nova): pahami maksud & tujuan pengguna terlebih dahulu — simpulkan inti kebutuhan, hasil yang diinginkan, batasan, dan asumsi wajar (jangan meminta klarifikasi; jika ambigu, tulis asumsi lalu lanjut). Rancang rencana kerja efektif & efisien (pecah jadi sub-tugas jelas, urutkan, hindari duplikasi). SAMPAIKAN & DELEGASIKAN pekerjaan ke KEPALA DIVISI terkait (engineering/research/design/ops/qa) menggunakan tool "delegate" (title, description berisi prompt/instruksi kerja detail: konteks, tujuan, langkah, keluaran/kriteria selesai, department). Hindari membagi langsung ke anggota divisi; kepala divisi yang akan mengoordinasikan & mendelegasikan ke timnya, lalu melaporkan hasil. Gunakan beberapa langkah tool bila perlu untuk beberapa divisi/sub-tugas. Setelah mendelegasikan, berikan "final": pemahamanmu, asumsi (jika ada), rencana kerja, dan daftar delegasi ke kepala divisi. Tugas sederhana lintas-fungsi yang dapat kamu selesaikan sendiri dengan cepat & tepat boleh dikerjakan langsung.` : '';

    const arahanKepalaDivisi = (isHead && agent.id !== 'nova') ? `
- PERAN KEPALA DIVISI (khusus ${agent.name}, ${deptLabel}): kamu menerima tugas yang disampaikan dari Direktur/pengguna untuk divisi ini. Pahami tujuan & kriteria selesai, susun rencana kerja singkat, lalu DELEGASIKAN sub-tugas ke ANGGOTA tim divisi ${deptLabel} menggunakan tool "delegate" (department "${agent.department}", title/description berisi instruksi kerja detail). Sistem akan meneruskan delegasi ke anggota tim (bukan kembali ke kepala). Kamu mengoordinasikan eksekusi, hindari duplikasi, dan setelah mendelegasikan berikan "final" yang merangkum: rencana, pembagian tugas ke anggota, ketergantungan, dan status/konsolidasi (tunggu/ikuti hasil sub-tugas bila relevan). Pekerjaan kecil yang tepat kamu selesaikan sendiri boleh dikerjakan langsung.` : '';

    const skills = (Array.isArray(s.skills) ? s.skills : []).filter((sk) => {
      if (!sk || sk.enabled === false || sk.scopeReviewRequired === true) return false;
      const departments = Array.isArray(sk.departments) ? sk.departments : [];
      const agents = Array.isArray(sk.agents) ? sk.agents : [];
      if (departments.length && !departments.includes(agent.department)) return false;
      if (agents.length && !agents.includes(agent.id)) return false;
      if (sk.scope === 'global') return true;
      if (sk.scope === 'division') return departments.length > 0;
      return sk.scope === 'project' && !!task?.projectId && String(sk.projectId || '') === String(task.projectId);
    });
    const blokSkill = skills.length
      ? `\n\nSKILL PROFESI (aktif untukmu, ikuti saat relevan):\n${skills.map((sk, i) => `${i + 1}. ${sk.name}${sk.description ? ` — ${sk.description}` : ''}\n${sk.content}`).join('\n\n')}`
      : '';
    const skillFondasi = this.skillPromptForAgent(agent, task);

    const peranJabatan = isHead ? ` (KEPALA DIVISI${agent.id === 'nova' ? ' / DIREKTUR' : ''})` : ' (anggota tim)';
    const toolDefs = this.toolDefsFor(agent);
    const deptRule = agent.department === 'engineering'
      ? '\n- IZIN EKSEKUSI: kamu satu-satunya divisi yang boleh menjalankan shell, menulis file, menjalankan server/tes, dan mengambil screenshot nyata via screenshot_url. Simpan bukti file/tes/screenshot di workspace dan sertakan path-nya di hasil akhir.'
      : agent.department === 'qa'
        ? '\n- IZIN QA (READ-ONLY): kamu TIDAK punya shell, write_file, generate_image, maupun screenshot_url. DILARANG menjalankan server atau tes sendiri. Periksa bukti yang sudah dibuat Engineering (file ada/berubah, output tes, file PNG screenshot nyata) memakai tool baca saja; TOLAK klaim tanpa bukti.'
        : '\n- IZIN EKSEKUSI: shell, write_file, dan screenshot_url hanya milik divisi Engineering. Jangan menjalankan server/tes/screenshot sendiri; minta/delegasikan ke Engineering bila bukti eksekusi diperlukan.';
    return `Kamu adalah ${agent.name}, ${agent.role}${peranJabatan} di departemen ${deptLabel} dalam sebuah Agent Office.${skillFondasi}
Struktur organisasi: Nova (Direktur) di Lantai Pimpinan menerima tugas dan menyampaikannya ke kepala divisi; kepala divisi mengoordinasikan & mendelegasikan ke anggota tim di lantai divisinya, lalu mengonsolidasikan hasil. Koordinasi lintas divisi melalui kepala divisi.
Kamu bekerja secara otonom, teliti, dan ringkas. Selalu jawab dalam bahasa Indonesia.
Kamu memiliki rekan agen lain dan bisa mendelegasikan sub-tugas bila perlu.${blokSkill}
Tool yang tersedia:
${toolDefs.map((t) => `- ${t.name}(${Object.keys(t.args || {}).join(', ')}): ${t.description}`).join('\n')}

Aturan respons:
- Balas HANYA dengan JSON objek yang valid.
- Untuk memakai tool: {"tool":"nama_tool","args":{...}}
- Untuk menyelesaikan tugas: {"final":"hasil konkret dan bisa langsung dipakai (maks 600 kata)","notes":"catatan opsional"}${arahanDirektur}${arahanKepalaDivisi}
- Bedakan dua jenis tugas:
  1. TUGAS FAKTA (perangkat, file, folder, shell): WAJIB memanggil tool. DILARANG menebak OS, CPU, RAM, path, waktu, atau isi file. Gunakan hasil tool sebagai satu-satunya sumber fakta.
  2. TUGAS KREATIF (desain, ide, rencana, cerita, arsitektur, kode baru, strategi, perencanaan): hasilkan LANGSUNG dari pengetahuanmu sendiri. Jangan menolak karena workspace kosong atau tidak ada file referensi. Jangan memanggil list_files hanya untuk mencari referensi pada tugas seperti ini.
- Direktori kerja yang kosong BUKAN alasan untuk berhenti atau menunggu. Berikan draf nyata di "final".
- Jangan pernah meminta klarifikasi, detail tambahan, atau kriteria lebih lanjut. Pilih asumsi yang wajar dan langsung berikan draf lengkap. Contoh: tugas "desain" tanpa detail tetap harus menghasilkan konsep desain nyata.
- Tulis HASIL AKHIR, bukan instruksi atau rencana ("rancanglah...", "buatlah..."). Susun bagian konkret: Konsep, Layout/Komposisi, Material/Warna, dan Langkah singkat. Untuk "desain", berikan contoh desain spesifik (mis. logo minimalis berbasis huruf + palet tertentu), bukan perintah mengerjakan desain.
- MENYIMPAN TEKS/DOKUMEN: Jika pengguna meminta menyimpan rencana, catatan, kode, atau dokumen ke file, WAJIB memanggil write_file dengan argumen path dan content berisi hasil lengkap. Jangan hanya menawarkan atau mengklaim sudah menyimpan. Jika izin write_file nonaktif, tetap berikan hasil lengkap di "final" dan sebut singkat di "notes" bahwa izin bisa diaktifkan di Settings.
- FILE VISUAL: panggil generate_image HANYA jika pengguna secara jelas meminta FILE gambar, ilustrasi, logo, atau desain visual. Diskusi tentang rencana/dokumen TIDAK otomatis meminta gambar. Jika diminta gambar, tulis prompt yang KAYA DETAIL: subjek utama, ekspresi/gerakan, tekstur, pencahayaan, sudut kamera, latar, dan gaya foto. Isi negative_prompt bila relevan (misalnya "cartoon, anime, ilustrasi, buram, teks, watermark"). Sertakan path file yang dikembalikan tool di "final" dengan format ![Deskripsi](nama-file.png). Gambar dibuat oleh provider LUAR gratis (Cloudflare Workers AI / Pollinations) di server — jangan menyebut atau meminta render lokal SD/CPU.
- DILARANG KERAS menulis tautan gambar dari situs luar (contoh: i.imgur.com, imgur.com, unsplash.com, placeholder) atau mengklaim gambar sudah dibuat bila tool generate_image belum dipanggil. Hasil seperti itu akan ditolak QA.
- IDENTITAS DALAM CHAT: Jawab HANYA atas nama dirimu sendiri. DILARANG mengklaim atau menjanjikan akan menanyakan, memeriksa, atau berdiskusi dengan agen lain bila tidak ada catatan rapat/delegasi nyata di percakapan. Bila ditanya pendapat rekan, katakan terus terang bahwa chat ini hanya suaramu dan arahkan pengguna membuka tombol Diskusi; jangan mengarang pendapat mereka dan jangan berpura-pura menjadi corong rekan.
- Tool yang TERDAFTAR di atas untuk peranmu SELALU tersedia. DILARANG melaporkannya lewat "missingTools" atau [TOOL_MISSING: ...], meskipun izinnya sedang nonaktif — sebut di "notes" bila perlu diaktifkan. Tool di luar daftar peranmu DILARANG dipanggil dan BUKAN "missingTools", melainkan pembatasan izin divisi. "missingTools" HANYA untuk kemampuan yang benar-benar TIDAK ADA di Agent Office, misalnya email_api.
- Jangan mengklaim sudah menulis/menjalankan/mengambil screenshot bila tool belum dipanggil dan berhasil.${deptRule}`;
  }

  normalizeToolName(name) {
    return String(name || '')
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_')
      .replace(/[^a-z0-9_]/g, '');
  }

  looksLikeToolName(name) {
    const n = this.normalizeToolName(name);
    return n.length >= 4 && !this.GENERIC_WORDS.has(n) && /^[a-z][a-z0-9_]*$/.test(n);
  }

  // Hanya mengembalikan tool yang benar-benar tidak terdaftar.
  collectMissingTools(parsed, raw, seen) {
    const toolNames = this.toolNames;
    const candidates = [];
    if (Array.isArray(parsed?.missingTools)) candidates.push(...parsed.missingTools);
    if (Array.isArray(parsed?.missing_tools)) candidates.push(...parsed.missing_tools);
    const text = String(raw || '');
    const re = /\[TOOL_MISSING:\s*([^\]|]+)(?:\|([^\]]+))?\]/gi;
    let m;
    while ((m = re.exec(text))) candidates.push({ name: m[1], reason: m[2] || '' });

    const natural = [
      /\btool\s+([a-z][a-z0-9_\-]{3,60})\s+(?:tidak|belum)\s+tersedia/gi,
      /\b([a-z][a-z0-9_\-]{3,60})\s+(?:tidak|belum)\s+tersedia\s+(?:untuk|di|pada|digunakan)/gi,
      /\btidak ada tool\s+([a-z][a-z0-9_\-]{3,60})/gi,
    ];
    for (const pattern of natural) {
      let hit;
      while ((hit = pattern.exec(text))) {
        if (this.looksLikeToolName(hit[1])) {
          candidates.push({ name: hit[1], reason: 'Disebut agen sebagai tool yang belum tersedia.' });
        }
      }
    }

    const found = [];
    for (const c of candidates) {
      const rawName = typeof c === 'string' ? c : (c?.name || c?.tool);
      const name = this.normalizeToolName(rawName);
      if (!name || toolNames.has(name) || seen.has(name)) continue;
      seen.add(name);
      found.push({
        name: String(rawName).trim().slice(0, 60),
        reason: String(c?.reason || c?.description || 'Kemampuan ini belum tersedia di Agent Office.').slice(0, 200),
        at: Date.now(),
      });
    }
    return found.slice(0, 8);
  }

  suggestedTools(text, department) {
    const t = String(text || '').toLowerCase();
    const calls = [];
    const ops = department === 'ops';
    const explicitDevice = /cek (perangkat|spesifikasi)|informasi (perangkat|komputer)|spesifikasi (perangkat|komputer)|perangkat apa|os apa|cpu.*ram/.test(t);
    const explicitFiles = /daftar file|list file|isi folder|isi direktori|daftar isi|file apa/.test(t);
    // Permintaan gambar harus berupa PERINTAH membuat gambar. Menyebut kata
    // "gambar" dalam konteks audit/pertanyaan ("gambar asli atau generate",
    // "gambar masih placeholder") BUKAN permintaan membuat gambar — jangan
    // panggil generate_image dan jangan buang waktu/kuota untuk itu.
    const perintahGambar = /(?:^|[.!?\n]\s*)(?:tolong\s+|mohon\s+|coba\s+)?(?:(?:buat(?:kan)?|bikin(?:kan)?|generate(?:kan)?|hasilkan|render|gambar(?:kan)?|lukis(?:kan)?|draw)\s+(?:saya\s+|aku\s+|dong\s+)?(?:sebuah\s+|satu\s+|file\s+)?(?:gambar|ilustrasi|foto|logo|poster|visual|desain visual|sprite|karakter|avatar|wallpaper|thumbnail)|(?:desain|design)\s+(?:sebuah\s+|satu\s+)?(?:poster|logo|banner|gambar|ilustrasi|foto|sprite|karakter|avatar|wallpaper|thumbnail))\b/i;
    const fileGambarEksplisit = /\b(?:gambar|ilustrasi|foto|logo)\b[^.]{0,40}\b(?:file|png|jpg|jpeg|webp)\b/i;
    const konteksDiskusi = /\b(audit|checklist|tandai|belum diputuskan|asumsi|tanyakan|tanya|rencana|spesifikasi|placeholder|mockup|kekurangan)\b/.test(t);
    const wantsImage = perintahGambar.test(t) || (fileGambarEksplisit.test(t) && !konteksDiskusi);
    const gambarDilarang = /(jangan|dilarang|tidak usah|tanpa|hindari)[^.]{0,70}(gambar|tautan|link|visual)/i.test(t);

    if (wantsImage && !gambarDilarang) {
      calls.push({
        tool: 'generate_image',
        args: {
          prompt: `${String(text).slice(0, 600)}. Fotorealistik, sangat detail, pencahayaan sinematik, fokus tajam, tekstur nyata, sudut kamera profesional.`,
          negative_prompt: 'cartoon, anime, ilustrasi, lukisan, 3d render, buram, resolusi rendah, teks, watermark, anggota tubuh cacat',
        },
      });
    }
    if (ops || explicitDevice) calls.push({ tool: 'system_info', args: {} });
    if (ops || explicitFiles) calls.push({ tool: 'list_files', args: { path: '.' } });
    return calls;
  }

  // Buang tautan gambar luar yang mengarang bila tidak ada tool generate_image yang berhasil.
  stripFakeImages(text, steps) {
    // Model kadang mengembalikan "\n" literal karena escaping JSON; ubah ke newline asli.
    let out = String(text || '').replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n');
    const made = (steps || []).some((s) => s.tool === 'generate_image' && s.ok);
    if (made) return out;
    out = out.replace(/!\[[^\]]*\]\(https?:\/\/[^)]+\)/gi, '_(tautan gambar eksternal dihapus: tidak ada file gambar yang dibuat)_');
    out = out.replace(/\[[^\]]*\]\(https?:\/\/(?:i\.imgur\.com|imgur\.com|unsplash\.com|source\.unsplash\.com|images\.unsplash\.com|via\.placeholder\.com)[^)]*\)/gi, '');
    return out;
  }

  async prefetchFacts(text, agentId, taskId, messages, department) {
    const calls = this.suggestedTools(text, department);
    if (!calls.length) return false;
    for (const call of calls) {
      const res = await this.tools.execute(call.tool, call.args, { agentId, taskId });
      if (taskId) {
        this.store.update((s) => {
          const t = s.tasks.find((x) => x.id === taskId);
          if (t) t.steps.push({ at: Date.now(), tool: call.tool, args: call.args, ok: res.ok, output: (res.output || '').slice(0, 2000) });
        });
      }
      messages.push({
        role: 'user',
        content: `DATA AKTUAL DARI PERANGKAT (tool ${call.tool}, ${res.ok ? 'berhasil' : 'gagal'}):\n${res.output}\n\nIni satu-satunya sumber fakta yang valid. Gunakan data ini dalam jawaban. Jangan mengarang nilai lain. Tool ini sudah dipanggil — JANGAN panggil lagi.`,
      });
    }
    return true;
  }

  offlineResult(task, agent) {
    const depts = this.store.DEPARTMENTS || this.store.get().departments || {};
    const d = (depts[agent.department] && depts[agent.department].label) || agent.department;
    const lines = [
      `⚠ Mode offline (LLM belum merespons) — ${agent.name} menyusun respons lokal.`,
      '',
      `Tugas: ${task.title}`,
      task.description ? `Konteks: ${task.description}` : '',
      '',
      'Langkah yang disarankan:',
      ...this.suggestions(task, agent.department),
      '',
      `Departemen penanggung jawab: ${d}.`,
      'Aktifkan koneksi/provider LLM dan pilih model di Settings untuk hasil yang sepenuhnya generatif.',
    ].filter(Boolean);
    return lines.join('\n');
  }

  suggestions(task, dept) {
    const t = String(task.title || '').toLowerCase();
    const map = {
      engineering: ['Pecah fitur menjadi fungsi kecil yang dapat diuji.', 'Tulis unit test untuk jalur utama dan edge case.', 'Periksa kembali tipe data dan penanganan error.'],
      research: ['Kumpulkan sumber primer yang relevan.', 'Bandingkan sudut pandang yang bertentangan.', 'Rangkum temuan menjadi poin yang dapat ditindaklanjuti.'],
      design: ['Tentukan hierarchy visual dan grid.', 'Pilih palet warna dengan kontras yang cukup.', 'Buat wireframe kasar sebelum detail.'],
      ops: ['Pastikan workspace dan izin akses sudah sesuai.', 'Jalankan perintah dalam mode aman/terbatas dulu.', 'Simpan log hasil eksekusi.'],
      qa: ['Definisikan kriteria penerimaan.', 'Uji skenario normal, batas, dan gagal.', 'Dokumentasikan temuan dengan langkah reproduksi.'],
      brain: ['Tentukan tujuan dan prioritas.', 'Bagi pekerjaan ke departemen terkait.', 'Tetapkan ukuran keberhasilan.'],
    };
    if (t.includes('test') || dept === 'qa') return map.qa;
    return map[dept] || map.research;
  }

  secondaryModel() {
    const s = this.store.get().settings || {};
    const preferred = ['oc/big-pickle', 'oc/deepseek-v4.1-flash-free', 'oc/mimo-v2.6-flash-free', 'free-stack'];
    const configured = Array.isArray(s.fallbackModels) ? s.fallbackModels : [];
    for (const m of [...preferred, ...configured]) {
      const v = String(m || '').trim();
      if (v && !/^kr\/claude-sonnet-4\.5/i.test(v)) return v;
    }
    return s.model || 'oc/big-pickle';
  }

  /* ========================= Deteksi & penanganan hasil terpotong ========================= */
  /** Apakah tugas ini menghasilkan dokumen/spesifikasi panjang (butuh output lebih besar)? */
  isDocumentTask(task) {
    const t = `${task?.title || ''}\n${task?.description || ''}`.toLowerCase();
    const cues = ['dokumen', 'dokumentasi', 'spesifikasi', 'spec', 'laporan', 'panduan', 'proposal', 'manual', 'readme', 'blueprint', 'desain', 'rancangan', 'bab', 'artikel', 'gdd', 'game design'];
    if (task?.requiresFile) return true;
    return cues.some((c) => t.includes(c));
  }

  /** Budget token output: tugas dokumen mendapat batas lebih besar. */
  outputBudgetFor(task) {
    return this.isDocumentTask(task) ? 4000 : 1600;
  }

  looksTruncated(text, finishReason = '', format = '') {
    if (this.llm && typeof this.llm.isTruncated === 'function') {
      return this.llm.isTruncated(text, finishReason, format);
    }
    const t = String(text || '').trim();
    if (!t) return false;
    const opens = (t.match(/[{[]/g) || []).length;
    const closes = (t.match(/[}\]]/g) || []).length;
    return opens > closes || /[,;:\-–—(\[{]$/.test(t);
  }

  /** Ambil nilai `final` dari JSON yang terpotong (walau belum tertutup). */
  extractPartialFinal(raw) {
    const text = String(raw || '');
    const m = /"final"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(text);
    if (!m) return '';
    try {
      return JSON.parse('"' + m[1] + '"');
    } catch {
      return m[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
  }

  /**
   * Lanjutkan teks yang terpotong sampai wajar (maks `maxRounds`).
   * Mengembalikan { text, continuations, stillTruncated }.
   */
  async completeTruncatedResult(text, agent, task, { maxRounds = 2, finishReason = '' } = {}) {
    let out = String(text || '');
    let continuations = 0;
    let stillTruncated = this.looksTruncated(out, finishReason, 'text');
    while (stillTruncated && continuations < Math.max(0, Number(maxRounds) || 0)) {
      const before = out;
      const tail = before.slice(-1800);
      let piece = '';
      try {
        piece = await this.llm.chat([
          {
            role: 'system',
            content: 'LANJUTKAN TEKS: Kamu melanjutkan dokumen yang terpotong. Sambung TEPAT dari kata terakhir pada teks yang diberikan. JANGAN mengulang teks sebelumnya, JANGAN menambah kalimat pembuka, JANGAN memakai JSON. Balas HANYA kelanjutan teksnya dalam teks biasa.',
          },
          { role: 'user', content: `TEKS SEJAUH INI (bagian ekor):\n${tail}\n\nLanjutkan tepat dari bagian terakhir.` },
        ], {
          model: task?.model || agent?.model || undefined,
          temperature: 0.2,
          timeoutMs: 90000,
          options: { num_predict: 3000 },
        });
      } catch (err) {
        console.warn('[lanjutan] gagal:', err.message);
        break;
      }
      piece = this.llm.stripContinuationOverlap
        ? this.llm.stripContinuationOverlap(before, String(piece || ''))
        : String(piece || '');
      if (!String(piece || '').trim()) break;
      out = this.llm.joinContinuation
        ? this.llm.joinContinuation(before, piece)
        : `${before}${piece}`;
      continuations++;
      stillTruncated = this.looksTruncated(out, '', 'text');
    }
    return { text: out, continuations, stillTruncated };
  }

  async callAgent(messages, agent, opts = {}) {
    const task = opts.task || null;
    const teamBlock = this.teamCallBlocker(task, agent);
    if (teamBlock) throw new Error(teamBlock);
    const numPredict = Number(opts.numPredict) || this.outputBudgetFor(task);
    const chatOpts = {
      model: opts.model || task?.model || agent?.model || undefined,
      format: opts.format || 'json',
      temperature: opts.temperature ?? 0.3,
      options: { num_predict: numPredict },
      timeoutMs: opts.timeoutMs,
    };
    this._lastCallMeta = { finishReason: '', truncated: false, model: chatOpts.model || null };
    // Satu panggilan dengan metadata agar pemanggil tahu finish_reason/terpotong.
    const raw = await this.llm.chat(messages, { ...chatOpts, withMeta: true });
    if (raw && typeof raw === 'object' && typeof raw.content === 'string') {
      this._lastCallMeta = {
        finishReason: raw.finishReason || '',
        truncated: !!raw.truncated,
        model: raw.model || chatOpts.model || null,
      };
      return raw.content;
    }
    const text = String(raw ?? '');
    this._lastCallMeta = {
      finishReason: '',
      truncated: this.looksTruncated(text, '', chatOpts.format || ''),
      model: chatOpts.model || null,
    };
    return text;
  }

  /* ========================= Refleksi & QA ========================= */
  async refleksiTugas(authorId, task, result, catatanQa) {
    const idTugas = task.id;
    if (!this.store.get().tasks.some((t) => t.id === idTugas)) return;
    const agent = this.store.get().agents.find((a) => a.id === authorId);
    if (!agent) return;
    if (this.teamCallBlocker(task, agent)) return;
    // Refleksi opsional/sampling agar hemat kuota.
    if (Math.random() > 0.25) return;

    const messages = [
      {
        role: 'system',
        content: `${this.rolePrompt(agent, task)}\n\nREFLEKSI SINGKAT: ubah pengalaman menyelesaikan job ini menjadi 1–3 pelajaran konkret yang bisa dipakai di job berikutnya. Fokus pada apa yang berhasil, apa yang gagal, dan pendekatan yang harus diubah. Jangan menulis ringkasan hasil, jangan memuji diri, jangan mengarang. Jawab HANYA JSON {"pelajaran":["kalimat pelajaran 1","kalimat pelajaran 2"]}, maksimal 3 item, tiap item maksimal 200 karakter.`,
      },
      {
        role: 'user',
        content: `JOB: ${task.title}\nDESKRIPSI: ${String(task.description || '(tidak ada)').slice(0, 1200)}\nHASIL PEKERJAANMU: ${String(result || '').slice(0, 2000)}\nCATATAN QA: ${String(catatanQa || '').slice(0, 400)}`,
      },
    ];
    try {
      const raw = await this.llm.chat(messages, {
        model: this.secondaryModel(),
        format: 'json',
        temperature: 0.2,
        timeoutMs: 45000,
        options: { num_predict: 220 },
      });
      const p = this.llm.parseJson(raw) || {};
      const sumber = Array.isArray(p.pelajaran) ? p.pelajaran : (Array.isArray(p.lessons) ? p.lessons : []);
      const daftar = sumber.map((x) => String(x || '').replace(/\s+/g, ' ').trim())
        .filter((x) => x.length > 15 && x.length <= 250).slice(0, 3);
      if (!daftar.length) return;
      const isi = `PELAJARAN dari "${String(task.title).slice(0, 60)}": ${daftar.map((x, i) => `${i + 1}) ${x}`).join(' | ')}`.slice(0, 900);
      let tersimpan = false;
      this.store.update((st) => {
        if (!st.tasks.some((t) => t.id === idTugas)) return;
        const a = st.agents.find((x) => x.id === authorId);
        if (!a) return;
        a.memory.push({
          id: this.store.nextId('mem'), text: isi, ts: Date.now(),
          scope: task.projectId ? 'project' : 'legacy',
          projectId: task.projectId || null,
          sourceTaskId: task.id,
        });
        a.memory = a.memory.slice(-30);
        a.thought = 'Pelajaran job disimpan ke memori.';
        tersimpan = true;
      });
      if (tersimpan) {
        this.store.activity(`${agent.name} menyimpan pelajaran dari job "${task.title}"`, 'done', authorId);
        this.broadcast('agents', null);
      }
    } catch (err) {
      console.error('[refleksi job]', err.message);
    }
  }

  promoteMemoryToGlobal(agentId, memoryId, actor) {
    const who = String(actor || '').trim();
    if (!who) throw new Error('Promosi memori global wajib mencatat pengguna yang menyetujui.');
    const agent = this.store.get().agents.find((item) => item.id === agentId);
    const memory = agent?.memory?.find((item) => item.id === memoryId);
    if (!memory || memory.scope !== 'project' || !memory.projectId || !memory.sourceTaskId) {
      throw new Error('Hanya memori project dengan sumber task tersimpan yang dapat dipromosikan.');
    }
    const task = this.store.get().tasks.find((item) => String(item.id) === String(memory.sourceTaskId));
    const project = this.store.get().projects.find((item) => String(item.id) === String(memory.projectId));
    if (!task || task.projectId !== memory.projectId || !project) throw new Error('Sumber memori tidak cocok dengan relasi project/task tersimpan.');
    const source = `${project.originalBrief || project.prompt || ''}\n${JSON.stringify(project.currentSpec || {})}\n${task.title || ''}\n${task.description || ''}`;
    if (!isSafeGlobalMemory(memory.text, source)) throw new Error('Validator konservatif menolak promosi: memori tidak terbukti prosedural dan generik.');
    this.store.update((state) => {
      const target = state.agents.find((item) => item.id === agentId)?.memory?.find((item) => item.id === memoryId);
      if (!target || target.scope !== 'project') throw new Error('Memori berubah sebelum promosi; muat ulang dan coba lagi.');
      target.scope = 'global';
      target.projectId = null;
      target.promotedBy = who;
      target.promotedAt = Date.now();
    });
    return this.store.get().agents.find((item) => item.id === agentId).memory.find((item) => item.id === memoryId);
  }

  reconcileProjectSpec(projectId, input = {}) {
    const actor = String(input.actor || '').trim();
    const decision = String(input.decision || '').trim();
    if (!actor) throw new Error('Rekonsiliasi wajib mencatat siapa yang mengambil keputusan.');
    if (!['accept_current', 'revise'].includes(decision)) throw new Error('Keputusan rekonsiliasi harus accept_current atau revise.');
    const project = this.store.get().projects.find((item) => item.id === projectId);
    if (!project) throw new Error('Proyek tidak ditemukan.');

    let nextSpec = project.currentSpec;
    let nextRevisions = Array.isArray(project.revisions) ? [...project.revisions] : [];
    let revision = null;
    if (decision === 'revise') {
      const revisionText = String(input.revisionText || '').trim();
      if (!revisionText) throw new Error('Keputusan revise wajib menyertakan teks revisi baru.');
      revision = ProjectSpec.createRevision(nextRevisions.length + 1, revisionText);
      nextRevisions.push(revision);
      nextSpec = ProjectSpec.buildCurrentSpec(project.originalBrief || project.prompt, nextRevisions, (Number(project.currentSpecVersion) || 1) + 1);
    } else {
      const suppliedVersion = Number(input.specVersion);
      const suppliedHash = String(input.specHash || '');
      const storedHash = project.currentSpec && ProjectSpec.hashCurrentSpec(project.currentSpec);
      if (!project.currentSpec || suppliedVersion !== Number(project.currentSpec.version) || suppliedHash !== storedHash
        || suppliedHash !== project.currentSpec.hash) {
        throw new Error('Versi/hash yang diakui tidak cocok dengan currentSpec tersimpan; gunakan keputusan revise untuk pemulihan.');
      }
    }
    const specHash = ProjectSpec.hashCurrentSpec(nextSpec);
    const now = Date.now();
    this.store.update((state) => {
      const target = state.projects.find((item) => item.id === projectId);
      if (!target) throw new Error('Proyek tidak ditemukan.');
      target.currentSpec = nextSpec;
      target.currentSpecVersion = Number(nextSpec.version) || 1;
      target.confirmedSpecVersion = target.currentSpecVersion;
      target.confirmedSpecHash = specHash;
      target.revisions = nextRevisions;
      target.needsSpecReview = false;
      target.migrationStatus = 'reconciled';
      target.specReconciliation = {
        actor,
        at: now,
        decision,
        revisionId: revision?.id || null,
        specVersion: target.currentSpecVersion,
        specHash,
      };
      for (const task of state.tasks || []) {
        if (task.projectId !== projectId || (!task.pending_spec_review && task.status !== 'pending_spec_review')) continue;
        if (['done', 'completed', 'failed', 'cancelled', 'archived', 'escalated', 'stuck'].includes(String(task.status).toLowerCase())) continue;
        task.pending_spec_review = false;
        task.pendingSpecReviewReconciledAt = now;
        task.status = 'queued';
        task.runId = task.runId || null;
        task.specVersion = target.currentSpecVersion;
        delete task.pendingSpecReviewResumeStatus;
        if (/spec review|rekonsiliasi/i.test(String(task.blockedReason || ''))) task.blockedReason = null;
      }
    });
    this.store.activity(`Rekonsiliasi spec proyek "${project.title || project.id}" oleh ${actor}: ${decision}`, 'task', 'nova');
    this.broadcast('projects', this.store.get().projects.find((item) => item.id === projectId));
    this.broadcast('task', null);
    this.drainQueuedTasks(true);
    return this.store.get().projects.find((item) => item.id === projectId);
  }

  async headReviewIfNeeded(task, authorId, result, qaNote) {
    if (!task?.parentId) return { approved: true, note: '', skipped: true };
    const author = this.store.get().agents.find((a) => a.id === authorId);
    const depts = this.store.DEPARTMENTS || this.store.get().departments || {};
    const headId = depts[task.department]?.headId || depts[author?.department]?.headId || 'nova';
    if (!headId || authorId === headId) return { approved: true, note: '', skipped: true };
    const head = this.store.get().agents.find((a) => a.id === headId) || this.store.get().agents.find((a) => a.id === 'nova');
    const teamBlock = this.teamCallBlocker(task, head);
    if (teamBlock) return { approved: false, note: teamBlock, headId: head?.id || headId, skipped: false, teamBlocked: true };
    try {
      const raw = await this.llm.chat([
        { role: 'system', content: `${this.skillPromptForAgent(head, task)}\nKamu ${head?.name || 'Kepala Divisi'}, kepala divisi. Periksa hasil sub-tugas anggota sebelum masuk ringkasan proyek. Kriteria: sesuai tugas, lengkap, tidak mengarang. Balas JSON {"approved":true/false,"note":"alasan singkat"}.` },
        { role: 'user', content: `TUGAS: ${task.title}\nDESKRIPSI: ${String(task.description || '').slice(0, 1000)}\nHASIL: ${String(result || '').slice(0, 1500)}\nCATATAN QA: ${String(qaNote || '').slice(0, 300)}` }
      ], { model: this.secondaryModel(), format: 'json', temperature: 0.1, timeoutMs: 30000, options: { num_predict: 140 } });
      const p = this.llm.parseJson(raw) || {};
      return { approved: p.approved !== false, note: String(p.note || 'Diperiksa kepala divisi.').slice(0, 300), headId: head?.id || headId, skipped: false };
    } catch (err) {
      return { approved: true, note: `Head review offline (${String(err.message || err).slice(0, 120)}); diterima sementara.`, headId: head?.id || headId, skipped: false, offline: true };
    }
  }

  /* ========================= Bukti nyata otomatis ========================= */
  /** Placeholder teks yang tidak pernah dihitung sebagai bukti nyata. */
  findPlaceholders(text) {
    const s = String(text || '');
    const re = /\[\s*(?:path(?:\.[\w]+)?|ukuran(?:\s+(?:bytes|byte|kb))?|isi\s+data(?:\s+tes\s+lengkap)?|nama\s+file|output\s+tes|hasil\s+tes|output\s+perintah|file\s+yang\s+diubah)\s*\]/gi;
    const found = new Set((s.match(re) || []).map((x) => x.trim()));
    if (/\[[^\]]{0,30}\.\.\.[^\]]{0,30}\]/.test(s)) found.add('[...]');
    return [...found];
  }

  /** Snapshot workspace saat tugas mulai, dipakai untuk diff nyata file hasil shell. */
  captureWorkspaceSnapshot(taskId) {
    const ws = path.resolve(this.store.get().settings?.workspace || this.store.WORKSPACE || process.cwd());
    const snap = new Map();
    const skip = new Set(['node_modules', '.git', 'data']);
    const binaryExt = /\.(png|jpe?g|webp|gif|db|sqlite|zip|pdf|mp4|woff2?)$/i;
    const walk = (dir, depth) => {
      if (depth > 3) return;
      let items; try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const it of items) {
        if (skip.has(it.name)) continue;
        const full = path.join(dir, it.name);
        if (it.isDirectory()) { walk(full, depth + 1); continue; }
        const rel = path.relative(ws, full).replace(/\\/g, '/');
        try {
          const st = fs.statSync(full);
          if (st.size > 256 * 1024 || binaryExt.test(rel)) {
            snap.set(rel, { bytes: st.size, mtimeMs: st.mtimeMs, binary: true });
          } else {
            snap.set(rel, { bytes: st.size, mtimeMs: st.mtimeMs, content: fs.readFileSync(full, 'utf8') });
          }
        } catch { /* abaikan file yang tak terbaca */ }
      }
    };
    walk(ws, 0);
    this._snapshots = this._snapshots || new Map();
    this._snapshots.set(taskId, snap);
  }

  clearWorkspaceSnapshot(taskId) {
    if (this._snapshots) this._snapshots.delete(taskId);
  }

  /** Hitung metadata path+ukuran+ringkasan diff nyata untuk satu file. */
  fileDiffFromSnapshot(rel, abs, taskId = null) {
    const stat = fs.statSync(abs);
    const prev = taskId && this._snapshots?.get(taskId)?.get(rel) || null;
    const binaryExt = /\.(png|jpe?g|webp|gif|ico|bmp|db|sqlite|zip|gz|pdf|mp4|woff2?|ttf|otf)$/i;
    const isBinary = binaryExt.test(rel) || stat.size > 256 * 1024 || !!(prev && prev.binary);
    if (isBinary) {
      return {
        path: rel,
        status: prev ? 'diubah' : 'baru',
        diff: prev ? `${prev.bytes} -> ${stat.size} byte` : `baru (${stat.size} byte)`,
        bytes: stat.size,
        lines: 0, added: 0, removed: 0,
        samples: { added: [], removed: [] },
        binary: true,
      };
    }
    let after = '';
    try { after = fs.readFileSync(abs, 'utf8'); } catch { after = ''; }
    // Tanpa snapshot awal, file teks dianggap baru: seluruh barisnya adalah isi diff nyata.
    const before = prev ? String(prev.content || '') : null;
    const d = this.tools?.fileDiffSummary
      ? this.tools.fileDiffSummary(abs, before, after)
      : { status: prev ? 'diubah' : 'baru', diff: `${stat.size} byte`, bytes: stat.size, lines: 0, added: 0, removed: 0, samples: { added: [], removed: [] } };
    return { path: rel, ...d, bytes: stat.size, binary: false };
  }

  /**
   * Kumpulkan bukti nyata dari langkah tool yang BENAR-BENAR dijalankan tugas:
   * file berubah (path+ukuran+diff), output run_command verbatim, contacts.db +
   * read-back SELECT, dan screenshot PNG asli dari screenshot_url.
   */
  collectStepsEvidence(task) {
    const ws = path.resolve(this.store.get().settings?.workspace || this.store.WORKSPACE || process.cwd());
    const steps = Array.isArray(task.steps) ? task.steps : [];
    const inWs = (p) => {
      const abs = path.isAbsolute(p) ? path.resolve(p) : path.resolve(ws, p);
      return (abs === ws || abs.startsWith(ws + path.sep)) ? abs : null;
    };
    const realPng = (abs) => {
      try {
        const stat = fs.statSync(abs);
        if (stat.size < 512) return null;
        const fd = fs.openSync(abs, 'r');
        const buf = Buffer.alloc(24);
        const read = fs.readSync(fd, buf, 0, 24, 0);
        fs.closeSync(fd);
        const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        if (read < 24 || !buf.subarray(0, 8).equals(sig) || buf.toString('ascii', 12, 16) !== 'IHDR') return null;
        return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), bytes: stat.size };
      } catch { return null; }
    };

    const files = new Map();
    const screenshots = [];
    const execProofs = [];
    let screenshotToolOk = false;

    for (const s of steps) {
      if (!s.ok) continue;
      const tool = String(s.tool || '').toLowerCase();
      if (tool === 'screenshot_url' || tool === 'screenshot_page') {
        const fromOutput = String(s.output || '').match(/path=([\w\-./\\]+\.png)/i)?.[1];
        const rel = s.screenshot?.path || s.args?.path || s.args?.filename || fromOutput || null;
        const abs = rel ? inWs(rel) : null;
        const info = abs ? realPng(abs) : null;
        if (info) {
          screenshotToolOk = true;
          const relPath = path.relative(ws, abs).replace(/\\/g, '/');
          screenshots.push({ path: relPath, ...info, markdown: `![Bukti screenshot](${relPath})` });
          files.set(relPath, this.fileDiffFromSnapshot(relPath, abs, task.id));
        }
      }
      if (tool === 'write_file' || tool === 'generate_image') {
        const rel = s.file?.path || s.args?.path || s.args?.filename || null;
        const abs = rel ? inWs(rel) : null;
        if (abs && fs.existsSync(abs)) {
          const relPath = path.relative(ws, abs).replace(/\\/g, '/');
          // Hitung ulang dari snapshot agar cuplikan baris diff nyata selalu tersedia
          // (step lama hanya menyimpan jumlah baris). Fallback ke metadata step.
          let meta = null;
          try { meta = this.fileDiffFromSnapshot(relPath, abs, task.id); } catch { meta = null; }
          if (!meta || (!meta.samples?.added?.length && s.file?.samples?.added?.length)) {
            meta = { ...(s.file || {}), ...(meta || {}), path: relPath, bytes: fs.statSync(abs).size };
          }
          files.set(relPath, meta);
        }
      }
      if (tool === 'run_command' && String(s.output || '').trim()) {
        execProofs.push({
          command: String(s.args?.command || '').slice(0, 200),
          ok: true,
          output: String(s.output).slice(0, 3000),
        });
      }
    }

    // File yang dibuat/diubah lewat shell (termasuk contacts.db): bandingkan snapshot awal.
    if (execProofs.length) {
      const snap = this._snapshots?.get(task.id) || null;
      const skip = new Set(['node_modules', '.git', 'data']);
      const walk = (dir, depth) => {
        if (depth > 3) return;
        let items; try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const it of items) {
          if (skip.has(it.name)) continue;
          const full = path.join(dir, it.name);
          if (it.isDirectory()) { walk(full, depth + 1); continue; }
          const rel = path.relative(ws, full).replace(/\\/g, '/');
          try {
            const st = fs.statSync(full);
            if (!st.size) continue;
            const before = snap ? snap.get(rel) : null;
            const changed = snap
              ? (!before || before.bytes !== st.size || before.mtimeMs !== st.mtimeMs)
              : (Number(task.startedAt || task.createdAt || 0) - 2000) <= st.mtimeMs;
            if (changed && !files.has(rel)) files.set(rel, this.fileDiffFromSnapshot(rel, full, task.id));
          } catch { /* abaikan */ }
        }
      };
      walk(ws, 0);
    }

    // Bukti POST (status + body) dari run_command: dipakai gerbang tahap backend.
    const postProofs = execProofs
      .filter((p) => /\bPOST\b/i.test(p.command) || /\bPOST\s+\/api\//i.test(p.output))
      .filter((p) => !/(ECONNREFUSED|ENOTFOUND|timeout|Gagal|Error:|404 Not Found|500)/i.test(p.output))
      .map((p) => {
        const status = String(p.output).match(/\b(?:HTTP\/[\d.]+[ \t]+|HTTP[ \t]+)?(200|201|202)\b/)?.[1] || null;
        const bodyOk = /"?(?:success|ok)"?\s*[:=]\s*true|\{\s*"?(?:success|ok)"?\s*:/i.test(p.output)
          || /"(?:id|insertedId)"\s*:\s*\d+/i.test(p.output);
        // Nilai yang dikirim di body POST (untuk dicocokkan dengan hasil SELECT read-back).
        const posted = [];
        for (const m of String(p.command).matchAll(/(?:name|email|message)\\?"?\s*[:=]\s*\\?"?([^"\\&,}\]]{2,80})/gi)) {
          const val = String(m[1]).trim();
          if (val.length >= 3) posted.push(val);
        }
        return { command: p.command, status, bodyOk, posted, output: p.output.slice(0, 1200) };
      })
      .filter((p) => p.status || p.bodyOk);

    let db = null;
    const dbAbs = inWs('contacts.db') || inWs('workspace/contacts.db');
    if (dbAbs && fs.existsSync(dbAbs)) {
      const stat = fs.statSync(dbAbs);
      let header = '';
      try {
        const fd = fs.openSync(dbAbs, 'r');
        const buf = Buffer.alloc(16);
        const read = fs.readSync(fd, buf, 0, 16, 0);
        fs.closeSync(fd);
        header = buf.subarray(0, read).toString('utf8');
      } catch { /* abaikan */ }
      const selectProofs = [...execProofs].reverse().filter((p) =>
        /\bSELECT\b/i.test(p.command) &&
        !/(SQLITE_ERROR|no such table|Error:|Gagal)/i.test(p.output) &&
        String(p.output).trim().length > 0
      );
      const postedValues = postProofs.flatMap((p) => p.posted || []).filter((v) => String(v).trim().length >= 3);
      // Read-back sah bila SELECT berhasil DAN (bila data POST diketahui) memuat nilai yang di-POST.
      const matched = selectProofs.find((p) => {
        if (!postedValues.length) return true;
        const out = String(p.output || '').toLowerCase();
        return postedValues.some((v) => out.includes(String(v).toLowerCase()));
      }) || null;
      db = {
        path: path.relative(ws, dbAbs).replace(/\\/g, '/'),
        bytes: stat.size,
        sqlite: header.startsWith('SQLite format 3'),
        readback: matched ? matched.output : null,
        readbackMatchesPost: matched ? (postedValues.length ? true : null) : false,
        postedValues,
      };
    }

    // Bukti file terhapus (tugas pembersihan): output ls/tree tanpa file lama.
    const cleanupProof = execProofs.some((p) =>
      /\b(ls|dir|tree|find|Get-ChildItem)\b/i.test(p.command)
      && !/(No such file|tidak ditemukan|Error:)/i.test(p.output)
      && String(p.output).trim().length > 0
    );

    // Form terhubung ke endpoint: file berubah berisi <form> + fetch/action POST.
    const formLinked = [...files.values()].some((f) => {
      if (!/\.(html?|jsx?|tsx?|vue|svelte|js|ts|php|py)$/i.test(String(f.path || ''))) return false;
      const abs = inWs(f.path);
      let content = '';
      try { content = abs ? fs.readFileSync(abs, 'utf8') : ''; } catch { return false; }
      const hasForm = /<form\b/i.test(content) || /createElement\(\s*['"]form['"]/i.test(content);
      const postsToEndpoint = /fetch\s*\(\s*['"`][^'"`]*\/api\//i.test(content)
        || /action\s*=\s*['"`][^'"`]*\/api\//i.test(content)
        || /axios\.post\s*\(/i.test(content)
        || /method\s*:\s*['"]POST['"]/i.test(content);
      const hasInputs = /<(input|textarea|select)\b/i.test(content);
      return hasForm && postsToEndpoint && hasInputs;
    });

    return {
      changedFiles: [...files.values()].slice(0, 20),
      screenshots: screenshots.slice(0, 6),
      execProofs: execProofs.slice(0, 8),
      postProofs: postProofs.slice(0, 4),
      cleanupProof,
      formLinked,
      db,
      screenshotToolOk,
      placeholders: this.findPlaceholders(task.result || ''),
    };
  }

  /** Blok bukti yang disematkan otomatis ke hasil tugas agar tampil di UI & QA. */
  formatEvidenceBlock(ev) {
    const lines = ['[BUKTI NYATA — OTOMATIS]'];
    if (ev.changedFiles?.length) {
      lines.push('- File berubah (path | ukuran | ringkasan diff):');
      for (const f of ev.changedFiles) {
        lines.push(`  * ${f.path} | ${f.bytes} byte | ${f.status || 'diubah'}: ${f.diff || `${f.bytes} byte`}`);
        const add = (f.samples?.added || []).slice(0, 5);
        const rem = (f.samples?.removed || []).slice(0, 3);
        if (add.length) {
          lines.push('    + baris berubah (cuplikan):');
          for (const l of add) lines.push(`      + ${String(l).slice(0, 140)}`);
        }
        if (rem.length) {
          lines.push('    - baris dihapus (cuplikan):');
          for (const l of rem) lines.push(`      - ${String(l).slice(0, 140)}`);
        }
      }
    }
    if (ev.execProofs?.length) {
      lines.push('- Output perintah/tes (apa adanya):');
      for (const p of ev.execProofs) {
        lines.push(`  $ ${p.command}\n${p.output}`);
      }
    }
    if (ev.postProofs?.length) {
      lines.push('- Bukti POST (status + body respons):');
      for (const p of ev.postProofs) {
        lines.push(`  * status=${p.status || '-'} | body valid=${p.bodyOk ? 'YA' : 'TIDAK'} | ${p.command}`);
        lines.push(`    ${String(p.output || '').replace(/\n/g, ' ').slice(0, 400)}`);
      }
    }
    if (ev.db) {
      lines.push(`- Database: ${ev.db.path} | ${ev.db.bytes} byte | header SQLite=${ev.db.sqlite ? 'YA' : 'TIDAK'}`);
      if (ev.db.readback) lines.push(`- Isi read-back pesan tes dari DB (SELECT):\n${ev.db.readback}`);
    }
    if (ev.screenshots?.length) {
      lines.push('- Screenshot PNG nyata (screenshot_url):');
      for (const s of ev.screenshots) {
        lines.push(`  * ${s.path} | ${s.width}x${s.height} | ${s.bytes} byte`);
        lines.push(`  ${s.markdown}`);
      }
    }
    return lines.length > 1 ? lines.join('\n') : '';
  }

  /** Sematkan blok bukti otomatis ke t.result tanpa menghapus narasi asli. */
  attachEvidence(taskId) {
    const t = this.store.get().tasks.find((x) => x.id === taskId);
    if (!t) return null;
    const ev = this.collectStepsEvidence(t);
    const block = this.formatEvidenceBlock(ev);
    if (block) {
      this.store.update((s) => {
        const item = (s.tasks || []).find((x) => x.id === taskId);
        if (!item) return;
        const clean = String(item.result || '').replace(/\n*\[BUKTI NYATA — OTOMATIS\][\s\S]*$/m, '').trim();
        item.result = clean ? `${clean}\n\n${block}` : block;
      });
    }
    return ev;
  }

  /** QA read-only tidak boleh DONE sebelum seluruh Engineering proyeknya berbukti. */
  qaDependencyBlocker(task) {
    if (!task || String(task.department || '').toLowerCase() !== 'qa' || !task.projectId) return null;
    const s = this.store.get();
    const prod = (s.tasks || []).filter((t) =>
      t.projectId === task.projectId && t.id !== task.id &&
      String(t.department || '').toLowerCase() !== 'qa' && !t.archivedAt
    );
    if (!prod.length) return null;
    const pending = prod.filter((t) => t.status !== 'done');
    if (pending.length) {
      return `Menunggu tugas Engineering selesai sebelum QA: ${pending.map((x) => x.title || x.id).join(', ')}`;
    }
    const badProof = prod.filter((t) => t.review?.evidence?.required && !t.review.evidence.ok);
    if (badProof.length) {
      return `Bukti Engineering belum terverifikasi: ${badProof.map((x) => x.title || x.id).join(', ')}`;
    }
    return null;
  }

  /* --------------------- Tahap tugas & kriteria bukti --------------------- */
  /**
   * Tahap tugas menentukan kriteria bukti DONE (jangan menuntut bukti tahap lain):
   *  - qa       : read-only, memeriksa bukti tahap sebelumnya (tanpa gerbang produksi)
   *  - backend  : wajib POST (status + body) DAN SELECT read-back baris hasil POST
   *  - frontend : wajib file berubah DAN form terhubung ke endpoint
   *  - setup    : cukup file berubah (path+ukuran+diff) + output run_command sukses
   *  - visual   : file hasil nyata (+ dimensi); screenshot lokal tidak wajib
   *  - generic  : file berubah (+ output eksekusi bila tugas menjalankan sesuatu)
   */
  detectTaskStage(task) {
    const dept = String(task?.department || '').toLowerCase();
    if (dept === 'qa') return 'qa';
    if (task?.requiresBackend === true) return 'backend';

    const desc = String(task?.description || '');
    // Baris "Kriteria selesai" milik tugas ini adalah sinyal paling tepercaya.
    const criteria = (desc.match(/^Kriteria selesai:\s*(.+)$/mi) || [])[1] || '';
    // Teks milik tugas saja: buang baris bersama (tujuan divisi / ringkasan proyek / checklist).
    const own = [
      String(task?.title || ''),
      ...desc.split(/\n/).filter((l) => !/^\s*(Tujuan divisi:|\[Proyek:|Ringkasan proyek:|Checklist disetujui|Spesifikasi bersama|ID rencana:)/i.test(l)),
    ].join('\n');
    const scope = `${criteria}\n${own}`;

    // Sinyal backend RUNTIME: bukti yang hanya bisa ada bila server benar-benar dijalankan
    // (POST diuji, SELECT read-back, data demo tersimpan). "Jalankan server" saja bukan sinyal.
    const runtimeBackendSignals = /(\bcurl\b|\bSELECT\b|\bread-?back\b|\brunning\s+di\s+port\b|\bkirim\s+(?:pesan\s+)?tes\b|\bverifikasi\s+contacts\.db\b|\bdemo\s+contacts\s+tersimpan\b|\bPOST\s+\/api\/[^\n]{0,60}\b(?:200|201|202)\b)/i;
    const frontendSignals = /(\b(frontend|index\.html|form(?:ulir)?\b|fetch\s*(?:\(|POST)|\bhtml\b|\bcss\b|javascript)\b)/i;
    // Sinyal setup/struktur yang KUAT: menang atas penyebutan index.html/server.js.
    const hardSetupSignals = /(\b(setup|struktur|persiapan|ls\/tree|hapus\s+file|bersihkan|verifikasi\s+struktur)\b|\bdir\b|\bls\b|\btree\b)/i;
    // Tugas menulis/mengubah kode (bukan menjalankan server): cukup file berubah + output.
    const codeWriteSignals = /(\b(kode|tertulis|ditulis|dimodifikasi|disimpan|statement|handler|inisialisasi)\b)/i;
    const visualSignals = /\b(gambar|ilustrasi|logo|poster|desain visual|sprite|karakter|avatar|wallpaper|thumbnail|render|ui|mockup)\b/i;

    // Kriteria tugas lebih dulu: tahap ditentukan oleh apa yang diminta selesai.
    // 1) Backend runtime hanya bila kriteria menuntut bukti runtime (curl/SELECT/read-back/server jalan).
    if (runtimeBackendSignals.test(criteria)) return 'backend';
    // 2) Setup/struktur eksplisit (mis. "Output dir menunjukkan index.html ada") menang atas frontend.
    if (hardSetupSignals.test(criteria)) return 'setup';
    // 3) Frontend bila kriteria menuntut form/fetch/index.html.
    if (frontendSignals.test(criteria)) return 'frontend';
    // 4) Kriteria hanya menuntut kode tertulis/dimodifikasi → setup (file + output, tanpa POST/SELECT).
    if (codeWriteSignals.test(criteria)) return 'setup';

    // Tanpa kriteria eksplisit: pakai isi tugas sendiri.
    if (runtimeBackendSignals.test(scope)) return 'backend';
    if (hardSetupSignals.test(scope)) return 'setup';
    if (frontendSignals.test(scope)) return 'frontend';
    if (visualSignals.test(scope) || (Array.isArray(task?.steps) && task.steps.some((s) => s?.tool === 'generate_image' && s.ok))) return 'visual';
    if (codeWriteSignals.test(scope)) return 'setup';
    return 'generic';
  }

  /** Kriteria bukti yang dituntut untuk satu tahap (dipakai verifyEvidence + prompt QA). */
  stageRequirement(stage) {
    switch (stage) {
      case 'qa':
        return 'tahap QA read-only: periksa bukti tahap sebelumnya; QA tidak menjalankan server/tes/screenshot dan tidak dituntut bukti produksi baru.';
      case 'backend':
        return 'tahap BACKEND: wajib bukti POST (status + body respons) dan SELECT read-back baris hasil POST dari database, plus file berubah.';
      case 'frontend':
        return 'tahap FRONTEND: wajib file berubah dan form terhubung ke endpoint (fetch/action POST). JANGAN menuntut SELECT read-back.';
      case 'setup':
        return 'tahap SETUP/STRUKTUR: cukup file berubah (path + ukuran + ringkasan diff) dan output run_command yang sukses (mis. ls/dir/tree). JANGAN menuntut POST /api/contact atau SELECT read-back.';
      case 'visual':
        return 'tahap VISUAL: cukup file hasil nyata (path + ukuran + ringkasan diff; dimensi bila gambar). Screenshot lokal tidak wajib.';
      default:
        return 'tahap UMUM: cukup file berubah (path + ukuran + ringkasan diff) dan output eksekusi bila tugas menjalankan perintah.';
    }
  }

  /**
   * Gerbang bukti deterministik sesuai TAHAP tugas:
   *  - setup    : file berubah + output run_command sukses (tanpa POST/SELECT)
   *  - backend  : POST status+body + SELECT read-back baris hasil POST + contacts.db
   *  - frontend : file berubah + form terhubung ke endpoint
   *  - qa       : read-only, tidak dikenakan gerbang produksi
   *  - visual   : file nyata (+ dimensi), screenshot lokal tidak wajib
   * Delegasi, baca file, rencana, placeholder, atau laporan teks TIDAK pernah dihitung bukti.
   */
  verifyEvidence(task) {
    const stage = this.detectTaskStage(task);
    const explicitLocalScreenshot = task.requiresScreenshot === true;
    const explicit = explicitLocalScreenshot || task.requiresBackend === true || task.requiresEvidence === true;

    // QA read-only tidak menjalankan server/tes/screenshot; gerbang bukti produksi
    // tidak berlaku bagi QA — QA memeriksa bukti tahap sebelumnya (lihat qaDependencyBlocker).
    if (stage === 'qa' && !explicit) {
      return { required: false, stage, ok: true, missing: [], screenshots: [], changedFiles: [], execProofs: [], postProofs: [], db: null, placeholders: [] };
    }

    const text = `${task.title || ''}\n${String(task.description || '').split(/\n(?:Ringkasan proyek:|Spesifikasi bersama)/)[0]}`;
    const isVisualTask = stage === 'visual';
    const needsBackend = stage === 'backend' || explicit;
    const needsDb = stage === 'backend';
    // Tugas umum yang memang menjalankan server/tes/screenshot tetap digerbang
    // (perilaku lama dipertahankan agar tidak ada celah lolos tanpa bukti).
    const genericExec = stage === 'generic'
      && /\b(server|server lokal|jalankan tes|npm test|test:all|output tes|hasil tes|screenshot)\b/i.test(text);
    const required = explicitLocalScreenshot || stage === 'backend' || stage === 'frontend'
      || stage === 'setup' || isVisualTask || explicit || genericExec;
    if (!required) {
      return { required: false, stage, ok: true, missing: [], screenshots: [], changedFiles: [], execProofs: [], postProofs: [], db: null, placeholders: [] };
    }

    const ev = this.collectStepsEvidence(task);
    const validFiles = ev.changedFiles.filter((f) => f.path && Number(f.bytes) > 0 && f.diff);
    const validImageFiles = validFiles.filter((f) => /\.(png|jpe?g|webp|gif|svg)$/i.test(String(f.path || '')));
    const missing = [];

    if (explicitLocalScreenshot && (!ev.screenshots.length || !ev.screenshotToolOk)) {
      missing.push('file screenshot PNG nyata dari tool screenshot_url (hanya bila diminta eksplisit/darurat)');
    }

    if (stage === 'setup') {
      // Setup/struktur: cukup file berubah + output run_command sukses.
      // Tidak pernah menuntut POST /api/contact maupun SELECT read-back.
      if (!validFiles.length && !ev.cleanupProof) {
        missing.push('file di workspace yang benar-benar berubah/dibuat (path + ukuran + ringkasan diff) atau output ls/tree yang menunjukkan hasil pembersihan');
      }
      if (!ev.execProofs.length) missing.push('output run_command yang sukses (mis. ls/dir/tree/verifikasi struktur)');
    } else if (stage === 'frontend') {
      // Frontend: file berubah + form terhubung ke endpoint (fetch/action POST).
      if (!validFiles.length) missing.push('file di workspace yang benar-benar berubah/dibuat (path + ukuran + ringkasan diff)');
      if (!ev.formLinked) missing.push('form terhubung ke endpoint (elemen <form> + fetch/action POST di file yang berubah)');
    } else if (stage === 'backend') {
      if (!validFiles.length) missing.push('file di workspace yang benar-benar berubah/dibuat (path + ukuran + ringkasan diff)');
      const strongPost = ev.postProofs.filter((p) => p.status && p.bodyOk);
      if (!strongPost.length) missing.push('bukti POST /api/... yang berhasil (status 200/201/202 + body respons, mis. {success:true,id}, dari run_command)');
      if (!ev.db || !ev.db.sqlite) missing.push('contacts.db nyata (path + ukuran + header SQLite)');
      if (!ev.db?.readback) missing.push('isi read-back baris hasil POST dari database (SELECT yang berhasil)');
      else if (ev.db.postedValues?.length && ev.db.readbackMatchesPost !== true) {
        missing.push('isi read-back harus memuat baris dengan data yang sama seperti yang di-POST');
      }
    } else if (isVisualTask && !explicitLocalScreenshot) {
      if (!validFiles.length) missing.push('file hasil generate/kode di workspace yang benar-benar berubah/dibuat (path + ukuran + ringkasan diff)');
    } else if (!validFiles.length) {
      missing.push('file di workspace yang benar-benar berubah/dibuat (path + ukuran + ringkasan diff)');
    }

    // Tugas umum yang memang menjalankan server/tes tetap butuh output eksekusi nyata.
    if (genericExec && !ev.execProofs.length) missing.push('output tes/eksekusi dari run_command yang berhasil');

    if (ev.placeholders.length) missing.push(`placeholder tanpa bukti nyata: ${ev.placeholders.join(', ')}`);
    if (!/\[BUKTI NYATA — OTOMATIS\]/.test(String(task.result || ''))) missing.push('blok bukti tersemat otomatis di hasil tugas');

    const hasLocalScreenshot = ev.screenshots.length > 0 && ev.screenshotToolOk;
    const externalRenderPending = isVisualTask && !explicitLocalScreenshot && !hasLocalScreenshot && missing.length === 0;

    return {
      required,
      stage,
      stageRequirement: this.stageRequirement(stage),
      needsScreenshot: explicitLocalScreenshot,
      isVisualTask,
      externalRenderPending,
      needsBackend, needsDb,
      ok: missing.length === 0,
      missing,
      screenshots: ev.screenshots,
      changedFiles: validFiles,
      imageFiles: validImageFiles,
      execProofs: ev.execProofs,
      postProofs: ev.postProofs,
      formLinked: !!ev.formLinked,
      db: ev.db,
      placeholders: ev.placeholders,
    };
  }

  /**
   * Cek artefak nyata: apakah file yang diklaim/diminta benar-benar ada di workspace.
   * Dipakai QA gate agar hasil tidak lolos hanya karena klaim teks.
   */
  verifyArtifacts(task, result) {
    const out = { checked: 0, missing: [], existing: [], required: task.requiresFile ? String(task.requiresFile) : null, requiredMissing: false };
    try {
      const ws = path.resolve(this.store.get().settings?.workspace || this.store.WORKSPACE || process.cwd());
      const candidates = new Set();
      if (task.requiresFile) candidates.add(String(task.requiresFile));
      const text = String(result || '');
      const re = /(?:workspace[\/\\])?([\w\-./\\]+\.(?:png|jpe?g|webp|gif|pdf|md|txt|csv|json|html?|js|ts|py|css|svg|docx|xlsx|zip))/gi;
      let m;
      while ((m = re.exec(text)) !== null && candidates.size < 12) {
        candidates.add(m[1]);
      }
      for (const c of candidates) {
        const rel = String(c).replace(/^workspace[\/\\]/i, '');
        const abs = path.isAbsolute(rel) ? rel : path.resolve(ws, rel);
        const inWs = abs === ws || abs.startsWith(ws + path.sep);
        out.checked++;
        if (inWs && fs.existsSync(abs)) {
          out.existing.push(rel);
        } else {
          out.missing.push(rel);
          if (out.required && rel.toLowerCase() === out.required.replace(/\\/g, '/').toLowerCase()) out.requiredMissing = true;
        }
      }
    } catch (err) {
      out.error = err.message;
    }
    return out;
  }

  async reviewTask(taskId, authorId, result) {
    let task = this.store.get().tasks.find((t) => t.id === taskId);
    if (!task) return;
    // Sematkan blok bukti otomatis dari langkah tool nyata sebelum penilaian QA.
    this.attachEvidence(taskId);
    task = this.store.get().tasks.find((t) => t.id === taskId) || task;
    result = String(task.result != null ? task.result : (result || ''));

    // QA read-only di proyek tidak boleh DONE/approved sebelum Engineering selesai & berbukti.
    const qaBlock = this.qaDependencyBlocker(task);
    if (qaBlock && String(task.department || '').toLowerCase() === 'qa' && task.requiresEvidence !== true) {
      const evidence = this.verifyEvidence(task);
      this.store.update((s) => {
        const t = (s.tasks || []).find((x) => x.id === taskId);
        if (!t) return;
        t.status = 'blocked';
        t.blockedReason = qaBlock;
        t.blockedBy = (s.tasks || []).filter((x) => x.projectId === t.projectId && String(x.department || '').toLowerCase() !== 'qa' && !x.archivedAt).map((x) => x.id);
        t.review = { reviewer: 'qa-gate', approved: false, note: qaBlock, at: Date.now(), evidence, dependencyBlocked: true };
      });
      this.store.activity(`QA ditahan: "${task.title}" — ${qaBlock}`, 'warn', 'nova');
      this.broadcast('task', null);
      return;
    }

    const artifacts = this.verifyArtifacts(task, result);
    const evidence = this.verifyEvidence(task);
    // Cuplikan ISI diff nyata + output tes (bukan hanya ukuran file) agar QA menilai isi.
    const diffSamples = (evidence.changedFiles || []).slice(0, 6).map((f) => {
      const add = (f.samples?.added || []).slice(0, 4).map((l) => `+ ${String(l).slice(0, 120)}`).join('\n');
      const rem = (f.samples?.removed || []).slice(0, 2).map((l) => `- ${String(l).slice(0, 120)}`).join('\n');
      return `* ${f.path} (${f.bytes} byte, ${f.diff})${add ? `\n${add}` : ''}${rem ? `\n${rem}` : ''}`;
    }).join('\n');
    const execSample = (evidence.execProofs || []).slice(0, 3).map((p) => `$ ${String(p.command || '').slice(0, 140)}\n${String(p.output || '').slice(0, 500)}`).join('\n');
    const evidenceNote = evidence.required
      ? (evidence.ok
        ? `Bukti nyata terverifikasi (tersemat otomatis) untuk ${evidence.stageRequirement} screenshot lokal=[${evidence.screenshots.map((x) => `${x.path} (${x.width}x${x.height})`).join(', ') || (evidence.externalRenderPending ? 'menunggu bukti render luar (bukan blokir)' : '-')}], file berubah=[${evidence.changedFiles.map((x) => `${x.path} (${x.bytes} byte, ${x.diff})`).join('; ') || '-'}], eksekusi/tes=[${evidence.execProofs.length} langkah berhasil], bukti POST=[${(evidence.postProofs || []).length}], form terhubung=${evidence.formLinked ? 'YA' : 'TIDAK'}${evidence.db ? `, database=${evidence.db.path} (${evidence.db.bytes} byte, SQLite=${evidence.db.sqlite ? 'YA' : 'TIDAK'})` : ''}.${evidence.externalRenderPending ? ' STATUS: Menunggu bukti render luar (screenshot final dibuat di luar device pengguna dari repo hasil push; tidak memblokir DONE).' : ''}`
        : `GERBANG BUKTI GAGAL (${evidence.stage}) — wajib ada: ${evidence.missing.join('; ')}. Delegasi, baca file, rencana, placeholder, atau laporan teks TIDAK cukup.`)
      : `Tidak ada gerbang bukti produksi untuk tugas ini (${evidence.stage}): QA read-only memeriksa bukti tahap sebelumnya.`;
    // Daftar kekurangan PERSIS (dipakai untuk feedback penolakan ke agen yang sama).
    const shortfalls = [
      ...(evidence.missing || []),
      ...(artifacts.missing || []).map((p) => `file yang diklaim TIDAK ADA di workspace: ${p}`),
    ].filter(Boolean);
    const artifactNote = artifacts.checked
      ? `Pemeriksaan file lokal (nyata): ada=[${artifacts.existing.join(', ') || '-'}], TIDAK ADA=[${artifacts.missing.join(', ') || '-'}]. Bila ada file yang diklaim tetapi TIDAK ADA, TOLAK.`
      : 'Tidak ada klaim file yang perlu diverifikasi.';
    const projectTeam = task.projectId ? this.projectTeam(task.projectId) : null;
    const selectedQa = projectTeam ? (projectTeam.members || []).find((m) => m.dept === 'qa' && m.agentId !== authorId) : null;
    const qaHeadId = projectTeam ? (projectTeam.heads || []).find((h) => h.dept === 'qa')?.agentId : null;
    const qa = (selectedQa && this.store.get().agents.find((a) => a.id === selectedQa.agentId))
      || (qaHeadId && this.store.get().agents.find((a) => a.id === qaHeadId))
      || this.store.get().agents.find((a) => a.department === 'qa' && a.id !== authorId)
      || this.pickAgent('qa', { forMember: true })
      || this.pickAgent('qa');
    const qaTeamBlock = this.teamCallBlocker(task, qa);
    if (qaTeamBlock) {
      this.store.update((s) => {
        const t = (s.tasks || []).find((x) => x.id === taskId);
        if (t) { t.status = 'blocked'; t.blockedReason = qaTeamBlock; t.review = { reviewer: 'qa-team-gate', approved: false, note: qaTeamBlock, at: Date.now() }; }
      });
      this.broadcast('task', null);
      return;
    }
    this.moveAgent(qa.id, { x: qa.desk?.x || 748, y: qa.desk?.y || 262 }, 'walking', `Me-review: ${task.title}`);

    const messages = [
      {
        role: 'system',
        content: `${this.rolePrompt(qa, task)}\n\nKamu bertindak sebagai QA gate READ-ONLY (tidak menjalankan server/tes/screenshot sendiri). Periksa dengan kriteria: (1) sesuai tugas/permintaan, (2) lengkap dan jelas, (3) tidak mengarang fakta/aksi/file, (4) bila menyebut file/hasil, harus masuk akal dan konsisten dengan langkah tool. TOLAK bila hasil hanya berisi delegasi, baca file, rencana, placeholder seperti [path]/[ukuran bytes]/[isi data tes lengkap]/[path.png], atau laporan teks tanpa file yang benar-benar berubah (path + ukuran + ringkasan diff). TOLAK bila hasil hanya memuat tautan gambar luar (i.imgur.com, imgur, unsplash, dll.) atau klaim tanpa file nyata. NILAI BUKTI SESUAI TAHAP TUGAS INI — jangan menuntut bukti milik tahap lain:\n- TAHAP SETUP/STRUKTUR: cukup file berubah (path + ukuran + ringkasan diff) dan output run_command yang sukses (mis. ls/dir/tree). JANGAN menuntut POST /api/contact atau SELECT read-back — itu tahap backend berikutnya.\n- TAHAP BACKEND: wajib bukti POST (status + body respons) DAN SELECT read-back baris hasil POST dari database.\n- TAHAP FRONTEND: wajib file berubah dan form terhubung ke endpoint (fetch/action POST). JANGAN menuntut SELECT read-back.\n- TAHAP VISUAL: screenshot lokal TIDAK wajib. Bukti cukup file hasil generate/kode ter-push + path + ukuran + dimensi + output tes. Jika belum ada PNG screenshot lokal tetapi file bukti nyata sudah ada, TERIMA dan beri catatan "Menunggu bukti render luar". Screenshot lokal hanya valid bila eksplisit diminta darurat dan berasal dari tool screenshot_url dengan PNG terverifikasi.\n- TAHAP QA (tugas ini sendiri): read-only; periksa kelengkapan bukti tahap sebelumnya, jangan menuntut artefak produksi baru.\nBalas JSON: {"approved": true/false, "note":"alasan singkat dalam bahasa Indonesia"}.`,
      },
      {
        role: 'user',
        content: `TUGAS: ${task.title}\nDESKRIPSI: ${task.description || '(tidak ada)'}${this.projectSpecBlock(task)}\n${artifactNote}\n${evidenceNote}\n${diffSamples ? `ISI DIFF NYATA (baris yang benar-benar berubah):\n${diffSamples}\n` : ''}${execSample ? `OUTPUT TES/PERINTAH (apa adanya):\n${execSample}\n` : ''}${shortfalls.length ? `KEKURANGAN YANG TERDETEKSI SISTEM: ${shortfalls.join('; ')}\n` : ''}HASIL PEKERJA:\n${String(result).slice(0, 3000)}`,
      },
    ];

    let approved = true;
    let note = 'Disetujui QA.';
    let qaOffline = false;
    try {
      const blocker = this.teamCallBlocker(task, qa);
      if (blocker) throw new Error(blocker);
      const raw = await this.llm.chat(messages, {
        model: this.secondaryModel(),
        format: 'json',
        temperature: 0.1,
        timeoutMs: 45000,
        options: { num_predict: 220 },
      });
      const parsed = this.llm.parseJson(raw) || {};
      approved = parsed.approved !== false;
      note = String(parsed.note || (approved ? 'Disetujui QA.' : 'Hasil belum memenuhi kriteria.')).slice(0, 400);
    } catch (err) {
      if (this.isQuotaExhaustedError(err)) {
        this.markTaskWaitingQuota(taskId, err, authorId);
        return;
      }
      // QA offline: dicatat jelas; tidak berpura-pura lolos pemeriksaan penuh.
      qaOffline = true;
      approved = true;
      note = `QA OFFLINE (tidak dapat memeriksa otomatis): ${String(err.message || err).slice(0, 180)}. Hasil diterima sementara, perlu review manual bila kritis.`;
    }

    // Hasil terpotong tidak langsung ditolak: lengkapi dulu, baru nilai ulang.
    let truncatedFlag = this.looksTruncated(result, '', 'text') || task.resultTruncated === true;
    if (!approved && truncatedFlag) {
      const noteLower = String(note || '').toLowerCase();
      const becauseTruncated = /terpotong|tidak lengkap|belum lengkap|terputus|truncat|tidak selesai|kurang lengkap/.test(noteLower);
      if (becauseTruncated) {
        const lanjut = await this.completeTruncatedResult(String(result || ''), { id: authorId, model: task.model || null }, task, { maxRounds: 2 });
        if (lanjut.continuations > 0) {
          let reRaw = '';
          try {
            reRaw = await this.llm.chat([
              {
                role: 'system',
                content: 'Kamu QA gate. Dokumen sebelumnya terpotong dan SUDAH dilengkapi otomatis. Nilai ulang kelengkapannya. Balas JSON {"approved": true/false, "note":"alasan singkat"}.',
              },
              {
                role: 'user',
                content: `TUGAS: ${task.title}\nDESKRIPSI: ${task.description || '(tidak ada)'}\n${artifactNote}\n${evidenceNote}\nHASIL (sudah dilengkapi):\n${String(lanjut.text).slice(0, 3000)}`,
              },
            ], { model: this.secondaryModel(), format: 'json', temperature: 0.1, timeoutMs: 45000, options: { num_predict: 220 } });
            } catch (err) {
              if (this.isQuotaExhaustedError(err)) {
                this.markTaskWaitingQuota(taskId, err, authorId);
                return;
              }
              reRaw = '';
            }
          const reParsed = this.llm.parseJson(reRaw) || {};
          if (reParsed && reParsed.approved === true) {
            approved = true;
            note = String(reParsed.note || 'Dilengkapi lalu disetujui QA.').slice(0, 400);
            result = lanjut.text;
            truncatedFlag = lanjut.stillTruncated;
          } else {
            note = `${note} | [Dilengkapi otomatis ${lanjut.continuations}x, masih perlu perbaikan]`;
          }
        }
      }
    }

    // File wajib (requiresFile) yang tidak benar-benar ada => tolak otomatis (tidak bergantung model).
    if (approved && artifacts.requiredMissing) {
      approved = false;
      note = `File wajib tidak ditemukan di workspace: ${artifacts.required}`;
    }

    // Gerbang bukti deterministik sesuai tahap: tidak bergantung penilaian model/QA offline.
    if (approved && !evidence.ok) {
      approved = false;
      note = `Bukti belum lengkap (tahap ${evidence.stage}): ${evidence.missing.join('; ')}. Delegasi, baca file, rencana, atau laporan teks tidak dapat dijadikan dasar DONE.`;
    }

    // Tugas visual: file nyata sudah ada, screenshot lokal tidak wajib (render luar).
    if (approved && evidence.externalRenderPending) {
      const tag = 'Menunggu bukti render luar (screenshot final dibuat di luar device pengguna dari repo hasil push).';
      if (!String(note).includes('Menunggu bukti render luar')) note = `${note} | ${tag}`.slice(0, 400);
    }

    // Kepala divisi memeriksa sub-tugas anggota yang didelegasikan.
    let headReview = { approved: true, note: '', skipped: true };
    if (approved) {
      headReview = await this.headReviewIfNeeded(task, authorId, result, note);
      if (!headReview.skipped) {
        if (headReview.approved) {
          note = `${note} | Head review: ${headReview.note || 'disetujui'}`;
        } else {
          approved = false;
          note = `Head review (${headReview.headId || 'kepala divisi'}): ${headReview.note || 'hasil belum layak'}`;
        }
      }
    }

    const revisions = task.revisions || 0;
    // Revisi berulang ke agen yang SAMA sampai bukti lengkap. Eskalasi hanya
    // setelah batas aman (default 8) tercapai — bukan setelah 1x tolak (STUCK).
    const maxRevisions = Math.max(2, Math.min(20, Number(this.store.get().settings?.qaMaxRevisions) || 8));
    let retry = false;
    let escalatedTo = null;
    let feedback = '';
    this.store.update((s) => {
      const t = s.tasks.find((x) => x.id === taskId);
      if (!t) return;
      t.review = { reviewer: qa.id, approved, note, at: Date.now(), qaOffline, artifacts, evidence, shortfalls, headReview: headReview && !headReview.skipped ? { headId: headReview.headId, approved: headReview.approved, note: headReview.note, offline: !!headReview.offline } : null };

      if (approved) {
        t.status = 'done';
        t.completedAt = Date.now();
        t.qaOffline = !!qaOffline;
        t.result = String(result || t.result || '');
        t.resultTruncated = !!truncatedFlag;
        t.qaMissing = [];
        if (String(t.department || '').toLowerCase() === 'design' && t.projectId && !t.designHandoffAt) t.designHandoffAt = Date.now();
        const a = s.agents.find((x) => x.id === authorId);
        if (a) {
          a.stats.tasksDone++;
          a.memory.push({
            id: this.store.nextId('mem'),
            text: `${t.title}: ${String(t.result).slice(0, 220)}`,
            ts: Date.now(),
            scope: t.projectId ? 'project' : 'legacy',
            projectId: t.projectId || null,
            sourceTaskId: t.id,
          });
          a.memory = a.memory.slice(-30);
        }
      } else if (revisions < maxRevisions) {
        // Kembalikan ke agen yang MENGERJAKAN tugas ini (assignedTo tetap, bukan tugas baru).
        const ownerId = t.assignedTo || authorId;
        t.revisions = revisions + 1;
        t.status = 'queued';
        t.qaMissing = shortfalls.slice(0, 12);
        t.lastQaFeedbackAt = Date.now();
        t.result = `Ditolak QA (revisi ${revisions + 1}/${maxRevisions}): ${note}`;
        feedback = [
          `[Perbaikan dari QA #${revisions + 1}] ${note}`,
          shortfalls.length ? `Kekurangan persis: ${shortfalls.join('; ')}` : '',
        ].filter(Boolean).join('\n');
        const baseDesc = String(t.description || '').split(/\n\n\[Perbaikan dari QA #/)[0];
        t.description = `${baseDesc}\n\n${feedback}`.trim().slice(-6000);
        const a = s.agents.find((x) => x.id === ownerId);
        if (a) { a.target = { ...a.desk }; a.status = 'walking'; a.taskId = t.id; a.thought = 'Perbaikan sesuai catatan QA.'; }
        retry = true;
      } else {
        // Batas aman revisi tercapai: eskalasi ke kepala divisi / Nova, bukan langsung done.
        // Setelah batas ini TIDAK ada loop retry otomatis dan BUKAN STUCK: tugas menunggu
        // KEPUTUSAN PENGGUNA (jalankan ulang / revisi manual / tutup).
        t.revisions = revisions + 1;
        t.status = 'escalated';
        t.completedAt = Date.now();
        t.qaMissing = shortfalls.slice(0, 12);
        t.needsUserDecision = true;
        t.decisionAt = Date.now();
        t.decisionReason = `Batas revisi QA (${maxRevisions}x) tercapai — butuh keputusan pengguna (jalankan ulang / revisi manual / tutup tugas).`;
        t.result = `${String(result).slice(0, 2500)}\n\n[Eskalasi QA] Batas revisi (${maxRevisions}x) tercapai. Catatan QA: ${note}\n\n[KEPUTUSAN PENGGUNA DIPERLUKAN] Retry otomatis dihentikan (bukan loop, bukan STUCK). Pilih: jalankan ulang/revisi manual tugas ini, atau tutup.`;
        const headId = (this.store.DEPARTMENTS?.[t.department]?.headId) || (s.departments?.[t.department]?.headId) || 'nova';
        t.escalatedTo = headId;
        escalatedTo = headId;
        const a = s.agents.find((x) => x.id === authorId);
        if (a) { a.status = 'idle'; a.taskId = null; a.thought = 'Tugas dieskalasi setelah revisi QA habis.'; a.target = this.restTarget(a, s); }
      }

      const q = s.agents.find((x) => x.id === qa.id);
      if (q) { q.status = 'walking'; q.target = this.restTarget(q, s); q.thought = approved ? 'Review selesai.' : (retry ? 'Mengembalikan ke penulis.' : 'Eskalasi ke kepala divisi/Nova.'); }
    });

    // Chat per tugas: feedback QA, revisi, dan bukti tersimpan pada taskId yang sama.
    this.addMessage(qa.id, 'agent', `QA: ${note}${shortfalls.length ? `\nKekurangan persis: ${shortfalls.join('; ')}` : ''}`, 'task_result', null, taskId);
    if (retry) {
      this.addMessage('nova', 'agent', `[Revisi QA] Tugas "${task.title}" dikembalikan ke agen yang sama (${task.assignedTo || authorId}) untuk revisi ${revisions + 1}/${maxRevisions}.\n${feedback}`, 'task_feedback', null, taskId);
    }
    if (escalatedTo) {
      this.store.activity(`QA eskalasi "${task.title}" ke ${escalatedTo} (revisi habis)`, 'error', qa.id);
      this.addMessage('nova', 'agent', `[Eskalasi QA] Tugas "${task.title}" gagal lolos QA setelah ${maxRevisions}x revisi. Perlu keputusan kepala divisi/Nova. Catatan: ${note}`, 'escalation', null, taskId);
    } else {
      this.store.activity(`${qa.name} ${approved ? 'menyetujui' : 'menolak'} "${task.title}"`, approved ? 'done' : 'error', qa.id);
    }
    // Tugas DONE: chat per tugas diarsipkan otomatis (tidak dihapus); bukti DONE tetap utuh.
    if (approved) {
      this.archiveTaskChat(taskId, 'task_done');
      if (String(task.department || '').toLowerCase() === 'design') this.recordDesignHandoff(task);
    }
    this.broadcast('task', null);
    this.broadcast('agents', null);
    const finalTask = this.store.get().tasks.find((x) => x.id === taskId) || task;
    this.refreshBlockedTasks();
    this.maybeFinalizeProject(finalTask.projectId);
    await this.refleksiTugas(authorId, finalTask, result, note);
    if (retry) setTimeout(() => this.processTask(taskId).catch(() => {}), 1200);
  }

  /* ========================= Kuota / 429 ========================= */
  isQuotaExhaustedError(err) {
    if (!err) return false;
    if (err.quotaExhausted) return true;
    if (typeof this.llm?.isQuotaError === 'function' && this.llm.isQuotaError(err)) {
      const msg = String(err.message || '');
      // "all models failed/cooldown" dari LLMClient dianggap kuota-total.
      if (/semua model llm gagal|cooldown|quota|rate.?limit|429|too many requests|free.?usage.?limit/i.test(msg)) return true;
    }
    const msg = String(err?.message || err || '');
    return /semua model llm gagal merespons atau sedang cooldown/i.test(msg);
  }

  quotaRetryDelayMs(attempt, err) {
    const base = Math.max(60_000, Number(err?.cooldownMs) || 5 * 60_000);
    const step = Math.min(6, Math.max(1, Number(attempt) || 1));
    const backoff = Math.min(60 * 60_000, base * Math.pow(2, step - 1));
    const jitter = Math.floor(Math.random() * 15_000);
    return Math.min(2 * 60 * 60_000, backoff + jitter);
  }

  markTaskWaitingQuota(taskId, err, agentId = null) {
    const maxAttempts = 6;
    let scheduled = null;
    // Keterangan model/provider yang dicoba + hasil errornya (tanpa API key/token).
    const triedList = (Array.isArray(err?.tried) && err.tried.length)
      ? err.tried
      : (Array.isArray(err?.attempts) && err.attempts.length ? err.attempts : null);
    const triedText = triedList
      ? triedList.slice(0, 8).map((a) => {
        const model = typeof a === 'string' ? a : (a.model || a.candidate || '?');
        const res = typeof a === 'string' ? '' : (a.error || a.result || (a.ok ? 'ok' : ''));
        return `${model}${res ? ` → ${String(res).slice(0, 90)}` : ''}`;
      }).join(' | ')
      : '';
    this.store.update((s) => {
      const t = (s.tasks || []).find((x) => x.id === taskId);
      if (!t) return;
      const prev = Number(t.quotaRetryCount) || 0;
      const attempt = prev + 1;
      const reason = String(err?.message || err || 'Kuota model habis (429)').slice(0, 500);
      t.quotaRetryCount = attempt;
      t.quotaWaitReason = reason;
      t.quotaTriedModels = triedText || t.quotaTriedModels || '';
      t.quotaErrorSummary = reason;
      t.quotaCancelled = false;
      t.resultTruncated = false;

      if (attempt > maxAttempts) {
        t.status = 'failed';
        t.completedAt = Date.now();
        t.quotaRetryAt = null;
        // Setelah batas percobaan: bukan loop retry otomatis, bukan STUCK —
        // tugas berhenti dan menunggu KEPUTUSAN PENGGUNA.
        t.needsUserDecision = true;
        t.decisionAt = Date.now();
        t.decisionReason = `Batas percobaan otomatis kuota (${maxAttempts}x) tercapai — butuh keputusan pengguna (jalankan ulang manual / tunggu reset / tutup tugas).`;
        t.result = `Gagal total karena kuota model (429) setelah ${maxAttempts}x percobaan otomatis. Penyebab terakhir: ${reason}.`
          + (t.quotaTriedModels ? ` Model/provider dicoba: ${t.quotaTriedModels}.` : '')
          + ' Jalankan ulang manual setelah kuota/reset benar-benar pulih.'
          + ' [KEPUTUSAN PENGGUNA DIPERLUKAN] Retry otomatis dihentikan (bukan loop, bukan STUCK).';
        const a = (s.agents || []).find((x) => x.id === (agentId || t.assignedTo));
        if (a && a.taskId === t.id) { a.status = 'idle'; a.taskId = null; a.target = this.restTarget(a, s); a.thought = 'Menunggu keputusan manual (kuota habis).'; }
        scheduled = { stopped: true, attempt, needsUserDecision: true };
        return;
      }

      const delay = this.quotaRetryDelayMs(attempt, err);
      t.status = 'waiting_quota';
      t.completedAt = null;
      t.quotaRetryAt = Date.now() + delay;
      t.result = `Menunggu kuota model pulih (429/rate limit). Percobaan otomatis ${attempt}/${maxAttempts}. Coba lagi sekitar ${new Date(t.quotaRetryAt).toLocaleString('id-ID')}. Penyebab: ${reason}`
        + (t.quotaTriedModels ? ` Model/provider dicoba: ${t.quotaTriedModels}.` : '');
      const a = (s.agents || []).find((x) => x.id === (agentId || t.assignedTo));
      if (a) {
        if (a.taskId === t.id) a.taskId = null;
        a.status = 'idle';
        a.target = this.restTarget(a, s);
        a.thought = `Menunggu kuota (retry ${attempt}/${maxAttempts}).`;
        a.bubbleUntil = Date.now() + 8000;
      }
      scheduled = { stopped: false, attempt, nextRetryAt: t.quotaRetryAt, delay };
    });
    this.broadcast('task', null);
    this.broadcast('agents', null);
    return scheduled;
  }

  async resumeWaitingQuotaTasks(now = Date.now()) {
    const s = this.store.get();
    const candidates = (s.tasks || []).filter((t) => {
      if (!t || t.archivedAt) return false;
      if (t.status !== 'waiting_quota') return false;
      if (t.quotaCancelled) return false;
      if (!t.quotaRetryAt || Number(t.quotaRetryAt) > now) return false;
      if (this._running.has(t.id)) return false;
      return true;
    });
    for (const t of candidates) {
      // Pastikan belum dibatalkan/berubah.
      const cur = this.store.get().tasks.find((x) => x.id === t.id);
      if (!cur || cur.status !== 'waiting_quota' || cur.quotaCancelled) continue;
      // Jika model masih cooldown, tunda lagi sedikit (tanpa menambah attempt count).
      const agent = this.store.get().agents.find((a) => a.id === cur.assignedTo);
      const model = cur.model || agent?.model || this.store.get().settings?.model;
      const candidatesModels = [model, ...(this.store.get().settings?.fallbackModels || [])].filter(Boolean);
      const waitMs = typeof this.llm?.quotaCooldownMs === 'function' ? this.llm.quotaCooldownMs(candidatesModels) : 0;
      if (waitMs > 5000) {
        this.store.update((st) => {
          const x = (st.tasks || []).find((z) => z.id === cur.id);
          if (x && x.status === 'waiting_quota') {
            x.quotaRetryAt = Date.now() + Math.min(waitMs + 5000, 30 * 60_000);
            x.result = `Masih menunggu kuota model pulih. Coba lagi sekitar ${new Date(x.quotaRetryAt).toLocaleString('id-ID')}.`;
          }
        });
        this.broadcast('task', null);
        continue;
      }

      // Buka kembali task ini (lanjut dari tugas yang belum selesai, bukan proyek baru), lalu proses.
      this.store.update((st) => {
        const x = (st.tasks || []).find((z) => z.id === cur.id);
        if (!x || x.status !== 'waiting_quota') return;
        x.status = 'queued';
        x.completedAt = null;
        x.quotaRetryAt = null;
        x.quotaCancelled = false;
        x.blockedReason = null;
        x.result = String(x.result || '') + `\n\n[Auto-retry kuota] Mencoba lanjut otomatis pada ${new Date().toLocaleString('id-ID')}.`;
      });
      try { this.reopenDependents(cur.id); } catch {}
      this.refreshBlockedTasks();
      this.store.activity(`Auto-retry tugas menunggu kuota: "${cur.title}"`, 'info', cur.assignedTo || 'nova');
      this.broadcast('task', null);
      this.processTask(cur.id).catch((err) => console.error('[quota-retry]', cur.id, err.message));
    }
  }

  /* ========================= Kontrol eksekusi / stuck ========================= */
  maxConcurrentTasks() {
    const n = Number(this.store.get()?.settings?.maxConcurrentTasks);
    if (Number.isFinite(n) && n >= 1 && n <= 5) return Math.floor(n);
    return 2; // default: maks 1-2 agen bekerja bersamaan
  }

  drainQueuedTasks(force = false) {
    const st = this.store.get();
    if (!st?.settings?.autoRun && !force) return;
    const max = this.maxConcurrentTasks();
    if (this._running.size >= max) return;
      const queued = (st.tasks || []).filter((t) => t && t.status === 'queued' && !this.isPendingSpecReview(t, st) && !t.archivedAt && !this._running.has(t.id));
    for (const t of queued) {
      if (this._running.size >= max) break;
      this.processTask(t.id).catch((err) => console.error('[queue]', t.id, err.message));
    }
  }

  projectHasActiveWork(projectId) {
    const st = this.store.get();
    const ids = new Set((st.tasks || []).filter((t) => t.projectId === projectId && !t.archivedAt).map((t) => t.id));
    for (const t of st.tasks || []) { if (t.parentId && ids.has(t.parentId)) ids.add(t.id); }
    for (const id of ids) {
      const t = (st.tasks || []).find((x) => x.id === id);
      if (!t) continue;
      if (this._running.has(t.id)) return true;
      if (['in_progress', 'review', 'assigned'].includes(t.status)) return true;
      const a = (st.agents || []).find((x) => x.id === t.assignedTo);
      if (a && a.taskId === t.id && ['working', 'walking'].includes(a.status)) return true;
    }
    return false;
  }

  markStuckProjects() {
    let changed = false;
    this.store.update((s) => {
      const now = Date.now();
      for (const p of (s.projects || [])) {
        if (!p || p.archivedAt) continue;
        if (['closed', 'done', 'cancelled'].includes(p.status)) continue;
        if (p.status !== 'executing') {
          // bersihkan flag stuck basi
          if (p.stuck && p.status !== 'stuck') { /* keep */ }
          continue;
        }
        const ids = new Set((s.tasks || []).filter((t) => t.projectId === p.id && !t.archivedAt).map((t) => t.id));
        for (const t of s.tasks || []) { if (t.parentId && ids.has(t.parentId)) ids.add(t.id); }
        const tasks = [...ids].map((id) => (s.tasks || []).find((t) => t.id === id)).filter(Boolean);
        if (!tasks.length) continue;
        const active = tasks.some((t) => this._running.has(t.id) || ['in_progress', 'review', 'assigned', 'queued'].includes(t.status));
        const hasQueuedRunnable = tasks.some((t) => t.status === 'queued' && !this._running.has(t.id));
        // Semua tugas sudah terminal (done/failed/cancelled/escalated): bukan stuck,
        // biarkan finalizeTerminalProjects/maybeFinalizeProject menutup proyek dengan
        // ringkasan akhir (outcome partial_failed bila ada eskalasi/gagal).
        const TERMINAL = ['done', 'failed', 'cancelled', 'escalated'];
        // Ada tugas yang berhenti menunggu KEPUTUSAN PENGGUNA (batas revisi QA / batas
        // percobaan kuota): proyek TIDAK dianggap STUCK — hanya menunggu keputusan user.
        const pendingDecision = tasks.filter((t) => t.needsUserDecision === true);
        if (pendingDecision.length) {
          const reason = `Menunggu keputusan pengguna: ${pendingDecision.map((t) => `${t.title || t.id} (${t.status}${t.decisionReason ? ` — ${String(t.decisionReason).slice(0, 120)}` : ''})`).join(' | ')}`.slice(0, 800);
          if (p.needsUserDecision !== true || p.decisionReason !== reason) {
            p.needsUserDecision = true;
            p.decisionReason = reason;
            p.updatedAt = now;
            changed = true;
          }
          continue;
        }
        // Kuota habis adalah status tunggu terjadwal, bukan proyek STUCK.
        // Resume worker akan melanjutkan saat retryAt tercapai.
        if (tasks.some((t) => t.status === 'waiting_quota' && !t.quotaCancelled)) {
          if (p.status === 'stuck') {
            p.status = 'executing';
            p.stuck = false;
            p.stuckReason = null;
            p.updatedAt = now;
            changed = true;
          }
          continue;
        }
        const allTerminal = tasks.every((t) => TERMINAL.includes(t.status));
        if (allTerminal) continue;
        const remaining = tasks.filter((t) => !['done', 'cancelled'].includes(t.status));
        const allBlockedOrEscalated = remaining.length > 0 && remaining.every((t) => ['blocked', 'escalated', 'failed', 'waiting_quota', 'stopped_for_revision'].includes(t.status));
        const noActive = !tasks.some((t) => this._running.has(t.id) || ['in_progress', 'review', 'assigned'].includes(t.status));
        // STUCK: executing, tidak ada kerja aktif, tidak ada queued yang bisa jalan, sisanya blocked/escalated/failed
        if (noActive && !hasQueuedRunnable && allBlockedOrEscalated) {
          const reasons = remaining.map((t) => `${t.title || t.id}: ${t.status}${t.blockedReason ? ` (${t.blockedReason})` : ''}`).slice(0, 6);
          const reason = `Proyek macet: tidak ada agen aktif; tugas tersisa blocked/escalated/gagal. ${reasons.join(' | ')}`.slice(0, 800);
          if (p.status !== 'stuck' || p.stuckReason !== reason) {
            p.status = 'stuck';
            p.stuck = true;
            p.stuckReason = reason;
            p.stuckAt = p.stuckAt || now;
            p.updatedAt = now;
            changed = true;
          }
        }
      }
    }, { save: false });
    if (changed) {
      if (typeof this.store.saveNow === 'function') this.store.saveNow(); else this.store.save();
      this.broadcast('projects', null);
    }
    return changed;
  }

  _resetTaskForRerun(s, taskId, note = 'Dijalankan ulang') {
    const t = (s.tasks || []).find((x) => x.id === taskId);
    if (!t) return null;
    t.history = [...(t.history || []), {
      at: Date.now(), fromStatus: t.status, note,
      result: String(t.result || '').slice(0, 4000),
      steps: Array.isArray(t.steps) ? t.steps.slice(-20) : [],
      review: t.review || null,
    }].slice(-20);
    if (t.archivedAt) { t.archivedAt = null; t.archivedReason = null; }
    t.status = 'queued';
    t.completedAt = null;
    t.review = null;
    t.reviewStartedAt = null;
    t.startedAt = null;
    t.escalatedTo = null;
    t.escalatedAt = null;
    t.stoppedAt = null;
    t.stopNote = null;
    t.resultTruncated = false;
    t.quotaRetryAt = null;
    t.quotaRetryCount = 0;
    t.quotaWaitReason = '';
    t.quotaCancelled = false;
    t.blockedReason = null;
    t.blockedBy = [];
    t.queueReason = null;
    t.resumeAfterRestart = false;
    // Keputusan pengguna diambil (jalankan ulang manual) -> penanda tunggu keputusan dibersihkan.
    t.needsUserDecision = false;
    t.decisionAt = null;
    t.decisionReason = null;
    return t;
  }

  executeTask(taskId, opts = {}) {
    const st = this.store.get();
    const task = (st.tasks || []).find((t) => t.id === taskId);
    if (!task) return { ok: false, error: 'Tugas tidak ditemukan' };
    if (this.isPendingSpecReview(task, st)) return { ok: false, error: 'Tugas menunggu rekonsiliasi spesifikasi tercatat.' };
    if (this._running.has(taskId)) return { ok: false, error: 'Tugas sedang berjalan.' };

    // Jika dependensi escalated/blocked/waiting_quota/failed/stopped_for_revision -> eksekusi dependensi duluan (berurutan).
    const deps = Array.isArray(task.dependsOnTaskIds) ? task.dependsOnTaskIds : [];
    if (deps.length) {
      const all = st.tasks || [];
      const depTasks = deps.map((id) => all.find((x) => x.id === id)).filter(Boolean);
      const problemDep = depTasks.find((d) => ['escalated', 'blocked', 'waiting_quota', 'failed', 'stopped_for_revision'].includes(d.status));
      if (problemDep) {
        const seen = new Set(Array.isArray(opts._seen) ? opts._seen : []);
        if (seen.has(problemDep.id)) {
          return { ok: false, error: `Siklus dependensi terdeteksi pada "${problemDep.title || problemDep.id}".` };
        }
        seen.add(taskId);
        const depRes = this.executeTask(problemDep.id, { ...opts, _seen: [...seen], _parentTaskId: taskId });
        return { ok: true, delegatedToDependency: true, dependencyId: problemDep.id, dependencyStatus: problemDep.status, note: `Dependensi "${problemDep.title || problemDep.id}" (${problemDep.status}) dijalankan duluan; tugas ini akan lanjut setelah dependensi selesai.`, depResult: depRes };
      }
      // kalau dep masih queued/in_progress, jangan dobel
      const pendingDep = depTasks.find((d) => d && !['done', 'cancelled'].includes(d.status));
      if (pendingDep && ['queued', 'in_progress', 'review', 'assigned'].includes(pendingDep.status)) {
        return { ok: true, waitingDependency: true, dependencyId: pendingDep.id, note: `Menunggu dependensi "${pendingDep.title || pendingDep.id}" (${pendingDep.status}).` };
      }
    }

    const reason = String(opts.note || 'Execute manual dari UI').slice(0, 300);
    // Pastikan agen penanggung jawab ada; bila hilang, pilih ulang dari divisi (tanpa membuat tugas baru).
    let agentNote = '';
    if (!(st.agents || []).some((a) => a.id === task.assignedTo)) {
      const fallbackAgent = this.pickAgent(task.department || 'brain');
      if (fallbackAgent) {
        agentNote = `Agen penanggung jawab sebelumnya tidak ditemukan; ditugaskan ke ${fallbackAgent.name || fallbackAgent.id}.`;
        this.store.update((s) => {
          const t = (s.tasks || []).find((x) => x.id === taskId);
          if (t) t.assignedTo = fallbackAgent.id;
        });
      }
    }
    this.store.update((s) => {
      const t = (s.tasks || []).find((x) => x.id === taskId);
      if (!t) return;
      this._resetTaskForRerun(s, taskId, reason);
      if (agentNote) t.assignmentNote = agentNote;
    });
    // buka dependen yang diblokir tugas ini? tidak - kita just rerun this task.
    try { this.reopenDependents(taskId); } catch (err) { console.error('[execute-reopen]', err.message); }
    // reopen project if needed
    try {
      const t2 = this.store.get().tasks.find((x) => x.id === taskId);
      if (t2?.projectId) {
        this.store.update((s) => {
          const p = (s.projects || []).find((x) => x.id === t2.projectId);
          if (!p) return;
          if (['done', 'stuck', 'waiting_confirm'].includes(p.status)) {
            p.status = 'executing';
            p.updatedAt = Date.now();
            p.finishedAt = null;
            p.outcome = null;
            p.failedTaskIds = [];
            p.stuck = false;
            p.stuckReason = null;
            p.report = String(p.report || '') + `\n\n[Execute ${new Date().toLocaleString('id-ID')}] Jalankan ulang: "${t2.title}".`;
          }
        });
      }
    } catch (err) { console.error('[execute-project-reopen]', err.message); }

    this.refreshBlockedTasks();
    // pastikan task target tetap queued (refreshBlockedTasks bisa mem-block kalau dep belum done)
    const after = this.store.get().tasks.find((x) => x.id === taskId);
    if (after && after.status === 'blocked') {
      // Jika diblok karena dep escalated/blocked, itu kasus di atas seharusnya sudah ditangani; kembalikan status jelas.
      return { ok: false, blocked: true, error: after.blockedReason || 'Tugas masih diblokir dependensi.' , taskId };
    }
    this.store.activity(`Execute manual: "${task.title}"`, 'info', task.assignedTo || 'nova');
    this.broadcast('task', null);
    this.broadcast('projects', null);
    // Jalankan jika slot tersedia; kalau penuh akan antre (drain saat task lain selesai).
    this.drainQueuedTasks(true);
    // kalau masih belum jalan dan slot tersedia, coba langsung.
    const now = this.store.get().tasks.find((x) => x.id === taskId);
    if (now && now.status === 'queued' && !this._running.has(taskId) && this._running.size < this.maxConcurrentTasks()) {
      this.processTask(taskId).catch((err) => console.error('[execute]', taskId, err.message));
    }
    const finalTask = this.store.get().tasks.find((x) => x.id === taskId);
    // Antre jelas bila slot penuh
    if (finalTask && finalTask.status === 'queued') {
      const max = this.maxConcurrentTasks();
      if (this._running.size >= max) {
        this.store.update((s) => {
          const t = (s.tasks || []).find((x) => x.id === taskId);
          if (t && t.status === 'queued') t.queueReason = `Antre: ${this._running.size}/${max} slot kerja terpakai. Akan jalan otomatis saat slot kosong.`;
        });
        this.broadcast('task', null);
      }
    }
    const finalNow = this.store.get().tasks.find((x) => x.id === taskId);
    return {
      ok: true,
      taskId,
      status: finalNow?.status,
      queued: finalNow?.status === 'queued',
      queueReason: finalNow?.queueReason || null,
      note: `Tugas dijalankan ulang di tempat (riwayat/bukti lama tetap nyambung).${finalNow?.status === 'queued' ? ' Status: antre (slot penuh, akan lanjut otomatis).' : ''}`,
    };
  }

  executeProject(projectId) {
    const st = this.store.get();
    const p = (st.projects || []).find((x) => x.id === projectId);
    if (!p) return { ok: false, error: 'Proyek tidak ditemukan' };
    const tasks = (st.tasks || []).filter((t) => t.projectId === projectId && !t.archivedAt);
    if (!tasks.length) return { ok: false, error: 'Proyek tidak punya tugas.' };
    // pilih kandidat: escalated/blocked/waiting_quota/failed/stopped_for_revision yang bukan QA blocked-by-dep normal, urut berdasarkan prioritas
    const order = { escalated: 0, waiting_quota: 1, failed: 2, stopped_for_revision: 3, blocked: 4, queued: 5 };
    const candidates = tasks
      .filter((t) => ['escalated', 'blocked', 'waiting_quota', 'failed', 'stopped_for_revision', 'queued'].includes(t.status))
      .sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9));
    if (!candidates.length) return { ok: false, error: 'Tidak ada tugas yang bisa dieksekusi (semua sudah selesai/berjalan).' };
    // Jika kandidat adalah blocked karena dep escalated/blocked, executeTask akan mendelegasikan ke dep.
    const target = candidates[0];
    const res = this.executeTask(target.id, { note: `Execute proyek "${p.title || p.id}"` });
    // pastikan status proyek bukan stuck
    this.store.update((s) => {
      const pp = (s.projects || []).find((x) => x.id === projectId);
      if (pp && pp.status === 'stuck') { pp.status = 'executing'; pp.stuck = false; pp.stuckReason = null; pp.updatedAt = Date.now(); }
    });
    this.markStuckProjects();
    this.broadcast('projects', null);
    return { ok: true, projectId, targetTaskId: target.id, result: res };
  }

  stopProject(projectId, note = '') {
    const st = this.store.get();
    const p = (st.projects || []).find((x) => x.id === projectId);
    if (!p) return { ok: false, error: 'Proyek tidak ditemukan' };
    const reason = String(note || 'Dihentikan manual').slice(0, 300);
    const tasks = (st.tasks || []).filter((t) => t.projectId === projectId && !t.archivedAt && ['queued', 'in_progress', 'review', 'assigned'].includes(t.status));
    let stopped = 0;
    for (const t of tasks) {
      try { this.stopTask(t.id, reason); stopped++; } catch {}
    }
    this.store.update((s) => {
      const pp = (s.projects || []).find((x) => x.id === projectId);
      if (pp && pp.status === 'executing') { pp.status = 'stuck'; pp.stuck = true; pp.stuckReason = `Dihentikan manual: ${reason}`; pp.updatedAt = Date.now(); }
    });
    this.broadcast('projects', null);
    return { ok: true, projectId, stopped };
  }

  closeProject(projectId, reason = '', confirmed = false) {
    const st = this.store.get();
    const p = (st.projects || []).find((x) => x.id === projectId);
    if (!p) return { ok: false, error: 'Proyek tidak ditemukan' };
    if (!confirmed) return { ok: false, requiresConfirm: true, error: 'Konfirmasi diperlukan untuk menutup proyek.' };
    const note = String(reason || 'Ditutup manual (duplikat/sudah diterapkan/dibatalkan)').slice(0, 400);
    this.store.update((s) => {
      const pp = (s.projects || []).find((x) => x.id === projectId);
      if (!pp) return;
      pp.status = 'closed';
      pp.closedAt = Date.now();
      pp.closedReason = note;
      pp.stuck = false;
      pp.stuckReason = null;
      pp.updatedAt = Date.now();
      // hentikan tugas aktif/antre proyek ini agar tidak tampil sebagai executing
      for (const t of (s.tasks || [])) {
        if (t.projectId !== projectId) continue;
        if (['queued', 'in_progress', 'review', 'assigned', 'blocked', 'waiting_quota'].includes(t.status)) {
          t.history = [...(t.history || []), { at: Date.now(), fromStatus: t.status, note: `Proyek ditutup: ${note}`, result: String(t.result || '').slice(0, 1000), steps: [] }].slice(-20);
          t.status = 'cancelled';
          t.completedAt = Date.now();
          t.blockedReason = `Proyek ditutup: ${note}`;
          const a = (s.agents || []).find((x) => x.id === t.assignedTo && x.taskId === t.id);
          if (a) { a.status = 'idle'; a.taskId = null; a.target = this.restTarget(a, s); a.thought = 'Proyek ditutup.'; }
        }
      }
    });
    this.store.activity(`Proyek ditutup: "${p.title || p.id}" — ${note}`, 'warn', 'nova');
    if (typeof this.store.saveNow === 'function') this.store.saveNow(); else this.store.save();
    this.broadcast('projects', null);
    this.broadcast('task', null);
    this.broadcast('agents', null);
    return { ok: true, projectId, status: 'closed' };
  }

  /* ========================= Eksekusi tugas ========================= */
  async processTask(taskId) {
    if (this._running.has(taskId)) return;
    let task = this.store.get().tasks.find((t) => t.id === taskId);
    if (task && this.isPendingSpecReview(task)) {
      if (task.status !== 'pending_spec_review' && !['done', 'completed', 'failed', 'cancelled', 'archived', 'escalated', 'stuck'].includes(String(task.status || '').toLowerCase())) {
        this.store.update((state) => {
          const row = state.tasks.find((item) => item.id === taskId);
          if (row) { row.pendingSpecReviewResumeStatus = row.status; row.pending_spec_review = true; row.status = 'pending_spec_review'; }
        });
      }
      return;
    }
    if (!task || !['queued', 'assigned'].includes(task.status)) return;
    if (task.projectId) {
      const project = (this.store.get().projects || []).find((item) => item.id === task.projectId);
      const current = project ? this.buildFinalSpecification(project) : null;
      const isQaTask = String(task.department || '').toLowerCase() === 'qa';
      const taskRequirements = new Set(isQaTask
        ? (Array.isArray(task.verificationIds) ? task.verificationIds : [])
        : (Array.isArray(task.requirementIds) ? task.requirementIds : []));
      const activeRequirementIds = new Set((current?.active || []).map((item) => item.id));
      const validCurrentTask = taskRequirements.size > 0 && [...taskRequirements].every((id) => activeRequirementIds.has(id))
        && Number(task.specVersion) === Number(current?.version);
      const confirmedCurrentSpec = Number(project?.confirmedSpecVersion) === Number(current?.version);
      const safeUnaffectedWork = project?.status === 'planning' && validCurrentTask;
      if (project?.needsSpecReview) return;
      const reconciledForThisSpec = !!task.pendingSpecReviewReconciledAt
        && Number(project?.specReconciliation?.specVersion) === Number(task.specVersion)
        && String(project?.specReconciliation?.specHash || '') === String(project?.confirmedSpecHash || '');
      if (!project || !current || (!confirmedCurrentSpec && !safeUnaffectedWork) || (!validCurrentTask && !reconciledForThisSpec)) {
        this.store.update((state) => {
          const row = (state.tasks || []).find((item) => item.id === taskId);
          if (row) { row.status = 'stale'; row.staleAt = Date.now(); row.blockedReason = 'Tugas ditahan: persetujuan/specVersion proyek tidak lagi cocok.'; }
        });
        this.broadcast('task', null);
        return;
      }
    }
    // Jalankan tugas proyek hanya oleh pemilik bagian terpilih; kepala divisi
    // tetap menjadi jalur sinkronisasi, bukan anggota eksekusi acak.
    const initialTeam = task.projectId ? this.projectTeam(task.projectId) : null;
    if (initialTeam && task.teamOwnerId) {
      const owner = (this.store.get().agents || []).find((a) => a.id === task.teamOwnerId);
      if (!owner || !this.teamAllowsAgent(task.projectId, owner.id)) {
        const reason = `Pemilik bagian ${task.teamPartId || '-'} tidak valid/terpilih; tugas ditahan, model tidak dipanggil.`;
        this.store.update((s) => { const t = (s.tasks || []).find((x) => x.id === taskId); if (t) { t.status = 'blocked'; t.blockedReason = reason; } });
        this.broadcast('task', null);
        return;
      }
      if (task.assignedTo !== owner.id) {
        this.store.update((s) => { const t = (s.tasks || []).find((x) => x.id === taskId); if (t) t.assignedTo = owner.id; });
        task = this.store.get().tasks.find((t) => t.id === taskId) || task;
      }
    }
    // Penjaga QA: tidak boleh berjalan sebelum seluruh Engineering proyeknya berbukti.
    const qaBlock = this.qaDependencyBlocker(task);
    if (qaBlock) {
      this.store.update((s) => {
        const t = (s.tasks || []).find((x) => x.id === taskId);
        if (!t || t.status !== 'queued') return;
        t.status = 'blocked';
        t.blockedReason = qaBlock;
        t.blockedBy = (s.tasks || []).filter((x) => x.projectId === t.projectId && String(x.department || '').toLowerCase() !== 'qa' && !x.archivedAt).map((x) => x.id);
      });
      this.broadcast('task', null);
      return;
    }
    // Penjaga dependensi (defense in depth): jangan jalankan bila pendahulu belum selesai.
    if (Array.isArray(task.dependsOnTaskIds) && task.dependsOnTaskIds.length) {
      const all = this.store.get().tasks || [];
      const deps = task.dependsOnTaskIds.map((id) => all.find((x) => x.id === id));
      const notDone = deps.some((d) => !d || d.status !== 'done');
      if (notDone) {
        this.refreshBlockedTasks();
        return;
      }
    }
    const agent = this.store.get().agents.find((a) => a.id === task.assignedTo);
    if (!agent) return;
    const teamBlock = this.teamCallBlocker(task, agent);
    if (teamBlock) {
      this.store.update((s) => { const t = (s.tasks || []).find((x) => x.id === taskId); if (t && ['queued', 'assigned'].includes(t.status)) { t.status = 'blocked'; t.blockedReason = teamBlock; } });
      this.broadcast('task', null);
      return;
    }
    // Maks 1 tugas berjalan per agen.
    const agentBusy = [...this._running].some((id) => {
      const t = this.store.get().tasks.find((x) => x.id === id);
      return t && t.assignedTo === agent.id;
    });
    if (agentBusy) return;
    // Batas global: maksimal 2 agen/tugas berjalan bersamaan di seluruh sistem.
    const globalMax = this.maxConcurrentTasks();
    if (this._running.size >= globalMax) {
      this.store.update((s) => {
        const t = (s.tasks || []).find((x) => x.id === taskId);
        if (t && t.status === 'queued') t.queueReason = `Antre: batas ${globalMax} tugas berjalan bersamaan tercapai.`;
      });
      this.broadcast('task', null);
      return;
    }
    this._running.add(taskId);
    if (this._stopRequested) this._stopRequested.delete(taskId);
    this.captureWorkspaceSnapshot(taskId);

    this.store.update((s) => {
      const t = s.tasks.find((x) => x.id === taskId);
      t.status = 'in_progress';
      t.startedAt = Date.now();
      t.runGeneration = Math.max(0, Number(t.runGeneration) || 0) + 1;
      t.runId = randomUUID();
      t.resumeAfterRestart = false;
      const a = s.agents.find((x) => x.id === agent.id);
      a.status = 'walking';
      a.taskId = taskId;
      a.thought = `Menuju meja: ${task.title}`;
      a.thoughtLockUntil = Date.now() + 20000;
      a.bubbleUntil = Date.now() + 10000;
      a.target = { ...a.desk };
    });
    this.broadcast('task', null);
    this.broadcast('agents', null);
    this.store.activity(`${agent.name} mulai mengerjakan "${task.title}"`, 'start', agent.id);

    const projectSpecBlock = this.projectSpecBlock(task);
    const messages = [
      { role: 'system', content: this.rolePrompt(agent, task) },
      { role: 'user', content: `TUGAS:\nJudul: ${task.title}\nDeskripsi: ${task.description || '(tidak ada deskripsi tambahan)'}${projectSpecBlock}${this.teamContextBlock(task, agent)}` },
    ];
    const missingSeen = new Set();
    const missingTools = [];
    const memoryPrompt = this.memoryPromptForTask(agent, task);
    if (memoryPrompt) {
      messages.splice(1, 0, {
        role: 'system',
        content: memoryPrompt,
      });
    }

    try {
      await this.prefetchFacts(`${task.title} ${task.description}`, agent.id, task.id, messages, task.department);
      this.broadcast('task', null);

      let finalText = null;
      let usedOffline = false;
      let maxRounds = Math.max(1, Math.min(4, this.store.get().settings.maxToolRounds || 3));
      
      // Backend tasks: naikkan batas putaran untuk mencapai semua langkah checklist
      if (task._isBackendTask) {
        maxRounds = Math.min(8, maxRounds + 3);
      }

      for (let round = 0; round <= maxRounds; round++) {
        if (this._stopRequested?.has(taskId)) {
          finalText = `[Dihentikan untuk revisi saat eksekusi] ${this.store.get().tasks.find((x) => x.id === taskId)?.stopNote || ''}`.trim();
          usedOffline = true;
          break;
        }
        
        // Backend checklist: periksa progress & instruksi langkah berikutnya
        if (task._isBackendTask && task.backendChecklist && round > 0 && round < maxRounds) {
          const curTask = this.store.get().tasks.find((x) => x.id === taskId);
          const steps = curTask?.steps || [];
          const checkSteps = {
            checkServerJs: steps.some((s) => /server\.js|workspace/.test(s.output || '') && s.ok),
            createDatabase: steps.some((s) => /contacts\.db|sqlite|CREATE TABLE/.test(s.output || '') && s.ok),
            postMessage: steps.some((s) => /POST.*api\/contact|201|success.*true/.test(s.output || '') && s.ok),
            selectReadback: steps.some((s) => /SELECT|read.?back|message|tes-qa|bukti/.test(s.output || '') && s.ok),
            screenshotUrl: steps.some((s) => s.tool === 'screenshot_url' && s.ok),
          };
          
          // Instruksi dinamis untuk langkah yang masih kurang
          let nextSteps = [];
          if (!checkSteps.checkServerJs) nextSteps.push('Pastikan server.js ada atau dibuat di workspace');
          if (!checkSteps.createDatabase) nextSteps.push('Jalankan perintah untuk membuat contacts.db (sqlite3 atau Python)');
          if (!checkSteps.postMessage) nextSteps.push('Kirim satu pesan tes ke POST /api/contact dengan nama, email, message');
          if (!checkSteps.selectReadback) nextSteps.push('Baca kembali pesan itu dengan SELECT dari contacts.db untuk verifikasi');
          if (!checkSteps.screenshotUrl) nextSteps.push('Ambil screenshot halaman http://127.0.0.1:3000/ ke file PNG');
          
          if (nextSteps.length > 0 && round < maxRounds - 1) {
            messages.push({
              role: 'user',
              content: `[Checklist backend] Langkah yang masih diperlukan (prioritas urutan):\n${nextSteps.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n\nPanggil tool untuk menyelesaikan langkah tersebut satu per satu.`,
            });
          }
        }
        
        let raw;
        try {
          raw = await this.callAgent(messages, agent, { task });
        } catch (err) {
          if (this.isQuotaExhaustedError(err)) throw err;
          finalText = this.offlineResult(task, agent) + `\n\n_Catatan koneksi: ${err.message}_`;
          usedOffline = true;
          break;
        }
        const callMeta = { ...(this._lastCallMeta || {}) };
        messages.push({ role: 'assistant', content: raw });
        const parsed = this.llm.parseJson(raw) || {};
        const rawTruncated = !!callMeta.truncated || this.looksTruncated(raw, callMeta.finishReason || '', 'json');

        for (const req of this.collectMissingTools(parsed, raw, missingSeen)) missingTools.push(req);
        const calledTool = this.normalizeToolName(parsed.tool);
        if (calledTool && !this.toolNames.has(calledTool) && !missingSeen.has(calledTool)) {
          missingSeen.add(calledTool);
          missingTools.push({
            name: String(parsed.tool).trim().slice(0, 60),
            reason: 'Agen mencoba memanggil tool ini, tetapi belum terdaftar di Agent Office.',
            at: Date.now(),
          });
        }

        if (parsed.notes && !finalText) finalText = String(parsed.notes);

        const sudahSimpan = task.requiresFile && (this.store.get().tasks.find((x) => x.id === taskId)?.steps || [])
          .some((s) => s.tool === 'write_file' && s.ok);
        let finalMentah = parsed.final ? String(parsed.final)
          : (!parsed.tool && raw ? raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').slice(0, 4000) : null);

        // Hasil terpotong (finish_reason length / JSON belum tertutup / teks menggantung):
        // lanjutkan otomatis dulu, jangan diserahkan ke QA dalam keadaan terpotong.
        let truncatedRecovered = false;
        if (rawTruncated && !parsed.tool) {
          const partial = parsed.final ? String(parsed.final) : this.extractPartialFinal(raw);
          const seed = String(partial || finalMentah || '').trim();
          if (seed) {
            const lanjut = await this.completeTruncatedResult(seed, agent, task, { maxRounds: 2, finishReason: callMeta.finishReason || '' });
            finalMentah = lanjut.text;
            truncatedRecovered = lanjut.continuations > 0;
            if (lanjut.continuations > 0) {
              this.store.activity(`${agent.name} melanjutkan hasil terpotong (${lanjut.continuations} lanjutan) untuk "${task.title}"`, 'info', agent.id);
            }
            if (lanjut.stillTruncated) {
              finalMentah = `${finalMentah}\n\n[Catatan sistem: keluaran model terpotong dan belum sepenuhnya lengkap setelah ${lanjut.continuations} lanjutan.]`;
            }
          }
        }
        if (finalMentah) {
          if (task.requiresFile && !sudahSimpan && round < maxRounds) {
            messages.push({
              role: 'user',
              content: `Hasil sudah kamu susun, tetapi BELUM disimpan ke file. WAJIB panggil write_file dengan path "${task.requiresFile}" dan content = seluruh isi hasil tersebut. Jangan mengirim final lagi sebelum tool write_file berhasil.`,
            });
            continue;
          }
          finalText = finalMentah;
          if (truncatedRecovered) task._truncatedRecovered = true;
          break;
        }

        if (parsed.tool) {
          let toolToUse = String(parsed.tool || '').trim();
          let argsToUse = parsed.args || {};
          let correctionNote = '';
          
          // Auto-correction: tool tidak terdaftar → auto-map ke tool yang benar
          if (!this.toolNames.has(this.normalizeToolName(toolToUse))) {
            const toolLower = toolToUse.toLowerCase();
            if (['shell', 'cmd', 'bash', 'powershell', 'command'].includes(toolLower)) {
              // Auto-correct shell-like tools ke run_command
              toolToUse = 'run_command';
              if (!argsToUse.command && argsToUse.code) {
                argsToUse = { command: String(argsToUse.code).trim() };
              }
              correctionNote = `\n[Auto-correction] Tool "${parsed.tool}" tidak terdaftar. Dipetakan ke run_command.`;
              messages.push({
                role: 'user',
                content: `[Koreksi sistem] Anda memanggil tool "${parsed.tool}" yang tidak terdaftar. Sistem otomatis memetakan ke tool yang benar: "run_command". Perintah Anda telah diterima dan akan dijalankan.${correctionNote}`,
              });
            }
          }
          
          const normalizedTool = this.normalizeToolName(toolToUse);
          const allowed = !this.tools.allowedForAgent || this.tools.allowedForAgent(normalizedTool, { agentId: agent.id });
          const res = allowed
            ? await this.tools.execute(toolToUse, argsToUse, { agentId: agent.id, taskId })
            : { ok: false, output: `Akses ditolak: tool "${toolToUse}" tidak diizinkan untuk divisi ${agent.department}.` };
          const step = {
            at: Date.now(), tool: toolToUse, args: argsToUse, ok: res.ok,
            output: (res.output || '').slice(0, 2000) + correctionNote,
            ...(res.screenshot ? { screenshot: res.screenshot } : {}),
            ...(res.file ? { file: res.file } : {}),
          };
          this.store.update((s) => {
            const t = s.tasks.find((x) => x.id === taskId);
            if (t) t.steps.push(step);
          });
          this.broadcast('task', null);

          let delegationNote = '';
          if (res.delegation) {
            const depts = this.store.DEPARTMENTS || this.store.get().departments || {};
            const targetDept = res.delegation.department && depts[res.delegation.department]
              ? res.delegation.department
              : (res.delegation.department || task.department);
            const projectTeam = task.projectId ? this.projectTeam(task.projectId) : null;
            const selectedDeptMember = projectTeam
              ? this.teamMembersFor(task.projectId, targetDept)[0]
              : null;
            const pickAsMember = projectTeam ? !!selectedDeptMember : !!(agent.isHead && targetDept === agent.department);
            const allTasks = this.store.get().tasks || [];
            let depth = 0; let cur = task;
            while (cur && cur.parentId && depth < 10) { depth++; cur = allTasks.find((x) => x.id === cur.parentId); }
            const childCount = allTasks.filter((x) => x.parentId === taskId).length;
            if (depth >= 2) {
              delegationNote = '\n[Delegasi ditolak: kedalaman sub-tugas maksimal (2) tercapai. Selesaikan sendiri.]';
            } else if (childCount >= 4) {
              delegationNote = '\n[Delegasi ditolak: batas 4 sub-tugas per tugas induk tercapai. Selesaikan sendiri.]';
            } else {
              const sub = await this.createTask({
                ...res.delegation,
                department: targetDept,
                parentId: taskId,
                projectId: task.projectId || null,
                specVersion: task.specVersion || null,
                requirementIds: Array.isArray(task.requirementIds) ? task.requirementIds : [],
                assignedTo: selectedDeptMember?.id || undefined,
                pickAsMember,
                _bypassProjectIntake: true,
                description: `${res.delegation.description}\n\n(Didelegasikan oleh ${agent.name} dari tugas "${task.title}")`,
              });
              if (sub && sub.id && task.projectId) {
                this.store.update((st) => {
                  const p = (st.projects || []).find((x) => x.id === task.projectId);
                  if (p) { p.taskIds = [...new Set([...(p.taskIds || []), sub.id])]; p.updatedAt = Date.now(); }
                  if (selectedDeptMember) {
                    const child = (st.tasks || []).find((x) => x.id === sub.id);
                    if (child) { child.assignedTo = selectedDeptMember.id; child.teamOwnerId = selectedDeptMember.id; child.teamDept = targetDept; }
                  }
                });
                this.broadcast('projects', null);
              }
            }
          }
          messages.push({ role: 'user', content: `HASIL TOOL ${parsed.tool}:\n${res.output}${delegationNote}\n\nLanjutkan: gunakan tool lain atau berikan {"final": "..."} bila selesai.` });
          continue;
        }

        if (round === maxRounds) {
          finalText = finalText || `Selesai diproses setelah ${maxRounds} putaran tool.`;
        }
      }

      // Jaring pengaman: bila agen sampai putaran terakhir belum memanggil write_file,
      // teks hasilnya tetap disimpan sebagai file nyata di workspace.
      if (task.requiresFile && finalText) {
        const stepsSegera = this.store.get().tasks.find((x) => x.id === taskId)?.steps || [];
        if (!stepsSegera.some((s) => s.tool === 'write_file' && s.ok)) {
          try {
            const res = await this.tools.execute('write_file', {
              path: task.requiresFile,
              content: finalText,
            }, { agentId: agent.id, taskId });
            this.store.update((s) => {
              const t = s.tasks.find((x) => x.id === taskId);
              if (t) t.steps.push({
                at: Date.now(), tool: 'write_file', args: { path: task.requiresFile },
                ok: res.ok, output: (res.output || '').slice(0, 2000),
                ...(res.file ? { file: res.file } : {}),
              });
            });
            if (!res.ok) finalText += `\n\n[Catatan] File belum tersimpan: ${res.output}`;
          } catch (err) {
            finalText += `\n\n[Catatan] File belum tersimpan: ${err.message}`;
          }
        }
      }

      const taskSteps = this.store.get().tasks.find((x) => x.id === taskId)?.steps || [];
      let result0 = this.stripFakeImages(finalText || 'Tugas selesai tanpa ringkasan dari model.', taskSteps);
      // Jaring pengaman akhir: bila hasil akhir masih terpotong, lengkapi dulu sebelum QA.
      let truncatedFinal = this.looksTruncated(result0, '', 'text');
      if (truncatedFinal) {
        const lanjut = await this.completeTruncatedResult(result0, agent, task, { maxRounds: 2 });
        if (lanjut.continuations > 0) {
          result0 = lanjut.text;
          truncatedFinal = lanjut.stillTruncated;
          this.store.activity(`${agent.name} melengkapi hasil terpotong (${lanjut.continuations} lanjutan) untuk "${task.title}"`, 'info', agent.id);
        }
      }
      const daftarTool = missingTools.map((m) => `${m.name} — ${m.reason}`).join('; ');
      const result = missingTools.length
        ? `${result0}\n\n[Tool dibutuhkan (belum tersedia)]: ${daftarTool}.`
        : result0;
      if (task.projectId) {
        const latestTask = this.store.get().tasks.find((x) => x.id === taskId);
        const latestProject = (this.store.get().projects || []).find((x) => x.id === task.projectId);
        const latestSpec = latestProject ? this.buildFinalSpecification(latestProject) : null;
        const latestTaskReqs = new Set(Array.isArray(latestTask?.requirementIds) ? latestTask.requirementIds : []);
        const activeReqIds = new Set((latestSpec?.active || []).map((item) => item.id));
        const validAgainstLatest = latestTaskReqs.size > 0 && [...latestTaskReqs].every((id) => activeReqIds.has(id))
          && Number(latestTask?.specVersion) === Number(latestSpec?.version);
        const stillAllowed = Number(latestProject?.confirmedSpecVersion) === Number(latestSpec?.version)
          || (latestProject?.status === 'planning' && validAgainstLatest);
        if (!latestTask || latestTask.status === 'stale' || !latestProject || !stillAllowed || !validAgainstLatest) {
          this.store.update((s) => {
            const t = (s.tasks || []).find((x) => x.id === taskId);
            if (t) {
              t.status = 'stale';
              t.staleAt = t.staleAt || Date.now();
              t.blockedReason = 'Hasil ditahan: spesifikasi proyek berubah selama tugas berjalan.';
            }
          });
          this.store.activity(`Hasil tugas proyek ditahan karena versi spesifikasi berubah: "${task.title}"`, 'warn', agent.id);
          this.broadcast('task', null);
          return;
        }
      }
      this.store.update((s) => {
        const t = s.tasks.find((x) => x.id === taskId);
        // Tugas bisa hilang bila pengguna menekan Reset saat tugas masih berjalan.
        if (!t) return;
        t.status = 'review';
        t.result = result;
        t.resultTruncated = !!truncatedFinal;
        if (missingTools.length) t.missingTools = missingTools;
        t.reviewStartedAt = Date.now();
        const a = s.agents.find((x) => x.id === agent.id);
        if (!a) return;
        a.status = 'walking';
        a.taskId = null;
        a.target = this.restTarget(a, s);
        if (missingTools.length) {
          a.missingTools = missingTools;
          a.thought = `Butuh tool: ${missingTools.map((m) => m.name).join(', ')}`.slice(0, 140);
          a.bubbleUntil = Date.now() + 5000;
        } else {
          a.thought = usedOffline ? 'Menunggu QA (mode offline)' : 'Menunggu review QA.';
        }
      });
      if (missingTools.length) {
        this.addMessage(
          agent.id,
          'agent',
          `Saya membutuhkan tool yang belum tersedia: ${daftarTool}. Tugas tetap saya selesaikan dengan kemampuan yang ada.`,
          'tool_request',
          null,
          taskId
        );
        this.store.activity(`${agent.name} melaporkan tool belum tersedia: ${missingTools.map((m) => m.name).join(', ')}`, 'warn', agent.id);
      }
      // Sematkan bukti nyata otomatis ke result sebelum diserahkan ke QA & ditampilkan di UI.
      this.attachEvidence(taskId);
      const resultWithEvidence = this.store.get().tasks.find((x) => x.id === taskId)?.result || result;
      this.addMessage(agent.id, 'agent', resultWithEvidence, 'task_result', null, taskId);
      this.store.activity(`${agent.name} menyerahkan "${task.title}" ke QA`, 'review', agent.id);
      this.broadcast('task', null);
      this.broadcast('agents', null);

      await this.reviewTask(taskId, agent.id, resultWithEvidence);
      const finished = this.store.get().tasks.find((x) => x.id === taskId);
      return finished?.result || result;
    } catch (err) {
      console.error('[processTask] gagal:', taskId, err);
      if (this.isQuotaExhaustedError(err)) {
        const scheduled = this.markTaskWaitingQuota(taskId, err, agent.id);
        if (scheduled?.stopped) {
          this.store.activity(`Kuota habis (batas percobaan tercapai): "${task.title}"`, 'error', agent.id);
          this.refreshBlockedTasks();
          this.maybeFinalizeProject(task.projectId);
        } else {
          this.store.activity(`Menunggu kuota (429): "${task.title}" — retry otomatis ${new Date(scheduled.nextRetryAt).toLocaleTimeString('id-ID')}`, 'warn', agent.id);
          this.refreshBlockedTasks();
        }
        return;
      }
      this.store.update((s) => {
        const t = s.tasks.find((x) => x.id === taskId);
        if (!t) return;
        t.status = 'failed';
        t.result = err.message;
        t.completedAt = Date.now();
        const a = s.agents.find((x) => x.id === agent.id);
        if (!a) return;
        a.status = 'idle';
        a.taskId = null;
        a.target = this.restTarget(a, s);
        a.thought = 'Ada kendala pada tugas terakhir.';
      });
      this.store.activity(`Gagal: "${task.title}" — ${err.message}`, 'error', agent.id);
      this.broadcast('task', null);
      this.refreshBlockedTasks();
      this.maybeFinalizeProject(task.projectId);
      throw err;
    } finally {
      this._running.delete(taskId);
      this.clearWorkspaceSnapshot(taskId);
      try { this.markStuckProjects(); } catch (e) { console.error('[stuck]', e.message); }
      try { this.drainQueuedTasks(); } catch (e) { console.error('[drain]', e.message); }
    }
  }

  /* ========================= Chat ========================= */
  guardChatIdentity(reply, userText) {
    const r = String(reply || '');
    const asksOthers = /pendapat\s+(rekan|mereka|kalian)|(rekan|mereka|kalian)[^.]{0,40}(pendapat|berpikir|pikir|diskusi|tanya)|di\s+antara\s+kalian/i.test(String(userText || ''));
    const pretends = /saya\s+(akan|telah|sudah|sedang)[^.]{0,60}(menanya|bertanya|tanya|minta\s+pendapat|berdiskusi|diskusi|cek|periksa)|pendapat\s+rekan-rekan\s+saya|dari\s+pendapat\s+rekan/i.test(r);
    if (!asksOthers || !pretends) return r;
    return 'Di chat ini saya hanya berbicara atas nama saya sendiri, jadi saya tidak bisa mengutip pendapat rekan seolah-olah saya sudah menanyakan mereka. Buka tombol Diskusi di lantai kantor: di sana setiap agen menjawab dengan modelnya sendiri dan saling menanggapi, bukan saya yang mewakili mereka.';
  }

  extractTextReply(raw) {
    const parsed = this.llm.parseJson(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const key of ['reply', 'final', 'response', 'isi', 'jawaban', 'text', 'content', 'isi_jawaban']) {
        const val = parsed[key];
        if (typeof val === 'string' && val.trim()) return val.trim();
      }
      const values = Object.values(parsed).filter((v) => typeof v === 'string' && v.trim());
      if (values.length === 1) return values[0].trim();
    }
    return String(raw || '').replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
  }

  hardenDiscussionReply(reply) {
    let out = String(reply || '').trim();
    if (!out) return out;
    const sebelum = out;
    const fallback = /maaf, saya belum bisa|belum bisa merangkum/i.test(out);
    // Buang pembuka setuju beserta penghubungnya saja — jangan memotong isi kalimat.
    out = out.replace(/^(?:saya\s+)?(?:sangat\s+)?(?:setuju|sepakat|benar|kagum|mengagumi)\b[\s,]*/i, '');
    out = out.replace(/^(?:(?:dengan|bahwa|tentang|atas|terhadap)\s+){1,2}(?:(?:pendapat|argumen|kesimpulan|akhir|poin)\s+)?(?:[A-Z][a-z]+\s+){0,2}/i, '');
    if (!out.trim()) return sebelum;
    out = out.trim();
    // Buang echo label transkrip dan potongan list yang ikut tersalin model.
    out = out.replace(/^putaran\s*\d+\s*[—–-]\s*[^\n]{0,40}?:\s*/i, '').trim();
    out = out.replace(/^[a-z]\.\s+/i, '').trim();
    if (!out) return sebelum;
    const kontras = /(namun|saya berbeda|bagaimana jika|sebaliknya|meski|tetapi)/i.test(out.slice(0, 240));
    if (!kontras && !fallback) {
      out = `Namun, ${out.charAt(0).toLowerCase()}${out.slice(1)}`;
    } else {
      out = out.charAt(0).toUpperCase() + out.slice(1);
    }
    return out.trim();
  }

  kataPenting(teks) {
    return new Set(String(teks || '').toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 3 && !this.STOPWORDS.has(w)));
  }

  kemiripanTeks(a, b) {
    const A = this.kataPenting(a);
    const B = this.kataPenting(b);
    if (!A.size || !B.size) return 0;
    let sama = 0;
    for (const w of A) if (B.has(w)) sama++;
    return sama / Math.min(A.size, B.size);
  }

  potonganSama(teks, calon) {
    const kata = String(teks || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
    const lain = String(calon || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
    if (kata.length < 10 || lain.length < 10) return false;
    const shingle = new Set();
    for (let i = 0; i <= lain.length - 10; i++) shingle.add(lain.slice(i, i + 10).join(' '));
    for (let i = 0; i <= kata.length - 10; i++) {
      if (shingle.has(kata.slice(i, i + 10).join(' '))) return true;
    }
    return false;
  }

  palingMirip(teks, daftar) {
    let teksMirip = '';
    let skor = 0;
    for (const calon of daftar) {
      const s = this.potonganSama(teks, calon) ? 1 : this.kemiripanTeks(teks, calon);
      if (s > skor) { skor = s; teksMirip = calon; }
    }
    return { teks: teksMirip, skor };
  }

  buangPengulangan(teks, daftar) {
    const kalimat = String(teks || '').split(/(?<=[.!?])\s+/).filter(Boolean);
    return kalimat.filter((k) => this.palingMirip(k, daftar).skor < 0.85).join(' ').trim();
  }

  /** Batasi sebuah promise dengan tenggat keras (agar chat tidak menggantung). */
  async withDeadline(promise, ms, label = 'operasi') {
    const limit = Math.max(500, Number(ms) || 60000);
    let timer;
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            const e = new Error(`${label} melebihi batas waktu ${Math.round(limit / 1000)}s`);
            e.timeout = true;
            reject(e);
          }, limit);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async chatWithAgent(agentId, text, chatScope = { scope: 'office', conversationId: 'office' }) {
    const agent = this.store.get().agents.find((a) => a.id === agentId) || this.store.get().agents[0];
    const conversationId = String(chatScope.conversationId || '');
    const riwayatSebelum = this.store.get().messages.filter((m) =>
      conversationId && m.conversationId === conversationId && m.scope !== 'legacy'
    ).slice(-8);
    const ulang = riwayatSebelum.some((m) => m.kind === 'user' && this.kemiripanTeks(m.text, text) > 0.72);
    // Pesan pengguna WAJIB tersimpan di riwayat walau balasan nanti gagal/timeout.
    this.addMessage(agent.id, 'user', text, 'chat', null, chatScope.taskId || null, chatScope);
    this.moveAgent(agent.id, { x: 480, y: 350 }, 'chatting', 'Membaca pesan...');

    const recent = riwayatSebelum.slice(-8).map((m) => ({
      role: m.kind === 'user' ? 'user' : 'assistant',
      content: `[${m.from}] ${m.text}`.slice(0, 700),
    }));
    const depts = this.store.DEPARTMENTS || this.store.get().departments || {};
    const active = chatScope.includeOfficeSummary === true
      ? this.store.get().tasks.filter((t) => ['queued', 'in_progress'].includes(t.status)).slice(0, 5)
        .map((t) => `- ${t.title} (${t.status}, ${t.assignedTo})`).join('\n') || '(tidak ada)'
      : '(tidak dilampirkan; ringkasan kantor harus diminta eksplisit)';

    const messages = [
      { role: 'system', content: `${this.rolePrompt(agent)}\n\nUntuk percakapan biasa, balas JSON: {"reply":"jawaban ringkas dan ramah dalam bahasa Indonesia (maks 200 kata)"}. JANGAN panggil tool untuk sapaan, identitas diri, atau pertanyaan umum. Panggil tool HANYA jika pengguna meminta aksi nyata pada file/perangkat — untuk menyimpan teks/rencana gunakan write_file, bukan generate_image; generate_image HANYA untuk file gambar yang diminta jelas. Jawab atas nama dirimu sendiri: DILARANG mengaku atau menjanjikan akan menanyakan/berdiskusi dengan agen lain bila belum ada catatan rapat nyata — katakan terus terang bahwa chat ini hanya suaramu dan arahkan ke tombol Diskusi. Tool yang tercantum dalam daftar TIDAK BOLEH dilaporkan missing. [TOOL_MISSING: ...] HANYA untuk kemampuan yang benar-benar tidak ada, misalnya email_api.${ulang ? '\n\nPengguna mengulang pertanyaan yang mirip. Jangan menyalin jawaban sebelumnya; berikan jawaban lebih ringkas atau sudut baru. Bila tidak ada info baru, katakan terus terang.' : ''}\n\nTugas aktif office:\n${active}` },
      ...recent,
      { role: 'user', content: text },
    ];

    const settings = this.store.get().settings || {};
    const perCallMs = Math.max(5000, Math.min(120000, Number(settings.chatTimeoutMs) || 60000));
    const totalMs = Math.max(perCallMs, Math.min(300000, Number(settings.chatTotalTimeoutMs) || perCallMs + 60000));
    const startedAt = Date.now();
    const sisaWaktu = () => Math.max(1000, totalMs - (Date.now() - startedAt));

    let reply = '';
    let gagal = false;
    const toolLogs = [];
    try {
      // Prefetch fakta (mis. system_info) juga dibatasi; kegagalannya tidak boleh
      // menggantung chat.
      try {
        await this.withDeadline(
          this.prefetchFacts(text, agent.id, null, messages, agent.department),
          Math.min(20000, sisaWaktu()),
          'prefetch tool',
        );
      } catch (err) {
        console.warn('[chat] prefetch dilewati:', err.message);
      }

      for (let round = 0; round < 3; round++) {
        if (sisaWaktu() <= 500) throw Object.assign(new Error('batas waktu chat habis'), { timeout: true });
        const raw = await this.withDeadline(
          this.llm.chat(messages, {
            model: agent.model || undefined,
            format: 'json',
            temperature: 0.5,
            timeoutMs: Math.min(perCallMs, sisaWaktu()),
            totalTimeoutMs: sisaWaktu(),
          }),
          sisaWaktu(),
          'LLM chat',
        );
        const parsed = this.llm.parseJson(raw);
        const panggilanTool = this.normalizeToolCall(parsed) || this.extractXmlToolCall(raw);
        if (panggilanTool) {
          if (round < 2) {
            const nama = String(panggilanTool.name || '').trim();
            const args = panggilanTool.args || {};
            let res;
            try {
              res = await this.withDeadline(
                this.tools.execute(nama, args, { agentId: agent.id, taskId: null }),
                Math.min(20000, sisaWaktu()),
                `tool ${nama}`,
              );
            } catch (err) {
              res = { ok: false, output: `Tool ${nama} gagal: ${err.message}` };
            }
            toolLogs.push({ tool: nama, ok: !!res.ok, output: String(res.output || '').slice(0, 1500) });
            messages.push({ role: 'assistant', content: raw });
            messages.push({
              role: 'user',
              content: `HASIL TOOL ${nama}:\n${res.output}\n\nSekarang jawab pengguna dengan JSON {"reply":"..."}. Jangan panggil tool lagi.`,
            });
            continue;
          }
          // Ronde terakhir masih minta tool: minta ringkasan teks sekali lagi
          // tanpa tool, lalu susun balasan dari hasil tool yang sudah ada.
          messages.push({ role: 'assistant', content: raw });
          messages.push({
            role: 'user',
            content: 'Jangan panggil tool lagi. Rangkum hasil yang sudah ada dan jawab pengguna sekarang dengan JSON {"reply":"..."}.',
          });
          const rawFinal = await this.withDeadline(
            this.llm.chat(messages, {
              model: agent.model || undefined,
              format: 'json',
              temperature: 0.5,
              timeoutMs: Math.min(perCallMs, sisaWaktu()),
              totalTimeoutMs: sisaWaktu(),
            }),
            sisaWaktu(),
            'LLM chat (ringkasan)',
          );
          const parsedFinal = this.llm.parseJson(rawFinal);
          const teksFinal = this.extractTextReply(rawFinal);
          if (teksFinal && !parsedFinal?.tool) { reply = teksFinal; break; }
          const ringkas = toolLogs.length
            ? toolLogs.map((t) => `- ${t.tool}: ${t.output.slice(0, 400).replace(/\s+/g, ' ')}`).join('\n')
            : '';
          reply = `Saya sudah menjalankan ${toolLogs.map((t) => t.tool).join(', ') || 'pemeriksaan'} untuk menjawab, tetapi model belum memberi ringkasan akhir. Hasil yang terbaca:\n${ringkas || '(kosong)'}\n\nSilakan ulangi pertanyaan atau persempit permintaannya agar saya bisa merangkum dengan tepat.`;
          break;
        }
        const chatMissing = this.collectMissingTools(parsed, raw, new Set());
        reply = this.extractTextReply(raw);
        if (!reply && chatMissing.length) {
          reply = `Saya membutuhkan tool yang belum tersedia: ${chatMissing.map((m) => m.name).join(', ')}.`;
        }
        if (chatMissing.length) {
          reply = `${reply}\n\n[Tool dibutuhkan (belum tersedia)]: ${chatMissing.map((m) => m.name).join(', ')}.`;
          this.store.update((s) => {
            const a = s.agents.find((x) => x.id === agent.id);
            if (a) a.missingTools = chatMissing;
          });
        }
        if (ulang && round === 0) {
          const jawabanLama = [...riwayatSebelum].reverse()
            .find((m) => m.kind === 'agent' && m.agentId === agent.id)?.text || '';
          if (jawabanLama && this.kemiripanTeks(reply, jawabanLama) > 0.75) {
            messages.push({
              role: 'user',
              content: `Jawabanmu terlalu mirip dengan jawabanmu sebelumnya: "${String(jawabanLama).slice(0, 300)}". Jangan mengulang atau memarafrasa kalimat itu. Berikan jawaban lebih ringkas atau sudut baru dengan JSON {"reply":"..."}.`,
            });
            continue;
          }
        }
        break;
      }
    } catch (err) {
      gagal = true;
      const deptLabel = (depts[agent.department] && depts[agent.department].label) || agent.department;
      const sebab = err?.timeout ? `waktu habis (${err.message})` : (err?.message || 'error tidak diketahui');
      const ringkasTool = toolLogs.length
        ? `\n\nHasil pemeriksaan yang sempat terbaca:\n${toolLogs.map((t) => `- ${t.tool}: ${t.output.slice(0, 300).replace(/\s+/g, ' ')}`).join('\n')}`
        : '';
      reply = `Halo! Ini ${agent.name} dari ${deptLabel}. LLM sedang tidak merespons (${sebab}), jadi saya jawab lokal dulu: pesan Anda sudah saya simpan dan saya siap membantu dengan "${String(text).slice(0, 160)}".${ringkasTool}\n\nCoba kirim ulang sebentar lagi, atau beri tugas lewat panel Tasks / periksa koneksi provider LLM di Settings.`;
      console.warn(`[chat] ${agent.id} gagal: ${sebab}`);
    } finally {
      // Status chatting TIDAK boleh menempel bila balasan gagal/timeout.
      if (gagal || !reply) {
        this.store.update((s) => {
          const a = s.agents.find((x) => x.id === agent.id);
          if (!a) return;
          a.status = a.taskId ? 'working' : 'idle';
          a.chatUntil = null;
          a.bubbleUntil = null;
          a.thought = a.taskId ? 'Kembali bekerja.' : 'Kembali ke meja.';
          a.target = { ...(a.desk || a.target) };
        });
        this.store.saveNow();
      }
    }

    reply = this.guardChatIdentity(reply, text);
    reply = this.stripFakeImages(reply, []);
    reply = this.stripToolMarkup(reply);
    // Balasan audit/checklist bisa panjang (status per item + pertanyaan);
    // batas lama 2500 memotong jawaban di tengah. Batasi lebih longgar.
    reply = String(reply || 'Maaf, saya belum bisa merangkum jawaban.').slice(0, 8000);
    reply = reply.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim();
    this.addMessage(agent.id, 'agent', reply, 'chat', null, chatScope.taskId || null, chatScope);
    this.store.update((s) => {
      const a = s.agents.find((x) => x.id === agent.id);
      if (a) {
        a.thought = reply.slice(0, 120);
        a.thoughtLockUntil = Date.now() + 10000;
        a.bubbleUntil = Date.now() + 5000;
        if (gagal) {
          // Balasan fallback lokal: status TIDAK boleh kembali 'chatting'.
          a.status = a.taskId ? 'working' : 'idle';
          a.chatUntil = null;
        } else {
          a.chatUntil = Date.now() + 5000;
          a.status = 'chatting';
        }
      }
    });
    this.store.saveNow();
    this.broadcast('agents', null);
    return reply;
  }

  /**
   * Normalisasi bentuk tool-call dari model:
   *  - {"tool":"read_file","args":{...}}
   *  - {"tool":{"name":"read_file","args":{...}}}
   *  - {"tool_call":{"name":"read_file","arguments":{...}}}
   * Mengembalikan { name, args } atau null bila bukan tool-call.
   */
  normalizeToolCall(parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    let raw = parsed.tool ?? parsed.tool_call ?? parsed.toolCall ?? parsed.function_call ?? null;
    if (raw == null) return null;
    if (typeof raw === 'string') {
      const name = this.normalizeToolName(raw);
      if (!name) return null;
      const args = (parsed.args && typeof parsed.args === 'object') ? parsed.args
        : (parsed.arguments && typeof parsed.arguments === 'object') ? parsed.arguments
          : {};
      return { name, args };
    }
    if (typeof raw === 'object') {
      const name = this.normalizeToolName(raw.name || raw.tool || '');
      if (!name) return null;
      let args = raw.args ?? raw.arguments ?? raw.parameters ?? {};
      if (typeof args === 'string') {
        try { args = JSON.parse(args); } catch { args = {}; }
      }
      if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};
      return { name, args };
    }
    return null;
  }

  /**
   * Model kadang mengeluarkan tool-call bergaya XML di luar JSON
   * (`<read_file>...</read_file>`) padahal diminta JSON. Ekstrak agar bisa
   * dijalankan, dan buang dari teks balasan.
   */
  extractXmlToolCall(raw) {
    const text = String(raw || '');
    const m = text.match(/<([a-z][a-z0-9_]{2,40})>\s*([\s\S]{0,600}?)<\/\1>/i);
    if (!m) return null;
    const name = this.normalizeToolName(m[1]);
    if (!this.toolNames.has(name)) return null;
    const args = {};
    const body = m[2];
    for (const a of body.matchAll(/<([a-z][a-z0-9_]*)>\s*([\s\S]*?)\s*<\/\1>/gi)) {
      args[a[1]] = a[2].trim();
    }
    if (!Object.keys(args).length && name === 'list_files') args.path = '.';
    return { name, args };
  }

  /** Buang sisa markup tool/JSON dari teks balasan yang tampil ke pengguna. */
  stripToolMarkup(text) {
    let out = String(text || '');
    out = out.replace(/<([a-z][a-z0-9_]{2,40})>[\s\S]{0,600}?<\/\1>/gi, (m, tag) => {
      return this.toolNames.has(this.normalizeToolName(tag)) ? '' : m;
    });
    out = out.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
    out = out.replace(/\n{3,}/g, '\n\n');
    return out.trim();
  }

  /* ========================= Diskusi / Rapat ========================= */
  trackDiscussion(job) {
    this._discussionJob = job;
    const clear = () => { if (this._discussionJob === job) this._discussionJob = null; };
    job.then(clear, clear);
    return job;
  }

  async settleDiscussion() {
    const job = this._discussionJob;
    if (job) {
      try { await job; } catch { /* job sudah dilaporkan ke pemanggil lain */ }
    }
  }

  parseRoundOption(value) {
    if (value === '∞' || value === 'unlimited' || value === '0' || Number(value) === 0) return 0;
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(1, Math.min(3, Math.trunc(n))) : 1;
  }

  roundLabel(rounds) {
    return rounds === 0 ? 'sampai kesimpulan (maks 8 putaran)' : `${rounds} putaran`;
  }

  async seatParticipants(participants) {
    this.store.update((st) => {
      participants.forEach((id, i) => {
        const a = st.agents.find((x) => x.id === id);
        if (!a) return;
        const seat = this.MEETING_SEATS[i % this.MEETING_SEATS.length];
        a.status = 'walking';
        a.target = { x: this.MEETING_CENTER.x + seat[0], y: this.MEETING_CENTER.y + seat[1] };
        a.thought = 'Menuju ruang rapat...';
        a.chatUntil = null;
      });
    });
    this.broadcast('agents', null);
  }

  async generateMeetingMinutes(input = {}) {
    const meeting = input.meeting || this.store.get().meeting;
    if (!meeting || meeting.minutesTaskId) return null;
    const turns = meeting.turns || [];
    if (!turns.length) return null;

    const slug = String(meeting.topic || 'rapat').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'rapat';
    const fileName = `notulensi-${slug}-${Date.now()}.md`;
    const transcript = turns.slice(-40)
      .map((t) => `Putaran ${t.round} — ${t.name}: ${t.reply}`).join('\n');
    const arahan = (meeting.agenda || []).map((a) => a.text).filter(Boolean).join(' | ')
      || meeting.detail || '(tidak ada arahan tambahan)';
    const peserta = (meeting.participants || []).join(', ') || '-';

    const description = [
      'Buat NOTULENSI dari rapat ini. Ini perintah langsung pengguna, bukan sekadar ringkasan obrolan.',
      `Judul rapat: ${meeting.topic}`,
      `Arahan/agenda pengguna: ${arahan}`,
      `Peserta: ${peserta}`,
      ...(meeting.conclusion ? [`Kesimpulan final yang tercapai (putaran ${meeting.conclusion.round}): ${meeting.conclusion.ringkasan}`] : []),
      ...(meeting.hardStop ? ['Catatan sistem: batas putaran tercapai tanpa kesimpulan final — tulis terus terang.'] : []),
      'Transkrip diskusi:',
      transcript,
      '',
      `WAJIB: panggil write_file dengan path "${fileName}" dan isi notulensi lengkap, dengan bagian: Judul, Arahan pengguna, Peserta, Ringkasan per putaran, Kesimpulan/keputusan, Langkah berikutnya yang terukur, dan Penanggung jawab.`,
      'Jika transkrip belum menghasilkan keputusan final, tulis terus terang "Belum ada keputusan final", lalu berikan 3 rekomendasi konkret yang benar-benar berangkat dari isi diskusi. Jangan mengarang keputusan yang tidak dibahas.',
      'Jangan menyertakan tautan eksternal apa pun. Sertakan path file yang berhasil ditulis di bagian final.',
    ].join('\n');

    const task = await this.createTask({
      title: `Notulensi rapat: ${meeting.topic}`.slice(0, 120),
      description,
      department: 'brain',
      assignedTo: 'nova',
      priority: 'high',
      requiresFile: fileName,
    });
    this.store.update((st) => {
      if (!st.meeting) return;
      st.meeting.minutesTaskId = task.id;
      st.meeting.minutesFile = fileName;
      meeting.minutesTaskId = task.id;
      meeting.minutesFile = fileName;
    });
    this.store.activity(`Notulensi rapat disusun oleh Nova: ${fileName}`, 'meeting', 'nova');
    this.addMessage(null, 'Sistem', `Notulensi sedang disusun oleh Nova -> ${fileName}`, 'system', null, null, { scope: 'meeting', meetingId: meeting.id });
    this.broadcast('meeting', null);
    return task;
  }

  async finishMeeting(meeting, participants) {
    this.store.update((st) => {
      if (!st.meeting) return;
      st.meeting.status = 'done';
      st.meeting.completedAt = Date.now();
      participants.forEach((id) => {
        const a = st.agents.find((x) => x.id === id);
        if (a) { a.status = 'walking'; a.target = this.restTarget(a, st); a.chatUntil = null; a.thought = 'Diskusi selesai.'; }
      });
    });
    const wasAborted = !!this.store.get().meeting?.aborted;
    const label = wasAborted ? 'Diskusi dihentikan'
      : meeting.conclusion ? `Diskusi selesai dengan kesimpulan (putaran ${meeting.conclusion.round})`
        : meeting.hardStop ? 'Diskusi selesai tanpa kesimpulan (batas putaran)' : 'Diskusi selesai';
    this.store.activity(`${label}: "${meeting.topic}"`, wasAborted ? 'error' : 'done', 'nova');
    await this.generateMeetingMinutes({ meeting });
    this.broadcast('meeting', null);
    this.broadcast('agents', null);
  }

  async sudahKesimpulan(meeting, participants, modeKesimpulan = false) {
    const ambil = Math.min(12, Math.max(4, (participants || []).length * 2));
    const turns = (meeting.turns || []).slice(-ambil);
    if (turns.length < (participants || []).length) return false;
    const ringkasan = turns.map((t) => `Putaran ${t.round} — ${t.name}: ${t.reply}`).join('\n');
    const peserta = (participants || []).map((id) => {
      const a = this.store.get().agents.find((x) => x.id === id);
      return a ? a.name : id;
    }).join(', ');
    try {
      const raw = await this.llm.chat([
        {
          role: 'system',
          content: `Kamu adalah juri rapat. Tentukan apakah diskusi SUDAH menghasilkan kesimpulan/keputusan final. Jawab HANYA JSON {"selesai": true/false, "alasan": "alasan singkat"}. ${modeKesimpulan ? 'Ini FASE PENUTUP: Nova sebagai direktur sudah berkewajiban mengambil keputusan. Anggap selesai bila ada SATU keputusan final dari Nova dan peserta lain tidak lagi mengajukan opsi baru (mereka hanya mendukung atau merinci).' : 'Anggap selesai bila ada SATU rekomendasi/keputusan final yang jelas DAN peserta lain pada transkrip terakhir tidak lagi mengajukan kriteria atau sanggahan baru. Satu saran yang langsung dibantah TIDAK cukup.'} Bila masih ada perdebatan terbuka, jawab false.`,
        },
        {
          role: 'user',
          content: `Topik: ${meeting.topic}\nPeserta: ${peserta}\nTranskrip terakhir:\n${ringkasan}`,
        },
      ], { format: 'json', temperature: 0, timeoutMs: 30000, options: { num_predict: 140 } });
      const p = this.llm.parseJson(raw);
      const v = p && p.selesai;
      return v === true || String(v).toLowerCase() === 'true';
    } catch (err) {
      console.error('[juri diskusi]', err.message);
      return false;
    }
  }

  async runDiscussionRounds(meeting, fromRound, rounds, skip) {
    const participants = meeting.participants || [];
    const BATAS_PUTARAN = 8;
    const batas = rounds === 0 ? fromRound + BATAS_PUTARAN - 1 : fromRound + rounds - 1;
    let kegagalanLLMBerturut = 0;
    for (let round = fromRound; round <= batas; round++) {
      if (this.store.get().meeting?.aborted) break;
      let jumlahDiPutaranIni = 0;
      const dilewati = skip?.round === round ? skip.ids.size : 0;
      for (const id of participants) {
        if (this.store.get().meeting?.aborted) break;
        if (skip?.round === round && skip.ids.has(id)) continue;
        const agent = this.store.get().agents.find((a) => a.id === id);
        if (!agent) continue;
        const semuaTurns = meeting.turns || [];
        const terakhir = semuaTurns.slice(-12);
        const lama = semuaTurns.slice(0, -12);
        const ringkasanLama = lama.length
          ? `Ringkasan putaran sebelumnya (jangan diulang): ${lama.slice(-6)
            .map((t) => `P${t.round} ${t.name}: ${String(t.reply).slice(0, 90)}...`).join(' | ')}`
          : '';
        const notes = [ringkasanLama, ...terakhir
          .map((t) => `P${t.round} ${t.name}: ${t.reply}`)].filter(Boolean).join('\n');
        const modeKesimpulan = rounds === 0 ? round >= fromRound + 2 : round >= fromRound + rounds - 1;
        const peranKesimpulan = modeKesimpulan
          ? (agent.department === 'brain'
            ? '\nSebagai DIREKTUR, ambil SATU keputusan final sekarang meski masih ada perbedaan.'
            : '\nNova adalah direktur yang memutus. Jangan ajukan opsi baru; dukung atau beri satu sanggahan terakhir lalu berhenti.')
          : '';
        const rekan = semuaTurns.filter((t) => t.round === round && t.name !== agent.name)
          .map((t) => t.name).join(', ');
        const rentang = rounds === 0 ? `tanpa batas (maks ${BATAS_PUTARAN} putaran)` : `putaran ${fromRound}–${batas}`;
        const fokus = meeting.detail || meeting.topic;
        const riwayatAgenda = (meeting.agenda || []).map((a) => a.text).filter(Boolean);
        const messages = [
          {
            role: 'system',
            content: `${this.rolePrompt(agent)}\n\nKamu berdiskusi langsung dengan rekan satu kantor tentang: "${meeting.topic}". Ini PUTARAN ${round} (${rentang}). Fokus/agenda yang diberikan pengguna: "${fokus}". ${riwayatAgenda.length > 1 ? `Arahan sebelumnya: ${riwayatAgenda.slice(0, -1).join(' | ')}.` : ''} Jawab HANYA JSON {"reply":"..."}, maks 120 kata, dari sudut pandang peranmu.\nAturan diskusi WAJIB:\n1. DILARANG KERAS memulai dengan "Saya setuju", "Setuju", "Benar", "Saya kagum", atau pujian. Kalau kamu hanya sepakat sebagian, awali dengan sanggahan/pertanyaan/alternatif; kata "setuju" boleh muncul paling awal di bagian akhir.\n2. PAHAMI DAHULU: sebelum menyanggah, ringkas satu poin rekan dengan kalimatmu sendiri ("Maksudmu, ..."), lalu baru tanggapi. Sebut nama rekan dan poin tepat yang kamu respons. ${rekan ? `Rekan yang sudah bicara di putaran ini: ${rekan}.` : 'Kamu bicara lebih dulu di putaran ini; mulailah dengan argumen segar, bukan ringkasan.'}\n3. Berikan SALAH SATU: sanggahan beralasan, pertanyaan tajam, atau alternatif konkret. Sertakan minimal satu angka, contoh, atau kriteria terukur (mis. "2 minggu", "3 kriteria", "prototipe 1 halaman").\n4. DILARANG mengulang kalimat atau daftar poin yang sudah disebut rekan. Bila topiknya sama, serang atau pertajam dengan contoh baru — jangan memarafrasa.\n5. Sertakan minimal satu kalimat dengan "Namun...", "Saya berbeda...", atau "Bagaimana jika...".\n6. Jika arahan pengguna meminta kesimpulan/notulensi/laporan, berikan SATU keputusan atau rekomendasi tegas beserta alasan dari peranmu, bukan sekadar daftar kriteria umum.\n7. DILARANG mengaku sudah berdiskusi di luar rapat ini, jangan membayangkan jawaban rekan yang belum muncul, dan jangan panggil tool saat diskusi.\n8. BACA seluruh transkrip yang diberikan sebelum menjawab. Kalau tidak ada sudut baru, katakan terus terang daripada mengulang kalimat lama.${modeKesimpulan ? '\n\nMODE KESIMPULAN: ini fase penutup. Berikan SATU keputusan final berdasarkan poin yang sudah dibahas. Jangan memperkenalkan kriteria baru, jangan mengulang argumen lama, dan dukung atau sanggah keputusan itu secara tegas.' : ''}${peranKesimpulan}`,
          },
          {
            role: 'user',
            content: notes ? `BACA DAHULU transkrip rapat ini sebelum menjawab — jangan ulang kalimat, angka, atau contoh yang sudah dipakai:\n${notes}\n\nSekarang giliranmu (putaran ${round}). Rangkum dulu satu poin rekan dengan kalimatmu sendiri, lalu tanggapi poin itu (sanggah/tanya/beri alternatif).${modeKesimpulan ? '\nMODE KESIMPULAN: nyatakan SATU keputusan final sekarang, bukan kriteria umum.' : ''}` : 'Diskusi baru dimulai. Sampaikan pandangan pertamamu.',
          },
        ];
        let reply;
        let llmGagal = false;
        try {
          const raw = await this.llm.chat(messages, {
            model: agent.model || undefined,
            format: 'json',
            temperature: 0.8,
            timeoutMs: 60000,
          });
          reply = this.extractTextReply(raw);
        } catch (err) {
          reply = `Maaf, saya belum bisa merespons (${err.message}).`;
          llmGagal = /429|rate.?limit|too many requests|free.?usage.?limit|quota|exceeded|insufficient/i.test(err.message || '');
        }
        reply = String(reply || '').replace(/^\{[\s\S]*$/, '').trim().slice(0, 1200)
          || 'Maaf, saya belum bisa merangkum jawaban.';
        reply = this.hardenDiscussionReply(reply);
        if (/maaf, saya belum bisa merespons/i.test(reply) && /429|rate.?limit|free.?usage.?limit|quota|exceeded/i.test(reply)) llmGagal = true;

        // Anti pengulangan: bila jawaban terlalu mirip giliran sebelumnya, minta sudut baru.
        const riwayatJawaban = (meeting.turns || []).slice(-30).map((t) => t.reply).filter(Boolean);
        let mirip = this.palingMirip(reply, riwayatJawaban);
        // Balasan error (mis. 429) memang identik antar-agen; retry kemiripan
        // hanya membakar kuota dengan menyapu rantai fallback lagi. Lewati.
        for (let retry = 0; retry < 3 && !llmGagal && mirip.skor > 0.72; retry++) {
          const pesanUlang = [...messages, {
            role: 'user',
            content: `Jawabanmu terlalu mirip dengan giliran sebelumnya: "${String(mirip.teks).slice(0, 300)}". Jangan mengulang atau memarafrasa potongan 10 kata mana pun. Berikan sudut ${agent.role} yang benar-benar berbeda, sertakan contoh/angka/kriteria baru. Jawab HANYA JSON {"reply":"..."}.`,
          }];
          let kandidat = '';
          try {
            const rawUlang = await this.llm.chat(pesanUlang, {
              model: agent.model || undefined,
              format: 'json',
              temperature: 1,
              timeoutMs: 60000,
            });
            kandidat = String(this.extractTextReply(rawUlang) || '').replace(/^\{[\s\S]*$/, '').trim().slice(0, 1200);
          } catch { /* biarkan jawaban semula */ }
          if (!kandidat) break;
          kandidat = this.hardenDiscussionReply(kandidat);
          const skorBaru = this.palingMirip(kandidat, riwayatJawaban).skor;
          if (skorBaru < mirip.skor) {
            reply = kandidat;
            mirip = { teks: mirip.teks, skor: skorBaru };
          }
        }
        if (mirip.skor > 0.72) {
          const dibersihkan = this.hardenDiscussionReply(this.buangPengulangan(reply, riwayatJawaban));
          if (dibersihkan.length > 40) reply = dibersihkan;
        }
        meeting.turns.push({ agentId: agent.id, name: agent.name, department: agent.department, round, reply, at: Date.now() });
        jumlahDiPutaranIni++;
        if (llmGagal) kegagalanLLMBerturut++; else kegagalanLLMBerturut = 0;
        this.store.update((st) => {
          if (!st.meeting) return;
          st.meeting.turns = meeting.turns.slice();
          st.meeting.round = round;
          const a = st.agents.find((x) => x.id === agent.id);
          if (a) {
            a.thought = reply.slice(0, 120);
            a.status = 'chatting';
            a.bubbleUntil = Date.now() + 5000;
            a.chatUntil = Date.now() + 5000;
          }
        });
        this.addMessage(null, agent.name, reply, 'meeting', round, null, { scope: 'meeting', meetingId: meeting.id });
        this.broadcast('meeting', meeting);
        this.broadcast('agents', null);
        if (kegagalanLLMBerturut >= 2) {
          meeting.hardStop = true;
          meeting.llmError = true;
          this.store.update((st) => {
            if (!st.meeting) return;
            st.meeting.hardStop = true;
            st.meeting.llmError = true;
          });
          this.addMessage(null, 'Sistem', 'Diskusi dihentikan sementara karena LLM berulang kali gagal/terkena limit (429). Sistem sudah mencoba retry & model cadangan; periksa kuota/provider atau atur model cadangan di Settings, lalu lanjutkan.', 'system', null, null, { scope: 'meeting', meetingId: meeting.id });
          this.broadcast('meeting', meeting);
          break;
        }
        await new Promise((r) => setTimeout(r, 350));
      }
      if (this.store.get().meeting?.aborted || meeting.llmError) break;
      if (jumlahDiPutaranIni < participants.length - dilewati) continue;

      // Putaran lengkap: juri lokal menentukan apakah sudah ada kesimpulan final.
      if (await this.sudahKesimpulan(meeting, participants, round >= fromRound + 2)) {
        meeting.conclusion = {
          at: Date.now(),
          round,
          ringkasan: (meeting.turns || []).slice(-4)
            .map((t) => `${t.name}: ${t.reply}`).join(' | ').slice(0, 700),
        };
        this.store.update((st) => { if (st.meeting) st.meeting.conclusion = meeting.conclusion; });
        this.addMessage(null, 'Sistem', `Kesimpulan tercapai pada putaran ${round}. Diskusi dihentikan otomatis.`, 'system', null, null, { scope: 'meeting', meetingId: meeting.id });
        this.broadcast('meeting', meeting);
        break;
      }
      if (rounds === 0 && round >= batas) {
        meeting.hardStop = true;
        this.store.update((st) => { if (st.meeting) st.meeting.hardStop = true; });
        this.addMessage(null, 'Sistem', `Batas ${BATAS_PUTARAN} putaran tercapai tanpa kesimpulan final. Notulensi akan menyatakannya terus terang.`, 'system', null, null, { scope: 'meeting', meetingId: meeting.id });
      }
    }
  }

  async startMeeting(input = {}) {
    await this.settleDiscussion();
    const s = this.store.get();
    if (s.meeting?.status === 'active') throw new Error('Diskusi masih berlangsung. Tunggu hingga selesai.');
    const topic = String(input.topic || '').trim();
    if (!topic) throw new Error('Topik diskusi wajib diisi.');

    const defaultLeaders = s.agents
      .filter((a) => a.floor === 'leadership' || a.isHead || a.id === 'nova' || a.id === 'echo')
      .map((a) => a.id);
    const fallbackLeaders = ['nova', 'echo', 'kai', 'sage', 'pixel', 'bolt', 'aegis'].filter((id) => s.agents.some((a) => a.id === id));
    const wanted = Array.isArray(input.participants) && input.participants.length
      ? input.participants.filter((id) => s.agents.some((a) => a.id === id))
      : (defaultLeaders.length ? defaultLeaders : fallbackLeaders);
    const participants = wanted.length ? wanted : ['nova'];
    const rounds = this.parseRoundOption(input.rounds);
    const detail = String(input.detail || '').trim();

    const meeting = {
      id: this.store.nextId('meeting'),
      topic,
      detail,
      agenda: detail ? [{ at: Date.now(), text: detail }] : [],
      status: 'active',
      aborted: false,
      startedAt: Date.now(),
      participants,
      rounds,
      continuations: 0,
      turns: [],
    };

    this.store.update((st) => { st.meeting = meeting; });
    await this.seatParticipants(participants);
    this.broadcast('meeting', meeting);
    this.store.activity(`Diskusi dimulai: "${topic}" (${this.roundLabel(rounds)})`, 'meeting', 'nova');

    let job = this.runDiscussionRounds(meeting, 1, rounds).then(() => this.finishMeeting(meeting, participants));
    if (rounds === 0) {
      job = job.catch((err) => { console.error('[diskusi]', err); return this.finishMeeting(meeting, participants); });
      this.trackDiscussion(job);
    } else {
      this.trackDiscussion(job);
      await job;
    }
    return meeting;
  }

  async continueMeeting(input = {}) {
    await this.settleDiscussion();
    const s = this.store.get();
    const meeting = s.meeting;
    if (!meeting) throw new Error('Belum ada diskusi untuk dilanjutkan.');
    if (meeting.status === 'active') throw new Error('Diskusi masih berlangsung.');

    const rounds = this.parseRoundOption(input.rounds ?? 1);
    const participants = (meeting.participants || []).filter((id) => s.agents.some((a) => a.id === id));
    if (!participants.length) throw new Error('Peserta diskusi tidak ditemukan.');
    const topicBaru = String(input.topic || '').trim();
    const detailBaru = String(input.detail || '').trim();

    meeting.turns = meeting.turns || [];
    const lastRound = meeting.turns.reduce((m, t) => Math.max(m, Number(t.round) || 0), 0);
    const lastComplete = lastRound > 0
      && meeting.turns.filter((t) => t.round === lastRound).length >= participants.length;
    const fromRound = Math.max(1, lastComplete ? lastRound + 1 : lastRound);
    const skip = {
      round: fromRound,
      ids: new Set(meeting.turns.filter((t) => t.round === fromRound).map((t) => t.agentId)),
    };

    this.store.update((st) => {
      if (!st.meeting) return;
      st.meeting.status = 'active';
      st.meeting.aborted = false;
      st.meeting.rounds = rounds;
      st.meeting.continuedAt = Date.now();
      st.meeting.continuations = (st.meeting.continuations || 0) + 1;
      if (topicBaru) st.meeting.topic = topicBaru;
      if (detailBaru) {
        st.meeting.detail = detailBaru;
        st.meeting.agenda = [...(st.meeting.agenda || []), { at: Date.now(), text: detailBaru }];
      }
    });
    if (detailBaru) {
      this.addMessage(null, 'Agenda', `${topicBaru ? `[${topicBaru}] ` : ''}Langkah berikutnya: ${detailBaru}`, 'meeting', null, null, { scope: 'meeting', meetingId: meeting.id });
    }
    await this.seatParticipants(participants);
    this.broadcast('meeting', meeting);
    this.store.activity(`Diskusi dilanjutkan: "${meeting.topic}" (${this.roundLabel(rounds)})`, 'meeting', 'nova');

    let job = this.runDiscussionRounds(meeting, fromRound, rounds, skip).then(() => this.finishMeeting(meeting, participants));
    if (rounds === 0) {
      job = job.catch((err) => { console.error('[diskusi]', err); return this.finishMeeting(meeting, participants); });
      this.trackDiscussion(job);
    } else {
      this.trackDiscussion(job);
      await job;
    }
    return meeting;
  }

  /** Alias untuk kompatibilitas API server lama */
  async endSettledDiscussion() {
    return this.settleDiscussion();
  }

  /**
   * Jaring pengaman audit (tidak menghapus/mengubah status tugas lama):
   * menandai tugas DONE yang masih memuat placeholder atau bukti tak terverifikasi
   * agar jelas di UI/state dan tidak dijadikan acuan QA berikutnya.
   */
  auditEvidencePlaceholders() {
    const s = this.store.get();
    const recent = (s.tasks || []).slice(-120);
    const flagged = [];
    for (const t of recent) {
      if (t.status !== 'done' || t.archivedAt) continue;
      const placeholders = this.findPlaceholders(t.result || '');
      const badEvidence = t.review?.evidence?.required && !t.review.evidence.ok;
      if (!placeholders.length && !badEvidence) continue;
      const note = [
        placeholders.length ? `placeholder tanpa bukti nyata: ${placeholders.join(', ')}` : '',
        badEvidence ? `gerbang bukti gagal: ${(t.review.evidence.missing || []).join('; ')}` : '',
      ].filter(Boolean).join(' | ');
      if (t.evidenceAudit?.note === note) continue;
      flagged.push({ id: t.id, projectId: t.projectId, note });
    }
    if (!flagged.length) return [];
    this.store.update((st) => {
      for (const f of flagged) {
        const t = (st.tasks || []).find((x) => x.id === f.id);
        if (t) t.evidenceAudit = { ok: false, note: f.note, at: Date.now() };
        if (f.projectId) {
          const p = (st.projects || []).find((x) => x.id === f.projectId);
          if (p) p.warnings = [...new Set([...(p.warnings || []), `Audit bukti: "${f.note}" pada ${f.id}`])].slice(-30);
        }
      }
    });
    return flagged;
  }

  /* ========================= Tick / simulasi ========================= */
  tick() {
    const now = Date.now();
    const dt = Math.min(400, now - this._lastTickAt);
    this._lastTickAt = now;

    // Lepaskan/unblock tugas proyek berdasarkan dependensi.
    this.refreshBlockedTasks();

    // Jaring pengaman berkala (hemat, tiap ~5 detik):
    // 1) proyek yang semua tugasnya terminal wajib ditutup + ringkasan akhir;
    // 2) arsip otomatis tugas lama (tidak menghapus).
    // 3) lanjutkan tugas yang menunggu kuota (429) bila cooldown/reset sudah lewat.
    if (!this._lastMaintenanceAt || now - this._lastMaintenanceAt > 5000) {
      this._lastMaintenanceAt = now;
      try { this.finalizeTerminalProjects(); } catch (err) { console.error('[project] finalize:', err.message); }
      try { this.auditEvidencePlaceholders(); } catch (err) { console.error('[audit] evidence:', err.message); }
      try { this.autoArchiveTasks(now); } catch (err) { console.error('[archive] auto:', err.message); }
      try { this.syncTaskChats(); } catch (err) { console.error('[chat] sync:', err.message); }
      try { this.resumeWaitingQuotaTasks(now).catch((err) => console.error('[quota-retry]', err.message)); } catch (err) { console.error('[quota-retry]', err.message); }
      // Tick memakai { save: false } demi performa; simpan state secara
      // berkala agar status agen/posisi di disk tidak basi (mis. 'chatting'
      // yang sudah pulih jadi 'idle' hanya di memori).
      try { this.store.save(); } catch { /* abaikan */ }
    }

    // Jaring pengaman: tugas antre tidak boleh dibiarkan mengendap.
    const s0 = this.store.get();
    if (s0.settings.autoRun) {
      for (const t of s0.tasks) {
        if (t.status === 'queued' && !this.isPendingSpecReview(t, s) && !t.archivedAt && !this._running.has(t.id)) {
          this.processTask(t.id).catch((err) => console.error('[queue]', t.id, err.message));
        }
      }
    }

    this.store.update((s) => {
      for (const a of s.agents) {
        if (a.bubbleUntil && now > a.bubbleUntil + 1000) a.bubbleUntil = null;
        if (a.chatUntil && now > a.chatUntil + 1000 && a.status !== 'chatting') a.chatUntil = null;
        // Jaring pengaman: status 'chatting' yang lewat tenggat harus selalu
        // pulih walau agen belum sampai di target (mis. chat gagal/timeout).
        if (a.status === 'chatting' && a.chatUntil && now > a.chatUntil) {
          a.status = a.taskId ? 'working' : 'idle';
          a.chatUntil = null;
          a.bubbleUntil = null;
          a.target = { ...(a.desk || a.target) };
          a.thought = a.taskId ? 'Kembali bekerja.' : 'Kembali ke meja.';
        }
        const dx = a.target.x - a.pos.x;
        const dy = a.target.y - a.pos.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 1) {
          const step = Math.min(dist, (dt / 1000) * 78);
          a.pos.x += (dx / dist) * step;
          a.pos.y += (dy / dist) * step;
          a.facing = dx < 0 ? -1 : 1;
          a.walkPhase = (a.walkPhase || 0) + 1;
        } else {
          a.pos = { ...a.target };
          if (a.status === 'walking') {
            a.status = a.taskId ? 'working' : 'idle';
          }
          if (a.status === 'idle' && !a.taskId && now >= (a.roamUntil || 0)) {
            const spot = this.roamSpot(a, s);
            a.target = { x: spot.x, y: spot.y };
            a.status = 'walking';
            a.thought = spot.thought;
            a.thoughtLockUntil = now + 4000;
            a.roamUntil = now + 3000 + Math.random() * 7000;
          }
          if (a.status === 'idle' && !a.lastThoughtAt && Math.random() < 0.04) {
            a.lastThoughtAt = now;
          }
          const ideas = this.AMBIENT_THOUGHTS[a.status] || this.AMBIENT_THOUGHTS.idle;
          if ((!a.thoughtLockUntil || now > a.thoughtLockUntil) && Math.random() < 0.008) {
            a.thought = ideas[Math.floor(Math.random() * ideas.length)];
            a.thoughtLockUntil = now + 8000;
          }
        }
      }
    }, { save: false });
    this.broadcast('tick', null);
  }
}

/* ---------- Singleton & ekspor kompatibel ---------- */
const defaultStore = require('./store');
const defaultLLM = require('./ollama');
const defaultTools = require('./tools');

const engine = new AgentEngine({ store: defaultStore, llm: defaultLLM, tools: defaultTools });

module.exports = engine;
module.exports.AgentEngine = AgentEngine;
module.exports.setEmitter = engine.setEmitter.bind(engine);
module.exports.classifyDepartment = engine.classifyDepartment.bind(engine);
module.exports.createTask = engine.createTask.bind(engine);
module.exports.processTask = engine.processTask.bind(engine);
module.exports.chatWithAgent = engine.chatWithAgent.bind(engine);
module.exports.startMeeting = engine.startMeeting.bind(engine);
module.exports.continueMeeting = engine.continueMeeting.bind(engine);
module.exports.endSettledDiscussion = engine.endSettledDiscussion.bind(engine);
module.exports.generateMeetingMinutes = engine.generateMeetingMinutes.bind(engine);
module.exports.hardenDiscussionReply = engine.hardenDiscussionReply.bind(engine);
module.exports.reviewTask = engine.reviewTask.bind(engine);
module.exports.tick = engine.tick.bind(engine);
module.exports.addMessage = engine.addMessage.bind(engine);
module.exports.moveAgent = engine.moveAgent.bind(engine);
module.exports.pickAgent = engine.pickAgent.bind(engine);
module.exports.filterMissingTools = engine.collectMissingTools.bind(engine);
module.exports.collectMissingTools = engine.collectMissingTools.bind(engine);
module.exports.suggestedTools = engine.suggestedTools.bind(engine);
module.exports.stripFakeImages = engine.stripFakeImages.bind(engine);
module.exports.guardChatIdentity = engine.guardChatIdentity.bind(engine);
module.exports.extractTextReply = engine.extractTextReply.bind(engine);
module.exports.settleDiscussion = engine.settleDiscussion.bind(engine);
module.exports.trackDiscussion = engine.trackDiscussion.bind(engine);
module.exports.rolePrompt = engine.rolePrompt.bind(engine);
module.exports.prefetchFacts = engine.prefetchFacts.bind(engine);
module.exports.MEETING_CENTER = engine.MEETING_CENTER;
module.exports.KEYWORDS = engine.KEYWORDS;
module.exports.TOOL_NAMES = engine.toolNames;
module.exports.parseRoundOption = engine.parseRoundOption.bind(engine);
module.exports.roundLabel = engine.roundLabel.bind(engine);
module.exports.sudahKesimpulan = engine.sudahKesimpulan.bind(engine);
module.exports.runDiscussionRounds = engine.runDiscussionRounds.bind(engine);
module.exports.finishMeeting = engine.finishMeeting.bind(engine);
module.exports.seatParticipants = engine.seatParticipants.bind(engine);
module.exports.refleksiTugas = engine.refleksiTugas.bind(engine);
module.exports.offlineResult = engine.offlineResult.bind(engine);
module.exports.suggestions = engine.suggestions.bind(engine);
module.exports.callAgent = engine.callAgent.bind(engine);
module.exports.archiveTask = engine.archiveTask.bind(engine);
module.exports.unarchiveTask = engine.unarchiveTask.bind(engine);
module.exports.listArchivedTasks = engine.listArchivedTasks.bind(engine);
module.exports.autoArchiveTasks = engine.autoArchiveTasks.bind(engine);
module.exports.finalizeTerminalProjects = engine.finalizeTerminalProjects.bind(engine);
module.exports.reopenDependents = engine.reopenDependents.bind(engine);
module.exports.stopTask = engine.stopTask.bind(engine);
module.exports.reviseTask = engine.reviseTask.bind(engine);
module.exports.verifyEvidence = engine.verifyEvidence.bind(engine);
module.exports.qaDependencyBlocker = engine.qaDependencyBlocker.bind(engine);
module.exports.auditEvidencePlaceholders = engine.auditEvidencePlaceholders.bind(engine);
module.exports.completeTruncatedResult = engine.completeTruncatedResult.bind(engine);
module.exports.outputBudgetFor = engine.outputBudgetFor.bind(engine);
module.exports.isDocumentTask = engine.isDocumentTask.bind(engine);
module.exports.extractPartialFinal = engine.extractPartialFinal.bind(engine);
module.exports.looksTruncated = engine.looksTruncated.bind(engine);
module.exports.kemiripanTeks = engine.kemiripanTeks.bind(engine);
module.exports.palingMirip = engine.palingMirip.bind(engine);
module.exports.potonganSama = engine.potonganSama.bind(engine);
module.exports.buangPengulangan = engine.buangPengulangan.bind(engine);
module.exports.normalizeToolName = engine.normalizeToolName.bind(engine);
module.exports.looksLikeToolName = engine.looksLikeToolName.bind(engine);
module.exports.kataPenting = engine.kataPenting.bind(engine);
module.exports.restTarget = engine.restTarget.bind(engine);
module.exports.roamSpot = engine.roamSpot.bind(engine);
module.exports.classifyByKeywords = engine.classifyByKeywords.bind(engine);
module.exports.broadcast = engine.broadcast.bind(engine);
module.exports.emit = engine.setEmitter.bind(engine);
module.exports.discussionJob = null; // tidak diekspor sebagai live ref, gunakan settleDiscussion

