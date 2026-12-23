/**
 * OfficeCanvas — kantor virtual pixel HD-2D terang siang hari yang hidup: dinding tinggi, pilar, lampu dinding, god rays jendela, lantai bertekstur, vignette, debu cahaya (canvas 2D, tanpa aset eksternal).
 * Tiap agen punya penampilan khas konsisten per id (LOOKS): rambut, kulit, pakaian, aksesori peran.
 * Agen idle di meja masing-masing. Rute lapor interaktif (murni renderer,
 * dari transisi status tugas nyata di state):
 *  - pekerja selesai  -> jalan ke meja kepala divisinya, bubble laporan, kembali
 *  - kepala divisi selesai -> jalan menemui Nova, bubble, kembali
 *  - mulai bekerja -> jalan ke mejanya (target state)
 * Dialog laporan gaya game: potret setengah badan besar di kiri kotak dialog gelap transparan; kejadian laporan nyata (tugas selesai/
 * gagal/eskalasi, QA setuju/tolak) diteruskan ke handler UI; UI menyaringnya
 * per ruangan pilihan pengguna dan menggambar potret+ekspresi dari LOOKS.
 * API global: window.Office { init, setState, setMode, setHD, setSkins, fitToView, setReportHandler, drawPortrait }
 */
(function () {
  'use strict';

  const W = 1600;
  const H = 900;
  const WALK_SPEED = 150;
  const REPORT_PAUSE_MS = 2600;

  const ROOMS = [
    { id: 'leadership', name: 'LANTAI PIMPINAN', x: 330, y: 20, w: 940, h: 210, color: '#b45309', floor: '#f0dcba', floorAlt: '#e9d0a8', wall: '#fff8ea' },
    { id: 'engineering', name: 'ENGINEERING', x: 30, y: 250, w: 500, h: 300, color: '#15803d', floor: '#e2f0dc', floorAlt: '#d2e7c9', wall: '#f3fbf0' },
    { id: 'research', name: 'RESEARCH', x: 550, y: 250, w: 500, h: 300, color: '#2563eb', floor: '#dde9fa', floorAlt: '#cbdffa', wall: '#f0f6ff' },
    { id: 'design', name: 'DESIGN', x: 1070, y: 250, w: 500, h: 300, color: '#db2777', floor: '#f9e2ee', floorAlt: '#f4cfe1', wall: '#fff1f7' },
    { id: 'ops', name: 'OPERATIONS', x: 30, y: 580, w: 500, h: 300, color: '#ea580c', floor: '#fce8d2', floorAlt: '#f8dab8', wall: '#fff6ea' },
    { id: 'qa', name: 'QUALITY ASSURANCE', x: 550, y: 580, w: 500, h: 300, color: '#7c3aed', floor: '#e9e1fa', floorAlt: '#dacdf6', wall: '#f6f1ff' },
    { id: 'lounge', name: 'LOUNGE & SERVER', x: 1070, y: 580, w: 500, h: 300, color: '#64748b', floor: '#e4ebf1', floorAlt: '#d3dfe9', wall: '#f4f8fb' },
  ];


  // Penampilan khas tiap agen (konsisten per id, bukan hanya warna divisi).
  // hairStyle: short|long|fringe|mohawk|bun|curly|ponytail|spiky|bob|shaved
  // outfit: suit|hoodie|vest|labcoat|sweater|jacket|shirt; fem/eyes: gaya anime cantik/ganteng
  const LOOKS = {
    nova:   { skin: '#e8b48c', hair: '#3a2a1c', hairStyle: 'short',    outfit: 'suit',    cloth: '#1e3a5f', inner: '#ffffff', acc: 'tie',        accColor: '#b91c1c', fem: false, eyes: '#5b3a24' },
    echo:   { skin: '#f7d7b8', hair: '#6b4226', hairStyle: 'bun',      outfit: 'shirt',   cloth: '#0f766e', inner: '#ecfdf5', acc: 'headset',    accColor: '#334155', fem: true, eyes: '#0f766e' },
    kai:    { skin: '#c98d64', hair: '#1c2733', hairStyle: 'spiky',    outfit: 'hoodie',  cloth: '#166534', inner: '#dcfce7', acc: 'none',       accColor: '#facc15', fem: false, eyes: '#166534' },
    sage:   { skin: '#f3c9a4', hair: '#9aa5b1', hairStyle: 'short',    outfit: 'sweater', cloth: '#1d4ed8', inner: '#dbeafe', acc: 'glasses',    accColor: '#1f2937', beard: '#6b7280', fem: false, eyes: '#2563eb' },
    pixel:  { skin: '#f7d7b8', hair: '#7c2d12', hairStyle: 'bob',      outfit: 'sweater', cloth: '#db2777', inner: '#fdf2f8', acc: 'beret',      accColor: '#9d174d', fem: true, eyes: '#db2777' },
    bolt:   { skin: '#a9714b', hair: '#141414', hairStyle: 'shaved',   outfit: 'vest',    cloth: '#ea580c', inner: '#334155', acc: 'cap',        accColor: '#9a3412', fem: false, eyes: '#92400e' },
    aegis:  { skin: '#e8b48c', hair: '#4a2f22', hairStyle: 'short',    outfit: 'jacket',  cloth: '#5b21b6', inner: '#ede9fe', acc: 'badge',      accColor: '#f59e0b', fem: false, eyes: '#7c3aed' },
    rin:    { skin: '#f3c9a4', hair: '#0f766e', hairStyle: 'ponytail', outfit: 'hoodie',  cloth: '#0e7490', inner: '#ecfeff', acc: 'earring',    accColor: '#facc15', fem: true, eyes: '#0ea5a4' },
    dev:    { skin: '#c98d64', hair: '#27304d', hairStyle: 'curly',    outfit: 'shirt',   cloth: '#14532d', inner: '#f0fdf4', acc: 'glasses',    accColor: '#111827', beard: '#20263f', fem: false, eyes: '#334155' },
    rex:    { skin: '#f7d7b8', hair: '#c2611a', hairStyle: 'spiky',    outfit: 'jacket',  cloth: '#15803d', inner: '#fef9c3', acc: 'neckphones', accColor: '#111827', fem: false, eyes: '#d97706' },
    neo:    { skin: '#e8b48c', hair: '#6d28d9', hairStyle: 'fringe',   outfit: 'hoodie',  cloth: '#4c1d95', inner: '#ede9fe', acc: 'headphones', accColor: '#111827', fem: false, eyes: '#8b5cf6' },
    atlas:  { skin: '#a9714b', hair: '#141414', hairStyle: 'short',    outfit: 'vest',    cloth: '#0369a1', inner: '#e0f2fe', acc: 'cap',        accColor: '#075985', fem: false, eyes: '#0369a1' },
    ivy:    { skin: '#f7d7b8', hair: '#166534', hairStyle: 'long',     outfit: 'sweater', cloth: '#65a30d', inner: '#f7fee7', acc: 'flower',     accColor: '#f472b6', fem: true, eyes: '#65a30d' },
    leo:    { skin: '#c98d64', hair: '#3b2a20', hairStyle: 'short',    outfit: 'shirt',   cloth: '#1e40af', inner: '#eff6ff', acc: 'glasses',    accColor: '#78350f', beard: '#3b2a20', fem: false, eyes: '#1d4ed8' },
    quinn:  { skin: '#f3c9a4', hair: '#1e293b', hairStyle: 'bob',      outfit: 'jacket',  cloth: '#0f766e', inner: '#f0fdfa', acc: 'book',       accColor: '#0f766e', fem: true, eyes: '#0f766e' },
    muse:   { skin: '#a9714b', hair: '#2a1a12', hairStyle: 'long',     outfit: 'sweater', cloth: '#be185d', inner: '#fdf2f8', acc: 'earring',    accColor: '#fbbf24', fem: true, eyes: '#b45309' },
    ari:    { skin: '#f7d7b8', hair: '#92400e', hairStyle: 'bun',      outfit: 'shirt',   cloth: '#ec4899', inner: '#ffffff', acc: 'glasses',    accColor: '#9d174d', fem: true, eyes: '#db2777' },
    noa:    { skin: '#e8b48c', hair: '#0ea5e9', hairStyle: 'ponytail', outfit: 'jacket',  cloth: '#f59e0b', inner: '#fffbeb', acc: 'palette',    accColor: '#b45309', fem: true, eyes: '#0284c7' },
    skye:   { skin: '#f3c9a4', hair: '#7c3aed', hairStyle: 'curly',    outfit: 'jacket',  cloth: '#7e22ce', inner: '#faf5ff', acc: 'scarf',      accColor: '#facc15', fem: true, eyes: '#7c3aed' },
    mira:   { skin: '#c98d64', hair: '#1f2430', hairStyle: 'ponytail', outfit: 'vest',    cloth: '#c2410c', inner: '#fff7ed', acc: 'wrench',     accColor: '#64748b', fem: true, eyes: '#c2410c' },
    zen:    { skin: '#f3c9a4', hair: '#3b4a63', hairStyle: 'fringe',   outfit: 'hoodie',  cloth: '#9a3412', inner: '#ffedd5', acc: 'headphones', accColor: '#7c2d12', fem: false, eyes: '#475569' },
    pio:    { skin: '#f7d7b8', hair: '#d98a3d', hairStyle: 'spiky',    outfit: 'shirt',   cloth: '#f97316', inner: '#ffffff', acc: 'goggles',    accColor: '#0ea5e9', fem: false, eyes: '#ea580c' },
    orion:  { skin: '#a9714b', hair: '#e5e7eb', hairStyle: 'short',    outfit: 'vest',    cloth: '#475569', inner: '#f1f5f9', acc: 'goggles',    accColor: '#f59e0b', beard: '#e5e7eb', fem: false, eyes: '#64748b' },
    lumen:  { skin: '#f7d7b8', hair: '#475569', hairStyle: 'bob',      outfit: 'labcoat', cloth: '#f8fafc', inner: '#7c3aed', acc: 'glasses',    accColor: '#334155', fem: true, eyes: '#7c3aed' },
    vera:   { skin: '#e8b48c', hair: '#7f1d1d', hairStyle: 'bun',      outfit: 'jacket',  cloth: '#6d28d9', inner: '#f5f3ff', acc: 'magnifier',  accColor: '#38bdf8', fem: true, eyes: '#be123c' },
    jin:    { skin: '#f3c9a4', hair: '#232946', hairStyle: 'fringe',   outfit: 'hoodie',  cloth: '#5b21b6', inner: '#ede9fe', acc: 'cap',        accColor: '#4c1d95', fem: false, eyes: '#4f46e5' },
    tess:   { skin: '#c98d64', hair: '#db2777', hairStyle: 'ponytail', outfit: 'sweater', cloth: '#8b5cf6', inner: '#f5f3ff', acc: 'controller', accColor: '#1f2937', fem: true, eyes: '#db2777' },
  };
  function lookOf(agent) { return (agent && LOOKS[agent.id]) || null; }

  let canvas;
  let ctx;
  let state = null;
  let onSelect = () => {};
  let selectedId = null;
  let hoverId = null;
  let renderScale = 2;
  let view = 'hd';
  let agentSkins = {};
  let particles = [];
  let last = (typeof performance !== 'undefined' ? performance.now() : Date.now());

  const drawPos = new Map();   // id -> {x,y,facing,moving}
  const routes = new Map();    // id -> {steps:[{x,y,bubble,pauseMs}], idx, pauseUntil}
  const prevTaskStatus = new Map();
  const prevTaskReview = new Map(); // id tugas -> tanda tangan review QA terakhir
  let stateSeen = false;
  let onReport = null;              // handler pop-up laporan (diatur UI)

  const cam = { x: 0, y: 0, z: 1 };
  let dragging = false;
  let dragStart = null;
  let camStart = null;

  /* ================= Logika rute (murni, bisa dites tanpa canvas) ================= */

  function idleGoal(agent) {
    // Idle selalu di meja sendiri; home lama (baris bawah) diabaikan.
    return agent && agent.desk ? { x: agent.desk.x, y: agent.desk.y } : { x: 800, y: 450 };
  }

  function headOf(agent, agents, departments) {
    if (!agent) return null;
    if (agent.id === 'nova') return null;
    if (agent.isHead || agent.department === 'brain') {
      return (agents || []).find((a) => a.id === 'nova') || null;
    }
    const headId = departments && departments[agent.department] && departments[agent.department].headId;
    return (agents || []).find((a) => a.id === headId)
      || (agents || []).find((a) => a.department === agent.department && a.isHead)
      || (agents || []).find((a) => a.id === 'nova')
      || null;
  }

  // Titik jalan antar-band ruangan lewat koridor agar tidak menembus meja.
  function pathPoints(from, to) {
    const band = (y) => (y < 240 ? 0 : y < 565 ? 1 : 2);
    const bf = band(from.y); const bt = band(to.y);
    if (bf === bt) return [{ x: to.x, y: to.y }];
    const corridors = [240, 565];
    const pts = [];
    let cur = bf;
    while (cur !== bt) {
      const cy = corridors[Math.min(cur, bt) === cur && bt > cur ? cur : cur - 1];
      pts.push({ x: from.x, y: cy });
      pts.push({ x: to.x, y: cy });
      cur += bt > cur ? 1 : -1;
    }
    pts.push({ x: to.x, y: to.y });
    return pts;
  }

  /**
   * Rute lapor setelah tugas selesai:
   * pekerja -> depan meja kepala divisi (bubble) -> kembali ke meja sendiri.
   * kepala divisi -> depan meja Nova (bubble) -> kembali.
   */
  function reportRoute(agent, agents, departments, taskTitle) {
    const head = headOf(agent, agents, departments);
    if (!head || !head.desk || !agent.desk) return [];
    const stand = { x: head.desk.x - 64, y: head.desk.y + 18 }; // di samping meja kepala/Nova, tidak menimpa meja rapat
    const title = String(taskTitle || 'tugas').slice(0, 24);
    const steps = pathPoints(agent.desk, stand).map((p) => ({ ...p, kind: 'walk' }));
    steps[steps.length - 1] = {
      ...stand, kind: 'report', pauseMs: REPORT_PAUSE_MS,
      bubble: `Lapor, ${head.name}: "${title}" selesai ✓`,
    };
    for (const p of pathPoints(stand, agent.desk)) steps.push({ ...p, kind: 'walk' });
    steps[steps.length - 1] = { ...agent.desk, kind: 'home', bubble: 'Kembali ke meja.' };
    return steps;
  }

  // Deteksi tugas yang BARU selesai (transisi ke done), bukan yang sudah lama done.
  function detectCompletions(prev, tasks) {
    const out = [];
    for (const t of tasks || []) {
      if (!t || !t.id) continue;
      const before = prev.get(t.id);
      if (before && before !== 'done' && t.status === 'done' && t.assignedTo) {
        out.push({ taskId: t.id, agentId: t.assignedTo, title: t.title || '' });
      }
    }
    return out;
  }

  /* ============ Pop-up laporan RPG (logika murni, bisa dites) ============ */

  const POPUP_ROOMS = ['off', 'all', 'leadership', 'engineering', 'research', 'design', 'ops', 'qa', 'lounge'];

  // Ruangan tempat agen berada (dari posisi meja; fallback floor/departemen).
  function roomOfAgent(agent) {
    if (!agent) return null;
    if (agent.desk) {
      const room = ROOMS.find((rm) => agent.desk.x >= rm.x && agent.desk.x <= rm.x + rm.w
        && agent.desk.y >= rm.y && agent.desk.y <= rm.y + rm.h);
      if (room) return room.id;
    }
    if (agent.floor && ROOMS.some((rm) => rm.id === agent.floor)) return agent.floor;
    if (agent.department === 'brain') return 'leadership';
    return ROOMS.some((rm) => rm.id === agent.department) ? agent.department : null;
  }

  // Ekspresi potret per jenis laporan.
  function expressionFor(kind) {
    if (kind === 'done') return 'proud';          // selesai: bangga/senyum
    if (kind === 'qa-approved') return 'happy';   // QA setuju: senang
    if (kind === 'qa-rejected') return 'stern';   // QA menolak: tegas
    return 'worried';                             // gagal/eskalasi: sedih/khawatir
  }

  function reviewSignature(task) {
    const rv = task && task.review;
    if (!rv || typeof rv.approved !== 'boolean') return '';
    return `${rv.reviewer || ''}|${rv.approved ? 1 : 0}|${rv.at || ''}|${String(rv.note || '').slice(0, 80)}`;
  }

  /**
   * Kejadian laporan BARU dari transisi state (bukan kejadian lama):
   * tugas -> done/failed/escalated, dan review QA baru (setuju/tolak).
   * prevStatus/prevReview adalah Map keadaan sebelumnya; pemanggil
   * memperbaruinya setelah deteksi. Mengembalikan daftar kejadian
   * {kind, expression, agentId, agentName, role, roomId, destRoomId,
   *  destName, taskId, title, text}.
   */
  function detectReportEvents(prevStatus, prevReview, tasks, agents, departments) {
    const events = [];
    const byId = (id) => (agents || []).find((a) => a.id === id) || null;
    for (const t of tasks || []) {
      if (!t || !t.id) continue;
      const title = String(t.title || 'tugas').slice(0, 90);
      // Review QA baru.
      const sig = reviewSignature(t);
      if (sig && prevReview.get(t.id) !== undefined && prevReview.get(t.id) !== sig) {
        const reviewer = byId(t.review.reviewer);
        const author = byId(t.assignedTo);
        if (reviewer) {
          const approved = !!t.review.approved;
          const note = String(t.review.note || '').trim().slice(0, 160);
          events.push({
            kind: approved ? 'qa-approved' : 'qa-rejected',
            expression: expressionFor(approved ? 'qa-approved' : 'qa-rejected'),
            agentId: reviewer.id, agentName: reviewer.name, role: reviewer.role || '',
            roomId: roomOfAgent(reviewer),
            destRoomId: author ? roomOfAgent(author) : roomOfAgent(reviewer),
            destName: author ? author.name : '',
            taskId: t.id, title,
            text: approved
              ? `QA menyetujui "${title}".${note ? ` ${note}` : ' Hasilnya lolos pemeriksaan.'}`
              : `QA menolak "${title}".${note ? ` ${note}` : ' Perlu diperbaiki dulu.'}`,
          });
        }
      }
      // Transisi status akhir.
      const before = prevStatus.get(t.id);
      if (!before || before === t.status || !t.assignedTo) continue;
      if (!['done', 'failed', 'escalated'].includes(t.status)) continue;
      const agent = byId(t.assignedTo);
      if (!agent) continue;
      const head = headOf(agent, agents, departments);
      const kind = t.status;
      const reason = String(t.blockedReason || (t.review && t.review.note) || '').trim().slice(0, 160);
      events.push({
        kind,
        expression: expressionFor(kind),
        agentId: agent.id, agentName: agent.name, role: agent.role || '',
        roomId: roomOfAgent(agent),
        destRoomId: head ? roomOfAgent(head) : roomOfAgent(agent),
        destName: head ? head.name : '',
        taskId: t.id, title,
        text: kind === 'done'
          ? (head ? `Lapor, ${head.name}: "${title}" selesai. Hasilnya sudah siap diperiksa.`
            : `"${title}" selesai. Hasilnya sudah siap diperiksa.`)
          : kind === 'escalated'
            ? `Lapor${head ? `, ${head.name}` : ''}: "${title}" dieskalasi dan butuh keputusan.${reason ? ` ${reason}` : ''}`
            : `Lapor${head ? `, ${head.name}` : ''}: "${title}" gagal diselesaikan.${reason ? ` ${reason}` : ''}`,
      });
    }
    return events;
  }

  // Pop-up hanya tampil untuk ruangan pilihan pengguna (pelapor atau tujuan).
  function shouldShowReport(event, selection) {
    if (!event || !selection || selection === 'off') return false;
    if (selection === 'all') return true;
    return event.roomId === selection || event.destRoomId === selection;
  }

  // Antrean laporan: satu tampil, sisanya menunggu giliran (tidak menumpuk).
  function createReportQueue() {
    let current = null;
    const waiting = [];
    return {
      enqueue(events) {
        for (const ev of events || []) {
          if (current && current.taskId === ev.taskId && current.kind === ev.kind) continue;
          if (waiting.some((w) => w.taskId === ev.taskId && w.kind === ev.kind)) continue;
          waiting.push(ev);
        }
        if (!current && waiting.length) current = waiting.shift();
        return current;
      },
      current: () => current,
      waitingCount: () => waiting.length,
      next() { current = waiting.length ? waiting.shift() : null; return current; },
      clear() { current = null; waiting.length = 0; },
      // Buang yang tidak lagi cocok dengan pilihan ruangan pengguna.
      retain(selection) {
        for (let i = waiting.length - 1; i >= 0; i--) {
          if (!shouldShowReport(waiting[i], selection)) waiting.splice(i, 1);
        }
        if (current && !shouldShowReport(current, selection)) {
          current = waiting.length ? waiting.shift() : null;
        }
        return current;
      },
    };
  }

  function goalFor(agent) {
    const route = routes.get(agent.id);
    if (route && route.steps[route.idx]) return route.steps[route.idx];
    if (!agent.taskId && (agent.status === 'idle' || !agent.status)) return idleGoal(agent);
    return agent.target || agent.pos || idleGoal(agent);
  }

  /* ============================= Utilitas ============================= */

  function ensureParticles() {
    if (particles.length) return;
    const rnd = (a, b) => a + Math.random() * (b - a);
    for (let i = 0; i < 110; i++) {
      particles.push({ x: rnd(0, W), y: rnd(0, H), r: rnd(0.6, 2), a: rnd(0.04, 0.14), vx: rnd(-4, 4), vy: rnd(-3, 3), hue: Math.random() < 0.6 ? 42 : 205 });
    }
  }

  function skinOf(agent) { return (agent && agentSkins[agent.id]) || {}; }
  function skinNum(v, fb, min, max) { const n = Number(v); return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fb; }
  function skinColor(agent) { return skinOf(agent).color || (agent && agent.color) || '#94a3b8'; }
  function hashOf(str) { let h = 0; for (const ch of String(str || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; }

  function shade(hex, f) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return hex;
    const n = parseInt(m[1], 16);
    const c = (v) => Math.max(0, Math.min(255, Math.round(v * f)));
    return `rgb(${c((n >> 16) & 255)},${c((n >> 8) & 255)},${c(n & 255)})`;
  }

  function clampCam() {
    const viewW = canvas.width / renderScale;
    const viewH = canvas.height / renderScale;
    const worldW = W * cam.z; const worldH = H * cam.z;
    cam.x = worldW <= viewW ? -(viewW - worldW) / 2 : Math.max(0, Math.min(worldW - viewW, cam.x));
    cam.y = worldH <= viewH ? -(viewH - worldH) / 2 : Math.max(0, Math.min(worldH - viewH, cam.y));
  }

  function fitToView() {
    const viewW = canvas.width / renderScale;
    const viewH = canvas.height / renderScale;
    cam.z = Math.max(0.35, Math.min(2.5, Math.min(viewW / W, viewH / H, 1)));
    cam.x = 0; cam.y = 0;
    clampCam();
  }

  function applyCamera() {
    ctx.setTransform(renderScale * cam.z, 0, 0, renderScale * cam.z, -cam.x * renderScale, -cam.y * renderScale);
  }
  function screenToWorld(pt) { return { x: (pt.x + cam.x) / cam.z, y: (pt.y + cam.y) / cam.z }; }

  /* ============================ Primitif gambar =========================== */

  function r(x, y, w, h, color) { ctx.fillStyle = color; ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); }
  function rr(x, y, w, h, rad, fill, stroke) {
    const radius = Math.min(rad, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 2; ctx.stroke(); }
  }
  function ellipse(x, y, rx, ry, color) {
    ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    ctx.fillStyle = color; ctx.fill();
  }
  function text(str, x, y, color, size, align, bold) {
    const px = Math.round((size || 10) * (renderScale >= 2 ? 1.1 : 1));
    ctx.font = `${bold ? '700 ' : ''}${px}px "Segoe UI", Consolas, sans-serif`;
    ctx.fillStyle = color;
    ctx.textAlign = align || 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(String(str), Math.round(x), Math.round(y));
    ctx.textAlign = 'left';
  }

  /* ================================ Ruangan ================================ */

  function drawBackground(time) {
    // Langit siang: biru muda ke krem hangat, matahari + awan lembut.
    r(0, 0, W, H, '#dceef8');
    const warm = ctx.createRadialGradient(1420, 60, 40, 1420, 60, 760);
    warm.addColorStop(0, 'rgba(255,214,120,0.55)');
    warm.addColorStop(1, 'rgba(255,214,120,0)');
    ctx.fillStyle = warm; ctx.fillRect(0, 0, W, H);
    const cool = ctx.createRadialGradient(160, 860, 40, 160, 860, 720);
    cool.addColorStop(0, 'rgba(165,205,240,0.35)');
    cool.addColorStop(1, 'rgba(165,205,240,0)');
    ctx.fillStyle = cool; ctx.fillRect(0, 0, W, H);
    // Matahari di pojok kanan atas (di luar ruangan)
    const sunPulse = 0.5 + 0.5 * Math.sin((time || 0) / 1800);
    ctx.beginPath(); ctx.arc(1532, 62, 34 + sunPulse * 3, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,205,84,0.35)'; ctx.fill();
    ctx.beginPath(); ctx.arc(1532, 62, 24, 0, Math.PI * 2);
    ctx.fillStyle = '#ffd54f'; ctx.fill();
    ctx.beginPath(); ctx.arc(1524, 54, 8, 0, Math.PI * 2);
    ctx.fillStyle = '#ffe9a8'; ctx.fill();
    // Awan
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    [[140, 66, 46], [190, 56, 34], [96, 58, 30], [1360, 150, 40], [1408, 140, 30], [120, 852, 42], [170, 842, 30]].forEach(([cx, cy, rad]) => {
      ctx.beginPath(); ctx.ellipse(cx, cy, rad, rad * 0.42, 0, 0, Math.PI * 2); ctx.fill();
    });
    // Debu cahaya melayang
    ensureParticles();
    const t = (time || 0) / 1000;
    for (const p of particles) {
      const px = (p.x + Math.sin(t * 0.25 + p.y * 0.01) * 10 + W * 10) % W;
      const py = (p.y + Math.cos(t * 0.22 + p.x * 0.01) * 8 + H * 10) % H;
      ctx.beginPath(); ctx.arc(px, py, p.r, 0, Math.PI * 2);
      ctx.fillStyle = `hsla(${p.hue},95%,58%,${p.a + 0.05})`; ctx.fill();
    }
  }

  function drawPlant(x, y, time) {
    const sway = Math.sin((time || 0) / 900 + x * 0.05 + y * 0.03) * 1.6;
    ellipse(x, y + 10, 13, 4.5, 'rgba(70,90,120,0.30)');
    rr(x - 9, y - 1, 18, 14, 3, '#b85c38', '#8f4426');
    r(x - 9, y - 1, 18, 4, '#d98a5f');
    r(x - 6, y + 6, 12, 2, 'rgba(120,60,35,0.45)');
    const greens = ['#1e6b2e', '#2e7d32', '#388e3c', '#43a047', '#66bb6a'];
    [[0, -17, 13], [-9, -11, 8], [9, -12, 9], [-3, -25, 8], [6, -23, 7]].forEach(([dx, dy, rad], i) => {
      ctx.beginPath(); ctx.arc(x + dx + sway * (i % 2 ? 1 : 0.5), y + dy, rad, 0, Math.PI * 2);
      ctx.fillStyle = greens[i % greens.length]; ctx.fill();
    });
    r(x - 3 + sway, y - 22, 3, 3, '#a5d6a7'); r(x + 5 + sway, y - 15, 3, 3, '#c8e6c9');
    r(x - 8 + sway * 0.5, y - 14, 2, 2, '#81c784');
  }

  // Lampu dinding menyala lembut (kedip halus, halo hangat).
  function drawWallLamp(x, y, time, seed) {
    const flick = 0.78 + 0.22 * Math.sin((time || 0) / 340 + seed * 1.7) * Math.sin((time || 0) / 127 + seed);
    const halo = ctx.createRadialGradient(x, y, 2, x, y, 34);
    halo.addColorStop(0, `rgba(255,196,86,${0.42 * flick})`);
    halo.addColorStop(1, 'rgba(255,196,86,0)');
    ctx.fillStyle = halo; ctx.beginPath(); ctx.arc(x, y, 34, 0, Math.PI * 2); ctx.fill();
    r(x - 1.5, y - 2, 3, 9, '#8a6a3b');
    ctx.beginPath(); ctx.arc(x, y - 5, 5.2, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255,${Math.round(205 + 30 * flick)},110,0.98)`; ctx.fill();
    ctx.beginPath(); ctx.arc(x - 1.6, y - 7, 1.8, 0, Math.PI * 2);
    ctx.fillStyle = '#fff7d6'; ctx.fill();
    ctx.beginPath(); ctx.moveTo(x - 6, y - 10); ctx.lineTo(x + 6, y - 10); ctx.lineTo(x + 3, y - 14); ctx.lineTo(x - 3, y - 14);
    ctx.closePath(); ctx.fillStyle = '#a97c4c'; ctx.fill();
  }

  function drawRoom(room, time) {
    const { x, y, w, h } = room;
    const pulse = 0.5 + 0.5 * Math.sin((time || 0) / 1600 + x * 0.01);
    const wallH = 62;
    // Bayangan jatuh ruangan + cahaya matahari hangat dari kanan atas
    rr(x + 7, y + 11, w, h, 14, 'rgba(70,90,125,0.28)', null);
    const lg = ctx.createRadialGradient(x + w * 0.76, y + 24, 30, x + w / 2, y + h / 2, w * 0.78);
    lg.addColorStop(0, 'rgba(255,222,145,0.34)');
    lg.addColorStop(1, 'rgba(255,222,145,0)');
    ctx.fillStyle = lg; ctx.fillRect(x - 8, y - 8, w + 16, h + 16);

    // Lantai bertekstur: ubin/kayu pastel, variasi deterministik, kilau refleksi
    rr(x, y, w, h, 14, room.floor, room.color + '66');
    ctx.save();
    ctx.beginPath(); ctx.rect(x + 2, y + 2, w - 4, h - 4); ctx.clip();
    const tile = 40;
    for (let ty = y; ty < y + h; ty += tile) {
      for (let tx = x; tx < x + w; tx += tile) {
        const checker = ((tx - x) / tile + (ty - y) / tile) % 2 === 0;
        if (checker) r(tx, ty, tile, tile, room.floorAlt);
        // Serat/bintik lantai deterministik per ubin (tekstur, bukan acak tiap frame)
        const seed = hashOf(`${room.id}:${tx}:${ty}`);
        ctx.fillStyle = 'rgba(120,90,55,0.10)';
        ctx.fillRect(tx + 4 + (seed % 26), ty + 6 + ((seed >> 4) % 24), 7, 1.6);
        ctx.fillRect(tx + 6 + ((seed >> 7) % 22), ty + 10 + ((seed >> 11) % 22), 5, 1.4);
        ctx.fillStyle = 'rgba(255,255,255,0.16)';
        ctx.fillRect(tx + 3, ty + 3, tile - 6, 2);
      }
    }
    ctx.strokeStyle = 'rgba(130,95,55,0.16)'; ctx.lineWidth = 1;
    for (let tx = x; tx <= x + w; tx += tile) { ctx.beginPath(); ctx.moveTo(tx, y); ctx.lineTo(tx, y + h); ctx.stroke(); }
    for (let ty = y; ty <= y + h; ty += tile) { ctx.beginPath(); ctx.moveTo(x, ty); ctx.lineTo(x + w, ty); ctx.stroke(); }
    // Refleksi cahaya memanjang di lantai (kilau siang)
    const sheen = ctx.createLinearGradient(x, y + wallH, x + w, y + h);
    sheen.addColorStop(0, 'rgba(255,255,255,0)');
    sheen.addColorStop(0.45, 'rgba(255,246,210,0.16)');
    sheen.addColorStop(0.62, 'rgba(255,255,255,0.05)');
    sheen.addColorStop(1, 'rgba(90,110,150,0.10)');
    ctx.fillStyle = sheen; ctx.fillRect(x, y + wallH, w, h - wallH);
    // Karpet berbingkai pola tengah ruangan
    rr(x + w * 0.20, y + h * 0.54, w * 0.60, h * 0.34, 16, room.color + '16', room.color + '3d');
    rr(x + w * 0.20 + 8, y + h * 0.54 + 8, w * 0.60 - 16, h * 0.34 - 16, 12, null, room.color + '30');
    ctx.fillStyle = room.color + '2e';
    for (let i = 0; i < 7; i++) {
      const cx = x + w * 0.27 + i * w * 0.077; const cy = y + h * 0.71;
      ctx.beginPath();
      ctx.moveTo(cx, cy - 6); ctx.lineTo(cx + 6, cy); ctx.lineTo(cx, cy + 6); ctx.lineTo(cx - 6, cy);
      ctx.closePath(); ctx.fill();
    }
    ctx.restore();

    // Dinding belakang tinggi berdimensi: bidang, panel, lis, baseboard + bayangan lantai
    rr(x + 3, y + 3, w - 6, wallH, 10, room.wall, null);
    const wallGrad = ctx.createLinearGradient(x, y, x, y + wallH);
    wallGrad.addColorStop(0, 'rgba(255,255,255,0.55)');
    wallGrad.addColorStop(0.75, 'rgba(255,244,214,0.10)');
    wallGrad.addColorStop(1, 'rgba(150,115,75,0.20)');
    ctx.fillStyle = wallGrad; ctx.fillRect(x + 3, y + 3, w - 6, wallH);
    // Panel dinding vertikal halus
    ctx.strokeStyle = 'rgba(150,120,80,0.13)'; ctx.lineWidth = 1;
    for (let px = x + 44; px < x + w - 20; px += 62) {
      ctx.beginPath(); ctx.moveTo(px, y + 8); ctx.lineTo(px, y + wallH - 4); ctx.stroke();
    }
    r(x + 3, y + 3, w - 6, 6, room.color + '99');
    r(x + 3, y + 9, w - 6, 2, 'rgba(255,255,255,0.75)');
    r(x + 3, y + wallH - 6, w - 6, 6, 'rgba(125,95,60,0.28)');
    r(x + 3, y + wallH, w - 6, 3, room.color + '66');
    const floorShadow = ctx.createLinearGradient(x, y + wallH, x, y + wallH + 26);
    floorShadow.addColorStop(0, 'rgba(90,75,55,0.20)');
    floorShadow.addColorStop(1, 'rgba(90,75,55,0)');
    ctx.fillStyle = floorShadow; ctx.fillRect(x + 3, y + wallH + 3, w - 6, 26);

    // Pilar di kedua sisi ruangan (kedalaman HD-2D)
    [x + 8, x + w - 26].forEach((px) => {
      rr(px, y + 6, 18, wallH + 34, 4, '#f3e7d3', 'rgba(150,115,75,0.35)');
      r(px, y + 6, 18, 7, room.color + 'aa');
      r(px + 3, y + 16, 3, wallH + 16, 'rgba(255,255,255,0.65)');
      r(px + 12, y + 16, 3, wallH + 16, 'rgba(150,115,75,0.22)');
      rr(px - 2, y + wallH + 34, 22, 8, 3, '#e5d3b5', 'rgba(150,115,75,0.35)');
      ellipse(px + 9, y + wallH + 46, 15, 4, 'rgba(70,90,120,0.25)');
    });

    // Jendela besar + god rays miring masuk ke lantai
    const winCount = w > 700 ? 4 : 2;
    const winW = 58; const winGap = 18;
    const winTotal = winCount * winW + (winCount - 1) * winGap;
    let winX = x + w / 2 - winTotal / 2 + (w > 700 ? 66 : 52);
    const rayAlpha = 0.13 + pulse * 0.05;
    for (let i = 0; i < winCount; i++) {
      // Sinar matahari dari jendela jatuh miring ke kiri bawah
      ctx.beginPath();
      ctx.moveTo(winX + 4, y + 14); ctx.lineTo(winX + winW - 2, y + 14);
      ctx.lineTo(winX + winW - 58, y + h * 0.72); ctx.lineTo(winX - 66, y + h * 0.72);
      ctx.closePath();
      const ray = ctx.createLinearGradient(winX, y, winX - 50, y + h * 0.72);
      ray.addColorStop(0, `rgba(255,232,160,${rayAlpha + 0.08})`);
      ray.addColorStop(1, 'rgba(255,232,160,0)');
      ctx.fillStyle = ray; ctx.fill();
      // Bercak terang tempat sinar mendarat
      ellipse(winX + winW / 2 - 58, y + h * 0.72, 52, 11, `rgba(255,236,175,${rayAlpha})`);

      rr(winX - 3, y + 11, winW + 6, 42, 6, '#ffffff', 'rgba(150,115,75,0.35)');
      rr(winX, y + 14, winW, 36, 4, '#a9dcf7', null);
      const sky = ctx.createLinearGradient(winX, y + 14, winX, y + 50);
      sky.addColorStop(0, '#8fd0f5'); sky.addColorStop(0.6, '#c9ecfd'); sky.addColorStop(1, '#eaf9ff');
      ctx.fillStyle = sky; ctx.fillRect(winX, y + 14, winW, 36);
      ctx.beginPath(); ctx.arc(winX + winW - 14, y + 24, 7, 0, Math.PI * 2);
      ctx.fillStyle = '#ffd54f'; ctx.fill();
      ctx.beginPath(); ctx.arc(winX + winW - 14, y + 24, 11 + pulse * 2, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,213,79,0.30)'; ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.95)';
      const cloudDrift = ((time || 0) / 90 + i * 23) % (winW + 30) - 15;
      ctx.beginPath(); ctx.ellipse(winX + cloudDrift, y + 38, 14, 5, 0, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(winX + 18, y + 44, 11, 4, 0, 0, Math.PI * 2); ctx.fill();
      // Bukit hijau jauh di luar jendela
      ctx.beginPath(); ctx.ellipse(winX + 8, y + 54, 26, 9, 0, Math.PI, Math.PI * 2);
      ctx.fillStyle = 'rgba(120,195,130,0.75)'; ctx.fill();
      ctx.beginPath(); ctx.ellipse(winX + winW - 4, y + 55, 24, 8, 0, Math.PI, Math.PI * 2);
      ctx.fillStyle = 'rgba(90,175,110,0.70)'; ctx.fill();
      r(winX + winW / 2 - 1, y + 14, 2, 36, '#ffffff');
      r(winX, y + 31, winW, 2, '#ffffff');
      r(winX - 3, y + 53, winW + 6, 4, '#e8dcc4');
      winX += winW + winGap;
    }

    // Lampu dinding di antara pilar dan jendela
    drawWallLamp(x + 42, y + 34, time, x * 0.01);
    drawWallLamp(x + w - 42, y + 34, time, x * 0.01 + 3);

    // Poster divisi + papan nama ruangan
    rr(x + w - 132, y + 14, 38, 30, 3, 'rgba(255,255,255,0.92)', room.color + '99');
    r(x + w - 126, y + 20, 26, 4, room.color + 'cc');
    r(x + w - 126, y + 27, 19, 3, room.color + '88');
    r(x + w - 126, y + 33, 23, 3, room.color + '55');
    rr(x + 34, y + 13, Math.min(230, 34 + room.name.length * 9.4), 27, 7, 'rgba(255,255,255,0.88)', room.color + '66');
    text(room.name, x + 46, y + 32, room.color, 13, 'left', true);
    text(room.id === 'leadership' ? 'PIMPINAN' : 'DIVISI', x + w - 40, y + 57, room.color + 'dd', 9, 'right', true);
    r(x + 46, y + 36, 54 + pulse * 30, 2, room.color + 'aa');

    // Tepi depan lantai (bibir berdimensi) + garis aksen divisi
    r(x + 8, y + h - 7, w - 16, 4, 'rgba(120,90,55,0.20)');
    r(x + 8, y + h - 3, w - 16, 2, room.color + '77');
  }

  function drawRooms(time) {
    for (const room of ROOMS) drawRoom(room, time);

    // Meja rapat pimpinan (kayu terang)
    const mx = 800; const my = 176;
    ellipse(mx, my + 40, 104, 18, 'rgba(90,110,140,0.25)');
    rr(mx - 94, my - 36, 188, 72, 20, '#c99a63', '#a97c4c');
    rr(mx - 94, my - 36, 188, 16, 8, '#dcb47e', null);
    rr(mx - 80, my - 18, 160, 44, 14, '#b98a56', null);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const cx = mx + Math.cos(a) * 116; const cy = my + Math.sin(a) * 54;
      ellipse(cx, cy + 8, 13, 4, 'rgba(90,110,140,0.22)');
      rr(cx - 11, cy - 8, 22, 16, 6, '#a8c6e8', '#7fa8d0');
      rr(cx - 11, cy - 8, 22, 6, 3, '#c3d9f2', null);
    }
    ['#f5c451', '#4ade80', '#60a5fa', '#f472b6', '#fb923c', '#a78bfa'].forEach((mat, i) => {
      rr(mx - 78 + i * 27, my + 12, 22, 12, 3, mat + '55', mat + '99');
    });
    text('MEJA RAPAT', mx, my - 2, '#5b4326', 10, 'center', true);
    drawPlant(372, 196, time); drawPlant(1228, 196, time);

    // Lounge & server
    const lx = 1070; const ly = 580;
    // Lingkaran cahaya lantai (titik lapor/teleport gaya HD-2D, berdenyut)
    const ringPulse = 0.5 + 0.5 * Math.sin((time || 0) / 700);
    ellipse(lx + 180, ly + 132, 58 + ringPulse * 5, 16 + ringPulse * 2, 'rgba(56,189,248,0.13)');
    ctx.beginPath(); ctx.ellipse(lx + 180, ly + 132, 50 + ringPulse * 4, 13 + ringPulse * 1.6, 0, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(14,165,233,${0.45 + ringPulse * 0.35})`; ctx.lineWidth = 2.4; ctx.stroke();
    ctx.beginPath(); ctx.ellipse(lx + 180, ly + 132, 34, 8.5, 0, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(125,211,252,0.55)'; ctx.lineWidth = 1.6; ctx.stroke();
    for (let i = 0; i < 6; i++) {
      const a = (time || 0) / 900 + (i / 6) * Math.PI * 2;
      const sx = lx + 180 + Math.cos(a) * 50; const sy = ly + 132 + Math.sin(a) * 13 - 4 - ringPulse * 5;
      r(sx - 1.4, sy - 1.4, 2.8, 2.8, 'rgba(125,211,252,0.9)');
    }
    ellipse(lx + 395, ly + 266, 44, 8, 'rgba(90,110,140,0.25)');
    rr(lx + 360, ly + 168, 72, 94, 8, '#d7dee8', '#aebdd0');
    rr(lx + 368, ly + 176, 56, 78, 4, '#eef3f8', null);
    for (let i = 0; i < 7; i++) {
      const on = (Math.floor((time || 0) / 260) + i) % 3 !== 0;
      r(lx + 374, ly + 182 + i * 10, 6, 4, on ? '#22c55e' : '#bbf7d0');
      r(lx + 384, ly + 182 + i * 10, 26, 4, (i + Math.floor((time || 0) / 420)) % 4 === 0 ? '#60a5fa' : '#cbd5e1');
    }
    text('SERVER', lx + 396, ly + 278, '#5b6b7f', 9, 'center', true);
    // Sofa lounge pastel
    ellipse(lx + 180, ly + 246, 96, 14, 'rgba(90,110,140,0.22)');
    rr(lx + 92, ly + 196, 176, 44, 14, '#8fb8dd', '#6f9cc4');
    rr(lx + 92, ly + 184, 176, 26, 12, '#a9cbe9', null);
    r(lx + 176, ly + 188, 4, 48, 'rgba(70,100,140,0.25)');
    rr(lx + 104, ly + 202, 30, 20, 6, '#f5c451', null);
    rr(lx + 226, ly + 202, 30, 20, 6, '#f9a8d4', null);
    text('LOUNGE', lx + 180, ly + 268, '#5b6b7f', 9, 'center', true);
    // Coffee corner
    rr(lx + 56, ly + 198, 30, 50, 6, '#f1f5f9', '#aebdd0');
    rr(lx + 54, ly + 190, 34, 11, 4, '#7dd3fc', null);
    for (let i = 0; i < 3; i++) {
      const yy = ly + 184 - (((time || 0) / 130 + i * 16) % 36);
      r(lx + 69 + Math.sin((time || 0) / 450 + i) * 4, yy, 3, 5, 'rgba(125,170,210,0.65)');
    }
    text('COFFEE', lx + 71, ly + 264, '#5b6b7f', 9, 'center', true);
    drawPlant(lx + 42, ly + 92, time); drawPlant(lx + 458, ly + 92, time);
    drawPlant(lx + 42, ly + 262, time);
  }

  function desk(dx, dy, color, time, isHead) {
    const flick = 0.6 + 0.4 * Math.sin((time || 0) / 520 + dx * 0.07);
    ellipse(dx, dy + 13, 50, 10, 'rgba(70,90,120,0.30)');
    ellipse(dx, dy + 12, 36, 7, 'rgba(70,90,120,0.22)');
    // Kursi pastel (belakang meja)
    rr(dx - 14, dy - 2, 28, 20, 7, '#b9cfe6', '#8fb0d4');
    rr(dx - 14, dy - 2, 28, 7, 3, '#d3e3f4', null);
    // Kaki + permukaan meja kayu terang berdimensi
    r(dx - 38, dy - 12, 6, 22, '#a97c4c'); r(dx + 32, dy - 12, 6, 22, '#a97c4c');
    rr(dx - 44, dy - 26, 88, 15, 4, '#e0b57f', '#c79a5f');
    rr(dx - 44, dy - 26, 88, 6, 3, '#efc892', null);
    r(dx - 44, dy - 13, 88, 2, 'rgba(140,100,55,0.35)');
    rr(dx - 40, dy - 25, 80, 11, 3, color + '2e', color + '55'); // alas meja aksen divisi
    // Keyboard putih, mug warna divisi, kertas
    rr(dx - 15, dy - 20, 30, 7, 2, '#f8fafc', '#cbd5e1');
    for (let i = 0; i < 6; i++) r(dx - 12 + i * 5, dy - 18, 3, 3, '#cbd5e1');
    rr(dx - 34, dy - 32, 8, 9, 2, color, null); r(dx - 26, dy - 29, 3, 4, color);
    r(dx - 36, dy - 21, 12, 8, '#ffffff'); r(dx - 34, dy - 19, 8, 1, '#94a3b8'); r(dx - 34, dy - 16, 6, 1, '#94a3b8');
    // Monitor terang dengan cahaya layar lembut
    const mg = ctx.createRadialGradient(dx + 25, dy - 44, 2, dx + 25, dy - 44, 34);
    mg.addColorStop(0, color + '2e'); mg.addColorStop(1, color + '00');
    ctx.fillStyle = mg; ctx.beginPath(); ctx.arc(dx + 25, dy - 44, 34, 0, Math.PI * 2); ctx.fill();
    rr(dx + 6, dy - 58, 38, 26, 3, '#475569', '#334155');
    rr(dx + 9, dy - 55, 32, 20, 2, '#eaf6ff', null);
    r(dx + 9, dy - 55, 32, 4, color + 'cc');
    const blink = (Math.floor((time || 0) / 700) + dx) % 5 === 0;
    const scroll = Math.floor((time || 0) / 480 + dx) % 3;
    r(dx + 12, dy - 48 + scroll, 7, 2, blink ? '#334155' : color);
    r(dx + 14, dy - 45 + ((scroll + 1) % 3), 10 + Math.round(flick * 9), 2, color + 'dd');
    r(dx + 14, dy - 41 + ((scroll + 2) % 3), 8 + Math.round((1 - flick) * 9), 2, color + '99');
    // Lampu meja kecil menyala di kiri monitor
    const lampGlow = ctx.createRadialGradient(dx - 40, dy - 44, 2, dx - 40, dy - 44, 26);
    lampGlow.addColorStop(0, `rgba(255,205,100,${0.30 + flick * 0.14})`);
    lampGlow.addColorStop(1, 'rgba(255,205,100,0)');
    ctx.fillStyle = lampGlow; ctx.beginPath(); ctx.arc(dx - 40, dy - 44, 26, 0, Math.PI * 2); ctx.fill();
    r(dx - 41, dy - 42, 2.4, 16, '#8a6a3b');
    ctx.beginPath(); ctx.moveTo(dx - 46, dy - 42); ctx.lineTo(dx - 34, dy - 42); ctx.lineTo(dx - 37, dy - 50); ctx.lineTo(dx - 43, dy - 50);
    ctx.closePath(); ctx.fillStyle = color; ctx.fill();
    ctx.beginPath(); ctx.arc(dx - 40, dy - 41, 2.6, 0, Math.PI * 2); ctx.fillStyle = '#ffe9a8'; ctx.fill();
    r(dx + 22, dy - 32, 6, 6, '#94a3b8'); r(dx + 16, dy - 27, 18, 3, '#cbd5e1');
    if (isHead) {
      ctx.beginPath();
      ctx.moveTo(dx - 11, dy - 62); ctx.lineTo(dx - 7, dy - 70); ctx.lineTo(dx - 2, dy - 63);
      ctx.lineTo(dx + 2, dy - 71); ctx.lineTo(dx + 7, dy - 63); ctx.lineTo(dx + 11, dy - 70);
      ctx.lineTo(dx + 11, dy - 60); ctx.lineTo(dx - 11, dy - 60); ctx.closePath();
      ctx.fillStyle = '#f5c451'; ctx.fill();
      ctx.strokeStyle = '#b45309'; ctx.lineWidth = 1; ctx.stroke();
      r(dx - 2, dy - 64, 4, 3, '#ec4899');
    }
  }

  /* ================================ Sprite ================================ */

  const SKIN_TONES = ['#f3c9a4', '#e8b48c', '#c98d64', '#a9714b', '#f7d7b8'];
  const HAIR_COLORS = ['#20263f', '#3b2a20', '#5b3a24', '#141414', '#6d4c2f', '#334155', '#7c2d12'];

  function bubble(msg, px, py) {
    const textMsg = String(msg || '').slice(0, 46);
    if (!textMsg) return;
    ctx.font = '11px "Segoe UI", Consolas, sans-serif';
    const w = Math.min(300, ctx.measureText(textMsg).width + 20);
    const bx = Math.max(4, Math.min(W - w - 4, px - w / 2));
    const by = Math.max(6, py - 86);
    rr(bx + 2, by + 3, w, 24, 8, 'rgba(90,110,140,0.25)', null);
    rr(bx, by, w, 24, 8, '#ffffff', '#c3d3e6');
    ctx.beginPath();
    ctx.moveTo(px - 6, by + 24); ctx.lineTo(px + 6, by + 24); ctx.lineTo(px, by + 31);
    ctx.closePath(); ctx.fillStyle = '#ffffff'; ctx.fill();
    ctx.fillStyle = '#243447'; ctx.textAlign = 'left';
    ctx.fillText(textMsg, bx + 10, by + 16);
  }


  // Rambut khas per gaya (koordinat lokal sprite, kepala di sekitar y -38..-24)
  function drawHair(style, hair) {
    if (style === 'shaved') {
      ctx.beginPath(); ctx.arc(0, -32, 7, Math.PI * 1.05, Math.PI * 1.95);
      ctx.strokeStyle = hair; ctx.lineWidth = 2.5; ctx.stroke();
      return;
    }
    if (style === 'curly') {
      [[-6, -37, 4.5], [-2, -40, 5], [3, -40, 5], [7, -36, 4], [-8, -32, 3.5], [8, -31, 3.5]].forEach(([cx, cy, rad]) => {
        ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.fillStyle = hair; ctx.fill();
      });
      r(-4, -41, 4, 2, 'rgba(255,255,255,0.30)');
      return;
    }
    rr(-8, -40, 16, 7, 4, hair, null);
    if (style === 'long') { r(-9, -36, 4, 16, hair); r(5, -36, 4, 16, hair); r(-8, -35, 16, 3, hair); }
    if (style === 'bob') { r(-9, -36, 4, 11, hair); r(5, -36, 4, 11, hair); }
    if (style === 'fringe') { r(-8, -35, 16, 4, hair); r(-8, -32, 3, 3, hair); r(5, -32, 3, 3, hair); }
    if (style === 'mohawk') { r(-2, -46, 5, 8, hair); r(-3, -43, 7, 3, hair); }
    if (style === 'spiky') {
      ctx.beginPath();
      ctx.moveTo(-8, -36); ctx.lineTo(-6, -44); ctx.lineTo(-3, -38); ctx.lineTo(0, -46);
      ctx.lineTo(3, -38); ctx.lineTo(6, -44); ctx.lineTo(8, -36); ctx.closePath();
      ctx.fillStyle = hair; ctx.fill();
    }
    if (style === 'bun') {
      ctx.beginPath(); ctx.arc(0, -43, 4.5, 0, Math.PI * 2); ctx.fillStyle = hair; ctx.fill();
      r(-2, -45, 3, 2, 'rgba(255,255,255,0.30)');
    }
    if (style === 'ponytail') {
      r(6, -39, 4, 15, hair); r(6, -39, 4, 3, shade(hair.startsWith('#') ? hair : '#333333', 1.4));
      ctx.beginPath(); ctx.arc(7, -40, 3, 0, Math.PI * 2); ctx.fillStyle = hair; ctx.fill();
    }
    r(-6, -39, 5, 2, 'rgba(255,255,255,0.34)');
    r(1, -38.4, 4, 1.5, 'rgba(255,255,255,0.22)');
    r(-7, -36.4, 3, 1.4, 'rgba(0,0,0,0.20)');
  }

  // Pakaian khas per gaya (badan y -25..-9)
  function drawOutfit(kind, c, inner, accColor) {
    rr(-9, -25, 18, 16, 4, c, 'rgba(58,47,42,0.55)');
    rr(-9, -25, 18, 5, 2, shade(c.startsWith('#') ? c : '#888888', 1.22), null);
    if (kind === 'suit') {
      r(-3, -24, 6, 11, inner);
      ctx.beginPath(); ctx.moveTo(-9, -25); ctx.lineTo(-3, -24); ctx.lineTo(-5, -14); ctx.lineTo(-9, -16); ctx.closePath();
      ctx.fillStyle = shade(c, 0.72); ctx.fill();
      ctx.beginPath(); ctx.moveTo(9, -25); ctx.lineTo(3, -24); ctx.lineTo(5, -14); ctx.lineTo(9, -16); ctx.closePath();
      ctx.fillStyle = shade(c, 0.72); ctx.fill();
      r(-7, -18, 3, 2, '#ffffff'); // sapu tangan saku
    } else if (kind === 'hoodie') {
      r(-3, -24, 6, 8, inner);
      rr(-6, -15, 12, 5, 2, shade(c, 0.82), null); // kantong kanguru
      r(-2, -23, 1.6, 5, '#ffffff'); r(1, -23, 1.6, 5, '#ffffff'); // tali hoodie
      ctx.beginPath(); ctx.arc(0, -26, 7, Math.PI * 0.95, Math.PI * 2.05);
      ctx.strokeStyle = shade(c, 0.75); ctx.lineWidth = 3; ctx.stroke(); // tudung di leher
    } else if (kind === 'vest') {
      r(-3, -24, 6, 12, inner);
      r(-9, -19, 5, 2.4, '#e2e8f0'); r(4, -19, 5, 2.4, '#e2e8f0'); // strip reflektif
      r(-9, -14, 5, 2.4, '#e2e8f0'); r(4, -14, 5, 2.4, '#e2e8f0');
      r(-1, -24, 2, 12, shade(c, 0.6));
    } else if (kind === 'labcoat') {
      r(-3, -24, 6, 12, inner);
      r(-9, -25, 5, 16, '#ffffff'); r(4, -25, 5, 16, '#ffffff');
      r(-1, -24, 2, 13, '#cbd5e1');
      r(5, -19, 3, 3, accColor); // badge lab
      r(-8, -14, 4, 3, '#e2e8f0');
    } else if (kind === 'sweater') {
      r(-9, -20, 18, 2.4, inner); r(-9, -15, 18, 2.4, shade(c, 0.78));
      r(-3, -25, 6, 3, inner);
    } else if (kind === 'shirt') {
      r(-3, -24, 6, 11, inner);
      r(-1, -23, 2, 10, shade(c, 0.7));
      r(-8, -19, 4, 4, shade(c, 0.85)); // saku dada
    } else { // jacket
      r(-3, -24, 6, 11, inner);
      r(-1, -24, 2, 11, shade(c, 0.62)); // ritsleting
      r(-8, -13, 4, 2, shade(c, 0.75)); r(4, -13, 4, 2, shade(c, 0.75));
    }
    r(-9, -12, 18, 3, shade(c.startsWith('#') ? c : '#888888', 0.55));
    r(-2, -12, 4, 3, '#f5c451');
  }

  // Aksesori khas peran
  function drawAcc(acc, accColor, c, skin, facing) {
    if (!acc || acc === 'none') return;
    if (acc === 'tie') {
      r(-1.6, -24, 3.2, 3, accColor);
      ctx.beginPath(); ctx.moveTo(-1.8, -21); ctx.lineTo(1.8, -21); ctx.lineTo(1, -13); ctx.lineTo(-1, -13); ctx.closePath();
      ctx.fillStyle = accColor; ctx.fill();
    } else if (acc === 'headset' || acc === 'headphones') {
      const big = acc === 'headphones';
      ctx.beginPath(); ctx.arc(0, -33, 8.5, Math.PI * 1.02, Math.PI * 1.98);
      ctx.strokeStyle = accColor; ctx.lineWidth = big ? 3.4 : 2.4; ctx.stroke();
      rr(-11, -35, big ? 5 : 4, big ? 8 : 6, 2, accColor, null);
      rr(6, -35, big ? 5 : 4, big ? 8 : 6, 2, accColor, null);
      r(-10, -33, 2, 3, c); r(8, -33, 2, 3, c);
      if (!big) { // mic boom sekretaris
        ctx.beginPath(); ctx.moveTo(9, -29); ctx.lineTo(4, -25);
        ctx.strokeStyle = accColor; ctx.lineWidth = 1.8; ctx.stroke();
        ctx.beginPath(); ctx.arc(3.4, -25, 1.8, 0, Math.PI * 2); ctx.fillStyle = accColor; ctx.fill();
      }
    } else if (acc === 'neckphones') {
      ctx.beginPath(); ctx.arc(0, -24, 7, Math.PI * 0.15, Math.PI * 0.85);
      ctx.strokeStyle = accColor; ctx.lineWidth = 3; ctx.stroke();
      rr(-9, -25, 4, 6, 2, accColor, null); rr(5, -25, 4, 6, 2, accColor, null);
    } else if (acc === 'glasses') {
      rr(-8, -33, 7, 5, 2, 'rgba(186,230,253,0.35)', accColor);
      rr(1, -33, 7, 5, 2, 'rgba(186,230,253,0.35)', accColor);
      r(-1, -31, 2, 1.4, accColor);
    } else if (acc === 'beret') {
      ctx.beginPath(); ctx.ellipse(-1, -39, 10, 4.4, -0.14, 0, Math.PI * 2);
      ctx.fillStyle = accColor; ctx.fill();
      r(-1, -44, 2, 3, accColor);
    } else if (acc === 'cap') {
      ctx.beginPath(); ctx.arc(0, -36, 8.5, Math.PI, Math.PI * 2); ctx.fillStyle = accColor; ctx.fill();
      rr(facing >= 0 ? 2 : -13, -37, 11, 3, 1.5, shade(accColor, 0.8), null);
      r(-1, -44, 3, 2, shade(accColor, 1.25));
    } else if (acc === 'badge') {
      ctx.beginPath();
      ctx.moveTo(4, -21); ctx.lineTo(9, -21); ctx.lineTo(9, -16); ctx.lineTo(6.5, -13.4); ctx.lineTo(4, -16);
      ctx.closePath(); ctx.fillStyle = accColor; ctx.fill();
      ctx.strokeStyle = '#92400e'; ctx.lineWidth = 1; ctx.stroke();
      r(5.4, -19.6, 2.2, 2.6, '#fff7ed');
    } else if (acc === 'scarf') {
      rr(-7, -26, 14, 4.4, 2, accColor, null);
      r(3, -22, 4.4, 8, accColor); r(3, -15, 4.4, 1.6, shade(accColor, 0.75));
    } else if (acc === 'flower') {
      [[-8, -38], [-5.4, -40], [-8, -35.4], [-5.4, -35.8]].forEach(([fx, fy]) => {
        ctx.beginPath(); ctx.arc(fx, fy, 2.1, 0, Math.PI * 2); ctx.fillStyle = accColor; ctx.fill();
      });
      ctx.beginPath(); ctx.arc(-6.7, -37.8, 1.5, 0, Math.PI * 2); ctx.fillStyle = '#facc15'; ctx.fill();
    } else if (acc === 'earring') {
      ctx.beginPath(); ctx.arc(-7.6, -26.4, 1.7, 0, Math.PI * 2); ctx.fillStyle = accColor; ctx.fill();
      ctx.beginPath(); ctx.arc(7.6, -26.4, 1.7, 0, Math.PI * 2); ctx.fillStyle = accColor; ctx.fill();
    } else if (acc === 'goggles') {
      r(-8, -39, 16, 2.4, '#334155');
      rr(-8, -40, 7, 5, 2, accColor, '#334155');
      rr(1, -40, 7, 5, 2, accColor, '#334155');
      r(-6, -39, 3, 1.6, 'rgba(255,255,255,0.75)'); r(3, -39, 3, 1.6, 'rgba(255,255,255,0.75)');
    } else if (acc === 'palette') {
      ctx.beginPath(); ctx.ellipse(-13, -13, 6.4, 5, 0.5, 0, Math.PI * 2);
      ctx.fillStyle = '#d9a05b'; ctx.fill(); ctx.strokeStyle = accColor; ctx.lineWidth = 1; ctx.stroke();
      [['#ef4444', -16, -15], ['#facc15', -12.6, -16.6], ['#22c55e', -10, -13.6], ['#3b82f6', -13.4, -11]].forEach(([col, dx, dy]) => {
        ctx.beginPath(); ctx.arc(dx, dy, 1.6, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
      });
      r(10, -20, 2, 9, '#92400e'); r(10, -22, 2.4, 3, '#db2777'); // kuas di tangan lain
    } else if (acc === 'controller') {
      rr(-8, -15, 16, 7, 3.4, accColor, '#0f172a');
      r(-5.6, -12.6, 3.4, 1.6, '#e2e8f0'); r(-4.7, -13.5, 1.6, 3.4, '#e2e8f0');
      [['#ef4444', 5.4, -13.4], ['#facc15', 3.6, -11.8], ['#22c55e', 5.4, -10.4], ['#3b82f6', 7, -11.8]].forEach(([col, dx, dy]) => {
        ctx.beginPath(); ctx.arc(dx, dy, 1.1, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
      });
    } else if (acc === 'book') {
      rr(8, -19, 8, 11, 1.4, accColor, shade(accColor, 0.65));
      r(9.4, -17.4, 5.4, 7.6, '#ffffff');
      r(10.2, -15.8, 4, 1, '#94a3b8'); r(10.2, -13.8, 4, 1, '#94a3b8');
    } else if (acc === 'wrench') {
      ctx.save(); ctx.translate(12, -14); ctx.rotate(0.7);
      r(-1.2, -2, 2.4, 9, accColor);
      ctx.beginPath(); ctx.arc(0, -3.4, 3, 0, Math.PI * 2); ctx.fillStyle = accColor; ctx.fill();
      ctx.beginPath(); ctx.arc(1.4, -4.6, 1.8, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,255,255,0.0)'; ctx.fill();
      ctx.restore();
    } else if (acc === 'magnifier') {
      ctx.beginPath(); ctx.arc(12, -19, 5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(186,230,253,0.45)'; ctx.fill();
      ctx.strokeStyle = '#475569'; ctx.lineWidth = 2; ctx.stroke();
      ctx.beginPath(); ctx.moveTo(15.4, -15.4); ctx.lineTo(19, -11);
      ctx.strokeStyle = '#92400e'; ctx.lineWidth = 2.6; ctx.stroke();
      r(9.4, -21.6, 3, 1.6, 'rgba(255,255,255,0.85)');
    }
  }

  function sprite(agent, p, time) {
    const px = p.x; const py = p.y;
    const sk = skinOf(agent);
    const look = lookOf(agent);
    const c = sk.color || (look && look.cloth) || agent.color || '#94a3b8';
    const shape = sk.shape || 'human';
    const acc = sk.accessory || 'none';
    const s = skinNum(sk.scale, 1, 0.6, 1.6) * 1.26;
    const moving = !!p.moving;
    const facing = p.facing || 1;
    const hsh = hashOf(agent.id);
    const frame = moving ? Math.floor((time || 0) / 140) % 4 : 0;
    const legSwing = [0, 3, 0, -3][frame];
    const armSwing = [0, -3, 0, 3][frame];
    const bob = moving ? [0, -1.5, 0, -1.5][frame] : Math.sin((time || 0) / 600 + hsh) * 0.7;
    const pulse = 0.55 + 0.45 * Math.sin((time || 0) / 420 + (px + py) * 0.02);

    ctx.save();
    ctx.translate(px, py);
    ctx.scale(s, s);

    if (agent.status === 'working' || agent.status === 'chatting' || routes.has(agent.id)) {
      const halo = routes.has(agent.id) ? '#38bdf8' : agent.status === 'working' ? '#f59e0b' : '#a78bfa';
      ctx.beginPath(); ctx.arc(0, -16, 21 + pulse * 4, 0, Math.PI * 2);
      ctx.fillStyle = halo + '30'; ctx.fill();
      ctx.beginPath(); ctx.arc(0, -16, 15 + pulse * 2, 0, Math.PI * 2);
      ctx.strokeStyle = halo + '88'; ctx.lineWidth = 1.5; ctx.stroke();
    }

    ellipse(0, 1.5, 13, 4, 'rgba(60,80,110,0.36)');
    ellipse(0, 1, 8, 2.6, 'rgba(60,80,110,0.30)');
    ctx.translate(0, bob);

    // Kaki + sepatu (animasi jalan 4 frame)
    const pants = shade(c, 0.45);
    r(-6 + legSwing * 0.6, -10, 5, 9, pants); r(1 - legSwing * 0.6, -10, 5, 9, shade(c, 0.38));
    r(-7 + legSwing * 0.6, -2, 7, 3, '#334155'); r(0 - legSwing * 0.6, -2, 7, 3, '#334155');

    if (shape === 'robot') {
      rr(-10, -26, 20, 17, 4, c, 'rgba(58,47,42,0.55)');
      rr(-10, -26, 20, 6, 3, shade(c, 1.25), null);
      rr(-7, -22, 14, 8, 2, '#dbeafe', null);
      r(-4 + facing, -19, 3, 3, '#1b2440'); r(2 + facing, -19, 3, 3, '#1b2440');
      r(-3, -13, 6, 2, 'rgba(58,47,42,0.55)');
      r(-14, -24 + armSwing, 4, 12, shade(c, 0.8)); r(10, -24 - armSwing, 4, 12, shade(c, 0.8));
    } else if (shape === 'blob') {
      ctx.beginPath(); ctx.ellipse(0, -17, 13, 12, 0, 0, Math.PI * 2); ctx.fillStyle = c; ctx.fill();
      ctx.beginPath(); ctx.ellipse(-4, -21, 5, 6, 0, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,255,255,0.35)'; ctx.fill();
      r(-5 + facing, -18, 3, 3, '#1b2440'); r(2 + facing, -18, 3, 3, '#1b2440');
      r(-2, -12, 5, 2, '#1b2440');
    } else if (shape === 'cat') {
      rr(-9, -24, 18, 15, 5, c, 'rgba(58,47,42,0.55)');
      rr(-9, -24, 18, 5, 2, shade(c, 1.25), null);
      ctx.beginPath(); ctx.moveTo(-9, -24); ctx.lineTo(-6, -33); ctx.lineTo(-2, -24); ctx.fillStyle = c; ctx.fill();
      ctx.beginPath(); ctx.moveTo(2, -24); ctx.lineTo(6, -33); ctx.lineTo(9, -24); ctx.fillStyle = c; ctx.fill();
      r(-7, -29, 2, 3, '#f9a8d4'); r(5, -29, 2, 3, '#f9a8d4');
      ctx.beginPath(); ctx.arc(0, -26, 7, 0, Math.PI * 2); ctx.fillStyle = '#f3c9a4'; ctx.fill();
      r(-4 + facing, -27, 2, 3, '#1b2440'); r(2 + facing, -27, 2, 3, '#1b2440');
      r(-1, -22, 3, 2, '#e11d63');
    } else if (shape === 'box') {
      rr(-11, -27, 22, 18, 3, c, 'rgba(58,47,42,0.55)');
      rr(-11, -27, 22, 6, 2, shade(c, 1.3), null);
      r(-8, -19, 16, 3, 'rgba(255,255,255,0.25)');
      r(-4 + facing, -15, 3, 3, 'rgba(58,47,42,0.55)'); r(2 + facing, -15, 3, 3, 'rgba(58,47,42,0.55)');
    } else {
      // Human pixel HD khas per agen: kulit, rambut, pakaian, aksesori peran
      const skin = (look && look.skin) || SKIN_TONES[hsh % SKIN_TONES.length];
      const hair = (look && look.hair) || HAIR_COLORS[hsh % HAIR_COLORS.length];
      const hairStyle = (look && look.hairStyle) || ['short', 'long', 'fringe', 'spiky'][hsh % 4];
      // Lengan
      r(-12, -23 + armSwing, 4, 12, shade(c, 0.82)); r(8, -23 - armSwing, 4, 12, shade(c, 0.82));
      r(-12, -12 + armSwing, 4, 4, skin); r(8, -12 - armSwing, 4, 4, skin);
      drawOutfit((look && look.outfit) || 'jacket', c, (look && look.inner) || '#eef2ff', (look && look.accColor) || c);
      if (agent.isHead) { r(-7, -22, 3, 3, '#f5c451'); }
      // Kepala anime: wajah ramping berdagu halus, mata besar beriris warna
      const fem = !!(look && look.fem);
      const iris = (look && look.eyes) || '#334155';
      ctx.beginPath();
      ctx.moveTo(0, -39);
      ctx.quadraticCurveTo(6.4, -38.6, 7.2, -33);
      ctx.quadraticCurveTo(7.4, -28, 4.6, -25.2);
      ctx.quadraticCurveTo(2, -23.6, 0, -23.6);
      ctx.quadraticCurveTo(-2, -23.6, -4.6, -25.2);
      ctx.quadraticCurveTo(-7.4, -28, -7.2, -33);
      ctx.quadraticCurveTo(-6.4, -38.6, 0, -39);
      ctx.closePath(); ctx.fillStyle = skin; ctx.fill();
      ctx.strokeStyle = 'rgba(140,95,70,0.30)'; ctx.lineWidth = 0.8; ctx.stroke();
      const blinkNow = !moving && ((Math.floor((time || 0) / 2600) + hsh) % 3 === 0)
        && ((time || 0) % 2600) < 150;
      const glance = moving ? facing * 0.9 : (Math.sin((time || 0) / 2400 + hsh * 1.3) > 0.55 ? 1.3 : Math.sin((time || 0) / 2400 + hsh * 1.3) < -0.55 ? -1.3 : facing * 0.5);
      const eyeH = fem ? 4.0 : 3.4;
      [-3.4, 3.4].forEach((ex, i) => {
        const side = i === 0 ? -1 : 1;
        if (blinkNow) {
          ctx.beginPath(); ctx.arc(ex, -29.4, 1.9, Math.PI * 1.08, Math.PI * 1.92);
          ctx.strokeStyle = '#2b2118'; ctx.lineWidth = 1.1; ctx.stroke();
          return;
        }
        ctx.beginPath(); ctx.ellipse(ex, -30, 1.95, eyeH / 2, 0, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff'; ctx.fill();
        ctx.beginPath(); ctx.ellipse(ex + glance * 0.55, -29.9, 1.25, eyeH * 0.42, 0, 0, Math.PI * 2);
        ctx.fillStyle = iris; ctx.fill();
        ctx.beginPath(); ctx.ellipse(ex + glance * 0.55, -29.9, 0.62, eyeH * 0.26, 0, 0, Math.PI * 2);
        ctx.fillStyle = '#14100e'; ctx.fill();
        r(ex + glance * 0.55 - 0.7, -31.3, 0.95, 0.95, '#ffffff');
        ctx.beginPath();
        ctx.moveTo(ex - 2.1, -29.8);
        ctx.quadraticCurveTo(ex, -32.3, ex + 2.1 + (fem ? side * 0.8 : 0), -30.6);
        ctx.strokeStyle = '#241a14'; ctx.lineWidth = fem ? 1.25 : 1.0; ctx.lineCap = 'round'; ctx.stroke();
      });
      r(-5.2 + facing * 0.4, -33.4, 3.4, 0.95, shade(hair, 0.85));
      r(1.8 + facing * 0.4, -33.4, 3.4, 0.95, shade(hair, 0.85));
      r(-1.1 + facing * 0.5, -26.6, 2.4, 0.95, fem ? '#d96a7e' : '#9a5b4f');
      if (fem) { r(-6.2, -28.2, 2.8, 1.7, 'rgba(244,114,182,0.42)'); r(3.6, -28.2, 2.8, 1.7, 'rgba(244,114,182,0.42)'); }
      if (look && look.beard) {
        rr(-6, -28.6, 12, 5.4, 2.6, look.beard, null);
        r(-1.6 + facing, -27.4, 3.4, 1.2, '#9a5b4f');
      }
      drawHair(hairStyle, hair);
      // Aksesori peran (skin kacamata pengguna menggantikan kacamata bawaan)
      if (look && !(acc === 'glasses' && look.acc === 'glasses')) {
        drawAcc(look.acc, look.accColor || c, c, skin, facing);
      }
    }

    if (acc === 'hat') {
      r(-10, -40, 20, 3, '#334155'); rr(-6, -47, 12, 8, 2, '#334155', null); r(-6, -41, 12, 2, c);
    } else if (acc === 'glasses') {
      rr(-8, -33, 7, 5, 2, 'rgba(17,24,39,0.18)', '#111827');
      rr(1, -33, 7, 5, 2, 'rgba(17,24,39,0.18)', '#111827');
      r(-1, -31, 2, 1, '#111827');
    } else if (acc === 'antenna') {
      r(-1, -46, 2, 8, c);
      ctx.beginPath(); ctx.arc(0, -47, 3.5, 0, Math.PI * 2); ctx.fillStyle = '#f5c451'; ctx.fill();
    }

    if (agent.status === 'working' && !moving) {
      // Tangan mengetik
      const tap = Math.floor((time || 0) / 180) % 2;
      r(-11, -16 + tap, 5, 4, shade(c, 0.85)); r(6, -16 + (1 - tap), 5, 4, shade(c, 0.85));
    }
    if (selectedId === agent.id) {
      ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 1.8;
      ctx.strokeRect(-14, -48, 28, 50);
    }
    ctx.restore();

    // Label nama terbaca: pill gelap + titik status
    const label = agent.name + (agent.isHead ? ' ★' : '');
    ctx.font = '700 11px "Segoe UI", Consolas, sans-serif';
    const lw = ctx.measureText(label).width + 22;
    rr(px - lw / 2, py + 5, lw, 16, 8, 'rgba(255,255,255,0.92)', 'rgba(100,116,139,0.40)');
    const dot = routes.has(agent.id) ? '#38bdf8' : agent.status === 'working' ? '#f59e0b'
      : agent.status === 'chatting' ? '#8b5cf6' : agent.status === 'walking' ? '#0284c7' : '#16a34a';
    ctx.beginPath(); ctx.arc(px - lw / 2 + 9, py + 13, 3.5, 0, Math.PI * 2); ctx.fillStyle = dot; ctx.fill();
    text(label, px + 5, py + 17, '#243447', 10, 'center', true);
    const role = agent.role || '';
    if (hoverId === agent.id || selectedId === agent.id) {
      text(role.length > 30 ? role.slice(0, 29) + '…' : role, px, py + 34, '#475569', 8, 'center', true);
    }

    const route = routes.get(agent.id);
    const routeBubble = route && route.pauseUntil && time < route.pauseUntil ? route.bubble : null;
    const forced = hoverId === agent.id || selectedId === agent.id;
    if (routeBubble) bubble(routeBubble, px, py);
    else if (((agent.status === 'working' || agent.status === 'chatting') && (!agent.bubbleUntil || time < agent.bubbleUntil)) || forced) {
      bubble(agent.thought, px, py);
    }
  }

  /* ================= Potret laporan (dialog RPG, dari LOOKS) ================= */

  // Wajah berekspresi di koordinat lokal sprite (kepala y -38..-24).
  function drawExpression(expression, hair) {
    const eye = '#243447';
    if (expression === 'proud') {
      // Mata senang melengkung + senyum terbuka + kilau bangga
      ctx.strokeStyle = eye; ctx.lineWidth = 1.6; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(-3, -29.6, 2.1, Math.PI * 1.08, Math.PI * 1.92); ctx.stroke();
      ctx.beginPath(); ctx.arc(3.4, -29.6, 2.1, Math.PI * 1.08, Math.PI * 1.92); ctx.stroke();
      r(-5.2, -33.7, 3.4, 1.2, hair); r(2, -33.7, 3.4, 1.2, hair);
      ctx.beginPath(); ctx.arc(0.2, -27.6, 2.7, Math.PI * 0.08, Math.PI * 0.92);
      ctx.fillStyle = '#7c3f36'; ctx.fill();
      r(-1.8, -27.6, 4, 1.2, '#ffffff');
    } else if (expression === 'happy') {
      r(-4.4, -32, 3, 3.6, eye); r(2, -32, 3, 3.6, eye);
      r(-3.4, -32, 1.1, 1.1, '#fff'); r(3, -32, 1.1, 1.1, '#fff');
      r(-5, -33.6, 3.4, 1.2, hair); r(1.8, -33.6, 3.4, 1.2, hair);
      ctx.strokeStyle = '#9a5b4f'; ctx.lineWidth = 1.5; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(0.2, -28.2, 2.8, Math.PI * 0.15, Math.PI * 0.85); ctx.stroke();
    } else if (expression === 'stern') {
      // Alis menukik tegas, mata menyipit, mulut datar
      ctx.strokeStyle = hair; ctx.lineWidth = 1.7; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(-5.6, -33.9); ctx.lineTo(-1.4, -32.3); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(6, -33.9); ctx.lineTo(1.8, -32.3); ctx.stroke();
      r(-4.6, -31.4, 3.2, 1.8, eye); r(1.8, -31.4, 3.2, 1.8, eye);
      r(-2, -26.8, 4.4, 1.3, '#7c3f36');
      // Urat kesal kecil di pelipis
      ctx.strokeStyle = '#e11d63'; ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(7.6, -35.6); ctx.lineTo(9.2, -34); ctx.moveTo(9.2, -35.6); ctx.lineTo(7.6, -34);
      ctx.stroke();
    } else { // worried
      // Alis terangkat khawatir, mata lebar, mulut kecil, tetes keringat
      ctx.strokeStyle = hair; ctx.lineWidth = 1.5; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(-5.6, -32.7); ctx.lineTo(-1.6, -34.1); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(6, -32.7); ctx.lineTo(2, -34.1); ctx.stroke();
      r(-4.6, -32.2, 3.2, 3.8, eye); r(1.8, -32.2, 3.2, 3.8, eye);
      r(-3.6, -32.2, 1.2, 1.2, '#fff'); r(2.8, -32.2, 1.2, 1.2, '#fff');
      ctx.beginPath(); ctx.ellipse(0.2, -26.6, 1.5, 1.9, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#7c3f36'; ctx.fill();
      ctx.beginPath();
      ctx.moveTo(9.4, -38); ctx.lineTo(11, -34.6); ctx.arc(9.4, -34.6, 1.7, 0, Math.PI);
      ctx.closePath(); ctx.fillStyle = '#38bdf8'; ctx.fill();
      r(8.6, -35.6, 1, 1.6, '#e0f2fe');
    }
    if (expression === 'proud' || expression === 'happy') {
      r(-6.6, -28.4, 3.4, 2, 'rgba(244,114,182,0.55)');
      r(3.8, -28.4, 3.4, 2, 'rgba(244,114,182,0.55)');
    }
    if (expression === 'proud') {
      // Kilau bintang di samping kepala
      ctx.fillStyle = '#f5c451';
      [[-12, -38], [12.4, -42]].forEach(([sx, sy]) => {
        ctx.beginPath();
        ctx.moveTo(sx, sy - 3); ctx.lineTo(sx + 1, sy - 1); ctx.lineTo(sx + 3, sy);
        ctx.lineTo(sx + 1, sy + 1); ctx.lineTo(sx, sy + 3); ctx.lineTo(sx - 1, sy + 1);
        ctx.lineTo(sx - 3, sy); ctx.lineTo(sx - 1, sy - 1); ctx.closePath(); ctx.fill();
      });
    }
  }

  /**
   * Potret setengah badan gaya anime/Final Fantasy umum (karakter orisinal
   * Agent Office, bukan menyalin karakter game/anime tertentu): wajah
   * proporsional cantik/ganteng, mata anime berekspresi, rambut berlapis
   * stylish, pakaian khas peran. Prosedural dari LOOKS, tanpa aset luar.
   */
  function drawPortrait(portraitCanvas, agent, expression) {
    if (!portraitCanvas || typeof portraitCanvas.getContext !== 'function' || !agent) return false;
    const pctx = portraitCanvas.getContext('2d');
    if (!pctx) return false;
    const prevCtx = ctx;
    ctx = pctx;
    try {
      const pw = portraitCanvas.width || 288;
      const ph = portraitCanvas.height || 360;
      const room = ROOMS.find((rm) => rm.id === roomOfAgent(agent));
      const accent = room ? room.color : '#b45309';
      // Latar ruangan terang: jendela, god rays, tanaman, cahaya belakang
      const bg = ctx.createLinearGradient(0, 0, 0, ph);
      bg.addColorStop(0, room ? room.wall : '#fff8ea');
      bg.addColorStop(0.66, room ? room.floor : '#f0dcba');
      bg.addColorStop(1, room ? room.floorAlt : '#e9d0a8');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, pw, ph);
      r(0, 0, pw, 8, accent);
      rr(pw * 0.56, ph * 0.05, pw * 0.38, ph * 0.40, 10, '#ffffff', 'rgba(150,115,75,0.35)');
      const sky = ctx.createLinearGradient(0, ph * 0.05, 0, ph * 0.45);
      sky.addColorStop(0, '#8fd0f5'); sky.addColorStop(1, '#eaf9ff');
      ctx.fillStyle = sky; ctx.fillRect(pw * 0.585, ph * 0.07, pw * 0.33, ph * 0.36);
      ctx.beginPath(); ctx.arc(pw * 0.85, ph * 0.15, pw * 0.09, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,213,79,0.28)'; ctx.fill();
      ctx.beginPath(); ctx.arc(pw * 0.85, ph * 0.15, pw * 0.055, 0, Math.PI * 2);
      ctx.fillStyle = '#ffd54f'; ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.95)';
      ctx.beginPath(); ctx.ellipse(pw * 0.68, ph * 0.30, pw * 0.09, ph * 0.032, 0, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(pw * 0.80, ph * 0.36, pw * 0.07, ph * 0.026, 0, 0, Math.PI * 2); ctx.fill();
      r(pw * 0.742, ph * 0.07, 4, ph * 0.36, '#ffffff');
      r(pw * 0.585, ph * 0.245, pw * 0.33, 4, '#ffffff');
      ctx.beginPath();
      ctx.moveTo(pw * 0.60, ph * 0.08); ctx.lineTo(pw * 0.92, ph * 0.08);
      ctx.lineTo(pw * 0.62, ph * 0.96); ctx.lineTo(pw * 0.08, ph * 0.96);
      ctx.closePath();
      const ray = ctx.createLinearGradient(pw * 0.8, 0, pw * 0.3, ph);
      ray.addColorStop(0, 'rgba(255,232,160,0.32)');
      ray.addColorStop(1, 'rgba(255,232,160,0)');
      ctx.fillStyle = ray; ctx.fill();
      drawPlant(pw * 0.11, ph * 0.91, 0);
      const glow = ctx.createRadialGradient(pw / 2, ph * 0.40, 10, pw / 2, ph * 0.40, pw * 0.64);
      glow.addColorStop(0, 'rgba(255,244,205,0.55)');
      glow.addColorStop(1, 'rgba(255,244,205,0)');
      ctx.fillStyle = glow; ctx.fillRect(0, 0, pw, ph);

      const sk = skinOf(agent);
      const look = lookOf(agent);
      const c = sk.color || (look && look.cloth) || agent.color || '#94a3b8';
      const shape = sk.shape || 'human';
      const skinAcc = sk.accessory || 'none';
      const hsh = hashOf(agent.id);
      const skin = (look && look.skin) || SKIN_TONES[hsh % SKIN_TONES.length];
      const hair = (look && look.hair) || HAIR_COLORS[hsh % HAIR_COLORS.length];
      const hairStyle = (look && look.hairStyle) || ['short', 'long', 'fringe', 'spiky'][hsh % 4];
      const outfit = (look && look.outfit) || 'jacket';
      const inner = (look && look.inner) || '#eef2ff';
      const accColor = (look && look.accColor) || c;
      const fem = !!(look && look.fem);
      const iris = (look && look.eyes) || '#334155';
      const hairDark = shade(hair, 0.62);
      const hairLight = shade(hair, 1.45);

      ctx.save();
      const scale = Math.min(pw / 80, ph / 104);
      ctx.translate(pw / 2, ph * 1.005);
      ctx.scale(scale, scale);
      ellipse(0, -3, 31, 6, 'rgba(70,90,120,0.30)');

      const path = (pts, fill, stroke, lw) => {
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) {
          const p = pts[i];
          if (p.length === 4) ctx.quadraticCurveTo(p[0], p[1], p[2], p[3]);
          else ctx.lineTo(p[0], p[1]);
        }
        ctx.closePath();
        if (fill) { ctx.fillStyle = fill; ctx.fill(); }
        if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw || 1; ctx.stroke(); }
      };
      const strand = (x0, y0, cx, cy, x1, y1, color, lw) => {
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.quadraticCurveTo(cx, cy, x1, y1);
        ctx.strokeStyle = color; ctx.lineWidth = lw || 1.1; ctx.lineCap = 'round'; ctx.stroke();
      };

      if (shape !== 'human') {
        ctx.save();
        ctx.translate(0, -8); ctx.scale(2.2, 2.2); ctx.translate(0, 8);
        if (shape === 'robot') {
          rr(-13, -30, 26, 22, 5, c, 'rgba(58,47,42,0.55)');
          rr(-9, -25, 18, 11, 3, '#dbeafe', null);
          r(-16, -27, 4, 15, shade(c, 0.8)); r(12, -27, 4, 15, shade(c, 0.8));
          r(-1, -37, 2, 7, c);
          ctx.beginPath(); ctx.arc(0, -38, 3, 0, Math.PI * 2); ctx.fillStyle = '#f5c451'; ctx.fill();
        } else if (shape === 'blob') {
          ctx.beginPath(); ctx.ellipse(0, -19, 16, 15, 0, 0, Math.PI * 2); ctx.fillStyle = c; ctx.fill();
          ctx.beginPath(); ctx.ellipse(-5, -25, 6, 7, 0, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(255,255,255,0.35)'; ctx.fill();
        } else if (shape === 'cat') {
          rr(-12, -27, 24, 19, 6, c, 'rgba(58,47,42,0.55)');
          path([[-12, -27], [-8, -38], [-3, -27]], c);
          path([[3, -27], [8, -38], [12, -27]], c);
          ctx.beginPath(); ctx.arc(0, -28, 9, 0, Math.PI * 2); ctx.fillStyle = skin; ctx.fill();
        } else {
          rr(-14, -31, 28, 23, 4, c, 'rgba(58,47,42,0.55)');
          rr(-14, -31, 28, 7, 3, shade(c, 1.3), null);
        }
        ctx.save();
        ctx.translate(0, shape === 'blob' ? 4 : 1);
        drawExpression(expression, hair);
        ctx.restore();
        ctx.restore();
      } else {
        /* ---- Rambut belakang mengalir ---- */
        if (hairStyle === 'long') {
          path([[-17, -84], [-27, -58, -24, -18], [-22, 2, -14, 4], [-11, -14, -12, -30],
                [12, -30], [11, -14, 14, 4], [22, 2, 24, -18], [27, -58, 17, -84],
                [8, -93, -17, -84]], hair);
          strand(-20, -70, -24, -36, -18, -2, hairDark, 1.6);
          strand(20, -70, 24, -36, 18, -2, hairDark, 1.6);
          strand(-14, -80, -19, -44, -13, -8, hairLight, 1.3);
          strand(14, -80, 19, -44, 13, -8, hairLight, 1.3);
        } else if (hairStyle === 'bob' || hairStyle === 'curly') {
          const drop = hairStyle === 'bob' ? -30 : -36;
          path([[-18, -84], [-26, -62, -23, drop], [-16, drop + 8, -10, drop - 2],
                [10, drop - 2], [16, drop + 8, 23, drop], [26, -62, 18, -84],
                [8, -93, -18, -84]], hair);
          if (hairStyle === 'curly') {
            [[-19, -76, 8], [-8, -86, 9], [5, -87, 9], [17, -77, 8], [-22, -60, 7], [22, -60, 7], [-20, -45, 6], [20, -45, 6]]
              .forEach(([cx, cy, rad], i) => {
                ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2);
                ctx.fillStyle = i % 2 ? hair : shade(hair, 1.14); ctx.fill();
                ctx.beginPath(); ctx.arc(cx - 2, cy - 2, rad * 0.45, Math.PI * 0.9, Math.PI * 1.7);
                ctx.strokeStyle = hairLight; ctx.lineWidth = 1.4; ctx.stroke();
              });
          } else {
            strand(-19, -74, -22, -52, -17, -34, hairLight, 1.4);
            strand(19, -74, 22, -52, 17, -34, hairDark, 1.4);
          }
        } else if (hairStyle === 'ponytail') {
          path([[11, -86], [27, -76, 28, -42], [28, -18, 19, -6], [14, -26, 12, -54],
                [10, -72, 11, -86]], hair);
          strand(19, -78, 26, -48, 20, -14, hairLight, 1.6);
          strand(14, -74, 20, -46, 16, -18, hairDark, 1.4);
        } else if (hairStyle === 'bun') {
          ctx.beginPath(); ctx.arc(0, -91, 8.5, 0, Math.PI * 2); ctx.fillStyle = hair; ctx.fill();
          ctx.beginPath(); ctx.arc(-3, -94, 4, Math.PI * 0.9, Math.PI * 1.8);
          ctx.strokeStyle = hairLight; ctx.lineWidth = 1.8; ctx.stroke();
          strand(-6, -88, 0, -84, 6, -88, hairDark, 1.3);
        }

        /* ---- Torso setengah badan proporsional ---- */
        path([[-25, -36], [-34, -8, -27, -1], [-19, -3], [-17, -30]], shade(c, 0.80));
        path([[25, -36], [34, -8, 27, -1], [19, -3], [17, -30]], shade(c, 0.73));
        ctx.beginPath(); ctx.arc(-27, -2, 5, 0, Math.PI * 2); ctx.fillStyle = skin; ctx.fill();
        ctx.beginPath(); ctx.arc(27, -2, 5, 0, Math.PI * 2); ctx.fillStyle = skin; ctx.fill();
        path([[-26, -35], [-13, -42, 0, -42], [13, -42, 26, -35], [26.5, 2], [-26.5, 2]],
             c, 'rgba(58,47,42,0.45)', 1.3);
        ctx.save(); ctx.clip();
        const torsoLight = ctx.createLinearGradient(-29, 0, 29, 0);
        torsoLight.addColorStop(0, 'rgba(40,50,80,0.20)');
        torsoLight.addColorStop(0.55, 'rgba(255,255,255,0)');
        torsoLight.addColorStop(1, 'rgba(255,240,200,0.30)');
        ctx.fillStyle = torsoLight; ctx.fillRect(-29, -43, 58, 46);
        strand(-18, -34, -15, -18, -17, -2, 'rgba(30,40,70,0.18)', 1.4);
        strand(18, -34, 15, -18, 17, -2, 'rgba(255,255,255,0.20)', 1.4);
        ctx.restore();
        if (outfit === 'suit') {
          path([[-8, -41], [8, -41], [4, -8], [-4, -8]], inner);
          path([[-26, -35], [-8, -41], [-12, -15], [-23, -19]], shade(c, 0.68));
          path([[26, -35], [8, -41], [12, -15], [23, -19]], shade(c, 0.68));
          r(-20, -23, 7, 4, '#ffffff');
          strand(-12, -15, -10, -8, -11, -2, shade(c, 0.55), 1.2);
          strand(12, -15, 10, -8, 11, -2, shade(c, 0.55), 1.2);
        } else if (outfit === 'hoodie') {
          path([[-8, -41], [8, -41], [5, -25], [-5, -25]], inner);
          ctx.beginPath(); ctx.arc(0, -42, 14, Math.PI * 0.95, Math.PI * 2.05);
          ctx.strokeStyle = shade(c, 0.70); ctx.lineWidth = 6; ctx.stroke();
          r(-3.4, -39, 2.6, 13, '#ffffff'); r(1.2, -39, 2.6, 13, '#ffffff');
          rr(-15, -16, 30, 13, 4, shade(c, 0.84), 'rgba(58,47,42,0.30)');
        } else if (outfit === 'vest') {
          path([[-8, -41], [8, -41], [6, 0], [-6, 0]], inner);
          r(-26, -26, 18, 5, '#e2e8f0'); r(8, -26, 18, 5, '#e2e8f0');
          r(-27, -13, 19, 5, '#e2e8f0'); r(8, -13, 19, 5, '#e2e8f0');
          r(-2, -41, 4, 41, shade(c, 0.56));
        } else if (outfit === 'labcoat') {
          path([[-8, -41], [8, -41], [6, 0], [-6, 0]], inner);
          path([[-26, -35], [-8, -41], [-6, 0], [-29, 0]], '#ffffff');
          path([[26, -35], [8, -41], [6, 0], [29, 0]], '#eef2f7');
          r(12, -26, 7, 7, accColor); r(-22, -14, 10, 7, '#e2e8f0');
        } else if (outfit === 'sweater') {
          r(-27, -28, 54, 6, inner); r(-28, -15, 56, 6, shade(c, 0.76));
          rr(-9, -43, 18, 7, 3, inner, null);
          strand(-14, -34, -12, -20, -14, -4, 'rgba(30,40,70,0.16)', 1.3);
          strand(14, -34, 12, -20, 14, -4, 'rgba(255,255,255,0.22)', 1.3);
        } else if (outfit === 'shirt') {
          path([[-8, -41], [8, -41], [5, 0], [-5, 0]], inner);
          r(-1.6, -41, 3.2, 41, shade(c, 0.66));
          [-33, -24, -15, -6].forEach((by) => {
            ctx.beginPath(); ctx.arc(0, by, 1.7, 0, Math.PI * 2); ctx.fillStyle = '#ffffff'; ctx.fill();
          });
          rr(-22, -28, 10, 10, 2, shade(c, 0.86), 'rgba(58,47,42,0.30)');
        } else {
          path([[-8, -41], [8, -41], [5, 0], [-5, 0]], inner);
          r(-1.8, -41, 3.6, 41, shade(c, 0.58));
          r(-23, -11, 11, 4, shade(c, 0.74)); r(12, -11, 11, 4, shade(c, 0.74));
          strand(-16, -36, -13, -22, -15, -6, 'rgba(255,255,255,0.20)', 1.3);
        }
        r(-26.5, -5, 53, 5, shade(c, 0.52));
        r(-4, -5, 8, 5, '#f5c451');
        if (agent.isHead) {
          ctx.beginPath(); ctx.arc(-18, -30, 3.4, 0, Math.PI * 2);
          ctx.fillStyle = '#f5c451'; ctx.fill();
          ctx.strokeStyle = '#b45309'; ctx.lineWidth = 1; ctx.stroke();
        }

        /* ---- Leher + wajah anime proporsional ---- */
        path([[-5.5, -50], [5.5, -50], [6.5, -38], [-6.5, -38]], shade(skin, 0.94));
        ellipse(0, -46, 6, 3.4, 'rgba(150,95,70,0.35)');
        ctx.beginPath(); ctx.arc(-15.6, -61, 3.8, 0, Math.PI * 2); ctx.fillStyle = skin; ctx.fill();
        ctx.beginPath(); ctx.arc(15.6, -61, 3.8, 0, Math.PI * 2); ctx.fillStyle = skin; ctx.fill();
        // Wajah: dahi lebar, pipi lembut, dagu runcing halus
        path([[0, -87], [11, -86, 15, -78], [16.4, -68, 14.5, -58],
              [12, -50, 5.5, -45.5], [2, -44, 0, -44], [-2, -44, -5.5, -45.5],
              [-12, -50, -14.5, -58], [-16.4, -68, -15, -78], [-11, -86, 0, -87]],
             skin, 'rgba(140,95,70,0.28)', 0.9);
        const faceLight = ctx.createLinearGradient(-16, 0, 16, 0);
        faceLight.addColorStop(0, 'rgba(140,90,65,0.12)');
        faceLight.addColorStop(0.55, 'rgba(255,255,255,0)');
        faceLight.addColorStop(1, 'rgba(255,240,200,0.26)');
        ctx.fillStyle = faceLight; ctx.fillRect(-16, -87, 32, 44);
        if (look && look.beard) {
          path([[-12, -56], [-10, -47, -4, -44.6], [0, -44, 4, -44.6],
                [10, -47, 12, -56], [8, -51, 0, -50.5], [-8, -51, -12, -56]],
               look.beard);
          strand(-8, -52, -6, -47, -3, -45.6, shade(look.beard, 0.75), 1.1);
          strand(8, -52, 6, -47, 3, -45.6, shade(look.beard, 0.75), 1.1);
        }

        // Mata anime besar berekspresi
        const eyeY = -61;
        const drawEye = (cx, side) => {
          const w = fem ? 4.1 : 3.7;
          const h = (fem ? 5.0 : 4.1) * (expression === 'stern' ? 0.62 : expression === 'worried' ? 1.08 : 1);
          if (expression === 'proud') {
            ctx.beginPath(); ctx.arc(cx, eyeY + 1.6, w, Math.PI * 1.08, Math.PI * 1.92);
            ctx.strokeStyle = '#2b2118'; ctx.lineWidth = fem ? 2.1 : 1.8; ctx.lineCap = 'round'; ctx.stroke();
            if (fem) strand(cx + side * w, eyeY - 1.4, cx + side * (w + 1.8), eyeY - 2.6,
                            cx + side * (w + 2.6), eyeY - 4.2, '#2b2118', 1.5);
            return;
          }
          // Putih mata almond + iris bergradasi + pupil + kilau
          ctx.beginPath();
          ctx.moveTo(cx - w, eyeY);
          ctx.quadraticCurveTo(cx, eyeY - h, cx + w, eyeY);
          ctx.quadraticCurveTo(cx, eyeY + h * 0.72, cx - w, eyeY);
          ctx.closePath(); ctx.fillStyle = '#ffffff'; ctx.fill();
          ctx.save(); ctx.clip();
          const ig = ctx.createLinearGradient(cx, eyeY - h, cx, eyeY + h);
          ig.addColorStop(0, shade(iris, 0.55));
          ig.addColorStop(0.55, iris);
          ig.addColorStop(1, shade(iris, 1.55));
          ctx.beginPath(); ctx.ellipse(cx, eyeY + 0.3, w * 0.58, h * 0.82, 0, 0, Math.PI * 2);
          ctx.fillStyle = ig; ctx.fill();
          ctx.beginPath(); ctx.ellipse(cx, eyeY + 0.3, w * 0.27, h * 0.46, 0, 0, Math.PI * 2);
          ctx.fillStyle = '#14100e'; ctx.fill();
          ctx.beginPath(); ctx.arc(cx - w * 0.24, eyeY - h * 0.34, 1.25, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff'; ctx.fill();
          ctx.beginPath(); ctx.arc(cx + w * 0.26, eyeY + h * 0.36, 0.75, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(255,255,255,0.9)'; ctx.fill();
          ctx.restore();
          // Garis bulu mata atas tebal + sayap + garis bawah halus
          ctx.beginPath();
          ctx.moveTo(cx - w - 0.4, eyeY + 0.4);
          ctx.quadraticCurveTo(cx, eyeY - h - 1.1, cx + w + (fem ? 1.7 : 0.7), eyeY - (fem ? 1.7 : 0.6));
          ctx.strokeStyle = '#241a14'; ctx.lineWidth = fem ? 2.0 : 1.6; ctx.lineCap = 'round'; ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(cx - w * 0.8, eyeY + h * 0.52);
          ctx.quadraticCurveTo(cx, eyeY + h * 0.86, cx + w * 0.8, eyeY + h * 0.5);
          ctx.strokeStyle = 'rgba(90,60,45,0.55)'; ctx.lineWidth = 0.9; ctx.stroke();
          if (fem) {
            strand(cx + side * (w + 0.8), eyeY - 1.2, cx + side * (w + 2.0), eyeY - 2.4,
                   cx + side * (w + 2.7), eyeY - 4.0, '#241a14', 1.3);
            strand(cx - side * w * 0.4, eyeY + h * 0.72, cx - side * w * 0.35, eyeY + h * 0.95,
                   cx - side * w * 0.3, eyeY + h * 1.08, 'rgba(36,26,20,0.7)', 0.9);
          }
        };
        drawEye(-7.4, -1);
        drawEye(7.4, 1);
        // Alis sesuai ekspresi
        const browY = eyeY - (fem ? 8.2 : 7.6);
        const brow = (cx, side) => {
          let y0 = browY, y1 = browY - 1.2;
          if (expression === 'stern') { y0 = browY - 2.2; y1 = browY + 1.6; }
          if (expression === 'worried') { y0 = browY + 1.4; y1 = browY - 2.4; }
          if (expression === 'proud' || expression === 'happy') { y0 = browY + 0.6; y1 = browY - 1.6; }
          strand(cx - side * 4.4, y1, cx, Math.min(y0, y1) - 1.1, cx + side * 4.4, y0,
                 shade(hair, 0.8), fem ? 1.5 : 1.9);
        };
        brow(-7.4, -1); brow(7.4, 1);
        // Hidung mungil + bibir
        strand(0.9, -55.5, 1.7, -53.4, 0.4, -52.4, 'rgba(150,95,70,0.65)', 1.0);
        const lip = fem ? '#d96a7e' : '#b07a68';
        if (expression === 'proud') {
          path([[-4.2, -49.6], [0, -48.4, 4.2, -49.6], [2.6, -45.9, 0, -45.7],
                [-2.6, -45.9, -4.2, -49.6]], '#7c3f36');
          r(-3.2, -49.5, 6.4, 1.5, '#ffffff');
          path([[-2.2, -46.6], [0, -47.3, 2.2, -46.6], [0, -45.8, -2.2, -46.6]], '#e58a97');
        } else if (expression === 'happy') {
          ctx.beginPath(); ctx.arc(0, -50.6, 3.9, Math.PI * 0.12, Math.PI * 0.88);
          ctx.strokeStyle = lip; ctx.lineWidth = fem ? 1.9 : 1.6; ctx.lineCap = 'round'; ctx.stroke();
          if (fem) path([[-3.4, -49.8], [0, -51.0, 3.4, -49.8], [0, -48.9, -3.4, -49.8]], 'rgba(217,106,126,0.55)');
        } else if (expression === 'stern') {
          strand(-3.4, -48.8, 0, -48.3, 3.4, -48.8, lip, fem ? 1.9 : 1.6);
          ctx.strokeStyle = '#e11d63'; ctx.lineWidth = 1.2; ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(13.4, -70); ctx.lineTo(16, -67.4); ctx.moveTo(16, -70); ctx.lineTo(13.4, -67.4);
          ctx.stroke();
        } else {
          ctx.beginPath(); ctx.ellipse(0, -48.6, 1.9, 2.4, 0, 0, Math.PI * 2);
          ctx.fillStyle = '#7c3f36'; ctx.fill();
          path([[14.6, -72], [17.2, -66.5, 14.6, -64.8], [12, -66.5, 14.6, -72]], '#38bdf8');
          r(13.4, -68.4, 1.4, 2.6, '#e0f2fe');
        }
        if (fem || expression === 'proud' || expression === 'happy') {
          ellipse(-10.6, -53.6, 3.6, 2.0, 'rgba(244,114,182,0.38)');
          ellipse(10.6, -53.6, 3.6, 2.0, 'rgba(244,114,182,0.38)');
        }
        if (expression === 'proud') {
          ctx.fillStyle = '#f5c451';
          [[-20, -74], [20.5, -80]].forEach(([sx, sy]) => {
            path([[sx, sy - 4.6], [sx + 1.4, sy - 1.4], [sx + 4.6, sy], [sx + 1.4, sy + 1.4],
                  [sx, sy + 4.6], [sx - 1.4, sy + 1.4], [sx - 4.6, sy], [sx - 1.4, sy - 1.4]], '#f5c451');
          });
        }

        /* ---- Rambut depan berlapis stylish ---- */
        const sideLock = (side, len) => {
          const out = fem ? 18.5 : 16.8;
          path([[side * 13.5, -80], [side * out, -66, side * (out - 1.5), -52],
                [side * (out - 2.5), -52 + len * 0.55, side * 13.8, -52 + len],
                [side * 12.6, -58, side * 12.2, -72], [side * 12.4, -79, side * 13.5, -80]], hair);
          strand(side * 15.2, -74, side * 16, -60, side * 14.6, -54 + len * 0.7, hairLight, 1.1);
        };
        if (hairStyle === 'shaved') {
          path([[-15, -72], [-14, -84, 0, -87.5], [14, -84, 15, -72],
                [8, -79, 0, -79.5], [-8, -79, -15, -72]], shade(hair, 1.08));
          strand(-10, -81, -4, -84, 4, -84.5, hairLight, 1.2);
        } else if (hairStyle === 'spiky') {
          path([[-16, -70], [-17, -84, -11, -82], [-13, -93, -6, -86], [-4, -96, 0, -87],
                [4, -95, 7, -86], [13, -92, 12, -82], [17, -84, 16, -70],
                [10, -76, 5, -71], [1, -77, -4, -71.5], [-9, -77, -16, -70]], hair);
          strand(-8, -86, -5, -80, -6, -74, hairLight, 1.4);
          strand(3, -88, 5, -81, 4, -74, hairLight, 1.4);
          strand(11, -84, 12, -78, 10, -73, hairDark, 1.3);
          sideLock(-1, 3); sideLock(1, 3);
        } else if (hairStyle === 'curly') {
          [[-13, -80, 7.5], [-5, -86, 8.5], [4, -86.5, 8.5], [13, -80, 7.5], [-16, -70, 6.5], [16, -70, 6.5]]
            .forEach(([cx, cy, rad], i) => {
              ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2);
              ctx.fillStyle = i % 2 ? shade(hair, 1.1) : hair; ctx.fill();
              ctx.beginPath(); ctx.arc(cx - 2, cy - 2, rad * 0.5, Math.PI * 0.9, Math.PI * 1.75);
              ctx.strokeStyle = hairLight; ctx.lineWidth = 1.5; ctx.stroke();
            });
          path([[-15, -74], [-7, -78, -3, -70], [1, -78, 6, -70], [11, -77, 15, -74],
                [12, -82, 0, -83], [-12, -82, -15, -74]], hair);
          sideLock(-1, 16); sideLock(1, 16);
        } else if (hairStyle === 'bun' || hairStyle === 'ponytail') {
          path([[-16, -68], [-16, -84, 0, -88], [16, -84, 16, -68],
                [11, -76, 4, -72.5], [-2, -77, -8, -73], [-13, -76, -16, -68]], hair);
          strand(-11, -83, -5, -78, -3, -73.5, hairLight, 1.4);
          strand(9, -84, 6, -78, 5, -73.5, hairDark, 1.3);
          strand(-15, -66, -16.5, -56, -14.5, -47, hair, 2.2);
          strand(15, -66, 16.5, -56, 14.5, -47, hair, 2.2);
          if (hairStyle === 'ponytail') {
            ctx.beginPath(); ctx.arc(12.5, -83, 2.7, 0, Math.PI * 2);
            ctx.fillStyle = accColor; ctx.fill();
          }
        } else if (hairStyle === 'long') {
          path([[-17, -66], [-17, -85, 0, -89], [17, -85, 17, -66],
                [12, -74, 6, -69], [1, -76, -5, -69.5], [-11, -75, -17, -66]], hair);
          strand(-12, -84, -7, -77, -5, -70.5, hairLight, 1.5);
          strand(10, -85, 7, -77, 6, -70.5, hairDark, 1.4);
          sideLock(-1, 30); sideLock(1, 30);
        } else if (hairStyle === 'bob') {
          path([[-17, -64], [-17, -85, 0, -89], [17, -85, 17, -64],
                [12, -73, 6, -68.5], [0, -75, -6, -68.5], [-12, -73, -17, -64]], hair);
          strand(-12, -84, -7, -76, -5, -70, hairLight, 1.5);
          strand(11, -84, 7, -76, 6, -70, hairDark, 1.4);
          sideLock(-1, 20); sideLock(1, 20);
        } else if (hairStyle === 'fringe') {
          path([[-16.5, -67], [-16, -85, 0, -88.5], [16, -85, 16.5, -67],
                [11, -72, 7, -66.5], [3, -73, -1, -66.8], [-6, -73, -10, -66.5],
                [-14, -72, -16.5, -67]], hair);
          strand(-10, -84, -6, -77, -6, -69, hairLight, 1.4);
          strand(4, -85, 5, -77, 4, -69, hairDark, 1.3);
          sideLock(-1, fem ? 14 : 7); sideLock(1, fem ? 14 : 7);
        } else { // short: sapuan tekstur ganteng
          path([[-16, -68], [-15, -84, -4, -88], [9, -89, 15, -80], [16.5, -72, 15, -67],
                [9, -74, 3, -69.5], [-4, -75, -10, -70], [-14, -74, -16, -68]], hair);
          strand(-11, -83, -5, -78, -3, -71.5, hairLight, 1.5);
          strand(2, -86, 6, -79, 6, -71.5, hairLight, 1.3);
          strand(11, -82, 12, -76, 10, -70, hairDark, 1.3);
          sideLock(-1, 2); sideLock(1, 2);
        }

        /* ---- Aksesori peran skala potret ---- */
        const acc = look ? look.acc : 'none';
        if (acc === 'tie') {
          path([[-2.6, -41], [2.6, -41], [2, -37], [-2, -37]], accColor);
          path([[-2.2, -37], [2.2, -37], [1.4, -22], [0, -19], [-1.4, -22]], accColor);
          strand(-1, -35, 0, -28, 0.6, -23, 'rgba(255,255,255,0.35)', 1.1);
        } else if (acc === 'headset' || acc === 'headphones') {
          const big = acc === 'headphones';
          ctx.beginPath(); ctx.arc(0, -63, 18.5, Math.PI * 1.04, Math.PI * 1.96);
          ctx.strokeStyle = accColor; ctx.lineWidth = big ? 4.4 : 3.2; ctx.stroke();
          rr(-21.5, -68, big ? 7 : 5.5, big ? 13 : 10, 3, accColor, null);
          rr(14.5, -68, big ? 7 : 5.5, big ? 13 : 10, 3, accColor, null);
          r(-20, -65, 3, 6, c); r(17, -65, 3, 6, c);
          if (!big) {
            strand(17, -58, 12, -51, 6.5, -48.5, accColor, 2.0);
            ctx.beginPath(); ctx.arc(5.8, -48.4, 2.2, 0, Math.PI * 2); ctx.fillStyle = accColor; ctx.fill();
          }
        } else if (acc === 'neckphones') {
          ctx.beginPath(); ctx.arc(0, -42, 13, Math.PI * 0.12, Math.PI * 0.88);
          ctx.strokeStyle = accColor; ctx.lineWidth = 4; ctx.stroke();
          rr(-16, -44, 6, 10, 3, accColor, null); rr(10, -44, 6, 10, 3, accColor, null);
        } else if (acc === 'glasses') {
          rr(-13.6, -67.5, 12.4, 10.5, 3.4, 'rgba(186,230,253,0.20)', accColor);
          rr(1.2, -67.5, 12.4, 10.5, 3.4, 'rgba(186,230,253,0.20)', accColor);
          r(-1.4, -63.6, 2.8, 1.8, accColor);
          strand(-13.6, -64, -16.5, -63, -17.5, -61, accColor, 1.6);
          strand(13.6, -64, 16.5, -63, 17.5, -61, accColor, 1.6);
        } else if (acc === 'beret') {
          ctx.beginPath(); ctx.ellipse(-3, -83, 19, 7.5, -0.16, 0, Math.PI * 2);
          ctx.fillStyle = accColor; ctx.fill();
          ctx.beginPath(); ctx.ellipse(-6, -85.5, 12, 4, -0.16, Math.PI, Math.PI * 2);
          ctx.fillStyle = shade(accColor, 1.3); ctx.fill();
          r(-3.6, -91.5, 2.4, 4, accColor);
        } else if (acc === 'cap') {
          ctx.beginPath(); ctx.arc(0, -76, 16.5, Math.PI, Math.PI * 2); ctx.fillStyle = accColor; ctx.fill();
          path([[2, -77.5], [24, -75], [24, -71.5], [2, -73.5]], shade(accColor, 0.82));
          r(-2, -92.5, 4.5, 3, shade(accColor, 1.3));
          strand(-12, -84, -6, -88, 2, -89, 'rgba(255,255,255,0.30)', 1.6);
        } else if (acc === 'badge') {
          path([[9, -32], [18, -32], [18, -21], [13.5, -16], [9, -21]], accColor, '#92400e', 1.2);
          r(11.8, -29.4, 3.4, 4.4, '#fff7ed');
        } else if (acc === 'scarf') {
          rr(-13, -45, 26, 8, 4, accColor, null);
          path([[6, -38], [14, -38], [15, -20], [7, -20]], accColor);
          r(7, -23, 8, 2.4, shade(accColor, 0.75));
        } else if (acc === 'flower') {
          [[-15.5, -79], [-11, -82.5], [-15.5, -74.8], [-11, -75.4]].forEach(([fx, fy]) => {
            ctx.beginPath(); ctx.arc(fx, fy, 3.6, 0, Math.PI * 2); ctx.fillStyle = accColor; ctx.fill();
          });
          ctx.beginPath(); ctx.arc(-13.2, -78.6, 2.4, 0, Math.PI * 2); ctx.fillStyle = '#facc15'; ctx.fill();
        } else if (acc === 'earring') {
          ctx.beginPath(); ctx.arc(-15.8, -55.5, 2.7, 0, Math.PI * 2); ctx.fillStyle = accColor; ctx.fill();
          ctx.beginPath(); ctx.arc(15.8, -55.5, 2.7, 0, Math.PI * 2); ctx.fillStyle = accColor; ctx.fill();
          r(-16.6, -57, 1.4, 1.4, '#ffffff'); r(15, -57, 1.4, 1.4, '#ffffff');
        } else if (acc === 'goggles') {
          r(-16, -80.5, 32, 4, '#334155');
          rr(-16, -83, 14.5, 9, 3.4, accColor, '#334155');
          rr(1.5, -83, 14.5, 9, 3.4, accColor, '#334155');
          r(-13, -81, 6, 2.6, 'rgba(255,255,255,0.8)'); r(4.5, -81, 6, 2.6, 'rgba(255,255,255,0.8)');
        } else if (acc === 'palette') {
          ctx.beginPath(); ctx.ellipse(-25, -14, 11, 8.5, 0.5, 0, Math.PI * 2);
          ctx.fillStyle = '#d9a05b'; ctx.fill(); ctx.strokeStyle = accColor; ctx.lineWidth = 1.4; ctx.stroke();
          [['#ef4444', -30, -18], ['#facc15', -24.5, -20.5], ['#22c55e', -19.5, -16.5], ['#3b82f6', -25, -11]]
            .forEach(([col, dx, dy]) => {
              ctx.beginPath(); ctx.arc(dx, dy, 2.7, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
            });
          strand(24, -26, 27, -16, 28, -6, '#92400e', 2.6);
          path([[25.6, -30], [29, -30], [28.4, -24], [26.2, -24]], '#db2777');
        } else if (acc === 'controller') {
          rr(-15, -17, 30, 13, 6, accColor, '#0f172a');
          r(-10.5, -12.4, 6.4, 2.8, '#e2e8f0'); r(-8.7, -14.2, 2.8, 6.4, '#e2e8f0');
          [['#ef4444', 9.8, -14.2], ['#facc15', 6.4, -11.2], ['#22c55e', 9.8, -8.4], ['#3b82f6', 13, -11.2]]
            .forEach(([col, dx, dy]) => {
              ctx.beginPath(); ctx.arc(dx, dy, 2, 0, Math.PI * 2); ctx.fillStyle = col; ctx.fill();
            });
        } else if (acc === 'book') {
          rr(15, -30, 15, 21, 2.4, accColor, shade(accColor, 0.62));
          r(17.6, -27.4, 10, 15.4, '#ffffff');
          r(19, -24, 7.4, 1.7, '#94a3b8'); r(19, -20.4, 7.4, 1.7, '#94a3b8'); r(19, -16.8, 5.4, 1.7, '#94a3b8');
        } else if (acc === 'wrench') {
          ctx.save(); ctx.translate(24, -16); ctx.rotate(0.65);
          r(-2.2, -4, 4.4, 17, accColor);
          ctx.beginPath(); ctx.arc(0, -6.4, 5.4, 0, Math.PI * 2); ctx.fillStyle = accColor; ctx.fill();
          ctx.beginPath(); ctx.arc(2.6, -8.6, 3.2, 0, Math.PI * 2); ctx.fillStyle = '#fff8ea'; ctx.fill();
          ctx.restore();
        } else if (acc === 'magnifier') {
          ctx.beginPath(); ctx.arc(23, -27, 9, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(186,230,253,0.45)'; ctx.fill();
          ctx.strokeStyle = '#475569'; ctx.lineWidth = 3; ctx.stroke();
          strand(29.4, -20.4, 33, -16, 36, -11, '#92400e', 4.4);
          r(18.4, -31.6, 5.4, 2.6, 'rgba(255,255,255,0.9)');
        }
      }
      if (skinAcc === 'hat' || skinAcc === 'glasses' || skinAcc === 'antenna') {
        if (skinAcc === 'hat') {
          r(-19, -79, 38, 4.4, '#334155'); rr(-11, -91, 22, 13, 3, '#334155', null); r(-11, -81, 22, 3.4, c);
        } else if (skinAcc === 'glasses') {
          rr(-13.6, -67.5, 12.4, 10.5, 3.4, 'rgba(17,24,39,0.16)', '#111827');
          rr(1.2, -67.5, 12.4, 10.5, 3.4, 'rgba(17,24,39,0.16)', '#111827');
          r(-1.4, -63.6, 2.8, 1.8, '#111827');
        } else {
          r(-1.4, -96, 2.8, 12, c);
          ctx.beginPath(); ctx.arc(0, -97.5, 4.6, 0, Math.PI * 2); ctx.fillStyle = '#f5c451'; ctx.fill();
        }
      }
      ctx.restore();
      const pv = ctx.createRadialGradient(pw / 2, ph * 0.45, ph * 0.28, pw / 2, ph * 0.5, ph * 0.72);
      pv.addColorStop(0, 'rgba(40,55,90,0)');
      pv.addColorStop(1, 'rgba(40,55,90,0.16)');
      ctx.fillStyle = pv; ctx.fillRect(0, 0, pw, ph);
      return true;
    } finally {
      ctx = prevCtx;
    }
  }

  /* ============================ Gerak  /* ============================ Gerak & rute ============================ */

  function onStateTransitions(next) {
    const tasks = next.tasks || [];
    if (stateSeen) {
      for (const done of detectCompletions(prevTaskStatus, tasks)) {
        const agent = (next.agents || []).find((a) => a.id === done.agentId);
        if (!agent || agent.id === 'nova') continue;
        if (agent.taskId && agent.taskId !== done.taskId) continue; // sudah tugas baru
        const steps = reportRoute(agent, next.agents, next.departments, done.title);
        if (steps.length) routes.set(agent.id, { steps, idx: 0, pauseUntil: 0, bubble: null });
      }
    }
    // Kejadian laporan baru diteruskan ke pop-up UI (penyaringan ruangan di UI).
    if (stateSeen && onReport) {
      const events = detectReportEvents(prevTaskStatus, prevTaskReview, tasks, next.agents, next.departments);
      if (events.length) {
        try { onReport(events); } catch (err) { console.error('[report-popup]', err); }
      }
    }
    prevTaskStatus.clear();
    prevTaskReview.clear();
    for (const t of tasks) {
      if (!t || !t.id) continue;
      prevTaskStatus.set(t.id, t.status);
      prevTaskReview.set(t.id, reviewSignature(t));
    }
    stateSeen = true;
    // Agen yang mulai bekerja/chat membatalkan rute lapor.
    for (const a of next.agents || []) {
      if ((a.status === 'working' || a.status === 'chatting') && a.taskId) routes.delete(a.id);
    }
  }

  function moveDraw(dt, now) {
    if (!state) return;
    const step = (WALK_SPEED * dt) / 1000;
    for (const agent of state.agents || []) {
      let p = drawPos.get(agent.id);
      const goal = goalFor(agent);
      if (!p) {
        // Posisi awal: idle langsung di meja (bukan home lama).
        const start = (!agent.taskId && agent.status === 'idle') ? idleGoal(agent) : (agent.pos || goal);
        p = { x: start.x, y: start.y, facing: 1, moving: false };
        drawPos.set(agent.id, p);
      }
      const route = routes.get(agent.id);
      if (route && route.pauseUntil && now < route.pauseUntil) { p.moving = false; continue; }
      const dx = goal.x - p.x; const dy = goal.y - p.y;
      const dist = Math.hypot(dx, dy);
      if (dist <= Math.max(step, 0.6)) {
        p.x = goal.x; p.y = goal.y; p.moving = false;
        if (route) {
          const cur = route.steps[route.idx];
          if (cur && cur.pauseMs && !route.pauseUntil) {
            route.pauseUntil = now + cur.pauseMs;
            route.bubble = cur.bubble || null;
          } else {
            route.idx += 1;
            route.pauseUntil = 0;
            route.bubble = null;
            if (route.idx >= route.steps.length) routes.delete(agent.id);
          }
        }
      } else {
        p.x += (dx / dist) * step;
        p.y += (dy / dist) * step;
        p.moving = true;
        if (Math.abs(dx) > 2) p.facing = dx < 0 ? -1 : 1;
      }
    }
  }

  function drawWorld(now, dt) {
    ctx.save();
    applyCamera();
    drawBackground(now);
    drawRooms(now);
    if (state) {
      for (const agent of state.agents || []) {
        if (agent.desk) desk(agent.desk.x, agent.desk.y, skinColor(agent), now, !!agent.isHead);
      }
      moveDraw(dt, now);
      // Urut kedalaman: yang lebih bawah digambar terakhir.
      const sorted = [...(state.agents || [])].sort((a, b) => (drawPos.get(a.id)?.y || 0) - (drawPos.get(b.id)?.y || 0));
      for (const agent of sorted) {
        const p = drawPos.get(agent.id);
        if (p) sprite(agent, p, now);
      }
    }
    // Vignette + kedalaman lembut di tepi dunia (fokus ke tengah kantor)
    const vig = ctx.createRadialGradient(W / 2, H * 0.46, H * 0.34, W / 2, H * 0.5, W * 0.62);
    vig.addColorStop(0, 'rgba(40,55,90,0)');
    vig.addColorStop(0.78, 'rgba(40,55,90,0.05)');
    vig.addColorStop(1, 'rgba(35,48,82,0.24)');
    ctx.fillStyle = vig; ctx.fillRect(0, 0, W, H);
    const topGlow = ctx.createLinearGradient(0, 0, 0, 190);
    topGlow.addColorStop(0, 'rgba(255,226,155,0.20)');
    topGlow.addColorStop(1, 'rgba(255,226,155,0)');
    ctx.fillStyle = topGlow; ctx.fillRect(0, 0, W, 190);
    ctx.restore();

    ctx.setTransform(renderScale, 0, 0, renderScale, 0, 0);
    const viewW = canvas.width / renderScale;
    const viewH = canvas.height / renderScale;
    rr(10, 10, 268, 26, 8, 'rgba(255,255,255,.88)', 'rgba(100,116,139,.35)');
    ctx.beginPath(); ctx.arc(22, 23, 4, 0, Math.PI * 2); ctx.fillStyle = '#0284c7'; ctx.fill();
    text('AGENT OFFICE HQ  •  Zoom: scroll  •  Pan: drag', 32, 27, '#334155', 10);
    rr(viewW - 130, 10, 120, 26, 8, 'rgba(255,255,255,.88)', 'rgba(100,116,139,.35)');
    text(`Skala ${Math.round(cam.z * 100)}%`, viewW - 70, 27, '#334155', 10, 'center');
    const nowStr = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
    text(nowStr, viewW - 16, viewH - 14, '#64748b', 10, 'right', true);
  }

  function frame(now) {
    const dt = Math.min(80, now - last);
    last = now;
    ctx.setTransform(renderScale, 0, 0, renderScale, 0, 0);
    ctx.imageSmoothingEnabled = renderScale >= 2;
    ctx.clearRect(0, 0, canvas.width / renderScale, canvas.height / renderScale);
    drawWorld(now, dt);
    requestAnimationFrame(frame);
  }

  /* ================================ Input ================================= */

  function pointFromEvent(e) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = (canvas.width / renderScale) / rect.width;
    const scaleY = (canvas.height / renderScale) / rect.height;
    return { x: (e.clientX - rect.left) * scaleX, y: (e.clientY - rect.top) * scaleY };
  }

  function findAgent(screenPt) {
    if (!state) return null;
    const pt = screenToWorld(screenPt);
    let found = null; let best = 28 / cam.z;
    for (const agent of state.agents || []) {
      const p = drawPos.get(agent.id);
      if (!p) continue;
      const d = Math.hypot(p.x - pt.x, p.y - 14 - pt.y);
      if (d < best) { best = d; found = agent; }
    }
    return found;
  }

  /* =============================== API publik ============================= */

  function setMode(next) {
    view = next === 'retro' ? 'retro' : 'hd';
    renderScale = view === 'retro' ? 1 : 2;
    canvas.width = Math.round(960 * renderScale);
    canvas.height = Math.round(540 * renderScale);
    if (cam.z === 1 && cam.x === 0 && cam.y === 0) fitToView();
    else clampCam();
    return view === 'retro' ? 'retro' : '3d';
  }
  function setHD(on) { return setMode(on ? 'hd' : 'retro'); }

  function init(el, selectFn) {
    canvas = el;
    ctx = canvas.getContext('2d');
    onSelect = typeof selectFn === 'function' ? selectFn : () => {};
    setMode('hd');
    fitToView();
    canvas.addEventListener('click', (e) => {
      if (dragging && dragStart && (Math.abs(e.clientX - dragStart.cx) > 3 || Math.abs(e.clientY - dragStart.cy) > 3)) return;
      const agent = findAgent(pointFromEvent(e));
      if (agent) { selectedId = agent.id; onSelect(agent.id); }
    });
    canvas.addEventListener('mousemove', (e) => {
      if (dragging && dragStart) {
        const rect = canvas.getBoundingClientRect();
        cam.x = camStart.x - (e.clientX - dragStart.cx) * (canvas.width / renderScale / rect.width);
        cam.y = camStart.y - (e.clientY - dragStart.cy) * (canvas.height / renderScale / rect.height);
        clampCam();
      }
      const agent = findAgent(pointFromEvent(e));
      hoverId = agent ? agent.id : null;
      canvas.style.cursor = dragging ? 'grabbing' : (agent ? 'pointer' : 'grab');
    });
    canvas.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      dragStart = { cx: e.clientX, cy: e.clientY };
      camStart = { x: cam.x, y: cam.y };
      canvas.style.cursor = 'grabbing';
    });
    window.addEventListener('mouseup', () => { dragging = false; dragStart = null; });
    canvas.addEventListener('mouseleave', () => { hoverId = null; dragging = false; dragStart = null; });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const pt = pointFromEvent(e);
      const before = screenToWorld(pt);
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      cam.z = Math.max(0.35, Math.min(3, cam.z * factor));
      cam.x = before.x * cam.z - pt.x;
      cam.y = before.y * cam.z - pt.y;
      clampCam();
    }, { passive: false });
    requestAnimationFrame(frame);
  }

  function setState(nextState) {
    if (nextState) onStateTransitions(nextState);
    state = nextState;
  }
  function setSkins(skins) { agentSkins = skins && typeof skins === 'object' ? skins : {}; }

  function setReportHandler(fn) { onReport = typeof fn === 'function' ? fn : null; }

  const api = {
    init, setState, setMode, setHD, setSkins, setReportHandler, drawPortrait,
    fitToView: () => fitToView(),
    // Diekspos untuk tes terisolasi logika rute & pop-up (tanpa canvas).
    _route: { idleGoal, headOf, pathPoints, reportRoute, detectCompletions, goalFor, routes },
    _popup: {
      POPUP_ROOMS, roomOfAgent, expressionFor, reviewSignature,
      detectReportEvents, shouldShowReport, createReportQueue,
    },
    _looks: LOOKS,
  };
  if (typeof window !== 'undefined') window.Office = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
