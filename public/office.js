/**
 * OfficeCanvas — kantor virtual HD-2D berbasis aset gambar sungguhan.
 * Latar aula, sprite chibi 27 agen, dan potret dialog dipotong dari
 * sheet gambar di /assets/ (office-bg.webp, sprites.webp,
 * portraits-1..3.webp, walk-1..3.webp frame jalan 4 frame per agen).
 * Tidak ada lagi gambar prosedural ruangan/wajah.
 * Perilaku: idle di meja area divisi; pekerja selesai jalan melapor ke
 * kepala divisi lalu kembali; kepala divisi menemui Nova; pop-up laporan
 * dialog game dengan potret asli + badge emosi, disaring per ruangan.
 * API: window.Office { init, setState, setMode, setHD, setSkins,
 *   fitToView, setReportHandler, drawPortrait }
 */
(function () {
  'use strict';
  const W = 1600, H = 900, WALK_SPEED = 170, REPORT_PAUSE_MS = 2600;
  const WALK_FRAME_MS = 140, WALK_FRAMES = 4, SPRITE_HEIGHT = 80;
  const IDLE_FRAME_MS = 520, IDLE_FRAMES = 4;

  const AGENT_ORDER = [
    'nova', 'echo', 'kai', 'sage', 'pixel', 'bolt', 'aegis',
    'rin', 'dev', 'rex', 'neo', 'atlas', 'ivy', 'leo', 'quinn',
    'muse', 'ari', 'noa', 'skye', 'mira', 'zen', 'pio', 'orion',
    'lumen', 'vera', 'jin', 'tess',
  ];
  const ASSET_FILES = {
    background: '/assets/office-empty.webp',
    roomBackgrounds: { leadership: '/assets/room-leadership.webp', engineering: '/assets/room-engineering.webp', research: '/assets/room-research.webp', design: '/assets/room-design.webp', ops: '/assets/room-ops.webp', qa: '/assets/room-qa.webp', lounge: '/assets/room-lounge.webp' },
    props: '/assets/props.webp',
    portraitOverrides: { aegis: '/assets/portrait-aegis.webp', kai: '/assets/portrait-kai.webp', bolt: '/assets/portrait-bolt.webp', pixel: '/assets/portrait-pixel.webp', echo: '/assets/portrait-echo.webp', nova: '/assets/portrait-nova.webp', sage: '/assets/portrait-sage.webp' },
    sprites: '/assets/sprites.webp',
    headsWalk: '/assets/heads-walk.webp',
    portraits: ['/assets/portraits-1.webp', '/assets/portraits-2.webp', '/assets/portraits-3.webp'],
    walk: ['/assets/walk-1.webp', '/assets/walk-2.webp', '/assets/walk-3.webp'],
    idle: ['/assets/idle-1.webp', '/assets/idle-2.webp', '/assets/idle-3.webp'],
  };
  const HEAD_ORDER = AGENT_ORDER.slice(0, 7);
  function assetFor(agentId) {
    const index = AGENT_ORDER.indexOf(agentId);
    if (index < 0) return null;
    return {
      index,
      sprite: { col: index % 9, row: Math.floor(index / 9), cols: 9, rows: 3 },
      portrait: { sheet: Math.floor(index / 9), col: (index % 9) % 3, row: Math.floor((index % 9) / 3), cols: 3, rows: 3 },
      walk: { sheet: Math.floor(index / 9), row: index % 9, frames: WALK_FRAMES, rows: 9 },
      idle: { sheet: Math.floor(index / 9), row: index % 9, frames: IDLE_FRAMES, rows: 9 },
      headWalk: index < HEAD_ORDER.length ? { row: index, frames: WALK_FRAMES, rows: HEAD_ORDER.length } : null,
    };
  }
  // Frame jalan berganti tiap WALK_FRAME_MS selama bergerak; offset per
  // agen agar langkah 27 agen tidak serempak. Diam -> -1 (sprite idle).
  function walkFrameAt(time, index, moving) {
    if (!moving) return -1;
    return Math.floor(((Number(time) || 0) + (Number(index) || 0) * 70) / WALK_FRAME_MS) % WALK_FRAMES;
  }
  // Frame idle duduk mengetik/minum kopi berganti pelan, offset per agen.
  function idleFrameAt(time, index) {
    return Math.floor(((Number(time) || 0) + (Number(index) || 0) * 260) / IDLE_FRAME_MS) % IDLE_FRAMES;
  }
  // Pilihan gambar agen (murni, bisa dites): bergerak memakai frame jalan
  // sheet-nya, diam/working memakai sprite idle; flip bila menghadap kiri
  // (frame jalan asli menghadap kanan).
  function spriteChoice(agentId, opts) {
    const asset = assetFor(agentId);
    if (!asset) return null;
    const o = opts || {};
    const frame = walkFrameAt(o.time, asset.index, !!o.moving);
    if (asset.headWalk) {
      return { kind: 'headWalk', index: asset.index, row: asset.headWalk.row, frame: frame >= 0 ? frame : 1, moving: !!o.moving, flip: o.facing < 0 };
    }
    if (frame >= 0) {
      return { kind: 'walk', index: asset.index, sheet: asset.walk.sheet, row: asset.walk.row, frame, flip: o.facing < 0 };
    }
    return { kind: 'stand', index: asset.index, sheet: asset.idle.sheet, row: asset.idle.row, frame: idleFrameAt(o.time, asset.index), col: asset.sprite.col, flip: o.facing < 0 };
  }
  // Meja di dunia 1600x900 sesuai area karpet latar baru: pimpinan emas
  // atas-tengah, research biru kiri-tengah, ops merah kiri, qa ungu
  // bawah-kiri, engineering teal kanan-tengah, design pink bawah-kanan,
  // lounge sofa tengah tanpa meja agen.
  const DESKS = {
    nova: { x: 800, y: 238 }, echo: { x: 688, y: 272 }, kai: { x: 912, y: 272 },
    sage: { x: 596, y: 326 }, pixel: { x: 708, y: 346 }, bolt: { x: 892, y: 346 }, aegis: { x: 1004, y: 322 },
    rin: { x: 1172, y: 498 }, dev: { x: 1332, y: 476 }, rex: { x: 1218, y: 588 }, neo: { x: 1384, y: 562 },
    atlas: { x: 282, y: 384 }, ivy: { x: 452, y: 362 }, leo: { x: 384, y: 474 }, quinn: { x: 514, y: 442 },
    muse: { x: 1076, y: 726 }, ari: { x: 1246, y: 702 }, noa: { x: 1136, y: 828 }, skye: { x: 1312, y: 838 },
    mira: { x: 128, y: 504 }, zen: { x: 268, y: 482 }, pio: { x: 172, y: 580 }, orion: { x: 312, y: 556 },
    lumen: { x: 306, y: 684 }, vera: { x: 462, y: 660 }, jin: { x: 356, y: 792 }, tess: { x: 528, y: 766 },
  };
  // Aset perabot terpisah dari sheet props (grid 4x3): tiap meja agen
  // adalah aset meja+monitor, kursi di titik duduk agen, aksesoris
  // lounge. Digambar berurutan kedalaman (y) bersama agen.
  const PROP_CELLS = {
    deskBlue: { col: 0, row: 0 }, deskPink: { col: 1, row: 0 }, chair: { col: 2, row: 0 },
    shelf: { col: 3, row: 0 }, plant: { col: 0, row: 1 }, sofa: { col: 1, row: 1 },
    table: { col: 2, row: 1 }, lamp: { col: 3, row: 1 }, globe: { col: 0, row: 2 },
    banner: { col: 1, row: 2 }, books: { col: 2, row: 2 }, coffee: { col: 3, row: 2 },
  };
  const LOUNGE_PROPS = [
    { kind: 'sofa', x: 800, y: 560, h: 92 }, { kind: 'table', x: 800, y: 618, h: 64 },
    { kind: 'plant', x: 660, y: 540, h: 84 }, { kind: 'lamp', x: 948, y: 548, h: 104 },
    { kind: 'globe', x: 1010, y: 420, h: 92 }, { kind: 'books', x: 596, y: 600, h: 56 },
    { kind: 'banner', x: 800, y: 360, h: 110 },
  ];
  function propsForAgents(agents) {
    const out = [];
    for (const a of agents || []) {
      const d = deskOf(a);
      // Workstation seragam: kursi tepat di titik agen, meja sejajar
      // di sisi kanan dengan offset sama untuk semua agen/ruangan.
      out.push({ kind: a.department === 'design' ? 'deskPink' : 'deskBlue', x: d.x + 78, y: d.y - 4, h: 80, deskFor: a.id });
      out.push({ kind: 'chair', x: d.x, y: d.y + 6, h: 68, chairFor: a.id });
    }
    return out.concat(currentRoom !== 'all' && ROOM_LAYOUTS[currentRoom] ? ROOM_LAYOUTS[currentRoom].props : LOUNGE_PROPS);
  }
  const ROOM_BY_DEPARTMENT = { brain: 'leadership', engineering: 'engineering', research: 'research', design: 'design', ops: 'ops', qa: 'qa', lounge: 'lounge' };
  // Halaman ruangan per divisi: hanya ruangan aktif yang dirender,
  // jadi render ringan dan detail tiap ruangan bisa lebih kaya.
  const ROOMS = [
    { id: 'all', label: 'Semua Ruangan' },
    { id: 'leadership', label: 'Lantai Pimpinan' },
    { id: 'engineering', label: 'Engineering' },
    { id: 'research', label: 'Research' },
    { id: 'design', label: 'Design' },
    { id: 'ops', label: 'Operations' },
    { id: 'qa', label: 'QA' },
    { id: 'lounge', label: 'Lounge & Server' },
  ];
  // Tampilan sementara tema siang hangat: latar hangat yang sama,
  // tetapi tiap ruangan punya tint, aksen, props, dan tata meja sendiri.
  // Penataan rapi deterministik di lantai kosong latar ruangan:
  // pimpinan formasi 1-3-3 (Nova tengah belakang), tiap divisi kepala
  // tengah belakang + 4 pekerja satu baris sejajar berjarak 300px.
  // Props dekor simetris di sudut, jauh dari grid meja/kursi.
  // aisleY = lorong jalan antarbaris agar rute tidak menembus meja.
  const DIVISION_DESKS = [[800, 500], [350, 720], [650, 720], [950, 720], [1250, 720]];
  const ROOM_LAYOUTS = {
    leadership: { tint: 'rgba(245,197,81,0.14)', accent: '#b45309', aisleY: 705, props: [{kind:'plant',x:170,y:830,h:92},{kind:'lamp',x:1430,y:830,h:100}], desks: [[800,480],[500,640],[800,640],[1100,640],[500,800],[800,800],[1100,800]] },
    engineering: { tint: 'rgba(20,184,166,0.13)', accent: '#0f766e', aisleY: 610, props: [{kind:'plant',x:150,y:830,h:92},{kind:'globe',x:1450,y:830,h:92}], desks: DIVISION_DESKS },
    research: { tint: 'rgba(59,130,246,0.13)', accent: '#1d4ed8', aisleY: 610, props: [{kind:'books',x:150,y:830,h:72},{kind:'globe',x:1450,y:830,h:92}], desks: DIVISION_DESKS },
    design: { tint: 'rgba(236,72,153,0.13)', accent: '#be185d', aisleY: 610, props: [{kind:'plant',x:150,y:830,h:92},{kind:'lamp',x:1450,y:830,h:100}], desks: DIVISION_DESKS },
    ops: { tint: 'rgba(249,115,22,0.13)', accent: '#c2410c', aisleY: 610, props: [{kind:'coffee',x:150,y:830,h:72},{kind:'plant',x:1450,y:830,h:92}], desks: DIVISION_DESKS },
    qa: { tint: 'rgba(168,85,247,0.13)', accent: '#7e22ce', aisleY: 610, props: [{kind:'books',x:150,y:830,h:72},{kind:'lamp',x:1450,y:830,h:100}], desks: DIVISION_DESKS },
    // Lounge: latar sudah berisi sofa + rak server, tanpa props overlay
    // dan tanpa meja agen agar tidak dobel perabot.
    lounge: { tint: 'rgba(34,197,94,0.12)', accent: '#15803d', aisleY: 720, props: [], desks: [] },
  };
  const ROOM_MEMBERS = {
    leadership: ['nova','echo','kai','sage','pixel','bolt','aegis'],
    engineering: ['kai','rin','dev','rex','neo'],
    research: ['sage','atlas','ivy','leo','quinn'],
    design: ['pixel','muse','ari','noa','skye'],
    ops: ['bolt','mira','zen','pio','orion'],
    qa: ['aegis','lumen','vera','jin','tess'],
    lounge: [],
  };
  let currentRoom = 'all';
  function setRoom(room) {
    const next = ROOMS.some((r) => r.id === room) ? room : 'all';
    const changed = next !== currentRoom;
    currentRoom = next;
    // Pindah ruangan = pindah halaman: posisi render agen di-seed ulang ke
    // meja ruangan tujuan, dan agen ruangan lain dibuang dari peta render
    // supaya tidak dirender/digerakkan sama sekali (hemat & tidak berat).
    if (changed) {
      drawPos.clear();
      routes.clear();
    }
    return currentRoom;
  }
  function agentInRoom(agent, room) {
    if (!agent || !room || room === 'all') return true;
    if (room === 'leadership') return agent.isHead || agent.department === 'brain';
    if (room === 'lounge') return false;
    return ROOM_BY_DEPARTMENT[agent.department] === room;
  }
  function visibleAgents(agents, room) {
    return (agents || []).filter((a) => agentInRoom(a, room || currentRoom));
  }
  function deskOf(agent) {
    if (agent && currentRoom !== 'all' && ROOM_LAYOUTS[currentRoom]) {
      const idx = (ROOM_MEMBERS[currentRoom] || []).indexOf(agent.id);
      const pos = ROOM_LAYOUTS[currentRoom].desks[idx];
      if (pos) return { x: pos[0], y: pos[1] };
    }
    if (agent && DESKS[agent.id]) return { ...DESKS[agent.id] };
    if (agent && agent.desk) return { x: agent.desk.x, y: agent.desk.y };
    return { x: 800, y: 470 };
  }

  let canvas, ctx, state = null, onSelect = () => {}, selectedId = null, hoverId = null;
  let renderScale = 2, view = 'hd', agentSkins = {};
  let last = (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const drawPos = new Map(), routes = new Map();
  const prevTaskStatus = new Map(), prevTaskReview = new Map();
  let stateSeen = false, onReport = null;
  const cam = { x: 0, y: 0, z: 1 };
  let dragging = false, dragStart = null, camStart = null;

  /* ================= Logika rute (murni, bisa dites) ================= */
  function idleGoal(agent) { return deskOf(agent); }
  function headOf(agent, agents, departments) {
    if (!agent || agent.id === 'nova') return null;
    if (agent.isHead || agent.department === 'brain') return (agents || []).find((a) => a.id === 'nova') || null;
    const headId = departments && departments[agent.department] && departments[agent.department].headId;
    return (agents || []).find((a) => a.id === headId)
      || (agents || []).find((a) => a.department === agent.department && a.isHead)
      || (agents || []).find((a) => a.id === 'nova') || null;
  }
  function pathPoints(from, to) {
    // Di ruangan khusus: jalan tegak ke lorong antarbaris, menyusuri
    // lorong, lalu tegak ke tujuan — tidak menembus meja/kursi grid.
    const layout = currentRoom !== 'all' ? ROOM_LAYOUTS[currentRoom] : null;
    if (layout && layout.aisleY) {
      if (Math.abs(from.y - to.y) < 4) return [{ x: to.x, y: to.y }];
      return [
        { x: from.x, y: layout.aisleY },
        { x: to.x, y: layout.aisleY },
        { x: to.x, y: to.y },
      ];
    }
    if (Math.hypot(to.x - from.x, to.y - from.y) < 300) return [{ x: to.x, y: to.y }];
    return [
      { x: from.x, y: Math.max(300, Math.min(640, from.y)) },
      { x: 800, y: 478 },
      { x: to.x, y: Math.max(300, Math.min(680, to.y)) },
      { x: to.x, y: to.y },
    ];
  }
  function reportRoute(agent, agents, departments, taskTitle) {
    const head = headOf(agent, agents, departments);
    if (!head || !agent) return [];
    const own = deskOf(agent), headDesk = deskOf(head);
    // Di ruangan khusus titik lapor di kiri kepala, bebas kursi/meja grid.
    const stand = currentRoom !== 'all'
      ? { x: headDesk.x - 150, y: headDesk.y + 10 }
      : { x: headDesk.x - 58, y: headDesk.y + 16 };
    const title = String(taskTitle || 'tugas').slice(0, 24);
    const steps = pathPoints(own, stand).map((p) => ({ ...p, kind: 'walk' }));
    steps[steps.length - 1] = { ...stand, kind: 'report', pauseMs: REPORT_PAUSE_MS, bubble: `Lapor, ${head.name}: "${title}" selesai ✓` };
    for (const p of pathPoints(stand, own)) steps.push({ ...p, kind: 'walk' });
    steps[steps.length - 1] = { ...own, kind: 'home', bubble: 'Kembali ke meja.' };
    return steps;
  }
  function detectCompletions(prev, tasks) {
    const out = [];
    for (const t of tasks || []) {
      if (!t || !t.id) continue;
      const before = prev.get(t.id);
      if (before && before !== 'done' && t.status === 'done' && t.assignedTo) out.push({ taskId: t.id, agentId: t.assignedTo, title: t.title || '' });
    }
    return out;
  }

  /* ============ Pop-up laporan (logika murni) ============ */
  const POPUP_ROOMS = ['off', 'all', 'leadership', 'engineering', 'research', 'design', 'ops', 'qa', 'lounge'];
  function roomOfAgent(agent) {
    if (!agent) return null;
    if (agent.isHead || agent.department === 'brain') return 'leadership';
    if (ROOM_BY_DEPARTMENT[agent.department]) return ROOM_BY_DEPARTMENT[agent.department];
    if (agent.floor && POPUP_ROOMS.includes(agent.floor)) return agent.floor;
    return null;
  }
  function expressionFor(kind) {
    if (kind === 'done') return 'proud';
    if (kind === 'qa-approved') return 'happy';
    if (kind === 'qa-rejected') return 'stern';
    return 'worried';
  }
  const EMOTION_BADGES = {
    proud: { symbol: '★', color: '#f59e0b', label: 'bangga' },
    happy: { symbol: '♥', color: '#22c55e', label: 'senang' },
    stern: { symbol: '!', color: '#e11d48', label: 'tegas' },
    worried: { symbol: '?', color: '#38bdf8', label: 'khawatir' },
  };
  function reviewSignature(task) {
    const rv = task && task.review;
    if (!rv || typeof rv.approved !== 'boolean') return '';
    return `${rv.reviewer || ''}|${rv.approved ? 1 : 0}|${rv.at || ''}|${String(rv.note || '').slice(0, 80)}`;
  }
  function detectReportEvents(prevStatus, prevReview, tasks, agents, departments) {
    const events = [];
    const byId = (id) => (agents || []).find((a) => a.id === id) || null;
    for (const t of tasks || []) {
      if (!t || !t.id) continue;
      const title = String(t.title || 'tugas').slice(0, 90);
      const sig = reviewSignature(t);
      if (sig && prevReview.get(t.id) !== undefined && prevReview.get(t.id) !== sig) {
        const reviewer = byId(t.review.reviewer), author = byId(t.assignedTo);
        if (reviewer) {
          const approved = !!t.review.approved;
          const note = String(t.review.note || '').trim().slice(0, 160);
          events.push({
            kind: approved ? 'qa-approved' : 'qa-rejected',
            expression: expressionFor(approved ? 'qa-approved' : 'qa-rejected'),
            agentId: reviewer.id, agentName: reviewer.name, role: reviewer.role || '',
            roomId: roomOfAgent(reviewer), destRoomId: author ? roomOfAgent(author) : roomOfAgent(reviewer),
            destName: author ? author.name : '', taskId: t.id, title,
            text: approved ? `QA menyetujui "${title}".${note ? ` ${note}` : ' Hasilnya lolos pemeriksaan.'}`
              : `QA menolak "${title}".${note ? ` ${note}` : ' Perlu diperbaiki dulu.'}`,
          });
        }
      }
      const before = prevStatus.get(t.id);
      if (!before || before === t.status || !t.assignedTo) continue;
      if (!['done', 'failed', 'escalated'].includes(t.status)) continue;
      const agent = byId(t.assignedTo);
      if (!agent) continue;
      const head = headOf(agent, agents, departments), kind = t.status;
      const reason = String(t.blockedReason || (t.review && t.review.note) || '').trim().slice(0, 160);
      events.push({
        kind, expression: expressionFor(kind),
        agentId: agent.id, agentName: agent.name, role: agent.role || '',
        roomId: roomOfAgent(agent), destRoomId: head ? roomOfAgent(head) : roomOfAgent(agent),
        destName: head ? head.name : '', taskId: t.id, title,
        text: kind === 'done'
          ? (head ? `Lapor, ${head.name}: "${title}" selesai. Hasilnya sudah siap diperiksa.` : `"${title}" selesai. Hasilnya sudah siap diperiksa.`)
          : kind === 'escalated'
            ? `Lapor${head ? `, ${head.name}` : ''}: "${title}" dieskalasi dan butuh keputusan.${reason ? ` ${reason}` : ''}`
            : `Lapor${head ? `, ${head.name}` : ''}: "${title}" gagal diselesaikan.${reason ? ` ${reason}` : ''}`,
      });
    }
    return events;
  }
  function shouldShowReport(event, selection) {
    if (!event || !selection || selection === 'off') return false;
    if (selection === 'all') return true;
    return event.roomId === selection || event.destRoomId === selection;
  }
  function createReportQueue() {
    let current = null; const waiting = [];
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
      current: () => current, waitingCount: () => waiting.length,
      next() { current = waiting.length ? waiting.shift() : null; return current; },
      clear() { current = null; waiting.length = 0; },
      retain(selection) {
        for (let i = waiting.length - 1; i >= 0; i--) if (!shouldShowReport(waiting[i], selection)) waiting.splice(i, 1);
        if (current && !shouldShowReport(current, selection)) current = waiting.length ? waiting.shift() : null;
        return current;
      },
    };
  }
  function goalFor(agent) {
    const route = routes.get(agent.id);
    if (route && route.steps[route.idx]) return route.steps[route.idx];
    return deskOf(agent); // koordinat state lama tidak cocok latar baru
  }

  /* ============================ Pemuatan aset ============================ */
  const assets = {
    background: null, roomBackgrounds: {}, sprites: null, spriteCells: null,
    portraits: [null, null, null], walk: [null, null, null], walkCells: [null, null, null],
    idle: [null, null, null], idleCells: [null, null, null], headsWalk: null, headsWalkCells: null, props: null, propCells: null, portraitOverrides: {},
    loading: false,
  };
  let lastPortrait = null;
  function isNearWhite(data, i) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    return r > 232 && g > 232 && b > 232 && Math.max(r, g, b) - Math.min(r, g, b) < 18;
  }
  // Latar putih sprite -> transparan via flood fill dari tepi, pakaian
  // putih di dalam outline tidak ikut hilang; tepi terang di-feather.
  function keyOutWhite(img) {
    try {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth || img.width; c.height = img.naturalHeight || img.height;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0);
      const imageData = g.getImageData(0, 0, c.width, c.height), data = imageData.data;
      const w = c.width, h = c.height, seen = new Uint8Array(w * h), stack = [];
      const push = (x, y) => {
        if (x < 0 || y < 0 || x >= w || y >= h) return;
        const p = y * w + x;
        if (seen[p]) return;
        seen[p] = 1;
        if (isNearWhite(data, p * 4)) stack.push(p);
      };
      for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
      for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
      while (stack.length) {
        const p = stack.pop(); data[p * 4 + 3] = 0;
        const x = p % w, y = (p / w) | 0;
        push(x + 1, y); push(x - 1, y); push(x, y + 1); push(x, y - 1);
      }
      for (let pass = 0; pass < 2; pass++) {
        const clear = [];
        for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
          const i = (y * w + x) * 4;
          if (data[i + 3] === 0) continue;
          const m = Math.min(data[i], data[i + 1], data[i + 2]);
          if (m < 205) continue;
          if (data[i - 1] === 0 || data[i + 7] === 0 || data[i - w * 4 + 3] === 0 || data[i + w * 4 + 3] === 0) {
            clear.push(i);
          }
        }
        for (const i of clear) data[i + 3] = 0;
      }
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const i = (y * w + x) * 4;
        if (data[i + 3] === 0) continue;
        const m = Math.min(data[i], data[i + 1], data[i + 2]);
        if (m < 200) continue;
        if (data[i - 1] === 0 || data[i + 7] === 0 || data[i - w * 4 + 3] === 0 || data[i + w * 4 + 3] === 0) {
          data[i + 3] = Math.round(255 * Math.max(0, (245 - m) / 45));
        }
      }
      g.putImageData(imageData, 0, 0);
      return { canvas: c, data, width: w, height: h };
    } catch (err) { return { canvas: img, data: null, width: img.naturalWidth || img.width, height: img.naturalHeight || img.height }; }
  }
  // Kotak isi tiap karakter di sheet: pita baris dibagi menurut celah
  // kolom transparan. Sheet hasil generate tidak selalu grid seragam
  // (walk-3 berisi 8 frame per baris), jadi segmentasi dari isi gambar
  // membuat kaki tiap frame tepat di dasar kotak dan ukuran konsisten.
  // Bila frame terdeteksi lebih dari yang dibutuhkan, ambil tersebar rata.
  function segmentCells(processed, rows, perRow) {
    if (!processed || !processed.data) return null;
    const { data, width: w, height: h } = processed;
    const out = [];
    for (let r = 0; r < rows; r++) {
      const y0 = Math.floor((r * h) / rows), y1 = Math.floor(((r + 1) * h) / rows);
      const runs = [];
      let start = -1;
      for (let x = 0; x <= w; x++) {
        let filled = false;
        if (x < w) {
          for (let y = y0; y < y1; y++) if (data[(y * w + x) * 4 + 3] > 10) { filled = true; break; }
        }
        if (filled && start < 0) start = x;
        if (!filled && start >= 0) { if (x - start > 3) runs.push([start, x - 1]); start = -1; }
      }
      let picked = runs;
      if (runs.length > perRow) {
        picked = [];
        for (let i = 0; i < perRow; i++) picked.push(runs[Math.floor((i * runs.length) / perRow)]);
      }
      out.push(picked.map(([x0, x1]) => {
        let top = y1, bottom = y0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x <= x1; x++) {
            if (data[(y * w + x) * 4 + 3] > 10) { if (y < top) top = y; if (y > bottom) bottom = y; break; }
          }
        }
        return { x: x0, y: top, w: x1 - x0 + 1, h: bottom - top + 1 };
      }));
    }
    return out;
  }
  function loadAssets() {
    if (assets.loading || typeof Image === 'undefined' || typeof document === 'undefined') return;
    assets.loading = true;
    const load = (src, done) => { const img = new Image(); img.onload = () => done(img); img.onerror = () => {}; img.src = src; };
    load(ASSET_FILES.background, (img) => { assets.background = img; });
    Object.entries(ASSET_FILES.roomBackgrounds).forEach(([room, src]) => load(src, (img) => { assets.roomBackgrounds[room] = img; }));
    load(ASSET_FILES.sprites, (img) => {
      const processed = keyOutWhite(img);
      assets.sprites = processed.canvas;
      assets.spriteCells = segmentCells(processed, 3, 9);
    });
    load(ASSET_FILES.headsWalk, (img) => {
      const processed = keyOutWhite(img);
      assets.headsWalk = processed.canvas;
      assets.headsWalkCells = segmentCells(processed, HEAD_ORDER.length, WALK_FRAMES); // audit pemetaan 7x4
    });
    ASSET_FILES.walk.forEach((src, i) => load(src, (img) => {
      const processed = keyOutWhite(img);
      assets.walk[i] = processed.canvas;
      assets.walkCells[i] = segmentCells(processed, 9, WALK_FRAMES);
    }));
    load(ASSET_FILES.props, (img) => {
      const processed = keyOutWhite(img);
      assets.props = processed.canvas;
      assets.propCells = segmentCells(processed, 3, 4);
    });
    ASSET_FILES.idle.forEach((src, i) => load(src, (img) => {
      const processed = keyOutWhite(img);
      assets.idle[i] = processed.canvas;
      assets.idleCells[i] = segmentCells(processed, 9, IDLE_FRAMES);
    }));
    Object.entries(ASSET_FILES.portraitOverrides).forEach(([id, src]) => load(src, (img) => {
      assets.portraitOverrides[id] = img;
      if (lastPortrait) drawPortrait(lastPortrait.canvas, lastPortrait.agent, lastPortrait.expression);
    }));
    ASSET_FILES.portraits.forEach((src, i) => load(src, (img) => {
      assets.portraits[i] = img;
      if (lastPortrait) drawPortrait(lastPortrait.canvas, lastPortrait.agent, lastPortrait.expression);
    }));
  }

  /* ============================= Gambar ============================= */
  function clampCam() {
    const viewW = canvas.width / renderScale, viewH = canvas.height / renderScale;
    const worldW = W * cam.z, worldH = H * cam.z;
    cam.x = worldW <= viewW ? -(viewW - worldW) / 2 : Math.max(0, Math.min(worldW - viewW, cam.x));
    cam.y = worldH <= viewH ? -(viewH - worldH) / 2 : Math.max(0, Math.min(worldH - viewH, cam.y));
  }
  function fitToView() {
    const viewW = canvas.width / renderScale, viewH = canvas.height / renderScale;
    cam.z = Math.max(0.35, Math.min(2.5, Math.min(viewW / W, viewH / H, 1)));
    cam.x = 0; cam.y = 0; clampCam();
  }
  function applyCamera() {
    ctx.setTransform(renderScale * cam.z, 0, 0, renderScale * cam.z, -cam.x * renderScale, -cam.y * renderScale);
  }
  function screenToWorld(pt) { return { x: (pt.x + cam.x) / cam.z, y: (pt.y + cam.y) / cam.z }; }
  function rr(x, y, w, h, rad, fill, stroke) {
    const radius = Math.min(rad, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius); ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius); ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1.5; ctx.stroke(); }
  }
  function text(str, x, y, color, size, align, bold) {
    ctx.font = `${bold ? '700 ' : ''}${size || 11}px "Segoe UI", system-ui, sans-serif`;
    ctx.fillStyle = color; ctx.textAlign = align || 'left'; ctx.textBaseline = 'alphabetic';
    ctx.fillText(String(str), x, y); ctx.textAlign = 'left';
  }
  function bubble(msg, px, py) {
    const label = String(msg || '').slice(0, 46);
    if (!label) return;
    ctx.font = '12px "Segoe UI", system-ui, sans-serif';
    const w = Math.min(300, ctx.measureText(label).width + 20);
    const bx = Math.max(6, Math.min(W - w - 6, px - w / 2)), by = Math.max(8, py - 122);
    rr(bx, by, w, 26, 9, 'rgba(255,252,245,0.96)', 'rgba(146,110,52,0.55)');
    ctx.beginPath(); ctx.moveTo(px - 6, by + 26); ctx.lineTo(px + 6, by + 26); ctx.lineTo(px, by + 34); ctx.closePath();
    ctx.fillStyle = 'rgba(255,252,245,0.96)'; ctx.fill();
    ctx.fillStyle = '#2b2118'; ctx.fillText(label, bx + 10, by + 17);
  }
  const STATUS_COLORS = { working: '#f59e0b', chatting: '#a78bfa', walking: '#38bdf8', idle: '#22c55e', error: '#ef4444' };
  function drawAgent(agent, p, time) {
    const asset = assetFor(agent.id), skin = agentSkins[agent.id] || {};
    const scale = Number.isFinite(Number(skin.scale)) ? Math.max(0.7, Math.min(1.4, Number(skin.scale))) : 1;
    // Tinggi tampil sama untuk sprite diam dan frame jalan agar transisi
    // tidak melompat; dasar kotak isi (kaki) napak di titik lantai p.y.
    const height = SPRITE_HEIGHT * scale, feetY = p.y + 2;
    const choice = spriteChoice(agent.id, { moving: p.moving, time, facing: p.facing });
    const walking = !!(choice && choice.kind === 'walk' && assets.walk[choice.sheet]
      && assets.walkCells[choice.sheet] && assets.walkCells[choice.sheet][choice.row]
      && assets.walkCells[choice.sheet][choice.row][choice.frame]);
    // Bayangan tetap di lantai, sedikit menyusut pada frame melangkah.
    const shadowScale = walking && choice.frame % 2 === 1 ? 0.82 : 1;
    ctx.beginPath(); ctx.ellipse(p.x, p.y + 4, 24 * scale * shadowScale, 7 * scale * shadowScale, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(30,20,10,0.35)'; ctx.fill();
    let drawn = false;
    const headCell = choice && choice.kind === 'headWalk' && assets.headsWalkCells
      && assets.headsWalkCells[choice.row] && assets.headsWalkCells[choice.row][choice.frame];
    if (asset && headCell && assets.headsWalk) {
      // Sheet kepala dinormalisasi grid tetap 256x256: skala dan garis
      // kaki tidak berubah antarframe, tidak membesar-mengecil.
      const breathe = p.moving ? 1 : 1 + Math.sin(time / 900 + p.x * 0.03) * 0.012;
      const drawH = height * breathe;
      const width = drawH;
      ctx.save(); ctx.translate(p.x, feetY);
      if (choice.flip) ctx.scale(-1, 1);
      ctx.drawImage(assets.headsWalk, choice.frame * 256, choice.row * 256, 256, 256, -width / 2, -drawH, width, drawH);
      ctx.restore();
      drawn = true;
    } else if (asset && walking) {
      const cell = assets.walkCells[choice.sheet][choice.row][choice.frame];
      const width = height * (cell.w / cell.h);
      ctx.save(); ctx.translate(p.x, feetY);
      if (choice.flip) ctx.scale(-1, 1);
      ctx.drawImage(assets.walk[choice.sheet], cell.x, cell.y, cell.w, cell.h, -width / 2, -height, width, height);
      ctx.restore();
      drawn = true;
    } else if (assets.sprites && asset) {
      const cells = assets.spriteCells && assets.spriteCells[asset.sprite.row];
      const cell = cells && cells[asset.sprite.col];
      // Hidup saat diam: napas halus, bobbing mengetik kecil, dan
      // sesekali minum kopi dari cangkir aset di mejanya.
      const phase = (time / 1000 + asset.index * 1.7) % 14;
      const sipping = !p.moving && phase > 11.5;
      const typing = !p.moving && !sipping && (agent.status === 'working' || agent.status === 'chatting');
      const breathe = p.moving ? 1 : 1 + Math.sin(time / 900 + p.x * 0.03) * 0.012;
      const bob = typing ? Math.abs(Math.sin(time / 180 + asset.index)) * 2.2 : 0;
      const drawH = height * breathe;
      ctx.save(); ctx.translate(p.x, feetY - bob);
      if (p.facing < 0) ctx.scale(-1, 1);
      if (cell) {
        const width = drawH * (cell.w / cell.h);
        ctx.drawImage(assets.sprites, cell.x, cell.y, cell.w, cell.h, -width / 2, -drawH, width, drawH);
      } else {
        const sheet = assets.sprites, sw = (sheet.width || 2048) / 9, sh = (sheet.height || 1152) / 3;
        const width = drawH * (sw / sh);
        ctx.drawImage(sheet, asset.sprite.col * sw, asset.sprite.row * sh, sw, sh, -width / 2, -drawH, width, drawH);
      }
      ctx.restore();
      if (sipping && assets.props && assets.propCells) {
        const cup = assets.propCells[2] && assets.propCells[2][3];
        if (cup) {
          const lift = Math.sin(Math.min(1, (phase - 11.5) / 2.5) * Math.PI) * 16;
          const cw = 22 * (cup.w / cup.h);
          ctx.drawImage(assets.props, cup.x, cup.y, cup.w, cup.h, p.x + 14, p.y - 52 - lift, cw, 22);
        }
      }
      drawn = true;
    }
    if (!drawn) {
      ctx.beginPath(); ctx.arc(p.x, p.y - 34, 17, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(30,41,59,0.75)'; ctx.fill();
      text((agent.name || '?').slice(0, 1), p.x, p.y - 29, '#fff', 15, 'center', true);
    }
    if (selectedId === agent.id || hoverId === agent.id) {
      ctx.beginPath(); ctx.ellipse(p.x, p.y + 4, 30 * scale, 9 * scale, 0, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,217,122,0.95)'; ctx.lineWidth = 2.5; ctx.stroke();
    }
    const label = (agent.isHead ? '★ ' : '') + (agent.name || agent.id);
    ctx.font = '700 12px "Segoe UI", system-ui, sans-serif';
    const w = ctx.measureText(label).width + 26;
    rr(p.x - w / 2, p.y + 9, w, 19, 9, 'rgba(12,16,28,0.72)', 'rgba(255,217,122,0.35)');
    ctx.beginPath(); ctx.arc(p.x - w / 2 + 11, p.y + 18.5, 4, 0, Math.PI * 2);
    ctx.fillStyle = STATUS_COLORS[agent.status] || '#94a3b8'; ctx.fill();
    text(label, p.x + 7, p.y + 23, '#f8fafc', 12, 'center', true);
    const route = routes.get(agent.id);
    if (route && route.bubble) bubble(route.bubble, p.x, p.y);
    else if (hoverId === agent.id || selectedId === agent.id
      || ((agent.status === 'working' || agent.status === 'chatting') && agent.thought)) bubble(agent.thought, p.x, p.y);
  }

  /* ================= Potret dialog (portrait sheet) ================= */
  function drawPortrait(portraitCanvas, agent, expression) {
    if (!portraitCanvas || typeof portraitCanvas.getContext !== 'function' || !agent) return false;
    const g = portraitCanvas.getContext('2d');
    if (!g) return false;
    lastPortrait = { canvas: portraitCanvas, agent, expression };
    loadAssets();
    const pw = portraitCanvas.width || 288, ph = portraitCanvas.height || 360;
    const asset = assetFor(agent.id);
    const override = assets.portraitOverrides[agent.id] || null;
    const sheet = asset ? assets.portraits[asset.portrait.sheet] : null;
    const grad = g.createLinearGradient(0, 0, 0, ph);
    grad.addColorStop(0, '#fdf6e3'); grad.addColorStop(1, '#e8dcc0');
    g.fillStyle = grad; g.fillRect(0, 0, pw, ph);
    if (override) {
      const sw = override.naturalWidth || override.width, sh = override.naturalHeight || override.height;
      const scale = Math.max(pw / sw, ph / sh), dw = sw * scale, dh = sh * scale;
      g.drawImage(override, (pw - dw) / 2, Math.min(0, (ph - dh) * 0.15), dw, dh);
    } else if (sheet && asset) {
      const sw = (sheet.naturalWidth || sheet.width) / 3, sh = (sheet.naturalHeight || sheet.height) / 3;
      const scale = Math.max(pw / sw, ph / sh), dw = sw * scale, dh = sh * scale;
      g.drawImage(sheet, asset.portrait.col * sw, asset.portrait.row * sh, sw, sh,
        (pw - dw) / 2, Math.min(0, (ph - dh) * 0.25), dw, dh);
    } else {
      g.fillStyle = '#8a6d3b'; g.font = '700 64px "Segoe UI", system-ui, sans-serif'; g.textAlign = 'center';
      g.fillText((agent.name || '?').slice(0, 1), pw / 2, ph / 2); g.textAlign = 'left';
    }
    const badge = EMOTION_BADGES[expression] || EMOTION_BADGES.proud;
    g.beginPath(); g.arc(pw - 34, 34, 22, 0, Math.PI * 2);
    g.fillStyle = badge.color; g.fill();
    g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,0.9)'; g.stroke();
    g.fillStyle = '#ffffff'; g.font = '700 24px "Segoe UI", system-ui, sans-serif'; g.textAlign = 'center';
    g.fillText(badge.symbol, pw - 34, 43); g.textAlign = 'left';
    return true;
  }

  /* ============================ Gerak ============================ */
  function onStateTransitions(next) {
    const tasks = next.tasks || [];
    if (stateSeen) {
      for (const done of detectCompletions(prevTaskStatus, tasks)) {
        const agent = (next.agents || []).find((a) => a.id === done.agentId);
        if (!agent || agent.id === 'nova') continue;
        if (agent.taskId && agent.taskId !== done.taskId) continue;
        const steps = reportRoute(agent, next.agents, next.departments, done.title);
        if (steps.length) routes.set(agent.id, { steps, idx: 0, pauseUntil: 0, bubble: null });
      }
    }
    if (stateSeen && onReport) {
      const events = detectReportEvents(prevTaskStatus, prevTaskReview, tasks, next.agents, next.departments);
      if (events.length) { try { onReport(events); } catch (err) { console.error('[report-popup]', err); } }
    }
    prevTaskStatus.clear(); prevTaskReview.clear();
    for (const t of tasks) {
      if (!t || !t.id) continue;
      prevTaskStatus.set(t.id, t.status); prevTaskReview.set(t.id, reviewSignature(t));
    }
    stateSeen = true;
    for (const a of next.agents || []) {
      if ((a.status === 'working' || a.status === 'chatting') && a.taskId) routes.delete(a.id);
    }
  }
  function moveDraw(dt, now) {
    if (!state) return;
    const step = (WALK_SPEED * dt) / 1000;
    for (const agent of state.agents || []) {
      if (!agentInRoom(agent, currentRoom)) continue;
      let p = drawPos.get(agent.id);
      const goal = goalFor(agent);
      if (!p) { const s = deskOf(agent); p = { x: s.x, y: s.y, facing: 1, moving: false }; drawPos.set(agent.id, p); }
      const route = routes.get(agent.id);
      if (route && route.pauseUntil && now < route.pauseUntil) { p.moving = false; continue; }
      const dx = goal.x - p.x, dy = goal.y - p.y, dist = Math.hypot(dx, dy);
      if (dist <= Math.max(step, 0.6)) {
        p.x = goal.x; p.y = goal.y; p.moving = false;
        if (route) {
          const cur = route.steps[route.idx];
          if (cur && cur.pauseMs && !route.pauseUntil) { route.pauseUntil = now + cur.pauseMs; route.bubble = cur.bubble || null; }
          else {
            route.idx += 1; route.pauseUntil = 0; route.bubble = null;
            if (route.idx >= route.steps.length) routes.delete(agent.id);
          }
        }
      } else {
        p.x += (dx / dist) * step; p.y += (dy / dist) * step; p.moving = true;
        if (Math.abs(dx) > 2) p.facing = dx < 0 ? -1 : 1;
      }
    }
  }
  function drawProp(prop) {
    if (!assets.props) return;
    const cellRef = PROP_CELLS[prop.kind];
    if (!cellRef) return;
    const cells = assets.propCells && assets.propCells[cellRef.row];
    const cell = cells && cells[cellRef.col];
    ctx.beginPath(); ctx.ellipse(prop.x, prop.y + 3, prop.h * 0.42, prop.h * 0.1, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(30,20,10,0.28)'; ctx.fill();
    if (cell) {
      const width = prop.h * (cell.w / cell.h);
      ctx.drawImage(assets.props, cell.x, cell.y, cell.w, cell.h, prop.x - width / 2, prop.y - prop.h, width, prop.h);
    } else {
      const sw = (assets.props.width || 2048) / 4, sh = (assets.props.height || 1536) / 3;
      const width = prop.h * (sw / sh);
      ctx.drawImage(assets.props, cellRef.col * sw, cellRef.row * sh, sw, sh, prop.x - width / 2, prop.y - prop.h, width, prop.h);
    }
  }
  function drawWorld(now, dt) {
    ctx.save(); applyCamera();
    const roomBg = assets.roomBackgrounds[currentRoom] || assets.background;
    if (roomBg) ctx.drawImage(roomBg, 0, 0, W, H);
    else {
      const grad = ctx.createLinearGradient(0, 0, 0, H);
      grad.addColorStop(0, '#f3e5c3'); grad.addColorStop(1, '#d9c49a');
      ctx.fillStyle = grad; ctx.fillRect(0, 0, W, H);
      text('Memuat kantor…', W / 2, H / 2, '#6b5320', 28, 'center', true);
    }
    if (currentRoom !== 'all' && ROOM_LAYOUTS[currentRoom]) {
      ctx.fillStyle = ROOM_LAYOUTS[currentRoom].tint; ctx.fillRect(0, 0, W, H);
      rr(620, 54, 360, 54, 14, 'rgba(255,248,234,0.88)', ROOM_LAYOUTS[currentRoom].accent);
      text(((ROOMS.find((r) => r.id === currentRoom) || {}).label || '').toUpperCase(), 800, 88, ROOM_LAYOUTS[currentRoom].accent, 24, 'center', true);
    }
    if (state) {
      moveDraw(dt, now);
      // Kedalaman: perabot dan agen digambar urut y, jadi agen bisa
      // berjalan di belakang atau di depan meja dengan benar.
      const items = [];
      const roomAgents = visibleAgents(state.agents || [], currentRoom);
      const roomProps = currentRoom === 'lounge' ? LOUNGE_PROPS : propsForAgents(roomAgents);
      for (const prop of roomProps) items.push({ y: prop.y, prop });
      for (const agent of roomAgents) {
        const p = drawPos.get(agent.id);
        if (p) items.push({ y: p.y, agent, p });
      }
      items.sort((a, b) => a.y - b.y);
      for (const item of items) {
        if (item.prop) drawProp(item.prop);
        else drawAgent(item.agent, item.p, now);
      }
    }
    ctx.restore();
    ctx.setTransform(renderScale, 0, 0, renderScale, 0, 0);
    const viewW = canvas.width / renderScale, viewH = canvas.height / renderScale;
    rr(10, 10, 340, 26, 8, 'rgba(12,16,28,.72)', 'rgba(255,217,122,.4)');
    ctx.beginPath(); ctx.arc(22, 23, 4, 0, Math.PI * 2); ctx.fillStyle = '#ffd97a'; ctx.fill();
    text('AGENT OFFICE HQ  •  ' + ((ROOMS.find((r) => r.id === currentRoom) || {}).label || 'Semua Ruangan') + '  •  Zoom: scroll  •  Pan: drag', 32, 27, '#f8fafc', 10);
    rr(viewW - 130, 10, 120, 26, 8, 'rgba(12,16,28,.72)', 'rgba(255,217,122,.4)');
    text(`Skala ${Math.round(cam.z * 100)}%`, viewW - 70, 27, '#f8fafc', 10, 'center');
    text(new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }), viewW - 16, viewH - 14, '#f8fafc', 10, 'right', true);
  }
  function frame(now) {
    const dt = Math.min(80, now - last); last = now;
    ctx.setTransform(renderScale, 0, 0, renderScale, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.clearRect(0, 0, canvas.width / renderScale, canvas.height / renderScale);
    drawWorld(now, dt);
    requestAnimationFrame(frame);
  }

  /* ================================ Input ================================= */
  function pointFromEvent(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) * ((canvas.width / renderScale) / rect.width),
      y: (e.clientY - rect.top) * ((canvas.height / renderScale) / rect.height),
    };
  }
  function findAgent(screenPt) {
    if (!state) return null;
    const pt = screenToWorld(screenPt);
    let found = null, best = 34 / cam.z;
    for (const agent of visibleAgents(state.agents || [], currentRoom)) {
      const p = drawPos.get(agent.id);
      if (!p) continue;
      const d = Math.hypot(p.x - pt.x, p.y - 40 - pt.y);
      if (d < best) { best = d; found = agent; }
    }
    return found;
  }

  /* =============================== API ============================= */
  function setMode(next) {
    view = next === 'retro' ? 'retro' : 'hd';
    renderScale = view === 'retro' ? 1 : 2;
    canvas.width = Math.round(960 * renderScale); canvas.height = Math.round(540 * renderScale);
    if (cam.z === 1 && cam.x === 0 && cam.y === 0) fitToView(); else clampCam();
    return view === 'retro' ? 'retro' : '3d';
  }
  function setHD(on) { return setMode(on ? 'hd' : 'retro'); }
  function init(el, selectFn) {
    canvas = el; ctx = canvas.getContext('2d');
    onSelect = typeof selectFn === 'function' ? selectFn : () => {};
    loadAssets(); setMode('hd'); fitToView();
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
      dragging = true; dragStart = { cx: e.clientX, cy: e.clientY }; camStart = { x: cam.x, y: cam.y };
      canvas.style.cursor = 'grabbing';
    });
    window.addEventListener('mouseup', () => { dragging = false; dragStart = null; });
    canvas.addEventListener('mouseleave', () => { hoverId = null; dragging = false; dragStart = null; });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const pt = pointFromEvent(e), before = screenToWorld(pt);
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      cam.z = Math.max(0.35, Math.min(3, cam.z * factor));
      cam.x = before.x * cam.z - pt.x; cam.y = before.y * cam.z - pt.y;
      clampCam();
    }, { passive: false });
    requestAnimationFrame(frame);
  }
  function setState(nextState) { if (nextState) onStateTransitions(nextState); state = nextState; }
  function setSkins(skins) { agentSkins = skins && typeof skins === 'object' ? skins : {}; }
  function setReportHandler(fn) { onReport = typeof fn === 'function' ? fn : null; }

  const api = {
    init, setState, setMode, setHD, setSkins, setReportHandler, drawPortrait, setRoom, getRoom: () => currentRoom,
    fitToView: () => fitToView(),
    _route: { idleGoal, headOf, pathPoints, reportRoute, detectCompletions, goalFor, routes, deskOf },
    _popup: { POPUP_ROOMS, roomOfAgent, expressionFor, reviewSignature, detectReportEvents, shouldShowReport, createReportQueue, EMOTION_BADGES },
    _assets: { AGENT_ORDER, HEAD_ORDER, ASSET_FILES, DESKS, PROP_CELLS, LOUNGE_PROPS, propsForAgents, assetFor, deskOf },
    _rooms: { ROOMS, ROOM_LAYOUTS, ROOM_MEMBERS, agentInRoom, visibleAgents, setRoom, getRoom: () => currentRoom },
    _walk: { HEAD_ORDER, WALK_FRAME_MS, WALK_FRAMES, IDLE_FRAME_MS, IDLE_FRAMES, SPRITE_HEIGHT, walkFrameAt, idleFrameAt, spriteChoice, segmentCells },
  };
  if (typeof window !== 'undefined') window.Office = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
