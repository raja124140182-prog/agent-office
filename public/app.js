/**
 * Agent Office — UI Controller
 * Mengelola komunikasi API/SSE, rendering panel, dan interaksi pengguna.
 * Bergantung pada: window.Office (office.js) dan elemen DOM di index.html.
 */
(function () {
  'use strict';

  /* =============================== Utilitas =============================== */
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));

  const fmtTime = (ts) => new Date(ts).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });

  const DEPT_LABELS = {
    brain: 'Brain',
    engineering: 'Engineering',
    research: 'Research',
    design: 'Design',
    ops: 'Operations',
    qa: 'QA',
  };
  const deptName = (id) => DEPT_LABELS[id] || id;

  function safe(label, fn) {
    try { fn(); } catch (err) { console.error(`[render:${label}]`, err); }
  }

  /* =============================== State UI =============================== */
  const ui = {
    state: null,
    currentChatAgent: localStorage.getItem('ao.chatAgent') || 'nova',
    seenMessages: new Set(),
    closedTasks: new Set(),
    closedFolders: new Set(),
    filePath: '.',
    selectedFile: null,
    dockFilePath: '.',
    dockSelected: null,
    currentResultId: null,
    currentDoc: null,
    viewMode: localStorage.getItem('ao.viewMode') || '3d',
    agentSkins: (() => {
      try { return JSON.parse(localStorage.getItem('ao.agentSkins') || '{}') || {}; } catch { return {}; }
    })(),
    chatCollapsed: (() => {
      const stored = localStorage.getItem('ao.chatCollapsed');
      return stored === null ? window.innerWidth < 1500 : stored === '1';
    })(),
    pollTimer: null,
    // Pop-up laporan RPG: ruangan pilihan pengguna (default mati).
    reportPopupRoom: (() => {
      const saved = localStorage.getItem('ao.reportPopupRoom') || 'off';
      return ['off', 'all', 'leadership', 'engineering', 'research', 'design', 'ops', 'qa', 'lounge'].includes(saved)
        ? saved : 'off';
    })(),
    reportQueue: null,      // dibuat dari Office._popup.createReportQueue()
    reportShown: null,      // kejadian yang sedang tampil
    reportTyping: false,
    reportTypeTimer: null,
    reportAutoTimer: null,
    // Konfirmasi dua langkah proyek: id proyek yang tombolnya sudah "armed"
    // (klik pertama), supaya teks tombol tidak kembali normal saat re-render.
    confirmArmed: new Map(),
    closeArmed: new Map(),
    // Dialog revisi rencana proyek (pengganti prompt browser).
    revisionProjectId: null,
    revisionBusy: false,
    tokenPrompted: false,
  };

  const DIV_FOLDERS = [
    { id: 'design', label: 'Design', icon: '🎨' },
    { id: 'engineering', label: 'Code', icon: '💻' },
    { id: 'brain', label: 'Notulensi', icon: '📝' },
    { id: 'research', label: 'Research', icon: '🔎' },
    { id: 'ops', label: 'Operations', icon: '⚙️' },
    { id: 'qa', label: 'QA', icon: '✅' },
  ];

  /* =============================== API Client ============================= */
  // Token disuntik server ke halaman ini hanya untuk request loopback (window.__AO_TOKEN).
  // Server juga memasang cookie HttpOnly SameSite=Strict untuk EventSource/<img>/unduhan.
  const AO_TOKEN = () => {
    if (typeof window.__AO_TOKEN === 'string' && window.__AO_TOKEN.trim()) return window.__AO_TOKEN.trim();
    // Akses non-loopback (HOST dibuka ke jaringan): token diminta sekali, disimpan per-tab.
    try { return String(sessionStorage.getItem('ao.apiToken') || '').trim(); } catch { return ''; }
  };
  const saveToken = (t) => {
    try { sessionStorage.setItem('ao.apiToken', String(t || '').trim()); } catch { /* ignore */ }
  };

  const API = {
    async request(path, options = {}, _retry = false) {
      const token = AO_TOKEN();
      const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
      if (token) headers['x-agent-office-token'] = token;
      const res = await fetch(path, {
        credentials: 'same-origin',
        ...options,
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
      });
      if (res.status === 401 && !_retry && !AO_TOKEN() && !ui.tokenPrompted) {
        // Akses non-loopback (HOST dibuka ke jaringan): minta token sekali, lalu
        // tukar dengan cookie HttpOnly SameSite=Strict lewat /api/session.
        ui.tokenPrompted = true;
        const input = window.prompt('Token API Agent Office diperlukan:');
        const typed = String(input || '').trim();
        if (typed) {
          const ok = await fetch('/api/session', {
            credentials: 'same-origin',
            headers: { 'x-agent-office-token': typed },
          }).then((r) => r.ok).catch(() => false);
          if (ok) { saveToken(typed); return this.request(path, options, true); }
        }
      }
      const data = await res.json().catch(() => ({ ok: false, error: 'Respons tidak valid' }));
      if (!data || typeof data !== 'object') return { ok: false, error: 'Respons tidak valid' };
      return data;
    },
    get(path) { return this.request(path); },
    post(path, body) { return this.request(path, { method: 'POST', body }); },
    del(path) { return this.request(path, { method: 'DELETE' }); },
  };

  /* ============================= State Helpers ============================ */
  function agentById(id) {
    return ui.state?.agents?.find((a) => a.id === id) || null;
  }

  function setState(next) {
    if (!next || !next.agents) return;
    ui.state = next;

    // Satu panel yang error tidak boleh membekukan seluruh UI.
    safe('canvas', () => Office.setState(ui.state));
    safe('status', renderStatus);
    safe('legend', renderLegend);
    safe('ticker', renderTicker);
    safe('tasks', renderTasks);
    safe('archive', renderArchive);
    safe('projects', renderProjects);
    safe('results', renderResults);
    safe('progress', renderProgress);
    safe('team', renderTeam);
    safe('chat', renderChat);
    safe('settings', syncSettings);
    safe('meeting', syncMeetingControls);
  }

  function patchAgents(list) {
    if (!ui.state || !Array.isArray(list)) return;
    const map = new Map(list.map((x) => [x.id, x]));
    for (const a of ui.state.agents) {
      const next = map.get(a.id);
      if (next) Object.assign(a, next);
    }
    Office.setState(ui.state);
  }

  function saveSkins() {
    localStorage.setItem('ao.agentSkins', JSON.stringify(ui.agentSkins));
    Office.setSkins(ui.agentSkins);
  }

  /* ============ Pop-up laporan gaya dialog RPG (per ruangan) ============ */
  const REPORT_KIND_LABELS = {
    done: ['SELESAI ✓', 'good'],
    failed: ['GAGAL', 'bad'],
    escalated: ['ESKALASI', 'bad'],
    'qa-approved': ['QA SETUJU ✓', 'good'],
    'qa-rejected': ['QA MENOLAK', 'bad'],
  };

  function reportQueue() {
    if (!ui.reportQueue) ui.reportQueue = Office._popup.createReportQueue();
    return ui.reportQueue;
  }

  function clearReportTimers() {
    if (ui.reportTypeTimer) clearInterval(ui.reportTypeTimer);
    if (ui.reportAutoTimer) clearTimeout(ui.reportAutoTimer);
    ui.reportTypeTimer = null;
    ui.reportAutoTimer = null;
    ui.reportTyping = false;
  }

  function hideReportPopup() {
    clearReportTimers();
    ui.reportShown = null;
    const box = $('#report-popup');
    if (box) box.hidden = true;
  }

  function updateReportQueueBadge() {
    const badge = $('#report-popup-queue');
    if (!badge) return;
    const n = reportQueue().waitingCount();
    badge.hidden = n === 0;
    badge.textContent = n ? `+${n} antre` : '';
    const skip = $('#report-popup-skip');
    if (skip && !ui.reportTyping) skip.textContent = n ? 'Berikutnya ▸' : 'Tutup ▸';
  }

  function showReportPopup(event) {
    if (!event) { hideReportPopup(); return; }
    clearReportTimers();
    ui.reportShown = event;
    const agent = agentById(event.agentId) || { id: event.agentId, name: event.agentName, role: event.role };
    Office.drawPortrait($('#report-popup-portrait'), agent, event.expression);
    $('#report-popup-name').textContent = event.agentName || agent.name || 'Agen';
    const [label, tone] = REPORT_KIND_LABELS[event.kind] || ['LAPORAN', ''];
    const kindEl = $('#report-popup-kind');
    kindEl.textContent = label;
    kindEl.className = `report-popup-kind ${tone}`.trim();
    $('#report-popup-role').textContent = [event.role, event.destName ? `melapor ke ${event.destName}` : '']
      .filter(Boolean).join(' • ');
    $('#report-popup').hidden = false;

    // Teks diketik bertahap; selesai mengetik -> hilang otomatis beberapa detik.
    const textEl = $('#report-popup-text');
    const full = String(event.text || '');
    let shown = 0;
    ui.reportTyping = true;
    textEl.textContent = '';
    $('#report-popup-skip').textContent = 'Lewati teks ▸▸';
    const nextArrow = $('#report-popup-next');
    if (nextArrow) nextArrow.hidden = true;
    updateReportQueueBadge();
    ui.reportTypeTimer = setInterval(() => {
      shown = Math.min(full.length, shown + 2);
      textEl.textContent = full.slice(0, shown);
      if (shown >= full.length) finishReportTyping();
    }, 18);
    if (!full) finishReportTyping();
  }

  function finishReportTyping() {
    if (ui.reportTypeTimer) clearInterval(ui.reportTypeTimer);
    ui.reportTypeTimer = null;
    if (ui.reportShown) $('#report-popup-text').textContent = String(ui.reportShown.text || '');
    ui.reportTyping = false;
    const nextArrow = $('#report-popup-next');
    if (nextArrow) nextArrow.hidden = false;
    updateReportQueueBadge();
    if (ui.reportAutoTimer) clearTimeout(ui.reportAutoTimer);
    ui.reportAutoTimer = setTimeout(() => advanceReportPopup(), 7000);
  }

  // Klik kotak / tombol: lewati ketikan dulu, lalu lanjut ke antrean berikutnya.
  function advanceReportPopup() {
    if (ui.reportTyping) { finishReportTyping(); return; }
    showReportPopup(reportQueue().next());
  }

  function closeReportPopup() {
    reportQueue().clear();
    hideReportPopup();
  }

  /* ---------- Navigasi ruangan per divisi: tombol, loading, hash redirect ---------- */
  // Klik tombol ruangan -> tampil loading -> alamat jadi #room=nama -> ruangan
  // tujuan dirender (hanya ruangan itu). Tombol Back browser kembali ke ruangan
  // sebelumnya karena tiap perpindahan menambah entri riwayat lewat hash.
  const ROOM_HASH_RE = /^#room=([a-z0-9-]+)$/i;
  let roomNavBusy = false;

  function roomList() {
    return (window.Office && Office._rooms && Office._rooms.ROOMS) || [];
  }
  function currentRoomId() {
    return (window.Office && Office.getRoom) ? Office.getRoom() : 'all';
  }
  function roomFromHash() {
    const m = ROOM_HASH_RE.exec(String(window.location.hash || ''));
    const id = m ? m[1] : '';
    return roomList().some((r) => r.id === id) ? id : 'all';
  }
  function roomLabel(id) {
    return (roomList().find((r) => r.id === id) || {}).label || 'Semua Ruangan';
  }
  function renderRoomNav() {
    const nav = $('#room-nav');
    if (!nav) return;
    const current = currentRoomId();
    nav.innerHTML = roomList().map((r) => {
      const on = r.id === current;
      return `<button type="button" class="room-btn${on ? ' active' : ''}" data-room="${esc(r.id)}" aria-pressed="${on ? 'true' : 'false'}" title="Pindah ke ${esc(r.label)}"><span class="room-dot"></span>${esc(r.label)}</button>`;
    }).join('');
  }
  function showRoomLoading(id) {
    const box = $('#room-loading');
    const txt = $('#room-loading-text');
    if (txt) txt.textContent = `Memuat ${roomLabel(id)}…`;
    if (box) box.hidden = false;
  }
  function hideRoomLoading() {
    const box = $('#room-loading');
    if (box) box.hidden = true;
  }
  function applyRoom(id) {
    const room = roomList().some((r) => r.id === id) ? id : 'all';
    if (window.Office && Office.setRoom) Office.setRoom(room);
    renderRoomNav();
    return room;
  }
  function navigateRoom(id) {
    if (roomNavBusy) return;
    const room = roomList().some((r) => r.id === id) ? id : 'all';
    if (room === currentRoomId()) { renderRoomNav(); return; }
    roomNavBusy = true;
    showRoomLoading(room);
    const target = `#room=${room}`;
    // Redirect seperti pindah halaman: alamat berubah dulu (#room=nama),
    // hashchange memicu render ruangan tujuan, lalu loading ditutup.
    window.setTimeout(() => {
      if (window.location.hash === target) {
        applyRoom(room);
        window.setTimeout(() => { hideRoomLoading(); roomNavBusy = false; }, 260);
      } else {
        window.location.hash = target;
      }
    }, 320);
  }
  function syncRoomFromHash() {
    const room = roomFromHash();
    if (room !== currentRoomId()) {
      showRoomLoading(room);
      applyRoom(room);
      window.setTimeout(() => { hideRoomLoading(); roomNavBusy = false; }, 320);
    } else {
      applyRoom(room);
      hideRoomLoading();
      roomNavBusy = false;
    }
  }

  // Kejadian laporan nyata dari office.js; disaring ruangan pilihan pengguna.
  function onReportEvents(events) {
    const matching = (events || []).filter((ev) => Office._popup.shouldShowReport(ev, ui.reportPopupRoom));
    if (!matching.length) return;
    const current = reportQueue().enqueue(matching);
    if (current && current !== ui.reportShown) showReportPopup(current);
    else updateReportQueueBadge();
  }

  function applyReportPopupRoom() {
    const select = $('#report-popup-room');
    if (select) select.value = ui.reportPopupRoom;
    localStorage.setItem('ao.reportPopupRoom', ui.reportPopupRoom);
    if (ui.reportPopupRoom === 'off') { closeReportPopup(); return; }
    const current = reportQueue().retain(ui.reportPopupRoom);
    if (current !== ui.reportShown) showReportPopup(current);
    else updateReportQueueBadge();
  }

  function applyChatCollapsed() {
    document.body.classList.toggle('chat-collapsed', ui.chatCollapsed);
    const btn = $('#btn-chat-toggle');
    if (btn) btn.textContent = ui.chatCollapsed ? '💬 Buka chat' : '💬 Tutup chat';
  }

  function syncMeetingControls() {
    const btn = $('#meeting-continue');
    if (!btn) return;
    const m = ui.state?.meeting;
    const canContinue = !!m && m.status !== 'active';
    btn.disabled = !canContinue;
    btn.title = canContinue ? `Lanjutkan: ${m.topic}` : 'Belum ada diskusi yang selesai';
  }

  /* =============================== Renderers ============================== */
  function renderStatus() {
    const online = $('#pill-ollama');
    const prov = ui.state.settings.llmProvider === 'openai' ? 'LLM' : 'Ollama';
    online.classList.toggle('off', !window.__ollamaOk);
    online.classList.toggle('on', !!window.__ollamaOk);
    online.innerHTML = `<i class="dot"></i> ${prov} ${window.__ollamaOk === undefined ? '…' : (window.__ollamaOk ? 'online' : 'offline')}`;
    $('#pill-model').innerHTML = `<i class="dot"></i> ${esc(ui.state.settings.model || '-')}`;
    $('#pill-agents').innerHTML = `<i class="dot"></i> ${ui.state.agents.length} agen`;
    renderImageStatus();
    renderClock();

    const wh = $('#btn-workhours');
    if (wh) {
      const on = !!ui.state.settings.workHours;
      wh.textContent = on ? '🕘 Jam Kerja: ON' : '🕘 Jam Kerja';
      wh.classList.toggle('on', on);
    }
  }

  /* --------------------------- Tanggal & jam (WIB) -------------------------- */
  const HARI_ID = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  const BULAN_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const pad2 = (n) => String(n).padStart(2, '0');

  /** Format Indonesia, zona waktu Asia/Jakarta, mis. "Senin, 23 Des 2026 • 14:05:09 WIB". */
  function formatJakarta(now = new Date()) {
    let parts;
    try {
      parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Jakarta',
        year: 'numeric', month: 'numeric', day: 'numeric',
        hour: 'numeric', minute: 'numeric', second: 'numeric',
        weekday: 'short', hour12: false,
      }).formatToParts(now).reduce((acc, p) => { acc[p.type] = p.value; return acc; }, {});
    } catch {
      return now.toLocaleString('id-ID');
    }
    // Hari dihitung dari tanggal WIB (bukan zona waktu perangkat pengguna).
    const dayIdx = new Date(`${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}T12:00:00+07:00`).getUTCDay();
    const hari = HARI_ID[dayIdx] || parts.weekday;
    const jam = parts.hour === '24' ? '00' : parts.hour;
    return `${hari}, ${parts.day} ${BULAN_ID[Number(parts.month) - 1] || parts.month} ${parts.year} • ${jam}:${parts.minute}:${parts.second} WIB`;
  }

  function renderClock() {
    const el = $('#pill-clock');
    if (!el) return;
    const text = formatJakarta(new Date());
    el.textContent = text;
    el.title = `Waktu Indonesia Barat (Asia/Jakarta) — ${text}`;
  }

  function renderImageStatus() {
    const el = $('#pill-image');
    if (!el) return;
    const info = window.__imageInfo || null;
    const s = ui.state?.settings || {};
    const localOn = s.imageLocalEnabled === true;
    const prov = String(s.imageProvider || info?.provider || 'auto');
    el.classList.toggle('on', !localOn);
    el.classList.toggle('off', localOn);
    el.innerHTML = `<i class="dot"></i> ${esc(localOn ? 'gambar: lokal' : `gambar: ${prov}`)}`;
    el.title = localOn
      ? 'Jalur lokal SD/CPU AKTIF (membebani perangkat). Matikan di Settings → Generate Gambar.'
      : `Provider luar: ${(info?.order || ['cloudflare', 'pollinations']).join(' → ')}. Cloudflare ${info?.cloudflareConfigured === false ? 'belum siap' : 'siap'}; Pollinations tanpa API key.`;
  }

  function renderLegend() {
    if ($('#legend').children.length) return;
    $('#legend').innerHTML = Object.values(ui.state.departments).map((d) =>
      `<span><i style="background:${d.color}"></i>${esc(d.label)}</span>`
    ).join('');
  }

  function renderTicker() {
    const active = ui.state.tasks.filter((t) => t.status === 'in_progress');
    const last = ui.state.activities[0];
    let msg = last ? `<b>${esc(last.text)}</b>` : '<b>Sistem siap.</b> Beri tugas pertama Anda.';

    if (ui.state.meeting?.status === 'active') {
      const m = ui.state.meeting;
      const total = m.rounds === 0 ? '∞' : (m.rounds || 1);
      const fokus = m.detail ? ` — fokus: ${esc(m.detail.slice(0, 70))}` : '';
      msg = `<b>🗣 DISKUSI:</b> ${esc(m.topic)} — putaran ${m.round || 1}/${total}, ${m.turns.length} giliran${fokus} &nbsp;|&nbsp; ${msg}`;
    } else if (ui.state.meeting) {
      const conclusion = ui.state.meeting.conclusion
        ? ` — <b>kesimpulan putaran ${ui.state.meeting.conclusion.round}</b>`
        : ui.state.meeting.hardStop ? ' — batas putaran tanpa kesimpulan' : '';
      msg = `<b>✓ Diskusi selesai:</b> ${esc(ui.state.meeting.topic)}${conclusion} — klik 🗣 Diskusi lalu <b>Lanjutkan</b> untuk menyambung &nbsp;|&nbsp; ${msg}`;
    }

    if (active.length) {
      msg = `<b>${active.length} tugas berjalan:</b> ${esc(active.map((t) => t.title).join(' • '))} &nbsp;|&nbsp; ${msg}`;
    }
    $('#ticker').innerHTML = msg;
  }

  function folderLabel(dept) {
    return DIV_FOLDERS.find((f) => f.id === dept) || { id: dept || 'other', label: deptName(dept || 'other'), icon: '📁' };
  }

  function renderProjects() {
    const list = $('#project-list');
    const count = $('#project-count');
    const projects = Array.isArray(ui.state?.projects) ? ui.state.projects : [];
    if (count) count.textContent = projects.length;
    if (!list) return;
    if (!projects.length) {
      list.innerHTML = '<div class="empty">Belum ada proyek. Centang "Mode Proyek" saat kirim tugas besar.</div>';
      return;
    }
    list.innerHTML = projects.map((p) => {
      const status = esc(p.status || 'planning');
      const planStr = String(p.planText || '');
      const reportStr = String(p.report || '');
      const planPreview = esc(planStr.slice(0, 700));
      const reportPreview = esc(reportStr.slice(0, 700));
      const canConfirm = p.status === 'waiting_confirm';
      const taskCount = Array.isArray(p.taskIds) ? p.taskIds.length : 0;
      const outcomeTag = p.outcome === 'partial_failed'
        ? ' <span class="status failed">ada tugas gagal</span>'
        : '';
      const projectTasks = (ui.state.tasks || []).filter((t) => t.projectId === p.id && !t.archivedAt);
      const hasActiveWork = projectTasks.some((t) => ['in_progress', 'review', 'assigned'].includes(t.status));
      const isStuck = p.status === 'stuck' || (p.status === 'executing' && !hasActiveWork && projectTasks.some((t) => ['blocked','escalated','failed','waiting_quota','stopped_for_revision'].includes(t.status)));
      const showExecute = ['executing', 'stuck'].includes(p.status) && (!hasActiveWork || p.status === 'stuck');
      const showClose = !['closed', 'done'].includes(p.status);
      const statusClass = status === 'done' ? 'done' : status === 'waiting_confirm' ? 'review' : status === 'planning' ? 'queued' : status === 'stuck' ? 'failed' : status === 'closed' ? 'blocked' : 'in_progress';
      const statusLabel = status === 'stuck' ? 'stuck (macet)' : status;
      return `<div class="task" data-project-id="${esc(p.id)}">
        <div class="task-title">${esc(p.title || 'Proyek')}</div>
        <div class="task-meta">
          <span class="status ${statusClass}">${statusLabel}</span>
          ${outcomeTag}
          <span>${taskCount} tugas divisi</span>
          ${p.plan ? `<span>Rencana v${Number(p.plan.version) || (Array.isArray(p.feedback) ? p.feedback.length + 1 : 1)} · ${Number.isFinite(Number(p.plan.revisionCount)) ? Number(p.plan.revisionCount) : (Array.isArray(p.feedback) ? p.feedback.length : 0)} revisi masuk${(p.plan.generatedAt || p.plan.revisedAt || p.updatedAt || p.createdAt) ? ` · ${esc(new Date(p.plan.generatedAt || p.plan.revisedAt || p.updatedAt || p.createdAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }))} WIB` : ''}</span>` : ''}
          ${hasActiveWork ? '<span>&#9679; ada agen bekerja</span>' : ''}
        </div>
        ${isStuck && p.stuckReason ? `<p class="tool-request"><b>Stuck:</b> ${esc(p.stuckReason)}</p>` : ''}
        ${p.needsUserDecision === true && p.decisionReason ? `<p class="tool-request"><b>Butuh keputusan pengguna:</b> ${esc(p.decisionReason)}</p>` : ''}
        ${p.planQa && p.planQa.approved === false ? `<p class="tool-request"><b>QA rencana (Aegis) menolak:</b> ${esc((p.planQa.shortfalls || []).map((s) => `${s.label}: ${s.reason}`).join(' | ').slice(0, 600))}</p>` : ''}
        ${p.planQa?.revisionAudit ? `<p class="tool-request"><b>Cakupan spesifikasi:</b> ${Number(p.planQa.revisionAudit.included || 0)}/${Number(p.planQa.revisionAudit.total || 0)} butir aktif masuk rencana${p.planQa.revisionAudit.missing?.length ? ` — belum masuk: ${esc(p.planQa.revisionAudit.missing.map((x) => `R${x.revision}: ${x.requirement}`).join(' | ').slice(0, 500))}` : ''}</p>` : ''}
        ${(Array.isArray(p.feedback) && p.feedback.length) ? (() => {
          const last = p.feedback[p.feedback.length - 1];
          const revised = p.plan && p.plan.revisedAt ? ` · direvisi ${new Date(p.plan.revisedAt).toLocaleString('id-ID')}` : '';
          const qaTag = p.planQa ? (p.planQa.approved ? ' · QA rencana: LOLOS' : ` · QA rencana: DITOLAK (${(p.planQa.shortfalls || []).length})`) : '';
          return `<div class="doc-preview">
            <details style="margin-top:8px"><summary style="cursor:pointer">Masukan/revisi tersimpan (${p.feedback.length})${esc(revised)}${esc(qaTag)}</summary><pre class="doc-pre">${esc(String(last).slice(0, 2000))}${p.feedback.length > 1 ? `\n\n(${p.feedback.length - 1} revisi sebelumnya tersimpan)` : ''}</pre></details>
          </div>`;
        })() : ''}
        ${p.status === 'closed' ? `<p class="tool-request"><b>Proyek ditutup:</b> ${esc(p.closedReason || '-')} ${p.closedAt ? `<br><i>${new Date(p.closedAt).toLocaleString('id-ID')}</i>` : ''}</p>` : ''}
        ${planStr ? `
          <div class="doc-preview">
            ${p.planDiff ? `<details style="margin-top:8px"><summary style="cursor:pointer">Diff rencana lama → baru · ${p.planDiff.changed ? 'berubah' : 'tidak berubah'}</summary><pre class="doc-pre">--- RENCANA LAMA ---\n${esc(String(p.planDiff.oldText || '(belum ada rencana sebelumnya)').slice(0, 5000))}\n\n+++ RENCANA BARU +++\n${esc(String(p.planDiff.newText || planStr).slice(0, 5000))}</pre></details>` : ''}
            <details style="margin-top:8px"><summary style="cursor:pointer">Lihat rencana</summary><pre class="doc-pre">${planPreview}${planStr.length > 700 ? '…' : ''}</pre></details>
            <div class="doc-actions">
              <button class="btn tiny primary project-doc" data-project-id="${esc(p.id)}" data-kind="plan">📖 Buka rencana lengkap</button>
              <button class="btn tiny ghost project-doc-copy" data-project-id="${esc(p.id)}" data-kind="plan">📋 Salin rencana</button>
            </div>
          </div>` : '<div class="task-meta" style="margin-top:8px">Nova sedang menyusun rencana...</div>'}
        ${reportStr ? `
          <div class="doc-preview">
            <details style="margin-top:8px"><summary style="cursor:pointer">Laporan akhir</summary><pre class="doc-pre">${reportPreview}${reportStr.length > 700 ? '…' : ''}</pre></details>
            <div class="doc-actions">
              <button class="btn tiny primary project-doc" data-project-id="${esc(p.id)}" data-kind="report">📄 Buka laporan lengkap</button>
              <button class="btn tiny ghost project-doc-copy" data-project-id="${esc(p.id)}" data-kind="report">📋 Salin laporan</button>
            </div>
          </div>` : ''}
        ${canConfirm ? (() => {
          const undecided = (p.plan?.checklist?.items || []).filter((i) => i.status === 'undecided');
          const armed = ui.confirmArmed.get(p.id) === true;
          const label = undecided.length
            ? (armed ? 'Klik lagi untuk setujui asumsi &amp; bagi tugas' : 'Setujui asumsi &amp; bagi tugas')
            : 'Konfirmasi &amp; bagi tugas';
          const tip = undecided.length ? undecided.map((i) => `- ${i.label}: ${i.assumption}`).join('\n') : '';
          return `
          <p class="task-meta" style="margin:8px 0 0">Revisi hanya menyimpan versi rencana baru. Setelah versi ini disepakati, klik “Konfirmasi &amp; bagi tugas” untuk membuat tugas dari rencana; tugas berjalan otomatis atau masuk antrean sesuai setelan (gunakan Execute bila menunggu).</p>
          <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
            <button class="btn tiny primary project-confirm${armed ? ' armed' : ''}" data-id="${esc(p.id)}"${tip ? ` title="${esc(tip)}"` : ''}>${label}</button>
            <button class="btn tiny ghost project-feedback" data-id="${esc(p.id)}">Kirim masukan/revisi</button>
          </div>`; })() : ''}
        ${['executing','stuck'].includes(p.status) && taskCount > 0 ? `<p class="task-meta" style="margin-top:8px">Rencana sudah disepakati dan ${taskCount} tugas sudah dibagikan. ${hasActiveWork ? 'Agen sedang mengerjakan.' : 'Tugas menunggu giliran atau ada yang perlu dilanjutkan lewat Execute.'}</p>` : ''}
        ${(showExecute || showClose || ['executing','stuck'].includes(p.status)) ? (() => {
          const armedClose = ui.closeArmed.get(p.id) === true;
          return `
          <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">
            ${showExecute ? `<button class="btn tiny primary project-execute" data-id="${esc(p.id)}" title="Execute proyek: jalankan tugas bermasalah/dependensi duluan di tempat (tanpa duplikat).">Execute</button>` : ''}
            ${['executing','stuck'].includes(p.status) ? `<button class="btn tiny ghost project-stop" data-id="${esc(p.id)}" title="Hentikan tugas aktif proyek ini">Stop</button>` : ''}
            ${showClose ? `<button class="btn tiny ghost danger-text project-close${armedClose ? ' armed' : ''}" data-id="${esc(p.id)}" title="Tutup proyek (konfirmasi 2 langkah, riwayat tidak dihapus).">${armedClose ? 'Klik lagi untuk tutup proyek' : 'Tutup proyek'}</button>` : ''}
          </div>`;
        })() : ''}
      </div>`;
    }).join('');
  }

  function openDocModal(title, text) {
    const modal = $('#doc-modal');
    if (!modal) return;
    ui.currentDoc = { title, text: String(text || '') };
    $('#doc-modal-title').textContent = title;
    $('#doc-modal-body').textContent = String(text || '');
    modal.hidden = false;
  }

  function closeDocModal() {
    const m = $('#doc-modal');
    if (m) m.hidden = true;
    ui.currentDoc = null;
  }

  /* ================= Dialog revisi rencana proyek (pengganti prompt browser) ================= */
  function setRevisionError(message) {
    const el = $('#revision-error');
    if (!el) return;
    const text = String(message || '').trim();
    el.textContent = text;
    el.hidden = !text;
  }

  function openRevisionModal(projectId) {
    const modal = $('#revision-modal');
    if (!modal) return;
    const p = (ui.state?.projects || []).find((x) => x.id === projectId);
    ui.revisionProjectId = projectId;
    ui.revisionBusy = false;
    const titleEl = $('#revision-modal-title');
    const projEl = $('#revision-modal-project');
    const ta = $('#revision-text');
    const submit = $('#revision-submit');
    if (titleEl) titleEl.textContent = 'Kirim masukan/revisi rencana';
    if (projEl) projEl.textContent = p ? `Proyek: ${p.title || 'Proyek'}` : 'Proyek';
    if (ta) {
      // Saran awal: revisi terakhir proyek (bila ada) agar mudah dilanjutkan.
      const last = Array.isArray(p?.feedback) ? p.feedback[p.feedback.length - 1] : '';
      ta.value = '';
      ta.placeholder = last
        ? `Revisi terakhir tersimpan. Tulis revisi baru di sini...\n\nRevisi sebelumnya:\n${String(last).slice(0, 400)}`
        : 'Tulis masukan/revisi selengkapnya: fitur yang harus ada, data yang disimpan, tampilan, hosting, bukti yang diminta, batasan biaya, dll.';
    }
    if (submit) { submit.disabled = false; submit.textContent = 'Kirim revisi'; }
    setRevisionError('');
    modal.hidden = false;
    setTimeout(() => { try { ta?.focus(); } catch { /* ignore */ } }, 30);
  }

  function closeRevisionModal() {
    const modal = $('#revision-modal');
    if (modal) modal.hidden = true;
    ui.revisionProjectId = null;
    ui.revisionBusy = false;
    setRevisionError('');
  }

  async function submitRevision() {
    const projectId = ui.revisionProjectId;
    const ta = $('#revision-text');
    const submit = $('#revision-submit');
    if (!projectId || ui.revisionBusy) return;
    const feedback = String(ta?.value || '').trim();
    if (!feedback) { setRevisionError('Masukan/revisi tidak boleh kosong.'); return; }
    ui.revisionBusy = true;
    if (submit) { submit.disabled = true; submit.textContent = 'Mengirim...'; }
    setRevisionError('');
    try {
      const r = await API.post('/api/project/' + projectId + '/confirm', { confirm: false, feedback });
      if (!r.ok) {
        setRevisionError(r.error || 'Gagal mengirim masukan/revisi.');
        if (submit) { submit.disabled = false; submit.textContent = 'Kirim revisi'; }
        ui.revisionBusy = false;
        return;
      }
      closeRevisionModal();
      // Rencana hasil revisi tampil tanpa menunggu tick berikutnya.
      try {
        const st = await API.get('/api/state');
        if (st && st.agents) setState(st);
      } catch { /* SSE/poll akan menyusulkan */ }
    } catch (err) {
      setRevisionError('Gagal mengirim masukan/revisi: ' + (err?.message || 'kesalahan jaringan'));
      if (submit) { submit.disabled = false; submit.textContent = 'Kirim revisi'; }
      ui.revisionBusy = false;
    }
  }

  /**
   * Chat per tugas: diskusi, bukti, feedback QA, dan revisi milik tugas ini saja
   * (disaring berdasarkan m.taskId, tidak bercampur dengan tugas lain).
   */
  function renderTaskChat(t) {
    const all = (ui.state.messages || []).filter((m) => String(m.taskId || '') === String(t.id || ''));
    if (!all.length) return '';
    const archived = all.every((m) => m.archivedAt) || !!t.chatArchivedAt;
    const shown = all.filter((m) => !m.archivedAt);
    const list = shown.length ? shown : all.slice(-6);
    const rows = list.map((m) => {
      const who = m.from === 'user' ? 'Anda' : (ui.state.agents.find((a) => a.id === m.agentId)?.name || m.from || 'Sistem');
      const tag = m.kind === 'task_feedback' ? ' <span class="round-tag">feedback QA</span>' : '';
      return `<div class="bubble ${m.from === 'user' ? 'user' : 'agent'}"><span class="who">${tag}${esc(who)} • ${fmtTime(m.ts)}</span>${esc(String(m.text || '').slice(0, 1200))}</div>`;
    }).join('');
    return `<div class="task-chat" data-task-chat="${esc(t.id)}">
      <div class="task-chat-head">
        <b>Chat tugas ini</b> <span class="muted small">${all.length} pesan${archived ? ' • diarsipkan otomatis (tugas selesai)' : ''}</span>
        <button class="btn tiny ghost task-chat-delete" data-id="${esc(t.id)}" title="Hapus chat tugas ini (bukti DONE & riwayat tugas tetap tersimpan)">Hapus chat</button>
      </div>
      <div class="chat-log task-chat-log">${rows}</div>
    </div>`;
  }

  function renderTasks() {
    const activeTasks = (ui.state.tasks || []).filter((t) => !t.archivedAt);
    const archivedCount = (ui.state.tasks || []).filter((t) => t.archivedAt).length;
    $('#task-count').textContent = activeTasks.length;
    const ac = $('#archive-count');
    if (ac) ac.textContent = archivedCount;
    const list = $('#task-list');
    if (!activeTasks.length) {
      list.innerHTML = '<div class="empty">Belum ada tugas.<br>Beri tugas lewat form di atas.</div>';
      return;
    }

    const groups = new Map();
    for (const f of DIV_FOLDERS) groups.set(f.id, []);
    for (const t of activeTasks) {
      const k = groups.has(t.department) ? t.department : (t.department || 'other');
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(t);
    }

    const order = DIV_FOLDERS.map((f) => f.id)
      .concat(Array.from(groups.keys()).filter((k) => !DIV_FOLDERS.find((f) => f.id === k)));

    list.innerHTML = order.filter((k) => (groups.get(k) || []).length).map((k) => {
      const f = folderLabel(k);
      const items = groups.get(k) || [];
      const depColor = ui.state.departments[k]?.color || '#64748b';
      const open = !ui.closedFolders.has(k);

      const body = items.map((t) => {
        const dep = ui.state.departments[t.department] || { color: '#64748b' };
        const who = ui.state.agents.find((a) => a.id === t.assignedTo);
        const steps = (t.steps || []).map((s) =>
          `<div class="step ${s.ok ? 'ok' : 'bad'}">&gt; ${esc(s.tool)} ${esc(JSON.stringify(s.args).slice(0, 90))}<br>${esc((s.output || '').slice(0, 180))}</div>`
        ).join('');

        const quotaEta = t.status === 'waiting_quota' && t.quotaRetryAt ? new Date(t.quotaRetryAt).toLocaleString('id-ID') : null;
        const statusLabel = t.status === 'waiting_quota' ? 'menunggu kuota' : t.status === 'stale' ? 'stale · menunggu spec terbaru' : String(t.status || '').replace('_', ' ');
        return `<div class="task ${ui.closedTasks.has(t.id) ? '' : 'open'}" data-id="${t.id}" style="--dept:${dep.color}">
          <div class="task-title">${esc(t.title)}</div>
          <div class="task-meta">
            <span class="status ${t.status}">${esc(statusLabel)}</span>
            <span>${esc(deptName(t.department))}</span>
            <span>• ${esc(who?.name || '?')}</span>
            <span>• ${fmtTime(t.createdAt)}</span>
            ${t.parentId ? '<span>• sub-tugas</span>' : ''}
            ${t.model ? `<span>• model: ${esc(t.model)}</span>` : ''}
            ${t.status === 'waiting_quota' ? `<span>⏳ retry otomatis: ${esc(quotaEta || 'segera')}</span>` : ''}
          </div>
          <div class="task-detail">
            ${t.description ? `<p>${esc(t.description)}</p>` : ''}
            ${t.blockedReason ? `<p class=\"tool-request\"><b>Blocked:</b> ${esc(t.blockedReason)}</p>` : ''}
            ${t.needsUserDecision === true ? `<p class="tool-request"><b>Butuh keputusan pengguna:</b> ${esc(t.decisionReason || 'Batas otomatis tercapai — retry otomatis dihentikan (bukan loop, bukan STUCK). Pilih: Execute / Revisi / Tutup.')}</p>` : ''}
            ${t.status === 'waiting_quota' ? `<p class=\"tool-request\"><b>Menunggu kuota (429):</b> ${esc(t.quotaWaitReason || 'Semua model kena limit kuota.')}<br><b>Percobaan otomatis:</b> ${Number(t.quotaRetryCount || 0)}/6<br><b>Perkiraan retry berikutnya:</b> ${esc(quotaEta || 'menunggu jadwal')}<br><i>Tugas akan dilanjutkan otomatis dari tugas yang belum selesai (bukan mengulang proyek dari awal). Anda bisa membatalkan retry otomatis.</i></p>` : ''}
            ${steps || ''}
            ${(t.missingTools || []).length ? `<p class=\"tool-request\"><b>Tool dibutuhkan (belum tersedia):</b><br>${t.missingTools.map((m) => `${esc(m.name)} - ${esc(m.reason)}`).join('<br>')}</p>` : ''}
            ${t.review ? `<p><b>QA (${esc(ui.state.agents.find((a) => a.id === t.review.reviewer)?.name || t.review.reviewer)}):</b> ${esc(t.review.note)}${t.review.qaOffline ? ' <i>(QA offline)</i>' : ''}</p>` : ''}
            ${(t.qaMissing || []).length ? `<p class="tool-request"><b>Kekurangan persis dari QA:</b><br>${t.qaMissing.map((m) => `- ${esc(m)}`).join('<br>')}</p>` : ''}
            ${renderTaskChat(t)}
            ${t.result ? `<p><b>Hasil:</b><br>${renderRich(t.result)}</p>` : ''}
            ${t.status === 'done' && t.result ? `<button class=\"btn tiny result-view\" data-id=\"${t.id}\">Buka hasil lengkap</button>` : ''}
            ${['blocked', 'escalated', 'waiting_quota', 'failed', 'stopped_for_revision'].includes(t.status) ? `<button class="btn tiny primary task-execute" data-id="${t.id}" title="Execute: jalankan ulang tugas yang sama (riwayat tetap). Jika dependensi bermasalah, dependensi dijalankan duluan.">Execute</button>` : ''}
            ${['in_progress', 'review', 'assigned', 'queued'].includes(t.status) ? `<button class="btn tiny ghost task-stop" data-id="${t.id}" title="Hentikan tugas ini">Stop</button>` : ''}
            ${['failed', 'queued', 'blocked', 'escalated', 'waiting_quota'].includes(t.status) ? `<button class="btn tiny ghost retry" data-id="${t.id}">Jalankan ulang</button>` : ''}
            ${t.status === 'waiting_quota' ? `<button class="btn tiny ghost cancel-quota-retry" data-id="${t.id}">Batalkan retry otomatis</button>` : ''}
            ${['done', 'failed', 'escalated'].includes(t.status) ? `<button class=\"btn tiny ghost revise\" data-id=\"${t.id}\">Revisi</button>` : ''}
            <button class="btn tiny ghost task-archive" data-id="${t.id}" title="Pindahkan ke arsip (tidak menghapus)">dY-, Arsipkan</button>
            <button class="btn tiny ghost task-delete" data-id="${t.id}">Hapus tugas</button>
          </div>
        </div>`;
            }).join('');

      return `<div class="task-folder ${open ? 'open' : ''}" data-folder="${esc(k)}" style="--dept:${depColor}">
        <div class="folder-head"><span class="folder-caret">${open ? '▾' : '▸'}</span><span class="folder-icon">${f.icon}</span><b>${esc(f.label)}</b><span class="count">${items.length}</span></div>
        <div class="folder-body">${body}</div>
      </div>`;
    }).join('');
  }

  function renderProgress() {
    const el = $('#progress-list');
    const card = $('#progress-card');
    if (!el || !card || !ui.state) return;

    const visible = (ui.state.tasks || []).filter((t) => !t.archivedAt);
    const aktif = visible.filter((t) => ['queued', 'in_progress', 'review', 'blocked'].includes(t.status));
    const n = (status) => aktif.filter((t) => t.status === status).length;

    card.innerHTML = `<h3>Progres Kerja</h3>
      <div class="progress-summary">
        <span><b>${n('queued')}</b> antre</span>
        <span><b>${n('in_progress')}</b> kerja</span>
        <span><b>${n('review')}</b> QA</span>
        <span><b>${visible.filter((t) => t.status === 'blocked').length}</b> blocked</span>
        <span><b>${visible.filter((t) => t.status === 'done').length}</b> selesai</span>
      </div>
      <p class="hint">${ui.state.settings.workHours
        ? '🕘 Jam kerja aktif — agen duduk di meja masing-masing.'
        : 'Mode bebas — agen kembali ke area tunggu setelah selesai.'}</p>`;

    el.innerHTML = ui.state.agents.map((a) => {
      const d = ui.state.departments[a.department] || { color: '#64748b' };
      const t = aktif.find((x) => x.assignedTo === a.id);
      const statusText = { idle: 'Idle', walking: 'Jalan', working: 'Kerja', chatting: 'Chat' }[a.status] || a.status;
      let pct = 0;
      let elapsed = '';

      if (t) {
        if (t.status === 'queued') pct = 15;
        else if (t.status === 'in_progress') {
          const ms = Math.max(0, Date.now() - (t.startedAt || Date.now()));
          pct = Math.min(84, 20 + Math.floor(ms / 250) + (t.steps || []).length * 3);
          elapsed = ` • ${Math.floor(ms / 1000)}s`;
        } else if (t.status === 'review') pct = 88;
        else if (t.status === 'done') pct = 100;
      }

      const steps = (t?.steps || []).length;
      const needs = ((t && t.missingTools) || a.missingTools || []);

      return `<div class="progress-row" data-agent="${a.id}" style="--dept:${d.color}">
        <div class="progress-top">
          <span class="state-dot ${a.status}"></span><b>${esc(a.name)}</b>
          <span class="muted small">${esc(d.label)}</span>
          <span class="progress-status">${esc(statusText)}</span>
        </div>
        <div class="progress-task">${t ? esc(t.title) + (t.status === 'review' ? ' • QA' : '') + elapsed : '— tidak ada tugas aktif —'}</div>
        ${t ? `<div class="pbar"><i style="width:${pct}%;background:${d.color}"></i></div>` : ''}
        <div class="progress-thought">“${esc(a.thought || '—')}”${steps ? ` • ${steps} tool` : ''}</div>
        ${needs.length ? `<div class="progress-need">⚠ butuh tool: ${esc(needs.map((m) => m.name).join(', '))}</div>` : ''}
      </div>`;
    }).join('');
  }

  /* ============================== Arsip Tugas ============================= */
  function renderArchive() {
    const list = $('#archive-list');
    const count = $('#archive-count');
    if (!list || !ui.state) return;
    const archived = (ui.state.tasks || []).filter((t) => t.archivedAt);
    if (count) count.textContent = archived.length;
    const q = String($('#archive-search')?.value || '').trim().toLowerCase();
    const items = q
      ? archived.filter((t) => `${t.title || ''}\n${t.description || ''}\n${t.result || ''}`.toLowerCase().includes(q))
      : archived;
    if (!items.length) {
      list.innerHTML = `<div class="empty">${archived.length ? 'Tidak ada tugas arsip yang cocok dengan pencarian.' : 'Arsip kosong. Tugas final/lama akan dipindahkan otomatis ke sini (tidak dihapus).'}</div>`;
      return;
    }
    list.innerHTML = items.map((t) => {
      const when = t.archivedAt ? new Date(t.archivedAt).toLocaleString('id-ID') : '-';
      const why = t.archivedReason === 'auto_final' ? 'otomatis (final)'
        : t.archivedReason === 'auto_age' ? 'otomatis (umur > 1 bulan)' : 'manual';
      return `<div class="task archived" data-id="${t.id}">
        <div class="task-title">${esc(t.title)}</div>
        <div class="task-meta">
          <span class="status ${t.status}">${esc(String(t.status).replace('_', ' '))}</span>
          <span>${esc(deptName(t.department))}</span>
          <span>• diarsipkan ${esc(when)}</span>
          <span>• ${esc(why)}</span>
        </div>
        <div class="task-detail">
          ${t.result ? `<p><b>Hasil:</b><br>${renderRich(String(t.result).slice(0, 600))}</p>` : ''}
          <button class="btn tiny ghost archive-open" data-id="${t.id}">📂 Buka lagi</button>
          <button class="btn tiny ghost archive-view" data-id="${t.id}">📄 Lihat hasil</button>
        </div>
      </div>`;
    }).join('');
  }

  function renderRich(text) {
    let html = esc(text);
    html = html.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (m, alt, url) => {
      const u = String(url).trim();
      if (/^https?:\/\//i.test(u)) return ''; // gambar luar tidak dipercaya
      return `<img class="result-image" alt="${alt}" src="/api/workspace-file?path=${encodeURIComponent(u)}" />`;
    });
    return html.replace(/\n/g, '<br>');
  }

  function resultText(t) {
    if (!t) return '';
    const who = ui.state.agents.find((a) => a.id === t.assignedTo);
    const qa = t.review
      ? `\n\n---\nQA (${ui.state.agents.find((a) => a.id === t.review.reviewer)?.name || t.review.reviewer}): ${t.review.note}`
      : '';
    const steps = (t.steps || []).length
      ? `\n\nLangkah tool (${t.steps.length}):\n` + t.steps.map((s, i) => `${i + 1}. ${s.tool} ${JSON.stringify(s.args || {})} — ${s.ok ? 'OK' : 'GAGAL'}\n   ${String(s.output || '').replace(/!\[[^\]]*\]\(([^)]+)\)/g, '$1').slice(0, 400)}`).join('\n')
      : '';
    return `# ${t.title}\n\nDepartemen: ${deptName(t.department)}\nAgen: ${who?.name || '?'} • Selesai: ${fmtTime(t.completedAt || t.createdAt)}\n\n${t.result || '(belum ada hasil)'}${steps}${qa}\n`;
  }

  function renderResults() {
    const el = $('#result-list');
    if (!el || !ui.state) return;
    const done = ui.state.tasks.filter((t) => t.status === 'done' && t.result && !t.archivedAt);
    $('#result-count').textContent = done.length;
    if (!done.length) {
      el.innerHTML = '<div class="empty">Belum ada hasil selesai. Hasil tugas muncul di sini otomatis.</div>';
      return;
    }
    el.innerHTML = done.map((t) => {
      const dep = ui.state.departments[t.department] || { color: '#64748b' };
      const who = ui.state.agents.find((a) => a.id === t.assignedTo);
      return `<div class="result-card" data-id="${t.id}" style="--dept:${dep.color}">
        <div class="result-head">
          <b>${esc(t.title)}</b>
          <span class="muted">${esc(deptName(t.department))} • ${esc(who?.name || '?')} • ${fmtTime(t.completedAt || t.createdAt)}</span>
          <button class="btn tiny ghost result-view" data-id="${t.id}">📄 Buka</button>
          <button class="btn tiny ghost result-copy" data-id="${t.id}">Salin</button>
          <button class="btn tiny ghost result-download" data-id="${t.id}">Unduh</button>
          <button class="btn tiny ghost result-revise" data-id="${t.id}">✎ Revisi</button>
        </div>
        <div class="result-body">${renderRich(t.result)}</div>
      </div>`;
    }).join('');
  }

  function openResult(id) {
    const t = ui.state?.tasks.find((x) => x.id === id);
    if (!t || !$('#result-modal')) return;
    ui.currentResultId = id;
    $('#result-modal-title').textContent = `${t.title} — Hasil Kerja`;
    $('#result-modal-body').innerHTML = renderRich(resultText(t));
    $('#result-modal').hidden = false;
  }

  function closeResult() {
    const m = $('#result-modal');
    if (m) m.hidden = true;
    ui.currentResultId = null;
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { /* ignore */ }
      ta.remove();
      return ok;
    }
  }

  function safeName(s) {
    return String(s || 'hasil').replace(/[^a-z0-9\-_]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'hasil';
  }

  function downloadText(filename, text) {
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename.endsWith('.md') ? filename : filename + '.md';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  function skillsForAgent(agent) {
    const skills = Array.isArray(ui.state.skills) ? ui.state.skills : [];
    return skills.filter((sk) => sk && sk.enabled !== false && (
      (Array.isArray(sk.departments) && sk.departments.includes(agent.department)) ||
      (Array.isArray(sk.agents) && sk.agents.includes(agent.id))
    ));
  }

  function renderSkills() {
    const el = $('#skills-list');
    const count = $('#skill-count');
    if (!el || !ui.state) return;
    const skills = Array.isArray(ui.state.skills) ? ui.state.skills : [];
    if (count) count.textContent = skills.length;
    if (!skills.length) {
      el.innerHTML = '<div class="empty">Belum ada skill. Tambahkan skill per profesi.</div>';
      return;
    }
    el.innerHTML = skills.map((sk) => {
      const depts = (sk.departments || []).map((d) => deptName(d)).join(', ') || '—';
      const agents = (sk.agents || []).map((id) => ui.state.agents.find((a) => a.id === id)?.name || id).join(', ') || '—';
      const status = sk.enabled === false ? '<span class="muted">(nonaktif)</span>' : '<span style="color:#4ade80">(aktif)</span>';
      return `<div class="skill-card ${sk.enabled === false ? 'off' : ''}" data-skill="${esc(sk.id)}">
        <div class="skill-head"><b>${esc(sk.name)}</b> ${status}</div>
        ${sk.description ? `<div class="skill-desc">${esc(sk.description)}</div>` : ''}
        <div class="skill-meta">Profesi: ${esc(depts)} • Agen: ${esc(agents)}</div>
        <div class="skill-content">${esc((sk.content || '').slice(0, 220))}${(sk.content || '').length > 220 ? '…' : ''}</div>
        <div class="skill-actions">
          <button class="btn tiny ghost skill-toggle" data-id="${esc(sk.id)}">${sk.enabled === false ? 'Aktifkan' : 'Nonaktifkan'}</button>
          <button class="btn tiny ghost skill-edit" data-id="${esc(sk.id)}">Edit</button>
          <button class="btn tiny ghost skill-assign" data-id="${esc(sk.id)}">Assign</button>
          <button class="btn tiny ghost skill-delete" data-id="${esc(sk.id)}">Hapus</button>
        </div>
      </div>`;
    }).join('');
  }

  function renderTeam() {
    const active = document.activeElement;
    const focusId = active?.dataset?.modelFor;
    const focusValue = active?.value;
    const models = window.__ollamaModels || [];
    const globalModel = ui.state.settings.model;

    $('#team-grid').innerHTML = ui.state.agents.map((a) => {
      const d = ui.state.departments[a.department] || { color: '#64748b' };
      const options = [`<option value="">Auto (${esc(globalModel)})</option>`]
        .concat(models.map((m) => `<option value="${esc(m)}" ${a.model === m ? 'selected' : ''}>${esc(m)}</option>`)).join('');
      const sk = skillsForAgent(a);
      const skLine = sk.length ? `🧩 Skill: ${esc(sk.map((x) => x.name).join(', '))}` : '🧩 Skill: —';
      return `<div class="agent-card" data-agent="${a.id}" style="--dept:${d.color}">
        <div class="name"><span class="state-dot ${a.status}"></span>${esc(a.name)}</div>
        <div class="role">${esc(a.role)}<br><span style="color:${d.color}">${esc(d.label)}</span></div>
        <select class="agent-model" data-model-for="${a.id}" title="Model AI untuk ${esc(a.name)}">${options}</select>
        <div class="thought">“${esc(a.thought || '—')}”</div>
        <div class="stats">✓ ${a.stats.tasksDone} tugas • 🔧 ${a.stats.toolsUsed} tool • 💬 ${a.stats.messages} pesan • 🧠 ${a.memory.length} memori</div>
        <div class="stats">${skLine}</div>
        <button class="btn tiny ghost skin-btn" data-skin-for="${a.id}">✎ Design bentuk</button>
      </div>`;
    }).join('');

    if (focusId) {
      const again = document.querySelector(`.agent-model[data-model-for="${focusId}"]`);
      if (again) { again.value = focusValue; again.focus(); }
    }
    renderSkills();
  }

  function renderChatPanel(kind) {
    const sel = $('#' + kind + '-agent');
    if (!sel) return;
    const selected = sel.value || ui.currentChatAgent;
    if (sel.dataset.filled !== '1' || sel.options.length !== ui.state.agents.length) {
      sel.innerHTML = ui.state.agents.map((a) => `<option value="${a.id}">${esc(a.name)} — ${esc(deptName(a.department))}</option>`).join('');
      sel.dataset.filled = '1';
      sel.value = selected;
    }
    const agent = ui.state.agents.find((a) => a.id === sel.value) || ui.state.agents[0];
    if (!agent) return;

    const role = $('#' + kind + '-role');
    if (role) role.textContent = agent.role;

    const log = $('#' + kind + '-log');
    // Chat umum agen tidak menampilkan pesan milik tugas (chat tugas punya panelnya
    // sendiri per tugas, jadi tidak bercampur dengan tugas lain).
    const msgs = ui.state.messages.filter((m) => !m.taskId && (!m.agentId || m.agentId === agent.id || m.kind === 'system'));
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 90;
    // Riwayat dipangkas ke 200 pesan: jumlah bisa tetap sama walau ada pesan
    // baru, jadi signature WAJIB memuat id + waktu pesan terakhir.
    const last = msgs[msgs.length - 1];
    const sig = `${agent.id}:${msgs.length}:${last ? `${last.id || ''}@${last.ts || ''}` : ''}`;

    if (log.dataset.sig !== sig) {
      log.innerHTML = msgs.map((m) => {
        const speaker = ui.state.agents.find((a) => a.id === m.agentId || a.name === m.from);
        const from = m.from === 'user' ? 'Anda' : (speaker?.name || m.from);
        const color = speaker?.color || (m.kind === 'meeting' ? '#a78bfa' : '#f5c451');
        const cls = m.kind === 'system' ? 'system' : (m.kind === 'meeting' ? 'meeting' : (m.from === 'user' ? 'user' : 'agent'));
        const roundTag = m.round ? `<span class="round-tag">putaran ${m.round}</span> ` : '';
        return `<div class="bubble ${cls}" style="--dept:${color}"><span class="who">${roundTag}${esc(from)} • ${fmtTime(m.ts)}</span>${esc(m.text)}</div>`;
      }).join('');
      log.dataset.sig = sig;
      if (atBottom) log.scrollTop = log.scrollHeight;
    }
  }

  function renderLeader() {
    const el = $('#leader-card');
    if (!el || !ui.state) return;
    const nova = ui.state.agents.find((a) => a.id === 'nova') || ui.state.agents[0];
    if (!nova) return;
    el.innerHTML = `
      <div class="leader-top">
        <div class="avatar">${esc(nova.name[0])}</div>
        <div>
          <div class="leader-name">${esc(nova.name)} • Penanggung Jawab Umum</div>
          <div class="leader-role">${esc(nova.role)} — ${esc(deptName(nova.department))}</div>
        </div>
      </div>
      <div class="leader-note">Semua tugas masuk di-routing oleh Nova. Echo membantu menjadwalkan. Status saat ini: ${esc(nova.status)}.</div>
      <button class="btn tiny ghost" id="leader-chat">Chat dengan Nova →</button>`;
  }

  function renderChat() {
    const chatSel = $('#chat-agent');
    const directSel = $('#direct-agent');
    if (chatSel) chatSel.value = ui.currentChatAgent;
    if (directSel) directSel.value = ui.currentChatAgent;
    renderChatPanel('chat');
    renderChatPanel('direct');
    renderLeader();
  }

  function syncSettings() {
    const s = ui.state.settings;
    if (!s) return;
    const set = (id, val) => { const el = $(id); if (el && document.activeElement !== el) el.value = val ?? ''; };
    const check = (id, val) => { const el = $(id); if (el) el.checked = !!val; };

    set('#set-provider', s.llmProvider || 'ollama');
    set('#set-model', s.model);
    set('#set-url', s.ollamaUrl);
    // Jangan tampilkan secret; hanya status tersimpan.
    const keyInput = $('#set-apikey');
    if (keyInput && document.activeElement !== keyInput) keyInput.value = '';
    const keyStatus = $('#apikey-status');
    if (keyStatus) keyStatus.textContent = s.llmApiKeySet ? 'Status: API key tersimpan (disembunyikan). Isi field hanya jika ingin mengganti.' : 'Status: belum ada API key tersimpan.';
    set('#set-thread', s.numThread ?? 0);
    set('#set-gpu', s.numGpu ?? -1);
    set('#set-ctx', s.numCtx ?? 4096);
    set('#set-fallback-models', Array.isArray(s.fallbackModels) ? s.fallbackModels.join(', ') : (s.fallbackModels || ''));
    set('#set-retry', s.llmMaxRetries ?? 3);
    set('#set-interval', s.llmMinIntervalMs ?? 300);
    set('#set-rounds', s.maxToolRounds);
    set('#set-qa-max-revisions', s.qaMaxRevisions ?? 8);
    set('#set-tick', s.tickMs);
    check('#set-autorun', s.autoRun);
    check('#set-read', s.allowRead);
    check('#set-write', s.allowWrite);
    check('#set-shell', s.allowShell);
    check('#set-network', s.allowNetwork);
    check('#set-autoarchive', s.autoArchive !== false);
    set('#set-archive-final-days', s.autoArchiveFinalDays ?? 7);
    set('#set-archive-age-days', s.autoArchiveMaxAgeDays ?? 30);
    // Generate gambar: provider luar (default) + status tanpa secret.
    set('#set-image-provider', s.imageProvider || 'auto');
    check('#set-image-local', s.imageLocalEnabled === true);
    set('#set-image-timeout', s.imageTimeoutMs ?? 60000);
    set('#set-cf-account', s.cloudflareAccountId || '');
    const cfInput = $('#set-cf-token');
    if (cfInput && document.activeElement !== cfInput) cfInput.value = '';
    const cfStatus = $('#cf-token-status');
    if (cfStatus) cfStatus.textContent = s.cloudflareApiTokenSet
      ? 'Status: token Cloudflare tersimpan (disembunyikan). Isi field hanya jika ingin mengganti.'
      : 'Status: token Cloudflare belum diisi di Settings (dipakai akun 9router bila tersedia).';
    const imgStatus = $('#image-provider-status');
    if (imgStatus) {
      const info = window.__imageInfo;
      const order = (info?.order || ['cloudflare', 'pollinations']).join(' → ');
      const cfReady = info ? (info.cloudflareConfigured ? `siap${info.cloudflareSource ? ` (sumber: ${info.cloudflareSource})` : ''}` : 'belum siap') : 'memuat…';
      imgStatus.textContent = `Aktif: ${s.imageLocalEnabled === true ? 'LOKAL (SD/CPU) — membebani perangkat' : 'provider luar'} • Urutan: ${order} • Cloudflare: ${cfReady} • Pollinations: tanpa API key.`;
    }
  }

  /* ============================ Status & Events =========================== */
  async function loadStatus() {
    const info = await API.get('/api/status');
    window.__ollamaOk = !!(info.ollama && info.ollama.ok);
    window.__imageInfo = info.image || null;
    const models = info.ollama?.models || [];
    window.__ollamaModels = models;

    const dl = $('#model-list');
    if (dl) dl.innerHTML = models.map((m) => `<option value="${esc(m)}"></option>`).join('');

    // Pilihan model per tugas (opsional) — tidak mengubah model bawaan agen.
    const taskModelSel = $('#task-model');
    if (taskModelSel) {
      const prev = taskModelSel.value;
      const list = Array.from(new Set([...(models || []), ...((ui.state?.settings?.fallbackModels) || [])].map((m) => String(m || '').trim()).filter(Boolean)));
      taskModelSel.innerHTML = ['<option value="">Auto (pakai model agen)</option>']
        .concat(list.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`)).join('');
      taskModelSel.value = list.includes(prev) ? prev : '';
    }

    const sel = $('#set-model');
    const current = sel?.value || ui.state?.settings.model;
    if (sel && !sel.value && current) sel.value = current;
    // Status gambar baru diketahui setelah /api/status, jadi segarkan tampilan.
    safe('settings', syncSettings);
    renderStatus();
  }

  function connect() {
    // Cookie HttpOnly SameSite=Strict (dipasang server saat halaman dibuka dari loopback)
    // ikut terkirim otomatis oleh EventSource — token tidak pernah masuk URL.
    const es = new EventSource('/api/events');
    es.addEventListener('state', (e) => { try { setState(JSON.parse(e.data)); } catch { /* ignore */ } });
    es.addEventListener('tick', (e) => { try { patchAgents(JSON.parse(e.data).agents); } catch { /* ignore */ } });
    es.addEventListener('projects', async () => { try { const st = await API.get('/api/state'); if (st && st.agents) setState(st); } catch { /* ignore */ } });
    es.addEventListener('hello', loadStatus);

    es.onerror = () => {
      es.close();
      if (ui.pollTimer) return;
      // Fallback harus memuat state penuh (tugas + chat + aktivitas), bukan hanya posisi agen.
      ui.pollTimer = setInterval(() => {
        API.get('/api/state').then((s) => {
          if (!s?.agents) return;
          setState(s);
        }).catch(() => {});
      }, 1000);
    };
  }

  /* ============================== File Browser ============================ */
  function formatFileDate(mtime) {
    if (!mtime) return '';
    try {
      return new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', year: 'numeric',
        hour: '2-digit', minute: '2-digit',
      }).format(new Date(mtime)) + ' WIB';
    } catch { return ''; }
  }
  function fileDateSpan(i) {
    const d = formatFileDate(i.mtime);
    return d ? `<span class="file-date" title="Terakhir diubah">${esc(d)}</span>` : '';
  }
  function setFileSelection(path, isDir) {
    ui.selectedFile = path || null;
    ui.selectedFileIsDir = !!isDir;
    const del = $('#file-delete');
    if (del) del.disabled = !ui.selectedFile;
    const open = $('#file-open');
    if (open) open.disabled = !ui.selectedFile;
    $$('#file-list .file-row').forEach((el) => el.classList.toggle('selected', el.dataset.path === ui.selectedFile));
  }

  async function openFileSelection(rowOrPath) {
    const row = typeof rowOrPath === 'string'
      ? Array.from($$('#file-list .file-row')).find((el) => el.dataset.path === rowOrPath)
      : rowOrPath;
    if (!row) return;
    const p = row.dataset.path;
    const isDir = row.dataset.dir === 'true';
    if (isDir) { await loadFiles(p); return; }
    await openFileAt(p);
  }

  async function loadFiles(p) {
    ui.filePath = p;
    ui.selectedFile = null;
    ui.selectedFileIsDir = false;
    const del = $('#file-delete');
    if (del) del.disabled = true;
    const open = $('#file-open');
    if (open) open.disabled = true;
    const res = await API.get('/api/files?path=' + encodeURIComponent(p));
    $('#file-path').textContent = res.path || '.';
    $('#file-list').innerHTML = res.ok
      ? (res.items.length ? res.items.map((i) => {
          const full = (p === '.' ? '' : p + '/') + i.name;
          return `
        <div class="file-row" data-path="${esc(full)}" data-dir="${i.dir}" data-name="${esc(i.name)}" title="Klik untuk memilih, klik dua kali untuk membuka">
          <span class="file-icon">${i.dir ? '📁' : '📄'}</span>
          <span class="file-name">${esc(i.name)}</span>
          ${fileDateSpan(i)}
          <span class="file-tag">${i.dir ? 'folder' : 'file'}</span>
          <button class="btn tiny ghost danger-text" data-del="${esc(full)}" data-dir="${i.dir}" title="Hapus">🗑</button>
        </div>`;
        }).join('') : '<p class="hint">Folder kosong.</p>')
      : `<p class="hint">Gagal baca: ${esc(res.error)}</p>`;
  }

  function setDockSelection(path, isDir) {
    ui.dockSelected = path || null;
    ui.dockSelectedIsDir = !!isDir;
    $('#file-modal-download').disabled = !ui.dockSelected || !!isDir;
    $('#file-modal-delete').disabled = !ui.dockSelected;
    const open = $('#file-modal-open');
    if (open) open.disabled = !ui.dockSelected;
    $$('#file-modal-list .file-row').forEach((el) => el.classList.toggle('selected', el.dataset.path === ui.dockSelected));
  }

  async function loadDockFiles(p) {
    ui.dockFilePath = p;
    const res = await API.get('/api/files?path=' + encodeURIComponent(p));
    $('#file-modal-path').textContent = res.path || '.';
    $('#file-modal-list').innerHTML = res.ok
      ? (res.items.length ? res.items.map((i) => {
          const full = (p === '.' ? '' : p + '/') + i.name;
          return `
        <div class="file-row" data-path="${esc(full)}" data-dir="${i.dir}" data-name="${esc(i.name)}" title="Klik untuk memilih, klik dua kali untuk membuka">
          <span class="file-icon">${i.dir ? '📁' : '📄'}</span>
          <span class="file-name">${esc(i.name)}</span>
          ${fileDateSpan(i)}
          <button class="btn tiny ghost danger-text" data-del="${esc(full)}" data-dir="${i.dir}" title="Hapus">🗑</button>
        </div>`;
        }).join('') : '<p class="hint">Folder kosong.</p>')
      : `<p class="hint">Gagal baca: ${esc(res.error)}</p>`;
    ui.dockSelected = null;
    ui.dockSelectedIsDir = false;
    $('#file-modal-download').disabled = true;
    $('#file-modal-delete').disabled = true;
    const openBtn = $('#file-modal-open');
    if (openBtn) openBtn.disabled = true;
    $('#file-modal-preview').innerHTML = '<p class="hint">Pilih file untuk melihat isinya.</p>';
  }

  async function previewDockFile(row) {
    if (!row) return;
    const isDir = row.dataset.dir === 'true';
    setDockSelection(row.dataset.path, isDir);
    if (isDir) {
      $('#file-modal-preview').innerHTML = '<p class="hint">Folder dipilih. Klik dua kali atau tekan Buka untuk masuk.</p>';
      return;
    }
    await renderDockPreview(row.dataset.path, row.dataset.name || row.dataset.path);
  }

  async function renderDockPreview(rel, name) {
    ui.dockSelected = rel;
    ui.dockSelectedIsDir = false;
    setDockSelection(rel, false);
    const preview = $('#file-modal-preview');
    const ext = (row.dataset.name.split('.').pop() || '').toLowerCase();
    if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'].includes(ext)) {
      preview.innerHTML = `<img src="/api/workspace-file?path=${encodeURIComponent(ui.dockSelected)}" alt="${esc(row.dataset.name)}" /><p class="hint">${esc(ui.dockSelected)}</p>`;
      return;
    }

    const res = await API.get('/api/file-content?path=' + encodeURIComponent(ui.dockSelected));
    preview.textContent = res.ok
      ? `${ui.dockSelected} • ${(res.size / 1024).toFixed(1)} KB\n\n${res.text}`
      : `Gagal membuka: ${res.error}`;
  }

  async function openDockSelection(pathArg) {
    const rel = pathArg || ui.dockSelected;
    if (!rel) return;
    const row = Array.from($$('#file-modal-list .file-row')).find((el) => el.dataset.path === rel);
    const isDir = row ? row.dataset.dir === 'true' : !!ui.dockSelectedIsDir;
    if (isDir) {
      await loadDockFiles(rel);
      return;
    }
    await renderDockPreview(rel, row?.dataset.name || rel.split(/[\\/]/).pop() || rel);
  }

  async function openFileAt(rel) {
    $('#file-modal').hidden = false;
    const parts = rel.split(/[\\/]/);
    parts.pop();
    await loadDockFiles(parts.join('/') || '.');
    const row = Array.from($$('#file-modal-list .file-row')).find((el) => el.dataset.path === rel);
    if (row) {
      if (row.dataset.dir === 'true') {
        setDockSelection(rel, true);
        await openDockSelection(rel);
      } else {
        await renderDockPreview(rel, row.dataset.name || rel);
      }
    }
  }

  async function createFolder(base) {
    const name = prompt('Nama folder baru:');
    if (!name || !name.trim()) return false;
    const rel = ((base === '.' ? '' : base + '/') + name.trim().replace(/\\/g, '/')).replace(/^\/+/, '');
    const res = await API.post('/api/files/mkdir', { path: rel });
    if (!res.ok) { alert('Gagal membuat folder: ' + res.error); return false; }
    return true;
  }

  async function deletePath(rel, isDir) {
    if (!rel) return false;
    if (!confirm(`Hapus "${rel}" dari workspace?\n\nIni akan menghapus file/folder sungguhan dari komputer Anda. Hanya file di dalam workspace yang bisa dihapus.`)) return false;
    if (isDir && !confirm('Folder ini dan SELURUH isinya akan dihapus. Lanjutkan?')) return false;
    const res = await API.post('/api/files/delete', { path: rel });
    if (!res.ok) { alert('Gagal menghapus: ' + res.error); return false; }
    return true;
  }

  /* ============================== Skin Modal ============================== */
  function openSkin(agentId) {
    const a = agentById(agentId);
    if (!a) return;
    const sel = $('#skin-agent');
    if (sel.dataset.filled !== '1' || sel.options.length !== ui.state.agents.length) {
      sel.innerHTML = ui.state.agents.map((x) => `<option value="${x.id}">${esc(x.name)} — ${esc(deptName(x.department))}</option>`).join('');
      sel.dataset.filled = '1';
    }
    sel.value = agentId;
    const sk = ui.agentSkins[agentId] || {};
    $('#skin-shape').value = sk.shape || 'human';
    $('#skin-color').value = sk.color || a.color || '#4ade80';
    $('#skin-accessory').value = sk.accessory || 'none';
    $('#skin-scale').value = Math.round((sk.scale || 1) * 100);
    $('#skin-scale-label').textContent = `${Math.round((sk.scale || 1) * 100)}%`;
    $('#skin-modal').hidden = false;
  }

  function syncSkinForm() {
    const id = $('#skin-agent').value;
    if (!id) return;
    const pct = Number($('#skin-scale').value);
    ui.agentSkins[id] = {
      shape: $('#skin-shape').value,
      color: $('#skin-color').value,
      accessory: $('#skin-accessory').value,
      scale: pct / 100,
    };
    $('#skin-scale-label').textContent = `${pct}%`;
    saveSkins();
  }

  /* ============================== UI Helpers ============================== */
  function switchTab(name) {
    $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    $$('.tab-content').forEach((c) => c.classList.toggle('active', c.id === 'tab-' + name));
    if (name === 'files') loadFiles('.');
  }

  function toggleChat(force) {
    ui.chatCollapsed = typeof force === 'boolean' ? force : !ui.chatCollapsed;
    localStorage.setItem('ao.chatCollapsed', ui.chatCollapsed ? '1' : '0');
    applyChatCollapsed();
  }

  function selectedRounds() {
    const v = $('#meeting-rounds').value;
    return v === '0' ? 0 : (Number(v) || 2);
  }

  function parseListInput(s) {
    return String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
  }

  /* =============================== Bindings =============================== */
  function bind() {
    // Tabs & layout toggles
    $$('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));

    // Pop-up laporan RPG: pemilih ruangan, klik untuk lanjut, tutup semua.
    const roomNav = $('#room-nav');
    if (roomNav) {
      roomNav.addEventListener('click', (e) => {
        const btn = e.target.closest('.room-btn');
        if (!btn) return;
        navigateRoom(btn.dataset.room);
      });
      window.addEventListener('hashchange', () => syncRoomFromHash());
      renderRoomNav();
      syncRoomFromHash();
    }
    $('#report-popup-room').addEventListener('change', (e) => {
      ui.reportPopupRoom = e.target.value;
      applyReportPopupRoom();
    });
    $('#report-popup').addEventListener('click', () => advanceReportPopup());
    $('#report-popup-skip').addEventListener('click', (e) => {
      e.stopPropagation();
      advanceReportPopup();
    });
    $('#report-popup-close').addEventListener('click', (e) => {
      e.stopPropagation();
      closeReportPopup();
    });
    applyReportPopupRoom();
    $('#btn-chat-toggle').addEventListener('click', () => toggleChat());
    $('#btn-chat-close').addEventListener('click', () => toggleChat(true));

    // File dock modal
    $('#btn-file-dock').addEventListener('click', () => {
      $('#file-modal').hidden = false;
      loadDockFiles('.');
    });
    $('#file-modal-close').addEventListener('click', () => { $('#file-modal').hidden = true; });
    $('#file-modal-up').addEventListener('click', () => {
      const parts = ui.dockFilePath.split(/[\\/]/).filter(Boolean);
      parts.pop();
      loadDockFiles(parts.join('/') || '.');
    });
    $('#file-modal-mkdir').addEventListener('click', async () => {
      if (await createFolder(ui.dockFilePath)) await loadDockFiles(ui.dockFilePath);
    });
    $('#file-modal-open').addEventListener('click', async () => {
      if (!ui.dockSelected) return;
      await openDockSelection(ui.dockSelected);
    });
    $('#file-modal-delete').addEventListener('click', async () => {
      if (!ui.dockSelected) return;
      const row = Array.from($$('#file-modal-list .file-row')).find((el) => el.dataset.path === ui.dockSelected);
      const isDir = row ? row.dataset.dir === 'true' : !!ui.dockSelectedIsDir;
      if (await deletePath(ui.dockSelected, isDir)) await loadDockFiles(ui.dockFilePath);
    });
    $('#file-modal-list').addEventListener('click', async (e) => {
      const del = e.target.closest('[data-del]');
      if (del) {
        e.stopPropagation();
        if (await deletePath(del.dataset.del, del.dataset.dir === 'true')) await loadDockFiles(ui.dockFilePath);
        return;
      }
      const row = e.target.closest('.file-row');
      if (row) previewDockFile(row);
    });
    $('#file-modal-list').addEventListener('dblclick', async (e) => {
      const row = e.target.closest('.file-row');
      if (!row || e.target.closest('[data-del]')) return;
      await openDockSelection(row.dataset.path);
    });
    $('#file-modal-download').addEventListener('click', () => {
      if (!ui.dockSelected) return;
      const a = document.createElement('a');
      a.href = `/api/workspace-file?path=${encodeURIComponent(ui.dockSelected)}&download=1`;
      a.download = ui.dockSelected.split(/[\\/]/).pop();
      document.body.appendChild(a);
      a.click();
      a.remove();
    });
    $('#file-modal-tab').addEventListener('click', () => {
      $('#file-modal').hidden = true;
      switchTab('files');
      loadFiles(ui.dockFilePath);
    });

    // Skin modal
    ['#skin-shape', '#skin-color', '#skin-accessory', '#skin-scale'].forEach((sel) => {
      $(sel).addEventListener('input', syncSkinForm);
      $(sel).addEventListener('change', syncSkinForm);
    });
    $('#skin-agent').addEventListener('change', (e) => openSkin(e.target.value));
    $('#skin-modal-close').addEventListener('click', () => { $('#skin-modal').hidden = true; });
    $('#skin-reset').addEventListener('click', () => {
      const id = $('#skin-agent').value;
      if (!id) return;
      delete ui.agentSkins[id];
      saveSkins();
      const a = agentById(id);
      $('#skin-color').value = a?.color || '#4ade80';
      $('#skin-shape').value = 'human';
      $('#skin-accessory').value = 'none';
      $('#skin-scale').value = 100;
      $('#skin-scale-label').textContent = '100%';
    });

    // Meeting
    $('#btn-meeting').addEventListener('click', () => {
      const bar = $('#meeting-bar');
      bar.hidden = !bar.hidden;
      if (!bar.hidden) {
        if (!$('#meeting-topic').value.trim() && ui.state?.meeting?.topic) {
          $('#meeting-topic').value = ui.state.meeting.topic;
        }
        $('#meeting-topic').focus();
      }
    });
    $('#meeting-close').addEventListener('click', () => { $('#meeting-bar').hidden = true; });
    $('#meeting-end').addEventListener('click', async () => {
      await API.post('/api/meeting/end', {});
      $('#meeting-bar').hidden = true;
    });

    async function startMeeting() {
      const topic = $('#meeting-topic').value.trim();
      if (!topic) { alert('Isi judul rapat terlebih dahulu.'); return; }
      const btn = $('#meeting-start');
      btn.disabled = true; btn.textContent = '…';
      const r = await API.post('/api/meeting', {
        topic,
        detail: $('#meeting-detail').value.trim(),
        rounds: selectedRounds(),
      });
      btn.disabled = false; btn.textContent = 'Mulai';
      if (!r.ok) { alert(r.error); return; }
      $('#meeting-bar').hidden = true;
      $('#meeting-topic').value = '';
      $('#meeting-detail').value = '';
      switchTab('chat');
      ui.seenMessages.clear();
    }

    async function continueDiscussion() {
      const btn = $('#meeting-continue');
      btn.disabled = true; btn.textContent = '…';
      const r = await API.post('/api/meeting/continue', {
        topic: $('#meeting-topic').value.trim(),
        detail: $('#meeting-detail').value.trim(),
        rounds: selectedRounds(),
      });
      btn.disabled = false; btn.textContent = 'Lanjutkan';
      if (!r.ok) { alert(r.error); return; }
      $('#meeting-bar').hidden = true;
      $('#meeting-detail').value = '';
      switchTab('chat');
      ui.seenMessages.clear();
    }

    $('#meeting-start').addEventListener('click', startMeeting);
    $('#meeting-continue').addEventListener('click', continueDiscussion);
    $('#meeting-topic').addEventListener('keydown', (e) => { if (e.key === 'Enter') startMeeting(); });

    // View mode & work hours
    Office.setMode(ui.viewMode);
    $('#btn-hd').textContent = `Tampilan: ${ui.viewMode.toUpperCase()}`;

    $('#btn-hd').addEventListener('click', () => {
      const order = ['3d', 'hd', 'retro'];
      ui.viewMode = order[(order.indexOf(ui.viewMode) + 1) % order.length];
      localStorage.setItem('ao.viewMode', ui.viewMode);
      Office.setMode(ui.viewMode);
      $('#btn-hd').textContent = `Tampilan: ${ui.viewMode.toUpperCase()}`;
    });

    $('#btn-workhours').addEventListener('click', async () => {
      const btn = $('#btn-workhours');
      btn.disabled = true;
      await API.post('/api/workhours', { active: !ui.state.settings.workHours });
      btn.disabled = false;
    });

    // Progress
    $('#progress-list').addEventListener('click', (e) => {
      const row = e.target.closest('.progress-row');
      if (!row) return;
      ui.currentChatAgent = row.dataset.agent;
      localStorage.setItem('ao.chatAgent', ui.currentChatAgent);
      switchTab('chat');
      ui.seenMessages.clear();
      renderChat();
    });

    setInterval(() => {
      if ($('#tab-progress')?.classList.contains('active')) renderProgress();
    }, 1000);

    // Jam berjalan di header: diperbarui tiap detik (format Indonesia, Asia/Jakarta).
    renderClock();
    setInterval(() => safe('clock', renderClock), 1000);

    // Task form & actions
    $('#task-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('button[type=submit]');
      btn.disabled = true; btn.textContent = 'Mengirim...';
      const isProject = !!$('#task-project-mode')?.checked;
      const r = await API.post('/api/task', {
        title: $('#task-title').value,
        description: $('#task-desc').value,
        department: $('#task-dept').value,
        priority: $('#task-priority').value,
        model: $('#task-model')?.value || undefined,
        mode: isProject ? 'project' : undefined,
      });
      // Tugas kecil: jalur langsung. Proyek: Nova rencanakan dulu (tanpa run task).
      if (r.ok && r.task) await API.post(`/api/task/${r.task.id}/run`, {});
      if (!r.ok) alert(r.error || 'Gagal mengirim.');
      $('#task-title').value = '';
      $('#task-desc').value = '';
      if ($('#task-project-mode')) $('#task-project-mode').checked = false;
      btn.disabled = false; btn.textContent = 'Kirim';
    });

    $('#project-list')?.addEventListener('click', async (e) => {
      const docBtn = e.target.closest('.project-doc');
      if (docBtn) {
        e.preventDefault();
        const projectId = docBtn.dataset.projectId;
        // Fetch authoritative persisted state at click time; the card's rendered
        // project object may be stale if an SSE refresh/revision raced the click.
        const latest = await API.get('/api/state');
        if (!latest?.agents || !Array.isArray(latest.projects)) {
          alert(latest?.error || 'Gagal memuat rencana terbaru dari server.');
          return;
        }
        setState(latest);
        const kind = docBtn.dataset.kind;
        if (kind === 'plan') {
          const doc = window.ProjectPlanDocument?.fromState(latest, projectId);
          if (!doc) return;
          const when = doc.generatedAt ? new Date(doc.generatedAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB' : 'waktu tidak tercatat';
          openDocModal(`Rencana lengkap — ${doc.title} · v${doc.version} · ${doc.historyCount} versi tersimpan · ${doc.revisionCount} revisi · ${when}`, doc.text);
        }
        else {
          const p = latest.projects.find((x) => x.id === projectId);
          if (p) openDocModal(`Laporan Akhir — ${p.title || 'Proyek'}`, p.report || '(laporan belum tersedia)');
        }
        return;
      }
      const copyBtn = e.target.closest('.project-doc-copy');
      if (copyBtn) {
        e.preventDefault();
        const p = (ui.state.projects || []).find((x) => x.id === copyBtn.dataset.projectId);
        if (!p) return;
        const text = copyBtn.dataset.kind === 'plan' ? String(p.planText || '') : String(p.report || '');
        const ok = await copyText(text);
        if (ok) { copyBtn.textContent = '✓ Tersalin'; setTimeout(() => { copyBtn.textContent = copyBtn.dataset.kind === 'plan' ? '📋 Salin rencana' : '📋 Salin laporan'; }, 1500); }
        return;
      }
      const confirmBtn = e.target.closest('.project-confirm');
      if (confirmBtn) {
        e.preventDefault();
        const proj = (ui.state.projects || []).find((x) => x.id === confirmBtn.dataset.id);
        const undecided = (proj?.plan?.checklist?.items || []).filter((i) => i.status === 'undecided');
        let acceptAssumptions = false;
        if (undecided.length) {
          // Konfirmasi dua langkah di halaman, bukan confirm() native:
          // dialog native tidak bisa disetujui lewat kontrol browser Muse.
          // Status "armed" disimpan di ui.confirmArmed agar teks tombol
          // bertahan walau daftar proyek di-render ulang oleh event SSE.
          if (ui.confirmArmed.get(confirmBtn.dataset.id) !== true) {
            ui.confirmArmed.set(confirmBtn.dataset.id, true);
            confirmBtn.classList.add('armed');
            confirmBtn.textContent = 'Klik lagi untuk setujui asumsi & bagi tugas';
            confirmBtn.title = undecided.map((i) => `- ${i.label}: ${i.assumption}`).join('\n');
            setTimeout(() => {
              ui.confirmArmed.delete(confirmBtn.dataset.id);
              const live = document.querySelector(`.project-confirm[data-id="${confirmBtn.dataset.id}"]`);
              if (live) { live.classList.remove('armed'); live.textContent = 'Setujui asumsi & bagi tugas'; }
            }, 15000);
            return;
          }
          acceptAssumptions = true;
          ui.confirmArmed.delete(confirmBtn.dataset.id);
        }
        confirmBtn.disabled = true;
        const r = await API.post('/api/project/' + confirmBtn.dataset.id + '/confirm', {
          confirm: true,
          acceptAssumptions,
          specVersion: Number(proj?.plan?.specVersion),
          specHash: String(proj?.plan?.specHash || ''),
        });
        if (!r.ok) alert(r.error || 'Gagal konfirmasi proyek.');
        return;
      }
      const fbBtn = e.target.closest('.project-feedback');
      if (fbBtn) {
        e.preventDefault();
        // Dialog dalam aplikasi (bukan prompt browser yang tidak muncul di sebagian browser).
        openRevisionModal(fbBtn.dataset.id);
        return;
      }
      const execBtn = e.target.closest('.project-execute');
      if (execBtn) {
        e.preventDefault();
        execBtn.disabled = true;
        const r = await API.post('/api/project/' + execBtn.dataset.id + '/execute', {});
        execBtn.disabled = false;
        if (!r.ok) alert(r.error || 'Gagal execute proyek.');
        return;
      }
      const stopBtn = e.target.closest('.project-stop');
      if (stopBtn) {
        e.preventDefault();
        const r = await API.post('/api/project/' + stopBtn.dataset.id + '/stop', { note: 'Dihentikan dari UI' });
        if (!r.ok) alert(r.error || 'Gagal stop proyek.');
        return;
      }
      const closeBtn = e.target.closest('.project-close');
      if (closeBtn) {
        e.preventDefault();
        const pid = closeBtn.dataset.id;
        if (ui.closeArmed.get(pid) !== true) {
          ui.closeArmed.set(pid, true);
          closeBtn.classList.add('armed');
          closeBtn.textContent = 'Klik lagi untuk tutup proyek';
          setTimeout(() => {
            ui.closeArmed.delete(pid);
            const live = document.querySelector(`.project-close[data-id="${pid}"]`);
            if (live) { live.classList.remove('armed'); live.textContent = 'Tutup proyek'; }
          }, 15000);
          return;
        }
        ui.closeArmed.delete(pid);
        const reason = prompt('Alasan menutup proyek (riwayat tugas tidak dihapus):', 'Duplikat / sudah diterapkan / dibatalkan arahnya');
        if (reason === null) return;
        closeBtn.disabled = true;
        const r = await API.post('/api/project/' + pid + '/close', { confirm: true, reason: String(reason || '').trim() });
        closeBtn.disabled = false;
        if (!r.ok) alert(r.error || 'Gagal menutup proyek.');
        return;
      }
    });

    $('#task-list').addEventListener('click', async (e) => {
      const view = e.target.closest('.result-view');
      if (view) { e.stopPropagation(); openResult(view.dataset.id); return; }

      const execTask = e.target.closest('.task-execute');
      if (execTask) {
        e.stopPropagation();
        execTask.disabled = true;
        const r = await API.post(`/api/task/${execTask.dataset.id}/execute`, {});
        execTask.disabled = false;
        if (!r.ok) alert(r.error || 'Gagal execute tugas.');
        else if (r.delegatedToDependency) alert(r.note || 'Dependensi dijalankan duluan.');
        return;
      }

      const stopTaskBtn = e.target.closest('.task-stop');
      if (stopTaskBtn) {
        e.stopPropagation();
        const r = await API.post(`/api/task/${stopTaskBtn.dataset.id}/stop`, { note: 'Dihentikan dari UI' });
        if (!r.ok) alert(r.error || 'Gagal stop tugas.');
        return;
      }

      const retry = e.target.closest('.retry');
      if (retry) {
        e.stopPropagation();
        await API.post(`/api/task/${retry.dataset.id}/run`, {});
        return;
      }

      const revise = e.target.closest('.revise');
      if (revise) {
        e.stopPropagation();
        const feedback = prompt('Tulis catatan revisi untuk tugas ini (apa yang perlu diperbaiki/diubah):');
        if (feedback === null) return;
        if (!feedback.trim()) { alert('Catatan revisi tidak boleh kosong.'); return; }
        const r = await API.post(`/api/task/${revise.dataset.id}/revise`, { feedback: feedback.trim() });
        if (!r.ok) alert(r.error || 'Gagal meminta revisi.');
        return;
      }

      const del = e.target.closest('.task-delete');
      if (del) {
        e.stopPropagation();
        if (confirm('Hapus tugas ini beserta hasilnya?') !== true) return;
        await API.del(`/api/task/${del.dataset.id}`);
        ui.closedTasks.delete(del.dataset.id);
        return;
      }

      const delChat = e.target.closest('.task-chat-delete');
      if (delChat) {
        e.stopPropagation();
        if (confirm('Hapus chat tugas ini? Bukti DONE dan riwayat tugas tetap tersimpan.') !== true) return;
        const r = await API.del(`/api/task/${delChat.dataset.id}/chat`);
        if (!r.ok) alert(r.error || 'Gagal menghapus chat tugas.');
        return;
      }

      const arch = e.target.closest('.task-archive');
      if (arch) {
        e.stopPropagation();
        const r = await API.post(`/api/task/${arch.dataset.id}/archive`, { reason: 'manual' });
        if (!r.ok) alert(r.error || 'Gagal mengarsipkan tugas.');
        return;
      }

      const head = e.target.closest('.folder-head');
      if (head) {
        const folder = head.closest('.task-folder');
        if (folder) {
          const k = folder.dataset.folder;
          if (ui.closedFolders.has(k)) ui.closedFolders.delete(k); else ui.closedFolders.add(k);
          folder.classList.toggle('open');
          const caret = folder.querySelector('.folder-caret');
          if (caret) caret.textContent = folder.classList.contains('open') ? '▾' : '▸';
        }
        return;
      }

      const card = e.target.closest('.task');
      if (card) {
        if (ui.closedTasks.has(card.dataset.id)) ui.closedTasks.delete(card.dataset.id);
        else ui.closedTasks.add(card.dataset.id);
        card.classList.toggle('open');
      }
    });

    // Results
    $('#result-list').addEventListener('click', async (e) => {
      const id = e.target.closest('[data-id]')?.dataset.id;
      if (!id) return;
      const t = ui.state.tasks.find((x) => x.id === id);
      if (e.target.closest('.result-view')) {
        openResult(id);
      } else if (e.target.closest('.result-copy')) {
        const ok = await copyText(resultText(t));
        if (ok) { const b = e.target.closest('button'); b.textContent = '✓ Tersalin'; setTimeout(() => { b.textContent = 'Salin'; }, 1500); }
      } else if (e.target.closest('.result-download')) {
        downloadText(safeName(t.title), resultText(t));
      } else if (e.target.closest('.result-revise')) {
        const feedback = prompt('Tulis catatan revisi untuk hasil ini:');
        if (feedback === null) return;
        if (!feedback.trim()) { alert('Catatan revisi tidak boleh kosong.'); return; }
        const r = await API.post(`/api/task/${id}/revise`, { feedback: feedback.trim() });
        if (!r.ok) alert(r.error || 'Gagal meminta revisi.');
      }
    });

    // Arsip tugas
    $('#archive-toggle')?.addEventListener('click', () => {
      const panel = $('#archive-panel');
      if (!panel) return;
      panel.hidden = !panel.hidden;
      $('#archive-toggle').textContent = panel.hidden ? 'Lihat arsip' : 'Sembunyikan arsip';
      if (!panel.hidden) renderArchive();
    });
    $('#archive-search')?.addEventListener('input', () => renderArchive());
    $('#archive-refresh')?.addEventListener('click', () => renderArchive());
    $('#archive-list')?.addEventListener('click', async (e) => {
      const openBtn = e.target.closest('.archive-open');
      if (openBtn) {
        const r = await API.post(`/api/task/${openBtn.dataset.id}/unarchive`, {});
        if (!r.ok) alert(r.error || 'Gagal membuka arsip.');
        renderArchive();
        return;
      }
      const viewBtn = e.target.closest('.archive-view');
      if (viewBtn) {
        const t = (ui.state.tasks || []).find((x) => x.id === viewBtn.dataset.id);
        if (!t) return;
        openDocModal(`Hasil Tugas (arsip) — ${t.title}`, resultText(t));
      }
    });

    // Modal dokumen (rencana/laporan penuh)
    $('#doc-modal-close')?.addEventListener('click', closeDocModal);
    $('#doc-modal')?.addEventListener('click', (e) => { if (e.target.id === 'doc-modal') closeDocModal(); });
    $('#doc-copy')?.addEventListener('click', async () => {
      if (!ui.currentDoc) return;
      const ok = await copyText(ui.currentDoc.text);
      if (ok) { $('#doc-copy').textContent = '✓ Tersalin'; setTimeout(() => { $('#doc-copy').textContent = '📋 Salin'; }, 1500); }
    });
    $('#doc-download')?.addEventListener('click', () => {
      if (!ui.currentDoc) return;
      downloadText(safeName(ui.currentDoc.title), ui.currentDoc.text);
    });

    $('#result-modal-close')?.addEventListener('click', closeResult);
    $('#result-modal')?.addEventListener('click', (e) => { if (e.target.id === 'result-modal') closeResult(); });

    // Dialog revisi rencana proyek
    $('#revision-modal-close')?.addEventListener('click', closeRevisionModal);
    $('#revision-cancel')?.addEventListener('click', closeRevisionModal);
    $('#revision-submit')?.addEventListener('click', submitRevision);
    $('#revision-modal')?.addEventListener('click', (e) => { if (e.target.id === 'revision-modal') closeRevisionModal(); });
    $('#revision-text')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submitRevision(); }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if ($('#revision-modal') && !$('#revision-modal').hidden) closeRevisionModal();
      if ($('#result-modal') && !$('#result-modal').hidden) closeResult();
      if ($('#doc-modal') && !$('#doc-modal').hidden) closeDocModal();
    });
    $('#result-copy')?.addEventListener('click', async () => {
      const ok = await copyText(resultText(ui.state.tasks.find((x) => x.id === ui.currentResultId)));
      if (ok) { $('#result-copy').textContent = '✓ Tersalin'; setTimeout(() => { $('#result-copy').textContent = '📋 Salin'; }, 1500); }
    });
    $('#result-download')?.addEventListener('click', () => {
      const t = ui.state.tasks.find((x) => x.id === ui.currentResultId);
      if (t) downloadText(safeName(t.title), resultText(t));
    });
    $('#result-revise')?.addEventListener('click', async () => {
      if (!ui.currentResultId) return;
      const feedback = prompt('Tulis catatan revisi untuk tugas ini:');
      if (feedback === null) return;
      if (!feedback.trim()) { alert('Catatan revisi tidak boleh kosong.'); return; }
      const r = await API.post(`/api/task/${ui.currentResultId}/revise`, { feedback: feedback.trim() });
      if (!r.ok) { alert(r.error || 'Gagal meminta revisi.'); return; }
      closeResult();
      switchTab('tasks');
    });
    $('#download-all-results')?.addEventListener('click', () => {
      const done = ui.state.tasks.filter((x) => x.status === 'done' && x.result && !x.archivedAt);
      if (!done.length) { alert('Belum ada hasil selesai.'); return; }
      downloadText('semua-hasil-kerja', done.map((t) => `\n\n---\n\n${resultText(t)}`).join(''));
    });

    $('#clear-tasks').addEventListener('click', async () => {
      if (confirm('Hapus semua riwayat tugas?')) await API.post('/api/tasks/clear', {});
    });

    // Chat
    $('#chat-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = $('#chat-text');
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      const btn = e.target.querySelector('button');
      btn.disabled = true;
      await API.post('/api/chat', { agentId: $('#chat-agent').value, message: text, scope: 'office', conversationId: 'office' });
      btn.disabled = false;
    });

    $('#chat-agent').addEventListener('change', (e) => {
      ui.currentChatAgent = e.target.value;
      localStorage.setItem('ao.chatAgent', ui.currentChatAgent);
      renderChat();
    });

    $('#direct-agent').addEventListener('change', (e) => {
      ui.currentChatAgent = e.target.value;
      localStorage.setItem('ao.chatAgent', ui.currentChatAgent);
      renderChat();
    });

    $('#direct-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = $('#direct-text');
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      const btn = e.target.querySelector('button');
      btn.disabled = true;
      await API.post('/api/chat', { agentId: $('#direct-agent').value, message: text, scope: 'office', conversationId: 'office' });
      btn.disabled = false;
    });

    $('#leader-card').addEventListener('click', (e) => {
      if (!e.target.closest('#leader-chat')) return;
      ui.currentChatAgent = 'nova';
      localStorage.setItem('ao.chatAgent', ui.currentChatAgent);
      renderChat();
      if (window.innerWidth <= 1500) switchTab('chat');
    });

    // Team & skills
    $('#team-grid').addEventListener('change', async (e) => {
      const sel = e.target.closest('.agent-model');
      if (!sel) return;
      await API.post(`/api/agent/${sel.dataset.modelFor}/model`, { model: sel.value || null });
    });

    $('#team-grid').addEventListener('click', (e) => {
      const skinBtn = e.target.closest('[data-skin-for]');
      if (skinBtn) { openSkin(skinBtn.dataset.skinFor); return; }
      if (e.target.closest('.agent-model')) return;
      const card = e.target.closest('.agent-card');
      if (!card) return;
      switchTab('chat');
      $('#chat-agent').value = card.dataset.agent;
      ui.currentChatAgent = card.dataset.agent;
      localStorage.setItem('ao.chatAgent', ui.currentChatAgent);
      ui.seenMessages.clear();
      renderChat();
    });

    $('#skill-add')?.addEventListener('click', async () => {
      const name = prompt('Nama skill (contoh: Godot GDScript):');
      if (name === null) return;
      if (!name.trim()) { alert('Nama skill wajib diisi.'); return; }
      const description = prompt('Deskripsi singkat (opsional):', '') || '';
      const content = prompt('Isi instruksi/keahlian skill (akan dimasukkan ke prompt agen):', '');
      if (content === null) return;
      if (!content.trim()) { alert('Isi skill wajib diisi.'); return; }
      const depts = prompt('Terapkan ke profesi/departemen (pisahkan koma). Pilihan: brain,engineering,research,design,ops,qa (kosongkan jika hanya per agen):', '') || '';
      const agents = prompt('Terapkan ke agen tertentu (id, pisahkan koma, opsional. contoh: nova,kai):', '') || '';
      const r = await API.post('/api/skill', {
        name: name.trim(),
        description: description.trim(),
        content: content.trim(),
        departments: parseListInput(depts),
        agents: parseListInput(agents),
        enabled: true,
      });
      if (!r.ok) alert(r.error || 'Gagal menambah skill.');
    });

    $('#skills-reset')?.addEventListener('click', async () => {
      if (!confirm('Reset semua skill ke default per profesi? Perubahan skill kustom akan hilang.')) return;
      const r = await API.post('/api/skills/reset', {});
      if (!r.ok) alert(r.error || 'Gagal reset skill.');
    });

    $('#skills-list')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-id]');
      if (!btn) return;
      const id = btn.dataset.id;
      const sk = (ui.state.skills || []).find((x) => x.id === id);
      if (!sk) return;
      if (btn.classList.contains('skill-toggle')) {
        await API.post('/api/skill', { id: sk.id, enabled: sk.enabled === false });
        return;
      }
      if (btn.classList.contains('skill-edit')) {
        const name = prompt('Nama skill:', sk.name);
        if (name === null) return;
        const description = prompt('Deskripsi singkat:', sk.description || '') || '';
        const content = prompt('Isi instruksi skill:', sk.content || '');
        if (content === null) return;
        await API.post('/api/skill', {
          id: sk.id,
          name: (name || sk.name).trim(),
          description: description.trim(),
          content: content.trim(),
        });
        return;
      }
      if (btn.classList.contains('skill-assign')) {
        const depts = prompt('Profesi/departemen (pisahkan koma: brain,engineering,research,design,ops,qa):', (sk.departments || []).join(',')) || '';
        const agents = prompt('Agen tertentu (id, pisahkan koma, opsional: nova,echo,kai,rin,sage,atlas,pixel,muse,bolt,mira,aegis,lumen):', (sk.agents || []).join(',')) || '';
        await API.post('/api/skill', {
          id: sk.id,
          departments: parseListInput(depts),
          agents: parseListInput(agents),
        });
        return;
      }
      if (btn.classList.contains('skill-delete')) {
        if (!confirm(`Hapus skill "${sk.name}"?`)) return;
        await API.del(`/api/skill/${encodeURIComponent(sk.id)}`);
      }
    });

    // Settings & misc
    $('#reload-models').addEventListener('click', loadStatus);
    $('#btn-refresh').addEventListener('click', loadStatus);

    $('#save-engine').addEventListener('click', async () => {
      await API.post('/api/settings', {
        llmProvider: $('#set-provider').value,
        model: $('#set-model').value.trim(),
        ollamaUrl: $('#set-url').value.trim(),
        llmApiKey: $('#set-apikey').value.trim(),
        fallbackModels: ($('#set-fallback-models')?.value || '').trim(),
        llmMaxRetries: Number($('#set-retry')?.value),
        llmMinIntervalMs: Number($('#set-interval')?.value),
        numThread: Number($('#set-thread').value),
        numGpu: Number($('#set-gpu').value),
        numCtx: Number($('#set-ctx').value),
      });
      await loadStatus();
      alert('Pengaturan AI disimpan. Jika model utama kena limit/429, sistem akan retry dan mencoba model cadangan (jika diisi). Pastikan URL, API key, dan model sudah benar lalu tes dengan chat/tugas.');
    });

    $('#save-perms').addEventListener('click', async () => {
      await API.post('/api/settings', {
        autoRun: $('#set-autorun').checked,
        allowRead: $('#set-read').checked,
        allowWrite: $('#set-write').checked,
        allowShell: $('#set-shell').checked,
        allowNetwork: $('#set-network').checked,
        maxToolRounds: Number($('#set-rounds').value),
        qaMaxRevisions: Number($('#set-qa-max-revisions')?.value) || 8,
        tickMs: Number($('#set-tick').value),
        autoArchive: $('#set-autoarchive') ? $('#set-autoarchive').checked : true,
        autoArchiveFinalDays: Number($('#set-archive-final-days')?.value) || 7,
        autoArchiveMaxAgeDays: Number($('#set-archive-age-days')?.value) || 30,
      });
      alert('Izin & otomasi disimpan.');
    });

    $('#save-image').addEventListener('click', async () => {
      const payload = {
        imageProvider: $('#set-image-provider').value,
        imageLocalEnabled: $('#set-image-local').checked,
        imageTimeoutMs: Number($('#set-image-timeout')?.value) || 60000,
        cloudflareAccountId: ($('#set-cf-account')?.value || '').trim(),
      };
      const cfToken = ($('#set-cf-token')?.value || '').trim();
      if (cfToken) payload.cloudflareApiToken = cfToken;
      await API.post('/api/settings', payload);
      if ($('#set-cf-token')) $('#set-cf-token').value = '';
      await loadStatus();
      const s = ui.state?.settings || {};
      alert(s.imageLocalEnabled === true
        ? 'Pengaturan gambar disimpan. PERHATIAN: jalur lokal SD/CPU AKTIF dan akan membebani perangkat.'
        : 'Pengaturan gambar disimpan. Gambar dibuat di provider luar gratis (Cloudflare Workers AI → Pollinations), bukan di perangkat Anda.');
    });

    $('#reset-all').addEventListener('click', async () => {
      if (!confirm('Reset seluruh kantor? Tugas, chat, dan memori akan hilang.')) return;
      await API.post('/api/reset', {});
      ui.seenMessages.clear();
      ui.closedTasks.clear();
    });

    // Files tab
    $('#file-up').addEventListener('click', () => {
      const parts = ui.filePath.split(/[\\/]/).filter(Boolean);
      parts.pop();
      loadFiles(parts.join('/') || '.');
    });
    $('#file-mkdir').addEventListener('click', async () => {
      if (await createFolder(ui.filePath)) await loadFiles(ui.filePath);
    });
    $('#file-open').addEventListener('click', async () => {
      if (!ui.selectedFile) return;
      await openFileSelection(ui.selectedFile);
    });
    $('#file-delete').addEventListener('click', async () => {
      if (!ui.selectedFile) return;
      const row = Array.from($$('#file-list .file-row')).find((el) => el.dataset.path === ui.selectedFile);
      const isDir = row ? row.dataset.dir === 'true' : !!ui.selectedFileIsDir;
      if (await deletePath(ui.selectedFile, isDir)) await loadFiles(ui.filePath);
    });
    $('#file-list').addEventListener('click', async (e) => {
      const del = e.target.closest('[data-del]');
      if (del) {
        e.stopPropagation();
        if (await deletePath(del.dataset.del, del.dataset.dir === 'true')) await loadFiles(ui.filePath);
        return;
      }
      const row = e.target.closest('.file-row');
      if (!row) return;
      setFileSelection(row.dataset.path, row.dataset.dir === 'true');
    });
    $('#file-list').addEventListener('dblclick', async (e) => {
      const row = e.target.closest('.file-row');
      if (!row || e.target.closest('[data-del]')) return;
      await openFileSelection(row);
    });

  }

  /* ================================ Init ================================== */
  Office.init($('#office'), (agentId) => {
    switchTab('chat');
    $('#chat-agent').value = agentId;
    ui.currentChatAgent = agentId;
    localStorage.setItem('ao.chatAgent', ui.currentChatAgent);
    ui.seenMessages.clear();
    renderChat();
  });

  applyChatCollapsed();
  Office.setSkins(ui.agentSkins);
  Office.setReportHandler(onReportEvents);
  bind();

  // Gambar hasil tugas bisa menunjuk file yang sudah tidak ada (mis. placeholder
  // dari laporan lama). Event 'error' tidak bubble, jadi pakai fase capture agar
  // ikon gambar rusak diganti keterangan teks yang jelas.
  document.addEventListener('error', (e) => {
    const el = e.target;
    if (!el || el.tagName !== 'IMG' || !el.classList.contains('result-image')) return;
    const note = document.createElement('span');
    note.className = 'result-image-missing';
    note.textContent = `[gambar tidak tersedia: ${el.alt || 'hasil'}]`;
    el.replaceWith(note);
  }, true);

  API.get('/api/state').then((s) => {
    if (s && s.agents) setState(s);
    loadStatus();
    connect();
  }).catch(() => { /* token belum ada / server mati: biarkan UI menampilkan status kosong */ });
})();
