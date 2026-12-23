/**
 * OfficeCanvas — kantor virtual pixel HD-2D (canvas 2D, tanpa aset eksternal).
 * Agen idle di meja masing-masing. Rute lapor interaktif (murni renderer,
 * dari transisi status tugas nyata di state):
 *  - pekerja selesai  -> jalan ke meja kepala divisinya, bubble laporan, kembali
 *  - kepala divisi selesai -> jalan menemui Nova, bubble, kembali
 *  - mulai bekerja -> jalan ke mejanya (target state)
 * API global: window.Office { init, setState, setMode, setHD, setSkins, fitToView }
 */
(function () {
  'use strict';

  const W = 1600;
  const H = 900;
  const WALK_SPEED = 150;
  const REPORT_PAUSE_MS = 2600;

  const ROOMS = [
    { id: 'leadership', name: 'LANTAI PIMPINAN', x: 330, y: 20, w: 940, h: 210, color: '#f5c451', floor: '#2a2440', floorAlt: '#322a4a', wall: '#3d3460' },
    { id: 'engineering', name: 'ENGINEERING', x: 30, y: 250, w: 500, h: 300, color: '#4ade80', floor: '#1d2b33', floorAlt: '#23343d', wall: '#2c4442' },
    { id: 'research', name: 'RESEARCH', x: 550, y: 250, w: 500, h: 300, color: '#60a5fa', floor: '#1c2738', floorAlt: '#223144', wall: '#2b3d5c' },
    { id: 'design', name: 'DESIGN', x: 1070, y: 250, w: 500, h: 300, color: '#f472b6', floor: '#2e2233', floorAlt: '#372a3d', wall: '#4a3350' },
    { id: 'ops', name: 'OPERATIONS', x: 30, y: 580, w: 500, h: 300, color: '#fb923c', floor: '#2e2721', floorAlt: '#382f28', wall: '#4d3a2c' },
    { id: 'qa', name: 'QUALITY ASSURANCE', x: 550, y: 580, w: 500, h: 300, color: '#a78bfa', floor: '#262238', floorAlt: '#2e2a44', wall: '#3d3760' },
    { id: 'lounge', name: 'LOUNGE & SERVER', x: 1070, y: 580, w: 500, h: 300, color: '#94a3b8', floor: '#232a33', floorAlt: '#2a323d', wall: '#37424f' },
  ];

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
  let stateSeen = false;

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
    for (let i = 0; i < 50; i++) {
      particles.push({ x: rnd(0, W), y: rnd(0, H), r: rnd(0.6, 2), a: rnd(0.05, 0.2), vx: rnd(-4, 4), vy: rnd(-3, 3), hue: Math.random() < 0.5 ? 190 : 260 });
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
    r(0, 0, W, H, '#0a0e1a');
    const g = ctx.createRadialGradient(800, 300, 60, 800, 450, 950);
    g.addColorStop(0, 'rgba(56,89,199,0.14)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ensureParticles();
    const t = (time || 0) / 1000;
    for (const p of particles) {
      const px = (p.x + Math.sin(t * 0.25 + p.y * 0.01) * 10 + W * 10) % W;
      const py = (p.y + Math.cos(t * 0.22 + p.x * 0.01) * 8 + H * 10) % H;
      ctx.beginPath(); ctx.arc(px, py, p.r, 0, Math.PI * 2);
      ctx.fillStyle = `hsla(${p.hue},90%,72%,${p.a})`; ctx.fill();
    }
  }

  function drawPlant(x, y) {
    ellipse(x, y + 8, 11, 4, 'rgba(0,0,0,0.35)');
    rr(x - 8, y - 2, 16, 13, 3, '#8a5632', '#5d3a20');
    r(x - 8, y - 2, 16, 3, '#a06a3e');
    const greens = ['#14532d', '#166534', '#15803d', '#22c55e'];
    [[0, -16, 12], [-8, -11, 8], [8, -12, 9], [-3, -23, 8], [5, -22, 7]].forEach(([dx, dy, rad], i) => {
      ctx.beginPath(); ctx.arc(x + dx, y + dy, rad, 0, Math.PI * 2);
      ctx.fillStyle = greens[i % greens.length]; ctx.fill();
    });
    r(x - 2, y - 20, 3, 3, '#4ade80'); r(x + 5, y - 14, 3, 3, '#86efac');
  }

  function drawRoom(room, time) {
    const { x, y, w, h } = room;
    const pulse = 0.5 + 0.5 * Math.sin((time || 0) / 1600 + x * 0.01);
    // Bayangan ruangan + cahaya lembut
    rr(x + 5, y + 8, w, h, 14, 'rgba(0,0,0,0.45)', null);
    const lg = ctx.createRadialGradient(x + w / 2, y + h * 0.32, 30, x + w / 2, y + h / 2, w * 0.72);
    lg.addColorStop(0, room.color + '26');
    lg.addColorStop(1, room.color + '00');
    ctx.fillStyle = lg; ctx.fillRect(x - 8, y - 8, w + 16, h + 16);

    // Lantai ubin dua warna (checker halus) + garis nat
    rr(x, y, w, h, 14, room.floor, room.color + '66');
    ctx.save();
    ctx.beginPath(); ctx.rect(x + 2, y + 2, w - 4, h - 4); ctx.clip();
    const tile = 40;
    for (let ty = y; ty < y + h; ty += tile) {
      for (let tx = x; tx < x + w; tx += tile) {
        if (((tx - x) / tile + (ty - y) / tile) % 2 === 0) r(tx, ty, tile, tile, room.floorAlt);
      }
    }
    ctx.strokeStyle = 'rgba(0,0,0,0.22)'; ctx.lineWidth = 1;
    for (let tx = x; tx <= x + w; tx += tile) { ctx.beginPath(); ctx.moveTo(tx, y); ctx.lineTo(tx, y + h); ctx.stroke(); }
    for (let ty = y; ty <= y + h; ty += tile) { ctx.beginPath(); ctx.moveTo(x, ty); ctx.lineTo(x + w, ty); ctx.stroke(); }
    // Karpet tengah ruangan
    rr(x + w * 0.22, y + h * 0.52, w * 0.56, h * 0.34, 16, room.color + '0d', room.color + '1c');
    ctx.restore();

    // Dinding atas berdimensi: bidang dinding, lis, baseboard, jendela/poster
    rr(x + 3, y + 3, w - 6, 46, 10, room.wall, null);
    r(x + 3, y + 3, w - 6, 5, shade('#ffffff', 0) === '#ffffff' ? room.color + '55' : room.color + '55');
    r(x + 3, y + 44, w - 6, 5, 'rgba(0,0,0,0.35)');
    r(x + 3, y + 49, w - 6, 2, room.color + '44');
    // Poster kecil di dinding kanan
    rr(x + w - 120, y + 10, 34, 24, 3, room.color + '33', room.color + '77');
    r(x + w - 114, y + 16, 22, 3, room.color + 'aa'); r(x + w - 114, y + 22, 16, 3, room.color + '66');
    text(room.name, x + 20, y + 31, room.color, 13, 'left', true);
    text(room.id === 'leadership' ? 'PIMPINAN' : 'DIVISI', x + w - 18, y + 31, room.color + 'cc', 9, 'right', true);
    r(x + 20, y + 37, 60 + pulse * 26, 2, room.color + '88');
  }

  function drawRooms(time) {
    for (const room of ROOMS) drawRoom(room, time);

    // Meja rapat pimpinan
    const mx = 800; const my = 176;
    ellipse(mx, my + 40, 104, 18, 'rgba(0,0,0,0.4)');
    rr(mx - 94, my - 36, 188, 72, 20, '#453763', '#7a67a3');
    rr(mx - 94, my - 36, 188, 16, 8, '#57477c', null);
    rr(mx - 80, my - 18, 160, 44, 14, '#3c3159', null);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const cx = mx + Math.cos(a) * 116; const cy = my + Math.sin(a) * 54;
      ellipse(cx, cy + 8, 13, 4, 'rgba(0,0,0,0.35)');
      rr(cx - 11, cy - 8, 22, 16, 6, '#2a3a63', '#46609c');
      rr(cx - 11, cy - 8, 22, 6, 3, '#38507f', null);
    }
    text('MEJA RAPAT', mx, my + 5, '#e2d4ff', 10, 'center', true);
    drawPlant(372, 196); drawPlant(1228, 196);

    // Lounge & server
    const lx = 1070; const ly = 580;
    ellipse(lx + 395, ly + 266, 44, 8, 'rgba(0,0,0,0.4)');
    rr(lx + 360, ly + 168, 72, 94, 8, '#1b2742', '#3d4f73');
    rr(lx + 368, ly + 176, 56, 78, 4, '#0c1425', null);
    for (let i = 0; i < 7; i++) {
      const on = (Math.floor((time || 0) / 260) + i) % 3 !== 0;
      r(lx + 374, ly + 182 + i * 10, 6, 4, on ? '#4ade80' : '#1f6b45');
      r(lx + 384, ly + 182 + i * 10, 26, 4, (i + Math.floor((time || 0) / 420)) % 4 === 0 ? '#60a5fa' : '#1e3a5f');
    }
    text('SERVER', lx + 396, ly + 278, '#aebdd4', 9, 'center', true);
    // Sofa lounge
    ellipse(lx + 180, ly + 246, 96, 14, 'rgba(0,0,0,0.35)');
    rr(lx + 92, ly + 196, 176, 44, 14, '#33507a', '#4a6ea3');
    rr(lx + 92, ly + 184, 176, 26, 12, '#3d5f8f', null);
    r(lx + 176, ly + 188, 4, 48, 'rgba(0,0,0,0.25)');
    rr(lx + 104, ly + 202, 30, 20, 6, '#f5c451', null);
    rr(lx + 226, ly + 202, 30, 20, 6, '#f472b6', null);
    text('LOUNGE', lx + 180, ly + 268, '#aebdd4', 9, 'center', true);
    // Coffee corner
    rr(lx + 56, ly + 198, 30, 50, 6, '#2a3a63', '#4a6ea3');
    rr(lx + 54, ly + 190, 34, 11, 4, '#60a5fa', null);
    for (let i = 0; i < 3; i++) {
      const yy = ly + 184 - (((time || 0) / 130 + i * 16) % 36);
      r(lx + 69 + Math.sin((time || 0) / 450 + i) * 4, yy, 3, 5, 'rgba(147,197,253,0.6)');
    }
    text('COFFEE', lx + 71, ly + 264, '#aebdd4', 9, 'center', true);
    drawPlant(lx + 42, ly + 92); drawPlant(lx + 458, ly + 92);
  }

  function desk(dx, dy, color, time, isHead) {
    const flick = 0.6 + 0.4 * Math.sin((time || 0) / 520 + dx * 0.07);
    ellipse(dx, dy + 12, 46, 9, 'rgba(0,0,0,0.4)');
    // Kursi (belakang meja)
    rr(dx - 14, dy - 2, 28, 20, 7, '#26355c', '#3d5484');
    rr(dx - 14, dy - 2, 28, 7, 3, '#33497a', null);
    // Kaki + permukaan meja berdimensi
    r(dx - 38, dy - 12, 6, 22, '#33284a'); r(dx + 32, dy - 12, 6, 22, '#33284a');
    rr(dx - 44, dy - 26, 88, 15, 4, '#5d4a73', '#8570a3');
    rr(dx - 44, dy - 26, 88, 6, 3, '#71608c', null);
    r(dx - 44, dy - 13, 88, 2, 'rgba(0,0,0,0.3)');
    // Keyboard, mug, kertas
    rr(dx - 15, dy - 20, 30, 7, 2, '#1c2742', '#3d5484');
    for (let i = 0; i < 6; i++) r(dx - 12 + i * 5, dy - 18, 3, 3, '#46609c');
    rr(dx - 34, dy - 32, 8, 9, 2, color, null); r(dx - 26, dy - 29, 3, 4, color);
    r(dx - 36, dy - 21, 12, 8, '#e8eeff'); r(dx - 34, dy - 19, 8, 1, '#94a3b8'); r(dx - 34, dy - 16, 6, 1, '#94a3b8');
    // Monitor dengan cahaya layar
    const mg = ctx.createRadialGradient(dx + 25, dy - 44, 2, dx + 25, dy - 44, 34);
    mg.addColorStop(0, color + '40'); mg.addColorStop(1, color + '00');
    ctx.fillStyle = mg; ctx.beginPath(); ctx.arc(dx + 25, dy - 44, 34, 0, Math.PI * 2); ctx.fill();
    rr(dx + 6, dy - 58, 38, 26, 3, '#0a1020', '#46609c');
    rr(dx + 9, dy - 55, 32, 20, 2, '#0e1a30', null);
    r(dx + 9, dy - 55, 32, 4, color + 'aa');
    const blink = (Math.floor((time || 0) / 700) + dx) % 5 === 0;
    r(dx + 12, dy - 48, 7, 2, blink ? '#e8eeff' : color);
    r(dx + 14, dy - 44, 10 + Math.round(flick * 9), 2, color + 'cc');
    r(dx + 14, dy - 40, 8 + Math.round((1 - flick) * 9), 2, color + '88');
    r(dx + 22, dy - 32, 6, 6, '#33415f'); r(dx + 16, dy - 27, 18, 3, '#26355c');
    if (isHead) {
      ctx.beginPath();
      ctx.moveTo(dx - 11, dy - 62); ctx.lineTo(dx - 7, dy - 70); ctx.lineTo(dx - 2, dy - 63);
      ctx.lineTo(dx + 2, dy - 71); ctx.lineTo(dx + 7, dy - 63); ctx.lineTo(dx + 11, dy - 70);
      ctx.lineTo(dx + 11, dy - 60); ctx.lineTo(dx - 11, dy - 60); ctx.closePath();
      ctx.fillStyle = '#f5c451'; ctx.fill();
      r(dx - 2, dy - 64, 4, 3, '#f472b6');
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
    rr(bx + 2, by + 3, w, 24, 8, 'rgba(0,0,0,0.35)', null);
    rr(bx, by, w, 24, 8, '#f2f6ff', '#b9c8f2');
    ctx.beginPath();
    ctx.moveTo(px - 6, by + 24); ctx.lineTo(px + 6, by + 24); ctx.lineTo(px, by + 31);
    ctx.closePath(); ctx.fillStyle = '#f2f6ff'; ctx.fill();
    ctx.fillStyle = '#1b2440'; ctx.textAlign = 'left';
    ctx.fillText(textMsg, bx + 10, by + 16);
  }

  function sprite(agent, p, time) {
    const px = p.x; const py = p.y;
    const sk = skinOf(agent);
    const c = sk.color || agent.color || '#94a3b8';
    const shape = sk.shape || 'human';
    const acc = sk.accessory || 'none';
    const s = skinNum(sk.scale, 1, 0.6, 1.6) * 1.18;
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
      ctx.fillStyle = halo + '26'; ctx.fill();
      ctx.beginPath(); ctx.arc(0, -16, 15 + pulse * 2, 0, Math.PI * 2);
      ctx.strokeStyle = halo + '66'; ctx.lineWidth = 1.5; ctx.stroke();
    }

    ellipse(0, 1, 11, 3.5, 'rgba(0,0,0,0.45)');
    ctx.translate(0, bob);

    // Kaki + sepatu (animasi jalan 4 frame)
    const pants = shade(c, 0.45);
    r(-6 + legSwing * 0.6, -10, 5, 9, pants); r(1 - legSwing * 0.6, -10, 5, 9, shade(c, 0.38));
    r(-7 + legSwing * 0.6, -2, 7, 3, '#141a2c'); r(0 - legSwing * 0.6, -2, 7, 3, '#141a2c');

    if (shape === 'robot') {
      rr(-10, -26, 20, 17, 4, c, '#0a1020');
      rr(-10, -26, 20, 6, 3, shade(c, 1.25), null);
      rr(-7, -22, 14, 8, 2, '#dbeafe', null);
      r(-4 + facing, -19, 3, 3, '#1b2440'); r(2 + facing, -19, 3, 3, '#1b2440');
      r(-3, -13, 6, 2, '#0a1020');
      r(-14, -24 + armSwing, 4, 12, shade(c, 0.8)); r(10, -24 - armSwing, 4, 12, shade(c, 0.8));
    } else if (shape === 'blob') {
      ctx.beginPath(); ctx.ellipse(0, -17, 13, 12, 0, 0, Math.PI * 2); ctx.fillStyle = c; ctx.fill();
      ctx.beginPath(); ctx.ellipse(-4, -21, 5, 6, 0, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,255,255,0.35)'; ctx.fill();
      r(-5 + facing, -18, 3, 3, '#1b2440'); r(2 + facing, -18, 3, 3, '#1b2440');
      r(-2, -12, 5, 2, '#1b2440');
    } else if (shape === 'cat') {
      rr(-9, -24, 18, 15, 5, c, '#0a1020');
      rr(-9, -24, 18, 5, 2, shade(c, 1.25), null);
      ctx.beginPath(); ctx.moveTo(-9, -24); ctx.lineTo(-6, -33); ctx.lineTo(-2, -24); ctx.fillStyle = c; ctx.fill();
      ctx.beginPath(); ctx.moveTo(2, -24); ctx.lineTo(6, -33); ctx.lineTo(9, -24); ctx.fillStyle = c; ctx.fill();
      r(-7, -29, 2, 3, '#f9a8d4'); r(5, -29, 2, 3, '#f9a8d4');
      ctx.beginPath(); ctx.arc(0, -26, 7, 0, Math.PI * 2); ctx.fillStyle = '#f3c9a4'; ctx.fill();
      r(-4 + facing, -27, 2, 3, '#1b2440'); r(2 + facing, -27, 2, 3, '#1b2440');
      r(-1, -22, 3, 2, '#e11d63');
    } else if (shape === 'box') {
      rr(-11, -27, 22, 18, 3, c, '#0a1020');
      rr(-11, -27, 22, 6, 2, shade(c, 1.3), null);
      r(-8, -19, 16, 3, 'rgba(255,255,255,0.25)');
      r(-4 + facing, -15, 3, 3, '#0a1020'); r(2 + facing, -15, 3, 3, '#0a1020');
    } else {
      // Human pixel HD: pakaian warna divisi, lengan ayun, wajah + rambut detail
      const skin = SKIN_TONES[hsh % SKIN_TONES.length];
      const hair = HAIR_COLORS[hsh % HAIR_COLORS.length];
      // Lengan
      r(-12, -23 + armSwing, 4, 12, shade(c, 0.82)); r(8, -23 - armSwing, 4, 12, shade(c, 0.82));
      r(-12, -12 + armSwing, 4, 4, skin); r(8, -12 - armSwing, 4, 4, skin);
      // Badan: jaket divisi + kaus dalam + sabuk
      rr(-9, -25, 18, 16, 4, c, '#0a1020');
      rr(-9, -25, 18, 5, 2, shade(c, 1.28), null);
      r(-3, -24, 6, 11, '#eef2ff');
      r(-9, -12, 18, 3, shade(c, 0.55));
      r(-2, -12, 4, 3, '#f5c451');
      if (agent.isHead) { r(-7, -22, 3, 3, '#f5c451'); }
      // Kepala
      rr(-7, -38, 14, 14, 5, skin, 'rgba(0,0,0,0.25)');
      r(-7, -29, 14, 2, shade(skin === '#f3c9a4' ? '#d9a878' : '#b98a5e', 1));
      // Rambut: gaya dari hash (pendek / poni / panjang / mohawk kecil)
      const hairStyle = hsh % 4;
      rr(-8, -40, 16, 7, 4, hair, null);
      if (hairStyle === 1) { r(-8, -34, 4, 10, hair); r(4, -34, 4, 10, hair); }
      if (hairStyle === 2) { r(-8, -35, 16, 3, hair); }
      if (hairStyle === 3) { r(-2, -44, 5, 6, hair); }
      r(-6, -39, 5, 2, 'rgba(255,255,255,0.28)');
      // Wajah: mata mengikuti arah, alis, mulut, rona pipi
      r(-4 + facing, -31, 3, 3, '#1b2440'); r(2 + facing, -31, 3, 3, '#1b2440');
      r(-3 + facing, -31, 1, 1, '#fff'); r(3 + facing, -31, 1, 1, '#fff');
      r(-4 + facing, -33, 3, 1, hair); r(2 + facing, -33, 3, 1, hair);
      r(-1 + facing, -27, 3, 1, '#9a5b4f');
      r(-6, -28, 3, 2, 'rgba(244,114,182,0.45)'); r(4, -28, 3, 2, 'rgba(244,114,182,0.45)');
    }

    if (acc === 'hat') {
      r(-10, -40, 20, 3, '#20263f'); rr(-6, -47, 12, 8, 2, '#20263f', null); r(-6, -41, 12, 2, c);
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
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
      ctx.strokeRect(-14, -48, 28, 50);
    }
    ctx.restore();

    // Label nama terbaca: pill gelap + titik status
    const label = agent.name + (agent.isHead ? ' ★' : '');
    ctx.font = '700 11px "Segoe UI", Consolas, sans-serif';
    const lw = ctx.measureText(label).width + 22;
    rr(px - lw / 2, py + 5, lw, 16, 8, 'rgba(10,15,30,0.78)', 'rgba(148,163,184,0.35)');
    const dot = routes.has(agent.id) ? '#38bdf8' : agent.status === 'working' ? '#f59e0b'
      : agent.status === 'chatting' ? '#a78bfa' : agent.status === 'walking' ? '#38bdf8' : '#4ade80';
    ctx.beginPath(); ctx.arc(px - lw / 2 + 9, py + 13, 3.5, 0, Math.PI * 2); ctx.fillStyle = dot; ctx.fill();
    text(label, px + 5, py + 17, '#eef2ff', 10, 'center', true);
    const role = agent.role || '';
    if (hoverId === agent.id || selectedId === agent.id) {
      text(role.length > 30 ? role.slice(0, 29) + '…' : role, px, py + 34, '#c3cfe8', 8, 'center');
    }

    const route = routes.get(agent.id);
    const routeBubble = route && route.pauseUntil && time < route.pauseUntil ? route.bubble : null;
    const forced = hoverId === agent.id || selectedId === agent.id;
    if (routeBubble) bubble(routeBubble, px, py);
    else if (((agent.status === 'working' || agent.status === 'chatting') && (!agent.bubbleUntil || time < agent.bubbleUntil)) || forced) {
      bubble(agent.thought, px, py);
    }
  }

  /* ============================ Gerak & rute ============================ */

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
    prevTaskStatus.clear();
    for (const t of tasks) if (t && t.id) prevTaskStatus.set(t.id, t.status);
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
    ctx.restore();

    ctx.setTransform(renderScale, 0, 0, renderScale, 0, 0);
    const viewW = canvas.width / renderScale;
    const viewH = canvas.height / renderScale;
    rr(10, 10, 268, 26, 8, 'rgba(15,23,42,.78)', 'rgba(148,163,184,.3)');
    ctx.beginPath(); ctx.arc(22, 23, 4, 0, Math.PI * 2); ctx.fillStyle = '#22d3ee'; ctx.fill();
    text('AGENT OFFICE HQ  •  Zoom: scroll  •  Pan: drag', 32, 27, '#dbe4f5', 10);
    rr(viewW - 130, 10, 120, 26, 8, 'rgba(15,23,42,.78)', 'rgba(148,163,184,.3)');
    text(`Skala ${Math.round(cam.z * 100)}%`, viewW - 70, 27, '#dbe4f5', 10, 'center');
    const nowStr = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
    text(nowStr, viewW - 16, viewH - 14, '#94a3b8', 10, 'right');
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

  const api = {
    init, setState, setMode, setHD, setSkins,
    fitToView: () => fitToView(),
    // Diekspos untuk tes terisolasi logika rute (tanpa canvas).
    _route: { idleGoal, headOf, pathPoints, reportRoute, detectCompletions, goalFor, routes },
  };
  if (typeof window !== 'undefined') window.Office = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
