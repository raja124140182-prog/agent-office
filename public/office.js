/**
 * OfficeCanvas — renderer kanvas kantor virtual (HD/retro) dengan zoom & pan.
 * Mengekspos API global: window.Office { init, setState, setMode, setHD, setSkins, fitToView }
 */
(function () {
  'use strict';

  const W = 1600;
  const H = 900;
  const WALK_SPEED = 90;

  const ROOMS = [
    { id: 'leadership', name: 'LANTAI PIMPINAN', x: 330, y: 20, w: 940, h: 210, color: '#f5c451' },
    { id: 'engineering', name: 'ENGINEERING', x: 30, y: 250, w: 500, h: 300, color: '#4ade80' },
    { id: 'research', name: 'RESEARCH', x: 550, y: 250, w: 500, h: 300, color: '#60a5fa' },
    { id: 'design', name: 'DESIGN', x: 1070, y: 250, w: 500, h: 300, color: '#f472b6' },
    { id: 'ops', name: 'OPERATIONS', x: 30, y: 580, w: 500, h: 300, color: '#fb923c' },
    { id: 'qa', name: 'QUALITY ASSURANCE', x: 550, y: 580, w: 500, h: 300, color: '#a78bfa' },
    { id: 'lounge', name: 'LOUNGE & SERVER', x: 1070, y: 580, w: 500, h: 300, color: '#94a3b8' },
  ];

  let canvas;
  let ctx;
  let state = null;
  let onSelect = () => {};
  let selectedId = null;
  let hoverId = null;
  let renderScale = 2;
  let view = 'hd'; // 'hd' | 'retro'
  let agentSkins = {};
  let particles = [];
  let last = performance.now();

  const drawPos = new Map();

  // Kamera / zoom
  const cam = { x: 0, y: 0, z: 1 };
  let dragging = false;
  let dragStart = null;
  let camStart = null;

  /* ============================= Utilitas ============================= */

  function ensureParticles() {
    if (particles.length) return;
    const rnd = (a, b) => a + Math.random() * (b - a);
    for (let i = 0; i < 70; i++) {
      particles.push({
        x: rnd(0, W),
        y: rnd(0, H),
        r: rnd(0.6, 2.2),
        a: rnd(0.08, 0.28),
        vx: rnd(-4, 4),
        vy: rnd(-3, 3),
        hue: Math.random() < 0.5 ? 190 : 260,
      });
    }
  }

  function skinOf(agent) {
    return (agent && agentSkins[agent.id]) || {};
  }

  function skinNum(value, fallback, min, max) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
  }

  function skinColor(agent) {
    return skinOf(agent).color || (agent && agent.color) || '#94a3b8';
  }

  function clampCam() {
    const viewW = canvas.width / renderScale;
    const viewH = canvas.height / renderScale;
    const worldW = W * cam.z;
    const worldH = H * cam.z;
    if (worldW <= viewW) cam.x = -(viewW - worldW) / 2;
    else cam.x = Math.max(0, Math.min(worldW - viewW, cam.x));
    if (worldH <= viewH) cam.y = -(viewH - worldH) / 2;
    else cam.y = Math.max(0, Math.min(worldH - viewH, cam.y));
  }

  function fitToView() {
    const viewW = canvas.width / renderScale;
    const viewH = canvas.height / renderScale;
    cam.z = Math.min(viewW / W, viewH / H, 1);
    cam.z = Math.max(0.35, Math.min(2.5, cam.z));
    cam.x = 0;
    cam.y = 0;
    clampCam();
  }

  function applyCamera() {
    ctx.setTransform(
      renderScale * cam.z,
      0,
      0,
      renderScale * cam.z,
      -cam.x * renderScale,
      -cam.y * renderScale
    );
  }

  function screenToWorld(pt) {
    return { x: (pt.x + cam.x) / cam.z, y: (pt.y + cam.y) / cam.z };
  }

  /* ============================ Primitif gambar =========================== */

  function r(x, y, w, h, color) {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  }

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

  function text(str, x, y, color, size, align, bold) {
    const px = Math.round((size || 10) * (renderScale >= 2 ? 1.1 : 1));
    ctx.font = `${bold ? '700 ' : ''}${px}px "Segoe UI", Consolas, sans-serif`;
    ctx.fillStyle = color;
    ctx.textAlign = align || 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(String(str), Math.round(x), Math.round(y));
    ctx.textAlign = 'left';
  }

  /* ================================ Render ================================ */

  function drawBackground(time) {
    r(0, 0, W, H, '#0b1020');

    const g1 = ctx.createRadialGradient(420, 120, 40, 420, 120, 520);
    g1.addColorStop(0, 'rgba(56,189,248,0.10)');
    g1.addColorStop(1, 'rgba(56,189,248,0)');
    ctx.fillStyle = g1;
    ctx.fillRect(0, 0, W, H);

    const g2 = ctx.createRadialGradient(1200, 720, 40, 1200, 720, 560);
    g2.addColorStop(0, 'rgba(167,139,250,0.10)');
    g2.addColorStop(1, 'rgba(167,139,250,0)');
    ctx.fillStyle = g2;
    ctx.fillRect(0, 0, W, H);

    // Grid halus
    ctx.strokeStyle = '#141d36';
    ctx.lineWidth = 1;
    for (let x = 0; x <= W; x += 40) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
      ctx.stroke();
    }
    for (let y = 0; y <= H; y += 40) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }

    // Partikel ambient
    ensureParticles();
    const t = (time || 0) / 1000;
    for (const p of particles) {
      const px = (p.x + Math.sin(t * 0.25 + p.y * 0.01) * 12 + p.vx * t * 0.2 + W * 10) % W;
      const py = (p.y + Math.cos(t * 0.22 + p.x * 0.01) * 10 + p.vy * t * 0.2 + H * 10) % H;
      const tw = 0.55 + 0.45 * Math.sin(t * 1.4 + p.x * 0.03 + p.y * 0.02);
      ctx.beginPath();
      ctx.arc(px, py, p.r * (0.8 + tw * 0.4), 0, Math.PI * 2);
      ctx.fillStyle = `hsla(${p.hue}, 90%, 70%, ${p.a * tw})`;
      ctx.fill();
    }
  }

  function drawPlant(x, y) {
    rr(x - 8, y - 4, 16, 14, 4, '#7c4a2e', null);
    ctx.beginPath(); ctx.arc(x, y - 14, 12, 0, Math.PI * 2); ctx.fillStyle = '#166534'; ctx.fill();
    ctx.beginPath(); ctx.arc(x - 6, y - 20, 8, 0, Math.PI * 2); ctx.fillStyle = '#15803d'; ctx.fill();
    ctx.beginPath(); ctx.arc(x + 6, y - 18, 7, 0, Math.PI * 2); ctx.fillStyle = '#22c55e'; ctx.fill();
  }

  function drawRooms(time) {
    for (const room of ROOMS) {
      const pulse = 0.55 + 0.45 * Math.sin((time || 0) / 1400 + room.x * 0.01);

      // Glow ruangan
      const rg = ctx.createRadialGradient(
        room.x + room.w / 2, room.y + room.h / 2, 20,
        room.x + room.w / 2, room.y + room.h / 2, Math.max(room.w, room.h) * 0.7
      );
      rg.addColorStop(0, room.color + Math.round((10 + pulse * 10)).toString(16).padStart(2, '0'));
      rg.addColorStop(1, room.color + '00');
      ctx.fillStyle = rg;
      ctx.fillRect(room.x - 10, room.y - 10, room.w + 20, room.h + 20);

      // Lantai & bingkai
      const floorCol = room.id === 'leadership' ? '#141b33' : '#10182d';
      rr(room.x, room.y, room.w, room.h, 14, floorCol, room.color + '55');
      rr(room.x + 6, room.y + 6, room.w - 12, room.h - 12, 10, room.color + '12', null);
      rr(room.x + 10, room.y + 10, room.w - 20, 28, 8, room.color + '22', null);
      rr(room.x + 12, room.y + 36, (room.w - 24) * (0.35 + pulse * 0.12), 2, 1, room.color + '66', null);
      text(room.name, room.x + 22, room.y + 29, room.color, 12, 'left', true);

      const badge = room.id === 'leadership' ? 'PIMPINAN' : 'DIVISI';
      text(badge, room.x + room.w - 18, room.y + 29, room.color + 'dd', 9, 'right');
    }

    // Meja rapat (lantai pimpinan)
    const mx = 800;
    const my = 170;
    rr(mx - 90, my - 34, 180, 68, 18, '#3b3154', '#6d5b8f');
    rr(mx - 78, my - 24, 156, 48, 14, '#4a3d64', null);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + (time || 0) / 5000;
      const cx = mx + Math.cos(a) * 112;
      const cy = my + Math.sin(a) * 52;
      rr(cx - 10, cy - 7, 20, 14, 5, '#243357', '#3a4f7a');
    }
    text('MEJA RAPAT', mx, my + 5, '#d8c8f5', 10, 'center', true);

    // Lounge / server
    const lx = 1070;
    const ly = 580;

    // Server rack
    rr(lx + 360, ly + 170, 70, 90, 8, '#17213d', '#334155');
    rr(lx + 368, ly + 178, 54, 74, 4, '#0f172a', null);
    for (let i = 0; i < 7; i++) {
      const on = (Math.floor((time || 0) / 260) + i) % 3 !== 0;
      r(lx + 374, ly + 184 + i * 9, 6, 4, on ? '#4ade80' : '#1f6b45');
      r(lx + 384, ly + 184 + i * 9, 24, 4, (i + Math.floor((time || 0) / 420)) % 4 === 0 ? '#60a5fa55' : '#1e3a5f');
    }
    text('SERVER', lx + 395, ly + 272, '#94a3b8', 9, 'center');

    // Coffee corner
    rr(lx + 60, ly + 200, 26, 48, 6, '#24325c', '#3b82f6aa');
    rr(lx + 58, ly + 192, 30, 10, 4, '#60a5fa', null);
    for (let i = 0; i < 3; i++) {
      const yy = ly + 186 - (((time || 0) / 130 + i * 16) % 38);
      r(lx + 71 + Math.sin((time || 0) / 450 + i) * 4, yy, 3, 5, '#93c5fd88');
    }
    text('COFFEE', lx + 73, ly + 262, '#94a3b8', 9, 'center');

    drawPlant(lx + 40, ly + 80);
    drawPlant(lx + 460, ly + 80);
    drawPlant(lx + 40, ly + 270);
  }

  function desk(dx, dy, color, time, isHead) {
    const flick = 0.6 + 0.4 * Math.sin((time || 0) / 520 + dx * 0.07);

    // Monitor glow
    const mg = ctx.createRadialGradient(dx, dy - 42, 2, dx, dy - 42, 28);
    mg.addColorStop(0, color + '33');
    mg.addColorStop(1, color + '00');
    ctx.fillStyle = mg;
    ctx.beginPath();
    ctx.arc(dx, dy - 42, 28, 0, Math.PI * 2);
    ctx.fill();

    // Kursi & meja
    rr(dx - 12, dy + 2, 24, 14, 5, '#202d50', '#334155');
    rr(dx - 40, dy - 30, 80, 14, 4, '#4a3d59', '#6c5a7d');
    r(dx - 34, dy - 16, 5, 18, '#2e2540');
    r(dx + 29, dy - 16, 5, 18, '#2e2540');

    // Monitor
    rr(dx - 16, dy - 52, 32, 20, 3, '#0a1020', '#334155');
    rr(dx - 13, dy - 49, 26, 14, 2, color + '66', null);
    const blink = (Math.floor((time || 0) / 700) + dx) % 5 === 0;
    r(dx - 10, dy - 46, 6, 2, blink ? color : color + 'bb');
    r(dx - 10, dy - 42, 10 + Math.round(flick * 8), 2, color + '88');
    r(dx - 10, dy - 38, 8 + Math.round((1 - flick) * 8), 2, color + '66');
    r(dx - 3, dy - 30, 6, 3, '#33415f');

    if (isHead) {
      ctx.beginPath();
      ctx.moveTo(dx - 10, dy - 56); ctx.lineTo(dx - 6, dy - 62); ctx.lineTo(dx - 2, dy - 56);
      ctx.lineTo(dx + 2, dy - 63); ctx.lineTo(dx + 6, dy - 56); ctx.lineTo(dx + 10, dy - 62);
      ctx.lineTo(dx + 10, dy - 54); ctx.lineTo(dx - 10, dy - 54); ctx.closePath();
      ctx.fillStyle = '#f5c451';
      ctx.fill();
    }
  }

  function bubble(agent, px, py) {
    const msg = String(agent.thought || '').slice(0, 42);
    if (!msg) return;
    ctx.font = '11px "Segoe UI", Consolas, sans-serif';
    const w = Math.min(280, ctx.measureText(msg).width + 18);
    const bx = Math.max(4, Math.min(W - w - 4, px - w / 2));
    const by = py - 72;
    rr(bx, by, w, 22, 7, '#e8eeff', '#c7d2fe');
    ctx.beginPath();
    ctx.moveTo(px - 5, by + 22);
    ctx.lineTo(px + 5, by + 22);
    ctx.lineTo(px, by + 28);
    ctx.closePath();
    ctx.fillStyle = '#e8eeff';
    ctx.fill();
    ctx.fillStyle = '#1b2440';
    ctx.textAlign = 'left';
    ctx.fillText(msg, bx + 9, by + 15);
  }

  function sprite(agent, px, py, time, moving) {
    const sk = skinOf(agent);
    const c = sk.color || agent.color || '#94a3b8';
    const shape = sk.shape || 'human';
    const acc = sk.accessory || 'none';
    const s = skinNum(sk.scale, 1, 0.6, 1.6);
    const look = agent.facing === -1 ? -1 : 1;
    const step = moving && Math.floor((time || 0) / 130) % 2 === 0 ? 2 : 0;
    const pulse = 0.55 + 0.45 * Math.sin((time || 0) / 420 + (px + py) * 0.02);

    ctx.save();
    ctx.translate(px, py);
    ctx.scale(s, s);

    // Halo status
    if (agent.status === 'working' || agent.status === 'chatting' || agent.status === 'walking') {
      const halo = agent.status === 'working' ? '#f59e0b' : agent.status === 'chatting' ? '#a78bfa' : '#38bdf8';
      ctx.beginPath();
      ctx.arc(0, -14, 20 + pulse * 4, 0, Math.PI * 2);
      ctx.fillStyle = halo + (agent.status === 'walking' ? '22' : '33');
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, -14, 14 + pulse * 2, 0, Math.PI * 2);
      ctx.strokeStyle = halo + '55';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // Bayangan & kaki
    ctx.globalAlpha = 0.28;
    rr(-9, -2, 18, 6, 3, '#000', null);
    ctx.globalAlpha = 1;
    rr(-6, -9 + step, 5, 9, 2, '#283454', null);
    rr(1, -9 - step, 5, 9, 2, '#283454', null);

    // Tubuh / kepala berdasarkan bentuk
    if (shape === 'robot') {
      rr(-9, -23, 18, 15, 3, c, '#0a1020');
      rr(-6, -20, 12, 6, 2, '#dbeafe', null);
      r(-4, -18, 2, 2, '#1b2440'); r(2, -18, 2, 2, '#1b2440');
      r(-3, -14, 6, 1, '#0a1020');
    } else if (shape === 'blob') {
      ctx.beginPath(); ctx.ellipse(0, -16, 12, 11, 0, 0, Math.PI * 2);
      ctx.fillStyle = c; ctx.fill();
      ctx.beginPath(); ctx.ellipse(-4, -19, 4, 5, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff55'; ctx.fill();
      r(-4, -17, 2, 2, '#1b2440'); r(2, -17, 2, 2, '#1b2440');
    } else if (shape === 'cat') {
      rr(-8, -22, 16, 14, 4, c, '#0a1020');
      ctx.beginPath(); ctx.moveTo(-8, -22); ctx.lineTo(-5, -30); ctx.lineTo(-2, -22); ctx.fillStyle = c; ctx.fill();
      ctx.beginPath(); ctx.moveTo(2, -22); ctx.lineTo(5, -30); ctx.lineTo(8, -22); ctx.fillStyle = c; ctx.fill();
      ctx.beginPath(); ctx.arc(0, -24, 6, 0, Math.PI * 2); ctx.fillStyle = '#f3c9a4'; ctx.fill();
      r(-3, -25, 2, 2, '#1b2440'); r(1, -25, 2, 2, '#1b2440');
    } else if (shape === 'box') {
      rr(-10, -24, 20, 16, 2, c, '#0a1020');
      r(-7, -21, 14, 3, '#ffffff22');
      r(-3, -12, 6, 2, '#0a1020');
    } else {
      // human (default)
      rr(-8, -21, 16, 13, 4, c, '#0a1020');
      r(-7, -20, 14, 3, '#ffffff22');
      ctx.beginPath(); ctx.arc(0, -26, 6, 0, Math.PI * 2); ctx.fillStyle = '#f3c9a4'; ctx.fill();
      ctx.beginPath(); ctx.arc(0, -29, 6, Math.PI, Math.PI * 2); ctx.fillStyle = '#20263f'; ctx.fill();
      r(look - 1, -26, 2, 2, '#1b2440');
    }

    // Aksesoris
    if (acc === 'hat') {
      r(-9, -33, 18, 3, '#20263f'); r(-5, -39, 10, 6, '#20263f'); r(-5, -34, 10, 1, c);
    } else if (acc === 'glasses') {
      rr(-7, -27, 6, 4, 1, 'rgba(17,24,39,.15)', '#111827');
      rr(1, -27, 6, 4, 1, 'rgba(17,24,39,.15)', '#111827');
      r(-1, -26, 2, 1, '#111827');
    } else if (acc === 'antenna') {
      r(-1, -37, 2, 7, c);
      ctx.beginPath(); ctx.arc(0, -38, 3, 0, Math.PI * 2); ctx.fillStyle = '#f5c451'; ctx.fill();
    }

    if (agent.status === 'working') {
      r(9, -17, 6, 4, c);
      r(13, -20, 2, 7, c);
    }

    if (selectedId === agent.id) {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(-12, -40, 24, 42);
    }

    ctx.restore();

    text(agent.name, px, py + 16, '#e6eeff', 10, 'center', true);
    const role = (agent.isHead ? '★ ' : '') + (agent.role || '');
    text(role.length > 22 ? role.slice(0, 21) + '…' : role, px, py + 28, '#94a3b8', 8, 'center');

    const forcedBubble = hoverId === agent.id || selectedId === agent.id;
    if (
      ((agent.status === 'working' || agent.status === 'chatting') && (!agent.bubbleUntil || time < agent.bubbleUntil)) ||
      forcedBubble
    ) {
      bubble(agent, px, py);
    }
  }

  function moveDraw(dt) {
    if (!state) return;
    const step = (WALK_SPEED * dt) / 1000;
    for (const agent of state.agents || []) {
      let p = drawPos.get(agent.id);
      const goal = agent.target || agent.pos || agent.desk || { x: 800, y: 450 };
      if (!p) {
        p = { x: goal.x, y: goal.y };
        drawPos.set(agent.id, p);
      }
      const dx = goal.x - p.x;
      const dy = goal.y - p.y;
      const dist = Math.hypot(dx, dy);
      if (dist <= step || dist < 0.5) {
        p.x = goal.x;
        p.y = goal.y;
      } else {
        p.x += (dx / dist) * step;
        p.y += (dy / dist) * step;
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
      moveDraw(dt);
      for (const agent of state.agents || []) {
        const p = drawPos.get(agent.id);
        if (!p) continue;
        const goal = agent.target || agent.pos || p;
        const moving = Math.hypot(p.x - goal.x, p.y - goal.y) > 1;
        sprite(agent, p.x, p.y, now, moving);
      }
    }

    ctx.restore();

    // HUD overlay (screen space)
    ctx.setTransform(renderScale, 0, 0, renderScale, 0, 0);
    const viewW = canvas.width / renderScale;
    const viewH = canvas.height / renderScale;
    const pulseHud = 0.5 + 0.5 * Math.sin((now || 0) / 900);

    rr(10, 10, 250, 26, 8, 'rgba(15,23,42,.72)', 'rgba(148,163,184,.25)');
    ctx.beginPath(); ctx.arc(22, 23, 4, 0, Math.PI * 2); ctx.fillStyle = `rgba(34,211,238,${0.55 + pulseHud * 0.35})`; ctx.fill();
    ctx.beginPath(); ctx.arc(22, 23, 7 + pulseHud * 2, 0, Math.PI * 2); ctx.strokeStyle = `rgba(34,211,238,${0.18 + pulseHud * 0.18})`; ctx.lineWidth = 1; ctx.stroke();
    text('AGENT OFFICE HQ  •  Zoom: scroll  •  Pan: drag', 32, 27, '#cbd5e1', 10);

    rr(viewW - 130, 10, 120, 26, 8, 'rgba(15,23,42,.72)', 'rgba(148,163,184,.25)');
    text(`Skala ${Math.round(cam.z * 100)}%`, viewW - 70, 27, '#cbd5e1', 10, 'center');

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
    let found = null;
    let best = 26 / cam.z;

    for (const agent of state.agents || []) {
      const p = drawPos.get(agent.id);
      if (!p) continue;
      const d = Math.hypot(p.x - pt.x, p.y - (pt.y - 10));
      if (d < best) { best = d; found = agent; }
    }

    if (!found) {
      best = 22 / cam.z;
      for (const agent of state.agents || []) {
        const p = drawPos.get(agent.id);
        if (!p) continue;
        const d = Math.hypot(p.x - pt.x, p.y - pt.y);
        if (d < best) { best = d; found = agent; }
      }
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

  function setHD(on) {
    return setMode(on ? 'hd' : 'retro');
  }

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

    window.addEventListener('mouseup', () => {
      dragging = false;
      dragStart = null;
    });

    canvas.addEventListener('mouseleave', () => {
      hoverId = null;
      dragging = false;
      dragStart = null;
    });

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

  function setState(nextState) { state = nextState; }
  function setSkins(skins) { agentSkins = skins && typeof skins === 'object' ? skins : {}; }

  window.Office = { init, setState, setMode, setHD, setSkins, fitToView: () => fitToView() };
})();
