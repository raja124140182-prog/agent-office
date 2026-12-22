# Agent Office

**Agent Office** adalah kantor virtual lokal tempat agen AI bekerja, berkolaborasi, dan menggunakan perangkat Anda. Proyek ini dibangun dengan arsitektur ringan: **Node.js (tanpa dependency npm runtime), LLM lokal/OpenAI-compatible, dan frontend canvas mandiri**.

> Catatan: "Training" dalam konteks proyek ini berarti drill/tuning prompt dan workflow lokal di `workspace/`, bukan pelatihan model ML.

## Fitur Utama

- **Organisasi multi-divisi**: 27 agen di 6 departemen (Brain, Engineering, Research, Design, Operations, QA) dengan struktur kepala divisi, lantai/ruangan per divisi, dan lantai pimpinan.
- **Routing & delegasi tugas**: tugas baru diarahkan ke kepala divisi terkait; kepala divisi dapat mendelegasikan ke anggota tim dan mengonsolidasikan hasil. Nova bertindak sebagai direktur/task router.
- **Eksekusi berbasis tool**: agen dapat memanggil tool (baca/tulis file, shell, analisis data, pencarian web, HTTP GET, generate image, delegasi, dll.) sesuai izin yang diaktifkan.
- **QA gate & revisi**: hasil tugas dapat direview QA, ditolak untuk perbaikan (dengan batas revisi), dan diminta revisi oleh pengguna.
- **Diskusi/rapat multi-agen**: rapat terstruktur dengan putaran, agenda, mode "sampai kesimpulan", kelanjutan diskusi, dan pembuatan notulensi.
- **Kantor visual real-time**: kanvas interaktif (zoom/pan), status & pergerakan agen, bubble pikiran, chat langsung, papan tugas/progres/hasil, browser workspace, dan editor skin agen.
- **Agent skills per profesi**: skill dapat ditambah/edit/assign/aktif-nonaktif dan disuntikkan ke prompt agen sesuai departemen/agen.
- **Persistensi & pemulihan**: state disimpan di `data/state.json` (dengan backup `data/state.sebelumnya.json`), tugas yang berjalan dapat dilanjutkan setelah restart.
- **Mitigasi limit LLM**: retry + exponential backoff, pacing panggilan, dan fallback model otomatis (untuk provider OpenAI-compatible) dapat dikonfigurasi di Settings.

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
- `AGENT_OFFICE_DATA_DIR` (override direktori data/state)
- `AGENT_OFFICE_WORKSPACE` (override direktori workspace)

## Konfigurasi (UI Settings)

Pengaturan utama dapat diubah dari panel **Settings**:
- Provider/model/URL/API key
- Model cadangan (fallback), retry, dan jeda antar panggilan LLM
- Otomasi tugas & batas putaran tool
- Izin tool: baca/tulis file, shell, akses jaringan
- Parameter runtime (context, interval tick, dll.)

## Pengujian

Tes berbasis Node (tanpa framework eksternal):

```bash
node tests/tool-report-test.js
node tests/bigdata-test.js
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
- **Kualitas output bergantung LLM**: hasil, kepatuhan format, dan ketersediaan (rate limit/kuota) dipengaruhi provider/model yang digunakan.

## Lisensi

MIT
