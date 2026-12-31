# SonorReel

SonorReel is a local web studio for turning audio tracks into storyboarded, AI-generated music videos. It is structured as a TypeScript monorepo with a React 19 + Vite + Tailwind CSS client, an Express 5 + FFmpeg server, and a shared planning and pricing package. The server binds locally to `127.0.0.1:3001` and keeps all project media, settings, caches, and local Whisper models in `data/`.

## Key Features

- **Audio Timeline & Waveform Studio**: Upload audio tracks (`MP3`, `WAV`, `FLAC`, `M4A`, `MP4`, `OGG`, `OPUS`, `AAC`, `MOV`, `WEBM`, `MKV`, `AIF`/`AIFF`, up to 150 MB), generate FFmpeg waveform peaks, scrub and play audio, loop individual scenes, and split scenes at the playhead.
- **Lyrics Import & Audio Transcription**: Import `.lrc` or plain lyrics, or transcribe audio into timed scenes and visual prompts using either:
  - **Local Whisper (`whisper-cli`)** with an in-app GGML model manager (`tiny`, `base`, `small`, `large-v3-turbo-q5_0` [recommended], `medium`, `large-v3-turbo`) downloaded into `data/models/`.
  - **Gemini Audio** using your configured Gemini API key.
- **Style Bible & Cast/Reference Assets**: Define a project-wide visual style, color palette, cinematography, negative prompt, aspect ratio (`16:9` or `9:16`), resolution (`720p`, `1080p`, or `4k`), and default Veo tier (`lite`, `fast`, or `standard`). Upload reference images (`PNG`, `JPG`, `WEBP`) tagged as `character`, `location`, or `style` and attach up to 3 references per scene.
- **Shot Planning & Prompt Assist**: Automatically split scenes into Veo-compatible `4s`, `6s`, or `8s` shots (locked to `8s` for `1080p`/`4k` or shots with reference images). Keep multiple keyframe and clip takes per shot, chain last-frame continuity between shots, and enhance scene prompts with Gemini (`gemini-3.5-flash`) with a deterministic offline fallback in Mock Studio mode.
- **Video Generation Providers**:
  - `mock` (**Mock Studio**, default, `$0`): Renders local FFmpeg animated storyboard clips and SVG/PNG storyboard cards for zero-cost end-to-end testing.
  - `veo-gemini` (**Veo 3.1 · Gemini API**): Uses `GEMINI_API_KEY` for Veo 3.1 video clips and `gemini-3.1-flash-image` keyframes (audio billing is always included by the Gemini API).
  - `veo-vertex` (**Veo 3.1 · Vertex AI**): Uses a Google Cloud project and location via Application Default Credentials (ADC), with optional video-only billing (`preferVideoOnlyOnVertex`) to reduce cost when pairing with your own master audio track.
- **Live Cost Estimation & Multi-Currency Display**: Estimate per-shot, per-scene, and whole-project USD costs across tiers and resolutions, with optional live exchange rate conversion (cached in `data/fx-cache.json`) or a custom FX rate.
- **FFmpeg Assembly & Export**: Assemble active shot takes with transitions (`cut`, `crossfade`, `fade-black`, `wipe-left`, `dissolve`), optional burned-in lyric overlays, and the master audio track into `720p` or `1080p` (`24` or `30` fps) MP4 renders. Progress streams live over Server-Sent Events (SSE) with active job cancellation.

## Prerequisites

- **Node.js** (v20+ recommended) and **npm**
- **FFmpeg** and **FFprobe** available on `PATH` (or installed at `/opt/homebrew/bin` or `/usr/local/bin`, e.g., `brew install ffmpeg`)
- **Optional — Local Transcription**: `whisper-cpp` (`whisper-cli`, e.g., `brew install whisper-cpp`)
- **Optional — Cloud AI Generation**:
  - A Gemini API key (`GEMINI_API_KEY`) for `veo-gemini`, Gemini Audio transcription, and Gemini prompt enhancement, **or**
  - A Google Cloud project with Vertex AI enabled and ADC configured (`gcloud auth application-default login`) for `veo-vertex`

## Quick Start

1. Install workspace dependencies:

   ```bash
   npm install
   ```

2. Optionally copy the example environment file:

   ```bash
   cp .env.example .env
   ```

   You can also configure providers, API keys, models, transcription defaults, and display currency directly in the in-app **Settings** modal (saved to `data/settings.json`).

3. Start the development servers:

   ```bash
   npm run dev
   ```

   - Client (Vite): `http://localhost:5173` (proxies `/api` and `/media` to `http://127.0.0.1:3001`)
   - Server (Express): `http://127.0.0.1:3001`

4. Or build and run as a single local server:

   ```bash
   npm run build && npm -w server run start
   ```

   The server serves both the built client and API at `http://127.0.0.1:3001`.

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Run the server (`tsx watch`) and Vite client concurrently |
| `npm run build` | Build `shared`, `server`, and `client` workspaces |
| `npm test` | Run Vitest unit and integration tests in `shared` and `server` |
| `npm run typecheck` | Run `tsc --noEmit` across `shared`, `server`, and `client` |

## Configuration (Environment Variables)

Defaults can be set via `.env` or process environment variables. Settings saved through the in-app **Settings** modal are persisted in `data/settings.json` (gitignored) and override `.env` defaults.

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3001` | Local HTTP port for the Express server (binds to `127.0.0.1`) |
| `SONORREEL_DATA_DIR` | `./data` | Root directory for projects, media, settings, caches, and Whisper models |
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
4. Switch to **Style & Cast** to configure the Style Bible (style, palette, cinematography, aspect ratio, resolution, default tier) and upload character, location, or style reference images.
5. Back in **Timeline Studio**, attach references, optionally enhance scene prompts, and generate keyframes and clips per shot or in batch (use **Mock Studio** to test the full pipeline at `$0`, then switch to Veo 3.1 when ready).
6. Select your preferred takes and open **Assemble & Export** to review cost estimates, choose output resolution/FPS/transitions/lyric burn-in, render the final MP4, and download it.

## Project Structure

```text
SonorReel/
├── client/          # React 19 + Vite + Tailwind CSS studio UI
├── server/          # Express 5 API, SSE job manager, providers, Whisper & FFmpeg services
├── shared/          # Shared TypeScript types, LRC parser, shot planner, prompt composer, pricing
├── data/            # Runtime data (gitignored): settings.json, fx-cache.json, models/, projects/
├── .env.example     # Example environment variables
├── LICENSE          # Apache License, Version 2.0
└── package.json     # npm workspace root
```

## License

Copyright 2026 Dave Voorhis

SonorReel is licensed under the [Apache License, Version 2.0](LICENSE).
