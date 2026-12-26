# Agent Office

**Agent Office** adalah kantor virtual lokal tempat agen AI bekerja, berkolaborasi, dan menggunakan perangkat Anda. Proyek ini dibangun dengan arsitektur ringan: **Node.js (tanpa dependency npm runtime), LLM lokal/OpenAI-compatible, dan frontend canvas mandiri**.

> Catatan: "Training" dalam konteks proyek ini berarti drill/tuning prompt dan workflow lokal di `workspace/`, bukan pelatihan model ML.

## Fitur Utama

- **Organisasi multi-divisi**: 27 agen di 6 departemen (Brain, Engineering, Research, Design, Operations, QA) dengan struktur kepala divisi, lantai/ruangan per divisi, dan lantai pimpinan.
- **Routing & delegasi tugas**: tugas baru diarahkan ke kepala divisi terkait; kepala divisi dapat mendelegasikan ke anggota tim dan mengonsolidasikan hasil. Nova bertindak sebagai direktur/task router.
- **Eksekusi berbasis tool**: agen dapat memanggil tool (baca/tulis file, shell, analisis data, pencarian web, HTTP GET, generate image, delegasi, dll.) sesuai izin yang diaktifkan.
- **QA gate & revisi**: hasil tugas dapat direview QA, ditolak untuk perbaikan (dengan batas revisi), dan diminta revisi oleh pengguna.
- **Pemulihan hasil terpotong**: bila model berhenti karena batas token (`finish_reason=length`) atau teks berakhir tidak wajar, Agent Office otomatis meminta lanjutan, menggabungkannya (tanpa duplikasi), lalu menyerahkan hasil utuh ke QA. Tugas dokumen/spesifikasi mendapat budget output lebih besar.
- **Penutupan proyek otomatis**: proyek yang seluruh tugas + sub-tugasnya sudah terminal (`done/failed/cancelled/escalated`) selalu ditutup dan diberi laporan akhir; bila ada kegagalan, laporan menyebut tugas yang gagal/eskalasi beserta penyebab dan langkah lanjut.
- **Dependensi tahan eskalasi**: tugas yang bergantung pada tugas berstatus `escalated` ditahan (`blocked`) — bukan mati permanen. Setelah tugas eskalasi dijalankan ulang/direvisi, dependen terbuka kembali dan proyek lanjut tanpa mengulang dari awal.
- **Arsip tugas**: tugas final atau berumur > 1 bulan dipindahkan ke arsip (manual atau otomatis terjadwal). Arsip bukan hapus: tidak tampil di papan utama, tetap tersimpan, bisa dicari dan dibuka kembali.
- **Model per tugas (opsional)**: form tugas dapat memilih model AI khusus untuk tugas tersebut tanpa mengubah mapping model bawaan tiap agen.
- **Diskusi/rapat multi-agen**: rapat terstruktur dengan putaran, agenda, mode "sampai kesimpulan", kelanjutan diskusi, dan pembuatan notulensi.
- **Kantor visual real-time**: kanvas interaktif (zoom/pan), status & pergerakan agen, bubble pikiran, chat langsung, papan tugas/progres/hasil, browser workspace, dan editor skin agen.
- **Agent skills per profesi**: skill dapat ditambah/edit/assign/aktif-nonaktif dan disuntikkan ke prompt agen sesuai departemen/agen.
- **Persistensi & pemulihan**: state disimpan di `data/state.json` (dengan backup bergilir), tugas yang berjalan dapat dilanjutkan setelah restart.
- **Mitigasi limit LLM**: retry + exponential backoff, pacing panggilan, cooldown per model, batas konkurensi, dan fallback model otomatis (untuk provider OpenAI-compatible) dapat dikonfigurasi di Settings.

## Arsitektur

Backend direfactor ke kelas OOP dengan ekspor kompatibel (backward-compatible):

- `server.js` — `AgentOfficeServer`: HTTP server, REST API, SSE, dan static file serving.
- `lib/store.js` — `StateStore`: state, default, migrasi (`mergeDefaults`), persistensi, aktivitas.
- `lib/engine.js` — `AgentEngine`: orkestrasi tugas/chat/meeting, routing & delegasi, QA, refleksi, simulasi agen.
- `lib/ollama.js` — `LLMClient`: integrasi Ollama/OpenAI-compatible, retry/backoff, pacing, fallback model.
- `lib/tools.js` — `Toolbox`: definisi & eksekusi tool, sandbox workspace, izin, utilitas file/jaringan/gambar.

Frontend:

- `public/index.html` — markup UI.
- `public/styles.css` — styling & animasi.
- `public/office.js` — renderer kanvas (`window.Office`).
- `public/app.js` — controller UI, API/SSE, render panel, interaksi pengguna.

## Struktur Proyek

```text
agent-office/
├─ server.js
├─ package.json
├─ README.md
├─ lib/
│  ├─ store.js
│  ├─ engine.js
│  ├─ ollama.js
│  └─ tools.js
├─ public/
│  ├─ index.html
│  ├─ styles.css
│  ├─ office.js
│  └─ app.js
├─ scripts/
│  ├─ sd_generate.py        # generator gambar (Stable Diffusion lokal, opsional)
│  └─ render_image.py       # fallback renderer gambar (opsional)
├─ tests/
│  ├─ smoke-test.js
│  ├─ movement-test.js
│  ├─ bigdata-test.js
│  ├─ tool-report-test.js
│  ├─ unit-hardening-test.js
│  ├─ project-intake-test.js
│  ├─ audit-internal-test.js
│  ├─ server-routes-test.js
│  ├─ recovery-archive-test.js
│  └─ continuous-monitor.js
├─ data/                    # state runtime (dibuat/diisi saat berjalan)
└─ workspace/               # sandbox file kerja agen
```

## Prasyarat

- **Node.js >= 18**
- Salah satu provider LLM:
  - **Ollama** lokal (mis. `http://127.0.0.1:11434`)
  - **OpenAI-compatible** endpoint (mis. 9router/gateway lain) beserta API key bila diperlukan
- (Opsional) Python + dependensi terkait untuk `generate_image` lokal berkualitas tinggi; tanpa itu, kemampuan gambar bisa terbatas/fallback.

## Menjalankan

```bash
node server.js
```

Atau gunakan skrip yang tersedia:

```bat
START.bat
```

Buka: `http://127.0.0.1:3100`

Variabel lingkungan yang didukung:
- `PORT` (default: `3100`)
- `HOST` (default: `127.0.0.1`)
- `AGENT_OFFICE_API_TOKEN` (token API; bila kosong, server membuat token acak dan menyimpannya di `settings.apiToken` pada state)
- `AGENT_OFFICE_ALLOWED_HOSTS` (daftar hostname tambahan yang diizinkan pada header `Host`, dipisah koma/spasi)
- `AGENT_OFFICE_DATA_DIR` (override direktori data/state)
- `AGENT_OFFICE_WORKSPACE` (override direktori workspace)

## Autentikasi API

Semua endpoint `/api/*` — termasuk `GET /api/state`, `GET /api/status`, dan SSE `GET /api/events` — wajib token valid:

- Tanpa token → `401`; token salah → `403`.
- Token dikirim lewat header `x-agent-office-token` (wajib untuk mutasi `POST`/`DELETE`).
- Untuk `GET`/`HEAD` (SSE `EventSource`, `<img>`, unduhan) token juga diterima lewat cookie sesi `ao_session` yang bersifat `HttpOnly` + `SameSite=Strict`.
- `Origin`/`Referer` **bukan** bukti autentikasi: header itu bisa dipalsukan klien non-browser. Origin hanya dipakai sebagai pemeriksaan tambahan pada mutasi.
- Header `Host` divalidasi: hanya `127.0.0.1`, `localhost`, `::1`, host bind, dan nama di `AGENT_OFFICE_ALLOWED_HOSTS` yang diterima; host asing ditolak `403` (menutup DNS rebinding).
- **UI lokal tanpa input token manual**: saat halaman dibuka dari loopback, server menyuntikkan token ke halaman (`window.__AO_TOKEN`) dan memasang cookie sesi `HttpOnly; SameSite=Strict`. Token tidak pernah masuk URL, log, `/api/status`, maupun `/api/state`.
- **HOST non-loopback**: bila `HOST` bukan loopback dan token belum terpasang, server menolak jalan dengan pesan jelas (API tidak boleh terbuka ke jaringan tanpa autentikasi).
- Akses dari perangkat lain (HOST terbuka ke jaringan): UI akan meminta token sekali; token disimpan per-tab (`sessionStorage`) lalu ditukar menjadi cookie sesi lewat `GET /api/session`.

## Konfigurasi (UI Settings)

Pengaturan utama dapat diubah dari panel **Settings**:
- Provider/model/URL/API key
- Model cadangan (fallback), retry, dan jeda antar panggilan LLM
- Otomasi tugas & batas putaran tool
- Izin tool: baca/tulis file, shell, akses jaringan
- Parameter runtime (context, interval tick, dll.)
- Arsip otomatis: `autoArchive`, `autoArchiveFinalDays` (default 7), `autoArchiveMaxAgeDays` (default 30)

## API Tambahan (Pemulihan & Arsip)

- `POST /api/task/:id/run` — jalankan ulang tugas (termasuk `failed`/`escalated`); membuka kembali tugas dependen yang ikut gagal.
- `POST /api/task/:id/revise` — kirim revisi untuk tugas; juga membuka kembali dependen yang tertaut.
- `POST /api/task/:id/archive` / `POST /api/task/:id/unarchive` — arsipkan / buka kembali tugas (arsip bukan hapus).
- `GET /api/tasks/archive?q=` — cari tugas yang diarsipkan.
- `POST /api/task` menerima field opsional `model` (model per tugas, tidak mengubah model bawaan agen).

## Pengujian

Tes berbasis Node (tanpa framework eksternal):

```bash
npm run test:all
```

Perintah di atas menjalankan seluruh tes aman (syntax check, hardening, intake proyek, tool-report, audit internal, rute server terisolasi, autentikasi API, pemulihan & arsip). Semuanya memakai state sementara/mock sehingga tidak menyentuh `data/state.json` asli.

Tes individual:

```bash
node tests/tool-report-test.js
node tests/bigdata-test.js
node tests/recovery-archive-test.js
node tests/server-routes-test.js
node tests/api-auth-test.js
```

Tes integrasi/gerak (`tests/smoke-test.js`, `tests/movement-test.js`) bergantung pada server & LLM dan dapat memodifikasi state. Jalankan **hanya pada instance/server uji terisolasi** (port/direktori data & workspace terpisah), jangan pada server utama/produksi lokal yang berisi data penting.

Contoh lingkungan terisolasi untuk tes modul:

```powershell
$env:AGENT_OFFICE_DATA_DIR="...\data\test-state"
$env:AGENT_OFFICE_WORKSPACE="...\data\test-workspace"
```

## Keamanan & Catatan

- **Izin tool bersifat opt-in**: aktifkan `shell`, `write`, dan `network` hanya jika diperlukan dan dipercaya.
- **Sandbox workspace**: operasi file dibatasi ke direktori workspace yang dikonfigurasi.
- **Data sensitif**: `data/state.json` dapat menyimpan kredensial/API key dan riwayat kerja. Jangan bagikan atau commit file ini.
- **Token API**: jangan bagikan token (`settings.apiToken` / `AGENT_OFFICE_API_TOKEN`). Token tidak ditampilkan di log, `/api/status`, `/api/state`, atau pesan error. Untuk akses jaringan, set `AGENT_OFFICE_API_TOKEN` dan batasi `AGENT_OFFICE_ALLOWED_HOSTS`.
- **Kualitas output bergantung LLM**: hasil, kepatuhan format, dan ketersediaan (rate limit/kuota) dipengaruhi provider/model yang digunakan.

## Lisensi

MIT
