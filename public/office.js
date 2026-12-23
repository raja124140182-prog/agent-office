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
  // outfit: suit|hoodie|vest|labcoat|sweater|jacket|shirt
  const LOOKS = {
    nova:   { skin: '#e8b48c', hair: '#2b2118', hairStyle: 'short',    outfit: 'suit',    cloth: '#1e3a5f', inner: '#ffffff', acc: 'tie',        accColor: '#b91c1c' },
    echo:   { skin: '#f7d7b8', hair: '#5b3a24', hairStyle: 'bun',      outfit: 'shirt',   cloth: '#0f766e', inner: '#ecfdf5', acc: 'headset',    accColor: '#334155' },
    kai:    { skin: '#c98d64', hair: '#141414', hairStyle: 'spiky',    outfit: 'hoodie',  cloth: '#166534', inner: '#dcfce7', acc: 'none',       accColor: '#facc15' },
    sage:   { skin: '#f3c9a4', hair: '#6b7280', hairStyle: 'short',    outfit: 'sweater', cloth: '#1d4ed8', inner: '#dbeafe', acc: 'glasses',    accColor: '#1f2937', beard: '#6b7280' },
    pixel:  { skin: '#f7d7b8', hair: '#7c2d12', hairStyle: 'bob',      outfit: 'sweater', cloth: '#db2777', inner: '#fdf2f8', acc: 'beret',      accColor: '#9d174d' },
    bolt:   { skin: '#a9714b', hair: '#141414', hairStyle: 'shaved',   outfit: 'vest',    cloth: '#ea580c', inner: '#334155', acc: 'cap',        accColor: '#9a3412' },
    aegis:  { skin: '#e8b48c', hair: '#3b2a20', hairStyle: 'short',    outfit: 'jacket',  cloth: '#5b21b6', inner: '#ede9fe', acc: 'badge',      accColor: '#f59e0b' },
    rin:    { skin: '#f3c9a4', hair: '#0f766e', hairStyle: 'ponytail', outfit: 'hoodie',  cloth: '#0e7490', inner: '#ecfeff', acc: 'earring',    accColor: '#facc15' },
    dev:    { skin: '#c98d64', hair: '#20263f', hairStyle: 'curly',    outfit: 'shirt',   cloth: '#14532d', inner: '#f0fdf4', acc: 'glasses',    accColor: '#111827', beard: '#20263f' },
    rex:    { skin: '#f7d7b8', hair: '#b45309', hairStyle: 'spiky',    outfit: 'jacket',  cloth: '#15803d', inner: '#fef9c3', acc: 'neckphones', accColor: '#111827' },
    neo:    { skin: '#e8b48c', hair: '#6d28d9', hairStyle: 'fringe',   outfit: 'hoodie',  cloth: '#4c1d95', inner: '#ede9fe', acc: 'headphones', accColor: '#111827' },
    atlas:  { skin: '#a9714b', hair: '#141414', hairStyle: 'short',    outfit: 'vest',    cloth: '#0369a1', inner: '#e0f2fe', acc: 'cap',        accColor: '#075985' },
    ivy:    { skin: '#f7d7b8', hair: '#166534', hairStyle: 'long',     outfit: 'sweater', cloth: '#65a30d', inner: '#f7fee7', acc: 'flower',     accColor: '#f472b6' },
    leo:    { skin: '#c98d64', hair: '#3b2a20', hairStyle: 'short',    outfit: 'shirt',   cloth: '#1e40af', inner: '#eff6ff', acc: 'glasses',    accColor: '#78350f', beard: '#3b2a20' },
    quinn:  { skin: '#f3c9a4', hair: '#111827', hairStyle: 'bob',      outfit: 'jacket',  cloth: '#0f766e', inner: '#f0fdfa', acc: 'book',       accColor: '#0f766e' },
    muse:   { skin: '#a9714b', hair: '#1f130c', hairStyle: 'long',     outfit: 'sweater', cloth: '#be185d', inner: '#fdf2f8', acc: 'earring',    accColor: '#fbbf24' },
    ari:    { skin: '#f7d7b8', hair: '#92400e', hairStyle: 'bun',      outfit: 'shirt',   cloth: '#ec4899', inner: '#ffffff', acc: 'glasses',    accColor: '#9d174d' },
    noa:    { skin: '#e8b48c', hair: '#0ea5e9', hairStyle: 'ponytail', outfit: 'jacket',  cloth: '#f59e0b', inner: '#fffbeb', acc: 'palette',    accColor: '#b45309' },
    skye:   { skin: '#f3c9a4', hair: '#7c3aed', hairStyle: 'curly',    outfit: 'jacket',  cloth: '#7e22ce', inner: '#faf5ff', acc: 'scarf',      accColor: '#facc15' },
    mira:   { skin: '#c98d64', hair: '#111827', hairStyle: 'ponytail', outfit: 'vest',    cloth: '#c2410c', inner: '#fff7ed', acc: 'wrench',     accColor: '#64748b' },
    zen:    { skin: '#f3c9a4', hair: '#334155', hairStyle: 'fringe',   outfit: 'hoodie',  cloth: '#9a3412', inner: '#ffedd5', acc: 'headphones', accColor: '#7c2d12' },
    pio:    { skin: '#f7d7b8', hair: '#b45309', hairStyle: 'spiky',    outfit: 'shirt',   cloth: '#f97316', inner: '#ffffff', acc: 'goggles',    accColor: '#0ea5e9' },
    orion:  { skin: '#a9714b', hair: '#e5e7eb', hairStyle: 'short',    outfit: 'vest',    cloth: '#475569', inner: '#f1f5f9', acc: 'goggles',    accColor: '#f59e0b', beard: '#e5e7eb' },
    lumen:  { skin: '#f7d7b8', hair: '#475569', hairStyle: 'bob',      outfit: 'labcoat', cloth: '#f8fafc', inner: '#7c3aed', acc: 'glasses',    accColor: '#334155' },
    vera:   { skin: '#e8b48c', hair: '#7f1d1d', hairStyle: 'bun',      outfit: 'jacket',  cloth: '#6d28d9', inner: '#f5f3ff', acc: 'magnifier',  accColor: '#38bdf8' },
    jin:    { skin: '#f3c9a4', hair: '#111827', hairStyle: 'fringe',   outfit: 'hoodie',  cloth: '#5b21b6', inner: '#ede9fe', acc: 'cap',        accColor: '#4c1d95' },
    tess:   { skin: '#c98d64', hair: '#db2777', hairStyle: 'ponytail', outfit: 'sweater', cloth: '#8b5cf6', inner: '#f5f3ff', acc: 'controller', accColor: '#1f2937' },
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
    r(-6, -39, 5, 2, 'rgba(255,255,255,0.30)');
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
      // Kepala
      rr(-7, -38, 14, 14, 5, skin, 'rgba(58,47,42,0.35)');
      // Wajah: mata mengikuti arah, alis, mulut, rona pipi
      const blinkNow = !moving && ((Math.floor((time || 0) / 2600) + hsh) % 3 === 0)
        && ((time || 0) % 2600) < 150;
      const glance = moving ? facing : (Math.sin((time || 0) / 2400 + hsh * 1.3) > 0.55 ? 1.6 : Math.sin((time || 0) / 2400 + hsh * 1.3) < -0.55 ? -1.6 : facing * 0.6);
      if (blinkNow) {
        r(-4, -29.6, 3, 1.1, '#243447'); r(2, -29.6, 3, 1.1, '#243447');
      } else {
        r(-4 + glance, -31, 3, 3.4, '#243447'); r(2 + glance, -31, 3, 3.4, '#243447');
        r(-3 + glance, -31, 1.1, 1.1, '#fff'); r(3 + glance, -31, 1.1, 1.1, '#fff');
      }
      r(-4 + facing, -33, 3, 1, hair); r(2 + facing, -33, 3, 1, hair);
      r(-1 + facing, -27, 3, 1, '#9a5b4f');
      r(-6, -28, 3, 2, 'rgba(244,114,182,0.45)'); r(4, -28, 3, 2, 'rgba(244,114,182,0.45)');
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
   * Gambar potret setengah badan besar agen ke canvas dialog laporan,
   * prosedural dari LOOKS yang sama dengan sprite kantor (rambut mengalir,
   * torso pakaian khas, aksesori peran, ekspresi jelas). Latar ruangan
   * terang dengan jendela dan sinar matahari. True bila tergambar.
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
      // Latar: dinding terang, jendela besar + god rays, lantai, tanaman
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
      ctx.beginPath(); ctx.arc(pw * 0.85, ph * 0.15, pw * 0.055, 0, Math.PI * 2);
      ctx.fillStyle = '#ffd54f'; ctx.fill();
      ctx.beginPath(); ctx.arc(pw * 0.85, ph * 0.15, pw * 0.09, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,213,79,0.28)'; ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.95)';
      ctx.beginPath(); ctx.ellipse(pw * 0.68, ph * 0.30, pw * 0.09, ph * 0.032, 0, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(pw * 0.80, ph * 0.36, pw * 0.07, ph * 0.026, 0, 0, Math.PI * 2); ctx.fill();
      r(pw * 0.742, ph * 0.07, 4, ph * 0.36, '#ffffff');
      r(pw * 0.585, ph * 0.245, pw * 0.33, 4, '#ffffff');
      // Sinar matahari miring dari jendela
      ctx.beginPath();
      ctx.moveTo(pw * 0.60, ph * 0.08); ctx.lineTo(pw * 0.92, ph * 0.08);
      ctx.lineTo(pw * 0.62, ph * 0.96); ctx.lineTo(pw * 0.08, ph * 0.96);
      ctx.closePath();
      const ray = ctx.createLinearGradient(pw * 0.8, 0, pw * 0.3, ph);
      ray.addColorStop(0, 'rgba(255,232,160,0.34)');
      ray.addColorStop(1, 'rgba(255,232,160,0)');
      ctx.fillStyle = ray; ctx.fill();
      drawPlant(pw * 0.12, ph * 0.90, 0);
      // Cahaya lembut di belakang karakter
      const glow = ctx.createRadialGradient(pw / 2, ph * 0.42, 10, pw / 2, ph * 0.42, pw * 0.62);
      glow.addColorStop(0, 'rgba(255,244,205,0.55)');
      glow.addColorStop(1, 'rgba(255,244,205,0)');
      ctx.fillStyle = glow; ctx.fillRect(0, 0, pw, ph);

      const sk = skinOf(agent);
      const look = lookOf(agent);
      const c = sk.color || (look && look.cloth) || agent.color || '#94a3b8';
      const shape = sk.shape || 'human';
      const acc = sk.accessory || 'none';
      const hsh = hashOf(agent.id);
      const skin = (look && look.skin) || SKIN_TONES[hsh % SKIN_TONES.length];
      const hair = (look && look.hair) || HAIR_COLORS[hsh % HAIR_COLORS.length];
      const hairStyle = (look && look.hairStyle) || ['short', 'long', 'fringe', 'spiky'][hsh % 4];
      const outfit = (look && look.outfit) || 'jacket';
      const inner = (look && look.inner) || '#eef2ff';
      const accColor = (look && look.accColor) || c;

      ctx.save();
      // Setengah badan: satuan lokal lebar ~68, tinggi ~96, kaki di luar bingkai
      const scale = Math.min(pw / 74, ph / 98);
      ctx.translate(pw / 2, ph * 1.005);
      ctx.scale(scale, scale);
      ellipse(0, -3, 30, 6, 'rgba(70,90,120,0.30)');

      if (shape !== 'human') {
        ctx.save();
        ctx.translate(0, -6); ctx.scale(2.1, 2.1); ctx.translate(0, 8);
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
          ctx.beginPath(); ctx.moveTo(-12, -27); ctx.lineTo(-8, -38); ctx.lineTo(-3, -27); ctx.fillStyle = c; ctx.fill();
          ctx.beginPath(); ctx.moveTo(3, -27); ctx.lineTo(8, -38); ctx.lineTo(12, -27); ctx.fillStyle = c; ctx.fill();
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
        // Rambut belakang mengalir di belakang bahu (long/bob/ponytail/curly)
        if (hairStyle === 'long' || hairStyle === 'bob' || hairStyle === 'curly') {
          const drop = hairStyle === 'long' ? 2 : hairStyle === 'bob' ? -16 : -22;
          ctx.beginPath();
          ctx.moveTo(-19, -72);
          ctx.quadraticCurveTo(-26, -46, -21, drop);
          ctx.quadraticCurveTo(-13, drop + 7, -8, drop - 2);
          ctx.lineTo(8, drop - 2);
          ctx.quadraticCurveTo(13, drop + 7, 21, drop);
          ctx.quadraticCurveTo(26, -46, 19, -72);
          ctx.quadraticCurveTo(0, -86, -19, -72);
          ctx.closePath(); ctx.fillStyle = hair; ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.16)';
          ctx.fillRect(-19, -66, 4, Math.max(10, drop + 58));
          ctx.fillRect(13, -62, 3, Math.max(8, drop + 50));
        }
        if (hairStyle === 'ponytail') {
          ctx.beginPath();
          ctx.moveTo(13, -78);
          ctx.quadraticCurveTo(28, -66, 25, -34);
          ctx.quadraticCurveTo(24, -16, 17, -8);
          ctx.quadraticCurveTo(13, -30, 11, -58);
          ctx.closePath(); ctx.fillStyle = hair; ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.18)'; ctx.fillRect(19, -64, 3, 34);
        }
        // Lengan di sisi torso + tangan
        ctx.beginPath();
        ctx.moveTo(-25, -38); ctx.lineTo(-33, -6); ctx.lineTo(-24, -2); ctx.lineTo(-18, -30);
        ctx.closePath(); ctx.fillStyle = shade(c, 0.80); ctx.fill();
        ctx.beginPath();
        ctx.moveTo(25, -38); ctx.lineTo(33, -6); ctx.lineTo(24, -2); ctx.lineTo(18, -30);
        ctx.closePath(); ctx.fillStyle = shade(c, 0.74); ctx.fill();
        ctx.beginPath(); ctx.arc(-27, -3, 5, 0, Math.PI * 2); ctx.fillStyle = skin; ctx.fill();
        ctx.beginPath(); ctx.arc(27, -3, 5, 0, Math.PI * 2); ctx.fillStyle = skin; ctx.fill();
        // Torso setengah badan: bahu lebar meruncing ke pinggang
        ctx.beginPath();
        ctx.moveTo(-27, -36);
        ctx.quadraticCurveTo(-14, -43, 0, -43);
        ctx.quadraticCurveTo(14, -43, 27, -36);
        ctx.lineTo(30, 2); ctx.lineTo(-30, 2);
        ctx.closePath();
        ctx.fillStyle = c; ctx.fill();
        ctx.strokeStyle = 'rgba(58,47,42,0.45)'; ctx.lineWidth = 1.4; ctx.stroke();
        // Cahaya dari kanan + bayangan kiri torso
        ctx.save(); ctx.clip();
        const torsoLight = ctx.createLinearGradient(-30, 0, 30, 0);
        torsoLight.addColorStop(0, 'rgba(40,50,80,0.20)');
        torsoLight.addColorStop(0.55, 'rgba(255,255,255,0)');
        torsoLight.addColorStop(1, 'rgba(255,240,200,0.28)');
        ctx.fillStyle = torsoLight; ctx.fillRect(-30, -44, 60, 48);
        ctx.restore();
        // Detail pakaian khas skala besar
        if (outfit === 'suit') {
          ctx.beginPath(); ctx.moveTo(-8, -42); ctx.lineTo(8, -42); ctx.lineTo(4, -8); ctx.lineTo(-4, -8);
          ctx.closePath(); ctx.fillStyle = inner; ctx.fill();
          ctx.beginPath(); ctx.moveTo(-27, -36); ctx.lineTo(-8, -42); ctx.lineTo(-12, -16); ctx.lineTo(-24, -20);
          ctx.closePath(); ctx.fillStyle = shade(c, 0.70); ctx.fill();
          ctx.beginPath(); ctx.moveTo(27, -36); ctx.lineTo(8, -42); ctx.lineTo(12, -16); ctx.lineTo(24, -20);
          ctx.closePath(); ctx.fillStyle = shade(c, 0.70); ctx.fill();
          r(-20, -24, 7, 4, '#ffffff');
        } else if (outfit === 'hoodie') {
          ctx.beginPath(); ctx.moveTo(-8, -42); ctx.lineTo(8, -42); ctx.lineTo(5, -26); ctx.lineTo(-5, -26);
          ctx.closePath(); ctx.fillStyle = inner; ctx.fill();
          ctx.beginPath(); ctx.arc(0, -43, 14, Math.PI * 0.95, Math.PI * 2.05);
          ctx.strokeStyle = shade(c, 0.72); ctx.lineWidth = 6; ctx.stroke();
          r(-3.4, -40, 2.6, 13, '#ffffff'); r(1.2, -40, 2.6, 13, '#ffffff');
          rr(-15, -17, 30, 13, 4, shade(c, 0.84), 'rgba(58,47,42,0.30)');
        } else if (outfit === 'vest') {
          ctx.beginPath(); ctx.moveTo(-8, -42); ctx.lineTo(8, -42); ctx.lineTo(6, 0); ctx.lineTo(-6, 0);
          ctx.closePath(); ctx.fillStyle = inner; ctx.fill();
          r(-27, -27, 19, 5, '#e2e8f0'); r(8, -27, 19, 5, '#e2e8f0');
          r(-28, -14, 20, 5, '#e2e8f0'); r(8, -14, 20, 5, '#e2e8f0');
          r(-2, -42, 4, 42, shade(c, 0.58));
        } else if (outfit === 'labcoat') {
          ctx.beginPath(); ctx.moveTo(-8, -42); ctx.lineTo(8, -42); ctx.lineTo(6, 0); ctx.lineTo(-6, 0);
          ctx.closePath(); ctx.fillStyle = inner; ctx.fill();
          ctx.beginPath(); ctx.moveTo(-27, -36); ctx.lineTo(-8, -42); ctx.lineTo(-6, 0); ctx.lineTo(-30, 0);
          ctx.closePath(); ctx.fillStyle = '#ffffff'; ctx.fill();
          ctx.beginPath(); ctx.moveTo(27, -36); ctx.lineTo(8, -42); ctx.lineTo(6, 0); ctx.lineTo(30, 0);
          ctx.closePath(); ctx.fillStyle = '#f1f5f9'; ctx.fill();
          r(12, -27, 7, 7, accColor); r(-22, -15, 10, 7, '#e2e8f0');
        } else if (outfit === 'sweater') {
          r(-28, -29, 56, 6, inner); r(-29, -16, 58, 6, shade(c, 0.76));
          rr(-9, -44, 18, 7, 3, inner, null);
        } else if (outfit === 'shirt') {
          ctx.beginPath(); ctx.moveTo(-8, -42); ctx.lineTo(8, -42); ctx.lineTo(5, 0); ctx.lineTo(-5, 0);
          ctx.closePath(); ctx.fillStyle = inner; ctx.fill();
          r(-1.6, -42, 3.2, 42, shade(c, 0.68));
          [-34, -25, -16, -7].forEach((by) => {
            ctx.beginPath(); ctx.arc(0, by, 1.7, 0, Math.PI * 2); ctx.fillStyle = '#ffffff'; ctx.fill();
          });
          rr(-22, -29, 10, 10, 2, shade(c, 0.86), 'rgba(58,47,42,0.30)');
        } else { // jacket
          ctx.beginPath(); ctx.moveTo(-8, -42); ctx.lineTo(8, -42); ctx.lineTo(5, 0); ctx.lineTo(-5, 0);
          ctx.closePath(); ctx.fillStyle = inner; ctx.fill();
          r(-1.8, -42, 3.6, 42, shade(c, 0.60));
          r(-24, -12, 11, 4, shade(c, 0.74)); r(13, -12, 11, 4, shade(c, 0.74));
        }
        r(-30, -5, 60, 5, shade(c, 0.52));
        r(-4, -5, 8, 5, '#f5c451');
        if (agent.isHead) {
          ctx.beginPath(); ctx.arc(-19, -31, 3.4, 0, Math.PI * 2);
          ctx.fillStyle = '#f5c451'; ctx.fill();
          ctx.strokeStyle = '#b45309'; ctx.lineWidth = 1; ctx.stroke();
        }
        // Leher + kepala besar berekspresi
        r(-6, -50, 12, 10, shade(skin, 0.92));
        ctx.beginPath(); ctx.arc(-15.5, -61, 4, 0, Math.PI * 2); ctx.fillStyle = skin; ctx.fill();
        ctx.beginPath(); ctx.arc(15.5, -61, 4, 0, Math.PI * 2); ctx.fillStyle = skin; ctx.fill();
        rr(-15, -79, 30, 33, 11, skin, 'rgba(58,47,42,0.32)');
        const faceLight = ctx.createLinearGradient(-15, 0, 15, 0);
        faceLight.addColorStop(0, 'rgba(120,80,60,0.10)');
        faceLight.addColorStop(0.6, 'rgba(255,255,255,0)');
        faceLight.addColorStop(1, 'rgba(255,240,200,0.22)');
        ctx.fillStyle = faceLight; ctx.fillRect(-15, -79, 30, 33);
        if (look && look.beard) {
          ctx.save();
          ctx.translate(0, -62.5); ctx.scale(1.95, 1.95); ctx.translate(0, 31);
          rr(-6, -28.6, 12, 5.4, 2.6, look.beard, null);
          ctx.restore();
        }
        ctx.save();
        ctx.translate(0, -62.5); ctx.scale(1.95, 1.95); ctx.translate(0, 31);
        drawExpression(expression, hair);
        ctx.restore();
        // Rambut depan + aksesori peran skala potret
        ctx.save();
        ctx.translate(0, -62.5); ctx.scale(1.95, 1.95); ctx.translate(0, 31);
        drawHair(hairStyle, hair);
        if (look && !(acc === 'glasses' && look.acc === 'glasses')) {
          drawAcc(look.acc, accColor, c, skin, 1);
        }
        ctx.restore();
      }
      if (acc === 'hat' || acc === 'glasses' || acc === 'antenna') {
        ctx.save();
        ctx.translate(0, -62.5); ctx.scale(1.95, 1.95); ctx.translate(0, 31);
        if (acc === 'hat') {
          r(-10, -40, 20, 3, '#334155'); rr(-6, -47, 12, 8, 2, '#334155', null); r(-6, -41, 12, 2, c);
        } else if (acc === 'glasses') {
          rr(-8, -33, 7, 5, 2, 'rgba(17,24,39,0.18)', '#111827');
          rr(1, -33, 7, 5, 2, 'rgba(17,24,39,0.18)', '#111827');
          r(-1, -31, 2, 1, '#111827');
        } else {
          r(-1, -46, 2, 8, c);
          ctx.beginPath(); ctx.arc(0, -47, 3.5, 0, Math.PI * 2); ctx.fillStyle = '#f5c451'; ctx.fill();
        }
        ctx.restore();
      }
      ctx.restore();
      // Vignette lembut bingkai potret
      const pv = ctx.createRadialGradient(pw / 2, ph * 0.45, ph * 0.28, pw / 2, ph * 0.5, ph * 0.72);
      pv.addColorStop(0, 'rgba(40,55,90,0)');
      pv.addColorStop(1, 'rgba(40,55,90,0.18)');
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
