# SonorReel

SonorReel is a local web studio for turning audio tracks into storyboarded, AI-generated music videos. It is structured as a TypeScript monorepo with a React 19 + Vite + Tailwind CSS client, an Express 5 + FFmpeg server, and a shared planning and pricing package. The server binds locally to `127.0.0.1:3001` and keeps all project media, shared cast libraries, settings, caches, and local Whisper models in a centralized OS user-data directory (`~/Library/Application Support/SonorReel` on macOS, `%LOCALAPPDATA%\SonorReel` on Windows, `${XDG_DATA_HOME:-~/.local/share}/sonorreel` on Linux) so dev runs, `npm start`, desktop app shortcuts, and deployed bundles all share the same library.

## Key Features

- **Audio Timeline & Waveform Studio**: Upload audio tracks (`MP3`, `WAV`, `FLAC`, `M4A`, `MP4`, `OGG`, `OPUS`, `AAC`, `MOV`, `WEBM`, `MKV`, `AIF`/`AIFF`, up to 150 MB), generate FFmpeg waveform peaks, scrub and play audio, loop individual scenes, and split scenes at the playhead.
- **Lyrics Import & Audio Transcription**: Import `.lrc` or plain lyrics, or transcribe audio into timed scenes and visual prompts using either:
  - **Local Whisper (`whisper-cli`)** with an in-app GGML model manager (`tiny`, `base`, `small`, `large-v3-turbo-q5_0` [recommended], `medium`, `large-v3-turbo`) downloaded into `<data-dir>/models/`.
  - **Gemini Audio** using your configured Gemini API key.
- **Style Bible & Cast/Reference Assets**: Define a project-wide visual style, color palette, cinematography, negative prompt, aspect ratio (`16:9` or `9:16`), resolution (`720p`, `1080p`, or `4k`), and default Veo tier (`lite`, `fast`, or `standard`). Manage project-scoped assets alongside a **shared cross-project cast/reference library** (`<data-dir>/library/`), create text-only or image-backed references (`PNG`, `JPG`, `WEBP`), edit assets inline, generate AI reference images directly on assets, and attach up to 3 image-backed references per scene.
- **Shot Planning, Takes & Preview**: Automatically split scenes into Veo-compatible `4s`, `6s`, or `8s` shots (locked to `8s` for `1080p`/`4k` or shots with reference images). Keep multiple keyframe and clip takes per shot with take deletion, mark existing clips for non-destructive batch regeneration, toggle the preview monitor between clips and keyframes, preserve unsaved scene/shot draft edits before generation, scope resized-shot warnings to shots with existing clips, chain last-frame continuity between shots, and enhance scene prompts with Gemini (`gemini-3.5-flash`) with a deterministic offline fallback in Mock Studio mode.
- **Video Generation Providers & Cloud Quota Protection**:
  - `mock` (**Mock Studio**, default, `$0`): Renders local FFmpeg animated storyboard clips and SVG/PNG storyboard cards for zero-cost end-to-end testing.
  - `veo-gemini` (**Veo 3.1 · Gemini API**): Uses `GEMINI_API_KEY` for Veo 3.1 video clips and `gemini-3.1-flash-image` keyframes (audio billing is always included by the Gemini API).
  - `veo-vertex` (**Veo 3.1 · Vertex AI**): Uses a Google Cloud project and location via Application Default Credentials (ADC), with optional video-only billing (`preferVideoOnlyOnVertex`) to reduce cost when pairing with your own master audio track.
  - Cloud jobs serialize generation with a `2.5s` pacing gap, automatically back off and retry `429` / `RESOURCE_EXHAUSTED` responses (honoring `Retry-After`), and broadcast live quota cooldown status over SSE.
- **Live Cost Estimation & Multi-Currency Display**: Estimate per-shot, per-scene, and whole-project USD costs across tiers and resolutions, with optional live exchange rate conversion (cached in `<data-dir>/fx-cache.json`) or a custom FX rate.
- **FFmpeg Assembly & Export**: Assemble active shot takes with scene boundary transitions (`cut`, `crossfade`, `fade-black`, `fade-white`, `wipe-left`, `wipe-right`, `dissolve`), opening/closing fades (`fade-from-black`, `fade-from-white`, `fade-to-black`, `fade-to-white`, up to `5s`), optional burned-in lyric overlays, and the master audio track into `720p` or `1080p` (`24` or `30` fps) MP4 renders. Progress streams live over Server-Sent Events (SSE) with active job cancellation, and Render History lists timestamped exports newest-first while automatically selecting each new render.

## Prerequisites

- **Node.js** (v20+ required) and **npm**
- **FFmpeg** and **FFprobe** available on `PATH` (or at `/opt/homebrew/bin` or `/usr/local/bin` on macOS/Linux):
  - **macOS**: `brew install ffmpeg`
  - **Linux**: `sudo apt install ffmpeg` (Debian/Ubuntu) or `sudo dnf install ffmpeg` (Fedora)
  - **Windows**: `winget install Gyan.FFmpeg`
- **Optional — Local Transcription**: `whisper-cpp` (`whisper-cli`, e.g., `brew install whisper-cpp`)
- **Optional — Cloud AI Generation**:
  - A Gemini API key (`GEMINI_API_KEY`) for `veo-gemini`, Gemini Audio transcription, and Gemini prompt enhancement, **or**
  - A Google Cloud project with Vertex AI enabled and ADC configured (`gcloud auth application-default login`) for `veo-vertex`

## Quick Start & Local Launch

The simplest way to run SonorReel locally is the cross-platform launcher. It checks your Node.js version and FFmpeg availability, installs dependencies or rebuilds workspaces when needed, starts the backend on `127.0.0.1:3001`, waits for `/api/health`, reuses an already-running SonorReel instance if present, and opens the studio in a **dedicated chromeless browser `--app` window** (Chrome, Edge, Brave, Chromium, or Vivaldi, falling back automatically to your default browser).

- **Any platform (npm)**:
  ```bash
  npm start
  ```
- **Any platform (Node CLI)**:
  ```bash
  node scripts/launch.mjs
  ```
- **macOS (Finder)**: double-click `start.command` (or run `./start.sh`)
- **Linux**:
  ```bash
  ./start.sh
  ```
- **Windows**: double-click `start.bat` (or run `start.bat` in Command Prompt/PowerShell)

Optionally copy `.env.example` to `.env` before launching. You can also configure providers, API keys, models, transcription defaults, and display currency directly in the in-app **Settings** modal (saved to `<data-dir>/settings.json`, where the active storage path is also displayed).

### Launcher Options

Pass options directly to `node scripts/launch.mjs`, `./start.sh`, `start.bat`, or after `--` with `npm start --`:

| Flag | Description |
| --- | --- |
| `-p, --port <port>` | Local port on `127.0.0.1` (default: `PORT` from env/`.env` or `3001`) |
| `--data-dir <dir>` | Override `SONORREEL_DATA_DIR` for this session |
| `--app` | Open in chromeless Chromium `--app` mode *(default)* |
| `--browser`, `--tab` | Open as a normal tab in your default browser |
| `--no-open` | Start the server without opening a browser window |
| `--auto-stop` | Stop the backend automatically 8s after the last browser window closes (defers while jobs are running) |
| `--auto-stop-seconds <s>` | Custom idle timeout in seconds (also `--auto-stop=<s>`) |
| `--no-auto-stop` | Keep the backend running after closing the window |
| `--detach` | Run the backend detached in the background (logs to `<data-dir>/server.log`) |
| `--log-file <path>` | Custom log file path when using `--detach` |
| `--build`, `--rebuild` | Force rebuilding all workspaces before launch (source repo only) |
| `--skip-build` | Skip the automatic staleness rebuild check (source repo only) |

Set `SONORREEL_BROWSER=/path/to/browser` to force a specific Chromium-based executable for `--app` mode.

### Desktop App Shortcut (No Terminal Window)

Install a native local launcher shortcut that starts the backend detached in the background, opens SonorReel in chromeless `--app` mode with no terminal window, and automatically stops the backend 8 seconds after you close the window (waiting if any generation or export job is still active):

```bash
npm run install-app
```

| Platform | What gets installed |
| --- | --- |
| **macOS** | `~/Applications/SonorReel.app` (generated app icon, Spotlight/Dock-launchable, no bouncing icon) |
| **Linux** | `~/.local/share/applications/sonorreel.desktop` + hicolor icons (pass `--desktop` to also add `~/Desktop`) |
| **Windows** | Start Menu `SonorReel.lnk` launching via a windowless VBScript wrapper (pass `--desktop` to also add a Desktop shortcut) |

Remove the shortcut with:

```bash
npm run uninstall-app
```

Pass `--port`, `--data-dir`, `--desktop`, `--browser`, `--auto-stop-seconds`, `--no-auto-stop`, or `--dest <path>` to `node scripts/install-app.mjs` (or after `--` with `npm run install-app --`) to customize the shortcut.

### Development Mode

For hot-reloading UI and server development:

```bash
npm install
npm run dev
```

- Client (Vite): `http://localhost:5173` (proxies `/api` and `/media` to `http://127.0.0.1:3001`)
- Server (Express): `http://127.0.0.1:3001`

## Local Deployment (Standalone Bundle)

To stage a self-contained local installation (compiled `dist/` bundles, production dependencies only, and platform launcher scripts) outside the source checkout:

```bash
npm run deploy
```

By default, this deploys to `./deploy` (gitignored). You can choose another directory and customize behavior with flags:

```bash
npm run deploy -- --dir /path/to/sonorreel --copy-env --launch
```

| Flag | Description |
| --- | --- |
| `-d, --dir <dir>` | Destination directory (default: `./deploy`; may also be passed as a positional argument) |
| `--copy-env` | Copy the repo `.env` only if the destination does not already have one |
| `--skip-build` | Reuse existing `dist/` outputs instead of running `npm run build` |
| `--skip-install` | Skip running production `npm ci` inside the destination directory |
| `--install-app` | Install a desktop shortcut / app bundle pointing at the deployed directory |
| `--desktop` | Also place a Desktop shortcut when using `--install-app` (Linux/Windows) |
| `--launch` | Launch the deployed bundle immediately after staging |
| `-p, --port <port>` | Port forwarded to the launcher when using `--launch` or `--install-app` |
| `--data-dir <dir>` | `SONORREEL_DATA_DIR` forwarded when using `--launch` or `--install-app` |
| `--app` / `--browser` | Use chromeless `--app` mode *(default)* or a normal browser tab |
| `--auto-stop` / `--auto-stop-seconds <s>` | Configure auto-stop idle timeout (forwarded to `--launch`/`--install-app`) |
| `--detach` | Run detached when using `--launch` |
| `--no-open` | Do not open a browser window when using `--launch` |

Re-running `npm run deploy` against an existing destination upgrades the compiled app and scripts while **preserving any existing `.env` or legacy `<dest>/data/` directory untouched**. By default, deployed bundles share the centralized OS user-data library with source launches; pass `--data-dir <path>` (or set `SONORREEL_DATA_DIR` in `.env`) to isolate a bundle's data directory.

Once deployed, start the bundle with `start.command` (macOS), `./start.sh` (macOS/Linux), `start.bat` (Windows), `node scripts/launch.mjs`, or install a desktop shortcut with `node scripts/install-app.mjs` inside the deployed directory.

## Scripts

| Command | Description |
| --- | --- |
| `npm start` | Launch the built backend and open the studio in browser `--app` mode (auto-builds if stale) |
| `npm run deploy` | Build and stage a standalone local deployment bundle with production dependencies |
| `npm run install-app` | Install a local desktop shortcut / app bundle (`.app`, `.desktop`, or `.lnk`) |
| `npm run uninstall-app` | Remove the installed local desktop shortcut / app bundle |
| `npm run dev` | Run the server (`tsx watch`) and Vite client concurrently |
| `npm run build` | Build `shared`, `server`, and `client` workspaces |
| `npm test` | Run Vitest unit and integration tests in `shared` and `server` |
| `npm run typecheck` | Run `tsc --noEmit` across `shared`, `server`, and `client` |

## Configuration (Environment Variables)

Defaults can be set via `.env` (loaded from the app root regardless of working directory) or process environment variables. Settings saved through the in-app **Settings** modal are persisted in `<data-dir>/settings.json` and override `.env` defaults.

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3001` | Local HTTP port for the Express server (binds to `127.0.0.1`) |
| `SONORREEL_DATA_DIR` | OS user-data dir (`~/Library/Application Support/SonorReel`, `%LOCALAPPDATA%\SonorReel`, `${XDG_DATA_HOME:-~/.local/share}/sonorreel`) | Root directory for projects, media, shared library, settings, caches, and Whisper models (`~` is expanded) |
| `DEFAULT_PROVIDER` | `mock` | Default provider (`mock`, `veo-gemini`, or `veo-vertex`) |
| `GEMINI_API_KEY` | *(empty)* | Gemini API key for Veo 3.1, Gemini image keyframes, Gemini Audio transcription, and prompt enhancement |
| `GOOGLE_CLOUD_PROJECT` | *(empty)* | Google Cloud project ID for Vertex AI (`veo-vertex`) |
| `GOOGLE_CLOUD_LOCATION` | `us-central1` | Vertex AI region |
| `VEO_LITE_MODEL` | `veo-3.1-lite-generate-001` | Model ID for the `lite` Veo tier (`4k` is clamped to `1080p`) |
| `VEO_FAST_MODEL` | `veo-3.1-fast-generate-001` | Model ID for the `fast` Veo tier |
| `VEO_STANDARD_MODEL` | `veo-3.1-generate-001` | Model ID for the `standard` Veo tier |
| `IMAGEN_MODEL` | `gemini-3.1-flash-image` | Image model ID for keyframe generation (routed to `global` for Gemini 3.x on Vertex AI) |
| `GEMINI_TEXT_MODEL` | `gemini-3.5-flash` | Gemini model ID for scene prompt enhancement and audio transcription (routed to `global` on Vertex AI) |

## Typical Workflow

1. Create a new project from the header bar.
2. Open **Timeline Studio** and upload your master audio track.
3. Import `.lrc`/plain lyrics or run **Transcribe** (with Local Whisper or Gemini Audio) to populate timed scenes and lyrics, then refine or split scenes on the waveform timeline.
4. Switch to **Style & Cast** to configure the Style Bible (style, palette, cinematography, aspect ratio, resolution, default tier) and manage project or shared library character, location, or style references (text-only, uploaded, or AI-generated images).
5. Back in **Timeline Studio**, attach references, optionally enhance scene prompts, and generate keyframes and clips per shot or in batch (use **Mock Studio** to test the full pipeline at `$0`, then switch to Veo 3.1 when ready).
6. Select your preferred takes (or mark clips to replace and batch-regenerate), then open **Assemble & Export** to review cost estimates, choose output resolution/FPS/transitions/lyric burn-in, render the final MP4, and download it from the newest-first **Render History**.

## Project Structure

```text
SonorReel/
├── client/          # React 19 + Vite + Tailwind CSS studio UI (includes public/ icons & manifest)
├── server/          # Express 5 API, SSE job manager, providers, Whisper & FFmpeg services
├── shared/          # Shared TypeScript types, LRC parser, shot planner, prompt composer, pricing
├── scripts/         # Cross-platform launcher, deployer, desktop shortcut installer, and helpers
├── deploy/          # Default standalone deployment output directory (gitignored)
├── start.sh         # POSIX (macOS/Linux) launcher wrapper
├── start.command    # macOS Finder double-click launcher wrapper
├── start.bat        # Windows launcher wrapper
├── .env.example     # Example environment variables
├── .gitattributes   # Line-ending rules for platform scripts
├── LICENSE          # Apache License, Version 2.0
└── package.json     # npm workspace root
```

Runtime data (`settings.json`, `fx-cache.json`, `library/`, `models/`, `projects/`, and detached `server.log`) is stored outside the repo in the OS user-data directory by default (`SONORREEL_DATA_DIR` or `--data-dir` overrides it).

## License

Copyright 2026 Dave Voorhis

SonorReel is licensed under the [Apache License, Version 2.0](LICENSE).
