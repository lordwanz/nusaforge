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
- [Slash Command Popup](#slash-command-popup)
- [Tool](#tool)
- [Pengembangan](#pengembangan)
- [Lisensi](#lisensi)

## Tentang

NusaForge adalah coding agent untuk terminal. Kotak input menempel di bawah, output menggulir di region atas, dan status bar menampilkan model, level, pemakaian context, serta status shell secara langsung.

Agent bisa membaca file, mengedit kode, mencari teks, menjalankan perintah, dan memuat instruksi tambahan lewat skill.

NusaForge juga dirancang agar dapat diperluas melalui integrasi MCP (Model Context Protocol), sehingga agent dapat terhubung dengan tools dan layanan eksternal.

Cocok untuk provider apa pun yang menyediakan endpoint `/chat/completions` yang kompatibel dengan OpenAI, termasuk OpenAI, DeepSeek, OpenRouter, Groq, dan Ollama lokal.

## Fitur

- **Sticky TUI:** kotak input dan status bar tetap di bawah, scrollback terminal tetap bisa dibuka.
- **Tool Calling:** `read_file`, `edit_file`, `write_file`, `list_dir`, `find_files`, `grep`, dan `shell` opsional.
- **MCP Integration:** dukungan Model Context Protocol untuk memperluas kemampuan agent melalui server MCP.
- **MCP Tools:** menggunakan tools eksternal yang disediakan oleh server MCP yang terhubung.
- **Slash Command Popup:** popup interaktif untuk membantu menemukan dan memilih slash command.
- **Command Navigation:** navigasi command melalui antarmuka terminal.
- **Model Level:** `low` dan `high`; `low` menjawab langsung tanpa tool, `high` menjalankan agent loop penuh.
- **Skill System:** skill dari `skills/<nama>/SKILL.md` dan `.nusa-forge/skills/<nama>/SKILL.md`.
- **Subagent:** delegasi tugas ke subagent lewat tool `task`, `send_message`, `list_agents`, dan `cancel_agent`.
- **Context Monitoring:** pemantauan context, token budget, rate limit, dan statistik usage.
- **Interactive Mode:** mode chat interaktif, sekali jalan, atau binary standalone.
- **Provider Flexible:** dukungan endpoint LLM yang kompatibel dengan OpenAI.
- **Indonesian UI:** copy UI berbahasa Indonesia dan palet warna konsisten.

## Demo

### 1. NusaForge Terminal Interface

Menampilkan antarmuka utama NusaForge, termasuk terminal UI, percakapan AI, dan status bar.

<p align="center">
  <img src="https://raw.githubusercontent.com/lordwanz/nusaforge/main/assets/6098129850200691359.jpg?v=2" alt="Demo NusaForge Terminal Interface" width="900">
</p>

### 2. Slash Command Popup

Menampilkan popup interaktif untuk mencari dan memilih slash command.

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

| Level  | Perilaku                                                      |
| ------ | ------------------------------------------------------------- |
| `low`  | Satu panggilan model, tanpa tool. Cepat dan murah.            |
| `high` | Agent loop penuh, bisa memanggil tool sampai `maxIterations`. |

Ganti saat sesi berjalan:

```text
/level low
/level high
/model low deepseek-chat
```

Atau lewat CLI: `nusaforge --level low`.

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

Folder `.nusa-forge/skills` di workspace juga dibaca dan diprioritaskan untuk skill lokal proyek.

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

Subagent selalu memakai model sesi induk, dan nesting dibatasi dua level. Slash command terkait:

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
| `/model [nama]`          | lihat atau ganti model                           |
| `/level [low\|high]`     | lihat atau ganti level                           |
| `/skill <nama>`          | muat skill                                       |
| `/skills`                | daftar skill                                     |
| `/agents`                | daftar definisi subagent & subagent sesi ini     |
| `/system [teks]`         | lihat atau set system prompt                     |
| `/shell [on\|off]`       | lihat atau ubah izin shell                       |
| `/tools`                 | daftar tool aktif                                |
| `/history`               | preview history                                  |
| `/clear`                 | hapus history                                    |
| `/save [file]`           | simpan transcript (`transcript.json` atau `.md`) |
| `/setup`                 | jalankan ulang wizard                            |
| `/update [--check]`      | cek & pasang versi terbaru dari npm              |
| `/exit`, `/quit`         | keluar                                           |

## Slash Command Popup

Slash Command Popup mempermudah pengguna menemukan perintah yang tersedia tanpa perlu menghafal semua command.

Dengan antarmuka popup, pengguna dapat melihat daftar command langsung dari terminal ketika mengetik karakter `/`.

### Contoh tampilan

```text
╭────────────────────────────────────────────╮
│ > /                                        │
├────────────────────────────────────────────┤
│  /help       Tampilkan bantuan              │
│  /status     Status sesi                    │
│  /model      Lihat atau ganti model         │
│  /level      Ganti level agent              │
│  /skill      Muat atau kelola skill         │
│  /skills     Daftar skill                   │
│  /tools      Daftar tools                   │
│  /usage      Statistik penggunaan           │
│  /compact    Pangkas history                │
╰────────────────────────────────────────────╯
```

### Tujuan fitur

- Mempermudah penemuan slash command.
- Mengurangi kebutuhan menghafal perintah.
- Memberikan pengalaman penggunaan terminal yang lebih intuitif.
- Mempercepat navigasi fitur NusaForge.

Detail navigasi keyboard, pencarian, dan autocomplete mengikuti implementasi versi yang digunakan.

## Tool

| Tool         | Fungsi                                        |
| ------------ | --------------------------------------------- |
| `read_file`  | baca isi file                                 |
| `edit_file`  | ubah bagian file                              |
| `write_file` | tulis file baru                               |
| `list_dir`   | lihat isi folder                              |
| `find_files` | cari file berdasarkan pola                    |
| `grep`       | cari teks di dalam file                       |
| `shell`      | jalankan perintah shell, hanya jika diizinkan |

## Pengembangan

```bash
bun install
bun run dev        # jalankan dari source
bun run typecheck  # cek tipe
bun run build      # binary standalone
```

Struktur:

```text
src/
  index.ts    entry point, CLI, REPL, slash command
  agent.ts    agent loop, level, skill, usage
  client.ts   HTTP client provider OpenAI-compatible
  tools.ts    implementasi tool
  mcp.ts      koneksi dan integrasi MCP
  ui.ts       sticky screen, panel, status bar, formatting
  theme.ts    palet warna dan token styling
  config.ts   load/save config
  setup.ts    wizard
  skills.ts   discovery dan pembuatan skill
```

Kontribusi: fork repo, buat branch, jalankan `bun run typecheck`, lalu buka pull request.

## Kontributor

Lihat [CONTRIBUTORS.md](CONTRIBUTORS.md).

## Lisensi

MIT. Lihat [LICENSE](https://github.com/lordwanz/nusaforge/blob/main/LICENSE).

## Tautan

- npm: https://www.npmjs.com/package/nusaforge
- GitHub: https://github.com/lordwanz/nusaforge
- Issues: https://github.com/lordwanz/nusaforge/issues
- MCP Documentation: https://modelcontextprotocol.io/
