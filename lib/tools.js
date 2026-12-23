'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { exec, spawn, spawnSync } = require('node:child_process');
const readline = require('node:readline');
const defaultStore = require('./store');
const { ImageGen } = require('./imagegen');

/**
 * Toolbox — definisi dan eksekusi tool yang tersedia bagi agen.
 * Menjaga keamanan (path sandbox workspace, izin, blokir perintah destruktif).
 */
class Toolbox {
  constructor(store = defaultStore) {
    this.store = store;
    this.MAX_FILE_BYTES = 200 * 1024;
    this.MAX_OUTPUT = 8000;
    this.DANGEROUS = /\b(rm\s+-rf|del\s+\/[fqs]|format\s+[a-z]:|shutdown|taskkill\s+\/f\s+\/im|reg\s+delete|rd\s+\/[sq]|Remove-Item[^\n]*-Recurse|Stop-Computer|mkfs|diskpart|curl[^\n]*\|\s*(ba)?sh|iwr[^\n]*\|\s*iex)\b/i;

    this.DEFINITIONS = [
      { name: 'system_info', description: 'Ambil informasi perangkat: OS, CPU, RAM, Node, direktori kerja, dan waktu sekarang.', args: {} },
      { name: 'list_files', description: 'Daftar isi direktori di dalam workspace.', args: { path: 'string (opsional, relatif terhadap workspace)' } },
      { name: 'read_file', description: 'Baca file teks di dalam workspace.', args: { path: 'string (relatif terhadap workspace)' } },
      { name: 'write_file', description: 'Tulis atau timpa file teks di dalam workspace. Hanya aktif jika allowWrite = true.', args: { path: 'string', content: 'string' } },
      { name: 'run_command', description: 'Jalankan perintah shell di dalam workspace. Hanya aktif jika allowShell = true.', args: { command: 'string' } },
      { name: 'save_memory', description: 'Simpan catatan penting ke memori permanen agen ini.', args: { text: 'string' } },
      { name: 'web_search', description: 'Cari informasi dari internet (DuckDuckGo/Wikipedia). Hanya aktif jika allowNetwork = true.', args: { query: 'string' } },
      { name: 'http_get', description: 'Ambil konten URL publik (http/https). Hanya aktif jika allowNetwork = true.', args: { url: 'string' } },
      { name: 'read_lines', description: 'Baca sebagian file teks/CSV besar di workspace tanpa memuat seluruh isi.', args: { path: 'string', offset: 'number (opsional)', limit: 'number (opsional, maks 500)' } },
      { name: 'analyze_csv', description: 'Analisis file CSV besar: jumlah baris, kolom, contoh data, dan statistik numerik.', args: { path: 'string' } },
      {
        name: 'generate_image',
        description: 'Buat FILE GAMBAR di workspace memakai provider LUAR gratis (Cloudflare Workers AI free tier, cadangan Pollinations tanpa API key) sehingga perangkat pengguna tidak dibebani. WAJIB dipanggil jika pengguna meminta gambar, desain visual, ilustrasi, atau logo. Tulis prompt yang kaya detail (subjek, pencahayaan, tekstur, sudut kamera) dan opsional negative_prompt. Mengembalikan path file — sertakan path itu di hasil akhir. DILARANG menulis tautan gambar luar seperti i.imgur.com.',
        args: {
          prompt: 'string (deskripsi detail subjek + gaya + pencahayaan)',
          negative_prompt: 'string (opsional, hal yang dihindari)',
          steps: 'number (opsional, 1-8, default 4)',
          width: 'number (opsional, 64-768; dipakai provider cadangan)',
          height: 'number (opsional, 64-768; dipakai provider cadangan)',
          filename: 'string (opsional, .png/.jpg)',
        },
      },
      { name: 'delegate', description: 'Berikan sub-tugas ke agen/departemen lain untuk dikerjakan paralel.', args: { title: 'string', description: 'string', department: 'brain|engineering|research|design|ops|qa (opsional)' } },
    ];
  }

  /* ---------- helpers ---------- */
  safePath(input, settings) {
    const root = path.resolve(settings.workspace || this.store.WORKSPACE);
    const rel = String(input || '.');
    const target = path.resolve(root, rel);
    const relPath = path.relative(root, target);
    const inside = relPath === '' || (relPath !== '..'
      && !relPath.startsWith('..' + path.sep)
      && !path.isAbsolute(relPath));
    if (!inside) {
      throw new Error(`Akses ditolak: path harus berada di dalam workspace (${root}).`);
    }
    // Anti-symlink: pastikan realpath target/parent tetap di dalam workspace.
    const rootReal = fs.realpathSync.native ? fs.realpathSync.native(root) : fs.realpathSync(root);
    const checkReal = (p) => {
      const rp = fs.realpathSync.native ? fs.realpathSync.native(p) : fs.realpathSync(p);
      const rrel = path.relative(rootReal, rp);
      const ok = rrel === '' || (rrel !== '..' && !rrel.startsWith('..' + path.sep) && !path.isAbsolute(rrel));
      if (!ok) throw new Error(`Akses ditolak: path keluar dari workspace melalui symlink (${root}).`);
      return rp;
    };
    try {
      if (fs.existsSync(target)) {
        checkReal(target);
      } else {
        // untuk file baru, cek parent terdekat yang ada
        let parent = path.dirname(target);
        while (parent && !fs.existsSync(parent)) {
          const next = path.dirname(parent);
          if (next === parent) break;
          parent = next;
        }
        if (parent && fs.existsSync(parent)) checkReal(parent);
      }
    } catch (err) {
      if (/Akses ditolak/.test(err.message)) throw err;
      // jika realpath gagal karena alasan lain, fallback ke cek lexical saja
    }
    return target;
  }

  short(text) {
    const s = String(text ?? '');
    return s.length > this.MAX_OUTPUT ? s.slice(0, this.MAX_OUTPUT) + '\n…[dipangkas]' : s;
  }

  /* ---------- tool implementations ---------- */
  async systemInfo() {
    const mb = (n) => (n / 1024 / 1024).toFixed(0) + ' MB';
    return [
      `OS: ${os.type()} ${os.release()} (${os.arch()})`,
      `CPU: ${os.cpus().length} core — ${os.cpus()[0]?.model || 'unknown'}`,
      `RAM: total ${mb(os.totalmem())}, bebas ${mb(os.freemem())}`,
      `Node: ${process.version}`,
      `Workspace: ${this.store.get().settings.workspace}`,
      `Waktu: ${new Date().toLocaleString('id-ID')}`,
    ].join('\n');
  }

  listFiles(args, settings) {
    const target = this.safePath(args.path || '.', settings);
    const items = fs.readdirSync(target, { withFileTypes: true });
    if (!items.length) return '(direktori kosong)';
    return items.slice(0, 200).map((i) => `${i.isDirectory() ? '[DIR] ' : '      '}${i.name}`).join('\n');
  }

  readFile(args, settings) {
    if (!settings.allowRead) throw new Error('Fitur read_file sedang nonaktif di pengaturan.');
    const target = this.safePath(args.path, settings);
    const stat = fs.statSync(target);
    if (stat.size > this.MAX_FILE_BYTES) throw new Error('File terlalu besar untuk dibaca agen (>200 KB).');
    return fs.readFileSync(target, 'utf8');
  }

  writeFile(args, settings, ctx) {
    if (!settings.allowWrite) throw new Error('Fitur write_file sedang nonaktif di pengaturan. Aktifkan di panel Settings.');
    const target = this.safePath(args.path, settings);
    if (ctx?.taskId) {
      const steps = this.store.get().tasks.find((t) => t.id === ctx.taskId)?.steps || [];
      const want = path.resolve(target).toLowerCase();
      for (const s of steps) {
        if (s.tool !== 'generate_image' || !s.ok) continue;
        let name = String(s.args?.filename || '').trim();
        if (!name) continue;
        if (!/\.(png|jpg|jpeg|webp|svg)$/i.test(name)) name += '.png';
        try {
          const imgTarget = path.resolve(this.safePath(name, settings)).toLowerCase();
          if (imgTarget === want) {
            throw new Error(`DILARANG menimpa "${args.path}" dengan write_file karena file ini sudah berhasil dibuat oleh generate_image. Sertakan path file gambar ini apa adanya di jawaban final, tanpa menulis ulang filenya.`);
          }
        } catch (e) {
          if (/DILARANG menimpa/.test(e.message)) throw e;
        }
      }
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, String(args.content ?? ''), 'utf8');
    return `Berhasil menulis ${path.relative(settings.workspace, target)} (${String(args.content ?? '').length} karakter).`;
  }

  runCommand(args, settings) {
    if (!settings.allowShell) throw new Error('Fitur run_command sedang nonaktif di pengaturan. Aktifkan di panel Settings.');
    const command = String(args.command || '');
    if (!command.trim()) throw new Error('Perintah kosong.');
    if (this.DANGEROUS.test(command)) throw new Error('Perintah diblokir demi keamanan (terdeteksi pola destruktif).');
    return new Promise((resolve) => {
      exec(command, {
        cwd: settings.workspace,
        timeout: 15000,
        maxBuffer: this.MAX_OUTPUT * 4,
        windowsHide: true,
        env: { ...process.env, NO_COLOR: '1' },
      }, (err, stdout, stderr) => {
        const out = this.short(stdout || '');
        const errOut = this.short(stderr || '');
        if (err && !out && !errOut) return resolve({ ok: false, output: `Error: ${err.message}` });
        resolve({
          ok: !err,
          output: [out, errOut && `[stderr] ${errOut}`, err && err.killed ? '[timeout]' : ''].filter(Boolean).join('\n') || '(tanpa output)',
        });
      });
    });
  }

  requireNetwork() {
    if (!this.store.get().settings.allowNetwork) {
      throw new Error('Akses internet sedang nonaktif. Aktifkan allowNetwork di panel Settings.');
    }
  }

  checkPublicUrl(raw) {
    const u = new URL(String(raw || '').trim());
    if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Hanya URL http/https yang diperbolehkan.');
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const isPrivateV4 = (ip) => {
      const m = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
      if (!m) return false;
      const p = m.slice(1).map(Number);
      if (p.some((n) => n > 255)) return false;
      const [a,b] = p;
      if (a === 0) return true; // 0.0.0.0/8
      if (a === 10) return true;
      if (a === 127) return true;
      if (a === 169 && b === 254) return true; // link-local
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
      return false;
    };
    const isPrivateV6 = (ip) => {
      const v = ip.toLowerCase();
      if (v === '::1' || v === '::' || v === '0:0:0:0:0:0:0:1' || v === '0:0:0:0:0:0:0:0') return true;
      if (v.startsWith('fe80:')) return true; // link-local
      if (v.startsWith('fc') || v.startsWith('fd')) return true; // ULA fc00::/7
      // IPv4-mapped ::ffff:127.0.0.1
      const mapped = v.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
      if (mapped && isPrivateV4(mapped[1])) return true;
      return false;
    };
    if (h === 'localhost' || isPrivateV4(h) || isPrivateV6(h)) {
      throw new Error('Akses ke alamat privat/jaringan lokal diblokir.');
    }
    return u;
  }

  async fetchGuarded(url, timeout = 15000, maxBytes = 1024 * 1024) {
    let current = this.checkPublicUrl(url);
    for (let i = 0; i < 4; i++) {
      const res = await fetch(current.toString(), {
        signal: AbortSignal.timeout(timeout),
        redirect: 'manual',
        headers: { 'User-Agent': 'AgentOffice/0.1 (local AI office)' },
      });
      if ([301,302,303,307,308].includes(res.status)) {
        const loc = res.headers.get('location');
        if (!loc) throw new Error('Redirect tanpa lokasi');
        current = this.checkPublicUrl(new URL(loc, current).toString());
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return { res, maxBytes };
    }
    throw new Error('Terlalu banyak redirect');
  }

  async readResponseTextLimited(res, maxBytes = 1024 * 1024) {
    const len = Number(res.headers.get('content-length') || 0);
    if (len > maxBytes) throw new Error(`Respons terlalu besar (>${Math.round(maxBytes/1024)} KB)`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error(`Respons terlalu besar (>${Math.round(maxBytes/1024)} KB)`);
    return buf.toString('utf8');
  }

  stripHtml(s) {
    return String(s || '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;/g, "'")
      .replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  }

  async httpGet(args) {
    this.requireNetwork();
    const { res, maxBytes } = await this.fetchGuarded(args.url, 15000, 512 * 1024);
    const text = await this.readResponseTextLimited(res, maxBytes);
    const type = res.headers.get('content-type') || 'text';
    return `HTTP ${res.status} · ${type}\n${this.short(text).slice(0, 12000)}`;
  }

  async webSearch(args) {
    this.requireNetwork();
    const q = String(args.query || '').trim();
    if (!q) throw new Error('Query pencarian kosong.');
    const results = [];

    try {
      const { res, maxBytes } = await this.fetchGuarded('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q), 12000, 512 * 1024);
      const html = await this.readResponseTextLimited(res, maxBytes);
      const re = /class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
      let m;
      while ((m = re.exec(html)) && results.length < 6) {
        results.push({ title: this.stripHtml(m[2]), snippet: this.stripHtml(m[3]), url: this.stripHtml(m[1]) });
      }
    } catch { /* coba fallback */ }

    if (!results.length) {
      try {
        const { res, maxBytes } = await this.fetchGuarded('https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch='
          + encodeURIComponent(q) + '&format=json&srlimit=5', 12000, 512 * 1024);
        const data = JSON.parse(await this.readResponseTextLimited(res, maxBytes));
        for (const r of (data.query?.search || [])) {
          results.push({
            title: this.stripHtml(r.title),
            snippet: this.stripHtml(r.snippet),
            url: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(String(r.title).replace(/ /g, '_')),
          });
        }
      } catch (err) {
        throw new Error(`Pencarian gagal: ${err.message}`);
      }
    }
    if (!results.length) return `Tidak ada hasil untuk "${q}".`;
    return results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.snippet}\n   ${r.url}`).join('\n');
  }

  async readLines(args, settings) {
    if (!settings.allowRead) throw new Error('Fitur read_lines sedang nonaktif di pengaturan.');
    const target = this.safePath(args.path, settings);
    const offset = Math.max(0, Number(args.offset) || 0);
    const limit = Math.min(500, Math.max(1, Number(args.limit) || 100));
    const rl = readline.createInterface({ input: fs.createReadStream(target, { encoding: 'utf8' }), crlfDelay: Infinity });
    const lines = [];
    let i = 0;
    for await (const line of rl) {
      if (i >= offset && lines.length < limit) lines.push(line);
      i++;
      if (i >= offset + limit) break;
    }
    rl.close();
    if (!lines.length) return `Tidak ada baris pada offset ${offset} (total ${i} baris).`;
    return `Baris ${offset + 1}-${offset + lines.length} dari ${i} baris:\n`
      + lines.map((l, n) => `${offset + n + 1}: ${l}`).join('\n');
  }

  async analyzeCsv(args, settings) {
    if (!settings.allowRead) throw new Error('Fitur analyze_csv sedang nonaktif di pengaturan.');
    const target = this.safePath(args.path, settings);
    const stat = fs.statSync(target);
    if (stat.size > 200 * 1024 * 1024) throw new Error('CSV terlalu besar untuk dianalisis (>200 MB).');
    const rl = readline.createInterface({ input: fs.createReadStream(target, { encoding: 'utf8' }), crlfDelay: Infinity });
    let headers = null, rows = 0;
    const samples = [];
    const nums = [];
    for await (const line of rl) {
      if (!line.trim()) continue;
      const cols = line.split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
      if (!headers) {
        headers = cols;
        cols.forEach(() => nums.push({ min: Infinity, max: -Infinity, sum: 0, count: 0 }));
        continue;
      }
      rows++;
      if (samples.length < 3) samples.push(cols.slice(0, 8).join(' | '));
      cols.forEach((v, i) => {
        if (i >= nums.length || v === '') return;
        const n = Number(v);
        if (!Number.isFinite(n)) return;
        const s = nums[i];
        s.min = Math.min(s.min, n); s.max = Math.max(s.max, n); s.sum += n; s.count++;
      });
    }
    rl.close();
    if (!headers) return 'CSV kosong.';
    const stats = headers.slice(0, 10).map((h, i) => {
      const s = nums[i];
      return s.count
        ? `${h}: min=${s.min}, max=${s.max}, rata-rata=${(s.sum / s.count).toFixed(2)} (${s.count} nilai)`
        : `${h}: teks`;
    }).join('\n');
    return `Kolom (${headers.length}): ${headers.slice(0, 20).join(', ')}\nJumlah baris data: ${rows}\n\nContoh:\n${samples.join('\n')}\n\nStatistik:\n${stats}`;
  }

  runPython(script, payload, target, pythonBin, timeoutMs) {
    return new Promise((resolve) => {
      const child = spawn(pythonBin, [script, payload, target], {
        cwd: this.store.ROOT,
        env: {
          ...process.env,
          AGENT_OFFICE_MODEL_CACHE: path.join(this.store.ROOT, '.model-cache'),
        },
        windowsHide: true,
      });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => { out += String(d); });
      child.stderr.on('data', (d) => { err += String(d); });
      const timer = setTimeout(() => child.kill(), timeoutMs);
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, stdout: out, stderr: err });
      });
      child.on('error', (e) => {
        clearTimeout(timer);
        resolve({ code: -1, stdout: out, stderr: e.message });
      });
    });
  }

  /* --------------------------- generate_image (luar) --------------------------- */

  /**
   * Jalur LOKAL lama (Stable Diffusion / CPU / render_image.py).
   * Tidak lagi menjadi jalur utama: hanya dipakai bila pengguna secara sadar
   * menyalakan settings.imageLocalEnabled = true. File/model lokal tidak dihapus.
   */
  async generateImageLocal(prompt, args, settings, name) {
    const target = this.safePath(name, settings);
    fs.mkdirSync(path.dirname(target), { recursive: true });

    const venvPy = path.join(this.store.ROOT, '.venv-image',
      process.platform === 'win32' ? 'Scripts\\python.exe' : 'bin/python');
    const sdScript = path.join(this.store.ROOT, 'scripts', 'sd_generate.py');
    const hasAI = fs.existsSync(sdScript) && fs.existsSync(venvPy);

    if (hasAI) {
      const payload = Buffer.from(JSON.stringify({
        prompt,
        negative_prompt: String(args.negative_prompt || '').slice(0, 1000),
        steps: args.steps,
        width: args.width,
        height: args.height,
        seed: args.seed,
        filename: name,
      })).toString('base64');
      const run = await this.runPython(sdScript, payload, target, venvPy, 20 * 60 * 1000);
      if (run.code === 0 && fs.existsSync(target)) {
        const rel = path.relative(settings.workspace, target).replace(/\\/g, '/');
        const stdout = String(run.stdout || '');
        const value = (key, fallback) => {
          const m = stdout.match(new RegExp(`${key}=([^\\r\\n]+)`, 'i'));
          return m ? m[1].trim() : fallback;
        };
        const size = stdout.match(/(\d+)x(\d+)/);
        return [
          `Gambar berhasil dibuat memakai Stable Diffusion LOKAL (opsional, aktif karena imageLocalEnabled): ${rel}`,
          `Subjek yang digambar: ${value('SUBJECT', 'sesuai prompt')}.`,
          `Ukuran: ${size ? `${size[1]}x${size[2]}` : 'HD'}, ${(fs.statSync(target).size / 1024).toFixed(0)} KB.`,
          `Model: ${value('MODEL', 'Stable Diffusion')}. Perangkat: ${value('DEVICE', 'lokal')}.`,
          `Provider: lokal (SD).`,
          `Tampilkan di hasil akhir dengan: ![${value('SUBJECT', 'Hasil gambar')}](${rel})`,
          'File gambar sudah tersimpan di path tersebut. JANGAN memanggil write_file untuk menimpa path ini dan JANGAN menulis URL gambar dari situs luar (imgur, unsplash, dll).',
        ].join('\n');
      }
      throw new Error(`Renderer AI lokal gagal: ${this.short(String(run.stderr || run.stdout || '').slice(-600))}`);
    }

    const script = path.join(this.store.ROOT, 'scripts', 'render_image.py');
    if (fs.existsSync(script)) {
      const payload = Buffer.from(JSON.stringify({ prompt, filename: name })).toString('base64');
      const run = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
        [script, payload, target], { encoding: 'utf8', timeout: 30000, windowsHide: true });
      if (run.status === 0 && fs.existsSync(target)) {
        const rel = path.relative(settings.workspace, target).replace(/\\/g, '/');
        const m = String(run.stdout || '').match(/SUBJECT=([^\r\n]+)/i);
        const subject = (m ? m[1] : 'ilustrasi').trim();
        return [
          `Gambar PNG berhasil dibuat dan tersimpan: ${rel}`,
          `Subjek yang digambar: ${subject}.`,
          `Ukuran: ${(fs.statSync(target).size / 1024).toFixed(0)} KB, 1024x768 (HD).`,
          `Provider: lokal (renderer prosedural).`,
          `Tampilkan di hasil akhir dengan: ![${subject}](${rel})`,
          'JANGAN menulis URL gambar dari situs luar (imgur, unsplash, dll).',
        ].join('\n');
      }
      const svgTarget = target.replace(/\.[^.]+$/, '.svg');
      fs.writeFileSync(svgTarget, '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="768"><rect width="1024" height="768" fill="#dbeafe"/></svg>', 'utf8');
      const rel = path.relative(settings.workspace, svgTarget).replace(/\\/g, '/');
      return `Gambar SVG berhasil dibuat: ${rel}. Renderer PNG lokal tidak tersedia (${this.short(String(run.stderr || run.error?.message || '').slice(0, 200))}).`;
    }
    throw new Error('Renderer gambar lokal tidak ditemukan.');
  }

  /**
   * generate_image: default memakai provider LUAR gratis (Cloudflare Workers AI
   * lalu Pollinations). Jalur lokal hanya dipakai bila imageLocalEnabled = true.
   * Bila semua provider luar gagal -> error jelas, TIDAK kembali ke lokal.
   */
  async generateImage(args, settings) {
    if (!settings.allowWrite) {
      throw new Error('generate_image menulis file, sehingga membutuhkan allowWrite = true di Settings.');
    }
    const prompt = String(args.prompt || '').trim();
    if (!prompt) throw new Error('Deskripsi gambar (prompt) wajib diisi.');
    let name = String(args.filename || '').trim() || `gambar-${Date.now()}`;
    if (!/\.(png|jpg|jpeg|webp|svg)$/i.test(name)) name += '.png';

    // Jalur lokal hanya jika pengguna menyalakannya secara eksplisit.
    if (settings.imageLocalEnabled === true) {
      return this.generateImageLocal(prompt, args, settings, name);
    }

    const imageGen = this.imageGenFactory ? this.imageGenFactory(this.store) : new ImageGen(this.store);
    let out;
    try {
      out = await imageGen.generate(prompt, {
        steps: args.steps,
        width: args.width,
        height: args.height,
      });
    } catch (err) {
      const attempts = (err.attempts || [])
        .map((a) => `${a.provider}${a.status ? ` (HTTP ${a.status})` : ''}: ${a.error}`)
        .join('; ');
      throw new Error(
        `Gagal membuat gambar: semua provider gambar luar gagal. ${attempts || err.message}`
        + ' Jalur lokal (Stable Diffusion/CPU) TIDAK dipakai otomatis; aktifkan "imageLocalEnabled" di Settings bila memang ingin memakai perangkat lokal.'
      );
    }

    // Ekstensi mengikuti format asli dari provider agar MIME tersaji benar.
    const wantedExt = path.extname(name).toLowerCase();
    const realExt = out.ext || '.jpg';
    if (wantedExt && wantedExt !== realExt && !(realExt === '.jpg' && wantedExt === '.jpeg')) {
      name = name.slice(0, -wantedExt.length) + realExt;
    }
    const target = this.safePath(name, settings);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, out.buffer);

    const rel = path.relative(settings.workspace, target).replace(/\\/g, '/');
    const kb = (fs.statSync(target).size / 1024).toFixed(0);
    const providerLabel = out.provider === 'cloudflare'
      ? 'Cloudflare Workers AI (free tier)'
      : 'Pollinations (tanpa API key)';
    const fallbackNote = out.attempts.filter((a) => !a.ok).length
      ? `Fallback: ${out.attempts.filter((a) => !a.ok).map((a) => `${a.provider} gagal (${a.error})`).join('; ')}.`
      : 'Tanpa fallback (provider utama berhasil).';

    try {
      this.store.update((s) => {
        s.settings.lastImage = {
          at: Date.now(),
          provider: out.provider,
          model: out.model || '',
          file: rel,
          bytes: out.buffer.length,
          fallback: out.attempts.filter((a) => !a.ok).map((a) => a.provider),
        };
      });
    } catch { /* pencatatan opsional, jangan gagalkan hasil */ }

    return [
      `Gambar berhasil dibuat oleh provider LUAR: ${providerLabel} (model ${out.model || '-'}) -> ${rel}`,
      `Provider dipakai: ${out.provider}. ${fallbackNote}`,
      `Ukuran: ${kb} KB, format ${realExt.replace('.', '').toUpperCase()}.`,
      'Tampilkan di hasil akhir dengan: ![' + (prompt.slice(0, 60) || 'Hasil gambar') + `](${rel})`,
      'File gambar sudah tersimpan di path tersebut. JANGAN memanggil write_file untuk menimpa path ini dan JANGAN menulis URL gambar dari situs luar (imgur, unsplash, dll).',
    ].join('\n');
  }

  async execute(name, args, ctx) {
    const settings = this.store.get().settings;
    try {
      let result;
      switch (name) {
        case 'system_info': result = await this.systemInfo(); break;
        case 'list_files': result = this.listFiles(args, settings); break;
        case 'read_file': result = this.readFile(args, settings); break;
        case 'read_lines': result = await this.readLines(args, settings); break;
        case 'analyze_csv': result = await this.analyzeCsv(args, settings); break;
        case 'write_file': result = this.writeFile(args, settings, ctx); break;
        case 'generate_image': result = await this.generateImage(args, settings); break;
        case 'run_command': result = await this.runCommand(args, settings); break;
        case 'web_search': result = await this.webSearch(args); break;
        case 'http_get': result = await this.httpGet(args); break;
        case 'save_memory': {
          const text = String(args.text || '').slice(0, 1000);
          this.store.update((s) => {
            const a = s.agents.find((x) => x.id === ctx.agentId);
            if (a) a.memory.push({ text, ts: Date.now() });
          });
          result = 'Catatan disimpan ke memori permanen.';
          break;
        }
        case 'delegate': {
          result = {
            output: `Sub-tugas diteruskan ke ${args.department || 'Brain'}: ${args.title}`,
            delegation: {
              title: String(args.title || 'Sub-tugas'),
              description: String(args.description || ''),
              department: args.department || null,
              parentId: ctx.taskId || null,
            },
          };
          break;
        }
        default:
          return { ok: false, output: `Tool tidak dikenal: ${name}` };
      }
      if (typeof result === 'string') {
        if (name !== 'save_memory') {
          this.store.update((s) => {
            const a = s.agents.find((x) => x.id === ctx.agentId);
            if (a) a.stats.toolsUsed++;
          });
        }
        return { ok: true, output: this.short(result) };
      }
      if (result && result.delegation) {
        this.store.update((s) => {
          const a = s.agents.find((x) => x.id === ctx.agentId);
          if (a) a.stats.toolsUsed++;
        });
        return { ok: true, ...result };
      }
      this.store.update((s) => {
        const a = s.agents.find((x) => x.id === ctx.agentId);
        if (a) a.stats.toolsUsed++;
      });
      return { ok: result.ok !== false, output: this.short(result.output) };
    } catch (err) {
      return { ok: false, output: `${err.message}` };
    }
  }
}

const toolbox = new Toolbox(defaultStore);

module.exports = toolbox;
module.exports.Toolbox = Toolbox;
module.exports.DEFINITIONS = toolbox.DEFINITIONS;
module.exports.execute = toolbox.execute.bind(toolbox);
module.exports.safePath = toolbox.safePath.bind(toolbox);
