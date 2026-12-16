# NusaForge

<p align="center">
  <strong>AI Coding Agent CLI Berbahasa Indonesia.</strong><br>
  Terminal UI yang rapi, tool calling, MCP, skill, dan dukungan endpoint LLM apa pun yang kompatibel dengan OpenAI.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/nusaforge"><img alt="npm version" src="https://img.shields.io/npm/v/nusaforge?style=flat-square&logo=npm&logoColor=white"></a>
  <a href="https://www.npmjs.com/package/nusaforge"><img alt="npm downloads" src="https://img.shields.io/npm/dm/nusaforge?style=flat-square&logo=npm&logoColor=white"></a>
  <a href="https://www.npmjs.com/package/nusaforge"><img alt="npm total downloads" src="https://img.shields.io/npm/dt/nusaforge?style=flat-square&logo=npm&logoColor=white"></a>
  <a href="https://github.com/lordwanz/nusaforge"><img alt="GitHub stars" src="https://img.shields.io/github/stars/lordwanz/nusaforge?style=flat-square&logo=github"></a>
  <a href="https://github.com/lordwanz/nusaforge/network/members"><img alt="GitHub forks" src="https://img.shields.io/github/forks/lordwanz/nusaforge?style=flat-square&logo=github"></a>
  <a href="https://github.com/lordwanz/nusaforge/issues"><img alt="GitHub issues" src="https://img.shields.io/github/issues/lordwanz/nusaforge?style=flat-square&logo=github"></a>
  <a href="https://github.com/lordwanz/nusaforge/pulls"><img alt="GitHub pull requests" src="https://img.shields.io/github/issues-pr/lordwanz/nusaforge?style=flat-square&logo=github"></a>
  <a href="https://github.com/lordwanz/nusaforge/commits/main"><img alt="GitHub last commit" src="https://img.shields.io/github/last-commit/lordwanz/nusaforge?style=flat-square&logo=github"></a>
  <a href="https://github.com/lordwanz/nusaforge/blob/main/LICENSE"><img alt="license" src="https://img.shields.io/github/license/lordwanz/nusaforge?style=flat-square"></a>
  <a href="https://bun.sh"><img alt="runtime Bun" src="https://img.shields.io/badge/runtime-Bun%20%3E%3D%201.1-F472B6?style=flat-square&logo=bun&logoColor=white"></a>
  <a href="https://www.typescriptlang.org/"><img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-supported-3178C6?style=flat-square&logo=typescript&logoColor=white"></a>
  <a href="https://modelcontextprotocol.io/"><img alt="MCP" src="https://img.shields.io/badge/MCP-integration-8A63D2?style=flat-square"></a>
  <img alt="Language" src="https://img.shields.io/badge/language-Indonesia-168A45?style=flat-square">
  <img alt="Open Source" src="https://img.shields.io/badge/Open%20Source-Yes-168A45?style=flat-square">
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/lordwanz/nusaforge/main/assets/6098129850200691359.jpg?v=2" alt="Demo antarmuka NusaForge" width="900">
</p>

## Daftar isi

- [Tentang](#tentang)
- [Fitur](#fitur)
- [Demo](#demo)
- [Instalasi](#instalasi)
- [Mulai cepat](#mulai-cepat)
- [Pemakaian](#pemakaian)
- [Konfigurasi](#konfigurasi)
- [Level model](#level-model)
- [Skill](#skill)
- [Subagent](#subagent)
- [MCP](#mcp-model-context-protocol)
- [Slash command](#slash-command)
- [Menu Cepat Popup (Ctrl+P)](#menu-cepat-popup-ctrlp)
- [Tool](#tool)
- [Pengembangan](#pengembangan)
- [Lisensi](#lisensi)

## Tentang

NusaForge adalah coding agent untuk terminal. Kotak input menempel di bawah, output menggulir di region atas, dan status bar menampilkan model, level, pemakaian context, serta status shell secara langsung.

Agent bisa membaca file, mengedit kode, mencari teks, menjalankan perintah, dan memuat instruksi tambahan lewat skill.

NusaForge juga dirancang agar dapat diperluas melalui integrasi MCP (Model Context Protocol), sehingga agent dapat terhubung dengan tools dan layanan eksternal.

Cocok untuk provider apa pun yang menyediakan endpoint `/chat/completions` yang kompatibel dengan OpenAI, termasuk OpenAI, DeepSeek, OpenRouter, Groq, dan Ollama lokal.

## Fitur

- **Sticky TUI & Modal Popup (`Ctrl+P`):** kotak input dan status bar tetap di bawah; tekan `Ctrl+P` untuk membuka jendela modal terpusat (tanpa perlu `/`) untuk memilih model, level, skill, MCP, edit system prompt, dan melihat info tanpa mengotori riwayat chat.
- **Streaming SSE & Live Thinking:** respons AI mengalir langsung token per token secara real-time, dengan animasi `thinking…` yang selalu terlihat serta dukungan stream `reasoning_content` / `reasoning` (`💭 thinking…`).
- **Startup Cepat & Persisten:** koneksi MCP dan katalog `/models` dimuat di background sehingga chat langsung terbuka; perubahan model, level, dan system prompt tersimpan otomatis ke `config.json`.
- **System Prompt Ringkas (Ponytail Style):** hemat token, disiplin membaca kode sebelum edit, serta dilengkapi **Change Impact Predictor** dan **Time-Travel Debugging**.
- **Prompt & Response Cache:** cache respons lokal + `cache_control` pada system prompt untuk menghemat token.
- **Interactive Model, Level & System Prompt Editor:** pilih model (`GET /models`), atur level (`low` / `medium` / `high`), dan edit isi system prompt langsung lewat popup modal.
- **Tool Calling:** `read_file`, `edit_file`, `write_file`, `list_dir`, `find_files`, `grep`, `web_search`, `web_fetch`, dan `shell` opsional.
- **Web Browsing & Search (`/search`, `/browse`):** cari informasi di web (DuckDuckGo dengan fallback otomatis ke Bing) dan baca isi halaman URL langsung di area chat.
- **Multi-Agent Studio (`/multi`, `/discuss`, `/team`):** pilih beberapa model/agen peserta, jalankan diskusi multi-ronde, lalu bagi tugas paralel ke masing-masing model (`discuss_agents` & `team_tasks`).
- **Penanganan TLS/SSL (`/tls`):** atasi error sertifikat/proxy (`SELF_SIGNED_CERT_IN_CHAIN`, `EPROTO`, dll.) via `/tls on`, custom CA `.pem` (`/tls ca`), atau env `NUSA_TLS_INSECURE=1`.
- **MCP Integration & Popup Manager:** tambah server MCP lewat popup (input nama, URL/command, lalu klik **Add**), toggle aktif/nonaktif, dan reload tanpa restart.
- **Skill Eksternal & Lokal:** auto-deteksi skill dari `.nusa-forge/skills`, `.agents/skills`, `.claude/skills`, `skills/`, serta folder global (`~/.agents/skills`, dll.), dan pasang skill eksternal dari GitHub/URL/folder lokal.
- **Subagent:** delegasi tugas ke subagent lewat tool `task`, `send_message`, `list_agents`, dan `cancel_agent`, lengkap dengan agent bawaan `planner` dan `reviewer`.
- **Context Monitoring:** pemantauan context, token budget, rate limit, dan statistik usage.
- **Provider Flexible & Indonesian UI:** mendukung endpoint OpenAI-compatible (OpenAI, DeepSeek, OpenRouter, Groq, Ollama) dengan antarmuka berbahasa Indonesia.

## Demo

### 1. NusaForge Terminal Interface

Menampilkan antarmuka utama NusaForge, termasuk terminal UI, percakapan AI, dan status bar.

<p align="center">
  <img src="https://raw.githubusercontent.com/lordwanz/nusaforge/main/assets/6098129850200691359.jpg?v=2" alt="Demo NusaForge Terminal Interface" width="900">
</p>

### 2. Menu Cepat Popup (`Ctrl+P`)

Menampilkan popup modal interaktif di tengah layar untuk mengakses fitur, model, level, skill, MCP, dan editor system prompt.

<p align="center">
  <img src="https://raw.githubusercontent.com/lordwanz/nusaforge/main/assets/6100541259589033571.jpg?v=2" alt="Demo NusaForge Slash Command Popup" width="900">
</p>

## Instalasi

Prasyarat: [Bun](https://bun.sh) versi 1.1 atau lebih baru.

**Global lewat npm:**

```bash
npm install -g nusaforge
```

**Atau lewat Bun:**

```bash
bun add -g nusaforge
```

**Dari source:**

```bash
git clone https://github.com/lordwanz/nusaforge.git
cd nusaforge
bun install
bun run src/index.ts
```

**Build binary standalone:**

```bash
bun run build
# Windows: dist/nusa-forge.exe
# Linux/macOS: dist/nusa-forge
```

## Mulai cepat

```bash
nusa-forge
```

Saat pertama kali dijalankan, wizard akan meminta provider, API key, model, dan izin shell. Setelah itu sesi chat langsung terbuka.

**Sekali jalan tanpa masuk mode chat:**

```bash
nusa-forge run "jelaskan isi src/ui.ts"
```

Perintah `nusa-forge` tersedia sebagai alias dari `nusaforge`.

## Pemakaian

```text
nusaforge [command] [options] [prompt...]

Commands:
  chat               chat interaktif (default)
  run <prompt>       sekali jalan
  setup              wizard konfigurasi
  info               tampilkan konfigurasi efektif
  update [--check]   cek & pasang versi terbaru dari npm

Options:
  --model <name>         override model
  --level <low|high>     low tanpa tool, high agent penuh
  --skill <name>         muat skill, bisa diulang
  --base-url <url>       override endpoint
  --system <text>        set system prompt
  --allow-shell          aktifkan tool shell
  --max-iterations <n>   max langkah tool per turn (default 25)
  --no-setup             jangan auto-jalankan wizard
  -v, --version          versi
  -h, --help             bantuan
```

Contoh:

```bash
nusaforge --level low --model deepseek-chat
nusaforge --skill review --allow-shell
nusaforge info
```

## Konfigurasi

Lokasi file config:

| OS          | Path                                                                              |
| ----------- | --------------------------------------------------------------------------------- |
| Windows     | `%APPDATA%\nusa-forge\config.json`                                                |
| Linux/macOS | `~/.config/nusa-forge/config.json` atau `$XDG_CONFIG_HOME/nusa-forge/config.json` |

Contoh isi:

```json
{
  "apiKey": "sk-...",
  "baseUrl": "https://api.openai.com/v1",
  "model": "gpt-4o-mini",
  "modelLevel": "high",
  "maxIterations": 25,
  "allowShell": false
}
```

Field opsional:

- `systemPrompt`: system prompt custom.
- `contextLimit`: batas context dalam token.
- `tokenBudget`: batas token per sesi.

### File instruksi project

Tanpa konfigurasi, NusaForge memuat `AGENTS.md`/`CLAUDE.md` otomatis. Jalan dari `cwd` naik ke root repo (folder pertama yang berisi `.git`). Per depth urut prioritas `.claude/CLAUDE.md` → `AGENTS.md` → `CLAUDE.md`, satu file menang, file kosong dilewati. Isi ditempel di ekor system prompt dalam blok `<repo-rules>`, jadi tetap berlaku walau `--system` atau `/system` mengganti prompt. File di atas 32KB dilewati dan totalnya dibatasi 64KB; tanpa `.git` hanya file di `cwd` yang dipakai.

### Environment variable

| Variabel                 | Fungsi                                     |
| ------------------------ | ------------------------------------------ |
| `NUSA_FORGE_API_KEY`     | API key, menimpa config                    |
| `OPENAI_API_KEY`         | fallback kalau `NUSA_FORGE_API_KEY` kosong |
| `NUSA_FORGE_BASE_URL`    | endpoint LLM                               |
| `NUSA_FORGE_MODEL`       | nama model                                 |
| `NUSA_FORGE_LEVEL`       | `low` atau `high`                          |
| `NUSA_FORGE_ALLOW_SHELL` | `1`/`true` untuk mengaktifkan shell        |

Env hanya dipakai kalau nilainya tidak kosong, jadi config file tidak tertimpa placeholder.

## Level model

| Level    | Perilaku                                                           |
| -------- | ------------------------------------------------------------------ |
| `low`    | Satu panggilan model, tanpa tool. Paling cepat dan hemat token.    |
| `medium` | Agent dengan tool calling, batas iterasi ringkas (setengah `max`). |
| `high`   | Agent loop penuh, bisa memanggil tool sampai `maxIterations`.      |

Ganti saat sesi berjalan lewat popup/selector interaktif (tanpa argumen, atau pilih `/level` / `/model` di slash popup):

```text
/level        # buka selector interaktif low / medium / high (↑↓ atau ←→)
/model        # ambil daftar model provider (GET /models) & pilih lewat popup
```

Atau langsung lewat argumen / CLI:

```text
/level low
/level medium
/level high
/model low deepseek-chat
```

Atau saat start: `nusaforge --level low`.

## Skill

Skill adalah instruksi tambahan yang dimuat ke system prompt.

Buat skill baru:

```text
/skill add review
```

Struktur yang dibuat:

```text
skills/review/SKILL.md
```

Isi file:

```markdown
---
name: review
description: dipakai saat user minta review kode
---

# review

Tulis instruksi skill di sini.
```

Muat skill saat sesi berjalan:

```text
/skills
/skill review
```

Atau saat start:

```bash
nusaforge --skill review
```

Folder `.nusa-forge/skills`, `.agents/skills`, `.claude/skills`, `skills/` di workspace serta folder global (`~/.nusa-forge/skills`, `~/.agents/skills`, `~/.claude/skills`) otomatis dibaca sehingga skill eksternal (seperti Remotion) langsung terdeteksi.

Pasang skill dari luar (GitHub repo, URL `SKILL.md`, atau folder lokal):

```text
/skill install remotion-dev/skills
/skill install https://raw.githubusercontent.com/.../SKILL.md
```

Atau lewat `Ctrl+P` → **Skills** → **+ Pasang Skill Luar** (`Tab` untuk melihat isi `SKILL.md` di popup, `Enter` untuk memuat ke sesi).

## Subagent

Subagent menjalankan tugas berulang tanpa mengganggu sesi utama. Definisikan lewat file markdown:

```text
.nusa-forge/agents/<nama>.md
```

```markdown
---
name: reviewer
description: baca saja, tanpa edit
tools: read_file, grep
max_iterations: 8
mcp: false
---

You are a reviewer. Baca kode lalu laporkan temuan.
```

- `tools` membatasi tool yang boleh dipakai (allowlist).
- `max_iterations` membatasi putaran agent.
- `mcp: true` mengizinkan subagent memakai server MCP dari config.
- Isi body file menjadi system prompt subagent.

Agent utama memanggil subagent lewat tool:

| Tool           | Fungsi                                                                              |
| -------------- | ----------------------------------------------------------------------------------- |
| `task`         | jalankan subagent; `background: true` tidak ditunggu, `fork: true` mewarisi history |
| `send_message` | kirim pesan ke subagent background yang sedang berjalan                             |
| `list_agents`  | daftar subagent sesi ini dan statusnya                                              |
| `cancel_agent` | hentikan subagent yang berjalan                                                     |

Subagent selalu memakai model sesi induk, dan nesting dibatasi dua level. Tersedia juga agent bawaan (`agents/planner.md` untuk berpikir & meminta persetujuan sebelum eksekusi, serta `agents/reviewer.md` untuk review read-only). Slash command terkait:

```text
/agents
/agents cancel <nama>
```

## MCP (Model Context Protocol)

MCP atau Model Context Protocol adalah protokol yang memungkinkan aplikasi AI terhubung dengan tools dan layanan eksternal melalui standar komunikasi yang sama.

NusaForge menggunakan MCP untuk memperluas kemampuan coding agent, sehingga tidak hanya bergantung pada tools bawaan.

### Kemampuan MCP

Dengan integrasi MCP, NusaForge dapat dikembangkan untuk:

- Menghubungkan server MCP eksternal.
- Mengakses tools yang disediakan server MCP.
- Memperluas kemampuan agent melalui integrasi pihak ketiga.
- Menghubungkan layanan pengembangan dan dokumentasi.
- Mengintegrasikan tools tambahan tanpa harus memasukkan seluruh implementasinya ke core NusaForge.

### Contoh penggunaan

Server MCP dapat menyediakan berbagai kemampuan seperti:

| Integrasi         | Kegunaan                  |
| ----------------- | ------------------------- |
| Browser MCP       | Interaksi dengan browser  |
| Filesystem MCP    | Akses file dan direktori  |
| Database MCP      | Interaksi dengan database |
| Documentation MCP | Mengakses dokumentasi     |
| GitHub MCP        | Integrasi workflow GitHub |

> Ketersediaan integrasi bergantung pada server MCP dan implementasi NusaForge.

Dokumentasi protokol: https://modelcontextprotocol.io/

## Slash command

| Command                  | Fungsi                                           |
| ------------------------ | ------------------------------------------------ |
| `/help`                  | daftar command                                   |
| `/status`                | status sesi dan konteks                          |
| `/limits`                | sisa limit provider                              |
| `/limit context <tok>`   | set batas context                                |
| `/limit tokens <n\|off>` | set token budget sesi                            |
| `/limit iter <n>`        | set max iterasi tool                             |
| `/usage`                 | statistik token dan durasi                       |
| `/compact [n]`           | pangkas history                                  |
| `/model [nama]`               | pilih model dari provider lewat popup atau ganti langsung |
| `/level [low\|medium\|high]` | buka selector level (`low`/`medium`/`high`) atau ganti langsung |
| `/skill <nama>`          | muat skill                                       |
| `/skills`                | daftar skill                                     |
| `/agents`                | daftar definisi subagent & subagent sesi ini     |
| `/multi`                 | wizard interaktif: pilih model, diskusi & bagi tugas |
| `/discuss [topik]`       | diskusi multi-agent (kosong = buka wizard pilih model) |
| `/team [a: t1 \| b: t2]` | bagi tugas paralel ke beberapa agen/model        |
| `/search <query>`        | cari informasi di web (DuckDuckGo / Bing)        |
| `/browse <url>`          | baca isi halaman web dari URL di area chat       |
| `/tls [on\|off\|ca]`     | atur verifikasi TLS/SSL atau custom CA `.pem`    |
| `/system [teks]`         | lihat atau set system prompt                     |
| `/shell [on\|off]`       | lihat atau ubah izin shell                       |
| `/tools`                 | daftar tool aktif                                |
| `/history`               | preview history                                  |
| `/clear`                 | hapus history                                    |
| `/save [file]`           | simpan transcript (`transcript.json` atau `.md`) |
| `/setup`                 | jalankan ulang wizard                            |
| `/update [--check]`      | cek & pasang versi terbaru dari npm              |
| `/exit`, `/quit`         | keluar                                           |

## Menu Cepat Popup (Ctrl+P)

Tekan `Ctrl+P` kapan saja di mode chat untuk membuka jendela modal terpusat tanpa perlu mengetik `/`:

```text
╭─ ◆ Menu Cepat (1/21) ────────────────────────────────────────────╮
│ ⌕ ketik untuk mencari…                                           │
├──────────────────────────────────────────────────────────────────┤
│ ▸ Ganti Model              pilih model AI dari provider          │
│   Level Model              atur level: low, medium, high         │
│   Status                   info provider, model & session        │
│   MCP Servers              daftar, tambah (URL) & toggle MCP     │
│   Skills                   muat, lihat (Tab) & pasang skill luar │
│   System Prompt            lihat & edit system prompt di popup   │
├──────────────────────────────────────────────────────────────────┤
│ ↑↓ pilih · ketik cari · Enter jalan · Esc tutup                  │
╰──────────────────────────────────────────────────────────────────╯
```

### Perubahan & Peningkatan Terbaru (v2.3.0)

- **Multi-Agent Studio (`/multi`, `/discuss`, `/team`):** pilih beberapa model/agen sekaligus lewat modal centang, diskusikan topik multi-ronde, lalu bagikan tugas paralel per model dengan konteks hasil diskusi.
- **Web Browsing & Search (`/search`, `/browse`):** tool `web_search` & `web_fetch` untuk AI agent serta slash command yang hasilnya langsung tampil di area chat (dengan fallback otomatis DuckDuckGo → Bing).
- **TLS/SSL Error Handling (`/tls`):** deteksi error sertifikat & `EPROTO`, toggle `/tls on|off`, dan dukungan custom CA `.pem` (`/tls ca <path>`).
- **Perbaikan TUI & Box Chat:** pemotongan notice di kotak input menggunakan lebar visual ANSI (`truncateVisible`) dan modal info tanpa double-border.

## Tool

| Tool         | Fungsi                                        |
| ------------ | --------------------------------------------- |
| `read_file`  | baca isi file                                 |
| `edit_file`  | ubah bagian file                              |
| `write_file` | tulis file baru                               |
| `list_dir`   | lihat isi folder                              |
| `find_files` | cari file berdasarkan pola                    |
| `grep`       | cari teks di dalam file                       |
| `shell`          | jalankan perintah shell, hanya jika diizinkan |
| `web_search`     | cari informasi di web (DuckDuckGo / Bing)     |
| `web_fetch`      | ambil dan baca konten halaman web (http/https)|
| `discuss_agents` | jalankan diskusi multi-ronde antar agen/model |
| `team_tasks`     | bagi tugas paralel ke beberapa agen/model     |

## Pengembangan

```bash
bun install
bun run dev        # jalankan dari source
bun run typecheck  # cek tipe
bun test           # jalankan unit test
bun run build      # binary standalone
```

Struktur:

```text
src/
  index.ts         entry point, CLI, REPL, slash command
  agent.ts         agent loop, level, skill, usage
  agents.ts        discovery & parser definisi subagent (.md)
  orchestrator.ts  orkestrasi subagent & multi-agent (task, discuss, teamTasks)
  client.ts        HTTP client provider OpenAI-compatible
  browser.ts       web search & fetch halaman HTML/JSON/teks
  tls.ts           helper TLS/SSL, custom CA, dan penanganan EPROTO
  tools.ts         implementasi tool & bridge subagent
  mcp.ts           koneksi dan integrasi MCP
  context.ts       discovery AGENTS.md/CLAUDE.md & estimasi context
  ui.ts            sticky screen, panel, status bar, formatting
  theme.ts         palet warna dan token styling
  config.ts        load/save config
  setup.ts         wizard
  skills.ts        discovery dan pembuatan skill
  update.ts        cek & pasang update dari npm
```

Kontribusi: fork repo, buat branch, jalankan `bun run typecheck` dan `bun test`, lalu buka pull request.

## Kontributor

Lihat [CONTRIBUTORS.md](CONTRIBUTORS.md).

## Lisensi

MIT. Lihat [LICENSE](https://github.com/lordwanz/nusaforge/blob/main/LICENSE).

## Tautan

- npm: https://www.npmjs.com/package/nusaforge
- GitHub: https://github.com/lordwanz/nusaforge
- Issues: https://github.com/lordwanz/nusaforge/issues
- MCP Documentation: https://modelcontextprotocol.io/
