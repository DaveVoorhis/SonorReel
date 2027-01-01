# SonorReel

SonorReel is a local web studio for turning audio tracks into storyboarded, AI-generated music videos. It is structured as a TypeScript monorepo with a React 19 + Vite + Tailwind CSS client, an Express 5 + FFmpeg server, and a shared planning and pricing package.

The server binds locally to `127.0.0.1:3001` and stores all project media, shared cast libraries, settings, caches, and local Whisper models in a single OS user-data directory:

- **macOS**: `~/Library/Application Support/SonorReel`
- **Windows**: `%LOCALAPPDATA%\SonorReel`
- **Linux**: `${XDG_DATA_HOME:-~/.local/share}/sonorreel`

Because data lives in that shared location, dev runs, `npm start`, desktop app shortcuts, and deployed bundles all use the same library.

## Contents

- [Prerequisites](#prerequisites)
- [Application Setup & Quick Start](#application-setup--quick-start)
- [Integrating with Google APIs](#integrating-with-google-apis)
- [Optional: Local Whisper Setup](#optional-local-whisper-setup)
- [Key Features](#key-features)
- [Typical Workflow](#typical-workflow)
- [Launcher Options](#launcher-options)
- [Local Deployment (Standalone Bundle)](#local-deployment-standalone-bundle)
- [Scripts](#scripts)
- [Configuration Reference (Environment Variables)](#configuration-reference-environment-variables)
- [Project Structure](#project-structure)
- [License](#license)

## Prerequisites

### Required

- **Node.js v20+** and **npm** (check with `node -v`)
- **FFmpeg** and **FFprobe** available on `PATH` (or at `/opt/homebrew/bin` or `/usr/local/bin` on macOS/Linux):
  - **macOS**: `brew install ffmpeg`
  - **Linux**: `sudo apt install ffmpeg` (Debian/Ubuntu) or `sudo dnf install ffmpeg` (Fedora)
  - **Windows**: `winget install Gyan.FFmpeg`
  - Verify both tools are installed: `ffmpeg -version && ffprobe -version`

### Optional

- **Google APIs** for real AI video and image generation, Gemini Audio transcription, and Gemini prompt enhancement — either:
  - A **Gemini API key** from Google AI Studio (`veo-gemini`), **or**
  - A **Google Cloud project with Vertex AI** enabled (`veo-vertex`)
  - *Not required to get started:* SonorReel defaults to offline **Mock Studio** (`$0`), so you can test the entire workflow before enabling paid cloud APIs.
- **Local Whisper (`whisper-cli`)** for offline `$0` lyric transcription (macOS: `brew install whisper-cpp`; Linux/Windows: install or build `whisper.cpp` and place `whisper-cli` on `PATH`).

## Application Setup & Quick Start

1. **Clone the repository and install dependencies**:
   ```bash
   git clone https://github.com/DaveVoorhis/SonorReel.git
   cd SonorReel
   npm install
   ```
   *(If you run `npm start` directly on a fresh checkout, the launcher also runs `npm install` and `npm run build` automatically when dependencies or build outputs are missing or stale.)*

2. **(Optional) Create a `.env` file**:
   ```bash
   cp .env.example .env
   ```
   This step is optional. You can launch immediately in **Mock Studio** and configure Google APIs, model IDs, transcription defaults, and display currency later from the in-app **Settings** modal.

3. **Launch SonorReel**:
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

   The launcher checks your Node.js version and FFmpeg availability, installs dependencies or rebuilds workspaces when needed, starts the server on `http://127.0.0.1:3001`, reuses an already-running SonorReel instance if present, and opens the studio in a **standalone app-style browser window** (without tabs or an address bar, using Chrome, Edge, Brave, Chromium, or Vivaldi, and falling back automatically to your default browser).

4. **Verify it is running**:
   - The studio opens with **Mock Studio · $0.00** in the top-right header.
   - `http://127.0.0.1:3001/api/health` returns JSON with `"ok": true`, the detected `"ffmpegVersion"`, and the active `"dataDir"`.

### Desktop App Shortcut (No Terminal Window)

Install a native local launcher shortcut that starts the backend detached in the background, opens SonorReel in a standalone app-style browser window (`--app` mode) with no terminal window, and automatically stops the backend 8 seconds after you close the window (waiting if any generation or export job is still active):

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

## Integrating with Google APIs

SonorReel uses the official Google GenAI SDK (`@google/genai`). You can stay on offline **Mock Studio**, or connect to Google through either **Gemini API (Google AI Studio)** or **Vertex AI (Google Cloud)**.

### Choose a Provider

| Provider | ID | Best for | Authentication | Veo video billing | Features powered |
| --- | --- | --- | --- | --- | --- |
| **Mock Studio** *(default)* | `mock` | Zero-cost testing and storyboarding | None | `$0` | Local FFmpeg storyboard clips and SVG/PNG cards |
| **Veo 3.1 · Gemini API** | `veo-gemini` | Simplest cloud setup | Single API key from Google AI Studio | Audio billing always included | Veo 3.1 clips, keyframe/AI reference images, Gemini Audio transcription, scene prompt enhancement |
| **Veo 3.1 · Vertex AI** | `veo-vertex` | Production music videos & lower cost | Google Cloud ADC or service account JSON *(no Gemini API key needed)* | **Video-only billing supported — up to 50% cheaper** on Standard | Same as Gemini API, plus `seed` and Imagen `negativePrompt` support |

### Option 1: Gemini API via Google AI Studio (`veo-gemini`)

1. Sign in to [Google AI Studio](https://aistudio.google.com/apikey) and create an API key.
2. Link a **paid billing account** to the Google Cloud project backing that key. Veo 3.1 video generation requires paid billing (it is not included in the free tier).
3. Configure SonorReel using either method:
   - **In-app Settings *(recommended)***: Click the **Settings** gear icon (or provider pill) in the header, select **Veo 3.1 Gemini**, paste your key into **Gemini API Key**, and click **Save Settings**. The key is stored locally in `<data-dir>/settings.json`, and `GET /api/settings` only exposes the last 4 characters.
   - **Or via `.env`** *(before your first UI save)*:
     ```dotenv
     DEFAULT_PROVIDER=veo-gemini
     GEMINI_API_KEY=your-gemini-api-key
     ```
4. **Notes for `veo-gemini`**:
   - Audio billing is always included by the Gemini Developer API; `generateAudio` and `seed` parameters are only supported on Vertex AI.
   - If your account uses `-preview` model IDs (or different Gemini model names) instead of `-001`, see [Customizing Google Model IDs](#customizing-google-model-ids).

### Option 2: Vertex AI via Google Cloud (`veo-vertex`)

1. Open the [Google Cloud Console](https://console.cloud.google.com/), create or select a project, and copy its **Project ID** (for example `my-sonorreel-project` — *not* the display name or numeric project number).
2. Enable **Billing** on the project.
3. Enable the **Vertex AI API** (`aiplatform.googleapis.com`):
   - In Cloud Console: **APIs & Services → Library → Vertex AI API → Enable**, **or**
   - Via CLI:
     ```bash
     gcloud services enable aiplatform.googleapis.com --project=YOUR_PROJECT_ID
     ```
4. Confirm IAM permissions. Project **Owners** and **Editors** already have access. Otherwise, grant the **Vertex AI User** role (`roles/aiplatform.user`):
   ```bash
   gcloud projects add-iam-policy-binding YOUR_PROJECT_ID \
     --member="user:YOUR_EMAIL@example.com" \
     --role="roles/aiplatform.user"
   ```
5. Set up **Application Default Credentials (ADC)** locally using one of the two methods below:

   - **Method A: Google Cloud CLI (`gcloud`) *(recommended)***
     Install the [Google Cloud CLI](https://cloud.google.com/sdk/docs/install), then run:
     ```bash
     gcloud auth application-default login
     gcloud auth application-default set-quota-project YOUR_PROJECT_ID
     ```
     This stores credentials in your user profile (`~/.config/gcloud/application_default_credentials.json` on macOS/Linux, `%APPDATA%\gcloud\application_default_credentials.json` on Windows), so they work automatically from terminals, `start.command`, `start.bat`, and installed desktop app shortcuts.

   - **Method B: Service Account Key JSON**
     Create a service account with `roles/aiplatform.user`, download its JSON key to a location **outside the repository** (never commit it), and point to it in `.env`:
     ```dotenv
     GOOGLE_APPLICATION_CREDENTIALS=/absolute/path/to/service-account-key.json
     ```
     Putting `GOOGLE_APPLICATION_CREDENTIALS` in `.env` ensures both terminal launches and desktop shortcuts pick it up. You can also export it in your shell instead.

6. Configure SonorReel using either method:
   - **In-app Settings *(recommended)***: Click **Settings**, select **Veo 3.1 Vertex**, enter your **Vertex AI Project ID**, leave **Vertex Location** as `us-central1` (or another Veo-supported region), keep **Force video-only billing on Vertex AI** checked to disable Veo native audio and save up to 50% on Standard, and click **Save Settings**.
   - **Or via `.env`** *(before your first UI save)*:
     ```dotenv
     DEFAULT_PROVIDER=veo-vertex
     GOOGLE_CLOUD_PROJECT=YOUR_PROJECT_ID
     GOOGLE_CLOUD_LOCATION=us-central1
     ```

7. **Notes for `veo-vertex`**:
   - **No Gemini API key needed**: Veo video clips, keyframe images, AI reference images, Gemini Audio transcription, and scene prompt enhancement all authenticate automatically via Vertex AI and ADC.
   - **Automatic `global` routing for Gemini 3.x models**: Keep **Vertex Location** set to a Veo region such as `us-central1`. SonorReel automatically routes `gemini-3*` models (default `gemini-3.1-flash-image` and `gemini-3.5-flash`) to `global` unless you explicitly configure `global`, `us`, or `eu`.
   - **No Cloud Storage (GCS) bucket required**: SonorReel receives generated video bytes inline from Vertex AI.

### Verifying Your Google API Setup (Low-Cost Check)

1. Build and test your timeline end-to-end in **Mock Studio** (`$0`) first.
2. Switch to **Veo 3.1 Gemini** or **Veo 3.1 Vertex** in **Settings** and save.
3. Run a low-cost smoke test before batch generation:
   - Click **Enhance** on one scene (uses the Gemini text model; costs a fraction of a cent), **or**
   - Generate a **Keyframe** for a single shot (~`$0.03`).
4. Review estimated costs in the header badge and **Assemble & Export** tab, then generate one short `4s` `720p` Lite or Fast clip before running **Generate All**.

### Estimated Google API Costs

SonorReel displays built-in USD estimates based on these rates (convertible to another currency in **Settings → Display Currency & Exchange Rate**):

| Tier | Resolution | Video-Only (Vertex AI) | With Audio (Gemini API & Vertex AI) |
| --- | --- | --- | --- |
| **Veo 3.1 Lite** | 720p | `$0.03 / s` | `$0.05 / s` |
| **Veo 3.1 Lite** | 1080p | `$0.05 / s` | `$0.08 / s` |
| **Veo 3.1 Fast** | 720p | `$0.08 / s` | `$0.10 / s` |
| **Veo 3.1 Fast** | 1080p | `$0.10 / s` | `$0.12 / s` |
| **Veo 3.1 Fast** | 4K | `$0.25 / s` | `$0.30 / s` |
| **Veo 3.1 Standard** | 720p / 1080p | `$0.20 / s` | `$0.40 / s` |
| **Veo 3.1 Standard** | 4K | `$0.40 / s` | `$0.60 / s` |
| **Keyframe / AI asset image** | — | `~$0.03 / image` | `~$0.03 / image` |

*Veo 3.1 Lite does not support 4K; requests at 4K are automatically clamped to 1080p. Actual charges are determined by Google's current published pricing for your account and region.*

### Using Google APIs Only for Audio Transcription (Mock Studio Video)

Even while the active provider is **Mock Studio** (`$0` video clips and keyframes), configuring either a **Gemini API Key** or a **Vertex AI Project ID** unlocks:

- **Gemini Audio** inside the **Auto-Transcribe** dialog, and
- The **Enhance drafted scene prompts with Gemini text model** option when transcribing with Local Whisper.

Single-scene **Enhance** in **Timeline Studio** stays offline in Mock Studio and calls Gemini when `veo-gemini` or `veo-vertex` is active.

### Settings Precedence (`.env` vs. In-App Settings)

- Before you ever save in the UI, SonorReel uses defaults from `.env` and your process environment.
- Once you click **Save Settings** in the **Settings** modal, SonorReel writes `<data-dir>/settings.json`, which **overrides `.env`** for all settings stored in it (active provider, Gemini API key, Vertex project/location, model IDs, transcription defaults, and display currency).
- Process-level variables (`PORT`, `SONORREEL_DATA_DIR`, `SONORREEL_BROWSER`, and `GOOGLE_APPLICATION_CREDENTIALS`) are never saved to `settings.json` and always come from `.env`, your shell environment, or CLI flags.

### Customizing Google Model IDs

Default model IDs:

- **Veo Lite**: `veo-3.1-lite-generate-001` (`VEO_LITE_MODEL`)
- **Veo Fast**: `veo-3.1-fast-generate-001` (`VEO_FAST_MODEL`)
- **Veo Standard**: `veo-3.1-generate-001` (`VEO_STANDARD_MODEL`)
- **Keyframe / Reference Image**: `gemini-3.1-flash-image` (`IMAGEN_MODEL` — supports `gemini-*` and `imagen-*` model IDs)
- **Gemini Text & Audio**: `gemini-3.5-flash` (`GEMINI_TEXT_MODEL`)

You can edit the three Veo video model IDs and the Keyframe Image model ID in **Settings → Advanced Model IDs**. `GEMINI_TEXT_MODEL` is not shown in the Settings modal; set it via `GEMINI_TEXT_MODEL` in `.env` before your first UI save, or edit `"geminiTextModel"` in `<data-dir>/settings.json`.

If Google returns a `404` / model-not-found error (for example, if your account expects `-preview` IDs or Google updates model names), update the affected model ID here.

### Troubleshooting Google API Issues

| Symptom / Error | Likely Cause & Fix |
| --- | --- |
| `Gemini API key is missing` | Open **Settings** and enter your `GEMINI_API_KEY`, or switch to **Mock Studio** or **Veo 3.1 Vertex**. |
| `Vertex AI Project ID is missing` | Open **Settings** and enter your Google Cloud **Project ID** (not the display name or numeric project number). |
| `Vertex AI authentication failed` / `Could not load the default credentials` | Run `gcloud auth application-default login` and `gcloud auth application-default set-quota-project YOUR_PROJECT_ID`, or set `GOOGLE_APPLICATION_CREDENTIALS` in `.env` and restart SonorReel. |
| `403 Permission Denied`, API disabled, or billing error | Enable `aiplatform.googleapis.com`, link a billing account to the project, grant `roles/aiplatform.user` to your account/service account, and verify the ADC quota project matches. |
| `404 Not Found` / unsupported model | Confirm **Vertex Location** is a Veo-supported region (for example `us-central1`). Check model IDs in **Settings → Advanced Model IDs** (or `"geminiTextModel"` in `<data-dir>/settings.json`). |
| `429 RESOURCE_EXHAUSTED` (quota busy / rate limit) | SonorReel already serializes cloud jobs (`1` at a time) with a `2.5s` pacing gap, automatically retries up to `4` times with exponential backoff (honoring `Retry-After`), and displays a live cooldown countdown. If it persists after 5 attempts, wait briefly, try Lite or Fast, or request higher quota in Google Cloud Console. |
| `Veo filtered the generated video` | Google's safety/RAI filter rejected the prompt or reference image. Revise the scene wording or attached reference image and retry. |
| Editing `.env` had no effect | `<data-dir>/settings.json` already exists and overrides `.env`. Update the value in the in-app **Settings** modal (or edit/remove `settings.json` and restart). |

## Optional: Local Whisper Setup

To transcribe vocals offline at `$0`:

1. Install `whisper.cpp` so `whisper-cli` is available on `PATH` (or at `/opt/homebrew/bin/whisper-cli` or `/usr/local/bin/whisper-cli` on macOS/Linux):
   - **macOS**: `brew install whisper-cpp`
   - **Linux / Windows**: install or build `whisper.cpp` and add the directory containing `whisper-cli` to `PATH`.
2. Open **Settings → Lyrics Transcription & Local Whisper Models** (or the **Auto-Transcribe** dialog) and download a GGML model into `<data-dir>/models/`:
   - `Tiny` (`75 MB`), `Base` (`148 MB`), `Small` (`488 MB`), **`Large v3 Turbo (q5_0)`** (`574 MB`, *recommended*), `Medium` (`1.5 GB`), or `Large v3 Turbo (Full)` (`1.6 GB`).

## Key Features

- **Audio Timeline & Waveform Studio**: Upload audio tracks (`MP3`, `WAV`, `FLAC`, `M4A`, `MP4`, `OGG`, `OPUS`, `AAC`, `MOV`, `WEBM`, `MKV`, `AIF`/`AIFF`, up to 150 MB), generate FFmpeg waveform peaks, scrub and play audio, loop individual scenes, split scenes at the playhead or by shots, and merge two adjacent scenes while combining their shots.
- **Lyrics Import & Audio Transcription**: Import `.lrc` or plain lyrics, or transcribe audio into timed scenes and visual prompts using either:
  - **Local Whisper (`whisper-cli`)** with an in-app GGML model manager (`tiny`, `base`, `small`, `large-v3-turbo-q5_0` [recommended], `medium`, `large-v3-turbo`) downloaded into `<data-dir>/models/`.
  - **Gemini Audio** using either your configured Gemini API key or Vertex AI Project ID with ADC.
- **Style Bible & Cast/Reference Assets**: Define a project-wide visual style, color palette, cinematography, negative prompt, aspect ratio (`16:9` or `9:16`), resolution (`720p`, `1080p`, or `4k`), and default Veo tier (`lite`, `fast`, or `standard`). Manage project-scoped assets alongside a **shared cross-project cast/reference library** (`<data-dir>/library/`), create text-only or image-backed references (`PNG`, `JPG`, `WEBP`), edit assets inline, generate AI reference images directly on assets, and attach up to 3 image-backed references per scene.
- **Shot Planning, Takes & Preview**: Automatically split scenes into Veo-compatible `4s`, `6s`, or `8s` shots (locked to `8s` for `1080p`/`4k` or shots with reference images). Keep multiple keyframe and clip takes per shot with take deletion, mark existing clips for non-destructive batch regeneration, toggle the preview monitor between clips and keyframes, preserve unsaved scene/shot draft edits before generation, scope resized-shot warnings to shots with existing clips, chain last-frame continuity between shots, and enhance scene prompts with Gemini (using either Gemini API key or Vertex AI ADC) with a deterministic offline fallback in Mock Studio mode.
- **Video Generation Providers & Cloud Quota Protection**:
  - `mock` (**Mock Studio**, default, `$0`): Renders local FFmpeg animated storyboard clips and SVG/PNG storyboard cards for zero-cost end-to-end testing.
  - `veo-gemini` (**Veo 3.1 · Gemini API**): Uses `GEMINI_API_KEY` for Veo 3.1 video clips and `gemini-3.1-flash-image` keyframes (audio billing is always included by the Gemini API).
  - `veo-vertex` (**Veo 3.1 · Vertex AI**): Uses a Google Cloud project and location via Application Default Credentials (ADC) — no Gemini API key needed — with optional video-only billing (`preferVideoOnlyOnVertex`) to cut Standard cost in half when pairing with your own master audio track.
  - Cloud jobs run one at a time with a `2.5s` pacing gap, automatically back off and retry `429` / `RESOURCE_EXHAUSTED` responses (up to 4 retries, honoring `Retry-After`), and broadcast live quota cooldown status over SSE.
- **Live Cost Estimation & Multi-Currency Display**: Estimate per-shot, per-scene, and whole-project USD costs across tiers and resolutions, with optional live exchange rate conversion (cached in `<data-dir>/fx-cache.json`) or a custom FX rate.
- **FFmpeg Assembly & Export**: Assemble active shot takes with scene boundary transitions (`cut`, `crossfade`, `fade-black`, `fade-white`, `wipe-left`, `wipe-right`, `dissolve`), opening/closing fades (`fade-from-black`, `fade-from-white`, `fade-to-black`, `fade-to-white`, up to `5s`), optional burned-in lyric overlays, and the master audio track into `720p` or `1080p` (`24` or `30` fps) MP4 renders. Progress streams live over Server-Sent Events (SSE) with active job cancellation, and Render History lists timestamped exports newest-first while automatically selecting each new render.

## Typical Workflow

1. Create a new project from the header bar.
2. Open **Timeline Studio** and upload your master audio track.
3. Import `.lrc`/plain lyrics or run **Transcribe** (with Local Whisper or Gemini Audio) to populate timed scenes and lyrics, then refine or split scenes on the waveform timeline.
4. Switch to **Style & Cast** to configure the Style Bible (style, palette, cinematography, aspect ratio, resolution, default tier) and manage project or shared library character, location, or style references (text-only, uploaded, or AI-generated images).
5. Back in **Timeline Studio**, attach references, optionally enhance scene prompts, and generate keyframes and clips per shot or in batch (use **Mock Studio** to test the full pipeline at `$0`, then switch to Veo 3.1 when ready).
6. Select your preferred takes (or mark clips to replace and batch-regenerate), then open **Assemble & Export** to review cost estimates, choose output resolution/FPS/transitions/lyric burn-in, render the final MP4, and download it from the newest-first **Render History**.

## Launcher Options

Pass options directly to `node scripts/launch.mjs`, `./start.sh`, `start.bat`, or after `--` with `npm start --`:

| Flag | Description |
| --- | --- |
| `-p, --port <port>` | Local port on `127.0.0.1` (default: `PORT` from env/`.env` or `3001`) |
| `--data-dir <dir>` | Override `SONORREEL_DATA_DIR` for this session |
| `--app` | Open in a standalone app-style Chromium window without tabs or an address bar (`--app` mode) *(default)* |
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
| `--app` / `--browser` | Use a standalone app-style window (`--app`, *default*) or a normal browser tab (`--browser`) |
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

## Configuration Reference (Environment Variables)

Environment variables are loaded from `.env` at the app root (regardless of working directory) and from the process environment.

- **Process-level variables** are never stored in `<data-dir>/settings.json` and always come from `.env`, your shell, or CLI flags.
- **Settings defaults** seed the app until you click **Save Settings** in the **Settings** modal; after that, `<data-dir>/settings.json` takes precedence.

| Variable | Kind | Default | Description |
| --- | --- | --- | --- |
| `PORT` | Process-level | `3001` | Local HTTP port for the Express server (binds to `127.0.0.1`) |
| `SONORREEL_DATA_DIR` | Process-level | OS user-data dir (`~/Library/Application Support/SonorReel`, `%LOCALAPPDATA%\SonorReel`, `${XDG_DATA_HOME:-~/.local/share}/sonorreel`) | Root directory for projects, media, shared library, settings, caches, and Whisper models (`~` is expanded) |
| `SONORREEL_BROWSER` | Process-level | *(auto-detected)* | Optional path to a Chromium-based browser executable for `--app` mode |
| `GOOGLE_APPLICATION_CREDENTIALS` | Process-level | *(empty)* | Optional absolute path to a Google Cloud service account key JSON for Vertex AI (`veo-vertex`); omit when using `gcloud auth application-default login` |
| `DEFAULT_PROVIDER` | Settings default | `mock` | Default provider (`mock`, `veo-gemini`, or `veo-vertex`) |
| `GEMINI_API_KEY` | Settings default | *(empty)* | Gemini API key for Veo 3.1, Gemini image keyframes, Gemini Audio transcription, and prompt enhancement |
| `GOOGLE_CLOUD_PROJECT` | Settings default | *(empty)* | Google Cloud project ID for Vertex AI (`veo-vertex`) |
| `GOOGLE_CLOUD_LOCATION` | Settings default | `us-central1` | Vertex AI region for Veo (`gemini-3*` models are routed to `global` unless set to `global`, `us`, or `eu`) |
| `VEO_LITE_MODEL` | Settings default | `veo-3.1-lite-generate-001` | Model ID for the `lite` Veo tier (`4k` is clamped to `1080p`) |
| `VEO_FAST_MODEL` | Settings default | `veo-3.1-fast-generate-001` | Model ID for the `fast` Veo tier |
| `VEO_STANDARD_MODEL` | Settings default | `veo-3.1-generate-001` | Model ID for the `standard` Veo tier |
| `IMAGEN_MODEL` | Settings default | `gemini-3.1-flash-image` | Image model ID for keyframe and AI reference image generation (supports `gemini-*` and `imagen-*`) |
| `GEMINI_TEXT_MODEL` | Settings default | `gemini-3.5-flash` | Gemini model ID for scene prompt enhancement and audio transcription (edit via `.env` before first save, or `"geminiTextModel"` in `<data-dir>/settings.json`) |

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
